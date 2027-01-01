/**
 * ChatViewComponent — unit spec.
 *
 * Covers the rewind-flow guards now that the backend auto-resumes inactive
 * sessions transparently (see `SessionRpcHandlers.registerRewindFiles` →
 * `ChatSessionService.ensureSessionActiveForRewind`). The previous
 * "session-not-active" frontend retry dance has been removed, so the cases
 * exercised here are:
 *
 * 1. sessionIsActive === false UI guard fires before any RPC.
 * 2. dryRun failure (including residual session-not-active) surfaces a
 *    single error toast — no resume retry.
 *
 * Testing strategy: construct ChatViewComponent via TestBed with minimal
 * value stubs for all injected services. The heavy Angular template is not
 * rendered (no compileComponents required since we only test TypeScript logic).
 *
 * Note: ngx-markdown must be mocked before any import that transitively
 * loads it (the component imports from @ptah-extension/chat-ui which pulls it).
 */

import { provideSurfaceActiveTesting } from '@ptah-extension/core/testing';
import {
  Component,
  Input,
  NgModule,
  NO_ERRORS_SCHEMA,
  ChangeDetectionStrategy,
  LOCALE_ID,
  signal,
  type WritableSignal,
} from '@angular/core';

// Stub ngx-markdown (ESM-only bundle) BEFORE any component import.
jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div data-test="markdown-stub">{{ data }}</div>`,
  })
  class MarkdownStubComponent {
    @Input() data: string | null | undefined = '';
  }

  @NgModule({
    imports: [MarkdownStubComponent],
    exports: [MarkdownStubComponent],
  })
  class MarkdownModule {}

  return {
    MarkdownModule,
    MarkdownComponent: MarkdownStubComponent,
    provideMarkdown: () => [],
    MARKED_OPTIONS: 'MARKED_OPTIONS',
    CLIPBOARD_OPTIONS: 'CLIPBOARD_OPTIONS',
    MARKED_EXTENSIONS: 'MARKED_EXTENSIONS',
    MERMAID_OPTIONS: 'MERMAID_OPTIONS',
    SANITIZE: 'SANITIZE',
  };
});

import { TestBed } from '@angular/core/testing';
import { FollowUpQueueService } from '../../services/chat-store/follow-up-queue.service';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import {
  ChatViewComponent,
  AGENT_PANEL_OVERLAY_BREAKPOINT,
} from './chat-view.component';
import {
  toStatsLimitLaneRun,
  type SessionStatsSource,
} from '../../services/session-stats/session-stats-source';
import { SessionInspectorStore } from '../../services/session-inspector';
import { ChatStore } from '../../services/chat.store';
import { ActionBannerService } from '../../services/action-banner.service';
import {
  ProviderCarryOverService,
  type CarryOverOffer,
} from '../../services/provider-carry-over.service';
import { ProviderSessionResumeNoticeService } from '../../services/provider-session-resume-notice.service';
import { SessionHistoryReplayer } from '../../services/chat-store/session-history-replayer.service';
import { HistoryPagingService } from '../../services/chat-store/history-paging.service';
import {
  VSCodeService,
  ClaudeRpcService,
  AppStateManager,
  AuthStateService,
  CodexSignInService,
  type AuthRequiredBanner,
  LoggingService,
  NotificationService,
  PlanLimitsStore,
  ElectronLayoutService,
  ThemeService,
  type PlanLimitsSurfaceScope,
} from '@ptah-extension/core';
import { DisplayDockState } from '../../services/display-dock/display-dock.state';
import { ArtifactStore } from '../../services/artifact.store';
import { DisplayWindowSync } from '../../services/display-window/display-window-sync.service';
import { RemoteDisplaySheetComponent } from './remote-display-sheet/remote-display-sheet.component';
import { AuthRequiredBannerComponent } from '../molecules/notifications/auth-required-banner.component';
import { CodexSignInBlockComponent } from '../../settings/providers/connection-drawer/codex-sign-in-block.component';
import type {
  PlanLimitOwnerSnapshot,
  PlanLimitsSnapshot,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import { formatLocalAbsolute } from '@ptah-extension/shared';
import {
  BotTabStateStore,
  TabManagerService,
  ConversationRegistry,
  TabSessionBinding,
  ConfirmationDialogService,
} from '@ptah-extension/chat-state';
import type { TabViewMode } from '@ptah-extension/chat-types';
import {
  AgentMonitorStore,
  ExecutionTreeBuilderService,
  PermissionHandlerService,
  type MonitoredAgent,
  type SubagentRecord,
} from '@ptah-extension/chat-streaming';
import { PanelResizeService } from '../../services/panel-resize.service';
import {
  SESSION_CONTEXT,
  SESSION_VISIBLE,
  SESSION_DISPLAY_DOCK,
  SESSION_FORCED_CARD,
  SESSION_READ_ONLY,
  SESSION_START_GUARD,
  SESSION_FOCUSED,
} from '../../tokens/session-context.token';
import {
  SESSION_EMBED_CHROME,
  type SessionEmbedChrome,
} from '../../tokens/session-embed-chrome.token';
import { RpcResult } from '@ptah-extension/core';
import { SidebarTabComponent } from '@ptah-extension/chat-ui';
import { AgentMonitorPanelComponent } from '../organisms/agent-monitor-panel.component';
import type {
  BotConversation,
  SessionBudgetState,
} from '@ptah-extension/shared';
import type {
  AskUserQuestionRequest,
  PermissionRequest,
} from '@ptah-extension/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a failed RpcResult with an error string. */
function rpcFail<T>(error: string): RpcResult<T> {
  return new RpcResult<T>(false, undefined, error);
}

/** Build a successful RpcResult. */
function rpcOk<T>(data: T): RpcResult<T> {
  return new RpcResult<T>(true, data);
}

/** Build a failed RpcResult carrying a structured error code. */
function rpcFailWithCode<T>(
  error: string,
  errorCode: 'MESSAGE_ID_NOT_FOUND' | 'SESSION_NOT_FOUND',
): RpcResult<T> {
  return new RpcResult<T>(false, undefined, error, errorCode);
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * Create a minimal testing environment for ChatViewComponent.
 *
 * All collaborating services are provided as value stubs so no real DI graph
 * is needed. The component is instantiated but NOT attached to a DOM (we only
 * test TypeScript method logic, not template rendering).
 */
function makeHarness(
  opts: {
    sessionId?: string;
    sessionIsActive?: boolean;
    confirmResult?: boolean;
    /**
     * When true, wire the REAL `ActionBannerService` instead of the jest stub
     * so local info banners and attention notices are exercised end-to-end.
     */
    useRealBanner?: boolean;
    /**
     * Tile id for `SESSION_CONTEXT`. When provided, the component resolves its
     * own tab id to this value (canvas/tile mode) instead of the global active
     * tab — the scenario where a banner from another tile must NOT leak in.
     */
    sessionContextTabId?: string;
    /**
     * Initial value for the `SESSION_VISIBLE` signal (tile on-screen state).
     * When provided, `SESSION_VISIBLE` is wired so `mainPanelShowing()` reflects
     * it. Absent → token not provided (treated as always visible).
     */
    sessionVisible?: boolean;
    /**
     * When true, the component's own real `PanelResizeService` is used instead
     * of the jest stub, so drag coalescing tests can read the live signal.
     */
    realPanelResize?: boolean;
    /** Render the production template with only overlay-relevant children. */
    renderOverlayTemplate?: boolean;
    /**
     * Render the production template with `CompactSessionCardComponent`
     * swapped out (via `NO_ERRORS_SCHEMA`) so the compact-mode `@if` gate can
     * be exercised without wiring that component's own DI graph.
     */
    renderCompactTemplate?: boolean;
    /** With `renderCompactTemplate`: render the real remote sheet, without its panel. */
    renderRemoteSheet?: boolean;
    /** Wire the real `DisplayWindowSync`, so its RPC calls reach `rpcCallMock`. */
    realDisplayWindowSync?: boolean;
    /** Render the production auth banner with its real child components. */
    renderAuthBannerTemplate?: boolean;
    /** Initial `activeTabViewMode` stub value. Defaults to 'full'. */
    activeTabViewMode?: TabViewMode;
    /** When set, provide a tile-local signal that forces the compact card. */
    forcedCard?: boolean;
    startGuard?: () => string | null;
    isElectron?: boolean;
    isRemoteClient?: boolean;
    /** The dock a host supplies (Command Center); absent means the view owns it. */
    hostDock?: DisplayDockState;
    /** Provide `SESSION_READ_ONLY` (a watch-only host such as the Command Center rail). */
    readOnly?: boolean;
    /** Initial `SESSION_FOCUSED` signal value (a session embed's pane focus). */
    sessionFocused?: boolean;
    /** Provide `SESSION_EMBED_CHROME` (a session embed's chrome). */
    embedChrome?: SessionEmbedChrome;
  } = {},
) {
  const {
    sessionId = 'session-uuid-123',
    sessionIsActive = true,
    confirmResult = true,
    useRealBanner = false,
    sessionContextTabId,
    sessionVisible,
    realPanelResize = false,
    renderOverlayTemplate = false,
    renderCompactTemplate = false,
    renderAuthBannerTemplate = false,
    activeTabViewMode = 'full',
    forcedCard,
    startGuard,
    isElectron = false,
    readOnly,
    sessionFocused,
    embedChrome,
  } = opts;
  const sessionFocusedSig =
    sessionFocused === undefined ? null : signal<boolean>(sessionFocused);
  const sessionVisibleSig =
    sessionVisible === undefined ? null : signal<boolean>(sessionVisible);
  const forcedCardSig =
    forcedCard === undefined ? null : signal<boolean>(forcedCard);

  // Writable signals for reactive control from tests
  const sessionIdSig = signal<string | null>(sessionId);
  const messagesSig = signal<unknown[]>([]);
  const sessionIsActiveSig = signal<boolean>(sessionIsActive);
  const showErrorMock = jest.fn();
  const loadOlderMock = jest.fn().mockResolvedValue('prepended');
  const olderHistoryLoadingTabIds = signal<ReadonlySet<string>>(new Set());
  const agentsSig = signal<MonitoredAgent[]>([]);
  const replayingTabIds = new Set<string>();
  const isReplayingMock = jest.fn((tabId: string) =>
    replayingTabIds.has(tabId),
  );

  // Interrupted subagents the "N interrupted agents — Resume" banner reads.
  const resumableSubagentsSig = signal<SubagentRecord[]>([]);
  // Monitor records keyed by card tool call id (native Codex filter, D15).
  const monitorSubagentsSig = signal(new Map<string, SubagentRecord>());
  const switchSessionMock = jest.fn().mockResolvedValue(undefined);
  const sendOrQueueMessageMock = jest.fn().mockResolvedValue({ success: true });
  const removeResumableSubagentMock = jest.fn();
  const dismissResumableSubagentsMock = jest.fn().mockResolvedValue(undefined);
  const upsertSessionSummaryMock = jest.fn();
  const removeSessionFromListMock = jest.fn();
  const isCompactingForTabMock = jest.fn(
    (_tabId: string | null | undefined): boolean => false,
  );
  const questionRequestsSig = signal<AskUserQuestionRequest[]>([]);
  const unmatchedPermissionsSig = signal<PermissionRequest[]>([]);
  const permissionRequestsSig = signal<PermissionRequest[]>([]);
  const routingTargetRevision = signal(0);
  const permissionTargetTabsForMock = jest.fn(
    (_promptId: string): readonly string[] => [],
  );
  const chatStoreStub = {
    isCompactingForTab: isCompactingForTabMock,
    currentSessionId: sessionIdSig.asReadonly(),
    sessionIsActive: sessionIsActiveSig.asReadonly(),
    // Other signals required by computed() inside the component
    activeTab: signal(null),
    messages: messagesSig,
    // Read by the stats source (the inspector's SESSION section).
    sessionStats: signal(null),
    liveModelStats: signal(null),
    compactionCount: signal(0),
    isStreaming: signal(false),
    currentModel: signal('claude-sonnet-4-20250514'),
    sessionStatus: signal(null),
    queueRestoreContent: signal(null),
    queuedContent: signal<string | null>(null),
    agentPanelOpen: signal(false),
    permissionRequests: permissionRequestsSig.asReadonly(),
    unmatchedPermissions: unmatchedPermissionsSig.asReadonly(),
    unmatchedPermissionsForTab: (tabId: string): PermissionRequest[] =>
      unmatchedPermissionsSig().filter((request) => {
        routingTargetRevision();
        const targets = permissionTargetTabsForMock(request.id);
        return targets.length > 0
          ? targets.includes(tabId)
          : request.tabId === tabId;
      }),
    permissionTargetTabsFor: permissionTargetTabsForMock,
    questionRequests: questionRequestsSig.asReadonly(),
    routingTargetRevision,
    questionTargetTabsFor: jest.fn((): readonly string[] => []),
    isQuestionClaimedByWorkflow: jest.fn(() => false),
    resumableSubagents: resumableSubagentsSig.asReadonly(),
    handlePermissionResponse: jest.fn(),
    handleQuestionResponse: jest.fn(),
    switchSession: switchSessionMock,
    sendOrQueueMessage: sendOrQueueMessageMock,
    removeResumableSubagent: removeResumableSubagentMock,
    dismissResumableSubagents: dismissResumableSubagentsMock,
    upsertSessionSummary: upsertSessionSummaryMock,
    removeSessionFromList: removeSessionFromListMock,
  } as unknown as ChatStore;

  // TabManagerService: resolvedTabId and resolvedSessionId depend on it
  const activeTabIdSig = signal<string | null>('tab-abc');
  const tabsSig = signal<
    Array<{
      id: string;
      claudeSessionId: string | null;
      hasLiveSession: boolean;
      viewMode: TabViewMode;
      olderHistoryCursor?: string | null;
      messages?: unknown[];
    }>
  >([
    {
      id: 'tab-abc',
      claudeSessionId: sessionId,
      hasLiveSession: sessionIsActive,
      viewMode: activeTabViewMode,
      olderHistoryCursor: 'older-cursor',
      messages: [],
    },
  ]);
  const openSessionTabMock = jest.fn();
  const createTabMock = jest.fn().mockReturnValue('tab-new');
  const findTabsBySessionIdMock = jest.fn().mockReturnValue([]);
  const findTabByIdAcrossWorkspacesMock = jest.fn();
  const rememberWorkflowSessionMock = jest.fn();
  const resetTabToFreshMock = jest.fn();
  const closeTabMock = jest.fn().mockResolvedValue(undefined);
  const forgetWorkflowSessionMock = jest.fn();
  const rebindTabSessionMock = jest.fn();
  const originTab = {
    id: 'tab-abc',
    name: 'Original Session',
    claudeSessionId: sessionId,
    viewMode: activeTabViewMode,
  };
  const findTabBySessionIdMock = jest.fn().mockReturnValue(originTab);
  const activeTabMock = jest.fn().mockReturnValue(originTab);
  const streamingTabIdsSig = signal<Set<string>>(new Set());
  const tabManagerStub = {
    activeTabId: activeTabIdSig.asReadonly(),
    backgroundTabsRevision: signal(0).asReadonly(),
    activeTab: activeTabMock,
    activeTabSessionId: signal<string | null>(sessionId).asReadonly(),
    activeTabStatus: signal<string | null>(null).asReadonly(),
    activeTabViewMode: signal<TabViewMode>(activeTabViewMode).asReadonly(),
    activeTabHasLiveSession: sessionIsActiveSig.asReadonly(),
    pendingSessionLoad: signal<string | null>(null).asReadonly(),
    visibleTabIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
    tabs: tabsSig.asReadonly(),
    createTab: createTabMock,
    activeWorkspacePath: '/ws',
    toggleTabViewMode: jest.fn(),
    streamingTabIds: streamingTabIdsSig.asReadonly(),
    isTabStreaming: jest.fn((tabId: string): boolean =>
      streamingTabIdsSig().has(tabId),
    ),
    openSessionTab: openSessionTabMock,
    findTabBySessionId: findTabBySessionIdMock,
    findTabsBySessionId: findTabsBySessionIdMock,
    findTabBySessionIdAcrossWorkspaces: jest.fn(
      (
        _sessionId: string,
      ): ReturnType<TabManagerService['findTabBySessionIdAcrossWorkspaces']> =>
        null,
    ),
    switchTab: jest.fn((tabId: string): void => {
      activeTabIdSig.set(tabId);
    }),
    setOverrideModel: jest.fn(
      (..._args: Parameters<TabManagerService['setOverrideModel']>): void =>
        undefined,
    ),
    setOverrideEffort: jest.fn(
      (..._args: Parameters<TabManagerService['setOverrideEffort']>): void =>
        undefined,
    ),
    workflowForSession: jest.fn(
      (
        ..._args: Parameters<TabManagerService['workflowForSession']>
      ): ReturnType<TabManagerService['workflowForSession']> => null,
    ),
    rebindTabSession: rebindTabSessionMock,
    closeTab: closeTabMock,
    forgetWorkflowSession: forgetWorkflowSessionMock,
    // Consumed by the component-scoped TranscriptRetentionService effects.
    closedTab: signal(null).asReadonly(),
    onTabClosed: jest.fn(() => () => undefined),
    removedWorkspace$: signal(null).asReadonly(),
    findTabByIdAcrossWorkspaces: findTabByIdAcrossWorkspacesMock,
    rememberWorkflowSession: rememberWorkflowSessionMock,
    resetTabToFresh: resetTabToFreshMock,
    clearRemovedWorkspace: jest.fn(),
    clearPendingSessionLoad: jest.fn(),
  } as unknown as TabManagerService;

  const vscodeStub = {
    isElectron,
    isRemoteClient: opts.isRemoteClient ?? false,
    isAvailableRemotely: () => !(opts.isRemoteClient ?? false),
    config: jest.fn(() => ({
      workspaceRoot: '/test/workspace',
    })),
    getPtahIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
    getPtahUserIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
  } as unknown as VSCodeService;

  const rewindFilesMock = jest.fn();
  const rpcCallMock = jest.fn((method: string) => {
    if (method === 'session:cli-sessions') {
      return Promise.resolve(rpcOk({ cliSessions: [] }));
    }
    if (method === 'config:autopilot-get') {
      return Promise.resolve(rpcOk({ enabled: false, permissionLevel: 'ask' }));
    }
    if (method === 'config:models-list') {
      return Promise.resolve(rpcOk({ models: [] }));
    }
    if (method === 'config:pricing-get') {
      return Promise.resolve(rpcOk({ pricing: {}, hydrated: false }));
    }
    if (method === 'config:effort-get') {
      return Promise.resolve(rpcOk({ effort: undefined }));
    }
    return Promise.resolve(rpcOk({}));
  });
  const forkSessionMock = jest.fn();
  const deleteSessionMock = jest
    .fn()
    .mockResolvedValue(rpcOk({ success: true }));
  const rpcStub = {
    rewindFiles: rewindFilesMock,
    call: rpcCallMock,
    forkSession: forkSessionMock,
    deleteSession: deleteSessionMock,
  } as unknown as ClaudeRpcService;

  const confirmMock = jest.fn().mockResolvedValue(confirmResult);
  const confirmWithCheckboxesMock = jest.fn().mockResolvedValue({
    confirmed: true,
    checkboxes: { deleteOriginal: false },
  });
  const confirmDialogStub = {
    confirm: confirmMock,
    confirmWithCheckboxes: confirmWithCheckboxesMock,
  } as unknown as ConfirmationDialogService;

  const showInfoMock = jest.fn();
  const showWarningMock = jest.fn();
  const attentionUpsertMock = jest.fn();
  const actionBannerStub = {
    banner: signal<unknown>(null).asReadonly(),
    error: signal<string | null>(null).asReadonly(),
    info: signal<string | null>(null).asReadonly(),
    warning: signal<string | null>(null).asReadonly(),
    showError: showErrorMock,
    showInfo: showInfoMock,
    showWarning: showWarningMock,
  } as unknown as ActionBannerService;

  const agentsForSessionMock = jest.fn(
    (_sessionId: string): MonitoredAgent[] => [],
  );
  const planLimitsScopeUpdateMock = jest.fn(
    async (_scope: PlanLimitsSurfaceScope): Promise<void> => undefined,
  );
  const planLimitsScopeReleaseMock = jest.fn();
  const planLimitsSnapshotSig = signal<PlanLimitsSnapshot | null>(null);
  const planLimitsNowSig = signal<number>(Date.UTC(2026, 9, 5, 12, 0, 0));
  const planLimitsLoadErrorSig = signal(false);
  const planLimitsRegisterScopeMock = jest.fn((_destroyRef: unknown) => ({
    id: 1,
    update: planLimitsScopeUpdateMock,
    release: planLimitsScopeReleaseMock,
  }));
  const planLimitsStub = {
    load: jest.fn().mockResolvedValue(undefined),
    registerScope: planLimitsRegisterScopeMock,
    snapshot: planLimitsSnapshotSig.asReadonly(),
    now: planLimitsNowSig.asReadonly(),
    loading: signal(false).asReadonly(),
    loadError: planLimitsLoadErrorSig.asReadonly(),
    sessionOwner: (sessionId: string) =>
      planLimitsSnapshotSig()?.sessionOwners[sessionId] ?? null,
  } as unknown as PlanLimitsStore;

  const agentMonitorStoreStub = {
    pendingHistoryCandidates: signal<
      ReturnType<AgentMonitorStore['pendingHistoryCandidates']>
    >([]).asReadonly(),
    agents: agentsSig.asReadonly(),
    subagents: monitorSubagentsSig.asReadonly(),
    agentsForSession: agentsForSessionMock,
    // Exact-parent rule of the real store: an unresolved parent matches none.
    agentsOwnedBySession: (sessionId: string): MonitoredAgent[] =>
      sessionId
        ? agentsSig().filter((a) => a.parentSessionId === sessionId)
        : [],
    activeTabAgents: signal([]).asReadonly(),
    activeWorkflowSubagents: signal([]).asReadonly(),
    pendingPermissions: signal([]).asReadonly(),
    panelOpen: signal(false).asReadonly(),
    workflowSubagentsForSession: jest.fn(() => []),
    activeSessionSubagents: signal([]).asReadonly(),
    sessionSubagentsForSession: jest.fn(() => []),
    getSubagent: jest.fn(() => undefined),
    clearCompleted: jest.fn(),
    clearCompletedInSession: jest.fn(),
    clearPermission: jest.fn(),
    closePanel: jest.fn(),
    toggleAgentExpanded: jest.fn(),
    tick: signal(0),
    cliOutputDemand: signal<readonly { sessionId: string; agentId: string }[]>(
      [],
    ).asReadonly(),
    panelOpenRequest: signal({ seq: 0, tabId: null }).asReadonly(),
  } as unknown as AgentMonitorStore;

  const panelResizeStub = {
    setDragging: jest.fn(),
    setCustomWidth: jest.fn(),
    customWidth: signal(null),
    dragging: signal(false),
  } as unknown as PanelResizeService;

  const requestCanvasSessionMock = jest
    .fn<Promise<boolean>, [string, string?]>()
    .mockResolvedValue(true);
  const requestCanvasTabMock = jest.fn();
  const requestComposerPrefillMock = jest.fn();
  const setCurrentViewMock = jest.fn();
  const appStateStub = {
    currentView: signal('chat'),
    setCurrentView: setCurrentViewMock,
    composerPrefillRequest: signal({
      seq: 0,
      text: '',
      tabId: null,
    }).asReadonly(),
    requestCanvasSession: requestCanvasSessionMock,
    requestCanvasTab: requestCanvasTabMock,
    requestComposerPrefill: requestComposerPrefillMock,
  } as unknown as AppStateManager;

  const treeBuilderStub = {
    clearForTab: jest.fn(),
  } as unknown as ExecutionTreeBuilderService;

  const conversationRegistryStub = {
    getIsCompacting: jest.fn(() => false),
    compactingConversationIds: signal(new Set<string>()),
  } as unknown as ConversationRegistry;

  const tabSessionBindingStub = {
    getConversationId: jest.fn(() => null),
    conversationFor: jest.fn(() => null),
  } as unknown as TabSessionBinding;

  // The banner carries its generation and origin (TASK_2026_865 Batch 6).
  const authBannerSig = signal<AuthRequiredBanner | null>(null);
  const authRequiredBannerSig = authBannerSig;
  const codexAuthenticatedSig = signal(false);
  const codexTokenStaleSig = signal(false);
  const codexStateSig = signal<{
    attemptId: string;
    mode: 'browser';
    status: 'starting' | 'running' | 'awaiting-user' | 'succeeded';
  } | null>(null);
  const codexConfirmationSig = signal<
    'idle' | 'checking' | 'confirmed' | 'failed'
  >('idle');
  const codexRefreshFailedSig = signal(false);
  const codexNothingSeenSig = signal(false);
  const codexRefreshingSig = signal(false);
  const codexStartMock = jest.fn<Promise<void>, []>(async () => undefined);
  const codexRestartMock = jest.fn<Promise<void>, []>(async () => undefined);
  const codexCancelMock = jest.fn<Promise<void>, []>(async () => undefined);
  const refreshAuthStatusMock = jest.fn<Promise<boolean>, []>(async () => true);
  const codexCheckAuthStatusMock = jest.fn<Promise<void>, []>(async () => {
    codexConfirmationSig.set('checking');
    const confirmed = await refreshAuthStatusMock();
    codexRefreshFailedSig.set(!confirmed);
    codexConfirmationSig.set(confirmed ? 'confirmed' : 'failed');
  });
  const clearAuthRequiredBannerMock = jest.fn(() =>
    authRequiredBannerSig.set(null),
  );
  const providerSessionRowSig = signal<{
    installed: boolean;
    authenticated: boolean;
    signInHint: string;
  } | null>(null);
  const authStateStub = {
    providerSessionRow: (providerId: string | null) =>
      // The real service maps the gemini-api id to the shared Antigravity profile row.
      providerId === 'antigravity-cli' ||
      providerId === 'gemini-api' ||
      providerId === 'ptah-pi'
        ? providerSessionRowSig()
        : null,
    authRequiredBanner: authRequiredBannerSig.asReadonly(),
    codexAuthenticated: codexAuthenticatedSig.asReadonly(),
    codexTokenStale: codexTokenStaleSig.asReadonly(),
    authMethodLabel: signal<string | null>(null).asReadonly(),
    // Read by the empty chat's plan ring (`injectMainProviderId`).
    isLoaded: signal(true).asReadonly(),
    isLoading: signal(false).asReadonly(),
    activeProviderId: signal('anthropic').asReadonly(),
    loadAuthStatus: jest.fn(async (): Promise<void> => undefined),
    refreshAuthStatus: refreshAuthStatusMock,
    clearAuthRequiredBanner: clearAuthRequiredBannerMock,
  } as unknown as AuthStateService;
  const codexSignInStub = {
    state: codexStateSig.asReadonly(),
    confirmation: codexConfirmationSig.asReadonly(),
    refreshFailed: codexRefreshFailedSig.asReadonly(),
    nothingSeen: codexNothingSeenSig.asReadonly(),
    refreshing: codexRefreshingSig.asReadonly(),
    checkAuthStatus: codexCheckAuthStatusMock,
    start: codexStartMock,
    restart: codexRestartMock,
    cancel: codexCancelMock,
  } as unknown as CodexSignInService;

  const carryOverOfferSig = signal<CarryOverOffer | null>(null);
  const carryOverPendingTabs = new Set<string>();
  const carryOverBusySessions = new Set<string>();
  const carryOverStartMock = jest.fn(
    async (_offer: CarryOverOffer): Promise<void> => undefined,
  );
  const carryOverStub = {
    offer: carryOverOfferSig.asReadonly(),
    isPending: jest.fn((tabId: string) => carryOverPendingTabs.has(tabId)),
    isBusy: jest.fn((sessionId: string) =>
      carryOverBusySessions.has(sessionId),
    ),
    start: carryOverStartMock,
  } as unknown as ProviderCarryOverService;

  const layoutStub = {};
  const displayWindowDetachedSig = signal(false);
  const displayWindowBoundSig = signal(false);
  const displayWindowHasBoundSourceSig = signal(false);
  const displayWindowErrorSig = signal<string | null>(null);
  const unbindDisplayWindowMock = jest.fn();
  const displayWindowStub = {
    detached: displayWindowDetachedSig.asReadonly(),
    error: displayWindowErrorSig.asReadonly(),
    count: signal(3).asReadonly(),
    bindSource: jest.fn(() => unbindDisplayWindowMock),
    selectSource: jest.fn(() => true),
    buildView: jest.fn(() => ({
      surfaces: [],
      files: [],
      artifacts: [],
      open: true,
      pinned: false,
      selectedKey: null,
      scrollToSelectedOnMount: false,
      viewStates: new Map(),
    })),
    isBoundSource: jest.fn(() => displayWindowBoundSig()),
    hasBoundSource: jest.fn(() => displayWindowHasBoundSourceSig()),
    detach: jest.fn(async () => undefined),
    focus: jest.fn(async () => undefined),
    attach: jest.fn(async () => undefined),
  };

  TestBed.configureTestingModule({
    imports: [ChatViewComponent],
    providers: [
      {
        provide: PTAH_CLOCK,
        useValue: { now: signal(Date.now()), acquire: () => () => undefined },
      },
      provideSurfaceActiveTesting(),
      { provide: ElectronLayoutService, useValue: layoutStub },
      ...(opts.realDisplayWindowSync
        ? [
            {
              provide: ThemeService,
              useValue: { currentTheme: () => 'x', isDarkMode: () => true },
            },
          ]
        : [{ provide: DisplayWindowSync, useValue: displayWindowStub }]),
      { provide: ChatStore, useValue: chatStoreStub },
      { provide: VSCodeService, useValue: vscodeStub },
      { provide: ClaudeRpcService, useValue: rpcStub },
      { provide: ConfirmationDialogService, useValue: confirmDialogStub },
      useRealBanner
        ? {
            provide: ActionBannerService,
            useFactory: () => new ActionBannerService(),
          }
        : { provide: ActionBannerService, useValue: actionBannerStub },
      {
        provide: NotificationService,
        useValue: { upsert: attentionUpsertMock },
      },
      {
        provide: LoggingService,
        useValue: { warn: jest.fn(), error: jest.fn() },
      },
      { provide: TabManagerService, useValue: tabManagerStub },
      {
        provide: SessionHistoryReplayer,
        useValue: {
          isReplaying: isReplayingMock,
          retirePersistedFilter: jest.fn(),
        },
      },
      {
        provide: HistoryPagingService,
        useValue: {
          loadOlder: loadOlderMock,
          loadingTabIds: olderHistoryLoadingTabIds.asReadonly(),
        },
      },
      { provide: AgentMonitorStore, useValue: agentMonitorStoreStub },
      {
        provide: PanelResizeService,
        useValue: realPanelResize
          ? new PanelResizeService()
          : (panelResizeStub as unknown as PanelResizeService),
      },
      { provide: AppStateManager, useValue: appStateStub },
      { provide: ExecutionTreeBuilderService, useValue: treeBuilderStub },
      { provide: ConversationRegistry, useValue: conversationRegistryStub },
      { provide: TabSessionBinding, useValue: tabSessionBindingStub },
      { provide: AuthStateService, useValue: authStateStub },
      { provide: CodexSignInService, useValue: codexSignInStub },
      { provide: ProviderCarryOverService, useValue: carryOverStub },
      { provide: PlanLimitsStore, useValue: planLimitsStub },
      {
        provide: SessionInspectorStore,
        useValue: {
          // The compact card reads the needs-you count.
          modelFor: jest.fn(() => signal({ needsYouCount: 0 })),
        },
      },
      ...(startGuard
        ? [{ provide: SESSION_START_GUARD, useValue: startGuard }]
        : []),
      ...(readOnly === undefined
        ? []
        : [{ provide: SESSION_READ_ONLY, useValue: readOnly }]),
      ...(sessionFocusedSig
        ? [
            {
              provide: SESSION_FOCUSED,
              useValue: sessionFocusedSig.asReadonly(),
            },
          ]
        : []),
      ...(embedChrome === undefined
        ? []
        : [{ provide: SESSION_EMBED_CHROME, useValue: embedChrome }]),
      {
        provide: SESSION_CONTEXT,
        useValue:
          sessionContextTabId === undefined
            ? null
            : signal<string | null>(sessionContextTabId).asReadonly(),
      },
      {
        provide: SESSION_VISIBLE,
        useValue: sessionVisibleSig ? sessionVisibleSig.asReadonly() : null,
      },
      ...(opts.hostDock
        ? [{ provide: SESSION_DISPLAY_DOCK, useValue: opts.hostDock }]
        : []),
      ...(forcedCardSig
        ? [
            {
              provide: SESSION_FORCED_CARD,
              useValue: forcedCardSig.asReadonly(),
            },
          ]
        : []),
    ],
  });

  if (renderOverlayTemplate) {
    TestBed.overrideComponent(ChatViewComponent, {
      set: {
        imports: [AgentMonitorPanelComponent, SidebarTabComponent],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
  }

  if (renderAuthBannerTemplate) {
    TestBed.overrideComponent(ChatViewComponent, {
      set: {
        imports: [AuthRequiredBannerComponent, CodexSignInBlockComponent],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
  } else if (renderCompactTemplate) {
    TestBed.overrideComponent(ChatViewComponent, {
      set: {
        imports: opts.renderRemoteSheet ? [RemoteDisplaySheetComponent] : [],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    if (opts.renderRemoteSheet) {
      TestBed.overrideComponent(RemoteDisplaySheetComponent, {
        set: { imports: [], schemas: [NO_ERRORS_SCHEMA] },
      });
    }
  }

  const realActionBanner = TestBed.inject(ActionBannerService);
  const fixture = TestBed.createComponent(ChatViewComponent);
  const component = fixture.componentInstance;

  return {
    component,
    fixture,
    authRequiredBannerSig,
    codexAuthenticatedSig,
    codexTokenStaleSig,
    codexStateSig,
    codexConfirmationSig,
    codexRefreshFailedSig,
    codexCheckAuthStatusMock,
    codexStartMock,
    codexCancelMock,
    refreshAuthStatusMock,
    clearAuthRequiredBannerMock,
    providerSessionRowSig,
    resetTabToFreshMock,
    sessionId,
    layoutStub,
    displayWindowStub,
    displayWindowDetachedSig,
    displayWindowBoundSig,
    displayWindowHasBoundSourceSig,
    displayWindowErrorSig,
    unbindDisplayWindowMock,
    rewindFilesMock,
    rpcCallMock,
    forkSessionMock,
    deleteSessionMock,
    confirmMock,
    confirmWithCheckboxesMock,
    switchSessionMock,
    openSessionTabMock,
    findTabBySessionIdMock,
    findTabsBySessionIdMock,
    findTabByIdAcrossWorkspacesMock,
    rememberWorkflowSessionMock,
    rebindTabSessionMock,
    closeTabMock,
    tabManagerStub,
    forgetWorkflowSessionMock,
    upsertSessionSummaryMock,
    removeSessionFromListMock,
    requestCanvasSessionMock,
    showErrorMock,
    showInfoMock,
    showWarningMock,
    realActionBanner,
    attentionUpsertMock,
    sessionIsActiveSig,
    sessionIdSig,
    messagesSig,
    activeTabIdSig,
    questionRequestsSig,
    unmatchedPermissionsSig,
    permissionRequestsSig,
    permissionTargetTabsForMock,
    chatStoreStub,
    authBannerSig,
    carryOverOfferSig,
    carryOverPendingTabs,
    carryOverBusySessions,
    carryOverStartMock,
    tabsSig,
    sessionVisibleSig,
    sessionFocusedSig,
    forcedCardSig,
    resumableSubagentsSig,
    monitorSubagentsSig,
    isCompactingForTabMock,
    replayingTabIds,
    isReplayingMock,
    loadOlderMock,
    olderHistoryLoadingTabIds,
    agentsSig,
    agentsForSessionMock,
    planLimitsScopeUpdateMock,
    planLimitsRegisterScopeMock,
    planLimitsSnapshotSig,
    planLimitsLoadErrorSig,
    activeTabMock,
    createTabMock,
    sendOrQueueMessageMock,
    removeResumableSubagentMock,
    dismissResumableSubagentsMock,
    requestCanvasTabMock,
    requestComposerPrefillMock,
    setCurrentViewMock,
  };
}

describe('ChatViewComponent — Codex re-auth', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('starts in-app sign-in from the Codex auth banner', async () => {
    const h = makeHarness();
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });

    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();

    expect(h.codexStartMock).toHaveBeenCalledTimes(1);
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();
  });

  it('renders the compact block and Cancel while banner sign-in is active', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.codexStateSig.set({
      attemptId: 'attempt-1',
      mode: 'browser',
      status: 'running',
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.fixture.detectChanges();

    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="codex-sign-in-block"]',
      ),
    ).not.toBeNull();
    const cancel = h.fixture.nativeElement.querySelector(
      'button[data-testid="codex-reauth-cancel"]',
    ) as HTMLButtonElement | null;
    expect(cancel?.textContent).toContain('Cancel sign-in');
    cancel?.click();
    expect(h.codexCancelMock).toHaveBeenCalledTimes(1);
  });

  it('does not render Codex controls for another provider', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.codexStateSig.set({
      attemptId: 'attempt-2',
      mode: 'browser',
      status: 'running',
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.authRequiredBannerSig.set({
      providerId: 'anthropic',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.fixture.detectChanges();

    expect(
      h.fixture.nativeElement.querySelector('ptah-codex-sign-in-block'),
    ).toBeNull();
    expect(
      h.fixture.nativeElement.querySelector(
        'button[data-testid="codex-reauth-cancel"]',
      ),
    ).toBeNull();
  });

  it('hides the sign-in block when another Codex banner replaces the active one', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'First refusal',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.codexStateSig.set({
      attemptId: 'attempt-1',
      mode: 'browser',
      status: 'running',
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.fixture.detectChanges();
    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="codex-sign-in-block"]',
      ),
    ).not.toBeNull();

    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Second refusal',
      errorCode: 'AUTH_REQUIRED',
      generation: 2,
      origin: null,
    });
    h.fixture.detectChanges();
    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="codex-sign-in-block"]',
      ),
    ).toBeNull();
    expect(
      (
        h.component as unknown as { codexReauthStarted(): boolean }
      ).codexReauthStarted(),
    ).toBe(false);
  });

  it('does not reuse old sign-in state after the banner is cleared elsewhere', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'First refusal',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.authRequiredBannerSig.set(null);
    h.fixture.detectChanges();
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Later refusal',
      errorCode: 'AUTH_REQUIRED',
      generation: 2,
      origin: null,
    });
    h.fixture.detectChanges();
    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="codex-sign-in-block"]',
      ),
    ).toBeNull();
    expect(
      (
        h.component as unknown as {
          codexReauthStarted(): boolean;
          codexReauthFailure(): string | null;
        }
      ).codexReauthStarted(),
    ).toBe(false);
    expect(
      (
        h.component as unknown as { codexReauthFailure(): string | null }
      ).codexReauthFailure(),
    ).toBeNull();
  });

  it('refreshes auth before clearing the banner after sign-in succeeds', async () => {
    const h = makeHarness();
    h.codexAuthenticatedSig.set(true);
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    let resolveRefresh!: (value: boolean) => void;
    h.refreshAuthStatusMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();

    h.codexStateSig.set({
      attemptId: 'attempt-1',
      mode: 'browser',
      status: 'succeeded',
    });
    const pending = h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();
    expect(h.refreshAuthStatusMock).toHaveBeenCalledTimes(1);
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();

    resolveRefresh(true);
    await pending;
    h.fixture.detectChanges();
    expect(h.clearAuthRequiredBannerMock).toHaveBeenCalledTimes(1);
    expect(h.refreshAuthStatusMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the banner when the post-sign-in auth refresh fails', async () => {
    const h = makeHarness();
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.refreshAuthStatusMock.mockResolvedValue(false);
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();

    h.codexStateSig.set({
      attemptId: 'attempt-2',
      mode: 'browser',
      status: 'succeeded',
    });
    await h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();

    expect(h.refreshAuthStatusMock).toHaveBeenCalledTimes(1);
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();
    expect(
      (
        h.component as unknown as { codexReauthFailure(): string | null }
      ).codexReauthFailure(),
    ).toContain('could not check');
  });

  it('keeps the banner when the refreshed Codex token is stale', async () => {
    const h = makeHarness();
    h.codexAuthenticatedSig.set(true);
    h.codexTokenStaleSig.set(true);
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.codexStateSig.set({
      attemptId: 'attempt-3',
      mode: 'browser',
      status: 'succeeded',
    });
    await h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();
    expect(
      (
        h.component as unknown as { codexReauthFailure(): string | null }
      ).codexReauthFailure(),
    ).toContain('still not ready');
  });

  it('clears the banner and failure after Check again confirms sign-in', async () => {
    const h = makeHarness();
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.refreshAuthStatusMock
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.codexStateSig.set({
      attemptId: 'attempt-4',
      mode: 'browser',
      status: 'succeeded',
    });
    await h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();
    expect(
      (
        h.component as unknown as { codexReauthFailure(): string | null }
      ).codexReauthFailure(),
    ).toContain('could not check');
    h.codexAuthenticatedSig.set(true);
    await h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();
    expect(h.refreshAuthStatusMock).toHaveBeenCalledTimes(2);
    expect(h.clearAuthRequiredBannerMock).toHaveBeenCalledTimes(1);
    expect(
      (
        h.component as unknown as { codexReauthFailure(): string | null }
      ).codexReauthFailure(),
    ).toBeNull();
  });

  it('does not clear a later unrelated banner when Codex confirms', async () => {
    const h = makeHarness();
    h.authRequiredBannerSig.set({
      providerId: 'openai-codex',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    await (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();
    h.codexStateSig.set({
      attemptId: 'attempt-5',
      mode: 'browser',
      status: 'succeeded',
    });
    h.authRequiredBannerSig.set({
      providerId: 'anthropic',
      message: 'Sign in again',
      errorCode: 'AUTH_REQUIRED',
      generation: 1,
      origin: null,
    });
    h.codexAuthenticatedSig.set(true);
    await h.codexCheckAuthStatusMock();
    h.fixture.detectChanges();
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();
    expect(h.authRequiredBannerSig()?.providerId).toBe('anthropic');
  });
});

describe('ChatViewComponent — provider-session sign-in and resume', () => {
  afterEach(() => TestBed.resetTestingModule());

  const banner: AuthRequiredBanner = {
    errorCode: 'AUTH_REQUIRED',
    providerId: 'antigravity-cli',
    message: 'Sign in to the provider, then try again.',
    generation: 3,
    origin: null,
  };
  const reauth = (h: ReturnType<typeof makeHarness>) =>
    (
      h.component as unknown as { onAuthReauth(): Promise<void> }
    ).onAuthReauth();

  it.each(['claude-cli', 'antigravity-cli'])(
    'opens Settings without checking %s sign-in for a provider mismatch',
    async (providerId) => {
      const h = makeHarness({ renderAuthBannerTemplate: true });
      h.authRequiredBannerSig.set({
        ...banner,
        providerId,
        errorCode: 'PROVIDER_MISMATCH',
      });

      await reauth(h);

      expect(h.setCurrentViewMock).toHaveBeenCalledWith('settings');
      expect(h.clearAuthRequiredBannerMock).toHaveBeenCalled();
      expect(h.refreshAuthStatusMock).not.toHaveBeenCalled();
    },
  );

  it('keeps the provider mismatch message when the CLI has a sign-in hint', () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.providerSessionRowSig.set({
      installed: true,
      authenticated: false,
      signInHint: 'Run `agy` once to sign in.',
    });
    const mismatch: AuthRequiredBanner = {
      ...banner,
      errorCode: 'PROVIDER_MISMATCH',
      message:
        'This session runs on Antigravity; this workspace now uses Codex (subscription).',
    };
    h.authRequiredBannerSig.set(mismatch);

    expect(
      (
        h.component as unknown as { authBannerMessage(): string | undefined }
      ).authBannerMessage(),
    ).toBe(mismatch.message);
  });

  it('shows the row hint and clears the banner once "Check again" finds a sign-in', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.providerSessionRowSig.set({
      installed: true,
      authenticated: false,
      signInHint: 'Run `agy` once to sign in.',
    });
    h.authRequiredBannerSig.set(banner);
    // The banner itself is deferred; its bound text is the row's hint.
    expect(
      (
        h.component as unknown as { authBannerMessage(): string | undefined }
      ).authBannerMessage(),
    ).toBe('Run `agy` once to sign in.');

    h.refreshAuthStatusMock.mockImplementationOnce(async () => {
      h.providerSessionRowSig.set({
        installed: true,
        authenticated: true,
        signInHint: 'Run `agy` once to sign in.',
      });
      return true;
    });
    await reauth(h);

    expect(h.refreshAuthStatusMock).toHaveBeenCalled();
    expect(h.codexStartMock).not.toHaveBeenCalled();
    expect(h.clearAuthRequiredBannerMock).toHaveBeenCalledWith(3);
  });

  it('never shows the agy hint or runs the CLI check for a Gemini API key banner (D-12)', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.providerSessionRowSig.set({
      installed: true,
      authenticated: true,
      signInHint: 'Run `agy` once to sign in.',
    });
    h.authRequiredBannerSig.set({
      ...banner,
      providerId: 'gemini-api',
      message: 'The saved Gemini API key was rejected.',
    });
    expect(
      (
        h.component as unknown as { authBannerMessage(): string | undefined }
      ).authBannerMessage(),
    ).toBe('The saved Gemini API key was rejected.');

    await reauth(h);

    expect(h.refreshAuthStatusMock).not.toHaveBeenCalled();
    expect(h.codexStartMock).not.toHaveBeenCalled();
    expect(h.setCurrentViewMock).toHaveBeenCalledWith('settings');
  });

  it('keeps the Pi failure message and opens Settings instead of a CLI check', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.providerSessionRowSig.set({
      installed: true,
      authenticated: false,
      signInHint: 'Choose a Pi model source.',
    });
    h.authRequiredBannerSig.set({
      ...banner,
      providerId: 'ptah-pi',
      message: 'The selected source has no key',
    });
    expect(
      (
        h.component as unknown as { authBannerMessage(): string | undefined }
      ).authBannerMessage(),
    ).toBe('The selected source has no key');

    await reauth(h);

    expect(h.refreshAuthStatusMock).not.toHaveBeenCalled();
    expect(h.setCurrentViewMock).toHaveBeenCalledWith('settings');
    expect(h.clearAuthRequiredBannerMock).toHaveBeenCalled();
  });

  it('keeps the banner with a note while the CLI is still signed out', async () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.providerSessionRowSig.set({
      installed: true,
      authenticated: false,
      signInHint: 'Run `agy` once to sign in.',
    });
    h.authRequiredBannerSig.set(banner);
    await reauth(h);
    h.fixture.detectChanges();

    expect(h.codexStartMock).not.toHaveBeenCalled();
    expect(h.clearAuthRequiredBannerMock).not.toHaveBeenCalled();
    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="provider-session-check-note"]',
      )?.textContent,
    ).toContain('Still not signed in');
  });

  it('offers "Start a new session in this tab" after a resume failure, never automatically', () => {
    const h = makeHarness({ renderAuthBannerTemplate: true });
    h.activeTabIdSig.set('tab-1');
    h.findTabByIdAcrossWorkspacesMock.mockImplementation((tabId: string) =>
      tabId === 'tab-1'
        ? { tab: { id: 'tab-1', claudeSessionId: 'sess-1' } }
        : null,
    );
    const notices = TestBed.inject(ProviderSessionResumeNoticeService);
    notices.flagIfResumeFailed(
      'PROVIDER_SESSION_RESUME_FAILED',
      'tab-1',
      'sess-1',
    );
    h.fixture.detectChanges();

    expect(h.resetTabToFreshMock).not.toHaveBeenCalled();
    const start = h.fixture.nativeElement.querySelector(
      'button[data-testid="provider-session-resume-start-new"]',
    ) as HTMLButtonElement | null;
    expect(start?.textContent).toContain('Start a new session in this tab');
    start?.click();
    h.fixture.detectChanges();

    expect(h.resetTabToFreshMock).toHaveBeenCalledWith('tab-1');
    expect(
      h.fixture.nativeElement.querySelector(
        '[data-testid="provider-session-resume-failed"]',
      ),
    ).toBeNull();
  });
});

describe('ChatViewComponent — older history orchestration', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('counts identical loaded prompts after the anchor from the end', () => {
    const h = makeHarness();
    const messages = signal([
      { id: 'first', role: 'user', rawContent: 'repeat' },
      { id: 'answer', role: 'assistant', rawContent: 'answer' },
      { id: 'anchor', role: 'user', rawContent: 'repeat' },
      { id: 'later', role: 'user', rawContent: 'repeat' },
      { id: 'last', role: 'user', rawContent: 'different' },
    ]);
    const component = h.component as unknown as {
      resolvedMessages: typeof messages;
      buildAnchorHint(messageId: string): unknown;
    };
    component.resolvedMessages = messages;

    expect(component.buildAnchorHint('anchor')).toEqual({
      text: 'repeat',
      occurrence: 1,
      occurrenceFromEnd: 1,
    });
  });

  /** Route the cross-workspace tab lookup through the active tab signal. */
  function lookUpTabsFromSignal(h: ReturnType<typeof makeHarness>): void {
    h.findTabByIdAcrossWorkspacesMock.mockImplementation((tabId: string) => {
      const tab = h.tabsSig().find((candidate) => candidate.id === tabId);
      return tab ? { tab, workspacePath: null } : null;
    });
  }

  /** A stale outcome leaves the loaded history in place and clears the cursor. */
  function markStaleOnLoad(h: ReturnType<typeof makeHarness>): void {
    h.tabsSig.update((tabs) =>
      tabs.map((tab) =>
        tab.id === 'tab-abc' ? { ...tab, messages: [{ id: 'loaded-1' }] } : tab,
      ),
    );
    h.loadOlderMock.mockImplementation(async () => {
      h.tabsSig.update((tabs) =>
        tabs.map((tab) =>
          tab.id === 'tab-abc' ? { ...tab, olderHistoryCursor: null } : tab,
        ),
      );
      return 'stale';
    });
  }

  it('reports stale history with reopen guidance and does not resume automatically', async () => {
    const h = makeHarness();
    lookUpTabsFromSignal(h);
    markStaleOnLoad(h);
    const component = h.component as unknown as {
      onOlderHistoryRequested(tabId: string): Promise<void>;
      olderHistoryAlert(): { tabId: string; message: string } | null;
    };

    await component.onOlderHistoryRequested('tab-abc');

    expect(component.olderHistoryAlert()).toEqual({
      tabId: 'tab-abc',
      message: expect.stringMatching(/reopen the session/i),
    });
    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringMatching(/reopen the session/i),
      'tab-abc',
    );
    expect(h.switchSessionMock).not.toHaveBeenCalled();

    // A live event appends to the loaded history; the guidance stays.
    h.tabsSig.update((tabs) =>
      tabs.map((tab) =>
        tab.id === 'tab-abc'
          ? { ...tab, messages: [...(tab.messages ?? []), { id: 'live-1' }] }
          : tab,
      ),
    );
    expect(component.olderHistoryAlert()?.message).toMatch(
      /reopen the session/i,
    );

    // Reopening replaces the loaded history; the guidance never returns.
    h.tabsSig.update((tabs) =>
      tabs.map((tab) =>
        tab.id === 'tab-abc'
          ? { ...tab, olderHistoryCursor: undefined, messages: [] }
          : tab,
      ),
    );
    expect(component.olderHistoryAlert()).toBeNull();
    h.tabsSig.update((tabs) =>
      tabs.map((tab) =>
        tab.id === 'tab-abc'
          ? {
              ...tab,
              olderHistoryCursor: null,
              messages: [{ id: 'reloaded-1' }],
            }
          : tab,
      ),
    );
    expect(component.olderHistoryAlert()).toBeNull();
  });

  it('hides stale history guidance when its tab closes', async () => {
    const h = makeHarness();
    lookUpTabsFromSignal(h);
    markStaleOnLoad(h);
    const component = h.component as unknown as {
      onOlderHistoryRequested(tabId: string): Promise<void>;
      olderHistoryAlert(): { tabId: string; message: string } | null;
    };

    await component.onOlderHistoryRequested('tab-abc');
    expect(component.olderHistoryAlert()?.message).toMatch(
      /reopen the session/i,
    );
    const closedTab = h.tabsSig()[0];
    h.tabsSig.set([]);
    expect(component.olderHistoryAlert()).toBeNull();
    h.tabsSig.set([
      {
        ...closedTab,
        olderHistoryCursor: null,
        messages: [{ id: 'reopened-1' }],
      },
    ]);
    expect(component.olderHistoryAlert()).toBeNull();
  });

  it('reports a retryable error when loading older history fails', async () => {
    const h = makeHarness();
    h.loadOlderMock.mockResolvedValue('failed');

    await (
      h.component as unknown as {
        onOlderHistoryRequested(tabId: string): Promise<void>;
      }
    ).onOlderHistoryRequested('tab-abc');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringMatching(/try again/i),
      'tab-abc',
    );
  });

  it('reports older-history availability from the requested tab cursor', () => {
    const h = makeHarness();
    const component = h.component as unknown as {
      hasOlderHistory(tabId: string): boolean;
    };

    h.findTabByIdAcrossWorkspacesMock.mockImplementation((tabId: string) =>
      tabId === 'background-tab'
        ? {
            tab: { id: 'background-tab', olderHistoryCursor: 'older-cursor' },
            workspacePath: 'D:/background-repo',
          }
        : null,
    );

    expect(component.hasOlderHistory('background-tab')).toBe(true);
    expect(component.hasOlderHistory('missing-tab')).toBe(false);
  });

  it('reports older-history loading state per tab', () => {
    const h = makeHarness();
    const component = h.component as unknown as {
      isOlderHistoryLoading(tabId: string): boolean;
    };

    expect(component.isOlderHistoryLoading('tab-abc')).toBe(false);
    h.olderHistoryLoadingTabIds.set(new Set(['tab-abc']));
    expect(component.isOlderHistoryLoading('tab-abc')).toBe(true);
    expect(component.isOlderHistoryLoading('other-tab')).toBe(false);
  });
});

describe('ChatViewComponent — replay motion input', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('queries replay state with the rendered transcript tab id', () => {
    const h = makeHarness();
    const component = h.component as unknown as {
      transcriptTabIds(): readonly string[];
      isHistoryReplaying(tabId: string): boolean;
    };
    const renderedTabId = component.transcriptTabIds()[0];
    expect(renderedTabId).toBe('tab-abc');

    h.replayingTabIds.add(renderedTabId);
    expect(component.isHistoryReplaying(renderedTabId)).toBe(true);
    expect(h.isReplayingMock).toHaveBeenLastCalledWith('tab-abc');

    h.replayingTabIds.delete(renderedTabId);
    expect(component.isHistoryReplaying(renderedTabId)).toBe(false);
    expect(h.isReplayingMock).toHaveBeenLastCalledWith('tab-abc');
  });
});

describe('ChatViewComponent — compaction banner source', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('resolvedIsCompacting delegates to chatStore.isCompactingForTab with the resolved tab id', () => {
    const h = makeHarness();
    h.isCompactingForTabMock.mockImplementation((id) => id === 'tab-abc');
    expect(h.component.resolvedIsCompacting()).toBe(true);
    expect(h.isCompactingForTabMock).toHaveBeenCalledWith('tab-abc');
  });

  it('reports no banner when the shared derivation says the tab is not compacting', () => {
    const h = makeHarness();
    h.isCompactingForTabMock.mockReturnValue(false);
    expect(h.component.resolvedIsCompacting()).toBe(false);
  });

  it('a tile whose SESSION_CONTEXT tab id is absent from tabs() asks about ITS id, not the active tab', () => {
    // PR #493 review C: the banner derived its id from `resolvedTab()`, which
    // is null for a context tab id missing from `tabs()` — a tile still
    // resolving, or one whose tab just closed — and fell back to the GLOBAL
    // active tab. ChatInputComponent reads the context id, so the banner and
    // the input overlay could report different compaction states.
    const h = makeHarness({ sessionContextTabId: 'tile-unknown' });
    h.isCompactingForTabMock.mockImplementation((id) => id === 'tab-abc');

    expect(h.component.resolvedIsCompacting()).toBe(false);
    expect(h.isCompactingForTabMock).toHaveBeenCalledWith('tile-unknown');
    expect(h.isCompactingForTabMock).not.toHaveBeenCalledWith('tab-abc');
  });
});

describe('ChatViewComponent — question session routing', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows a pending question only in its owning session', () => {
    const h = makeHarness({ sessionId: 'owner-session' });
    h.questionRequestsSig.set([
      {
        id: 'q-owner',
        sessionId: 'owner-session',
        toolName: 'AskUserQuestion',
        questions: [
          {
            question: 'Proceed?',
            header: 'Choice',
            options: [],
            multiSelect: false,
          },
        ],
        timestamp: Date.now(),
        timeoutAt: 0,
      },
    ]);
    expect(
      h.component.resolvedQuestionRequests().map((request) => request.id),
    ).toEqual(['q-owner']);
    h.questionRequestsSig.set([
      {
        id: 'q-other',
        sessionId: 'other-session',
        toolName: 'AskUserQuestion',
        questions: [
          {
            question: 'Proceed?',
            header: 'Choice',
            options: [],
            multiSelect: false,
          },
        ],
        timestamp: Date.now(),
        timeoutAt: 0,
      },
    ]);
    expect(h.component.resolvedQuestionRequests()).toEqual([]);
  });

  it('repaints when a router target attaches after the first projection', () => {
    const h = makeHarness({ sessionId: 'owner-session' });
    h.questionRequestsSig.set([
      {
        id: 'late-target',
        sessionId: 'stale-session',
        toolName: 'AskUserQuestion',
        questions: [
          {
            question: 'Proceed?',
            header: 'Choice',
            options: [],
            multiSelect: false,
          },
        ],
        timestamp: Date.now(),
        timeoutAt: 0,
      },
    ]);
    expect(h.component.resolvedQuestionRequests()).toEqual([]);
    const targetTab = h.activeTabIdSig();
    h.chatStoreStub.questionTargetTabsFor.mockReturnValue(
      targetTab ? [targetTab] : [],
    );
    h.chatStoreStub.routingTargetRevision.update((value) => value + 1);
    expect(
      h.component.resolvedQuestionRequests().map((request) => request.id),
    ).toEqual(['late-target']);
  });
});

describe('ChatViewComponent — standalone permission routing', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('renders an inactive canvas pane approval from the real permission projection', () => {
    const h = makeHarness({
      sessionContextTabId: 'tab-2',
      renderCompactTemplate: true,
    });
    h.tabsSig.update((tabs) => [
      ...tabs,
      { ...tabs[0], id: 'tab-2', claudeSessionId: 'sess-2' },
    ]);
    h.findTabByIdAcrossWorkspacesMock.mockImplementation((tabId: string) => {
      const tab = h.tabsSig().find((candidate) => candidate.id === tabId);
      return tab ? { tab, workspacePath: null } : null;
    });
    const permissions = TestBed.inject(PermissionHandlerService);
    jest
      .spyOn(h.chatStoreStub, 'unmatchedPermissionsForTab')
      .mockImplementation((tabId) =>
        permissions.unmatchedPermissionsForTab(tabId),
      );
    const request: PermissionRequest = {
      id: 'inactive-approval',
      tabId: 'tab-2',
      sessionId: 'sess-2',
      toolName: 'ptah_parity_fixture__parity_echo',
      toolInput: {},
      timestamp: Date.now(),
      description: 'Allow connector call?',
      timeoutAt: 0,
    };
    permissions.handlePermissionRequest(request);
    permissions.attachPromptTargets(request.id, ['tab-2']);

    expect(h.activeTabIdSig()).toBe('tab-abc');
    expect(permissions.unmatchedPermissions()).toEqual([]);
    h.fixture.detectChanges();
    expect(h.component.resolvedUnmatchedPermissions()).toEqual([request]);
    expect(
      h.fixture.nativeElement.querySelector(
        'ptah-permission-request-card[data-request-id="inactive-approval"]',
      ),
    ).not.toBeNull();
  });

  it('renders a tab-only gateway permission in the owning full chat pane', () => {
    const h = makeHarness({ renderCompactTemplate: true });
    const tabId = h.activeTabIdSig();
    expect(tabId).not.toBeNull();
    h.unmatchedPermissionsSig.set([
      {
        id: 'gateway-approval',
        tabId: tabId ?? undefined,
        toolName: 'ptah_parity_fixture__parity_echo',
        toolInput: {},
        timestamp: Date.now(),
        description: 'Allow connector call?',
        timeoutAt: 0,
      },
    ]);

    h.fixture.detectChanges();
    expect(h.component.resolvedUnmatchedPermissions()).toHaveLength(1);
    expect(
      h.fixture.nativeElement.querySelector(
        'ptah-permission-request-card[data-request-id="gateway-approval"]',
      ),
    ).not.toBeNull();
  });

  it('does not show another tab’s gateway permission in this tile', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-other',
      renderCompactTemplate: true,
    });
    h.unmatchedPermissionsSig.set([
      {
        id: 'gateway-approval',
        tabId: 'tab-abc',
        toolName: 'ptah_parity_fixture__parity_echo',
        toolInput: {},
        timestamp: Date.now(),
        description: 'Allow connector call?',
        timeoutAt: 0,
      },
    ]);

    h.fixture.detectChanges();
    expect(h.component.resolvedUnmatchedPermissions()).toEqual([]);
    expect(
      h.fixture.nativeElement.querySelector('ptah-permission-request-card'),
    ).toBeNull();
  });

  it('keeps a shared approval visible on a surviving routed target', () => {
    const h = makeHarness({ sessionContextTabId: 'tab-2' });
    h.unmatchedPermissionsSig.set([
      {
        id: 'shared-approval',
        tabId: 'tab-1',
        toolName: 'Bash',
        toolInput: {},
        timestamp: Date.now(),
        description: 'Allow action?',
        timeoutAt: 0,
      },
    ]);
    h.chatStoreStub.permissionTargetTabsFor.mockReturnValue(['tab-2']);

    expect(
      h.component.resolvedUnmatchedPermissions().map((request) => request.id),
    ).toEqual(['shared-approval']);
    expect(h.activeTabIdSig()).toBe('tab-abc');
  });
});

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('ChatViewComponent — rewind flow (backend auto-resume)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('C1 — historical (inactive) sessions are now allowed to rewind; backend auto-resumes', async () => {
    const h = makeHarness({ sessionIsActive: false });
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'new-session-uuid-from-historical' }),
    );

    await h.component.onRewindRequested('msg-historical');

    expect(h.rewindFilesMock).toHaveBeenCalled();
    expect(h.forkSessionMock).toHaveBeenCalled();
    expect(h.showErrorMock).not.toHaveBeenCalledWith(
      expect.stringContaining('active conversation'),
    );
  });

  it('shows a single error toast and does NOT call chat:resume when dryRun rewindFiles fails', async () => {
    const h = makeHarness();

    h.rewindFilesMock.mockResolvedValueOnce(
      rpcFail('session-not-active: backend auto-resume failed'),
    );

    await h.component.onRewindRequested('msg-fail-1');

    expect(h.showErrorMock).toHaveBeenCalledTimes(1);
    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Rewind failed'),
      null,
    );
    expect(h.rewindFilesMock).toHaveBeenCalledTimes(1);
    expect(h.confirmMock).not.toHaveBeenCalled();
    expect(h.rpcCallMock).not.toHaveBeenCalledWith(
      'chat:resume',
      expect.anything(),
    );
  });
});

// ---------------------------------------------------------------------------
// attemptRewindV2 — fork-and-switch flow (B4)
// ---------------------------------------------------------------------------

describe('ChatViewComponent — attemptRewindV2 (fork-and-switch)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('reports a completed Pi restore when the subsequent fork fails', async () => {
    const h = makeHarness();
    h.findTabBySessionIdMock.mockReturnValue({
      ...h.activeTabMock(),
      providerId: 'ptah-pi',
    });
    h.rewindFilesMock.mockResolvedValue(
      rpcOk({ canRewind: true, filesChanged: ['a.ts'] }),
    );
    h.forkSessionMock.mockResolvedValueOnce(rpcFail('Storage unavailable'));
    await h.component.onRewindRequested('turn:user:entry/item');
    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Files were restored'),
      null,
    );
  });

  it('enables offline rewind only for Pi and shows untracked shell changes', async () => {
    const h = makeHarness({ sessionIsActive: false });
    const tab = signal({ ...h.activeTabMock(), providerId: 'grok-cli' });
    h.activeTabMock.mockImplementation(() => tab());
    expect(h.component.resolvedSessionIsActive()).toBe(false);
    tab.update((value) => ({ ...value, providerId: 'ptah-pi' }));
    h.findTabBySessionIdMock.mockReturnValue(tab());
    expect(h.component.resolvedSessionIsActive()).toBe(true);
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          error:
            'Changes made by shell commands and other tools cannot be restored.',
        }),
      )
      .mockResolvedValueOnce(
        rpcOk({ canRewind: false, error: 'Changed file' }),
      );
    await h.component.onRewindRequested('turn:user:entry/item');
    expect(h.confirmWithCheckboxesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        checkboxes: [],
        message: expect.stringContaining(
          'Changes made by shell commands and other tools cannot be restored.',
        ),
      }),
    );
    expect(h.forkSessionMock).not.toHaveBeenCalled();
  });

  /** Wire up a successful dryRun + commit on rewindFiles and a successful fork. */
  function primeHappyPath(h: ReturnType<typeof makeHarness>): void {
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'new-session-uuid-999' }),
    );
  }

  it('happy path: dryRun ok → user confirms → forkSession succeeds → tab rebound in place + switchSession(activate) called → success message → original NOT deleted', async () => {
    const h = makeHarness();
    primeHappyPath(h);

    await h.component.onRewindRequested('msg-happy');

    // Dialog asked with checkbox option, default unchecked
    expect(h.confirmWithCheckboxesMock).toHaveBeenCalledTimes(1);
    const dialogArg = h.confirmWithCheckboxesMock.mock.calls[0][0];
    expect(dialogArg.checkboxes).toEqual([
      expect.objectContaining({ id: 'deleteOriginal', defaultChecked: false }),
    ]);

    // Fork called with kind: 'rewind' (anchorHint undefined — message not in
    // the resolved list for this harness, so no text hint is built).
    expect(h.forkSessionMock).toHaveBeenCalledWith(
      'session-uuid-123',
      'msg-happy',
      undefined,
      'rewind',
      undefined,
    );

    // In-place rebind of the originating tab — no second tab/tile opened.
    expect(h.rebindTabSessionMock).toHaveBeenCalledWith(
      'tab-abc',
      'new-session-uuid-999',
      'Original Session (rewind)',
    );
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).toHaveBeenCalledWith('new-session-uuid-999', {
      activate: true,
    });

    // Forked session optimistically surfaced in the sidebar before rebind.
    expect(h.upsertSessionSummaryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'new-session-uuid-999',
        name: 'Original Session (rewind)',
        isActive: true,
      }),
    );

    // Success message — no rollback suffix
    expect(h.showInfoMock).toHaveBeenCalledTimes(1);
    expect(h.showInfoMock).toHaveBeenCalledWith(
      'Rewind complete — conversation rewound to this message',
      'tab-abc',
    );

    // Original NOT deleted
    expect(h.findTabsBySessionIdMock).not.toHaveBeenCalled();
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
    expect(h.closeTabMock).not.toHaveBeenCalled();
    expect(h.removeSessionFromListMock).not.toHaveBeenCalled();
  });

  it('delete-original path: checkbox checked + all tabs closed → findTabsBySessionId + closeTab + claudeRpc.deleteSession called in order', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });
    h.findTabsBySessionIdMock
      .mockReturnValueOnce([{ id: 'tab-orig-1' }, { id: 'tab-orig-2' }])
      .mockReturnValueOnce([]);

    await h.component.onRewindRequested('msg-delete-orig');

    expect(h.findTabsBySessionIdMock).toHaveBeenCalledWith('session-uuid-123');
    expect(h.closeTabMock).toHaveBeenNthCalledWith(1, 'tab-orig-1');
    expect(h.closeTabMock).toHaveBeenNthCalledWith(2, 'tab-orig-2');
    expect(h.deleteSessionMock).toHaveBeenCalledWith('session-uuid-123');
    expect(h.forgetWorkflowSessionMock).toHaveBeenCalledWith(
      'session-uuid-123',
      '/ws',
    );

    const firstClose = h.closeTabMock.mock.invocationCallOrder[0];
    const firstDelete = h.deleteSessionMock.mock.invocationCallOrder[0];
    expect(firstClose).toBeLessThan(firstDelete);

    // Original dropped from the sidebar immediately after a successful delete.
    expect(h.removeSessionFromListMock).toHaveBeenCalledWith(
      'session-uuid-123',
    );

    expect(h.switchSessionMock).toHaveBeenCalledWith('new-session-uuid-999', {
      activate: true,
    });
    expect(h.showInfoMock).toHaveBeenCalledWith(
      'Rewind complete — conversation rewound to this message',
      'tab-abc',
    );
  });

  it('keeps the origin workspace when it changes during tab close', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });
    h.findTabsBySessionIdMock
      .mockReturnValueOnce([{ id: 'tab-abc' }])
      .mockReturnValueOnce([]);
    h.closeTabMock.mockImplementationOnce(async () => {
      Object.defineProperty(h.tabManagerStub, 'activeWorkspacePath', {
        value: '/other',
        configurable: true,
      });
    });

    await h.component.onRewindRequested('msg-delete-orig');
    expect(h.forgetWorkflowSessionMock).toHaveBeenCalledWith(
      'session-uuid-123',
      '/ws',
    );
  });
  it('C5/UICS-011 — delete-original aborts when a streaming tab survives closeTab cancellation; warning banner shown', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });
    h.findTabsBySessionIdMock
      .mockReturnValueOnce([{ id: 'tab-streaming' }])
      .mockReturnValueOnce([{ id: 'tab-streaming' }]);

    await h.component.onRewindRequested('msg-delete-orig-cancel');

    expect(h.closeTabMock).toHaveBeenCalledWith('tab-streaming');
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
    expect(h.showWarningMock).toHaveBeenCalledWith(
      expect.stringContaining('original session left in place'),
      'tab-abc',
    );
  });

  it('EH-005 — delete-original surfaces backend deleteSession failure via warning banner', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });
    h.findTabsBySessionIdMock
      .mockReturnValueOnce([{ id: 'tab-orig' }])
      .mockReturnValueOnce([]);
    h.deleteSessionMock.mockResolvedValueOnce(rpcFail('backend write error'));

    await h.component.onRewindRequested('msg-delete-fail');

    expect(h.deleteSessionMock).toHaveBeenCalledWith('session-uuid-123');
    expect(h.showWarningMock).toHaveBeenCalledWith(
      expect.stringContaining('original session delete failed'),
      'tab-abc',
    );
  });

  it('rewindFiles dryRun fails → error surfaced, forkSession NOT called', async () => {
    const h = makeHarness();
    h.rewindFilesMock.mockResolvedValueOnce(rpcFail('disk error'));

    await h.component.onRewindRequested('msg-dry-fail');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Rewind failed'),
      null,
    );
    expect(h.forkSessionMock).not.toHaveBeenCalled();
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
  });

  it('UICS-014 — rewindFiles commit soft-fails → fork still attempted, success surfaced via WARNING banner with "file rollback skipped" suffix', async () => {
    const h = makeHarness();
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(rpcFail('lock contention'));
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'new-session-uuid-after-rollback-fail' }),
    );

    await h.component.onRewindRequested('msg-rollback-fail');

    expect(h.forkSessionMock).toHaveBeenCalledTimes(1);
    expect(h.switchSessionMock).toHaveBeenCalledWith(
      'new-session-uuid-after-rollback-fail',
      { activate: true },
    );
    expect(h.showInfoMock).not.toHaveBeenCalled();
    expect(h.showWarningMock).toHaveBeenCalledTimes(1);
    expect(h.showWarningMock).toHaveBeenCalledWith(
      expect.stringContaining('file rollback skipped'),
      'tab-abc',
    );
  });

  it.each(['execution', 'redacted'])(
    'stops a paired rewind on a %s failure before forking or deleting',
    async (failure) => {
      const h = makeHarness({ isRemoteClient: true });
      h.rewindFilesMock.mockResolvedValueOnce(
        rpcOk({ canRewind: true, filesChanged: ['a.ts'] }),
      );
      h.rewindFilesMock.mockResolvedValueOnce(
        failure === 'redacted'
          ? rpcFail('Remote RPC refused')
          : rpcOk({ canRewind: false, error: 'This rewind is not possible.' }),
      );
      h.confirmWithCheckboxesMock.mockResolvedValueOnce({
        confirmed: true,
        checkboxes: { deleteOriginal: true },
      });
      h.forkSessionMock.mockResolvedValueOnce(rpcFail('Unexpected fork'));
      await h.component.onRewindRequested('msg-remote-fail');
      expect(h.forkSessionMock).not.toHaveBeenCalled();
      expect(h.deleteSessionMock).not.toHaveBeenCalled();
      expect(h.showErrorMock).toHaveBeenCalled();
    },
  );

  it('lets a paired device rewind only the conversation after the confirmation', async () => {
    const h = makeHarness({ isRemoteClient: true });
    h.rewindFilesMock.mockResolvedValueOnce(
      rpcOk({ canRewind: false, error: 'This rewind is not possible.' }),
    );
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: false },
    });
    h.forkSessionMock.mockResolvedValueOnce(rpcFail('Fork failed'));
    await h.component.onRewindRequested('msg-remote-conversation');
    expect(h.confirmWithCheckboxesMock.mock.calls[0][0].message).toContain(
      'No file changes can be reverted',
    );
    expect(h.rewindFilesMock).toHaveBeenCalledTimes(1);
    expect(h.forkSessionMock).toHaveBeenCalledTimes(1);
  });

  it('EH-002 — rewindFiles commit returns session-not-active: → hard error (no fork, no rollback-suffix demotion)', async () => {
    const h = makeHarness();
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcFail('session-not-active: backend re-resume gave up'),
      );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'should-not-be-used' }),
    );

    await h.component.onRewindRequested('msg-hard-fail');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Rewind failed'),
      null,
    );
    expect(h.forkSessionMock).not.toHaveBeenCalled();
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.showWarningMock).not.toHaveBeenCalled();
    expect(h.showInfoMock).not.toHaveBeenCalled();
  });

  it('EH-002 — rewindFiles commit returns unauthorized-path-rewrite: → hard error', async () => {
    const h = makeHarness();
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: ['a.ts'],
          insertions: 1,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcFail('unauthorized-path-rewrite: ../etc/passwd outside workspace'),
      );

    await h.component.onRewindRequested('msg-path-rewrite');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Rewind failed'),
      null,
    );
    expect(h.forkSessionMock).not.toHaveBeenCalled();
  });

  it('C3 — checkpointsLost (zero-files dry-run) skips commit rewindFiles RPC entirely', async () => {
    const h = makeHarness();
    h.rewindFilesMock.mockResolvedValueOnce(
      rpcOk({
        canRewind: true,
        filesChanged: [],
        insertions: 0,
        deletions: 0,
      }),
    );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'new-session-uuid-cp-lost' }),
    );

    await h.component.onRewindRequested('msg-cp-lost');

    expect(h.rewindFilesMock).toHaveBeenCalledTimes(1);
    expect(h.forkSessionMock).toHaveBeenCalled();
    expect(h.showInfoMock).toHaveBeenCalledWith(
      'Rewind complete — conversation rewound to this message',
      'tab-abc',
    );
  });

  it('C2 — dryRun canRewind=false treated as checkpointsLost (fork-anyway), warning banner with skip-reason', async () => {
    const h = makeHarness();
    h.rewindFilesMock.mockResolvedValueOnce(
      rpcOk({
        canRewind: false,
        error: 'no checkpoint store for this message',
        filesChanged: [],
        insertions: 0,
        deletions: 0,
      }),
    );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'new-session-uuid-cant-rewind' }),
    );

    await h.component.onRewindRequested('msg-cannot-rewind');

    expect(h.rewindFilesMock).toHaveBeenCalledTimes(1);
    expect(h.forkSessionMock).toHaveBeenCalled();
    expect(h.showErrorMock).not.toHaveBeenCalledWith(
      expect.stringContaining('Cannot rewind'),
    );
    expect(h.showWarningMock).toHaveBeenCalledWith(
      expect.stringContaining('file rollback skipped'),
      'tab-abc',
    );
  });

  it('forkSession fails → error surfaced, no tab swap, no delete', async () => {
    const h = makeHarness();
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        }),
      );
    h.forkSessionMock.mockResolvedValueOnce(rpcFail('SDK fork failed'));
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });

    await h.component.onRewindRequested('msg-fork-fail');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('Rewind failed'),
      null,
    );
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
    expect(h.closeTabMock).not.toHaveBeenCalled();
  });

  it('forkSession returns MESSAGE_ID_NOT_FOUND → user-friendly "Cannot rewind to this point…" message surfaced', async () => {
    const h = makeHarness();
    h.rewindFilesMock
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        }),
      )
      .mockResolvedValueOnce(
        rpcOk({
          canRewind: true,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        }),
      );
    h.forkSessionMock.mockResolvedValueOnce(
      rpcFailWithCode(
        'msg-x not found in session history',
        'MESSAGE_ID_NOT_FOUND',
      ),
    );

    await h.component.onRewindRequested('msg-not-found');

    expect(h.showErrorMock).toHaveBeenCalledWith(
      'Cannot rewind to this point — no assistant reply exists yet.',
      null,
    );
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
  });

  it('user cancels confirmation → no fork, no delete, no tab swap', async () => {
    const h = makeHarness();
    h.rewindFilesMock.mockResolvedValueOnce(
      rpcOk({ canRewind: true, filesChanged: [], insertions: 0, deletions: 0 }),
    );
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({ confirmed: false });

    await h.component.onRewindRequested('msg-cancel');

    expect(h.forkSessionMock).not.toHaveBeenCalled();
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
    expect(h.showInfoMock).not.toHaveBeenCalled();
  });

  it('rebinds the originating tile in place + switchSession(activate); never opens a second tile via requestCanvasSession', async () => {
    const h = makeHarness();
    primeHappyPath(h);

    await h.component.onRewindRequested('msg-canvas');

    // In-place rebind keeps the same tile (keyed by tabId) — no second tile.
    expect(h.rebindTabSessionMock).toHaveBeenCalledWith(
      'tab-abc',
      'new-session-uuid-999',
      'Original Session (rewind)',
    );
    expect(h.requestCanvasSessionMock).not.toHaveBeenCalled();
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).toHaveBeenCalledWith('new-session-uuid-999', {
      activate: true,
    });
    expect(h.showInfoMock).toHaveBeenCalledWith(
      'Rewind complete — conversation rewound to this message',
      'tab-abc',
    );
  });

  it('C4/UICS-012 — switchSession(activate) throws → swapFailed, error shown, no delete-original', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    h.switchSessionMock.mockRejectedValueOnce(new Error('resume boom'));
    h.confirmWithCheckboxesMock.mockResolvedValueOnce({
      confirmed: true,
      checkboxes: { deleteOriginal: true },
    });

    await h.component.onRewindRequested('msg-canvas-fail');

    expect(h.rebindTabSessionMock).toHaveBeenCalled();
    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('activating it failed'),
      'tab-abc',
    );
    expect(h.deleteSessionMock).not.toHaveBeenCalled();
    expect(h.showInfoMock).not.toHaveBeenCalled();
  });

  it('aborts when the originating tab cannot be found — does NOT rewire the active tab', async () => {
    const h = makeHarness();
    primeHappyPath(h);
    // Simulate the originating tab having been closed mid-dialog (or a
    // workspace-partition mismatch): the singular lookup returns null.
    h.findTabBySessionIdMock.mockReturnValue(null);

    await h.component.onRewindRequested('msg-no-origin-tab');

    // The origin-tab check now runs BEFORE forkSession, so we abort without
    // creating an orphaned fork on disk. The active tab is NOT silently
    // rewired to the fork (the wrong-session-rewind regression).
    expect(h.forkSessionMock).not.toHaveBeenCalled();
    expect(h.rebindTabSessionMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
    expect(h.upsertSessionSummaryMock).not.toHaveBeenCalled();
    expect(h.showErrorMock).toHaveBeenCalledWith(
      expect.stringContaining('originating tab could not be found'),
      null,
    );
    expect(h.showInfoMock).not.toHaveBeenCalled();
  });
});

describe('ChatViewComponent — branch (fork) flow', () => {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    'matchMedia',
  );

  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string): MediaQueryList => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(() => true),
      })),
    });
  });

  afterAll(() => {
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('opens the forked session as a canvas tile titled "Branch"', async () => {
    const h = makeHarness();
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'branch-session-uuid-1' }),
    );

    await h.component.onBranchRequested('msg-branch');

    expect(h.requestCanvasSessionMock).toHaveBeenCalledWith(
      'branch-session-uuid-1',
      'Branch',
    );
    expect(h.openSessionTabMock).not.toHaveBeenCalled();
    expect(h.switchSessionMock).not.toHaveBeenCalled();
    expect(h.showInfoMock).toHaveBeenCalledWith('Branch created.', null);
    expect(h.showErrorMock).not.toHaveBeenCalled();
  });

  it('gives the branch of a New Project wizard session the wizard workflow', async () => {
    const h = makeHarness();
    h.findTabByIdAcrossWorkspacesMock.mockReturnValue({
      tab: { id: 'tab-abc', workflow: 'harness-new-project' },
      workspacePath: '/ws/a',
    });
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'branch-session-uuid-wizard' }),
    );

    await h.component.onBranchRequested('msg-branch-wizard');

    expect(h.rememberWorkflowSessionMock).toHaveBeenCalledWith(
      'branch-session-uuid-wizard',
      '/ws/a',
      'harness-new-project',
    );
    expect(h.requestCanvasSessionMock).toHaveBeenCalled();
  });

  it('does not mark the branch of an ordinary tab with a workflow', async () => {
    const h = makeHarness();
    h.findTabByIdAcrossWorkspacesMock.mockReturnValue({
      tab: { id: 'tab-abc' },
      workspacePath: '/ws/a',
    });
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'branch-session-uuid-plain' }),
    );

    await h.component.onBranchRequested('msg-branch-plain');

    expect(h.rememberWorkflowSessionMock).not.toHaveBeenCalled();
  });

  it('reports a created branch that could not open as a tile (canvas full / timeout)', async () => {
    const h = makeHarness();
    h.forkSessionMock.mockResolvedValueOnce(
      rpcOk({ newSessionId: 'branch-session-uuid-2' }),
    );
    h.requestCanvasSessionMock.mockResolvedValueOnce(false);

    await h.component.onBranchRequested('msg-branch-full');

    expect(h.requestCanvasSessionMock).toHaveBeenCalledWith(
      'branch-session-uuid-2',
      'Branch',
    );
    expect(h.showInfoMock).not.toHaveBeenCalled();
    expect(h.showErrorMock).toHaveBeenCalledWith(
      'Branch created, but it did not open. Open it from Previous sessions.',
      null,
    );
  });

  it('bounds a hung tile load: clears the in-flight guard and reports the branch as still opening', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      h.forkSessionMock.mockResolvedValueOnce(
        rpcOk({ newSessionId: 'branch-session-uuid-3' }),
      );
      h.requestCanvasSessionMock.mockReturnValueOnce(
        new Promise<boolean>(() => undefined),
      );

      const done = h.component.onBranchRequested('msg-branch-hung');
      await jest.advanceTimersByTimeAsync(10_000);
      await done;

      expect(h.showInfoMock).toHaveBeenCalledWith(
        'Branch created. It is still opening.',
        null,
      );
      expect(h.showInfoMock).not.toHaveBeenCalledWith('Branch created.', null);
      expect(h.showErrorMock).not.toHaveBeenCalled();
      // In-flight cleared: a second request for the same message runs again.
      h.forkSessionMock.mockResolvedValueOnce(
        rpcOk({ newSessionId: 'branch-session-uuid-4' }),
      );
      await h.component.onBranchRequested('msg-branch-hung');
      expect(h.forkSessionMock).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('after the timeout, a late failed load shows the did-not-open error', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      h.forkSessionMock.mockResolvedValueOnce(
        rpcOk({ newSessionId: 'branch-session-uuid-5' }),
      );
      let settleLate: (opened: boolean) => void = () => undefined;
      h.requestCanvasSessionMock.mockReturnValueOnce(
        new Promise<boolean>((resolve) => (settleLate = resolve)),
      );

      const done = h.component.onBranchRequested('msg-branch-late-fail');
      await jest.advanceTimersByTimeAsync(10_000);
      await done;
      expect(h.showErrorMock).not.toHaveBeenCalled();

      settleLate(false);
      await jest.advanceTimersByTimeAsync(0);

      expect(h.showInfoMock).toHaveBeenCalledWith(
        'Branch created. It is still opening.',
        null,
      );
      // Scoped to the originating tab, not the global banner.
      expect(h.showErrorMock).toHaveBeenCalledWith(
        'Branch created, but it did not open. Open it from Previous sessions.',
        'tab-abc',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('after the timeout, a late rejected load shows the error scoped to the originating tab', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness({ useRealBanner: true });
      h.forkSessionMock.mockResolvedValueOnce(
        rpcOk({ newSessionId: 'branch-session-uuid-7' }),
      );
      let rejectLate: (error: Error) => void = () => undefined;
      h.requestCanvasSessionMock.mockReturnValueOnce(
        new Promise<boolean>((_resolve, reject) => (rejectLate = reject)),
      );

      const done = h.component.onBranchRequested('msg-branch-late-reject');
      await jest.advanceTimersByTimeAsync(10_000);
      await done;
      expect(h.realActionBanner.banner()).toEqual({
        kind: 'info',
        message: 'Branch created. It is still opening.',
        tabId: null,
      });

      rejectLate(new Error('session load failed'));
      await jest.advanceTimersByTimeAsync(0);

      expect(h.attentionUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'failure',
          title:
            'Branch created, but it did not open. Open it from Previous sessions.',
          tabId: 'tab-abc',
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('after the timeout, a newer notice is not replaced by a late failure', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness({ useRealBanner: true });
      h.forkSessionMock
        .mockResolvedValueOnce(rpcOk({ newSessionId: 'branch-session-uuid-8' }))
        .mockResolvedValueOnce(
          rpcOk({ newSessionId: 'branch-session-uuid-9' }),
        );
      let settleLate: (opened: boolean) => void = () => undefined;
      h.requestCanvasSessionMock
        .mockReturnValueOnce(
          new Promise<boolean>((resolve) => (settleLate = resolve)),
        )
        .mockResolvedValueOnce(true);

      const done = h.component.onBranchRequested('msg-branch-old');
      await jest.advanceTimersByTimeAsync(10_000);
      await done;

      // A newer action completes and shows its own banner.
      await h.component.onBranchRequested('msg-branch-new');
      const newer = h.realActionBanner.banner();
      expect(newer).toEqual({
        kind: 'info',
        message: 'Branch created.',
        tabId: null,
      });
      h.realActionBanner.showError('Newer action failed.', 'tab-abc');
      expect(h.attentionUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'failure',
          title: 'Newer action failed.',
          tabId: 'tab-abc',
        }),
      );
      const noticeCount = h.attentionUpsertMock.mock.calls.length;

      settleLate(false);
      await jest.advanceTimersByTimeAsync(0);

      expect(h.realActionBanner.banner()).toBe(newer);
      expect(h.attentionUpsertMock).toHaveBeenCalledTimes(noticeCount);
    } finally {
      jest.useRealTimers();
    }
  });

  it('after the timeout, a late successful load shows only the still-opening notice', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      h.forkSessionMock.mockResolvedValueOnce(
        rpcOk({ newSessionId: 'branch-session-uuid-6' }),
      );
      let settleLate: (opened: boolean) => void = () => undefined;
      h.requestCanvasSessionMock.mockReturnValueOnce(
        new Promise<boolean>((resolve) => (settleLate = resolve)),
      );

      const done = h.component.onBranchRequested('msg-branch-late-ok');
      await jest.advanceTimersByTimeAsync(10_000);
      await done;

      settleLate(true);
      await jest.advanceTimersByTimeAsync(0);

      expect(h.showInfoMock).toHaveBeenCalledTimes(1);
      expect(h.showInfoMock).toHaveBeenCalledWith(
        'Branch created. It is still opening.',
        null,
      );
      expect(h.showErrorMock).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('surfaces a failed fork and opens no tile', async () => {
    const h = makeHarness();
    h.forkSessionMock.mockResolvedValueOnce(rpcFail('SDK fork failed'));

    await h.component.onBranchRequested('msg-branch-fail');

    expect(h.requestCanvasSessionMock).not.toHaveBeenCalled();
    expect(h.showErrorMock).toHaveBeenCalledWith(
      'Branch failed: SDK fork failed',
      null,
    );
  });
});

// ---------------------------------------------------------------------------
// Per-tile banner scoping — the wrong-session-toast regression.
//
// Two sessions are mounted side by side in canvas/tile mode. A rewind fired on
// session A surfaces its success/warning toast scoped to A's tab id. Before the
// fix the banner signals were global, so B's `ChatViewComponent` rendered A's
// toast too ("the success message showed in the other tab"). These tests wire
// the REAL `ActionBannerService` and a tile `SESSION_CONTEXT` so the filtering
// computeds are exercised end-to-end: a banner scoped to another tile must NOT
// leak into this tile, a global (`null`) banner must, and the kind must match.
// ---------------------------------------------------------------------------
describe('ChatViewComponent — canvas start guard', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  const agents = [
    { agentId: 'codex', agentType: 'Explore', toolCallId: 'tool-a' },
    { agentId: 'b', agentType: 'Explore', toolCallId: 'tool-b' },
  ] as SubagentRecord[];

  it.each(['single', 'all'] as const)(
    'keeps %s resumable entries and shows the cap reason',
    (mode) => {
      const h = makeHarness({
        sessionContextTabId: 'tile-A',
        useRealBanner: true,
        startGuard: () => 'Running cap reached',
      });
      if (mode === 'single') h.component.handleResumeAgent(agents[0]);
      else h.component.handleResumeAllAgents(agents);
      expect(h.sendOrQueueMessageMock).not.toHaveBeenCalled();
      expect(h.removeResumableSubagentMock).not.toHaveBeenCalled();
      expect(h.attentionUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'failure',
          title: 'Running cap reached',
          tabId: 'tile-A',
        }),
      );
    },
  );

  it.each([null, undefined])(
    'sends both resume paths when guard is %s',
    async (result) => {
      const h = makeHarness({
        startGuard: result === undefined ? undefined : () => null,
      });
      await h.component.handleResumeAgent(agents[0]);
      await h.component.handleResumeAllAgents(agents);
      expect(h.sendOrQueueMessageMock).toHaveBeenCalledTimes(2);
      for (const call of [1, 2]) {
        expect(h.sendOrQueueMessageMock).toHaveBeenNthCalledWith(
          call,
          expect.stringContaining('codex'),
          expect.objectContaining({ origin: 'generated' }),
        );
      }
      expect(h.removeResumableSubagentMock).toHaveBeenCalledTimes(3);
    },
  );

  it.each(['refused', 'thrown'] as const)(
    'keeps the resumable entries when the send is %s, and can retry',
    async (failure) => {
      const h = makeHarness({});
      if (failure === 'refused')
        h.sendOrQueueMessageMock.mockResolvedValueOnce({ success: false });
      else h.sendOrQueueMessageMock.mockRejectedValueOnce(new Error('closed'));
      await h.component.handleResumeAllAgents(agents);
      expect(h.removeResumableSubagentMock).not.toHaveBeenCalled();

      await h.component.handleResumeAllAgents(agents);
      expect(h.sendOrQueueMessageMock).toHaveBeenCalledTimes(2);
      expect(h.removeResumableSubagentMock).toHaveBeenCalledTimes(2);
    },
  );

  it('sends once when Resume is clicked again while the send waits', async () => {
    const h = makeHarness({});
    let settle: (outcome: { success: boolean }) => void = () => undefined;
    h.sendOrQueueMessageMock.mockReturnValueOnce(
      new Promise((resolve) => (settle = resolve)),
    );
    const first = h.component.handleResumeAgent(agents[0]);
    await h.component.handleResumeAgent(agents[0]);
    expect(h.sendOrQueueMessageMock).toHaveBeenCalledTimes(1);
    expect(h.removeResumableSubagentMock).not.toHaveBeenCalled();
    settle({ success: true });
    await first;
    expect(h.removeResumableSubagentMock).toHaveBeenCalledWith('tool-a');
  });

  it('blocks the budget wrap-up send with the same notice', async () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-A',
      useRealBanner: true,
      startGuard: () => 'Running cap reached',
    });
    await (
      h.component as unknown as { onBudgetWrapUp(): Promise<void> }
    ).onBudgetWrapUp();
    expect(h.sendOrQueueMessageMock).not.toHaveBeenCalled();
    expect(h.attentionUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'failure',
        title: 'Running cap reached',
        tabId: 'tile-A',
      }),
    );
  });
});

describe('ChatViewComponent — per-tile banner scoping', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('surfaces a banner scoped to THIS tile', () => {
    const h = makeHarness({
      useRealBanner: true,
      sessionContextTabId: 'tile-A',
    });
    h.realActionBanner.showInfo('rewind complete', 'tile-A');
    expect(h.component.actionInfo()).toBe('rewind complete');
    h.realActionBanner.clear();
  });

  it('renders the info notice in base-content text, not text-success (contrast)', () => {
    // text-success on the bg-success/10 tint is 2.15:1 in anubis-light; the
    // carry-over notice and the branch/rewind notices share this banner.
    const h = makeHarness({
      useRealBanner: true,
      renderCompactTemplate: true,
      sessionContextTabId: 'tile-A',
    });
    h.realActionBanner.showInfo(
      'Continued with Claude in a new chat.',
      'tile-A',
    );
    h.fixture.detectChanges();

    const notice = Array.from(
      (h.fixture.nativeElement as HTMLElement).querySelectorAll(
        '[role="status"]',
      ),
    ).find((el) => el.textContent?.includes('Continued with Claude'));
    expect(notice).toBeDefined();
    expect(notice?.classList.contains('text-base-content')).toBe(true);
    expect(notice?.classList.contains('text-success')).toBe(false);
    h.realActionBanner.clear();
  });

  it('does NOT surface a banner scoped to ANOTHER tile (the wrong-session-toast bug)', () => {
    const h = makeHarness({
      useRealBanner: true,
      sessionContextTabId: 'tile-A',
    });
    // Banner fired by session B's rewind, scoped to tile-B.
    h.realActionBanner.showInfo('rewind complete', 'tile-B');
    expect(h.component.actionInfo()).toBeNull();
    h.realActionBanner.clear();
  });

  it('publishes a global error notice without a tab scope', () => {
    const h = makeHarness({
      useRealBanner: true,
      sessionContextTabId: 'tile-A',
    });
    h.realActionBanner.showError('No active session to rewind.', null);
    expect(h.attentionUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'failure',
        title: 'No active session to rewind.',
      }),
    );
    expect(h.attentionUpsertMock.mock.calls[0][0].tabId).toBeUndefined();
  });

  it('publishes a warning scoped to the originating tile', () => {
    const h = makeHarness({
      useRealBanner: true,
      sessionContextTabId: 'tile-A',
    });
    h.realActionBanner.showWarning('rollback skipped', 'tile-A');
    expect(h.attentionUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'warning',
        title: 'rollback skipped',
        tabId: 'tile-A',
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// mainPanelShowing() / SESSION_VISIBLE gating.
//
// `mainPanelShowing()` is the single computed that prevents the hidden main
// panel from double-rendering a tab that a canvas tile already renders live
// (plan risk 5), and freezes a hidden-workspace tile's transcript via the
// injected SESSION_VISIBLE signal (plan §3.6). Direct coverage so a refactor
// can't silently break the gate.
// ---------------------------------------------------------------------------
describe('ChatViewComponent — mainPanelShowing() / SESSION_VISIBLE gating', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('a view with no session context renders its transcript live', () => {
    const h = makeHarness();
    expect(h.component.mainPanelShowing()).toBe(true);
  });

  it('tile mode: reflects the injected SESSION_VISIBLE signal', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-A',
      sessionVisible: false,
    });
    // Hidden tile → frozen (not showing).
    expect(h.component.mainPanelShowing()).toBe(false);

    // Becomes visible → shows.
    h.sessionVisibleSig!.set(true);
    expect(h.component.mainPanelShowing()).toBe(true);
  });

  it('tile mode without SESSION_VISIBLE token defaults to showing', () => {
    const h = makeHarness({ sessionContextTabId: 'tile-A' });
    expect(h.component.mainPanelShowing()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// TASK_2026_853 (visual review V1) — the install-scope migration notice gate.
// Electron hosts every chat view in a SessionEmbed, which always provides
// SESSION_CONTEXT, so the notice must key on the focused full-chrome embed,
// not on "no session context".
// ---------------------------------------------------------------------------
describe('ChatViewComponent — install-scope migration notice gate', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  const shows = (h: ReturnType<typeof makeHarness>): boolean =>
    (
      h.component as unknown as { showInstallMigrationNotice(): boolean }
    ).showInstallMigrationNotice();

  it('shows in the main panel (no session context, VS Code)', () => {
    expect(shows(makeHarness())).toBe(true);
  });

  it('shows in the focused full-chrome embed (Electron canvas pane)', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-A',
      sessionFocused: true,
      embedChrome: 'full',
    });
    expect(shows(h)).toBe(true);
  });

  it('follows pane focus: an unfocused split pane hides it, refocus shows it', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-B',
      sessionFocused: false,
      embedChrome: 'full',
    });
    expect(shows(h)).toBe(false);
    h.sessionFocusedSig!.set(true);
    expect(shows(h)).toBe(true);
  });

  it('never shows in a bare embed (harness builder, setup wizard)', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-A',
      sessionFocused: true,
      embedChrome: 'bare',
    });
    expect(shows(h)).toBe(false);
  });

  it('never shows in a read-only main view', () => {
    expect(shows(makeHarness({ readOnly: true }))).toBe(false);
  });

  it('never shows in a read-only embed, even when focused', () => {
    const h = makeHarness({
      sessionContextTabId: 'tile-A',
      sessionFocused: true,
      embedChrome: 'full',
      readOnly: true,
    });
    expect(shows(h)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// TASK_2026_295 — the "N interrupted agents — Resume" banner in tile mode.
//
// The filter was a strict `s.parentSessionId === sid`. An interrupted subagent
// whose owning session was never resolved matched no tile at all, so the banner
// never rendered for exactly the agents most likely to need resuming.
// ---------------------------------------------------------------------------
describe('ChatViewComponent — resolvedResumableSubagents() scoping', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  function subagent(
    parentToolUseId: string,
    parentSessionId: string | undefined,
  ): SubagentRecord {
    return {
      parentToolUseId,
      status: 'stopped',
      parentSessionId,
    } as SubagentRecord;
  }

  it('never offers a native Codex child for resume and keeps a Claude subagent', () => {
    const h = makeHarness();
    h.monitorSubagentsSig.set(
      new Map([
        [
          'toolu_native',
          {
            parentToolUseId: 'toolu_native',
            agentType: 'codex',
            status: 'interrupted',
            nativeCycleId: 'thread-1:1',
            nativeCycleOrdinal: 1,
          } as SubagentRecord,
        ],
        [
          'toolu_claude',
          {
            parentToolUseId: 'toolu_claude',
            agentType: 'Explore',
            status: 'interrupted',
            taskId: 'task-1',
          } as SubagentRecord,
        ],
      ]),
    );
    // Backend records carry the card id as toolCallId.
    h.resumableSubagentsSig.set([
      { ...subagent('toolu_native', h.sessionId), toolCallId: 'toolu_native' },
      { ...subagent('toolu_claude', h.sessionId), toolCallId: 'toolu_claude' },
    ] as SubagentRecord[]);

    expect(
      h.component.resolvedResumableSubagents().map((s) => s.parentToolUseId),
    ).toEqual(['toolu_claude']);
  });

  it('keeps an ownerless interrupted subagent out of a session view', () => {
    const h = makeHarness({ sessionContextTabId: 'tab-abc' });
    h.resumableSubagentsSig.set([subagent('toolu_ownerless', undefined)]);

    expect(
      h.component.resolvedResumableSubagents().map((s) => s.parentToolUseId),
    ).toEqual([]);
  });

  it('still hides another session`s interrupted subagent', () => {
    const h = makeHarness({ sessionContextTabId: 'tab-abc' });
    h.resumableSubagentsSig.set([
      subagent('toolu_mine', h.sessionId),
      subagent('toolu_theirs', 'session-other'),
    ]);

    expect(
      h.component.resolvedResumableSubagents().map((s) => s.parentToolUseId),
    ).toEqual(['toolu_mine']);
  });

  it('leaves the main panel list untouched', () => {
    const h = makeHarness();
    h.resumableSubagentsSig.set([
      subagent('toolu_mine', h.sessionId),
      subagent('toolu_theirs', 'session-other'),
    ]);

    expect(h.component.resolvedResumableSubagents()).toHaveLength(2);
  });

  it('dismisses the banner agents through the store, not the resume path', () => {
    const h = makeHarness();
    const agents = [subagent('toolu_a', h.sessionId)];

    h.component.handleDismissResumableAgents(agents);

    expect(h.dismissResumableSubagentsMock).toHaveBeenCalledWith(agents);
    expect(h.sendOrQueueMessageMock).not.toHaveBeenCalled();
    expect(h.removeResumableSubagentMock).not.toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------------
// TASK_2026_596 Batch 20 — plan-limit wiring of the stats strip.
// -----------------------------------------------------------------------------
describe('ChatViewComponent — plan limits wiring (TASK_2026_596)', () => {
  const OWNER_A: QuotaOwnerRef = {
    key: 'openai-codex#account:aaa',
    providerId: 'openai-codex',
    identityKind: 'account',
    label: 'Codex account',
  };
  const OWNER_B: QuotaOwnerRef = {
    key: 'openai-codex#account:bbb',
    providerId: 'openai-codex',
    identityKind: 'account',
    label: 'Codex account',
  };
  const STARTED = Date.UTC(2026, 9, 5, 11, 0, 0);

  function run(
    agentId: string,
    parentSessionId: string,
    extra: Partial<MonitoredAgent> = {},
  ): MonitoredAgent {
    return {
      agentId,
      cli: 'codex',
      task: `task ${agentId}`,
      status: 'completed',
      startedAt: STARTED,
      stdout: '',
      stderr: '',
      expanded: false,
      segments: [],
      streamEvents: [],
      streamRevision: 0,
      permissionQueue: [],
      parentSessionId,
      ...extra,
    } as MonitoredAgent;
  }

  function ownerSnapshot(owner: QuotaOwnerRef): PlanLimitOwnerSnapshot {
    return {
      owner,
      status: 'available',
      windowSetEstablished: true,
      windows: [
        {
          key: 'weekly_model:opus',
          kind: 'weekly_model',
          label: 'Weekly · Opus',
          modelScope: 'opus',
          used: { kind: 'percent', percent: 10 },
          usedSource: 'provider-api',
          usedObservedAt: STARTED,
          observedAt: STARTED,
        },
      ],
      ownerEvidence: [],
    };
  }

  /** The inspector's limits, from the view's one stats source (Delta 3). */
  type StatsView = { stats: SessionStatsSource };
  function statsLimits(h: ReturnType<typeof makeHarness>) {
    return (h.component as unknown as StatsView).stats.inputs()?.limits;
  }

  function harness() {
    // Children are swapped out (NO_ERRORS_SCHEMA) so `TestBed.tick()` can run
    // the effects without wiring every child component's DI graph.
    const h = makeHarness({ renderCompactTemplate: true });
    // The stats show from the first message on (the old strip mount rule).
    h.messagesSig.set([{ id: 'm1', role: 'user', timestamp: 0 }]);
    // The monitor's TOLERANT rule (unresolved parent visible everywhere). The
    // quota and lane tiles must not read it; they use the exact accessor.
    h.agentsForSessionMock.mockImplementation((sessionId: string) =>
      h
        .agentsSig()
        .filter((a) => !a.parentSessionId || a.parentSessionId === sessionId),
    );
    return h;
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('registers ONE plan-limits scope per surface, bound to its DestroyRef', () => {
    const h = harness();
    TestBed.tick();

    expect(h.planLimitsRegisterScopeMock).toHaveBeenCalledTimes(1);
    expect(h.planLimitsRegisterScopeMock).toHaveBeenCalledWith(
      expect.objectContaining({ onDestroy: expect.any(Function) }),
    );
  });

  it('scopes the session with its recorded owner keys, and names [] for both once no session is open', () => {
    const h = harness();
    h.agentsSig.set([
      run('a1', h.sessionId, { quotaOwner: OWNER_A }),
      // No recorded owner: contributes no key, never the current owner's.
      run('a2', h.sessionId),
      run('b1', 'session-other', { quotaOwner: OWNER_B }),
    ]);
    TestBed.tick();

    expect(h.planLimitsScopeUpdateMock).toHaveBeenLastCalledWith({
      sessionIds: [h.sessionId],
      ownerKeys: [OWNER_A.key],
    });

    h.sessionIdSig.set(null);
    TestBed.tick();

    expect(h.planLimitsScopeUpdateMock).toHaveBeenLastCalledWith({
      sessionIds: [],
      ownerKeys: [],
    });
    expect(statsLimits(h)).toBeNull();
  });

  it('reloads when the recorded owner set changes, not on a usage-only update', () => {
    const h = harness();
    h.agentsSig.set([run('a1', h.sessionId, { quotaOwner: OWNER_A })]);
    TestBed.tick();
    const calls = h.planLimitsScopeUpdateMock.mock.calls.length;

    h.agentsSig.set([
      run('a1', h.sessionId, {
        quotaOwner: OWNER_A,
        usageTotals: { inputTokens: 5 },
      }),
    ]);
    TestBed.tick();
    expect(h.planLimitsScopeUpdateMock.mock.calls.length).toBe(calls);

    h.agentsSig.update((list) => [
      ...list,
      run('a3', h.sessionId, { quotaOwner: OWNER_B }),
    ]);
    TestBed.tick();
    expect(h.planLimitsScopeUpdateMock).toHaveBeenLastCalledWith({
      sessionIds: [h.sessionId],
      ownerKeys: [OWNER_A.key, OWNER_B.key],
    });
  });

  it('builds limits from this session`s runs only (F58), and only once a snapshot exists', () => {
    const h = harness();
    h.agentsSig.set([
      run('a1', h.sessionId, { quotaOwner: OWNER_A }),
      run('a2', h.sessionId),
      run('b1', 'session-other', { quotaOwner: OWNER_A }),
    ]);
    expect(statsLimits(h)).toBeNull();

    h.planLimitsSnapshotSig.set({
      generatedAt: STARTED,
      owners: [ownerSnapshot(OWNER_A)],
      sessionOwners: {
        [h.sessionId]: { ownerKey: OWNER_A.key, modelScope: 'opus' },
      },
    });

    const limits = statsLimits(h);
    expect(limits?.lanesCount).toBe(2);
    const statuses = limits?.laneTiles
      .flatMap((tile) => tile.subgroups)
      .map((group) => group.ownerStatus)
      .sort();
    expect(statuses).toEqual(['not-recorded', 'same']);
    // The session's backend-resolved scope (`opus`) shows its window tile.
    expect(limits?.planTiles.some((tile) => tile.kind === 'window')).toBe(true);
    // A run carries no resolved scope, so model-scoped limits are not applied.
    const sameGroup = limits?.laneTiles
      .flatMap((tile) => tile.subgroups)
      .find((group) => group.ownerStatus === 'same');
    expect(sameGroup?.notes).toContainEqual({
      tone: 'info',
      text: 'Model unknown · model-specific limits are not applied',
    });
  });

  it('passes a failed refresh to the strip while data is held, and clears it on the next good read', () => {
    const h = harness();
    h.planLimitsSnapshotSig.set({
      generatedAt: STARTED,
      owners: [ownerSnapshot(OWNER_A)],
      sessionOwners: {
        [h.sessionId]: { ownerKey: OWNER_A.key, modelScope: 'opus' },
      },
    });
    expect(statsLimits(h)?.refreshNotice).toBeUndefined();

    h.planLimitsLoadErrorSig.set(true);
    expect(statsLimits(h)?.refreshNotice).toMatch(
      /^Refresh failed — showing last observed data/,
    );

    h.planLimitsLoadErrorSig.set(false);
    expect(statsLimits(h)?.refreshNotice).toBeUndefined();
  });

  it('shows a lane in no session`s tiles until its parent resolves, then only in that session`s', () => {
    // One surface viewed under two sessions (TestBed mounts one ChatView per
    // test); the store-level spec covers both sessions side by side.
    const OTHER = 'session-other';
    const h = harness();
    h.planLimitsSnapshotSig.set({
      generatedAt: STARTED,
      owners: [ownerSnapshot(OWNER_A)],
      sessionOwners: {
        [h.sessionId]: { ownerKey: OWNER_A.key, modelScope: null },
        [OTHER]: { ownerKey: OWNER_A.key, modelScope: null },
      },
    });
    const lanes = () => statsLimits(h)?.lanesCount;

    // Unresolved parent: the lane is in neither session's tiles, even though
    // the monitor's tolerant accessor would list it in both.
    const lane = run('lane', h.sessionId, { quotaOwner: OWNER_A });
    delete (lane as { parentSessionId?: string }).parentSessionId;
    h.agentsSig.set([lane]);
    expect(lanes()).toBe(0);
    h.sessionIdSig.set(OTHER);
    expect(lanes()).toBe(0);

    // Resolved to OTHER: only OTHER's tiles count it.
    h.agentsSig.set([run('lane', OTHER, { quotaOwner: OWNER_A })]);
    expect(lanes()).toBe(1);
    h.sessionIdSig.set(h.sessionId);
    expect(lanes()).toBe(0);
  });

  it('formats times in the host zone and app locale, never a fixed UTC', () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    jest
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), timeZone: 'Europe/Berlin' };
      });
    const h = harness();
    // The time options live inside the stats source and reach the view only
    // through the formatted reset line, so give the window a reset instant.
    const owner = ownerSnapshot(OWNER_A);
    const now = Date.UTC(2026, 9, 5, 12, 0, 0); // the harness's `now()`
    const resetsAt = now + 3 * 60 * 60 * 1000;
    h.planLimitsSnapshotSig.set({
      generatedAt: STARTED,
      owners: [{ ...owner, windows: [{ ...owner.windows[0], resetsAt }] }],
      sessionOwners: {
        [h.sessionId]: { ownerKey: OWNER_A.key, modelScope: 'opus' },
      },
    });

    const resetLine = statsLimits(h)?.planTiles.find(
      (tile) => tile.kind === 'window',
    )?.resetLine;
    const zoneNameLocale = TestBed.inject(LOCALE_ID);
    expect(resetLine).toContain(
      formatLocalAbsolute(resetsAt, now, {
        timeZone: 'Europe/Berlin',
        zoneNameLocale,
      }),
    );
    expect(resetLine).not.toContain(
      formatLocalAbsolute(resetsAt, now, { timeZone: 'UTC', zoneNameLocale }),
    );
  });

  describe('toStatsLimitLaneRun', () => {
    it('marks a run restored only by the restore flag, not by its status', () => {
      expect(
        toStatsLimitLaneRun(
          run('r', 's', { restored: true, status: 'running' }),
        ).restored,
      ).toBe(true);
      expect(
        toStatsLimitLaneRun(run('l', 's', { status: 'completed' })).restored,
      ).toBe(false);
    });

    it.each([
      ['null', null],
      ['absent', undefined],
    ])('passes %s usageTotals through as unknown, never 0', (_label, usage) => {
      const lane = toStatsLimitLaneRun(
        run('u', 's', usage === null ? { usageTotals: null } : {}),
      );
      expect(lane.usageTotals ?? null).toBeNull();
    });

    it('uses the card display name, persisted model scope, and keeps an absent owner absent', () => {
      const named = toStatsLimitLaneRun(
        run('n', 's', {
          displayName: 'Codex',
          model: 'gpt-5-codex',
          modelScope: 'gpt-5-codex',
        }),
      );
      expect(named.cliLabel).toBe('Codex');
      expect(named.model).toBe('gpt-5-codex');
      expect(named.modelScope).toBe('gpt-5-codex');
      expect(named.quotaOwner).toBeUndefined();

      const bare = toStatsLimitLaneRun(run('b', 's'));
      expect(bare.cliLabel).toBe('Codex');
      expect(bare.model).toBeNull();
    });

    it('labels a restored Ptah CLI run without a display name by product name, never the raw id', () => {
      const restored = toStatsLimitLaneRun(
        run('r', 's', { cli: 'ptah-cli', restored: true }),
      );
      expect(restored.cliLabel).toBe('Ptah CLI');
    });
  });
});

// -----------------------------------------------------------------------------
// TASK_2026_176 — panel resize coalescing + blur/Escape teardown
//
// The pointer-move listener used to run inside the Angular zone and called
// getBoundingClientRect() once per native pointer event, costing a change-
// detection pass plus a forced synchronous layout each time. It now runs
// outside the zone, records only the latest pointer event, and arms a single
// requestAnimationFrame. The actual width write (and the template-bound
// signal) only happens inside ngZone.run in the frame callback, so live visual
// feedback is preserved while the per-event overhead is removed.
// -----------------------------------------------------------------------------
describe('ChatViewComponent — panel resize coalescing and teardown (TASK_2026_176)', () => {
  let h: ReturnType<typeof makeHarness>;
  let host: HTMLElement;
  let handle: HTMLElement;
  let setPointerCapture: jest.Mock;
  let hasPointerCapture: jest.Mock;
  let releasePointerCapture: jest.Mock;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrameId: number;
  let rafSpy: jest.SpyInstance;
  let cafSpy: jest.SpyInstance;

  function tickFrame(): void {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb(performance.now());
  }

  function pointerEvent(
    type: string,
    init: {
      clientX?: number;
      pointerId?: number;
      button?: number;
      bubbles?: boolean;
      cancelable?: boolean;
    } = {},
  ): Event {
    const event = new MouseEvent(type, {
      bubbles: init.bubbles ?? true,
      cancelable: init.cancelable ?? true,
      clientX: init.clientX ?? 0,
      button: init.button ?? 0,
    });
    Object.defineProperty(event, 'pointerId', {
      value: init.pointerId ?? 0,
      configurable: true,
    });
    return event;
  }

  function startDrag(clientX: number): void {
    rafSpy.mockClear();
    frames.clear();
    const event = pointerEvent('pointerdown', {
      button: 0,
      clientX,
      pointerId: 1,
    });
    Object.defineProperty(event, 'currentTarget', {
      value: handle,
      configurable: true,
    });
    h.component.onResizeStart(event as unknown as PointerEvent);
  }

  function moveTo(clientX: number): void {
    handle.dispatchEvent(
      pointerEvent('pointermove', { clientX, pointerId: 1 }),
    );
  }

  function endDrag(): void {
    handle.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
  }

  beforeEach(() => {
    frames = new Map();
    nextFrameId = 1;
    rafSpy = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        const id = nextFrameId++;
        frames.set(id, cb);
        return id;
      });
    cafSpy = jest
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id: number) => {
        frames.delete(id);
      });

    h = makeHarness({ realPanelResize: true });
    host = h.fixture.nativeElement as HTMLElement;
    Object.defineProperty(host, 'clientWidth', {
      value: 1000,
      configurable: true,
    });
    host.getBoundingClientRect = () => ({ right: 1000 }) as DOMRect;

    handle = document.createElement('div');
    host.appendChild(handle);
    setPointerCapture = jest.fn();
    hasPointerCapture = jest.fn().mockReturnValue(true);
    releasePointerCapture = jest.fn();
    Object.defineProperties(handle, {
      setPointerCapture: { value: setPointerCapture, configurable: true },
      hasPointerCapture: { value: hasPointerCapture, configurable: true },
      releasePointerCapture: {
        value: releasePointerCapture,
        configurable: true,
      },
    });
  });

  afterEach(() => {
    h.fixture.destroy();
    rafSpy.mockRestore();
    cafSpy.mockRestore();
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('coalesces pointermove to one setCustomWidth per frame and applies only the latest width', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);
    const spy = jest.spyOn(service, 'setCustomWidth');

    startDrag(600);
    moveTo(700); // width 300 → min 300
    moveTo(600); // width 400 → 400
    moveTo(500); // width 500 → 500

    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();

    tickFrame();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(service.customWidth()).toBe(500);

    moveTo(650); // width 350 → 350
    moveTo(550); // width 450 → 450
    expect(rafSpy).toHaveBeenCalledTimes(2);

    tickFrame();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(service.customWidth()).toBe(450);

    endDrag();
    spy.mockRestore();
  });

  it('cancels the pending frame on pointerup and still applies the release width', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);
    const spy = jest.spyOn(service, 'setCustomWidth');

    startDrag(600);
    moveTo(700); // width 300 → min 300
    expect(frames.size).toBe(1);

    endDrag();
    expect(cafSpy).toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(service.customWidth()).toBe(300);

    moveTo(400);
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockRestore();
  });

  it('preserves the 300px/750px panel clamp', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);

    startDrag(600);
    moveTo(0); // width 1000 → max 750
    tickFrame();
    expect(service.customWidth()).toBe(750);

    moveTo(950); // width 50 → min 300
    tickFrame();
    expect(service.customWidth()).toBe(300);

    endDrag();
  });

  it('restores the original width and ends the drag on window blur', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);

    startDrag(600);
    moveTo(500); // would become 500

    window.dispatchEvent(new Event('blur'));

    expect(cafSpy).toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(service.customWidth()).toBe(400);
    expect(service.dragging()).toBe(false);
    expect(releasePointerCapture).toHaveBeenCalled();
  });

  it('restores the original width and ends the drag on Escape', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);

    startDrag(600);
    moveTo(500);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

    expect(frames.size).toBe(0);
    expect(service.customWidth()).toBe(400);
    expect(service.dragging()).toBe(false);
  });

  it('cancels a pending frame on destroy so no update lands after teardown', () => {
    const service = h.component.panelResizeService;
    service.setCustomWidth(400, 1000);
    const spy = jest.spyOn(service, 'setCustomWidth');

    startDrag(600);
    moveTo(500);
    expect(frames.size).toBe(1);

    h.fixture.destroy();

    expect(cafSpy).toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(spy).not.toHaveBeenCalled();

    spy.mockRestore();
  });
});

describe('agent panel narrow overlay mode', () => {
  let h: ReturnType<typeof makeHarness>;
  let resizeCallbacks: ResizeObserverCallback[];
  let observeMock: jest.Mock;
  let disconnectMock: jest.Mock;
  let originalResizeObserver: typeof ResizeObserver | undefined;

  beforeEach(() => {
    resizeCallbacks = [];
    observeMock = jest.fn();
    disconnectMock = jest.fn();
    originalResizeObserver = global.ResizeObserver;

    global.ResizeObserver = jest
      .fn()
      .mockImplementation((cb: ResizeObserverCallback) => {
        resizeCallbacks.push(cb);
        return {
          observe: observeMock,
          unobserve: jest.fn(),
          disconnect: disconnectMock,
        };
      }) as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    if (originalResizeObserver) {
      global.ResizeObserver = originalResizeObserver;
    } else {
      delete (global as Record<string, unknown>)['ResizeObserver'];
    }
    h?.fixture.destroy();
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  function emitHostWidth(width: number): void {
    const entry = {
      contentRect: { width },
      target: h.fixture.nativeElement,
    } as unknown as ResizeObserverEntry;

    resizeCallbacks[0]([entry], {} as ResizeObserver);
    h.fixture.detectChanges();
  }

  function panel(): HTMLElement {
    return h.fixture.nativeElement.querySelector('ptah-agent-monitor-panel');
  }

  function sidebarTab(): HTMLElement | null {
    return h.fixture.nativeElement.querySelector('ptah-sidebar-tab');
  }

  function resizeHandle(): HTMLElement | null {
    return h.fixture.nativeElement.querySelector('[role="separator"]');
  }

  function openPanelFromSidebar(): void {
    const button = h.fixture.nativeElement.querySelector(
      'ptah-sidebar-tab button',
    ) as HTMLButtonElement;
    button.click();
    h.fixture.detectChanges();
  }

  it('renders overlay chrome below 600px and wide controls at 600px in both directions', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.fixture.detectChanges();
    expect(AGENT_PANEL_OVERLAY_BREAKPOINT).toBe(600);
    expect(observeMock).toHaveBeenCalledWith(h.fixture.nativeElement);

    emitHostWidth(599);
    openPanelFromSidebar();

    expect(panel().classList.contains('absolute')).toBe(true);
    expect(panel().classList.contains('inset-0')).toBe(true);
    expect(panel().classList.contains('w-full')).toBe(true);
    expect(panel().classList.contains('h-full')).toBe(true);
    expect(panel().classList.contains('z-20')).toBe(true);
    expect(panel().classList.contains('bg-base-200')).toBe(true);
    expect(sidebarTab()).toBeNull();
    expect(resizeHandle()).toBeNull();

    emitHostWidth(600);
    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();
    expect(resizeHandle()).not.toBeNull();

    emitHostWidth(599);
    expect(panel().classList.contains('absolute')).toBe(true);
    expect(sidebarTab()).toBeNull();
    expect(resizeHandle()).toBeNull();
  });

  it('renders an already-open panel as an overlay while its initial width is unknown', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.component.toggleAgentPanel();
    h.fixture.detectChanges();

    expect(resizeCallbacks.length).toBeGreaterThan(0);
    expect(panel().classList.contains('absolute')).toBe(true);
    expect(panel().classList.contains('w-full')).toBe(true);
    expect(sidebarTab()).toBeNull();
    expect(resizeHandle()).toBeNull();
  });

  it('closes the overlay on Escape, restores tab focus, and stays closed when an agent starts running', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.fixture.detectChanges();
    emitHostWidth(500);
    openPanelFromSidebar();
    expect(panel().classList.contains('absolute')).toBe(true);
    expect(
      h.fixture.nativeElement.querySelector('button[aria-label="Close panel"]'),
    ).toBe(document.activeElement);

    // The binding is host-scoped, not document-scoped: a canvas holds many
    // chat tiles and Escape must close only the tile it was pressed in.
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    h.fixture.detectChanges();

    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();
    expect(resizeHandle()).toBeNull();
    expect(
      h.fixture.nativeElement.querySelector('ptah-sidebar-tab button'),
    ).toBe(document.activeElement);

    h.agentsSig.set([
      {
        agentId: 'running-agent',
        cli: 'ptah-cli',
        task: 'test task',
        status: 'running',
        startedAt: Date.now(),
        stdout: '',
        stderr: '',
        expanded: false,
        segments: [],
        streamEvents: [],
        streamRevision: 0,
        permissionQueue: [],
      } as MonitoredAgent,
    ]);
    h.fixture.detectChanges();

    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();
  });

  it('keeps the overlay closed after its close button is used and an agent starts running', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.fixture.detectChanges();
    emitHostWidth(500);
    openPanelFromSidebar();

    const closeButton = h.fixture.nativeElement.querySelector(
      'button[aria-label="Close panel"]',
    ) as HTMLButtonElement;
    closeButton.click();
    h.fixture.detectChanges();

    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();

    h.agentsSig.set([
      {
        agentId: 'running-agent',
        cli: 'ptah-cli',
        task: 'test task',
        status: 'running',
        startedAt: Date.now(),
        stdout: '',
        stderr: '',
        expanded: false,
        segments: [],
        streamEvents: [],
        streamRevision: 0,
        permissionQueue: [],
      } as MonitoredAgent,
    ]);
    h.fixture.detectChanges();

    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();
  });

  it('leaves the overlay open when an inner component already claimed Escape (defaultPrevented)', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.fixture.detectChanges();
    emitHostWidth(500);
    openPanelFromSidebar();
    expect(panel().classList.contains('absolute')).toBe(true);
    const closeSpy = jest.spyOn(h.component, 'closeAgentPanel');

    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();
    document.activeElement?.dispatchEvent(event);
    h.fixture.detectChanges();

    expect(event.defaultPrevented).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(panel().classList.contains('absolute')).toBe(true);
  });

  it('does not close the panel on Escape when in wide mode', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    h.fixture.detectChanges();
    emitHostWidth(800);
    openPanelFromSidebar();
    expect(resizeHandle()).not.toBeNull();

    h.fixture.nativeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    h.fixture.detectChanges();

    expect(panel().classList.contains('absolute')).toBe(false);
    expect(sidebarTab()).not.toBeNull();
    expect(resizeHandle()).not.toBeNull();
  });

  it('disconnects ResizeObserver on fixture destroy', () => {
    h = makeHarness({ sessionId: '', renderOverlayTemplate: true });
    expect(disconnectMock).not.toHaveBeenCalled();

    h.fixture.destroy();
    expect(disconnectMock).toHaveBeenCalled();
  });
});

describe('ChatViewComponent — bot tab', () => {
  const bot = {
    botId: 'bot-1',
    botName: 'Reviewer',
    workspaceRoot: '/ws',
    conversationId: 'conversation-1',
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('shows the bot band and hides the agent panel only while a bot tab is shown', () => {
    const h = makeHarness({ sessionId: '', renderCompactTemplate: true });
    const agent = {
      agentId: 'agent-1',
      permissionQueue: [],
      status: 'running',
    };
    h.agentsSig.set([agent as unknown as MonitoredAgent]);
    const tab = signal<Record<string, unknown>>({ ...h.activeTabMock() });
    h.activeTabMock.mockImplementation(() => tab());
    const query = (selector: string) =>
      h.fixture.nativeElement.querySelector(selector);

    h.fixture.detectChanges();
    expect(query('ptah-sidebar-tab')).not.toBeNull();
    expect(query('ptah-agent-monitor-panel')).not.toBeNull();
    expect(query('ptah-bot-tab-banner')).toBeNull();
    expect(h.component.sessionAgents()).toHaveLength(1);

    tab.update((current) => ({ ...current, bot }));
    h.fixture.detectChanges();
    expect(query('ptah-sidebar-tab')).toBeNull();
    expect(query('ptah-agent-monitor-panel')).toBeNull();
    expect(query('ptah-bot-tab-banner').bot).toBe(bot);
    expect(query('ptah-bot-tab-banner').transcriptEmpty).toBe(true);
    expect(query('ptah-chat-input')).not.toBeNull();
    expect(h.component.sessionAgents()).toEqual([]);
  });

  it('offers branch and rewind on an ordinary tab but not on a bot tab', () => {
    const h = makeHarness({ renderCompactTemplate: true });
    const found = signal<{ tab: { bot?: typeof bot } }>({ tab: {} });
    h.findTabByIdAcrossWorkspacesMock.mockImplementation(() => found());
    h.fixture.detectChanges();
    const transcript = h.fixture.nativeElement.querySelector(
      'ptah-chat-transcript',
    );
    expect(transcript.historyActions).toBe(true);

    found.set({ tab: { bot } });
    h.fixture.detectChanges();
    expect(transcript.historyActions).toBe(false);
  });

  it('shows the provider-switch banner on an ordinary tab but not on a bot tab', () => {
    const h = makeHarness();
    const tab = signal<Record<string, unknown>>({ ...h.activeTabMock() });
    h.activeTabMock.mockImplementation(() => tab());
    const view = h.component as unknown as { showProviderSwitch(): boolean };
    expect(view.showProviderSwitch()).toBe(true);

    tab.update((current) => ({ ...current, bot }));
    expect(view.showProviderSwitch()).toBe(false);
  });

  describe('queued messages of a restored tab without a session', () => {
    const TAB = '44444444-4444-4444-8444-444444444444';
    const SESSION = '11111111-1111-4111-8111-111111111111';
    const RUN = '55555555-5555-4555-8555-555555555555';
    const PROMPT = 'check the invoice';

    function mount(isBot: boolean) {
      const h = makeHarness({ sessionContextTabId: TAB });
      const patch = (over: Record<string, unknown>) => {
        h.tabsSig.update(([tab]) => [{ ...tab, ...over }]);
      };
      h.tabsSig.update(([tab]) => [
        {
          ...tab,
          id: TAB,
          claudeSessionId: null,
          ...(isBot ? { bot } : {}),
        },
      ]);
      h.findTabByIdAcrossWorkspacesMock.mockImplementation((id: string) => {
        const tab = h.tabsSig().find((t) => t.id === id);
        return tab ? { tab, workspacePath: '/ws' } : null;
      });
      Object.assign(h.tabManagerStub, {
        setMessages: (_id: string, messages: unknown[]) => patch({ messages }),
      });
      const answer = h.rpcCallMock.getMockImplementation();
      h.rpcCallMock.mockImplementation((method: string) =>
        method === 'chat:queued-list'
          ? Promise.resolve(
              rpcOk({ items: [{ clientMessageId: RUN, content: PROMPT }] }),
            )
          : (answer?.(method) ?? Promise.resolve(rpcOk({}))),
      );
      const cards = async () => {
        h.fixture.detectChanges();
        await h.fixture.whenStable();
        h.fixture.detectChanges();
        const list: Element | null = h.fixture.nativeElement.querySelector(
          'ptah-queued-follow-ups',
        );
        return (list?.textContent ?? '').split(PROMPT).length - 1;
      };
      const listCalls = () =>
        (h.rpcCallMock.mock.calls as unknown[][])
          .filter(([method]) => method === 'chat:queued-list')
          .map(([, params]) => params);
      return { h, patch, cards, listCalls };
    }

    it('shows the queued card, keeps one after the session binds, and settles it', async () => {
      const { h, patch, cards, listCalls } = mount(true);
      expect(await cards()).toBe(1);
      expect(listCalls()).toEqual([{ sessionId: TAB, tabId: TAB }]);

      // A tab update that keeps the key does not ask again.
      patch({ title: 'Renamed' });
      expect(await cards()).toBe(1);
      expect(listCalls()).toHaveLength(1);

      patch({ claudeSessionId: SESSION });
      expect(await cards()).toBe(1);
      expect(listCalls()).toEqual([
        { sessionId: TAB, tabId: TAB },
        { sessionId: SESSION, tabId: TAB },
      ]);

      TestBed.inject(BotTabStateStore).set({
        id: bot.conversationId,
        activeRun: { id: RUN, state: 'running', prompt: PROMPT },
        queued: [],
      } as unknown as BotConversation);
      TestBed.tick();
      expect(await cards()).toBe(0);
      expect(h.tabsSig()[0].messages).toEqual([
        expect.objectContaining({ id: RUN, rawContent: PROMPT }),
      ]);
    });

    it('asks nothing for an ordinary tab without a session', async () => {
      const { cards, listCalls } = mount(false);
      expect(await cards()).toBe(0);
      expect(listCalls()).toEqual([]);
    });
  });
});

describe('ChatViewComponent — compact card gate (forced only)', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('renders the condensed card for a user-chosen compact view', () => {
    const { fixture } = makeHarness({
      activeTabViewMode: 'compact',
      renderCompactTemplate: true,
    });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('ptah-compact-session-card'),
    ).not.toBeNull();
    const region = fixture.nativeElement.querySelector('[inert].hidden');
    expect(region).not.toBeNull();
    expect(region.querySelector('ptah-chat-transcript')).not.toBeNull();
    expect(region.querySelector('ptah-chat-input')).not.toBeNull();
  });

  it('renders the composer by default and hides it for a read-only host', () => {
    const editable = makeHarness({ renderCompactTemplate: true });
    editable.fixture.detectChanges();
    expect(
      editable.fixture.nativeElement.querySelector('ptah-chat-input'),
    ).not.toBeNull();
    editable.fixture.destroy();
    TestBed.resetTestingModule();

    const watchOnly = makeHarness({
      renderCompactTemplate: true,
      readOnly: true,
    });
    watchOnly.fixture.detectChanges();
    expect(
      watchOnly.fixture.nativeElement.querySelector('ptah-chat-transcript'),
    ).not.toBeNull();
    expect(
      watchOnly.fixture.nativeElement.querySelector('ptah-chat-input'),
    ).toBeNull();
  });

  it('keeps transcript and composer instances through full, compact, full', () => {
    const h = makeHarness({ renderCompactTemplate: true });
    const tab = signal({ ...h.activeTabMock() });
    h.activeTabMock.mockImplementation(() => tab());
    h.fixture.detectChanges();
    const transcript = h.fixture.nativeElement.querySelector(
      'ptah-chat-transcript',
    );
    const composer = h.fixture.nativeElement.querySelector('ptah-chat-input');
    expect(transcript).not.toBeNull();
    expect(composer).not.toBeNull();

    tab.set({ ...tab(), viewMode: 'compact' });
    h.fixture.detectChanges();
    expect(h.fixture.nativeElement.querySelector('ptah-chat-transcript')).toBe(
      transcript,
    );
    expect(h.fixture.nativeElement.querySelector('ptah-chat-input')).toBe(
      composer,
    );
    expect(
      h.fixture.nativeElement.querySelector('[inert].hidden'),
    ).not.toBeNull();

    tab.set({ ...tab(), viewMode: 'full' });
    h.fixture.detectChanges();
    expect(h.fixture.nativeElement.querySelector('ptah-chat-transcript')).toBe(
      transcript,
    );
    expect(h.fixture.nativeElement.querySelector('ptah-chat-input')).toBe(
      composer,
    );
    expect(h.fixture.nativeElement.querySelector('[inert].hidden')).toBeNull();
  });

  it('expands a user compact tab once', () => {
    const h = makeHarness({ activeTabViewMode: 'compact' });
    h.component.expandToFullView();
    expect(h.tabManagerStub.toggleTabViewMode).toHaveBeenCalledTimes(1);
    expect(h.tabManagerStub.toggleTabViewMode).toHaveBeenCalledWith('tab-abc');
  });

  it('does not toggle a full tab when its card is forced', () => {
    const h = makeHarness({ activeTabViewMode: 'full', forcedCard: true });
    h.component.expandToFullView();
    expect(h.tabManagerStub.toggleTabViewMode).not.toHaveBeenCalled();
  });

  it('hides the display dock for a user-chosen compact mode', () => {
    const { fixture } = makeHarness({
      activeTabViewMode: 'compact',
      renderCompactTemplate: true,
      isElectron: true,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('ptah-sidebar-tab')).toBeNull();
  });

  describe('display in the page of a remote client', () => {
    function openDisplay(options: {
      isRemoteClient: boolean;
      hostDock?: DisplayDockState;
      activeTabViewMode?: 'full' | 'compact';
      realDisplayWindowSync?: boolean;
      sessionContextTabId?: string;
    }) {
      const h = makeHarness({
        activeTabViewMode: options.activeTabViewMode ?? 'full',
        renderCompactTemplate: true,
        isElectron: true,
        isRemoteClient: options.isRemoteClient,
        hostDock: options.hostDock,
        realDisplayWindowSync: options.realDisplayWindowSync,
        sessionContextTabId: options.sessionContextTabId,
      });
      h.fixture.detectChanges();
      const dock = h.fixture.debugElement.injector.get(DisplayDockState);
      dock.openSurface('tab-abc', 'id:chart');
      h.fixture.detectChanges();
      const sheet = (): Element | null =>
        h.fixture.nativeElement.querySelector('ptah-remote-display-sheet');
      return { h, dock, sheet };
    }

    // The product shows chat views as embeds, which have a session context.
    describe.each([
      ['main view', undefined],
      ['session embed', 'tab-abc'],
    ])('with the real window sync, in a %s', (_name, sessionContextTabId) => {
      function openWithSync(isRemoteClient: boolean) {
        const opened = openDisplay({
          isRemoteClient,
          realDisplayWindowSync: true,
          sessionContextTabId,
        });
        TestBed.tick();
        const windowCalls = () =>
          opened.h.rpcCallMock.mock.calls
            .map(([method]) => method)
            .filter((method) => method.startsWith('displayWindow:'));
        return { ...opened, windowCalls };
      }

      it('shows the sheet while the dock is open, without a displayWindow RPC', () => {
        const { h, dock, sheet, windowCalls } = openWithSync(true);
        expect(sheet()).not.toBeNull();

        dock.close('tab-abc');
        h.fixture.detectChanges();
        TestBed.tick();
        expect(sheet()).toBeNull();
        expect(
          h.fixture.nativeElement.querySelector('.cs-shell > [inert]'),
        ).toBeNull();
        expect(windowCalls()).toEqual([]);
      });

      it('opens the Display window on the desktop instead', () => {
        const { sheet, windowCalls } = openWithSync(false);
        expect(sheet()).toBeNull();
        expect(windowCalls()).toContain('displayWindow:open');
      });
    });

    it('shows no sheet on the desktop, which has the Display window', () => {
      expect(openDisplay({ isRemoteClient: false }).sheet()).toBeNull();
    });

    it('shows no sheet on the desktop after a pin either', () => {
      const { dock, sheet } = openDisplay({ isRemoteClient: false });
      dock.setPinned('tab-abc', true);
      expect(sheet()).toBeNull();
    });

    it('shows no sheet when the host supplies the dock (Command Center)', () => {
      const hostDock = new DisplayDockState();
      const { dock, sheet } = openDisplay({ isRemoteClient: true, hostDock });
      expect(dock).toBe(hostDock);
      expect(dock.tab('tab-abc').open).toBe(true);
      expect(sheet()).toBeNull();
      dock.setPinned('tab-abc', true);
      expect(sheet()).toBeNull();
    });

    it.each([
      ['a paired browser', true, { kind: 'surface', surfaceKey: 'id:chart' }],
      [
        'the desktop',
        false,
        { kind: 'artifact', artifactId: 'abcdefghijklmnop' },
      ],
    ])(
      'when the agent publishes a report to a host dock (Command Center), on %s',
      (_name, isRemoteClient, selection) => {
        const hostDock = new DisplayDockState();
        const { h, dock } = openDisplay({
          isRemoteClient,
          hostDock,
          sessionContextTabId: 'tab-abc',
        });
        expect(dock).toBe(hostDock);
        TestBed.inject(ArtifactStore).requestAutoOpen({
          id: 'abcdefghijklmnop',
          title: 'Report',
          revision: 1,
          sessionId: 'tab-abc',
          viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
          createdAt: '2026-10-20T12:00:00.000Z',
        });
        h.fixture.detectChanges();
        expect(dock.tab('tab-abc').selection).toEqual(selection);
      },
    );

    describe('without a user action', () => {
      function view(hostWidth: number) {
        const h = makeHarness({
          activeTabViewMode: 'full',
          renderCompactTemplate: true,
          isElectron: true,
          isRemoteClient: true,
        });
        const resize = (width: number): void =>
          (
            h.component as unknown as { _hostWidth: WritableSignal<number> }
          )._hostWidth.set(width);
        resize(hostWidth);
        h.fixture.detectChanges();
        const dock = h.fixture.debugElement.injector.get(DisplayDockState);
        const query = (selector: string): Element | null => {
          h.fixture.detectChanges();
          return h.fixture.nativeElement.querySelector(selector);
        };
        return {
          dock,
          resize,
          sheet: () => query('ptah-remote-display-sheet'),
          inertChat: () => query('.cs-shell > [inert]'),
        };
      }

      it('shows no sheet for the Agents tab of the dock', () => {
        const { dock, sheet } = view(1200);
        dock.requestAgentsOpen('tab-abc');
        expect(dock.tab('tab-abc').open).toBe(true);
        expect(sheet()).toBeNull();
      });

      it.each([
        [
          'surface',
          (dock: DisplayDockState) =>
            dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart'),
        ],
        [
          'artifact',
          (dock: DisplayDockState) =>
            dock.requestArtifactAutoOpen('tab-abc', 'report'),
        ],
      ])(
        'never covers a narrow chat with an auto-opened %s until the user opens it',
        (_kind, autoOpen) => {
          const { dock, sheet, inertChat } = view(390);
          autoOpen(dock);
          expect(dock.tab('tab-abc').open).toBe(true);
          expect(sheet()).toBeNull();
          expect(inertChat()).toBeNull();

          dock.openSurface('tab-abc', 'id:chart');
          expect(sheet()).not.toBeNull();
          expect(inertChat()).not.toBeNull();

          // A later update must not close the sheet the user is reading.
          autoOpen(dock);
          expect(sheet()).not.toBeNull();

          dock.close('tab-abc');
          dock.requestAutoOpen('tab-abc', 'turn-2', 'id:chart');
          expect(sheet()).toBeNull();
        },
      );

      it('shows an auto-opened display beside a wide chat', () => {
        const { dock, sheet, inertChat } = view(1200);
        dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart');
        expect(sheet()).not.toBeNull();
        expect(inertChat()).toBeNull();
      });

      it('hides an agent-opened column when the chat becomes narrow', () => {
        const { dock, resize, sheet, inertChat } = view(1200);
        dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart');
        expect(sheet()).not.toBeNull();
        resize(390);
        expect(sheet()).toBeNull();
        expect(inertChat()).toBeNull();
        expect(dock.tab('tab-abc').open).toBe(true);
      });

      it('keeps a pinned agent-opened column as a cover when the chat becomes narrow', () => {
        const { dock, resize, sheet } = view(1200);
        dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart');
        dock.setPinned('tab-abc', true);
        expect(sheet()).not.toBeNull();
        resize(390);
        expect(sheet()).not.toBeNull();
        resize(1200);
        resize(390);
        expect(sheet()).not.toBeNull();
      });

      it('keeps a user-opened column as a cover when the chat becomes narrow', () => {
        const { dock, resize, sheet, inertChat } = view(1200);
        dock.openSurface('tab-abc', 'id:chart');
        expect(sheet()).not.toBeNull();
        expect(inertChat()).toBeNull();
        resize(390);
        expect(sheet()).not.toBeNull();
        expect(inertChat()).not.toBeNull();
      });
    });

    describe('across tabs, new reports and Escape', () => {
      function view(options: { hostWidth: number; isRemoteClient?: boolean }) {
        const h = makeHarness({
          activeTabViewMode: 'full',
          renderCompactTemplate: true,
          renderRemoteSheet: true,
          isElectron: true,
          isRemoteClient: options.isRemoteClient ?? true,
        });
        h.tabsSig.update((tabs) => [...tabs, { ...tabs[0], id: 'tab-b' }]);
        h.findTabByIdAcrossWorkspacesMock.mockImplementation((id: string) => {
          const tab = h.tabsSig().find((candidate) => candidate.id === id);
          return tab ? { tab } : null;
        });
        (
          h.component as unknown as { _hostWidth: WritableSignal<number> }
        )._hostWidth.set(options.hostWidth);
        h.fixture.detectChanges();
        const root: HTMLElement = h.fixture.nativeElement;
        return {
          h,
          dock: h.fixture.debugElement.injector.get(DisplayDockState),
          show: (tabId: string) => {
            h.activeTabIdSig.set(tabId);
            h.fixture.detectChanges();
          },
          resize: (width: number) => {
            (
              h.component as unknown as { _hostWidth: WritableSignal<number> }
            )._hostWidth.set(width);
            h.fixture.detectChanges();
          },
          sheet: () => root.querySelector('ptah-remote-display-sheet'),
          inertChat: () => root.querySelector('.cs-shell > [inert]'),
          focusComposer: (): HTMLElement => {
            const composer = root.querySelector<HTMLElement>('ptah-chat-input');
            if (composer === null) throw new Error('no composer');
            composer.tabIndex = -1;
            composer.focus();
            expect(document.activeElement).toBe(composer);
            return composer;
          },
          pressEscape: () => {
            const escape = new KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
            });
            root.dispatchEvent(escape);
            h.fixture.detectChanges();
            return escape;
          },
        };
      }

      it('leaves the focus in the composer when the user returns to a wide tab with a display', () => {
        const { h, dock, show, sheet, focusComposer } = view({
          hostWidth: 1200,
        });
        dock.openSurface('tab-abc', 'id:chart');
        h.fixture.detectChanges();
        expect(sheet()).not.toBeNull();

        show('tab-b');
        expect(sheet()).toBeNull();
        const composer = focusComposer();
        show('tab-abc');
        expect(sheet()).not.toBeNull();
        expect(document.activeElement).toBe(composer);
      });

      it('uncovers the chat on a switch to a tab without a display, and covers it on return', () => {
        const { h, dock, show, sheet, inertChat } = view({ hostWidth: 390 });
        dock.openSurface('tab-abc', 'id:chart');
        h.fixture.detectChanges();
        expect(inertChat()).not.toBeNull();

        show('tab-b');
        expect(sheet()).toBeNull();
        expect(inertChat()).toBeNull();
        expect(dock.tab('tab-abc').open).toBe(true);

        show('tab-abc');
        expect(sheet()).not.toBeNull();
        expect(inertChat()).not.toBeNull();
      });

      it('releases the sheet and the chat when the tab closes', () => {
        const { h, dock, show, sheet, inertChat } = view({ hostWidth: 390 });
        dock.openSurface('tab-abc', 'id:chart');
        h.fixture.detectChanges();
        expect(sheet()).not.toBeNull();

        h.tabsSig.update((tabs) => tabs.filter((tab) => tab.id === 'tab-b'));
        show('tab-b');
        expect(sheet()).toBeNull();
        expect(inertChat()).toBeNull();
        expect(dock.tab('tab-abc').open).toBe(false);
        expect(dock.tab('tab-abc').userOpened).toBe(false);
      });

      it.each([
        [
          'keeps the display on a paired browser',
          true,
          { kind: 'surface', surfaceKey: 'id:chart' },
        ],
        [
          'selects the report on the desktop',
          false,
          { kind: 'artifact', artifactId: 'abcdefghijklmnop' },
        ],
      ])(
        'when the agent publishes a report: %s',
        (_name, isRemoteClient, selection) => {
          const { h, dock } = view({ hostWidth: 1200, isRemoteClient });
          dock.openSurface('tab-abc', 'id:chart');
          TestBed.inject(ArtifactStore).requestAutoOpen({
            id: 'abcdefghijklmnop',
            title: 'Report',
            revision: 1,
            sessionId: 'tab-abc',
            viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
            createdAt: '2026-10-20T12:00:00.000Z',
          });
          h.fixture.detectChanges();
          expect(dock.tab('tab-abc').selection).toEqual(selection);
        },
      );

      describe('with a request that waits in the covered chat', () => {
        const question = (
          id: string,
          sessionId: string,
        ): AskUserQuestionRequest => ({
          id,
          sessionId,
          toolName: 'AskUserQuestion',
          questions: [
            {
              question: 'Proceed?',
              header: 'Choice',
              options: [],
              multiSelect: false,
            },
          ],
          timestamp: 0,
          timeoutAt: 0,
        });

        function covered(hostWidth = 390) {
          const opened = view({ hostWidth });
          const { h, dock } = opened;
          const row = (): string => {
            h.fixture.detectChanges();
            return (
              opened
                .sheet()
                ?.querySelector(
                  '[data-testid="remote-display-needs-you"] [role="status"]',
                )
                ?.textContent?.trim() ?? 'no row'
            );
          };
          const openDisplay = (): void => {
            dock.openSurface('tab-abc', 'id:chart');
            h.fixture.detectChanges();
          };
          return { ...opened, row, openDisplay };
        }

        it('shows a pending question, and "Go to chat" uncovers its card', () => {
          const { h, sheet, inertChat, row, openDisplay } = covered();
          h.questionRequestsSig.set([question('q-1', h.sessionId)]);
          openDisplay();
          expect(row()).toBe('Ptah needs you: a question is waiting.');

          sheet()
            ?.querySelector<HTMLElement>(
              '[data-testid="remote-display-go-to-chat"]',
            )
            ?.click();
          h.fixture.detectChanges();
          expect(sheet()).toBeNull();
          expect(inertChat()).toBeNull();
          expect(
            h.fixture.nativeElement.querySelector(
              'ptah-question-card[data-request-id="q-1"]',
            ),
          ).not.toBeNull();
        });

        it('shows the row when a pinned display covers the chat after a rotation', () => {
          const { h, dock, resize, sheet, row } = covered(1200);
          dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart');
          h.questionRequestsSig.set([question('q-1', h.sessionId)]);
          dock.setPinned('tab-abc', true);
          expect(row()).toBe('');

          resize(390);
          expect(sheet()).not.toBeNull();
          expect(row()).toBe('Ptah needs you: a question is waiting.');
        });

        it('shows a request that arrives while the sheet is open, only for this tab', () => {
          const { h, row, openDisplay } = covered();
          openDisplay();
          expect(row()).toBe('');

          h.questionRequestsSig.set([question('q-2', 'other-session')]);
          expect(row()).toBe('');
          h.questionRequestsSig.set([question('q-3', h.sessionId)]);
          expect(row()).toBe('Ptah needs you: a question is waiting.');
        });

        it('shows no row beside a wide chat, where the card is visible', () => {
          const { h, sheet, inertChat, row, openDisplay } = covered(1200);
          h.questionRequestsSig.set([question('q-1', h.sessionId)]);
          openDisplay();
          expect(row()).toBe('');
          expect(
            sheet()?.querySelector('[data-testid="remote-display-go-to-chat"]'),
          ).toBeNull();
          expect(inertChat()).toBeNull();
        });

        it('shows a permission request with an inline tool card', () => {
          const { h, row, openDisplay } = covered();
          openDisplay();
          const targets = new Map([
            ['p-other', ['tab-b']],
            ['p-inline', ['tab-abc']],
          ]);
          h.permissionTargetTabsForMock.mockImplementation(
            (id: string) => targets.get(id) ?? [],
          );
          const permission = (id: string): PermissionRequest => ({
            id,
            toolName: 'Bash',
            toolUseId: `tool-${id}`,
            toolInput: {},
            timestamp: 0,
            description: 'Run a command?',
            timeoutAt: 0,
          });
          h.permissionRequestsSig.set([permission('p-other')]);
          expect(row()).toBe('');
          h.permissionRequestsSig.set([
            permission('p-other'),
            permission('p-inline'),
          ]);
          // Not in the fallback list: its card is in the transcript.
          expect(h.component.resolvedUnmatchedPermissions()).toEqual([]);
          expect(row()).toBe(
            'Ptah needs you: a permission request is waiting.',
          );
        });
      });

      it('leaves Escape alone while a narrow chat hides the open display', () => {
        const { h, dock, sheet, pressEscape } = view({ hostWidth: 390 });
        dock.requestAutoOpen('tab-abc', 'turn-1', 'id:chart');
        h.fixture.detectChanges();
        expect(sheet()).toBeNull();

        expect(pressEscape().defaultPrevented).toBe(false);
        expect(dock.tab('tab-abc').open).toBe(true);

        // With the sheet shown, Escape still closes it.
        dock.openSurface('tab-abc', 'id:chart');
        h.fixture.detectChanges();
        expect(pressEscape().defaultPrevented).toBe(true);
        expect(dock.tab('tab-abc').open).toBe(false);
      });
    });

    describe('Escape in a bot tab', () => {
      const bot = {
        botId: 'bot-1',
        botName: 'Reviewer',
        workspaceRoot: '/ws',
        conversationId: 'conversation-1',
      };
      function botView() {
        const h = makeHarness({
          activeTabViewMode: 'full',
          renderCompactTemplate: true,
          renderRemoteSheet: true,
          isElectron: true,
          isRemoteClient: true,
        });
        h.tabsSig.update((tabs) =>
          tabs.map((tab, index) => (index === 0 ? { ...tab, bot } : tab)),
        );
        h.findTabByIdAcrossWorkspacesMock.mockImplementation((id: string) => {
          const tab = h.tabsSig().find((candidate) => candidate.id === id);
          return tab ? { tab } : null;
        });
        (
          h.component as unknown as { _hostWidth: WritableSignal<number> }
        )._hostWidth.set(390);
        h.fixture.detectChanges();
        const root: HTMLElement = h.fixture.nativeElement;
        return {
          h,
          dock: h.fixture.debugElement.injector.get(DisplayDockState),
          pressEscape: () => {
            const escape = new KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
            });
            root.dispatchEvent(escape);
            h.fixture.detectChanges();
            return escape;
          },
        };
      }

      it('closes the display sheet of a paired browser', () => {
        const { h, dock, pressEscape } = botView();
        dock.openSurface('tab-abc', 'id:chart');
        h.fixture.detectChanges();

        expect(pressEscape().defaultPrevented).toBe(true);
        expect(dock.tab('tab-abc').open).toBe(false);
      });

      it('leaves Escape alone when no sheet is shown', () => {
        const { dock, pressEscape } = botView();

        expect(pressEscape().defaultPrevented).toBe(false);
        expect(dock.tab('tab-abc').open).toBe(false);
      });
    });

    it('shows no sheet over the compact card', () => {
      expect(
        openDisplay({
          isRemoteClient: true,
          activeTabViewMode: 'compact',
        }).sheet(),
      ).toBeNull();
    });
  });

  it('hides the display dock when card mode is forced', () => {
    const forced = makeHarness({
      activeTabViewMode: 'compact',
      renderCompactTemplate: true,
      isElectron: true,
      forcedCard: true,
    });
    forced.fixture.detectChanges();
    expect(
      forced.fixture.nativeElement.querySelector('ptah-sidebar-tab'),
    ).toBeNull();
  });

  it('forces a compact card in full mode and restores the full view when cleared', () => {
    const { fixture, forcedCardSig } = makeHarness({
      activeTabViewMode: 'full',
      forcedCard: true,
      renderCompactTemplate: true,
    });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('ptah-compact-session-card'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-chat-transcript'),
    ).toBeNull();
    expect(fixture.nativeElement.querySelector('ptah-sidebar-tab')).toBeNull();

    forcedCardSig!.set(false);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-compact-session-card'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-chat-input'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-chat-transcript'),
    ).not.toBeNull();
  });

  it('renders the full view (not the compact card) for "full"', () => {
    const { fixture } = makeHarness({
      activeTabViewMode: 'full',
      renderCompactTemplate: true,
    });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('ptah-compact-session-card'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-chat-input'),
    ).not.toBeNull();
  });
});

// The banner state is covered in session-budget-actions.service.spec.ts and
// the banner itself in session-budget-banner.component.spec.ts; these cases
// pin only the view's wiring to its own tab and session.
describe('ChatViewComponent — session budget banner wiring', () => {
  const SESSION = '11111111-1111-4111-8111-111111111111';
  const BUDGET: SessionBudgetState = {
    sessionId: SESSION,
    stage: 'handoff',
    unit: 'tokens',
    measure: 'tokens',
    used: 41_200_000,
    limit: 50_000_000,
    percent: 82.4,
    lowerBound: false,
    revision: 9,
    compactions: 0,
    autoHandoff: false,
  };

  type BudgetView = {
    resolvedSessionBudget(): SessionBudgetState | null;
    showSessionBudgetBanner(): boolean;
    budgetDisplayStage(): SessionBudgetState['stage'] | null;
    budgetDismissedStage(): SessionBudgetState['stage'] | null;
    budgetWrapUpSent(): boolean;
    onBudgetWrapUp(): Promise<void>;
    onBudgetCancelManualWrapUp(): void;
    onBudgetDismiss(): void;
  };

  function setup(
    budget: SessionBudgetState | null = BUDGET,
    status: 'loaded' | 'streaming' = 'loaded',
    liveBudgetStage: 'handoff' | 'limit' | null = null,
  ) {
    const h = makeHarness();
    const tab = signal({
      id: 'tab-abc',
      claudeSessionId: SESSION,
      sessionBudget: budget,
      liveBudgetStage,
      status,
    });
    h.activeTabMock.mockImplementation(() => tab());
    return { h, tab, view: h.component as unknown as BudgetView };
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('passes the tab budget through and shows the banner on the idle active tab', () => {
    const { view } = setup();
    expect(view.resolvedSessionBudget()).toBe(BUDGET);
    expect(view.showSessionBudgetBanner()).toBe(true);
  });

  it('shows no banner without a budget', () => {
    const { view } = setup(null);
    expect(view.showSessionBudgetBanner()).toBe(false);
  });

  it('shows no banner on a bot tab', () => {
    const { tab, view } = setup();
    expect(view.showSessionBudgetBanner()).toBe(true);

    tab.update((current) => ({
      ...current,
      bot: {
        botId: 'bot-1',
        botName: 'Reviewer',
        workspaceRoot: '/ws',
        conversationId: 'conversation-1',
      },
    }));
    expect(view.showSessionBudgetBanner()).toBe(false);
  });

  it('keeps the banner while streaming and binds the live display stage', () => {
    const { tab, view } = setup(
      { ...BUDGET, stage: 'tighten' },
      'streaming',
      'limit',
    );
    expect(view.showSessionBudgetBanner()).toBe(true);
    expect(view.budgetDisplayStage()).toBe('limit');

    tab.update((current) => ({ ...current, status: 'loaded' }));
    expect(view.budgetDisplayStage()).toBe('tighten');
  });

  it('queues and cancels a manual budget advisory for this tab', async () => {
    const { h, view } = setup();
    const queue = TestBed.inject(FollowUpQueueService);
    const enqueue = jest.spyOn(queue, 'enqueueBudgetAdvisory').mockReturnValue({
      tabId: 'tab-abc',
      sessionId: SESSION,
      clientMessageId: 'wrap-up',
    });
    const withdraw = jest
      .spyOn(queue, 'withdrawManualBudgetAdvisory')
      .mockReturnValue(true);

    await view.onBudgetWrapUp();

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining(
          'Ptah budget monitor requested a handoff when this session reached 41.2M tokens (82.4% of its 50.0M-token budget).',
        ),
        tabId: 'tab-abc',
        sessionId: SESSION,
        automatic: false,
      }),
    );
    expect(h.sendOrQueueMessageMock).not.toHaveBeenCalled();
    expect(view.budgetWrapUpSent()).toBe(true);
    view.onBudgetCancelManualWrapUp();
    expect(withdraw).toHaveBeenCalledWith(SESSION);
  });

  it('dismisses the shown stage locally', () => {
    const { view } = setup();

    view.onBudgetDismiss();

    expect(view.budgetDismissedStage()).toBe('handoff');
  });
});

describe('ChatViewComponent — provider carry-over offer binding', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  const OLD_SESSION = 'sess-old' as CarryOverOffer['sessionId'];

  function banner(generation: number, tabId = 'tab-abc'): AuthRequiredBanner {
    return {
      providerId: 'anthropic',
      message: 'This conversation was started with another provider.',
      errorCode: 'AUTH_REQUIRED',
      generation,
      origin: { sessionId: OLD_SESSION, tabId, workspacePath: '/ws' },
    };
  }

  function offer(generation: number, tabId = 'tab-abc'): CarryOverOffer {
    return {
      generation,
      sessionId: OLD_SESSION,
      tabId,
      workspacePath: '/ws',
      providerId: 'openai-codex',
      providerName: 'Codex',
    };
  }

  type CarryOverView = {
    carryOverOffer: () => CarryOverOffer | null;
    carryOverBusy: () => boolean;
  };

  /** Render the template with child components as plain elements. */
  function render(options: { sessionContextTabId?: string } = {}) {
    const h = makeHarness({ ...options, renderCompactTemplate: true });
    const view = h.component as unknown as CarryOverView;
    const bannerEl = (): HTMLElement & {
      carryOverProvider?: string | null;
      carryOverBusy?: boolean;
    } =>
      (h.fixture.nativeElement as HTMLElement).querySelector(
        'ptah-auth-required-banner',
      ) as HTMLElement;
    /** Detect changes and let the banner's `@defer (on immediate)` load. */
    const showBanner = async (): Promise<void> => {
      h.fixture.detectChanges();
      await h.fixture.whenStable();
      h.fixture.detectChanges();
    };
    return { h, view, bannerEl, showBanner };
  }

  it('binds the offer in the refused tab and the output calls start once', async () => {
    const { h, view, bannerEl, showBanner } = render();
    h.authBannerSig.set(banner(3));
    h.carryOverOfferSig.set(offer(3));
    await showBanner();

    expect(view.carryOverOffer()).toEqual(offer(3));
    expect(view.carryOverBusy()).toBe(false);
    expect(bannerEl().carryOverProvider).toBe('Codex');
    expect(bannerEl().carryOverBusy).toBe(false);

    bannerEl().dispatchEvent(new CustomEvent('carryOver'));

    expect(h.carryOverStartMock).toHaveBeenCalledTimes(1);
    expect(h.carryOverStartMock).toHaveBeenCalledWith(offer(3));
  });

  it("gives null and today's banner in a view of another tab (AC 7.3)", async () => {
    const { h, view, bannerEl, showBanner } = render({
      sessionContextTabId: 'tab-other',
    });
    h.authBannerSig.set(banner(3));
    h.carryOverOfferSig.set(offer(3));
    await showBanner();

    expect(view.carryOverOffer()).toBeNull();
    expect(view.carryOverBusy()).toBe(false);
    expect(bannerEl()).not.toBeNull();
    expect(bannerEl().carryOverProvider).toBeNull();

    bannerEl().dispatchEvent(new CustomEvent('carryOver'));
    expect(h.carryOverStartMock).not.toHaveBeenCalled();
  });

  it('follows the active tab in the main panel', () => {
    const { h, view } = render();
    h.authBannerSig.set(banner(3));
    h.carryOverOfferSig.set(offer(3));
    expect(view.carryOverOffer()).toEqual(offer(3));

    h.activeTabIdSig.set('tab-other');
    expect(view.carryOverOffer()).toBeNull();
  });

  it('gives null for a stale generation (AC 7.3)', async () => {
    const { h, view, bannerEl, showBanner } = render();
    h.authBannerSig.set(banner(4));
    h.carryOverOfferSig.set(offer(3));
    await showBanner();

    expect(view.carryOverOffer()).toBeNull();
    expect(bannerEl().carryOverProvider).toBeNull();

    bannerEl().dispatchEvent(new CustomEvent('carryOver'));
    expect(h.carryOverStartMock).not.toHaveBeenCalled();
  });

  it('gives null without a banner', () => {
    const { h, view } = render();
    h.carryOverOfferSig.set(offer(3));
    expect(view.carryOverOffer()).toBeNull();
  });

  it('is busy while the refused tab is pending', async () => {
    const { h, view, bannerEl, showBanner } = render();
    h.carryOverPendingTabs.add('tab-abc');
    h.authBannerSig.set(banner(3));
    h.carryOverOfferSig.set(offer(3));
    await showBanner();

    expect(view.carryOverBusy()).toBe(true);
    expect(bannerEl().carryOverBusy).toBe(true);
  });

  it('is busy while a carry-over of the refused session runs elsewhere', () => {
    const { h, view } = render();
    h.carryOverBusySessions.add(OLD_SESSION);
    h.authBannerSig.set(banner(3));
    h.carryOverOfferSig.set(offer(3));

    expect(view.carryOverBusy()).toBe(true);
  });
});
