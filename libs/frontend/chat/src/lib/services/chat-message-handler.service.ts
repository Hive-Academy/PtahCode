/**
 * Chat Message Handler - Routes chat-related VS Code messages to ChatStore
 *
 * Implements the MessageHandler interface to handle message types that were
 * previously routed through VSCodeService's fragile lazy setter pattern.
 *
 * Handled message types:
 * - CHAT_CHUNK: Streaming events from SDK
 * - CHAT_COMPLETE: Chat completion signal (marks tab idle)
 * - CHAT_ERROR: Chat error signal
 * - PERMISSION_REQUEST: Permission prompt from backend
 * - SESSION_STATS: Cost/token data after completion (authoritative completion signal)
 * - SESSION_STATS_LIVE: In-turn session snapshot for the header only (never a completion signal)
 * - SESSION_ID_RESOLVED: Real SDK UUID resolution
 * - ASK_USER_QUESTION_REQUEST: AskUserQuestion tool from SDK
 * - PERMISSION_AUTO_RESOLVED: Always Allow sibling resolution
 * - PERMISSION_SESSION_CLEANUP: Session abort cleanup
 * - AGENT_SESSION_OPENED: Agent-started child session tab (TASK_2026_584)
 * - SESSION_HANDOFF_OPENED: Session a handoff started to continue the work (TASK_2026_655)
 * - AGENT_SESSION_CLOSE_TABS: Close the tabs of finished child sessions (TASK_2026_2450)
 * - SESSION_HANDOFF_LINKED: Durable handoff edge written; inspectors reload the chain (TASK_2026_876)
 * - CHAT_QUEUED_MESSAGE_STATE: A backend-held follow-up changed state, any tab (TASK_2026_884)
 */

import { Injectable, Injector, inject } from '@angular/core';
import {
  ClaudeRpcService,
  CommandDiscoveryFacade,
  LoggingService,
  type MessageHandler,
} from '@ptah-extension/core';
import {
  FlatStreamEventUnion,
  type ChatStreamSnapshotPayload,
  GatewaySessionAttachedPayload,
  GatewaySessionDetachedPayload,
  MESSAGE_TYPES,
  SessionId,
  type SessionOrganizationChangedPayload,
  isTurnStateEvent,
  parseAskUserQuestionRequest,
  parsePermissionRequest,
  parseSdkCompactionCompletePayload,
  parseSdkSubagentEndedPayload,
  parseSdkTurnEndedPayload,
  parseSdkTurnFailedPayload,
  parseSessionMcpStatusPayload,
  parseSessionStatsLivePayload,
} from '@ptah-extension/shared';
import { ChatStore } from './chat.store';
import {
  ProviderCarryOverService,
  type CarryOverClaim,
} from './provider-carry-over.service';
import { StreamFlushScheduler } from './stream-flush-scheduler.service';
import { FollowUpQueueService } from './chat-store/follow-up-queue.service';
import { SessionLivenessReconcilerService } from './chat-store/session-liveness-reconciler.service';
import { StreamViewportController } from './stream-viewport-controller.service';
import { SessionOrganizerService } from './session-list/session-organizer.service';
import { SessionOrganizationCache } from './session-organization/session-organization-cache.store';
import {
  AgentSessionAdoptionService,
  parseAgentSessionOpenedPayload,
  parseSessionHandoffLinkedPayload,
  parseSessionHandoffOpenedPayload,
} from './agent-session-adoption.service';
import { HandoffChainClient } from './session-inspector/handoff-chain.client';
import { AutoHandoffSourceCloserService } from './auto-handoff-source-closer.service';
import { ChildTabsCloseRequestService } from './child-tabs-close-request.service';
import {
  AgentMonitorStore,
  BackgroundTaskStore,
  TurnStateApplier,
} from '@ptah-extension/chat-streaming';
import {
  SessionLivenessRegistry,
  SessionMcpStatusRegistry,
  SurfaceId,
  TabId,
  TabManagerService,
  type ClaudeSessionId,
} from '@ptah-extension/chat-state';
import {
  StreamingSurfaceRegistry,
  StreamRouter,
  WorkflowSessionClaimService,
} from '@ptah-extension/chat-routing';

@Injectable({ providedIn: 'root' })
export class ChatMessageHandler implements MessageHandler {
  private readonly chatStore = inject(ChatStore);
  private readonly streamScheduler = inject(StreamFlushScheduler);
  // Eager construction installs the layout declaration effect before streams arrive.
  private readonly streamViewport = inject(StreamViewportController);
  private readonly agentMonitorStore = inject(AgentMonitorStore);
  private readonly backgroundTaskStore = inject(BackgroundTaskStore);
  private readonly tabManager = inject(TabManagerService);
  private readonly liveness = inject(SessionLivenessRegistry);
  private readonly mcpStatus = inject(SessionMcpStatusRegistry);
  private readonly turnStateApplier = inject(TurnStateApplier);
  private readonly workflowClaims = inject(WorkflowSessionClaimService);
  private readonly surfaceRegistry = inject(StreamingSurfaceRegistry);
  private readonly agentSessionAdoption = inject(AgentSessionAdoptionService);
  private readonly organizer = inject(SessionOrganizerService);
  private readonly organizationCache = inject(SessionOrganizationCache);
  private readonly handoffChain = inject(HandoffChainClient);
  private readonly injector = inject(Injector);
  private readonly logger = inject(LoggingService);
  /**
   * Authoritative StreamRouter.
   *
   * The router owns the routing graph (ConversationRegistry +
   * TabSessionBinding) and reacts to TabManager's `closedTab` signal to
   * perform per-session cleanup. A router defect needs to surface, not
   * be silently swallowed.
   * `chat.store.processStreamEvent` continues to drive the user-visible
   * tree update (no behavior change for content rendering).
   */
  private readonly streamRouter = inject(StreamRouter);
  private readonly carryOver = inject(ProviderCarryOverService);
  private readonly followUps = inject(FollowUpQueueService);
  private readonly commandDiscovery = inject(CommandDiscoveryFacade, {
    optional: true,
  });

  private static readonly METADATA_DEBOUNCE_MS = 250;
  private remoteReconnectGeneration = 0;
  private readonly pendingReconnectResyncTabs = new Map<string, string>();
  private readonly tabResyncGeneration = new Map<string, number>();

  /**
   * Diagnostic label for a payload this handler refused.
   *
   * The wire payloads used to be validated with Zod, and the reject branch
   * logged `parsed.error`. TASK_2026_187 Unit 10 replaced those schemas with
   * hand-written parsers to keep the 304 kB Zod runtime out of the initial
   * bundle, so there is no error object to log any more.
   *
   * This reports the payload's *shape* — its type and top-level key names —
   * which is what actually identifies a contract mismatch, without echoing
   * prompt text, tool input or session content into the console. That is a
   * narrowing of what was logged before, not a widening.
   */
  private static describePayload(payload: unknown): string {
    if (payload === null) return 'null';
    if (Array.isArray(payload)) return `array(${payload.length})`;
    if (typeof payload !== 'object') return typeof payload;
    const name = (payload as object).constructor?.name ?? 'object';
    return `${name}{${Object.keys(payload as object).join(',')}}`;
  }

  /**
   * The session ids of a `session:organizationChanged` push. A payload that
   * does not match {@link SessionOrganizationChangedPayload} yields no ids;
   * the list refresh still runs.
   */
  private static organizationChangedIds(payload: unknown): readonly string[] {
    if (!payload || typeof payload !== 'object') return [];
    const { sessionIds } =
      payload as Partial<SessionOrganizationChangedPayload>;
    return Array.isArray(sessionIds)
      ? sessionIds.filter((id): id is string => typeof id === 'string')
      : [];
  }

  private _metadataChangedTimeout: ReturnType<typeof setTimeout> | null = null;

  readonly handledMessageTypes = [
    MESSAGE_TYPES.CHAT_CHUNK,
    MESSAGE_TYPES.CHAT_STREAM_SNAPSHOT,
    MESSAGE_TYPES.CHAT_COMPLETE,
    MESSAGE_TYPES.CHAT_ERROR,
    MESSAGE_TYPES.CHAT_SESSION_ENDED,
    MESSAGE_TYPES.PERMISSION_REQUEST,
    MESSAGE_TYPES.SESSION_STATS,
    MESSAGE_TYPES.SESSION_STATS_LIVE,
    MESSAGE_TYPES.SESSION_MCP_STATUS,
    MESSAGE_TYPES.SESSION_ID_RESOLVED,
    MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST,
    MESSAGE_TYPES.ASK_USER_QUESTION_AUTO_RESOLVED,
    MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
    MESSAGE_TYPES.PERMISSION_PROMPT_CANCELLED,
    MESSAGE_TYPES.PERMISSION_SESSION_CLEANUP,
    MESSAGE_TYPES.SESSION_METADATA_CHANGED,
    'git:worktreeChanged',
    MESSAGE_TYPES.SESSION_ORGANIZATION_CHANGED,
    MESSAGE_TYPES.SESSION_COMPACTION_COMPLETE,
    MESSAGE_TYPES.SESSION_TURN_ENDED,
    MESSAGE_TYPES.SESSION_TURN_FAILED,
    MESSAGE_TYPES.SESSION_SUBAGENT_ENDED,
    MESSAGE_TYPES.GATEWAY_SESSION_ATTACHED,
    MESSAGE_TYPES.GATEWAY_SESSION_DETACHED,
    MESSAGE_TYPES.AGENT_SESSION_OPENED,
    MESSAGE_TYPES.SESSION_HANDOFF_OPENED,
    MESSAGE_TYPES.SESSION_HANDOFF_CLOSE_PREDECESSOR,
    MESSAGE_TYPES.AGENT_SESSION_CLOSE_TABS,
    MESSAGE_TYPES.SESSION_HANDOFF_LINKED,
    MESSAGE_TYPES.CHAT_QUEUED_MESSAGE_STATE,
    MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED,
    MESSAGE_TYPES.REMOTE_RECONNECTED,
  ] as const;

  handleMessage(message: { type: string; payload?: unknown }): void {
    switch (message.type) {
      case MESSAGE_TYPES.CHAT_CHUNK:
        this.handleChatChunk(message.payload);
        break;
      case MESSAGE_TYPES.CHAT_STREAM_SNAPSHOT:
        this.handleStreamSnapshot(message.payload);
        break;
      case MESSAGE_TYPES.CHAT_COMPLETE:
        this.handleChatComplete(message.payload);
        break;
      case MESSAGE_TYPES.CHAT_ERROR:
        this.handleChatError(message.payload);
        break;
      case MESSAGE_TYPES.CHAT_SESSION_ENDED:
        this.handleSessionEnded(message.payload);
        break;
      case MESSAGE_TYPES.PERMISSION_REQUEST:
        this.handlePermissionRequest(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_STATS:
        this.handleSessionStats(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_STATS_LIVE:
        this.handleSessionStatsLive(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_MCP_STATUS:
        this.handleSessionMcpStatus(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_ID_RESOLVED:
        this.handleSessionIdResolved(message.payload);
        break;
      case MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST:
        this.handleAskUserQuestion(message.payload);
        break;
      case MESSAGE_TYPES.ASK_USER_QUESTION_AUTO_RESOLVED:
        this.handleAskUserQuestionAutoResolved(message.payload);
        break;
      case MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED:
        this.handlePermissionAutoResolved(message.payload);
        break;
      case MESSAGE_TYPES.PERMISSION_PROMPT_CANCELLED:
        this.handlePermissionPromptCancelled(message.payload);
        break;
      case MESSAGE_TYPES.PERMISSION_SESSION_CLEANUP:
        this.handlePermissionSessionCleanup(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_METADATA_CHANGED:
        this.handleSessionMetadataChanged();
        break;
      // Worktree notices may carry just a name.
      case 'git:worktreeChanged': {
        const payload = message.payload as
          { action?: string; success?: boolean; path?: unknown } | undefined;
        if (payload?.action === 'removed' && payload.success !== false) {
          this.organizationCache.onWorktreeRemoved(
            typeof payload.path === 'string' ? payload.path : undefined,
          );
          this.handleSessionMetadataChanged();
        }
        break;
      }
      // Organization pushes carry ids only; they share the debounced
      // session-list refresh (TASK_2026_580), and the organization editor
      // re-reads a session it shows from outside the loaded list
      // (TASK_2026_679), and so does the organization cache behind the
      // session cards (TASK_2026_854).
      case MESSAGE_TYPES.SESSION_ORGANIZATION_CHANGED: {
        this.handleSessionMetadataChanged();
        const changedIds = ChatMessageHandler.organizationChangedIds(
          message.payload,
        );
        this.organizer.onOrganizationChanged(changedIds);
        this.organizationCache.onOrganizationChanged(changedIds);
        break;
      }
      case MESSAGE_TYPES.SESSION_COMPACTION_COMPLETE:
        this.handleSessionCompactionComplete(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_TURN_ENDED:
        this.handleSessionTurnEnded(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_TURN_FAILED:
        this.handleSessionTurnFailed(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_SUBAGENT_ENDED:
        this.handleSessionSubagentEnded(message.payload);
        break;
      case MESSAGE_TYPES.GATEWAY_SESSION_ATTACHED:
        this.handleGatewaySessionAttached(message.payload);
        break;
      case MESSAGE_TYPES.GATEWAY_SESSION_DETACHED:
        this.handleGatewaySessionDetached(message.payload);
        break;
      case MESSAGE_TYPES.AGENT_SESSION_OPENED:
        this.handleAgentSessionOpened(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_HANDOFF_OPENED:
        this.handleSessionHandoffOpened(message.payload);
        break;
      case MESSAGE_TYPES.SESSION_HANDOFF_CLOSE_PREDECESSOR:
        try {
          void this.injector
            .get(AutoHandoffSourceCloserService)
            .closePredecessor(message.payload);
        } catch (error: unknown) {
          this.logger.warn(
            '[SessionAutoHandoff]',
            'predecessor close dispatch failed',
            { error },
          );
        }
        break;
      case MESSAGE_TYPES.AGENT_SESSION_CLOSE_TABS:
        try {
          void this.injector
            .get(ChildTabsCloseRequestService)
            .closeTabs(message.payload);
        } catch (error: unknown) {
          this.logger.warn('[ChildTabsClose]', 'close tabs dispatch failed', {
            error,
          });
        }
        break;
      case MESSAGE_TYPES.SESSION_HANDOFF_LINKED:
        this.handleSessionHandoffLinked(message.payload);
        break;
      case MESSAGE_TYPES.CHAT_QUEUED_MESSAGE_STATE:
        // Every tab, shown or hidden (TASK_2026_884). Records state only.
        this.followUps.handleStateEvent(message.payload);
        break;
      case MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED:
        this.handleAutocompleteCommandsInvalidated(message.payload);
        break;
      case MESSAGE_TYPES.REMOTE_RECONNECTED:
        void this.handleRemoteReconnected();
        break;
    }
  }

  private handleAutocompleteCommandsInvalidated(payload: unknown): void {
    if (!payload || typeof payload !== 'object') {
      return;
    }
    const candidate = payload as {
      sessionId?: unknown;
      providerId?: unknown;
    };
    if (
      typeof candidate.sessionId !== 'string' ||
      candidate.sessionId.trim().length === 0
    ) {
      return;
    }
    const providerId =
      typeof candidate.providerId === 'string' &&
      candidate.providerId.trim().length > 0
        ? candidate.providerId
        : undefined;
    this.commandDiscovery?.invalidateCommands({
      sessionId: candidate.sessionId,
      ...(providerId ? { providerId } : {}),
    });
  }

  /**
   * `sessionHandoff:linked` — a handoff edge was written to the durable chain
   * (TASK_2026_876). An expanded inspector showing a session in that chain
   * reloads it once; nothing else changes.
   */
  private handleSessionHandoffLinked(payload: unknown): void {
    const parsed = parseSessionHandoffLinkedPayload(payload);
    if (!parsed) {
      console.warn(
        '[ChatMessageHandler] sessionHandoff:linked payload rejected — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    this.handoffChain.onLinked(parsed);
  }

  /**
   * `sessionHandoff:opened` — a session started a new top-level session with
   * `ptah_session_handoff` to continue its work (TASK_2026_655). Pushed before
   * the new session's first chunk. The panel that holds the source tab adopts
   * it after that tab; every other panel's adoption is a no-op.
   */
  private handleSessionHandoffOpened(payload: unknown): void {
    const parsed = parseSessionHandoffOpenedPayload(payload);
    if (!parsed) {
      console.warn(
        '[ChatMessageHandler] sessionHandoff:opened payload rejected — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    // Never throws (the service catches an adoption fault).
    this.agentSessionAdoption.adoptHandoff(parsed);
  }

  /**
   * `agentSession:opened` — a parent session started a child chat session
   * with `ptah_session_start` (TASK_2026_584). Pushed before the child's first
   * chunk, so the tab exists when its stream arrives. The panel that holds the
   * parent tab adopts it; every other panel's adoption is a no-op.
   */
  private handleAgentSessionOpened(payload: unknown): void {
    const parsed = parseAgentSessionOpenedPayload(payload);
    if (!parsed) {
      console.warn(
        '[ChatMessageHandler] agentSession:opened payload rejected — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    // Never throws (the service catches an adoption fault), so the switch
    // keeps handling the messages that follow.
    this.agentSessionAdoption.adopt(parsed, 'live');
  }

  /**
   * `gateway:sessionAttached` — the backend has handed this tab's SDK session
   * off to a messaging binding. Resolve the session UUID to EVERY active-tab
   * showing it (canvas tiles can mirror one session) and mark all of them
   * attached so their composers go read-only. Frontend-only flag — no
   * persistence; the matching `gateway:sessionDetached` clears it.
   */
  private handleGatewaySessionAttached(payload: unknown): void {
    if (!payload || typeof payload !== 'object') {
      console.warn(
        '[ChatMessageHandler] gateway:sessionAttached received but payload is undefined!',
      );
      return;
    }
    const { bindingId, sessionUuid, platform } =
      payload as GatewaySessionAttachedPayload;
    if (!bindingId || !sessionUuid || !platform) {
      console.warn(
        '[ChatMessageHandler] gateway:sessionAttached payload missing fields — dropped',
        payload,
      );
      return;
    }
    const tabIds = this.tabManager.findTabIdsBySessionId(
      SessionId.from(sessionUuid),
    );
    for (const tabId of tabIds) {
      this.tabManager.markTabAttached(tabId, { bindingId, platform });
    }
  }

  /**
   * `gateway:sessionDetached` — the messaging binding was resolved back to the
   * webview (or revoked). Re-enable every tab bound to the session.
   */
  private handleGatewaySessionDetached(payload: unknown): void {
    if (!payload || typeof payload !== 'object') {
      console.warn(
        '[ChatMessageHandler] gateway:sessionDetached received but payload is undefined!',
      );
      return;
    }
    const { sessionUuid } = payload as GatewaySessionDetachedPayload;
    if (!sessionUuid) {
      console.warn(
        '[ChatMessageHandler] gateway:sessionDetached payload missing sessionUuid — dropped',
        payload,
      );
      return;
    }
    const tabIds = this.tabManager.findTabIdsBySessionId(
      SessionId.from(sessionUuid),
    );
    for (const tabId of tabIds) {
      this.tabManager.markTabDetached(tabId);
    }
  }

  /**
   * Memo for {@link workspaceFor}, invalidated whenever the tab array changes
   * identity.
   *
   * `findTabBySessionIdAcrossWorkspaces` reads the tabs signal and linearly
   * scans the active workspace's tabs (then every background partition on a
   * miss). Cheap once — but `handleChatChunk` calls it for EVERY streamed
   * chunk, of every session, purely to label a liveness ping. Under three
   * concurrent sessions that is the scan running tens of times a second on
   * the render thread.
   *
   * Only *hits* are memoized. A miss means the tab is not bound yet (the
   * usual case before `SESSION_ID_RESOLVED` lands, on a partition whose
   * mutation does not bump the active tabs signal), so caching it would pin a
   * wrong `undefined` for the life of the session. A session never migrates
   * between workspaces, so a hit stays true until the tab set is replaced.
   */
  private readonly _workspaceBySession = new Map<string, string>();
  // The last lookup can predate a history reload. Do not pin that tab's
  // entire message graph (including compaction summaries) until another ping.
  private _workspaceMemoTabs?: WeakRef<readonly unknown[]>;

  private workspaceFor(sessionId: string): string | undefined {
    const tabs = this.tabManager.tabs();
    if (tabs !== this._workspaceMemoTabs?.deref()) {
      this._workspaceMemoTabs = new WeakRef(tabs);
      this._workspaceBySession.clear();
    }

    const memoized = this._workspaceBySession.get(sessionId);
    if (memoized !== undefined) return memoized;

    const workspacePath =
      this.tabManager.findTabBySessionIdAcrossWorkspaces(sessionId)
        ?.workspacePath ?? undefined;
    if (workspacePath !== undefined) {
      this._workspaceBySession.set(sessionId, workspacePath);
    }
    return workspacePath;
  }

  /**
   * CHAT_COMPLETE is intentionally NOT used to finalize streaming — it fires
   * per-turn (on each message_complete) and SESSION_STATS is the authoritative
   * end-of-turn signal (TASK_2025_101). The ONLY completion we action here is
   * the native `/clear` command, which the backend signals via this channel
   * with `command: 'clear'`. It wipes the target tab to a fresh, empty
   * conversation; every other CHAT_COMPLETE is ignored.
   */
  private renderedSurfaceFor(tabId: string | undefined): SurfaceId | null {
    if (!tabId) return null;
    const surfaceId = this.workflowClaims.surfaceFor(tabId);
    if (!surfaceId) return null;
    return this.surfaceRegistry.getAdapter(surfaceId) ? surfaceId : null;
  }

  private handleChatComplete(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as {
      command?: unknown;
      tabId?: unknown;
      surfaceMode?: unknown;
    };
    if (typeof data.tabId === 'string' && this.renderedSurfaceFor(data.tabId)) {
      return;
    }
    if (data.surfaceMode === true) return;
    if (data.command !== 'clear') return;
    if (typeof data.tabId !== 'string') return;
    const target = this.tabManager.tabs().find((t) => t.id === data.tabId);
    if (!target) return;
    if (target.claudeSessionId) {
      this.liveness.markIdle(
        target.claudeSessionId,
        this.workspaceFor(target.claudeSessionId),
      );
    }
    this.tabManager.resetTabToFresh(data.tabId);
  }

  private handleSessionSubagentEnded(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] session:subagentEnded received but payload is undefined!',
      );
      return;
    }
    const parsed = parseSdkSubagentEndedPayload(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid SdkSubagentEndedPayload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    // Liveness is driven by the in-stream `turn_state` event only
    // (TASK_2026_360): a FOREGROUND subagent ending mid-turn used to flick the
    // workspace dot off while the parent still streamed (Defect 5).
    this.chatStore.handleSubagentEndedNotification(parsed);
  }

  private handleSessionTurnEnded(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] session:turnEnded received but payload is undefined!',
      );
      return;
    }
    const parsed = parseSdkTurnEndedPayload(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid SdkTurnEndedPayload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    this.chatStore.handleTurnEndedNotification(parsed);
  }

  private handleSessionTurnFailed(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] session:turnFailed received but payload is undefined!',
      );
      return;
    }
    const parsed = parseSdkTurnFailedPayload(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid SdkTurnFailedPayload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    this.chatStore.handleTurnFailedNotification(parsed);
  }

  private handleSessionCompactionComplete(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] session:compactionComplete received but payload is undefined!',
      );
      return;
    }
    const parsed = parseSdkCompactionCompletePayload(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid SdkCompactionCompletePayload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    this.chatStore.handleCompactionCompleteNotification(parsed);
  }

  /**
   * S4 — refresh sidebar session list when backend reports a metadata
   * mutation (created / updated / deleted / forked). Debounced so a burst of
   * mutations (e.g. fork + switch) triggers one refresh, not many.
   *
   * Replaces the imperative `chatStore.loadSessions()` in
   * `ChatViewComponent.onBranchRequested` — the event-driven path makes
   * every surface (canvas tiles, inactive tabs) stay in sync without
   * per-call-site plumbing.
   */
  private handleSessionMetadataChanged(): void {
    if (this._metadataChangedTimeout) {
      clearTimeout(this._metadataChangedTimeout);
    }
    this._metadataChangedTimeout = setTimeout(() => {
      this._metadataChangedTimeout = null;
      this.chatStore.loadSessions().catch((err) => {
        console.warn(
          '[ChatMessageHandler] loadSessions after session:metadataChanged failed:',
          err,
        );
      });
    }, ChatMessageHandler.METADATA_DEBOUNCE_MS);
  }
  private handleChatChunk(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] chat:chunk received but payload is undefined!',
      );
      return;
    }

    const { tabId, sessionId, event, surfaceMode, statusOnly, turnRan } =
      payload as {
        tabId?: string;
        sessionId?: string;
        event: FlatStreamEventUnion;
        surfaceMode?: boolean;
        statusOnly?: boolean;
        turnRan?: boolean;
      };

    if (statusOnly === true) {
      if (tabId && event && isTurnStateEvent(event)) {
        // First, while the tab still shows which provider ran the turn.
        this.turnStateApplier.settleHiddenTiles(event, tabId, sessionId);
        this.tabManager.applyHiddenTurnStateStatus(
          tabId,
          event,
          sessionId ?? event.sessionId,
          { turnRan },
        );
      }
      return;
    }

    const claimedSurface = this.renderedSurfaceFor(tabId);
    if (claimedSurface) {
      // A surface owns no tab, so the tab path never sees this session's
      // turn state; apply it here so the sidebar dot follows the surface's
      // session (TASK_2026_360). The surface transcript does not render it.
      if (event && isTurnStateEvent(event)) {
        this.turnStateApplier.apply(event);
        return;
      }
      this.streamRouter.routeStreamEventForSurface(event, claimedSurface);
      return;
    }

    if (surfaceMode === true) {
      return;
    }

    // Liveness is no longer pinged per chunk: `StreamingHandlerService`
    // intercepts the `turn_state` event and `TurnStateApplier` marks it.
    this.streamScheduler.enqueue(tabId, () =>
      this.applyChatStreamEvent(event, tabId, sessionId),
    );
  }

  private applyChatStreamEvent(
    event: FlatStreamEventUnion,
    tabId: string | undefined,
    sessionId: string | undefined,
  ): void {
    const deliver = (excludeTabIds?: ReadonlySet<string>): void => {
      const boundSessionId = sessionId ?? event.sessionId;
      if (
        event.eventType === 'message_start' &&
        event.role === 'user' &&
        event.promptBoundary &&
        boundSessionId &&
        event.clientMessageId
      ) {
        this.followUps.handleConsumedPrompt(
          boundSessionId,
          event.clientMessageId,
          event.promptBoundary,
          event.timestamp,
          {
            steeredText: event.steeredText,
            imageCount: event.imageCount,
            attachmentNames: event.attachmentNames,
            excludeTabIds,
          },
        );
      }
      if (excludeTabIds?.size && boundSessionId) {
        for (const tab of this.tabManager.tabs()) {
          if (
            tab.claudeSessionId !== boundSessionId ||
            excludeTabIds.has(tab.id)
          )
            continue;
          this.chatStore.processStreamEvent(event, tab.id, boundSessionId, {
            fanOut: false,
          });
        }
      } else {
        this.chatStore.processStreamEvent(event, tabId, sessionId);
      }
      const originTabId = tabId ? TabId.safeParse(tabId) : null;
      this.streamRouter.routeStreamEvent(event, originTabId ?? undefined);
    };
    // A tab still replaying resume history in chunks takes this event after
    // its history, not between two chunks (TASK_2026_437 C15).
    if (this.chatStore.deferLiveStreamEvent(event, tabId, sessionId, deliver)) {
      return;
    }
    deliver();
  }
  private handleStreamSnapshot(payload: unknown): void {
    const snapshot = this.parseStreamSnapshot(payload);
    if (!snapshot) return;
    if (snapshot.resyncRequired) {
      const sessionId =
        snapshot.sessionId ?? this.tabsSessionId(snapshot.tabId);
      if (sessionId) {
        const tabGen = (this.tabResyncGeneration.get(snapshot.tabId) ?? 0) + 1;
        this.tabResyncGeneration.set(snapshot.tabId, tabGen);
        const resyncPromise =
          snapshot.liveSeed !== undefined ||
          snapshot.liveSeedBlocks !== undefined
            ? this.chatStore.resyncStream(snapshot.tabId, sessionId, {
                events: snapshot.liveSeed ?? [],
                apply: (events) => {
                  for (const event of events) {
                    this.chatStore.processStreamEvent(
                      event,
                      snapshot.tabId,
                      sessionId,
                      { fanOut: false },
                    );
                    const originTabId = TabId.safeParse(snapshot.tabId);
                    this.streamRouter.routeStreamEvent(
                      event,
                      originTabId ?? undefined,
                    );
                  }
                },
                liveSeedBlocks: snapshot.liveSeedBlocks,
              })
            : this.chatStore.resyncStream(snapshot.tabId, sessionId);
        void Promise.resolve(resyncPromise).then(
          (ok) => {
            if (this.tabResyncGeneration.get(snapshot.tabId) !== tabGen) return;
            if (ok === false) {
              this.pendingReconnectResyncTabs.set(snapshot.tabId, sessionId);
            } else if (
              this.pendingReconnectResyncTabs.get(snapshot.tabId) === sessionId
            ) {
              this.pendingReconnectResyncTabs.delete(snapshot.tabId);
            }
          },
          () => {
            if (this.tabResyncGeneration.get(snapshot.tabId) !== tabGen) return;
            this.pendingReconnectResyncTabs.set(snapshot.tabId, sessionId);
          },
        );
      }
      return;
    }
    this.streamScheduler.enqueueSnapshot(snapshot, () => {
      for (const event of snapshot.events ?? []) {
        this.applyChatStreamEvent(event, snapshot.tabId, snapshot.sessionId);
      }
    });
  }

  private tabsSessionId(tabId: string): string | undefined {
    return (
      this.tabManager.tabs().find((tab) => tab.id === tabId)?.claudeSessionId ??
      undefined
    );
  }

  private parseStreamSnapshot(
    payload: unknown,
  ): ChatStreamSnapshotPayload | null {
    if (!payload || typeof payload !== 'object') return null;
    const value = payload as Partial<ChatStreamSnapshotPayload>;
    if (
      value.protocolVersion !== 2 ||
      typeof value.tabId !== 'string' ||
      value.tabId.length === 0 ||
      (value.sessionId !== undefined && typeof value.sessionId !== 'string') ||
      !Number.isInteger(value.fromSequence) ||
      !Number.isInteger(value.toSequence) ||
      (value.fromSequence ?? -1) < 0 ||
      (value.toSequence ?? -1) < (value.fromSequence ?? 0) ||
      (value.resyncRequired === true && value.events !== undefined) ||
      (value.resyncRequired !== true && !Array.isArray(value.events))
    ) {
      return null;
    }
    if (
      value.liveSeed !== undefined &&
      (!Array.isArray(value.liveSeed) ||
        value.resyncRequired !== true ||
        value.liveSeed.some(
          (event: unknown) =>
            event === null ||
            typeof event !== 'object' ||
            typeof (event as { eventType?: unknown }).eventType !== 'string',
        ))
    )
      return null;
    if (value.liveSeedBlocks !== undefined) {
      const blocks = value.liveSeedBlocks;
      if (
        value.resyncRequired !== true ||
        !blocks ||
        typeof blocks !== 'object' ||
        Array.isArray(blocks) ||
        Object.getPrototypeOf(blocks) !== Object.prototype ||
        Object.entries(blocks).some(
          ([key, count]) =>
            key.length === 0 || !Number.isSafeInteger(count) || count < 0,
        )
      ) {
        console.warn('[ChatMessageHandler] Ignoring malformed liveSeedBlocks');
        return {
          ...value,
          liveSeedBlocks: undefined,
        } as ChatStreamSnapshotPayload;
      }
    }
    return value as ChatStreamSnapshotPayload;
  }
  private handleChatError(payload: unknown): void {
    const { tabId, sessionId, error, surfaceMode } =
      (payload as {
        tabId?: string;
        sessionId?: string;
        error?: string;
        surfaceMode?: boolean;
      }) ?? {};

    const claimedSurface = this.renderedSurfaceFor(tabId);
    if (claimedSurface) {
      console.error('[ChatMessageHandler] Workflow chat error:', {
        tabId,
        sessionId,
        error,
      });
      if (sessionId) {
        this.liveness.markFailed(sessionId, this.workspaceFor(sessionId));
      }
      return;
    }

    if (surfaceMode === true) {
      return;
    }

    this.chatStore.handleChatError({
      tabId,
      sessionId,
      error: error ?? 'Unknown error',
    });
  }
  private handleSessionEnded(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const { tabId, sessionId } = payload as {
      tabId?: unknown;
      sessionId?: unknown;
    };
    if (typeof sessionId !== 'string') return;
    if (typeof tabId === 'string') {
      this.chatStore.retireEndedSessionPrompts(tabId, sessionId);
    }
    this.backgroundTaskStore.clearSession(sessionId);
    this.clearEndedBackgroundWork(sessionId);
    // An ended session is neither Running nor Waiting on background work
    // (TASK_2026_876). Both ids are marked: the registry folds a tab id onto
    // its SDK id once the two were rekeyed, and stores either one otherwise.
    for (const id of new Set([tabId, sessionId])) {
      if (typeof id === 'string' && id.length > 0) {
        this.liveness.markIdle(id, this.workspaceFor(id));
      }
    }
  }

  /**
   * Background work ends with its session. Matched by the tab's own session:
   * the tab named in the payload can already hold a new chat.
   */
  private clearEndedBackgroundWork(sessionId: string): void {
    const tabs = [
      ...this.tabManager
        .tabs()
        .filter((tab) => tab.claudeSessionId === sessionId),
      ...this.tabManager.findBackgroundTabsBySessionId(sessionId),
    ];
    for (const tab of tabs) {
      if (tab.pendingBackgroundTasks?.length) {
        this.tabManager.setPendingBackgroundTasks(tab.id, []);
      }
      if (tab.status === 'awaiting-background') {
        this.tabManager.markLoaded(tab.id);
      }
    }
  }

  private handlePermissionRequest(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] permission:request received but payload is undefined!',
      );
      return;
    }
    const parsed = parsePermissionRequest(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid PermissionRequest payload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    const prompt = parsed as Parameters<
      typeof this.chatStore.handlePermissionRequest
    >[0];
    this.chatStore.handlePermissionRequest(prompt);
    this.streamRouter.routePermissionPrompt(prompt);
  }
  /**
   * `session:mcpStatus` — what the CLI reported about this session's MCP
   * servers, plus the one stderr notice Ptah surfaces (TASK_2026_375 B4).
   *
   * Pushed once per session at start, so a cold-loaded webview never sees it;
   * the chip's own `session:status` read is the recovery path for that. Parsed
   * with the hand-written parser rather than Zod — the 304 kB Zod runtime is
   * deliberately kept out of the initial bundle (TASK_2026_187 Unit 10).
   */
  private handleSessionMcpStatus(payload: unknown): void {
    const parsed = parseSessionMcpStatusPayload(payload);
    if (!parsed) {
      console.warn(
        '[ChatMessageHandler] session:mcpStatus payload rejected — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    this.mcpStatus.record(parsed.sessionId, {
      servers: parsed.servers,
      notices: parsed.notices,
    });
  }

  private handleSessionStats(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] session:stats received but payload is undefined!',
      );
      return;
    }
    this.chatStore.handleSessionStats(
      payload as Parameters<typeof this.chatStore.handleSessionStats>[0],
    );
  }

  /**
   * `session:stats-live` — an in-turn session snapshot for the header
   * (TASK_2026_626). Never a completion signal. A payload the parser refuses
   * is dropped with one warning that names only its session, never the
   * snapshot's figures.
   */
  private handleSessionStatsLive(payload: unknown): void {
    const parsed = parseSessionStatsLivePayload(payload);
    if (!parsed) {
      const sessionId = (payload as { sessionId?: unknown } | null | undefined)
        ?.sessionId;
      console.warn(
        '[ChatMessageHandler] session:stats-live payload rejected — dropped',
        { sessionId: typeof sessionId === 'string' ? sessionId : undefined },
      );
      return;
    }
    this.chatStore.handleSessionStatsLive(parsed);
  }
  private handleSessionIdResolved(payload: unknown): void {
    const { tabId, realSessionId, carryOverRequestId } =
      (payload as {
        tabId?: string;
        realSessionId?: string;
        /** Stamped by the host on a provider carry-over's resolution (R1). */
        carryOverRequestId?: unknown;
      }) ?? {};
    const requestId =
      typeof carryOverRequestId === 'string' ? carryOverRequestId : undefined;

    if (realSessionId) {
      const claimedSurface = this.renderedSurfaceFor(tabId);
      // A carry-over pending on a surface-claimed tab decides before anything
      // binds (F3). It runs before the liveness rekey so that a skipped
      // resolution never rekeys the refused tab to the aborted session (P7).
      // The lifecycle branch below claims for unclaimed tabs itself.
      const claim =
        claimedSurface && tabId
          ? this.claimCarryOver(tabId, realSessionId, requestId)
          : 'none';
      if (claim === 'skip') {
        // Nothing binds; only the session list learns of the new session
        // (A9), as the lifecycle branch's skip does.
        this.chatStore.loadSessions().catch((err) => {
          console.warn(
            '[ChatMessageHandler] Failed to refresh sessions after a skipped carry-over:',
            err,
          );
        });
        return;
      }
      // The stream keeps carrying the placeholder id (the tab id) after this
      // resolve, while turn-end / stats / failure arrive under the real uuid.
      // Fold the two into one liveness entry, or the placeholder stays
      // `'streaming'` forever and the workspace dot never clears.
      if (tabId) {
        this.liveness.rekey(tabId, realSessionId);
      }
      if (claimedSurface) {
        // The surface conversation was minted before the backend knew the
        // real session id, so it does not contain `realSessionId` yet and
        // every session→surface lookup (question routing included) misses.
        // `onSurfaceCreated` is idempotent for an already-bound surface: it
        // appends the session to the existing conversation and returns it.
        this.streamRouter.onSurfaceCreated(
          claimedSurface,
          realSessionId as ClaudeSessionId,
        );
        this.streamRouter.refreshQuestionTargetsForSession(
          realSessionId as ClaudeSessionId,
        );
        if (claim === 'bind' && tabId) {
          // Attach the owning tab and finish the carry-over through the one
          // binding path (Decision K20); its claim is pure for 'bind'.
          this.chatStore.handleSessionIdResolved({
            tabId,
            realSessionId,
            ...(requestId !== undefined
              ? { carryOverRequestId: requestId }
              : {}),
          });
        }
        return;
      }
      this.chatStore.handleSessionIdResolved({
        tabId: tabId as string,
        realSessionId: realSessionId as string,
        ...(requestId !== undefined ? { carryOverRequestId: requestId } : {}),
      });
      this.streamRouter.refreshQuestionTargetsForSession(
        realSessionId as ClaudeSessionId,
      );
      if (tabId) {
        this.agentMonitorStore.resolveParentSessionId(tabId, realSessionId);
      }
    } else {
      console.warn(
        '[ChatMessageHandler] session:id-resolved received but realSessionId is undefined!',
      );
    }
  }

  /**
   * The carry-over claim for a surface-claimed tab. A throw counts as
   * `'none'`, so a guard bug can never break session resolution.
   */
  private claimCarryOver(
    tabId: string,
    realSessionId: string,
    requestId: string | undefined,
  ): CarryOverClaim {
    try {
      return this.carryOver.claimSessionResolution(
        tabId,
        realSessionId,
        requestId,
      );
    } catch (error) {
      // degradation-audit: reported — a claim bug is logged and resolution continues as 'none'.
      console.warn(
        '[ChatMessageHandler] Carry-over claim failed; resolving as usual',
        {
          tabId,
          realSessionId,
          error: error instanceof Error ? error.name : typeof error,
        },
      );
      return 'none';
    }
  }
  private handleAskUserQuestion(payload: unknown): void {
    if (!payload) {
      console.warn(
        '[ChatMessageHandler] ask-user-question:request received but payload is undefined!',
      );
      return;
    }
    const parsed = parseAskUserQuestionRequest(payload);
    if (parsed === null) {
      console.warn(
        '[ChatMessageHandler] Invalid AskUserQuestionRequest payload — dropped',
        ChatMessageHandler.describePayload(payload),
      );
      return;
    }
    const question = parsed;
    this.chatStore.handleQuestionRequest(question);
    this.streamRouter.routeQuestionPrompt(question);
  }
  private handleAskUserQuestionAutoResolved(payload: unknown): void {
    const { id, answers } =
      (payload as {
        id?: string;
        answers?: Record<string, string>;
      }) ?? {};
    if (!id) return;
    console.info(
      '[ChatMessageHandler] AskUserQuestion auto-resolved (idle timeout)',
      { id, answers },
    );
    this.chatStore.dropQuestionRequest(id);
  }
  private handlePermissionAutoResolved(payload: unknown): void {
    if (payload) {
      this.chatStore.handlePermissionAutoResolved(
        payload as { id: string; toolName: string },
      );
    }
  }
  private handlePermissionPromptCancelled(payload: unknown): void {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('sessionId' in payload) ||
      typeof payload.sessionId !== 'string' ||
      !('requestId' in payload) ||
      typeof payload.requestId !== 'string'
    ) {
      return;
    }
    const prompt = this.chatStore
      .permissionRequests()
      .find(
        (request) =>
          request.id === payload.requestId &&
          request.sessionId === payload.sessionId,
      );
    if (prompt) {
      this.chatStore.handlePermissionAutoResolved({
        id: prompt.id,
        toolName: prompt.toolName,
      });
    }
  }

  private handlePermissionSessionCleanup(payload: unknown): void {
    const { sessionId } = (payload as { sessionId?: string }) ?? {};
    if (sessionId) {
      this.chatStore.cleanupPermissionSession(sessionId);
    } else {
      console.warn(
        '[ChatMessageHandler] permission:session-cleanup received but sessionId is undefined!',
      );
    }
  }

  /**
   * Re-pull live chat and stream state in place after the remote browser
   * WebSocket re-authenticates without reloading the page.
   */
  private async handleRemoteReconnected(): Promise<void> {
    const generation = ++this.remoteReconnectGeneration;
    const isCurrent = (): boolean =>
      this.remoteReconnectGeneration === generation;

    const inFlightStatuses = new Set<string>([
      'streaming',
      'resuming',
      'switching',
      'awaiting-background',
      'sleeping',
    ]);
    const boundTabs = this.tabManager
      .tabs()
      .filter(
        (tab): tab is typeof tab & { claudeSessionId: string } =>
          tab.claudeSessionId != null,
      )
      .map((tab) => ({
        tabId: tab.id,
        sessionId: tab.claudeSessionId,
        wasInFlight: inFlightStatuses.has(tab.status),
        prevRevision: tab.lastTurnStateRevision,
      }));

    // Prune pending-resync markers for tabs that were closed or rebound.
    const boundById = new Map<string, string>(
      boundTabs.map((tab) => [tab.tabId, tab.sessionId]),
    );
    for (const [tabId, sessionId] of this.pendingReconnectResyncTabs) {
      if (boundById.get(tabId) !== sessionId) {
        this.pendingReconnectResyncTabs.delete(tabId);
      }
    }

    const initialVisibleIds = this.currentVisibleTabIds();
    for (const tab of boundTabs) {
      if (
        tab.wasInFlight &&
        (initialVisibleIds.size === 0 || initialVisibleIds.has(tab.tabId))
      ) {
        this.pendingReconnectResyncTabs.set(tab.tabId, tab.sessionId);
      }
    }

    this.chatStore.loadSessions().catch((err: unknown) => {
      this.logger.warn(
        'ChatMessageHandler',
        'loadSessions after remote reconnect failed',
        err,
      );
    });
    const workspaceRoot = this.tabManager.activeWorkspacePath ?? null;
    if (typeof this.agentSessionAdoption.adoptLiveChildren === 'function') {
      void this.agentSessionAdoption.adoptLiveChildren(workspaceRoot);
    }
    for (const { tabId, sessionId } of boundTabs) {
      if (typeof this.followUps.reconcile === 'function') {
        void this.followUps.reconcile(tabId, sessionId);
      }
    }
    void this.reconcilePendingQuestions(boundTabs, generation);

    const livenessReconciler = this.injector.get(
      SessionLivenessReconcilerService,
      null,
    );
    let livenessFailed = false;
    if (livenessReconciler) {
      await livenessReconciler.reconcileRestoredTabs().catch((err: unknown) => {
        livenessFailed = true;
        this.logger.warn(
          'ChatMessageHandler',
          'reconcileRestoredTabs after remote reconnect failed',
          err,
        );
      });
    }
    const visibleIds = this.currentVisibleTabIds();

    const tabsAfter = new Map(
      this.tabManager.tabs().map((tab) => [tab.id, tab]),
    );
    if (!isCurrent()) {
      for (const { tabId, sessionId, prevRevision } of boundTabs) {
        if (visibleIds.size > 0 && !visibleIds.has(tabId)) continue;
        const current = tabsAfter.get(tabId);
        if (!current || current.claudeSessionId !== sessionId) continue;
        if (current.lastTurnStateRevision !== prevRevision) {
          this.pendingReconnectResyncTabs.set(tabId, sessionId);
        }
      }
      return;
    }

    const tabsToResync = boundTabs.filter(
      ({ tabId, sessionId, wasInFlight, prevRevision }) => {
        if (visibleIds.size > 0 && !visibleIds.has(tabId)) return false;
        const current = tabsAfter.get(tabId);
        if (!current || current.claudeSessionId !== sessionId) return false;
        return (
          wasInFlight ||
          inFlightStatuses.has(current.status) ||
          current.lastTurnStateRevision !== prevRevision ||
          this.pendingReconnectResyncTabs.get(tabId) === sessionId ||
          livenessFailed
        );
      },
    );

    for (const tab of tabsToResync) {
      this.pendingReconnectResyncTabs.set(tab.tabId, tab.sessionId);
    }

    const v2Accepted =
      typeof this.streamViewport.resyncOnReconnect === 'function'
        ? await this.streamViewport.resyncOnReconnect(
            tabsToResync.map((tab) => tab.tabId),
          )
        : false;
    if (!isCurrent()) return;

    if (v2Accepted) {
      for (const tab of tabsToResync) {
        if (this.pendingReconnectResyncTabs.get(tab.tabId) === tab.sessionId) {
          this.pendingReconnectResyncTabs.delete(tab.tabId);
        }
      }
      return;
    }

    if (tabsToResync.length > 0) {
      await Promise.allSettled(
        tabsToResync.map(async (tab) => {
          const tabGen = (this.tabResyncGeneration.get(tab.tabId) ?? 0) + 1;
          this.tabResyncGeneration.set(tab.tabId, tabGen);
          try {
            const ok = await this.chatStore.resyncStream(
              tab.tabId,
              tab.sessionId,
            );
            if (this.tabResyncGeneration.get(tab.tabId) !== tabGen) return;
            if (ok === false) {
              this.pendingReconnectResyncTabs.set(tab.tabId, tab.sessionId);
            } else if (
              isCurrent() &&
              this.pendingReconnectResyncTabs.get(tab.tabId) === tab.sessionId
            ) {
              this.pendingReconnectResyncTabs.delete(tab.tabId);
            }
          } catch {
            if (this.tabResyncGeneration.get(tab.tabId) === tabGen) {
              this.pendingReconnectResyncTabs.set(tab.tabId, tab.sessionId);
            }
          }
        }),
      );
    }
  }

  private currentVisibleTabIds(): Set<string> {
    const visibleIds = new Set<string>(
      typeof this.tabManager.visibleTabIds === 'function'
        ? this.tabManager.visibleTabIds()
        : [],
    );
    const activeTabId =
      typeof this.tabManager.activeTabId === 'function'
        ? this.tabManager.activeTabId()
        : null;
    if (activeTabId) visibleIds.add(activeTabId);
    return visibleIds;
  }

  private async reconcilePendingQuestions(
    boundTabs: readonly { readonly sessionId: string }[],
    generation: number,
  ): Promise<void> {
    const rpc = this.injector.get(ClaudeRpcService, null);
    if (!rpc) return;
    const seenSessions = new Set<string>();
    for (const { sessionId } of boundTabs) {
      if (this.remoteReconnectGeneration !== generation) return;
      if (seenSessions.has(sessionId)) continue;
      seenSessions.add(sessionId);
      const parsed = SessionId.safeParse(sessionId);
      if (!parsed) continue;
      try {
        const result = await rpc.call('chat:pending-questions', {
          sessionId: parsed,
        });
        if (this.remoteReconnectGeneration !== generation) return;
        if (!result.success || !result.data?.success) continue;
        for (const question of result.data.questions) {
          this.handleAskUserQuestion(question);
        }
      } catch (err: unknown) {
        this.logger.warn(
          'ChatMessageHandler',
          'chat:pending-questions after remote reconnect failed',
          err,
        );
      }
    }
  }
}
