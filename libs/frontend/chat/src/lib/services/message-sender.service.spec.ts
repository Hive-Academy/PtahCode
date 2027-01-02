/**
 * MessageSenderService specs — mediator that routes send/continue based on
 * whether the target tab already has a claudeSessionId.
 *
 * Coverage focuses on:
 *   - send(): validates & sanitizes, routes to startNewConversation when
 *     there is no session, to continueConversation when one exists
 *   - startNewConversation (happy path): auto-name, chat:start RPC payload
 *     including effective model/effort, user message appended
 *   - startNewConversation (RPC failure): marks loaded + failSession(), and
 *     removes the tab from the streaming set on BOTH pre-stream failure exits
 *     (structural rejection and throw) — TASK_2026_360 B1
 *   - startNewConversation (no workspace): still calls chat:start with
 *     workspacePath omitted so the backend can fall back to
 *     IWorkspaceProvider.getWorkspaceRoot() — fixes the bootstrap-restore
 *     race where Send was clicked before workspace info arrived
 *   - tabId option scopes to a non-active tab (canvas tile isolation)
 *
 * The full continueConversation path involves SessionManager state machine +
 * backend resume semantics — out of scope for this unit spec; covered by the
 * chat flow integration tests.
 */

import { TestBed } from '@angular/core/testing';
import { signal, computed } from '@angular/core';
import {
  ClaudeRpcService,
  EffortStateService,
  LoggingService,
  ModelStateService,
  PtahCliStateService,
  VSCodeService,
  AuthStateService,
  type AuthRequiredBanner,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import {
  CARRY_OVER_CHECK_FAILED_TEXT,
  FollowUpQueueBridgeSlot,
  MessageSenderService,
  SessionFolderUnavailableStore,
  SESSION_FOLDER_UNAVAILABLE_CODE,
  SESSION_FOLDER_UNAVAILABLE_TEXT,
} from './message-sender.service';
import {
  CARRY_OVER_BUSY_TEXT,
  CARRY_OVER_IN_FLIGHT_TEXT,
  CARRY_OVER_CHECK_TIMEOUT_MS,
  ProviderCarryOverService,
} from './provider-carry-over.service';
import { BACKGROUND_WORK_TEXT } from './chat-store/background-work';
import { PromptDeliveryStore } from './prompt-delivery.store';
import { UsageLimitNoticeStore } from './usage-limit-notice.store';
import { ProviderSessionResumeNoticeService } from './provider-session-resume-notice.service';
import { SessionAgentRosterService } from './session-agents/session-agent-roster.service';
import { UltracodeStateService } from './ultracode-state.service';
import { ActionBannerService } from './action-banner.service';
import { ComposerRestoreService } from './composer-restore.service';
import { FollowUpQueueService } from './chat-store/follow-up-queue.service';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { StreamViewportController } from './stream-viewport-controller.service';
import {
  ABORT_REASON_TAB_RESET,
  ABORT_REASON_SUPERSEDED,
  CommandCenterSendLockService,
  QueuedFollowUpStore,
  CHAT_DELEGATE_FIRST_PERSONA,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
  AgentMonitorStore,
  BackgroundAgentStore,
  BackgroundTaskStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import { MessageValidationService } from './message-validation.service';
import { BotTabSyncService } from './bot-tab-sync.service';
import type { TabState } from '@ptah-extension/chat-types';
import {
  CHAT_ADMISSION_RPC_MARGIN_MS,
  CLIENT_MESSAGE_ID_PATTERN,
  TabId,
  type ExecutionChatMessage,
  type InlineImageAttachment,
  type SessionId,
} from '@ptah-extension/shared';

/** Test tabs take plain-string ids: the brands (TabId, SessionId) are applied by the cast below. */
function makeTab(
  overrides: Omit<Partial<TabState>, 'id' | 'claudeSessionId'> & {
    id?: string;
    claudeSessionId?: string | null;
  } = {},
): TabState {
  return {
    id: 'tab-1',
    title: 'Session',
    name: 'New Chat',
    status: 'loaded',
    messages: [],
    streamingState: null,
    currentMessageId: null,
    claudeSessionId: null,
    titleOrigin: 'default',
    ...overrides,
  } as TabState;
}

describe('MessageSenderService', () => {
  let service: MessageSenderService;
  let tabsSignal: ReturnType<typeof signal<TabState[]>>;
  let activeTabIdSignal: ReturnType<typeof signal<string | null>>;
  let tabManager: {
    tabs: ReturnType<typeof computed<TabState[]>>;
    activeTabId: ReturnType<typeof computed<string | null>>;
    activeTab: ReturnType<typeof computed<TabState | null>>;
    createTab: jest.Mock;
    switchTab: jest.Mock;
    markTabStreaming: jest.Mock;
    markTabIdle: jest.Mock;
    isTabStreaming: jest.Mock;
    streamingTabIds: ReturnType<typeof signal<ReadonlySet<string>>>;
    backgroundTabsRevision: ReturnType<typeof signal<number>>;
    removedWorkspace$: ReturnType<typeof signal<string | null>>;
    activeTabStatus: ReturnType<typeof computed<TabState['status'] | null>>;
    findBackgroundTabsBySessionId: jest.Mock;
    // AbortController plumbing for tab-close → stream-cancel.
    sessionViewOnClose: jest.Mock;
    createAbortController: jest.Mock;
    getAbortSignal: jest.Mock;
    applyNewConversationStreaming: jest.Mock;
    setTabProvider: jest.Mock;
    appendUserMessageAndResetStreaming: jest.Mock;
    markLoaded: jest.Mock;
    setLastTerminalReason: jest.Mock;
    markStreaming: jest.Mock;
    markResuming: jest.Mock;
    setStatus: jest.Mock;
    detachSessionAndMarkLoaded: jest.Mock;
    attachSession: jest.Mock;
    setMessages: jest.Mock;
    consumeFirstMessagePreamble: jest.Mock;
    setFirstMessagePreamble: jest.Mock;
    findTabByIdAcrossWorkspaces: jest.Mock;
    onTabClosed: jest.Mock;
    activeWorkspacePath: string | null;
  };
  /** Tabs parked in a NON-active workspace — absent from `tabs()` by design. */
  let backgroundTabsSignal: ReturnType<typeof signal<TabState[]>>;
  /**
   * Models `TabManagerService._streamingTabIds` (tab-manager.service.ts:157) —
   * the spinner/send-vs-queue set. It is a SEPARATE store from `TabState.status`:
   * `markLoaded` writes status alone (`:1104`) and only `markTabIdle` (`:2344`)
   * or `applyTurnState` (`:1197`) removes a tab from it. Modelling it here lets
   * the failure specs assert the set itself rather than a call count.
   */
  let streamingTabIds: Set<string>;
  let streamingTabIdsSignal: ReturnType<typeof signal<ReadonlySet<string>>>;
  let backgroundTabsRevisionSignal: ReturnType<typeof signal<number>>;
  let removedWorkspaceSignal: ReturnType<typeof signal<string | null>>;
  let streamTiers: Map<string, 'focused' | 'visible' | 'hidden'>;
  let sessionManager: jest.Mocked<
    Pick<
      SessionManager,
      'setStatus' | 'setSessionId' | 'clearNodeMaps' | 'failSession'
    >
  >;
  let validator: jest.Mocked<
    Pick<MessageValidationService, 'validate' | 'sanitize'>
  >;
  let rpcCall: jest.Mock;
  let refreshConversation: jest.Mock;
  let recordBoundary: jest.Mock;
  let removeBoundary: jest.Mock;
  let retirePendingPrompt: jest.Mock;
  let flagAuthRequired: jest.Mock;
  let authBanner: ReturnType<typeof signal<AuthRequiredBanner | null>>;
  let activeProvider: ReturnType<typeof signal<string | null>>;
  let selectedPtahCliAgent: ReturnType<typeof signal<string | null>>;
  let vscodeConfig: jest.Mock;
  let consoleWarn: jest.SpyInstance;
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    tabsSignal = signal<TabState[]>([makeTab({ id: 'tab-1' })]);
    activeTabIdSignal = signal<string | null>('tab-1');
    backgroundTabsSignal = signal<TabState[]>([]);
    streamingTabIds = new Set<string>();
    streamingTabIdsSignal = signal<ReadonlySet<string>>(new Set());
    backgroundTabsRevisionSignal = signal(0);
    removedWorkspaceSignal = signal<string | null>(null);
    streamTiers = new Map();

    const applyPatch = (tabId: string, patch: Partial<TabState>): void => {
      if (backgroundTabsSignal().some((t) => t.id === tabId)) {
        backgroundTabsSignal.update((tabs) =>
          tabs.map((t) =>
            t.id === tabId ? ({ ...t, ...patch } as TabState) : t,
          ),
        );
        backgroundTabsRevisionSignal.update((n) => n + 1);
        return;
      }
      tabsSignal.update((tabs) =>
        tabs.map((t) =>
          t.id === tabId ? ({ ...t, ...patch } as TabState) : t,
        ),
      );
    };

    tabManager = {
      tabs: computed(() => tabsSignal()),
      activeTabId: computed(() => activeTabIdSignal()),
      activeTab: computed(
        () => tabsSignal().find((t) => t.id === activeTabIdSignal()) ?? null,
      ),
      activeTabStatus: computed(
        () =>
          tabsSignal().find((t) => t.id === activeTabIdSignal())?.status ??
          null,
      ),
      streamingTabIds: streamingTabIdsSignal,
      backgroundTabsRevision: backgroundTabsRevisionSignal,
      removedWorkspace$: removedWorkspaceSignal,
      findBackgroundTabsBySessionId: jest.fn((sessionId: string) =>
        backgroundTabsSignal().filter((t) => t.claudeSessionId === sessionId),
      ),
      createTab: jest.fn(() => 'tab-new'),
      switchTab: jest.fn(),
      markTabStreaming: jest.fn((tabId: string) => {
        streamingTabIds.add(tabId);
        streamingTabIdsSignal.set(new Set(streamingTabIds));
      }),
      markTabIdle: jest.fn((tabId: string) => {
        streamingTabIds.delete(tabId);
        streamingTabIdsSignal.set(new Set(streamingTabIds));
      }),
      isTabStreaming: jest.fn((tabId: string) => streamingTabIds.has(tabId)),
      consumeFirstMessagePreamble: jest.fn(() => null),
      setFirstMessagePreamble: jest.fn(),
      // Stub returns a real AbortSignal so the wireAbortDispatch listener
      // can attach without throwing.
      sessionViewOnClose: jest.fn((tabId: string, sessionId: string) => ({
        tabId,
        sessionId,
        stillDisplayed: false,
      })),
      createAbortController: jest.fn(() => new AbortController().signal),
      // No existing controller tracked by default; individual tests override
      // this to simulate an in-flight (still-tracked) AbortController.
      getAbortSignal: jest.fn(() => undefined),
      applyNewConversationStreaming: jest.fn((tabId: string) =>
        applyPatch(tabId, { status: 'streaming' }),
      ),
      setTabProvider: jest.fn((tabId: string, providerId: string | undefined) =>
        applyPatch(tabId, { providerId }),
      ),
      appendUserMessageAndResetStreaming: jest.fn(
        (tabId: string, messages: ExecutionChatMessage[]) =>
          applyPatch(tabId, {
            messages,
            currentMessageId: null,
            streamingState: null,
          }),
      ),
      setLastTerminalReason: jest.fn(
        (tabId: string, reason: TabState['lastTerminalReason']) =>
          applyPatch(tabId, { lastTerminalReason: reason }),
      ),
      markLoaded: jest.fn((tabId: string) =>
        applyPatch(tabId, { status: 'loaded' }),
      ),
      markStreaming: jest.fn((tabId: string) =>
        applyPatch(tabId, { status: 'streaming' }),
      ),
      markResuming: jest.fn((tabId: string) =>
        applyPatch(tabId, { status: 'resuming' }),
      ),
      setStatus: jest.fn((tabId: string, status: TabState['status']) =>
        applyPatch(tabId, { status }),
      ),
      detachSessionAndMarkLoaded: jest.fn((tabId: string) =>
        applyPatch(tabId, { claudeSessionId: null, status: 'loaded' }),
      ),
      attachSession: jest.fn((tabId: string, sessionId: string) =>
        applyPatch(tabId, { claudeSessionId: sessionId as SessionId }),
      ),
      setMessages: jest.fn((tabId: string, messages: ExecutionChatMessage[]) =>
        applyPatch(tabId, { messages }),
      ),
      // Mirrors production: resolves the ACTIVE workspace and every background
      // partition, unlike `tabs()`.
      findTabByIdAcrossWorkspaces: jest.fn((tabId: string) => {
        const active = tabsSignal().find((t) => t.id === tabId);
        if (active) return { tab: active, workspacePath: 'D:/repo' };
        const background = backgroundTabsSignal().find((t) => t.id === tabId);
        return background
          ? { tab: background, workspacePath: 'D:/other-repo' }
          : null;
      }),
      onTabClosed: jest.fn(() => () => undefined),
      activeWorkspacePath: 'D:/repo',
    };

    sessionManager = {
      setStatus: jest.fn(),
      setSessionId: jest.fn(),
      clearNodeMaps: jest.fn(),
      failSession: jest.fn(),
    } as jest.Mocked<
      Pick<
        SessionManager,
        'setStatus' | 'setSessionId' | 'clearNodeMaps' | 'failSession'
      >
    >;

    validator = {
      validate: jest.fn(() => ({ valid: true })),
      sanitize: jest.fn((s: string) => s.trim()),
    } as unknown as jest.Mocked<
      Pick<MessageValidationService, 'validate' | 'sanitize'>
    >;

    rpcCall = jest.fn();
    refreshConversation = jest.fn().mockResolvedValue(undefined);
    recordBoundary = jest.fn();
    removeBoundary = jest.fn();
    retirePendingPrompt = jest.fn();
    flagAuthRequired = jest.fn(() => 1);
    authBanner = signal<AuthRequiredBanner | null>(null);
    activeProvider = signal<string | null>('anthropic');
    selectedPtahCliAgent = signal<string | null>(null);
    vscodeConfig = jest.fn(() => ({ workspaceRoot: 'D:/repo' }));

    consoleWarn = jest.spyOn(console, 'warn').mockImplementation();
    consoleError = jest.spyOn(console, 'error').mockImplementation();

    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        SessionAgentRosterService,
        {
          provide: AgentMonitorStore,
          useValue: { subagents: signal(new Map()), agents: signal([]) },
        },
        { provide: BackgroundAgentStore, useValue: { agents: signal([]) } },
        {
          provide: PermissionHandlerService,
          useValue: {
            routingTargetRevision: signal(0),
            permissionRequests: signal([]),
            questionRequests: signal([]),
            targetTabsFor: jest.fn(() => []),
          },
        },
        {
          provide: StreamViewportController,
          useValue: {
            tierFor: (tabId: string) => streamTiers.get(tabId) ?? 'focused',
          },
        },
        { provide: TabManagerService, useValue: tabManager },
        { provide: SessionManager, useValue: sessionManager },
        {
          provide: StreamingHandlerService,
          useValue: {
            recordUserPromptBoundary: recordBoundary,
            removeUserPromptBoundary: removeBoundary,
            retirePendingPrompt,
          },
        },
        { provide: MessageValidationService, useValue: validator },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        { provide: BotTabSyncService, useValue: { refreshConversation } },
        {
          provide: VSCodeService,
          useValue: { config: vscodeConfig, postMessage: jest.fn() },
        },
        {
          provide: ModelStateService,
          useValue: {
            currentModel: jest.fn(() => 'claude-opus-4'),
            availableModels: jest.fn(() => [
              { id: 'claude-opus-4', name: 'Claude Opus 4', isSelected: true },
            ]),
          },
        },
        {
          provide: EffortStateService,
          // Stateful like the real service: a successful write is readable back, which
          // UltracodeStateService.enable()/disable() check before reporting success.
          useValue: (() => {
            let effort: string | undefined = 'medium';
            return {
              currentEffort: jest.fn(() => effort),
              setEffort: jest.fn(async (next: string | undefined) => {
                effort = next;
                return true;
              }),
            };
          })(),
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: selectedPtahCliAgent },
        },
        {
          provide: AuthStateService,
          // The banner and active-provider signals are read by the real
          // ProviderCarryOverService and the `/compact` fail-closed rule.
          useValue: {
            flagAuthRequired,
            authRequiredBanner: authBanner,
            activeProviderId: activeProvider,
            persistedAuthMethod: signal('apiKey'),
            isLoading: signal(false),
            clearAuthRequiredBanner: jest.fn(),
          },
        },
      ],
    });
    service = TestBed.inject(MessageSenderService);
    TestBed.inject(FollowUpQueueService);
  });

  afterEach(() => {
    consoleWarn.mockRestore();
    consoleError.mockRestore();
    TestBed.resetTestingModule();
  });

  describe('send', () => {
    it('warns and skips on invalid content', async () => {
      validator.validate.mockReturnValue({ valid: false, reason: 'empty' });
      const outcome = await service.send('');
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('Invalid message content'),
      );
      expect(rpcCall).not.toHaveBeenCalled();
      // No bubble holds the text: the composer must keep the draft.
      expect(outcome).toEqual({
        success: false,
        error: 'empty',
        keepDraft: true,
        attachmentsNeverAdmitted: true,
      });
    });

    it('routes to startNewConversation when no session exists', async () => {
      rpcCall.mockResolvedValue({ success: true });
      await service.send('hello');
      const message =
        tabManager.appendUserMessageAndResetStreaming.mock.calls[0]?.[1]?.at(
          -1,
        ) as ExecutionChatMessage;
      // The host refuses the first turn if this id leaves the shared format.
      expect(message.id).toMatch(CLIENT_MESSAGE_ID_PATTERN);
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:start',
        expect.objectContaining({
          prompt: 'hello',
          clientMessageId: message.id,
        }),
        // Third arg is RpcCallOptions with abort signal.
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('routes to continueConversation when claudeSessionId is set', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      // session:validate must return exists: true to actually reach chat:continue.
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('hello again');

      const startCalled = rpcCall.mock.calls.some((c) => c[0] === 'chat:start');
      const continueCalled = rpcCall.mock.calls.some(
        (c) => c[0] === 'chat:continue',
      );
      expect(startCalled).toBe(false);
      expect(continueCalled).toBe(true);
      const bubble = tabsSignal()[0].messages.at(-1);
      const payload = rpcCall.mock.calls.find(
        (call) => call[0] === 'chat:continue',
      )?.[1];
      expect(payload.clientMessageId).toBe(bubble?.id);
      expect(retirePendingPrompt).toHaveBeenCalledWith('tab-1', bubble?.id);
    });

    it('keeps an enqueued continue pending until its echo or consuming terminal', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'session:validate'
            ? { success: true, data: { exists: true } }
            : { success: true, data: { success: true, enqueued: true } },
        ),
      );
      await service.send('queued', { tabId: 'tab-1' });
      expect(retirePendingPrompt).not.toHaveBeenCalled();
    });

    it('records the continued prompt as a boundary in the live tree', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : { success: true },
          ),
      );

      await service.send('sent mid-turn');

      const userMessage = tabsSignal()[0].messages.at(-1);
      expect(userMessage?.role).toBe('user');
      expect(recordBoundary).toHaveBeenCalledWith('tab-1', userMessage);
    });

    it('leaves a settled continue idle without starting a stream', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation((method: string): Promise<unknown> => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, settled: true },
        });
      });

      await expect(service.send('/compact')).resolves.toEqual({
        success: true,
        settled: true,
      });

      expect(tabsSignal()[0].status).toBe('loaded');
      expect(streamingTabIds.has('tab-1')).toBe(false);
      expect(tabManager.markStreaming).not.toHaveBeenCalled();
      expect(tabManager.markTabStreaming).not.toHaveBeenCalled();
      expect(tabManager.markTabIdle).toHaveBeenCalledWith('tab-1');
      expect(sessionManager.setStatus).toHaveBeenLastCalledWith('loaded');
      expect(removeBoundary).toHaveBeenCalledWith(
        'tab-1',
        tabsSignal()[0].messages.at(-1)?.id,
      );
    });

    it('starts streaming for a normal successful continue', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation((method: string): Promise<unknown> => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        return Promise.resolve({ success: true, data: { success: true } });
      });

      await expect(service.send('hello again')).resolves.toEqual({
        success: true,
      });

      expect(tabsSignal()[0].status).toBe('streaming');
      expect(streamingTabIds.has('tab-1')).toBe(true);
      expect(tabManager.markTabStreaming).toHaveBeenCalledWith('tab-1');
      expect(sessionManager.setStatus).toHaveBeenLastCalledWith('streaming');
      expect(removeBoundary).not.toHaveBeenCalled();
    });

    it('asks for idle-only admission only when the caller opts in', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation((method: string): Promise<unknown> =>
        Promise.resolve(
          method === 'session:validate'
            ? { success: true, data: { exists: true } }
            : { success: true, data: { success: true } },
        ),
      );
      await service.send('hello', { tabId: 'tab-1', idleOnly: true });
      const payload = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      )?.[1];
      expect(payload.admission).toBe('require-idle');

      rpcCall.mockClear();
      await service.send('direct', { tabId: 'tab-1' });
      const direct = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      )?.[1];
      expect(direct).not.toHaveProperty('admission');
      expect(payload.queueIntent).toBeUndefined();
    });

    it('checks a budget advisory after validation and sends it with require-idle', async () => {
      const sessionId = 'sess-X' as SessionId;
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: sessionId })]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:validate'
          ? { success: true, data: { exists: true } }
          : { success: true, data: { success: true } },
      );
      const check = jest.fn(async () => {
        expect(rpcCall.mock.calls.map(([method]) => method)).toContain(
          'session:validate',
        );
        expect(rpcCall.mock.calls.map(([method]) => method)).not.toContain(
          'chat:continue',
        );
        return false;
      });
      const content = 'The session budget is advisory.';
      expect(
        await service.sendBudgetAdvisory(content, 'tab-1', sessionId, check),
      ).toEqual({ success: false, advisoryDeferred: true });
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(rpcCall.mock.calls.map(([method]) => method)).not.toContain(
        'chat:continue',
      );

      check.mockResolvedValueOnce(true);
      await service.sendBudgetAdvisory(content, 'tab-1', sessionId, check);
      const payload = rpcCall.mock.calls.find(
        ([method]) => method === 'chat:continue',
      )?.[1];
      expect(payload).toEqual(
        expect.objectContaining({
          prompt: content,
          origin: 'generated',
          sessionId,
          admission: 'require-idle',
        }),
      );
      expect(payload).not.toHaveProperty('queueIntent');
    });

    it.each([true, false])(
      'passes only explicit handoff non-admission proof (%s)',
      async (proved) => {
        tabsSignal.set([
          makeTab({ id: 'tab-1', claudeSessionId: 'sess-X', status: 'loaded' }),
        ]);
        rpcCall.mockImplementation(async (method: string) =>
          method === 'session:validate'
            ? rpcSuccess({ exists: true })
            : rpcSuccess({
                success: false,
                errorCode: 'HANDOFF_WORK_RUNNING',
                ...(proved ? { attachmentsNeverAdmitted: true } : {}),
              }),
        );
        const outcome = await service.send('/session-handoff', {
          tabId: 'tab-1',
          files: ['ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        expect(outcome).toEqual(
          expect.objectContaining({
            success: false,
            errorCode: 'HANDOFF_WORK_RUNNING',
          }),
        );
        expect(
          'attachmentsNeverAdmitted' in outcome
            ? outcome.attachmentsNeverAdmitted
            : undefined,
        ).toBe(proved ? true : undefined);
      },
    );

    it.each(['TURN_IN_FLIGHT', 'HANDOFF_WORK_RUNNING'])(
      'withdraws the bubble and keeps the tab status on %s',
      async (errorCode) => {
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            status: 'awaiting-background',
          }),
        ]);
        rpcCall.mockImplementation((method: string): Promise<unknown> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : {
                  success: true,
                  data: { success: false, errorCode, error: 'busy' },
                },
          ),
        );

        const outcome = await service.send('late', {
          tabId: 'tab-1',
          idleOnly: true,
        });

        expect(outcome).toEqual(
          errorCode === 'TURN_IN_FLIGHT'
            ? { success: false, turnInFlight: true }
            : { success: false, errorCode, error: 'busy' },
        );
        expect(tabsSignal()[0].messages).toEqual([]);
        expect(tabsSignal()[0].status).toBe('awaiting-background');
        expect(removeBoundary).toHaveBeenCalled();
        expect(tabManager.markLoaded).not.toHaveBeenCalled();
        expect(tabManager.markTabIdle).not.toHaveBeenCalled();
        expect(sessionManager.setStatus).toHaveBeenLastCalledWith(
          'awaiting-background',
        );
      },
    );

    it('keeps a newer turn status that arrived while the refused send was in flight', async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1', claudeSessionId: 'sess-X', status: 'loaded' }),
      ]);
      rpcCall.mockImplementation((method: string): Promise<unknown> => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        // A turn_state for the running turn lands before the refusal.
        tabManager.markStreaming('tab-1');
        return Promise.resolve({
          success: true,
          data: { success: false, errorCode: 'TURN_IN_FLIGHT' },
        });
      });

      await service.send('late', { tabId: 'tab-1', idleOnly: true });

      expect(tabsSignal()[0].status).toBe('streaming');
      expect(tabsSignal()[0].messages).toEqual([]);
    });

    it('refuses idleOnly sends with turnInFlight before any enqueue when start is pending, follow-ups are pending, or turn is running', async () => {
      const store = TestBed.inject(QueuedFollowUpStore);

      // 1. Initial start pending (no session bound yet).
      let finishStart: (value: unknown) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      const firstStart = service.send('initial', { tabId: 'tab-1' });
      await Promise.resolve();
      const idleDuringStart = await service.send('idle during start', {
        tabId: 'tab-1',
        idleOnly: true,
      });
      expect(idleDuringStart).toEqual({ success: false, turnInFlight: true });
      expect(store.forTab('tab-1')).toEqual([]);
      expect(
        rpcCall.mock.calls.filter(([m]) => m === 'chat:start'),
      ).toHaveLength(1);
      finishStart({ success: true, data: { success: true } });
      await firstStart;

      // 2. Bound tab is running (streaming).
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'streaming',
        }),
      ]);
      const idleDuringStream = await service.send('idle during stream', {
        tabId: 'tab-1',
        idleOnly: true,
      });
      expect(idleDuringStream).toEqual({ success: false, turnInFlight: true });
      expect(store.forTab('tab-1')).toEqual([]);
      expect(
        rpcCall.mock.calls.filter(([m]) => m === 'chat:continue'),
      ).toHaveLength(0);

      // 3. Bound tab looks loaded, but has pending follow-ups in the store.
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'loaded',
        }),
      ]);
      store.add({
        clientMessageId: 'pending-1',
        tabId: 'tab-1',
        sessionId: 'sess-X',
        content: 'queued item',
        isCommand: false,
        phase: 'queued',
      });
      const idleWithPending = await service.send('idle with pending', {
        tabId: 'tab-1',
        idleOnly: true,
      });
      expect(idleWithPending).toEqual({ success: false, turnInFlight: true });
      expect(store.forTab('tab-1').map((e) => e.clientMessageId)).toEqual([
        'pending-1',
      ]);
      expect(
        rpcCall.mock.calls.filter(([m]) => m === 'chat:continue'),
      ).toHaveLength(0);
    });

    it('uses fixed user text in the abandoned-start banner and keeps raw error.message in logger only', async () => {
      const actionBanner = TestBed.inject(ActionBannerService);
      const logging = TestBed.inject(LoggingService);
      const showErrorSpy = jest.spyOn(actionBanner, 'showError');
      const warnSpy = jest.spyOn(logging, 'warn');

      let rejectStart: (err: unknown) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectStart = reject;
          }),
      );

      const first = service.send('initial prompt', { tabId: 'tab-1' });
      await Promise.resolve();
      const held = await service.send('held follow up', { tabId: 'tab-1' });
      expect(held.queued).toBeDefined();

      const rawDetail = 'ECONNREFUSED 127.0.0.1:9999 internal socket trace';
      rejectStart(new Error(rawDetail));
      await expect(first).rejects.toThrow(rawDetail);

      expect(showErrorSpy).toHaveBeenCalledTimes(1);
      const [bannerText] = showErrorSpy.mock.calls[0];
      expect(bannerText).toBe(
        'A queued message was not sent. It is back in the composer.',
      );
      expect(bannerText).not.toContain(rawDetail);
      expect(consoleError).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        'FollowUpQueueService',
        'held start abandoned',
        expect.objectContaining({ tabId: 'tab-1', error: rawDetail }),
      );
    });

    describe('a continue whose prompt never reaches the backend', () => {
      /** `chat:continue` resolves to `continueResult`, or rejects with it. */
      const failContinue = (continueResult: unknown, reject = false): void => {
        rpcCall.mockImplementation((method: string): Promise<unknown> => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          if (method === 'chat:continue') {
            return reject
              ? Promise.reject(continueResult)
              : Promise.resolve(continueResult);
          }
          return Promise.resolve({ success: true });
        });
      };

      /** The bubble the send recorded as a boundary. */
      const recordedBubbleId = (): string =>
        (recordBoundary.mock.calls[0][1] as ExecutionChatMessage).id;

      beforeEach(() => {
        tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      });

      it('removes the boundary but keeps the bubble when chat:continue is rejected', async () => {
        failContinue({ success: false, error: 'turn rejected' });

        const outcome = await service.send('follow up', { tabId: 'tab-1' });

        expect(outcome).toEqual(expect.objectContaining({ success: false }));
        expect(removeBoundary).toHaveBeenCalledWith(
          'tab-1',
          recordedBubbleId(),
        );
        expect(tabsSignal()[0].messages.map((m) => m.id)).toEqual([
          recordedBubbleId(),
        ]);
      });

      it('records a usage limit that refuses the send', async () => {
        const limits = TestBed.inject(UsageLimitNoticeStore);
        failContinue({ success: false, error: 'turn rejected' });
        await service.send('follow up', { tabId: 'tab-1' });
        expect(limits.noticeKey(tabsSignal()[0], 'claude-cli')).toBeNull();

        failContinue({
          success: true,
          data: { success: false, error: 'Usage limit reached.' },
        });
        await service.send('follow up again', { tabId: 'tab-1' });
        expect(limits.noticeKey(tabsSignal()[0], 'claude-cli')).not.toBeNull();
      });

      it('raises the resume-failed notice for the tab when a provider session cannot be reopened', async () => {
        const notices = TestBed.inject(ProviderSessionResumeNoticeService);
        const flag = jest.spyOn(notices, 'flagIfResumeFailed');
        failContinue({
          success: true,
          data: {
            success: false,
            errorCode: 'PROVIDER_SESSION_RESUME_FAILED',
            error: 'The provider could not reopen this conversation.',
          },
        });

        const outcome = await service.send('follow up', { tabId: 'tab-1' });

        expect(outcome).toEqual({
          success: false,
          error:
            'The provider could not reopen this conversation. Start a new session to continue.',
        });
        expect(flag).toHaveBeenCalledWith(
          'PROVIDER_SESSION_RESUME_FAILED',
          'tab-1',
          'sess-X',
        );
      });

      it('removes the boundary but keeps the bubble when chat:continue throws', async () => {
        failContinue(new Error('socket closed'), true);

        await service.send('follow up', { tabId: 'tab-1' });

        expect(removeBoundary).toHaveBeenCalledWith(
          'tab-1',
          recordedBubbleId(),
        );
        expect(tabsSignal()[0].messages.map((m) => m.id)).toEqual([
          recordedBubbleId(),
        ]);
      });

      it('returns no error code for any other rejection', async () => {
        failContinue({
          success: true,
          data: { success: false, errorCode: 'AUTH_REQUIRED', error: 'auth' },
        });

        const outcome = await service.send('follow up', { tabId: 'tab-1' });

        expect(outcome).toEqual({ success: false, error: 'auth' });
      });

      it('logs a refused continue at error', async () => {
        failContinue({ success: false, error: 'turn rejected' });

        await service.send('follow up', { tabId: 'tab-1' });

        expect(consoleError).toHaveBeenCalledWith(
          '[MessageSender] Failed to continue chat:',
          'turn rejected',
        );
      });
    });

    it('uses the options.tabId to target a non-active tab (canvas tile isolation)', async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1' }),
        makeTab({ id: 'tile-7', claudeSessionId: 'sess-T' }),
      ]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('ping', { tabId: 'tile-7' });

      // Should route to continue (tile-7 has a session), not start.
      expect(rpcCall.mock.calls.some((c) => c[0] === 'chat:continue')).toBe(
        true,
      );
    });

    it('appends the bubble to a BACKGROUND-workspace tab, not the active one (TASK_2026_382 W4)', async () => {
      const activeMsg = {
        id: 'active-msg',
        role: 'user',
        rawContent: 'active transcript',
        timestamp: 1,
      } as unknown as ExecutionChatMessage;
      const bgMsg = {
        id: 'bg-msg',
        role: 'user',
        rawContent: 'background transcript',
        timestamp: 1,
      } as unknown as ExecutionChatMessage;
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-ACTIVE',
          messages: [activeMsg],
        }),
      ]);
      // Lives in another workspace, so `tabs()` cannot see it.
      backgroundTabsSignal.set([
        makeTab({
          id: 'tab-bg',
          claudeSessionId: 'sess-BG',
          messages: [bgMsg],
        }),
      ]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('hello background', { tabId: 'tab-bg' });

      // The background tab's OWN session was continued…
      const continueCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      );
      expect(continueCall?.[1]).toEqual(
        expect.objectContaining({ sessionId: 'sess-BG', tabId: 'tab-bg' }),
      );

      // …and the bubble was appended to the BACKGROUND tab's transcript, on top
      // of its own history. Before the fix this wrote the ACTIVE tab's messages
      // (`active-msg`) over the background tab.
      const setMessagesCall = tabManager.setMessages.mock.calls.at(-1);
      expect(setMessagesCall?.[0]).toBe('tab-bg');
      const written = setMessagesCall?.[1] as ExecutionChatMessage[];
      expect(written.map((m) => m.id)).toContain('bg-msg');
      expect(written.map((m) => m.id)).not.toContain('active-msg');
      expect(written.at(-1)?.rawContent).toBe('hello background');
    });

    it("validates and continues a background tab's session against ITS workspace, not the active one", async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1', claudeSessionId: 'sess-ACTIVE' }),
      ]);
      backgroundTabsSignal.set([
        makeTab({ id: 'tab-bg', claudeSessionId: 'sess-BG' }),
      ]);
      rpcCall.mockImplementation(
        (
          method: string,
          payload: { workspacePath?: string },
        ): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'session:validate') {
            // The session file only exists under the background workspace.
            return Promise.resolve({
              success: true,
              data: { exists: payload.workspacePath === 'D:/other-repo' },
            });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('review feedback', { tabId: 'tab-bg' });

      const methods = rpcCall.mock.calls.map((c) => c[0]);
      expect(methods).not.toContain('chat:start');
      expect(tabManager.detachSessionAndMarkLoaded).not.toHaveBeenCalled();
      const validateCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'session:validate',
      );
      expect(validateCall?.[1]).toEqual(
        expect.objectContaining({
          sessionId: 'sess-BG',
          workspacePath: 'D:/other-repo',
        }),
      );
      const continueCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      );
      expect(continueCall?.[1]).toEqual(
        expect.objectContaining({
          sessionId: 'sess-BG',
          tabId: 'tab-bg',
          workspacePath: 'D:/other-repo',
        }),
      );
    });

    it('treats another spelling of the active workspace as the active workspace', async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1', claudeSessionId: 'sess-ACTIVE' }),
      ]);
      // Same folder, different separator, drive-letter case and trailing slash.
      tabManager.findTabByIdAcrossWorkspaces.mockImplementation(
        (tabId: string) => {
          const tab = tabsSignal().find((t) => t.id === tabId);
          return tab ? { tab, workspacePath: 'd:\\repo\\' } : null;
        },
      );
      rpcCall.mockResolvedValue({ success: true, data: { exists: true } });

      await service.send('review feedback', { tabId: 'tab-1' });

      const validateCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'session:validate',
      );
      // The host's configured root, not the tab's alternate spelling.
      expect(validateCall?.[1]).toEqual(
        expect.objectContaining({
          sessionId: 'sess-ACTIVE',
          workspacePath: 'D:/repo',
        }),
      );
    });
  });

  describe('model and effort of the sending tab', () => {
    const origin = {
      parentTabId: 'parent',
      parentSessionId: null,
      label: 'child',
      branch: 'b',
      worktreePath: 'w',
      startedAt: 1,
    };

    async function continuePayload(
      tab: TabState,
    ): Promise<Record<string, unknown>> {
      tabsSignal.set([tab]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : { success: true },
          ),
      );
      await service.send('next turn');
      return rpcCall.mock.calls.find((c) => c[0] === 'chat:continue')?.[1];
    }

    it('sends the model a parent pinned for a child, not the global model', async () => {
      const payload = await continuePayload(
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          agentOrigin: { ...origin, model: 'haiku', effort: 'high' },
        }),
      );
      expect(payload['model']).toBe('haiku');
      expect(payload['effort']).toBe('high');
    });

    it('sends the dropdown choice of that tab on the next turn', async () => {
      const payload = await continuePayload(
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          overrideModel: 'claude-opus-4',
          overrideEffort: 'low',
          agentOrigin: { ...origin, model: 'haiku', effort: 'high' },
        }),
      );
      expect(payload['model']).toBe('claude-opus-4');
      expect(payload['effort']).toBe('low');
    });

    it('falls back to the global model for a tab without a model of its own', async () => {
      const payload = await continuePayload(
        makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' }),
      );
      expect(payload['model']).toBe('claude-opus-4');
      expect(payload['effort']).toBe('medium');
    });
  });

  describe('startNewConversation happy path (via send)', () => {
    it('uses the captured workspace for chat:start after service readiness', async () => {
      rpcCall.mockResolvedValue({ success: true });
      vscodeConfig.mockReturnValue({ workspaceRoot: 'D:/other' });

      await service.send('First prompt', {
        tabId: 'tab-1',
        workspacePath: 'D:/captured',
      });

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:start',
        expect.objectContaining({ workspacePath: 'D:/captured' }),
        expect.anything(),
      );
    });
    it('starts a new background tab in ITS workspace, not the active one', async () => {
      rpcCall.mockResolvedValue({ success: true });
      backgroundTabsSignal.set([
        makeTab({ id: 'tab-bg', claudeSessionId: null }),
      ]);

      await service.send('First words', { tabId: 'tab-bg' });

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:start',
        expect.objectContaining({
          tabId: 'tab-bg',
          workspacePath: 'D:/other-repo',
        }),
        expect.anything(),
      );
    });
    it('clears node maps, transitions to streaming, and calls chat:start with model/effort', async () => {
      rpcCall.mockResolvedValue({ success: true });
      await service.send('Refactor auth to use Zod', {
        effort: 'high',
      });

      // TASK_2026_154 Wave 2: the node-map clear is SCOPED to the new
      // conversation's session id (a string arg), never a global wipe — a
      // global clearNodeMaps() would erase a session streaming in a background
      // workspace.
      expect(sessionManager.clearNodeMaps).toHaveBeenCalledWith(
        expect.any(String),
      );
      expect(sessionManager.setStatus).toHaveBeenCalledWith('streaming');
      expect(tabManager.markTabStreaming).toHaveBeenCalledWith('tab-1');

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:start',
        expect.objectContaining({
          prompt: 'Refactor auth to use Zod',
          tabId: 'tab-1',
          workspacePath: 'D:/repo',
          options: expect.objectContaining({
            model: 'claude-opus-4',
            effort: 'high',
          }),
        }),
        // Third arg is RpcCallOptions with abort signal.
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('sends the bounded first-message title to chat:start for a default tab', async () => {
      rpcCall.mockResolvedValue({ success: true });
      const prompt = 'Explain the new module boundaries in the monorepo';
      await service.send(prompt);

      const [, payload] = rpcCall.mock.calls.find(
        (call) => call[0] === 'chat:start',
      ) as [string, { name: string }];
      expect(payload.name).toBe('Explain the new module boundaries in…');
      expect(tabManager.applyNewConversationStreaming).toHaveBeenCalledWith(
        'tab-1',
      );
    });

    it('appends a user message with the raw content and files', async () => {
      rpcCall.mockResolvedValue({ success: true });
      await service.send('hello', { files: ['a.ts', 'b.ts'] });

      expect(
        tabManager.appendUserMessageAndResetStreaming,
      ).toHaveBeenCalledTimes(1);
      const [, msgs] = tabManager.appendUserMessageAndResetStreaming.mock
        .calls[0] as [string, ExecutionChatMessage[]];
      expect(msgs[0].role).toBe('user');
      expect(msgs[0].rawContent).toBe('hello');
      expect((msgs[0] as { files?: string[] }).files).toEqual(['a.ts', 'b.ts']);
    });

    it('on RPC failure marks the tab loaded and calls failSession', async () => {
      rpcCall.mockResolvedValue({ success: false, error: 'nope' });
      await service.send('hello');
      expect(sessionManager.failSession).toHaveBeenCalled();
      expect(tabManager.markLoaded).toHaveBeenCalledWith('tab-1');
    });

    /**
     * TASK_2026_360 B1 — the optimistic `markTabStreaming` at
     * message-sender.service.ts:377 fires BEFORE `chat:start`. A pre-stream
     * failure creates no broadcaster, so no backend `turn_state` and no
     * CHAT_ERROR can ever repair the spinner set; Stop cannot heal it either
     * (the tab never bound a `claudeSessionId`). The send path must therefore
     * pair its own optimistic write with `markTabIdle` on BOTH failure exits,
     * exactly as `continueConversation` already does (`:653`, `:669`).
     *
     * These assert the SET, not the call: `markLoaded` alone leaves the tab in
     * `_streamingTabIds`, which lights Stop and silently queues every later
     * message (`tab-manager.service.ts:150-156`, TASK_2026_382).
     */
    it('leaves no tab in the streaming set after a structural chat:start rejection', async () => {
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: false, error: 'AUTH_REQUIRED' },
      });

      await service.send('hello');

      expect(tabManager.markTabStreaming).toHaveBeenCalledWith('tab-1');
      expect(tabManager.markTabIdle).toHaveBeenCalledWith('tab-1');
      expect(tabManager.isTabStreaming('tab-1')).toBe(false);
    });

    it('marks a native start failure as an error for the session card and header', async () => {
      rpcCall.mockResolvedValue({
        success: false,
        errorCode: 'SESSION_ENDED',
        error: 'Codex chat could not start.',
      });
      await expect(service.send('hello')).resolves.toEqual({
        success: false,
        error: 'Codex chat could not start.',
      });
      expect(tabManager.setLastTerminalReason).toHaveBeenCalledWith(
        'tab-1',
        'api_error',
      );
      expect(tabManager.isTabStreaming('tab-1')).toBe(false);
    });

    it('settles a cancelled continue without logging or failing the session', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:validate'
          ? { success: true, data: { exists: true } }
          : { success: true, data: { success: false, cancelled: true } },
      );
      await expect(service.send('hello')).resolves.toEqual({
        success: false,
        cancelled: true,
      });
      expect(tabsSignal()[0].status).toBe('loaded');
      expect(streamingTabIds.has('tab-1')).toBe(false);
      expect(consoleError).not.toHaveBeenCalled();
      expect(sessionManager.failSession).not.toHaveBeenCalled();
    });

    it('leaves a settled compact failure to CHAT_ERROR without a second error or success state', async () => {
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          lastTerminalReason: 'api_error',
        }),
      ]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:validate'
          ? { success: true, data: { exists: true } }
          : {
              success: true,
              data: {
                success: false,
                settled: true,
                errorCode: 'CODEX_RUNTIME_FAILED',
              },
            },
      );

      await expect(service.send('/compact')).resolves.toEqual({
        success: false,
        errorAlreadyShown: true,
      });
      expect(consoleError).not.toHaveBeenCalled();
      expect(tabManager.markLoaded).not.toHaveBeenCalled();
      expect(tabManager.markStreaming).not.toHaveBeenCalled();
      expect(tabManager.setLastTerminalReason).not.toHaveBeenCalled();
      expect(removeBoundary).toHaveBeenCalled();
      expect(tabsSignal()[0].lastTerminalReason).toBe('api_error');
    });

    it('settles a cancelled start quietly, restores its preamble and leaves no failed chip', async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1', lastTerminalReason: 'completed' }),
      ]);
      tabManager.consumeFirstMessagePreamble.mockReturnValue('preamble');
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: false, cancelled: true },
      });

      await expect(service.send('hello')).resolves.toEqual({
        success: false,
        cancelled: true,
      });

      expect(tabManager.setFirstMessagePreamble).toHaveBeenCalledWith(
        'tab-1',
        'preamble',
      );
      expect(tabsSignal()[0].status).toBe('loaded');
      expect(streamingTabIds.has('tab-1')).toBe(false);
      expect(sessionManager.failSession).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
      expect(flagAuthRequired).not.toHaveBeenCalled();
      expect(tabsSignal()[0].lastTerminalReason).toBe('completed');
      expect(
        TestBed.inject(SessionAgentRosterService).roster('tab-1')[0].status,
      ).toBeNull();
    });

    describe.each(['outer', 'data'])('Codex failure code on %s', (location) => {
      it.each([
        [
          'CODEX_BUSY',
          'Codex is busy, try again when the current operation finishes',
        ],
        ['CODEX_UNSUPPORTED_OPTION', 'Unsupported Codex option: maxTurns'],
        ['CODEX_UNAVAILABLE', 'Codex chat could not start.'],
        ['CODEX_RUNTIME_FAILED', 'Codex chat could not start.'],
      ])(
        'maps %s and keeps the Orchestrator failed',
        async (errorCode, expected) => {
          const error = 'Unsupported Codex option: maxTurns';
          rpcCall.mockResolvedValue(
            location === 'outer'
              ? { success: false, errorCode, error }
              : { success: true, data: { success: false, errorCode, error } },
          );

          await expect(service.send('hello')).resolves.toEqual({
            success: false,
            error: expected,
          });
          expect(streamingTabIds.has('tab-1')).toBe(false);
          expect(
            TestBed.inject(SessionAgentRosterService).roster('tab-1')[0].status,
          ).toBe('failed');
        },
      );
    });

    describe.each(['outer', 'data'])(
      'provider-session failure code on %s',
      (location) => {
        it.each([
          [
            'PROVIDER_SESSION_BUSY',
            'The provider is busy, try again when the current operation finishes',
          ],
          [
            'PROVIDER_SESSION_LIMIT',
            'Too many provider sessions are open. Close one and try again.',
          ],
          [
            'PROVIDER_SESSION_UNAVAILABLE',
            'The provider is not connected. Reconnect and try again.',
          ],
          [
            'PROVIDER_SESSION_RUNTIME_FAILED',
            'The provider chat could not complete the request.',
          ],
          [
            'PROVIDER_SESSION_UNSUPPORTED_OPTION',
            'This chat provider does not support the "maxTurns" option.',
          ],
        ])('maps %s and marks the turn failed', async (errorCode, expected) => {
          const error =
            'This chat provider does not support the "maxTurns" option.';
          rpcCall.mockResolvedValue(
            location === 'outer'
              ? { success: false, errorCode, error }
              : { success: true, data: { success: false, errorCode, error } },
          );

          await expect(service.send('hello')).resolves.toEqual({
            success: false,
            error: expected,
          });
          expect(streamingTabIds.has('tab-1')).toBe(false);
          expect(tabsSignal()[0].lastTerminalReason).toBe('api_error');
        });
      },
    );

    it('leaves no tab in the streaming set after a transport-level chat:start failure', async () => {
      rpcCall.mockResolvedValue({ success: false, error: 'nope' });

      await service.send('hello');

      expect(tabManager.markTabIdle).toHaveBeenCalledWith('tab-1');
      expect(tabManager.isTabStreaming('tab-1')).toBe(false);
    });

    it('holds a second send while chat:start is in flight without calling chat:start twice, returns queued ref promptly, and delivers once after bind', async () => {
      let finishStart: (value: { success: boolean }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockResolvedValue({ success: true, data: { success: true } });

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      expect(service.isStartPending('tab-1')).toBe(false);

      const secondOutcome = await service.send('second', { tabId: 'tab-1' });
      expect(secondOutcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          ),
          tabId: 'tab-1',
          sessionId: null,
        },
      });
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);
      expect(followUpStore.forTab('tab-1')).toEqual([
        expect.objectContaining({
          tabId: 'tab-1',
          sessionId: null,
          content: 'second',
          phase: 'held',
        }),
      ]);

      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-bound' as SessionId,
        })),
      );
      finishStart({ success: true });
      TestBed.tick();
      await first;
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(service.isStartPending('tab-1')).toBe(false);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(continues).toHaveLength(1);
      expect(continues[0][1]).toEqual(
        expect.objectContaining({
          sessionId: 'sess-bound',
          tabId: 'tab-1',
          prompt: 'second',
          queueIntent: 'next-turn',
        }),
      );
      expect(followUpStore.forTab('tab-1')).toEqual([]);
    });

    it('holds a send arriving after chat:start resolved before claudeSessionId binds, then delivers once bound', async () => {
      rpcCall.mockResolvedValue({ success: true, data: { success: true } });

      await expect(service.send('first', { tabId: 'tab-1' })).resolves.toEqual({
        success: true,
      });
      const secondOutcome = await service.send('second', { tabId: 'tab-1' });
      expect(secondOutcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'tab-1',
          sessionId: null,
        },
      });
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);

      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-later' as SessionId,
        })),
      );
      TestBed.tick();
      for (let i = 0; i < 5; i++) await Promise.resolve();

      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(1);
    });

    it('keeps FIFO order when a third send arrives while start is still pending and never submits concurrently', async () => {
      let finishStart: (value: { success: boolean }) => void = () => undefined;
      let finishContinue1: (value: {
        success: boolean;
        data: { success: boolean; queueState: 'queued' };
      }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishContinue1 = resolve;
          }),
      );
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const first = service.send('first', { tabId: 'tab-1' });
      const secondOutcome = await service.send('second', { tabId: 'tab-1' });
      const thirdOutcome = await service.send('third', { tabId: 'tab-1' });

      expect(secondOutcome.success).toBe(true);
      expect(secondOutcome.queued?.tabId).toBe('tab-1');
      expect(thirdOutcome.success).toBe(true);
      expect(thirdOutcome.queued?.tabId).toBe('tab-1');

      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(followUpStore.forTab('tab-1').map((e) => e.content)).toEqual([
        'second',
        'third',
      ]);

      finishStart({ success: true });
      await first;
      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-fifo' as SessionId,
        })),
      );
      TestBed.tick();
      for (let i = 0; i < 5; i++) await Promise.resolve();

      // Only the first queued item is in flight; no concurrent submit of 'third'.
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(1);
      expect(
        followUpStore.forTab('tab-1').map((e) => [e.content, e.phase]),
      ).toEqual([
        ['second', 'submitting'],
        ['third', 'held'],
      ]);

      finishContinue1({
        success: true,
        data: { success: true, queueState: 'queued' },
      });
      for (let i = 0; i < 5; i++) await Promise.resolve();

      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(
        continues.map(([, p]) => (p as { prompt: string }).prompt),
      ).toEqual(['second', 'third']);
      expect(
        followUpStore.forTab('tab-1').map((e) => [e.content, e.phase]),
      ).toEqual([
        ['second', 'queued'],
        ['third', 'queued'],
      ]);
    });

    it('keeps strict FIFO order when composer (MessageDispatchService) and direct sender.send interleave during initial start', async () => {
      let finishStart: (value: { success: boolean }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      const dispatch = TestBed.inject(MessageDispatchService);
      const followUpStore = TestBed.inject(QueuedFollowUpStore);

      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const composerSecond = await dispatch.sendOrQueueMessage('composer-B', {
        tabId: 'tab-1',
      });
      const directThird = await service.send('direct-C', { tabId: 'tab-1' });
      const composerFourth = await dispatch.sendOrQueueMessage('composer-D', {
        tabId: 'tab-1',
      });

      expect(composerSecond.success).toBe(true);
      expect(directThird.success).toBe(true);
      expect(composerFourth.success).toBe(true);
      expect(followUpStore.forTab('tab-1').map((e) => e.content)).toEqual([
        'composer-B',
        'direct-C',
        'composer-D',
      ]);

      finishStart({ success: true });
      await first;
      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-mix' as SessionId,
        })),
      );
      TestBed.tick();
      for (let i = 0; i < 10; i++) await Promise.resolve();

      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(
        continues.map(([, p]) => (p as { prompt: string }).prompt),
      ).toEqual(['composer-B', 'direct-C', 'composer-D']);
    });

    it('holds a slash command once (never creating a duplicate entry), blocks later sends behind it, and drains when idle', async () => {
      let finishStart: (value: { success: boolean }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'session:validate'
            ? { success: true, data: { exists: true } }
            : { success: true, data: { success: true, queueState: 'queued' } },
        ),
      );

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const cmdOutcome = await service.send('/review', { tabId: 'tab-1' });
      const afterOutcome = await service.send('after-cmd', { tabId: 'tab-1' });

      expect(cmdOutcome.success).toBe(true);
      expect(afterOutcome.success).toBe(true);
      expect(followUpStore.forTab('tab-1').map((e) => e.content)).toEqual([
        '/review',
        'after-cmd',
      ]);

      // Bind while turn 1 is still streaming: neither command nor follow-up runs yet.
      finishStart({ success: true });
      await first;
      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-cmd' as SessionId,
        })),
      );
      TestBed.tick();
      for (let i = 0; i < 5; i++) await Promise.resolve();

      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);
      expect(followUpStore.forTab('tab-1')).toHaveLength(2);

      // Turn 1 goes idle: /review dispatches once (no duplicate store entry) and 'after-cmd' follows.
      tabManager.markLoaded('tab-1');
      tabManager.markTabIdle('tab-1');
      TestBed.tick();
      for (let i = 0; i < 10; i++) await Promise.resolve();

      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(continues).toHaveLength(2);
      expect(continues[0][1]).toEqual(
        expect.objectContaining({ prompt: '/review' }),
      );
      expect(continues[0][1]).not.toHaveProperty('queueIntent');
      expect(continues[1][1]).toEqual(
        expect.objectContaining({
          prompt: 'after-cmd',
          queueIntent: 'next-turn',
        }),
      );
    });

    it('runs a held slash command on a background tab even if the spinner set is stale (Finding 4)', async () => {
      const bgId = 'bg-tab' as TabState['id'];
      backgroundTabsSignal.set([makeTab({ id: bgId })]);
      streamTiers.set(bgId, 'hidden');

      let finishStart: (value: { success: boolean }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'session:validate'
            ? { success: true, data: { exists: true } }
            : { success: true, data: { success: true } },
        ),
      );

      const first = service.send('first', { tabId: bgId });
      await Promise.resolve();
      await service.send('/review', { tabId: bgId });

      finishStart({ success: true });
      await first;
      // Status becomes loaded with bound session, while markTabIdle is NOT called (stale spinner).
      backgroundTabsSignal.update((tabs) =>
        tabs.map((t) =>
          t.id === bgId
            ? ({
                ...t,
                status: 'loaded',
                claudeSessionId: 'sess-bg' as SessionId,
              } as TabState)
            : t,
        ),
      );
      backgroundTabsRevisionSignal.update((n) => n + 1);
      TestBed.tick();
      for (let i = 0; i < 10; i++) await Promise.resolve();

      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(continues).toHaveLength(1);
      expect(continues[0][1]).toEqual(
        expect.objectContaining({ tabId: bgId, prompt: '/review' }),
      );
    });

    it('recovers a held send when chat:continue times out via receipt lookup and reuses clientMessageId on unconfirmed resend (Finding 3)', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const SESS = '11111111-1111-4111-8111-111111111111' as SessionId;
        let finishStart: (value: { success: boolean }) => void = () =>
          undefined;
        rpcCall.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishStart = resolve;
            }),
        );

        const restore = TestBed.inject(ComposerRestoreService);
        const followUpStore = TestBed.inject(QueuedFollowUpStore);
        const first = service.send('first', { tabId: 'tab-1' });
        await Promise.resolve();
        const held = await service.send('second', {
          tabId: 'tab-1',
          files: ['D:/repo/a.ts'],
        });
        const originalId = held.queued?.clientMessageId;
        if (!originalId) throw new Error('Expected held clientMessageId');

        // First chat:continue times out, and all receipt lookups fail so it settles unconfirmed.
        rpcCall.mockImplementation((method: string) => {
          if (method === 'chat:continue') {
            return Promise.resolve({
              success: false,
              error: 'RPC timeout: chat:continue',
            });
          }
          if (method === 'chat:queued-list') {
            return Promise.reject(new Error('receipt offline'));
          }
          return Promise.resolve({ success: true, data: { success: true } });
        });

        finishStart({ success: true });
        await first;
        tabsSignal.update((tabs) =>
          tabs.map((tab) => ({ ...tab, claudeSessionId: SESS })),
        );
        TestBed.tick();
        for (let i = 0; i < 5; i++) await Promise.resolve();

        // Text & attachments are NOT restored prematurely while receipt is still being checked.
        expect(restore.pendingFor('tab-1')).toBeNull();
        expect(followUpStore.get(originalId)?.phase).toBe('submitting');

        for (const delay of [2000, 4000, 8000, 16000, 30000, 30000]) {
          jest.advanceTimersByTime(delay);
          for (let i = 0; i < 5; i++) await Promise.resolve();
        }

        // Unconfirmed after exhausting retries: restores both text and attachments.
        expect(restore.pendingFor('tab-1')).toBe('second');
        expect(
          restore.pendingAttachmentsFor('tab-1')?.files.map((f) => f.path),
        ).toEqual(['D:/repo/a.ts']);

        // Resending while queued reuses the same clientMessageId to prevent backend duplicates.
        rpcCall.mockResolvedValue({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
        const dispatch = TestBed.inject(MessageDispatchService);
        const resent = await dispatch.sendOrQueueMessage('second', {
          tabId: 'tab-1',
          files: ['D:/repo/a.ts'],
        });
        expect(resent.queued?.clientMessageId).toBe(originalId);
      } finally {
        jest.useRealTimers();
      }
    });

    it('restores held messages and attachments to draft and fails visibly when chat:start fails (never lost, never sent twice)', async () => {
      let finishStart: (value: {
        success: boolean;
        data?: { success: boolean; error?: string };
      }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const restore = TestBed.inject(ComposerRestoreService);
      const bannerSpy = jest.spyOn(
        TestBed.inject(ActionBannerService),
        'showError',
      );

      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const secondOutcome = await service.send('second', {
        tabId: 'tab-1',
        files: ['D:/repo/a.ts'],
      });
      const thirdOutcome = await service.send('third', { tabId: 'tab-1' });

      expect(secondOutcome.success).toBe(true);
      expect(secondOutcome.queued?.tabId).toBe('tab-1');
      expect(thirdOutcome.success).toBe(true);
      expect(thirdOutcome.queued?.tabId).toBe('tab-1');

      finishStart({
        success: true,
        data: { success: false, error: 'Start failed' },
      });
      await expect(first).resolves.toEqual({
        success: false,
        error: 'Start failed',
      });

      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);
      expect(followUpStore.forTab('tab-1')).toEqual([]);
      expect(restore.pendingFor('tab-1')).toBe('second\nthird');
      expect(
        restore.pendingAttachmentsFor('tab-1')?.files.map((f) => f.path),
      ).toEqual(['D:/repo/a.ts']);
      expect(bannerSpy).toHaveBeenCalledWith(
        'A queued message was not sent. It is back in the composer.',
        'tab-1',
      );

      // A retry after failure starts cleanly once again.
      rpcCall.mockResolvedValueOnce({ success: true });
      await expect(service.send('retry', { tabId: 'tab-1' })).resolves.toEqual({
        success: true,
      });
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(2);
    });

    it('restores held messages to draft when chat:start rejects', async () => {
      let rejectStart: (reason: Error) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectStart = reject;
          }),
      );

      const restore = TestBed.inject(ComposerRestoreService);
      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const secondOutcome = await service.send('second', { tabId: 'tab-1' });
      expect(secondOutcome.success).toBe(true);
      expect(secondOutcome.queued?.tabId).toBe('tab-1');

      rejectStart(new Error('AUTH_REQUIRED'));
      await expect(first).rejects.toThrow('AUTH_REQUIRED');
      expect(restore.pendingFor('tab-1')).toBe('second');
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);
    });

    it('restores held messages to draft without sending when chat:start is cancelled', async () => {
      let finishStart: (value: {
        success: boolean;
        data?: { cancelled: true };
      }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const restore = TestBed.inject(ComposerRestoreService);
      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const secondOutcome = await service.send('second', { tabId: 'tab-1' });
      expect(secondOutcome.success).toBe(true);
      expect(secondOutcome.queued?.tabId).toBe('tab-1');

      finishStart({ success: true, data: { cancelled: true } });
      await expect(first).resolves.toEqual({ success: false, cancelled: true });
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
      ).toHaveLength(1);
      expect(
        rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
      ).toHaveLength(0);
      expect(followUpStore.forTab('tab-1')).toEqual([]);
      expect(restore.pendingFor('tab-1')).toBe('second');
    });

    it('delivers pre-timeout held messages if session binds late during the timeout grace window, and drafts them if abandoned', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        let finishStart: (value: {
          success: boolean;
          error?: string;
        }) => void = () => undefined;
        rpcCall.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishStart = resolve;
            }),
        );
        const restore = TestBed.inject(ComposerRestoreService);

        const first = service.send('first', { tabId: 'tab-1' });
        await Promise.resolve();
        const secondOutcome = await service.send('second', { tabId: 'tab-1' });
        expect(secondOutcome.success).toBe(true);
        expect(secondOutcome.queued?.tabId).toBe('tab-1');

        finishStart({ success: false, error: 'RPC timeout: chat:start' });
        await expect(first).resolves.toEqual({
          success: false,
          error: 'Chat is still starting',
        });
        expect(service.isStartPending('tab-1')).toBe(true);
        // Post-timeout sends still keep the existing isStartPending behaviour.
        await expect(
          service.send('third', { tabId: 'tab-1' }),
        ).resolves.toEqual({
          success: false,
          error: 'Chat is still starting',
        });

        jest.advanceTimersByTime(CHAT_ADMISSION_RPC_MARGIN_MS);
        expect(restore.pendingFor('tab-1')).toBe('second');
        expect(
          rpcCall.mock.calls.filter(([method]) => method === 'chat:continue'),
        ).toHaveLength(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('restores text and attachments and does not send if a held send is withdrawn via FollowUpQueueService', async () => {
      let finishStart: (value: { success: boolean }) => void = () => undefined;
      rpcCall.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStart = resolve;
          }),
      );
      rpcCall.mockResolvedValue({ success: true, data: { success: true } });

      const followUps = TestBed.inject(FollowUpQueueService);
      const restore = TestBed.inject(ComposerRestoreService);
      const first = service.send('first', { tabId: 'tab-1' });
      await Promise.resolve();
      const secondOutcome = await service.send('second', {
        tabId: 'tab-1',
        files: ['D:/repo/withdrawn.ts'],
      });
      const thirdOutcome = await service.send('third', { tabId: 'tab-1' });

      if (!secondOutcome.queued) throw new Error('Expected second queued ref');
      if (!thirdOutcome.queued) throw new Error('Expected third queued ref');

      await expect(
        followUps.withdraw(secondOutcome.queued, { restore: true }),
      ).resolves.toBe(true);
      expect(restore.pendingFor('tab-1')).toBe('second');
      expect(
        restore.pendingAttachmentsFor('tab-1')?.files.map((f) => f.path),
      ).toEqual(['D:/repo/withdrawn.ts']);

      tabsSignal.update((tabs) =>
        tabs.map((tab) => ({
          ...tab,
          claudeSessionId: 'sess-ext' as SessionId,
        })),
      );
      finishStart({ success: true });
      TestBed.tick();
      await first;
      for (let i = 0; i < 5; i++) await Promise.resolve();

      const continues = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(continues).toHaveLength(1);
      expect(continues[0][1]).toEqual(
        expect.objectContaining({ prompt: 'third' }),
      );
    });

    it('keeps the start guard and starting state for a grace window after RPC timeout', async () => {
      rpcCall.mockResolvedValueOnce({
        success: false,
        error: 'RPC timeout: chat:start',
      });
      await expect(service.send('first')).resolves.toEqual({
        success: false,
        error: 'Chat is still starting',
      });
      expect(service.isStartPending('tab-1')).toBe(true);
      expect(tabManager.markTabIdle).not.toHaveBeenCalled();
      await expect(service.send('second')).resolves.toEqual({
        success: false,
        error: 'Chat is still starting',
      });
      expect(rpcCall).toHaveBeenCalledTimes(1);
    });

    it('returns the tab to idle when a timed-out start never binds a session', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const abandoned = jest.fn();
        service.onStartAbandoned(abandoned);
        rpcCall.mockResolvedValueOnce({
          success: false,
          error: 'RPC timeout: chat:start',
        });
        await service.send('first');
        expect(tabManager.markTabIdle).not.toHaveBeenCalled();
        jest.advanceTimersByTime(CHAT_ADMISSION_RPC_MARGIN_MS);
        expect(tabManager.markTabIdle).toHaveBeenCalledWith('tab-1');
        expect(abandoned).toHaveBeenCalledWith('tab-1');
        expect(service.isStartPending('tab-1')).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each(['poll', 'grace timer'])(
      'counts a timed-out start as delivered only once it binds late (%s)',
      async (via) => {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          const delivery = TestBed.inject(PromptDeliveryStore);
          rpcCall.mockResolvedValueOnce({
            success: false,
            error: 'RPC timeout: chat:start',
          });
          await service.send('first');
          const sent = tabsSignal()[0].messages[0].id;
          expect(service.isStartPending('tab-1')).toBe(true);
          expect(delivery.isDelivered(sent)).toBe(false);

          tabsSignal.update((tabs) =>
            tabs.map((tab) => ({ ...tab, claudeSessionId: 'sess-late' })),
          );
          if (via === 'poll') service.isStartPending('tab-1');
          else jest.advanceTimersByTime(CHAT_ADMISSION_RPC_MARGIN_MS);
          expect(delivery.isDelivered(sent)).toBe(true);
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('leaves no tab in the streaming set when chat:start throws', async () => {
      // AuthRequiredError raised inside sdkAdapter.startChatSession, before
      // streamEventsToWebview — no broadcaster exists to emit a terminal
      // turn_state. startNewConversation rethrows, so `send` rejects.
      const authError = new Error('AUTH_REQUIRED');
      rpcCall.mockRejectedValue(authError);

      await expect(service.send('hello')).rejects.toThrow('AUTH_REQUIRED');

      expect(tabManager.markTabStreaming).toHaveBeenCalledWith('tab-1');
      expect(tabManager.markTabIdle).toHaveBeenCalledWith('tab-1');
      expect(tabManager.isTabStreaming('tab-1')).toBe(false);
    });

    it('returns { success: true } on a started conversation (F-D2 contract)', async () => {
      rpcCall.mockResolvedValue({ success: true });
      await expect(service.send('hello')).resolves.toEqual({ success: true });
    });

    it('returns { success: false } on a structural chat:start failure (F-D2 contract)', async () => {
      // Transport OK, backend rejects the turn (data.success === false). The
      // send must report failure so the Tasks Start-flow bridge does not flip a
      // phantom `in_progress` transition.
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: false, error: 'AUTH_REQUIRED' },
      });
      await expect(service.send('hello')).resolves.toEqual({
        success: false,
        error: 'AUTH_REQUIRED',
      });
    });

    it('prepends a hidden first-message preamble to the backend prompt only', async () => {
      rpcCall.mockResolvedValue({ success: true });
      tabManager.consumeFirstMessagePreamble.mockReturnValueOnce(
        'COUNCIL FRAMING\nObjective:',
      );

      await service.send('compare the two designs');

      // Backend prompt carries the framing + the user's objective.
      const [, payload] = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:start',
      ) as [string, { prompt: string }];
      expect(payload['prompt']).toBe(
        'COUNCIL FRAMING\nObjective:\n\ncompare the two designs',
      );

      expect(payload).toHaveProperty('authoredText', 'compare the two designs');

      // The visible bubble stays the user's plain text — no framing leak.
      const [, msgs] = tabManager.appendUserMessageAndResetStreaming.mock
        .calls[0] as [string, ExecutionChatMessage[]];
      expect(msgs[0].rawContent).toBe('compare the two designs');
    });

    it('restores a consumed preamble when chat:start fails so retry sends it', async () => {
      let preamble: string | null = 'NEW PROJECT SEED';
      tabManager.consumeFirstMessagePreamble.mockImplementation(() => {
        const value = preamble;
        preamble = null;
        return value;
      });
      tabManager.setFirstMessagePreamble.mockImplementation(
        (_tabId: string, value: string) => {
          preamble = value;
        },
      );
      rpcCall.mockResolvedValueOnce({ success: false, error: 'offline' });
      rpcCall.mockResolvedValue({ success: true });
      await expect(service.send('Clinic scheduler')).resolves.toMatchObject({
        success: false,
      });
      expect(preamble).toBe('NEW PROJECT SEED');
      await service.send('Clinic scheduler');
      const starts = rpcCall.mock.calls.filter(
        (call) => call[0] === 'chat:start',
      );
      expect(starts).toHaveLength(2);
      expect(starts[1][1].prompt).toBe('NEW PROJECT SEED\n\nClinic scheduler');
    });

    it('sends the raw content as prompt when no preamble is set', async () => {
      rpcCall.mockResolvedValue({ success: true });
      // default mock returns null (no preamble)
      await service.send('plain question');

      const [, payload] = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:start',
      ) as [string, { prompt: string }];
      expect(payload['prompt']).toBe('plain question');
    });

    it('flags a re-auth banner when chat:start returns AUTH_REQUIRED', async () => {
      rpcCall.mockResolvedValue({
        success: true,
        data: {
          success: false,
          error: 'OpenAI Codex token has expired. Run `codex login`.',
          errorCode: 'AUTH_REQUIRED',
          providerId: 'openai-codex',
        },
      });

      await service.send('hello');

      expect(flagAuthRequired).toHaveBeenCalledWith(
        'openai-codex',
        expect.stringContaining('codex login'),
        undefined,
        'AUTH_REQUIRED',
      );
      // The send is treated as a failure so the spinner is released.
      expect(sessionManager.failSession).toHaveBeenCalled();
      expect(tabManager.markLoaded).toHaveBeenCalledWith('tab-1');
    });

    it('still calls chat:start with workspacePath omitted when workspace is empty (backend fallback)', async () => {
      // Bug fix: prior behavior silently dropped the user's message during
      // the bootstrap-restore race (Angular bootstrap → workspace:getInfo →
      // workspace:switch → updateWorkspaceRoot in electron-layout.service.ts).
      // The backend chat:start handler falls back to
      // IWorkspaceProvider.getWorkspaceRoot() when params.workspacePath is
      // missing, so the frontend must let the RPC through.
      vscodeConfig.mockReturnValue({ workspaceRoot: '' });
      rpcCall.mockResolvedValue({ success: true });

      await service.send('hello');

      // RPC must still be invoked — no silent bail-out.
      expect(rpcCall).toHaveBeenCalledTimes(1);
      const [method, payload] = rpcCall.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(method).toBe('chat:start');
      expect(payload['prompt']).toBe('hello');
      // workspacePath is either omitted entirely or explicitly undefined;
      // both forms let the backend resolve via IWorkspaceProvider.
      expect(payload['workspacePath']).toBeUndefined();
      // No "No workspace path" warning — that early-return was the bug.
      expect(consoleWarn).not.toHaveBeenCalledWith(
        expect.stringContaining('No workspace path'),
      );
    });
  });

  // TASK_2026_610 comp. 11 — the Electron webview renders `ptah-ui` fences as
  // live surfaces, so its sends carry the fence flag. VS Code omits the key
  // entirely: an absent optional reads as "no surfaces", and `false` would
  // carry the same meaning only by luck of the default.
  describe('ptahUiFence hint flag (chat:start / chat:continue params)', () => {
    /** Sets the host gate the sender reads (`vscodeService.isElectron`). */
    function setHost(host: 'electron' | 'vscode'): void {
      const vscodeStub = TestBed.inject(VSCodeService) as {
        isElectron?: boolean;
      };
      vscodeStub.isElectron = host === 'electron';
    }

    /**
     * The accepted start ended without binding a session. Until the sender
     * sees that, it holds the tab so a second chat:start never runs.
     */
    function endUnboundStart(): void {
      tabManager.markTabIdle('tab-1');
      tabsSignal.set([makeTab({ id: 'tab-1' })]);
      TestBed.tick();
    }

    function payloadOf(
      method: 'chat:start' | 'chat:continue',
    ): Record<string, unknown> {
      const call = rpcCall.mock.calls.find((c) => c[0] === method);
      if (!call) throw new Error(`No ${method} RPC was sent.`);
      return call[1] as Record<string, unknown>;
    }

    /** Session-bound tab + session:validate mock so `send` reaches chat:continue. */
    function bindSession(): void {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : { success: true },
          ),
      );
    }

    it('sends ptahUiFence: true on chat:start when the host is Electron', async () => {
      setHost('electron');
      rpcCall.mockResolvedValue({ success: true });
      await service.send('hello');
      expect(payloadOf('chat:start')['ptahUiFence']).toBe(true);
    });

    it('omits the ptahUiFence key on chat:start when the host is VS Code (absent, not false)', async () => {
      setHost('vscode');
      rpcCall.mockResolvedValue({ success: true });
      await service.send('hello');
      expect('ptahUiFence' in payloadOf('chat:start')).toBe(false);
    });

    it('sends ptahUiFence: true on chat:continue when the host is Electron', async () => {
      setHost('electron');
      bindSession();
      await service.send('hello again');
      expect(payloadOf('chat:continue')['ptahUiFence']).toBe(true);
    });

    it('omits the ptahUiFence key on chat:continue when the host is VS Code', async () => {
      setHost('vscode');
      bindSession();
      await service.send('hello again');
      expect('ptahUiFence' in payloadOf('chat:continue')).toBe(false);
    });

    it('sends delegateFirst and answer-first systemPrompt when tab.delegateFirst is toggled', async () => {
      rpcCall.mockResolvedValue({ success: true });
      tabsSignal.set([makeTab({ id: 'tab-1', delegateFirst: true })]);
      await service.send('build the feature');
      const startPayload = payloadOf('chat:start');
      expect(startPayload['delegateFirst']).toBe('delegate-first');
      expect(
        (startPayload['options'] as Record<string, unknown>)['systemPrompt'],
      ).toContain('give the read-back once');

      rpcCall.mockClear();
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          delegateFirst: false,
        }),
      ]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : { success: true },
          ),
      );
      await service.send('make a quick tweak');
      const continuePayload = payloadOf('chat:continue');
      expect(continuePayload['delegateFirst']).toBe('hands-on');
      expect('systemPrompt' in continuePayload).toBe(false);

      // Child/agent tabs never send chat delegateFirst overrides or persona
      rpcCall.mockClear();
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-child',
          isChildSession: true,
          delegateFirst: false,
        }),
      ]);
      await service.send('child turn');
      const childContinuePayload = payloadOf('chat:continue');
      expect('delegateFirst' in childContinuePayload).toBe(false);
      expect('systemPrompt' in childContinuePayload).toBe(false);
    });

    describe('Delegate first on a provider that does not support it', () => {
      const startSystemPrompt = (): unknown =>
        (payloadOf('chat:start')['options'] as Record<string, unknown>)[
          'systemPrompt'
        ];

      it.each([
        ['openai-codex', () => activeProvider.set('openai-codex')],
        ['a Ptah CLI agent', () => selectedPtahCliAgent.set('cli-agent-1')],
      ])(
        'starts a %s chat with no persona and clears the override with hands-on',
        async (_label, selectProvider) => {
          selectProvider();
          rpcCall.mockResolvedValue({ success: true });
          tabsSignal.set([makeTab({ id: 'tab-1', delegateFirst: true })]);
          await service.send('build the feature');
          expect(payloadOf('chat:start')['delegateFirst']).toBe('hands-on');
          expect(startSystemPrompt()).toBeUndefined();
          // The stored choice survives for a later switch back to Claude.
          expect(tabsSignal()[0].delegateFirst).toBe(true);
        },
      );

      it.each(['openai-codex', 'ptah-cli'])(
        'continues a %s chat with no persona and clears the override with hands-on',
        async (providerId) => {
          bindSession();
          tabsSignal.set([
            makeTab({
              id: 'tab-1',
              claudeSessionId: 'sess-X',
              providerId,
              delegateFirst: true,
            }),
          ]);
          await service.send('keep going');
          const payload = payloadOf('chat:continue');
          expect(payload['delegateFirst']).toBe('hands-on');
          expect('systemPrompt' in payload).toBe(false);
        },
      );

      it('sends nothing when the tab never turned Delegate first on', async () => {
        activeProvider.set('openai-codex');
        rpcCall.mockResolvedValue({ success: true });
        tabsSignal.set([makeTab({ id: 'tab-1', delegateFirst: false })]);
        await service.send('hello codex');
        expect('delegateFirst' in payloadOf('chat:start')).toBe(false);
        expect(startSystemPrompt()).toBeUndefined();
      });

      it('sends delegate-first and the persona again after a change back to Claude', async () => {
        activeProvider.set('openai-codex');
        rpcCall.mockResolvedValue({ success: true });
        tabsSignal.set([makeTab({ id: 'tab-1', delegateFirst: true })]);
        await service.send('on codex');
        expect(payloadOf('chat:start')['delegateFirst']).toBe('hands-on');

        endUnboundStart();
        rpcCall.mockClear();
        activeProvider.set('anthropic');
        tabsSignal.set([makeTab({ id: 'tab-1', delegateFirst: true })]);
        await service.send('on claude');
        expect(payloadOf('chat:start')['delegateFirst']).toBe('delegate-first');
        expect(startSystemPrompt()).toBe(CHAT_DELEGATE_FIRST_PERSONA);

        rpcCall.mockClear();
        bindSession();
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            providerId: 'anthropic',
            delegateFirst: true,
          }),
        ]);
        await service.send('continue on claude');
        const payload = payloadOf('chat:continue');
        expect(payload['delegateFirst']).toBe('delegate-first');
        expect(payload['systemPrompt']).toBe(CHAT_DELEGATE_FIRST_PERSONA);
      });

      it('keeps today’s behaviour for a bound tab with an unknown provider', async () => {
        bindSession();
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            delegateFirst: true,
          }),
        ]);
        await service.send('keep going');
        const payload = payloadOf('chat:continue');
        expect(payload['delegateFirst']).toBe('delegate-first');
        expect(payload['systemPrompt']).toBe(CHAT_DELEGATE_FIRST_PERSONA);
      });
    });

    it('records the tab provider on first send so non-SDK chats keep their provider once claudeSessionId attaches, and reverts on pre-stream failure', async () => {
      activeProvider.set('openai-codex');
      tabsSignal.set([makeTab({ id: 'tab-1' })]);
      rpcCall.mockResolvedValue({ success: true });

      await service.send('hello codex');

      expect(tabManager.setTabProvider).toHaveBeenCalledWith(
        'tab-1',
        'openai-codex',
      );
      expect(tabsSignal()[0].providerId).toBe('openai-codex');

      // Pi session
      endUnboundStart();
      tabManager.setTabProvider.mockClear();
      activeProvider.set('ptah-pi');
      tabsSignal.set([makeTab({ id: 'tab-1' })]);
      await service.send('hello pi');
      expect(tabManager.setTabProvider).toHaveBeenCalledWith(
        'tab-1',
        'ptah-pi',
      );

      // Ptah CLI agent overrides activeProviderId
      endUnboundStart();
      tabManager.setTabProvider.mockClear();
      activeProvider.set('anthropic');
      selectedPtahCliAgent.set('cli-agent-1');
      tabsSignal.set([makeTab({ id: 'tab-1' })]);
      await service.send('hello cli');
      expect(tabManager.setTabProvider).toHaveBeenCalledWith(
        'tab-1',
        'ptah-cli',
      );

      // Pre-stream rejection before any claudeSessionId binds clears the tentative provider
      endUnboundStart();
      selectedPtahCliAgent.set(null);
      activeProvider.set('openai-codex');
      tabManager.setTabProvider.mockClear();
      tabsSignal.set([makeTab({ id: 'tab-1' })]);
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: false, error: 'AUTH_REQUIRED' },
      });
      await service.send('failed start');
      expect(tabManager.setTabProvider.mock.calls).toEqual([
        ['tab-1', 'openai-codex'],
        ['tab-1', undefined],
      ]);
      expect(tabsSignal()[0].providerId).toBeUndefined();
    });

    it('replaces a stale provider on an unbound tab (detach-then-restart) with the active provider', async () => {
      activeProvider.set('anthropic');
      tabsSignal.set([makeTab({ id: 'tab-1', providerId: 'openai-codex' })]);
      rpcCall.mockResolvedValue({ success: true });

      await service.send('hello claude');

      expect(tabManager.setTabProvider.mock.calls).toEqual([
        ['tab-1', 'anthropic'],
      ]);
      expect(tabsSignal()[0].providerId).toBe('anthropic');
    });

    it('clears a stale provider on an unbound tab when the new start has no provider', async () => {
      activeProvider.set(null);
      tabsSignal.set([makeTab({ id: 'tab-1', providerId: 'openai-codex' })]);
      rpcCall.mockResolvedValue({ success: true });

      await service.send('hello');

      expect(tabManager.setTabProvider.mock.calls).toEqual([
        ['tab-1', undefined],
      ]);
      expect(tabsSignal()[0].providerId).toBeUndefined();
    });

    it('does not touch providerId on a tab that already has a bound session', async () => {
      activeProvider.set('anthropic');
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-bound',
          providerId: 'openai-codex',
        }),
      ]);
      rpcCall.mockImplementation(
        (method: string): Promise<{ success: boolean; data?: unknown }> =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : { success: true },
          ),
      );

      await service.send('next turn');

      expect(tabManager.setTabProvider).not.toHaveBeenCalled();
      expect(tabsSignal()[0].providerId).toBe('openai-codex');
    });

    it.each([
      [
        'cancelled',
        { success: true, data: { success: false, cancelled: true } },
      ],
      ['settled', { success: true, data: { success: true, settled: true } }],
    ])(
      'sets the new provider then restores the previous one on a %s start that never bound',
      async (_label, response) => {
        activeProvider.set('anthropic');
        tabsSignal.set([makeTab({ id: 'tab-1', providerId: 'openai-codex' })]);
        rpcCall.mockResolvedValue(response);

        await service.send('hello');

        expect(tabManager.setTabProvider.mock.calls).toEqual([
          ['tab-1', 'anthropic'],
          ['tab-1', 'openai-codex'],
        ]);
        expect(tabsSignal()[0].providerId).toBe('openai-codex');
      },
    );

    it('sets the new provider then restores the previous one when chat:start throws', async () => {
      activeProvider.set('anthropic');
      tabsSignal.set([makeTab({ id: 'tab-1', providerId: 'openai-codex' })]);
      rpcCall.mockRejectedValue(new Error('AUTH_REQUIRED'));

      await expect(service.send('hello')).rejects.toThrow('AUTH_REQUIRED');

      expect(tabManager.setTabProvider.mock.calls).toEqual([
        ['tab-1', 'anthropic'],
        ['tab-1', 'openai-codex'],
      ]);
      expect(tabsSignal()[0].providerId).toBe('openai-codex');
    });
  });

  describe('continueConversation bootstrap-restore race recovery', () => {
    // Scenario: stale tab is restored across a workspace wipe AND the user
    // clicks Send during the bootstrap-restore race. The local
    // vscodeService.config().workspaceRoot is still empty, so we must ask
    // the backend for the resolved workspace via workspace:getInfo BEFORE
    // running validateSessionExists — otherwise we'd skip the friendly
    // "session was deleted → start a new one" recovery and the user would
    // see a cryptic SDK error instead.
    it('resolves workspace via workspace:getInfo, then validates the session against it before chat:continue fires', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      vscodeConfig.mockReturnValue({ workspaceRoot: '' });

      rpcCall.mockImplementation(
        (
          method: string,
          // payload typed loosely; the test asserts shape via inspection.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          _payload: any,
        ): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'workspace:getInfo') {
            return Promise.resolve({
              success: true,
              data: { activeFolder: 'D:/test', folders: ['D:/test'] },
            });
          }
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('hello again');

      const callOrder = rpcCall.mock.calls.map((c) => c[0]);
      // workspace:getInfo MUST come before session:validate, and BOTH must
      // come before chat:continue (the actual send).
      const getInfoIdx = callOrder.indexOf('workspace:getInfo');
      const validateIdx = callOrder.indexOf('session:validate');
      const continueIdx = callOrder.indexOf('chat:continue');
      expect(getInfoIdx).toBeGreaterThanOrEqual(0);
      expect(validateIdx).toBeGreaterThan(getInfoIdx);
      expect(continueIdx).toBeGreaterThan(validateIdx);

      // session:validate must have been called with the workspace path
      // resolved from workspace:getInfo, NOT the empty cached one.
      const validateCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'session:validate',
      );
      expect(validateCall?.[1]).toEqual(
        expect.objectContaining({
          sessionId: 'sess-X',
          workspacePath: 'D:/test',
        }),
      );

      // chat:continue must carry the resolved workspacePath so the backend
      // doesn't drift to a different one mid-flight.
      const continueCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      );
      expect(continueCall?.[1]).toEqual(
        expect.objectContaining({ workspacePath: 'D:/test' }),
      );
    });

    it('still fires chat:continue with workspacePath omitted when workspace:getInfo also returns empty', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      vscodeConfig.mockReturnValue({ workspaceRoot: '' });

      rpcCall.mockImplementation(
        (
          method: string,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          _payload: any,
        ): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'workspace:getInfo') {
            // Both activeFolder and folders empty — backend has no workspace
            // either. We must NOT bail (that was the regression); the request
            // should still go through and let the backend surface the error.
            return Promise.resolve({
              success: true,
              data: { activeFolder: undefined, folders: [], root: undefined },
            });
          }
          // session:validate must NOT be called when we have no workspace
          // path to feed it; the test below asserts that.
          return Promise.resolve({ success: true });
        },
      );

      await service.send('hello again');

      const callOrder = rpcCall.mock.calls.map((c) => c[0]);
      expect(callOrder).toContain('workspace:getInfo');
      expect(callOrder).not.toContain('session:validate');
      expect(callOrder).toContain('chat:continue');

      const continueCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:continue',
      );
      // workspacePath must be omitted (or undefined) so backend falls back
      // to IWorkspaceProvider.getWorkspaceRoot().
      expect(
        (continueCall?.[1] as Record<string, unknown>)['workspacePath'],
      ).toBeUndefined();
      // And we must NOT have started a new conversation — the contract is
      // "send anyway, let the backend surface the error".
      expect(callOrder).not.toContain('chat:start');
    });

    it('happy path: cached workspaceRoot present → ZERO extra RPC calls (no workspace:getInfo)', async () => {
      // Guard against regression in the other direction: if the cached
      // workspaceRoot is populated, we MUST NOT incur the extra
      // workspace:getInfo roundtrip on every continueConversation send.
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      vscodeConfig.mockReturnValue({ workspaceRoot: 'D:/repo' });

      rpcCall.mockImplementation(
        (
          method: string,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          _payload: any,
        ): Promise<{ success: boolean; data?: unknown }> => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          return Promise.resolve({ success: true });
        },
      );

      await service.send('hello again');

      const callOrder = rpcCall.mock.calls.map((c) => c[0]);
      expect(callOrder).not.toContain('workspace:getInfo');
      expect(callOrder).toEqual(['session:validate', 'chat:continue']);

      // session:validate uses the cached path directly.
      const validateCall = rpcCall.mock.calls.find(
        (c) => c[0] === 'session:validate',
      );
      expect(validateCall?.[1]).toEqual(
        expect.objectContaining({ workspacePath: 'D:/repo' }),
      );
    });
  });

  // TASK_2026_592 MOD-3: closing a tab aborts its stream through the listener
  // `wireAbortDispatch` installs. During the first turn no session id is bound
  // yet; the backend registers that turn's record under the tab id, so the tab
  // id must be sent instead of nothing (otherwise the process leaks).
  describe('abort listener (tab close)', () => {
    function wireAndAbort(tabId: string, reason?: string): void {
      const controller = new AbortController();
      tabManager.createAbortController.mockReturnValueOnce(controller.signal);
      (
        service as unknown as { wireAbortDispatch(id: string): AbortSignal }
      ).wireAbortDispatch(tabId);
      controller.abort(reason);
    }

    beforeEach(() => {
      rpcCall.mockImplementation(() => Promise.resolve({ success: true }));
    });

    it('turn-1 close (no session id yet) sends chat:abort with the tab id', () => {
      const tabId = '33333333-3333-4333-8333-333333333333';
      tabsSignal.set([makeTab({ id: tabId, claudeSessionId: null })]);

      wireAndAbort(tabId);

      const aborts = rpcCall.mock.calls.filter((c) => c[0] === 'chat:abort');
      expect(aborts).toHaveLength(1);
      expect(aborts[0][1]).toEqual({
        sessionId: tabId,
        source: 'tab-close',
        tabId,
        stillDisplayed: false,
      });
    });

    it('with a bound session id it still sends the session id', () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);

      wireAndAbort('tab-1');

      const aborts = rpcCall.mock.calls.filter((c) => c[0] === 'chat:abort');
      expect(aborts).toHaveLength(1);
      expect(aborts[0][1]).toEqual({
        sessionId: 'sess-X',
        source: 'tab-close',
        tabId: 'tab-1',
        stillDisplayed: false,
      });
    });

    it('reports a surviving viewer in a background workspace', () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      tabManager.sessionViewOnClose.mockReturnValueOnce({
        tabId: 'tab-1',
        sessionId: 'sess-X',
        stillDisplayed: true,
      });
      wireAndAbort('tab-1');
      expect(tabManager.sessionViewOnClose).toHaveBeenCalledWith(
        'tab-1',
        'sess-X',
      );
      expect(rpcCall).toHaveBeenCalledWith('chat:abort', {
        source: 'tab-close',
        sessionId: 'sess-X',
        tabId: 'tab-1',
        stillDisplayed: true,
      });
    });

    it('marks a reset abort as tab-reset', () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);

      wireAndAbort('tab-1', ABORT_REASON_TAB_RESET);

      const aborts = rpcCall.mock.calls.filter((c) => c[0] === 'chat:abort');
      expect(aborts).toHaveLength(1);
      expect(aborts[0][1]).toEqual({
        sessionId: 'sess-X',
        source: 'tab-reset',
        tabId: 'tab-1',
        stillDisplayed: false,
      });
    });
  });

  // `/clear`: the backend closes the session, broadcasts CHAT_COMPLETE
  // `command: 'clear'` (the tab resets to fresh, aborting this continue with
  // `tab-reset`) and only then answers the RPC. The aborted RPC is the clear
  // completing, not a delivery failure.
  describe('a continue aborted by a tab reset (/clear)', () => {
    /** `chat:continue` aborts its signal with `reason`, then resolves aborted. */
    function abortContinueWith(reason: string): AbortController {
      const controller = new AbortController();
      tabManager.createAbortController.mockReturnValueOnce(controller.signal);
      rpcCall.mockImplementation((method: string): Promise<unknown> => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        if (method === 'chat:continue') {
          controller.abort(reason);
          return Promise.resolve({
            success: false,
            error: 'RPC aborted: chat:continue',
          });
        }
        return Promise.resolve({ success: true });
      });
      return controller;
    }

    beforeEach(() => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
    });

    it('settles successfully and leaves the fresh tab untouched', async () => {
      abortContinueWith(ABORT_REASON_TAB_RESET);

      const outcome = await service.send('/clear', { tabId: 'tab-1' });

      expect(outcome).toEqual({ success: true, settled: true });
      expect(tabManager.markStreaming).not.toHaveBeenCalled();
      expect(tabManager.markLoaded).not.toHaveBeenCalled();
      expect(removeBoundary).not.toHaveBeenCalled();
      expect(sessionManager.setStatus).toHaveBeenLastCalledWith('loaded');
    });

    it('still fails a continue aborted by a tab close', async () => {
      abortContinueWith('tab-close');

      const outcome = await service.send('/clear', { tabId: 'tab-1' });

      expect(outcome).toEqual(
        expect.objectContaining({
          success: false,
          error: expect.stringContaining('RPC aborted: chat:continue'),
        }),
      );
    });
  });

  describe('abort listener (superseded by a newer send)', () => {
    it('does not send chat:abort when the controller was replaced, not closed', () => {
      rpcCall.mockImplementation(() => Promise.resolve({ success: true }));
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      const controller = new AbortController();
      tabManager.createAbortController.mockReturnValueOnce(controller.signal);
      (
        service as unknown as { wireAbortDispatch(id: string): AbortSignal }
      ).wireAbortDispatch('tab-1');

      controller.abort(ABORT_REASON_SUPERSEDED);

      expect(rpcCall.mock.calls.filter((c) => c[0] === 'chat:abort')).toEqual(
        [],
      );
    });
  });

  describe('submitQueuedFollowUp', () => {
    const queuedInput = () => ({
      content: 'queued',
      sessionId: 'sess-X' as SessionId,
      tabId: 'tab-1',
      clientMessageId: 'message-1',
    });

    it.each([
      ['openai-codex', 'hands-on', undefined],
      ['ptah-cli', 'hands-on', undefined],
      ['anthropic', 'delegate-first', CHAT_DELEGATE_FIRST_PERSONA],
      [undefined, 'delegate-first', CHAT_DELEGATE_FIRST_PERSONA],
    ] as const)(
      'gates Delegate first by the tab provider %p',
      async (providerId, mode, persona) => {
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            delegateFirst: true,
            ...(providerId ? { providerId } : {}),
          }),
        ]);
        rpcCall.mockResolvedValue({ success: true, data: { success: true } });
        await service.submitQueuedFollowUp(queuedInput());
        const payload = rpcCall.mock.calls.find(
          (c) => c[0] === 'chat:continue',
        )?.[1] as Record<string, unknown>;
        expect(payload['delegateFirst']).toBe(mode);
        expect(payload['systemPrompt']).toBe(persona);
      },
    );

    it.each([
      { origin: 'generated' },
      { authoredText: 'add tests' },
      { authoredText: '' },
    ] as const)(
      'sends queued provenance to chat:continue (%j)',
      async (options) => {
        tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
        rpcCall.mockResolvedValue({ success: true, data: { success: true } });
        await service.submitQueuedFollowUp({ ...queuedInput(), options });
        expect(rpcCall).toHaveBeenCalledWith(
          'chat:continue',
          expect.objectContaining({
            ...options,
            queueIntent: 'next-turn',
          }),
        );
      },
    );

    it('submits the captured session and tab directly to the backend queue without changing the renderer stream', async () => {
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'streaming',
        }),
      ]);
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      await expect(
        service.submitQueuedFollowUp({
          ...queuedInput(),
          options: {
            files: ['a.ts', 'b.ts'],
            images: [{ data: 'base64', mediaType: 'image/png' }],
            effort: 'high',
          },
        }),
      ).resolves.toEqual({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:continue',
        expect.objectContaining({
          prompt: 'queued',
          sessionId: 'sess-X',
          tabId: 'tab-1',
          clientMessageId: 'message-1',
          queueIntent: 'next-turn',
          files: ['a.ts', 'b.ts'],
          images: [{ data: 'base64', mediaType: 'image/png' }],
          effort: 'high',
        }),
      );
      expect(rpcCall.mock.calls.map((call) => call[0])).toEqual([
        'chat:continue',
      ]);
      expect(tabManager.createAbortController).not.toHaveBeenCalled();
      expect(tabManager.markTabStreaming).not.toHaveBeenCalled();
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(tabsSignal()[0].status).toBe('streaming');
      expect(recordBoundary).not.toHaveBeenCalled();
    });

    it('uses the captured tab even when another tab is active', async () => {
      tabsSignal.set([
        makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' }),
        makeTab({ id: 'tab-2', claudeSessionId: 'sess-Y' }),
      ]);
      activeTabIdSignal.set('tab-2');
      rpcCall.mockResolvedValue({
        success: true,
        data: { success: true, queueState: 'queued' },
      });

      await service.submitQueuedFollowUp(queuedInput());

      expect(rpcCall).toHaveBeenCalledWith(
        'chat:continue',
        expect.objectContaining({
          sessionId: 'sess-X',
          tabId: 'tab-1',
          clientMessageId: 'message-1',
          queueIntent: 'next-turn',
        }),
      );
      expect(tabsSignal().every((tab) => tab.messages.length === 0)).toBe(true);
    });

    it('leaves failed acceptance to the queue service without writing a bubble', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      rpcCall.mockResolvedValue({ success: false, error: 'rejected' });

      await expect(
        service.submitQueuedFollowUp(queuedInput()),
      ).resolves.toEqual({
        success: false,
        error: 'rejected',
      });
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(recordBoundary).not.toHaveBeenCalled();
      expect(removeBoundary).not.toHaveBeenCalled();
    });

    it('rejects a direct queued submission held by CommandCenterSendLockService unless ownerToken matches', async () => {
      tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: 'sess-X' })]);
      const lock = TestBed.inject(CommandCenterSendLockService);
      lock.engage('tab-1', 'sess-X', 'cc-owner');
      rpcCall.mockResolvedValue({ success: true, data: { success: true } });

      const blocked = await service.submitQueuedFollowUp(queuedInput());
      expect(blocked.success).toBe(false);
      expect(blocked.data?.attachmentsNeverAdmitted).toBe(true);
      expect(rpcCall).not.toHaveBeenCalled();

      const allowed = await service.submitQueuedFollowUp({
        ...queuedInput(),
        options: { ownerToken: 'cc-owner' },
      });
      expect(allowed.success).toBe(true);
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:continue',
        expect.objectContaining({ queueIntent: 'next-turn' }),
      );
    });
  });

  describe('busy-turn queuing and refusal fallback in send()', () => {
    it('queues a non-slash send on a streaming bound tab and leaves slash commands on chat:continue', async () => {
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'streaming',
        }),
      ]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:validate'
          ? { success: true, data: { exists: true } }
          : { success: true, data: { success: true, queueState: 'queued' } },
      );

      const outcome = await service.send('queued on running turn', {
        tabId: 'tab-1',
      });
      expect(outcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'tab-1',
          sessionId: 'sess-X',
        },
      });
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();

      expect(rpcCall.mock.calls.filter(([m]) => m === 'chat:continue')).toEqual(
        [
          [
            'chat:continue',
            expect.objectContaining({
              clientMessageId: outcome.queued?.clientMessageId,
              queueIntent: 'next-turn',
            }),
          ],
        ],
      );

      // A slash command on a streaming bound tab with no pending follow-ups
      // keeps its direct chat:continue path.
      tabsSignal.set([
        makeTab({
          id: 'tab-2',
          claudeSessionId: 'sess-Y',
          status: 'streaming',
        }),
      ]);
      await service.send('/compact', { tabId: 'tab-2' });
      const lastContinue = rpcCall.mock.calls
        .filter(([m]) => m === 'chat:continue')
        .at(-1)?.[1] as Record<string, unknown>;
      expect(lastContinue).not.toHaveProperty('queueIntent');
      expect(lastContinue).toMatchObject({
        tabId: 'tab-2',
        prompt: '/compact',
      });
    });

    it('re-queues once on CODEX_BUSY without calling markLoaded or markTabIdle', async () => {
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'loaded',
        }),
      ]);
      rpcCall.mockImplementation(async (method: string, params?: unknown) => {
        if (method === 'session:validate') {
          return { success: true, data: { exists: true } };
        }
        if (
          method === 'chat:continue' &&
          !(params as { queueIntent?: string } | undefined)?.queueIntent
        ) {
          return {
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          };
        }
        return {
          success: true,
          data: { success: true, queueState: 'queued' },
        };
      });

      const outcome = await service.send('race message', { tabId: 'tab-1' });
      expect(outcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'tab-1',
          sessionId: 'sess-X',
        },
      });
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();

      expect(tabManager.markLoaded).not.toHaveBeenCalled();
      expect(tabManager.markTabIdle).not.toHaveBeenCalled();
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(tabsSignal()[0].status).toBe('loaded');
    });

    it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
      're-queues a %s-refused send A at the head so A is sent to the backend before a later queued B',
      async (errorCode) => {
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            status: 'loaded',
          }),
        ]);
        let resolveDirectA: (value: unknown) => void = () => undefined;
        let directACount = 0;
        rpcCall.mockImplementation((method: string, params?: unknown) => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          const payload = params as { queueIntent?: string } | undefined;
          if (method === 'chat:continue' && !payload?.queueIntent) {
            directACount++;
            return new Promise((resolve) => {
              resolveDirectA = resolve;
            });
          }
          return Promise.resolve({
            success: true,
            data: { success: true, queueState: 'queued' },
          });
        });

        const sendA = service.send('message A', { tabId: 'tab-1' });
        for (let i = 0; i < 6; i++) await Promise.resolve();
        expect(directACount).toBe(1);
        expect(tabsSignal()[0].status).toBe('resuming');

        const outcomeB = await service.send('message B', { tabId: 'tab-1' });
        expect(outcomeB).toEqual({
          success: true,
          queued: {
            clientMessageId: expect.any(String),
            tabId: 'tab-1',
            sessionId: 'sess-X',
          },
        });
        for (let i = 0; i < 6; i++) await Promise.resolve();

        // B must not hit the backend while A's direct continue is in flight.
        expect(
          rpcCall.mock.calls.filter(
            ([m, p]) =>
              m === 'chat:continue' &&
              (p as { queueIntent?: string }).queueIntent === 'next-turn',
          ),
        ).toEqual([]);

        resolveDirectA({
          success: true,
          data: { success: false, errorCode, error: 'busy' },
        });
        const outcomeA = await sendA;
        expect(outcomeA).toEqual({
          success: true,
          queued: {
            clientMessageId: expect.any(String),
            tabId: 'tab-1',
            sessionId: 'sess-X',
          },
        });

        for (let i = 0; i < 10; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 10; i++) await Promise.resolve();

        const queuedPrompts = rpcCall.mock.calls
          .filter(
            ([m, p]) =>
              m === 'chat:continue' &&
              (p as { queueIntent?: string }).queueIntent === 'next-turn',
          )
          .map(([, p]) => (p as { prompt: string }).prompt);
        expect(queuedPrompts).toEqual(['message A', 'message B']);
        expect(directACount).toBe(1);
        expect(tabManager.markLoaded).not.toHaveBeenCalled();
        expect(tabManager.markTabIdle).not.toHaveBeenCalled();
      },
    );

    it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
      'keeps A held at head and blocks B when both direct continue and queued resubmit are refused %s, then delivers A before B after turn end',
      async (errorCode) => {
        const followUpStore = TestBed.inject(QueuedFollowUpStore);
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            status: 'loaded',
          }),
        ]);
        let resolveDirectA: (value: unknown) => void = () => undefined;
        let queuedBusyOnce = true;
        rpcCall.mockImplementation((method: string, params?: unknown) => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          const payload = params as { queueIntent?: string } | undefined;
          if (method === 'chat:continue' && !payload?.queueIntent) {
            return new Promise((resolve) => {
              resolveDirectA = resolve;
            });
          }
          if (queuedBusyOnce) {
            queuedBusyOnce = false;
            return Promise.resolve({
              success: true,
              data: { success: false, errorCode, error: 'busy' },
            });
          }
          return Promise.resolve({
            success: true,
            data: { success: true, queueState: 'admitted', enqueued: true },
          });
        });

        const sendA = service.send('message A', { tabId: 'tab-1' });
        for (let i = 0; i < 6; i++) await Promise.resolve();
        expect(tabsSignal()[0].status).toBe('resuming');

        const outcomeB = await service.send('message B', { tabId: 'tab-1' });
        expect(outcomeB.queued).toBeDefined();
        for (let i = 0; i < 6; i++) await Promise.resolve();

        // Simulate turn_state arriving mid-RPC before direct A is refused busy,
        // and then the queued resubmit of A also getting refused busy.
        tabsSignal.update((tabs) =>
          tabs.map((t) =>
            t.id === 'tab-1' ? { ...t, status: 'streaming' } : t,
          ),
        );
        resolveDirectA({
          success: true,
          data: { success: false, errorCode, error: 'busy' },
        });
        const outcomeA = await sendA;
        expect(outcomeA.queued).toBeDefined();
        for (let i = 0; i < 10; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 10; i++) await Promise.resolve();

        // A stays held at head; B must NOT have been submitted past A.
        expect(
          followUpStore.get(outcomeA.queued?.clientMessageId ?? '')?.phase,
        ).toBe('held');
        expect(
          followUpStore.get(outcomeB.queued?.clientMessageId ?? '')?.phase,
        ).toBe('held');
        expect(
          rpcCall.mock.calls
            .filter(
              ([m, p]) =>
                m === 'chat:continue' &&
                (p as { queueIntent?: string }).queueIntent === 'next-turn',
            )
            .map(([, p]) => (p as { prompt: string }).prompt),
        ).toEqual(['message A']);

        // Turn ends: A is delivered first, then B after A.
        tabsSignal.update((tabs) =>
          tabs.map((t) => (t.id === 'tab-1' ? { ...t, status: 'loaded' } : t)),
        );
        TestBed.tick();
        for (let i = 0; i < 12; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 12; i++) await Promise.resolve();

        expect(
          rpcCall.mock.calls
            .filter(
              ([m, p]) =>
                m === 'chat:continue' &&
                (p as { queueIntent?: string }).queueIntent === 'next-turn',
            )
            .map(([, p]) => (p as { prompt: string }).prompt),
        ).toEqual(['message A', 'message A', 'message B']);
        expect(tabsSignal()[0].messages.map((m) => m.rawContent)).toEqual([
          'message A',
          'message B',
        ]);
      },
    );

    it('enqueues B while A is still awaiting session:validate so B reaches the backend after A', async () => {
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'loaded',
        }),
      ]);
      let resolveValidateA: (value: unknown) => void = () => undefined;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:validate') {
          return new Promise((resolve) => {
            resolveValidateA = resolve;
          });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
      });

      const sendA = service.send('message A', { tabId: 'tab-1' });
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(tabManager.markResuming).not.toHaveBeenCalled();
      expect(tabsSignal()[0].status).toBe('loaded');

      const outcomeB = await service.send('message B', { tabId: 'tab-1' });
      expect(outcomeB).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'tab-1',
          sessionId: 'sess-X',
        },
      });
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();

      // B must stay held and not hit chat:continue while A is still validating.
      expect(rpcCall.mock.calls.filter(([m]) => m === 'chat:continue')).toEqual(
        [],
      );

      resolveValidateA({ success: true, data: { exists: true } });
      const outcomeA = await sendA;
      expect(outcomeA).toEqual({ success: true });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 10; i++) await Promise.resolve();

      const continueCalls = rpcCall.mock.calls
        .filter(([m]) => m === 'chat:continue')
        .map(([, p]) => p as { prompt: string; queueIntent?: string });
      expect(continueCalls).toEqual([
        expect.objectContaining({ prompt: 'message A' }),
        expect.objectContaining({
          prompt: 'message B',
          queueIntent: 'next-turn',
        }),
      ]);
      expect(continueCalls[0].queueIntent).toBeUndefined();
    });

    it('does not re-enqueue a direct continue refused busy after Stop, restores draft, and lets later sends work normally', async () => {
      const followUps = TestBed.inject(FollowUpQueueService);
      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const composerRestore = TestBed.inject(ComposerRestoreService);
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'loaded',
        }),
      ]);
      let resolveDirectA: (value: unknown) => void = () => undefined;
      let directBusyC = true;
      rpcCall.mockImplementation((method: string, params?: unknown) => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        const payload = params as
          { queueIntent?: string; prompt?: string } | undefined;
        if (
          method === 'chat:continue' &&
          !payload?.queueIntent &&
          payload?.prompt === 'message A'
        ) {
          return new Promise((resolve) => {
            resolveDirectA = resolve;
          });
        }
        if (
          method === 'chat:continue' &&
          !payload?.queueIntent &&
          payload?.prompt === 'message C' &&
          directBusyC
        ) {
          directBusyC = false;
          return Promise.resolve({
            success: true,
            data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
          });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
      });

      const sendA = service.send('message A', { tabId: 'tab-1' });
      for (let i = 0; i < 6; i++) await Promise.resolve();

      const outcomeB = await service.send('message B', { tabId: 'tab-1' });
      expect(outcomeB.queued).toBeDefined();

      // Stop occurs while A's direct chat:continue is in flight and B is held.
      const heldTexts = followUps.takeHeldForStop('tab-1', 'sess-X');
      followUps.beginStop('sess-X');
      const pushed = followUps.endStop('sess-X');
      followUps.restoreAfterStop('tab-1', pushed, heldTexts);

      // Direct A returns busy after Stop: must NOT re-enqueue atHead.
      resolveDirectA({
        success: true,
        data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
      });
      const outcomeA = await sendA;
      for (let i = 0; i < 8; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(outcomeA).toEqual(
        expect.objectContaining({ success: false, cancelled: true }),
      );
      expect(followUpStore.entries()).toEqual([]);
      expect(
        rpcCall.mock.calls.filter(
          ([m, p]) =>
            m === 'chat:continue' &&
            (p as { queueIntent?: string }).queueIntent === 'next-turn',
        ),
      ).toEqual([]);
      expect(composerRestore.consume('tab-1')).toBe('message B\nmessage A');

      // A send after Stop has ended works normally (including normal atHead re-enqueue on busy refusal).
      tabsSignal.update((tabs) =>
        tabs.map((t) => (t.id === 'tab-1' ? { ...t, status: 'loaded' } : t)),
      );
      const outcomeC = await service.send('message C', { tabId: 'tab-1' });
      for (let i = 0; i < 8; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(outcomeC.queued).toBeDefined();
      expect(
        rpcCall.mock.calls
          .filter(
            ([m, p]) =>
              m === 'chat:continue' &&
              (p as { queueIntent?: string }).queueIntent === 'next-turn',
          )
          .map(([, p]) => (p as { prompt: string }).prompt),
      ).toEqual(['message C']);
    });

    it('does not re-enqueue a direct continue refused busy after chat:error (draftHeld) and ends it as failed', async () => {
      const followUps = TestBed.inject(FollowUpQueueService);
      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const composerRestore = TestBed.inject(ComposerRestoreService);
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'loaded',
        }),
      ]);
      let resolveDirectA: (value: unknown) => void = () => undefined;
      rpcCall.mockImplementation((method: string, params?: unknown) => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        const payload = params as { queueIntent?: string } | undefined;
        if (method === 'chat:continue' && !payload?.queueIntent) {
          return new Promise((resolve) => {
            resolveDirectA = resolve;
          });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
      });

      const sendA = service.send('message A', { tabId: 'tab-1' });
      for (let i = 0; i < 6; i++) await Promise.resolve();

      const outcomeB = await service.send('message B', { tabId: 'tab-1' });
      expect(outcomeB.queued).toBeDefined();

      // chat:error triggers draftHeld while A's direct chat:continue is in flight.
      followUps.draftHeld('tab-1');

      resolveDirectA({
        success: true,
        data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
      });
      const outcomeA = await sendA;
      for (let i = 0; i < 8; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(outcomeA.success).toBe(false);
      expect(outcomeA.cancelled).not.toBe(true);
      expect(outcomeA.error).toBeTruthy();
      expect(followUpStore.entries()).toEqual([]);
      expect(
        rpcCall.mock.calls.filter(
          ([m, p]) =>
            m === 'chat:continue' &&
            (p as { queueIntent?: string }).queueIntent === 'next-turn',
        ),
      ).toEqual([]);
      expect(composerRestore.consume('tab-1')).toBe('message B\nmessage A');
    });

    it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
      'keeps a direct slash command draft and attachments after %s removes its bubble',
      async (errorCode) => {
        tabsSignal.set([
          makeTab({ id: 'tab-1', claudeSessionId: 'sess-X', status: 'loaded' }),
        ]);
        rpcCall.mockImplementation((method: string) =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : {
                  success: true,
                  data: { success: false, errorCode, error: 'busy' },
                },
          ),
        );
        const outcome = await service.send('/review', {
          tabId: 'tab-1',
          files: ['notes.md'],
          images: [{ data: 'aW1hZ2U=', mediaType: 'image/png' }],
        });
        expect(outcome).toMatchObject({ success: false, keepDraft: true });
        expect(
          tabsSignal()[0].messages.some((m) => m.rawContent === '/review'),
        ).toBe(false);
        expect(rpcCall).toHaveBeenCalledWith(
          'chat:continue',
          expect.objectContaining({
            files: ['notes.md'],
            images: [{ data: 'aW1hZ2U=', mediaType: 'image/png' }],
          }),
          expect.anything(),
        );
      },
    );

    it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
      'restores a held slash command and attachments after %s removes its bubble',
      async (errorCode) => {
        const followUps = TestBed.inject(FollowUpQueueService);
        const composerRestore = TestBed.inject(ComposerRestoreService);
        const bannerSpy = jest.spyOn(
          TestBed.inject(ActionBannerService),
          'showError',
        );
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            status: 'streaming',
          }),
        ]);
        rpcCall.mockImplementation((method: string) =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : {
                  success: true,
                  data: { success: false, errorCode, error: 'busy' },
                },
          ),
        );
        const ref = followUps.enqueue('tab-1', '/review', {
          files: ['notes.md'],
          images: [{ data: 'aW1hZ2U=', mediaType: 'image/png' }],
        });
        expect(ref).not.toBeNull();
        tabsSignal.update((tabs) =>
          tabs.map((tab) => ({ ...tab, status: 'loaded' })),
        );
        for (let i = 0; i < 10; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 20; i++) await Promise.resolve();
        expect(composerRestore.consume('tab-1')).toBe('/review');
        const restored = composerRestore.consumeAttachments('tab-1');
        expect(restored?.files.map((file) => file.path)).toEqual(['notes.md']);
        expect(restored?.images).toEqual([
          expect.objectContaining({
            data: 'aW1hZ2U=',
            mediaType: 'image/png',
          }),
        ]);
        expect(TestBed.inject(QueuedFollowUpStore).entries()).toEqual([]);
        expect(bannerSpy).toHaveBeenCalledWith(
          expect.stringMatching(/busy.*The command is back in the composer\./),
          'tab-1',
        );
      },
    );

    it.each([true, false])(
      'restores a held slash command once when Stop hits before a busy refusal (proved: %s)',
      async (proved) => {
        const followUps = TestBed.inject(FollowUpQueueService);
        const followUpStore = TestBed.inject(QueuedFollowUpStore);
        const composerRestore = TestBed.inject(ComposerRestoreService);
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            status: 'streaming',
          }),
        ]);
        let resolveCommand: (value: unknown) => void = () => undefined;
        rpcCall.mockImplementation((method: string, params?: unknown) => {
          if (method === 'session:validate') {
            return Promise.resolve({ success: true, data: { exists: true } });
          }
          const payload = params as
            { queueIntent?: string; prompt?: string } | undefined;
          if (
            method === 'chat:continue' &&
            !payload?.queueIntent &&
            payload?.prompt === '/review'
          ) {
            return new Promise((resolve) => {
              resolveCommand = resolve;
            });
          }
          return Promise.resolve({
            success: true,
            data: { success: true, queueState: 'queued' },
          });
        });

        const ref = followUps.enqueue('tab-1', '/review', {
          files: ['a.md', 'ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!ref) throw new Error('Expected ref');
        const outcomes: string[] = [];
        followUpStore.onSettled(ref.clientMessageId, (o) => outcomes.push(o));

        // Turn finishes so FollowUpQueueService dispatches the held command via sender.send (no idleOnly).
        tabsSignal.update((tabs) =>
          tabs.map((t) => (t.id === 'tab-1' ? { ...t, status: 'loaded' } : t)),
        );
        for (let i = 0; i < 6; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 6; i++) await Promise.resolve();
        expect(followUpStore.get(ref.clientMessageId)?.phase).toBe(
          'submitting',
        );

        // Stop hits while chat:continue is in flight.
        const heldTexts = followUps.takeHeldForStop('tab-1', 'sess-X');
        followUps.beginStop('sess-X');
        const pushed = followUps.endStop('sess-X');
        followUps.restoreAfterStop('tab-1', pushed, heldTexts);

        resolveCommand({
          success: true,
          data: {
            success: false,
            errorCode: 'CODEX_BUSY',
            error: 'busy',
            ...(proved ? { attachmentsNeverAdmitted: true } : {}),
          },
        });
        for (let i = 0; i < 8; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 8; i++) await Promise.resolve();

        expect(outcomes).toEqual(['withdrawn']);
        expect(followUpStore.entries()).toEqual([]);
        expect(composerRestore.consume('tab-1')).toBe('/review');
        const attachments = composerRestore.consumeAttachments('tab-1');
        expect(attachments?.files.map((f) => f.path)).toEqual(
          proved ? ['a.md', 'ptah-upload:file-upload'] : ['a.md'],
        );
        expect(attachments?.images ?? []).toEqual(
          proved ? [expect.objectContaining({ uploadId: 'image-upload' })] : [],
        );
      },
    );

    it('restores a held slash command once (not twice) when chat:error (draftHeld) hits before a session validation failure', async () => {
      const followUps = TestBed.inject(FollowUpQueueService);
      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const composerRestore = TestBed.inject(ComposerRestoreService);
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          status: 'streaming',
        }),
      ]);
      let resolveValidate: (value: unknown) => void = () => undefined;
      rpcCall.mockImplementation((method: string) => {
        if (method === 'session:validate') {
          return new Promise((resolve) => {
            resolveValidate = resolve;
          });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
      });

      const ref = followUps.enqueue('tab-1', '/review', {
        files: ['a.md'],
      });
      if (!ref) throw new Error('Expected ref');
      const outcomes: string[] = [];
      followUpStore.onSettled(ref.clientMessageId, (o) => outcomes.push(o));

      tabsSignal.update((tabs) =>
        tabs.map((t) => (t.id === 'tab-1' ? { ...t, status: 'loaded' } : t)),
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(followUpStore.get(ref.clientMessageId)?.phase).toBe('submitting');

      // chat:error triggers draftHeld while session:validate is in flight.
      followUps.draftHeld('tab-1');

      resolveValidate({ success: true, data: { exists: false } });
      for (let i = 0; i < 8; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(outcomes).toEqual(['failed']);
      expect(followUpStore.entries()).toEqual([]);
      expect(composerRestore.consume('tab-1')).toBe('/review');
      expect(
        composerRestore.consumeAttachments('tab-1')?.files.map((f) => f.path),
      ).toEqual(['a.md']);
    });
  });

  describe('ultracode keyword injection', () => {
    // Ultracode mode stamps outgoing human input with the `ultracode` keyword
    // so the backend SDK plans a workflow per task. The keyword rides on the
    // sanitized content, so it reaches both the chat:start prompt and the
    // visible user bubble. When off (default), messages are untouched.
    let ultracode: UltracodeStateService;

    beforeEach(() => {
      ultracode = TestBed.inject(UltracodeStateService);
    });

    afterEach(async () => {
      // Reset the session-scoped flag so it does not leak across specs.
      await ultracode.disable();
    });

    it('does NOT modify the prompt when ultracode is off (default)', async () => {
      rpcCall.mockResolvedValue({ success: true });
      await service.send('plain message');

      const [, payload] = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:start',
      ) as [string, { prompt: string }];
      expect(payload['prompt']).toBe('plain message');
    });

    it('prefixes the outgoing prompt with `ultracode:` when enabled', async () => {
      await ultracode.enable();
      rpcCall.mockResolvedValue({ success: true });

      await service.send('refactor the auth module');

      const [, payload] = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:start',
      ) as [string, { prompt: string }];
      expect(payload['prompt']).toBe('ultracode: refactor the auth module');
    });

    it('does not double-stamp content that already carries the keyword', async () => {
      await ultracode.enable();
      rpcCall.mockResolvedValue({ success: true });

      await service.send('ultracode: already tagged');

      const [, payload] = rpcCall.mock.calls.find(
        (c) => c[0] === 'chat:start',
      ) as [string, { prompt: string }];
      expect(payload['prompt']).toBe('ultracode: already tagged');
    });
  });

  // ---------------------------------------------------------------------
  // TASK_2026_865: provider carry-over (offer origin, pending guard and the
  // `/compact` trigger). The real ProviderCarryOverService runs; only the
  // host RPCs are mocked.
  // ---------------------------------------------------------------------
  describe('provider carry-over', () => {
    let carryOver: ProviderCarryOverService;

    const ELIGIBLE_CODEX = rpcSuccess({
      eligible: true,
      providerId: 'openai-codex',
      providerName: 'Codex',
    });
    const STARTED_CODEX = rpcSuccess({
      success: true,
      providerId: 'openai-codex',
      providerName: 'Codex',
    });

    /** Route each host method; unlisted ones get today's happy replies. */
    function routeRpc(replies: Record<string, () => Promise<unknown>>): void {
      rpcCall.mockImplementation((method: string): Promise<unknown> => {
        const reply = replies[method];
        if (reply) return reply();
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        if (method === 'chat:continue') {
          return Promise.resolve({ success: true, data: { success: true } });
        }
        return Promise.resolve({ success: true });
      });
    }

    const callsOf = (method: string): unknown[][] =>
      rpcCall.mock.calls.filter((c) => c[0] === method);

    /** `chat:continue` params today's code sends for `prompt` on tab-1. */
    const todaysContinueParams = (prompt: string): Record<string, unknown> => ({
      prompt,
      sessionId: 'sess-X',
      tabId: 'tab-1',
      clientMessageId: expect.any(String),
      name: 'Old chat',
      workspacePath: 'D:/repo',
      model: 'claude-opus-4',
      files: [],
      effort: 'medium',
    });

    beforeEach(() => {
      carryOver = TestBed.inject(ProviderCarryOverService);
      tabsSignal.set([
        makeTab({
          id: 'tab-1',
          claudeSessionId: 'sess-X',
          name: 'Old chat',
          providerId: 'anthropic',
        }),
        makeTab({ id: 'tab-2', claudeSessionId: 'sess-Y', name: 'Other' }),
      ]);
      activeProvider.set('openai-codex');
    });

    it('keeps unused uploads when a queued command meets a local carry-over refusal', async () => {
      const followUps = TestBed.inject(FollowUpQueueService);
      const restore = TestBed.inject(ComposerRestoreService);
      carryOver.setSwitching('tab-1', true);
      const ref = followUps.enqueue('tab-1', '/review', {
        files: ['ptah-upload:file-upload'],
        images: [
          { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
        ],
      });
      if (!ref) throw new Error('Expected queued command');
      for (let i = 0; i < 20; i++) await Promise.resolve();
      TestBed.tick();
      expect(restore.pendingFor('tab-1')).toBe('/review');
      expect(restore.pendingAttachmentsFor('tab-1')?.files).toEqual([
        expect.objectContaining({ path: 'ptah-upload:file-upload' }),
      ]);
      expect(restore.pendingAttachmentsFor('tab-1')?.images).toEqual([
        expect.objectContaining({ uploadId: 'image-upload' }),
      ]);
      expect(callsOf('chat:continue')).toEqual([]);
      expect(callsOf('chat:start')).toEqual([]);
    });

    describe('offer origin on a refused continue', () => {
      const REFUSED = {
        success: true,
        data: {
          success: false,
          errorCode: 'AUTH_REQUIRED',
          error: 'Sign in to Claude',
          providerId: 'anthropic',
        },
      };

      it('raises the provider mismatch banner with the refused session origin', async () => {
        const message =
          'This session runs on Claude (API); this workspace now uses Codex (subscription).';
        jest.spyOn(carryOver, 'offerFor').mockResolvedValue(undefined);
        routeRpc({
          'chat:continue': async () => ({
            success: true,
            data: {
              ...REFUSED.data,
              errorCode: 'PROVIDER_MISMATCH',
              error: message,
            },
          }),
        });

        await service.send('hello', { tabId: 'tab-1' });

        expect(flagAuthRequired).toHaveBeenCalledWith(
          'anthropic',
          message,
          { sessionId: 'sess-X', tabId: 'tab-1', workspacePath: 'D:/repo' },
          'PROVIDER_MISMATCH',
        );
      });

      it('binds the banner to the chat and asks for one offer (AC 1.1, 7.1)', async () => {
        const offerFor = jest
          .spyOn(carryOver, 'offerFor')
          .mockResolvedValue(undefined);
        flagAuthRequired.mockReturnValue(7);
        routeRpc({ 'chat:continue': () => Promise.resolve(REFUSED) });

        const outcome = await service.send('hello', { tabId: 'tab-1' });

        expect(outcome).toEqual({ success: false, error: 'Sign in to Claude' });
        expect(flagAuthRequired).toHaveBeenCalledWith(
          'anthropic',
          'Sign in to Claude',
          { sessionId: 'sess-X', tabId: 'tab-1', workspacePath: 'D:/repo' },
          'AUTH_REQUIRED',
        );
        expect(offerFor).toHaveBeenCalledTimes(1);
        expect(offerFor).toHaveBeenCalledWith(7);
      });

      it('keeps the refusal outcome when the offer check fails', async () => {
        jest
          .spyOn(carryOver, 'offerFor')
          .mockRejectedValue(new Error('check failed'));
        routeRpc({ 'chat:continue': () => Promise.resolve(REFUSED) });

        const outcome = await service.send('hello', { tabId: 'tab-1' });
        await Promise.resolve();

        expect(outcome).toEqual({ success: false, error: 'Sign in to Claude' });
        expect(tabsSignal()[0].status).toBe('loaded');
      });

      it('passes no origin on a refused chat:start', async () => {
        const offerFor = jest.spyOn(carryOver, 'offerFor');
        tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: null })]);
        rpcCall.mockResolvedValue(REFUSED);

        await service.send('hello', { tabId: 'tab-1' });

        expect(callsOf('chat:start')).toHaveLength(1);

        expect(flagAuthRequired).toHaveBeenCalledTimes(1);
        expect(flagAuthRequired).toHaveBeenCalledWith(
          'anthropic',
          'Sign in to Claude',
          undefined,
          'AUTH_REQUIRED',
        );
        expect(offerFor).not.toHaveBeenCalled();
      });

      it("passes no origin and sends today's /compact when the workspace is unknown (A4)", async () => {
        vscodeConfig.mockReturnValue({ workspaceRoot: '' });
        const offerFor = jest.spyOn(carryOver, 'offerFor');
        routeRpc({
          'workspace:getInfo': () => Promise.resolve({ success: false }),
          'chat:continue': () => Promise.resolve(REFUSED),
        });

        await service.send('/compact', { tabId: 'tab-1' });

        expect(callsOf('chat:carry-over-check')).toHaveLength(0);
        expect(callsOf('chat:continue')).toHaveLength(1);
        expect(flagAuthRequired).toHaveBeenCalledWith(
          'anthropic',
          'Sign in to Claude',
          undefined,
          'AUTH_REQUIRED',
        );
        expect(offerFor).not.toHaveBeenCalled();
      });
    });

    describe('pending guard (F3 Rev 1, AC 5.4)', () => {
      beforeEach(() => {
        jest
          .spyOn(carryOver, 'isPending')
          .mockImplementation((tabId: string) => tabId === 'tab-1');
        routeRpc({});
      });

      it('refuses a continue on the pending tab with no RPC', async () => {
        await expect(
          service.send('hello', { tabId: 'tab-1' }),
        ).resolves.toEqual({
          success: false,
          error: CARRY_OVER_BUSY_TEXT,
          attachmentsNeverAdmitted: true,
          keepDraft: true,
        });
        await expect(service.send('/compact')).resolves.toEqual({
          success: false,
          error: CARRY_OVER_BUSY_TEXT,
          attachmentsNeverAdmitted: true,
          keepDraft: true,
        });
        expect(rpcCall).not.toHaveBeenCalled();
      });

      it('refuses a start on the pending tab with no RPC', async () => {
        tabsSignal.set([makeTab({ id: 'tab-1', claudeSessionId: null })]);

        await expect(
          service.send('hello', { tabId: 'tab-1' }),
        ).resolves.toEqual({
          success: false,
          error: CARRY_OVER_BUSY_TEXT,
          attachmentsNeverAdmitted: true,
          keepDraft: true,
        });
        expect(rpcCall).not.toHaveBeenCalled();
      });

      it('still sends on another tab', async () => {
        await expect(
          service.send('hello', { tabId: 'tab-2' }),
        ).resolves.toEqual({ success: true });
        expect(callsOf('chat:continue')).toHaveLength(1);
      });
    });

    describe('/compact and work of the old session', () => {
      it('launches nothing while background agents run, and says why', async () => {
        TestBed.inject(BackgroundTaskStore).replace({
          sessionId: 'sess-X',
          tasks: [{ taskId: 't1', status: 'running' }],
        } as never);
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
        });
        await expect(
          service.send('/compact', { tabId: 'tab-1' }),
        ).resolves.toEqual({
          success: false,
          error: BACKGROUND_WORK_TEXT,
          attachmentsNeverAdmitted: true,
          errorIsFullText: true,
          keepDraft: true,
        });
        expect(callsOf('chat:carry-over')).toHaveLength(0);
        expect(callsOf('chat:continue')).toHaveLength(0);
      });

      it('says to wait when the host reports a running turn, and can retry', async () => {
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
          'chat:carry-over': () =>
            Promise.resolve(
              rpcSuccess({ success: false, reason: 'IN_FLIGHT', error: 'x' }),
            ),
        });
        for (let attempt = 1; attempt <= 2; attempt++) {
          await expect(
            service.send('/compact', { tabId: 'tab-1' }),
          ).resolves.toEqual({
            success: false,
            error: CARRY_OVER_IN_FLIGHT_TEXT,
            attachmentsNeverAdmitted: true,
            errorIsFullText: true,
            keepDraft: true,
          });
          expect(callsOf('chat:carry-over')).toHaveLength(attempt);
        }
      });
    });

    describe('provider switch in progress', () => {
      const refused = {
        success: false,
        error: CARRY_OVER_BUSY_TEXT,
        attachmentsNeverAdmitted: true,
        keepDraft: true,
      };

      it('refuses a send and a queued follow-up with no RPC and no bubble', async () => {
        routeRpc({});
        carryOver.setSwitching('tab-1', true);
        tabManager.setMessages.mockClear();
        await expect(
          service.send('hello', { tabId: 'tab-1' }),
        ).resolves.toEqual(refused);
        const queued = await service.submitQueuedFollowUp({
          content: 'queued',
          sessionId: 'sess-X' as SessionId,
          tabId: 'tab-1',
          clientMessageId: 'c1',
        });
        expect(queued.success).toBe(false);
        expect(queued.error).toBe(CARRY_OVER_BUSY_TEXT);
        expect(queued.data?.attachmentsNeverAdmitted).toBe(true);
        expect(rpcCall).not.toHaveBeenCalled();
        expect(tabManager.setMessages).not.toHaveBeenCalled();
      });

      it.each([true, false])(
        'refuses a send whose session check was running at the click (file exists: %s)',
        async (exists) => {
          routeRpc({
            'session:validate': async () => {
              carryOver.setSwitching('tab-1', true);
              return { success: true, data: { exists } };
            },
          });
          await expect(
            service.send('hello', { tabId: 'tab-1' }),
          ).resolves.toEqual(refused);
          expect(callsOf('chat:continue')).toHaveLength(0);
          expect(callsOf('chat:start')).toHaveLength(0);
        },
      );
    });

    describe('/compact trigger', () => {
      it('Claude -> Codex: one chat:carry-over, no chat:continue, no bubble (9.1, 9.2, 9.5)', async () => {
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
          'chat:carry-over': () => Promise.resolve(STARTED_CODEX),
        });

        await expect(
          service.send('/compact', { tabId: 'tab-1' }),
        ).resolves.toEqual({ success: true });

        expect(callsOf('chat:carry-over-check')).toEqual([
          [
            'chat:carry-over-check',
            { sessionId: 'sess-X', workspacePath: 'D:/repo' },
            { timeout: CARRY_OVER_CHECK_TIMEOUT_MS },
          ],
        ]);
        expect(callsOf('chat:carry-over')).toHaveLength(1);
        expect(callsOf('chat:carry-over')[0][1]).toEqual({
          sessionId: 'sess-X',
          tabId: 'tab-1',
          workspacePath: 'D:/repo',
          name: 'Old chat',
          requestId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          ),
        });
        expect(callsOf('chat:continue')).toHaveLength(0);
        expect(tabsSignal()[0].messages).toEqual([]);
        expect(recordBoundary).not.toHaveBeenCalled();
        expect(tabManager.markResuming).not.toHaveBeenCalled();
        expect(carryOver.isPending('tab-1')).toBe(true);
      });

      it('Codex -> Claude: the same path for a native Codex chat (RPC mocked)', async () => {
        tabsSignal.set([
          makeTab({
            id: 'tab-1',
            claudeSessionId: 'sess-X',
            name: 'Old chat',
            providerId: 'openai-codex',
          }),
        ]);
        activeProvider.set('anthropic');
        routeRpc({
          'chat:carry-over-check': () =>
            Promise.resolve(
              rpcSuccess({
                eligible: true,
                providerId: 'anthropic',
                providerName: 'Claude',
              }),
            ),
          'chat:carry-over': () =>
            Promise.resolve(
              rpcSuccess({
                success: true,
                providerId: 'anthropic',
                providerName: 'Claude',
              }),
            ),
        });

        await expect(
          service.send('/compact', { tabId: 'tab-1' }),
        ).resolves.toEqual({ success: true });

        expect(callsOf('chat:carry-over')).toHaveLength(1);
        expect(callsOf('chat:continue')).toHaveLength(0);
        expect(tabsSignal()[0].messages).toEqual([]);
      });

      it.each<{ label: string; check: () => Promise<unknown> }>([
        {
          label: 'not eligible',
          check: () => Promise.resolve(rpcSuccess({ eligible: false })),
        },
        {
          label: 'a check RPC error',
          check: () => Promise.resolve(rpcError('Internal error')),
        },
        {
          label: 'a check timeout',
          check: () => Promise.resolve(rpcError('Request timed out')),
        },
        {
          label: 'a thrown check',
          check: () => Promise.reject(new Error('socket closed')),
        },
      ])(
        "$label with no known provider mismatch sends today's chat:continue (AC 1.5, 9.3)",
        async ({ check }) => {
          tabsSignal.set([
            makeTab({
              id: 'tab-1',
              claudeSessionId: 'sess-X',
              name: 'Old chat',
            }),
          ]);
          routeRpc({ 'chat:carry-over-check': check });

          await expect(
            service.send('/compact', { tabId: 'tab-1' }),
          ).resolves.toEqual({ success: true });

          expect(callsOf('chat:carry-over')).toHaveLength(0);
          expect(callsOf('chat:continue')).toHaveLength(1);
          expect(callsOf('chat:continue')[0][1]).toEqual(
            todaysContinueParams('/compact'),
          );
        },
      );

      it("not eligible with a known mismatch still runs today's /compact", async () => {
        routeRpc({
          'chat:carry-over-check': () =>
            Promise.resolve(rpcSuccess({ eligible: false })),
        });

        await service.send('/compact', { tabId: 'tab-1' });

        expect(callsOf('chat:continue')).toHaveLength(1);
        expect(callsOf('chat:continue')[0][1]).toEqual(
          todaysContinueParams('/compact'),
        );
      });

      it.each<{ label: string; check: () => Promise<unknown> }>([
        {
          label: 'a check RPC error',
          check: () => Promise.resolve(rpcError('Internal error')),
        },
        {
          label: 'a check timeout',
          check: () => Promise.resolve(rpcError('Request timed out')),
        },
      ])(
        '$label with a known provider mismatch fails closed and sends nothing (P4 = A)',
        async ({ check }) => {
          routeRpc({ 'chat:carry-over-check': check });

          await expect(
            service.send('/compact', { tabId: 'tab-1' }),
          ).resolves.toEqual({
            success: false,
            error: CARRY_OVER_CHECK_FAILED_TEXT,
            attachmentsNeverAdmitted: true,
            errorIsFullText: true,
            keepDraft: true,
          });

          expect(callsOf('chat:continue')).toHaveLength(0);
          expect(callsOf('chat:carry-over')).toHaveLength(0);
          expect(tabsSignal()[0].messages).toEqual([]);
          expect(carryOver.isPending('tab-1')).toBe(false);
        },
      );

      it("a failed check with the same known provider runs today's /compact", async () => {
        activeProvider.set('anthropic');
        routeRpc({
          'chat:carry-over-check': () =>
            Promise.resolve(rpcError('Request timed out')),
        });

        await service.send('/compact', { tabId: 'tab-1' });

        expect(callsOf('chat:continue')).toHaveLength(1);
      });

      it.each(['anthropic', 'claude-cli'])(
        "a failed check for a tab stamped %s under the other direct Claude connection runs today's /compact",
        async (stored) => {
          tabsSignal.set([
            makeTab({
              id: 'tab-1',
              claudeSessionId: 'sess-X',
              name: 'Old chat',
              providerId: stored,
            }),
          ]);
          activeProvider.set(
            stored === 'anthropic' ? 'claude-cli' : 'anthropic',
          );
          routeRpc({
            'chat:carry-over-check': () =>
              Promise.resolve(rpcError('Request timed out')),
          });

          await service.send('/compact', { tabId: 'tab-1' });

          expect(callsOf('chat:continue')).toHaveLength(1);
        },
      );

      it("a failed check for a background-workspace tab runs today's /compact", async () => {
        backgroundTabsSignal.set([
          makeTab({
            id: 'tab-bg',
            claudeSessionId: 'sess-B',
            providerId: 'anthropic',
          }),
        ]);
        routeRpc({
          'chat:carry-over-check': () =>
            Promise.resolve(rpcError('Request timed out')),
        });

        await service.send('/compact', { tabId: 'tab-bg' });

        expect(callsOf('chat:continue')).toHaveLength(1);
      });

      it('redirects /compact with arguments and does not forward them (K21)', async () => {
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
          'chat:carry-over': () => Promise.resolve(STARTED_CODEX),
        });

        await service.send('/compact focus on tests', { tabId: 'tab-1' });

        expect(callsOf('chat:carry-over')).toHaveLength(1);
        expect(JSON.stringify(callsOf('chat:carry-over')[0][1])).not.toContain(
          'focus on tests',
        );
        expect(callsOf('chat:continue')).toHaveLength(0);
      });

      it.each(['/compactx', '/compact\nfoo', 'ultracode: /compact'])(
        'does not redirect %j',
        async (prompt) => {
          routeRpc({
            'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
          });

          await service.send(prompt, { tabId: 'tab-1' });

          expect(callsOf('chat:carry-over-check')).toHaveLength(0);
          expect(callsOf('chat:continue')).toHaveLength(1);
        },
      );

      it('gives the busy outcome when the session is already carried over elsewhere', async () => {
        jest.spyOn(carryOver, 'isBusy').mockReturnValue(true);
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
        });

        await expect(
          service.send('/compact', { tabId: 'tab-1' }),
        ).resolves.toEqual({
          success: false,
          error: CARRY_OVER_BUSY_TEXT,
          attachmentsNeverAdmitted: true,
          keepDraft: true,
        });

        expect(callsOf('chat:carry-over')).toHaveLength(0);
        expect(callsOf('chat:continue')).toHaveLength(0);
      });

      it('returns a carry-over failure as the send failure', async () => {
        routeRpc({
          'chat:carry-over-check': () => Promise.resolve(ELIGIBLE_CODEX),
          'chat:carry-over': () =>
            Promise.resolve(
              rpcSuccess({
                success: false,
                reason: 'HISTORY_UNREADABLE',
                error: 'unreadable',
              }),
            ),
        });

        const outcome = await service.send('/compact', { tabId: 'tab-1' });

        expect(outcome.success).toBe(false);
        expect(outcome.error).toEqual(expect.any(String));
        // No bubble holds the command, so the composer must keep it.
        expect(outcome.keepDraft).toBe(true);
        expect(tabsSignal()[0].messages).toEqual([]);
        expect(callsOf('chat:continue')).toHaveLength(0);
      });

      it('never checks eligibility for a plain prompt', async () => {
        routeRpc({});

        await service.send('hello again', { tabId: 'tab-1' });

        expect(callsOf('chat:carry-over-check')).toHaveLength(0);
        expect(callsOf('chat:continue')).toHaveLength(1);
      });
    });
  });

  describe('session folder unavailable', () => {
    const sessionId = 'sess-missing-folder' as SessionId;
    const tabId = 'tab-1';
    const failure = {
      success: false,
      error: SESSION_FOLDER_UNAVAILABLE_TEXT,
      errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
    };
    let store: SessionFolderUnavailableStore;

    beforeEach(() => {
      store = TestBed.inject(SessionFolderUnavailableStore);
      tabsSignal.set([makeTab({ id: tabId, claudeSessionId: sessionId })]);
      rpcCall.mockImplementation(async (method: string) =>
        method === 'session:validate'
          ? rpcSuccess({ exists: true })
          : rpcSuccess(failure),
      );
    });

    it.each(['second follow-up', '/review'])(
      'keeps upload references for %s pumped into a recorded local folder block',
      async (content) => {
        const followUps = TestBed.inject(FollowUpQueueService);
        const queue = TestBed.inject(QueuedFollowUpStore);
        const restore = TestBed.inject(ComposerRestoreService);
        const showInfo = jest.spyOn(
          TestBed.inject(ActionBannerService),
          'showInfo',
        );
        tabsSignal.set([
          makeTab({
            id: tabId,
            claudeSessionId: sessionId,
            status: 'streaming',
          }),
        ]);
        let resolveFirst!: (value: unknown) => void;
        rpcCall.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        );
        const first = followUps.enqueue(tabId, 'first follow-up');
        const second = followUps.enqueue(tabId, content, {
          files: ['ptah-upload:file-upload'],
          images: [
            { uploadId: 'image-upload' } as unknown as InlineImageAttachment,
          ],
        });
        if (!first || !second) throw new Error('Expected queued follow-ups');
        expect(queue.get(first.clientMessageId)?.phase).toBe('submitting');
        expect(queue.get(second.clientMessageId)?.phase).toBe('held');
        tabsSignal.set([
          makeTab({ id: tabId, claudeSessionId: sessionId, status: 'loaded' }),
        ]);
        resolveFirst(rpcSuccess(failure));
        for (let i = 0; i < 20; i++) await Promise.resolve();
        TestBed.tick();
        for (let i = 0; i < 20; i++) await Promise.resolve();

        expect(store.forTab(tabId)).toBe(failure.error);
        expect(rpcCall).toHaveBeenCalledTimes(1);
        expect(rpcCall).toHaveBeenCalledWith(
          'chat:continue',
          expect.objectContaining({
            clientMessageId: first.clientMessageId,
          }),
        );
        expect(queue.get(second.clientMessageId)).toBeNull();
        expect(restore.pendingFor(tabId)).toContain(content);
        expect(restore.pendingAttachmentsFor(tabId)?.files).toEqual([
          expect.objectContaining({
            path: 'ptah-upload:file-upload',
            name: 'Attached file',
          }),
        ]);
        expect(restore.pendingAttachmentsFor(tabId)?.images).toEqual([
          expect.objectContaining({ uploadId: 'image-upload' }),
        ]);
        expect(showInfo).not.toHaveBeenCalled();
      },
    );

    it('withdraws a refused continue and blocks repeats before any RPC', async () => {
      const expected = { ...failure, errorAlreadyShown: true };
      await expect(service.send('first', { tabId })).resolves.toEqual(expected);
      expect(store.forTab(tabId)).toBe(failure.error);
      expect(tabsSignal()[0].messages).toHaveLength(0);
      rpcCall.mockClear();

      const localExpected = { ...expected, attachmentsNeverAdmitted: true };
      await expect(service.send('second', { tabId })).resolves.toEqual(
        localExpected,
      );
      await expect(service.send('third')).resolves.toEqual(localExpected);
      await expect(
        service.submitQueuedFollowUp({
          content: 'queued',
          tabId,
          sessionId,
          clientMessageId: 'follow-up',
        }),
      ).resolves.toMatchObject(failure);
      expect(rpcCall).not.toHaveBeenCalled();
      expect(consoleWarn).toHaveBeenCalledTimes(1);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('isolates folder blocks by tab and clears only the closed tab', async () => {
      const otherId = 'tab-2';
      tabsSignal.update((tabs) => [
        ...tabs,
        makeTab({ id: otherId, claudeSessionId: sessionId }),
      ]);
      await service.send('first', { tabId });
      expect(store.forTab(tabId)).toBe(failure.error);
      expect(store.forTab(otherId)).toBeNull();
      await service.send('second', { tabId: otherId });
      expect(store.forTab(otherId)).toBe(failure.error);

      // Keep both keys live so only the close callback can clear the block.
      const onClose: (event: { tabId: string }) => void =
        tabManager.onTabClosed.mock.calls[0][0];
      onClose({ tabId });
      expect(store.forTab(tabId)).toBeNull();
      expect(store.forTab(otherId)).toBe(failure.error);
    });

    it('defers a budget advisory before validation while the folder is unavailable', async () => {
      await service.send('first', { tabId });
      rpcCall.mockClear();
      const check = jest.fn(async () => true);
      await expect(
        service.sendBudgetAdvisory('budget', tabId, sessionId, check),
      ).resolves.toEqual({ success: false, advisoryDeferred: true });
      expect(check).not.toHaveBeenCalled();
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('reports a late folder failure for an obsolete session as unseen', async () => {
      rpcCall.mockImplementation(async (method: string) => {
        if (method === 'session:validate') return rpcSuccess({ exists: true });
        tabsSignal.set([
          makeTab({ id: tabId, claudeSessionId: 'replacement' as SessionId }),
        ]);
        return rpcSuccess(failure);
      });
      await expect(service.send('first', { tabId })).resolves.toEqual({
        ...failure,
        errorAlreadyShown: false,
      });
      expect(store.forTab(tabId)).toBeNull();
    });

    it('withdraws an unavailable start and keeps the next send local', async () => {
      tabsSignal.set([makeTab({ id: tabId })]);
      rpcCall.mockResolvedValue(rpcError(failure.error, failure.errorCode));
      await expect(service.send('start')).resolves.toMatchObject({
        ...failure,
        errorAlreadyShown: true,
      });
      expect(tabsSignal()[0].messages).toHaveLength(0);
      expect(tabManager.isTabStreaming(tabId)).toBe(false);
      rpcCall.mockClear();
      await expect(service.send('retry')).resolves.toMatchObject(failure);
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('allows a send after the worktree changes and clears on success', async () => {
      await service.send('first');
      expect(store.forTab(tabId)).toBe(failure.error);
      tabsSignal.set([
        makeTab({
          id: tabId,
          claudeSessionId: sessionId,
          agentOrigin: {
            parentTabId: 'parent-1',
            parentSessionId: null,
            label: 'Worker',
            branch: 'fix/wt',
            worktreePath: 'D:/repo/restored-wt',
            startedAt: 1,
          },
        }),
      ]);
      expect(store.forTab(tabId)).toBeNull();
      rpcCall.mockImplementation(async (method: string) => {
        if (method === 'session:validate') return rpcSuccess({ exists: true });
        // Another request reports the folder missing while this send is in flight.
        store.mark(tabId, store.key(tabId), failure.error);
        return rpcSuccess({ success: true });
      });
      await expect(service.send('retry')).resolves.toEqual({ success: true });
      expect(rpcCall).toHaveBeenCalledWith(
        'chat:continue',
        expect.objectContaining({ prompt: 'retry' }),
        expect.anything(),
      );
      expect(store.forTab(tabId)).toBeNull();
    });

    it('drops the notice when the owning workspace changes', async () => {
      const workspace = signal('D:/repo');
      tabManager.findTabByIdAcrossWorkspaces.mockImplementation(() => ({
        tab: tabsSignal()[0],
        workspacePath: workspace(),
      }));
      await service.send('first');
      expect(store.forTab(tabId)).toBe(failure.error);
      workspace.set('D:/other');
      TestBed.flushEffects();
      expect(store.forTab(tabId)).toBeNull();
      workspace.set('D:/repo');
      expect(store.forTab(tabId)).toBeNull();
    });
  });

  describe('bot tabs', () => {
    const TAB = '11111111-1111-4111-8111-111111111111';
    const SESSION = '22222222-2222-4222-8222-222222222222';
    const RUN = '33333333-3333-4333-8333-333333333333';
    const bot = {
      botId: 'helper',
      botName: 'Helper',
      workspaceRoot: 'D:/repo',
      conversationId: 'conversation-1',
    };
    const openBot = (claudeSessionId: string | null = null): void => {
      tabsSignal.set([makeTab({ id: TAB, claudeSessionId, bot })]);
      activeTabIdSignal.set(TAB);
    };
    const methods = (): string[] => rpcCall.mock.calls.map((c) => c[0]);
    const continueParams = () =>
      rpcCall.mock.calls.find((c) => c[0] === 'chat:continue')?.[1];

    it('continues with the tab id before the first turn and binds the session of the reply', async () => {
      openBot();
      rpcCall.mockResolvedValue(
        rpcSuccess({ success: true, sessionId: SESSION as SessionId }),
      );

      const outcome = await service.send('hello', {
        tabId: TAB,
        files: ['a.md'],
        images: [{ data: 'aGk=', mediaType: 'image/png' }],
        voice: true,
      });

      expect(outcome).toEqual({ success: true });
      expect(methods()).toEqual(['chat:continue']);
      expect(continueParams()).toMatchObject({
        prompt: 'hello',
        sessionId: TAB,
        tabId: TAB,
        files: ['a.md'],
        images: [{ data: 'aGk=', mediaType: 'image/png' }],
        voice: true,
      });
      expect(tabManager.attachSession).toHaveBeenCalledWith(TAB, SESSION);
      expect(tabsSignal()[0].messages[0].sessionId).toBeUndefined();
    });

    it('does not revive the first turn when its reply comes after Stop', async () => {
      openBot();
      let answer: (reply: unknown) => void = () => undefined;
      rpcCall.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );

      const sending = service.send('hello', { tabId: TAB, idleOnly: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(methods()).toEqual(['chat:continue']);
      // What Stop does for a tab whose turn has no session yet.
      service.beginStopForTab(TAB);
      answer(rpcSuccess({ success: true, sessionId: SESSION as SessionId }));
      const outcome = await sending;
      service.endStopForTab(TAB);

      expect(outcome).toEqual({ success: true });
      expect(tabManager.attachSession).toHaveBeenCalledWith(TAB, SESSION);
      expect(tabManager.markStreaming).not.toHaveBeenCalled();
      expect(tabManager.markTabStreaming).not.toHaveBeenCalled();
      expect(tabManager.markTabIdle).toHaveBeenCalledWith(TAB);
    });

    it('starts the turn of a first send that no Stop touched', async () => {
      openBot();
      rpcCall.mockResolvedValue(
        rpcSuccess({ success: true, sessionId: SESSION as SessionId }),
      );

      await service.send('hello', { tabId: TAB, idleOnly: true });

      expect(tabManager.markStreaming).toHaveBeenCalledWith(TAB);
    });

    it('uses the bound session, validates nothing and sends none of the chat settings', async () => {
      openBot(SESSION);
      rpcCall.mockResolvedValue(rpcSuccess({ success: true }));

      await service.send('/compact', { tabId: TAB, effort: 'high' });

      expect(methods()).toEqual(['chat:continue']);
      const params = continueParams();
      expect(params).toMatchObject({ sessionId: SESSION, prompt: '/compact' });
      for (const key of [
        'model',
        'effort',
        'systemPrompt',
        'sessionRole',
        'delegateFirst',
        'voice',
      ])
        expect(params).not.toHaveProperty(key);
      expect(tabManager.attachSession).not.toHaveBeenCalled();
    });

    it('does not add the ultracode keyword', async () => {
      openBot(SESSION);
      rpcCall.mockResolvedValue(rpcSuccess({ success: true }));
      await TestBed.inject(UltracodeStateService).enable();

      await service.send('hello', { tabId: TAB });

      expect(continueParams().prompt).toBe('hello');
    });

    it('shows a refusal in plain words and never falls back to a new chat', async () => {
      openBot(SESSION);
      rpcCall.mockResolvedValue({
        ...rpcError('raw host text'),
        errorCode: 'BOT_SESSION_OWNED',
      });

      const outcome = await service.send('hello', { tabId: TAB });

      expect(outcome.success).toBe(false);
      expect(outcome.error).toBe(
        'This session belongs to a bot. Open the bot again to continue.',
      );
      expect(methods()).not.toContain('chat:start');
      expect(tabManager.detachSessionAndMarkLoaded).not.toHaveBeenCalled();
      expect(tabsSignal()[0].status).toBe('loaded');
      expect(streamingTabIds.has(TAB)).toBe(false);
    });

    it('settles /rollover at once and leaves the next session to the next tab', async () => {
      openBot();
      rpcCall.mockResolvedValue(
        rpcSuccess({ success: true, sessionId: SESSION as SessionId }),
      );

      const outcome = await service.send('/rollover', { tabId: TAB });

      expect(outcome).toEqual({ success: true, settled: true });
      expect(continueParams().prompt).toBe('/rollover');
      expect(tabManager.attachSession).not.toHaveBeenCalled();
      expect(streamingTabIds.has(TAB)).toBe(false);
      // The host can answer success and keep the session.
      expect(tabsSignal()[0].messages).toEqual([]);
    });

    it('waits longer than the host for /rollover and uses the default timeout for a message', async () => {
      openBot(SESSION);
      rpcCall.mockResolvedValue(rpcSuccess({ success: true }));

      await service.send('hello', { tabId: TAB });
      await service.send('/rollover', { tabId: TAB });

      const [message, rollover] = rpcCall.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(message[2].timeout).toBeUndefined();
      expect(rollover[1]).toMatchObject({ prompt: '/rollover' });
      expect(rollover[2].timeout).toBe(210_000);
    });

    describe('/rollover without the push that moves the bot', () => {
      beforeEach(() => {
        openBot(SESSION);
        rpcCall.mockResolvedValue(rpcSuccess({ success: true, settled: true }));
      });

      it('asks the host about the conversation while the old tab is still open', async () => {
        await service.send('/rollover', { tabId: TAB });

        expect(refreshConversation).toHaveBeenCalledWith(bot.conversationId);
      });

      it('does not ask when the push has already replaced the tab', async () => {
        rpcCall.mockImplementation(async () => {
          tabsSignal.set([]);
          return rpcSuccess({ success: true, settled: true });
        });

        await service.send('/rollover', { tabId: TAB });

        expect(refreshConversation).not.toHaveBeenCalled();
      });

      it('does not ask after an ordinary message', async () => {
        rpcCall.mockResolvedValue(rpcSuccess({ success: true }));

        await service.send('hello', { tabId: TAB });

        expect(refreshConversation).not.toHaveBeenCalled();
      });
    });

    it.each([
      ['is refused', () => Promise.resolve(rpcError('raw host text'))],
      ['throws', () => Promise.reject(new Error('raw'))],
    ])('leaves no /rollover bubble when the command %s', async (_l, reply) => {
      openBot(SESSION);
      rpcCall.mockImplementation(reply);

      const outcome = await service.send('/rollover', { tabId: TAB });

      expect(outcome.success).toBe(false);
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(tabsSignal()[0].status).toBe('loaded');
    });

    it.each([
      [
        'is refused',
        () =>
          Promise.resolve({
            ...rpcError('raw host text'),
            errorCode: 'BOT_ACTIVE_WORK',
          }),
      ],
      ['throws', () => Promise.reject(new Error('raw'))],
    ])(
      'keeps the running turn of the bot stoppable when /rollover %s',
      async (_l, reply) => {
        openBot(SESSION);
        tabsSignal.update(([tab]) => [{ ...tab, status: 'streaming' }]);
        tabManager.markTabStreaming(TAB);
        rpcCall.mockImplementation(reply);

        const outcome = await service.send('/rollover', { tabId: TAB });

        expect(outcome.success).toBe(false);
        expect(tabsSignal()[0].status).toBe('streaming');
        expect(streamingTabIds.has(TAB)).toBe(true);
        expect(sessionManager.setStatus).toHaveBeenLastCalledWith('streaming');
      },
    );

    it('shows a direct send that the busy bot queued as a queued card, not a bubble', async () => {
      openBot(SESSION);
      rpcCall.mockResolvedValue(
        rpcSuccess({
          success: true,
          queueState: 'queued',
          queuedMessageId: RUN,
        }),
      );

      const outcome = await service.send('later', { tabId: TAB, voice: true });

      expect(outcome).toMatchObject({
        success: true,
        queued: { clientMessageId: RUN, tabId: TAB },
      });
      expect(tabsSignal()[0].messages).toEqual([]);
      expect(tabsSignal()[0].status).toBe('loaded');
      expect(TestBed.inject(QueuedFollowUpStore).get(RUN)).toMatchObject({
        phase: 'queued',
        content: 'later',
        options: { voice: true },
      });
    });

    it.each([
      ['queued', { queueState: 'queued', queuedMessageId: RUN }],
      ['admitted', { queueState: 'admitted' }],
    ] as const)(
      'does not mark a tab streaming that was replaced before the %s reply',
      async (_l, reply) => {
        openBot(SESSION);
        rpcCall.mockImplementation(async () => {
          const next = makeTab({ id: 'tab-next', claudeSessionId: null, bot });
          tabsSignal.set([next]);
          activeTabIdSignal.set(next.id);
          return rpcSuccess({ success: true, ...reply });
        });

        const outcome = await service.send('later', { tabId: TAB });

        expect(outcome).toEqual({ success: true });
        expect(streamingTabIds.size).toBe(0);
        expect(tabManager.markStreaming).not.toHaveBeenCalled();
        expect(sessionManager.setStatus).toHaveBeenLastCalledWith('loaded');
      },
    );

    describe('message id of a retried send', () => {
      const UUID =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      const IMAGE = { data: 'aGk=', mediaType: 'image/png' as const };
      const timeout = () => rpcError('RPC timeout: chat:continue');
      const sentIds = (): string[] =>
        rpcCall.mock.calls
          .filter(([method]) => method === 'chat:continue')
          .map(([, params]) => params.clientMessageId);
      const send = (text: string, extra = {}) =>
        service.send(text, { tabId: TAB, idleOnly: true, ...extra });

      beforeEach(() => openBot(SESSION));

      it.each([
        ['times out', () => Promise.resolve(timeout())],
        ['throws', () => Promise.reject(new Error('lost'))],
        [
          'is a storage failure that can follow the stored run',
          () =>
            Promise.resolve({
              ...rpcError('raw'),
              errorCode: 'PERSISTENCE_UNAVAILABLE',
            }),
        ],
      ])('keeps one UUID while the reply %s', async (_l, reply) => {
        rpcCall.mockImplementation(reply);
        const attachments = { files: ['a.md'], images: [IMAGE] };

        await send('run it', attachments);
        await send('run it', { files: ['a.md'], images: [{ ...IMAGE }] });
        await send('run it', attachments);

        const [first, ...retries] = sentIds();
        expect(first).toMatch(UUID);
        expect(retries).toEqual([first, first]);
        const bubbles = tabsSignal()[0].messages.map((m) => m.id);
        expect(new Set(bubbles).size).toBe(3);
      });

      it.each([
        ['text', 'run it again', { files: ['a.md'], images: [IMAGE] }],
        ['files', 'run it', { files: ['b.md'], images: [IMAGE] }],
        [
          'images',
          'run it',
          { files: ['a.md'], images: [{ ...IMAGE, data: 'aG8=' }] },
        ],
      ])('uses a new id after changed %s', async (_l, text, attachments) => {
        rpcCall.mockResolvedValue(timeout());

        await send('run it', { files: ['a.md'], images: [IMAGE] });
        await send(text, attachments);
        await send('run it', { files: ['a.md'], images: [IMAGE] });

        expect(new Set(sentIds()).size).toBe(3);
      });

      it.each([
        ['success', () => rpcSuccess({ success: true })],
        [
          'a refusal in the reply',
          () =>
            rpcSuccess({ success: false, errorCode: 'SESSION_ENDED' as const }),
        ],
      ])('uses a new id after %s', async (_l, reply) => {
        rpcCall.mockResolvedValueOnce(timeout()).mockResolvedValue(reply());

        await send('run it');
        await send('run it');
        tabsSignal.update(([tab]) => [{ ...tab, status: 'loaded' }]);
        streamingTabIds.clear();
        await send('run it');

        const [first, retry, next] = sentIds();
        expect(retry).toBe(first);
        expect(next).toMatch(UUID);
        expect(next).not.toBe(first);
      });

      it.each(['direct', 'queued'])(
        'keeps the original id after a %s retry is refused before the host checks for a run',
        async (path) => {
          rpcCall
            .mockResolvedValueOnce(timeout())
            .mockResolvedValueOnce({
              ...rpcError('raw'),
              errorCode: 'BOT_DISABLED',
            })
            .mockResolvedValue(rpcSuccess({ success: true }));
          await send('run it');
          const [first] = sentIds();
          if (path === 'queued') {
            await service.submitQueuedFollowUp({
              content: 'run it',
              sessionId: SESSION as SessionId,
              tabId: TAB,
              clientMessageId: service.botRetryId(TAB, 'run it') ?? RUN,
            });
          } else {
            await send('run it');
          }
          await send('run it');
          expect(sentIds()).toEqual([first, first, first]);
          expect(service.botRetryId(TAB, 'run it')).toBeUndefined();
        },
      );

      it('does not reserve an id for a first attempt refused before admission', async () => {
        rpcCall.mockResolvedValue({
          ...rpcError('raw'),
          errorCode: 'BOT_DISABLED',
        });
        await send('run it');
        expect(service.botRetryId(TAB, 'run it')).toBeUndefined();
      });

      it('uses a new id after Stop', async () => {
        rpcCall.mockResolvedValue(timeout());

        await send('run it');
        service.beginStopForTab(TAB);
        service.endStopForTab(TAB);
        await send('run it');

        const [first, next] = sentIds();
        expect(next).not.toBe(first);
      });

      it('keeps the id when a rollover replaces the tab before the retry', async () => {
        const NEXT = TabId.from('44444444-4444-4444-8444-444444444444');
        Object.assign(tabManager, {
          findBotTabByConversation: jest.fn(
            () => tabsSignal().find((tab) => tab.id === NEXT) ?? null,
          ),
        });
        rpcCall.mockResolvedValue(timeout());

        await send('run it');
        // The replacement opens first, then the old tab closes.
        tabsSignal.update(([old]) => [
          { ...old, id: NEXT, claudeSessionId: null },
        ]);
        activeTabIdSignal.set(NEXT);
        tabManager.onTabClosed.mock.calls[0][0]({ tabId: TAB });
        await service.send('run it', { tabId: NEXT, idleOnly: true });

        const [first, retry] = sentIds();
        expect(retry).toBe(first);
      });

      it('forgets the id when the bot tab closes without a replacement', async () => {
        Object.assign(tabManager, {
          findBotTabByConversation: jest.fn(() => null),
        });
        rpcCall.mockResolvedValue(timeout());

        await send('run it');
        tabManager.onTabClosed.mock.calls[0][0]({ tabId: TAB });
        await send('run it');

        const [first, next] = sentIds();
        expect(next).not.toBe(first);
      });

      it('keeps the id when the retry goes through the queue, for that message only', async () => {
        rpcCall
          .mockResolvedValueOnce(timeout())
          .mockResolvedValue(
            rpcSuccess({ success: true, queueState: 'admitted' }),
          );
        const queue = (
          content: string,
          clientMessageId = service.botRetryId(TAB, content) ?? RUN,
        ) =>
          service.submitQueuedFollowUp({
            content,
            sessionId: SESSION as SessionId,
            tabId: TAB,
            clientMessageId,
          });

        await send('run it');
        await queue('other');
        // An older held copy already has its own id, even for matching text.
        await queue('run it', RUN);
        await queue('run it');
        await queue('run it');

        const [first] = sentIds();
        expect(sentIds()).toEqual([first, RUN, RUN, first, RUN]);
      });

      it('keeps the bubble id as the message id of an ordinary chat', async () => {
        tabsSignal.set([makeTab({ id: TAB, claudeSessionId: SESSION })]);
        rpcCall.mockImplementation(async (method: string) =>
          method === 'session:validate'
            ? rpcSuccess({ exists: true })
            : rpcSuccess({ success: true }),
        );

        await send('hello');

        expect(sentIds()).toEqual([tabsSignal()[0].messages[0].id]);
      });
    });

    it('sends a queued follow-up with the same key, the voice flag and no chat settings', async () => {
      openBot();
      rpcCall.mockResolvedValue(
        rpcSuccess({
          success: true,
          queueState: 'admitted',
          sessionId: SESSION as SessionId,
        }),
      );

      await service.submitQueuedFollowUp({
        content: 'next',
        sessionId: TAB as SessionId,
        tabId: TAB,
        clientMessageId: RUN,
        options: { voice: true, effort: 'high' },
      });

      expect(continueParams()).toMatchObject({
        sessionId: TAB,
        clientMessageId: RUN,
        voice: true,
      });
      expect(continueParams()).not.toHaveProperty('model');
      expect(continueParams()).not.toHaveProperty('effort');
      expect(tabManager.attachSession).toHaveBeenCalledWith(TAB, SESSION);
    });
  });

  it('carries the voice flag of an ordinary chat', async () => {
    tabsSignal.set([
      makeTab({
        id: 'tab-1',
        claudeSessionId: '22222222-2222-4222-8222-222222222222',
      }),
    ]);
    rpcCall.mockImplementation(async (method: string) =>
      method === 'session:validate'
        ? rpcSuccess({ exists: true })
        : rpcSuccess({ success: true }),
    );

    await service.send('hello', { tabId: 'tab-1', voice: true });

    expect(rpcCall).toHaveBeenCalledWith(
      'chat:continue',
      expect.objectContaining({ voice: true }),
      expect.anything(),
    );
  });
});

describe('MessageSenderService (sender-only TestBed without prior FollowUpQueueService injection)', () => {
  function setupSenderOnly() {
    const tabsSignal = signal<TabState[]>([makeTab({ id: 'tab-1' })]);
    const rpcCall = jest.fn();
    const tabManager = {
      tabs: tabsSignal.asReadonly(),
      backgroundTabsRevision: signal(0),
      streamingTabIds: signal(new Set<string>()),
      removedWorkspace$: signal(null),
      isTabStreaming: jest.fn(() => false),
      activeTabId: jest.fn(() => 'tab-1'),
      activeTab: jest.fn(() => tabsSignal()[0]),
      activeWorkspacePath: 'D:/repo',
      findTabByIdAcrossWorkspaces: jest.fn((id: string) => {
        const tab = tabsSignal().find((t) => t.id === id);
        return tab ? { tab, workspacePath: 'D:/repo' } : null;
      }),
      findBackgroundTabsBySessionId: jest.fn(() => []),
      onTabClosed: jest.fn(() => () => undefined),
      setMessages: jest.fn(),
      markTabStreaming: jest.fn(),
      markTabIdle: jest.fn(),
      markLoaded: jest.fn(),
      markStreaming: jest.fn(),
      applyNewConversationStreaming: jest.fn(),
      appendUserMessageAndResetStreaming: jest.fn(),
      consumeFirstMessagePreamble: jest.fn(() => null),
      createAbortController: jest.fn(() => new AbortController().signal),
      getAbortSignal: jest.fn(() => undefined),
      setLastTerminalReason: jest.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        SessionAgentRosterService,
        {
          provide: AgentMonitorStore,
          useValue: { subagents: signal(new Map()), agents: signal([]) },
        },
        { provide: BackgroundAgentStore, useValue: { agents: signal([]) } },
        {
          provide: PermissionHandlerService,
          useValue: {
            routingTargetRevision: signal(0),
            permissionRequests: signal([]),
            questionRequests: signal([]),
            targetTabsFor: jest.fn(() => []),
          },
        },
        {
          provide: StreamViewportController,
          useValue: { tierFor: () => 'focused' },
        },
        { provide: TabManagerService, useValue: tabManager },
        {
          provide: SessionManager,
          useValue: {
            setStatus: jest.fn(),
            setSessionId: jest.fn(),
            clearNodeMaps: jest.fn(),
            failSession: jest.fn(),
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: {
            recordUserPromptBoundary: jest.fn(),
            removeUserPromptBoundary: jest.fn(),
            retirePendingPrompt: jest.fn(),
          },
        },
        {
          provide: MessageValidationService,
          useValue: {
            validate: jest.fn(() => ({ valid: true })),
            sanitize: jest.fn((s: string) => s.trim()),
          },
        },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: VSCodeService,
          useValue: {
            config: jest.fn(() => ({ workspaceRoot: 'D:/repo' })),
            postMessage: jest.fn(),
          },
        },
        {
          provide: ModelStateService,
          useValue: {
            currentModel: jest.fn(() => 'claude-opus-4'),
            availableModels: jest.fn(() => [
              { id: 'claude-opus-4', name: 'Claude Opus 4', isSelected: true },
            ]),
          },
        },
        {
          provide: EffortStateService,
          useValue: {
            currentEffort: jest.fn(() => 'medium'),
            setEffort: jest.fn(async () => true),
          },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: jest.fn(() => null) },
        },
        {
          provide: AuthStateService,
          useValue: {
            flagAuthRequired: jest.fn(() => 1),
            authRequiredBanner: signal(null),
            activeProviderId: signal('anthropic'),
            persistedAuthMethod: signal('apiKey'),
            isLoading: signal(false),
            clearAuthRequiredBanner: jest.fn(),
          },
        },
      ],
    });

    return {
      sender: TestBed.inject(MessageSenderService),
      bridgeSlot: TestBed.inject(FollowUpQueueBridgeSlot),
      rpcCall,
    };
  }

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('refuses a second pre-bind send with Chat is still starting and keepDraft when bridge is not built and never calls chat:start twice', async () => {
    const { sender, bridgeSlot, rpcCall } = setupSenderOnly();
    expect(bridgeSlot.current).toBeNull();

    let finishStart: (value: {
      success: boolean;
      data?: { success: boolean };
    }) => void = () => undefined;
    rpcCall.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStart = resolve;
        }),
    );

    const first = sender.send('first', { tabId: 'tab-1' });
    await Promise.resolve();
    const secondOutcome = await sender.send('second', { tabId: 'tab-1' });

    expect(secondOutcome).toEqual({
      success: false,
      error: 'Chat is still starting',
      keepDraft: true,
    });
    expect(
      rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
    ).toHaveLength(1);

    // Also covers the post-RPC awaitingBind window before claudeSessionId binds.
    finishStart({ success: true, data: { success: true } });
    await expect(first).resolves.toEqual({ success: true });
    const thirdOutcome = await sender.send('third', { tabId: 'tab-1' });
    expect(thirdOutcome).toEqual({
      success: false,
      error: 'Chat is still starting',
      keepDraft: true,
    });
    expect(
      rpcCall.mock.calls.filter(([method]) => method === 'chat:start'),
    ).toHaveLength(1);
  });
});
