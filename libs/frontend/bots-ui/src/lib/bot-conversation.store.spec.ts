import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import { BOTS_BOT_CHANGED_EVENT } from '@ptah-extension/shared';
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
import { BotChangesFeed } from './bot-changes-feed';
import { BotConversationStore } from './bot-conversation.store';
import { shouldRetainClientMessageId } from './bot-conversation-store.helpers';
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

  it('keeps the draft and uses a fresh id on resend when the acknowledged run is already cancelled', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    const cancelledRun = makeRun({
      id: '00000000-0000-4000-8000-000000000131',
      sequence: 2,
      state: 'cancelled',
      prompt: 'Follow-up',
      endedAt: 1,
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValue(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.open(BOT_ID, WORKSPACE);

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: cancelledRun,
        conversation: workingConv,
      }),
    );
    expect(await store.send('Follow-up', 'queue')).toBe(false);
    const firstId = message.mock.calls[0][0].clientMessageId;

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({
          id: '00000000-0000-4000-8000-000000000132',
          sequence: 3,
          state: 'queued',
          prompt: 'Follow-up',
          endedAt: null,
        }),
        conversation: workingConv,
      }),
    );
    expect(await store.send('Follow-up', 'queue')).toBe(true);
    expect(message.mock.calls[1][0].clientMessageId).not.toBe(firstId);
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
      limit: 1,
    });
    expect(store.assistantReplyByRunId().get(newerRun.id)).toBe('Newer answer');
    expect(store.assistantReplyByRunId().get(olderRun.id)).toBe('Older answer');
  });

  it('CR-5076076285: invalidates in-flight poll on destroy so polling does not restart', async () => {
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: makeRun({ state: 'running', endedAt: null }),
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();

    const pendingStatus = deferred<RpcResult<BotsStatusResult>>();
    status.mockReturnValueOnce(pendingStatus.promise);

    // Fire the 2s active poll; status RPC is now in flight.
    await jest.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(1);

    // Destroy store while status RPC is pending, then resolve the RPC.
    TestBed.resetTestingModule();
    pendingStatus.resolve(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await Promise.resolve();
    await Promise.resolve();

    status.mockClear();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(status).not.toHaveBeenCalled();
  });

  it('CR-5076076295: retains clientMessageId across uncertain failures and pre-lookup refusals, retiring only on confirmed disposition', async () => {
    await store.open(BOT_ID, WORKSPACE);
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    // Uncertain transport failure (no errorCode) retains ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    // Retry while disabled receives BOT_DISABLED (raised before id lookup) -> reuses and STILL retains ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Refused',
        'BOT_DISABLED',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    // Next attempt after re-enabling sends the exact same ID and retires it on acknowledgement.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ state: 'running', endedAt: null }),
        conversation: makeConversation({ phase: 'working' }),
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    // Post-lookup definitive refusal (TURN_IN_FLIGHT) after an uncertain failure retires the ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    expect(await store.send('Prompt B', 'if-idle', 2)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '22222222-2222-4222-8222-222222222222',
      }),
    );

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Turn in flight',
        'TURN_IN_FLIGHT',
      ),
    );
    expect(await store.send('Prompt B', 'if-idle', 2)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '22222222-2222-4222-8222-222222222222',
      }),
    );

    // Subsequent send after post-lookup refusal gets a fresh ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 2 }),
        conversation: makeConversation(),
      }),
    );
    expect(await store.send('Prompt B', 'if-idle', 2)).toBe(true);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '33333333-3333-4333-8333-333333333333',
      }),
    );
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('CR-5076076308: keeps sending() true until status, runs, and transcript refreshes settle', async () => {
    await store.open(BOT_ID, WORKSPACE);
    status.mockClear();
    runs.mockClear();
    transcript.mockClear();

    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    const messageEntered = deferred<void>();
    const messageDeferred = deferred<RpcResult<BotsMessageResult>>();
    const statusEntered = deferred<void>();
    const statusDeferred = deferred<RpcResult<BotsStatusResult>>();
    const runsEntered = deferred<void>();
    const runsDeferred = deferred<RpcResult<BotsRunsResult>>();
    const transcriptEntered = deferred<void>();
    const transcriptDeferred = deferred<RpcResult<BotsTranscriptResult>>();

    message.mockImplementationOnce(() => {
      messageEntered.resolve();
      return messageDeferred.promise;
    });
    status.mockImplementationOnce(() => {
      statusEntered.resolve();
      return statusDeferred.promise;
    });
    runs.mockImplementationOnce(() => {
      runsEntered.resolve();
      return runsDeferred.promise;
    });
    transcript.mockImplementationOnce(() => {
      transcriptEntered.resolve();
      return transcriptDeferred.promise;
    });

    const sendPromise = store.send('Go', 'queue');
    await messageEntered.promise;
    expect(message).toHaveBeenCalledTimes(1);
    expect(store.sending()).toBe(true);

    messageDeferred.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    await statusEntered.promise;
    expect(status).toHaveBeenCalledTimes(1);
    expect(store.sending()).toBe(true);

    statusDeferred.resolve(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await runsEntered.promise;
    expect(runs).toHaveBeenCalledTimes(1);
    expect(store.sending()).toBe(true);

    runsDeferred.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [active],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await transcriptEntered.promise;
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(store.sending()).toBe(true);

    transcriptDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [],
        nextCursor: null,
      }),
    );
    expect(await sendPromise).toBe(true);
    expect(store.sending()).toBe(false);
  });

  it('CR-5076076318: preserves gap cursor until pages reconnect and keeps deeper cursor on overlapping refreshes', async () => {
    const mk = (seq: number) =>
      makeRun({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        sequence: seq,
      });

    // Cached 11..1 with nextCursor: null.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(11), mk(1)],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await store.open(BOT_ID, WORKSPACE);
    expect(store.nextCursor()).toBeNull();

    // Disjoint top refresh returns 40..16 with nextCursor: '16' -> gap detected, keeps '16'.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(40), mk(16)],
        links: [makeLink()],
        nextCursor: '16',
      }),
    );
    await store.refresh();
    expect(store.nextCursor()).toBe('16');
    expect(store.hasMoreHistory()).toBe(true);

    // Overlapping refresh returns 41..17 with nextCursor: '17' -> preserves deeper '16'.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(41), mk(17)],
        links: [makeLink()],
        nextCursor: '17',
      }),
    );
    await store.refresh();
    expect(store.nextCursor()).toBe('16');

    // loadMoreHistory('16') fills 15..12 and reconnects to 11..1 (whose tail cursor was null).
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(15), mk(12)],
        links: [makeLink()],
        nextCursor: '12',
      }),
    );
    await store.loadMoreHistory();
    expect(store.nextCursor()).toBeNull();
    expect(store.runs().map((r) => r.sequence)).toEqual([
      41, 40, 17, 16, 15, 12, 11, 1,
    ]);

    // Overlapping refresh when complete (41..1 cached, nextCursor: null) preserves null.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(41), mk(17)],
        links: [makeLink()],
        nextCursor: '17',
      }),
    );
    await store.refresh();
    expect(store.nextCursor()).toBeNull();
  });

  it('CR-5076482428: binds transcript reads to loaded run page upper sequence and length, and skips empty pages', async () => {
    const mk = (seq: number) =>
      makeRun({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        sequence: seq,
      });

    // Empty runs page skips transcript RPC.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [],
        links: [],
        nextCursor: null,
      }),
    );
    await store.open(BOT_ID, WORKSPACE);
    expect(transcript).not.toHaveBeenCalled();

    // Non-empty page [25, 1] binds transcript cursor='26', limit=2.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(25), mk(1)],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await store.refresh();
    expect(transcript).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: '26',
      limit: 2,
    });
  });

  it('CR-5076482444: retries failed transcript reads with bounded backoff even when idle run signature is unchanged', async () => {
    const settled = makeRun({ sequence: 5, state: 'completed' });
    runs.mockResolvedValue(
      new RpcResult<BotsRunsResult>(true, {
        runs: [settled],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(
        false,
        undefined,
        'Transcript read failed',
      ),
    );

    await store.open(BOT_ID, WORKSPACE);
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(store.assistantReplyByRunId().get(settled.id)).toBeUndefined();

    // Poll 1 (5s) retries bound { cursor: '6', limit: 1 } despite unchanged run signature; fails again -> backoff 2 polls.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(false, undefined, 'Still failing'),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(2);
    expect(transcript).toHaveBeenLastCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      cursor: '6',
      limit: 1,
    });

    // Poll 2 (10s) is skipped due to backoff.
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(2);

    // Poll 3 (15s) retries and succeeds -> reply appears and stops retrying.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: settled.id,
            role: 'assistant',
            text: 'Recovered reply',
            timestamp: 5000,
          },
        ],
        nextCursor: null,
      }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(3);
    expect(store.assistantReplyByRunId().get(settled.id)).toBe(
      'Recovered reply',
    );

    // Poll 4 (20s) does not retry anymore.
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(3);
  });

  it('CR-5076482454: defers poll top-runs refresh during loadMoreHistory and replays deferred status change afterward', async () => {
    const mk = (seq: number, state: BotRun['state'] = 'completed') =>
      makeRun({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        sequence: seq,
        state,
      });
    const activeRun = mk(7, 'running');
    const settledRun = mk(7, 'completed');
    const topRun = mk(6);
    const olderRun = mk(5);
    const workingConv = makeConversation({ phase: 'working', activeRun });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [activeRun, topRun],
        links: [makeLink()],
        nextCursor: '6',
      }),
    );
    await store.open(BOT_ID, WORKSPACE);
    runs.mockClear();
    transcript.mockClear();

    const loadMoreDeferred = deferred<RpcResult<BotsRunsResult>>();
    runs.mockReturnValueOnce(loadMoreDeferred.promise);
    const loadMorePromise = store.loadMoreHistory();
    expect(store.loadingHistory()).toBe(true);

    // Active poll at 2s sees working -> idle while loadMoreHistory is pending.
    // It must NOT call runs() concurrently or invalidate loadMoreHistory.
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    await jest.advanceTimersByTimeAsync(2_000);
    expect(runs).toHaveBeenCalledTimes(1);

    // Queue responses for: 1) loadMoreHistory transcript, 2) deferred top-runs replay, 3) replay transcript.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: olderRun.id,
            role: 'assistant',
            text: 'Older answer',
            timestamp: 1000,
          },
        ],
        nextCursor: null,
      }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [settledRun, topRun],
        links: [makeLink()],
        nextCursor: '6',
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: settledRun.id,
            role: 'assistant',
            text: 'Settled answer',
            timestamp: 2000,
          },
        ],
        nextCursor: null,
      }),
    );

    loadMoreDeferred.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [olderRun],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await loadMorePromise;

    expect(store.runs().map((r) => r.sequence)).toEqual([7, 6, 5]);
    expect(store.hasMoreHistory()).toBe(false);
    expect(store.assistantReplyByRunId().get(olderRun.id)).toBe('Older answer');
    expect(store.assistantReplyByRunId().get(settledRun.id)).toBe(
      'Settled answer',
    );
  });

  it('Major 3: retains clientMessageId across two rejected claims (BOT_REVISION_CONFLICT) and PERSISTENCE_UNAVAILABLE until acknowledged or definitively refused', async () => {
    await store.open(BOT_ID, WORKSPACE);
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    // Two consecutive BOT_REVISION_CONFLICT rejections retain the same clientMessageId.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Revision conflict',
        'BOT_REVISION_CONFLICT',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Revision conflict',
        'BOT_REVISION_CONFLICT',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);

    // Persistence failure also retains the ID, then retry succeeds with the exact same ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Persistence unavailable',
        'PERSISTENCE_UNAVAILABLE',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ state: 'running', endedAt: null }),
        conversation: makeConversation({ phase: 'working' }),
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);

    for (let i = 0; i < 4; i++) {
      expect(message.mock.calls[i]?.[0].clientMessageId).toBe(
        '11111111-1111-4111-8111-111111111111',
      );
    }

    // Definitive refusals that cannot leave an accepted row retire the ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Turn in flight',
        'TURN_IN_FLIGHT',
      ),
    );
    expect(await store.send('Prompt B', 'if-idle', 2)).toBe(false);
    expect(message.mock.calls[4]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 2 }),
        conversation: makeConversation(),
      }),
    );
    expect(await store.send('Prompt B', 'if-idle', 2)).toBe(true);
    expect(message.mock.calls[5]?.[0].clientMessageId).toBe(
      '33333333-3333-4333-8333-333333333333',
    );
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('Minor 1: preserves gap cursor in both response orders when an older loadMoreHistory overlaps a newer top runs response', async () => {
    const mk = (seq: number) =>
      makeRun({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        sequence: seq,
      });

    // Order 1: top refresh starts, loadMore('6') starts, top resolves first (60..36, cursor '36'), then loadMore resolves (5..1, null).
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(30), mk(6)],
        links: [makeLink()],
        nextCursor: '6',
      }),
    );
    await store.open(BOT_ID, WORKSPACE);

    const topEntered = deferred<void>();
    const topDeferred = deferred<RpcResult<BotsRunsResult>>();
    const loadMoreDeferred = deferred<RpcResult<BotsRunsResult>>();
    runs
      .mockImplementationOnce(() => {
        topEntered.resolve();
        return topDeferred.promise;
      })
      .mockReturnValueOnce(loadMoreDeferred.promise);

    const refreshPromise = store.refresh();
    await topEntered.promise;
    const loadMorePromise = store.loadMoreHistory();

    topDeferred.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(60), mk(36)],
        links: [makeLink()],
        nextCursor: '36',
      }),
    );
    await refreshPromise;
    expect(store.nextCursor()).toBe('36');

    loadMoreDeferred.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(5), mk(1)],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await loadMorePromise;
    expect(store.hasMoreHistory()).toBe(true);
    expect(store.nextCursor()).toBe('36');
    expect(store.runs().map((r) => r.sequence)).toEqual([60, 36, 30, 6, 5, 1]);

    // Bridging loadMore('36') fills 35..31 and recovers the null tail of segment 30..1.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(35), mk(31)],
        links: [makeLink()],
        nextCursor: '31',
      }),
    );
    await store.loadMoreHistory();
    expect(store.nextCursor()).toBeNull();
    expect(store.runs().map((r) => r.sequence)).toEqual([
      60, 36, 35, 31, 30, 6, 5, 1,
    ]);

    // Order 2: top refresh starts, loadMore('6') starts, loadMore resolves first (5..1, null), then top resolves (60..36, cursor '36').
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(30), mk(6)],
        links: [makeLink()],
        nextCursor: '6',
      }),
    );
    await store.open(BOT_ID, WORKSPACE);

    const topEntered2 = deferred<void>();
    const topDeferred2 = deferred<RpcResult<BotsRunsResult>>();
    const loadMoreDeferred2 = deferred<RpcResult<BotsRunsResult>>();
    runs
      .mockImplementationOnce(() => {
        topEntered2.resolve();
        return topDeferred2.promise;
      })
      .mockReturnValueOnce(loadMoreDeferred2.promise);

    const refreshPromise2 = store.refresh();
    await topEntered2.promise;
    const loadMorePromise2 = store.loadMoreHistory();

    loadMoreDeferred2.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(5), mk(1)],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    await loadMorePromise2;
    expect(store.nextCursor()).toBeNull();

    topDeferred2.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(60), mk(36)],
        links: [makeLink()],
        nextCursor: '36',
      }),
    );
    await refreshPromise2;
    expect(store.hasMoreHistory()).toBe(true);
    expect(store.nextCursor()).toBe('36');
    expect(store.runs().map((r) => r.sequence)).toEqual([60, 36, 30, 6, 5, 1]);

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [mk(35), mk(31)],
        links: [makeLink()],
        nextCursor: '31',
      }),
    );
    await store.loadMoreHistory();
    expect(store.nextCursor()).toBeNull();
  });

  it('Minor 2: preserves untouched rows and rejects stale overwrites across reversed top, more, and retry transcript responses', async () => {
    const mk = (seq: number) =>
      makeRun({
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        sequence: seq,
      });
    const run1 = mk(1);
    const run25 = mk(25);
    const run26 = mk(26);

    // Case A: delayed top transcript (25..1) resolves after newer top transcript (26..2).
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run25, run1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    const firstEntered = deferred<void>();
    const firstTranscript = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      firstEntered.resolve();
      return firstTranscript.promise;
    });

    const openPromise = store.open(BOT_ID, WORKSPACE);
    await firstEntered.promise;

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run26, run25],
        links: [makeLink()],
        nextCursor: '2',
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Complete 25',
            timestamp: 2500,
          },
          {
            runId: run26.id,
            role: 'assistant',
            text: 'Complete 26',
            timestamp: 2600,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.refresh();

    firstTranscript.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Reply 1',
            timestamp: 1000,
          },
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Partial 25',
            timestamp: 2400,
          },
        ],
        nextCursor: null,
      }),
    );
    await openPromise;

    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Reply 1');
    expect(store.assistantReplyByRunId().get(run25.id)).toBe('Complete 25');
    expect(store.assistantReplyByRunId().get(run26.id)).toBe('Complete 26');

    // Case B: delayed retry transcript (for 25..1) resolves after newer top transcript.
    runs.mockResolvedValue(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run25, run1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(false, undefined, 'Transient error'),
    );
    await store.open(BOT_ID, WORKSPACE);

    const retryEntered = deferred<void>();
    const retryDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      retryEntered.resolve();
      return retryDeferred.promise;
    });
    const pollPromise = jest.advanceTimersByTimeAsync(5_000);
    await retryEntered.promise;

    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Final 25',
            timestamp: 3000,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.refresh();

    retryDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Retried 1',
            timestamp: 1500,
          },
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Stale partial 25',
            timestamp: 2000,
          },
        ],
        nextCursor: null,
      }),
    );
    await pollPromise;

    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Retried 1');
    expect(store.assistantReplyByRunId().get(run25.id)).toBe('Final 25');

    // Case C: delayed loadMore transcript (for run1) resolves after newer top transcript overlapping run1.
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run26, run25],
        links: [makeLink()],
        nextCursor: '25',
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Top 25',
            timestamp: 3100,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.open(BOT_ID, WORKSPACE);

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run25, run1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    const moreEntered = deferred<void>();
    const moreTranscriptDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      moreEntered.resolve();
      return moreTranscriptDeferred.promise;
    });
    const loadMorePromise = store.loadMoreHistory();
    await moreEntered.promise;

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run26, run25],
        links: [makeLink()],
        nextCursor: '25',
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Newer complete 25',
            timestamp: 3200,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.refresh();

    moreTranscriptDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'More 1',
            timestamp: 1200,
          },
          {
            runId: run25.id,
            role: 'assistant',
            text: 'Stale more 25',
            timestamp: 2200,
          },
        ],
        nextCursor: null,
      }),
    );
    await loadMorePromise;

    expect(store.assistantReplyByRunId().get(run1.id)).toBe('More 1');
    expect(store.assistantReplyByRunId().get(run25.id)).toBe(
      'Newer complete 25',
    );
  });

  it('Minor 3: shows received entries when transcript returns incomplete=true while keeping bounded retry state until complete', async () => {
    const run1 = makeRun({
      id: '00000000-0000-4000-8000-000000000001',
      sequence: 1,
      state: 'completed',
    });
    const run2 = makeRun({
      id: '00000000-0000-4000-8000-000000000002',
      sequence: 2,
      state: 'completed',
    });
    runs.mockResolvedValue(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run2, run1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );

    // Initial open returns partial entries with incomplete: true.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Link 1 reply',
            timestamp: 1000,
          },
        ],
        nextCursor: null,
        incomplete: true,
      }),
    );
    await store.open(BOT_ID, WORKSPACE);
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Link 1 reply');
    expect(store.assistantReplyByRunId().get(run2.id)).toBeUndefined();

    // Poll 1 (5s): unchanged idle signature still retries and receives incomplete: true -> backs off 2 polls.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Link 1 reply',
            timestamp: 1000,
          },
        ],
        nextCursor: null,
        incomplete: true,
      }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(2);

    // Poll 2 (10s): skipped due to backoff.
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(2);

    // Poll 3 (15s): recovers with complete response -> populates run2 and stops retrying.
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Link 1 reply',
            timestamp: 1000,
          },
          {
            runId: run2.id,
            role: 'assistant',
            text: 'Link 2 reply',
            timestamp: 2000,
          },
        ],
        nextCursor: null,
      }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(3);
    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Link 1 reply');
    expect(store.assistantReplyByRunId().get(run2.id)).toBe('Link 2 reply');

    // Poll 4 (20s): no longer retries.
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(3);
  });

  it('R9 Major 2: preserves uncertain clientMessageId across failed Stop and superseded responses, then sends the same ID on retry', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    await store.open(BOT_ID, WORKSPACE);

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222');

    // Sequence 1: timeout (uncertain) -> status shows working -> Stop fails -> retry reuses same ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await store.send('Retry after stop failure', 'queue', 1)).toBe(
      false,
    );
    expect(store.phase()).toBe('working');

    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(
        false,
        undefined,
        'Stop failed before interruption',
        'BOT_ACTIVE_WORK',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await store.stop()).toBeNull();

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await store.send('Retry after stop failure', 'queue', 1)).toBe(true);
    expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );

    // Sequence 2: Stop starts while send is still in flight (superseding send), send resolves without ack, Stop fails -> retry reuses same ID.
    const inFlightSend = deferred<RpcResult<BotsMessageResult>>();
    message.mockImplementationOnce(() => inFlightSend.promise);
    const sendPromise = store.send('Superseded by stop', 'queue', 2);

    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    stop.mockImplementationOnce(() => stopDeferred.promise);
    const stopPromise = store.stop();

    inFlightSend.resolve(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    expect(await sendPromise).toBe(false);

    stopDeferred.resolve(
      new RpcResult<BotsStopResult>(
        false,
        undefined,
        'Stop failed',
        'BOT_ACTIVE_WORK',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await stopPromise).toBeNull();

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await store.send('Superseded by stop', 'queue', 2)).toBe(true);
    expect(message.mock.calls[2]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(message.mock.calls[3]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(uuidSpy).toHaveBeenCalledTimes(2);
  });

  it('R9 Major 2: preserves uncertain clientMessageId across disabled then re-enabled sequence and pre-lookup validation errors', async () => {
    const completedRun = makeRun({ sequence: 4, state: 'completed' });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    await store.open(BOT_ID, WORKSPACE);

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222');

    // First send is accepted by backend, then transport times out (uncertain).
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    expect(await store.send('Run once', 'queue', 1)).toBe(false);

    // Bot is disabled -> retry receives BOT_DISABLED (precedes id lookup).
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Bot is disabled.',
        'BOT_DISABLED',
      ),
    );
    expect(await store.send('Run once', 'queue', 1)).toBe(false);

    // Another pre-lookup refusal (INVALID_PARAMS) also preserves the uncertain ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Invalid params',
        'INVALID_PARAMS',
      ),
    );
    expect(await store.send('Run once', 'queue', 1)).toBe(false);

    // Bot is re-enabled -> retry sends the exact same clientMessageId and deduplicates.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: completedRun,
        conversation: idleConv,
      }),
    );
    expect(await store.send('Run once', 'queue', 1)).toBe(true);

    for (let i = 0; i < 4; i++) {
      expect(message.mock.calls[i]?.[0].clientMessageId).toBe(
        '11111111-1111-4111-8111-111111111111',
      );
    }

    // Confirmed acknowledgement retired it; next send gets a fresh ID.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 5, state: 'completed' }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Run once', 'queue', 1)).toBe(true);
    expect(message.mock.calls[4]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(uuidSpy).toHaveBeenCalledTimes(2);
  });

  it('R9 Minor 3: ignores stale transcript failures in both response orders and keeps retries bounded', async () => {
    const run1 = makeRun({
      id: '00000000-0000-4000-8000-000000000001',
      sequence: 1,
      state: 'completed',
    });
    runs.mockResolvedValue(
      new RpcResult<BotsRunsResult>(true, {
        runs: [run1],
        links: [makeLink()],
        nextCursor: null,
      }),
    );

    // Order 1: older request starts, newer complete read finishes first, then older fails (and older incomplete).
    const firstEntered = deferred<void>();
    const firstDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      firstEntered.resolve();
      return firstDeferred.promise;
    });
    const openPromise = store.open(BOT_ID, WORKSPACE);
    await firstEntered.promise;

    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Complete reply',
            timestamp: 2000,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.refresh();

    firstDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(false, undefined, 'Stale failure'),
    );
    await openPromise;
    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Complete reply');

    // Stale failure must NOT recreate a retry.
    transcript.mockClear();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(transcript).not.toHaveBeenCalled();

    // Same order with stale incomplete=true response after newer complete read.
    const staleIncompleteEntered = deferred<void>();
    const staleIncompleteDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      staleIncompleteEntered.resolve();
      return staleIncompleteDeferred.promise;
    });
    const refresh1 = store.refresh();
    await staleIncompleteEntered.promise;

    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Newest complete reply',
            timestamp: 3000,
          },
        ],
        nextCursor: null,
      }),
    );
    await store.refresh();

    staleIncompleteDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Stale partial',
            timestamp: 1000,
          },
        ],
        nextCursor: null,
        incomplete: true,
      }),
    );
    await refresh1;
    expect(store.assistantReplyByRunId().get(run1.id)).toBe(
      'Newest complete reply',
    );

    transcript.mockClear();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(transcript).not.toHaveBeenCalled();

    // Order 2: older failure finishes before newer complete read, then a newer failure later remains bounded.
    const olderFailEntered = deferred<void>();
    const olderFailDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      olderFailEntered.resolve();
      return olderFailDeferred.promise;
    });
    const refresh2 = store.refresh();
    await olderFailEntered.promise;

    const newerSuccessEntered = deferred<void>();
    const newerSuccessDeferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      newerSuccessEntered.resolve();
      return newerSuccessDeferred.promise;
    });
    const refresh3 = store.refresh();
    await newerSuccessEntered.promise;

    olderFailDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(
        false,
        undefined,
        'Older failed first',
      ),
    );
    await refresh2;

    newerSuccessDeferred.resolve(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: run1.id,
            role: 'assistant',
            text: 'Recovered second',
            timestamp: 4000,
          },
        ],
        nextCursor: null,
      }),
    );
    await refresh3;
    expect(store.assistantReplyByRunId().get(run1.id)).toBe('Recovered second');

    transcript.mockClear();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(transcript).not.toHaveBeenCalled();

    // Newer failure finishes BEFORE older failure: older failure must not bump attempts/backoff, and retries stay bounded.
    const req1Entered = deferred<void>();
    const req1Deferred = deferred<RpcResult<BotsTranscriptResult>>();
    transcript.mockImplementationOnce(() => {
      req1Entered.resolve();
      return req1Deferred.promise;
    });
    const p1 = store.refresh();
    await req1Entered.promise;

    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(
        false,
        undefined,
        'Newer failure (attempt 1)',
      ),
    );
    await store.refresh();

    req1Deferred.resolve(
      new RpcResult<BotsTranscriptResult>(
        false,
        undefined,
        'Older failure resolves second',
      ),
    );
    await p1;

    // If attempts were bumped to 2, Poll 1 (+5s) would be skipped by 2-poll backoff; with attempts=1 it retries at +5s.
    transcript.mockResolvedValue(
      new RpcResult<BotsTranscriptResult>(false, undefined, 'Keep failing'),
    );
    transcript.mockClear();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(transcript).toHaveBeenCalledTimes(1);

    // Exhaust remaining bounded retries (up to MAX_TRANSCRIPT_RETRY_ATTEMPTS total failures).
    await jest.advanceTimersByTimeAsync(120_000);
    const totalRetries = transcript.mock.calls.length;
    expect(totalRetries).toBe(4);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(transcript).toHaveBeenCalledTimes(totalRetries);
  });

  it('R10 Major 2: returns true once message is acknowledged in the same open conversation even when Stop supersedes refresh', async () => {
    const active = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
    });
    await store.open(BOT_ID, WORKSPACE);

    const statusEntered = deferred<void>();
    const statusDeferred = deferred<RpcResult<BotsStatusResult>>();
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    status.mockImplementationOnce(() => {
      statusEntered.resolve();
      return statusDeferred.promise;
    });

    const sendPromise = store.send('Accepted draft', 'queue', 1);
    await statusEntered.promise;
    expect(store.conversation()).toEqual(workingConv);
    expect(store.sending()).toBe(true);

    // Stop starts while send's status refresh is still pending, then fails.
    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(
        false,
        undefined,
        'Stop failed before interruption',
        'BOT_ACTIVE_WORK',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await store.stop()).toBeNull();

    // Even after Stop superseded refresh, send() returns true for the accepted draft.
    statusDeferred.resolve(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    expect(await sendPromise).toBe(true);
    expect(store.sending()).toBe(false);

    // Switching to another open conversation during refresh still returns false.
    const runsEntered = deferred<void>();
    const runsDeferred = deferred<RpcResult<BotsRunsResult>>();
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: active,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    runs.mockImplementationOnce(() => {
      runsEntered.resolve();
      return runsDeferred.promise;
    });
    const secondSend = store.send('Accepted before bot switch', 'queue', 2);
    await runsEntered.promise;

    const otherBotId = '00000000-0000-4000-8000-000000000002';
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({ botId: otherBotId }),
      }),
    );
    await store.open(otherBotId, WORKSPACE);
    runsDeferred.resolve(
      new RpcResult<BotsRunsResult>(true, {
        runs: [active],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    expect(await secondSend).toBe(false);
  });

  it('R10 Major 3: preserves uncertain clientMessageId for draft A when Stop stops or cancels another run B', async () => {
    const completedA = makeRun({
      id: '00000000-0000-4000-8000-000000000151',
      sequence: 1,
      state: 'completed',
      prompt: 'Prompt A',
    });
    const activeB = makeRun({
      id: '00000000-0000-4000-8000-000000000152',
      sequence: 2,
      state: 'running',
      prompt: 'Follow-up B',
      endedAt: null,
    });
    const cancelledC = makeRun({
      id: '00000000-0000-4000-8000-000000000153',
      sequence: 3,
      state: 'cancelled',
      prompt: 'Queued C',
      endedAt: 1050,
    });
    const workingBConv = makeConversation({
      phase: 'working',
      activeRun: activeB,
      queued: [cancelledC],
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });

    await store.open(BOT_ID, WORKSPACE);
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    // Draft A loses its acknowledgement; backend completes A and starts queued follow-up B.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingBConv }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);

    // User stops B (and cancels queued C): Stop proves only B/C's disposition, not A's.
    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: activeB.id,
        cancelled: [cancelledC],
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    const stopResult = await store.stop();
    expect(stopResult?.stoppedRunId).toBe(activeB.id);

    // Retrying the unchanged draft of A sends the exact same clientMessageId.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: completedA,
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);
    expect(message).toHaveBeenCalledTimes(2);
    expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );

    // After acknowledgement, the key is retired; a new uncertain send gets a fresh ID,
    // and opening another bot clears that uncertain key.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'RPC timeout: bots:message',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message.mock.calls[2]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );

    const otherBotId = '00000000-0000-4000-8000-000000000002';
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, {
        conversation: makeConversation({ botId: otherBotId }),
      }),
    );
    await store.open(otherBotId, WORKSPACE);
    await store.open(BOT_ID, WORKSPACE);
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: completedA,
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);
    expect(message.mock.calls[3]?.[0].clientMessageId).toBe(
      '33333333-3333-4333-8333-333333333333',
    );
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('retains clientMessageId on retry after post-persistence-capable refusals and retires on pre-persistence refusals', async () => {
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    await store.open(BOT_ID, WORKSPACE);

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    const postPersistenceRefusals = [
      'BOT_POLICY_UNAVAILABLE',
      'BOT_RESOURCE_MISSING',
      'BOT_RUNTIME_UNSUPPORTED',
      'BOT_SCHEMA_UNSUPPORTED',
      'BOT_DISABLED',
      'BOT_ARCHIVED',
      'BOT_NOT_FOUND',
      'UNAUTHORIZED_WORKSPACE',
    ] as const;
    for (const code of postPersistenceRefusals) {
      expect(shouldRetainClientMessageId(code, false)).toBe(true);
    }

    const prePersistenceRefusals = [
      'INVALID_PARAMS',
      'PROVIDER_SESSION_UNAVAILABLE',
      'BOT_SOURCE_INVALID',
      'BOT_RETENTION_UNAVAILABLE',
      'TURN_IN_FLIGHT',
      'BOT_ROLLOVER_IN_PROGRESS',
      'BOT_ACTIVE_WORK',
      'BOT_SESSION_OWNED',
    ] as const;
    for (const code of prePersistenceRefusals) {
      expect(shouldRetainClientMessageId(code, false)).toBe(false);
    }

    // Dispatch-time config re-resolution failure (e.g. BOT_POLICY_UNAVAILABLE) can
    // occur after the queued run was persisted; an unchanged retry must keep
    // the exact same clientMessageId.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Bot request was refused.',
        'BOT_POLICY_UNAVAILABLE',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 1, prompt: 'Prompt A', state: 'completed' }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    // Pre-persistence refusal (INVALID_PARAMS) without a prior uncertain
    // attempt retires the id so the next send gets a fresh clientMessageId.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Invalid params',
        'INVALID_PARAMS',
      ),
    );
    expect(await store.send('Prompt B', 'queue', 2)).toBe(false);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '22222222-2222-4222-8222-222222222222',
      }),
    );

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ sequence: 2, prompt: 'Prompt B', state: 'completed' }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt B', 'queue', 2)).toBe(true);
    expect(message).toHaveBeenLastCalledWith(
      expect.objectContaining({
        clientMessageId: '33333333-3333-4333-8333-333333333333',
      }),
    );
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('resolves send() false when Stop cancels the acknowledged queued run while syncAfterMutation is pending', async () => {
    const active = makeRun({
      id: '00000000-0000-4000-8000-000000000160',
      sequence: 1,
      state: 'running',
      endedAt: null,
    });
    const queuedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000161',
      sequence: 2,
      state: 'queued',
      prompt: 'Follow-up to preserve',
      endedAt: null,
    });
    const cancelledRun = makeRun({
      ...queuedRun,
      state: 'cancelled',
      endedAt: 1050,
    });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
      queued: [],
    });
    const workingWithQueuedConv = makeConversation({
      phase: 'working',
      activeRun: active,
      queued: [queuedRun],
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.open(BOT_ID, WORKSPACE);

    const statusEntered = deferred<void>();
    const statusDeferred = deferred<RpcResult<BotsStatusResult>>();
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: queuedRun,
        conversation: workingWithQueuedConv,
      }),
    );
    status.mockImplementationOnce(() => {
      statusEntered.resolve();
      return statusDeferred.promise;
    });

    const sendPromise = store.send('Follow-up to preserve', 'queue', 1);
    await statusEntered.promise;
    expect(store.sending()).toBe(true);

    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: active.id,
        cancelled: [cancelledRun],
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [cancelledRun, { ...active, state: 'stopped', endedAt: 1045 }],
        links: [makeLink()],
        nextCursor: null,
      }),
    );
    const stopResult = await store.stop();
    expect(stopResult?.cancelled).toEqual([cancelledRun]);
    expect(store.cancelledByStop()).toEqual([cancelledRun]);

    statusDeferred.resolve(
      new RpcResult<BotsStatusResult>(true, {
        conversation: workingWithQueuedConv,
      }),
    );
    expect(await sendPromise).toBe(false);
    expect(store.sending()).toBe(false);
    expect(store.conversation()).toEqual(idleConv);
  });

  it('Edge b: keeps the draft, surfaces error, and retires clientMessageId when a retried ack is a failed never-started run', async () => {
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    await store.open(BOT_ID, WORKSPACE);

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222')
      .mockReturnValueOnce('33333333-3333-4333-8333-333333333333');

    // Initial attempt fails with dispatch-time refusal; store retains clientMessageId.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Policy unavailable',
        'BOT_POLICY_UNAVAILABLE',
      ),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );

    // Retry reuses retained id, backend returns the failed never-started row as success ack.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({
          id: '00000000-0000-4000-8000-000000000171',
          sequence: 1,
          state: 'failed',
          prompt: 'Prompt A',
          error: 'BOT_POLICY_UNAVAILABLE',
          startedAt: null,
          endedAt: 1005,
        }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(store.error()).toEqual({
      code: 'BOT_POLICY_UNAVAILABLE',
      message: botErrorMessage('BOT_POLICY_UNAVAILABLE'),
    });

    // Next explicit send gets a fresh id; if that run also fails never-started with null error, fallback message is shown.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({
          id: '00000000-0000-4000-8000-000000000172',
          sequence: 2,
          state: 'failed',
          prompt: 'Prompt A',
          error: null,
          startedAt: null,
          endedAt: 1006,
        }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(false);
    expect(message.mock.calls[2]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(store.error()).toEqual({
      code: undefined,
      message: botErrorMessage(undefined),
    });

    // Subsequent resend gets another fresh id and succeeds.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({
          id: '00000000-0000-4000-8000-000000000173',
          sequence: 3,
          state: 'completed',
          prompt: 'Prompt A',
        }),
        conversation: idleConv,
      }),
    );
    expect(await store.send('Prompt A', 'queue', 1)).toBe(true);
    expect(message.mock.calls[3]?.[0].clientMessageId).toBe(
      '33333333-3333-4333-8333-333333333333',
    );
    expect(store.error()).toBeNull();
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('accepts (returns true) when an acknowledged failed run has a non-null startedAt', async () => {
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    await store.open(BOT_ID, WORKSPACE);

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({
          id: '00000000-0000-4000-8000-000000000174',
          sequence: 1,
          state: 'failed',
          prompt: 'Started then failed',
          error: 'BOT_RESOURCE_MISSING',
          startedAt: 1001,
          endedAt: 1005,
        }),
        conversation: idleConv,
      }),
    );

    expect(await store.send('Started then failed', 'queue', 1)).toBe(true);
    expect(store.error()).toBeNull();
  });

  it('keeps the draft and surfaces error when a queued ack fails without starting during syncAfterMutation', async () => {
    const active = makeRun({
      id: '00000000-0000-4000-8000-000000000175',
      sequence: 1,
      state: 'running',
      endedAt: null,
    });
    const queuedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000176',
      sequence: 2,
      state: 'queued',
      prompt: 'Follow-up',
      startedAt: null,
      endedAt: null,
    });
    const failedNeverStarted = makeRun({
      ...queuedRun,
      state: 'failed',
      error: 'BOT_POLICY_UNAVAILABLE',
      endedAt: 1010,
    });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun: active,
      queued: [queuedRun],
    });
    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });

    await store.open(BOT_ID, WORKSPACE);
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: queuedRun,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [failedNeverStarted, { ...active, state: 'completed' }],
        links: [makeLink()],
        nextCursor: null,
      }),
    );

    expect(await store.send('Follow-up', 'queue', 1)).toBe(false);
    expect(store.error()).toEqual({
      code: 'BOT_POLICY_UNAVAILABLE',
      message: botErrorMessage('BOT_POLICY_UNAVAILABLE'),
    });
  });

  describe('deleted bot while a conversation is held', () => {
    it('keeps the error of a failed send when the status then reports BOT_NOT_FOUND', async () => {
      const active = makeRun({ state: 'running', endedAt: null });
      const workingConv = makeConversation({
        phase: 'working',
        activeRun: active,
      });
      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
      );
      status.mockResolvedValueOnce(
        new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
      );
      await store.open(BOT_ID, WORKSPACE);

      message.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'gone', 'BOT_POLICY_UNAVAILABLE'),
      );
      status.mockResolvedValue(
        new RpcResult<BotsStatusResult>(
          false,
          undefined,
          'missing',
          'BOT_NOT_FOUND',
        ),
      );
      await store.send('Follow-up', 'queue');

      expect(store.error()?.code).toBe('BOT_POLICY_UNAVAILABLE');
      expect(store.conversation()).toBeNull();
    });

    it('drops the held conversation and stops polling when status reports BOT_NOT_FOUND', async () => {
      const active = makeRun({ state: 'running', endedAt: null });
      const workingConv = makeConversation({
        phase: 'working',
        activeRun: active,
      });
      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
      );
      status.mockResolvedValueOnce(
        new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
      );
      await store.open(BOT_ID, WORKSPACE);
      expect(store.conversation()).not.toBeNull();

      // The bot is deleted after its run ended and before the next poll.
      status.mockResolvedValue(
        new RpcResult<BotsStatusResult>(
          false,
          undefined,
          'missing',
          'BOT_NOT_FOUND',
        ),
      );
      await store.refresh();

      expect(store.conversation()).toBeNull();
      expect(store.botId()).toBeNull();
      status.mockClear();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(status).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('fetchTranscriptBound cursor pagination', () => {
    function makeContiguousRunsDesc(count: number, startSeq = 1): BotRun[] {
      const list: BotRun[] = [];
      for (let seq = startSeq + count - 1; seq >= startSeq; seq--) {
        list.push(
          makeRun({
            id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
            sequence: seq,
            state: 'completed',
          }),
        );
      }
      return list;
    }

    it('follows in-bound nextCursor until all 25 runs are merged and clears the bound', async () => {
      const pageRuns = makeContiguousRunsDesc(25, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );

      const firstPageEntries = pageRuns.slice(0, 20).map((run) => ({
        runId: run.id,
        role: 'assistant' as const,
        text: `Reply ${run.sequence}`,
        timestamp: 1000 + run.sequence,
      }));
      const secondPageEntries = pageRuns.slice(20).map((run) => ({
        runId: run.id,
        role: 'assistant' as const,
        text: `Reply ${run.sequence}`,
        timestamp: 1000 + run.sequence,
      }));

      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: firstPageEntries,
            nextCursor: '6',
          }),
        )
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: secondPageEntries,
            nextCursor: null,
          }),
        );

      await store.open(BOT_ID, WORKSPACE);

      expect(transcript).toHaveBeenCalledTimes(2);
      expect(transcript).toHaveBeenNthCalledWith(1, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '26',
        limit: 25,
      });
      expect(transcript).toHaveBeenNthCalledWith(2, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '6',
        limit: 5,
      });
      for (const run of pageRuns) {
        expect(store.assistantReplyByRunId().get(run.id)).toBe(
          `Reply ${run.sequence}`,
        );
      }

      // Bound is cleared, so idle polling does not retry transcript.
      transcript.mockClear();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(transcript).not.toHaveBeenCalled();
    });

    it('records the bound as failed and retries later when a follow-up sub-page fails', async () => {
      const pageRuns = makeContiguousRunsDesc(25, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );

      const firstPageEntries = pageRuns.slice(0, 20).map((run) => ({
        runId: run.id,
        role: 'assistant' as const,
        text: `Reply ${run.sequence}`,
        timestamp: 1000 + run.sequence,
      }));
      const secondPageEntries = pageRuns.slice(20).map((run) => ({
        runId: run.id,
        role: 'assistant' as const,
        text: `Reply ${run.sequence}`,
        timestamp: 1000 + run.sequence,
      }));

      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: firstPageEntries,
            nextCursor: '6',
          }),
        )
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(
            false,
            undefined,
            'Sub-page failed',
          ),
        );

      await store.open(BOT_ID, WORKSPACE);

      expect(transcript).toHaveBeenCalledTimes(2);
      expect(store.assistantReplyByRunId().get(pageRuns[0].id)).toBe(
        'Reply 25',
      );
      expect(
        store.assistantReplyByRunId().get(pageRuns[24].id),
      ).toBeUndefined();

      // Poll 1 (5s): retries the failed bound and recovers both sub-pages.
      transcript.mockClear();
      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: firstPageEntries,
            nextCursor: '6',
          }),
        )
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: secondPageEntries,
            nextCursor: null,
          }),
        );

      await jest.advanceTimersByTimeAsync(5_000);
      expect(transcript).toHaveBeenCalledTimes(2);
      expect(transcript).toHaveBeenNthCalledWith(1, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '26',
        limit: 25,
      });
      expect(transcript).toHaveBeenNthCalledWith(2, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '6',
        limit: 5,
      });
      expect(store.assistantReplyByRunId().get(pageRuns[24].id)).toBe(
        'Reply 1',
      );

      // Poll 2 (10s): cleared after full recovery, no more retries.
      transcript.mockClear();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(transcript).not.toHaveBeenCalled();
    });

    it('stops and treats bound as failed when nextCursor does not strictly decrease', async () => {
      const pageRuns = makeContiguousRunsDesc(25, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );

      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [
              {
                runId: pageRuns[0].id,
                role: 'assistant',
                text: 'Reply 25',
                timestamp: 1025,
              },
            ],
            nextCursor: '6',
          }),
        )
        .mockResolvedValue(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [],
            nextCursor: '6',
          }),
        );

      await store.open(BOT_ID, WORKSPACE);

      // Stops immediately after the non-decreasing cursor on page 2.
      expect(transcript).toHaveBeenCalledTimes(2);

      // Bound was recorded as failed, so Poll 1 retries it.
      transcript.mockClear();
      transcript.mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: pageRuns.map((run) => ({
            runId: run.id,
            role: 'assistant',
            text: `Reply ${run.sequence}`,
            timestamp: 1000 + run.sequence,
          })),
          nextCursor: null,
        }),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      expect(transcript).toHaveBeenCalledTimes(1);
    });

    it('stops after a single call when nextCursor is null or at/below bound minSeq', async () => {
      const pageRuns = makeContiguousRunsDesc(3, 10); // seq 12, 11, 10 -> minSeq 10
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: '10',
        }),
      );

      transcript.mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: pageRuns.map((run) => ({
            runId: run.id,
            role: 'assistant',
            text: `Reply ${run.sequence}`,
            timestamp: 1000 + run.sequence,
          })),
          nextCursor: '10',
        }),
      );

      await store.open(BOT_ID, WORKSPACE);
      expect(transcript).toHaveBeenCalledTimes(1);
      expect(transcript).toHaveBeenCalledWith({
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '13',
        limit: 3,
      });

      // Also verify strictly below minSeq (e.g. '9') and null trigger one call only and clear the bound.
      transcript.mockClear();
      transcript.mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: pageRuns.map((run) => ({
            runId: run.id,
            role: 'assistant',
            text: `Refreshed ${run.sequence}`,
            timestamp: 2000 + run.sequence,
          })),
          nextCursor: '9',
        }),
      );

      await store.refresh();
      expect(transcript).toHaveBeenCalledTimes(1);
      expect(store.assistantReplyByRunId().get(pageRuns[2].id)).toBe(
        'Refreshed 10',
      );

      transcript.mockClear();
      transcript.mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: pageRuns.map((run) => ({
            runId: run.id,
            role: 'assistant',
            text: `Null cursor ${run.sequence}`,
            timestamp: 3000 + run.sequence,
          })),
          nextCursor: null,
        }),
      );

      await store.refresh();
      expect(transcript).toHaveBeenCalledTimes(1);
      expect(store.assistantReplyByRunId().get(pageRuns[2].id)).toBe(
        'Null cursor 10',
      );

      transcript.mockClear();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(transcript).not.toHaveBeenCalled();
    });

    it('continues fetching older runs on an incomplete first page with in-bound nextCursor and records the bound failed', async () => {
      const pageRuns = makeContiguousRunsDesc(25, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );

      const olderEntries = pageRuns.slice(1).map((run) => ({
        runId: run.id,
        role: 'assistant' as const,
        text: `Reply ${run.sequence}`,
        timestamp: 1000 + run.sequence,
      }));

      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [
              {
                runId: pageRuns[0].id,
                role: 'assistant',
                text: 'Truncated reply 25',
                timestamp: 1025,
              },
            ],
            nextCursor: '25',
            incomplete: true,
          }),
        )
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: olderEntries,
            nextCursor: null,
          }),
        );

      await store.open(BOT_ID, WORKSPACE);

      expect(transcript).toHaveBeenCalledTimes(2);
      expect(transcript).toHaveBeenNthCalledWith(1, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '26',
        limit: 25,
      });
      expect(transcript).toHaveBeenNthCalledWith(2, {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        cursor: '25',
        limit: 24,
      });
      expect(store.assistantReplyByRunId().get(pageRuns[0].id)).toBe(
        'Truncated reply 25',
      );
      expect(store.assistantReplyByRunId().get(pageRuns[24].id)).toBe(
        'Reply 1',
      );

      // Bound was recorded failed despite page 2 succeeding, so Poll 1 retries it.
      transcript.mockClear();
      transcript.mockResolvedValueOnce(
        new RpcResult<BotsTranscriptResult>(true, {
          entries: pageRuns.map((run) => ({
            runId: run.id,
            role: 'assistant',
            text: `Complete ${run.sequence}`,
            timestamp: 2000 + run.sequence,
          })),
          nextCursor: null,
        }),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      expect(transcript).toHaveBeenCalledTimes(1);
      expect(store.assistantReplyByRunId().get(pageRuns[0].id)).toBe(
        'Complete 25',
      );
    });

    it('loads every run of a bound when each page holds one run (11 runs of 101 entries)', async () => {
      const pageRuns = makeContiguousRunsDesc(11, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );
      // The reader keeps one whole run per page: page k holds run 12-k and
      // continues at the sequence of the run that it kept.
      transcript.mockImplementation(
        async ({ cursor }: { cursor?: string | null }) => {
          const upper = Number(cursor) - 1;
          const run = pageRuns.find(
            (candidate) => candidate.sequence === upper,
          );
          if (!run) throw new Error(`unexpected cursor ${String(cursor)}`);
          return new RpcResult<BotsTranscriptResult>(true, {
            entries: [
              {
                runId: run.id,
                role: 'assistant',
                text: `Reply ${run.sequence}`,
                timestamp: 1000 + run.sequence,
              },
            ],
            nextCursor: String(run.sequence),
          });
        },
      );

      await store.open(BOT_ID, WORKSPACE);

      expect(transcript).toHaveBeenCalledTimes(11);
      for (const run of pageRuns) {
        expect(store.assistantReplyByRunId().get(run.id)).toBe(
          `Reply ${run.sequence}`,
        );
      }

      // The bound is complete: no retry follows.
      transcript.mockClear();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(transcript).not.toHaveBeenCalled();
    });

    it('stops when a faulty reader keeps returning in-bound cursors beyond one page per run', async () => {
      const pageRuns = makeContiguousRunsDesc(3, 1);
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: pageRuns,
          links: [makeLink()],
          nextCursor: null,
        }),
      );
      // Cursors 3, 2 are in bound, then the reader repeats 2: the strict
      // decrease guard fails the bound after at most three calls.
      transcript
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [],
            nextCursor: '3',
          }),
        )
        .mockResolvedValueOnce(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [],
            nextCursor: '2',
          }),
        )
        .mockResolvedValue(
          new RpcResult<BotsTranscriptResult>(true, {
            entries: [],
            nextCursor: '2',
          }),
        );

      await store.open(BOT_ID, WORKSPACE);

      expect(transcript).toHaveBeenCalledTimes(3);
    });
  });

  describe('bot state', () => {
    const OTHER_ID = '00000000-0000-4000-8000-000000000002';
    const push = (payload: unknown) =>
      TestBed.inject(BotChangesFeed).handleMessage({
        type: BOTS_BOT_CHANGED_EVENT,
        payload,
      });
    const statusWith = (botState: BotConversation['botState']) =>
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({ botState }),
      });

    it('follows disable and enable pushes and keeps the conversation', async () => {
      await store.open(BOT_ID, WORKSPACE);
      expect(store.botState()).toBeNull();

      push({ botId: BOT_ID, state: 'disabled' });
      expect(store.botState()).toEqual({ botId: BOT_ID, state: 'disabled' });
      expect(store.conversation()).not.toBeNull();

      push({ botId: BOT_ID, state: 'enabled' });
      expect(store.botState()?.state).toBe('enabled');
    });

    it('clears the conversation and stops polling on a deleted push', async () => {
      await store.open(BOT_ID, WORKSPACE);
      status.mockClear();

      push({ botId: BOT_ID, state: 'deleted' });

      expect(store.conversation()).toBeNull();
      expect(store.botId()).toBeNull();
      expect(store.botState()).toEqual({ botId: BOT_ID, state: 'deleted' });
      await jest.advanceTimersByTimeAsync(10_000);
      expect(status).not.toHaveBeenCalled();
    });

    it('repairs a lost push with the next status read', async () => {
      await store.open(BOT_ID, WORKSPACE);
      status.mockResolvedValue(statusWith('disabled'));
      await jest.advanceTimersByTimeAsync(5_000);
      expect(store.botState()?.state).toBe('disabled');

      status.mockResolvedValue(statusWith('enabled'));
      await jest.advanceTimersByTimeAsync(5_000);
      expect(store.botState()?.state).toBe('enabled');

      status.mockResolvedValue(
        new RpcResult<BotsStatusResult>(false, undefined, 'x', 'BOT_NOT_FOUND'),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      expect(store.botState()?.state).toBe('deleted');
    });

    it('does not let an older status read undo a push', async () => {
      await store.open(BOT_ID, WORKSPACE);
      const pending = deferred<RpcResult<BotsStatusResult>>();
      status.mockReturnValueOnce(pending.promise);
      const refreshed = store.refresh();

      push({ botId: BOT_ID, state: 'disabled' });
      pending.resolve(statusWith('enabled'));
      await refreshed;

      expect(store.botState()?.state).toBe('disabled');
    });

    it('ignores a push for another bot and a malformed push', async () => {
      await store.open(BOT_ID, WORKSPACE);
      push({ botId: OTHER_ID, state: 'disabled' });
      push({ botId: OTHER_ID, state: 'deleted' });
      push({ botId: BOT_ID, state: 'paused' });
      push({ botId: BOT_ID, state: 'disabled', extra: true });
      push(undefined);
      expect(store.botState()).toBeNull();
      expect(store.conversation()).not.toBeNull();
    });

    it.each([
      ['BOT_DISABLED', 'disabled'],
      ['BOT_ARCHIVED', 'archived'],
      ['BOT_NOT_FOUND', 'deleted'],
    ] as const)(
      'takes the state from a refused open (%s)',
      async (code, state) => {
        start.mockResolvedValueOnce(
          new RpcResult<BotsStartResult>(false, undefined, 'x', code),
        );
        expect(await store.open(BOT_ID, WORKSPACE)).toBe(false);
        expect(store.botState()).toEqual({ botId: BOT_ID, state });
        expect(store.error()).toBeNull();
        expect(store.conversation()).toBeNull();
      },
    );

    it('never opens a conversation from a push', async () => {
      store.watch(BOT_ID, WORKSPACE);
      push({ botId: BOT_ID, state: 'enabled' });
      expect(store.botState()?.state).toBe('enabled');
      expect(start).not.toHaveBeenCalled();
    });

    it('opens again after a refusal by the bot state, not after another failure', async () => {
      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(
          false,
          undefined,
          'x',
          'BOT_RUNTIME_UNSUPPORTED',
        ),
      );
      await store.open(BOT_ID, WORKSPACE);
      expect(store.openBlocked()).toBe(false);
      store.ensureOpen(BOT_ID, WORKSPACE);
      expect(start).toHaveBeenCalledTimes(1);

      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(false, undefined, 'x', 'BOT_DISABLED'),
      );
      await store.open(BOT_ID, WORKSPACE);
      expect(store.openBlocked()).toBe(true);
      store.ensureOpen(BOT_ID, WORKSPACE);
      await jest.advanceTimersByTimeAsync(0);
      expect(start).toHaveBeenCalledTimes(3);
      expect(store.openBlocked()).toBe(false);
      expect(store.conversation()).not.toBeNull();
    });

    it('releases a watched or refused bot, but keeps an open conversation', async () => {
      store.watch(BOT_ID, WORKSPACE);
      store.releaseUnopened();
      expect(store.botId()).toBeNull();

      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(false, undefined, 'x', 'BOT_DISABLED'),
      );
      await store.open(BOT_ID, WORKSPACE);
      store.releaseUnopened();
      expect(store.botId()).toBeNull();

      await store.open(BOT_ID, WORKSPACE);
      store.releaseUnopened();
      expect(store.botId()).toBe(BOT_ID);
    });

    it.each(['send', 'stop', 'rollover'] as const)(
      'sets no error when %s is refused after the bot was disabled',
      async (action) => {
        await store.open(BOT_ID, WORKSPACE);
        const pending = deferred<RpcResult<never>>();
        ({ send: message, stop, rollover })[action].mockReturnValueOnce(
          pending.promise,
        );
        const done = action === 'send' ? store.send('Hi') : store[action]();
        push({ botId: BOT_ID, state: 'disabled' });
        pending.resolve(
          new RpcResult<never>(false, undefined, 'x', 'BOT_DISABLED'),
        );
        await done;
        expect(store.error()).toBeNull();
        expect(store.botState()?.state).toBe('disabled');
      },
    );

    it('drops the refusal error when the status then reports the disabled bot', async () => {
      await store.open(BOT_ID, WORKSPACE);
      message.mockResolvedValueOnce(
        new RpcResult<BotsMessageResult>(false, undefined, 'x', 'BOT_DISABLED'),
      );
      status.mockResolvedValueOnce(statusWith('disabled'));
      await store.send('Hi');
      expect(store.error()).toBeNull();
      expect(store.botState()?.state).toBe('disabled');
    });

    it('resets when another bot is watched', async () => {
      await store.open(BOT_ID, WORKSPACE);
      push({ botId: BOT_ID, state: 'disabled' });
      store.watch(OTHER_ID, WORKSPACE);
      expect(store.botState()).toBeNull();
      expect(store.conversation()).toBeNull();
      push({ botId: BOT_ID, state: 'enabled' });
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('resets when another bot is opened', async () => {
      await store.open(BOT_ID, WORKSPACE);
      push({ botId: BOT_ID, state: 'disabled' });
      const opened = store.open(OTHER_ID, WORKSPACE);
      expect(store.botState()).toBeNull();
      await opened;
    });

    it('stops listening when it is destroyed', async () => {
      await store.open(BOT_ID, WORKSPACE);
      const feed = TestBed.inject(BotChangesFeed);
      const applied = jest.spyOn(store['_botState'], 'set');
      TestBed.resetTestingModule();
      applied.mockClear();
      feed.handleMessage({
        type: BOTS_BOT_CHANGED_EVENT,
        payload: { botId: BOT_ID, state: 'disabled' },
      });
      expect(applied).not.toHaveBeenCalled();
    });
  });
});
