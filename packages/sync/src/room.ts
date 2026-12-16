import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { mergeMany } from "./merge";
import {
  CloseCode,
  HEARTBEAT,
  MessageType,
  readOnlyMessage,
  syncStep1,
  syncStep2,
  syncUpdate,
} from "./protocol";
import { defaultSchedule, type Schedule } from "./schedule";

export type Role = "edit" | "view";

/** One connection to a room, as the room sees it. */
export interface Peer {
  /**
   * `droppable` marks messages that may be skipped when the peer is behind
   * (cursors: the next one replaces them). Document updates never are.
   * Returns whether it was sent: false when it was skipped.
   */
  send(data: Uint8Array, droppable: boolean): boolean;
  close(code: number, reason: string): void;
  /**
   * Bytes queued for this connection and not yet sent, when the transport
   * knows. A connection with more than `BEHIND_BYTES` queued gets no more
   * document updates until it has caught up; then it gets what it missed.
   */
  backlog?(): number;
}

/**
 * A connection with more queued than this (a phone on a slow network, on a
 * busy board) gets no more document updates, nor cursors, for now. Once
 * its queue is down to `CAUGHT_UP_BYTES`, it gets everything it missed as
 * one update, encoded from the room's document: that leaves out the
 * content of values overwritten meanwhile, which during a drag is half the
 * bytes of the updates it replaces. Then everyone's presence, as it is.
 *
 * Simulated, a phone on a 400 kbit/s link watching 20 people drag on a
 * 10,000-shape board: sent everything, it fell 24 s behind in the first
 * minute and kept falling, while the server queued 1.7 MB for it. Like
 * this it stays about 3 s behind, and the server queues at most 67 KB
 * (docs/decisions/0019-slow-and-busy-connections.md).
 * Lower thresholds keep it closer, but catch up more often, and each
 * catch-up carries the board's whole delete set (about 12 KB there).
 */
export const BEHIND_BYTES = 64 * 1024;
/** See `BEHIND_BYTES`. */
export const CAUGHT_UP_BYTES = 16 * 1024;
/** How often a room looks whether connections that fell behind have caught up. */
export const CATCH_UP_CHECK_MS = 100;
/**
 * Most catch-ups a room encodes at each look: about 3 ms each on a
 * 10,000-shape board, so at most 6% of a core however many connections are
 * slow, or make themselves slow. Those that fell behind together share
 * one; the rest wait for the next look, the longest-waiting first.
 */
export const MAX_CATCH_UP_ENCODES = 2;

/** Largest awareness state accepted, as JSON characters. A cursor and a selection fit easily. */
const MAX_AWARENESS_STATE = 16 * 1024;

/**
 * Most bytes of updates the room holds while they wait for something they
 * depend on. Held updates fire no "update" event, so nothing else counts
 * them against the board's size limit; without this cap, a client could
 * grow the server's memory without end by sending edits built on edits
 * that never arrive. Real catch-ups carry their dependencies and hold
 * little or nothing.
 */
export const MAX_PENDING_BYTES = 2 * 1024 * 1024;

/**
 * Presence goes out at most this often, as one message with everything
 * that changed since the last. Browsers send cursors at 20 Hz, so in a big
 * room this turns N people's cursors from N² messages a second into 20 N,
 * for at most one interval of delay.
 */
export const PRESENCE_INTERVAL_MS = 50;

/**
 * The interval in a room of `members` connections. Batching saves the
 * most where a change goes to many; in a small room it would only add
 * delay. So the interval grows by 5 ms for each other connection, up to
 * `PRESENCE_INTERVAL_MS` from 11 on. Each connection gets at most
 * 1000 / interval presence messages a second: a room of up to 11 sends
 * at most 400 a second in all, a bigger one 20 a second to each.
 */
export function presenceInterval(members: number): number {
  return Math.min(PRESENCE_INTERVAL_MS, 5 * Math.max(0, members - 1));
}

/**
 * A presence state nobody has renewed for this long is dropped. Browsers
 * renew theirs every 15 s (y-protocols' awareness does), so only one that
 * froze or lost its timers goes: what y-protocols itself does on a server.
 */
export const PRESENCE_TIMEOUT_MS = 30_000;

interface Member {
  readonly role: Role;
  /** The awareness client id this connection speaks for, once it has said. */
  clientId: number | null;
  /** A presence batch was skipped for this peer: it gets everyone's at the next one. */
  missedPresence: boolean;
  /**
   * While this connection is behind (`BEHIND_BYTES`): a state vector it is
   * known to have. It gets no updates meanwhile, and everything since this
   * once it has caught up.
   */
  behind: Uint8Array | null;
  /** When it fell behind, on the room's clock: the longest-waiting catch up first. */
  behindAt: number;
  /** Its step 1 has been answered: a connection catches up once, as it opens. */
  answered: boolean;
}

/** The whole board, encoded once for everyone who arrives with nothing, and what changed since. */
interface WholeBoard {
  /** A sync step 2 with the whole board. */
  readonly message: Uint8Array;
  /** Updates applied since `message` was encoded. */
  readonly since: Uint8Array[];
  sinceBytes: number;
  /** `since` as one update message, once someone needed it. */
  sinceMessage: Uint8Array | null;
}

interface PresenceEntry {
  /** y-protocols' clock: each new state from a client has a higher one. */
  clock: number;
  /** The state as its client sent it, JSON, or null once the client has gone. */
  json: string | null;
  /** When it was last set or renewed (`Date.now()`), for the timeout. */
  renewedAt: number;
}

export interface RoomOptions {
  /**
   * Timer for batching what the room sends: a delay of 0 means "once the
   * messages that arrived together have been handled". Injectable, with
   * `now`, so tests run in virtual time. Returns a cancel function.
   */
  schedule?: Schedule;
  /** Milliseconds, on the clock `schedule` runs on. */
  now?: () => number;
  /** The board as stored: updates to start from, in any order. */
  state?: readonly Uint8Array[];
}

/**
 * Everyone editing one board: the server's copy of the document and of
 * everyone's presence. Transport-agnostic: the realtime server feeds it
 * WebSocket messages, and tests feed it the simulated network.
 *
 * - Joining starts the two-step sync: the room sends its state vector
 *   (step 1); the client answers with what the room is missing (step 2) and
 *   sends its own state vector, which the room answers the same way.
 * - Every update an editor sends is applied and relayed to everyone else
 *   (see `receiveSync` for when its sender gets it back too). Updates that
 *   arrive together (the event loop handled them in one turn) go out
 *   merged, as one message per connection instead of one per update.
 *   Updates from view-only connections are dropped, and so is every update
 *   once the room is read-only (`setReadOnly`).
 * - A connection too far behind to take more (`BEHIND_BYTES`) is skipped,
 *   and gets everything it missed as one update once it has caught up.
 * - Presence is relayed but never touches the document. It goes out in
 *   batches (`presenceInterval`), each state as its client wrote it:
 *   the room checks it is JSON but never re-encodes it.
 */
export class Room {
  readonly doc = new Y.Doc();
  readonly stats = {
    updatesApplied: 0,
    updatesRefused: 0,
    /** Messages of document updates sent out, each to every connection. */
    updateBatches: 0,
    /** Messages of presence sent out, each to every connection. */
    presenceBatches: 0,
    /** Times the whole board was encoded for someone arriving with nothing. */
    wholeBoardEncoded: 0,
    /** Times such an encoding was sent again rather than made again. */
    wholeBoardReused: 0,
    /** Times a connection fell behind and stopped getting updates (`BEHIND_BYTES`). */
    fellBehind: 0,
    /** Bytes of update messages not sent to connections that were behind. */
    skippedBytes: 0,
    /** Bytes of the updates they got instead, with everything they missed, once caught up. */
    catchUpBytes: 0,
  };
  private readonly members = new Map<Peer, Member>();
  private readOnlyReason: string | null = null;
  private readonly schedule: Schedule;
  private readonly now: () => number;

  private whole: WholeBoard | null = null;

  /** Updates applied but not yet relayed, and the connection each came from. */
  private outbox: { update: Uint8Array; origin: unknown }[] = [];
  private cancelRelay: (() => void) | null = null;
  /** Set while connections are behind: the next look at whether they have caught up. */
  private cancelCatchUp: (() => void) | null = null;

  private readonly presence = new Map<number, PresenceEntry>();
  /** Clients whose presence changed since the last batch. */
  private readonly changed = new Set<number>();
  private cancelPresence: (() => void) | null = null;
  /** When the last presence batch went out, for spacing them. */
  private lastPresenceAt = Number.NEGATIVE_INFINITY;
  private readonly expiry: ReturnType<typeof setInterval>;
  private destroyed = false;

  constructor(options: RoomOptions = {}) {
    this.schedule = options.schedule ?? defaultSchedule;
    this.now = options.now ?? (() => performance.now());
    if (options.state && options.state.length > 0) {
      const state = options.state;
      // Applied one by one, in one transaction, before anything listens.
      // Merging them first (Y.mergeUpdates) decodes and encodes the whole
      // board once more, and with a listener Yjs encodes it once more again,
      // for an "update" event nobody needs: loading a 10,000-shape board
      // with 99 updates after its snapshot took 405 ms that way, 181 ms this one.
      this.doc.transact(() => {
        for (const update of state) Y.applyUpdate(this.doc, update);
      });
    }
    this.doc.on("update", this.queueUpdate);
    // Real time, like y-protocols' own timeout: in a test's virtual time
    // nothing renews presence, so nothing should expire it either.
    this.expiry = setInterval(this.expirePresence, PRESENCE_TIMEOUT_MS / 6);
    (this.expiry as { unref?: () => void }).unref?.();
  }

  get size(): number {
    return this.members.size;
  }

  /** Why the room takes no more changes, or null while it does. */
  get readOnly(): string | null {
    return this.readOnlyReason;
  }

  /** The awareness client ids with a presence state, sorted. */
  present(): number[] {
    const ids: number[] = [];
    for (const [id, entry] of this.presence) if (entry.json !== null) ids.push(id);
    return ids.sort((a, b) => a - b);
  }

  /** A client's presence state, parsed, or undefined when it has none. */
  presenceOf(clientId: number): unknown {
    const json = this.presence.get(clientId)?.json;
    return json == null ? undefined : JSON.parse(json);
  }

  /**
   * Stops taking changes from anyone and tells everyone why, now and as
   * they join. For limits: refusing every update after the one that crossed
   * the line keeps all copies equal, where refusing single updates wouldn't.
   */
  setReadOnly(reason: string): void {
    if (this.readOnlyReason !== null) return;
    this.readOnlyReason = reason;
    // Whatever was applied before the line goes out before the news.
    this.relay();
    const message = readOnlyMessage(reason);
    for (const peer of this.members.keys()) peer.send(message, false);
  }

  join(peer: Peer, role: Role): void {
    // What was applied before this peer joined reaches it through the
    // handshake; relayed as well, it would arrive twice.
    this.relay();
    const member: Member = {
      role,
      clientId: null,
      missedPresence: false,
      behind: null,
      behindAt: 0,
      answered: false,
    };
    this.members.set(peer, member);
    // Before step 1, so the client knows by the time it's caught up.
    if (this.readOnlyReason !== null) peer.send(readOnlyMessage(this.readOnlyReason), false);
    peer.send(syncStep1(this.doc), false);
    const everyone = this.presenceMessage("present");
    if (everyone && !peer.send(everyone, true)) member.missedPresence = true;
  }

  receive(peer: Peer, data: Uint8Array): void {
    const member = this.members.get(peer);
    if (!member) return;
    try {
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      if (type === MessageType.Sync) this.receiveSync(peer, member, decoder);
      else if (type === MessageType.Awareness) this.receiveAwareness(peer, member, decoder);
      else if (type === MessageType.Heartbeat) peer.send(HEARTBEAT, true);
      // Unknown types are ignored, so newer clients can add optional ones.
    } catch {
      this.leave(peer);
      peer.close(CloseCode.InvalidMessage, "invalid message");
    }
  }

  leave(peer: Peer): void {
    const member = this.members.get(peer);
    if (!member) return;
    this.members.delete(peer);
    if (member.clientId !== null) this.removePresence(member.clientId);
  }

  /** Sends whatever is waiting to go out now, rather than at its batch's time. */
  flush(): void {
    this.relay();
    this.sendPresence();
  }

  destroy(): void {
    this.destroyed = true;
    this.cancelRelay?.();
    this.cancelPresence?.();
    this.cancelCatchUp?.();
    clearInterval(this.expiry);
    this.outbox = [];
    this.whole = null;
    this.members.clear();
    this.doc.off("update", this.queueUpdate);
    this.doc.destroy();
  }

  private receiveSync(peer: Peer, member: Member, decoder: decoding.Decoder): void {
    const type = decoding.readVarUint(decoder);
    if (type === sync.messageYjsSyncStep1) {
      // Clients send it once, as they connect. Answering more would only
      // encode the board again and again: up to 35 ms each for a
      // 10,000-shape board, 200 times a second within the rate limit, for
      // anyone with a link, even a view-only one.
      if (member.answered) return;
      member.answered = true;
      this.answerStep1(peer, decoding.readVarUint8Array(decoder));
      return;
    }
    if (type !== sync.messageYjsSyncStep2 && type !== sync.messageYjsUpdate)
      throw new Error("bad sync type");
    const update = decoding.readVarUint8Array(decoder);
    if (member.role !== "edit" || this.readOnlyReason !== null) {
      this.stats.updatesRefused++;
      return;
    }
    // Relayed to everyone but its sender, who has it. Unless the room holds
    // updates waiting for something they depend on: this one may complete
    // them, and then what's relayed includes them, which the sender lacks.
    const waiting = this.doc.store.pendingStructs !== null || this.doc.store.pendingDs !== null;
    Y.applyUpdate(this.doc, update, waiting ? null : peer);
    this.stats.updatesApplied++;
    if (this.pendingBytes() > MAX_PENDING_BYTES) {
      // Nobody else has seen held updates, so dropping them keeps every copy equal.
      this.doc.store.pendingStructs = null;
      this.doc.store.pendingDs = null;
      throw new Error("too many updates waiting for missing ones");
    }
  }

  /**
   * Answers "here's what I have" with what the client is missing. A client
   * with nothing (a first visit) gets the whole board, which is kept encoded
   * for the next one: encoding a 10,000-shape board takes about 35 ms, and
   * compressing it (`apps/realtime` does, for clients that ask) about 20.
   * Changes since it was encoded follow it as one update, until they are a
   * quarter of its size; then the next first visit encodes it again.
   */
  private answerStep1(peer: Peer, stateVector: Uint8Array): void {
    // An empty state vector is one zero: no clients.
    if (stateVector.length !== 1 || stateVector[0] !== 0) {
      peer.send(syncStep2(Y.encodeStateAsUpdate(this.doc, stateVector)), false);
      return;
    }
    let whole = this.whole;
    if (whole) {
      this.stats.wholeBoardReused++;
    } else {
      const message = syncStep2(Y.encodeStateAsUpdate(this.doc));
      whole = { message, since: [], sinceBytes: 0, sinceMessage: null };
      this.whole = whole;
      this.stats.wholeBoardEncoded++;
    }
    peer.send(whole.message, false);
    if (whole.since.length === 0) return;
    whole.sinceMessage ??= syncUpdate(mergeMany(whole.since));
    peer.send(whole.sinceMessage, false);
  }

  /** Keeps the encoded whole board current, or drops it once that costs more than encoding it again. */
  private trackWholeBoard(update: Uint8Array): void {
    const whole = this.whole;
    if (!whole) return;
    whole.since.push(update);
    whole.sinceBytes += update.length;
    whole.sinceMessage = null;
    if (whole.sinceBytes > whole.message.length / 4 || whole.since.length > 1000) this.whole = null;
  }

  private pendingBytes(): number {
    const { pendingStructs, pendingDs } = this.doc.store;
    return (pendingStructs?.update.length ?? 0) + (pendingDs?.length ?? 0);
  }

  /** Every change to the document, whoever made it, waits here for the end of the turn. */
  private readonly queueUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.destroyed) return;
    this.trackWholeBoard(update);
    this.outbox.push({ update, origin });
    this.cancelRelay ??= this.schedule(0, () => {
      this.cancelRelay = null;
      this.relay();
    });
  };

  /**
   * Sends the waiting updates as one. When they all came from one
   * connection, it doesn't get them back. Updates from several go to all of
   * them: each gets its own back, which Yjs ignores, and that costs a few
   * bytes where leaving each one's out would cost a merge per sender.
   */
  private relay(): void {
    this.cancelRelay?.();
    this.cancelRelay = null;
    const batch = this.outbox;
    if (batch.length === 0) return;
    this.outbox = [];
    // Loading a board, or the last person's final edits: nobody to tell.
    if (this.members.size === 0) return;
    const first = batch[0] as { update: Uint8Array; origin: unknown };
    const sender = batch.every((entry) => entry.origin === first.origin) ? first.origin : null;
    const update = mergeMany(batch.map((entry) => entry.update));
    const message = syncUpdate(update);
    this.stats.updateBatches++;
    /** What everyone had before this batch, once someone falls behind with it. */
    let before: Uint8Array | null = null;
    for (const [peer, member] of this.members) {
      if (peer === sender) continue;
      if (member.behind === null && (peer.backlog?.() ?? 0) > BEHIND_BYTES) {
        before ??= stateBefore(this.doc, update);
        member.behind = before;
        member.behindAt = this.now();
        this.stats.fellBehind++;
        this.scheduleCatchUp();
      }
      if (member.behind === null) peer.send(message, false);
      else this.stats.skippedBytes += message.length;
    }
  }

  private scheduleCatchUp(): void {
    if (this.cancelCatchUp || this.destroyed) return;
    this.cancelCatchUp = this.schedule(CATCH_UP_CHECK_MS, this.catchUp);
  }

  /**
   * Sends each connection that fell behind and has since caught up
   * everything it missed, as one update; looks again later for the rest.
   * Connections that fell behind with the same batch get the same message.
   */
  private readonly catchUp = () => {
    this.cancelCatchUp = null;
    // Whatever is waiting goes out first, so nobody gets it twice.
    this.relay();
    const ready: [Peer, Member][] = [];
    let waiting = false;
    for (const [peer, member] of this.members) {
      if (member.behind === null) continue;
      if ((peer.backlog?.() ?? 0) > CAUGHT_UP_BYTES) waiting = true;
      else ready.push([peer, member]);
    }
    ready.sort(([, a], [, b]) => a.behindAt - b.behindAt);
    const missed = new Map<Uint8Array, Uint8Array>();
    for (const [peer, member] of ready) {
      const since = member.behind as Uint8Array;
      let message = missed.get(since);
      if (!message) {
        if (missed.size >= MAX_CATCH_UP_ENCODES) {
          waiting = true;
          continue;
        }
        message = syncUpdate(Y.encodeStateAsUpdate(this.doc, since));
        missed.set(since, message);
      }
      member.behind = null;
      this.stats.catchUpBytes += message.length;
      peer.send(message, false);
      if (member.missedPresence) {
        const everyone = this.presenceMessage("known");
        if (!everyone || peer.send(everyone, true)) member.missedPresence = false;
      }
    }
    if (waiting) this.scheduleCatchUp();
  };

  /**
   * A connection speaks for one awareness client: the first one it names.
   * If another connection held that client, the newer one takes it over:
   * that's a browser reconnecting before the server noticed its old
   * connection died. Presence is not authenticated; anyone with the link
   * could claim someone's cursor, as they could edit the board.
   */
  private receiveAwareness(_peer: Peer, member: Member, decoder: decoding.Decoder): void {
    const entries = decoding.createDecoder(decoding.readVarUint8Array(decoder));
    const count = decoding.readVarUint(entries);
    for (let i = 0; i < count; i++) {
      const clientId = decoding.readVarUint(entries);
      const clock = decoding.readVarUint(entries);
      const json = decoding.readVarString(entries);
      if (member.clientId === null) {
        for (const other of this.members.values())
          if (other.clientId === clientId) other.clientId = null;
        member.clientId = clientId;
      }
      if (clientId !== member.clientId || json.length > MAX_AWARENESS_STATE) continue;
      // Relayed as sent, but only if it is JSON: one bad state in a batch
      // would make every browser drop the whole batch.
      const state: unknown = JSON.parse(json);
      this.setPresence(clientId, clock, state === null ? null : json);
    }
  }

  /** y-protocols' rule: a newer clock wins, and a removal wins at the same clock. */
  private setPresence(clientId: number, clock: number, json: string | null): void {
    const current = this.presence.get(clientId);
    const currentClock = current?.clock ?? 0;
    const newer =
      currentClock < clock ||
      (currentClock === clock && json === null && current !== undefined && current.json !== null);
    if (!newer) return;
    // Nothing to tell anyone about a client that was never here leaving.
    if (json === null && (current === undefined || current.json === null)) {
      this.presence.set(clientId, { clock, json, renewedAt: Date.now() });
      return;
    }
    this.presence.set(clientId, { clock, json, renewedAt: Date.now() });
    this.changed.add(clientId);
    this.schedulePresence();
  }

  /** The client has gone: everyone else drops its presence. Its clock stays, so a late state can't bring it back. */
  private removePresence(clientId: number): void {
    const current = this.presence.get(clientId);
    if (!current || current.json === null) return;
    this.setPresence(clientId, current.clock, null);
  }

  private readonly expirePresence = () => {
    const now = Date.now();
    for (const [clientId, entry] of this.presence) {
      if (now - entry.renewedAt < PRESENCE_TIMEOUT_MS) continue;
      // Removed long ago: forget the clock too. Its connection is gone, so
      // nothing can send a state older than it any more.
      if (entry.json === null) this.presence.delete(clientId);
      else this.removePresence(clientId);
    }
  };

  /** Leading and trailing: a lone change goes out at once, a stream of them once per interval. */
  private schedulePresence(): void {
    if (this.cancelPresence || this.destroyed) return;
    const interval = presenceInterval(this.members.size);
    const wait = Math.max(0, this.lastPresenceAt + interval - this.now());
    this.cancelPresence = this.schedule(wait, () => {
      this.cancelPresence = null;
      this.sendPresence();
    });
  }

  private sendPresence(): void {
    this.cancelPresence?.();
    this.cancelPresence = null;
    if (this.changed.size === 0) return;
    this.lastPresenceAt = this.now();
    const changes = this.presenceMessage([...this.changed]);
    // A client changing alone doesn't need its own state back. (A removal
    // does go back: told it's gone while it's still here, a browser says
    // it's still here, as it does to y-protocols' own server.)
    const lone = this.changed.size === 1 ? (this.changed.values().next().value as number) : null;
    const only = lone !== null && this.presence.get(lone)?.json != null ? this.ownerOf(lone) : null;
    this.changed.clear();
    if (!changes) return;
    this.stats.presenceBatches++;
    let everyone: Uint8Array | null | undefined;
    for (const [peer, member] of this.members) {
      if (peer === only) continue;
      if (member.behind !== null) {
        // Catching up comes first: cursors would keep its queue from emptying.
        member.missedPresence = true;
      } else if (member.missedPresence) {
        // It missed a batch while backed up: send it everyone, not just
        // what changed, and who left, so it drops their cursors.
        everyone ??= this.presenceMessage("known");
        if (everyone && peer.send(everyone, true)) member.missedPresence = false;
      } else if (!peer.send(changes, true)) {
        member.missedPresence = true;
      }
    }
  }

  private ownerOf(clientId: number): Peer | null {
    for (const [peer, member] of this.members) if (member.clientId === clientId) return peer;
    return null;
  }

  /**
   * An awareness message with `clients`' states as their clients sent them
   * (a removed client as null): everyone present for "present", and those
   * who left recently too for "known". Null when there is nothing to send.
   */
  private presenceMessage(clients: readonly number[] | "present" | "known"): Uint8Array | null {
    const ids =
      clients === "present"
        ? this.present()
        : clients === "known"
          ? [...this.presence.keys()]
          : clients;
    if (ids.length === 0) return null;
    const entries = encoding.createEncoder();
    encoding.writeVarUint(entries, ids.length);
    for (const id of ids) {
      const entry = this.presence.get(id);
      encoding.writeVarUint(entries, id);
      encoding.writeVarUint(entries, entry?.clock ?? 0);
      encoding.writeVarString(entries, entry?.json ?? "null");
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.Awareness);
    encoding.writeVarUint8Array(encoder, encoding.toUint8Array(entries));
    return encoding.toUint8Array(encoder);
  }
}

/**
 * The state vector `doc` had before `update`, the changes it applied last,
 * all at once. An update from a transaction holds each client's changes
 * from that client's clock before it, and a merge of consecutive ones
 * holds them from the first one's, so that is where each client stood.
 */
function stateBefore(doc: Y.Doc, update: Uint8Array): Uint8Array {
  const state = Y.decodeStateVector(Y.encodeStateVector(doc));
  for (const [client, clock] of Y.parseUpdateMeta(update).from)
    state.set(client, Math.min(clock, state.get(client) ?? clock));
  return Y.encodeStateVector(state);
}
