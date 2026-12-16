# 0018: A board is encoded once for first visits, and big messages go compressed

- Status: accepted
- Date: 2026-12-16
- Code: [`packages/sync/src/room.ts`](../../packages/sync/src/room.ts) (`answerStep1`), [`packages/sync/src/socket.ts`](../../packages/sync/src/socket.ts), [`apps/realtime/src/server.ts`](../../apps/realtime/src/server.ts) (`compressed`)

## Decision

- **The whole board is encoded once for everyone who opens it with nothing.** A browser on its first visit sends an empty state vector and gets the whole board. The room keeps that answer and gives it to the next first visit too, followed by one update with whatever changed since. Once the changes come to a quarter of the board's size (or 1,000 updates), the room drops it, and the next first visit encodes the board again. Browsers that have the board already (most visits: they keep it in IndexedDB) get only what they lack, as before; that's about 2 ms for a 10,000-shape board.
- **Big messages go compressed to browsers that ask.** A browser that can inflate deflate-raw (`DecompressionStream`: Chrome 103, Firefox 113, Safari 16.4 and later) adds `z=1` to its connection's URL. The server then sends it every message of 8 KB or more as a new message type, `Compressed` (6), holding the message deflated at level 1. Each message object is compressed once, however many people it goes to (a `WeakMap` keeps the copy), so a crowd opening a board, a big paste, or a crowded board's cursors cost one compression.
- **The browser inflates in its socket adapter** (`fromWebSocket`), so the rest of the client sees the same messages as before. Inflating is asynchronous; messages that arrive meanwhile wait, so everything is still read in order, the connection closing included. A message that fails to inflate closes the connection, and the client reconnects without asking for compression.

## Why

- **The free Azure plan allows 165 MB out a day** (unused bandwidth rolls over within the month), and stops the app with `403` until midnight UTC past that. A 10,000-shape board is 3 MB: 55 first visits a day used it all. Compressed it is about 1 MB.
- **A crowd arriving at once used to stall the server.** Thirty people opening a 10,000-shape board meant thirty encodings of about 35 ms each, one after another on the event loop.

## What it measured

`pnpm bench:server`, 30 people opening a 10,000-shape board (3 MB) at once, on the same 4-core container:

| | Join p50 / p99 | Heartbeat p99 on another board | Sent per person |
|---|---|---|---|
| main | 75–550 / 310–1,080 ms | 290–1,070 ms | 3 MB |
| this change, plain | 45–62 / 117–137 ms | 28–47 ms | 3 MB |
| this change, compressed | 113–139 / 231–234 ms | 82–97 ms | 1 MB |

Compressing costs time on a loopback network, where bandwidth is free: about 20 ms once on the server and 8 ms per client to inflate (the test clients share four cores). On a real network the transfer dominates: at 10 Mbit/s, 3 MB takes 2.4 s and 1 MB 0.8 s.

From the same measurements, encoding the board (V1 format): 3.0 MB in 34–39 ms. Deflate-raw: level 1 gives 2.9 to 3.2 times smaller in 21–23 ms, level 6 10% smaller still in 77–88 ms; inflating takes 7–9 ms.

## What this gives up

- **Memory:** a board someone opened with nothing keeps its encoding (and the compressed copy) while it's open: for a 10,000-shape board about 4 MB, next to the 50 MB the board takes in memory.
- **Compression runs on the event loop.** About 20 ms for a 3 MB board, once per encoding. Async zlib would keep the loop free, but then every later message to that connection would have to wait for it.
- **Messages from browsers aren't compressed.** They're small except for a board made offline, and inbound bandwidth isn't what the free plan limits.

## Alternatives considered

- **permessage-deflate, WebSocket's own compression:** nothing to write in the browser, but the server would compress every message once per connection: thirty people opening a board would mean thirty compressions. `ws` also warns about its memory use with many connections.
- **Yjs's V2 update format:** 2.0 MB instead of 3.0 MB for the same board, and 0.6 MB compressed instead of 1 MB. But step 2 and every update would need V2 on both sides, and the stored boards are V1. Worth it later, behind the protocol version.
- **Encoding the board from storage when it loads:** the rows merged on load are a valid whole board, but not compacted, so they can be bigger; encoding on first need costs 35 ms once.
