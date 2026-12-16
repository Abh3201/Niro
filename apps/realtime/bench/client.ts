/**
 * Load-test clients, run in worker threads so they don't steal the event
 * loop of the server they measure (that runs in a process of its own).
 *
 * - cursor:  a person moving their mouse: presence at `hz`, no Y.Doc. Those
 *            with `measure` also time everyone else's cursors.
 * - dragger: a person dragging a shape: a Yjs update at `hz`.
 * - watcher: a person watching: a real Y.Doc, timing each drag it sees.
 * - listener: a person watching, without a Y.Doc: counts what arrives. Cheap,
 *            so a few watchers and many listeners load the server like a
 *            crowd of watchers without the clients running out of CPU first.
 * - joiner:  a first visit: asks for the whole board, times the answer.
 * - probe:   heartbeats on a board of its own, timing the server's replies.
 *
 * Every timed message carries the time it was sent; threads share
 * `performance.timeOrigin + performance.now()`, so the difference on
 * arrival is the delivery time.
 */
import { parentPort, workerData } from "node:worker_threads";
import { issueToken } from "@niro/sync/auth";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebSocket } from "ws";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { Histogram } from "./histogram";
import {
  AWARENESS,
  awarenessMessage,
  emptyStep1,
  emptyStep2,
  HEARTBEAT,
  plain,
  readMessage,
  STEP1,
  STEP2,
  SYNC,
} from "./protocol";

export type ClientSpec =
  | { kind: "cursor"; board: string; hz: number; measure: boolean }
  | { kind: "dragger"; board: string; hz: number }
  | { kind: "watcher"; board: string }
  | { kind: "listener"; board: string }
  | { kind: "joiner"; board: string }
  | { kind: "probe"; board: string; hz: number };

export interface WorkerConfig {
  url: string;
  secret: string;
  clients: ClientSpec[];
  /** Extra query parameters for the WebSocket URL. */
  query?: Record<string, string>;
}

export type ToWorker = { cmd: "measure" } | { cmd: "join" } | { cmd: "stop" };

export interface WorkerStats {
  latency: Uint32Array;
  probe: Uint32Array;
  join: Uint32Array;
  messages: number;
  bytes: number;
  sent: number;
  closed: number;
  errors: number;
}

export type FromWorker =
  | { event: "ready" }
  | { event: "joined" }
  | ({ event: "stats" } & WorkerStats);

const now = () => performance.timeOrigin + performance.now();

if (parentPort) run(workerData as WorkerConfig);

function run(config: WorkerConfig): void {
  const port = parentPort;
  if (!port) return;
  const latency = new Histogram();
  const probe = new Histogram();
  const join = new Histogram();
  const totals = { messages: 0, bytes: 0, sent: 0, closed: 0, errors: 0 };
  let measuring = false;
  let stopping = false;
  const timers: ReturnType<typeof setInterval>[] = [];
  const sockets: WebSocket[] = [];
  let ready = 0;
  const joiners: ClientSpec[] = [];
  let joined = 0;

  const open = (spec: ClientSpec): WebSocket => {
    const role =
      spec.kind === "watcher" || spec.kind === "listener" || spec.kind === "probe"
        ? "view"
        : "edit";
    const query = new URLSearchParams({
      v: "1",
      board: spec.board,
      token: issueToken(config.secret, spec.board, role),
      ...config.query,
    });
    const ws = new WebSocket(`${config.url}/ws?${query}`, { perMessageDeflate: false });
    ws.binaryType = "nodebuffer";
    ws.on("error", () => {
      totals.errors++;
    });
    ws.on("close", () => {
      if (!stopping) totals.closed++;
    });
    sockets.push(ws);
    return ws;
  };
  const send = (ws: WebSocket, data: Uint8Array) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(data);
    if (measuring) totals.sent++;
  };
  const counted = (data: Buffer) => {
    if (!measuring) return;
    totals.messages++;
    totals.bytes += data.length;
  };
  const isReady = () => {
    ready++;
    if (ready === config.clients.length - joiners.length) port.postMessage({ event: "ready" });
  };

  // Lean clients: answer the handshake with "nothing", then just count and time.
  const lean = (spec: ClientSpec, onOnline: (ws: WebSocket) => void) => {
    const ws = open(spec);
    let online = false;
    const myId = Math.floor(Math.random() * 2 ** 31);
    ws.on("open", () => send(ws, emptyStep1()));
    ws.on("message", (data: Buffer) => {
      counted(data);
      const message = readMessage(data);
      if (message.type === SYNC && message.syncType === STEP1) send(ws, emptyStep2());
      else if (message.type === SYNC && message.syncType === STEP2 && !online) {
        online = true;
        onOnline(ws);
      } else if (
        message.type === AWARENESS &&
        measuring &&
        spec.kind === "cursor" &&
        spec.measure
      ) {
        const at = now();
        for (const { clientId, json } of message.states ?? []) {
          if (clientId === myId || json === "null") continue;
          const t = (JSON.parse(json) as { t?: number }).t;
          if (typeof t === "number") latency.record(at - t);
        }
      } else if (message.type === HEARTBEAT && spec.kind === "probe") {
        // Not timed here: see the probe below.
      }
    });
    return { ws, myId };
  };

  for (const spec of config.clients) {
    if (spec.kind === "listener") {
      lean(spec, () => isReady());
    } else if (spec.kind === "cursor") {
      const client = lean(spec, (ws) => {
        isReady();
        let clock = 0;
        let x = Math.random() * 1000;
        const user = { name: "Load Tester", color: "#0369a1" };
        timers.push(
          setInterval(() => {
            x += 3;
            send(
              ws,
              awarenessMessage(client.myId, ++clock, {
                user,
                cursor: { x, y: x / 2 },
                view: { x: 0, y: 0, w: 1600, h: 900 },
                selection: [],
                t: now(),
              }),
            );
          }, 1000 / spec.hz),
        );
      });
    } else if (spec.kind === "probe") {
      const ws = open(spec);
      let sentAt = 0;
      ws.on("open", () => send(ws, emptyStep1()));
      ws.on("message", (data: Buffer) => {
        const message = readMessage(data);
        if (message.type === SYNC && message.syncType === STEP1) send(ws, emptyStep2());
        else if (message.type === SYNC && message.syncType === STEP2 && sentAt === 0) {
          isReady();
          sentAt = -1;
          timers.push(
            setInterval(() => {
              if (sentAt > 0) return; // still waiting for the last one
              sentAt = now();
              ws.send(Uint8Array.of(HEARTBEAT));
            }, 1000 / spec.hz),
          );
        } else if (message.type === HEARTBEAT && sentAt > 0) {
          if (measuring) probe.record(now() - sentAt);
          sentAt = -1;
        }
      });
    } else if (spec.kind === "dragger" || spec.kind === "watcher") {
      const ws = open(spec);
      const doc = new Y.Doc();
      const shapes = doc.getMap<Y.Map<unknown>>("shapes");
      let online = false;
      const origin = Symbol("server");
      doc.on("update", (update: Uint8Array, from: unknown) => {
        if (from === origin) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, SYNC);
        sync.writeUpdate(encoder, update);
        send(ws, encoding.toUint8Array(encoder));
      });
      ws.on("open", () => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, SYNC);
        sync.writeSyncStep1(encoder, doc);
        send(ws, encoding.toUint8Array(encoder));
      });
      ws.on("message", (data: Buffer) => {
        counted(data);
        const decoder = decoding.createDecoder(plain(data));
        if (decoding.readVarUint(decoder) !== SYNC) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, SYNC);
        const type = sync.readSyncMessage(decoder, encoder, doc, origin);
        if (encoding.length(encoder) > 1) send(ws, encoding.toUint8Array(encoder));
        if (type === STEP2 && !online) {
          online = true;
          isReady();
          if (spec.kind === "dragger") {
            const id = `drag-${Math.floor(Math.random() * 2 ** 31)}`;
            const shape = new Y.Map<unknown>();
            doc.transact(() => {
              shapes.set(id, shape);
              shape.set("type", "rectangle");
              shape.set("x", 0);
              shape.set("y", 0);
            });
            let x = 0;
            timers.push(
              setInterval(() => {
                x += 2;
                doc.transact(() => {
                  shape.set("x", x);
                  shape.set("y", x / 2);
                  shape.set("t", now());
                });
              }, 1000 / spec.hz),
            );
          }
        }
      });
      if (spec.kind === "watcher") {
        shapes.observeDeep((events) => {
          if (!measuring) return;
          const at = now();
          for (const event of events) {
            if (!(event instanceof Y.YMapEvent) || !event.keysChanged.has("t")) continue;
            const t = event.target.get("t");
            if (typeof t === "number") latency.record(at - t);
          }
        });
      }
    } else {
      joiners.push(spec);
    }
  }
  if (joiners.length === config.clients.length) port.postMessage({ event: "ready" });

  port.on("message", (message: ToWorker) => {
    if (message.cmd === "measure") measuring = true;
    else if (message.cmd === "join") {
      if (joiners.length === 0) port.postMessage({ event: "joined" });
      for (const spec of joiners) {
        const ws = open(spec);
        let openedAt = 0;
        ws.on("open", () => {
          openedAt = now();
          send(ws, emptyStep1());
        });
        ws.on("message", (data: Buffer) => {
          totals.messages++;
          totals.bytes += data.length;
          const message = readMessage(data);
          if (message.type === SYNC && message.syncType === STEP1) send(ws, emptyStep2());
          else if (message.type === SYNC && message.syncType === STEP2) {
            join.record(now() - openedAt);
            ws.close();
            if (++joined === joiners.length) port.postMessage({ event: "joined" });
          }
        });
      }
    } else if (message.cmd === "stop") {
      stopping = true;
      measuring = false;
      for (const timer of timers) clearInterval(timer);
      for (const ws of sockets) ws.terminate();
      const stats: FromWorker = {
        event: "stats",
        latency: latency.counts,
        probe: probe.counts,
        join: join.counts,
        ...totals,
      };
      port.postMessage(stats);
    }
  });
}
