# 0017: The realtime server batches what it sends, and merges saves as they arrive

- Status: accepted
- Date: 2026-12-16
- Code: [`packages/sync/src/room.ts`](../../packages/sync/src/room.ts), [`packages/sync/src/merge.ts`](../../packages/sync/src/merge.ts), [`packages/sync/src/host.ts`](../../packages/sync/src/host.ts), [`apps/realtime/bench`](../../apps/realtime/bench)

## Decision

- **Presence goes out in batches.** The room keeps each client's presence as the JSON text it sent, checked with `JSON.parse` but never re-encoded, and sends what changed at most once an interval: one message for everyone who moved. The interval grows with the room, 5 ms for each other connection up to 50 ms from 11 on (`presenceInterval`): batching saves the most where a change goes to many, and in a small room it would only add delay. A lone change after a quiet spell goes out at once.
- **Edits that arrive together go out together.** Every update is applied at once, as before, and relayed when the event loop has handled the messages that came in with it (`setImmediate`), merged into one message. A batch from one connection isn't sent back to it; a batch from several goes to all of them, and Yjs ignores the part each already has.
- **A save merges updates as they arrive, 32 at a time** (`UpdateQueue`), instead of all at once when it writes. `Y.mergeUpdates` takes time that grows with the square of the number of updates: 6,400 small ones take 680 ms in one call and 17 ms in groups of 32. Twenty people dragging make about 12,000 updates between two saves, and merging them in one call blocked the server for about 3 s, every 10 s.
- **The server no longer uses y-protocols' `Awareness`.** It keeps the same rules (a newer clock wins, a removal wins at the same clock, a state not renewed for 30 s is dropped), so browsers, which still use it, see no difference. Its `Awareness` parses each state and stringifies it again for every message it relays, and relays each change on its own.
- **A connection that missed a batch catches up in one message.** Presence is the only thing the server skips for a backed-up connection; the next batch it can take holds everyone's state, and who left, so no cursor is stuck on its screen.
- **A load test, `pnpm bench:server`,** runs the built server in its own process and drives it from worker threads: people moving cursors on one board and on 40 small ones, people dragging shapes, and people opening a 10,000-shape board at once. It reports the server's CPU, what it sent, how long messages took to arrive, and how fast it answered a heartbeat on another board meanwhile. `--server` runs another build, to compare.

## What it measured

On a 4-core cloud container, 8 s per scenario after 2 s of warm-up, main (before) and this change (after), run back to back:

| Scenario | CPU % before → after | Messages out a second | Delivery p50 / p99 ms, before → after | Heartbeat p99 on another board, ms |
|---|---|---|---|---|
| 50 people's cursors on one board | 36.7 → 10.1 | 48,946 → 1,013 | 1 / 5.5 → 30 / 50 | 2 → 1.5 |
| 100 people's cursors | 98.5 (saturated) → 10.7 | 199,597 → 2,017 | 15 / 99 → 27 / 51 | 118 → 0.7 |
| 200 people's cursors | could not connect everyone in 60 s → 16.7 | 4,015 | → 23 / 51 | → 6 |
| 40 boards of 5 people's cursors | 40.5 → 25.7 | 15,953 → 8,163 | 1.1 / 6.5 → 8 / 21 | 3.1 → 1.2 |
| 100 on a board, 5 dragging | 31.6 → 24 | 30,657 → 25,279 | 0.9 / 134 → 0.9 / 4.2 | 3.6 → 2.3 |
| 100 on a board, 20 dragging | 84.1 → 45.6 | 114,387 → 58,518 | 5.9 / 4,456 → 1.4 / 6.3 | 1,176 → 5.1 |

The worst delays before were saves: the drag scenarios' p99 of 134 ms and 4.5 s were the event loop stuck in one big `Y.mergeUpdates`. Opening a 10,000-shape board (30 people at once) didn't change, and varies too much between runs to compare closely (p50 75 to 550 ms on both builds): that's the next thing to work on.

## What this gives up

- **Cursors arrive later:** up to one interval, so about 8 ms more at the median in a room of 5 and 25 to 30 ms in rooms of 11 or more. Browsers already ease remote cursors over 60 ms, and they send at 20 Hz, so the difference is hard to see. In exchange the server can hold many more people, which matters most on small hosts like Azure's free tier, whose limit is 60 CPU minutes a day.
- **In a big room, a state that's replaced within one interval never goes out.** Only the latest does. For a laser pointer that means a trail with points at most 50 ms apart, as browsers send them anyway.
- **A mixed batch echoes edits to their senders:** more bytes, never a wrong result. Leaving each sender's own out would cost a merge per sender.
- **The server's presence rules are a copy of y-protocols' (1.0.7).** If y-protocols changed them, the server would need the same change. The fuzz test, which checks everyone sees the right presence after random disconnects, would likely catch a mismatch.

## Alternatives considered

- **Keep y-protocols' `Awareness` and batch the messages it produces:** still a parse and a stringify per state per change, and an event per change. Keeping the text costs nothing.
- **A fixed 50 ms interval:** simpler, but it added 25 ms at the median to every room, small ones included, which is most of them.
- **A binary cursor format** (positions as numbers, not JSON): fewer bytes, but every browser would need the new format before the server could send it. Possible later, behind the protocol version.
- **Writing each update as its own row,** as the save did before batching: no merge at all, but a drag writes sixty rows a second (see [decision 0003](0003-storage.md)).
