/** Runs `fn` after `delayMs`. Returns a function that cancels it. */
export type Schedule = (delayMs: number, fn: () => void) => () => void;

/**
 * Timers. A delay of 0 or less runs `fn` as soon as the I/O at hand is
 * handled (Node's `setImmediate`): after every message that arrived in the
 * same turn of the event loop, which is what batching wants.
 */
export const defaultSchedule: Schedule = (delayMs, fn) => {
  if (delayMs <= 0 && typeof setImmediate === "function") {
    const immediate = setImmediate(fn);
    return () => clearImmediate(immediate);
  }
  const timer = setTimeout(fn, Math.max(0, delayMs));
  return () => clearTimeout(timer);
};
