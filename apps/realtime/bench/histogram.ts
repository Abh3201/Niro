/**
 * Latencies, counted into 0.1 ms buckets up to 10 s: small enough to send
 * between threads and add up, exact enough for percentiles.
 */
const RESOLUTION = 10; // buckets per millisecond
const MAX_MS = 10_000;

export class Histogram {
  readonly counts: Uint32Array;
  count = 0;
  max = 0;

  constructor(counts?: Uint32Array) {
    this.counts = counts ?? new Uint32Array(MAX_MS * RESOLUTION + 1);
    if (counts) {
      for (let i = 0; i < counts.length; i++) {
        const n = counts[i] as number;
        if (n === 0) continue;
        this.count += n;
        this.max = Math.max(this.max, i / RESOLUTION);
      }
    }
  }

  record(ms: number): void {
    const bucket = Math.min(this.counts.length - 1, Math.max(0, Math.round(ms * RESOLUTION)));
    this.counts[bucket] = (this.counts[bucket] as number) + 1;
    this.count++;
    if (ms > this.max) this.max = ms;
  }

  add(other: Histogram): void {
    for (let i = 0; i < other.counts.length; i++)
      this.counts[i] = (this.counts[i] as number) + (other.counts[i] as number);
    this.count += other.count;
    this.max = Math.max(this.max, other.max);
  }

  /** The latency `q` of the way through, in ms; 0 with nothing recorded. */
  quantile(q: number): number {
    if (this.count === 0) return 0;
    const target = Math.ceil(q * this.count);
    let seen = 0;
    for (let i = 0; i < this.counts.length; i++) {
      seen += this.counts[i] as number;
      if (seen >= target) return i / RESOLUTION;
    }
    return this.max;
  }
}
