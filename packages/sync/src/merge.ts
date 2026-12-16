import * as Y from "yjs";

/**
 * How many updates `Y.mergeUpdates` is given at once. Its cost grows with
 * the square of the number of updates it merges (6,400 small ones take
 * 680 ms in one call, 17 ms in groups of 32), so many are merged in groups,
 * and the groups merged again.
 */
const GROUP = 32;

/** `Y.mergeUpdates`, in time that grows with the updates' total size rather than its square. */
export function mergeMany(updates: readonly Uint8Array[]): Uint8Array {
  let level: readonly Uint8Array[] = updates;
  while (level.length > GROUP) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += GROUP) next.push(merge(level.slice(i, i + GROUP)));
    level = next;
  }
  return merge(level);
}

function merge(updates: readonly Uint8Array[]): Uint8Array {
  if (updates.length === 1) return updates[0] as Uint8Array;
  return Y.mergeUpdates(updates as Uint8Array[]);
}

/**
 * Updates waiting to be written, merged as they arrive: each group of 32
 * becomes one, and each 32 of those one again, so writing a busy minute of
 * dragging merges a few dozen updates instead of thousands at once.
 */
export class UpdateQueue {
  /** `levels[i]` holds updates that each merge up to 32^i of those pushed. */
  private levels: Uint8Array[][] = [];
  private count = 0;
  private total = 0;

  /** Changes pushed (or restored) since the queue was last taken. */
  get size(): number {
    return this.count;
  }

  /** Their bytes, as pushed. */
  get bytes(): number {
    return this.total;
  }

  push(update: Uint8Array): void {
    this.count++;
    this.total += update.length;
    let carry = update;
    for (let i = 0; ; i++) {
      const level = this.levels[i] ?? [];
      this.levels[i] = level;
      level.push(carry);
      if (level.length < GROUP) return;
      carry = Y.mergeUpdates(level);
      this.levels[i] = [];
    }
  }

  /** Everything queued, as one update, and an empty queue; null when there's nothing. */
  take(): Taken | null {
    if (this.count === 0) return null;
    const all = this.levels.flat();
    const taken = { update: mergeMany(all), count: this.count, bytes: this.total };
    this.levels = [];
    this.count = 0;
    this.total = 0;
    return taken;
  }

  /** Puts back what `take` returned, when it couldn't be written. */
  restore(taken: Taken): void {
    // On a level of its own above the rest: it's at least as big as any of them.
    this.levels.push([taken.update]);
    this.count += taken.count;
    this.total += taken.bytes;
  }
}

export interface Taken {
  readonly update: Uint8Array;
  /** How many changes it holds. */
  readonly count: number;
  /** Their bytes, before merging. */
  readonly bytes: number;
}
