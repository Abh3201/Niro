import { MessageType } from "./protocol";

/**
 * The little the sync code needs from a connection. The browser's WebSocket,
 * Node's `ws` and the simulated network in `@niro/netsim` all fit it with a
 * few lines of adapter, so the same Room and SyncClient run on all three.
 */
export interface Socket {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Bytes queued but not yet sent, when the transport knows. */
  readonly bufferedAmount?: number;
  onopen: (() => void) | null;
  onmessage: ((data: Uint8Array) => void) | null;
  /** 1006 when the connection dropped without a close frame. */
  onclose: ((code: number) => void) | null;
}

/** The shape of a standard WebSocket (browsers, Node 22+), as far as `fromWebSocket` uses it. */
export interface WebSocketLike {
  binaryType: string;
  readonly bufferedAmount: number;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close",
    listener: (event: { data?: unknown; code?: number }) => void,
  ): void;
}

/**
 * Whether this runtime can read `Compressed` messages, so a client may ask
 * the server for them: browsers since 2023 (Chrome 103, Firefox 113,
 * Safari 16.4) and Node 22 can. False after a message failed to inflate,
 * so the next connection goes without.
 */
export function canInflate(): boolean {
  if (inflates === null) {
    try {
      new DecompressionStream("deflate-raw");
      inflates = true;
    } catch {
      inflates = false;
    }
  }
  return inflates;
}

let inflates: boolean | null = null;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Adapts a standard WebSocket. `Compressed` messages are inflated here, so
 * whoever reads the socket sees only the messages inside them. Inflating
 * takes a moment off the main thread; messages that arrive meanwhile wait,
 * so everything is still read in the order it came.
 */
export function fromWebSocket(ws: WebSocketLike): Socket {
  ws.binaryType = "arraybuffer";
  /** The last message still being inflated or waiting behind one, or null. */
  let waiting: Promise<void> | null = null;
  const inOrder = (step: () => void | Promise<void>) => {
    const run = async () => {
      try {
        await step();
      } catch (error) {
        // As if it had been thrown by the event listener, where it would have been.
        queueMicrotask(() => {
          throw error;
        });
      }
    };
    const next = waiting ? waiting.then(run) : run();
    waiting = next;
    void next.then(() => {
      if (waiting === next) waiting = null;
    });
  };
  const socket: Socket = {
    // DOM typings refuse views that might be on a SharedArrayBuffer; Yjs and
    // lib0 never make those.
    send: (data) => ws.send(data as Uint8Array<ArrayBuffer>),
    close: (code, reason) => ws.close(code, reason),
    get bufferedAmount() {
      return ws.bufferedAmount;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
  };
  ws.addEventListener("open", () => socket.onopen?.());
  ws.addEventListener("message", (event) => {
    if (!(event.data instanceof ArrayBuffer)) return;
    const data = new Uint8Array(event.data);
    if (data[0] === MessageType.Compressed) {
      inOrder(async () => {
        let inner: Uint8Array;
        try {
          inner = await inflate(data.subarray(1));
        } catch {
          // Something between here and the server mangled it. Start over without compression.
          inflates = false;
          ws.close(4007, "could not inflate");
          return;
        }
        socket.onmessage?.(inner);
      });
    } else if (waiting) {
      inOrder(() => socket.onmessage?.(data));
    } else {
      socket.onmessage?.(data);
    }
  });
  ws.addEventListener("close", (event) => {
    const code = event.code ?? 1006;
    if (waiting) inOrder(() => socket.onclose?.(code));
    else socket.onclose?.(code);
  });
  return socket;
}
