/**
 * Load simulation of `CuratorJobQueue` against the queue it replaced
 * (TASK_2026_2584).
 *
 * The load is the measured burst of the app logs: ten background `session-end`
 * passes inside 162 s, with window counts drawn from the measured histogram of
 * multi-window passes, plus one close-out pass and one user pass. A window is a
 * 30 s model call; every pass ends with one 30 s resolve call. Fake timers drive
 * the clock, so every number below is deterministic and asserted exactly.
 */
import {
  CuratorJobQueue,
  CuratorQueueWaitTimeoutError,
  type CuratorPriority,
  type CuratorTurn,
} from './curator-job-queue';

/**
 * The queue as it was before TASK_2026_2584, kept as the reference: a promise
 * chain, one 180 s ceiling for everybody, and a ceiling that rejects the caller
 * and skips the job when its turn finally comes.
 */
class LegacyCuratorJobQueue {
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

const WINDOW_MS = 30_000;
const RESOLVE_MS = 30_000;

/** Measured multi-window histogram: windows -> passes (404 passes, 1691 windows). */
const WINDOW_HISTOGRAM: ReadonlyArray<readonly [number, number]> = [
  [2, 154],
  [3, 59],
  [4, 35],
  [5, 29],
  [6, 34],
  [7, 27],
  [8, 66],
];

/** Deterministic generator (mulberry32); no `Math.random` in a simulation. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawWindows(random: () => number): number {
  const total = WINDOW_HISTOGRAM.reduce((sum, [, count]) => sum + count, 0);
  let pick = random() * total;
  for (const [windows, count] of WINDOW_HISTOGRAM) {
    if (pick < count) return windows;
    pick -= count;
  }
  return WINDOW_HISTOGRAM[WINDOW_HISTOGRAM.length - 1][0];
}

interface PassSpec {
  readonly name: string;
  readonly priority: CuratorPriority;
  readonly arrivesAtMs: number;
  readonly windows: number;
}

/** Arrival of the measured burst of ten session-end passes, in seconds. */
const BURST_ARRIVALS_S = [0, 3, 30, 54, 70, 100, 121, 134, 150, 162];

function buildLoad(): PassSpec[] {
  const random = seededRandom(2584);
  const load: PassSpec[] = BURST_ARRIVALS_S.map((seconds, index) => ({
    name: `bg${index + 1}`,
    priority: 'background' as const,
    arrivesAtMs: seconds * 1000,
    windows: drawWindows(random),
  }));
  load.push({
    name: 'close-out',
    priority: 'close-out',
    arrivesAtMs: 90_000,
    windows: drawWindows(random),
  });
  load.push({
    name: 'user',
    priority: 'user',
    arrivesAtMs: 120_000,
    windows: drawWindows(random),
  });
  return load;
}

interface PassRecord {
  readonly spec: PassSpec;
  startedAtMs: number | null;
  finishedAtMs: number | null;
  timedOut: boolean;
  modelCalls: number;
}

interface SimulationResult {
  readonly passes: PassRecord[];
  readonly modelCalls: number;
  readonly busyMs: number;
  readonly lastFinishMs: number;
}

/**
 * Run the load against `submit` and return what every pass experienced. A pass
 * is one job: a `yield` checkpoint before each window (when it has a turn),
 * then the resolve call.
 */
async function simulate(
  submit: (
    spec: PassSpec,
    body: (turn: CuratorTurn | null) => Promise<void>,
  ) => Promise<void>,
): Promise<SimulationResult> {
  const origin = Date.now();
  const elapsed = (): number => Date.now() - origin;
  const model = async (record: PassRecord, ms: number): Promise<void> => {
    record.modelCalls++;
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  };

  const passes: PassRecord[] = buildLoad().map((spec) => ({
    spec,
    startedAtMs: null,
    finishedAtMs: null,
    timedOut: false,
    modelCalls: 0,
  }));
  // Intervals in which a model call was running, to measure the busy time.
  const busyIntervals: Array<[number, number]> = [];

  const settled: Array<Promise<void>> = [];
  for (const record of passes) {
    const body = async (turn: CuratorTurn | null): Promise<void> => {
      record.startedAtMs ??= elapsed();
      for (let window = 0; window < record.spec.windows; window++) {
        if (turn !== null) await turn.yieldIfDue();
        const from = elapsed();
        await model(record, WINDOW_MS);
        busyIntervals.push([from, elapsed()]);
      }
      const from = elapsed();
      await model(record, RESOLVE_MS);
      busyIntervals.push([from, elapsed()]);
      record.finishedAtMs = elapsed();
    };
    settled.push(
      new Promise<void>((resolve) => {
        setTimeout(() => {
          submit(record.spec, body).then(
            () => resolve(),
            (error: unknown) => {
              if (error instanceof CuratorQueueWaitTimeoutError) {
                record.timedOut = true;
              } else {
                throw error;
              }
              resolve();
            },
          );
        }, record.spec.arrivesAtMs);
      }),
    );
  }

  await jest.advanceTimersByTimeAsync(10_000_000);
  await Promise.all(settled);

  const busyMs = busyIntervals.reduce(
    (sum, [from, to]) => sum + (to - from),
    0,
  );
  return {
    passes,
    modelCalls: passes.reduce((sum, record) => sum + record.modelCalls, 0),
    busyMs,
    lastFinishMs: Math.max(...passes.map((record) => record.finishedAtMs ?? 0)),
  };
}

function byName(result: SimulationResult, name: string): PassRecord {
  const record = result.passes.find((pass) => pass.spec.name === name);
  if (!record) throw new Error(`no pass named ${name}`);
  return record;
}

describe('CuratorJobQueue simulation of the measured burst', () => {
  let legacy: SimulationResult;
  let scheduled: SimulationResult;

  beforeAll(async () => {
    jest.useFakeTimers();
    try {
      const legacyQueue = new LegacyCuratorJobQueue();
      legacy = await simulate((_spec, body) =>
        legacyQueue.run(() => body(null)),
      );
      const queue = new CuratorJobQueue();
      scheduled = await simulate((spec, body) =>
        queue.run((turn) => body(turn), {
          priority: spec.priority,
          key: spec.name,
        }),
      );
      expect(queue.pending).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  /** Passes of the 12 that ran to the end of their resolve call. */
  const completed = (result: SimulationResult): string[] =>
    result.passes
      .filter((pass) => pass.finishedAtMs !== null)
      .map((pass) => pass.spec.name);

  it('shows the defect: the old queue drops most of the burst', () => {
    const backgroundTimeouts = legacy.passes.filter(
      (pass) => pass.spec.priority === 'background' && pass.timedOut,
    );
    // Only the first two passes get a turn inside 180 s; the other eight
    // background passes never dispatch, which matches the measured drops.
    expect(backgroundTimeouts).toHaveLength(8);
    expect(completed(legacy)).toEqual(['bg1', 'bg2']);

    // The explicit user pass and the close-out pass wait behind the whole
    // FIFO line and are dropped as well.
    expect(byName(legacy, 'user').timedOut).toBe(true);
    expect(byName(legacy, 'close-out').timedOut).toBe(true);
    expect(legacy.passes.filter((pass) => pass.timedOut)).toHaveLength(10);
  });

  it('drops nothing and finishes every pass', () => {
    expect(scheduled.passes.filter((pass) => pass.timedOut)).toHaveLength(0);
    expect(completed(scheduled)).toHaveLength(12);
    // The slowest background pass of the burst starts after 828 s, inside the
    // 1200 s background ceiling that replaced the 180 s one.
    const bg10 = byName(scheduled, 'bg10');
    expect((bg10.startedAtMs ?? 0) - bg10.spec.arrivesAtMs).toBe(828_000);
  });

  it('gives the user pass its turn at the first checkpoint after it arrives', () => {
    const user = byName(scheduled, 'user');
    const waited = (user.startedAtMs ?? 0) - user.spec.arrivesAtMs;
    // The user pass arrives at 120 s, exactly when the running pass has spent
    // its 60 s slice, so it waits 0 s. The bound that holds for any arrival is
    // one slice plus the window that is running.
    expect(waited).toBe(0);
    expect(waited).toBeLessThanOrEqual(60_000 + WINDOW_MS);
    // The legacy queue never ran it at all.
    expect(byName(legacy, 'user').startedAtMs).toBeNull();
  });

  it('starts the close-out pass before every background pass that had not run', () => {
    const closeOut = byName(scheduled, 'close-out');
    // It arrived at 90 s, behind the user pass that arrived at 120 s and ran
    // first, and starts at 240 s.
    expect(closeOut.startedAtMs).toBe(240_000);
    for (const name of [
      'bg3',
      'bg4',
      'bg5',
      'bg6',
      'bg7',
      'bg8',
      'bg9',
      'bg10',
    ]) {
      expect(byName(scheduled, name).startedAtMs ?? 0).toBeGreaterThan(
        closeOut.startedAtMs ?? 0,
      );
    }
  });

  it('spends exactly the model calls of the work, never a window twice', () => {
    for (const pass of scheduled.passes) {
      // One call per window plus one resolve call.
      expect(pass.modelCalls).toBe(pass.spec.windows + 1);
    }
    expect(scheduled.modelCalls).toBe(80);

    // The two passes the old queue completed made the same calls in both runs.
    for (const name of completed(legacy)) {
      expect(byName(scheduled, name).modelCalls).toBe(
        byName(legacy, name).modelCalls,
      );
    }
    expect(legacy.modelCalls).toBe(14);
  });

  it('completes strictly more passes than the old queue, including all of its own', () => {
    const before = completed(legacy);
    const after = completed(scheduled);
    expect(after.length).toBeGreaterThan(before.length);
    for (const name of before) expect(after).toContain(name);
    expect(before).toHaveLength(2);
    expect(after).toHaveLength(12);
  });

  it('keeps the slot busy: no idle gap while work waits', () => {
    // 80 model calls of 30 s each, back to back from the first arrival: the
    // time the slot was busy equals the sum of the work and the last pass
    // ends exactly when that much work could have been done.
    expect(scheduled.busyMs).toBe(scheduled.modelCalls * WINDOW_MS);
    expect(scheduled.busyMs).toBe(2_400_000);
    expect(scheduled.lastFinishMs).toBe(scheduled.busyMs);
    expect(legacy.busyMs).toBe(legacy.modelCalls * WINDOW_MS);
  });
});
