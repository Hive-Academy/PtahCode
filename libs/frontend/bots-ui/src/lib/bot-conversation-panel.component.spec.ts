import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import { BOTS_BOT_CHANGED_EVENT } from '@ptah-extension/shared';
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
import { BotChangesFeed } from './bot-changes-feed';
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

  it('CR-5076076264: resets draft on bot or workspace change even if store already opened the new bot, and ignores late Stop from previous conversation', async () => {
    const botB: BotSummary = {
      ...baseBot,
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Reviewer',
    };
    const convA = makeConversation({
      phase: 'working',
      activeRun: makeRun({ state: 'running', endedAt: null }),
    });
    const convB = makeConversation({
      id: '00000000-0000-4000-8000-000000000012',
      botId: botB.id,
      botName: botB.name,
      phase: 'idle',
      activeRun: null,
    });
    const cancelledFromA = makeRun({
      id: '00000000-0000-4000-8000-000000000199',
      sequence: 2,
      state: 'cancelled',
      prompt: 'Cancelled prompt from A',
    });

    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: convA }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: convA }),
    );
    const { fixture, root } = await setup();

    const textarea = () => root.querySelector<HTMLTextAreaElement>('textarea');
    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');

    // Draft typed for A, plus pending Stop whose refresh is still running.
    const stopRefreshDeferred = deferred<RpcResult<BotsStatusResult>>();
    stop.mockResolvedValueOnce(
      new RpcResult<BotsStopResult>(true, {
        stoppedRunId: convA.activeRun?.id ?? null,
        cancelled: [cancelledFromA],
        conversation: makeConversation({ phase: 'idle', activeRun: null }),
      }),
    );
    status.mockReturnValueOnce(stopRefreshDeferred.promise);
    stopBtn()?.click();
    await Promise.resolve();

    // Switch to B with the store already opened (as BotsPageComponent.talkToBot does).
    const store = TestBed.inject(BotConversationStore);
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: convB }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: convB }),
    );
    void store.open(botB.id, WORKSPACE);
    fixture.componentRef.setInput('bot', botB);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // Resolve the late Stop refresh from A; it must not restore A's cancelled text into B.
    stopRefreshDeferred.resolve(
      new RpcResult<BotsStatusResult>(true, {
        conversation: makeConversation({ phase: 'idle', activeRun: null }),
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea()?.value).toBe('');

    // Type a draft in B, then switch workspace root -> draft must reset.
    const inputEl = textarea();
    if (!inputEl) throw new Error('Missing textarea');
    inputEl.value = 'Draft for B';
    inputEl.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(inputEl.value).toBe('Draft for B');

    const otherWorkspace = '/workspace/other';
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, {
        conversation: { ...convB, workspaceRoot: otherWorkspace },
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, {
        conversation: { ...convB, workspaceRoot: otherWorkspace },
      }),
    );
    fixture.componentRef.setInput('workspaceRoot', otherWorkspace);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea()?.value).toBe('');
  });

  it('CR-5076076277: preserves composer edits made while Send or Steer is pending', async () => {
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000140',
      state: 'running',
      endedAt: null,
    });
    const workingConv = makeConversation({ phase: 'working', activeRun });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const steerBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-steer-btn"]');

    // Edit while Send is in flight.
    textarea.value = 'First message';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const sendDeferred = deferred<RpcResult<BotsMessageResult>>();
    message.mockReturnValueOnce(sendDeferred.promise);
    sendBtn()?.click();
    fixture.detectChanges();

    textarea.value = 'Edited while sending';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    sendDeferred.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Edited while sending');

    // Edit while Steer is in flight.
    const steerDeferred = deferred<RpcResult<BotsMessageResult>>();
    message.mockReturnValueOnce(steerDeferred.promise);
    steerBtn()?.click();
    fixture.detectChanges();

    textarea.value = 'Edited while steering';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    steerDeferred.resolve(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Edited while steering');
  });

  it('CR-5076076269: ignores Enter and modifier+Enter during IME composition', async () => {
    const activeRun = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({ phase: 'working', activeRun });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    textarea.value = 'nihon';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const plainIme = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      cancelable: true,
    });
    textarea.dispatchEvent(plainIme);
    const ctrlIme = new KeyboardEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
      cancelable: true,
    });
    textarea.dispatchEvent(ctrlIme);

    expect(plainIme.defaultPrevented).toBe(false);
    expect(ctrlIme.defaultPrevented).toBe(false);
    expect(message).not.toHaveBeenCalled();

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    const realEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: false,
      cancelable: true,
    });
    textarea.dispatchEvent(realEnter);
    await fixture.whenStable();
    expect(realEnter.defaultPrevented).toBe(true);
    expect(message).toHaveBeenCalledTimes(1);
  });

  it('CR-5076076295: reuses clientMessageId across uncertain retry in panel and retires it on edit or mode switch', async () => {
    const activeRun = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({ phase: 'working', activeRun });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
      .mockReturnValueOnce('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
      .mockReturnValueOnce('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const steerBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-steer-btn"]');

    textarea.value = 'Retryable draft';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // First send fails with uncertain transport timeout (no errorCode).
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
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Retryable draft');

    // Retry unchanged queue send -> reuses first UUID.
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
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );

    // Switching mode to Steer at same revision allocates a new UUID.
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
    steerBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message.mock.calls[2]?.[0].clientMessageId).toBe(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    );

    // Editing the draft allocates a new UUID and clears on success.
    textarea.value = 'Edited retryable draft';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message.mock.calls[3]?.[0].clientMessageId).toBe(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    );
    expect(textarea.value).toBe('');
    expect(uuidSpy).toHaveBeenCalledTimes(3);
  });

  it('R9 Major 2: preserves draft and clientMessageId in panel across failed Stop and disabled-then-re-enabled cycles', async () => {
    const activeRun = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({ phase: 'working', activeRun });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: idleConv }),
    );
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('dddddddd-dddd-4ddd-8ddd-dddddddddddd');

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');

    textarea.value = 'Single execution prompt';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Send times out after backend accepts; status refreshes to working so Stop is enabled.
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
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Single execution prompt');
    expect(stopBtn()?.disabled).toBe(false);

    // Clicking Stop fails before interruption -> draft and ID survive.
    stop.mockResolvedValueOnce(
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
    stopBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Single execution prompt');

    // Retry hits BOT_DISABLED (preceding lookup), then succeeds when re-enabled -> exact same ID every time.
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(
        false,
        undefined,
        'Bot is disabled.',
        'BOT_DISABLED',
      ),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.value).toBe('Single execution prompt');

    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: makeRun({ state: 'completed' }),
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    sendBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(message).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 3; i++) {
      expect(message.mock.calls[i]?.[0].clientMessageId).toBe(
        'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      );
    }
    expect(textarea.value).toBe('');
    expect(uuidSpy).toHaveBeenCalledTimes(1);
  });

  it('R10 Major 2: clears accepted draft in panel even if Stop fails while status refresh is pending', async () => {
    const activeRun = makeRun({ state: 'running', endedAt: null });
    const workingConv = makeConversation({ phase: 'working', activeRun });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: idleConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');

    textarea.value = 'Accepted before stop during refresh';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const statusEntered = deferred<void>();
    const statusDeferred = deferred<RpcResult<BotsStatusResult>>();
    message.mockResolvedValueOnce(
      new RpcResult<BotsMessageResult>(true, {
        run: activeRun,
        conversation: workingConv,
      }),
    );
    status.mockImplementationOnce(() => {
      statusEntered.resolve();
      return statusDeferred.promise;
    });

    sendBtn()?.click();
    await statusEntered.promise;
    fixture.detectChanges();
    expect(stopBtn()?.disabled).toBe(false);

    // Click Stop while send's status refresh is pending; Stop fails before interruption.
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
    stopBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    statusDeferred.resolve(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    // Draft is cleared, so pressing Enter never sends a fresh ID for the accepted draft.
    expect(textarea.value).toBe('');
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }),
    );
    await fixture.whenStable();
    expect(message).toHaveBeenCalledTimes(1);
  });

  it('R10 Major 3: preserves draft and sends the same clientMessageId for draft A after Stop stops another run B', async () => {
    const completedA = makeRun({
      id: '00000000-0000-4000-8000-000000000161',
      sequence: 1,
      state: 'completed',
      prompt: 'Draft A',
    });
    const activeB = makeRun({
      id: '00000000-0000-4000-8000-000000000162',
      sequence: 2,
      state: 'running',
      prompt: 'Follow-up B',
      endedAt: null,
    });
    const workingBConv = makeConversation({
      phase: 'working',
      activeRun: activeB,
    });
    const idleConv = makeConversation({ phase: 'idle', activeRun: null });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: idleConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );

    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
      .mockReturnValueOnce('ffffffff-ffff-4fff-8fff-ffffffffffff');
    try {
      const { fixture, root } = await setup();
      const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
      if (!textarea) throw new Error('Missing textarea');
      const sendBtn = () =>
        root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
      const stopBtn = () =>
        root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');

      textarea.value = 'Draft A';
      textarea.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      // A loses ack; status shows follow-up B is running.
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
      sendBtn()?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(textarea.value).toBe('Draft A');
      expect(stopBtn()?.disabled).toBe(false);

      // Stop B; draft A remains and retries with the exact same clientMessageId.
      stop.mockResolvedValueOnce(
        new RpcResult<BotsStopResult>(true, {
          stoppedRunId: activeB.id,
          cancelled: [],
          conversation: idleConv,
        }),
      );
      status.mockResolvedValueOnce(
        new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
      );
      stopBtn()?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(textarea.value).toBe('Draft A');

      message.mockResolvedValueOnce(
        new RpcResult<BotsMessageResult>(true, {
          run: completedA,
          conversation: idleConv,
        }),
      );
      status.mockResolvedValueOnce(
        new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
      );
      sendBtn()?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(message).toHaveBeenCalledTimes(2);
      expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
        'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      );
      expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
        'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      );
      expect(textarea.value).toBe('');
      expect(uuidSpy).toHaveBeenCalledTimes(1);
    } finally {
      uuidSpy.mockRestore();
    }
  });

  it('keeps Stop enabled while Send, Steer, and Rollover stay disabled with reason when bot is disabled during active run or queued work', async () => {
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000171',
      sequence: 1,
      state: 'running',
      prompt: 'Active work',
      endedAt: null,
    });
    const queuedRun = makeRun({
      id: '00000000-0000-4000-8000-000000000172',
      sequence: 2,
      state: 'queued',
      prompt: 'Queued follow-up',
      startedAt: null,
      endedAt: null,
    });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun,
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

    const { fixture, root } = await setup();
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    const stopBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]');
    const sendBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]');
    const steerBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-steer-btn"]');
    const rolloverBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="bot-rollover-btn"]');

    textarea.value = 'New follow-up';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(stopBtn()?.disabled).toBe(false);
    expect(sendBtn()?.disabled).toBe(false);
    expect(steerBtn()?.disabled).toBe(false);

    // Disable the bot while the run remains active.
    fixture.componentRef.setInput('bot', { ...baseBot, enabled: false });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      root.querySelector('[data-testid="bot-conversation-disabled"]')
        ?.textContent,
    ).toContain('disabled');
    expect(textarea.disabled).toBe(true);
    expect(sendBtn()?.disabled).toBe(true);
    expect(steerBtn()?.disabled).toBe(true);
    expect(rolloverBtn()?.disabled).toBe(true);
    expect(stopBtn()?.disabled).toBe(false);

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

    stopBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(stop).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
    });
    expect(stopBtn()?.disabled).toBe(true);
  });

  it('keeps Stop disabled when bot is disabled with no active run or queued work', async () => {
    const { root: noConvRoot } = await setup({
      bot: { ...baseBot, enabled: false },
    });
    expect(
      noConvRoot.querySelector<HTMLButtonElement>(
        '[data-testid="bot-stop-btn"]',
      )?.disabled,
    ).toBe(true);

    const idleConv = makeConversation({
      phase: 'idle',
      activeRun: null,
      queued: [],
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: idleConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult<BotsStatusResult>(true, { conversation: idleConv }),
    );
    const { fixture, root } = await setup();
    fixture.componentRef.setInput('bot', { ...baseBot, enabled: false });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]')
        ?.disabled,
    ).toBe(true);
  });
  it('keeps Stop reachable when the conversation was created with another spelling of the folder', async () => {
    // The repository finds the conversation by a lower-cased key on Windows
    // and returns the spelling of its creation.
    const created = 'D:\\Proj\\x';
    const opened = 'd:\\proj\\x';
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000181',
      sequence: 1,
      state: 'running',
      prompt: 'Active work',
      endedAt: null,
    });
    const workingConv = makeConversation({
      phase: 'working',
      activeRun,
      workspaceRoot: created,
    });
    start.mockResolvedValueOnce(
      new RpcResult<BotsStartResult>(true, { conversation: workingConv }),
    );
    status.mockResolvedValue(
      new RpcResult<BotsStatusResult>(true, { conversation: workingConv }),
    );

    const { root } = await setup({ workspaceRoot: opened });

    expect(start).toHaveBeenCalledWith({
      botId: BOT_ID,
      workspaceRoot: opened,
    });
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]')
        ?.disabled,
    ).toBe(false);
  });

  describe('bot changed in another place', () => {
    const activeRun = makeRun({
      id: '00000000-0000-4000-8000-000000000191',
      sequence: 2,
      state: 'running',
      prompt: 'Active work',
      endedAt: null,
    });
    const workingConv = makeConversation({ phase: 'working', activeRun });

    async function openWithDraft(conversation: BotConversation) {
      start.mockResolvedValue(
        new RpcResult<BotsStartResult>(true, { conversation }),
      );
      status.mockResolvedValue(
        new RpcResult<BotsStatusResult>(true, { conversation }),
      );
      runs.mockResolvedValue(
        new RpcResult<BotsRunsResult>(true, {
          runs: [makeRun()],
          links: [makeLink()],
          nextCursor: null,
        }),
      );
      const { fixture, root } = await setup();
      const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
      if (!textarea) throw new Error('Missing composer');
      textarea.value = 'Unsent text';
      textarea.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      const push = async (state: string) => {
        TestBed.inject(BotChangesFeed).handleMessage({
          type: BOTS_BOT_CHANGED_EVENT,
          payload: { botId: BOT_ID, state },
        });
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      const off = (id: string) =>
        root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
          ?.disabled;
      const notice = () =>
        root.querySelector('[data-testid="bot-conversation-disabled"]')
          ?.textContent;
      return { fixture, root, textarea, push, off, notice };
    }

    it.each([
      ['disabled', 'This bot is disabled. Enable it before talking to it.'],
      ['archived', 'This bot is archived. Restore it before talking to it.'],
    ])(
      'turns the message controls off on a %s push, keeps Stop, draft and history, and recovers',
      async (state, text) => {
        const panel = await openWithDraft(workingConv);
        expect(panel.notice()).toBeUndefined();
        expect(panel.off('bot-send-btn')).toBe(false);
        expect(panel.off('bot-steer-btn')).toBe(false);

        await panel.push(state);

        expect(panel.notice()).toContain(text);
        expect(panel.textarea.disabled).toBe(true);
        expect(panel.off('bot-send-btn')).toBe(true);
        expect(panel.off('bot-steer-btn')).toBe(true);
        expect(panel.off('bot-stop-btn')).toBe(false);
        expect(panel.textarea.value).toBe('Unsent text');
        expect(
          panel.root.querySelector('[data-testid="bot-history-run"]')
            ?.textContent,
        ).toContain('Earlier turn');

        await panel.push('enabled');

        expect(panel.notice()).toBeUndefined();
        expect(panel.textarea.disabled).toBe(false);
        expect(panel.textarea.value).toBe('Unsent text');
        expect(panel.off('bot-send-btn')).toBe(false);
        expect(panel.off('bot-steer-btn')).toBe(false);
        expect(start).toHaveBeenCalledTimes(1);
      },
    );

    it('turns Rollover off while the bot is disabled', async () => {
      const panel = await openWithDraft(makeConversation());
      expect(panel.off('bot-rollover-btn')).toBe(false);
      await panel.push('disabled');
      expect(panel.off('bot-rollover-btn')).toBe(true);
      await panel.push('enabled');
      expect(panel.off('bot-rollover-btn')).toBe(false);
    });

    it('comes back after an enable elsewhere while the bot input is still disabled', async () => {
      const panel = await openWithDraft(makeConversation());
      await panel.push('disabled');
      panel.fixture.componentRef.setInput('bot', {
        ...baseBot,
        enabled: false,
      });
      panel.fixture.detectChanges();
      expect(panel.notice()).toContain('disabled');
      await panel.push('enabled');
      expect(panel.notice()).toBeUndefined();
      expect(panel.off('bot-send-btn')).toBe(false);
    });

    it.each([
      ['an enable push', true],
      ['an enable in this window without a push', false],
    ])(
      'opens a bot that was already disabled in the list after %s',
      async (_name, pushed) => {
        const { fixture, root } = await setup({
          bot: { ...baseBot, enabled: false },
        });
        expect(start).not.toHaveBeenCalled();

        if (pushed) {
          TestBed.inject(BotChangesFeed).handleMessage({
            type: BOTS_BOT_CHANGED_EVENT,
            payload: { botId: BOT_ID, state: 'enabled' },
          });
        } else {
          fixture.componentRef.setInput('bot', baseBot);
        }
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(start).toHaveBeenCalledTimes(1);
        expect(
          root.querySelector('[data-testid="bot-conversation-disabled"]'),
        ).toBeNull();
        expect(
          root.querySelector<HTMLTextAreaElement>('textarea')?.disabled,
        ).toBe(false);
      },
    );

    const disabledRefusal = () =>
      new RpcResult<BotsStartResult>(false, undefined, 'x', 'BOT_DISABLED');
    const pushState = (state: string) =>
      TestBed.inject(BotChangesFeed).handleMessage({
        type: BOTS_BOT_CHANGED_EVENT,
        payload: { botId: BOT_ID, state },
      });
    type Fixture = Awaited<ReturnType<typeof setup>>['fixture'];
    const settle = async (fixture: Fixture) => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const noticeOf = (fixture: Fixture) =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="bot-conversation-disabled"]',
      )?.textContent;

    it('lets a newer bot input replace an older store state', async () => {
      const panel = await openWithDraft(makeConversation());
      const { fixture } = panel;
      await panel.push('enabled');
      fixture.componentRef.setInput('bot', {
        ...baseBot,
        enabled: false,
        revision: 4,
      });
      await settle(fixture);
      expect(panel.notice()).toContain('disabled');

      fixture.componentRef.setInput('bot', { ...baseBot, revision: 5 });
      await settle(fixture);
      expect(panel.notice()).toBeUndefined();

      // A push after the input is newer again.
      await panel.push('archived');
      expect(panel.notice()).toContain('archived');
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('ignores an older bot input after a push', async () => {
      const panel = await openWithDraft(makeConversation());
      const { fixture } = panel;
      await panel.push('archived');
      expect(panel.notice()).toContain('archived');

      fixture.componentRef.setInput('bot', {
        ...baseBot,
        enabled: false,
        revision: baseBot.revision - 1,
      });
      await settle(fixture);
      expect(panel.notice()).toContain('archived');
    });

    it('opens a refused bot when a newer input says enabled and the push is lost', async () => {
      start.mockResolvedValueOnce(disabledRefusal());
      const { fixture } = await setup();
      expect(noticeOf(fixture)).toContain('disabled');

      fixture.componentRef.setInput('bot', { ...baseBot, revision: 5 });
      await settle(fixture);

      expect(noticeOf(fixture)).toBeUndefined();
      expect(start).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['only watched', false],
      ['refused', true],
    ])(
      'opens nothing after the panel of a %s bot is gone',
      async (_name, refused) => {
        if (refused) start.mockResolvedValueOnce(disabledRefusal());
        const { fixture } = await setup({
          bot: { ...baseBot, enabled: refused },
        });
        start.mockClear();
        fixture.destroy();
        expect(TestBed.inject(BotConversationStore).botId()).toBeNull();
        pushState('enabled');
        await Promise.resolve();
        expect(start).not.toHaveBeenCalled();
      },
    );

    it('opens again when the enable push arrives before the refusal', async () => {
      const refused = deferred<RpcResult<BotsStartResult>>();
      start.mockReturnValueOnce(refused.promise);
      const fixture = TestBed.createComponent(BotConversationPanelComponent);
      fixture.componentRef.setInput('bot', baseBot);
      fixture.componentRef.setInput('workspaceRoot', WORKSPACE);
      fixture.componentRef.setInput('executionAvailable', true);
      fixture.detectChanges();
      pushState('enabled');
      fixture.detectChanges();
      expect(start).toHaveBeenCalledTimes(1);

      refused.resolve(disabledRefusal());
      await settle(fixture);
      await settle(fixture);

      expect(start).toHaveBeenCalledTimes(2);
      expect(noticeOf(fixture)).toBeUndefined();
    });

    it('does not repeat an open that failed for another reason', async () => {
      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(
          false,
          undefined,
          'x',
          'BOT_RUNTIME_UNSUPPORTED',
        ),
      );
      const { fixture, root } = await setup();
      pushState('enabled');
      await settle(fixture);
      expect(start).toHaveBeenCalledTimes(1);
      expect(
        root.querySelector('[data-testid="bot-conversation-error"]'),
      ).not.toBeNull();
    });

    it('waits for execution before it opens an enabled bot', async () => {
      start.mockResolvedValueOnce(disabledRefusal());
      const { fixture } = await setup();
      fixture.componentRef.setInput('executionAvailable', false);
      await settle(fixture);
      pushState('enabled');
      await settle(fixture);
      expect(start).toHaveBeenCalledTimes(1);

      fixture.componentRef.setInput('executionAvailable', true);
      await settle(fixture);
      expect(start).toHaveBeenCalledTimes(2);
    });

    it('shows only the notice when the open is refused, and recovers', async () => {
      start.mockResolvedValueOnce(
        new RpcResult<BotsStartResult>(false, undefined, 'x', 'BOT_DISABLED'),
      );
      const { fixture, root } = await setup();
      const has = (id: string) =>
        root.querySelector(`[data-testid="${id}"]`) !== null;
      expect(has('bot-conversation-disabled')).toBe(true);
      expect(has('bot-conversation-error')).toBe(false);

      TestBed.inject(BotChangesFeed).handleMessage({
        type: BOTS_BOT_CHANGED_EVENT,
        payload: { botId: BOT_ID, state: 'enabled' },
      });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(has('bot-conversation-disabled')).toBe(false);
      expect(start).toHaveBeenCalledTimes(2);
    });

    it('shows a notice for a deleted bot, does not open it again, and lets another bot open', async () => {
      const panel = await openWithDraft(workingConv);

      await panel.push('deleted');

      expect(panel.notice()).toContain('This bot was deleted.');
      expect(panel.textarea.disabled).toBe(true);
      expect(panel.textarea.value).toBe('Unsent text');
      for (const id of ['bot-send-btn', 'bot-stop-btn', 'bot-rollover-btn']) {
        expect(panel.off(id)).toBe(true);
      }
      expect(start).toHaveBeenCalledTimes(1);

      const otherId = '00000000-0000-4000-8000-000000000002';
      panel.fixture.componentRef.setInput('bot', { ...baseBot, id: otherId });
      panel.fixture.detectChanges();
      await panel.fixture.whenStable();
      panel.fixture.detectChanges();
      expect(panel.notice()).toBeUndefined();
      expect(start).toHaveBeenLastCalledWith({
        botId: otherId,
        workspaceRoot: WORKSPACE,
      });
    });
  });
});
