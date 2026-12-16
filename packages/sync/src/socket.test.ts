import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MessageType } from "./protocol";
import { canInflate, fromWebSocket, type WebSocketLike } from "./socket";

type Listener = (event: { data?: unknown; code?: number }) => void;

/** A WebSocket the test drives: it emits what the test says it received. */
class FakeWebSocket implements WebSocketLike {
  binaryType = "blob";
  bufferedAmount = 0;
  closedWith: number | undefined = undefined;
  private readonly listeners = new Map<string, Listener[]>();

  send(): void {}

  close(code?: number): void {
    this.closedWith = code;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  receive(bytes: Uint8Array): void {
    for (const listener of this.listeners.get("message") ?? [])
      listener({ data: bytes.slice().buffer });
  }

  closeFromServer(code: number): void {
    for (const listener of this.listeners.get("close") ?? []) listener({ code });
  }
}

function compressedMessage(inner: Uint8Array): Uint8Array {
  return Uint8Array.from([MessageType.Compressed, ...deflateRawSync(inner)]);
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(condition()).toBe(true);
}

describe("fromWebSocket", () => {
  it("passes plain messages straight through", () => {
    const ws = new FakeWebSocket();
    const socket = fromWebSocket(ws);
    const received: number[][] = [];
    socket.onmessage = (data) => received.push([...data]);
    ws.receive(Uint8Array.of(MessageType.Heartbeat));
    // Synchronously: nothing is waiting.
    expect(received).toEqual([[MessageType.Heartbeat]]);
  });

  it("inflates compressed messages, keeping everything in the order it arrived, the close too", async () => {
    expect(canInflate()).toBe(true);
    const ws = new FakeWebSocket();
    const socket = fromWebSocket(ws);
    const events: string[] = [];
    socket.onmessage = (data) => events.push(`message ${data.length} ${data[0]}`);
    socket.onclose = (code) => events.push(`close ${code}`);
    const big = new Uint8Array(50_000).fill(7);
    big[0] = MessageType.Sync;
    ws.receive(compressedMessage(big));
    ws.receive(Uint8Array.of(MessageType.Heartbeat));
    ws.receive(compressedMessage(Uint8Array.of(MessageType.ReadOnly, 0)));
    ws.closeFromServer(1001);
    expect(events).toEqual([]);
    await until(() => events.length === 4);
    expect(events).toEqual([
      `message 50000 ${MessageType.Sync}`,
      `message 1 ${MessageType.Heartbeat}`,
      `message 2 ${MessageType.ReadOnly}`,
      "close 1001",
    ]);
    // Once nothing is waiting, plain messages go straight through again.
    ws.receive(Uint8Array.of(MessageType.Heartbeat));
    expect(events).toHaveLength(5);
  });

  it("closes the connection on a message that doesn't inflate, and stops asking for compression", async () => {
    const ws = new FakeWebSocket();
    const socket = fromWebSocket(ws);
    const received: Uint8Array[] = [];
    socket.onmessage = (data) => received.push(data);
    ws.receive(Uint8Array.of(MessageType.Compressed, 0xff, 0xfe, 0xfd));
    await until(() => ws.closedWith !== undefined);
    expect(ws.closedWith).toBe(4007);
    expect(received).toEqual([]);
    expect(canInflate()).toBe(false);
  });
});
