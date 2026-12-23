/**
 * Shared pieces of the queue simulations (TASK_2026_2584): the queue as it was
 * before the change, the seeded generator and the measured window histogram.
 */
import { CuratorQueueWaitTimeoutError } from './curator-job-queue';

/**
 * The queue as it was before TASK_2026_2584, kept as the reference: a promise
 * chain, one 180 s ceiling for everybody, and a ceiling that rejects the caller
 * and skips the job when its turn finally comes.
 */
export class LegacyCuratorJobQueue {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly waitCeilingMs = 180_000) {}

  run<T>(job: () => Promise<T>): Promise<T> {
    let resolveCaller!: (value: T | PromiseLike<T>) => void;
    let rejectCaller!: (error: unknown) => void;
    const caller = new Promise<T>((resolve, reject) => {
      resolveCaller = resolve;
      rejectCaller = reject;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      rejectCaller(new CuratorQueueWaitTimeoutError(this.waitCeilingMs));
    }, this.waitCeilingMs);
    this.tail = this.tail.then(() => {
      clearTimeout(timer);
      if (timedOut) return undefined;
      const running = job();
      resolveCaller(running);
      return running.then(
        () => undefined,
        () => undefined,
      );
    });
    return caller;
  }
}

export const WINDOW_MS = 30_000;
export const RESOLVE_MS = 30_000;

/** Measured multi-window histogram: windows -> passes (404 passes, 1691 windows). */
export const WINDOW_HISTOGRAM: ReadonlyArray<readonly [number, number]> = [
  [2, 154],
  [3, 59],
  [4, 35],
  [5, 29],
  [6, 34],
  [7, 27],
  [8, 66],
];

/** Deterministic generator (mulberry32); no `Math.random` in a simulation. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawWindows(random: () => number): number {
  const total = WINDOW_HISTOGRAM.reduce((sum, [, count]) => sum + count, 0);
  let pick = random() * total;
  for (const [windows, count] of WINDOW_HISTOGRAM) {
    if (pick < count) return windows;
    pick -= count;
  }
  return WINDOW_HISTOGRAM[WINDOW_HISTOGRAM.length - 1][0];
}
