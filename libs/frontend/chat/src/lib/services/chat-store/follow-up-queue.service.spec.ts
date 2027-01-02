/**
 * FollowUpQueueService — backend-owned follow-up queue, renderer side
 * (TASK_2026_884).
 *
 * Regression: a follow-up typed in a busy tab that no view shows is handed to
 * the backend at once (`submitQueuedFollowUp` → `chat:continue` with
 * `queueIntent`), with the tab and session captured at queue time, and the
 * `delivered` push updates the store without any reveal of the tab.
 */
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  AUTOMATIC_ADVISORY_ID_PREFIX,
  HANDOFF_ADVISORY_PREFIX,
  mintAutomaticAdvisoryId,
} from '../session-handoff-prompts';
import {
  AuthStateService,
  ClaudeRpcService,
  LoggingService,
} from '@ptah-extension/core';
import {
  BotTabStateStore,
  CommandCenterSendLockService,
  QueuedFollowUpStore,
  TabManagerService,
  type ClosedTabEvent,
} from '@ptah-extension/chat-state';
import { StreamingHandlerService } from '@ptah-extension/chat-streaming';
import {
  createEmptyStreamingState,
  type TabState,
} from '@ptah-extension/chat-types';
import type {
  BotConversation,
  BotRun,
  ExecutionChatMessage,
  InlineImageAttachment,
} from '@ptah-extension/shared';
import { ActionBannerService } from '../action-banner.service';
import { ComposerRestoreService } from '../composer-restore.service';
import { MessageSenderService } from '../message-sender.service';
import { CARRY_OVER_BUSY_TEXT } from '../provider-carry-over.service';
import { StreamViewportController } from '../stream-viewport-controller.service';
import {
  abortWithFollowUps,
  FollowUpQueueService,
  takePendingManualWrapUpNotice,
} from './follow-up-queue.service';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function makeTab(overrides: Partial<TabState> = {}): TabState {
  return {
    id: 'tab-1',
    title: 'Session',
    name: 'Session',
    status: 'streaming',
    messages: [],
    streamingState: null,
    currentMessageId: null,
    claudeSessionId: S1,
    ...overrides,
  } as TabState;
}

/** A deferred promise, to hold an RPC reply open. */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const queuedReply = {
  success: true,
  data: { success: true, queueState: 'queued' as const },
};

describe('FollowUpQueueService', () => {
  let service: FollowUpQueueService;
  let store: QueuedFollowUpStore;
  let restore: ComposerRestoreService;
  let tabs: ReturnType<typeof signal<TabState[]>>;
  /** Tabs of the other workspaces: never part of `tabs()`. */
  let background: TabState[];
  let streamingTabIds: ReturnType<typeof signal<ReadonlySet<string>>>;
  let closedListeners: Array<(event: ClosedTabEvent) => void>;
  let tiers: Map<string, 'focused' | 'visible' | 'hidden'>;
  let submit: jest.Mock;
  let send: jest.Mock;
  let sendBudgetAdvisory: jest.Mock;
  let rpcCall: jest.Mock;
  let recordBoundary: jest.Mock;
  let showError: jest.Mock;
  let showInfo: jest.Mock;
  let logWarn: jest.Mock;
  let activeProviderId: ReturnType<typeof signal<string>>;

  const patchTab = (tabId: string, patch: Partial<TabState>): void =>
    tabs.update((list) =>
      list.map((t) => (t.id === tabId ? ({ ...t, ...patch } as TabState) : t)),
    );
  const tab = (tabId = 'tab-1'): TabState =>
    tabs().find((t) => t.id === tabId) as TabState;
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    TestBed.tick();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('fans an empty steer with attachments to bound tabs, deduplicating and respecting replay exclusion', () => {
    tabs.set([
      makeTab(),
      makeTab({ id: 'tab-2' as TabState['id'] }),
      makeTab({
        id: 'tab-3' as TabState['id'],
        claudeSessionId: S2 as TabState['claudeSessionId'],
      }),
    ]);
    const payload = {
      steeredText: '',
      imageCount: 1,
      attachmentNames: ['diagram.png'],
      excludeTabIds: new Set(['tab-2']),
    };
    service.handleConsumedPrompt(S1, 'steer-1', 'steered', 10, payload);
    expect(tab().messages).toHaveLength(1);
    expect(tab().messages[0]).toMatchObject({
      id: 'steer-1',
      rawContent: '',
      imageCount: 1,
      files: ['diagram.png'],
    });
    expect(tab('tab-2').messages).toHaveLength(0);
    expect(tab('tab-3').messages).toHaveLength(0);
    service.handleConsumedPrompt(S1, 'steer-1', 'steered', 10, {
      ...payload,
      excludeTabIds: undefined,
    });
    expect(tab().messages).toHaveLength(1);
    expect(tab('tab-2').messages).toHaveLength(1);
  });

  it.each([true, false])(
    'preserves local attachments and fans out with receipt-first=%s',
    async (receiptFirst) => {
      tabs.set([makeTab(), makeTab({ id: 'tab-2' as TabState['id'] })]);
      const ref = service.enqueue('tab-1', 'next', {
        files: ['local/notes.md'],
      })!;
      await flush();
      const receipt = () =>
        service.handleStateEvent({
          sessionId: S1,
          tabId: 'tab-1',
          clientMessageId: ref.clientMessageId,
          state: 'steered',
        });
      if (receiptFirst) receipt();
      service.handleConsumedPrompt(S1, ref.clientMessageId, 'steered', 10, {
        steeredText: 'next',
        attachmentNames: ['notes.md'],
      });
      if (!receiptFirst) receipt();
      expect(tab().messages).toHaveLength(1);
      expect(tab().messages[0].files).toEqual(['local/notes.md']);
      expect(tab('tab-2').messages).toHaveLength(1);
      expect(tab('tab-2').messages[0].files).toEqual(['notes.md']);
    },
  );

  it('adds the steer bubble to its owner after the workspace changed', async () => {
    const ref = service.enqueue('tab-1', 'next', {
      files: ['local/notes.md'],
    })!;
    await flush();
    background = [
      ...tabs(),
      makeTab({ id: 'tab-2' as TabState['id'] }),
      makeTab({ id: 'tab-3' as TabState['id'] }),
      makeTab({
        id: 'tab-4' as TabState['id'],
        claudeSessionId: S2 as TabState['claudeSessionId'],
      }),
    ];
    tabs.set([
      makeTab({
        id: 'other' as TabState['id'],
        claudeSessionId: S2 as TabState['claudeSessionId'],
      }),
    ]);
    const consume = () =>
      service.handleConsumedPrompt(S1, ref.clientMessageId, 'steered', 10, {
        steeredText: 'next',
        attachmentNames: ['notes.md'],
        excludeTabIds: new Set(['tab-3']),
      });
    consume();
    consume();
    expect(tab('other').messages).toHaveLength(0);
    expect(
      background.map((t) => t.messages.map((message) => message.files)),
    ).toEqual([[['local/notes.md']], [['notes.md']], [], []]);
  });

  beforeEach(() => {
    tabs = signal<TabState[]>([makeTab()]);
    background = [];
    streamingTabIds = signal<ReadonlySet<string>>(new Set());
    closedListeners = [];
    tiers = new Map();
    submit = jest.fn().mockResolvedValue(queuedReply);
    send = jest.fn().mockResolvedValue({ success: true });
    sendBudgetAdvisory = jest.fn(
      async (_content, _tabId, _sessionId, check: () => Promise<boolean>) =>
        (await check())
          ? { success: true }
          : { success: false, advisoryDeferred: true },
    );
    rpcCall = jest.fn();
    recordBoundary = jest.fn();
    showError = jest.fn();
    showInfo = jest.fn();
    logWarn = jest.fn();
    activeProviderId = signal('anthropic');

    TestBed.configureTestingModule({
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            tabs,
            backgroundTabsRevision: signal(0),
            streamingTabIds,
            removedWorkspace$: signal(null),
            isTabStreaming: (id: string) => streamingTabIds().has(id),
            findTabBySessionId: (id: string) =>
              tabs().find((t) => t.claudeSessionId === id) ?? null,
            findTabByIdAcrossWorkspaces: (id: string) => {
              const found = [...tabs(), ...background].find((t) => t.id === id);
              return found ? { tab: found, workspacePath: '/ws' } : null;
            },
            findBackgroundTabsBySessionId: (id: string) =>
              background.filter((t) => t.claudeSessionId === id),
            onTabClosed: (listener: (event: ClosedTabEvent) => void) => {
              closedListeners.push(listener);
              return () => undefined;
            },
            setMessages: (id: string, messages: ExecutionChatMessage[]) => {
              patchTab(id, { messages });
              background = background.map((t) =>
                t.id === id ? { ...t, messages } : t,
              );
            },
            markStreaming: (id: string) =>
              patchTab(id, { status: 'streaming' }),
          },
        },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: MessageSenderService,
          useValue: {
            submitQueuedFollowUp: submit,
            send,
            sendBudgetAdvisory,
            botRetryId: jest.fn(),
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: { recordUserPromptBoundary: recordBoundary },
        },
        {
          provide: StreamViewportController,
          useValue: { tierFor: (id: string) => tiers.get(id) ?? 'focused' },
        },
        { provide: ActionBannerService, useValue: { showError, showInfo } },
        { provide: AuthStateService, useValue: { activeProviderId } },
        {
          provide: LoggingService,
          useValue: { warn: logWarn, error: jest.fn(), info: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(FollowUpQueueService);
    store = TestBed.inject(QueuedFollowUpStore);
    restore = TestBed.inject(ComposerRestoreService);
  });

  describe('budget advisories', () => {
    const content = `${HANDOFF_ADVISORY_PREFIX} when this session reached 50M tokens.`;
    const quiet = { success: true, data: { state: 'quiet' } };
    const enqueue = (onSettled: jest.Mock) =>
      service.enqueueBudgetAdvisory({
        content,
        tabId: 'tab-1',
        sessionId: S1,
        automatic: false,
        isBlocked: () => false,
        onSettled,
      });

    beforeEach(() => {
      jest.useFakeTimers();
      patchTab('tab-1', { status: 'loaded' });
    });
    afterEach(() => {
      jest.useRealTimers();
      sessionStorage.clear();
    });

    const enqueueAutomatic = (onSettled: jest.Mock) => {
      patchTab('tab-1', {
        status: 'streaming',
        sessionBudget: {
          sessionId: S1,
          stage: 'handoff',
          autoHandoff: true,
        } as TabState['sessionBudget'],
      });
      const ref = service.enqueueBudgetAdvisory({
        content,
        tabId: 'tab-1',
        sessionId: S1,
        automatic: true,
        isBlocked: () => false,
        onSettled,
      });
      if (!ref) throw new Error('Expected an automatic budget advisory');
      return ref;
    };

    it('submits an automatic advisory for the next turn while the tab streams and work is busy', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { state: 'busy' } });
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);

      expect(submit).toHaveBeenCalledWith({
        ...ref,
        content,
        options: { origin: 'generated' },
      });
      expect(rpcCall).not.toHaveBeenCalled();
      expect(sendBudgetAdvisory).not.toHaveBeenCalled();
      expect(store.entries()).toEqual([]);
      expect(settled).not.toHaveBeenCalled();

      service.handleStateEvent({ ...ref, state: 'delivered' });
      service.handleStateEvent({ ...ref, state: 'delivered' });
      expect(settled.mock.calls).toEqual([['delivered']]);
      expect(tab().messages).toEqual([
        expect.objectContaining({
          id: ref.clientMessageId,
          role: 'user',
          rawContent: content,
        }),
      ]);
      expect(recordBoundary).toHaveBeenCalledTimes(1);
      expect(recordBoundary).toHaveBeenCalledWith('tab-1', tab().messages[0]);
      expect(service.withdrawBudgetAdvisory(ref)).toBe(false);
    });

    it('uses the consumed prompt timestamp without recording its boundary twice', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);

      service.handleConsumedPrompt(S1, ref.clientMessageId, 'delivered', 500);
      service.handleStateEvent({ ...ref, state: 'delivered' });

      expect(tab().messages).toEqual([
        expect.objectContaining({ id: ref.clientMessageId, timestamp: 500 }),
      ]);
      expect(recordBoundary).not.toHaveBeenCalled();
      expect(settled.mock.calls).toEqual([['delivered']]);
    });

    it('settles delivery without appending to a tab that switched sessions', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      patchTab('tab-1', { claudeSessionId: S2 as TabState['claudeSessionId'] });

      service.handleStateEvent({ ...ref, state: 'delivered' });

      expect(settled.mock.calls).toEqual([['delivered']]);
      expect(tab().messages).toEqual([]);
      expect(recordBoundary).not.toHaveBeenCalled();
    });

    it('withdraws a queued automatic advisory without restoring it', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      const reply = deferred<{ success: true; data: { withdrawn: true } }>();
      rpcCall.mockReturnValueOnce(reply.promise);
      const withdrawal = service.withdrawBudgetAdvisory(ref);
      service.handleStateEvent({ ...ref, state: 'withdrawn' });
      expect(settled).not.toHaveBeenCalled();
      reply.resolve({ success: true, data: { withdrawn: true } });
      expect(await withdrawal).toBe(true);
      expect(rpcCall).toHaveBeenCalledWith('chat:queued-withdraw', ref);
      expect(settled.mock.calls).toEqual([['withdrawn']]);
      expect(restore.pendingFor('tab-1')).toBeFalsy();
    });

    it('returns false when admission beats the queued withdrawal RPC', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      const reply = deferred<{ success: true; data: { withdrawn: false } }>();
      rpcCall.mockReturnValueOnce(reply.promise);
      const withdrawal = service.withdrawBudgetAdvisory(ref);
      service.handleStateEvent({ ...ref, state: 'delivered' });
      reply.resolve({ success: true, data: { withdrawn: false } });
      expect(await withdrawal).toBe(false);
      expect(settled.mock.calls).toEqual([['delivered']]);
    });

    it.each(['refused', 'failed', 'rejected'])(
      'confirms withdrawal from a push when the RPC is %s',
      async (result) => {
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        if (result === 'rejected')
          rpcCall.mockRejectedValueOnce(new Error('RPC failed'));
        else
          rpcCall.mockResolvedValueOnce({
            success: result === 'refused',
            data: { withdrawn: false },
          });
        const onWithdrawn = jest.fn(() =>
          expect(settled).not.toHaveBeenCalled(),
        );
        const withdrawal = service.withdrawBudgetAdvisory(ref, onWithdrawn);
        service.handleStateEvent({ ...ref, state: 'withdrawn' });

        expect(await withdrawal).toBe(true);
        expect(onWithdrawn).toHaveBeenCalledTimes(1);
        expect(settled.mock.calls).toEqual([['withdrawn']]);
      },
    );

    it.each([true, false])(
      'waits for submission and returns the queued withdrawal result (%s)',
      async (withdrawn) => {
        const reply = deferred<typeof queuedReply>();
        submit.mockReturnValueOnce(reply.promise);
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);

        const withdrawal = service.withdrawBudgetAdvisory(ref);
        expect(service.withdrawBudgetAdvisory(ref)).toBe(withdrawal);
        expect(rpcCall).not.toHaveBeenCalled();
        rpcCall.mockResolvedValueOnce({ success: true, data: { withdrawn } });
        reply.resolve(queuedReply);

        expect(await withdrawal).toBe(withdrawn);
        expect(rpcCall).toHaveBeenCalledTimes(1);
        expect(rpcCall).toHaveBeenCalledWith('chat:queued-withdraw', ref);
        expect(settled.mock.calls).toEqual(withdrawn ? [['withdrawn']] : []);
      },
    );

    it.each([
      ['delivered', { success: true, data: { queueState: 'admitted' } }, false],
      ['failed', { success: false, errorCode: 'AUTH_REQUIRED' }, true],
    ] as const)(
      'resolves a Cancel during submission when the advisory is %s',
      async (outcome, result, expected) => {
        const reply = deferred<typeof result>();
        submit.mockReturnValueOnce(reply.promise);
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        const onWithdrawn = jest.fn(() =>
          expect(settled).not.toHaveBeenCalled(),
        );
        const withdrawal = service.withdrawBudgetAdvisory(ref, onWithdrawn);
        reply.resolve(result);

        expect(await withdrawal).toBe(expected);
        expect(rpcCall).not.toHaveBeenCalled();
        expect(settled.mock.calls).toEqual([[outcome]]);
        expect(onWithdrawn).toHaveBeenCalledTimes(expected ? 1 : 0);
        if (outcome === 'delivered') {
          expect(tab().messages[0]?.id).toBe(ref.clientMessageId);
          expect(recordBoundary).toHaveBeenCalledTimes(1);
        }
      },
    );

    it.each(['push', 'receipt'])(
      'keeps Cancel through confirmation until a queued %s',
      async (source) => {
        const settled = jest.fn();
        submit.mockRejectedValueOnce(new Error('disconnected'));
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        const cancel = service.withdrawBudgetAdvisory(ref);
        expect(service.withdrawBudgetAdvisory(ref)).toBe(cancel);
        expect(rpcCall).not.toHaveBeenCalled();
        if (source === 'receipt') {
          rpcCall.mockResolvedValueOnce({
            success: true,
            data: { items: [], receipt: 'queued' },
          });
        }
        rpcCall.mockResolvedValueOnce({
          success: true,
          data: { withdrawn: true },
        });
        if (source === 'push')
          service.handleStateEvent({ ...ref, state: 'queued' });
        else await jest.advanceTimersByTimeAsync(2_000);
        expect(await cancel).toBe(true);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-withdraw', ref);
        expect(settled.mock.calls).toEqual([['withdrawn']]);
      },
    );

    it('keeps confirming through transport, RPC, empty and pending responses until delivery wins Cancel', async () => {
      const settled = jest.fn();
      submit.mockResolvedValueOnce({
        success: false,
        errorCode: 'SEND_TIMEOUT',
      });
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      const cancel = service.withdrawBudgetAdvisory(ref);
      rpcCall
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ success: false })
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValue({
          success: true,
          data: { items: [], receipt: 'pending' },
        });
      await jest.advanceTimersByTimeAsync(150_000);
      expect(rpcCall).toHaveBeenCalledTimes(8);
      expect(settled).not.toHaveBeenCalled();
      service.handleStateEvent({ ...ref, state: 'delivered' });
      expect(await cancel).toBe(false);
      expect(submit).toHaveBeenCalledTimes(1);
    });

    it('rechecks the original id after definite misses and withdraws it before Retry', async () => {
      const settled = jest.fn();
      submit.mockRejectedValueOnce(new Error('timeout'));
      const ref = enqueueAutomatic(settled);
      rpcCall.mockResolvedValue({ success: true, data: { items: [] } });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(settled.mock.calls).toEqual([['failed']]);
      rpcCall.mockResolvedValueOnce({ success: false });
      expect(
        await service.prepareBudgetAdvisoryRetry(
          S1,
          'tab-1',
          ref.clientMessageId,
        ),
      ).toBe(false);
      rpcCall
        .mockResolvedValueOnce({
          success: true,
          data: { items: [{ ...ref, content }] },
        })
        .mockResolvedValueOnce({ success: true, data: { withdrawn: true } });
      expect(
        await service.prepareBudgetAdvisoryRetry(
          S1,
          'tab-1',
          ref.clientMessageId,
        ),
      ).toBe(true);
      expect(rpcCall.mock.calls.slice(-2)).toEqual([
        ['chat:queued-list', ref],
        ['chat:queued-withdraw', ref],
      ]);
    });

    it.each(['push', 'reconcile'])(
      'moves receipt and Cancel to the adopter on %s',
      async (source) => {
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        const moved = { ...ref, tabId: 'tab-2' };
        tabs.set([
          tab(),
          makeTab({
            id: 'tab-2' as TabState['id'],
            sessionBudget: tab().sessionBudget,
          }),
        ]);
        rpcCall.mockResolvedValue({
          success: true,
          data: { items: [{ ...moved, content }] },
        });
        if (source === 'push')
          service.handleStateEvent({ ...moved, state: 'queued' });
        if (source === 'reconcile') await service.reconcile('tab-1', S1);
        await flush();
        await jest.advanceTimersByTimeAsync(2_000);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-list', moved);
        expect(rpcCall).not.toHaveBeenCalledWith(
          'chat:queued-withdraw',
          expect.anything(),
        );
        rpcCall.mockResolvedValueOnce({
          success: true,
          data: { withdrawn: true },
        });
        expect(await service.withdrawBudgetAdvisory(ref)).toBe(true);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-withdraw', moved);
        expect(settled.mock.calls).toEqual([['withdrawn']]);
      },
    );

    it.each(['close', 'reset', 'rebind'] as const)(
      'stops once on %s with another view even if withdrawal fails',
      async (kind) => {
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        tabs.set([tab(), makeTab({ id: 'tab-2' as TabState['id'] })]);
        rpcCall.mockResolvedValue({ success: false });
        if (kind === 'rebind')
          patchTab('tab-1', {
            claudeSessionId: S2 as TabState['claudeSessionId'],
          });
        else
          closedListeners.forEach((listener) =>
            listener({ tabId: 'tab-1', sessionId: S1, kind }),
          );
        await flush();
        await jest.advanceTimersByTimeAsync(120_000);
        expect(rpcCall.mock.calls).toEqual([['chat:queued-withdraw', ref]]);
        expect(settled.mock.calls).toEqual([['stopped']]);
      },
    );

    it('preserves user text matching the monitor prompt in reconcile and Stop', async () => {
      const items = [
        { tabId: 'tab-1', clientMessageId: mintAutomaticAdvisoryId(), content },
        { tabId: 'tab-1', clientMessageId: S2, content },
        {
          tabId: 'tab-1',
          clientMessageId: mintAutomaticAdvisoryId(),
          content: 'keep me',
        },
      ];
      rpcCall.mockResolvedValueOnce({ success: true, data: { items } });
      await service.reconcile('tab-1', S1);
      expect(store.entries().map((item) => item.clientMessageId)).toEqual([
        S2,
        items[2].clientMessageId,
      ]);
      service.restoreAfterStop('tab-1', items, []);
      expect(restore.pendingFor('tab-1')).toBe(content + '\nkeep me');
    });

    it.each([true, false])(
      'restores Cancel after reload (explicit owner: %s)',
      async (explicit) => {
        const ref = {
          tabId: 'tab-1',
          sessionId: S1,
          clientMessageId: mintAutomaticAdvisoryId(),
        };
        const onSettled = jest.fn();
        const register = jest.fn(() => ({ onSettled }));
        service.registerAdvisoryRestorer(register);
        const snapshot = explicit
          ? { ...ref, content }
          : { clientMessageId: ref.clientMessageId, content };
        rpcCall.mockResolvedValue({
          success: true,
          data: { items: [snapshot] },
        });
        await service.reconcile('tab-1', S1);
        await service.reconcile('tab-1', S1);
        expect(register.mock.calls).toEqual([[ref]]);
        expect(enqueue(jest.fn())).toBeNull();
        rpcCall.mockResolvedValueOnce({
          success: true,
          data: { withdrawn: true },
        });
        expect(await service.withdrawBudgetAdvisory(ref)).toBe(true);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-withdraw', ref);
        expect(onSettled).toHaveBeenCalledWith('withdrawn');
        expect(submit).not.toHaveBeenCalled();
      },
    );

    it('does not fail a queued advisory on ambiguous owner receipts', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      expect(ref.clientMessageId).toMatch(UUID_V4);
      expect(ref.clientMessageId.startsWith(AUTOMATIC_ADVISORY_ID_PREFIX)).toBe(
        true,
      );
      rpcCall.mockResolvedValue({ success: true, data: { items: [] } });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(settled).not.toHaveBeenCalled();
      service.handleStateEvent({ ...ref, state: 'delivered' });
      expect(settled).toHaveBeenCalledWith('delivered');
    });

    it('settles a held automatic advisory as stopped before its first timer tick', async () => {
      const settled = jest.fn();
      enqueueAutomatic(settled);

      service.beginStop(S1);
      expect(settled.mock.calls).toEqual([['stopped']]);
      service.endStop(S1);
      patchTab('tab-1', { status: 'loaded' });
      await jest.advanceTimersByTimeAsync(2_000);

      expect(submit).not.toHaveBeenCalled();
      expect(restore.pendingFor('tab-1')).toBeFalsy();
    });

    it('settles a late cancelled reply as stopped after Stop finishes', async () => {
      const result = {
        success: true,
        data: { success: false, cancelled: true },
      };
      const reply = deferred<typeof result>();
      submit.mockReturnValueOnce(reply.promise);
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      const onWithdrawn = jest.fn(() => expect(settled).not.toHaveBeenCalled());
      const withdrawal = service.withdrawBudgetAdvisory(ref, onWithdrawn);

      service.beginStop(S1);
      const withdrawn = service.endStop(S1);
      service.restoreAfterStop('tab-1', withdrawn, []);
      jest.runAllTicks();
      patchTab('tab-1', { status: 'loaded' });
      reply.resolve(result);

      expect(await withdrawal).toBe(true);
      expect(onWithdrawn).toHaveBeenCalledTimes(1);
      expect(settled.mock.calls).toEqual([['stopped']]);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(rpcCall).not.toHaveBeenCalled();
      expect(restore.pendingFor('tab-1')).toBeFalsy();
    });

    it.each([true, false])(
      'discards an automatic advisory withdrawn by Stop (push: %s)',
      async (push) => {
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        const user = service.enqueue('tab-1', 'recover me');
        if (!user) throw new Error('Expected a queued composer message');
        await flush();
        service.beginStop(S1);
        if (push) {
          service.handleStateEvent({ ...ref, state: 'withdrawn' });
          expect(settled.mock.calls).toEqual([['stopped']]);
        }
        expect(service.endStop(S1)).toEqual([]);
        service.restoreAfterStop(
          'tab-1',
          [
            { ...ref, content },
            { ...user, content: 'recover me' },
          ],
          [],
        );
        expect(settled.mock.calls).toEqual([['stopped']]);
        expect(restore.pendingFor('tab-1')).toBe('recover me');
      },
    );

    it('uses the receipt when the automatic advisory delivery push is missed', async () => {
      const settled = jest.fn();
      const ref = enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(0);
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { items: [], receipt: 'delivered' },
      });
      await jest.advanceTimersByTimeAsync(2_000);
      expect(rpcCall).toHaveBeenCalledWith('chat:queued-list', ref);
      expect(settled.mock.calls).toEqual([['delivered']]);
      expect(tab().messages[0]?.id).toBe(ref.clientMessageId);
      expect(recordBoundary).toHaveBeenCalledTimes(1);
    });

    it('settles a refused automatic advisory as failed without retrying the submission', async () => {
      const settled = jest.fn();
      submit.mockResolvedValueOnce({
        success: false,
        errorCode: 'AUTH_REQUIRED',
      });
      enqueueAutomatic(settled);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(settled.mock.calls).toEqual([['failed']]);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(restore.pendingFor('tab-1')).toBeFalsy();
    });

    it('keeps an automatic advisory out of the composer queue during reconciliation', async () => {
      const ref = enqueueAutomatic(jest.fn());
      await jest.advanceTimersByTimeAsync(0);
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: {
          items: [
            { ...ref, content },
            { clientMessageId: 'user', content: 'keep me' },
          ],
        },
      });
      await service.reconcile('tab-1', S1);
      expect(store.entries().map((entry) => entry.clientMessageId)).toEqual([
        'user',
      ]);
    });

    it.each(['tighten', 'disabled', 'off'])(
      'withdraws queued advice when the budget changes to %s',
      async (mode) => {
        const settled = jest.fn();
        const ref = enqueueAutomatic(settled);
        await jest.advanceTimersByTimeAsync(0);
        patchTab('tab-1', {
          sessionBudget:
            mode === 'disabled'
              ? undefined
              : ({
                  ...tab().sessionBudget,
                  stage: mode === 'tighten' ? 'tighten' : 'handoff',
                  autoHandoff: mode !== 'off',
                } as TabState['sessionBudget']),
        });
        rpcCall.mockResolvedValueOnce({
          success: true,
          data: { withdrawn: true },
        });
        await jest.advanceTimersByTimeAsync(2_000);
        expect(rpcCall).toHaveBeenCalledWith('chat:queued-withdraw', ref);
        expect(settled.mock.calls).toEqual([['withdrawn']]);
      },
    );

    it('keeps the manual advisory held until both the tab is idle and work is quiet', async () => {
      const settled = jest.fn();
      patchTab('tab-1', { status: 'streaming' });
      rpcCall.mockResolvedValue({ success: true, data: { state: 'busy' } });
      enqueue(settled);
      await jest.advanceTimersByTimeAsync(0);
      expect(rpcCall).not.toHaveBeenCalled();
      patchTab('tab-1', { status: 'loaded' });
      await jest.advanceTimersByTimeAsync(2_000);
      expect(sendBudgetAdvisory).not.toHaveBeenCalled();
      rpcCall.mockResolvedValue(quiet);
      await jest.advanceTimersByTimeAsync(4_000);
      expect(settled.mock.calls).toEqual([['delivered']]);
      expect(submit).not.toHaveBeenCalled();
    });

    it.each(['busy', 'unknown', 'unavailable', 'rejected'])(
      'defers a %s work-state read and sends once it clears',
      async (state) => {
        const settled = jest.fn();
        if (state === 'rejected')
          rpcCall.mockRejectedValue(new Error('unavailable'));
        else
          rpcCall.mockResolvedValue(
            state === 'unavailable'
              ? { success: false }
              : {
                  success: true,
                  data: { state },
                },
          );
        expect(enqueue(settled)).not.toBeNull();
        await jest.advanceTimersByTimeAsync(0);
        expect(sendBudgetAdvisory).not.toHaveBeenCalled();
        expect(settled).not.toHaveBeenCalled();
        expect(enqueue(settled)).toBeNull();

        rpcCall.mockResolvedValue(quiet);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(rpcCall).toHaveBeenCalledWith(
          'session:handoffWorkStatus',
          { tabId: 'tab-1', sessionId: S1 },
          { timeout: 5_000 },
        );
        expect(sendBudgetAdvisory).toHaveBeenCalledTimes(1);
        expect(settled.mock.calls).toEqual([['delivered']]);
        expect(submit).not.toHaveBeenCalled();
      },
    );

    it('rechecks at dispatch when work starts after the first quiet reading', async () => {
      const settled = jest.fn();
      rpcCall
        .mockResolvedValueOnce(quiet)
        .mockResolvedValue({ success: true, data: { state: 'busy' } });
      enqueue(settled);
      await jest.advanceTimersByTimeAsync(0);
      expect(rpcCall).toHaveBeenCalledTimes(2);
      expect(settled).not.toHaveBeenCalled();
      rpcCall.mockResolvedValue(quiet);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(sendBudgetAdvisory).toHaveBeenCalledTimes(2);
      expect(settled.mock.calls).toEqual([['delivered']]);
    });

    it('defers when require-idle admission loses a race', async () => {
      const settled = jest.fn();
      rpcCall.mockResolvedValue(quiet);
      sendBudgetAdvisory.mockResolvedValueOnce({
        success: false,
        turnInFlight: true,
      });
      enqueue(settled);
      await jest.advanceTimersByTimeAsync(0);
      expect(settled).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(settled.mock.calls).toEqual([['delivered']]);
    });

    it('holds a queued handoff slash after the root turn has ended until the work is quiet', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { state: 'busy' } });
      service.enqueue('tab-1', '/session-handoff');
      await jest.advanceTimersByTimeAsync(0);
      expect(send).not.toHaveBeenCalled();

      rpcCall.mockResolvedValue(quiet);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith('/session-handoff', { tabId: 'tab-1' });
    });

    it('backs off to 30 seconds, shows blocking work and can withdraw a manual request', async () => {
      const settled = jest.fn();
      rpcCall.mockResolvedValue({
        success: true,
        data: {
          state: 'busy',
          work: [{ kind: 'background-task', ids: ['task-a', 'task-b'] }],
        },
      });
      enqueue(settled);
      await jest.advanceTimersByTimeAsync(0);
      expect(service.budgetAdvisoryWait(S1)).toBe(
        'Waiting for 2 background tasks (task-a, task-b)',
      );
      expect(rpcCall).toHaveBeenCalledTimes(1);
      for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
        const calls = rpcCall.mock.calls.length;
        await jest.advanceTimersByTimeAsync(delay - 1);
        expect(rpcCall).toHaveBeenCalledTimes(calls);
        await jest.advanceTimersByTimeAsync(1);
        expect(rpcCall).toHaveBeenCalledTimes(calls + 1);
      }
      expect(service.withdrawManualBudgetAdvisory(S1)).toBe(true);
      expect(service.budgetAdvisoryWait(S1)).toBeNull();
      expect(takePendingManualWrapUpNotice(S1)).toBe(false);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(rpcCall).toHaveBeenCalledTimes(7);
      expect(sendBudgetAdvisory).not.toHaveBeenCalled();
      expect(settled.mock.calls).toEqual([['withdrawn']]);
    });

    it('escalates unchanged work and resets when its ids change', async () => {
      const work = (ids: string[]) => ({
        success: true,
        data: {
          state: 'busy',
          work: [
            {
              kind: 'background-task',
              ids,
              items: [
                { id: 'a', label: 'npm run verify' },
                { id: 'b', label: 'background tool 2' },
                { id: 'c', label: 'c' },
              ],
            },
            { kind: 'wakeup', ids: ['timer'] },
          ],
        },
      });
      rpcCall.mockResolvedValue(work(['a', 'b', 'c']));
      enqueue(jest.fn());
      await jest.advanceTimersByTimeAsync(599_999);
      expect(service.budgetAdvisoryWait(S1)).toBe(
        'Waiting for 3 background tasks (npm run verify)',
      );
      rpcCall.mockResolvedValue(work(['c', 'b', 'a']));
      await jest.advanceTimersByTimeAsync(30_000);
      expect(service.budgetAdvisoryWait(S1)).toBe(
        'No change for 10 min — still waiting for 3 background tasks (npm run verify). Stop that work, or Cancel the handoff.',
      );
      rpcCall.mockResolvedValue(work(['new']));
      await jest.advanceTimersByTimeAsync(30_000);
      expect(service.budgetAdvisoryWait(S1)).toBe(
        'Waiting for 1 background task (new)',
      );
    });

    it('checks a new advisory immediately while a handoff retry is pending', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { state: 'unknown' } });
      service.enqueue('tab-1', '/session-handoff');
      await jest.advanceTimersByTimeAsync(0);
      rpcCall.mockClear();
      const clearPending = jest.spyOn(globalThis, 'clearTimeout');
      enqueue(jest.fn());
      expect(clearPending).toHaveBeenCalledTimes(1);
      clearPending.mockRestore();
      await jest.advanceTimersByTimeAsync(0);
      expect(rpcCall).toHaveBeenCalled();
    });

    it('offers Withdraw after ten minutes of unchanged work for a held command', async () => {
      rpcCall.mockResolvedValue({
        success: true,
        data: {
          state: 'busy',
          work: [{ kind: 'background-task', ids: ['test'] }],
        },
      });
      const ref = service.enqueue('tab-1', '/session-handoff');
      if (!ref) throw new Error('Expected a held handoff command');
      await jest.advanceTimersByTimeAsync(630_000);
      expect(store.get(ref.clientMessageId)?.note).toContain(
        'Stop that work, or Withdraw the command.',
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('shows Stop guidance after ten minutes of unreadable held handoff status', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { state: 'unknown' } });
      const ref = service.enqueue('tab-1', '/session-handoff')!;
      await jest.advanceTimersByTimeAsync(630_000);
      expect(store.get(ref.clientMessageId)?.note).toContain(
        'If nothing is running, press Stop',
      );
      expect(send).not.toHaveBeenCalled();
    });

    it.each(['withdraw', 'stop', 'error', 'session-change'] as const)(
      'keeps unused handoff uploads on %s after a proved refusal',
      async (action) => {
        rpcCall.mockResolvedValue(quiet);
        send.mockResolvedValueOnce({
          success: false,
          errorCode: 'HANDOFF_WORK_RUNNING',
          attachmentsNeverAdmitted: true,
        });
        const ref = service.enqueue('tab-1', '/session-handoff', {
          files: ['ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!ref) throw new Error('Expected queued handoff');
        await jest.advanceTimersByTimeAsync(0);
        expect(store.get(ref.clientMessageId)?.phase).toBe('held');
        if (action === 'withdraw')
          await service.withdraw(ref, { restore: true });
        else if (action === 'stop') {
          const held = service.takeHeldForStop('tab-1', S1);
          service.restoreAfterStop('tab-1', [], held);
        } else if (action === 'error') service.draftHeld('tab-1');
        else {
          patchTab('tab-1', {
            claudeSessionId: S2 as TabState['claudeSessionId'],
          });
          await flush();
        }
        expect(restore.pendingFor('tab-1')).toBe('/session-handoff');
        expect(restore.pendingAttachmentsFor('tab-1')?.files).toEqual([
          expect.objectContaining({ path: 'ptah-upload:file-upload' }),
        ]);
        expect(restore.pendingAttachmentsFor('tab-1')?.images).toEqual([
          expect.objectContaining({ uploadId: 'image-upload' }),
        ]);
      },
    );

    it.each([true, false])(
      'drops handoff uploads when one retry is uncertain (first proved: %s)',
      async (firstProved) => {
        rpcCall.mockResolvedValue(quiet);
        for (const proved of [firstProved, !firstProved]) {
          send.mockResolvedValueOnce({
            success: false,
            errorCode: 'HANDOFF_WORK_RUNNING',
            ...(proved ? { attachmentsNeverAdmitted: true } : {}),
          });
        }
        const ref = service.enqueue('tab-1', '/session-handoff', {
          files: ['ptah-upload:file-upload', '/repo/local.ts'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!ref) throw new Error('Expected queued handoff');
        await jest.advanceTimersByTimeAsync(0);
        await jest.advanceTimersByTimeAsync(2_000);
        expect(send).toHaveBeenCalledTimes(2);
        expect(store.get(ref.clientMessageId)?.phase).toBe('held');
        await service.withdraw(ref, { restore: true });
        expect(restore.pendingAttachmentsFor('tab-1')?.files).toEqual([
          expect.objectContaining({ path: '/repo/local.ts' }),
        ]);
        expect(restore.pendingAttachmentsFor('tab-1')?.images ?? []).toEqual(
          [],
        );
      },
    );

    it('holds a handoff refused after a quiet check and retries it once', async () => {
      rpcCall.mockResolvedValue(quiet);
      send.mockResolvedValueOnce({
        success: false,
        errorCode: 'HANDOFF_WORK_RUNNING',
      });
      service.enqueue('tab-1', '/session-handoff');
      await jest.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(send).toHaveBeenCalledTimes(2);
      expect(service.budgetAdvisoryWait(S1)).toBeNull();
    });

    it('leaves an unsent manual marker across renderer destruction', () => {
      enqueue(jest.fn());
      TestBed.resetTestingModule();
      expect(takePendingManualWrapUpNotice(S1)).toBe(true);
      expect(takePendingManualWrapUpNotice(S1)).toBe(false);
    });
  });

  it.each([
    { origin: 'generated' },
    { authoredText: 'add tests' },
    { authoredText: '' },
  ] as const)(
    'retains prompt provenance on queue submission (%j)',
    (options) => {
      service.enqueue('tab-1', 'Resume Codex: add tests', options);
      expect(submit).toHaveBeenCalledWith(expect.objectContaining({ options }));
    },
  );

  describe('regression: hidden busy tab', () => {
    it('hands the follow-up to the backend at once, and the delivered push lands without a reveal', async () => {
      tiers.set('tab-1', 'hidden');
      const ref = service.enqueue('tab-1', 'and then add tests', {
        files: ['a.ts'],
      });

      expect(submit).toHaveBeenCalledTimes(1);
      const [input] = submit.mock.calls[0];
      expect(input).toEqual({
        content: 'and then add tests',
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref?.clientMessageId,
        options: { files: ['a.ts'] },
      });
      expect(input.clientMessageId).toMatch(UUID_V4);

      await flush();
      expect(store.get(ref!.clientMessageId)?.phase).toBe('queued');

      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref!.clientMessageId,
        state: 'delivered',
      });

      expect(store.isPending(ref!.clientMessageId)).toBe(false);
      expect(tab().messages.map((m) => m.id)).toEqual([ref!.clientMessageId]);
      expect(tab().messages[0].rawContent).toBe('and then add tests');
      expect(recordBoundary).toHaveBeenCalledWith('tab-1', tab().messages[0]);
    });

    it('ignores a malformed push and one for another tab', async () => {
      const ref = service.enqueue('tab-1', 'hello')!;
      await flush();
      service.handleStateEvent({ state: 'delivered' });
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-2',
        clientMessageId: ref.clientMessageId,
        state: 'delivered',
      });
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
    });
  });

  describe('captured target', () => {
    it('never appends the delivered bubble after the tab moved to another session', async () => {
      const ref = service.enqueue('tab-1', 'for session one')!;
      await flush();
      patchTab('tab-1', { claudeSessionId: S2 as TabState['claudeSessionId'] });

      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'delivered',
      });

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(tab().messages).toEqual([]);
    });

    it('drafts a held item instead of sending it into a new session of the tab', async () => {
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', S1, 'owner');
      service.enqueue('tab-1', 'held by the lock');
      expect(submit).not.toHaveBeenCalled();

      patchTab('tab-1', { claudeSessionId: S2 as TabState['claudeSessionId'] });
      lock.release('owner');
      await flush();

      expect(submit).not.toHaveBeenCalled();
      expect(restore.pendingFor('tab-1')).toBe('held by the lock');
      expect(store.entries()).toEqual([]);
    });

    it('a tab close forgets its items; a later push for them changes nothing', async () => {
      const ref = service.enqueue('tab-1', 'bye')!;
      await flush();
      closedListeners.forEach((l) =>
        l({ tabId: 'tab-1', sessionId: S1, kind: 'close' }),
      );
      tabs.set([]);

      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'failed',
      });

      expect(store.entries()).toEqual([]);
      expect(showError).not.toHaveBeenCalled();
    });

    it('a tab reset drafts held items and hides the old session items from the new view', async () => {
      const queued = service.enqueue('tab-1', 'already queued')!;
      await flush();
      service.enqueue('tab-1', '/compact');
      patchTab('tab-1', { claudeSessionId: null, status: 'fresh' });
      closedListeners.forEach((l) =>
        l({ tabId: 'tab-1', sessionId: S1, kind: 'reset' }),
      );

      expect(restore.pendingFor('tab-1')).toBe('/compact');
      expect(store.forView('tab-1', null)).toEqual([]);
      expect(store.isPending(queued.clientMessageId)).toBe(true);
    });

    it('a not-yet-bound tab holds the item and sends it to the first session bound to it', async () => {
      patchTab('tab-1', { claudeSessionId: null });
      service.enqueue('tab-1', 'typed before the id resolved');
      expect(submit).not.toHaveBeenCalled();

      patchTab('tab-1', { claudeSessionId: S1 as TabState['claudeSessionId'] });
      await flush();

      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: S1, tabId: 'tab-1' }),
      );
    });
  });

  describe('failures become drafts', () => {
    it('maps a typed refusal without logging raw details', async () => {
      submit.mockResolvedValueOnce({
        success: true,
        data: {
          success: false,
          errorCode: 'SESSION_CHANGED',
          error: 'private backend detail',
        },
      });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining('(the session changed)'),
        'tab-1',
      );
      expect(logWarn).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          errorCode: 'SESSION_CHANGED',
          tabId: 'tab-1',
          sessionId: S1,
          clientMessageId: ref.clientMessageId,
        }),
      );
      // The host log keeps only the console text: the fields must be in it.
      expect(logWarn).toHaveBeenCalledWith(
        expect.any(String),
        `queued chat:continue refused errorCode=SESSION_CHANGED tabId=tab-1 sessionId=${S1}`,
        expect.anything(),
      );
      expect(JSON.stringify(logWarn.mock.calls)).not.toContain(
        'private backend detail',
      );
      expect(restore.pendingFor('tab-1')).toBe('next');
    });

    it('names the unavailable session folder when returning a queued message', async () => {
      submit.mockResolvedValueOnce({
        success: false,
        errorCode: 'SESSION_FOLDER_UNAVAILABLE',
      });
      service.enqueue('tab-1', 'next');
      await flush();
      expect(restore.pendingFor('tab-1')).toBe('next');
      expect(showError).toHaveBeenCalledWith(
        "A queued message was not sent (the session's folder is not available). It is back in the composer.",
        'tab-1',
      );
    });

    it('uses a generic reason for an unknown code without displaying raw text', async () => {
      submit.mockResolvedValueOnce({
        success: false,
        errorCode: 'ALIEN_CODE',
        error: 'secret detail',
      });
      service.enqueue('tab-1', 'next');
      await flush();
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining('(the request could not be completed)'),
        'tab-1',
      );
      expect(showError.mock.calls[0][0]).not.toContain('secret detail');
      expect(JSON.stringify(logWarn.mock.calls)).not.toContain('secret detail');
    });

    it('omits transport and receipt exception text from exportable logs', async () => {
      submit.mockRejectedValueOnce(new Error('token=private-transport-secret'));
      rpcCall.mockRejectedValueOnce(new Error('token=private-receipt-secret'));
      service.enqueue('tab-1', 'next');
      await flush();
      expect(JSON.stringify(logWarn.mock.calls)).not.toContain(
        'private-transport-secret',
      );
      expect(JSON.stringify(logWarn.mock.calls)).not.toContain(
        'private-receipt-secret',
      );
      expect(JSON.stringify(showError.mock.calls)).not.toContain(
        'private-transport-secret',
      );
    });

    it('keeps a timed-out item when the backend has already queued it', async () => {
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { items: [], receipt: 'queued' },
      });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
      expect(restore.pendingFor('tab-1')).toBeNull();
    });

    it('settles a timed-out native resume from its durable delivered receipt', async () => {
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { items: [], receipt: 'delivered' },
      });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      expect(store.get(ref.clientMessageId)).toBeNull();
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(
        tab().messages.some((message) => message.id === ref.clientMessageId),
      ).toBe(true);
      expect(showError).not.toHaveBeenCalled();
    });

    it('settles a pending admission as sent when atomic abandon returns accepted', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: params.abandonPending ? 'delivered' : 'pending',
            },
          }),
      );
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      expect(restore.pendingFor('tab-1')).toBeNull();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(1);
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({ abandonPending: true }),
      );
      jest.useRealTimers();
    });

    it('restores once when atomic abandon rejects a pending admission', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: params.abandonPending ? 'rejected' : 'pending',
            },
          }),
      );
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(store.get(ref.clientMessageId)).toBeNull();
      expect(restore.pendingFor('tab-1')).toBe('next');
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(0);
      expect(showError).toHaveBeenCalledTimes(1);
      jest.useRealTimers();
    });

    it('allocates a new client id after authoritative rejection', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: params.abandonPending ? 'rejected' : 'pending',
            },
          }),
      );
      const first = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      const retry = service.enqueue('tab-1', 'next')!;
      expect(retry.clientMessageId).not.toBe(first.clientMessageId);
      jest.useRealTimers();
    });
    it('keeps a committed native resume pending until a later accepted receipt', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      let terminal = false;
      rpcCall.mockImplementation(() =>
        Promise.resolve({
          success: true,
          data: {
            items: [],
            receipt: terminal ? 'delivered' : 'pending',
            receiptCommitted: !terminal,
          },
        }),
      );
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      expect(restore.pendingFor('tab-1')).toBeNull();
      terminal = true;
      jest.advanceTimersByTime(30000);
      await flush();
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(1);
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });
    it('settles a committed admission as unconfirmed only after three missing receipts', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      let abandonCalls = 0;
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt:
                params.abandonPending && ++abandonCalls > 1
                  ? undefined
                  : 'pending',
              receiptCommitted: true,
            },
          }),
      );
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      const delays = [2000, 4000, 8000, 16000];
      for (
        let step = 0;
        step < 30 && store.get(ref.clientMessageId)?.phase === 'submitting';
        step++
      ) {
        if (abandonCalls === 3) {
          expect(restore.pendingFor('tab-1')).toBeNull();
          expect(showError).not.toHaveBeenCalled();
        }
        jest.advanceTimersByTime(delays[step] ?? 30000);
        await flush();
      }
      // One committed pending reply, then three consecutive missing receipts.
      expect(abandonCalls).toBe(4);
      expect(restore.pendingFor('tab-1')).not.toBeNull();
      expect(showError).toHaveBeenCalledWith(
        'Could not confirm whether the queued message was sent. It is back in the composer.',
        'tab-1',
      );
      jest.useRealTimers();
    });
    it('keeps a committed admission after ten minutes and accepts a late delivery', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { items: [], receipt: 'pending', receiptCommitted: true },
      });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      for (let elapsed = 0; elapsed < 10 * 60 * 1000; elapsed += 30000) {
        jest.advanceTimersByTime(30000);
        await flush();
      }
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showInfo).toHaveBeenCalledWith(
        'Still confirming whether the queued message was sent.',
        'tab-1',
      );
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'delivered',
      });
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(1);
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });
    it('delivers once after a missing committed receipt without restoring text', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      let abandonCalls = 0;
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: !params.abandonPending
                ? 'pending'
                : ['pending', undefined, 'delivered'][abandonCalls++],
              receiptCommitted: true,
            },
          }),
      );
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000, 30000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(1);
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();
      jest.useRealTimers();
    });
    it('keeps a failed receipt lookup pending', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockRejectedValue(new Error('receipt offline'));
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });
    it('reuses the client id after both atomic abandon attempts fail', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockRejectedValue(new Error('receipt offline'));
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      for (const delay of [2000, 4000, 8000, 16000, 30000]) {
        jest.advanceTimersByTime(delay);
        await flush();
      }
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.advanceTimersByTime(30000);
      await flush();
      expect(store.get(ref.clientMessageId)).toBeNull();
      expect(restore.pendingFor('tab-1')).toBe('next');
      const retry = service.enqueue('tab-1', 'next')!;
      expect(retry.clientMessageId).toBe(ref.clientMessageId);
      expect(logWarn).toHaveBeenCalledWith(
        expect.anything(),
        'queued receipt could not be confirmed',
        expect.anything(),
      );
      jest.useRealTimers();
    });
    it('settles pending then rejected with the typed safe reason', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall
        .mockResolvedValueOnce({
          success: true,
          data: { items: [], receipt: 'pending' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: { items: [], receipt: 'pending' },
        })
        .mockResolvedValueOnce({
          success: true,
          data: {
            items: [],
            receipt: 'rejected',
            receiptErrorCode: 'SESSION_CHANGED',
          },
        });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      jest.advanceTimersByTime(4000);
      await flush();
      expect(restore.pendingFor('tab-1')).toBe('next');
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining('(the session changed)'),
        'tab-1',
      );
      jest.useRealTimers();
    });
    it('tab close cancels receipt timer', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { items: [], receipt: 'pending' },
      });
      service.enqueue('tab-1', 'next');
      await flush();
      closedListeners.forEach((listener) =>
        listener({ tabId: 'tab-1', sessionId: S1, kind: 'close' }),
      );
      jest.advanceTimersByTime(60000);
      await flush();
      expect(rpcCall).toHaveBeenCalledTimes(1);
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });
    it('a delivered push during an in-flight recheck settles once', async () => {
      jest.useFakeTimers();
      const lookup = deferred<{
        success: boolean;
        data: { items: []; receipt: 'rejected' };
      }>();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall
        .mockResolvedValueOnce({
          success: true,
          data: { items: [], receipt: 'pending' },
        })
        .mockReturnValueOnce(lookup.promise);
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'delivered',
      });
      lookup.resolve({
        success: true,
        data: { items: [], receipt: 'rejected' },
      });
      await flush();
      expect(
        tab().messages.filter((message) => message.id === ref.clientMessageId),
      ).toHaveLength(1);
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();
      jest.useRealTimers();
    });
    it('keeps an admission pending when the backend says the original request is still running', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValue({
        success: true,
        data: { items: [], receipt: 'pending' },
      });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });
    it('accepts delayed original admission after timeout and negative lookup', async () => {
      jest.useFakeTimers();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValueOnce({ success: true, data: { items: [] } });
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'queued',
      });
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();
      jest.useRealTimers();
    });
    it('honors a queued push during receipt reconciliation', async () => {
      jest.useFakeTimers();
      const lookup = deferred<{ success: boolean; data: { items: [] } }>();
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockReturnValueOnce(lookup.promise);
      const ref = service.enqueue('tab-1', 'next')!;
      await flush();
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'queued',
      });
      lookup.resolve({ success: true, data: { items: [] } });
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();
      jest.useRealTimers();
    });
    it('a failed push puts the text back in the composer with a notice', async () => {
      const ref = service.enqueue('tab-1', 'please keep me')!;
      await flush();
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'failed',
        reason: 'private password and backend trace',
        errorCode: 'SESSION_ENDED',
      });

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(restore.pendingFor('tab-1')).toBe('please keep me');
      expect(showError).toHaveBeenCalledWith(
        'A queued message was not sent (the session ended). It is back in the composer.',
        'tab-1',
      );
      expect(showError.mock.calls[0][0]).not.toContain('private password');
      expect(JSON.stringify(logWarn.mock.calls)).not.toContain(
        'private password',
      );
    });

    it('a provider-mismatch push failure names the real cause, not a generic one', async () => {
      const ref = service.enqueue('tab-1', 'please keep me')!;
      await flush();
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'failed',
        reason: 'provider mismatch',
        errorCode: 'PROVIDER_MISMATCH',
      });

      expect(showError).toHaveBeenCalledWith(
        "A queued message was not sent (the session's provider changed). It is back in the composer.",
        'tab-1',
      );
    });

    it('a definite rejected chat:continue drafts the text', async () => {
      submit.mockResolvedValueOnce({ success: false, error: 'boom' });
      service.enqueue('tab-1', 'first');
      await flush();
      expect(restore.pendingFor('tab-1')).toBe('first');
      expect(store.entries()).toEqual([]);
    });
    it('a transport failure remains pending without a receipt', async () => {
      jest.useFakeTimers();
      submit.mockRejectedValueOnce(new Error('transport'));
      rpcCall.mockRejectedValue(new Error('receipt offline'));
      const ref = service.enqueue('tab-1', 'second')!;
      await flush();
      jest.advanceTimersByTime(2000);
      await flush();
      expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
      expect(restore.pendingFor('tab-1')).toBeNull();
      jest.useRealTimers();
    });

    it('an admitted reply (idle session) is delivered at once', async () => {
      submit.mockResolvedValueOnce({
        success: true,
        data: { success: true, queueState: 'admitted', enqueued: true },
      });
      patchTab('tab-1', { status: 'loaded' });
      const ref = service.enqueue('tab-1', 'go')!;
      await flush();

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(tab().messages.map((m) => m.id)).toEqual([ref.clientMessageId]);
      expect(recordBoundary).toHaveBeenCalledTimes(1);
      expect(tab().status).toBe('streaming');
    });

    const answeredRetryReply = (): void => {
      // The bot router's reply: `continueResult` plus `settled`.
      submit.mockResolvedValueOnce({
        success: true,
        data: { success: true, sessionId: S1, settled: true },
      });
    };
    const shownMessages = (): ExecutionChatMessage[] =>
      [
        { id: 'first-try', role: 'user', rawContent: 'retry', timestamp: 1 },
        { id: 'reply', role: 'assistant', timestamp: 2 },
      ] as ExecutionChatMessage[];

    it('an answered bot retry whose bubble is shown adds nothing', async () => {
      answeredRetryReply();
      patchTab('tab-1', { status: 'loaded', messages: shownMessages() });
      const ref = service.enqueue('tab-1', 'retry');
      if (!ref) throw new Error('expected the message to be queued');
      await flush();

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(store.entries()).toEqual([]);
      expect(tab().messages.map((m) => m.id)).toEqual(['first-try', 'reply']);
      expect(recordBoundary).not.toHaveBeenCalled();
      expect(tab().status).toBe('loaded');
    });

    it('an answered bot retry with no bubble appends one without a boundary', async () => {
      answeredRetryReply();
      patchTab('tab-1', { status: 'loaded' });
      const ref = service.enqueue('tab-1', 'retry');
      if (!ref) throw new Error('expected the message to be queued');
      await flush();

      expect(store.entries()).toEqual([]);
      expect(tab().messages.map((m) => m.id)).toEqual([ref.clientMessageId]);
      expect(recordBoundary).not.toHaveBeenCalled();
      expect(tab().status).toBe('loaded');
    });

    // A resumed idle thread records `delivered` without a state push, so the
    // entry is still pending when this reply arrives.
    it('an admitted turn that already ended (settled) keeps its bubble', async () => {
      submit.mockResolvedValueOnce({
        success: true,
        data: {
          success: true,
          sessionId: S1,
          settled: true,
          queueState: 'admitted',
        },
      });
      patchTab('tab-1', { status: 'loaded' });
      const ref = service.enqueue('tab-1', 'fast');
      if (!ref) throw new Error('expected the message to be queued');
      await flush();

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(tab().messages.map((m) => m.id)).toEqual([ref.clientMessageId]);
      expect(recordBoundary).toHaveBeenCalledTimes(1);
      expect(recordBoundary).toHaveBeenCalledWith('tab-1', tab().messages[0]);
      expect(tab().status).toBe('loaded');
    });
  });

  describe('Stop', () => {
    it('keeps a withdrawal push recoverable while Stop awaits its reply', async () => {
      const item = service.enqueue('tab-1', 'recover me')!;
      await flush();
      service.beginStop(S1);
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: item.clientMessageId,
        state: 'withdrawn',
      });
      expect(service.endStop(S1)).toEqual([
        {
          clientMessageId: item.clientMessageId,
          content: 'recover me',
          tabId: 'tab-1',
        },
      ]);
      expect(store.get(item.clientMessageId)).toBeNull();
    });
    it('restores a withdrawn item to its originating tab', async () => {
      tabs.set([makeTab(), makeTab({ id: 'tab-2' as TabState['id'] })]);
      service.restoreAfterStop(
        'tab-2',
        [{ clientMessageId: 'a', content: 'first tab', tabId: 'tab-1' }],
        [],
      );
      expect(restore.pendingFor('tab-1')).toBe('first tab');
      expect(restore.pendingFor('tab-2')).toBeFalsy();
    });
    it('restores backend-withdrawn texts first, then held ones, in FIFO order', async () => {
      const a = service.enqueue('tab-1', 'one')!;
      await flush();
      service.enqueue('tab-1', '/review');
      service.enqueue('tab-1', 'three');

      const held = service.takeHeldForStop('tab-1', S1);
      expect(held).toEqual(['/review', 'three']);
      service.restoreAfterStop(
        'tab-1',
        [
          {
            clientMessageId: a.clientMessageId,
            content: 'one',
            tabId: 'tab-1',
          },
        ],
        held,
      );

      expect(restore.pendingFor('tab-1')).toBe('one\n/review\nthree');
      expect(store.entries()).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('returns a follow-up to the composer while the tab moves to a new chat', async () => {
    submit.mockResolvedValue({ success: false, error: CARRY_OVER_BUSY_TEXT });
    service.enqueue('tab-1', 'later');
    await flush();
    expect(restore.pendingFor('tab-1')).toBe('later');
    expect(showError).toHaveBeenCalledWith(
      expect.stringContaining('a new chat is starting in this tab'),
      'tab-1',
    );
  });

  describe('held slash commands', () => {
    it('says why a command was refused before it was sent', async () => {
      send.mockResolvedValue({
        success: false,
        error: 'Agents still run.',
        keepDraft: true,
      });
      service.enqueue('tab-1', '/compact');
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(restore.pendingFor('tab-1')).toBe('/compact');
      expect(showError).toHaveBeenCalledWith(
        'Agents still run. The command is back in the composer.',
        'tab-1',
      );
    });

    it('returns a command to the composer while the tab moves to a new chat', async () => {
      send.mockResolvedValue({
        success: false,
        error: CARRY_OVER_BUSY_TEXT,
        keepDraft: true,
      });
      service.enqueue('tab-1', '/compact');
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      expect(restore.pendingFor('tab-1')).toBe('/compact');
    });

    it('returns a command whose failure a banner already shows', async () => {
      send.mockResolvedValue({
        success: false,
        errorAlreadyShown: true,
        keepDraft: true,
      });
      service.enqueue('tab-1', '/compact');
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(restore.pendingFor('tab-1')).toBe('/compact');
      expect(showError).toHaveBeenCalledWith(
        'A queued command was not sent. The command is back in the composer.',
        'tab-1',
      );
    });

    it('restores a held command when the session folder becomes unavailable', async () => {
      send.mockResolvedValueOnce({
        success: false,
        errorCode: 'SESSION_FOLDER_UNAVAILABLE',
        errorAlreadyShown: true,
      });
      const ref = service.enqueue('tab-1', '/compact keep tests');
      if (!ref) throw new Error('Expected a held command');
      await flush();
      expect(send).not.toHaveBeenCalled();
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      expect(store.get(ref.clientMessageId)).toBeNull();
      expect(restore.pendingFor('tab-1')).toBe('/compact keep tests');
    });

    it('waits for the text ahead and the turn, then sends the command, then what followed it', async () => {
      const a = service.enqueue('tab-1', 'text first')!;
      await flush();
      service.enqueue('tab-1', '/compact');
      service.enqueue('tab-1', 'after the command');
      await flush();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();

      // The text ahead is delivered: its turn runs, the command still waits.
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: a.clientMessageId,
        state: 'delivered',
      });
      await flush();
      expect(send).not.toHaveBeenCalled();

      const sent = deferred<{ success: boolean }>();
      send.mockReturnValueOnce(sent.promise);
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(send).toHaveBeenCalledWith('/compact', { tabId: 'tab-1' });
      expect(submit).toHaveBeenCalledTimes(1);

      patchTab('tab-1', { status: 'streaming' });
      sent.resolve({ success: true });
      await flush();
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit.mock.calls[1][0].content).toBe('after the command');
    });

    it.each([
      ['tighten', true, 'withdrawn'],
      ['handoff', true, 'delivered'],
      ['limit', false, 'withdrawn'],
      ['limit', true, 'delivered'],
    ] as const)(
      'uses the confirmed %s stage and auto setting %s at advisory flush',
      async (stage, autoHandoff, outcome) => {
        jest.useFakeTimers();
        try {
          const settled = jest.fn();
          submit.mockResolvedValueOnce({
            success: true,
            data: { success: true, queueState: 'admitted' },
          });
          service.enqueueBudgetAdvisory({
            tabId: 'tab-1',
            sessionId: S1,
            content: 'The session budget is advisory.',
            automatic: true,
            isBlocked: () => false,
            onSettled: settled,
          });
          patchTab('tab-1', {
            status: 'loaded',
            sessionBudget: {
              sessionId: S1,
              stage,
              autoHandoff,
            } as TabState['sessionBudget'],
          });
          await jest.advanceTimersByTimeAsync(0);
          expect(submit).toHaveBeenCalledTimes(outcome === 'delivered' ? 1 : 0);
          expect(sendBudgetAdvisory).not.toHaveBeenCalled();
          expect(settled.mock.calls).toEqual([[outcome]]);
          expect(store.forTab('tab-1')).toHaveLength(0);
          expect(send).not.toHaveBeenCalled();
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('fires for a HIDDEN tab from the status-only terminal copy', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { state: 'quiet' } });
      tiers.set('tab-1', 'hidden');
      const tree = createEmptyStreamingState();
      tree.currentMessageId = 'assistant-1';
      patchTab('tab-1', { streamingState: tree });
      streamingTabIds.set(new Set(['tab-1']));
      service.enqueue('tab-1', '/session-handoff');
      await flush();
      expect(send).not.toHaveBeenCalled();

      // `applyHiddenTurnStateStatus` writes the status only; the tree and the
      // spinner set stay as they were.
      patchTab('tab-1', { status: 'loaded' });
      await flush();

      expect(send).toHaveBeenCalledWith('/session-handoff', { tabId: 'tab-1' });
    });

    it('does not fire for a SHOWN tab while its tree is still unsettled', async () => {
      const tree = createEmptyStreamingState();
      tree.currentMessageId = 'assistant-1';
      patchTab('tab-1', { streamingState: tree });
      service.enqueue('tab-1', '/compact');
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(send).not.toHaveBeenCalled();

      patchTab('tab-1', { streamingState: null });
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('Withdraw and Send now', () => {
    it('shows a native-consumed prompt once when the stream beats the queue receipt', async () => {
      patchTab('tab-1', { providerId: 'openai-codex' });
      const ref = service.enqueue('tab-1', 'steer me')!;
      await flush();

      service.handleConsumedPrompt(
        'another-session',
        ref.clientMessageId,
        'steered',
        400,
      );
      expect(store.isPending(ref.clientMessageId)).toBe(true);
      service.handleConsumedPrompt(S1, ref.clientMessageId, 'steered', 500);
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
        state: 'steered',
      });

      expect(store.isPending(ref.clientMessageId)).toBe(false);
      expect(tab().messages.map((message) => message.id)).toEqual([
        ref.clientMessageId,
      ]);
      expect(tab().messages[0].timestamp).toBe(500);
      expect(recordBoundary).not.toHaveBeenCalled();
    });

    it('withdraws a queued item through the backend and restores its text', async () => {
      const ref = service.enqueue('tab-1', 'never mind')!;
      await flush();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { withdrawn: true },
      });

      await expect(service.withdraw(ref, { restore: true })).resolves.toBe(
        true,
      );

      expect(rpcCall).toHaveBeenCalledWith('chat:queued-withdraw', {
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ref.clientMessageId,
      });
      expect(restore.pendingFor('tab-1')).toBe('never mind');
    });

    it('keeps an item a turn already claimed', async () => {
      const ref = service.enqueue('tab-1', 'too late')!;
      await flush();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { withdrawn: false },
      });

      await expect(service.withdraw(ref, { restore: true })).resolves.toBe(
        false,
      );
      expect(store.isPending(ref.clientMessageId)).toBe(true);
    });

    it('offers Send now for any session: interrupt for Claude SDK, steer for Codex', () => {
      patchTab('tab-1', { claudeSessionId: undefined });
      expect(service.canSendNow('tab-1')).toBe(false);
      patchTab('tab-1', {
        claudeSessionId: S1 as TabState['claudeSessionId'],
        providerId: undefined,
      });
      // The real active provider id for Claude is `anthropic` (live-run regression).
      activeProviderId.set('anthropic');
      expect(service.canSendNow('tab-1')).toBe(true);
      expect(service.isClaudeSession('tab-1')).toBe(true);
      patchTab('tab-1', { providerId: 'openai-codex' });
      expect(service.canSendNow('tab-1')).toBe(true);
      expect(service.isClaudeSession('tab-1')).toBe(false);
      patchTab('tab-1', { providerId: undefined });
      activeProviderId.set('openai-codex');
      expect(service.isClaudeSession('tab-1')).toBe(false);
      // A provider session (Antigravity) is a native runtime: it steers too.
      patchTab('tab-1', { providerId: 'antigravity-cli' });
      expect(service.canSendNow('tab-1')).toBe(true);
      expect(service.isClaudeSession('tab-1')).toBe(false);
    });

    it('waits for the Claude delivered event after interrupt and reports failure', async () => {
      patchTab('tab-1', { providerId: 'claude-cli' });
      const ref = service.enqueue('tab-1', 'send after interrupt')!;
      await flush();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { ok: true, mode: 'interrupt' },
      });
      await service.sendNow(ref);
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { ok: false, code: 'INTERRUPT_FAILED' },
      });
      await service.sendNow(ref);
      expect(store.get(ref.clientMessageId)?.note).toBeDefined();
    });

    it('keeps a follow-up queued while the tab moves to a new chat', async () => {
      patchTab('tab-1', { providerId: 'antigravity-cli' });
      const ref = service.enqueue('tab-1', 'steer me')!;
      await flush();
      rpcCall.mockClear();
      const isMovingToNewChat = jest.fn(() => true);
      Object.assign(TestBed.inject(MessageSenderService), {
        isMovingToNewChat,
      });

      await service.sendNow(ref);

      expect(isMovingToNewChat).toHaveBeenCalledWith('tab-1');
      expect(rpcCall).not.toHaveBeenCalled();
      expect(store.get(ref.clientMessageId)).toEqual(
        expect.objectContaining({
          phase: 'queued',
          note: 'Could not send it now. It stays queued.',
        }),
      );
    });

    it('keeps the text and images queued with size guidance after an oversized steer', async () => {
      patchTab('tab-1', { providerId: 'openai-codex' });
      const images = [{ data: 'AA==', mediaType: 'image/png' as const }];
      const ref = service.enqueue('tab-1', 'inspect this', { images });
      if (!ref) throw new Error('Expected a queued follow-up');
      await flush();
      rpcCall.mockClear();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { ok: false, code: 'TURN_TOO_LARGE' },
      });

      await service.sendNow(ref);

      expect(rpcCall).toHaveBeenCalledTimes(1);
      expect(store.get(ref.clientMessageId)).toMatchObject({
        phase: 'queued',
        content: 'inspect this',
        options: { images },
        note: 'Too large to send now. It stays queued. Shorten the message or use smaller images.',
      });
      expect(tab().messages).toHaveLength(0);
    });

    it('steers into the running turn, or keeps it queued with a note on TURN_CHANGED', async () => {
      patchTab('tab-1', { providerId: 'openai-codex' });
      const a = service.enqueue('tab-1', 'steer me')!;
      const b = service.enqueue('tab-1', 'turn moved')!;
      await flush();

      rpcCall.mockResolvedValueOnce({ success: true, data: { ok: true } });
      await service.sendNow(a);
      expect(rpcCall).toHaveBeenCalledWith('chat:queued-steer', {
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: a.clientMessageId,
      });
      expect(store.isPending(a.clientMessageId)).toBe(false);
      expect(tab().messages.map((m) => m.id)).toEqual([a.clientMessageId]);

      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { ok: false, code: 'TURN_CHANGED' },
      });
      await service.sendNow(b);
      expect(store.get(b.clientMessageId)).toEqual(
        expect.objectContaining({
          phase: 'queued',
          note: 'The turn changed. It stays queued for the next turn.',
        }),
      );
    });
  });

  it('reconcile adds backend items this renderer did not know', async () => {
    rpcCall.mockResolvedValueOnce({
      success: true,
      data: { items: [{ clientMessageId: 'x-1', content: 'from before' }] },
    });
    await service.reconcile('tab-1', S1);
    expect(rpcCall).toHaveBeenCalledWith('chat:queued-list', {
      sessionId: S1,
      tabId: 'tab-1',
    });
    expect(store.forView('tab-1', S1).map((e) => e.content)).toEqual([
      'from before',
    ]);
  });

  describe('attachments, Command Center options, and background slash commands', () => {
    it('preserves commandCenterStatusContext and workspacePath on submit and sendCommand', async () => {
      submit.mockResolvedValueOnce({
        success: true,
        data: { success: true, queueState: 'admitted', enqueued: true },
      });
      service.enqueue('tab-1', 'Status update', {
        workspacePath: '/repo',
        commandCenterStatusContext: 'active lanes: 2',
      } as Parameters<typeof service.enqueue>[2]);
      await flush();
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'Status update',
          options: expect.objectContaining({
            workspacePath: '/repo',
            commandCenterStatusContext: 'active lanes: 2',
          }),
        }),
      );

      service.enqueue('tab-1', '/review', {
        workspacePath: '/repo',
        commandCenterStatusContext: 'active lanes: 2',
      } as Parameters<typeof service.enqueue>[2]);
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(send).toHaveBeenCalledWith('/review', {
        tabId: 'tab-1',
        workspacePath: '/repo',
        commandCenterStatusContext: 'active lanes: 2',
      });
    });

    it('restores attachments alongside text on draftHeld (e.g. chat:error before bind)', () => {
      patchTab('tab-1', { claudeSessionId: undefined });
      const uploadedImage = {
        data: '',
        mediaType: 'image/jpeg',
        uploadId: 'up-1',
      } as unknown as InlineImageAttachment;
      service.enqueue('tab-1', 'check files', {
        files: ['/repo/a.ts'],
        images: [{ data: 'abc', mediaType: 'image/png' }, uploadedImage],
      });

      service.draftHeld('tab-1');

      expect(restore.pendingFor('tab-1')).toBe('check files');
      const attachments = restore.pendingAttachmentsFor('tab-1');
      expect(attachments?.files.map((f) => f.path)).toEqual(['/repo/a.ts']);
      expect(attachments?.images).toEqual([
        expect.objectContaining({ data: 'abc', mediaType: 'image/png' }),
        expect.objectContaining({ uploadId: 'up-1', mediaType: 'image/jpeg' }),
      ]);
    });

    it.each(['failure', 'stop', 'error'] as const)(
      'keeps upload references after explicit non-admission during %s restoration',
      async (restoration) => {
        const reply = deferred<unknown>();
        submit.mockReturnValueOnce(reply.promise);
        const ref = service.enqueue('tab-1', 'never admitted', {
          files: ['ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!ref) throw new Error('Expected queued follow-up');
        expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
        if (restoration !== 'failure') {
          service.draftHeld('tab-1', {
            cancelled: restoration === 'stop',
            error: restoration === 'error' ? 'Session changed' : undefined,
          });
        }
        reply.resolve({
          success: true,
          data: {
            success: false,
            errorCode: 'SESSION_CHANGED',
            attachmentsNeverAdmitted: true,
          },
        });
        await flush();
        expect(store.get(ref.clientMessageId)).toBeNull();
        expect(restore.pendingFor('tab-1')).toBe('never admitted');
        expect(restore.pendingAttachmentsFor('tab-1')?.files).toEqual([
          expect.objectContaining({
            path: 'ptah-upload:file-upload',
            name: 'Attached file',
          }),
        ]);
        expect(restore.pendingAttachmentsFor('tab-1')?.images).toEqual([
          expect.objectContaining({ uploadId: 'image-upload' }),
        ]);
        expect(showInfo).not.toHaveBeenCalled();
      },
    );

    it.each(['held', 'later non-admission'] as const)(
      'drops upload references after an unproven busy refusal and %s',
      async (restoration) => {
        jest.useFakeTimers();
        submit.mockResolvedValueOnce({
          success: true,
          data: {
            success: false,
            errorCode: 'CODEX_BUSY',
          },
        });
        const ref = service.enqueue('tab-1', 'busy retry', {
          files: ['ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!ref) throw new Error('Expected queued follow-up');
        await flush();
        expect(store.get(ref.clientMessageId)?.phase).toBe('held');
        if (restoration === 'held') {
          service.draftHeld('tab-1');
        } else {
          submit.mockResolvedValueOnce({
            success: true,
            data: {
              success: false,
              errorCode: 'SESSION_CHANGED',
              attachmentsNeverAdmitted: true,
            },
          });
          patchTab('tab-1', { status: 'loaded' });
          jest.advanceTimersByTime(250);
          await flush();
          expect(submit).toHaveBeenCalledTimes(2);
        }
        expect(store.get(ref.clientMessageId)).toBeNull();
        expect(restore.pendingFor('tab-1')).toBe('busy retry');
        expect(restore.pendingAttachmentsFor('tab-1')).toBeNull();
        jest.useRealTimers();
      },
    );

    it.each(['stop', 'withdraw', 'failed'] as const)(
      'restores sendable text without released remote upload chips after %s',
      async (action) => {
        const uploadedImage = {
          uploadId: 'image-upload',
        } as unknown as InlineImageAttachment;
        const ref = service.enqueue('tab-1', 'check attachments', {
          files: ['ptah-upload:file-upload'],
          images: [uploadedImage],
        });
        if (!ref) throw new Error('Expected queued ref');
        await flush();
        expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
        if (action === 'stop') {
          const held = service.takeHeldForStop('tab-1', S1);
          service.beginStop(S1);
          service.handleStateEvent({
            sessionId: S1,
            tabId: 'tab-1',
            clientMessageId: ref.clientMessageId,
            state: 'withdrawn',
          });
          service.restoreAfterStop('tab-1', service.endStop(S1), held);
        } else if (action === 'withdraw') {
          rpcCall.mockResolvedValueOnce({
            success: true,
            data: { withdrawn: true },
          });
          await expect(service.withdraw(ref, { restore: true })).resolves.toBe(
            true,
          );
        } else {
          service.handleStateEvent({
            sessionId: S1,
            tabId: 'tab-1',
            clientMessageId: ref.clientMessageId,
            state: 'failed',
          });
        }
        expect(restore.pendingFor('tab-1')).toBe('check attachments');
        expect(restore.pendingAttachmentsFor('tab-1')).toBeNull();
        expect(showInfo).toHaveBeenCalledTimes(1);
        expect(showInfo).toHaveBeenCalledWith(
          'Draft restored. Attach the files and images again before sending.',
          'tab-1',
        );
        expect(JSON.stringify(showInfo.mock.calls)).not.toContain(
          'ptah-upload:',
        );
        const text = restore.consume('tab-1');
        if (!text) throw new Error('Expected restored text');
        service.enqueue('tab-1', text);
        await flush();
        expect(submit).toHaveBeenLastCalledWith(
          expect.objectContaining({ content: text }),
        );
        expect(submit.mock.calls.at(-1)?.[0].options?.files).toBeUndefined();
        expect(submit.mock.calls.at(-1)?.[0].options?.images).toBeUndefined();
      },
    );

    it.each(['failed push', 'unconfirmed receipt'] as const)(
      'drops uncertain upload refs after %s before the queued receipt',
      async (outcome) => {
        jest.useFakeTimers();
        submit.mockResolvedValueOnce({
          success: false,
          error: 'RPC timeout: chat:continue',
        });
        rpcCall.mockRejectedValue(new Error('receipt offline'));
        const ref = service.enqueue('tab-1', 'check attachments', {
          files: ['ptah-upload:file-upload', '/repo/notes.md'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
            { data: 'abc', mediaType: 'image/png' },
          ],
        })!;
        await flush();
        expect(store.get(ref.clientMessageId)?.phase).toBe('submitting');
        if (outcome === 'failed push') {
          service.handleStateEvent({
            sessionId: S1,
            tabId: 'tab-1',
            clientMessageId: ref.clientMessageId,
            state: 'failed',
          });
        } else {
          for (const delay of [2000, 4000, 8000, 16000, 30000, 30000]) {
            jest.advanceTimersByTime(delay);
            await flush();
          }
        }
        expect(store.get(ref.clientMessageId)).toBeNull();
        expect(restore.pendingFor('tab-1')).toBe('check attachments');
        const attachments = restore.pendingAttachmentsFor('tab-1');
        expect(attachments?.files.map((file) => file.path)).toEqual([
          '/repo/notes.md',
        ]);
        expect(attachments?.images).toEqual([
          expect.objectContaining({ data: 'abc', mediaType: 'image/png' }),
        ]);
        expect(showInfo).toHaveBeenCalledWith(
          'Draft restored. Attach the files and images again before sending.',
          'tab-1',
        );
        jest.useRealTimers();
      },
    );

    it('keeps never-submitted upload refs without using a raw ref as the file label', () => {
      patchTab('tab-1', { claudeSessionId: undefined });
      service.enqueue('tab-1', 'held remote draft', {
        files: ['ptah-upload:file-upload'],
        images: [
          { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
        ],
      });
      service.draftHeld('tab-1');
      const attachments = restore.pendingAttachmentsFor('tab-1');
      expect(attachments?.files).toEqual([
        expect.objectContaining({
          path: 'ptah-upload:file-upload',
          name: 'Attached file',
        }),
      ]);
      expect(attachments?.images).toEqual([
        expect.objectContaining({ uploadId: 'image-upload' }),
      ]);
      expect(showInfo).not.toHaveBeenCalled();
    });

    it('restores attachments alongside text on Stop for both backend-withdrawn and held items', async () => {
      const queuedRef = service.enqueue('tab-1', 'queued msg', {
        files: ['/repo/queued.ts'],
        images: [{ data: 'qimg', mediaType: 'image/png' }],
      });
      if (!queuedRef) throw new Error('Expected queued ref');
      await flush();
      service.enqueue('tab-1', '/review', {
        files: ['/repo/held.ts'],
        images: [{ data: 'himg', mediaType: 'image/jpeg' }],
      });

      const heldTexts = service.takeHeldForStop('tab-1', S1);
      service.beginStop(S1);
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: queuedRef.clientMessageId,
        state: 'withdrawn',
      });
      const pushed = service.endStop(S1);
      service.restoreAfterStop('tab-1', pushed, heldTexts);

      expect(restore.pendingFor('tab-1')).toBe('queued msg\n/review');
      const attachments = restore.pendingAttachmentsFor('tab-1');
      expect(attachments?.files.map((f) => f.path)).toEqual([
        '/repo/queued.ts',
        '/repo/held.ts',
      ]);
      expect(attachments?.images.map((i) => i.data)).toEqual(['qimg', 'himg']);
      expect(attachments?.files.map((file) => file.name)).toEqual([
        'queued.ts',
        'held.ts',
      ]);
      expect(showInfo).not.toHaveBeenCalled();
    });

    it('assigns distinct image ids across same-millisecond restores on Stop so removing one chip keeps the other', async () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      try {
        const queuedRef = service.enqueue('tab-1', 'queued msg', {
          images: [{ data: 'qimg', mediaType: 'image/png' }],
        });
        if (!queuedRef) throw new Error('Expected queued ref');
        await flush();
        service.enqueue('tab-1', '/review', {
          images: [{ data: 'himg', mediaType: 'image/jpeg' }],
        });

        const heldTexts = service.takeHeldForStop('tab-1', S1);
        service.beginStop(S1);
        service.handleStateEvent({
          sessionId: S1,
          tabId: 'tab-1',
          clientMessageId: queuedRef.clientMessageId,
          state: 'withdrawn',
        });
        const pushed = service.endStop(S1);
        service.restoreAfterStop('tab-1', pushed, heldTexts);

        const merged = restore.mergeAttachments('tab-1', [], []);
        expect(merged?.images).toHaveLength(2);
        const [first, second] = merged?.images ?? [];
        expect(first.id).not.toBe(second.id);

        const afterRemovingFirst = (merged?.images ?? []).filter(
          (image) => image.id !== first.id,
        );
        expect(afterRemovingFirst).toEqual([
          expect.objectContaining({ id: second.id, data: 'himg' }),
        ]);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('restores attachments alongside text on card withdraw for held and queued items', async () => {
      patchTab('tab-1', { claudeSessionId: undefined });
      const heldRef = service.enqueue('tab-1', 'held item', {
        files: ['/repo/held-withdraw.ts'],
        images: [{ data: 'hw', mediaType: 'image/png' }],
      });
      if (!heldRef) throw new Error('Expected held ref');
      await expect(service.withdraw(heldRef, { restore: true })).resolves.toBe(
        true,
      );
      expect(restore.consume('tab-1')).toBe('held item');
      expect(
        restore.consumeAttachments('tab-1')?.files.map((f) => f.path),
      ).toEqual(['/repo/held-withdraw.ts']);

      patchTab('tab-1', { claudeSessionId: S1 as TabState['claudeSessionId'] });
      const queuedRef = service.enqueue('tab-1', 'queued item', {
        files: ['/repo/queued-withdraw.ts'],
      });
      if (!queuedRef) throw new Error('Expected queued ref');
      await flush();
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { withdrawn: true },
      });
      await expect(
        service.withdraw(queuedRef, { restore: true }),
      ).resolves.toBe(true);
      expect(restore.pendingFor('tab-1')).toBe('queued item');
      expect(
        restore.pendingAttachmentsFor('tab-1')?.files.map((f) => f.path),
      ).toEqual(['/repo/queued-withdraw.ts']);
    });

    it('restores attachments alongside text when a queued send fails', async () => {
      submit.mockResolvedValueOnce({ success: false, error: 'boom' });
      service.enqueue('tab-1', 'failed msg', {
        files: ['/repo/fail.ts'],
        images: [{ data: 'fimg', mediaType: 'image/png' }],
      });
      await flush();

      expect(restore.pendingFor('tab-1')).toBe('failed msg');
      const attachments = restore.pendingAttachmentsFor('tab-1');
      expect(attachments?.files.map((f) => f.path)).toEqual(['/repo/fail.ts']);
      expect(attachments?.images.map((i) => i.data)).toEqual(['fimg']);
    });

    it('runs a held slash command on a background tab when status is loaded even if streamingTabIds is stale', async () => {
      background = [
        makeTab({ id: 'bg-1' as TabState['id'], status: 'loaded' }),
      ];
      streamingTabIds.set(new Set(['bg-1']));
      tiers.set('bg-1', 'hidden');

      service.enqueue('bg-1', '/review');
      await flush();

      expect(send).toHaveBeenCalledWith('/review', { tabId: 'bg-1' });
    });

    it('bypasses the Command Center send lock when ownerToken matches and passes ownerToken and status context to submitQueuedFollowUp', async () => {
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', S1, 'cc-owner');
      submit.mockResolvedValueOnce({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      const ref = service.enqueue('tab-1', 'Status update', {
        ownerToken: 'cc-owner',
        commandCenterStatusContext: 'active lanes: 2',
        workspacePath: '/repo',
      });
      expect(ref).not.toBeNull();
      await flush();

      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'Status update',
          sessionId: S1,
          tabId: 'tab-1',
          clientMessageId: ref?.clientMessageId,
          options: expect.objectContaining({
            ownerToken: 'cc-owner',
            commandCenterStatusContext: 'active lanes: 2',
            workspacePath: '/repo',
          }),
        }),
      );
      expect(ref ? store.get(ref.clientMessageId)?.phase : null).toBe('queued');
    });

    it('allows Command Center owner entries V1, V2 to pass a held composer entry X while keeping FIFO and sending X after lock release (Decision D2)', async () => {
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', S1, 'cc-owner');

      const composerRef = service.enqueue('tab-1', 'X from composer');
      const v1Ref = service.enqueue('tab-1', 'V1 from command center', {
        ownerToken: 'cc-owner',
        commandCenterStatusContext: 'active lanes: 1',
      });
      const v2Ref = service.enqueue('tab-1', 'V2 from command center', {
        ownerToken: 'cc-owner',
        commandCenterStatusContext: 'active lanes: 2',
      });
      if (!composerRef || !v1Ref || !v2Ref)
        throw new Error('Expected queued refs');
      await flush();

      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit.mock.calls[0][0]).toMatchObject({
        clientMessageId: v1Ref.clientMessageId,
        content: 'V1 from command center',
        options: expect.objectContaining({
          ownerToken: 'cc-owner',
          commandCenterStatusContext: 'active lanes: 1',
        }),
      });
      expect(submit.mock.calls[1][0]).toMatchObject({
        clientMessageId: v2Ref.clientMessageId,
        content: 'V2 from command center',
        options: expect.objectContaining({
          ownerToken: 'cc-owner',
          commandCenterStatusContext: 'active lanes: 2',
        }),
      });
      expect(store.get(composerRef.clientMessageId)?.phase).toBe('held');

      // Simulate backend delivering V1 then V2 while X stays held.
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: v1Ref.clientMessageId,
        state: 'delivered',
      });
      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: v2Ref.clientMessageId,
        state: 'delivered',
      });
      expect(
        store.forTab('tab-1').map((e) => [e.clientMessageId, e.phase]),
      ).toEqual([[composerRef.clientMessageId, 'held']]);

      lock.release('cc-owner');
      await flush();

      expect(submit).toHaveBeenCalledTimes(3);
      expect(submit.mock.calls[2][0]).toMatchObject({
        clientMessageId: composerRef.clientMessageId,
        content: 'X from composer',
      });
    });

    it('preserves FIFO among multiple held composer entries after lock release while owner entries pass', async () => {
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', S1, 'cc-owner');

      const x1 = service.enqueue('tab-1', 'composer X1');
      const v1 = service.enqueue('tab-1', 'owner V1', {
        ownerToken: 'cc-owner',
      });
      const x2 = service.enqueue('tab-1', 'composer X2');
      await flush();

      expect(submit.mock.calls.map((c) => c[0].content)).toEqual(['owner V1']);

      lock.release('cc-owner');
      await flush();

      expect(
        submit.mock.calls.map((c) => [c[0].clientMessageId, c[0].content]),
      ).toEqual([
        [v1?.clientMessageId, 'owner V1'],
        [x1?.clientMessageId, 'composer X1'],
        [x2?.clientMessageId, 'composer X2'],
      ]);
    });

    it('settles failed Command Center owner entries with failed without restoring them to ComposerRestoreService, while composer entries restore', async () => {
      const ownerOutcomes: string[] = [];
      const contextOnlyOutcomes: string[] = [];
      const composerOutcomes: string[] = [];

      submit
        .mockResolvedValueOnce({ success: false, error: 'owner failed' })
        .mockResolvedValueOnce({ success: false, error: 'context failed' })
        .mockResolvedValueOnce({ success: false, error: 'composer failed' });

      const ownerRef = service.enqueue('tab-1', 'owner failed msg', {
        ownerToken: 'cc-owner',
        files: ['/repo/owner.ts'],
      });
      if (!ownerRef) throw new Error('Expected ownerRef');
      store.onSettled(ownerRef.clientMessageId, (o) => ownerOutcomes.push(o));
      await flush();

      const contextOnlyRef = service.enqueue('tab-1', 'context failed msg', {
        commandCenterStatusContext: 'active lanes: 1',
      });
      if (!contextOnlyRef) throw new Error('Expected contextOnlyRef');
      store.onSettled(contextOnlyRef.clientMessageId, (o) =>
        contextOnlyOutcomes.push(o),
      );
      await flush();

      expect(ownerOutcomes).toEqual(['failed']);
      expect(contextOnlyOutcomes).toEqual(['failed']);
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(restore.pendingAttachmentsFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();

      const composerRef = service.enqueue('tab-1', 'composer failed msg', {
        files: ['/repo/composer.ts'],
      });
      if (!composerRef) throw new Error('Expected composerRef');
      store.onSettled(composerRef.clientMessageId, (o) =>
        composerOutcomes.push(o),
      );
      await flush();

      expect(composerOutcomes).toEqual(['failed']);
      expect(restore.pendingFor('tab-1')).toBe('composer failed msg');
      expect(
        restore.pendingAttachmentsFor('tab-1')?.files.map((f) => f.path),
      ).toEqual(['/repo/composer.ts']);
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining('It is back in the composer.'),
        'tab-1',
      );
    });

    it('settles owner entry on failed state push without touching ComposerRestoreService', async () => {
      const outcomes: string[] = [];
      const ownerRef = service.enqueue('tab-1', 'owner queued msg', {
        ownerToken: 'cc-owner',
        commandCenterStatusContext: 'active lanes: 1',
      });
      if (!ownerRef) throw new Error('Expected ownerRef');
      store.onSettled(ownerRef.clientMessageId, (o) => outcomes.push(o));
      await flush();

      service.handleStateEvent({
        sessionId: S1,
        tabId: 'tab-1',
        clientMessageId: ownerRef.clientMessageId,
        state: 'failed',
        errorCode: 'SESSION_ENDED',
      });

      expect(outcomes).toEqual(['failed']);
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(showError).not.toHaveBeenCalled();
    });

    it('submits an entry enqueued with atHead ahead of existing held entries', async () => {
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', S1, 'cc-owner');

      service.enqueue('tab-1', 'held B');
      service.enqueue('tab-1', 'refused A', undefined, { atHead: true });
      await flush();

      expect(submit).not.toHaveBeenCalled();
      lock.release('cc-owner');
      await flush();

      expect(submit.mock.calls.map((c) => c[0].content)).toEqual([
        'refused A',
        'held B',
      ]);
    });

    it('logs draftHeld error detail only and shows fixed user text in the banner', () => {
      patchTab('tab-1', { claudeSessionId: undefined });
      service.enqueue('tab-1', 'held composer');
      const ownerOutcomes: string[] = [];
      const ownerRef = service.enqueue('tab-1', 'held owner', {
        ownerToken: 'cc-owner',
      });
      if (!ownerRef) throw new Error('Expected ownerRef');
      store.onSettled(ownerRef.clientMessageId, (o) => ownerOutcomes.push(o));

      const rawError = 'ECONNREFUSED secret-host:443';
      service.draftHeld('tab-1', { error: rawError });

      expect(ownerOutcomes).toEqual(['failed']);
      expect(restore.pendingFor('tab-1')).toBe('held composer');
      expect(showError).toHaveBeenCalledWith(
        'A queued message was not sent. It is back in the composer.',
        'tab-1',
      );
      expect(showError.mock.calls[0][0]).not.toContain(rawError);
      expect(logWarn).toHaveBeenCalledWith(
        'FollowUpQueueService',
        'held start abandoned',
        expect.objectContaining({ tabId: 'tab-1', error: rawError }),
      );
    });

    it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
      'keeps A held at head on %s refusal, blocks B, and delivers A then B after the turn ends',
      async (errorCode) => {
        jest.useFakeTimers();
        try {
          const lock = TestBed.inject(CommandCenterSendLockService);
          lock.engage('tab-1', S1, 'cc-owner');
          service.enqueue('tab-1', 'msg B');
          const refA = service.enqueue('tab-1', 'msg A', undefined, {
            atHead: true,
          });
          if (!refA) throw new Error('Expected refA');

          submit.mockResolvedValueOnce({
            success: true,
            data: { success: false, errorCode, error: 'busy' },
          });
          lock.release('cc-owner');
          await flush();

          // A was refused busy on submit: A must remain held at head and B must not be sent.
          expect(submit).toHaveBeenCalledTimes(1);
          expect(submit.mock.calls[0][0].content).toBe('msg A');
          expect(store.get(refA.clientMessageId)?.phase).toBe('held');
          expect(restore.pendingFor('tab-1')).toBeNull();
          expect(showError).not.toHaveBeenCalled();
          expect(
            store.forTab('tab-1').map((e) => [e.content, e.phase]),
          ).toEqual([
            ['msg B', 'held'],
            ['msg A', 'held'],
          ]);

          // Even if another message C is enqueued while turn runs, A stays held and nothing bypasses it.
          service.enqueue('tab-1', 'msg C');
          await flush();
          expect(submit).toHaveBeenCalledTimes(1);

          // Turn ends: A retries at once, succeeds (admitted), then B, then C.
          submit.mockResolvedValue({
            success: true,
            data: { success: true, queueState: 'admitted', enqueued: true },
          });
          patchTab('tab-1', { status: 'loaded' });
          await flush();

          expect(submit.mock.calls.map((c) => c[0].content)).toEqual([
            'msg A',
            'msg A',
            'msg B',
            'msg C',
          ]);
          expect(tab().messages.map((m) => m.rawContent)).toEqual([
            'msg A',
            'msg B',
            'msg C',
          ]);
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('waits for the turn end, not the backoff, while a busy-refused entry turn still runs', async () => {
      jest.useFakeTimers();
      try {
        const lock = TestBed.inject(CommandCenterSendLockService);
        lock.engage('tab-1', S1, 'cc-owner');
        service.enqueue('tab-1', 'msg B');
        const refA = service.enqueue('tab-1', 'msg A', undefined, {
          atHead: true,
        });
        if (!refA) throw new Error('Expected refA');
        const outcomesA: string[] = [];
        store.onSettled(refA.clientMessageId, (o) => outcomesA.push(o));

        submit.mockResolvedValueOnce({
          success: true,
          data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
        });
        lock.release('cc-owner');
        await flush();
        expect(submit).toHaveBeenCalledTimes(1);

        // A long turn: the backoff timers run out while the tab still runs.
        await jest.advanceTimersByTimeAsync(10_000);
        await flush();
        expect(submit).toHaveBeenCalledTimes(1);
        expect(outcomesA).toEqual([]);
        expect(store.get(refA.clientMessageId)?.phase).toBe('held');
        expect(showError).not.toHaveBeenCalled();

        submit.mockResolvedValue({
          success: true,
          data: { success: true, queueState: 'admitted', enqueued: true },
        });
        patchTab('tab-1', { status: 'loaded' });
        await flush();
        expect(submit.mock.calls.map((c) => c[0].content)).toEqual([
          'msg A',
          'msg A',
          'msg B',
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('retries busy-refused entry with bounded backoff and fails (settling owner entry failed) after exhausting retries', async () => {
      jest.useFakeTimers();
      try {
        patchTab('tab-1', { status: 'loaded' });
        const lock = TestBed.inject(CommandCenterSendLockService);
        lock.engage('tab-1', S1, 'cc-owner');

        const outcomesA: string[] = [];
        const refB = service.enqueue('tab-1', 'composer B');
        const refA = service.enqueue('tab-1', 'composer A', undefined, {
          atHead: true,
        });
        if (!refA || !refB) throw new Error('Expected refs');
        store.onSettled(refA.clientMessageId, (o) => outcomesA.push(o));

        let bSubmitted = false;
        submit.mockImplementation(async ({ content }: { content: string }) => {
          if (content === 'composer A') {
            return {
              success: true,
              data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
            };
          }
          bSubmitted = true;
          return {
            success: true,
            data: { success: true, queueState: 'queued' },
          };
        });

        lock.release('cc-owner');
        await flush();

        // Initial submit refused busy; A stays held, B is NOT sent.
        expect(submit).toHaveBeenCalledTimes(1);
        expect(bSubmitted).toBe(false);
        expect(store.get(refA.clientMessageId)?.phase).toBe('held');
        expect(outcomesA).toEqual([]);

        // Advance through the 3 bounded backoff retries; B must not overtake A while retries remain.
        await jest.advanceTimersByTimeAsync(250);
        await flush();
        expect(submit).toHaveBeenCalledTimes(2);
        expect(bSubmitted).toBe(false);
        expect(store.get(refA.clientMessageId)?.phase).toBe('held');

        await jest.advanceTimersByTimeAsync(500);
        await flush();
        expect(submit).toHaveBeenCalledTimes(3);
        expect(bSubmitted).toBe(false);
        expect(store.get(refA.clientMessageId)?.phase).toBe('held');

        await jest.advanceTimersByTimeAsync(1000);
        await flush();
        // After the 3rd retry (4th total attempt) is refused busy, A fails and B is submitted.
        expect(submit).toHaveBeenCalledTimes(5);
        expect(outcomesA).toEqual(['failed']);
        expect(restore.pendingFor('tab-1')).toBe('composer A');
        expect(showError).toHaveBeenCalledTimes(1);
        expect(bSubmitted).toBe(true);
        expect(store.get(refB.clientMessageId)?.phase).toBe('queued');

        // Also verify an owner (Command Center) entry settles 'failed' without restoring composer.
        restore.consume('tab-1');
        showError.mockClear();
        submit.mockResolvedValue({
          success: true,
          data: {
            success: false,
            errorCode: 'PROVIDER_SESSION_BUSY',
            error: 'busy',
          },
        });
        const ownerOutcomes: string[] = [];
        const ownerRef = service.enqueue(
          'tab-1',
          'owner busy A',
          { ownerToken: 'cc-owner', commandCenterStatusContext: 'active: 1' },
          { atHead: true },
        );
        if (!ownerRef) throw new Error('Expected ownerRef');
        store.onSettled(ownerRef.clientMessageId, (o) => ownerOutcomes.push(o));
        await flush();

        await jest.advanceTimersByTimeAsync(250);
        await flush();
        await jest.advanceTimersByTimeAsync(500);
        await flush();
        await jest.advanceTimersByTimeAsync(1000);
        await flush();
        expect(ownerOutcomes).toEqual(['failed']);
        expect(restore.pendingFor('tab-1')).toBeNull();
        expect(showError).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('withdraws and restores a submitting retry refused busy after Stop without resubmitting or sending B, and sends later messages normally', async () => {
      jest.useFakeTimers();
      try {
        const lock = TestBed.inject(CommandCenterSendLockService);
        lock.engage('tab-1', S1, 'cc-owner');
        const refB = service.enqueue('tab-1', 'msg B');
        const refA = service.enqueue(
          'tab-1',
          'msg A',
          { files: ['a.md'] },
          { atHead: true },
        );
        if (!refA || !refB) throw new Error('Expected refA and refB');
        const outcomesA: string[] = [];
        const outcomesB: string[] = [];
        store.onSettled(refA.clientMessageId, (o) => outcomesA.push(o));
        store.onSettled(refB.clientMessageId, (o) => outcomesB.push(o));

        const retryReplyA = deferred<{
          success: boolean;
          data: { success: boolean; errorCode?: string; error?: string };
        }>();
        submit
          .mockResolvedValueOnce({
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          })
          .mockReturnValueOnce(retryReplyA.promise);

        lock.release('cc-owner');
        await flush();
        expect(submit).toHaveBeenCalledTimes(1);

        // Turn ends so A's busy retry enters 'submitting' in flight.
        patchTab('tab-1', { status: 'loaded' });
        await flush();
        expect(submit).toHaveBeenCalledTimes(2);
        expect(store.get(refA.clientMessageId)?.phase).toBe('submitting');

        // User triggers Stop while A's resubmit is in flight and B is held.
        const heldTexts = service.takeHeldForStop('tab-1', S1);
        service.beginStop(S1);
        const pushed = service.endStop(S1);
        service.restoreAfterStop('tab-1', pushed, heldTexts);
        expect(outcomesB).toEqual(['withdrawn']);

        // Refusal returns after Stop has ended: A must settle 'withdrawn', restore, and never retry or send B.
        retryReplyA.resolve({
          success: true,
          data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
        });
        await flush();
        await jest.advanceTimersByTimeAsync(5_000);
        await flush();

        expect(outcomesA).toEqual(['withdrawn']);
        expect(store.entries()).toEqual([]);
        expect(submit).toHaveBeenCalledTimes(2);
        expect(restore.consume('tab-1')).toBe('msg B\nmsg A');
        expect(
          restore.consumeAttachments('tab-1')?.files.map((f) => f.path),
        ).toEqual(['a.md']);
        expect(showError).not.toHaveBeenCalled();

        // Owner entry in 'submitting' settles 'withdrawn' without restoring to composer.
        const ownerReply = deferred<{
          success: boolean;
          data: { success: boolean; errorCode?: string; error?: string };
        }>();
        submit.mockReturnValueOnce(ownerReply.promise);
        patchTab('tab-1', { status: 'streaming' });
        const ownerRef = service.enqueue('tab-1', 'owner A', {
          ownerToken: 'cc-owner',
          commandCenterStatusContext: 'active: 1',
        });
        if (!ownerRef) throw new Error('Expected ownerRef');
        const ownerOutcomes: string[] = [];
        store.onSettled(ownerRef.clientMessageId, (o) => ownerOutcomes.push(o));
        await flush();
        expect(store.get(ownerRef.clientMessageId)?.phase).toBe('submitting');

        const heldOwner = service.takeHeldForStop('tab-1', S1);
        service.beginStop(S1);
        service.endStop(S1);
        service.restoreAfterStop('tab-1', [], heldOwner);
        ownerReply.resolve({
          success: true,
          data: { success: false, errorCode: 'TURN_IN_FLIGHT', error: 'busy' },
        });
        await flush();

        expect(ownerOutcomes).toEqual(['withdrawn']);
        expect(restore.pendingFor('tab-1')).toBeNull();
        expect(showError).not.toHaveBeenCalled();

        // A send after Stop has ended works normally.
        submit.mockResolvedValue(queuedReply);
        const refC = service.enqueue('tab-1', 'msg C');
        if (!refC) throw new Error('Expected refC');
        await flush();
        expect(submit).toHaveBeenCalledTimes(4);
        expect(submit.mock.calls[3][0].content).toBe('msg C');
        expect(store.get(refC.clientMessageId)?.phase).toBe('queued');
      } finally {
        jest.useRealTimers();
      }
    });

    it('fails and restores a submitting retry refused busy after chat:error (draftHeld) without resubmitting or sending B', async () => {
      jest.useFakeTimers();
      try {
        const lock = TestBed.inject(CommandCenterSendLockService);
        lock.engage('tab-1', S1, 'cc-owner');
        const refB = service.enqueue('tab-1', 'msg B');
        const refA = service.enqueue('tab-1', 'msg A', undefined, {
          atHead: true,
        });
        if (!refA || !refB) throw new Error('Expected refA and refB');
        const outcomesA: string[] = [];
        const outcomesB: string[] = [];
        store.onSettled(refA.clientMessageId, (o) => outcomesA.push(o));
        store.onSettled(refB.clientMessageId, (o) => outcomesB.push(o));

        const retryReplyA = deferred<{
          success: boolean;
          data: { success: boolean; errorCode?: string; error?: string };
        }>();
        submit
          .mockResolvedValueOnce({
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          })
          .mockReturnValueOnce(retryReplyA.promise);

        lock.release('cc-owner');
        await flush();
        patchTab('tab-1', { status: 'loaded' });
        await flush();
        expect(store.get(refA.clientMessageId)?.phase).toBe('submitting');

        // chat:error triggers draftHeld while A is submitting and B is held.
        service.draftHeld('tab-1');
        expect(outcomesB).toEqual(['failed']);

        retryReplyA.resolve({
          success: true,
          data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
        });
        await flush();
        await jest.advanceTimersByTimeAsync(5_000);
        await flush();

        expect(outcomesA).toEqual(['failed']);
        expect(store.entries()).toEqual([]);
        expect(submit).toHaveBeenCalledTimes(2);
        expect(restore.consume('tab-1')).toBe('msg B\nmsg A');
        expect(showError).not.toHaveBeenCalled();

        // Owner entry in 'submitting' settles 'failed' without touching composer.
        const ownerReply = deferred<{
          success: boolean;
          data: { success: boolean; errorCode?: string; error?: string };
        }>();
        submit.mockReturnValueOnce(ownerReply.promise);
        patchTab('tab-1', { status: 'streaming' });
        const ownerRef = service.enqueue('tab-1', 'owner A', {
          ownerToken: 'cc-owner',
        });
        if (!ownerRef) throw new Error('Expected ownerRef');
        const ownerOutcomes: string[] = [];
        store.onSettled(ownerRef.clientMessageId, (o) => ownerOutcomes.push(o));
        await flush();
        service.draftHeld('tab-1');
        ownerReply.resolve({
          success: true,
          data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
        });
        await flush();

        expect(ownerOutcomes).toEqual(['failed']);
        expect(restore.pendingFor('tab-1')).toBeNull();
        expect(showError).not.toHaveBeenCalled();

        // A later send works normally.
        submit.mockResolvedValue(queuedReply);
        const refC = service.enqueue('tab-1', 'msg C');
        if (!refC) throw new Error('Expected refC');
        await flush();
        expect(store.get(refC.clientMessageId)?.phase).toBe('queued');
      } finally {
        jest.useRealTimers();
      }
    });

    it('submits a message queued during Stop once endStop releases the tab after idle arrived earlier', async () => {
      service.beginStop(S1);
      const ref = service.enqueue('tab-1', 'after stop');
      if (!ref) throw new Error('Expected ref');
      await flush();
      expect(submit).not.toHaveBeenCalled();

      // Idle turn_state arrives before chat:abort returns (before endStop).
      patchTab('tab-1', { status: 'loaded' });
      await flush();
      expect(submit).not.toHaveBeenCalled();
      expect(store.get(ref.clientMessageId)?.phase).toBe('held');

      const pushed = service.endStop(S1);
      service.restoreAfterStop('tab-1', pushed, []);
      await flush();

      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          clientMessageId: ref.clientMessageId,
          content: 'after stop',
        }),
      );
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
    });

    it('clears the cancel mark when a receipt-recheck entry settles so a reused retry id is not cancelled', async () => {
      jest.useFakeTimers();
      try {
        submit
          .mockResolvedValueOnce({
            success: false,
            error: 'RPC timeout: chat:continue',
          })
          .mockResolvedValueOnce({
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          })
          .mockResolvedValueOnce(queuedReply);
        rpcCall.mockImplementation(
          (_method: string, params: { abandonPending?: boolean }) =>
            Promise.resolve({
              success: true,
              data: {
                items: [],
                receipt: params.abandonPending ? undefined : 'pending',
              },
            }),
        );

        const first = service.enqueue('tab-1', 'retry me');
        if (!first) throw new Error('Expected first ref');
        await flush();
        expect(store.get(first.clientMessageId)?.phase).toBe('submitting');

        // Stop marks the submitting entry while it awaits receipt rechecks; endStop releases the tab.
        service.beginStop(S1);
        service.endStop(S1);

        for (const delay of [2000, 4000, 8000, 16000, 30000, 30000]) {
          jest.advanceTimersByTime(delay);
          await flush();
        }
        expect(restore.consume('tab-1')).toBe('retry me');

        // Retrying reuses first.clientMessageId and must not inherit the stale cancel mark.
        const retry = service.enqueue('tab-1', 'retry me');
        if (!retry) throw new Error('Expected retry ref');
        expect(retry.clientMessageId).toBe(first.clientMessageId);
        const retryOutcomes: string[] = [];
        store.onSettled(retry.clientMessageId, (o) => retryOutcomes.push(o));

        await flush();
        expect(retryOutcomes).toEqual([]);
        expect(store.get(retry.clientMessageId)?.phase).toBe('held');
        expect(restore.pendingFor('tab-1')).toBeNull();

        patchTab('tab-1', { status: 'loaded' });
        await flush();
        expect(store.get(retry.clientMessageId)?.phase).toBe('queued');
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears the cancel mark when a receipt-recheck entry is delivered', async () => {
      jest.useFakeTimers();
      try {
        submit
          .mockResolvedValueOnce({
            success: false,
            error: 'RPC timeout: chat:continue',
          })
          .mockResolvedValueOnce({
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          });
        let delivered = false;
        rpcCall.mockImplementation(() =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: delivered ? 'delivered' : 'pending',
            },
          }),
        );

        const first = service.enqueue('tab-1', 'confirm me');
        if (!first) throw new Error('Expected first ref');
        await flush();

        service.draftHeld('tab-1');
        delivered = true;
        jest.advanceTimersByTime(2000);
        await flush();

        expect(
          tab().messages.filter((m) => m.id === first.clientMessageId),
        ).toHaveLength(1);
        expect(restore.pendingFor('tab-1')).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not restore a timed-out send cancelled by Stop when abandonPending receipt lookup shows the backend accepted it', async () => {
      const reply = deferred<{ success: boolean; error?: string }>();
      submit.mockReturnValueOnce(reply.promise);
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: params.abandonPending ? 'delivered' : 'pending',
            },
          }),
      );

      const ref = service.enqueue('tab-1', 'accepted on timeout');
      if (!ref) throw new Error('Expected ref');
      await flush();

      service.beginStop(S1);
      const pushed = service.endStop(S1);
      service.restoreAfterStop('tab-1', pushed, []);

      reply.resolve({ success: false, error: 'RPC timeout: chat:continue' });
      await flush();

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({ abandonPending: true }),
      );
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(
        tab().messages.filter((m) => m.id === ref.clientMessageId),
      ).toHaveLength(1);
    });

    it('does not restore a timed-out send when error arrives during initial receipt lookup and abandonPending lookup shows queued', async () => {
      const reply = deferred<{ success: boolean; error?: string }>();
      const firstLookup = deferred<{
        success: boolean;
        data: { items: unknown[]; receipt: string };
      }>();
      submit.mockReturnValueOnce(reply.promise);
      rpcCall.mockImplementation(
        (_method: string, params: { abandonPending?: boolean }) =>
          params.abandonPending
            ? Promise.resolve({
                success: true,
                data: { items: [], receipt: 'queued' },
              })
            : firstLookup.promise,
      );

      const ref = service.enqueue('tab-1', 'queued on second lookup');
      if (!ref) throw new Error('Expected ref');
      await flush();

      reply.resolve({ success: false, error: 'RPC timeout: chat:continue' });
      await flush();

      // chat:error arrives while the initial non-abandoning lookup is in flight.
      service.draftHeld('tab-1');
      firstLookup.resolve({
        success: true,
        data: { items: [], receipt: 'pending' },
      });
      await flush();

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({ abandonPending: true }),
      );
      expect(restore.pendingFor('tab-1')).toBeNull();
      expect(store.get(ref.clientMessageId)?.phase).toBe('queued');
    });

    it('restores a timed-out send cancelled by Stop or error once when abandonPending receipt is abandoned or unknown', async () => {
      // Abandoned ('rejected' on abandonPending: true) after draftHeld.
      const reply1 = deferred<{ success: boolean; error?: string }>();
      submit.mockReturnValueOnce(reply1.promise);
      rpcCall.mockImplementationOnce(
        (_method: string, params: { abandonPending?: boolean }) =>
          Promise.resolve({
            success: true,
            data: {
              items: [],
              receipt: params.abandonPending ? 'rejected' : 'pending',
            },
          }),
      );
      const ref1 = service.enqueue('tab-1', 'abandoned msg');
      if (!ref1) throw new Error('Expected ref1');
      await flush();
      service.draftHeld('tab-1');
      reply1.resolve({ success: false, error: 'RPC timeout: chat:continue' });
      await flush();

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({
          clientMessageId: ref1.clientMessageId,
          abandonPending: true,
        }),
      );
      expect(restore.consume('tab-1')).toBe('abandoned msg');
      expect(store.get(ref1.clientMessageId)).toBeNull();

      // Unknown (receipt: undefined on abandonPending: true) after Stop.
      const reply2 = deferred<{ success: boolean; error?: string }>();
      submit.mockReturnValueOnce(reply2.promise);
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { items: [], receipt: undefined },
      });
      const ref2 = service.enqueue('tab-1', 'unknown msg');
      if (!ref2) throw new Error('Expected ref2');
      await flush();
      service.beginStop(S1);
      const pushed = service.endStop(S1);
      service.restoreAfterStop('tab-1', pushed, []);
      reply2.resolve({ success: false, error: 'RPC timeout: chat:continue' });
      await flush();

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({
          clientMessageId: ref2.clientMessageId,
          abandonPending: true,
        }),
      );
      expect(restore.consume('tab-1')).toBe('unknown msg');
      expect(store.get(ref2.clientMessageId)).toBeNull();
    });
  });

  describe('bot tabs', () => {
    const TAB = '44444444-4444-4444-8444-444444444444';
    const RUN = '55555555-5555-4555-8555-555555555555';
    const run = (over: Partial<BotRun> = {}): BotRun =>
      ({ id: RUN, state: 'queued', prompt: 'next', ...over }) as BotRun;
    const snapshot = (over: Partial<BotConversation> = {}): void => {
      TestBed.inject(BotTabStateStore).set({
        id: 'conversation-1',
        activeRun: null,
        queued: [],
        ...over,
      } as BotConversation);
      TestBed.tick();
    };
    const openBot = (claudeSessionId: string | null = null): void =>
      tabs.set([
        makeTab({
          id: TAB as TabState['id'],
          claudeSessionId: claudeSessionId as TabState['claudeSessionId'],
          status: 'loaded',
          bot: {
            botId: 'helper',
            botName: 'Helper',
            workspaceRoot: '/ws',
            conversationId: 'conversation-1',
          },
        }),
      ]);
    const queue = async (): Promise<string> => {
      submit.mockResolvedValue({
        success: true,
        data: { success: true, queueState: 'queued', queuedMessageId: RUN },
      });
      const ref = service.enqueue(TAB, 'next', { voice: true });
      await flush();
      return ref?.clientMessageId ?? '';
    };

    it.each([true, false])(
      'takes no budget advisory for a bot tab (automatic: %s)',
      async (automatic) => {
        openBot(S1);
        const onSettled = jest.fn();
        const ref = service.enqueueBudgetAdvisory({
          content: `${HANDOFF_ADVISORY_PREFIX} when this session reached 50M tokens.`,
          tabId: TAB,
          sessionId: S1,
          automatic,
          isBlocked: () => false,
          onSettled,
        });
        await flush();

        expect(ref).toBeNull();
        expect(submit).not.toHaveBeenCalled();
        expect(sendBudgetAdvisory).not.toHaveBeenCalled();
      },
    );

    it('submits under the tab id before the first turn and keeps the voice flag', async () => {
      openBot();
      const id = await queue();

      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: TAB,
          tabId: TAB,
          clientMessageId: id,
          options: { voice: true },
        }),
      );
      // Visible before and after the tab gets its session.
      expect(store.forView(TAB, null)).toHaveLength(1);
      expect(store.forView(TAB, S1)).toHaveLength(1);
      expect(service.canSendNow(TAB)).toBe(true);
      expect(service.isClaudeSession(TAB)).toBe(true);
    });

    it('uses the direct retry id for submit, receipt lookup, send now and withdrawal', async () => {
      openBot(S1);
      const id = '66666666-6666-4666-8666-666666666666';
      jest
        .mocked(TestBed.inject(MessageSenderService).botRetryId)
        .mockReturnValue(id);
      submit.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:continue',
      });
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { items: [], receipt: 'queued' },
      });
      const ref = service.enqueue(TAB, 'next')!;
      await flush();
      expect(ref.clientMessageId).toBe(id);
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ clientMessageId: id }),
      );
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:queued-list',
        expect.objectContaining({ clientMessageId: id }),
      );
      expect(store.get(id)?.phase).toBe('queued');

      rpcCall.mockResolvedValueOnce({ success: true, data: { ok: false } });
      await service.sendNow(ref);
      expect(rpcCall).toHaveBeenLastCalledWith(
        'chat:queued-steer',
        expect.objectContaining({ clientMessageId: id }),
      );
      rpcCall.mockResolvedValueOnce({
        success: true,
        data: { withdrawn: true },
      });
      expect(await service.withdraw(ref, { restore: false })).toBe(true);
      expect(rpcCall).toHaveBeenLastCalledWith(
        'chat:queued-withdraw',
        expect.objectContaining({ clientMessageId: id }),
      );
    });

    it('keeps a second matching message separate while a direct retry is held', () => {
      openBot(S1);
      const sender = TestBed.inject(MessageSenderService);
      Object.assign(sender, { isDirectContinueInFlight: () => true });
      jest.mocked(sender.botRetryId).mockReturnValue(RUN);
      const first = service.enqueue(TAB, 'next')!;
      const next = service.enqueue(TAB, 'next')!;
      expect(first.clientMessageId).toBe(RUN);
      expect(next.clientMessageId).not.toBe(RUN);
      expect(store.forTab(TAB)).toHaveLength(2);
      expect(submit).not.toHaveBeenCalled();
    });

    it.each([null, S1])(
      'names session %s or the tab id in withdraw, send now and list',
      async (session) => {
        const key = session ?? TAB;
        openBot(session);
        const id = await queue();
        const ref = { clientMessageId: id, tabId: TAB, sessionId: session };
        rpcCall.mockResolvedValue({ success: true, data: { ok: false } });
        await service.sendNow(ref);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-steer', {
          sessionId: key,
          tabId: TAB,
          clientMessageId: id,
        });

        rpcCall.mockResolvedValue({
          success: true,
          data: { items: [{ clientMessageId: RUN, content: 'next' }] },
        });
        await service.reconcile(TAB, key);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-list', {
          sessionId: key,
          tabId: TAB,
        });
        // The listed run is the message this tab queued.
        expect(store.forTab(TAB)).toHaveLength(1);

        rpcCall.mockResolvedValue({ success: true, data: { withdrawn: true } });
        expect(await service.withdraw(ref, { restore: false })).toBe(true);
        expect(rpcCall).toHaveBeenLastCalledWith('chat:queued-withdraw', {
          sessionId: key,
          tabId: TAB,
          clientMessageId: id,
        });
        expect(store.forTab(TAB)).toEqual([]);
      },
    );

    it('keeps a listed run of an unbound tab open to its first session', async () => {
      openBot();
      rpcCall.mockResolvedValue({
        success: true,
        data: { items: [{ clientMessageId: RUN, content: 'next' }] },
      });
      await service.reconcile(TAB, TAB);
      expect(store.get(RUN)?.sessionId).toBeNull();
    });

    it('delivers the message once its run runs, and once only', async () => {
      openBot();
      const id = await queue();
      snapshot({ queued: [run({ clientMessageId: id })] });
      patchTab(TAB, { claudeSessionId: S1 as TabState['claudeSessionId'] });

      snapshot({ activeRun: run({ state: 'starting' }) });
      expect(store.get(id)).not.toBeNull();
      snapshot({ activeRun: run({ state: 'running' }) });

      expect(store.forTab(TAB)).toEqual([]);
      expect(tab(TAB).messages.map((m) => m.id)).toEqual([id]);
      // The stream names the same message by its run id.
      service.handleConsumedPrompt(S1, RUN, 'steered', 5, {
        steeredText: 'next',
      });
      expect(tab(TAB).messages).toHaveLength(1);
    });

    it('delivers from the stream when that names the run first', async () => {
      openBot(S1);
      const id = await queue();
      service.handleConsumedPrompt(S1, RUN, 'delivered', 500);
      expect(store.forTab(TAB)).toEqual([]);
      expect(tab(TAB).messages.map((m) => m.id)).toEqual([id]);
    });

    it('ignores a snapshot older than the message', async () => {
      openBot(S1);
      const id = await queue();
      snapshot();
      expect(store.get(id)?.phase).toBe('queued');
    });

    it('returns a message that left the queue without running to the composer', async () => {
      const restored = jest.spyOn(restore, 'restore');
      openBot(S1);
      const id = await queue();
      snapshot({ queued: [run({ clientMessageId: id })] });
      snapshot();
      expect(store.forTab(TAB)).toEqual([]);
      expect(restored).toHaveBeenCalledWith(TAB, ['next']);
      expect(showError).toHaveBeenCalledTimes(1);
    });

    it('keeps a queued message that only a bots:open reply no longer lists', async () => {
      openBot(S1);
      const id = await queue();
      snapshot({ queued: [run({ clientMessageId: id })] });
      const states = TestBed.inject(BotTabStateStore);
      states.setFromReply(
        { id: 'conversation-1', activeRun: null, queued: [] } as never,
        states.beginRequest(),
      );
      TestBed.tick();
      expect(store.get(id)?.phase).toBe('queued');
      expect(showError).not.toHaveBeenCalled();

      snapshot();
      expect(store.get(id)).toBeNull();
    });

    describe('replaced by a rollover', () => {
      const NEXT = '66666666-6666-4666-8666-666666666666';
      const rollOver = (from = TAB, to = NEXT): void => {
        const { bot } = tab(from);
        tabs.update((all) => [
          ...all.filter((t) => t.id !== from),
          makeTab({
            id: to as TabState['id'],
            claudeSessionId: null,
            status: 'loaded',
            bot,
          }),
        ]);
        for (const listener of closedListeners)
          listener({
            tabId: from,
            sessionId: S1,
            kind: 'forceClose',
            replacedByTabId: to,
          });
      };

      it('returns held input to the new composer and moves a queued message', async () => {
        openBot(S1);
        const sent = await queue();
        patchTab(TAB, { status: 'streaming' });
        store.add({
          clientMessageId: 'held-1',
          tabId: TAB,
          sessionId: S1,
          content: 'not sent yet',
          isCommand: false,
          phase: 'held',
        });
        restore.restore(TAB, ['waiting text']);
        rollOver();

        expect(restore.consume(NEXT)).toBe('waiting text\nnot sent yet');
        expect(store.forTab(TAB)).toEqual([]);
        expect(store.forTab(NEXT)).toEqual([
          expect.objectContaining({
            clientMessageId: sent,
            sessionId: null,
            content: 'next',
            phase: 'queued',
          }),
        ]);
      });

      it('delivers a moved message in the new tab', async () => {
        openBot(S1);
        const id = await queue();
        rollOver();
        patchTab(NEXT, { claudeSessionId: S2 as TabState['claudeSessionId'] });
        // Only the run id names the message, so the run has to move with it.
        snapshot({ queued: [run()] });
        expect(store.forView(NEXT, S2)).toHaveLength(1);
        snapshot({ activeRun: run({ state: 'running' }) });

        expect(store.get(id)).toBeNull();
        expect(tab(NEXT).messages.map((m) => [m.id, m.rawContent])).toEqual([
          [id, 'next'],
        ]);
        expect(showError).not.toHaveBeenCalled();
      });

      it('returns a moved message that never ran to the new composer', async () => {
        openBot(S1);
        const id = await queue();
        snapshot({ queued: [run()] });
        rollOver();
        // The old session already showed it in the queue.
        snapshot();

        expect(store.get(id)).toBeNull();
        expect(restore.consume(NEXT)).toBe('next');
        expect(showError).toHaveBeenCalledWith(expect.any(String), NEXT);
      });

      it('fails a message in the new tab when its request is refused after the move', async () => {
        openBot(S1);
        const reply = deferred<unknown>();
        submit.mockReturnValue(reply.promise);
        const id = service.enqueue(TAB, 'next')?.clientMessageId ?? '';
        await flush();
        rollOver();
        expect(store.get(id)).toMatchObject({
          tabId: NEXT,
          phase: 'submitting',
        });
        reply.resolve({ success: true, data: { success: false } });
        await flush();

        expect(store.get(id)).toBeNull();
        expect(restore.consume(NEXT)).toBe('next');
        expect(showError).toHaveBeenCalledWith(expect.any(String), NEXT);
      });

      it('delivers a message whose request is accepted after the move', async () => {
        openBot(S1);
        const reply = deferred<unknown>();
        submit.mockReturnValue(reply.promise);
        const id = service.enqueue(TAB, 'next')?.clientMessageId ?? '';
        await flush();
        rollOver();
        reply.resolve({
          success: true,
          data: { success: true, queueState: 'queued', queuedMessageId: RUN },
        });
        await flush();
        expect(store.get(id)?.phase).toBe('queued');
        snapshot({ activeRun: run({ state: 'running' }) });

        expect(tab(NEXT).messages.map((m) => m.id)).toEqual([id]);
      });

      it('looks up the receipt of an unconfirmed message under the new tab', async () => {
        jest.useFakeTimers();
        openBot(S1);
        submit.mockRejectedValue(new Error('RPC timeout: chat:continue'));
        rpcCall.mockResolvedValue({ success: true, data: { items: [] } });
        const id = service.enqueue(TAB, 'next')?.clientMessageId ?? '';
        await jest.advanceTimersByTimeAsync(0);
        rollOver();
        rpcCall.mockClear();
        rpcCall.mockResolvedValue({
          success: true,
          data: { items: [], receipt: 'queued' },
        });
        await jest.advanceTimersByTimeAsync(60_000);

        expect(rpcCall).toHaveBeenCalledTimes(1);
        expect(rpcCall).toHaveBeenCalledWith('chat:queued-list', {
          sessionId: NEXT,
          tabId: NEXT,
          clientMessageId: id,
        });
        expect(store.get(id)?.phase).toBe('queued');
        jest.useRealTimers();
      });

      it('warns when a moved message carries an owner token', async () => {
        openBot(S1);
        const id = 'owned-1';
        store.add({
          clientMessageId: id,
          tabId: TAB,
          sessionId: S1,
          content: 'next',
          ownerToken: 'cc-owner',
          isCommand: false,
          phase: 'queued',
        });
        rollOver();

        expect(store.get(id)?.tabId).toBe(NEXT);
        expect(logWarn).toHaveBeenCalledWith(
          expect.any(String),
          'moved an owned follow-up to a replacement tab',
          { clientMessageId: id, tabId: NEXT },
        );
      });

      it('returns input taken by a Stop in flight to the new composer', async () => {
        openBot(S1);
        const sent = await queue();
        store.add({
          clientMessageId: 'held-1',
          tabId: TAB,
          sessionId: S1,
          content: 'not sent yet',
          options: { files: ['/ws/notes.md'] },
          isCommand: false,
          phase: 'held',
        });
        const reply = deferred<unknown>();
        rpcCall.mockReturnValue(reply.promise);
        const done = abortWithFollowUps(
          service,
          TestBed.inject(ClaudeRpcService),
          TAB,
          S1 as never,
          'stop-button',
        );
        rollOver();
        expect(restore.consume(NEXT)).toBeNull();
        reply.resolve({
          success: true,
          data: {
            withdrawn: [{ clientMessageId: sent, tabId: TAB, content: 'next' }],
          },
        });
        await done;

        expect(restore.consume(NEXT)).toBe('next\nnot sent yet');
        expect(
          restore.consumeAttachments(NEXT)?.files.map((file) => file.path),
        ).toEqual(['/ws/notes.md']);
        expect(store.forTab(NEXT)).toEqual([]);
      });

      it('returns input of a Stop to the last tab of two rollovers', async () => {
        const LAST = '77777777-7777-4777-8777-777777777777';
        openBot(S1);
        const sent = await queue();
        store.add({
          clientMessageId: 'held-1',
          tabId: TAB,
          sessionId: S1,
          content: 'not sent yet',
          isCommand: false,
          phase: 'held',
        });
        const reply = deferred<unknown>();
        rpcCall.mockReturnValue(reply.promise);
        const done = abortWithFollowUps(
          service,
          TestBed.inject(ClaudeRpcService),
          TAB,
          S1 as never,
          'stop-button',
        );
        rollOver();
        rollOver(NEXT, LAST);
        reply.resolve({
          success: true,
          data: {
            withdrawn: [{ clientMessageId: sent, tabId: TAB, content: 'next' }],
          },
        });
        await done;

        expect(restore.consume(LAST)).toBe('next\nnot sent yet');
        expect(restore.consume(NEXT)).toBeNull();
        expect(restore.consume(TAB)).toBeNull();
      });

      it('forgets the replacement tab when the restore after a Stop throws', () => {
        openBot(S1);
        service.beginStop(S1);
        rollOver();
        service.endStop(S1);
        jest.spyOn(restore, 'restore').mockImplementationOnce(() => {
          throw new Error('restore failed');
        });
        expect(() => service.restoreAfterStop(TAB, [], ['first'])).toThrow(
          'restore failed',
        );

        openBot(S1);
        service.restoreAfterStop(TAB, [], ['second']);
        expect(restore.consume(TAB)).toBe('second');
      });

      it('returns a message withdrawn during the move to the new composer', async () => {
        openBot(S1);
        const id = await queue();
        const reply = deferred<unknown>();
        rpcCall.mockReturnValue(reply.promise);
        const done = service.withdraw(
          { clientMessageId: id, tabId: TAB, sessionId: S1 },
          { restore: true },
        );
        rollOver();
        reply.resolve({ success: true, data: { withdrawn: true } });

        expect(await done).toBe(true);
        expect(restore.consume(NEXT)).toBe('next');
      });
    });

    it('returns the text without an error after Stop', async () => {
      const restored = jest.spyOn(restore, 'restore');
      openBot(S1);
      const id = await queue();
      snapshot({ queued: [run({ clientMessageId: id })] });
      patchTab(TAB, { lastTerminalReason: 'aborted_streaming' });
      snapshot();
      expect(restored).toHaveBeenCalledWith(TAB, ['next']);
      expect(showError).not.toHaveBeenCalled();
    });

    it('does not restore twice when the snapshot arrives before the withdraw reply', async () => {
      const restored = jest.spyOn(restore, 'restore');
      openBot(S1);
      const id = await queue();
      snapshot({ queued: [run({ clientMessageId: id })] });
      const reply = deferred<unknown>();
      rpcCall.mockReturnValue(reply.promise);
      const done = service.withdraw(
        { clientMessageId: id, tabId: TAB, sessionId: S1 },
        { restore: true },
      );
      snapshot();
      expect(store.get(id)).not.toBeNull();
      reply.resolve({ success: true, data: { withdrawn: true } });
      expect(await done).toBe(true);
      expect(restored).toHaveBeenCalledTimes(1);
      expect(showError).not.toHaveBeenCalled();
    });
  });
});
