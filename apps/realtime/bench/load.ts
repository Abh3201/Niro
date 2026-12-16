/**
 * Load test for the realtime server: runs the built server (dist/index.js)
 * in a process of its own and drives it with clients in worker threads.
 * For each scenario it reports the server's CPU use, what it sent, how long
 * messages took to arrive, and how long the server took to answer a
 * heartbeat on an idle board (its responsiveness to everyone else).
 *
 *   pnpm --filter @niro/realtime build
 *   pnpm --filter @niro/realtime bench [--only cursors-100,join-30x10k] [--seconds 10] [--profile]
 *
 * Results go to bench-server-results.json. Numbers depend on the machine:
 * compare runs on the same one. To compare with another build of the
 * server (main's, say), pass its entry: --server ../other/apps/realtime/dist/index.js
 */

import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createYDocStore } from "@niro/doc/yjs";
import { benchmarkBoard } from "@niro/engine";
import { issueToken } from "@niro/sync/auth";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebSocket } from "ws";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import type { ClientSpec, FromWorker, ToWorker, WorkerConfig } from "./client";
import { Histogram } from "./histogram";

const SECRET = "bench-secret-0123456789abcdef0123456789";
const profileDir = process.argv.includes("--profile") ? "bench-profiles" : null;
const WORKERS = 3;
const options = parseArgs();

interface Options {
  seconds: number;
  /** The server to run: the built dist/index.js, or another build's. */
  server: string;
  only: Set<string> | null;
  query: Record<string, string>;
}

interface Result {
  scenario: string;
  /** Server CPU, percent of one core, during the measured window. */
  cpu: number;
  /** Server resident memory at the end, MB. */
  rssMb: number;
  messagesOutPerSec: number;
  mbOutPerSec: number;
  latencyP50: number;
  latencyP99: number;
  latencyMax: number;
  probeP50: number;
  probeP99: number;
  /** Messages the clients received per second, all of them together. */
  receivedPerSec: number;
  /** Connections the server closed during the run. */
  dropped: number;
  join?: { count: number; p50: number; p99: number; max: number; mbPerClient: number };
}

function parseArgs(): Options {
  const args = process.argv.slice(2);
  const value = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const only = value("only");
  const query: Record<string, string> = {};
  for (const pair of (value("query") ?? "").split("&").filter(Boolean)) {
    const [k, v = ""] = pair.split("=");
    if (k) query[k] = v;
  }
  const server = value("server");
  return {
    seconds: Number(value("seconds") ?? 10),
    server: server ? resolve(server) : fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    only: only ? new Set(only.split(",")) : null,
    query,
  };
}

class Server {
  private constructor(
    private readonly child: ChildProcess,
    readonly port: number,
  ) {}

  static start(env: Record<string, string> = {}): Promise<Server> {
    const entry = options.server;
    // --profile: the server writes a CPU profile (open it in Chrome's DevTools) when it stops.
    const flags = profileDir ? ["--cpu-prof", `--cpu-prof-dir=${profileDir}`] : [];
    const child = spawn(process.execPath, [...flags, entry], {
      env: {
        ...process.env,
        PORT: "0",
        HOST: "127.0.0.1",
        NIRO_SECRET: SECRET,
        NODE_ENV: "development",
        NIRO_MAX_CONNECTIONS_PER_BOARD: "2000",
        NIRO_MAX_CONNECTIONS: "10000",
        NIRO_MAX_OPEN_MB: "2000",
        ...env,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    return new Promise((resolve, reject) => {
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        const match = /listening on [^:]+:(\d+)/.exec(out);
        if (match) resolve(new Server(child, Number(match[1])));
      });
      child.once("exit", (code) => reject(new Error(`server exited with ${code}: ${out}`)));
    });
  }

  get url(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  /** CPU seconds the server has used so far. */
  cpuSeconds(): number {
    const stat = readFileSync(`/proc/${this.child.pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // utime and stime, fields 14 and 15 of the whole line, in clock ticks (100 a second).
    return (Number(fields[11]) + Number(fields[12])) / 100;
  }

  rssMb(): number {
    const status = readFileSync(`/proc/${this.child.pid}/status`, "utf8");
    return Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024;
  }

  async metric(name: string): Promise<number> {
    const text = await (await fetch(`http://127.0.0.1:${this.port}/metrics`)).text();
    let total = 0;
    for (const line of text.split("\n")) {
      if (line.startsWith(`${name} `) || line.startsWith(`${name}{`))
        total += Number(line.slice(line.lastIndexOf(" ") + 1));
    }
    return total;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      this.child.once("exit", () => resolve());
      this.child.kill("SIGTERM");
    });
  }
}

/** Clients spread over worker threads. */
class Crowd {
  private readonly workers: Worker[];
  private constructor(workers: Worker[]) {
    this.workers = workers;
  }

  static async start(
    server: Server,
    clients: ClientSpec[],
    query: Record<string, string>,
  ): Promise<Crowd> {
    // Probes get a thread of their own, so a busy client thread doesn't delay their timing.
    const shares: ClientSpec[][] = Array.from({ length: WORKERS }, () => []);
    clients
      .filter((client) => client.kind !== "probe")
      .forEach((client, i) => {
        shares[i % WORKERS]?.push(client);
      });
    shares.push(clients.filter((client) => client.kind === "probe"));
    const workers = shares
      .filter((share) => share.length > 0)
      .map((share) => {
        const config: WorkerConfig = { url: server.url, secret: SECRET, clients: share, query };
        return new Worker(new URL("./client.ts", import.meta.url), {
          workerData: config,
          execArgv: ["--import", "tsx"],
        });
      });
    const crowd = new Crowd(workers);
    try {
      await crowd.all("ready", 60_000);
    } catch (error) {
      await Promise.all(workers.map((worker) => worker.terminate()));
      throw error;
    }
    return crowd;
  }

  private all(event: FromWorker["event"], ms: number): Promise<FromWorker[]> {
    return Promise.all(
      this.workers.map(
        (worker) =>
          new Promise<FromWorker>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`no "${event}" in ${ms} ms`)), ms);
            const listener = (message: FromWorker) => {
              if (message.event !== event) return;
              clearTimeout(timer);
              worker.off("message", listener);
              resolve(message);
            };
            worker.on("message", listener);
            worker.once("error", reject);
          }),
      ),
    );
  }

  tell(message: ToWorker): void {
    for (const worker of this.workers) worker.postMessage(message);
  }

  joined(ms: number): Promise<FromWorker[]> {
    this.tell({ cmd: "join" });
    return this.all("joined", ms);
  }

  /** Ends every client at once, for when a scenario fails. */
  kill(): Promise<number[]> {
    return Promise.all(this.workers.map((worker) => worker.terminate()));
  }

  async stop() {
    const replies = this.all("stats", 30_000);
    this.tell({ cmd: "stop" });
    const stats = (await replies) as Extract<FromWorker, { event: "stats" }>[];
    await Promise.all(this.workers.map((worker) => worker.terminate()));
    const latency = new Histogram();
    const probe = new Histogram();
    const join = new Histogram();
    const totals = { messages: 0, bytes: 0, sent: 0, closed: 0, errors: 0 };
    for (const s of stats) {
      latency.add(new Histogram(s.latency));
      probe.add(new Histogram(s.probe));
      join.add(new Histogram(s.join));
      totals.messages += s.messages;
      totals.bytes += s.bytes;
      totals.sent += s.sent;
      totals.closed += s.closed;
      totals.errors += s.errors;
    }
    return { latency, probe, join, ...totals };
  }
}

/** A board's whole state, made once: the seeded 10,000-shape board the frontend benchmark uses too. */
function seededBoard(count: number): Uint8Array {
  const doc = new Y.Doc();
  const store = createYDocStore(doc);
  const shapes = benchmarkBoard(count, 1);
  store.transact((tx) => {
    for (const shape of shapes) tx.add(shape);
  });
  const state = Y.encodeStateAsUpdate(doc);
  store.destroy();
  doc.destroy();
  return state;
}

/** Puts `state` on the server's board, and keeps the board open while the returned socket is. */
function seed(server: Server, board: string, state: Uint8Array): Promise<WebSocket> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const query = new URLSearchParams({ v: "1", board, token: issueToken(SECRET, board, "edit") });
  const ws = new WebSocket(`${server.url}/ws?${query}`);
  return new Promise((resolve, reject) => {
    ws.on("error", reject);
    ws.on("open", () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      sync.writeSyncStep1(encoder, doc);
      ws.send(encoding.toUint8Array(encoder));
    });
    ws.on("message", (data: Buffer) => {
      const decoder = decoding.createDecoder(data);
      if (decoding.readVarUint(decoder) !== 0) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      const type = sync.readSyncMessage(decoder, encoder, doc, null);
      if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder));
      // Our step 2 went out in answer to the server's step 1; its step 2 means we're even.
      if (type === 1) setTimeout(() => resolve(ws), 500);
    });
  });
}

/** The server's counters and CPU time, read together. */
async function snapshot(server: Server) {
  const sent = await server.metric("niro_messages_sent_total");
  const bytes = await server.metric("niro_sent_bytes_total");
  const dropped = await server.metric("niro_connections_dropped_total");
  return { sent, bytes, dropped, cpu: server.cpuSeconds(), at: performance.now() };
}

async function measure(
  name: string,
  server: Server,
  crowd: Crowd,
  seconds: number,
  extra: Partial<Result> = {},
): Promise<Result> {
  await new Promise((resolve) => setTimeout(resolve, 2000)); // warm up
  const before = await snapshot(server);
  crowd.tell({ cmd: "measure" });
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  // A busy server answers /metrics late: rates are over the time between the two readings.
  const after = await snapshot(server);
  const elapsed = (after.at - before.at) / 1000;
  const rssMb = server.rssMb();
  const stats = await crowd.stop();
  return {
    scenario: name,
    cpu: round(((after.cpu - before.cpu) / elapsed) * 100),
    rssMb: round(rssMb),
    messagesOutPerSec: Math.round((after.sent - before.sent) / elapsed),
    mbOutPerSec: round((after.bytes - before.bytes) / elapsed / 1024 / 1024),
    latencyP50: stats.latency.quantile(0.5),
    latencyP99: stats.latency.quantile(0.99),
    latencyMax: round(stats.latency.max),
    probeP50: stats.probe.quantile(0.5),
    probeP99: stats.probe.quantile(0.99),
    receivedPerSec: Math.round(stats.messages / elapsed),
    dropped: after.dropped - before.dropped,
    ...extra,
  };
}

const round = (n: number) => Math.round(n * 10) / 10;

/** `people` moving their cursors on each of `rooms` boards. */
async function cursors(people: number, options: Options, rooms = 1): Promise<Result> {
  const server = await Server.start();
  try {
    const clients: ClientSpec[] = [
      // At most ten in a room time what they receive: parsing every cursor in every
      // client would make the clients, not the server, the bottleneck.
      ...Array.from({ length: rooms * people }, (_, i): ClientSpec => {
        const board = `room-${String(Math.floor(i / people) + 1).padStart(7, "0")}`;
        return { kind: "cursor", board, hz: 20, measure: i % people < 10 };
      }),
      { kind: "probe", board: "probe-000001", hz: 20 },
    ];
    const crowd = await Crowd.start(server, clients, options.query);
    const name = rooms === 1 ? `cursors-${people}` : `rooms-${rooms}x${people}`;
    return await measure(name, server, crowd, options.seconds).catch(async (error: unknown) => {
      await crowd.kill();
      throw error;
    });
  } finally {
    await server.stop();
  }
}

async function drag(people: number, draggers: number, options: Options): Promise<Result> {
  const server = await Server.start();
  try {
    const clients: ClientSpec[] = [
      ...Array.from(
        { length: draggers },
        (): ClientSpec => ({ kind: "dragger", board: "room-0000001", hz: 60 }),
      ),
      ...Array.from({ length: 5 }, (): ClientSpec => ({ kind: "watcher", board: "room-0000001" })),
      ...Array.from(
        { length: people - draggers - 5 },
        (): ClientSpec => ({ kind: "listener", board: "room-0000001" }),
      ),
      { kind: "probe", board: "probe-000001", hz: 20 },
    ];
    const crowd = await Crowd.start(server, clients, options.query);
    return await measure(`drag-${people}x${draggers}`, server, crowd, options.seconds).catch(
      async (error: unknown) => {
        await crowd.kill();
        throw error;
      },
    );
  } finally {
    await server.stop();
  }
}

/** `people` opening a board of `shapes` at once, for the first time; `compressed` as browsers that can inflate do. */
async function join(
  people: number,
  shapes: number,
  options: Options,
  compressed = false,
): Promise<Result> {
  const server = await Server.start();
  try {
    const board = "room-0000001";
    const seeder = await seed(server, board, seededBoard(shapes));
    const clients: ClientSpec[] = [
      ...Array.from({ length: people }, (): ClientSpec => ({ kind: "joiner", board })),
      { kind: "probe", board: "probe-000001", hz: 20 },
    ];
    const query = compressed ? { ...options.query, z: "1" } : options.query;
    const crowd = await Crowd.start(server, clients, query);
    const cpuBefore = server.cpuSeconds();
    const bytesBefore = await server.metric("niro_sent_bytes_total");
    crowd.tell({ cmd: "measure" });
    const started = performance.now();
    await crowd.joined(120_000).catch(async (error: unknown) => {
      await crowd.kill();
      seeder.terminate();
      throw error;
    });
    const elapsed = (performance.now() - started) / 1000;
    const cpu = server.cpuSeconds() - cpuBefore;
    const bytes = (await server.metric("niro_sent_bytes_total")) - bytesBefore;
    const stats = await crowd.stop();
    seeder.terminate();
    return {
      scenario: `join-${people}x${shapes / 1000}k${compressed ? "-z" : ""}`,
      cpu: round((cpu / elapsed) * 100),
      rssMb: round(server.rssMb()),
      messagesOutPerSec: 0,
      mbOutPerSec: round(bytes / elapsed / 1024 / 1024),
      latencyP50: stats.join.quantile(0.5),
      latencyP99: stats.join.quantile(0.99),
      latencyMax: round(stats.join.max),
      probeP50: stats.probe.quantile(0.5),
      probeP99: stats.probe.quantile(0.99),
      receivedPerSec: 0,
      dropped: 0,
      join: {
        count: stats.join.count,
        p50: stats.join.quantile(0.5),
        p99: stats.join.quantile(0.99),
        max: round(stats.join.max),
        mbPerClient: round(bytes / people / 1024 / 1024),
      },
    };
  } finally {
    await server.stop();
  }
}

const scenarios: [string, () => Promise<Result>][] = [
  ["cursors-50", () => cursors(50, options)],
  ["cursors-100", () => cursors(100, options)],
  ["cursors-200", () => cursors(200, options)],
  ["rooms-40x5", () => cursors(5, options, 40)],
  ["drag-100x5", () => drag(100, 5, options)],
  ["drag-100x20", () => drag(100, 20, options)],
  ["join-30x10k", () => join(30, 10_000, options)],
  ["join-30x10k-z", () => join(30, 10_000, options, true)],
];

const results: Result[] = [];
const failures: { scenario: string; error: string }[] = [];
for (const [name, run] of scenarios) {
  if (options.only && !options.only.has(name)) continue;
  process.stdout.write(`${name}... `);
  try {
    const result = await run();
    results.push(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    // An overloaded server can fail a scenario outright: that's a result too.
    failures.push({ scenario: name, error: String(error) });
    console.log(`failed: ${error}`);
  }
}

const table = [
  "| Scenario | Server CPU % | RSS MB | Msgs out/s | MB out/s | Delivery p50 / p99 / max ms | Idle-board heartbeat p50 / p99 ms | Dropped |",
  "|---|---|---|---|---|---|---|---|",
  ...results.map(
    (r) =>
      `| ${r.scenario} | ${r.cpu} | ${r.rssMb} | ${r.messagesOutPerSec} | ${r.mbOutPerSec} | ${r.latencyP50} / ${r.latencyP99} / ${r.latencyMax} | ${r.probeP50} / ${r.probeP99} | ${r.dropped} |`,
  ),
  ...failures.map((f) => `| ${f.scenario} | failed: ${f.error} | | | | | | |`),
].join("\n");
console.log(`\n${table}\n`);
writeFileSync(
  "bench-server-results.json",
  `${JSON.stringify({ date: new Date().toISOString(), results, failures }, null, 2)}\n`,
);
