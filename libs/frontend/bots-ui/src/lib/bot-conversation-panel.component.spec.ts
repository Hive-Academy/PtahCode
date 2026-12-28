import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import type {
  BotConversation,
  BotRun,
  BotSessionLink,
  BotSummary,
  BotsMessageResult,
  BotsRolloverResult,
  BotsRunsResult,
  BotsStartResult,
  BotsStatusResult,
  BotsStopResult,
  BotsTranscriptResult,
} from '@ptah-extension/shared';
import { BotConversationPanelComponent } from './bot-conversation-panel.component';
import { BotConversationStore } from './bot-conversation.store';
import { BotsClient } from './bots-client';

const BOT_ID = '00000000-0000-4000-8000-000000000001';
const CONV_ID = '00000000-0000-4000-8000-000000000010';
const WORKSPACE = '/workspace/project';

const baseBot: BotSummary = {
  id: BOT_ID,
  revision: 3,
  name: 'Helper',
  description: 'Assists with code',
  scope: { kind: 'workspace', workspaceRoot: WORKSPACE },
  enabled: true,
  runtime: { kind: 'default' },
  archivedAt: null,
  updatedAt: 1000,
};

function makeLink(overrides: Partial<BotSessionLink> = {}): BotSessionLink {
  return {
    id: '00000000-0000-4000-8000-000000000020',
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

function makeRun(overrides: Partial<BotRun> = {}): BotRun {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    sequence: 1,
    kind: 'message',
    source: 'ui',
    state: 'completed',
    prompt: 'Earlier turn',
    botName: 'Helper',
    revision: 3,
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

function makeConversation(
  overrides: Partial<BotConversation> = {},
): BotConversation {
  return {
    id: CONV_ID,
    botId: BOT_ID,
    botName: 'Helper',
    workspaceRoot: WORKSPACE,
    phase: 'idle',
    currentRevision: 3,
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

describe('BotConversationPanelComponent', () => {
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
  });

  afterEach(() => {
    TestBed.inject(BotConversationStore).clear();
  });

  async function setup(
    opts: {
      bot?: BotSummary | null;
      workspaceRoot?: string;
      executionAvailable?: boolean;
    } = {},
  ) {
    const fixture = TestBed.createComponent(BotConversationPanelComponent);
    fixture.componentRef.setInput(
      'bot',
      opts.bot === undefined ? baseBot : opts.bot,
    );
    fixture.componentRef.setInput(
      'workspaceRoot',
      opts.workspaceRoot === undefined ? WORKSPACE : opts.workspaceRoot,
    );
    fixture.componentRef.setInput(
      'executionAvailable',
      opts.executionAvailable === undefined ? true : opts.executionAvailable,
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return {
      fixture,
      root: fixture.nativeElement as HTMLElement,
    };
  }

  it('shows header, phase chip, and empty state on a fresh conversation', async () => {
    const { root } = await setup();
    expect(root.textContent).toContain('Helper');
    expect(root.textContent).toContain('Revision 3');
    expect(
      root.querySelector('[data-testid="bot-phase-chip"]')?.textContent,
    ).toContain('Idle');
    expect(root.textContent).toContain('No runs yet');
    expect(root.textContent).not.toContain('Design not approved');
  });

  it('shows disabled reason and disables composer when executionAvailable is false or bot is disabled/archived', async () => {
    const { root: noExecRoot } = await setup({ executionAvailable: false });
    expect(
      noExecRoot.querySelector('[data-testid="bot-conversation-disabled"]')
        ?.textContent,
    ).toContain('execution is not available');
    expect(
      noExecRoot.querySelector<HTMLTextAreaElement>('textarea')?.disabled,
    ).toBe(true);
    expect(start).not.toHaveBeenCalled();

    const { root: disabledRoot } = await setup({
      bot: { ...baseBot, enabled: false },
    });
    expect(
      disabledRoot.querySelector('[data-testid="bot-conversation-disabled"]')
        ?.textContent,
    ).toContain('disabled');

    const { root: archivedRoot } = await setup({
      bot: { ...baseBot, archivedAt: 500 },
    });
    expect(
      archivedRoot.querySelector('[data-testid="bot-conversation-disabled"]')
        ?.textContent,
    ).toContain('archived');
  });

  it('shows pending loading skeleton while bots:start is in flight', async () => {
    let resolveStart!: (res: RpcResult<BotsStartResult>) => void;
    start.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );

    const fixture = TestBed.createComponent(BotConversationPanelComponent);
    fixture.componentRef.setInput('bot', baseBot);
    fixture.componentRef.setInput('workspaceRoot', WORKSPACE);
    fixture.componentRef.setInput('executionAvailable', true);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[aria-label="Loading conversation"]'),
    ).not.toBeNull();

    resolveStart(
      new RpcResult<BotsStartResult>(true, {
        conversation: makeConversation(),
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      root.querySelector('[aria-label="Loading conversation"]'),
    ).toBeNull();
  });

  it('shows error banner for BOT_RUNTIME_UNSUPPORTED', async () => {
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(
        false,
        undefined,
        'Bot request was refused.',
        'BOT_RUNTIME_UNSUPPORTED',
      ),
    );
    const { root } = await setup();
    const err = root.querySelector('[data-testid="bot-conversation-error"]');
    expect(err?.textContent).toContain('second main provider');
    expect(err?.textContent).toContain('lane runtime');
  });

  it('renders working run, queued items with cancel-by-stop note, Steer, and Stop', async () => {
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000110',
      sequence: 2,
      state: 'running',
      prompt: 'Running task',
      endedAt: null,
    });
    const queuedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000111',
      sequence: 3,
      state: 'queued',
      prompt: 'Queued task',
      startedAt: null,
      endedAt: null,
    });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun,
      queued: [queuedRun],
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    const { fixture, root } = await setup();
    const store = TestBed.inject(BotConversationStore);
    expect(start).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(1);
    expect(store.phase()).toBe('working');
    expect(
      root.querySelector('[data-testid="bot-phase-chip"]')?.textContent,
    ).toContain('Working');
    expect(
      root.querySelector('[data-testid="bot-active-run"]')?.textContent,
    ).toContain('Running task');
    expect(
      root.querySelector('[data-testid="bot-queued-item"]')?.textContent,
    ).toContain('Queued task');
    expect(
      root.querySelector('[data-testid="queued-cancel-note"]')?.textContent,
    ).toContain('Stop cancels queued messages');

    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing composer');
    textarea.value = 'Urgent steer';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const steerBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="bot-steer-btn"]',
    );
    if (!steerBtn) throw new Error('Missing Steer button');
    expect(steerBtn.disabled).toBe(false);

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    steerBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: BOT_ID,
        prompt: 'Urgent steer',
        mode: 'steer',
      }),
    );

    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });
    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: activeRun.id,
        cancelled: [queuedRun],
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    const stopBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="bot-stop-btn"]',
    );
    stopBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(stop).toHaveBeenCalled();
    expect(
      root.querySelector('[data-testid="bot-cancelled-by-stop"]')?.textContent,
    ).toContain('Cancelled queued messages');
    expect(textarea.value).toBe('Queued task');
  });

  it('shows rollover prompt at context limit and renders history runs, paging, and failed links', async () => {
    const failedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000105',
      sequence: 2,
      state: 'failed',
      prompt: 'Failing prompt',
      error: 'BOT_RESOURCE_MISSING',
    });
    const oldRun = makeRun({
      id: '00000000-0000-4000-8000-000000000104',
      sequence: 1,
      prompt: 'Oldest prompt',
    });
    const supersededLink = makeLink({
      id: '00000000-0000-4000-8000-000000000021',
      ordinal: 1,
      state: 'superseded',
    });
    const failedLink = makeLink({
      id: '00000000-0000-4000-8000-000000000022',
      ordinal: 2,
      state: 'failed',
      failure: 'Summary timed out after 120s.',
    });
    const activeLink = makeLink({
      id: '00000000-0000-4000-8000-000000000023',
      ordinal: 3,
      state: 'active',
    });

    const conv = makeConversation({
      activeLink,
      rolloverPrompt: { usedTokens: 190_000, limitTokens: 200_000 },
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: conv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: conv }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [failedRun],
        links: [supersededLink, failedLink, activeLink],
        nextCursor: '2',
      }),
    );

    const { fixture, root } = await setup();
    expect(
      root.querySelector('[data-testid="bot-rollover-prompt"]')?.textContent,
    ).toContain('200,000');
    expect(
      root.querySelector('[data-testid="bot-history-run-error"]')?.textContent,
    ).toContain('is unavailable');
    expect(root.textContent).toContain('Superseded by newer session');
    expect(
      root.querySelector('[data-testid="bot-session-link-failure"]')
        ?.textContent,
    ).toContain('Summary timed out after 120s.');

    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [oldRun],
        links: [supersededLink, failedLink, activeLink],
        nextCursor: null,
      }),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-load-more-runs"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.textContent).toContain('Oldest prompt');
    expect(root.querySelector('[data-testid="bot-load-more-runs"]')).toBeNull();

    rollover.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: makeConversation({ activeLink, rolloverPrompt: null }),
        outcome: 'rolled-over',
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({ activeLink, rolloverPrompt: null }),
      }),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-rollover-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(rollover).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
  });

  it('derives rollover notice alert tone from outcome and treats persisted failures as warnings', async () => {
    const persistedConv = makeConversation({
      lastRolloverFailure: 'Previous rollover failed.',
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: persistedConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: persistedConv }),
    );

    const { fixture, root } = await setup();
    const noticeAlert = () =>
      root.querySelector('[data-testid="bot-rollover-notice"] .alert');
    expect(noticeAlert()?.classList).toContain('alert-warning');
    expect(noticeAlert()?.textContent).toContain('Previous rollover failed.');

    rollover.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: makeConversation({
          lastRolloverFailure: 'Kept old session.',
        }),
        outcome: 'kept',
        reason: 'Kept old session.',
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({
          lastRolloverFailure: 'Kept old session.',
        }),
      }),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-rollover-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(noticeAlert()?.classList).toContain('alert-warning');
    expect(noticeAlert()?.textContent).toContain('Kept old session.');

    rollover.mockResolvedValueOnce(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: makeConversation({ lastRolloverFailure: null }),
        outcome: 'rolled-over',
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({ lastRolloverFailure: null }),
      }),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-rollover-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(noticeAlert()?.classList).toContain('alert-success');
    expect(noticeAlert()?.textContent).toContain(
      'Started a fresh session link.',
    );
  });

  it('re-enables Send and Steer when Stop overlaps a pending send in both response orders', async () => {
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000130',
      sequence: 2,
      state: 'running',
      prompt: 'Active task',
      endedAt: null,
    });
    const workingConv = makeConversation({ phase: 'working', activeRun });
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

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing composer');

    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const steerBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-steer-btn"]');
    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');

    // Order 1: Stop resolves before Send resolves
    textarea.value = 'Pending follow-up';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const msgDeferred1 = deferred<RpcResult<BotsMessageResult>>();
    const stopDeferred1 = deferred<RpcResult<BotsStopResult>>();
    message.mockReturnValueOnce(msgDeferred1.promise);
    stop.mockReturnValueOnce(stopDeferred1.promise);

    sendBtn()?.click();
    fixture.detectChanges();
    expect(sendBtn()?.disabled).toBe(true);
    expect(steerBtn()?.disabled).toBe(true);
    expect(stopBtn()?.disabled).toBe(false);

    stopBtn()?.click();
    fixture.detectChanges();

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    stopDeferred1.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: activeRun.id,
        cancelled: [],
        conversation: idleConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    msgDeferred1.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      root.querySelector('[data-testid="bot-phase-chip"]')?.textContent,
    ).toContain('Idle');
    expect(sendBtn()?.disabled).toBe(false);

    // Order 2: Steer (send) resolves before Stop resolves while still working
    const store = TestBed.inject(BotConversationStore);
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await store.refresh();
    fixture.detectChanges();

    textarea.value = 'Pending steer';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const msgDeferred2 = deferred<RpcResult<BotsMessageResult>>();
    const stopDeferred2 = deferred<RpcResult<BotsStopResult>>();
    message.mockReturnValueOnce(msgDeferred2.promise);
    stop.mockReturnValueOnce(stopDeferred2.promise);

    steerBtn()?.click();
    fixture.detectChanges();
    expect(sendBtn()?.disabled).toBe(true);
    expect(steerBtn()?.disabled).toBe(true);

    stopBtn()?.click();
    fixture.detectChanges();

    msgDeferred2.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    stopDeferred2.resolve(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: activeRun.id,
        cancelled: [],
        conversation: workingConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(sendBtn()?.disabled).toBe(false);
    expect(steerBtn()?.disabled).toBe(false);
  });

  it('shows Rolling over phase and working Stop button for local rollover from idle and clears pending state on Stop', async () => {
    const { fixture, root } = await setup();

    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');
    const rolloverBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-rollover-btn"]');
    const phaseChip = () =>
      root.querySelector('[data-testid="bot-phase-chip"]');
    const textarea = () => root.querySelector<HTMLTextAreaElement>('textarea');

    expect(phaseChip()?.textContent).toContain('Idle');
    expect(stopBtn()?.disabled).toBe(true);
    expect(rolloverBtn()?.disabled).toBe(false);

    const rolloverDeferred = deferred<RpcResult<BotsRolloverResult>>();
    const stopDeferred = deferred<RpcResult<BotsStopResult>>();
    rollover.mockReturnValueOnce(rolloverDeferred.promise);
    stop.mockReturnValueOnce(stopDeferred.promise);

    rolloverBtn()?.click();
    fixture.detectChanges();

    expect(phaseChip()?.textContent).toContain('Rolling over');
    expect(textarea()?.disabled).toBe(true);
    expect(rolloverBtn()?.disabled).toBe(true);
    expect(stopBtn()?.disabled).toBe(false);

    stopBtn()?.click();
    fixture.detectChanges();
    expect(stop).toHaveBeenCalledTimes(1);

    const cancelledConv = makeConversation({
      phase: 'idle',
      lastRolloverFailure: 'Stopped by user.',
    });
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
    await fixture.whenStable();
    fixture.detectChanges();

    expect(phaseChip()?.textContent).toContain('Idle');
    expect(textarea()?.disabled).toBe(false);
    expect(rolloverBtn()?.disabled).toBe(false);
    expect(stopBtn()?.disabled).toBe(true);

    rolloverDeferred.resolve(
      new RpcResult<BotsRolloverResult>(true, {
        conversation: makeConversation({
          activeLink: makeLink({
            id: '00000000-0000-4000-8000-000000000029',
            ordinal: 2,
          }),
        }),
        outcome: 'rolled-over',
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(phaseChip()?.textContent).toContain('Idle');
    expect(
      root.querySelector('[data-testid="bot-rollover-notice"]')?.textContent,
    ).toContain('Stopped by user.');
  });

  it('renders plain-text assistant replies under active and history runs including previous links', async () => {
    const prevLink = makeLink({
      id: '00000000-0000-4000-8000-000000000019',
      ordinal: 1,
      sessionId: 'sdk-prev',
      state: 'superseded',
    });
    const activeLink = makeLink({
      id: '00000000-0000-4000-8000-000000000020',
      ordinal: 2,
      sessionId: 'sdk-curr',
      state: 'active',
      predecessorId: prevLink.id,
    });
    const prevRun = makeRun({
      id: '00000000-0000-4000-8000-000000000101',
      sequence: 1,
      prompt: 'Old link prompt',
      sessionId: 'sdk-prev',
    });
    const currRun = makeRun({
      id: '00000000-0000-4000-8000-000000000102',
      sequence: 2,
      prompt: 'Current link prompt',
      sessionId: 'sdk-curr',
    });
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000103',
      sequence: 3,
      state: 'running',
      prompt: 'In flight prompt',
      sessionId: 'sdk-curr',
      endedAt: null,
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, {
        conversation: makeConversation({
          phase: 'working',
          activeRun,
          activeLink,
        }),
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({
          phase: 'working',
          activeRun,
          activeLink,
        }),
      }),
    );
    runs.mockResolvedValueOnce(
      new RpcResult<BotsRunsResult>(true, {
        runs: [activeRun, currRun, prevRun],
        links: [prevLink, activeLink],
        nextCursor: null,
      }),
    );
    transcript.mockResolvedValueOnce(
      new RpcResult<BotsTranscriptResult>(true, {
        entries: [
          {
            runId: prevRun.id,
            role: 'user',
            text: 'Old link prompt',
            timestamp: 1001,
          },
          {
            runId: prevRun.id,
            role: 'assistant',
            text: 'Previous link reply',
            timestamp: 1002,
          },
          {
            runId: currRun.id,
            role: 'user',
            text: 'Current link prompt',
            timestamp: 2001,
          },
          {
            runId: currRun.id,
            role: 'assistant',
            text: 'Current link reply',
            timestamp: 2002,
          },
          {
            runId: activeRun.id,
            role: 'assistant',
            text: 'Streaming partial output',
            timestamp: 3002,
          },
        ],
        nextCursor: null,
      }),
    );

    const { root } = await setup();

    const activeReply = root.querySelector(
      '[data-testid="bot-active-run-reply"]',
    );
    expect(activeReply?.textContent).toContain('Streaming partial output');

    const historyReplies = [
      ...root.querySelectorAll('[data-testid="bot-history-run-reply"]'),
    ].map((el) => el.textContent ?? '');
    expect(historyReplies).toHaveLength(2);
    expect(historyReplies[0]).toContain('Current link reply');
    expect(historyReplies[1]).toContain('Previous link reply');
  });
});
