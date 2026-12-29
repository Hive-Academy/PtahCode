/**
 * `MemoryCuratorService` admission — TASK_2026_437 FU-16b-a and C14 (f).
 *
 * ## FU-16b-a — `memory:runNow` behind a governed background pass
 *
 * The fake LLM below reproduces the internal-query gate's one relevant rule:
 * a call on the BACKGROUND lane (`userInitiated` not set) waits for the
 * governor before it answers; a user-initiated call does not. With the old
 * order — enter `CuratorJobQueue`, then meet the governor inside the first
 * call — a background pass held by a generating turn sat at the head of the
 * queue and the user's pass waited behind it. These specs fail against that
 * order: the manual pass never resolves while the turn is generating.
 *
 * ## C14 (f) — network back-off
 *
 * A `provider-unreachable` stall opens the back-off; later BACKGROUND passes
 * defer at dispatch with their input untouched (`stalled`), a user-initiated
 * pass is never deferred, and the first answered pass clears it.
 */
import 'reflect-metadata';
import {
  BackgroundWorkGovernor,
  type Logger,
} from '@ptah-extension/vscode-core';
import type {
  CuratorCallOptions,
  ICompactionCallbackRegistry,
  ITranscriptReader,
} from '@ptah-extension/memory-contracts';
import { MemoryCuratorService } from './memory-curator.service';
import type { MemoryStore } from './memory.store';
import type {
  CuratorExtraction,
  ICuratorLLM,
} from './curator-llm/curator-llm.interface';

const TRANSCRIPT = '{"type":"user","content":"remember the lanes"}';

type Info = jest.Mock & ((message: string, meta?: unknown) => void);

function makeLogger(): Logger & { info: Info; warn: jest.Mock } {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger & { info: Info; warn: jest.Mock };
}

/** A generating chat turn, as the real governor computes it. */
function generatingTurn(logger: Logger) {
  const governor = new BackgroundWorkGovernor(logger);
  let busy = true;
  let notify: () => void = () => undefined;
  governor.addForegroundSource({
    isForegroundBusy: () => busy,
    onForegroundChange: (listener) => {
      notify = listener;
      return () => undefined;
    },
  });
  return {
    governor,
    endTurn: () => {
      busy = false;
      notify();
    },
  };
}

function build(opts: {
  logger: Logger;
  extract: jest.Mock;
  governor?: BackgroundWorkGovernor | null;
  /** Spies a spec reads to prove nothing was resolved or written. */
  resolve?: jest.Mock;
  insert?: jest.Mock;
}): MemoryCuratorService {
  return new MemoryCuratorService(
    opts.logger,
    {
      register: jest.fn(() => () => undefined),
    } as unknown as ICompactionCallbackRegistry,
    {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks:
        opts.insert ?? jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore,
    { read: jest.fn() } as unknown as ITranscriptReader,
    {
      extract: opts.extract,
      resolve: opts.resolve ?? jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM,
    null,
    null,
    null,
    undefined,
    opts.governor ?? null,
  );
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

const EXTRACTED: CuratorExtraction = { status: 'extracted', drafts: [] };
const UNREACHABLE: CuratorExtraction = {
  status: 'stalled',
  reason: 'provider-unreachable',
  providerId: 'openai-codex',
};

describe('MemoryCuratorService — a background pass waits for the governor BEFORE the job queue (FU-16b-a)', () => {
  function harness() {
    const logger = makeLogger();
    const turn = generatingTurn(logger);
    // The gate's rule: background-lane calls wait for clearance.
    const extract = jest.fn(
      async (
        _transcript: string,
        _signal: AbortSignal | undefined,
        options: CuratorCallOptions,
      ): Promise<CuratorExtraction> => {
        if (options.userInitiated !== true) await turn.governor.whenClear();
        return EXTRACTED;
      },
    );
    const svc = build({ logger, extract, governor: turn.governor });
    return { svc, extract, logger, ...turn };
  }

  it('runNow during a chat turn completes while a background pass for another session is pending', async () => {
    const { svc, extract, governor, endTurn } = harness();

    const background = svc.curate({
      sessionId: 'background-1',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    let backgroundSettled = false;
    void background.then(() => (backgroundSettled = true));

    const manual = await svc.curate({
      sessionId: 'manual-1',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
      userInitiated: true,
    });

    expect(manual.outcome).toBe('ran');
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0][2]).toEqual({
      userInitiated: true,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
    await flush();
    expect(backgroundSettled).toBe(false);

    endTurn();
    await expect(background).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(extract.mock.calls[1][2]).toEqual({
      userInitiated: undefined,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
    governor.dispose();
  });

  it('background passes still wait: nothing is dispatched until the turn ends', async () => {
    const { svc, extract, governor, endTurn } = harness();

    const first = svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    const second = svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    await flush();
    expect(extract).not.toHaveBeenCalled();

    endTurn();
    await Promise.all([first, second]);
    expect(extract).toHaveBeenCalledTimes(2);
    governor.dispose();
  });

  it('promotes a same-session background pass still waiting for clearance', async () => {
    const { svc, extract, logger, governor } = harness();
    const input = {
      sessionId: 'shared-1',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    };

    const background = svc.curate(input);
    const manual = svc.curate({ ...input, userInitiated: true });

    await expect(manual).resolves.toMatchObject({ outcome: 'ran' });
    await expect(background).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0][2]).toEqual({
      userInitiated: true,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
    expect(logger.info).toHaveBeenCalledWith(
      '[memory-curator] user-initiated curate promoted a pass waiting for background-work clearance; it runs on the user-action lane',
      { sessionId: 'shared-1' },
    );
    governor.dispose();
  });

  it('defers a pass still waiting at host shutdown without dispatching it', async () => {
    const { svc, extract, governor } = harness();

    const pass = svc.curate({
      sessionId: 's',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    governor.dispose();

    await expect(pass).resolves.toMatchObject({ outcome: 'stalled' });
    expect(extract).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'host-shutdown', source: 'background-work-governor' },
    });
  });

  it('a caller that withdrew while the pass waited for clearance does not take a queue place', async () => {
    const { svc, extract, governor, endTurn } = harness();
    const controller = new AbortController();

    const pass = svc.curate({
      sessionId: 's',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
      signal: controller.signal,
    });
    controller.abort();
    await flush();
    endTurn();

    await expect(pass).resolves.toMatchObject({ outcome: 'stalled' });
    expect(extract).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'caller-aborted' },
    });
    governor.dispose();
  });
});

describe('MemoryCuratorService — network back-off (C14 f)', () => {
  let now = 1_800_000_000_000;
  beforeEach(() => {
    now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const backoffLines = (logger: { info: jest.Mock }) =>
    logger.info.mock.calls.filter((call) =>
      String(call[0]).includes('backs off'),
    );

  it('defers background passes while the window is open, keeps their input, and logs once per level', async () => {
    const logger = makeLogger();
    const extract = jest.fn().mockResolvedValue(UNREACHABLE);
    const svc = build({ logger, extract });

    const first = await svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    const second = await svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    now += 10_000;
    const third = await svc.curate({
      sessionId: 'c',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });

    expect([first.outcome, second.outcome, third.outcome]).toEqual([
      'stalled',
      'stalled',
      'stalled',
    ]);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      sessionId: 'c',
      stats: { reason: 'network-backoff', source: 'network-backoff' },
    });
    expect(backoffLines(logger)).toHaveLength(1);
    expect(
      logger.warn.mock.calls.filter((call) =>
        String(call[0]).includes('never dispatched'),
      ),
    ).toEqual([]);
  });

  it('dispatches the next background pass once the window has passed, and raises the level on a second failure', async () => {
    const logger = makeLogger();
    const extract = jest.fn().mockResolvedValue(UNREACHABLE);
    const svc = build({ logger, extract });

    await svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    now += 30_000;
    await svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });

    expect(extract).toHaveBeenCalledTimes(2);
    expect(backoffLines(logger).map((call) => call[1])).toEqual([
      { level: 1, windowMs: 30_000 },
      { level: 2, windowMs: 60_000 },
    ]);
  });

  it('never defers a user-initiated pass, and its answer clears the back-off for background work', async () => {
    const logger = makeLogger();
    const extract = jest
      .fn()
      .mockResolvedValueOnce(UNREACHABLE)
      .mockResolvedValue(EXTRACTED);
    const svc = build({ logger, extract });

    await svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    const manual = await svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
      userInitiated: true,
    });
    const background = await svc.curate({
      sessionId: 'c',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });

    expect(manual.outcome).toBe('ran');
    expect(background.outcome).toBe('ran');
    expect(extract).toHaveBeenCalledTimes(3);
    expect(logger.info).toHaveBeenCalledWith(
      '[memory-curator] provider reachable again; network back-off cleared',
      { previousLevel: 1 },
    );
  });
});

/**
 * TASK_2026_2584: the governor is asked before EVERY window of a governed
 * pass. A pass whose governor turns busy between two windows parks outside the
 * queue slot, so the next pass is not held behind it.
 */
describe('MemoryCuratorService — a governed pass parks outside the slot between windows (TASK_2026_2584)', () => {
  /** Long enough to plan several windows (the window size is 32 KB). */
  function multiWindowTranscript(marker: string): string {
    return Array.from(
      { length: 100 },
      (_, i) => `${marker} USER: turn ${i} ${'x'.repeat(1_000)}`,
    ).join('\n\n');
  }

  /** A foreground turn that the test starts and ends. */
  function controllableTurn(logger: Logger) {
    const governor = new BackgroundWorkGovernor(logger);
    let busy = false;
    let notify: () => void = () => undefined;
    governor.addForegroundSource({
      isForegroundBusy: () => busy,
      onForegroundChange: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });
    return {
      governor,
      setBusy: (value: boolean) => {
        busy = value;
        notify();
      },
    };
  }

  function harness(governor: BackgroundWorkGovernor | null) {
    const logger = makeLogger();
    const order: string[] = [];
    const windowNumber = new Map<string, number>();
    let hold: Promise<void> | null = null;
    const extract = jest.fn(
      async (text: string): Promise<CuratorExtraction> => {
        const marker = /([A-Z]) USER/.exec(text)?.[1] ?? '?';
        const n = (windowNumber.get(marker) ?? 0) + 1;
        windowNumber.set(marker, n);
        order.push(`${marker}${n}`);
        if (marker === 'A' && n === 1 && hold) await hold;
        return EXTRACTED;
      },
    );
    const svc = build({ logger, extract, governor });
    return {
      svc,
      extract,
      order,
      holdFirstWindow: () => {
        let release!: () => void;
        hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        return release;
      },
    };
  }

  it('hands the slot to another pass while the governor is busy and resumes when it clears', async () => {
    // Reference: how many windows the transcript plans when nothing interferes.
    const reference = harness(null);
    await reference.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    const windowCount = reference.extract.mock.calls.length;
    expect(windowCount).toBeGreaterThanOrEqual(3);

    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const long = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    await flush();
    expect(h.order).toEqual(['A1']);
    // A user pass waits behind the running one.
    const user = h.svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: 'B USER: short',
      userInitiated: true,
    });
    // A chat turn starts while window 1 is in flight.
    turn.setBusy(true);
    release();

    // The governed pass parks before window 2; the user pass takes the slot.
    await expect(user).resolves.toMatchObject({ outcome: 'ran' });
    await flush();
    expect(h.order).toEqual(['A1', 'B1']);

    turn.setBusy(false);
    await expect(long).resolves.toMatchObject({ outcome: 'ran' });
    expect(h.order.filter((entry) => entry.startsWith('A'))).toEqual(
      Array.from({ length: windowCount }, (_, i) => `A${i + 1}`),
    );
    turn.governor.dispose();
  });

  it('a governor that cleared before the queue is asked again at the first checkpoint, after a long queue wait', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const first = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    await flush();
    expect(h.order).toEqual(['A1']);
    // A second background pass meets a busy governor and waits before the queue.
    turn.setBusy(true);
    const second = h.svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: 'B USER: short',
    });
    await flush();
    // The governor clears: the second pass enters the queue behind the first.
    turn.setBusy(false);
    await flush();
    // A chat turn starts while the second pass sits in the queue.
    turn.setBusy(true);
    release();
    await flush();
    await flush();
    // Neither pass makes a model call during the turn.
    expect(h.order).toEqual(['A1']);

    turn.setBusy(false);
    await expect(Promise.all([first, second])).resolves.toBeDefined();
    expect(h.order).toContain('B1');
    turn.governor.dispose();
  });

  it('a user join ends the park and moves the pass to the user lane', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const input = {
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    };
    const long = h.svc.curate(input);
    await flush();
    turn.setBusy(true);
    release();
    await flush();
    // Parked: no second window while the governor is busy.
    expect(h.order).toEqual(['A1']);

    const joined = h.svc.curate({ ...input, userInitiated: true });

    await expect(Promise.all([long, joined])).resolves.toEqual([
      expect.objectContaining({ outcome: 'ran' }),
      expect.objectContaining({ outcome: 'ran' }),
    ]);
    expect(h.order.length).toBeGreaterThan(1);
    turn.governor.dispose();
  });

  it('ends a pass whose clearance resolves after stop() without enqueuing it', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const insert = jest.fn().mockResolvedValue(undefined);
    const resolve = jest.fn().mockResolvedValue([]);
    const extract = jest.fn().mockResolvedValue(EXTRACTED);
    const svc = build({
      logger,
      extract,
      governor: turn.governor,
      resolve,
      insert,
    });
    const input = {
      sessionId: 'stopped',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    };

    turn.setBusy(true);
    const pass = svc.curate(input);
    await flush();
    svc.stop();
    turn.setBusy(false);

    await expect(pass).resolves.toMatchObject({ outcome: 'stalled' });
    expect(extract).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'host-shutdown' },
    });

    // Work submitted after start() belongs to the new lifecycle.
    svc.start();
    await expect(
      svc.curate({ ...input, sessionId: 'after-restart' }),
    ).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(1);
    turn.governor.dispose();
  });

  it('stop() ends a pass waiting for the busy governor at once, and a later request for the same session runs a fresh pass', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const resolve = jest.fn().mockResolvedValue([]);
    const extract = jest.fn().mockResolvedValue(EXTRACTED);
    const svc = build({ logger, extract, governor: turn.governor, resolve });
    const input = {
      sessionId: 'stopped-wait',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    };

    turn.setBusy(true);
    const first = svc.curate(input);
    await flush();
    svc.stop();

    // The governor is still busy: only stop() can have ended the wait.
    await expect(first).resolves.toMatchObject({ outcome: 'stalled' });
    expect(extract).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'host-shutdown' },
    });

    turn.setBusy(false);
    svc.start();
    await expect(svc.curate(input)).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(1);
    turn.governor.dispose();
  });

  it('a stale continuation of a stopped pass does not remove the pass of the new lifecycle', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    let release!: () => void;
    const hold = new Promise<void>((resolveHold) => {
      release = resolveHold;
    });
    const extract = jest.fn(async (): Promise<CuratorExtraction> => {
      await hold;
      return EXTRACTED;
    });
    const svc = build({ logger, extract, governor: turn.governor });
    const input = {
      sessionId: 'stopped-stale',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    };

    turn.setBusy(true);
    const first = svc.curate(input);
    await flush();
    svc.stop();
    turn.setBusy(false);
    svc.start();
    // Started before the first pass's continuation has run: a fresh pass, not a join.
    const second = svc.curate(input);

    await expect(first).resolves.toMatchObject({ outcome: 'stalled' });
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);

    // The second pass is still running: a third request must coalesce onto it,
    // so extraction runs once for both. A removed entry would start a pass more.
    const third = svc.curate(input);
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);

    release();
    await expect(second).resolves.toMatchObject({ outcome: 'ran' });
    await expect(third).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(1);
    turn.governor.dispose();
  });

  it('stop() and start() while a pass runs: a request for the same session starts a fresh pass instead of joining the cancelled one', async () => {
    const logger = makeLogger();
    let releaseFirst!: () => void;
    const firstWindow = new Promise<void>((resolveWindow) => {
      releaseFirst = resolveWindow;
    });
    const extract = jest
      .fn<Promise<CuratorExtraction>, []>()
      .mockImplementationOnce(async () => {
        await firstWindow;
        // A draft makes the pass reach the resolve step, where the cancel is seen.
        return {
          status: 'extracted',
          drafts: [
            { kind: 'fact', subject: 's', content: 'c', salienceHint: 0.5 },
          ],
        };
      })
      .mockResolvedValue(EXTRACTED);
    const svc = build({ logger, extract });
    const input = {
      sessionId: 'running-restart',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    };

    const first = svc.curate(input);
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);

    svc.stop();
    svc.start();
    // The first pass still runs inside its window and is finishing as
    // `host-shutdown`: a join would return that result to the new lifecycle.
    const second = svc.curate(input);
    await flush();
    // The single slot is held by the cancelling pass: the fresh pass is queued.
    expect(extract).toHaveBeenCalledTimes(1);

    releaseFirst();
    await expect(first).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    await expect(second).resolves.toMatchObject({ outcome: 'ran' });
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('stop() during the last model call: an empty result is the host-shutdown deferral, not a run', async () => {
    const logger = makeLogger();
    const insert = jest.fn().mockResolvedValue(undefined);
    const resolve = jest.fn().mockResolvedValue([]);
    let finishWindow!: () => void;
    const lastWindow = new Promise<void>((resolveWindow) => {
      finishWindow = resolveWindow;
    });
    // The only window: no checkpoint follows its model call.
    const extract = jest.fn(async (): Promise<CuratorExtraction> => {
      await lastWindow;
      return EXTRACTED;
    });
    const svc = build({ logger, extract, resolve, insert });

    const pass = svc.curate({
      sessionId: 'stopped-last-call',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);
    svc.stop();
    finishWindow();

    await expect(pass).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'host-shutdown' },
    });
  });

  it('stop() ends a pass without a coalescing key that waits for the busy governor', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const extract = jest.fn().mockResolvedValue(EXTRACTED);
    const svc = build({ logger, extract, governor: turn.governor });

    turn.setBusy(true);
    // A blank session id has no coalescing key.
    const pass = svc.curate({
      sessionId: '',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
    });
    await flush();
    svc.stop();

    // The governor is still busy: only stop() can have ended the wait.
    await expect(pass).resolves.toMatchObject({ outcome: 'stalled' });
    expect(extract).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'host-shutdown' },
    });
    turn.governor.dispose();
  });

  it('ends a pass the caller cancelled while the final checkpoint was parked', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const insert = jest.fn().mockResolvedValue(undefined);
    const resolve = jest.fn().mockResolvedValue([]);
    const extract = jest.fn(async (): Promise<CuratorExtraction> => {
      // A chat turn starts during the only window: the checkpoint that guards
      // the resolve step finds the governor busy and parks.
      turn.setBusy(true);
      return {
        status: 'extracted',
        drafts: [
          { kind: 'fact', subject: 's', content: 'c', salienceHint: 0.5 },
        ],
      };
    });
    const svc = build({
      logger,
      extract,
      governor: turn.governor,
      resolve,
      insert,
    });
    const controller = new AbortController();

    const pass = svc.curate({
      sessionId: 'cancelled',
      workspaceRoot: '/ws',
      transcript: TRANSCRIPT,
      signal: controller.signal,
    });
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);
    controller.abort();

    await expect(pass).resolves.toMatchObject({ outcome: 'stalled' });
    expect(resolve).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(svc.recentEvents(1)[0]).toMatchObject({
      kind: 'rate-limited',
      stats: { reason: 'caller-aborted', stage: 'resolve' },
    });
    turn.governor.dispose();
  });

  /**
   * Pass A of the old lifecycle is inside its first window. After stop() and
   * start(), pass B for the same session waits for the busy governor before the
   * queue. A's window then ends and A reaches its next checkpoint, where it
   * must end as `host-shutdown` and leave B's wait alone.
   */
  async function cancelledPassReachesCheckpoint() {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    let releaseWindow!: () => void;
    const firstWindow = new Promise<void>((resolveWindow) => {
      releaseWindow = resolveWindow;
    });
    const extract = jest
      .fn<Promise<CuratorExtraction>, []>()
      .mockImplementationOnce(async () => {
        await firstWindow;
        return EXTRACTED;
      })
      .mockResolvedValue(EXTRACTED);
    const svc = build({ logger, extract, governor: turn.governor });
    const input = {
      sessionId: 'stale-checkpoint',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    };

    const passA = svc.curate(input);
    await flush();
    expect(extract).toHaveBeenCalledTimes(1);
    svc.stop();
    svc.start();
    turn.setBusy(true);
    const passB = svc.curate(input);
    let bSettled = false;
    void passB.then(() => {
      bSettled = true;
    });
    await flush();
    // B waits for the governor; A still runs its window.
    expect(extract).toHaveBeenCalledTimes(1);

    releaseWindow();
    await expect(passA).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    await flush();
    expect(bSettled).toBe(false);
    return {
      svc,
      turn,
      extract,
      input,
      passB,
      isBSettled: () => bSettled,
    };
  }

  it('a cancelled pass at its next checkpoint leaves the wait of the new pass alone: a user join promotes it', async () => {
    const { svc, turn, extract, input, passB, isBSettled } =
      await cancelledPassReachesCheckpoint();

    // The join must end B's wait, though the governor is still busy.
    const joined = svc.curate({ ...input, userInitiated: true });
    await flush();
    expect(isBSettled()).toBe(true);
    await expect(passB).resolves.toMatchObject({ outcome: 'ran' });
    await expect(joined).resolves.toMatchObject({ outcome: 'ran' });
    // The governor was busy the whole time.
    expect(extract.mock.calls.length).toBeGreaterThan(1);
    turn.governor.dispose();
  });

  it('a cancelled pass at its next checkpoint leaves the wait of the new pass alone: stop() settles it', async () => {
    const { svc, turn, extract, passB, isBSettled } =
      await cancelledPassReachesCheckpoint();

    svc.stop();
    await flush();

    // The governor is still busy: only the stop() can have ended B's wait.
    expect(isBSettled()).toBe(true);
    await expect(passB).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(extract).toHaveBeenCalledTimes(1);
    turn.governor.dispose();
  });

  it('a user pass that arrives while the governed pass is parked runs at once, and the parked pass resumes when the governor clears', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const long = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    await flush();
    expect(h.order).toEqual(['A1']);
    // A chat turn starts while window 1 is in flight; the checkpoint before
    // window 2 finds the governor busy and parks the pass outside the slot.
    turn.setBusy(true);
    release();
    await flush();
    expect(h.order).toEqual(['A1']);

    // The user pass was not queued before the park: it takes the free slot.
    await expect(
      h.svc.curate({
        sessionId: 'b',
        workspaceRoot: '/ws',
        transcript: 'B USER: short',
        userInitiated: true,
      }),
    ).resolves.toMatchObject({ outcome: 'ran' });
    expect(h.order).toEqual(['A1', 'B1']);

    turn.setBusy(false);
    await expect(long).resolves.toMatchObject({ outcome: 'ran' });
    expect(h.order.filter((entry) => entry.startsWith('A')).length).toBe(
      h.order.length - 1,
    );
    turn.governor.dispose();
  });

  /** A governor that is busy for good: it answers `timeout` at once, as at its ceiling. */
  function ceilingGovernor() {
    return {
      isClear: () => false,
      whenClear: jest.fn(() => Promise.resolve('timeout' as const)),
    };
  }

  it('asks the governor once per checkpoint: a governor that only ever reaches its ceiling does not make the pass wait twice before a call', async () => {
    const reference = harness(null);
    await reference.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    const windowCount = reference.extract.mock.calls.length;
    expect(windowCount).toBeGreaterThanOrEqual(3);

    const governor = ceilingGovernor();
    const h = harness(governor as unknown as BackgroundWorkGovernor);
    await expect(
      h.svc.curate({
        sessionId: 'a',
        workspaceRoot: '/ws',
        transcript: multiWindowTranscript('A'),
      }),
    ).resolves.toMatchObject({ outcome: 'ran' });

    // One wait before the queue, which also covers the first window; then one
    // per later window (the checkpoint before it). An empty extraction has no
    // resolve checkpoint.
    expect(h.extract).toHaveBeenCalledTimes(windowCount);
    expect(governor.whenClear).toHaveBeenCalledTimes(windowCount);
  });

  it('every model call of a pass carries governorAdmitted, the extract windows and the resolve call alike', async () => {
    const draft = {
      kind: 'fact' as const,
      subject: 's',
      content: 'c',
      salienceHint: 0.5,
    };
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [draft] });
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: null }]);
    const governor = ceilingGovernor();
    const svc = build({
      logger: makeLogger(),
      extract,
      resolve,
      governor: governor as unknown as BackgroundWorkGovernor,
    });

    await svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });

    expect(extract.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const call of extract.mock.calls) {
      expect(call[2]).toMatchObject({ governorAdmitted: true });
    }
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0][3]).toMatchObject({ governorAdmitted: true });
  });

  it('a user join ends the park through the pass state, with the governor still busy', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const input = {
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    };
    const long = h.svc.curate(input);
    await flush();
    turn.setBusy(true);
    release();
    await flush();
    expect(h.order).toEqual(['A1']);

    // The join aborts the pass's own governor wait; the later windows take the
    // user lane, which the governor does not hold.
    const joined = h.svc.curate({ ...input, userInitiated: true });
    await expect(joined).resolves.toMatchObject({ outcome: 'ran' });
    await expect(long).resolves.toMatchObject({ outcome: 'ran' });
    expect(h.order.length).toBeGreaterThan(2);
    turn.governor.dispose();
  });

  it('stop() while the pass is parked ends it as host-shutdown, with no governor wait left behind', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const waits: AbortSignal[] = [];
    const governor = {
      isClear: () => turn.governor.isClear(),
      whenClear: jest.fn((options?: { signal?: AbortSignal }) =>
        turn.governor.whenClear(options),
      ),
    };
    const h = harness(governor as unknown as BackgroundWorkGovernor);
    const release = h.holdFirstWindow();
    const long = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    await flush();
    turn.setBusy(true);
    release();
    await flush();
    expect(h.order).toEqual(['A1']);
    for (const call of governor.whenClear.mock.calls) {
      const signal = call[0]?.signal;
      if (signal) waits.push(signal);
    }
    // The governor was clear at the submit, so the one wait is the park's.
    expect(waits).toHaveLength(1);
    expect(waits[0].aborted).toBe(false);

    h.svc.stop();

    await expect(long).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    // The governor is still busy: the wait ended only because stop() aborted it.
    expect(waits[0].aborted).toBe(true);
    expect(h.order).toEqual(['A1']);
    turn.governor.dispose();
  });

  it('a governor disposed while the pass is parked ends it as host-shutdown', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    const long = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
    });
    await flush();
    turn.setBusy(true);
    release();
    await flush();
    expect(h.order).toEqual(['A1']);

    turn.governor.dispose();

    await expect(long).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(h.order).toEqual(['A1']);
  });

  it('a capture owner that changed while the pass was parked stalls it before the next window', async () => {
    const logger = makeLogger();
    const turn = controllableTurn(logger);
    const h = harness(turn.governor);
    const release = h.holdFirstWindow();
    let holds = true;
    const long = h.svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: multiWindowTranscript('A'),
      captureOwnerHolds: () => holds,
    });
    await flush();
    turn.setBusy(true);
    release();
    await flush();
    expect(h.order).toEqual(['A1']);

    holds = false;
    turn.setBusy(false);

    await expect(long).resolves.toMatchObject({ outcome: 'stalled' });
    expect(h.order).toEqual(['A1']);
    turn.governor.dispose();
  });

  describe('after a yield', () => {
    beforeEach(() => {
      // The slice is read from the clock; the specs move it by hand.
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('a busy governor after a yield parks the pass instead of calling the model, and it resumes when the governor clears', async () => {
      const logger = makeLogger();
      const turn = controllableTurn(logger);
      const order: string[] = [];
      const windowNumber = new Map<string, number>();
      let releaseWindow!: () => void;
      const firstWindow = new Promise<void>((resolveWindow) => {
        releaseWindow = resolveWindow;
      });
      const extract = jest.fn(
        async (text: string): Promise<CuratorExtraction> => {
          const marker = /([A-Z]) USER/.exec(text)?.[1] ?? '?';
          const n = (windowNumber.get(marker) ?? 0) + 1;
          windowNumber.set(marker, n);
          order.push(`${marker}${n}`);
          if (marker === 'A') {
            // Each long window takes 40 s of the 60 s slice.
            jest.advanceTimersByTime(40_000);
            if (n === 1) await firstWindow;
          } else {
            // A chat turn starts while the long pass waits for the slot.
            turn.setBusy(true);
          }
          return EXTRACTED;
        },
      );
      const svc = build({ logger, extract, governor: turn.governor });

      const long = svc.curate({
        sessionId: 'long',
        workspaceRoot: '/ws',
        transcript: multiWindowTranscript('A'),
      });
      await flush();
      // The governor is clear: the short pass of the same class waits for the slot.
      const short = svc.curate({
        sessionId: 'short',
        workspaceRoot: '/ws',
        transcript: 'B USER: short',
      });
      releaseWindow();

      await expect(short).resolves.toMatchObject({ outcome: 'ran' });
      await flush();
      // After two windows the slice is spent; the long pass gave the slot to
      // the short one, and the governor turned busy meanwhile.
      expect(order).toEqual(['A1', 'A2', 'B1']);

      turn.setBusy(false);
      await expect(long).resolves.toMatchObject({ outcome: 'ran' });
      expect(order.slice(0, 4)).toEqual(['A1', 'A2', 'B1', 'A3']);
      turn.governor.dispose();
    });
  });
});

describe('MemoryCuratorService — a close-out join while the pass waits for clearance (TASK_2026_2584)', () => {
  it('queues the pass as close-out, so it runs before a waiting background pass', async () => {
    const logger = makeLogger();
    const turn = generatingTurn(logger);
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const extract = jest.fn(
      async (
        transcript: string,
        _signal: AbortSignal | undefined,
        options: CuratorCallOptions,
      ): Promise<CuratorExtraction> => {
        const marker = /([A-Z]) USER/.exec(transcript)?.[1] ?? '?';
        order.push(marker);
        if (marker === 'X') await firstHeld;
        if (options.userInitiated !== true) await turn.governor.whenClear();
        return EXTRACTED;
      },
    );
    const svc = build({ logger, extract, governor: turn.governor });

    // A user pass takes the slot; it does not wait for the governor.
    const x = svc.curate({
      sessionId: 'x',
      workspaceRoot: '/ws',
      transcript: 'X USER: zero',
      userInitiated: true,
    });
    await flush();
    // Two background passes wait for clearance, `a` first.
    const a = svc.curate({
      sessionId: 'a',
      workspaceRoot: '/ws',
      transcript: 'A USER: first',
    });
    const b = svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: 'B USER: second',
    });
    // The close-out step joins `b` before it is queued: the raised class must
    // survive until the pass is submitted.
    const closeOut = svc.curate({
      sessionId: 'b',
      workspaceRoot: '/ws',
      transcript: 'B USER: second',
      priority: 'close-out',
    });
    await flush();
    turn.endTurn();
    await flush();
    releaseFirst();

    await Promise.all([x, a, b, closeOut]);
    expect(order).toEqual(['X', 'B', 'A']);
    turn.governor.dispose();
  });
});
