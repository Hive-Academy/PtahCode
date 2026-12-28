import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import type {
  BotConversation,
  BotRun,
  BotSessionLink,
  BotsMessageResult,
  BotsRolloverResult,
  BotsRunsResult,
  BotsStartResult,
  BotsStatusResult,
  BotsStopResult,
  BotsTranscriptResult,
} from '@ptah-extension/shared';
import { BotConversationStore } from './bot-conversation.store';
import { botErrorMessage, type BotDomainCode } from './bot-error-messages';
import { BotsClient } from './bots-client';

const BOT_ID = '00000000-0000-4000-8000-000000000001';
const CONV_ID = '00000000-0000-4000-8000-000000000010';
const LINK_ID = '00000000-0000-4000-8000-000000000020';
const WORKSPACE = '/workspace/project';

function makeRun(overrides: Partial<BotRun> = {}): BotRun {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    sequence: 1,
    kind: 'message',
    source: 'ui',
    state: 'completed',
    prompt: 'Hello bot',
    botName: 'Helper',
    revision: 1,
    config: null,
    steersRunId: null,
    sessionId: 'sdk-1',
    error: null,
    queuedAt: 1000,
    startedAt: 1001,
    endedAt: 1005,
    ...overrides,
  };
}

function makeLink(overrides: Partial<BotSessionLink> = {}): BotSessionLink {
  return {
    id: LINK_ID,
    ordinal: 1,
    tabId: 'tab-1',
    sessionId: 'sdk-1',
    state: 'active',
    predecessorId: null,
    successorId: null,
    failure: null,
    createdAt: 1000,
    endedAt: null,
    ...overrides,
  };
}

function makeConversation(
  overrides: Partial<BotConversation> = {},
): BotConversation {
  return {
    id: CONV_ID,
    botId: BOT_ID,
    botName: 'Helper',
    workspaceRoot: WORKSPACE,
    phase: 'idle',
    currentRevision: 2,
    activeRun: null,
    queued: [],
    activeLink: makeLink(),
    rolloverPrompt: null,
    lastRolloverFailure: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('BotConversationStore', () => {
  let store: BotConversationStore;
  const start = jest.fn<
    ReturnType<BotsClient['start']>,
    Parameters<BotsClient['start']>
  >();
  const message = jest.fn<
    ReturnType<BotsClient['message']>,
    Parameters<BotsClient['message']>
  >();
  const stop = jest.fn<
    ReturnType<BotsClient['stop']>,
    Parameters<BotsClient['stop']>
  >();
  const status = jest.fn<
    ReturnType<BotsClient['status']>,
    Parameters<BotsClient['status']>
  >();
  const rollover = jest.fn<
    ReturnType<BotsClient['rollover']>,
    Parameters<BotsClient['rollover']>
  >();
  const runs = jest.fn<
    ReturnType<BotsClient['runs']>,
    Parameters<BotsClient['runs']>
  >();
  const transcript = jest.fn<
    ReturnType<BotsClient['transcript']>,
    Parameters<BotsClient['transcript']>
  >();

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetAllMocks();
    start.mockResolvedValue(
      new RpcResult<BotsStartResult>(true, {
        conversation: makeConversation(),
      }),
    );
    status.mockResolvedValue(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation(),
      }),
    );
    runs.mockResolvedValue(
      new RpcResult<BotsRunsResult>(true, {
        runs: [],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValue(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [],
        nextCursor: null,
      }),
    );

    TestBed.configureTestingModule({
      providers: [
        BotConversationStore,
        {
          provide: BotsClient,
          useValue: {
            start,
            message,
            stop,
            status,
            rollover,
            runs,
            transcript,
          },
        },
      ],
    });
    store = TestBed.inject(BotConversationStore);
  });

  afterEach(() => {
    store.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('opens conversation, refreshes status, and loads initial history', async () => {
    const older = makeRun({
      id: '00000000-0000-4000-8000-000000000102',
      sequence: 2,
    });
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [older],
        links: [makeLink()],
        nextCursor: '2',
      }),
    );

    const ok = await store.open(BOT_ID, WORKSPACE);

    expect(ok).toBe(true);
    expect(start).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(status).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(runs).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      limit: 25,
    });
    expect(store.conversation()?.botName).toBe('Helper');
    expect(store.runs()).toEqual([older]);
    expect(store.links()).toHaveLength(1);
    expect(store.hasMoreHistory()).toBe(true);
  });

  it('sends messages with crypto.randomUUID() in queue, steer, and if-idle modes and refreshes status', async () => {
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();
    runs.mockClear();

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    expect(await store.send('First prompt', 'queue')).toBe(true);
    expect(message).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      prompt: 'First prompt',
      clientMessageId: '11111111-1111-4111-8111-111111111111',
      mode: 'queue',
    });
    expect(status).toHaveBeenCalledTimes(1);
    expect(store.phase()).toBe('working');

    const steeredRun = makeRun({
      id: '00000000-0000-4000-8000-000000000109',
      sequence: 2,
      state: 'running',
      steersRunId: active.id,
      endedAt: null,
    });
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: steeredRun,
        conversation: makeConversation({
          phase: 'working',
          activeRun: steeredRun,
        }),
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({
          phase: 'working',
          activeRun: steeredRun,
        }),
      }),
    );

    expect(await store.send('Steer now', 'steer')).toBe(true);
    expect(message).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      prompt: 'Steer now',
      clientMessageId: '22222222-2222-4222-8222-222222222222',
      mode: 'steer',
    });

    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 3 }),
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    expect(await store.send('If idle', 'if-idle')).toBe(true);
    expect(message).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      prompt: 'If idle',
      clientMessageId: '33333333-3333-4333-8333-333333333333',
      mode: 'if-idle',
    });
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('stops active and queued runs, stores cancelled runs, and refreshes status', async () => {
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();

    const cancelledRun = makeRun({
      id: '00000000-0000-4000-8000-000000000105',
      sequence: 5,
      state: 'cancelled',
      prompt: 'Queued work',
      endedAt: 1020,
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });
    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: '00000000-0000-4000-8000-000000000104',
        cancelled: [cancelledRun],
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );

    const result = await store.stop();
    expect(result?.cancelled).toEqual([cancelledRun]);
    expect(store.cancelledByStop()).toEqual([cancelledRun]);
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('handles rollover rolled-over and kept outcomes with reason', async () => {
    await store.open(BOT_ID, WORKSPACE);

    const failedLink = makeLink({
      id: '00000000-0000-4000-8000-000000000021',
      ordinal: 2,
      state: 'failed',
      failure: 'Summary timed out.',
    });
    const keptConv = makeConversation({
      lastRolloverFailure: 'Summary timed out.',
    });
    rollover.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: keptConv,
        outcome: 'kept',
        reason: 'Summary timed out.',
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: keptConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [],
        links: [makeLink(), failedLink],
        nextCursor: null,
      }),
    );

    await store.rollover();
    expect(store.rolloverNotice()).toEqual({
      outcome: 'kept',
      message: 'Summary timed out.',
    });
    expect(store.links()).toHaveLength(2);

    const newLink = makeLink({
      id: '00000000-0000-4000-8000-000000000022',
      ordinal: 3,
      state: 'active',
    });
    const rolledConv = makeConversation({
      activeLink: newLink,
      rolloverPrompt: null,
      lastRolloverFailure: null,
    });
    rollover.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: rolledConv,
        outcome: 'rolled-over',
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: rolledConv }),
    );

    await store.rollover();
    expect(store.rolloverNotice()).toEqual({
      outcome: 'rolled-over',
      message: 'Started a fresh session link.',
    });
    expect(store.conversation()?.activeLink?.id).toBe(newLink.id);
  });

  it('pages run history with cursor without duplicating runs', async () => {
    const r3 = makeRun({
      id: '00000000-0000-4000-8000-000000000103',
      sequence: 3,
    });
    const r2 = makeRun({
      id: '00000000-0000-4000-8000-000000000102',
      sequence: 2,
    });
    const r1 = makeRun({
      id: '00000000-0000-4000-8000-000000000101',
      sequence: 1,
    });

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [r3, r2],
        links: [makeLink()],
        nextCursor: '2',
      }),
    );
    await store.open(BOT_ID, WORKSPACE);
    expect(store.runs().map((r) => r.sequence)).toEqual([3, 2]);
    expect(store.hasMoreHistory()).toBe(true);

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [r2, r1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await store.loadMoreHistory();
    expect(runs).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: '2',
      limit: 25,
    });
    expect(store.runs().map((r) => r.sequence)).toEqual([3, 2, 1]);
    expect(store.hasMoreHistory()).toBe(false);
  });

  it('polls fast while working, switches to slower idle poll while open, refreshes runs/transcript on settle, and stops on clear or destroy', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const settled = makeRun({ state: 'completed', endedAt: 1010 });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [active],
        links: [makeLink()],
        nextCursor: null,
      }),
    );

    await store.open(BOT_ID, WORKSPACE);
    expect(transcript).toHaveBeenCalledTimes(1);
    status.mockClear();
    runs.mockClear();
    transcript.mockClear();

    // Fast poll (2 s) transitions working -> idle and refreshes runs + transcript.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [settled],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: settled.id,
            role: 'user',
            text: settled.prompt,
            timestamp: 1001,
          },
          {
            runId: settled.id,
            role: 'assistant',
            text: 'Completed reply',
            timestamp: 1009,
          },
        ],
        nextCursor: null,
      }),
    );
    await jest.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(1);
    expect(runs).toHaveBeenCalledTimes(1);
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(store.phase()).toBe('idle');
    expect(store.assistantReplyByRunId().get(settled.id)).toBe(
      'Completed reply',
    );

    // In idle mode, 4 s is before the 5 s idle poll interval.
    await jest.advanceTimersByTimeAsync(4_000);
    expect(status).toHaveBeenCalledTimes(1);

    // At 5 s, idle poll refreshes both status and top runs; if runs changed externally, transcript refreshes too.
    const externalRun = makeRun({
      id: '00000000-0000-4000-8000-000000000202',
      sequence: 2,
      prompt: 'From CLI',
      state: 'completed',
    });
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [externalRun, settled],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: externalRun.id,
            role: 'assistant',
            text: 'Reply from CLI turn',
            timestamp: 2005,
          },
        ],
        nextCursor: null,
      }),
    );
    await jest.advanceTimersByTimeAsync(1_000);
    expect(status).toHaveBeenCalledTimes(2);
    expect(runs).toHaveBeenCalledTimes(2);
    expect(transcript).toHaveBeenCalledTimes(2);
    expect(store.assistantReplyByRunId().get(externalRun.id)).toBe(
      'Reply from CLI turn',
    );

    // If an idle poll discovers active work started elsewhere, polling switches back to 2 s fast mode.
    const externalActive = makeRun({
      id: '00000000-0000-4000-8000-000000000303',
      sequence: 3,
      state: 'running',
      endedAt: null,
    });
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({
          phase: 'working',
          activeRun: externalActive,
        }),
      }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [externalActive, externalRun, settled],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(status).toHaveBeenCalledTimes(3);
    expect(store.phase()).toBe('working');

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({
          phase: 'working',
          activeRun: externalActive,
        }),
      }),
    );
    await jest.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(4);

    // clear() stops all polling.
    store.clear();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(status).toHaveBeenCalledTimes(4);

    // DestroyRef destroy stops all polling.
    status.mockResolvedValue(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();
    TestBed.resetTestingModule();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(status).not.toHaveBeenCalled();
  });

  it('maps all conversation domain error codes including second-provider and lane-runtime refusals', async () => {
    const codes: BotDomainCode[] = [
      'BOT_DISABLED',
      'BOT_RUNTIME_UNSUPPORTED',
      'BOT_RESOURCE_MISSING',
      'BOT_POLICY_UNAVAILABLE',
      'BOT_ROLLOVER_IN_PROGRESS',
      'BOT_SESSION_OWNED',
      'TURN_IN_FLIGHT',
    ];
    const messages = codes.map((code) => botErrorMessage(code));
    expect(new Set(messages).size).toBe(codes.length);
    expect(botErrorMessage('BOT_RUNTIME_UNSUPPORTED')).toMatch(
      /second main provider.*lane runtime/i,
    );

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(
        false,
        undefined,
        'Bot request was refused.',
        'BOT_RUNTIME_UNSUPPORTED',
      ),
    );
    expect(await store.open(BOT_ID, WORKSPACE)).toBe(false);
    expect(store.error()).toEqual({
      code: 'BOT_RUNTIME_UNSUPPORTED',
      message: botErrorMessage('BOT_RUNTIME_UNSUPPORTED'),
    });
  });

  it('clears sending and preserves stop state when Stop resolves before Send', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });
    const staleQueuedConv = makeConversation({
      phase: 'working',
      activeRun: active,
      queued: [
        makeRun({
          id: '00000000-0000-4000-8000-000000000120',
          sequence: 2,
          state: 'queued',
          prompt: 'Follow-up',
        }),
      ],
    });
    const cancelledRun = makeRun({
      id: '00000000-0000-4000-8000-000000000120',
      sequence: 2,
      state: 'cancelled',
      prompt: 'Follow-up',
      endedAt: 1020,
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.open(BOT_ID, WORKSPACE);

    const msgDeferred = deferred<RpcResult<BotsMessageResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    message.mockReturnValueOnce(msgDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    const sendPromise = store.send('Follow-up', 'queue');
    expect(store.sending()).toBe(true);

    const stopPromise = store.stop();
    expect(store.stopping()).toBe(true);

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: active.id,
        cancelled: [cancelledRun],
        conversation: idleConv,
      }),
    );
    await stopPromise;

    expect(store.stopping()).toBe(false);
    expect(store.conversation()).toEqual(idleConv);
    expect(store.cancelledByStop()).toEqual([cancelledRun]);

    msgDeferred.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: staleQueuedConv.queued[0],
        conversation: staleQueuedConv,
      }),
    );
    expect(await sendPromise).toBe(false);
    expect(store.sending()).toBe(false);
    expect(store.busy()).toBe(false);
    expect(store.conversation()).toEqual(idleConv);
  });

  it('clears sending when Send resolves before Stop and applies final Stop state', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });
    const queuedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000121',
      sequence: 2,
      state: 'queued',
      prompt: 'Follow-up',
      endedAt: null,
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.open(BOT_ID, WORKSPACE);

    const msgDeferred = deferred<RpcResult<BotsMessageResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    message.mockReturnValueOnce(msgDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    const sendPromise = store.send('Follow-up', 'queue');
    expect(store.sending()).toBe(true);

    const stopPromise = store.stop();
    expect(store.stopping()).toBe(true);

    msgDeferred.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: queuedRun,
        conversation: makeConversation({
          phase: 'working',
          activeRun: active,
          queued: [queuedRun],
        }),
      }),
    );
    expect(await sendPromise).toBe(false);
    expect(store.sending()).toBe(false);
    expect(store.stopping()).toBe(true);
    expect(store.conversation()).toEqual(workingConv);

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: active.id,
        cancelled: [],
        conversation: idleConv,
      }),
    );
    await stopPromise;

    expect(store.stopping()).toBe(false);
    expect(store.busy()).toBe(false);
    expect(store.conversation()).toEqual(idleConv);
  });

  it('clears local rollingOver on Stop cancellation and ignores stale rollover response (Stop resolves first)', async () => {
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    const cancelledConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      lastRolloverFailure: 'Stopped by user.',
    });
    const newLink = makeLink({
      id: '00000000-0000-4000-8000-000000000025',
      ordinal: 2,
      state: 'active',
    });
    const rolledConv = makeConversation({ activeLink: newLink });

    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();

    const rolloverDeferred = deferred<RpcResult<BotsRolloverResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    rollover.mockReturnValueOnce(rolloverDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    const rolloverPromise = store.rollover();
    expect(store.rollingOver()).toBe(true);

    const stopPromise = store.stop();
    expect(store.stopping()).toBe(true);

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: cancelledConv }),
    );
    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: null,
        cancelled: [],
        conversation: cancelledConv,
      }),
    );
    await stopPromise;

    expect(store.stopping()).toBe(false);
    expect(store.rollingOver()).toBe(false);
    expect(store.busy()).toBe(false);
    expect(store.conversation()).toEqual(cancelledConv);

    status.mockClear();
    await jest.advanceTimersByTimeAsync(4_000);
    expect(status).not.toHaveBeenCalled();

    rolloverDeferred.resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: rolledConv,
        outcome: 'rolled-over',
      }),
    );
    expect(await rolloverPromise).toBeNull();
    expect(store.rollingOver()).toBe(false);
    expect(store.rolloverNotice()).toBeNull();
    expect(store.conversation()).toEqual(cancelledConv);
    expect(idleConv.activeLink?.id).not.toBe(newLink.id);
  });

  it('clears rollingOver when rollover resolves before Stop without overwriting Stop state', async () => {
    const cancelledConv = makeConversation({
      phase: 'idle',
      lastRolloverFailure: 'Stopped by user.',
    });
    const newLink = makeLink({
      id: '00000000-0000-4000-8000-000000000026',
      ordinal: 2,
      state: 'active',
    });

    await store.open(BOT_ID, WORKSPACE);

    const rolloverDeferred = deferred<RpcResult<BotsRolloverResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    rollover.mockReturnValueOnce(rolloverDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    const rolloverPromise = store.rollover();
    expect(store.rollingOver()).toBe(true);

    const stopPromise = store.stop();
    expect(store.stopping()).toBe(true);

    rolloverDeferred.resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: makeConversation({ activeLink: newLink }),
        outcome: 'rolled-over',
      }),
    );
    expect(await rolloverPromise).toBeNull();
    expect(store.rollingOver()).toBe(false);
    expect(store.stopping()).toBe(true);
    expect(store.rolloverNotice()).toBeNull();

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: cancelledConv }),
    );
    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: null,
        cancelled: [],
        conversation: cancelledConv,
      }),
    );
    await stopPromise;

    expect(store.stopping()).toBe(false);
    expect(store.rollingOver()).toBe(false);
    expect(store.busy()).toBe(false);
    expect(store.conversation()).toEqual(cancelledConv);
  });

  it('polls status while local rollover is pending from an idle conversation and stops polling once complete', async () => {
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();

    const rolloverDeferred = deferred<RpcResult<BotsRolloverResult>>();
    rollover.mockReturnValueOnce(rolloverDeferred.promise);

    const rolloverPromise = store.rollover();
    expect(store.rollingOver()).toBe(true);

    const serverRollingConv = makeConversation({ phase: 'rolling-over' });
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: serverRollingConv,
      }),
    );
    await jest.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(1);
    expect(store.phase()).toBe('rolling-over');

    const rolledConv = makeConversation({
      phase: 'idle',
      activeLink: makeLink({
        id: '00000000-0000-4000-8000-000000000027',
        ordinal: 2,
      }),
    });
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: rolledConv }),
    );
    rolloverDeferred.resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: rolledConv,
        outcome: 'rolled-over',
      }),
    );
    await rolloverPromise;

    expect(store.rollingOver()).toBe(false);
    expect(store.phase()).toBe('idle');

    // Fast polling stopped; 4 s is before the 5 s idle poll.
    status.mockClear();
    await jest.advanceTimersByTimeAsync(4_000);
    expect(status).not.toHaveBeenCalled();

    // At 5 s, idle poll fires once.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: rolledConv }),
    );
    await jest.advanceTimersByTimeAsync(1_000);
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('N3: keeps local rollingOver and applies later RPC result when Stop returned idle without rollover cancellation ack', async () => {
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    const newLink = makeLink({
      id: '00000000-0000-4000-8000-000000000028',
      ordinal: 2,
      state: 'active',
    });
    const rolledConv = makeConversation({ phase: 'idle', activeLink: newLink });

    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();

    const rolloverDeferred = deferred<RpcResult<BotsRolloverResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    rollover.mockReturnValueOnce(rolloverDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    const rolloverPromise = store.rollover();
    expect(store.rollingOver()).toBe(true);

    const stopPromise = store.stop();
    expect(store.stopping()).toBe(true);

    // Backend never saw a rollover yet -> Stop returns idle with lastRolloverFailure=null.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: null,
        cancelled: [],
        conversation: idleConv,
      }),
    );
    await stopPromise;

    expect(store.stopping()).toBe(false);
    expect(store.rollingOver()).toBe(true);
    expect(store.busy()).toBe(true);

    // Polling stays active while local rollover is still pending.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    await jest.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalled();

    // Later rollover RPC result is NOT dropped.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: rolledConv }),
    );
    rolloverDeferred.resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: rolledConv,
        outcome: 'rolled-over',
      }),
    );
    const rolloverResult = await rolloverPromise;
    expect(rolloverResult?.outcome).toBe('rolled-over');
    expect(store.rollingOver()).toBe(false);
    expect(store.conversation()?.activeLink?.id).toBe(newLink.id);
    expect(store.rolloverNotice()).toEqual({
      outcome: 'rolled-over',
      message: 'Started a fresh session link.',
    });
  });

  it('loads transcript on open and pages older transcript entries via loadMoreHistory', async () => {
    const olderRun = makeRun({
      id: '00000000-0000-4000-8000-000000000101',
      sequence: 1,
      prompt: 'Older question',
    });
    const newerRun = makeRun({
      id: '00000000-0000-4000-8000-000000000102',
      sequence: 2,
      prompt: 'Newer question',
    });

    runs
      .mockResolvedValueOnce(
        new RpcResult<BotsRunsResult>(true, {
          runs: [newerRun],
          links: [makeLink()],
          nextCursor: '2',
        }),
      )
      .mockResolvedValueOnce(
        new RpcResult<BotsRunsResult>(true, {
          runs: [olderRun],
          links: [makeLink()],
          nextCursor: null,
        }),
      );
    transcript
      .mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: [
            {
              runId: newerRun.id,
              role: 'assistant',
              text: 'Newer answer',
              timestamp: 2002,
            },
          ],
          nextCursor: '2',
        }),
      )
      .mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: [
            {
              runId: olderRun.id,
              role: 'assistant',
              text: 'Older answer',
              timestamp: 1002,
            },
          ],
          nextCursor: null,
        }),
      );

    await store.open(BOT_ID, WORKSPACE);
    expect(store.assistantReplyByRunId().get(newerRun.id)).toBe('Newer answer');

    await store.loadMoreHistory();
    expect(transcript).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: '2',
      limit: 25,
    });
    expect(store.assistantReplyByRunId().get(newerRun.id)).toBe('Newer answer');
    expect(store.assistantReplyByRunId().get(olderRun.id)).toBe('Older answer');
  });
});
