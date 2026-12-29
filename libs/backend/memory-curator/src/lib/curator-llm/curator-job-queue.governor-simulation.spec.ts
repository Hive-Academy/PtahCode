/**
 * What a busy background-work governor costs the queue (TASK_2026_2584).
 *
 * A governed model call (the memory-curator lane) waits in the internal-query
 * gate while the governor is busy, for at most the governor's deferral ceiling
 * (600 s) PER CALL, and a pass keeps its queue slot during that wait. A pass
 * has up to nine calls, so a governor that stays busy can pin the single slot
 * for an hour. Three designs are replayed against the same load:
 *
 * - `main`: the queue before the change (one FIFO, one 180 s ceiling).
 * - `A`: the scheduler without a park. Calls wait for the governor INSIDE the
 *   slot, as on main.
 * - `B`: the scheduler where the pass asks the governor itself before each
 *   call, outside the slot (`CuratorTurn.parkWhile`), and the call then runs
 *   without a second governor wait. This is the shipped design.
 *
 * The load is the measured burst of ten background passes plus one close-out and
 * one user pass, with three more close-out passes (three tasks finishing) and a
 * second user pass. The governor is modelled as a list of busy intervals, a
 * wait ends at the first clear moment or at the 600 s ceiling, and every number
 * comes from fake timers, so the output is deterministic and asserted exactly.
 *
 * The limit of the model: it is the queue plus a governor model, not the
 * provider. A model call takes a fixed 30 s, the real governor's reaction to a
 * chat turn is reduced to busy intervals, and the internal-query gate is
 * reduced to its one relevant rule (a governed call waits for the governor
 * while it holds the slot). The simulation shows how the slot is spent under
 * that model; it does not measure provider behaviour.
 */
import {
  CuratorJobQueue,
  CuratorQueueWaitTimeoutError,
  type CuratorPriority,
  type CuratorTurn,
} from './curator-job-queue';
import {
  LegacyCuratorJobQueue,
  RESOLVE_MS,
  WINDOW_MS,
  drawWindows,
  seededRandom,
} from './curator-queue-simulation.test-support';

const GOVERNOR_CEILING_MS = 600_000;
const HOUR_MS = 3_600_000;

type Design = 'main' | 'A' | 'B';

interface PassSpec {
  readonly name: string;
  readonly priority: CuratorPriority;
  readonly arrivesAtMs: number;
  readonly windows: number;
}

/** Busy intervals of the governor, `[from, to)` in milliseconds. */
type BusyIntervals = ReadonlyArray<readonly [number, number]>;

function buildLoad(): PassSpec[] {
  const random = seededRandom(2584);
  const burst = [0, 3, 30, 54, 70, 100, 121, 134, 150, 162];
  const load: PassSpec[] = burst.map((seconds, index) => ({
    name: `bg${index + 1}`,
    priority: 'background' as const,
    arrivesAtMs: seconds * 1000,
    windows: drawWindows(random),
  }));
  const others: Array<[string, CuratorPriority, number]> = [
    ['co1', 'close-out', 90],
    ['user1', 'user', 120],
    ['co2', 'close-out', 200],
    ['co3', 'close-out', 260],
    ['co4', 'close-out', 320],
    ['user2', 'user', 400],
  ];
  for (const [name, priority, seconds] of others) {
    load.push({
      name,
      priority,
      arrivesAtMs: seconds * 1000,
      windows: drawWindows(random),
    });
  }
  return load;
}

const isGoverned = (spec: PassSpec): boolean => spec.priority !== 'user';

function busyAt(busy: BusyIntervals, at: number): boolean {
  return busy.some(([from, to]) => at >= from && at < to);
}

/** The moment a governor wait that starts at `at` ends: clear, or the ceiling. */
function clearAt(busy: BusyIntervals, at: number): number {
  const interval = busy.find(([from, to]) => at >= from && at < to);
  if (!interval) return at;
  return Math.min(interval[1], at + GOVERNOR_CEILING_MS);
}

interface PassRecord {
  readonly spec: PassSpec;
  finishedAtMs: number | null;
  timedOut: boolean;
  modelCalls: number;
}

interface Outcome {
  readonly passes: PassRecord[];
  /** Longest stretch in which one pass held the slot without a break, ms. */
  readonly longestSlotHoldMs: number;
}

async function simulate(
  design: Design,
  busy: BusyIntervals,
  startAtMs = 0,
): Promise<Outcome> {
  const origin = Date.now() - startAtMs;
  const now = (): number => Date.now() - origin;
  const sleepUntil = (at: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, Math.max(0, at - now())));

  const legacy = new LegacyCuratorJobQueue();
  const queue = new CuratorJobQueue();
  let longestSlotHoldMs = 0;

  const passes: PassRecord[] = buildLoad().map((spec) => ({
    spec,
    finishedAtMs: null,
    timedOut: false,
    modelCalls: 0,
  }));

  const body = async (
    record: PassRecord,
    turn: CuratorTurn | null,
  ): Promise<void> => {
    let holdStart = now();
    const endHold = (): void => {
      longestSlotHoldMs = Math.max(longestSlotHoldMs, now() - holdStart);
    };
    const call = async (ms: number): Promise<void> => {
      if (turn !== null) {
        const before = now();
        const yielded = await turn.yieldIfDue();
        if (yielded) {
          longestSlotHoldMs = Math.max(longestSlotHoldMs, before - holdStart);
          holdStart = now();
        }
      }
      let hold = 0;
      if (isGoverned(record.spec) && busyAt(busy, now())) {
        if (design === 'B' && turn !== null) {
          endHold();
          await turn.parkWhile(sleepUntil(clearAt(busy, now())));
          holdStart = now();
        } else {
          // Inside the slot, in the gate.
          hold = clearAt(busy, now()) - now();
        }
      }
      record.modelCalls++;
      await sleepUntil(now() + hold + ms);
    };
    for (let window = 0; window < record.spec.windows; window++) {
      await call(WINDOW_MS);
    }
    await call(RESOLVE_MS);
    endHold();
    record.finishedAtMs = now();
  };

  const settled: Array<Promise<void>> = passes.map(
    (record) =>
      new Promise<void>((resolve) => {
        const submit = async (): Promise<void> => {
          try {
            if (design === 'main') {
              await legacy.run(() => body(record, null));
            } else {
              await queue.run((turn) => body(record, turn), {
                priority: record.spec.priority,
                key: record.spec.name,
              });
            }
          } catch (error: unknown) {
            if (!(error instanceof CuratorQueueWaitTimeoutError)) throw error;
            record.timedOut = true;
          }
          resolve();
        };
        // A governed pass waits for the governor before it claims a queue
        // position (FU-16b-a), at most the governor ceiling.
        const arrives = record.spec.arrivesAtMs;
        const enters = isGoverned(record.spec)
          ? clearAt(busy, arrives)
          : arrives;
        setTimeout(() => void submit(), enters);
      }),
  );

  await jest.advanceTimersByTimeAsync(400 * HOUR_MS);
  await Promise.all(settled);
  return { passes, longestSlotHoldMs };
}

interface Row {
  readonly timedOut: {
    readonly user: number;
    readonly closeOut: number;
    readonly background: number;
  };
  readonly completed: number;
  readonly longestSlotHoldS: number;
}

function row(outcome: Outcome): Row {
  const timedOut = (priority: CuratorPriority): number =>
    outcome.passes.filter(
      (pass) => pass.spec.priority === priority && pass.timedOut,
    ).length;
  return {
    timedOut: {
      user: timedOut('user'),
      closeOut: timedOut('close-out'),
      background: timedOut('background'),
    },
    completed: outcome.passes.filter((pass) => pass.finishedAtMs !== null)
      .length,
    longestSlotHoldS: Math.round(outcome.longestSlotHoldMs / 1000),
  };
}

function randomPhases(seed: number): BusyIntervals {
  const random = seededRandom(seed);
  const intervals: Array<[number, number]> = [];
  let at = 0;
  while (at < 8 * HOUR_MS) {
    const busyFor = (60 + random() * 240) * 1000;
    intervals.push([at, at + busyFor]);
    at += busyFor + (20 + random() * 114) * 1000;
  }
  return intervals;
}

const DESIGNS: readonly Design[] = ['main', 'A', 'B'];

/** The expected numbers: timed-out user / close-out / background, completed, hold. */
const row3 = (
  user: number,
  closeOut: number,
  background: number,
  completed: number,
  longestSlotHoldS: number,
): Row => ({
  timedOut: { user, closeOut, background },
  completed,
  longestSlotHoldS,
});

describe('CuratorJobQueue under a busy governor', () => {
  const cases: Array<[string, BusyIntervals, Record<Design, Row>]> = [
    [
      // One busy phase of the full ceiling, from the second window of the burst.
      '(a) one 600 s phase',
      [[40_000, 40_000 + GOVERNOR_CEILING_MS]],
      {
        main: row3(2, 4, 8, 2, 760),
        A: row3(2, 0, 0, 14, 610),
        B: row3(0, 0, 0, 16, 120),
      },
    ],
    [
      '(b) busy for 2 hours',
      [[0, 2 * HOUR_MS]],
      {
        main: row3(0, 4, 9, 3, 3780),
        A: row3(0, 3, 9, 4, 3780),
        B: row3(0, 0, 0, 16, 120),
      },
    ],
    [
      '(c) short phases, about 70 % busy',
      randomPhases(7),
      {
        main: row3(2, 4, 9, 1, 636),
        A: row3(1, 0, 9, 6, 352),
        B: row3(0, 0, 0, 16, 120),
      },
    ],
  ];
  const results = new Map<string, Record<Design, Row>>();

  beforeAll(async () => {
    jest.useFakeTimers();
    try {
      for (const [label, busy] of cases) {
        const designs = {} as Record<Design, Row>;
        for (const design of DESIGNS) {
          designs[design] = row(await simulate(design, busy));
        }
        results.set(label, designs);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  const resultOf = (label: string): Record<Design, Row> => {
    const found = results.get(label);
    if (found === undefined) throw new Error(`no result for ${label}`);
    return found;
  };
  const classTimeouts = (r: Row): number =>
    r.timedOut.user + r.timedOut.closeOut;

  describe.each(cases)('%s', (label, _busy, expected) => {
    it.each(DESIGNS)('design %s matches the replayed numbers', (design) => {
      expect(resultOf(label)[design]).toEqual(expected[design]);
    });
  });

  it('design B times out no pass of any class in any case', () => {
    for (const [label] of cases) {
      const b = resultOf(label).B;
      expect(b.timedOut).toEqual({ user: 0, closeOut: 0, background: 0 });
      expect(b.completed).toBe(16);
    }
  });

  it('design B never holds the slot across a governor wait: its longest hold does not depend on the governor', () => {
    // 120 s is the first user pass alone in the slot: three windows and the
    // resolve call, no governor wait (the user class is ungoverned) and no
    // waiting pass of its class to yield to. A governed pass leaves the slot
    // at every busy call, so no governor phase lengthens any hold.
    const holds = cases.map(([label]) => resultOf(label).B.longestSlotHoldS);
    expect(holds).toEqual([120, 120, 120]);
    expect(120_000).toBe(4 * WINDOW_MS);
    // Far below a hold inside the slot, which grows with the governor phase.
    for (const [label] of cases) {
      const r = resultOf(label);
      expect(r.B.longestSlotHoldS).toBeLessThan(r.A.longestSlotHoldS);
      expect(r.B.longestSlotHoldS).toBeLessThan(r.main.longestSlotHoldS);
    }
  });

  it('design A times out passes of the user or close-out class in at least one case', () => {
    const hit = cases.filter(([label]) => classTimeouts(resultOf(label).A) > 0);
    expect(hit.length).toBeGreaterThan(0);
  });

  it('the main queue times out passes of the user or close-out class in every case', () => {
    for (const [label] of cases) {
      expect(classTimeouts(resultOf(label).main)).toBeGreaterThan(0);
    }
  });

  it('design B completes strictly more passes than A and main in every case', () => {
    for (const [label] of cases) {
      const r = resultOf(label);
      expect(r.B.completed).toBeGreaterThan(r.A.completed);
      expect(r.B.completed).toBeGreaterThan(r.main.completed);
    }
  });
});
