/**
 * MessageSenderService - Centralized Message Sending Logic (Mediator Pattern)
 *
 * Eliminates 3-level callback indirection by providing direct message sending API.
 * Extracted from ConversationService to create clean separation of concerns.
 *
 * Responsibilities:
 * - Route messages to correct handler (new vs continue conversation)
 * - Check streaming state and queue if necessary
 * - Coordinate with RPC service for backend communication
 *
 * Benefits:
 * - Zero callback indirection (direct method calls)
 * - Clear service responsibility (message sending only)
 * - No circular dependencies (mediator pattern)
 * - Easy to test (mock dependencies)
 *
 * Extracted from ChatStore refactoring.
 */

import {
  DestroyRef,
  Injectable,
  Injector,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { v4 as uuidv4 } from 'uuid';
import {
  ClaudeRpcService,
  RpcResult,
  VSCodeService,
  ModelStateService,
  EffortStateService,
  PtahCliStateService,
  AuthStateService,
} from '@ptah-extension/core';
import type { AuthRequiredBannerOrigin } from '@ptah-extension/core';
import {
  createExecutionChatMessage,
  SessionId,
  EffortLevel,
  normalizeWorkspaceRoot,
  rpcUserErrorCodeSchema,
  CHAT_ADMISSION_RPC_MARGIN_MS,
  isCustomAcpProviderId,
  sameStoredProvider,
} from '@ptah-extension/shared';
import type {
  ChatContinueResult,
  ChatPromptProvenance,
} from '@ptah-extension/shared';
import {
  ABORT_REASON_SUPERSEDED,
  ABORT_REASON_TAB_RESET,
  ConversationRegistry,
  deriveSessionTitle,
  TabId,
  TabManagerService,
  TabSessionBinding,
  CommandCenterSendLockService,
  QueuedFollowUpStore,
  chatDelegateFirstModeFor,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
  knownDelegateFirstProviderFor,
  sessionPersonaFor,
  type QueuedFollowUpRef,
  resolveTabModel,
  resolveTabEffort,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
  BackgroundTaskStore,
} from '@ptah-extension/chat-streaming';
import { MessageValidationService } from './message-validation.service';
import {
  BACKGROUND_WORK_TEXT,
  hasBackgroundWork,
} from './chat-store/background-work';
import { isTabBusyGenerating } from './chat-store/tab-busy';
import { PromptDeliveryStore } from './prompt-delivery.store';
import { BotTabSyncService } from './bot-tab-sync.service';
import { UltracodeStateService } from './ultracode-state.service';
import {
  PROJECT_PAGE_HOST_AVAILABLE,
  questionCardsFor,
} from './project-question-cards';
import { VoiceNarrationService } from './chat-voice/voice-narration.service';
import type {
  SendMessageOptions,
  SessionStatus,
  TabState,
} from '@ptah-extension/chat-types';
import {
  CARRY_OVER_BUSY_TEXT,
  CARRY_OVER_IN_FLIGHT_TEXT,
  ProviderCarryOverService,
  type CarryOverCompactResult,
} from './provider-carry-over.service';
import { UsageLimitNoticeStore } from './usage-limit-notice.store';
import { ProviderSessionResumeNoticeService } from './provider-session-resume-notice.service';

/**
 * `/compact` fails closed with this text when its carry-over check failed and
 * the tab's session is known to belong to another provider (decisions.md row
 * 38, P4 = A): today's path would compact on the old provider.
 */
export const CARRY_OVER_CHECK_FAILED_TEXT =
  "Couldn't check this conversation. Try /compact again.";

/** Backend RPC error code when a session's saved working folder is missing or unauthorized. */
export const SESSION_FOLDER_UNAVAILABLE_CODE =
  rpcUserErrorCodeSchema.enum.SESSION_FOLDER_UNAVAILABLE;

/** User-facing fallback copy matching `resolveSessionFolder` in `session-folder.ts`. */
export const SESSION_FOLDER_UNAVAILABLE_TEXT =
  "This session's folder is not available. Open its project folder and try again.";

function isCustomAcp(providerId: string | null | undefined): boolean {
  return !!providerId && isCustomAcpProviderId(providerId);
}

/** Shared by the sender and composer without injecting the RPC graph into the input. */
@Injectable({ providedIn: 'root' })
export class SessionFolderUnavailableStore {
  private readonly tabs = inject(TabManagerService);
  private readonly host = inject(VSCodeService);
  private readonly failures = signal(
    new Map<string, { key: string; message: string }>(),
  );

  constructor() {
    // Drop stale entries even if the user switches back before sending again.
    effect(() => {
      for (const tabId of this.failures().keys()) {
        if (!this.forTab(tabId)) this.clear(tabId);
      }
    });
  }

  /** Capture the owning workspace and worktree before dispatch, including parked tabs. */
  key(tabId: string): string | null {
    const owner = this.tabs.findTabByIdAcrossWorkspaces(tabId);
    if (!owner) return null;
    return JSON.stringify([
      owner.tab.claudeSessionId ?? null,
      normalizeWorkspaceRoot(
        owner.workspacePath || this.host.config().workspaceRoot,
      ),
      normalizeWorkspaceRoot(owner.tab.agentOrigin?.worktreePath ?? undefined),
    ]);
  }

  forTab(tabId: string | null): string | null {
    if (!tabId) return null;
    const issue = this.failures().get(tabId);
    return issue && issue.key === this.key(tabId) ? issue.message : null;
  }

  mark(tabId: string, key: string | null, message: string): boolean {
    if (!key || key !== this.key(tabId)) return false;
    if (!this.forTab(tabId)) {
      this.failures.update((current) =>
        new Map(current).set(tabId, { key, message }),
      );
      console.warn('[MessageSender] Session folder unavailable', message);
    }
    return true;
  }

  clear(tabId: string, key?: string | null): void {
    const issue = this.failures().get(tabId);
    if (!issue || (key !== undefined && issue.key !== key)) return;
    const next = new Map(this.failures());
    next.delete(tabId);
    this.failures.set(next);
  }
}

const SLASH_COMMAND = /^\/[a-zA-Z]/;
/** The one slash command the host runs in a bot conversation. */
export const BOT_ROLLOVER_COMMAND = '/rollover';

/**
 * Longer than the host's own rollover budget (180 s, which includes writing
 * the handoff summary), so the host answers before the renderer gives up.
 */
export const BOT_ROLLOVER_RPC_TIMEOUT_MS = 210_000;

/**
 * The session id a send or queue RPC of the tab carries. A bot tab has none
 * until its first turn; the host then resolves the bot by the tab id.
 */
export function sessionKeyForTab(
  tab: Pick<TabState, 'id' | 'bot' | 'claudeSessionId'>,
): SessionId | null {
  return tab.claudeSessionId ?? (tab.bot ? SessionId.safeParse(tab.id) : null);
}

/**
 * Whether `content` is the `/compact` slash command, parsed as the host does
 * (E43): a leading `/` and a letter, and the command name up to the first
 * space (or the end) is exactly `compact`. Arguments are allowed but are not
 * forwarded to a carry-over (Decision K21).
 */
export function isCompactCommand(content: string): boolean {
  const text = content.trim();
  if (!SLASH_COMMAND.test(text)) return false;
  const end = text.indexOf(' ');
  return (end === -1 ? text.slice(1) : text.slice(1, end)) === 'compact';
}

/**
 * Structured outcome of a send attempt.
 *
 * `success: false` covers BOTH a thrown/transport failure AND a *structural*
 * backend rejection — a `chat:start`/`chat:continue` round trip that succeeds at
 * the transport layer but returns `data.success === false` (AUTH_REQUIRED,
 * model-unavailable). Callers that only care about fire-and-forget
 * ignore this; the Tasks Start-flow bridge branches on it so a structural
 * failure no longer resolves as success (TASK_2026_157 F-D2 — a phantom
 * `in_progress` transition on a session that never actually started).
 */
export interface SendOutcome {
  /** This failed attempt provably did not admit or consume its attachments. */
  attachmentsNeverAdmitted?: true;
  errorCode?: string;
  success: boolean;
  error?: string;
  /** Stop ended the operation; callers must not show delivery failure UI. */
  cancelled?: boolean;
  /** CHAT_ERROR or the inline composer notice already reports the failure. */
  errorAlreadyShown?: boolean;
  /** The dispatcher already put the content back in the composer; a caller must not restore it again. */
  draftAlreadyRestored?: boolean;
  /** No bubble holds the refused message: the composer keeps the draft. */
  keepDraft?: boolean;
  /**
   * `error` is complete user-facing copy: show it as is, without the generic
   * delivery-failure prefix (the `/compact` check failure, P4).
   */
  errorIsFullText?: boolean;
  /**
   * Set when the message waits as a queued follow-up instead of starting a
   * turn now (TASK_2026_884). Follow it with `QueuedFollowUpStore.onSettled`
   * / `isPending`, or withdraw it with `FollowUpQueueService.withdraw`.
   */
  queued?: QueuedFollowUpRef;
  /** The backend ran the message to its end inside the send: no turn streams after it. */
  settled?: boolean;
  /**
   * The backend refused the idle-only send because a turn is still running
   * (`TURN_IN_FLIGHT`). Nothing was sent and nothing is left in the
   * transcript; the dispatcher queues the message instead.
   */
  turnInFlight?: boolean;
  /** A deferred budget advisory left the transcript untouched. */
  advisoryDeferred?: boolean;
}

/** The tab moves to a new chat: nothing was sent and nothing was written. */
const CARRY_OVER_REFUSED: SendOutcome = {
  success: false,
  attachmentsNeverAdmitted: true,
  error: CARRY_OVER_BUSY_TEXT,
  keepDraft: true,
};

/**
 * Dependency-free bridge slot registered by `FollowUpQueueService` so
 * `MessageSenderService` routes held sends into the single queue owner without
 * creating a circular module import.
 */
export interface FollowUpQueueBridge {
  enqueue(
    tabId: string,
    content: string,
    options?: SendMessageOptions & {
      ownerToken?: string;
      idleOnly?: boolean;
      readonly commandCenterStatusContext?: string;
    },
    placement?: { readonly atHead?: boolean },
  ): QueuedFollowUpRef | null;
  draftHeld(
    tabId: string,
    options?: { readonly cancelled?: boolean; readonly error?: string },
  ): void;
  restoreCancelledDirectContinue?(
    tabId: string,
    content: string,
    options?: SendMessageOptions & {
      ownerToken?: string;
      readonly commandCenterStatusContext?: string;
    },
  ): void;
  isSendingCommand(tabId: string): boolean;
  /** Show a direct bot send that the host queued as run `runId`. */
  trackQueuedBotRun?(
    tabId: string,
    content: string,
    runId: string,
    options?: SendMessageOptions,
  ): QueuedFollowUpRef | null;
  pump(tabId: string): void;
}

export type DirectContinueCancelReason = 'stop' | 'error';

type DirectContinueFlight = {
  cancelled?: DirectContinueCancelReason;
};

/**
 * One message of a bot tab, from its first attempt to a definitive reply. The
 * host stores one run per `id`, so every attempt has to carry the same one.
 */
interface BotSubmission {
  readonly id: string;
  /** The host dedupes per conversation, so a replacement tab keeps the id. */
  readonly conversationId: string;
  readonly fingerprint: string;
  /** A previous attempt may already have created a run. */
  unconfirmed: boolean;
  /** Another send of the same text during an attempt is a second message. */
  inFlight: boolean;
}

function botSubmissionFingerprint(
  content: string,
  options: SendMessageOptions | undefined,
): string {
  return JSON.stringify([content, options?.files ?? [], options?.images ?? []]);
}

/** Refusal codes the host can also answer after it stored the run. */
const BOT_RUN_MAY_EXIST_CODES: ReadonlySet<string> = new Set([
  'SEND_TIMEOUT',
  'PERSISTENCE_UNAVAILABLE',
  'BOT_REVISION_CONFLICT',
]);

/** A timeout or a lost connection has neither data nor a code. */
function isDefinitiveBotReply(result: RpcResult<ChatContinueResult>): boolean {
  if (result.success && result.data?.success !== false) return true;
  const code = result.data?.errorCode ?? result.errorCode;
  if (code) return !BOT_RUN_MAY_EXIST_CODES.has(code);
  return result.data !== undefined;
}

@Injectable({ providedIn: 'root' })
export class FollowUpQueueBridgeSlot {
  current: FollowUpQueueBridge | null = null;
}

/**
 * Text start and continue already show for a chat RPC failure code.
 * Resume activation uses the same mapping so a coded failure does not
 * disagree with the bubble those sends append.
 */
export function mapChatSendFailureText(
  code: string | undefined,
  error: string | undefined,
  fallback: string,
): string {
  switch (code) {
    case 'CODEX_BUSY':
      return 'Codex is busy, try again when the current operation finishes';
    case 'CODEX_UNAVAILABLE':
    case 'CODEX_RUNTIME_FAILED':
      return 'Codex chat could not start.';
    case 'PROVIDER_SESSION_BUSY':
      return 'The provider is busy, try again when the current operation finishes';
    case 'PROVIDER_SESSION_LIMIT':
      return 'Too many provider sessions are open. Close one and try again.';
    case 'PROVIDER_SESSION_UNAVAILABLE':
      return 'The provider is not connected. Reconnect and try again.';
    case 'PROVIDER_SESSION_RUNTIME_FAILED':
      return 'The provider chat could not complete the request.';
    case 'PROVIDER_SESSION_RESUME_FAILED':
      return 'The provider could not reopen this conversation. Start a new session to continue.';
    case 'PROVIDER_SESSION_UNSUPPORTED_OPTION':
      // The host names the option in fixed copy; it carries no runtime cause.
      return (
        error ?? 'This chat provider does not support the requested option.'
      );
    case 'BOT_SESSION_OWNED':
      return 'This session belongs to a bot. Open the bot again to continue.';
    case SESSION_FOLDER_UNAVAILABLE_CODE:
      return error ?? SESSION_FOLDER_UNAVAILABLE_TEXT;
    default:
      return error ?? fallback;
  }
}

/**
 * Centralized service for sending messages
 *
 * Replaces callback-based message sending with direct method calls.
 * This is the mediator that coordinates message flow between components.
 */
@Injectable({ providedIn: 'root' })
export class MessageSenderService {
  /** A timed-out renderer call may still be running on the host. */
  private readonly startingTabs = new Map<
    string,
    { readonly until: number; readonly messageId: string }
  >();
  private readonly claudeRpcService = inject(ClaudeRpcService);
  private readonly vscodeService = inject(VSCodeService);
  private readonly tabManager = inject(TabManagerService);
  private readonly sessionManager = inject(SessionManager);
  private readonly streamingHandler = inject(StreamingHandlerService);
  private readonly validator = inject(MessageValidationService);
  private readonly modelState = inject(ModelStateService);
  private readonly effortState = inject(EffortStateService);
  private readonly ptahCliState = inject(PtahCliStateService);
  private readonly conversationRegistry = inject(ConversationRegistry);
  private readonly tabSessionBinding = inject(TabSessionBinding);
  private readonly authState = inject(AuthStateService);
  private readonly ultracode = inject(UltracodeStateService);
  private readonly narration = inject(VoiceNarrationService);
  private readonly injector = inject(Injector);
  private readonly delivery = inject(PromptDeliveryStore);
  private readonly sendLock = inject(CommandCenterSendLockService);
  private readonly carryOver = inject(ProviderCarryOverService);
  private readonly resumeNotice = inject(ProviderSessionResumeNoticeService);
  private readonly usageLimits = inject(UsageLimitNoticeStore);
  private readonly backgroundTasks = inject(BackgroundTaskStore);
  private readonly folderUnavailable = inject(SessionFolderUnavailableStore);
  private readonly pageHostAvailable = inject(PROJECT_PAGE_HOST_AVAILABLE);
  private readonly followUpStore = inject(QueuedFollowUpStore);
  private readonly followUpBridge = inject(FollowUpQueueBridgeSlot);
  private readonly pendingStartRevision = signal(0);
  /**
   * Tracks tabs whose initial `chat:start` is in flight or has resolved before
   * `claudeSessionId` bound, so concurrent/direct sends hold in
   * `FollowUpQueueService` instead of starting a duplicate `chat:start`.
   */
  private readonly pendingInitialStarts = new Map<
    string,
    { inFlight: boolean; awaitingBind: boolean; sawStreaming: boolean }
  >();
  /** Active direct `runContinueConversation` flights per tab (with per-flight cancellation). */
  private readonly inFlightDirectContinues = new Map<
    string,
    Set<DirectContinueFlight>
  >();
  /** Tabs currently between `beginStop` and `endStop` so new direct continues start cancelled. */
  private readonly stoppingContinueTabs = new Set<string>();

  /** Per bot tab, its last direct message until the host answers definitively. */
  private readonly botSubmissions = new Map<string, BotSubmission>();

  /** Grace-window expiry timers for timed-out starts, by tab. */
  private readonly startGraceTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly startAbandonedListeners = new Set<(tabId: string) => void>();

  constructor() {
    const destroyRef = inject(DestroyRef);
    const unsubscribe = this.tabManager.onTabClosed?.((event) => {
      this.clearStartPending(event.tabId);
      this.pendingInitialStarts.delete(event.tabId);
      this.inFlightDirectContinues.delete(event.tabId);
      this.stoppingContinueTabs.delete(event.tabId);
      this.moveBotSubmissionToReplacement(event.tabId);
      this.folderUnavailable.clear(event.tabId);
    });
    if (unsubscribe) destroyRef.onDestroy(unsubscribe);
    effect(() => {
      this.pendingStartRevision();
      const tabIds = [...this.pendingInitialStarts.keys()];
      if (tabIds.length === 0) return;
      this.tabManager.tabs?.();
      this.tabManager.backgroundTabsRevision?.();
      this.tabManager.streamingTabIds?.();
      untracked(() => {
        for (const tabId of tabIds) this.reconcileInitialStart(tabId);
      });
    });
    destroyRef.onDestroy(() => {
      for (const timer of this.startGraceTimers.values()) clearTimeout(timer);
      this.startGraceTimers.clear();
      this.pendingInitialStarts.clear();
      this.inFlightDirectContinues.clear();
      this.stoppingContinueTabs.clear();
      this.botSubmissions.clear();
      this.startAbandonedListeners.clear();
    });
  }

  private folderFailure(
    tabId: string,
    key: string | null,
    message: string,
    attachmentsNeverAdmitted?: boolean,
  ): SendOutcome {
    return {
      success: false,
      errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
      error: message,
      errorAlreadyShown: this.folderUnavailable.mark(tabId, key, message),
      ...(attachmentsNeverAdmitted === true
        ? { attachmentsNeverAdmitted: true as const }
        : {}),
    };
  }

  /**
   * Called with the tab id when a timed-out `chat:start` never bound a session
   * within the grace window. The tab is idle again; listeners settle what they
   * held for it (the follow-up queue moves held prompts to the composer).
   */
  onStartAbandoned(listener: (tabId: string) => void): () => void {
    this.startAbandonedListeners.add(listener);
    return () => this.startAbandonedListeners.delete(listener);
  }

  private clearStartPending(tabId: string): void {
    this.startingTabs.delete(tabId);
    const timer = this.startGraceTimers.get(tabId);
    if (timer !== undefined) clearTimeout(timer);
    this.startGraceTimers.delete(tabId);
  }

  private holdTimedOutStart(
    tabId: string,
    preamble: string | null,
    messageId: string,
  ): void {
    this.clearStartPending(tabId);
    this.startingTabs.set(tabId, {
      until: Date.now() + CHAT_ADMISSION_RPC_MARGIN_MS,
      messageId,
    });
    this.startGraceTimers.set(
      tabId,
      setTimeout(() => {
        this.clearStartPending(tabId);
        const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
        if (!tab) {
          this.pendingInitialStarts.delete(tabId);
          return; // closed
        }
        if (tab.claudeSessionId) {
          this.delivery.markAccepted(messageId); // admitted late
          this.pendingInitialStarts.delete(tabId);
          return;
        }
        // The host never admitted the turn: undo the optimistic streaming
        // state as the failure path does, so the tab can send again.
        if (preamble) this.tabManager.setFirstMessagePreamble(tabId, preamble);
        this.tabManager.markLoaded(tabId);
        this.tabManager.markTabIdle(tabId);
        // The session manager holds the ACTIVE tab's state: after 30 s the
        // user may be on another tab, whose session this must not fail.
        if (this.tabManager.activeTabId() === tabId) {
          this.sessionManager.setStatus('loaded');
          this.sessionManager.failSession();
        }
        this.pendingInitialStarts.delete(tabId);
        this.abandonHeldStart(tabId, { error: 'Chat start timed out' });
        this.notifyStartAbandoned(tabId);
      }, CHAT_ADMISSION_RPC_MARGIN_MS),
    );
  }

  private notifyStartAbandoned(tabId: string): void {
    for (const listener of this.startAbandonedListeners) listener(tabId);
  }

  private bumpPendingStarts(): void {
    this.pendingStartRevision.update((n) => n + 1);
  }

  private beginInitialStart(tabId: string): void {
    const existing = this.pendingInitialStarts.get(tabId);
    if (existing) {
      existing.inFlight = true;
      existing.awaitingBind = false;
      existing.sawStreaming = false;
    } else {
      this.pendingInitialStarts.set(tabId, {
        inFlight: true,
        awaitingBind: false,
        sawStreaming: false,
      });
    }
    this.bumpPendingStarts();
  }

  /** The message of the tab whose last attempt ended without an answer. */
  private unconfirmedBotSubmission(
    tabId: string,
    content: string,
    options: SendMessageOptions | undefined,
  ): BotSubmission | undefined {
    const earlier = this.botSubmissions.get(tabId);
    return earlier &&
      !earlier.inFlight &&
      earlier.fingerprint === botSubmissionFingerprint(content, options)
      ? earlier
      : undefined;
  }

  /** A retry that enters the queue needs the original id before it is stored. */
  botRetryId(
    tabId: string,
    content: string,
    options?: SendMessageOptions,
  ): string | undefined {
    return this.unconfirmedBotSubmission(tabId, content, options)?.id;
  }

  /**
   * A rollover replaces the tab of a bot, and its unanswered message may have
   * run on the host. The same text sent in the new tab must keep its id.
   */
  private moveBotSubmissionToReplacement(closedTabId: string): void {
    const submission = this.botSubmissions.get(closedTabId);
    if (!submission) return;
    this.botSubmissions.delete(closedTabId);
    const next = this.tabManager.findBotTabByConversation?.(
      submission.conversationId,
    );
    if (next && next.id !== closedTabId) {
      this.botSubmissions.set(next.id, submission);
    }
  }

  private beginBotSubmission(
    tabId: string,
    content: string,
    options: SendMessageOptions | undefined,
  ): BotSubmission {
    const submission = this.unconfirmedBotSubmission(
      tabId,
      content,
      options,
    ) ?? {
      id: uuidv4(),
      conversationId:
        this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab.bot
          ?.conversationId ?? '',
      fingerprint: botSubmissionFingerprint(content, options),
      unconfirmed: false,
      inFlight: false,
    };
    this.botSubmissions.set(tabId, submission);
    return submission;
  }

  /** Await one attempt; keep its id for a retry unless the reply is definitive. */
  private async trackBotSubmission(
    submission: BotSubmission,
    attempt: Promise<RpcResult<ChatContinueResult>>,
  ): Promise<RpcResult<ChatContinueResult>> {
    submission.inFlight = true;
    let definitive = false;
    try {
      const result = await attempt;
      // The host can refuse a retry (e.g. the bot is now disabled) before it
      // looks up the first run. Only a reply from the run resolves that doubt.
      definitive =
        (!submission.unconfirmed || result.success) &&
        isDefinitiveBotReply(result);
      return result;
    } finally {
      submission.inFlight = false;
      submission.unconfirmed = !definitive;
      // A rollover may have moved it to the replacement tab meanwhile.
      if (definitive) {
        for (const [key, held] of this.botSubmissions) {
          if (held === submission) this.botSubmissions.delete(key);
        }
      }
    }
  }

  private isInitialStartPending(tabId: string): boolean {
    const state = this.pendingInitialStarts.get(tabId);
    return !!state && (state.inFlight || state.awaitingBind);
  }

  private isTabBusyForInitialStart(tab: TabState): boolean {
    const inActiveTabs =
      this.tabManager.tabs?.().some((candidate) => candidate.id === tab.id) ??
      true;
    if (!inActiveTabs) {
      return tab.status === 'streaming' || tab.status === 'resuming';
    }
    return isTabBusyGenerating({
      status: tab.status,
      streamingState: tab.streamingState,
      isStreamingTab: this.tabManager.isTabStreaming?.(tab.id) ?? false,
    });
  }

  private reconcileInitialStart(tabId: string): void {
    const state = this.pendingInitialStarts.get(tabId);
    if (!state) return;
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (!tab || tab.claudeSessionId) {
      this.pendingInitialStarts.delete(tabId);
      return;
    }
    if (
      !state.inFlight &&
      state.awaitingBind &&
      !this.startingTabs.has(tabId) &&
      state.sawStreaming &&
      !this.isTabBusyForInitialStart(tab)
    ) {
      this.pendingInitialStarts.delete(tabId);
      this.abandonHeldStart(tabId, { error: 'Failed to start chat' });
      this.notifyStartAbandoned(tabId);
    }
  }

  private abandonHeldStart(
    tabId: string,
    options?: { readonly cancelled?: boolean; readonly error?: string },
  ): void {
    if (
      !this.isDirectContinueInFlight(tabId) &&
      !this.followUpStore
        .forTab(tabId)
        .some((entry) => entry.phase === 'held' || entry.phase === 'submitting')
    ) {
      return;
    }
    this.followUpBridge.current?.draftHeld(tabId, options);
  }

  isDirectContinueInFlight(tabId: string): boolean {
    return (this.inFlightDirectContinues.get(tabId)?.size ?? 0) > 0;
  }

  beginStopForTab(tabId: string): void {
    this.stoppingContinueTabs.add(tabId);
    // Stop ends the message on the host too: the same text is then a new one.
    this.botSubmissions.delete(tabId);
    this.cancelInFlightContinues(tabId, 'stop');
  }

  endStopForTab(tabId: string): void {
    this.stoppingContinueTabs.delete(tabId);
  }

  cancelInFlightContinues(
    tabId: string,
    reason: DirectContinueCancelReason,
  ): void {
    const flights = this.inFlightDirectContinues.get(tabId);
    if (!flights) return;
    for (const flight of flights) {
      flight.cancelled ??= reason;
    }
  }

  private beginDirectContinue(
    tabId: string,
    flight: DirectContinueFlight,
  ): void {
    const flights = this.inFlightDirectContinues.get(tabId) ?? new Set();
    flights.add(flight);
    this.inFlightDirectContinues.set(tabId, flights);
  }

  private endDirectContinue(
    tabId: string,
    flight: DirectContinueFlight,
    pump = true,
  ): void {
    const flights = this.inFlightDirectContinues.get(tabId);
    if (!flights) return;
    flights.delete(flight);
    if (flights.size === 0) {
      this.inFlightDirectContinues.delete(tabId);
      if (pump) {
        this.followUpBridge.current?.pump(tabId);
      }
    }
  }

  isStartPending(tabId: string): boolean {
    const pending = this.startingTabs.get(tabId);
    if (pending === undefined) return false;
    if (
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab.claudeSessionId
    ) {
      this.clearStartPending(tabId); // admitted late: no recovery needed
      this.delivery.markAccepted(pending.messageId);
      this.pendingInitialStarts.delete(tabId);
      return false;
    }
    if (Date.now() < pending.until) return true;
    this.startingTabs.delete(tabId);
    return false;
  }

  private isHeld(
    options?: SendMessageOptions & { ownerToken?: string },
  ): boolean {
    const tabId = options?.tabId ?? this.tabManager.activeTabId();
    return tabId != null && this.sendLock.isHeld(tabId, options?.ownerToken);
  }

  /**
   * Whether a provider switch or carry-over holds the target tab: no prompt may be sent
   * on it until the new chat is bound or the carry-over is over (AC 5.4).
   */
  private isCarryOverPending(
    options?: SendMessageOptions & { ownerToken?: string },
  ): boolean {
    const tabId = options?.tabId ?? this.tabManager.activeTabId();
    return tabId != null && this.isMovingToNewChat(tabId);
  }

  /** Whether the tab takes no prompt now: a provider switch or carry-over runs. */
  isMovingToNewChat(tabId: string): boolean {
    return this.carryOver.holdsSends(tabId);
  }

  /**
   * Surface an inline re-auth banner when a chat RPC failed because the
   * provider needs (re-)authentication. The backend result-shapes this as
   * `data.errorCode === 'AUTH_REQUIRED'`; an RpcUserError throw would set it at
   * the envelope level instead, so check both.
   *
   * With an `origin` (a continue of an existing chat), the banner is bound to
   * that chat and a carry-over offer is requested for it. The offer decision
   * uses the origin only, never the refusal text (AC 1.4).
   */
  private handleAuthRequired(
    result: RpcResult<{
      errorCode?: string;
      error?: string;
      providerId?: string;
    }>,
    origin?: AuthRequiredBannerOrigin,
  ): boolean {
    const code = result.errorCode ?? result.data?.errorCode;
    if (code !== 'AUTH_REQUIRED' && code !== 'PROVIDER_MISMATCH') return false;
    const providerId = result.data?.providerId ?? null;
    const message =
      result.data?.error ?? result.error ?? 'Authentication required.';
    if (!origin) {
      this.authState.flagAuthRequired(providerId, message, undefined, code);
      return true;
    }
    const generation = this.authState.flagAuthRequired(
      providerId,
      message,
      origin,
      code,
    );
    this.requestCarryOverOffer(generation);
    return true;
  }

  /** Not awaited: the refusal path must not wait for, or fail on, the check. */
  private requestCarryOverOffer(generation: number): void {
    const warn = (error: unknown): void => {
      console.warn('[MessageSender] carry-over offer check failed', {
        generation,
        error: error instanceof Error ? error.name : typeof error,
      });
    };
    try {
      // degradation-audit: reported — `warn` logs a failed offer check; the banner stays without a button.
      this.carryOver.offerFor(generation).catch(warn);
    } catch (error) {
      // degradation-audit: reported — warn logs a failed offer check; the banner remains available.
      warn(error);
    }
  }

  /**
   * The `/compact` carry-over trigger. `null` means "run today's path".
   * An unexpected throw counts as a failed check, so a carry-over bug can
   * never break `/compact` itself.
   */
  private async tryCompactCarryOver(
    sessionId: SessionId,
    tabId: string,
    workspacePath: string,
    tab: TabState | null | undefined,
  ): Promise<SendOutcome | null> {
    let result: CarryOverCompactResult;
    try {
      result = await this.carryOver.tryCompact({
        sessionId,
        tabId,
        workspacePath,
        ...(tab?.name ? { name: tab.name } : {}),
        canLaunch: () => !this.hasBackgroundWork(tabId, sessionId),
      });
    } catch (error) {
      // degradation-audit: reported — log the failure and return a refused carry-over result.
      console.warn('[MessageSender] /compact carry-over check threw', {
        tabId,
        sessionId,
        error: error instanceof Error ? error.name : typeof error,
      });
      result = 'check-failed';
    }
    if (result === 'not-eligible') return null;
    if (result === 'busy') {
      return this.hasBackgroundWork(tabId, sessionId)
        ? {
            success: false,
            attachmentsNeverAdmitted: true,
            error: BACKGROUND_WORK_TEXT,
            errorIsFullText: true,
            keepDraft: true,
          }
        : CARRY_OVER_REFUSED;
    }
    if (result === 'check-failed') {
      return this.sessionProviderDiffers(tabId, tab)
        ? {
            success: false,
            attachmentsNeverAdmitted: true,
            error: CARRY_OVER_CHECK_FAILED_TEXT,
            errorIsFullText: true,
            keepDraft: true,
          }
        : null;
    }
    // Refused before any start: complete copy, and the command can be retried.
    if (result.error === CARRY_OVER_IN_FLIGHT_TEXT) {
      return {
        ...result,
        errorIsFullText: true,
        keepDraft: true,
        attachmentsNeverAdmitted: true,
      };
    }
    // Carry-over never receives this command's attachments.
    // No bubble holds the command, so the composer must keep it.
    return result.success
      ? { ...result }
      : { ...result, keepDraft: true, attachmentsNeverAdmitted: true };
  }

  /** A carry-over ends the old session, and its background work with it. */
  private hasBackgroundWork(tabId: string, sessionId: SessionId): boolean {
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    return (
      !!tab &&
      hasBackgroundWork(tab, this.backgroundTasks.tasksForSession(sessionId))
    );
  }

  /**
   * True only when the renderer KNOWS the tab's session belongs to another
   * provider than the active one: the tab carries its stored provider, the
   * active provider is loaded, and the tab is in the active workspace (the
   * auth state describes that workspace only). Unknown is not "differs".
   * The two direct Claude connections (`anthropic`, `claude-cli`) resume each
   * other's sessions (`sameStoredProvider`), so a tab stamped `anthropic`
   * before the Claude CLI login got its own id does not differ.
   */
  private sessionProviderDiffers(
    tabId: string,
    tab: TabState | null | undefined,
  ): boolean {
    if (this.backgroundWorkspaceOf(tabId) !== null) return false;
    const stored = tab?.providerId;
    const active = this.authState.activeProviderId();
    return !!stored && !!active && !sameStoredProvider(stored, active);
  }

  /**
   * Generate unique ID for messages/sessions
   */
  private generateId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  }

  /** A coded failure of a native runtime (Codex app-server or a provider session). */
  private isNativeRuntimeFailure(code: string | undefined): boolean {
    return (
      code === 'CODEX_BUSY' ||
      code === 'CODEX_UNSUPPORTED_OPTION' ||
      code === 'CODEX_UNAVAILABLE' ||
      code === 'CODEX_RUNTIME_FAILED' ||
      (code?.startsWith('PROVIDER_SESSION_') ?? false)
    );
  }

  private sendFailureMessage(
    result: RpcResult<{ errorCode?: string; error?: string }>,
    fallback: string,
  ): string {
    return mapChatSendFailureText(
      result.errorCode ?? result.data?.errorCode,
      result.data?.error ?? result.error,
      fallback,
    );
  }

  /**
   * Sourcing helper for the session id used in `startNewConversation`.
   * Replaces `tab.placeholderSessionId`.
   *
   * Resolves the active tab's bound conversation via `TabSessionBinding`,
   * then returns the head session id (last session in the conversation's
   * ordered list) from `ConversationRegistry`. Returns `null` when:
   *   - the tab id is not parseable as a `TabId` (legacy id format), OR
   *   - the tab is not bound to any conversation yet, OR
   *   - the bound conversation has no sessions (router will append one
   *     when the first stream event flows back).
   *
   * Callers fall back to `generateId()` when this returns null.
   */
  private headSessionForTab(tabId: string | undefined): string | null {
    if (!tabId) return null;
    const parsedTabId = TabId.safeParse(tabId);
    if (!parsedTabId) return null;
    const convId = this.tabSessionBinding.conversationFor(parsedTabId);
    if (!convId) return null;
    const record = this.conversationRegistry.getRecord(convId);
    if (!record || record.sessions.length === 0) return null;
    return record.sessions[record.sessions.length - 1] as string;
  }

  /**
   * Guard against a stale model surviving a workspace switch (defense in depth).
   *
   * `ModelStateService.currentModel()` is a single global signal; after
   * switching to a workspace on a different provider the previously-selected
   * model may no longer be offered. Sending it verbatim makes the backend
   * reject the turn ("Model X is not available for the configured provider").
   * If `model` is not present in the freshly loaded `availableModels()`, fall
   * back to the provider's selected / `default` / first model; return
   * `undefined` (omit the field, let the backend default) only when the list is
   * empty of a usable candidate.
   */
  private resolveValidModel(model: string | undefined): string | undefined {
    if (!model) return undefined;
    const available = this.modelState.availableModels();
    // No list loaded yet — cannot validate, pass the model through unchanged.
    if (available.length === 0) return model;
    if (available.some((m) => m.id === model)) return model;
    const fallback =
      available.find((m) => m.isSelected) ??
      available.find((m) => m.id === 'default') ??
      available[0];
    return fallback?.id;
  }

  /**
   * Wait for services to be ready with timeout
   * @param timeoutMs - Timeout in milliseconds (default: 5000)
   * @returns Promise<boolean> - true if ready, false if timeout
   */
  private async waitForServices(timeoutMs = 5000): Promise<boolean> {
    const startTime = Date.now();
    while (!this.claudeRpcService || !this.vscodeService) {
      if (Date.now() - startTime > timeoutMs) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    return true;
  }

  /** The tab's known provider, resolved the same way as the composer's Delegate first switch. */
  private delegateFirstProviderOf(
    tab: TabState | null | undefined,
  ): string | null {
    return knownDelegateFirstProviderFor(tab, {
      selectedPtahCliAgentId: this.ptahCliState?.selectedAgentId?.(),
      activeProviderId: this.authState?.activeProviderId?.(),
    });
  }

  /**
   * The provider of a start on a tab without a session. Undefined for a tab of
   * a background workspace: the auth state describes the active one only.
   */
  private startProviderOf(
    tabId: string | null | undefined,
  ): string | undefined {
    if (this.ptahCliState?.selectedAgentId?.()) return 'ptah-cli';
    return this.backgroundWorkspaceOf(tabId) === null
      ? (this.authState?.activeProviderId?.() ?? undefined)
      : undefined;
  }

  /**
   * True when the next send of `tab` goes to a custom ACP agent. Ptah adds no
   * text of its own to such a prompt. A session, or a start still in flight,
   * keeps the provider stored on its tab; when that is unknown, and for a new
   * start, the provider a start would take decides. A bot never runs on one.
   */
  private sendsUserTextOnly(tab: TabState | null | undefined): boolean {
    if (tab?.bot) return false;
    const stored =
      tab && (tab.claudeSessionId || this.isInitialStartPending(tab.id))
        ? tab.providerId
        : undefined;
    return isCustomAcp(stored ?? this.startProviderOf(tab?.id));
  }

  /**
   * The model the next turn of `tab` uses. The tab rule is shared with the
   * model dropdown (`resolveTabModel`), so the dropdown shows what is sent.
   * A model that belongs to the session (a child pinned by its parent, or a
   * restored session) is sent as it is. The backend resolves tier names.
   * An override or the global selection must be offered by the loaded list.
   */
  private modelForTab(tab: TabState | null | undefined): string | undefined {
    const { model, origin } = resolveTabModel(
      tab,
      this.modelState.currentModel(),
    );
    if (!model) return undefined;
    return origin === 'session' ? model : this.resolveValidModel(model);
  }

  /**
   * Resolve effective effort level with three-state semantics:
   * - undefined on TabState = "not set, follow the session or global"
   * - null on TabState = "explicitly SDK default" (send nothing)
   * - EffortLevel on TabState = explicit per-tab override
   *
   * Priority: explicit options > tab override > session effort > global state
   */
  private resolveEffort(
    optionsEffort: EffortLevel | undefined,
    tab: TabState | null | undefined,
  ): EffortLevel | undefined {
    if (optionsEffort !== undefined) return optionsEffort;
    return (
      resolveTabEffort(tab, this.effortState.currentEffort()).effort ??
      undefined
    );
  }

  /**
   * Wire an AbortSignal for a streaming tab so that aborting the signal
   * triggers a backend `chat:abort` RPC. The signal itself comes from
   * `TabManagerService.createAbortController(tabId)` and is fired by
   * `TabManagerService.closeTab(tabId)` when the user closes the tab while
   * streaming.
   *
   * This is the ONE place that knows BOTH the tabId (to look up the
   * AbortController) AND the SessionId (required by the chat:abort RPC),
   * so registering the listener here keeps TabManager free of any
   * session-resolution logic.
   *
   * Returns the signal so it can be threaded through to the streaming RPC.
   */
  private wireAbortDispatch(tabId: string): AbortSignal {
    const signal = this.tabManager.createAbortController(tabId);
    signal.addEventListener(
      'abort',
      () => {
        // A newer send replaced this controller (`createAbortController`): the
        // old turn is not being closed, and the new turn registers under the
        // same tab id, so a `chat:abort` here would end the NEW turn.
        if (signal.reason === ABORT_REASON_SUPERSEDED) return;
        const tab = this.tabManager.tabs().find((t) => t.id === tabId);
        // During the first turn the real session id is not bound yet. The
        // backend registers the live record under the tab id (chat:start
        // passes `tabId`, and its registry `find()` resolves by tab id or real
        // session id), so the tab id still ends that turn's process.
        const sessionId = tab?.claudeSessionId ?? (tabId as SessionId);
        this.claudeRpcService
          .call('chat:abort', {
            ...this.tabManager.sessionViewOnClose(tabId, sessionId),
            source:
              signal.reason === ABORT_REASON_TAB_RESET
                ? 'tab-reset'
                : 'tab-close',
          })
          .catch((error) => {
            // degradation-audit: reported — log dispatch failure after the tab has already closed.
            console.warn(
              '[MessageSender] chat:abort dispatch failed on tab close',
              { tabId, sessionId, error },
            );
          });
      },
      { once: true },
    );
    return signal;
  }

  /**
   * Validate that a session file exists on disk
   *
   * Prevents "process exited with code 1" errors by checking
   * if the actual .jsonl file exists before attempting to resume.
   *
   * @param sessionId - Session ID to validate
   * @param workspacePath - Workspace path
   * @returns Promise<{ exists: boolean; filePath?: string }>
   */
  /**
   * The workspace a tab belongs to when that is NOT the active workspace, else
   * `null` (the active workspace keeps using the host's configured root).
   */
  private backgroundWorkspaceOf(
    tabId: string | null | undefined,
  ): string | null {
    if (!tabId) return null;
    const lookup = this.tabManager.findTabByIdAcrossWorkspaces(tabId);
    if (!lookup?.workspacePath) return null;
    // Two spellings of one folder (separator, trailing slash, drive-letter
    // case) are the active workspace, not a background one.
    const active = this.tabManager.activeWorkspacePath;
    return active !== null &&
      normalizeWorkspaceRoot(lookup.workspacePath) ===
        normalizeWorkspaceRoot(active)
      ? null
      : lookup.workspacePath;
  }

  private async validateSessionExists(
    sessionId: SessionId,
    workspacePath: string,
  ): Promise<{ exists: boolean; filePath?: string }> {
    try {
      const result = await this.claudeRpcService.call('session:validate', {
        sessionId,
        workspacePath,
      });

      if (result.success && result.data) {
        return result.data;
      }

      console.warn(
        '[MessageSender] Session validation RPC failed',
        result.error,
      );
      return { exists: false };
    } catch (error) {
      // degradation-audit: reported — log validation failure and refuse to resume an unvalidated session.
      console.error('[MessageSender] Session validation error', error);
      return { exists: false };
    }
  }

  /**
   * Send a message - automatically routes to new or continue conversation
   *
   * This is the main entry point for sending messages.
   * Validates content before sending, then checks if there's an existing session and routes accordingly.
   *
   * @param content - Message content
   * @param options - Optional send options (files, images, effort).
   *   `commandCenterStatusContext` rides at the end of this send's prompt in a
   *   `<system-reminder>` block on a Command Center tab; the bubble keeps the
   *   bare text. A live session ignores a per-send `systemPrompt`, so the
   *   prompt is the one channel that reaches every turn.
   */
  async send(
    content: string,
    options?: SendMessageOptions & {
      ownerToken?: string;
      idleOnly?: boolean;
      readonly commandCenterStatusContext?: string;
    },
  ): Promise<SendOutcome> {
    if (this.isHeld(options))
      return { success: false, error: 'Message held by Command Center' };
    if (this.isCarryOverPending(options)) return CARRY_OVER_REFUSED;
    const validation = this.validator.validate(content);
    if (!validation.valid) {
      console.warn(
        `[MessageSender] Invalid message content: ${validation.reason}`,
      );
      // Nothing was written: no bubble holds the text, so the composer keeps
      // the draft and its attachments for the user to correct.
      return {
        success: false,
        error: validation.reason ?? 'Invalid message content',
        keepDraft: true,
        attachmentsNeverAdmitted: true,
      };
    }
    const targetTabId = options?.tabId;
    const sendingTabId = targetTabId ?? this.tabManager.activeTabId();
    if (sendingTabId && this.isStartPending(sendingTabId)) {
      return options?.idleOnly
        ? { success: false, turnInFlight: true }
        : { success: false, error: 'Chat is still starting' };
    }
    const folderUnavailable = this.folderUnavailable.forTab(sendingTabId);
    if (folderUnavailable) {
      return {
        success: false,
        errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
        error: folderUnavailable,
        errorAlreadyShown: true,
        attachmentsNeverAdmitted: true,
      };
    }
    // Across workspaces, not `tabs()`: an explicit tabId can name a canvas tile
    // or a tab parked in a background workspace, and the active-workspace
    // lookup silently fell through to `activeTab()` — so the send was judged
    // against, and its bubble appended to, the WRONG transcript
    // (TASK_2026_382 W4).
    const targetTab = targetTabId
      ? (this.tabManager.findTabByIdAcrossWorkspaces(targetTabId)?.tab ??
        this.tabManager.activeTab())
      : this.tabManager.activeTab();

    // Ultracode mode stamps the outgoing text with the `ultracode` keyword so
    // the backend SDK plans a workflow per task. No-op (and idempotent) when
    // ultracode is off. Applied to the sanitized text so it flows to both the
    // visible bubble and the backend prompt. A bot runs on its own settings,
    // and a custom ACP agent gets the user's text only.
    const cleaned = this.validator.sanitize(content);
    const sanitized =
      targetTab?.bot || this.sendsUserTextOnly(targetTab)
        ? cleaned
        : this.ultracode.applyKeyword(cleaned);

    // Never null for a bot tab, so its sends never take the start path.
    const sessionId = targetTab ? sessionKeyForTab(targetTab) : null;
    const hasExistingSession = Boolean(targetTab && sessionId != null);
    const effectiveTabId = targetTab?.id ?? sendingTabId;

    const isSendingCommand =
      effectiveTabId != null &&
      this.followUpStore
        .forTab(effectiveTabId)
        .some((entry) => entry.phase === 'submitting' && entry.isCommand) &&
      (this.followUpBridge.current?.isSendingCommand(effectiveTabId) ?? false);

    const isSlashCommand = SLASH_COMMAND.test(sanitized.trim());
    const isTurnRunning =
      targetTab?.status === 'streaming' ||
      targetTab?.status === 'resuming' ||
      (effectiveTabId != null &&
        ((this.tabManager.isTabStreaming?.(effectiveTabId) ?? false) ||
          this.isDirectContinueInFlight(effectiveTabId)));

    const shouldHoldForPendingStart =
      !hasExistingSession &&
      effectiveTabId != null &&
      this.isInitialStartPending(effectiveTabId);
    const hasPendingFollowUps =
      effectiveTabId != null &&
      this.followUpStore.hasPendingForView(effectiveTabId, sessionId ?? null);
    const shouldQueueRunningBoundTurn =
      hasExistingSession &&
      !isSlashCommand &&
      !options?.idleOnly &&
      isTurnRunning;

    if (
      options?.idleOnly &&
      effectiveTabId != null &&
      (shouldHoldForPendingStart || hasPendingFollowUps || isTurnRunning)
    ) {
      return { success: false, turnInFlight: true };
    }

    if (
      effectiveTabId != null &&
      !isSendingCommand &&
      (shouldHoldForPendingStart ||
        // Without a session nothing drains the queue: this send must start it.
        (hasExistingSession && hasPendingFollowUps) ||
        shouldQueueRunningBoundTurn)
    ) {
      const bridge = this.followUpBridge.current;
      if (bridge) {
        return this.enqueueFollowUpSend(
          effectiveTabId,
          sanitized,
          options,
          bridge,
        );
      }
      if (shouldHoldForPendingStart) {
        return {
          success: false,
          error: 'Chat is still starting',
          keepDraft: true,
        };
      }
    }

    if (hasExistingSession && sessionId) {
      return this.continueConversation(sanitized, sessionId, options);
    }
    return this.startNewConversation(sanitized, options);
  }

  private enqueueFollowUpSend(
    tabId: string,
    content: string,
    options:
      | (SendMessageOptions & {
          ownerToken?: string;
          idleOnly?: boolean;
          readonly commandCenterStatusContext?: string;
        })
      | undefined,
    bridge: FollowUpQueueBridge,
    placement?: { readonly atHead?: boolean },
  ): SendOutcome {
    if (options?.idleOnly) {
      return { success: false, turnInFlight: true };
    }
    const queued = bridge.enqueue(tabId, content, options, placement);
    return queued
      ? { success: true, queued }
      : {
          success: false,
          error: 'Invalid message content',
          keepDraft: true,
          attachmentsNeverAdmitted: true,
        };
  }

  /**
   * Start a brand new conversation with Claude
   *
   * Extracted from ConversationService.startNewConversation()
   * Creates a new session ID and calls chat:start RPC
   *
   * @param content - Message content
   * @param options - Optional send options (files, images, effort)
   */
  private async startNewConversation(
    content: string,
    options?: SendMessageOptions & {
      ownerToken?: string;
      idleOnly?: boolean;
      readonly commandCenterStatusContext?: string;
    },
  ): Promise<SendOutcome> {
    if (this.isHeld(options))
      return { success: false, error: 'Message held by Command Center' };
    const files = options?.files;
    const images = options?.images;
    const effort = options?.effort;
    let activeTabId = options?.tabId ?? this.tabManager.activeTabId();
    let consumedPreamble: string | null = null;
    let revertUnboundProvider: (() => void) | undefined;
    if (activeTabId && this.isStartPending(activeTabId)) {
      return options?.idleOnly
        ? { success: false, turnInFlight: true }
        : { success: false, error: 'Chat is still starting' };
    }
    if (activeTabId && this.isInitialStartPending(activeTabId)) {
      if (options?.idleOnly) {
        return { success: false, turnInFlight: true };
      }
      const bridge = this.followUpBridge.current;
      if (bridge) {
        return this.enqueueFollowUpSend(activeTabId, content, options, bridge);
      }
      return {
        success: false,
        error: 'Chat is still starting',
        keepDraft: true,
      };
    }
    let trackedTabId: string | null = activeTabId ?? null;
    if (trackedTabId) {
      this.beginInitialStart(trackedTabId);
    }
    try {
      const ready = await this.waitForServices(5000);
      if (!ready) {
        console.error(
          '[MessageSender] startNewConversation: Services initialization timeout',
        );
        if (trackedTabId) {
          this.pendingInitialStarts.delete(trackedTabId);
          this.abandonHeldStart(trackedTabId, {
            error: 'Services initialization timeout',
          });
          this.notifyStartAbandoned(trackedTabId);
        }
        return { success: false, error: 'Services initialization timeout' };
      }

      if (!this.claudeRpcService || !this.vscodeService) {
        console.error(
          '[MessageSender] Services not available after initialization',
        );
        if (trackedTabId) {
          this.pendingInitialStarts.delete(trackedTabId);
          this.abandonHeldStart(trackedTabId, {
            error: 'Services not available',
          });
          this.notifyStartAbandoned(trackedTabId);
        }
        return { success: false, error: 'Services not available' };
      }
      const workspacePath =
        options?.workspacePath ??
        // The user can leave the workspace before a voice send of this tab runs.
        this.backgroundWorkspaceOf(activeTabId) ??
        this.vscodeService.config().workspaceRoot;
      if (!activeTabId) {
        activeTabId = this.tabManager.createTab();
        this.tabManager.switchTab(activeTabId);
        trackedTabId = activeTabId;
        this.beginInitialStart(trackedTabId);
      }
      // Workspace-aware for the same reason as `continueConversation` below
      // (TASK_2026_382 W4).
      const activeTab =
        this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab ??
        this.tabManager.activeTab();
      if (this.isHeld(options)) {
        this.pendingInitialStarts.delete(activeTabId);
        this.abandonHeldStart(activeTabId, {
          error: 'Message held by Command Center',
        });
        this.notifyStartAbandoned(activeTabId);
        return { success: false, error: 'Message held by Command Center' };
      }
      const sessionId =
        this.headSessionForTab(activeTab?.id) ?? this.generateId();
      // Give THIS conversation a clean node-map slate — scoped to its own
      // session id. A global `clearNodeMaps()` would also erase the agent/tool
      // node tracking for a session streaming in a BACKGROUND workspace (the
      // maps are a global singleton), cross-contaminating an unrelated
      // workspace. Scoping to `sessionId` avoids that while still resetting this
      // conversation (TASK_2026_154 Wave 2 revision).
      this.sessionManager.clearNodeMaps(sessionId);
      const currentName = activeTab?.name;
      const autoName =
        activeTab?.titleOrigin !== 'default' && currentName
          ? currentName
          : deriveSessionTitle(content) || currentName || 'New Chat';
      const ptahCliId = this.ptahCliState.selectedAgentId() ?? undefined;
      this.tabManager.applyNewConversationStreaming(activeTabId);
      const initialStart = this.pendingInitialStarts.get(activeTabId);
      if (initialStart) initialStart.sawStreaming = true;
      // Delegate first follows the provider this start runs on.
      let delegateFirstProvider = this.delegateFirstProviderOf(activeTab);
      // A tab without a bound session takes the provider of THIS start, even
      // when it still carries one from a detached or failed earlier start
      // (e.g. a missing Codex session file followed by a Claude send).
      if (!activeTab?.claudeSessionId) {
        const previousProviderId = activeTab?.providerId;
        const startProviderId = this.startProviderOf(activeTabId);
        delegateFirstProvider = startProviderId ?? null;
        const boundTabId = activeTabId;
        if (startProviderId !== previousProviderId) {
          this.tabManager.setTabProvider?.(boundTabId, startProviderId);
          revertUnboundProvider = () => {
            if (
              !this.tabManager.findTabByIdAcrossWorkspaces(boundTabId)?.tab
                .claudeSessionId
            ) {
              this.tabManager.setTabProvider?.(boundTabId, previousProviderId);
            }
          };
        }
      }
      const userTextOnly = isCustomAcp(delegateFirstProvider);
      this.tabManager.markTabStreaming(activeTabId);
      this.sessionManager.setSessionId(sessionId); // Default to 'draft' state
      this.sessionManager.setStatus('streaming'); // Start streaming status so UI shows content
      // Hidden preamble (e.g. Tribunal council framing) is prepended to the
      // BACKEND prompt only; the visible bubble stays the user's plain text.
      // A custom ACP agent never gets it (`promptFields`), but a failed start
      // still restores it for a start on another provider.
      const firstMessagePreamble =
        this.tabManager.consumeFirstMessagePreamble(activeTabId);
      consumedPreamble = firstMessagePreamble;
      const backendPrompt = firstMessagePreamble
        ? `${firstMessagePreamble}\n\n${content}`
        : content;
      const userMessage = createExecutionChatMessage({
        id: this.generateId(),
        role: 'user',
        rawContent: content,
        files,
        ...(images && images.length > 0 ? { imageCount: images.length } : {}),
      });
      this.delivery.markSending(userMessage.id);
      this.tabManager.appendUserMessageAndResetStreaming(activeTabId, [
        ...(activeTab?.messages ?? []),
        userMessage,
      ]);
      const effectiveModel = this.modelForTab(activeTab);
      const effectiveEffort = this.resolveEffort(effort, activeTab);
      const sessionRole = activeTab && commandCenterSessionRoleFor(activeTab);
      const systemPrompt = activeTab
        ? sessionPersonaFor(activeTab, delegateFirstProvider)
        : undefined;
      const delegateFirst =
        activeTab && chatDelegateFirstModeFor(activeTab, delegateFirstProvider);
      const abortSignal = this.wireAbortDispatch(activeTabId);
      const folderKey = this.folderUnavailable.key(activeTabId);
      const narration = this.narration.stamp(
        activeTabId,
        content,
        options?.origin,
      );
      const result = await this.claudeRpcService.call(
        'chat:start',
        {
          ...(sessionRole ? { sessionRole } : {}),
          ...(delegateFirst ? { delegateFirst } : {}),
          ...this.questionCardsField(activeTab),
          ...this.promptFields(
            content,
            narration.apply(backendPrompt),
            activeTab,
            userTextOnly,
            options,
          ),
          tabId: activeTabId, // Frontend correlation ID
          clientMessageId: userMessage.id,
          name: autoName, // Send message-derived name to backend (not stale activeTab reference)
          ...(workspacePath ? { workspacePath } : {}),
          ptahCliId, // Route to Ptah CLI agent adapter
          // Electron's transcript renders `ptah-ui` fences as live surfaces;
          // VS Code sends no key at all (TASK_2026_610 comp. 11).
          ...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),
          options: {
            ...(effectiveModel ? { model: effectiveModel } : {}),
            ...(files ? { files } : {}),
            ...(images && images.length > 0 ? { images } : {}),
            ...(effectiveEffort ? { effort: effectiveEffort } : {}),
            ...(systemPrompt ? { systemPrompt } : {}),
          },
        },
        { signal: abortSignal },
      );
      this.recordRoleEnforcement(activeTabId, result.data?.sessionRoleEnforced);
      if (!userTextOnly && result.success && result.data?.success)
        narration.accepted(userMessage.id);
      if (
        result.success &&
        result.data?.success &&
        activeTab?.commandCenterOrigin
      ) {
        this.tabManager.setCommandCenterRolePending(activeTabId, false);
      }

      if (result.error === 'RPC timeout: chat:start') {
        this.pendingInitialStarts.delete(activeTabId);
        if (this.tabManager.findTabByIdAcrossWorkspaces(activeTabId))
          this.holdTimedOutStart(activeTabId, consumedPreamble, userMessage.id);
        return { success: false, error: 'Chat is still starting' };
      }

      if (result.data?.cancelled === true) {
        revertUnboundProvider?.();
        if (consumedPreamble) {
          this.tabManager.setFirstMessagePreamble(
            activeTabId,
            consumedPreamble,
          );
        }
        this.tabManager.markLoaded(activeTabId);
        this.tabManager.markTabIdle(activeTabId);
        this.tabManager.setLastTerminalReason(
          activeTabId,
          activeTab?.lastTerminalReason ?? null,
        );
        this.sessionManager.setStatus('loaded');
        this.pendingInitialStarts.delete(activeTabId);
        this.abandonHeldStart(activeTabId, { cancelled: true });
        this.notifyStartAbandoned(activeTabId);
        return { success: false, cancelled: true };
      }
      const authFailed = this.handleAuthRequired(result);
      if (!result.success || authFailed || result.data?.success === false) {
        revertUnboundProvider?.();
        if (consumedPreamble) {
          this.tabManager.setFirstMessagePreamble(
            activeTabId,
            consumedPreamble,
          );
        }
        this.tabManager.markLoaded(activeTabId);
        // `markLoaded` writes `status` alone; the spinner/send-vs-queue set is a
        // separate store that only `markTabIdle` or a backend `turn_state`
        // clears. This turn never created a broadcaster, so no `turn_state` and
        // no CHAT_ERROR will ever arrive to repair it — the optimistic
        // `markTabStreaming` above must undo itself here, as
        // `continueConversation` already does (TASK_2026_360).
        this.tabManager.markTabIdle(activeTabId);
        this.sessionManager.setStatus('loaded');
        this.sessionManager.failSession();
        if (
          (result.data?.errorCode ?? result.errorCode) ===
          SESSION_FOLDER_UNAVAILABLE_CODE
        ) {
          this.withdrawRefusedPrompt(
            activeTabId,
            userMessage.id,
            activeTab?.status ?? null,
          );
          const message = this.sendFailureMessage(
            result,
            SESSION_FOLDER_UNAVAILABLE_TEXT,
          );
          this.pendingInitialStarts.delete(activeTabId);
          this.abandonHeldStart(activeTabId, { error: message });
          this.notifyStartAbandoned(activeTabId);
          return this.folderFailure(
            activeTabId,
            folderKey,
            message,
            result.data?.attachmentsNeverAdmitted,
          );
        }
        console.error(
          '[MessageSender] Failed to start chat:',
          result.data?.error ?? result.error,
        );
        if (
          result.errorCode === 'SESSION_ENDED' ||
          result.data?.errorCode === 'SESSION_ENDED' ||
          this.isNativeRuntimeFailure(
            result.errorCode ?? result.data?.errorCode,
          )
        ) {
          this.tabManager.setLastTerminalReason(activeTabId, 'api_error');
        }
        const errorMessage = this.sendFailureMessage(
          result,
          'Failed to start chat',
        );
        this.pendingInitialStarts.delete(activeTabId);
        this.abandonHeldStart(activeTabId, { error: errorMessage });
        this.notifyStartAbandoned(activeTabId);
        // Structural failure: transport succeeded but the backend rejected the
        // turn. Signal it so the Start-flow bridge does not treat it as a
        // started session (F-D2). Callers ignoring the return are unaffected.
        return {
          success: false,
          error: errorMessage,
        };
      }
      if (result.data?.settled === true) {
        revertUnboundProvider?.();
      }
      this.delivery.markAccepted(userMessage.id);
      this.folderUnavailable.clear(activeTabId, folderKey);
      const boundSessionId =
        this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab
          .claudeSessionId;
      if (boundSessionId) {
        this.pendingInitialStarts.delete(activeTabId);
      } else if (result.data?.settled === true) {
        this.pendingInitialStarts.delete(activeTabId);
        this.abandonHeldStart(activeTabId, {
          error: 'Chat session did not start',
        });
        this.notifyStartAbandoned(activeTabId);
      } else {
        const current = this.pendingInitialStarts.get(activeTabId);
        this.pendingInitialStarts.set(activeTabId, {
          inFlight: false,
          awaitingBind: true,
          sawStreaming: current?.sawStreaming ?? true,
        });
        this.bumpPendingStarts();
      }
      return { success: true };
    } catch (error) {
      // degradation-audit: reported — log the failed start, restore tab state and return a failed send.
      console.error('[MessageSender] Failed to start new conversation:', error);

      if (activeTabId) {
        revertUnboundProvider?.();
        if (consumedPreamble) {
          this.tabManager.setFirstMessagePreamble(
            activeTabId,
            consumedPreamble,
          );
        }
        this.tabManager.markLoaded(activeTabId);
        // Same reason as the structural exit above: a throw before the stream
        // starts (e.g. AuthRequiredError out of startChatSession) leaves nothing
        // downstream able to clear the optimistic streaming flag
        // (TASK_2026_360).
        this.tabManager.markTabIdle(activeTabId);
        this.pendingInitialStarts.delete(activeTabId);
        this.abandonHeldStart(activeTabId, {
          error: error instanceof Error ? error.message : String(error),
        });
        this.notifyStartAbandoned(activeTabId);
      }
      this.sessionManager.setStatus('loaded');
      this.sessionManager.failSession();

      throw error;
    }
  }

  /**
   * Continue an existing conversation with Claude
   *
   * Extracted from ConversationService.continueConversation()
   * Uses the current session ID and calls chat:continue with --resume flag
   *
   * @param content - Message content
   * @param sessionId - Existing session ID
   * @param options - Optional send options (files, images, effort)
   */
  private async continueConversation(
    content: string,
    sessionId: SessionId,
    options?: SendMessageOptions & {
      ownerToken?: string;
      idleOnly?: boolean;
      readonly commandCenterStatusContext?: string;
    },
  ): Promise<SendOutcome> {
    if (this.isHeld(options))
      return { success: false, error: 'Message held by Command Center' };
    const activeTabId = options?.tabId ?? this.tabManager.activeTabId();
    const abortSignal = activeTabId
      ? this.wireAbortDispatch(activeTabId)
      : undefined;
    return this.runContinueConversation(
      content,
      sessionId,
      options,
      abortSignal,
    );
  }

  /**
   * Hand a follow-up to the backend queue of its captured session
   * (TASK_2026_884): `chat:continue` with `queueIntent: 'next-turn'`. The
   * backend holds it and admits it as the next turn of exactly `sessionId`,
   * whether or not any view shows the tab. Writes nothing to the tab: no
   * bubble, no status, no abort controller. The caller (`FollowUpQueueService`)
   * shows the item in the composer queue and appends the bubble on delivery.
   *
   * Never resolves the active tab: `tabId` and `sessionId` are the ones the
   * caller captured when the user typed the message.
   */
  async submitQueuedFollowUp(input: {
    readonly content: string;
    readonly sessionId: SessionId;
    readonly tabId: string;
    readonly clientMessageId: string;
    readonly options?: SendMessageOptions & {
      readonly commandCenterStatusContext?: string;
      readonly ownerToken?: string;
    };
  }): Promise<RpcResult<ChatContinueResult>> {
    const { content, sessionId, tabId, clientMessageId, options } = input;
    if (this.isHeld({ tabId, ownerToken: options?.ownerToken })) {
      return new RpcResult<ChatContinueResult>(
        false,
        { success: false, sessionId, attachmentsNeverAdmitted: true },
        'Message held by Command Center',
      );
    }
    if (this.isMovingToNewChat(tabId)) {
      return new RpcResult<ChatContinueResult>(
        false,
        { success: false, sessionId, attachmentsNeverAdmitted: true },
        CARRY_OVER_BUSY_TEXT,
      );
    }
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    const issue = this.folderUnavailable.forTab(tabId);
    if (issue && tab?.claudeSessionId === sessionId) {
      return new RpcResult<ChatContinueResult>(
        false,
        { success: false, sessionId, attachmentsNeverAdmitted: true },
        issue,
        SESSION_FOLDER_UNAVAILABLE_CODE,
      );
    }
    const folderKey = this.folderUnavailable.key(tabId);
    // The bot record decides model, effort, prompt and role of a bot turn.
    const chatTab = tab?.bot ? null : tab;
    const effectiveModel = chatTab && this.modelForTab(chatTab);
    const effectiveEffort =
      chatTab && this.resolveEffort(options?.effort, chatTab);
    const delegateFirstProvider = this.delegateFirstProviderOf(chatTab);
    const systemPrompt =
      chatTab && sessionPersonaFor(chatTab, delegateFirstProvider);
    const sessionRole = chatTab && commandCenterSessionRoleFor(chatTab);
    const delegateFirst =
      chatTab && chatDelegateFirstModeFor(chatTab, delegateFirstProvider);
    const images = options?.images;
    const userTextOnly = this.sendsUserTextOnly(tab);
    const narration = this.narration.stampQueued(
      clientMessageId,
      tabId,
      content,
      options?.origin,
    );
    // The queue chose the id at enqueue time. A later send of identical text
    // while the entry is held must not change the id used by its controls.
    const botRetry = tab?.bot
      ? this.unconfirmedBotSubmission(tabId, content, options)
      : undefined;
    const attempt = this.claudeRpcService.call('chat:continue', {
      ...(sessionRole ? { sessionRole } : {}),
      ...(delegateFirst ? { delegateFirst } : {}),
      ...this.questionCardsField(chatTab),
      ...this.promptFields(
        content,
        narration.apply(content),
        tab,
        userTextOnly,
        options,
      ),
      sessionId,
      tabId,
      clientMessageId,
      queueIntent: 'next-turn',
      ...(options?.voice ? { voice: true as const } : {}),
      name: tab?.name,
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),
      ...(effectiveModel ? { model: effectiveModel } : {}),
      files: options?.files ?? [],
      ...(images && images.length > 0 ? { images } : {}),
      ...(effectiveEffort ? { effort: effectiveEffort } : {}),
    });
    const result = await (botRetry?.id === clientMessageId
      ? this.trackBotSubmission(botRetry, attempt)
      : attempt);
    this.recordContinueRole(tabId, result, content);
    this.bindBotSession(tabId, result.data?.sessionId);
    if (!userTextOnly && result.success && result.data?.success)
      narration.accepted(clientMessageId);
    if (tab?.claudeSessionId === sessionId) {
      if (
        (result.data?.errorCode ?? result.errorCode) ===
        SESSION_FOLDER_UNAVAILABLE_CODE
      ) {
        this.folderUnavailable.mark(
          tabId,
          folderKey,
          this.sendFailureMessage(result, SESSION_FOLDER_UNAVAILABLE_TEXT),
        );
      } else if (result.success && result.data?.success) {
        this.folderUnavailable.clear(tabId, folderKey);
      }
    }
    return result;
  }

  /** The first turn of a bot tab reveals its session in the reply. */
  private bindBotSession(tabId: string, value: SessionId | undefined): void {
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (!tab?.bot || tab.claudeSessionId) return;
    const sessionId = SessionId.safeParse(value);
    if (sessionId) this.tabManager.attachSession(tabId, sessionId);
  }

  private recordContinueRole(
    tabId: string,
    result: RpcResult<ChatContinueResult>,
    prompt: string,
  ): void {
    this.recordRoleEnforcement(tabId, result.data?.sessionRoleEnforced);
    if (!result.success || !result.data?.success) return;
    const pending = result.data.sessionRolePending === true;
    // A slash command can succeed without replacing the live query.
    if (!pending && prompt.trimStart().startsWith('/')) return;
    if (
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab
        ?.commandCenterOrigin
    ) {
      this.tabManager.setCommandCenterRolePending(tabId, pending);
    }
  }

  private recordRoleEnforcement(tabId: string, enforced?: boolean): void {
    if (typeof enforced === 'boolean') {
      this.tabManager.setCommandCenterRoleUnenforced(tabId, !enforced);
    }
  }

  /**
   * `questionCards` for a New Project wizard tab: `'page'` on a host with the
   * project page, `'cards'` on a host without it. Sent on the start and on every continue, because the flag
   * lives in the in-memory session config that a resume rebuilds.
   */
  private questionCardsField(
    tab: Pick<TabState, 'workflow'> | null | undefined,
  ): { questionCards?: 'page' | 'cards' } {
    const questionCards = questionCardsFor(tab, this.pageHostAvailable());
    return questionCards ? { questionCards } : {};
  }

  /**
   * The prompt of a send, with what Ptah adds to it: `backendPrompt` carries
   * the preamble and the narration. With `userTextOnly` none of it is sent.
   */
  private promptFields(
    content: string,
    backendPrompt: string,
    tab: Parameters<typeof commandCenterPersonaFor>[0] | null | undefined,
    userTextOnly: boolean,
    options?: SendMessageOptions & {
      readonly commandCenterStatusContext?: string;
    },
  ): ChatPromptProvenance & { prompt: string } {
    const prompt = userTextOnly
      ? content
      : this.withCommandCenterStatus(
          backendPrompt,
          tab,
          options?.commandCenterStatusContext,
        );
    if (options?.origin) return { prompt, origin: options.origin };
    const authoredText = options?.authoredText ?? content;
    return authoredText === prompt ? { prompt } : { prompt, authoredText };
  }

  /**
   * The backend prompt of a send, with this send's Command Center status
   * context appended in a `<system-reminder>` block. The block goes last so a
   * leading `/` still reads as a slash command, and the bubble strips it.
   * Any literal reminder tag inside the context is defused so it cannot end
   * the block early. Any other tab, or no context, gets the prompt unchanged.
   */
  private withCommandCenterStatus(
    prompt: string,
    tab: Parameters<typeof commandCenterPersonaFor>[0] | null | undefined,
    statusContext: string | undefined,
  ): string {
    if (!tab || !commandCenterPersonaFor(tab)) return prompt;
    const context = statusContext
      ?.replace(/<(\/?)system-reminder>/gi, '<$1system_reminder>')
      .trim();
    if (!context) return prompt;
    return `${prompt}\n\n<system-reminder>\n${context}\n</system-reminder>`;
  }

  sendBudgetAdvisory(
    content: string,
    tabId: string,
    sessionId: SessionId,
    checkBudgetAdvisory: () => Promise<boolean>,
  ): Promise<SendOutcome> {
    return this.runContinueConversation(
      this.validator.sanitize(content),
      sessionId,
      { tabId, idleOnly: true, checkBudgetAdvisory, origin: 'generated' },
      undefined,
    );
  }

  /**
   * Body of `continueConversation`. The caller resolves the `AbortSignal`
   * (or `undefined`) and passes it in, keeping the abort-wiring policy out of
   * the continue-conversation logic.
   */
  private async runContinueConversation(
    content: string,
    sessionId: SessionId,
    options:
      | (SendMessageOptions & {
          ownerToken?: string;
          idleOnly?: boolean;
          checkBudgetAdvisory?: () => Promise<boolean>;
          readonly commandCenterStatusContext?: string;
        })
      | undefined,
    abortSignal: AbortSignal | undefined,
  ): Promise<SendOutcome> {
    const files = options?.files;
    const images = options?.images;
    const effort = options?.effort;
    const activeTabId = options?.tabId ?? this.tabManager.activeTabId();
    const bot = activeTabId
      ? this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab.bot
      : null;
    const isBotRollover = !!bot && content.trim() === BOT_ROLLOVER_COMMAND;
    if (
      options?.checkBudgetAdvisory &&
      this.folderUnavailable.forTab(activeTabId)
    ) {
      return { success: false, advisoryDeferred: true };
    }
    /** Set once the bubble + boundary are written, so every failure exit after it rolls back. */
    let sentPromptId: string | null = null;
    // Capture before the first await; the dispatch marker is synchronous.
    const queuedCommand = activeTabId
      ? this.followUpBridge.current?.isSendingCommand(activeTabId) === true
      : false;
    let directContinueTracked = false;
    const flight: DirectContinueFlight =
      activeTabId && this.stoppingContinueTabs.has(activeTabId)
        ? { cancelled: 'stop' }
        : {};
    const releaseDirectContinue = (pump = true): void => {
      if (!directContinueTracked || !activeTabId) return;
      directContinueTracked = false;
      this.endDirectContinue(activeTabId, flight, pump);
    };
    let previousTabStatus: SessionStatus | null = null;
    // `/rollover` is a command to the bot, not a message of its transcript.
    const undoPrompt = (tabId: string, messageId: string): void =>
      isBotRollover
        ? this.withdrawRefusedPrompt(tabId, messageId, previousTabStatus)
        : this.rollBackUnsentPrompt(tabId, messageId);
    // A refused `/rollover` can leave a turn of the bot running, so the tab
    // keeps the status that `undoPrompt` restored, and with it the Stop.
    const settleFailedTab = (tabId: string): void => {
      if (isBotRollover) return;
      this.tabManager.markLoaded(tabId);
      this.tabManager.markTabIdle(tabId);
      this.sessionManager.setStatus('loaded');
    };
    const cancelledOutcome = (
      errorText?: string,
      attachmentsNeverAdmitted = true,
    ): SendOutcome => {
      const bridge =
        !queuedCommand && !options?.idleOnly && activeTabId
          ? this.followUpBridge.current
          : undefined;
      const restored = Boolean(bridge?.restoreCancelledDirectContinue);
      if (restored && activeTabId) {
        bridge?.restoreCancelledDirectContinue?.(activeTabId, content, options);
      }
      const restoredFields = restored ? { draftAlreadyRestored: true } : {};
      const admissionFields = attachmentsNeverAdmitted
        ? { attachmentsNeverAdmitted: true as const }
        : {};
      const draftFields = options?.idleOnly ? { keepDraft: true } : {};
      if (flight.cancelled === 'stop') {
        return {
          success: false,
          cancelled: true,
          ...draftFields,
          ...restoredFields,
          ...admissionFields,
        };
      }
      return {
        success: false,
        error: errorText ?? 'Failed to continue chat',
        ...draftFields,
        ...restoredFields,
        ...admissionFields,
      };
    };
    if (activeTabId) {
      this.beginDirectContinue(activeTabId, flight);
      directContinueTracked = true;
    }
    try {
      const ready = await this.waitForServices(5000);
      if (!ready) {
        console.error(
          '[MessageSender] continueConversation: Services initialization timeout',
        );
        return { success: false, error: 'Services initialization timeout' };
      }

      if (!this.claudeRpcService || !this.vscodeService) {
        console.error(
          '[MessageSender] Services not available after initialization',
        );
        return { success: false, error: 'Services not available' };
      }
      // A tab parked in a background workspace (review feedback, a queue flush
      // after its turn ends) owns a session that lives under THAT workspace;
      // validating it against the active root misses the session file and
      // detaches the tab into a fresh conversation in the wrong folder.
      const cachedWorkspacePath =
        bot?.workspaceRoot ??
        this.backgroundWorkspaceOf(activeTabId) ??
        this.vscodeService.config().workspaceRoot;
      let resolvedWorkspacePath = cachedWorkspacePath;

      if (!resolvedWorkspacePath) {
        try {
          const info = await this.claudeRpcService.call(
            'workspace:getInfo',
            {},
          );
          if (info.success && info.data) {
            resolvedWorkspacePath =
              info.data.activeFolder ?? info.data.folders[0] ?? '';
          }
        } catch (error) {
          // degradation-audit: reported — log workspace lookup failure; admission still validates the recovered path.
          console.warn(
            '[MessageSender] workspace:getInfo failed during continueConversation race recovery',
            error,
          );
        }
      }

      // The host resolves a bot's session itself, and a bot tab must never fall
      // back to an ordinary new chat.
      if (resolvedWorkspacePath && !bot) {
        const validationResult = await this.validateSessionExists(
          sessionId,
          resolvedWorkspacePath,
        );

        if (!validationResult.exists) {
          if (flight.cancelled) return cancelledOutcome();
          if (options?.checkBudgetAdvisory)
            return { success: false, advisoryDeferred: true };
          // Before the detach: the switch still needs the old chat's session.
          if (activeTabId && this.isMovingToNewChat(activeTabId))
            return CARRY_OVER_REFUSED;
          console.warn(
            `[MessageSender] Session ${sessionId} file not found on disk - starting new session instead`,
            { sessionId },
          );

          if (activeTabId) {
            this.tabManager.detachSessionAndMarkLoaded(activeTabId);
          }

          releaseDirectContinue(false);
          return this.startNewConversation(content, options);
        }
      }

      if (!activeTabId) {
        if (options?.checkBudgetAdvisory)
          return { success: false, advisoryDeferred: true };
        console.warn(
          '[MessageSender] No active tab for continuing conversation — starting new',
        );
        releaseDirectContinue(false);
        return this.startNewConversation(content, options);
      }

      // The advisory can spend time resolving the workspace and validating the
      // transcript. Recheck ownership and work before writing the bubble or
      // replacing the tab's abort controller.
      if (options?.checkBudgetAdvisory) {
        if (
          !(await options.checkBudgetAdvisory()) ||
          this.isMovingToNewChat(activeTabId) ||
          this.isHeld(options) ||
          this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab
            .claudeSessionId !== sessionId
        ) {
          return { success: false, advisoryDeferred: true };
        }
        abortSignal = this.wireAbortDispatch(activeTabId);
      }

      // Workspace-aware (TASK_2026_382 W4). `setMessages` below writes the
      // resolved tab's message array back onto `activeTabId`; resolving against
      // the active-workspace `tabs()` only meant a background tab had the
      // ACTIVE tab's transcript stamped over it.
      const activeTab =
        this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab ??
        this.tabManager.activeTab();
      if (this.isHeld(options))
        return { success: false, error: 'Message held by Command Center' };
      // A carry-over may have started on this tab during the awaits above.
      if (this.isMovingToNewChat(activeTabId)) return CARRY_OVER_REFUSED;
      // `/compact` on a chat of another provider continues it in a new chat
      // on the active provider (decisions.md rows 20, 22). Every other result
      // runs today's `/compact` below, unchanged, so its refusal is too.
      if (!bot && resolvedWorkspacePath && isCompactCommand(content)) {
        const carried = await this.tryCompactCarryOver(
          sessionId,
          activeTabId,
          resolvedWorkspacePath,
          activeTab,
        );
        if (carried) return carried;
        if (this.isHeld(options))
          return {
            success: false,
            error: 'Message held by Command Center.',
            keepDraft: true,
            attachmentsNeverAdmitted: true,
          };
        // A switch may have started during that check.
        if (this.isMovingToNewChat(activeTabId)) return CARRY_OVER_REFUSED;
      }
      if (flight.cancelled) return cancelledOutcome();
      const folderKey = this.folderUnavailable.key(activeTabId);
      previousTabStatus = activeTab?.status ?? null;
      this.sessionManager.setStatus('resuming');
      this.tabManager.markResuming(activeTabId);
      const userMessage = createExecutionChatMessage({
        id: this.generateId(),
        role: 'user',
        rawContent: content,
        files,
        ...(images && images.length > 0 ? { imageCount: images.length } : {}),
        // An unbound bot tab sends its tab id, which is not a session.
        ...(bot && !activeTab?.claudeSessionId ? {} : { sessionId }),
      });
      this.delivery.markSending(userMessage.id);
      this.tabManager.setMessages(activeTabId, [
        ...(activeTab?.messages ?? []),
        userMessage,
      ]);
      this.streamingHandler.recordUserPromptBoundary(activeTabId, userMessage);
      sentPromptId = userMessage.id;
      // The bot record decides model, effort, prompt and role of a bot turn.
      const chatTab = bot ? null : activeTab;
      const effectiveModel = bot ? undefined : this.modelForTab(chatTab);
      const effectiveEffort = bot
        ? undefined
        : this.resolveEffort(effort, chatTab);
      const sessionRole = chatTab && commandCenterSessionRoleFor(chatTab);
      const delegateFirstProvider = this.delegateFirstProviderOf(chatTab);
      const systemPrompt = chatTab
        ? sessionPersonaFor(chatTab, delegateFirstProvider)
        : undefined;
      const delegateFirst =
        chatTab && chatDelegateFirstModeFor(chatTab, delegateFirstProvider);
      const userTextOnly = this.sendsUserTextOnly(activeTab);
      const narration = this.narration.stamp(
        activeTabId,
        content,
        options?.origin,
      );
      const submission = bot
        ? this.beginBotSubmission(activeTabId, content, options)
        : undefined;
      const attempt = this.claudeRpcService.call(
        'chat:continue',
        {
          ...(sessionRole ? { sessionRole } : {}),
          ...(delegateFirst ? { delegateFirst } : {}),
          ...this.questionCardsField(chatTab),
          ...this.promptFields(
            content,
            narration.apply(content),
            activeTab,
            userTextOnly,
            options,
          ),
          ...(options?.voice ? { voice: true as const } : {}),
          sessionId,
          tabId: activeTabId, // For event routing
          clientMessageId: submission?.id ?? userMessage.id,
          name: activeTab?.name, // Send session name (support late naming)
          ...(systemPrompt ? { systemPrompt } : {}),
          ...(resolvedWorkspacePath
            ? { workspacePath: resolvedWorkspacePath }
            : {}),
          // Re-sent on every continue: the fence flag lives in the
          // in-memory session config (TASK_2026_610 comp. 11, L-820).
          ...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          files: files ?? [],
          ...(images && images.length > 0 ? { images } : {}),
          ...(effectiveEffort ? { effort: effectiveEffort } : {}),
          // Idle-only (the dispatcher's sends): a turn the renderer did not
          // see as running refuses the send (TURN_IN_FLIGHT) instead of
          // holding it unseen. Direct callers keep the backend hold.
          ...(options?.idleOnly ? { admission: 'require-idle' as const } : {}),
        },
        {
          signal: abortSignal,
          ...(isBotRollover ? { timeout: BOT_ROLLOVER_RPC_TIMEOUT_MS } : {}),
        },
      );
      const result = await (submission
        ? this.trackBotSubmission(submission, attempt)
        : attempt);
      this.recordContinueRole(activeTabId, result, content);
      // After a rollover the session in the reply belongs to the next bot tab.
      if (bot && !isBotRollover)
        this.bindBotSession(activeTabId, result.data?.sessionId);
      if (!userTextOnly && result.success && result.data?.success)
        narration.accepted(userMessage.id);

      // The tab was wiped to a fresh chat while this continue was in flight:
      // `/clear` resets it on its CHAT_COMPLETE before the RPC answers, which
      // aborts the call with `tab-reset`. The transcript this send wrote to no
      // longer exists, so nothing of the tab is touched and no delivery
      // failure is shown on the fresh chat. Any other abort still fails below.
      if (
        abortSignal?.aborted &&
        abortSignal.reason === ABORT_REASON_TAB_RESET
      ) {
        this.sessionManager.setStatus('loaded');
        return { success: true, settled: true };
      }

      const errorCode = result.data?.errorCode ?? result.errorCode;
      const attachmentAdmission =
        result.data?.success === false &&
        result.data.attachmentsNeverAdmitted === true
          ? { attachmentsNeverAdmitted: true as const }
          : {};
      if (
        errorCode === 'TURN_IN_FLIGHT' ||
        errorCode === 'CODEX_BUSY' ||
        errorCode === 'PROVIDER_SESSION_BUSY' ||
        errorCode === 'HANDOFF_WORK_RUNNING'
      ) {
        this.withdrawRefusedPrompt(
          activeTabId,
          userMessage.id,
          previousTabStatus,
        );
        if (flight.cancelled) {
          return cancelledOutcome(
            this.sendFailureMessage(result, 'Failed to continue chat'),
            attachmentAdmission.attachmentsNeverAdmitted === true,
          );
        }
        if (errorCode === 'HANDOFF_WORK_RUNNING') {
          return {
            success: false,
            ...attachmentAdmission,
            errorCode,
            error: this.sendFailureMessage(result, 'Failed to continue chat'),
          };
        }
        const isSlashCommand = SLASH_COMMAND.test(content.trim());
        const bridge = this.followUpBridge.current;
        if (
          !options?.idleOnly &&
          !options?.checkBudgetAdvisory &&
          !isSlashCommand &&
          bridge
        ) {
          releaseDirectContinue(false);
          return this.enqueueFollowUpSend(
            activeTabId,
            content,
            options,
            bridge,
            { atHead: true },
          );
        }
        if (!options?.idleOnly && isSlashCommand) {
          // The refused bubble was removed above. Direct callers keep their
          // draft; the held-command dispatcher restores it with attachments.
          return errorCode === 'TURN_IN_FLIGHT'
            ? {
                success: false,
                ...attachmentAdmission,
                turnInFlight: true,
                keepDraft: true,
                errorCode,
                error: this.sendFailureMessage(result, 'The turn is busy.'),
              }
            : {
                success: false,
                ...attachmentAdmission,
                keepDraft: true,
                errorCode,
                error: this.sendFailureMessage(
                  result,
                  'Failed to continue chat',
                ),
              };
        }
        return { success: false, ...attachmentAdmission, turnInFlight: true };
      }

      if (result.data?.cancelled === true) {
        undoPrompt(activeTabId, userMessage.id);
        this.tabManager.markLoaded(activeTabId);
        this.tabManager.markTabIdle(activeTabId);
        this.sessionManager.setStatus('loaded');
        return { success: false, ...attachmentAdmission, cancelled: true };
      }
      if (
        result.data?.settled === true &&
        (result.errorCode ?? result.data.errorCode) === 'CODEX_RUNTIME_FAILED'
      ) {
        this.streamingHandler.removeUserPromptBoundary(
          activeTabId,
          userMessage.id,
        );
        // CHAT_ERROR already owns the terminal state and error message.
        return {
          success: false,
          ...attachmentAdmission,
          errorAlreadyShown: true,
        };
      }
      const authFailed = this.handleAuthRequired(
        result,
        // A bot conversation cannot be carried over, so it gets no offer.
        resolvedWorkspacePath && !bot
          ? {
              sessionId,
              tabId: activeTabId,
              workspacePath: resolvedWorkspacePath,
            }
          : undefined,
      );
      if (errorCode === SESSION_FOLDER_UNAVAILABLE_CODE) {
        const message = this.sendFailureMessage(
          result,
          SESSION_FOLDER_UNAVAILABLE_TEXT,
        );
        this.withdrawRefusedPrompt(
          activeTabId,
          userMessage.id,
          previousTabStatus,
        );
        this.tabManager.markTabIdle(activeTabId);
        return this.folderFailure(
          activeTabId,
          folderKey,
          message,
          result.data?.attachmentsNeverAdmitted,
        );
      }
      if (!result.success || authFailed || result.data?.success === false) {
        console.error(
          '[MessageSender] Failed to continue chat:',
          result.data?.error ?? result.error,
        );
        // The notice offers a fresh start in this tab, which a bot tab refuses.
        if (!bot) {
          this.resumeNotice.flagIfResumeFailed(
            result.errorCode ?? result.data?.errorCode,
            activeTabId,
            sessionId,
          );
        }
        const failedTab =
          this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)?.tab;
        if (failedTab) {
          this.usageLimits.recordFailure(
            failedTab,
            result.data?.error ?? result.error,
          );
        }
        undoPrompt(activeTabId, userMessage.id);
        settleFailedTab(activeTabId);
        if (flight.cancelled === 'stop') {
          return {
            success: false,
            ...attachmentAdmission,
            cancelled: true,
            ...(options?.idleOnly ? { keepDraft: true } : {}),
          };
        }
        return {
          success: false,
          ...attachmentAdmission,
          error: this.sendFailureMessage(result, 'Failed to continue chat'),
        };
      }
      this.delivery.markAccepted(userMessage.id);
      this.folderUnavailable.clear(activeTabId, folderKey);
      const queuedRunId =
        bot && result.data?.queueState === 'queued'
          ? result.data.queuedMessageId
          : undefined;
      if (queuedRunId) {
        // The bot is busy with a turn this tab did not see. The message waits
        // as a queued card, so its bubble comes back only on delivery.
        const queued = this.followUpBridge.current?.trackQueuedBotRun?.(
          activeTabId,
          content,
          queuedRunId,
          options,
        );
        if (queued) {
          this.withdrawRefusedPrompt(
            activeTabId,
            userMessage.id,
            previousTabStatus,
          );
          return { success: true, queued };
        }
      }
      // A rollover runs to its end inside the call; no turn streams after it.
      if (result.data?.settled === true || isBotRollover) {
        // The host answers success also when it kept the old session.
        undoPrompt(activeTabId, userMessage.id);
        this.tabManager.markLoaded(activeTabId);
        this.tabManager.markTabIdle(activeTabId);
        this.sessionManager.setStatus('loaded');
        // The rollover push that moves the bot to its new tab can be lost.
        // A tab that is still here then shows a session that has ended.
        if (
          isBotRollover &&
          bot &&
          this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)
        ) {
          void this.injector
            .get(BotTabSyncService)
            .refreshConversation(bot.conversationId);
        }
        return { success: true, settled: true };
      }
      if (result.data?.enqueued !== true) {
        this.streamingHandler.retirePendingPrompt?.(
          activeTabId,
          userMessage.id,
        );
      }
      // A rollover can replace the bot tab while the call runs. Its turn then
      // streams in the new tab, and nothing would clear a mark on the old id.
      if (bot && !this.tabManager.findTabByIdAcrossWorkspaces(activeTabId)) {
        this.sessionManager.setStatus('loaded');
        return { success: true };
      }
      // Stop reached the host while this turn was being prepared, and the
      // reply still says the message was accepted. The turn it announces is
      // the one that Stop ended, and no later event would idle the tab again.
      if (bot && flight.cancelled === 'stop') {
        this.tabManager.markLoaded(activeTabId);
        this.tabManager.markTabIdle(activeTabId);
        this.sessionManager.setStatus('loaded');
        return { success: true };
      }
      this.sessionManager.setStatus('streaming');
      this.tabManager.markStreaming(activeTabId);
      this.tabManager.markTabStreaming(activeTabId);
      return { success: true };
    } catch (error) {
      // degradation-audit: reported — log the failed continuation and restore the unsent prompt.
      console.error('[MessageSender] Failed to continue conversation:', error);
      if (activeTabId) {
        if (sentPromptId) {
          undoPrompt(activeTabId, sentPromptId);
        }
        settleFailedTab(activeTabId);
      } else {
        this.sessionManager.setStatus('loaded');
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      releaseDirectContinue();
    }
  }

  /**
   * Undo what a continue wrote before `chat:continue` failed: the backend
   * never received the prompt, so the live turn must not split at it. The
   * bubble stays, as the record of the failed send.
   */
  private rollBackUnsentPrompt(tabId: string, messageId: string): void {
    this.streamingHandler.removeUserPromptBoundary(tabId, messageId);
  }

  /**
   * Undo a send the backend refused as `TURN_IN_FLIGHT`. Unlike a failure, the
   * bubble goes too (the message is queued, and its card shows instead), and
   * the tab keeps the status it had: the backend turn is still running, so
   * marking the tab loaded would hide its Stop.
   */
  private withdrawRefusedPrompt(
    tabId: string,
    messageId: string,
    previousTabStatus: SessionStatus | null,
  ): void {
    this.streamingHandler.removeUserPromptBoundary(tabId, messageId);
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (tab) {
      this.tabManager.setMessages(
        tabId,
        tab.messages.filter((message) => message.id !== messageId),
      );
    }
    // Only undo our own `resuming`: a turn_state that arrived while the RPC
    // was in flight is newer and wins.
    if (tab?.status !== 'resuming') return;
    const status = previousTabStatus ?? 'loaded';
    this.tabManager.setStatus(tabId, status);
    // The session manager mirrors the active tab only.
    if (this.tabManager.activeTabId() === tabId) {
      this.sessionManager.setStatus(status);
    }
  }
}
