# 0019: Slow connections catch up; busy servers say so

Status: accepted, December 2026.

## Context

Two ways a connection could go wrong, both quietly:

- **A browser on a slow link fell further behind for as long as the board was busy.** The server sent every update to everyone, and what a connection couldn't take waited in the server's memory (`ws.bufferedAmount`), up to 8 MB, after which the server dropped it. A phone on a 400 kbit/s link watching 20 people drag saw the board 24 s late after a minute, later every second, while the server held 1.7 MB for it.
- **A browser the server turned away looked offline.** Past a limit (people on a board or the server, memory for open boards), the server answered the WebSocket upgrade with HTTP 503. A browser can't read an upgrade's status; to the page, and to its user, it was a dropped connection: "Offline", retried every few seconds.

## Decision

**A connection that falls behind is skipped, then caught up in one update.** The room asks each connection how much is queued for it (`Peer.backlog`, the WebSocket's `bufferedAmount`). Over 64 KB (`BEHIND_BYTES`), it stops sending it document updates and cursors, and remembers the state vector the connection had before the first update it skipped. Every 100 ms it looks again; once the queue is down to 16 KB, it sends `Y.encodeStateAsUpdate(doc, thatStateVector)` as one update, then everyone's presence as it is. Connections that fell behind with the same update share one encoding.

- The state vector "before" comes from the skipped update itself: `Y.parseUpdateMeta(update).from` gives each client's first clock in it, which is where that client stood before. No state vector is kept for connections that never fall behind.
- Encoding from the document leaves out the content of values overwritten meanwhile: during a drag, that's half the bytes of the updates it replaces. Overwritten values still cost their metadata (about 8 bytes each), and every catch-up carries the board's whole delete set (12 KB on a 10,000-shape board with 300 sessions of history), so catching up too often costs more than it saves.
- Cursors stop with the updates. Without that, the simulation showed cursors alone keeping a slow queue from ever emptying: the connection never caught up at all.
- Each catch-up is an encoding of the document since a state vector: about 3 ms on a 10,000-shape board. A room encodes at most two at each look (`MAX_CATCH_UP_ENCODES`), the longest-waiting first, so many slow connections, or connections that make themselves slow on purpose, cost at most 6% of a core.

**A connection turned away is told why.** The server completes the upgrade and closes at once with code 4503 (`CloseCode.Busy`) and the reason: `room_full`, `server_full`, `unavailable` (its database is down) or `shutting_down`. The browser shows "Server busy", explains it, and waits as if on its fourth attempt (2 to 4 s, doubling to 15 s) before each retry. It stays "Server busy", not "Connecting…", until a connection gets through.

## Measurements

Simulated: the room as built, on a virtual clock, sending to a link that drains a 64 KB kernel buffer at a fixed rate, with the server's queue in front of it. 20 people drag a shape each at 60 Hz and move their cursors at 20 Hz on a 10,000-shape board with history; one more person watches over the slow link. How old the oldest dragged shape on the watcher's screen is, sampled every 100 ms over a minute:

| Link | Before: median / p99 / at the end | After: median / p99 / at the end | Server queue before / after |
| --- | --- | --- | --- |
| 100 KB/s (800 kbit/s) | 3.2 s / 3.2 s / 3.2 s | 1.2 s / 1.6 s / 1.2 s | 259 KB / 66 KB |
| 48 KB/s (400 kbit/s) | 13.9 s / 23.9 s / 23.9 s, growing | 3.1 s / 3.7 s / 3.1 s | 1.7 MB, growing to 8 MB / 67 KB |
| 24 KB/s (200 kbit/s) | 23.4 s / 42.7 s / 42.7 s, growing | 16.2 s / 32.3 s / 32.3 s, growing | 3.1 MB / 0.57 MB |

A link that keeps up with everything is never skipped: without the cursors, at 100 KB/s, the watcher is 17 ms behind before and after.

Thresholds tried at 48 KB/s (without cursors): 256/64 KB kept the watcher 6.3 s behind, 128/32 KB 4.0 s, 64/16 KB 2.9 s, 32/8 KB 2.6 s at almost twice the catch-ups. 64/16 is the knee.

A real server on one machine can't show this: the loopback kernel buffers take 4 MB before `bufferedAmount` grows at all.

## Alternatives

- **Drop the connection and let it reconnect** (what 8 MB did): the handshake sends only what's missing too, but costs a token from the web app, a new TLS and WebSocket handshake, and everyone sees the person leave and come back.
- **Keep the skipped updates and merge them** (`Y.mergeUpdates`): keeps every overwritten value's content, so 1.5 times the bytes of a catch-up, and merging is quadratic in the number of updates.
- **Limit what the kernel buffers** (`TCP_NOTSENT_LOWAT`): Node has no API for it, and Azure App Service doesn't let us set it machine-wide.

## Consequences

- Links slower than the coalesced stream (24 KB/s above) still fall behind, more slowly. Yjs keeps every overwritten item's metadata; only dropping history could do better.
- `bufferedAmount` counts only the server process's queue. The kernel's buffers come on top; on a real slow link they stay small, since TCP sizes them to the link.
- The close code is new: an older browser tab seeing 4503 treats it as a dropped connection, as before.
- `niro_fell_behind_total`, `niro_behind_skipped_bytes_total` and `niro_behind_catch_up_bytes_total` show how often it happens and what it saves.
