/**
 * Seeded random interleaving of the whole curator scheduler (TASK_2026_2584).
 *
 * The queue, the governor park, the clearance wait, `stop()` and the joins of
 * `curate()` each have their own spec. This one runs them TOGETHER, because the
 * defects found in review were all interleavings: a stop that landed while a
 * pass waited for the governor, a user join that landed in a park, a checkpoint
 * that waited inside the slot.
 *
 * The real `MemoryCuratorService`, `CuratorJobQueue` and `CuratorPassAdmission`
 * run against three fakes: a controllable background-work governor (it keeps its
 * open waits, honours the abort signal and ends a wait with `'timeout'` after
 * 600 s like the real one), a model that spends 20 to 40 s of fake time per call
 * and counts what it is asked, and a store that records its writes. Fake timers
 * drive the clock. Each seed is a random script of 40 to 80 steps (advance the
 * clock, then one action: curate, join, abort, stop, governor busy or clear,
 * capture-owner change, a burst, a disposed governor), then a drain. `stop()`
 * followed by more `curate()` calls is the restart.
 *
 * ## Invariants, and where each one is asserted
 *
 * 1. Exactly one final state per pass (ran, deferred, stalled, error), reached
 *    exactly once, shared by every coalesced caller: `checkPass`, `checkEnd`.
 * 2. No pass runs twice, no window is extracted twice, resolve is called at
 *    most once: `startCall` (a model call after a stop) and `checkPass`.
 * 3. No row is written twice, a pass that ran wrote exactly what it resolved,
 *    and nothing else wrote anything: `insertMemoryWithChunks` and `checkPass`.
 *    A stop after the last checkpoint is allowed to finish and store its work.
 * 4. No wait outlives a stop: `afterStop`.
 * 5. At most one model call in flight, and one slot holder: `startCall` and
 *    `checkLive`.
 * 6. No pass holds the slot without a model call in flight (a governor wait
 *    inside the slot would): `checkLive`, at every step.
 * 7. Every model call is governor-admitted and carries the live class of its
 *    pass: `startCall`.
 * 8. A pass that timed out, was refused or was deferred before it started made
 *    no model call and wrote nothing: `checkPass`.
 * 9. A capture-owner change while the pass is outside the slot (queued for its
 *    first turn, yielded or parked, no model call in flight) ends it: it never
 *    starts another model call and never settles as `ran`: `startCall` and
 *    `checkPass`. A change while a model call is in flight is not marked: the
 *    owner is checked only when the pass gave its slot back, and at dispatch.
 * 10. A `stop()` while an EXTRACT call is in flight and more windows are still
 *    to come ends the pass as the host-shutdown deferral at its next
 *    checkpoint: it starts neither another extract call nor the resolve call:
 *    `stop`, `startCall` and `checkPass`. Only a stop during the last extract
 *    call or the resolve call may be followed by later work (the held case,
 *    invariant 3).
 *
 * A failure message starts with `seed=<n> step=<i>`.
 */
import 'reflect-metadata';
import type {
  BackgroundWorkAdmission,
  Logger,
  WhenClearOptions,
  WhenClearOutcome,
} from '@ptah-extension/vscode-core';
import type {
  ICompactionCallbackRegistry,
  ITranscriptReader,
} from '@ptah-extension/memory-contracts';
import {
  MemoryCuratorService,
  type CuratorRunStats,
} from './memory-curator.service';
import type { CuratorJobQueue } from './curator-llm/curator-job-queue';
import type {
  CuratorCallOptions,
  CuratorExtraction,
  ExtractedMemoryDraft,
  ICuratorLLM,
  ResolvedMemoryDraft,
} from './curator-llm/curator-llm.interface';
import type { MemoryStore } from './memory.store';
import { seededRandom } from './curator-llm/curator-queue-simulation.test-support';

/** The starvation ceiling of the real governor. */
const GOVERNOR_CEILING_MS = 600_000;

/** A fixed list: a failure names its seed, and the seed replays it. */
const SEEDS: readonly number[] = Array.from(
  { length: 60 },
  (_, index) => 2584 + index * 7919,
);

const SESSIONS = ['s0', 's1', 's2', 's3', 's4'] as const;
const WORKSPACE = '/ws';
const FILLER = 'abcdefghij'.repeat(2000);
const FINISHED_LOG = '[memory-curator] curator pass finished';
const JOINED_LOG =
  '[memory-curator] user-initiated curate joined an in-flight pass; it was promoted to the user lane';

const COUNTER_NAMES = [
  'ranToCompletion',
  'firstTurnTimeout',
  'queueFull',
  'sliceYield',
  'parkOpened',
  'parkEndedByClear',
  'parkEndedByCeiling',
  'parkEndedByUserJoin',
  'stopDuringPreQueueWait',
  'stopDuringPark',
  'stopDuringYield',
  'stopWhileRunning',
  'callerAbort',
  'ownerChangeStalled',
  'promoteOfQueuedPass',
  'heldCase',
  'ownerFlipWhileParked',
  'ownerFlipWhileYieldedOrQueued',
  'stopRunningBeforeLastWindow',
] as const;
type CounterName = (typeof COUNTER_NAMES)[number];

/** Across all seeds; asserted in the last test of the file. */
const counters = Object.fromEntries(
  COUNTER_NAMES.map((name) => [name, 0]),
) as Record<CounterName, number>;
let seedsRun = 0;

type CurateInput = Parameters<MemoryCuratorService['curate']>[0];
type Kind = 'ran' | 'deferred' | 'stalled' | 'error';
type Action =
  | 'none'
  | 'curate'
  | 'join'
  | 'abort'
  | 'stop'
  | 'busy'
  | 'clear'
  | 'owner'
  | 'burst'
  | 'dispose';

interface Context {
  stops: number;
  /** True only while `curate()` runs synchronously: the clearance wait opens there. */
  inCurateSync: boolean;
  action: Action;
  onWaitOpened(wait: GovernorWait): void;
  onWaitEnded(wait: GovernorWait, cause: WaitCause): void;
}

type WaitCause = 'clear' | 'timeout' | 'abort' | 'dispose';

interface GovernorWait {
  readonly kind: 'clearance' | 'park';
  readonly generation: number;
  ended: WaitCause | null;
  readonly end: (cause: WaitCause) => void;
}

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

/** The governor as the curator sees it: busy, clear, disposed. */
class FakeGovernor implements BackgroundWorkAdmission {
  busy = false;
  disposed = false;
  readonly waits: GovernorWait[] = [];

  constructor(private readonly ctx: Context) {}

  isClear(): boolean {
    return !this.busy && !this.disposed;
  }

  whenClear(options: WhenClearOptions = {}): Promise<WhenClearOutcome> {
    const { signal } = options;
    if (this.disposed) return Promise.reject(abortError());
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.isClear()) return Promise.resolve('clear');
    return new Promise<WhenClearOutcome>((resolve, reject) => {
      const onAbort = (): void => end('abort');
      const timer = setTimeout(() => end('timeout'), GOVERNOR_CEILING_MS);
      const end = (cause: WaitCause): void => {
        if (wait.ended !== null) return;
        wait.ended = cause;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.ctx.onWaitEnded(wait, cause);
        if (cause === 'clear') resolve('clear');
        else if (cause === 'timeout') resolve('timeout');
        else reject(abortError());
      };
      const wait: GovernorWait = {
        kind: this.ctx.inCurateSync ? 'clearance' : 'park',
        generation: this.ctx.stops,
        ended: null,
        end,
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waits.push(wait);
      this.ctx.onWaitOpened(wait);
    });
  }

  open(kind?: GovernorWait['kind']): GovernorWait[] {
    return this.waits.filter(
      (wait) =>
        wait.ended === null && (kind === undefined || wait.kind === kind),
    );
  }

  goClear(): void {
    this.busy = false;
    for (const wait of this.open()) wait.end('clear');
  }

  dispose(): void {
    this.disposed = true;
    for (const wait of this.open()) wait.end('dispose');
  }
}

interface Pass {
  readonly tag: string;
  readonly key: string | null;
  readonly windows: number;
  readonly stopsAtCreate: number;
  readonly controller: AbortController | null;
  readonly hasOwnerCheck: boolean;
  userClass: boolean;
  abortFired: boolean;
  ownerHolds: boolean;
  calls: number;
  readonly extractCalls: Map<number, number>;
  resolveCalls: number;
  resolveReturned: number;
  /** True once the resolve call started: the extract phase is finished. */
  inResolve: boolean;
  /** The window of the extract call in flight; null for the resolve call. */
  callWindow: number | null;
  stopDuringResolve: boolean;
  /** Invariant 9: owner changed while outside the slot; no call, not `ran`. */
  mustNotCall: boolean;
  /** Invariant 10: stopped during an extract call with windows still to come. */
  stoppedBeforeLastWindow: boolean;
  readonly writes: Map<number, number>;
  result: CuratorRunStats | null;
  settled: number;
}

interface Call {
  readonly pass: Pass;
  readonly joined: boolean;
  settled: number;
  result: CuratorRunStats | null;
}

function classify(result: CuratorRunStats): Kind {
  if (result.deferral !== undefined) return 'deferred';
  if (result.outcome === 'ran') return 'ran';
  if (result.outcome === 'stalled') return 'stalled';
  return 'error';
}

function makeLogger(): Logger & { info: jest.Mock } {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger & { info: jest.Mock };
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 100; turn++) await Promise.resolve();
};

async function advance(ms: number): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
  await flush();
}

async function runSeed(seed: number): Promise<void> {
  const rng = seededRandom(seed);
  const modelRng = seededRandom(seed ^ 0x5bd1e995);
  const violations: string[] = [];
  const violate = (message: string): void => {
    violations.push(message);
  };
  const failIf = (condition: boolean, message: string): void => {
    if (condition) throw new Error(message);
  };

  const ctx: Context = {
    stops: 0,
    inCurateSync: false,
    action: 'none',
    onWaitOpened: (wait) => {
      if (wait.kind === 'park') counters.parkOpened++;
    },
    onWaitEnded: (wait, cause) => {
      if (wait.kind === 'park') {
        if (cause === 'clear') counters.parkEndedByClear++;
        if (cause === 'timeout') counters.parkEndedByCeiling++;
        if (cause === 'abort' && ctx.action === 'join') {
          counters.parkEndedByUserJoin++;
        }
        if (cause === 'abort' && ctx.action === 'stop') {
          counters.stopDuringPark++;
        }
      } else if (cause === 'abort' && ctx.action === 'stop') {
        counters.stopDuringPreQueueWait++;
      }
    },
  };
  const governor = new FakeGovernor(ctx);
  const logger = makeLogger();

  const passes = new Map<string, Pass>();
  const allPasses: Pass[] = [];
  const calls: Call[] = [];
  /** The live pass of each coalescing key, as the service keeps `inFlight`. */
  const active = new Map<string, Pass>();
  let inFlight = 0;
  let callPass: Pass | null = null;
  let passNumber = 0;

  const startCall = (
    pass: Pass,
    what: string,
    options: CuratorCallOptions | undefined,
  ): void => {
    if (inFlight !== 0) {
      violate(`${what} of ${pass.tag} started while a model call is in flight`);
    }
    if (ctx.stops > pass.stopsAtCreate) {
      violate(`${what} of ${pass.tag} started after a stop() of its epoch`);
    }
    if (options?.governorAdmitted !== true) {
      violate(`${what} of ${pass.tag} lacks governorAdmitted`);
    }
    const expected = pass.userClass ? true : undefined;
    if (options?.userInitiated !== expected) {
      violate(
        `${what} of ${pass.tag} has userInitiated=${String(options?.userInitiated)}, live class says ${String(expected)}`,
      );
    }
    if (pass.mustNotCall) {
      violate(
        `${what} of ${pass.tag} started after its capture owner changed outside the slot`,
      );
    }
    if (pass.stoppedBeforeLastWindow) {
      violate(
        `${what} of ${pass.tag} started after a stop() during an extract call with windows to come`,
      );
    }
    inFlight++;
    callPass = pass;
    pass.calls++;
  };
  const endCall = (): void => {
    inFlight--;
    callPass = null;
  };
  const modelTime = (): Promise<void> =>
    new Promise((resolve) =>
      setTimeout(resolve, 20_000 + Math.floor(modelRng() * 20_001)),
    );
  const tagOf = (text: string): { pass: Pass; window: number } => {
    const found = /tag=(p\d+)-w(\d+)/.exec(text);
    const pass = found === null ? undefined : passes.get(found[1]);
    if (found === null || pass === undefined) {
      throw new Error('a model call carries no pass tag');
    }
    return { pass, window: Number(found[2]) };
  };

  const llm: ICuratorLLM = {
    async extract(
      transcript: string,
      _signal?: AbortSignal,
      options?: CuratorCallOptions,
    ): Promise<CuratorExtraction> {
      const { pass, window } = tagOf(transcript);
      startCall(pass, `extract w${window}`, options);
      pass.callWindow = window;
      pass.extractCalls.set(window, (pass.extractCalls.get(window) ?? 0) + 1);
      await modelTime();
      endCall();
      const draft: ExtractedMemoryDraft = {
        kind: 'fact',
        subject: `tag=${pass.tag}-w${window}`,
        content: `fact ${pass.tag} ${window}`,
        salienceHint: 0.5,
      };
      return { status: 'extracted', drafts: [draft] };
    },
    async resolve(
      drafts: readonly ExtractedMemoryDraft[],
      _related: readonly unknown[],
      _signal?: AbortSignal,
      options?: CuratorCallOptions,
    ): Promise<readonly ResolvedMemoryDraft[]> {
      const { pass } = tagOf(drafts[0]?.subject ?? '');
      startCall(pass, 'resolve', options);
      pass.callWindow = null;
      pass.resolveCalls++;
      pass.inResolve = true;
      await modelTime();
      endCall();
      pass.resolveReturned = drafts.length;
      return drafts.map((draft) => ({ ...draft, mergeTargetId: null }));
    },
  } as ICuratorLLM;

  const store = {
    list: () => ({ memories: [], total: 0 }),
    findMergeCandidates: () => [],
    getById: () => undefined,
    appendChunks: async () => {
      violate('a merge was written, but no draft named a merge target');
      return 'refused';
    },
    insertMemoryWithChunks: async (memory: { subject: string | null }) => {
      const { pass, window } = tagOf(memory.subject ?? '');
      const count = (pass.writes.get(window) ?? 0) + 1;
      pass.writes.set(window, count);
      if (count > 1) violate(`row ${pass.tag}-w${window} written twice`);
    },
  } as unknown as MemoryStore;

  const svc = new MemoryCuratorService(
    logger,
    {
      register: () => () => undefined,
    } as unknown as ICompactionCallbackRegistry,
    store,
    { read: jest.fn() } as unknown as ITranscriptReader,
    llm,
    null,
    null,
    null,
    undefined,
    governor,
  );
  const queue = (svc as unknown as { jobQueue: CuratorJobQueue }).jobQueue;
  svc.start();

  const onPassSettled = (pass: Pass, result: CuratorRunStats): void => {
    pass.result = result;
    pass.settled++;
    if (pass.key !== null && active.get(pass.key) === pass) {
      active.delete(pass.key);
    }
    const kind = classify(result);
    if (kind === 'ran') {
      counters.ranToCompletion++;
      if (pass.stopDuringResolve) counters.heldCase++;
    } else if (kind === 'deferred') {
      if (result.deferral === 'curator-queue-wait-timeout') {
        if (result.refundSlot === true) counters.queueFull++;
        else counters.firstTurnTimeout++;
      }
      if (result.deferral === 'caller-aborted') counters.callerAbort++;
    } else if (kind === 'error' && pass.abortFired) {
      counters.callerAbort++;
    } else if (kind === 'stalled' && pass.hasOwnerCheck && !pass.ownerHolds) {
      counters.ownerChangeStalled++;
    }
  };

  const curate = (spec: {
    sessionId: string;
    cls: 'background' | 'close-out' | 'user';
    windows: number;
    withSignal: boolean;
    ownerCheck: boolean;
  }): Pass => {
    const key =
      spec.sessionId === '' ? null : `${WORKSPACE}::${spec.sessionId}`;
    const existing = key === null ? undefined : active.get(key);
    const joined = existing !== undefined;
    let pass = existing;
    if (pass === undefined) {
      const tag = `p${passNumber++}`;
      pass = {
        tag,
        key,
        windows: spec.windows,
        stopsAtCreate: ctx.stops,
        controller: spec.withSignal ? new AbortController() : null,
        hasOwnerCheck: spec.ownerCheck,
        userClass: spec.cls === 'user',
        abortFired: false,
        ownerHolds: true,
        calls: 0,
        extractCalls: new Map(),
        resolveCalls: 0,
        resolveReturned: 0,
        inResolve: false,
        callWindow: null,
        stopDuringResolve: false,
        mustNotCall: false,
        stoppedBeforeLastWindow: false,
        writes: new Map(),
        result: null,
        settled: 0,
      };
      passes.set(tag, pass);
      allPasses.push(pass);
      if (key !== null) active.set(key, pass);
    } else if (spec.cls === 'user') {
      pass.userClass = true;
    }
    const target = pass;
    const infoBefore = logger.info.mock.calls.filter(
      (call) => call[0] === JOINED_LOG,
    ).length;
    const unstarted = target.calls === 0;
    const input: CurateInput = {
      sessionId: spec.sessionId,
      workspaceRoot: WORKSPACE,
      transcript: Array.from(
        { length: spec.windows },
        (_, window) => `USER: tag=${target.tag}-w${window} ${FILLER}`,
      ).join('\n\n'),
      ...(spec.cls === 'user' ? { userInitiated: true } : {}),
      ...(spec.cls === 'close-out' ? { priority: 'close-out' as const } : {}),
      ...(target.controller !== null && !joined
        ? { signal: target.controller.signal }
        : {}),
      ...(spec.ownerCheck && !joined
        ? { captureOwnerHolds: () => target.ownerHolds }
        : {}),
    };
    ctx.inCurateSync = true;
    let promise: Promise<CuratorRunStats>;
    try {
      promise = svc.curate(input);
    } finally {
      ctx.inCurateSync = false;
    }
    const call: Call = { pass: target, joined, settled: 0, result: null };
    calls.push(call);
    promise.then(
      (result) => {
        call.settled++;
        call.result = result;
        if (!joined) onPassSettled(target, result);
      },
      (error: unknown) => {
        call.settled++;
        violate(
          `curate() rejected: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
    if (joined && spec.cls === 'user') {
      const promotedInQueue =
        logger.info.mock.calls.filter((entry) => entry[0] === JOINED_LOG)
          .length > infoBefore;
      if (
        promotedInQueue &&
        unstarted &&
        queue.waiting > 0 &&
        governor.open('park').length === 0
      ) {
        counters.promoteOfQueuedPass++;
      }
    }
    return target;
  };

  const liveClass = (): 'background' | 'close-out' | 'user' => {
    const roll = rng();
    if (roll < 0.5) return 'background';
    return roll < 0.75 ? 'close-out' : 'user';
  };
  const randomCurate = (): void => {
    curate({
      sessionId:
        rng() < 0.1 ? '' : SESSIONS[Math.floor(rng() * SESSIONS.length)],
      cls: liveClass(),
      windows: 1 + Math.floor(rng() * 8),
      withSignal: rng() < 0.3,
      ownerCheck: rng() < 0.25,
    });
  };

  const unsettledPasses = (): Pass[] =>
    allPasses.filter((pass) => pass.settled === 0);

  /** Invariants 5 and 6, and the accounting of passes, at a quiet moment. */
  const checkLive = (): void => {
    failIf(violations.length > 0, violations[0]);
    const holders = queue.pending - queue.waiting;
    failIf(
      holders !== 0 && holders !== 1,
      `the queue has ${holders} slot holders`,
    );
    failIf(inFlight > 1, `${inFlight} model calls in flight`);
    failIf(
      holders === 1 && inFlight !== 1,
      'a pass holds the queue slot while no model call is in flight (a wait inside the slot)',
    );
    failIf(
      inFlight === 1 && holders !== 1,
      'a model call is in flight without a slot holder',
    );
    failIf(
      unsettledPasses().length !==
        governor.open('clearance').length + queue.pending,
      `${unsettledPasses().length} unsettled passes, ${governor.open('clearance').length} in a clearance wait, ${queue.pending} in the queue`,
    );
  };

  const drawAdvance = (): number => {
    const roll = rng();
    if (roll < 0.14) return 0;
    if (roll < 0.34) return 1 + Math.floor(rng() * 5_000);
    if (roll < 0.9) return Math.floor(rng() * 90_000);
    return Math.floor(rng() * 25 * 60_000);
  };

  const afterStop = async (): Promise<void> => {
    await advance(1);
    const stale = governor.open().filter((wait) => wait.generation < ctx.stops);
    failIf(
      stale.length > 0,
      `${stale.length} governor wait(s) created before the stop are still open`,
    );
    failIf(
      queue.pending !== inFlight,
      `after the stop the queue holds ${queue.pending} entries for ${inFlight} model call(s)`,
    );
  };

  const stop = async (): Promise<void> => {
    if (inFlight === 1) {
      counters.stopWhileRunning++;
      if (callPass?.inResolve === true) callPass.stopDuringResolve = true;
      const running = callPass;
      if (
        running !== null &&
        !running.inResolve &&
        running.callWindow !== null &&
        running.callWindow < running.windows - 1
      ) {
        running.stoppedBeforeLastWindow = true;
        counters.stopRunningBeforeLastWindow++;
      }
    }
    const startedIdle =
      unsettledPasses().filter((pass) => pass.calls > 0).length - inFlight;
    if (startedIdle > governor.open('park').length) counters.stopDuringYield++;
    ctx.stops++;
    svc.stop();
    active.clear();
    svc.start();
    await afterStop();
  };

  /**
   * The queue entry of a keyed pass of the current epoch. Read through the
   * private set, as `queue` is: the entry says whether the pass is parked, or
   * waits for a turn (first one or after a yield). Absent while the pass still
   * waits for the governor before the queue, and for unkeyed passes.
   */
  const entryOf = (
    pass: Pass,
  ): { readonly state: string; readonly started: boolean } | undefined => {
    if (pass.key === null) return undefined;
    const entries = [
      ...(
        queue as unknown as {
          entries: Set<{
            key: string | null;
            epoch: number;
            state: string;
            started: boolean;
          }>;
        }
      ).entries,
    ].filter(
      (entry) => entry.key === pass.key && entry.epoch === pass.stopsAtCreate,
    );
    return entries.length === 1 ? entries[0] : undefined;
  };

  /**
   * Invariant 9: at a step boundary a pass with no model call in flight is
   * outside the slot, so its owner change must end it. A pass with a call in
   * flight is not marked: it checks the owner only after it gave the slot back.
   */
  const flipOwner = (pass: Pass): void => {
    const first = pass.ownerHolds;
    pass.ownerHolds = false;
    if (!first || callPass === pass) return;
    pass.mustNotCall = true;
    const entry = entryOf(pass);
    if (entry?.state === 'parked') counters.ownerFlipWhileParked++;
    else if (entry?.state === 'ready') counters.ownerFlipWhileYieldedOrQueued++;
  };

  const act = async (action: Action): Promise<void> => {
    ctx.action = action;
    switch (action) {
      case 'curate':
        randomCurate();
        break;
      case 'join': {
        const targets = [...active.values()];
        if (targets.length === 0) {
          randomCurate();
          break;
        }
        const target = targets[Math.floor(rng() * targets.length)];
        curate({
          sessionId: (target.key ?? '').split('::')[1],
          cls: rng() < 0.7 ? 'user' : 'close-out',
          windows: target.windows,
          withSignal: false,
          ownerCheck: false,
        });
        break;
      }
      case 'abort': {
        const targets = unsettledPasses().filter(
          (pass) => pass.controller !== null && !pass.abortFired,
        );
        if (targets.length === 0) break;
        const target = targets[Math.floor(rng() * targets.length)];
        target.abortFired = true;
        target.controller?.abort();
        break;
      }
      case 'stop':
        await stop();
        break;
      case 'busy':
        governor.busy = true;
        break;
      case 'clear':
        governor.goClear();
        break;
      case 'owner': {
        const targets = unsettledPasses().filter((pass) => pass.hasOwnerCheck);
        if (targets.length > 0) {
          flipOwner(targets[Math.floor(rng() * targets.length)]);
        }
        break;
      }
      case 'burst':
        for (let n = 0; n < 20; n++) {
          curate({
            sessionId: '',
            cls: 'background',
            windows: 1 + Math.floor(rng() * 3),
            withSignal: false,
            ownerCheck: false,
          });
        }
        break;
      case 'dispose':
        governor.dispose();
        break;
      default:
        break;
    }
    await flush();
    ctx.action = 'none';
  };

  const drawAction = (late: boolean): Action => {
    const roll = rng() * 100;
    if (roll < 36) return 'curate';
    if (roll < 48) return 'join';
    if (roll < 54) return 'abort';
    if (roll < 61) return 'stop';
    if (roll < 72) return 'busy';
    if (roll < 82) return 'clear';
    if (roll < 90) return 'owner';
    if (roll < 93) return 'burst';
    if (late && !governor.disposed && roll < 95) return 'dispose';
    return 'curate';
  };

  const checkPass = (pass: Pass): void => {
    const result = pass.result;
    failIf(
      result === null || pass.settled !== 1,
      `${pass.tag} settled ${pass.settled} times`,
    );
    if (result === null) return;
    const kind = classify(result);
    const extracted = [...pass.extractCalls.keys()].sort((a, b) => a - b);
    for (const [window, count] of pass.extractCalls) {
      failIf(
        count > 1,
        `${pass.tag} extracted window ${window} ${count} times`,
      );
    }
    failIf(
      extracted.some((window, index) => window !== index),
      `${pass.tag} extracted windows out of order: ${extracted.join(',')}`,
    );
    failIf(
      pass.resolveCalls > 1,
      `${pass.tag} resolved ${pass.resolveCalls} times`,
    );
    let writes = 0;
    for (const [window, count] of pass.writes) {
      failIf(count > 1, `${pass.tag} wrote row ${window} ${count} times`);
      writes += count;
    }
    if (kind === 'ran') {
      failIf(
        extracted.length !== pass.windows ||
          pass.resolveCalls !== 1 ||
          pass.resolveReturned !== pass.windows,
        `${pass.tag} ran with ${extracted.length} of ${pass.windows} windows and ${pass.resolveCalls} resolve call(s)`,
      );
      failIf(
        writes !== pass.windows ||
          result.created !== pass.windows ||
          result.extracted !== pass.windows ||
          result.merged !== 0 ||
          result.skipped !== 0,
        `${pass.tag} ran but stored ${writes} rows (stats ${JSON.stringify(result)}), resolved ${pass.resolveReturned}`,
      );
    } else {
      failIf(
        writes !== 0,
        `${pass.tag} ended ${kind} but wrote ${writes} rows`,
      );
    }
    if (kind === 'error') {
      failIf(!pass.abortFired, `${pass.tag} ended in error with no abort`);
    }
    if (kind === 'stalled') {
      failIf(
        !pass.hasOwnerCheck || pass.ownerHolds,
        `${pass.tag} stalled with no capture-owner change`,
      );
    }
    if (pass.mustNotCall) {
      failIf(
        kind === 'ran',
        `${pass.tag} ran although its capture owner changed while it was outside the slot`,
      );
    }
    if (pass.stoppedBeforeLastWindow) {
      const byStop = kind === 'deferred' && result.deferral === 'host-shutdown';
      const byAbort =
        pass.abortFired &&
        (kind === 'error' ||
          (kind === 'deferred' && result.deferral === 'caller-aborted'));
      failIf(
        !byStop && !byAbort,
        `${pass.tag} was stopped during an extract call with windows to come but ended ${kind} (${String(result.deferral)})`,
      );
    }
    if (kind === 'deferred') {
      const reason = result.deferral;
      failIf(
        reason !== 'curator-queue-wait-timeout' &&
          reason !== 'host-shutdown' &&
          reason !== 'caller-aborted',
        `${pass.tag} deferred for the unexpected reason ${String(reason)}`,
      );
      failIf(
        reason === 'curator-queue-wait-timeout' && pass.calls !== 0,
        `${pass.tag} timed out in the queue but made ${pass.calls} model call(s)`,
      );
      failIf(
        reason === 'caller-aborted' && !pass.abortFired,
        `${pass.tag} deferred as caller-aborted but nobody aborted`,
      );
      failIf(
        reason === 'host-shutdown' && ctx.stops === 0 && !governor.disposed,
        `${pass.tag} deferred as host-shutdown with no stop and no disposed governor`,
      );
    }
  };

  const checkEnd = (): void => {
    for (const pass of allPasses) checkPass(pass);
    for (const call of calls) {
      failIf(
        call.settled !== 1,
        `a curate() call settled ${call.settled} times`,
      );
      failIf(
        call.result !== call.pass.result,
        `a coalesced caller of ${call.pass.tag} got another result than its pass`,
      );
    }
    failIf(queue.pending !== 0, `${queue.pending} entries left in the queue`);
    failIf(
      governor.open().length > 0,
      `${governor.open().length} governor wait(s) left open`,
    );
    failIf(inFlight !== 0, `${inFlight} model call(s) still in flight`);
  };

  let step = 'setup';
  try {
    const steps = 40 + Math.floor(rng() * 41);
    for (let index = 0; index < steps; index++) {
      step = String(index);
      await advance(drawAdvance());
      checkLive();
      await act(drawAction(index >= steps * 0.75));
      checkLive();
    }
    step = 'drain';
    governor.goClear();
    await flush();
    for (let turn = 0; turn < 300 && unsettledPasses().length > 0; turn++) {
      await advance(120_000);
      checkLive();
    }
    failIf(
      unsettledPasses().length > 0,
      'a pass never settled after the drain',
    );
    ctx.stops++;
    svc.stop();
    await afterStop();
    checkEnd();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`seed=${seed} step=${step}: ${message}`, {
      cause: error,
    });
  } finally {
    svc.stop();
    governor.dispose();
    for (const call of logger.info.mock.calls) {
      const meta = call[1] as { slices?: number } | undefined;
      if (call[0] === FINISHED_LOG && (meta?.slices ?? 0) > 1) {
        counters.sliceYield++;
      }
    }
  }
}

describe('MemoryCuratorService, scheduler interleavings', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 1_800_000_000_000 });
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each(SEEDS)('seed %i', async (seed) => {
    await runSeed(seed);
    seedsRun++;
  });

  it('exercised every transition of the scheduler at least once', () => {
    // A filtered run (`-t seed`) sees only some seeds, so the totals mean
    // nothing there.
    if (seedsRun !== SEEDS.length) return;
    for (const name of COUNTER_NAMES) {
      expect(`${name}=${counters[name]}`).not.toMatch(/=0$/);
    }
    // The three situations of invariants 9 and 10 must be common, not rare.
    for (const name of [
      'ownerFlipWhileParked',
      'ownerFlipWhileYieldedOrQueued',
      'stopRunningBeforeLastWindow',
    ] as const) {
      expect(counters[name]).toBeGreaterThan(4);
    }
  });
});
