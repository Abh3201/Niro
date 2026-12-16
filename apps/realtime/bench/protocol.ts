/**
 * The wire protocol, as lean load-test clients speak it: just enough to get
 * through the sync handshake and send cursors, without a Y.Doc each. See
 * packages/sync/src/protocol.ts for the real thing.
 */
import { inflateRawSync } from "node:zlib";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

export const SYNC = 0;
export const AWARENESS = 1;
export const HEARTBEAT = 4;
export const COMPRESSED = 6;
export const STEP1 = 0;
export const STEP2 = 1;
export const UPDATE = 2;

/** An empty document's state vector, and an empty update. */
const EMPTY_STATE_VECTOR = Uint8Array.of(0);
const EMPTY_UPDATE = Uint8Array.of(0, 0);

export function syncMessage(type: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, SYNC);
  encoding.writeVarUint(encoder, type);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/** "I have nothing": the server answers with the whole board. */
export const emptyStep1 = (): Uint8Array => syncMessage(STEP1, EMPTY_STATE_VECTOR);
/** "You're missing nothing from me": the answer to the server's step 1. */
export const emptyStep2 = (): Uint8Array => syncMessage(STEP2, EMPTY_UPDATE);

/** One awareness entry: this client's state, as y-protocols encodes it. */
export function awarenessMessage(clientId: number, clock: number, state: unknown): Uint8Array {
  const inner = encoding.createEncoder();
  encoding.writeVarUint(inner, 1);
  encoding.writeVarUint(inner, clientId);
  encoding.writeVarUint(inner, clock);
  encoding.writeVarString(inner, JSON.stringify(state));
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, AWARENESS);
  encoding.writeVarUint8Array(encoder, encoding.toUint8Array(inner));
  return encoding.toUint8Array(encoder);
}

export interface Received {
  type: number;
  /** For sync messages: step 1, step 2 or update. */
  syncType?: number;
  /** For sync messages: the payload. */
  payload?: Uint8Array;
  /** For awareness messages: each entry's client and JSON state. */
  states?: { clientId: number; json: string }[];
}

/** The message itself: inflated, if it came compressed (clients that pass `z=1` get those). */
export function plain(data: Uint8Array): Uint8Array {
  return data[0] === COMPRESSED ? inflateRawSync(data.subarray(1)) : data;
}

export function readMessage(compressed: Uint8Array): Received {
  const data = plain(compressed);
  const decoder = decoding.createDecoder(data);
  const type = decoding.readVarUint(decoder);
  if (type === SYNC) {
    const syncType = decoding.readVarUint(decoder);
    return { type, syncType, payload: decoding.readVarUint8Array(decoder) };
  }
  if (type === AWARENESS) {
    const update = decoding.createDecoder(decoding.readVarUint8Array(decoder));
    const count = decoding.readVarUint(update);
    const states: { clientId: number; json: string }[] = [];
    for (let i = 0; i < count; i++) {
      const clientId = decoding.readVarUint(update);
      decoding.readVarUint(update); // clock
      states.push({ clientId, json: decoding.readVarString(update) });
    }
    return { type, states };
  }
  return { type };
}
