import { Simulation } from "@niro/netsim";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { AccessDenied, SyncClient } from "./client";
import { runScenario } from "./fuzz";
import {
  CloseCode,
  MessageType,
  ReadOnlyReason,
  syncStep1,
  syncStep2,
  syncUpdate,
} from "./protocol";
import {
  BEHIND_BYTES,
  CATCH_UP_CHECK_MS,
  CAUGHT_UP_BYTES,
  MAX_PENDING_BYTES,
  type Peer,
  PRESENCE_INTERVAL_MS,
  presenceInterval,
  type Role,
  Room,
} from "./room";
import type { Socket } from "./socket";
import { contentOf, presentIn, World } from "./testing";

describe("Room and SyncClient", () => {
  it("converge, and a late joiner catches up", () => {
    const world = new World(1);
    const a = world.client("a");
    const b = world.client("b");
    a.doc.getMap("m").set("x", 1);
    b.doc.getText("t").insert(0, "hi");
    world.sim.runUntilIdle();
    expect(contentOf(a.doc)).toBe(contentOf(b.doc));
    expect(a.client.status).toBe("online");

    const c = world.client("c");
    world.sim.runUntilIdle();
    expect(contentOf(c.doc)).toBe('{"m":{"x":1},"t":"hi"}');
  });

  it("merges edits made on both sides of a partition", () => {
    const world = new World(2);
    const a = world.client("a");
    const b = world.client("b");
    world.sim.runUntilIdle();
    world.net.isolate("a");
    world.sim.advance(3000);
    expect(a.client.status).not.toBe("online");
    a.doc.getText("t").insert(0, "offline ");
    b.doc.getText("t").insert(0, "online");
    world.sim.advance(1000);
    expect(b.doc.getText("t").toString()).toBe("online");

    world.net.heal();
    world.sim.runUntilIdle();
    for (const tab of [a, b])
      expect(tab.doc.getText("t").toString()).toMatch(/^(offline online|onlineoffline )$/);
    expect(contentOf(a.doc)).toBe(contentOf(b.doc));
  });

  it("restores the room from its clients after the server loses it", () => {
    const world = new World(3);
    const a = world.client("a");
    const b = world.client("b");
    a.doc.getMap("m").set("x", 1);
    world.sim.runUntilIdle();
    world.server.crash();
    b.doc.getMap("m").set("y", 2);
    world.sim.advance(2000);
    world.server.restart();
    world.sim.runUntilIdle();
    expect(world.server.room.doc.getMap("m").toJSON()).toEqual({ x: 1, y: 2 });
    expect(contentOf(a.doc)).toBe(contentOf(world.server.room.doc));
  });

  it("says when the room goes read-only, before a newcomer is caught up, and stops taking changes", () => {
    const world = new World(5);
    const a = world.client("a");
    a.doc.getMap("m").set("x", 1);
    world.sim.runUntilIdle();
    world.server.room.setReadOnly(ReadOnlyReason.Full);
    world.sim.runUntilIdle();
    expect(a.client.readOnly).toBe("full");

    const b = world.client("b");
    let readOnlyWhenOnline: string | null = null;
    b.client.subscribe((status) => {
      if (status === "online") readOnlyWhenOnline = b.client.readOnly;
    });
    world.sim.runUntilIdle();
    expect(readOnlyWhenOnline).toBe("full");

    a.doc.getMap("m").set("x", 2);
    world.sim.runUntilIdle();
    expect(world.server.room.doc.getMap("m").get("x")).toBe(1);
    expect(b.doc.getMap("m").get("x")).toBe(1);

    // A room that isn't read-only after a reconnect (the limit was raised) says nothing: writable again.
    world.server.crash();
    world.sim.advance(1000);
    world.server.restart();
    world.sim.runUntilIdle();
    expect(a.client.readOnly).toBeNull();
    expect(b.client.readOnly).toBeNull();
  });

  it("relays edits to viewers but refuses theirs", () => {
    const world = new World(4);
    const editor = world.client("editor");
    const viewer = world.client("viewer");
    editor.doc.getMap("m").set("x", 1);
    world.sim.runUntilIdle();
    expect(viewer.doc.getMap("m").get("x")).toBe(1);

    // A modified client could still send edits; the room must drop them.
    viewer.doc.getMap("m").set("x", 666);
    world.sim.runUntilIdle();
    expect(world.server.room.doc.getMap("m").get("x")).toBe(1);
    expect(editor.doc.getMap("m").get("x")).toBe(1);
    expect(world.server.room.stats.updatesRefused).toBeGreaterThan(0);
  });

  it("shows who is here, and forgets people who leave or when we disconnect", () => {
    const world = new World(5);
    const a = world.client("a");
    const b = world.client("b");
    world.sim.runUntilIdle();
    expect(presentIn(a.awareness)).toEqual([a.doc.clientID, b.doc.clientID]);

    b.awareness.setLocalStateField("cursor", { x: 10, y: 20 });
    world.sim.runUntilIdle();
    expect(a.awareness.getStates().get(b.doc.clientID)).toEqual({
      name: "b",
      cursor: { x: 10, y: 20 },
    });

    world.net.isolate("a");
    // Not runUntilIdle: a cut-off client keeps retrying.
    world.sim.advance(5000);
    // A disconnected client can't know who is still there, so it shows nobody.
    expect(presentIn(a.awareness)).toEqual([a.doc.clientID]);
    world.net.heal();
    world.sim.runUntilIdle();
    expect(presentIn(a.awareness)).toEqual([a.doc.clientID, b.doc.clientID]);

    b.destroy();
    world.sim.runUntilIdle();
    expect(presentIn(a.awareness)).toEqual([a.doc.clientID]);
  });
});

type FakePeer = Peer & { readonly sent: Uint8Array[]; closed: number | null };

/** A room with fake peers that record what they're sent. */
function roomWithPeers<const R extends readonly Role[]>(...roles: R) {
  const room = new Room();
  const peers = roles.map((role) => {
    const peer: FakePeer = {
      sent: [],
      closed: null,
      send: (data) => {
        peer.sent.push(data);
        return true;
      },
      close: (code) => {
        peer.closed = code;
      },
    };
    room.join(peer, role);
    return peer;
  });
  return { room, peers: peers as { [K in keyof R]: FakePeer } };
}

/** An awareness message for one client, encoded by hand. */
function presence(clientId: number, state: unknown, clock = 1): Uint8Array {
  const entries = encoding.createEncoder();
  encoding.writeVarUint(entries, 1);
  encoding.writeVarUint(entries, clientId);
  encoding.writeVarUint(entries, clock);
  encoding.writeVarString(entries, JSON.stringify(state));
  const message = encoding.createEncoder();
  encoding.writeVarUint(message, MessageType.Awareness);
  encoding.writeVarUint8Array(message, encoding.toUint8Array(entries));
  return encoding.toUint8Array(message);
}

describe("Room", () => {
  it("lets a connection speak for one presence, and a reconnect take it over", () => {
    const { room, peers } = roomWithPeers("edit", "view", "edit");
    const [a, b, aAgain] = peers;
    room.receive(a, presence(1, { name: "a" }));
    room.receive(b, presence(2, { name: "b" }));
    // A second id from the same connection is ignored.
    room.receive(b, presence(3, { name: "b again" }));
    expect(room.present()).toEqual([1, 2]);

    // a reconnects before the server notices its first connection died.
    room.receive(aAgain, presence(1, { name: "a" }, 2));
    room.leave(a);
    expect(room.presenceOf(1)).toEqual({ name: "a" });
    room.leave(aAgain);
    expect(room.present()).toEqual([2]);
    room.destroy();
  });

  it("closes a connection that sends malformed messages", () => {
    const { room, peers } = roomWithPeers("edit", "edit");
    const [a, b] = peers;
    room.receive(a, Uint8Array.of(MessageType.Sync, 2, 200)); // claims 200 bytes, has none
    room.receive(b, Uint8Array.of(MessageType.Sync, 9)); // no such sync message
    expect([a.closed, b.closed]).toEqual([1007, 1007]);
    expect(room.size).toBe(0);
    room.destroy();
  });

  it("answers heartbeats and ignores message types it doesn't know", () => {
    const { room, peers } = roomWithPeers("edit");
    const [a] = peers;
    a.sent.length = 0;
    room.receive(a, Uint8Array.of(MessageType.Heartbeat));
    room.receive(a, Uint8Array.of(42));
    expect(a.sent).toEqual([Uint8Array.of(MessageType.Heartbeat)]);
    expect(a.closed).toBeNull();
    room.destroy();
  });

  it("relays an editor's update to everyone else, not back to the sender", () => {
    const { room, peers } = roomWithPeers("edit", "view");
    const [a, viewer] = peers;
    a.sent.length = 0;
    viewer.sent.length = 0;
    const doc = new Y.Doc();
    doc.getMap("m").set("x", 1);
    room.receive(a, syncUpdate(Y.encodeStateAsUpdate(doc)));
    expect(room.doc.getMap("m").get("x")).toBe(1);
    room.flush();
    expect(a.sent).toEqual([]);
    expect(viewer.sent).toHaveLength(1);
    room.destroy();
  });

  it("sends an update back to its sender too when it completes edits the room was holding", () => {
    // Two edits by one person, the second built on the first, reach the
    // room out of order from two connections (a browser restored the second
    // from its own storage). The room holds the second until the first
    // arrives; then it applies both, and the first one's sender lacks the second.
    const { room, peers } = roomWithPeers("edit", "edit");
    const [a, b] = peers;
    const author = new Y.Doc();
    const updates: Uint8Array[] = [];
    author.on("update", (update: Uint8Array) => updates.push(update));
    author.getText("t").insert(0, "a");
    author.getText("t").insert(1, "b");
    const [first, second] = updates as [Uint8Array, Uint8Array];

    room.receive(a, syncUpdate(second));
    expect(room.doc.getText("t").toString()).toBe("");
    b.sent.length = 0;
    room.receive(b, syncUpdate(first));
    expect(room.doc.getText("t").toString()).toBe("ab");
    room.flush();

    const copy = new Y.Doc();
    Y.applyUpdate(copy, first);
    applySent(copy, b.sent);
    expect(copy.getText("t").toString()).toBe("ab");
    room.destroy();
  });
});

type SlowPeer = FakePeer & { full: boolean };

/** A room on a hand-cranked clock: batches go out when the test says. Peers can be `full`. */
function batchedRoom<const R extends readonly Role[]>(...roles: R) {
  let time = 0;
  const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
  const room = new Room({
    schedule: (delay, fn) => {
      const timer = { at: time + delay, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    now: () => time,
  });
  const advance = (ms: number) => {
    time += ms;
    for (const timer of timers.splice(0)) {
      if (timer.cancelled) continue;
      if (timer.at <= time) timer.fn();
      else timers.push(timer);
    }
  };
  const peers = roles.map((role) => {
    const peer: SlowPeer = {
      sent: [],
      closed: null,
      full: false,
      send: (data, droppable) => {
        if (droppable && peer.full) return false;
        peer.sent.push(data);
        return true;
      },
      close: (code) => {
        peer.closed = code;
      },
    };
    room.join(peer, role);
    peer.sent.length = 0;
    return peer;
  });
  return { room, peers: peers as { [K in keyof R]: SlowPeer }, advance };
}

/** The presence states in the awareness messages among `messages`, by client id. */
function presenceSent(messages: readonly Uint8Array[]): Map<number, unknown>[] {
  const batches: Map<number, unknown>[] = [];
  for (const message of messages) {
    const decoder = decoding.createDecoder(message);
    if (decoding.readVarUint(decoder) !== MessageType.Awareness) continue;
    const entries = decoding.createDecoder(decoding.readVarUint8Array(decoder));
    const batch = new Map<number, unknown>();
    for (let n = decoding.readVarUint(entries); n > 0; n--) {
      const id = decoding.readVarUint(entries);
      decoding.readVarUint(entries);
      batch.set(id, JSON.parse(decoding.readVarString(entries)));
    }
    batches.push(batch);
  }
  return batches;
}

describe("Room batching", () => {
  it("waits longer between presence batches the more people a room has", () => {
    expect([1, 2, 3, 11, 200].map(presenceInterval)).toEqual([0, 5, 10, 50, 50]);
    expect(presenceInterval(200)).toBe(PRESENCE_INTERVAL_MS);
  });

  it("sends presence at most once an interval, as one message of everything that changed", () => {
    const { room, peers, advance } = batchedRoom("edit", "edit", "view");
    const [a, b, watcher] = peers;
    expect(presenceInterval(3)).toBe(10);
    // Alone, a change goes out at once, and not back to its sender.
    room.receive(a, presence(1, { x: 0 }, 1));
    advance(0);
    expect(presenceSent(watcher.sent)).toEqual([new Map([[1, { x: 0 }]])]);
    expect(presenceSent(a.sent)).toEqual([]);

    // A stream: the next ones wait for the interval, and only the latest goes.
    advance(2);
    room.receive(a, presence(1, { x: 1 }, 2));
    room.receive(b, presence(2, { x: 9 }, 1));
    room.receive(a, presence(1, { x: 2 }, 3));
    advance(5);
    expect(presenceSent(watcher.sent)).toHaveLength(1);
    advance(5);
    const batches = presenceSent(watcher.sent);
    expect(batches).toHaveLength(2);
    expect(batches[1]).toEqual(
      new Map([
        [1, { x: 2 }],
        [2, { x: 9 }],
      ]),
    );
    // Changes from two people go to both: each gets its own back, which it ignores.
    expect(presenceSent(a.sent)).toEqual([batches[1]]);
    expect(room.stats.presenceBatches).toBe(2);
    room.destroy();
  });

  it("tells everyone, the one who left included, when presence goes", () => {
    const { room, peers, advance } = batchedRoom("edit", "view");
    const [a, watcher] = peers;
    room.receive(a, presence(1, { x: 0 }));
    advance(100);
    room.leave(a);
    advance(100);
    expect(presenceSent(watcher.sent).at(-1)).toEqual(new Map([[1, null]]));
    expect(room.present()).toEqual([]);
    room.destroy();
  });

  it("sends everyone's presence, and who left, to a connection that missed a batch while backed up", () => {
    const { room, peers, advance } = batchedRoom("edit", "edit", "edit", "view");
    const [a, b, c, slow] = peers;
    room.receive(a, presence(1, { x: 0 }));
    room.receive(b, presence(2, { x: 0 }));
    room.receive(c, presence(3, { x: 0 }));
    advance(100);
    slow.full = true;
    room.receive(a, presence(1, { x: 1 }, 2));
    room.leave(c);
    advance(100);
    slow.full = false;
    room.receive(b, presence(2, { x: 2 }, 2));
    advance(100);
    expect(presenceSent(slow.sent).at(-1)).toEqual(
      new Map([
        [1, { x: 1 }],
        [2, { x: 2 }],
        [3, null],
      ]),
    );
    room.destroy();
  });

  it("refuses presence that isn't JSON: one bad state would spoil every batch it's in", () => {
    const { room, peers } = batchedRoom("edit");
    const [a] = peers;
    const entries = encoding.createEncoder();
    encoding.writeVarUint(entries, 1);
    encoding.writeVarUint(entries, 1);
    encoding.writeVarUint(entries, 1);
    encoding.writeVarString(entries, "{not json");
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, MessageType.Awareness);
    encoding.writeVarUint8Array(message, encoding.toUint8Array(entries));
    room.receive(a, encoding.toUint8Array(message));
    expect(a.closed).toBe(1007);
    expect(room.present()).toEqual([]);
    room.destroy();
  });

  it("relays updates that arrive together as one message, merged", () => {
    const { room, peers, advance } = batchedRoom("edit", "edit", "view");
    const [a, b, watcher] = peers;
    const edit = (clientID: number, key: string) => {
      const doc = new Y.Doc();
      doc.clientID = clientID;
      doc.getMap("m").set(key, clientID);
      return syncUpdate(Y.encodeStateAsUpdate(doc));
    };
    room.receive(a, edit(10, "x"));
    room.receive(a, edit(11, "y"));
    advance(0);
    // All from one connection: it doesn't get them back.
    expect(a.sent).toEqual([]);
    expect(watcher.sent).toHaveLength(1);
    room.receive(a, edit(12, "z"));
    room.receive(b, edit(13, "w"));
    advance(0);
    // From two connections: everyone gets the batch, each sender its own edit back.
    expect(watcher.sent).toHaveLength(2);
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(2);
    const copy = new Y.Doc();
    applySent(copy, watcher.sent);
    expect(copy.getMap("m").toJSON()).toEqual({ x: 10, y: 11, z: 12, w: 13 });
    expect(room.stats.updateBatches).toBe(2);
    room.destroy();
  });
});

describe("Room slow connections", () => {
  /** A batched room whose last peer reports `queued.bytes` as its backlog. */
  const roomWithSlowPeer = <const R extends readonly Role[]>(...roles: R) => {
    const world = batchedRoom(...roles);
    const queued = { bytes: 0 };
    const slow = world.peers[world.peers.length - 1] as SlowPeer;
    slow.backlog = () => queued.bytes;
    return { ...world, slow, queued };
  };
  const bytesOf = (messages: readonly Uint8Array[]) =>
    messages.reduce((total, message) => total + message.length, 0);

  it("skips a connection that falls behind, then sends everything it missed as one update", () => {
    const { room, peers, slow, queued, advance } = roomWithSlowPeer("edit", "view", "view");
    const [author, fast] = peers;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    const m = doc.getMap("m");
    m.set("before", 0);
    advance(0);
    expect(slow.sent).toHaveLength(1);

    queued.bytes = BEHIND_BYTES + 1;
    for (let i = 0; i < 20; i++) {
      m.set(`k${i}`, i);
      advance(0);
    }
    expect(fast.sent).toHaveLength(21);
    expect(slow.sent).toHaveLength(1);
    advance(CATCH_UP_CHECK_MS);
    expect(slow.sent).toHaveLength(1);

    // Its queue empties: one update with all of it, the first skipped batch included.
    queued.bytes = CAUGHT_UP_BYTES;
    advance(CATCH_UP_CHECK_MS);
    expect(slow.sent).toHaveLength(2);
    const copy = new Y.Doc();
    applySent(copy, slow.sent);
    expect(copy.getMap("m").toJSON()).toEqual(m.toJSON());
    expect(room.stats.fellBehind).toBe(1);
    expect(room.stats.skippedBytes).toBe(bytesOf(fast.sent.slice(1)));
    expect(room.stats.catchUpBytes).toBe((slow.sent[1] as Uint8Array).length);

    // Caught up, it gets the next change as it happens.
    m.set("after", 1);
    advance(0);
    expect(slow.sent).toHaveLength(3);
    applySent(copy, slow.sent.slice(2));
    expect(copy.getMap("m").toJSON()).toEqual(m.toJSON());
    room.destroy();
  });

  it("sends one who missed a drag where the shape ended up, in fewer bytes than the drag", () => {
    const { room, peers, slow, queued, advance } = roomWithSlowPeer("edit", "view", "view");
    const [author, fast] = peers;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    const shape = new Y.Map<number>();
    doc.getMap("shapes").set("s1", shape);
    advance(0);
    queued.bytes = BEHIND_BYTES + 1;
    for (let x = 0; x < 100; x++) {
      doc.transact(() => {
        shape.set("x", x * 3.5);
        shape.set("y", x * 1.25);
      });
      advance(0);
    }
    queued.bytes = 0;
    advance(CATCH_UP_CHECK_MS);
    const copy = new Y.Doc();
    applySent(copy, slow.sent);
    expect(copy.getMap("shapes").toJSON()).toEqual({ s1: { x: 99 * 3.5, y: 99 * 1.25 } });
    const drag = bytesOf(fast.sent.slice(1));
    expect(room.stats.catchUpBytes).toBeLessThan(drag * 0.75);
    room.destroy();
  });

  it("gives everyone who fell behind with the same batch the same message, and its own edits still go out", () => {
    const { room, peers, slow, queued, advance } = roomWithSlowPeer("edit", "edit", "edit");
    const [author, other] = peers;
    other.backlog = () => queued.bytes;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    queued.bytes = BEHIND_BYTES + 1;
    doc.getMap("m").set("a", 1);
    advance(0);
    // The slow editor edits while behind: the others get it at once.
    const mine = new Y.Doc();
    mine.on("update", (update: Uint8Array) => room.receive(slow, syncUpdate(update)));
    mine.getMap("m").set("b", 2);
    advance(0);
    expect(author.sent).toHaveLength(1);
    doc.getMap("m").set("c", 3);
    advance(0);
    queued.bytes = 0;
    advance(CATCH_UP_CHECK_MS);
    expect(slow.sent).toHaveLength(1);
    expect(other.sent).toHaveLength(1);
    expect(slow.sent[0]).toBe(other.sent[0]);
    applySent(mine, slow.sent);
    expect(mine.getMap("m").toJSON()).toEqual({ a: 1, b: 2, c: 3 });
    expect(room.stats.fellBehind).toBe(2);
    room.destroy();
  });

  it("sends no cursors to a connection that is behind, and everyone's once it has caught up", () => {
    const { room, peers, slow, queued, advance } = roomWithSlowPeer("edit", "edit", "view");
    const [author, other] = peers;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    const cursor = (peer: Peer, clientId: number, clock: number, x: number) =>
      room.receive(peer, presence(clientId, { x }, clock));
    cursor(other, 2, 1, 0);
    advance(PRESENCE_INTERVAL_MS);
    expect(slow.sent).toHaveLength(1);

    queued.bytes = BEHIND_BYTES + 1;
    doc.getMap("m").set("a", 1);
    advance(0);
    // Behind: neither the update nor cursors, even with its queue below where cursors stop.
    queued.bytes = CAUGHT_UP_BYTES + 1;
    for (let clock = 2; clock < 10; clock++) {
      cursor(other, 2, clock, clock);
      advance(PRESENCE_INTERVAL_MS);
    }
    expect(slow.sent).toHaveLength(1);

    queued.bytes = 0;
    advance(CATCH_UP_CHECK_MS);
    // The update with what it missed, then everyone's presence as it is now.
    expect(slow.sent).toHaveLength(3);
    const copy = new Y.Doc();
    applySent(copy, slow.sent.slice(1, 2));
    expect(copy.getMap("m").toJSON()).toEqual({ a: 1 });
    expect(presenceSent(slow.sent.slice(2))).toEqual([new Map([[2, { x: 9 }]])]);
    room.destroy();
  });

  it("encodes at most a few catch-ups at a time, the longest-waiting first", () => {
    const { room, peers, advance } = batchedRoom("edit", "view", "view", "view", "view");
    const [author, ...watchers] = peers;
    const backlog = watchers.map(() => 0);
    watchers.forEach((watcher, i) => {
      watcher.backlog = () => backlog[i] as number;
    });
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    // Each falls behind with a different batch, so each needs a catch-up of its own.
    for (let i = 0; i < watchers.length; i++) {
      backlog[i] = BEHIND_BYTES + 1;
      doc.getMap("m").set(`k${i}`, i);
      advance(1);
    }
    backlog.fill(0);
    const before = watchers.map((watcher) => watcher.sent.length);
    const caughtUp = () =>
      watchers.map((watcher, i) => watcher.sent.length > (before[i] as number));
    advance(CATCH_UP_CHECK_MS);
    expect(caughtUp()).toEqual([true, true, false, false]);
    advance(CATCH_UP_CHECK_MS);
    expect(caughtUp()).toEqual([true, true, true, true]);
    for (const watcher of watchers) {
      const copy = new Y.Doc();
      applySent(copy, watcher.sent);
      expect(copy.getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
    }
    room.destroy();
  });

  it("stops looking once nobody is behind, and when the room closes", () => {
    const { room, peers, slow, queued, advance } = roomWithSlowPeer("edit", "view");
    const [author] = peers;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author, syncUpdate(update)));
    queued.bytes = BEHIND_BYTES + 1;
    doc.getMap("m").set("a", 1);
    advance(0);
    room.leave(slow);
    advance(CATCH_UP_CHECK_MS);
    doc.getMap("m").set("b", 2);
    advance(0);
    queued.bytes = 0;
    advance(CATCH_UP_CHECK_MS * 10);
    expect(slow.sent).toHaveLength(0);
    room.destroy();
  });
});

describe("Room whole board", () => {
  /** The document a client with nothing would have after reading `sent`. */
  const caughtUp = (sent: readonly Uint8Array[]) => {
    const doc = new Y.Doc();
    for (const message of sent) {
      const decoder = decoding.createDecoder(message);
      if (decoding.readVarUint(decoder) !== MessageType.Sync) continue;
      if (decoding.readVarUint(decoder) === 0) continue; // a step 1 carries a state vector
      Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
    }
    return doc;
  };
  const nothing = syncStep1(new Y.Doc());

  /** A room whose author has written `count` keys. */
  const roomWith = (count: number, ...roles: Role[]) => {
    const { room, peers } = roomWithPeers("edit", ...roles);
    const [author, ...others] = peers;
    const doc = new Y.Doc();
    doc.on("update", (update: Uint8Array) => room.receive(author as SlowPeer, syncUpdate(update)));
    for (let i = 0; i < count; i++) doc.getMap("m").set(`k${i}`, `value ${i}`);
    for (const peer of others) peer.sent.length = 0;
    return { room, doc, others };
  };

  it("encodes the board once for everyone who arrives with nothing, and sends what changed since after it", () => {
    const { room, doc, others } = roomWith(100, "view", "view", "view");
    const [first, second, third] = others as [FakePeer, FakePeer, FakePeer];
    room.receive(first, nothing);
    room.receive(second, nothing);
    expect(second.sent).toHaveLength(1);
    expect(second.sent[0]).toBe(first.sent[0]);

    doc.getMap("m").set("late", 1);
    room.flush();
    third.sent.length = 0;
    room.receive(third, nothing);
    // The same board, then one update with what changed.
    expect(third.sent).toHaveLength(2);
    expect(third.sent[0]).toBe(first.sent[0]);
    for (const peer of [first, second, third])
      expect(caughtUp(peer.sent).getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
    expect(room.stats.wholeBoardEncoded).toBe(1);
    expect(room.stats.wholeBoardReused).toBe(2);
    room.destroy();
  });

  it("encodes it again once what changed since is a quarter of its size", () => {
    const { room, doc, others } = roomWith(100, "view", "view");
    const [first, second] = others as [FakePeer, FakePeer];
    room.receive(first, nothing);
    for (let i = 0; i < 40; i++) doc.getMap("m").set(`k${i}`, `changed ${i}`);
    room.receive(second, nothing);
    expect(second.sent).toHaveLength(1);
    expect(second.sent[0]).not.toBe(first.sent[0]);
    expect(caughtUp(second.sent).getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
    expect(room.stats.wholeBoardEncoded).toBe(2);
    room.destroy();
  });

  it("answers a connection's step 1 only once", () => {
    const { room, others } = roomWith(100, "view");
    const [viewer] = others as [FakePeer];
    room.receive(viewer, nothing);
    room.receive(viewer, syncStep1(new Y.Doc()));
    room.receive(viewer, nothing);
    expect(viewer.sent).toHaveLength(1);
    expect(room.stats.wholeBoardEncoded).toBe(1);
    expect(room.stats.wholeBoardReused).toBe(0);
    room.destroy();
  });

  it("sends a client that has some of the board only what it lacks", () => {
    const { room, doc, others } = roomWith(100, "view");
    const [returning] = others as [FakePeer];
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    doc.getMap("m").set("new", 1);
    room.receive(returning, syncStep1(copy));
    expect(returning.sent).toHaveLength(1);
    expect((returning.sent[0] as Uint8Array).length).toBeLessThan(100);
    Y.applyUpdate(copy, caughtUpUpdate(returning.sent[0] as Uint8Array));
    expect(copy.getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
    expect(room.stats.wholeBoardEncoded).toBe(0);
    room.destroy();
  });
});

/** The update in a sync step 2 or update message. */
function caughtUpUpdate(message: Uint8Array): Uint8Array {
  const decoder = decoding.createDecoder(message);
  decoding.readVarUint(decoder);
  decoding.readVarUint(decoder);
  return decoding.readVarUint8Array(decoder);
}

describe("Room limits", () => {
  it("closes a connection whose updates pile up waiting for ones that never arrive", () => {
    const { room, peers } = roomWithPeers("edit", "edit");
    const [a, b] = peers;
    // Each update is built on an edit the room never gets, so it's held.
    const held = (i: number) => {
      const author = new Y.Doc();
      author.clientID = 1000 + i;
      const map = author.getMap("m");
      map.set("first", 1);
      const before = Y.encodeStateVector(author);
      map.set("big", "x".repeat(256 * 1024));
      return syncUpdate(Y.encodeStateAsUpdate(author, before));
    };
    let i = 0;
    while (a.closed === null && i < 64) room.receive(a, held(i++));
    expect(i * 256 * 1024).toBeGreaterThanOrEqual(MAX_PENDING_BYTES);
    expect(i).toBeLessThan(64);
    expect(a.closed).toBe(1007);
    expect(room.doc.store.pendingStructs).toBeNull();
    // The others carry on.
    const doc = new Y.Doc();
    doc.getMap("m").set("x", 1);
    room.receive(b, syncUpdate(Y.encodeStateAsUpdate(doc)));
    expect(room.doc.getMap("m").get("x")).toBe(1);
    expect(b.closed).toBeNull();
    room.destroy();
  });
});

/** Applies the document updates among `messages` to `doc`. */
function applySent(doc: Y.Doc, messages: readonly Uint8Array[]): void {
  for (const message of messages) {
    const decoder = decoding.createDecoder(message);
    if (decoding.readVarUint(decoder) !== MessageType.Sync) continue;
    decoding.readVarUint(decoder); // step 2 or update: both carry an update
    Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
  }
}

/** A socket that opens and then hears nothing, like a connection to a frozen server. */
function silentSocket(sim: Simulation) {
  const socket = {
    sent: 0,
    closed: false as boolean,
    send() {
      socket.sent++;
    },
    close() {
      socket.closed = true;
    },
    onopen: null as (() => void) | null,
    onmessage: null as ((data: Uint8Array) => void) | null,
    onclose: null as ((code: number) => void) | null,
  } satisfies Socket & { sent: number; closed: boolean };
  sim.schedule(10, () => socket.onopen?.());
  return socket;
}

describe("SyncClient connection handling", () => {
  const setup = (sim: Simulation, connect: () => Socket, heartbeatMs = 0) => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const client = new SyncClient({
      doc,
      awareness,
      connect,
      schedule: (delay, fn) => sim.schedule(delay, fn),
      random: () => 0.5,
      heartbeatMs,
    });
    const done = () => {
      client.destroy();
      awareness.destroy();
    };
    return { client, done };
  };

  it("gives up on a connection that has gone silent, and reconnects", () => {
    const sim = new Simulation(1);
    const sockets: ReturnType<typeof silentSocket>[] = [];
    const { done } = setup(
      sim,
      () => {
        const socket = silentSocket(sim);
        sockets.push(socket);
        return socket;
      },
      1000,
    );
    sim.advance(3500);
    expect(sockets[0]?.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    done();
  });

  it("stops for good when access is denied", () => {
    const sim = new Simulation(1);
    let attempts = 0;
    const { client, done } = setup(sim, () => {
      attempts++;
      throw new AccessDenied("bad link");
    });
    sim.advance(60_000);
    expect(client.status).toBe("denied");
    expect(attempts).toBe(1);
    done();
  });

  it("backs off further after each failure, up to a ceiling", () => {
    const sim = new Simulation(1);
    const attempts: number[] = [];
    const { client, done } = setup(sim, () => {
      attempts.push(sim.now);
      throw new Error("network down");
    });
    sim.advance(120_000);
    expect(client.status).toBe("offline");
    const gaps = attempts.slice(1).map((t, i) => t - (attempts[i] as number));
    // random() is 0.5, so each wait is 3/4 of the ceiling: 375, 750, 1500 ... then 11,250.
    expect(gaps.slice(0, 3)).toEqual([375, 750, 1500]);
    expect(Math.max(...gaps)).toBe(11_250);
    done();
  });

  it("says the server is busy when it turns the connection away, and retries more slowly", () => {
    const sim = new Simulation(1);
    const attempts: number[] = [];
    const statuses: string[] = [];
    let busy = true;
    const { client, done } = setup(sim, () => {
      attempts.push(sim.now);
      const socket = silentSocket(sim);
      // Opened, then closed with why, as the realtime server turns people away.
      sim.schedule(20, () => {
        if (busy) socket.onclose?.(CloseCode.Busy);
        else socket.onmessage?.(syncStep2(Y.encodeStateAsUpdate(new Y.Doc())));
      });
      return socket;
    });
    client.subscribe((status) => statuses.push(status));
    sim.advance(30_000);
    expect(client.status).toBe("busy");
    // It stays "busy" while trying again, rather than flickering through "connecting".
    expect(statuses.filter((status) => status !== "busy")).toEqual([]);
    const gaps = attempts.slice(1).map((t, i) => t - (attempts[i] as number));
    // Each wait is 3/4 of the ceiling, starting from the fourth attempt's: 3,000, then 6,000.
    expect(gaps.slice(0, 2)).toEqual([3_020, 6_020]);

    busy = false;
    sim.advance(15_000);
    expect(client.status).toBe("online");
    done();
  });
});

describe("Room and SyncClient fuzz", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 1000);

  it("replays a seed exactly", async () => {
    const trace = async (seed: number) => {
      const lines: string[] = [];
      const result = await runScenario(seed, (line) => lines.push(line));
      return { result, lines };
    };
    expect(await trace(7)).toEqual(await trace(7));
  });

  const name = `converges, loses no edit, stores everything and shows the right presence, over ${seeds} random runs`;
  it(name, { timeout: Math.max(10_000, seeds * 50) }, async () => {
    const failures: { seed: number; violations: readonly string[] }[] = [];
    let faults = 0;
    for (let seed = 1; seed <= seeds && failures.length < 3; seed++) {
      const result = await runScenario(seed);
      faults += result.faults;
      if (result.violations.length > 0) failures.push({ seed, violations: result.violations });
    }
    // Replay a failing seed with runScenario(seed, console.log).
    expect(failures).toEqual([]);
    expect(faults).toBeGreaterThan(seeds);
  });
});
