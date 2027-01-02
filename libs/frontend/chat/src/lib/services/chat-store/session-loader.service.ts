import { deriveLiveModelStats } from './session-live-stats.util';
/**
 * SessionLoaderService - Session List Management and Session Switching
 *
 * Extracted from ChatStore to handle session-related operations:
 * - Loading sessions list from backend (with pagination)
 * - Switching sessions via SDK resume flow
 * - Managing session UI state (tabs, loading indicators)
 * - Per-workspace session caching for instant workspace switching
 *
 * Part of ChatStore refactoring (Facade pattern) - ChatStore delegates here.
 *
 * Cleanup note: all message conversion logic has been removed.
 * Session switching uses the SDK resume flow (chat:resume RPC), whose reply
 * carries the history as replayable events — its only transcript.
 * `SessionHistoryReplayer` replays them into the tab in bounded chunks, and
 * the existing ExecutionTreeBuilder handles all message reconstruction.
 */

import {
  DestroyRef,
  Injectable,
  signal,
  inject,
  effect,
  untracked,
  computed,
} from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  ChatSessionSummary,
  CliSessionReference,
  createExecutionChatMessage,
  MessageId,
  TabId,
  SessionId,
  SubagentRecord,
  type ChatResumeResult,
  type ExecutionChatMessage,
  type ExecutionNode,
  type FlatStreamEventUnion,
  type SessionListParams,
  type SessionOrganizationSummary,
  normalizeModelKey,
  trustedContextWindow,
  isProviderSessionProviderId,
} from '@ptah-extension/shared';
import {
  SessionManager,
  StreamingHandlerService,
  AgentMonitorStore,
} from '@ptah-extension/chat-streaming';
import {
  TabManagerService,
  isValidSessionStatsSnapshot,
  chatDelegateFirstModeFor,
  commandCenterSessionRoleFor,
  knownDelegateFirstProviderFor,
  sessionPersonaFor,
  contextFillStats,
  type LiveModelStatsPayload,
} from '@ptah-extension/chat-state';
import {
  SessionHistoryReplayer,
  type FenceReservation,
  type ReplayClaim,
  type ReplayLiveSeed,
  providerReplyMissing,
} from './session-history-replayer.service';
import { SessionLivenessReconcilerService } from './session-liveness-reconciler.service';
import { StreamViewportController } from '../stream-viewport-controller.service';
import { HistoryPagingService } from './history-paging.service';
import { mapChatSendFailureText } from '../message-sender.service';
import { ProviderSessionResumeNoticeService } from '../provider-session-resume-notice.service';
import {
  PROJECT_PAGE_HOST_AVAILABLE,
  questionCardsFor,
} from '../project-question-cards';
import {
  createEmptyStreamingState,
  type TabState,
} from '@ptah-extension/chat-types';

/**
 * Cached session list state for a single workspace.
 * Stored in a per-workspace map so switching between workspaces is instant.
 */
interface CachedSessionState {
  sessions: readonly ChatSessionSummary[];
  totalSessions: number;
  hasMoreSessions: boolean;
  sessionsOffset: number;
  /** {@link sessionListQueryKey} of the query these rows were loaded with. */
  queryKey: string;
  generation: number;
}

/**
 * The organization part of a `session:list` request (TASK_2026_580): the
 * sidebar's filters, sort and grouping. Pagination and the workspace are
 * owned by the loader.
 */
export type SessionListQuery = Pick<
  SessionListParams,
  | 'status'
  | 'priority'
  | 'taskId'
  | 'pinned'
  | 'hasPr'
  | 'text'
  | 'sort'
  | 'groupBy'
>;

/** The query every sidebar starts with: today's order, no filter. */
export const DEFAULT_SESSION_LIST_QUERY: SessionListQuery = {
  sort: 'lastActive',
};

/**
 * Canonical comparison key for a query: defaults applied and a fixed field
 * order, so two queries that select the same rows compare equal.
 */
export function sessionListQueryKey(query: SessionListQuery): string {
  return JSON.stringify([
    [...(query.status ?? [])].sort(compareCodeUnits),
    [...(query.priority ?? [])].sort(compareCodeUnits),
    query.taskId ?? '',
    query.pinned ?? null,
    query.hasPr ?? null,
    query.text ?? '',
    query.sort ?? 'lastActive',
    query.groupBy ?? 'none',
  ]);
}

/**
 * Whether a restored tab's cached messages are behind the transcript tail
 * read from disk (`chat:resume` events).
 *
 * The signal is the root tool call id. It is the provider's own `tool_use` id,
 * carried unchanged by the live stream and by history replay, so a cached tab
 * that saw a tool call holds the same id the transcript does. Message and
 * event ids cannot be compared: the live path and the history reader mint
 * their own. A tail root tool call the cache does not hold proves turns were
 * lost after the last save; a tail without root tool calls proves nothing and
 * never reloads.
 */
function cachedMessagesBehindTail(
  messages: readonly ExecutionChatMessage[],
  events: readonly FlatStreamEventUnion[],
): boolean {
  const tailToolIds = events.flatMap((event) =>
    event.eventType === 'tool_start' && !event.parentToolUseId
      ? [event.toolCallId]
      : [],
  );
  const cachedToolIds = new Set<string>();
  const cachedAssistantText: string[] = [];
  const collect = (node: ExecutionNode): void => {
    if (node.toolCallId) cachedToolIds.add(node.toolCallId);
    if (node.type === 'text' && node.content) {
      cachedAssistantText.push(normalizeText(node.content));
    }
    node.children.forEach(collect);
  };
  for (const message of messages) {
    if (message.streamingState) collect(message.streamingState);
  }
  if (tailToolIds.some((id) => !cachedToolIds.has(id))) return true;

  // Text-only turns carry no tool call id. Compare the text of the last root
  // user prompt and of the last root assistant message with the cache.
  // Each check is skipped when it cannot prove anything: no cached prompt
  // text to compare with, a history prompt that starts with a tag (slash
  // command wrappers, injected context, peer and compaction messages differ
  // from the typed text), or a reply too short to be unique.
  const { lastUser, lastAssistant } = lastRootTexts(events);
  if (lastUser && !lastUser.startsWith('<')) {
    const cachedPrompts = messages.flatMap((message) =>
      message.role === 'user' && message.rawContent
        ? [normalizeText(message.rawContent)]
        : [],
    );
    if (
      cachedPrompts.length > 0 &&
      !cachedPrompts.some((cached) => textsMatch(cached, lastUser))
    ) {
      return true;
    }
  }
  const reply = withoutWhitespace(lastAssistant);
  if (
    reply.length >= MIN_REPLY_COMPARE_CHARS &&
    cachedAssistantText.length > 0
  ) {
    // Whitespace-free, so a block the cache split across nodes still matches.
    if (!withoutWhitespace(cachedAssistantText.join('')).includes(reply)) {
      return true;
    }
  }
  return false;
}

/** Shorter replies ("Done.") can repeat an older turn, so they prove nothing. */
const MIN_REPLY_COMPARE_CHARS = 24;

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

/** Collapse whitespace so a replayed text compares equal to its live copy. */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Either text contains the other. A history prompt can carry text the live
 * bubble did not show (or the reverse), so containment, not equality.
 */
function textsMatch(a: string, b: string): boolean {
  return a.includes(b) || b.includes(a);
}

/**
 * The normalized text of the last root (not sub-agent) user message and of
 * the last text block of the last root assistant message in the tail, joined
 * from their `text_delta`s. The cache keeps each assistant text block as its
 * own node, so only one block is compared. Empty when there is no text.
 */
function lastRootTexts(events: readonly FlatStreamEventUnion[]): {
  lastUser: string;
  lastAssistant: string;
} {
  const roles = new Map<string, 'user' | 'assistant'>();
  /** Per message, its text blocks in arrival order, keyed by block index. */
  const blocks = new Map<string, Map<number, string[]>>();
  let lastUserId: string | null = null;
  let lastAssistantId: string | null = null;
  for (const event of events) {
    if (event.parentToolUseId) continue;
    if (event.eventType === 'message_start') {
      roles.set(event.messageId, event.role);
      if (event.role === 'user') lastUserId = event.messageId;
      else lastAssistantId = event.messageId;
    } else if (event.eventType === 'text_delta' && roles.has(event.messageId)) {
      const byBlock =
        blocks.get(event.messageId) ?? new Map<number, string[]>();
      const parts = byBlock.get(event.blockIndex) ?? [];
      parts.push(event.delta);
      byBlock.set(event.blockIndex, parts);
      blocks.set(event.messageId, byBlock);
    }
  }
  const blockTexts = (id: string | null): string[] =>
    id
      ? [...(blocks.get(id)?.values() ?? [])].map((parts) => parts.join(''))
      : [];
  const userBlocks = blockTexts(lastUserId);
  const assistantBlocks = blockTexts(lastAssistantId);
  return {
    lastUser: normalizeText(userBlocks.join(' ')),
    lastAssistant: normalizeText(
      assistantBlocks[assistantBlocks.length - 1] ?? '',
    ),
  };
}

/** UTF-16 code-unit order — the same order `Array.prototype.sort()` uses by default. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

interface SwitchSessionOptions {
  reason?: 'compaction' | 'resync';
  activate?: boolean;
  targetTabId?: TabId;
  liveSeed?: ReplayLiveSeed;
  compactionDelayed?: true;
}

interface InFlightLoad {
  readonly reason: 'compaction' | 'resync' | 'load';
  readonly settled: Promise<void>;
  readonly resolve: () => void;
  /** Set by a targeted load: gives up the tab, because the user closed it. */
  readonly abandon?: { readonly tabId: TabId; readonly run: () => void };
}

function historyEventIndex(key: string, count: number): number | null {
  if (!/^(0|[1-9]\d*)$/.test(key)) return null;
  const index = Number(key);
  return Number.isSafeInteger(index) && index < count ? index : null;
}

function historyBlockOwners(
  raw: unknown,
  events: readonly FlatStreamEventUnion[],
): ReadonlyMap<FlatStreamEventUnion, string> | null {
  if (raw === undefined) return null;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype
  ) {
    console.warn(
      '[SessionLoaderService] Ignoring malformed historyBlockOwners',
    );
    return null;
  }
  const owners = new Map<FlatStreamEventUnion, string>();
  for (const [key, owner] of Object.entries(raw)) {
    const index = historyEventIndex(key, events.length);
    if (index === null || typeof owner !== 'string' || owner.length === 0) {
      console.warn(
        '[SessionLoaderService] Ignoring malformed historyBlockOwners',
      );
      return null;
    }
    owners.set(events[index], owner);
  }
  return owners;
}

function historySyntheticToolResults(
  raw: unknown,
  events: readonly FlatStreamEventUnion[],
): ReadonlySet<FlatStreamEventUnion> | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw)) {
    console.warn(
      '[SessionLoaderService] Ignoring malformed historySyntheticToolResults',
    );
    return null;
  }
  const results = new Set<FlatStreamEventUnion>();
  const indexes = new Set<number>();
  for (const value of raw) {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value >= events.length ||
      indexes.has(value) ||
      events[value].eventType !== 'tool_result'
    ) {
      console.warn(
        '[SessionLoaderService] Ignoring malformed historySyntheticToolResults',
      );
      return null;
    }
    indexes.add(value);
    results.add(events[value]);
  }
  return results;
}

type CliOutputLoadOutcome = 'settled' | 'stale';

interface CliOutputLoadState {
  readonly sessionId: string;
  readonly agentId: string;
  readonly generation: number;
  readonly bindingTabIds: ReadonlySet<string>;
  cursor: string | undefined;
  done: boolean;
  inFlight: Promise<CliOutputLoadOutcome> | null;
  abortController: AbortController | null;
}

/**
 * A `session:list` result as the loader stores it. The reply crosses the RPC
 * boundary, so its declared shape is not a runtime guarantee: a host (or a
 * test harness) that answers `success: true` without rows must leave the
 * sidebar empty, never `undefined` — an `undefined` list throws in every
 * reader and takes the shell's change detection down with it.
 */
interface SessionListPage {
  sessions: ChatSessionSummary[];
  total: number;
  hasMore: boolean;
  organizationAvailable: boolean;
}

function readSessionListPage(
  data: {
    sessions?: ChatSessionSummary[] | null;
    total?: number | null;
    hasMore?: boolean | null;
    organizationAvailable?: boolean;
  },
  /** Rows already loaded before this page (load-more); 0 for a full read. */
  offset = 0,
): SessionListPage {
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  return {
    sessions,
    // Without a total, the rows loaded so far are all there is.
    total:
      typeof data.total === 'number' ? data.total : offset + sessions.length,
    hasMore: data.hasMore === true,
    // Only an explicit `true` counts (R-TL2).
    organizationAvailable: data.organizationAvailable === true,
  };
}

@Injectable({ providedIn: 'root' })
export class SessionLoaderService {
  private readonly claudeRpcService = inject(ClaudeRpcService);
  private readonly vscodeService = inject(VSCodeService);
  private readonly pageHostAvailable = inject(PROJECT_PAGE_HOST_AVAILABLE);
  private readonly tabManager = inject(TabManagerService);
  private readonly sessionManager = inject(SessionManager);
  private readonly streamingHandler = inject(StreamingHandlerService);
  private readonly agentMonitorStore = inject(AgentMonitorStore);
  private readonly historyReplayer = inject(SessionHistoryReplayer);
  private readonly historyPaging = inject(HistoryPagingService);
  private readonly livenessReconciler = inject(
    SessionLivenessReconcilerService,
  );
  private readonly streamViewport = inject(StreamViewportController);
  private readonly resumeNotice = inject(ProviderSessionResumeNoticeService);

  private readonly _sessions = signal<readonly ChatSessionSummary[]>([]);
  private readonly _hasMoreSessions = signal(false);
  private readonly _totalSessions = signal(0);
  private readonly _sessionsOffset = signal(0);
  private readonly _isLoadingMoreSessions = signal(false);
  private readonly _resumableSubagents = signal<SubagentRecord[]>([]);
  private readonly _listQuery = signal<SessionListQuery>(
    DEFAULT_SESSION_LIST_QUERY,
  );
  /**
   * Whether the host serves session organization, from the last successful
   * `session:list` result. Only an explicit `true` counts (R-TL2): an absent
   * field — VS Code, or a producer that predates it — reads as unavailable.
   */
  private readonly _organizationAvailable = signal(false);

  /**
   * Bumped by every query change or worktree removal. A read under an older
   * generation discards its result: its rows answer a query nobody shows.
   */
  private listGeneration = 0;
  private displayedGeneration = 0;

  /**
   * Tracks which session ID the current _resumableSubagents belong to.
   * Used to clear stale subagents when the active tab changes to a different session.
   */
  private _resumableSubagentsSessionId: string | null = null;

  /**
   * toolCallIds the user dismissed. The backend retires them for good, so a
   * `chat:resume` reply that was in flight during the dismiss must not bring
   * them back.
   */
  private readonly _dismissedSubagentIds = new Set<string>();

  /**
   * Registry of load identities currently being loaded via switchSession() or
   * refreshResumableSubagentsForSession(). Prevents duplicate chat:resume
   * calls when the same destination is requested while a load is already in
   * progress. Targeted loads use `(sessionId, tabId)` so sibling tabs sharing
   * one session can be restored concurrently.
   */
  private readonly _inFlightSessions = new Map<string, InFlightLoad>();
  private resyncGeneration = 0;
  private switchGeneration = 0;
  private readonly latestResync = new Map<string, number>();
  private readonly compactionResyncTabs = new Set<string>();
  private readonly preWipeResyncMessages = new Map<
    string,
    { sessionId: string; messages: ExecutionChatMessage[] }
  >();
  private previousTabBindings = new Map<TabId, string | null>();

  /**
   * Sessions whose CLI agent cards have already been pushed into
   * AgentMonitorStore this app run — either from a `chat:resume` payload or a
   * dedicated `session:cli-sessions` fetch. Keeps concurrent surfaces from
   * racing the same fetch and stops a re-hydrate from undoing a manual
   * "Clear completed".
   */
  private readonly _cliSessionsRestored = new Set<string>();
  private readonly cliOutputLoads = new Map<string, CliOutputLoadState>();
  private readonly cliOutputSessionsLoading = new Set<string>();
  private readonly haltedCliOutputLoads = new Map<string, string>();
  private readonly _cliOutputServeEpoch = signal(0);
  private cliOutputGeneration = 0;
  private static readonly SESSIONS_PAGE_SIZE = 30;

  /**
   * Timeout for `chat:resume`, well above the 30 s RPC default.
   *
   * The handler parses the whole JSONL transcript into replay events and
   * rehydrates every persisted agent's output. Measured on
   * 2026-09-04: a 2.5 MB transcript with 11 restored agents took under a
   * second warm, and a cold read during app start ran past 31 s — long enough
   * for the default to fire. A timeout is not a soft failure here: the reply
   * carries the transcript, the resumable subagents AND the CLI agent cards,
   * so dropping it empties the Agents panel with nothing on screen to say why.
   */
  private static readonly RESUME_TIMEOUT_MS = 120_000;

  /**
   * Maximum workspace entries in sessionCache.
   * LRU eviction: oldest by Map insertion order, but never evict the currentWorkspacePath.
   */
  private static readonly MAX_CACHED_WORKSPACES = 10;
  private loadSessionsTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly LOAD_SESSIONS_DEBOUNCE_MS = 300;

  /**
   * The `session:list` round trip currently in flight, or `null`
   * (TASK_2026_383 Batch 10.3).
   *
   * The 300 ms trailing debounce above only coalesces callers that arrive
   * BEFORE the timer fires. `loadSessions()` has five callers
   * (`ChatLifecycleService` x3, `SessionStatsAggregatorService`,
   * `ChatMessageHandlerService`) driven by independent broadcasts, so a caller
   * landing while the RPC is in flight scheduled a second identical read —
   * measured at ~200 ms each. Callers that arrive during a read now share
   * ONE trailing read that starts when it settles (see `runLoadSessions`).
   *
   * A plain field, not a signal: nothing renders from it, and it is written
   * inside the async body its readers already await.
   */
  private loadSessionsInFlight: Promise<void> | null = null;

  /**
   * Per-workspace session list cache.
   * Keyed by workspace folder path. Populated on load and updated on mutations.
   * Enables instant workspace switching without backend RPC round-trips.
   */
  private readonly sessionCache = new Map<string, CachedSessionState>();
  /** Sessions whose saved working directory is temporarily unavailable. */
  readonly unavailableSessions = signal<ReadonlySet<SessionId>>(new Set());
  static readonly UNAVAILABLE_SESSION_RECHECK_MS = 20_000;
  private readonly unavailableSessionUntil = new Map<SessionId, number>();

  /** The workspace path whose sessions are currently displayed in the UI signals. */
  private currentWorkspacePath: string | null = null;

  /**
   * Normalize a workspace path for use as a cache key.
   * Converts backslashes to forward slashes for consistent lookups on Windows
   * where paths may arrive as either `C:\foo` or `C:/foo` from different sources.
   */
  private static normalizeCacheKey(path: string): string {
    return path.replace(/\\/g, '/');
  }

  readonly sessions = this._sessions.asReadonly();
  readonly hasMoreSessions = this._hasMoreSessions.asReadonly();
  readonly totalSessions = this._totalSessions.asReadonly();
  readonly isLoadingMoreSessions = this._isLoadingMoreSessions.asReadonly();
  readonly resumableSubagents = this._resumableSubagents.asReadonly();
  readonly listQuery = this._listQuery.asReadonly();
  readonly organizationAvailable = this._organizationAvailable.asReadonly();

  /**
   * `tabId|sessionId` of every tab binding already checked against its
   * transcript on this page load, or known to belong to this page (loaded by
   * `switchSession`, or first seen while not `loaded`). Each restored tab is
   * checked once, the first time it is active or visible on the canvas.
   */
  private readonly checkedRestoredTabs = new Set<string>();
  /** Restored-tab checks waiting to run; at most one runs at a time. */
  private readonly restoredCheckQueue: {
    sessionId: SessionId;
    tabId: TabId;
  }[] = [];
  private restoredCheckRunning = false;
  /** Stale restored tabs waiting to become active before their reload. */
  private readonly staleRestoredTabs = new Set<string>();
  /** Stale restored tabs already reloaded once on this page (no reload loops). */
  private readonly reloadedRestoredTabs = new Set<string>();
  /** Bindings that were already bound and `loaded` when their tab first appeared. */
  private readonly restoredBindings = new Set<string>();
  /** Restored bindings first shown during a turn while their provider was unknown. */
  private readonly unidentifiedRestoredTabs = new Set<string>();

  /**
   * `tabId|sessionId|status` of every canvas-visible tab bound to a session.
   * String-equal, so the effect below runs when that set changes, not on
   * every streaming tick.
   */
  private readonly visibleSessionTabs = computed(() => {
    const visible = this.tabManager.visibleTabIds();
    if (visible.size === 0) return '';
    return this.tabManager
      .tabs()
      .filter((tab) => visible.has(tab.id) && tab.claudeSessionId)
      .map((tab) => `${tab.id}|${tab.claudeSessionId}|${tab.status}`)
      .join(',');
  });

  constructor() {
    const stopListening = this.tabManager.onTabClosed?.(({ tabId }) =>
      this.abandonLoadsOfClosedTab(tabId),
    );
    if (stopListening) inject(DestroyRef).onDestroy(stopListening);
    effect(() => {
      const sessionId = this.tabManager.pendingSessionLoad();
      if (sessionId) {
        this.tabManager.clearPendingSessionLoad();
        this.switchSession(sessionId);
      }
    });
    effect(() => {
      const sessionId = this.tabManager.activeTabSessionId();
      const status = this.tabManager.activeTabStatus();
      const tabId = this.tabManager.activeTabId();
      if (sessionId && status && tabId) {
        untracked(() => this.observeSessionTab(sessionId, tabId, status));
      }
    });
    effect(() => {
      const visible = this.visibleSessionTabs();
      if (!visible) return;
      untracked(() => {
        for (const entry of visible.split(',')) {
          const [tabId, sessionId, status] = entry.split('|');
          this.observeSessionTab(sessionId as SessionId, tabId, status);
        }
      });
    });
    effect(() => {
      const activeSessionId = this.tabManager.activeTabSessionId();
      untracked(() => {
        if (activeSessionId !== this._resumableSubagentsSessionId) {
          this._resumableSubagents.set([]);
          this._resumableSubagentsSessionId = activeSessionId ?? null;
        }
      });
    });
    effect(() => {
      const bindings = this.tabManager.tabs().map((tab) => ({
        tabId: tab.id,
        sessionId: tab.claudeSessionId,
        status: tab.status,
      }));
      untracked(() => {
        for (const { tabId, sessionId, status } of bindings) {
          // A tab made on this page appears before it has a session.
          if (
            sessionId &&
            status === 'loaded' &&
            !this.previousTabBindings.has(tabId)
          )
            this.restoredBindings.add(`${tabId}|${sessionId}`);
        }
        const current = new Map<TabId, string | null>(
          bindings.map(({ tabId, sessionId }) => [tabId, sessionId]),
        );
        for (const [tabId, sessionId] of this.previousTabBindings) {
          if (current.get(tabId) !== sessionId)
            this.historyReplayer.retirePersistedFilter(tabId);
        }
        this.previousTabBindings = current;
        this.invalidateChangedCliOutputBindings(bindings);
      });
    });
    effect(() => {
      const demand = this.agentMonitorStore.cliOutputDemand();
      this._cliOutputServeEpoch();
      untracked(() => this.serveCliOutputDemand(demand));
    });
  }

  /**
   * Load sessions from backend via RPC (with pagination)
   * Debounced (300ms) to coalesce rapid calls (e.g. SESSION_ID_RESOLVED + SESSION_STATS),
   * then single-flighted so callers whose timer fires while an earlier read is
   * still in flight share one trailing read after it instead of one read each
   * (see {@link loadSessionsInFlight}).
   * Preserves pagination: reloads all pages up to the current offset instead of resetting to page 1.
   */
  async loadSessions(): Promise<void> {
    if (this.loadSessionsTimer) {
      clearTimeout(this.loadSessionsTimer);
    }

    return new Promise<void>((resolve, reject) => {
      this.loadSessionsTimer = setTimeout(async () => {
        this.loadSessionsTimer = null;
        try {
          await this.runLoadSessions();
          resolve();
        } catch (error) {
          reject(error);
        }
      }, SessionLoaderService.LOAD_SESSIONS_DEBOUNCE_MS);
    });
  }

  /**
   * Single-flight wrapper around {@link _loadSessionsImmediate}. Callers that
   * arrive while a read is in flight do not join it (its answer can be older
   * than their trigger); they share one trailing read that starts when it
   * settles. So at most one read runs at a time and no trigger is lost.
   */
  private runLoadSessions(): Promise<void> {
    const inFlight = this.loadSessionsInFlight;
    if (!inFlight) return this.startSessionsRead();
    // The read in flight started before this caller's trigger (for example a
    // child session whose metadata was created just now), so its answer can
    // be stale. Queue ONE trailing read that every late caller shares.
    if (!this.loadSessionsTrailing) {
      const trailing = inFlight
        .catch((error: unknown) => {
          console.error(
            '[SessionLoaderService] Session list read failed before a queued read:',
            error,
          );
        })
        .then(() => {
          if (this.loadSessionsTrailing === trailing) {
            this.loadSessionsTrailing = null;
          }
          return this.loadSessionsInFlight ?? this.startSessionsRead();
        });
      this.loadSessionsTrailing = trailing;
    }
    return this.loadSessionsTrailing;
  }

  /** The fresh read queued behind {@link loadSessionsInFlight}, or `null`. */
  private loadSessionsTrailing: Promise<void> | null = null;

  /** Start order of the full-list reads (`loadSessions` and workspace switch). */
  private listReadSequence = 0;
  /** Per workspace key: start order of its newest full-list reply shown. */
  private readonly listAppliedSequence = new Map<string, number>();

  /**
   * Whether a full-list reply may replace the rows. A workspace-switch read
   * runs beside the single-flighted reads, so the two can answer out of order;
   * a reply that started before the one already shown is older and is dropped.
   * The order is kept per workspace, so a switch away and back neither lets
   * an old reply win nor drops the newest read of a workspace.
   */
  private claimListReply(workspacePath: string, readSequence: number): boolean {
    const key = SessionLoaderService.normalizeCacheKey(workspacePath);
    if (readSequence < (this.listAppliedSequence.get(key) ?? 0)) return false;
    this.listAppliedSequence.set(key, readSequence);
    return true;
  }

  /**
   * Start a fresh read and make it the one later callers join. Used directly
   * (never joining) after a query change, because a read already in flight
   * answers the old query.
   */
  private startSessionsRead(): Promise<void> {
    const promise = this._loadSessionsImmediate().finally(() => {
      if (this.loadSessionsInFlight === promise) {
        this.loadSessionsInFlight = null;
      }
    });
    this.loadSessionsInFlight = promise;
    return promise;
  }

  /**
   * Replace the sidebar's organization query (TASK_2026_580). An equal query
   * is a no-op. A change drops the pagination offset to the first page and
   * reloads at once — the filter bar has already debounced typing.
   */
  setListQuery(query: SessionListQuery): void {
    if (sessionListQueryKey(query) === sessionListQueryKey(this._listQuery())) {
      return;
    }
    this._listQuery.set(query);
    this.listGeneration++;
    this._sessionsOffset.set(0);
    this.startSessionsRead().catch((error: unknown) => {
      console.error(
        '[SessionLoaderService] Failed to load sessions for a new query:',
        error,
      );
    });
  }

  /**
   * The query part of every `session:list` request. Every call carries `sort`,
   * so the sidebar is always in query mode; the organization filters are sent
   * only to a host that serves them (VS Code gets `sort: 'lastActive'`, which
   * is today's order).
   */
  private listQueryParams(): SessionListQuery {
    const query = this._listQuery();
    if (!this._organizationAvailable()) {
      return { sort: 'lastActive' };
    }
    return { ...query, sort: query.sort ?? 'lastActive' };
  }

  /**
   * Internal: Perform the actual session list RPC call.
   * Preserves pagination by loading all items up to the current offset.
   * Updates the per-workspace cache after a successful load.
   *
   * Uses currentWorkspacePath (set by switchWorkspace) with a fallback to
   * vscodeService.config().workspaceRoot for backward compatibility (VS Code extension).
   * After the RPC resolves, guards against stale responses: if the active
   * workspace changed during the RPC, the result is discarded.
   */
  private async _loadSessionsImmediate(): Promise<void> {
    try {
      const workspacePath =
        this.currentWorkspacePath || this.vscodeService.config().workspaceRoot;
      if (!workspacePath) {
        console.warn('[SessionLoaderService] No workspace path available');
        return;
      }
      const currentOffset = this._sessionsOffset();
      const limit = Math.max(
        SessionLoaderService.SESSIONS_PAGE_SIZE,
        currentOffset,
      );

      const generation = this.listGeneration;
      const readSequence = ++this.listReadSequence;
      const result = await this.claudeRpcService.call('session:list', {
        workspacePath,
        limit,
        offset: 0,
        ...this.listQueryParams(),
      });
      const activeNow =
        this.currentWorkspacePath || this.vscodeService.config().workspaceRoot;
      if (
        activeNow &&
        SessionLoaderService.normalizeCacheKey(activeNow) !==
          SessionLoaderService.normalizeCacheKey(workspacePath)
      ) {
        return;
      }
      if (generation !== this.listGeneration) {
        return;
      }

      if (result.success && result.data) {
        if (!this.claimListReply(workspacePath, readSequence)) return;
        this.displayedGeneration = generation;
        const page = readSessionListPage(result.data);
        this._organizationAvailable.set(page.organizationAvailable);
        this._sessions.set(page.sessions);
        this._totalSessions.set(page.total);
        this._hasMoreSessions.set(page.hasMore);
        this._sessionsOffset.set(page.sessions.length);
        this.updateCache(workspacePath);
      } else {
        console.error(
          '[SessionLoaderService] Failed to load sessions:',
          result.error,
        );
      }
    } catch (error) {
      console.error('[SessionLoaderService] Failed to load sessions:', error);
    }
  }

  /**
   * Load more sessions (pagination).
   * Updates the per-workspace cache after a successful load.
   */
  async loadMoreSessions(): Promise<void> {
    if (!this._hasMoreSessions() || this._isLoadingMoreSessions()) {
      return;
    }

    try {
      this._isLoadingMoreSessions.set(true);

      const workspacePath = this.vscodeService.config().workspaceRoot;
      if (!workspacePath) {
        console.warn('[SessionLoaderService] No workspace path available');
        return;
      }

      const currentOffset = this._sessionsOffset();
      const generation = this.listGeneration;

      const { success, data, error } = await this.claudeRpcService.call(
        'session:list',
        {
          workspacePath,
          limit: SessionLoaderService.SESSIONS_PAGE_SIZE,
          offset: currentOffset,
          ...this.listQueryParams(),
        },
      );
      // A page of the old query must not be appended to the new one's rows.
      if (generation !== this.listGeneration) {
        return;
      }

      if (success && data) {
        const page = readSessionListPage(data, currentOffset);
        this._organizationAvailable.set(page.organizationAvailable);
        this._sessions.update((current) => [...current, ...page.sessions]);
        this._totalSessions.set(page.total);
        this._hasMoreSessions.set(page.hasMore);
        this._sessionsOffset.set(currentOffset + page.sessions.length);
        this.updateCache(workspacePath);
      } else {
        console.error(
          '[SessionLoaderService] Failed to load more sessions:',
          error,
        );
      }
    } catch (error) {
      console.error(
        '[SessionLoaderService] Failed to load more sessions:',
        error,
      );
    } finally {
      this._isLoadingMoreSessions.set(false);
    }
  }

  /**
   * Remove a session from the local list (UI only)
   * Called after successful backend deletion to update UI state.
   * Also updates the per-workspace cache.
   */
  removeSessionFromList(sessionId: SessionId): void {
    this._sessions.update((current) =>
      current.filter((s) => s.id !== sessionId),
    );
    this._totalSessions.update((count) => Math.max(0, count - 1));
    const workspacePath =
      this.currentWorkspacePath || this.vscodeService.config().workspaceRoot;
    if (workspacePath) {
      this.updateCache(workspacePath);
    }
  }

  /**
   * Update a session's name in the local list (UI only)
   * Called after successful backend rename to update UI state.
   */
  updateSessionName(sessionId: SessionId, name: string): void {
    this._sessions.update((current) =>
      current.map((s) => (s.id === sessionId ? { ...s, name } : s)),
    );
    const workspacePath =
      this.currentWorkspacePath || this.vscodeService.config().workspaceRoot;
    if (workspacePath) {
      this.updateCache(workspacePath);
    }
  }

  /**
   * Insert or replace a session summary in the local list (UI only), without
   * an RPC round-trip. Used by the rewind flow to surface the freshly-forked
   * session in the sidebar immediately — the debounced
   * `session:metadataChanged` → `loadSessions()` broadcast can otherwise race
   * and run before the fork is listable by `session:list`, leaving the sidebar
   * empty until an app restart. The subsequent broadcast-driven `loadSessions()`
   * reconciles with the persisted truth (same id, refreshed counts).
   *
   * Replaces an existing entry with the same id in place; otherwise prepends
   * the new entry and increments the total. Mirrors `updateSessionName` /
   * `removeSessionFromList`.
   */
  upsertSessionSummary(summary: ChatSessionSummary): void {
    let inserted = false;
    this._sessions.update((current) => {
      const idx = current.findIndex((s) => s.id === summary.id);
      if (idx === -1) {
        inserted = true;
        return [summary, ...current];
      }
      const next = current.slice();
      next[idx] = summary;
      return next;
    });
    if (inserted) {
      this._totalSessions.update((count) => count + 1);
    }
    const workspacePath =
      this.currentWorkspacePath || this.vscodeService.config().workspaceRoot;
    if (workspacePath) {
      this.updateCache(workspacePath);
    }
  }

  /**
   * Switch the session list to a different workspace.
   *
   * Saves the current session state to the cache under the old workspace path,
   * then either restores from cache (instant, no RPC) or loads from the backend
   * if this workspace hasn't been visited yet.
   *
   * Called by WorkspaceCoordinatorService during workspace switch orchestration.
   *
   * @param newPath - The workspace folder path to switch to
   */
  switchWorkspace(newPath: string): void {
    const normalizedNew = SessionLoaderService.normalizeCacheKey(newPath);
    if (this.currentWorkspacePath === normalizedNew) return;
    if (this.currentWorkspacePath) {
      this.updateCache(this.currentWorkspacePath);
    }

    this.currentWorkspacePath = normalizedNew;
    // Rows cached under another query would show filters the list does not
    // honour; treat them as a miss and read again.
    const cached = this.sessionCache.get(normalizedNew);
    if (
      cached?.generation === this.listGeneration &&
      cached.queryKey === sessionListQueryKey(this._listQuery())
    ) {
      this.sessionCache.delete(normalizedNew);
      this.sessionCache.set(normalizedNew, cached);
      this._sessions.set(cached.sessions);
      this._totalSessions.set(cached.totalSessions);
      this._hasMoreSessions.set(cached.hasMoreSessions);
      this._sessionsOffset.set(cached.sessionsOffset);
      return;
    }
    this._sessions.set([]);
    this._totalSessions.set(0);
    this._hasMoreSessions.set(false);
    this._sessionsOffset.set(0);
    this.loadSessionsForWorkspace(newPath).catch((err) => {
      console.error(
        '[SessionLoaderService] Failed to load sessions for workspace switch:',
        err,
      );
    });
  }

  /** Reject old replies and clear affected organizations before reloading. */
  invalidateTaskLinkRows(stale: ReadonlySet<SessionOrganizationSummary>): void {
    this.listGeneration++;
    if (stale.size) {
      this._sessions.update((rows) =>
        rows.map((row) =>
          row.organization && stale.has(row.organization)
            ? { ...row, organization: undefined }
            : row,
        ),
      );
    }
  }

  /**
   * Remove cached session state for a workspace.
   * Called when a workspace folder is removed from the layout.
   */
  removeWorkspaceCache(workspacePath: string): void {
    this.sessionCache.delete(
      SessionLoaderService.normalizeCacheKey(workspacePath),
    );
  }

  /**
   * Snapshot current signal values into the cache for the given workspace path.
   * The path is normalized before use as a cache key.
   *
   * Enforces LRU eviction when cache exceeds MAX_CACHED_WORKSPACES.
   * The currentWorkspacePath is never evicted. On cache hit (re-insert), the entry
   * is moved to the end of Map insertion order (most recently used).
   */
  private updateCache(workspacePath: string): void {
    const key = SessionLoaderService.normalizeCacheKey(workspacePath);
    this.sessionCache.delete(key);
    this.sessionCache.set(key, {
      sessions: this._sessions(),
      totalSessions: this._totalSessions(),
      hasMoreSessions: this._hasMoreSessions(),
      sessionsOffset: this._sessionsOffset(),
      generation: this.displayedGeneration,
      queryKey: sessionListQueryKey(this._listQuery()),
    });
    while (
      this.sessionCache.size > SessionLoaderService.MAX_CACHED_WORKSPACES
    ) {
      let evicted = false;
      for (const candidateKey of this.sessionCache.keys()) {
        if (candidateKey !== this.currentWorkspacePath) {
          this.sessionCache.delete(candidateKey);
          evicted = true;
          break;
        }
      }
      if (!evicted) break; // All remaining entries are protected
    }
  }

  /**
   * Load sessions from backend for a specific workspace path.
   * Used during workspace switch when no cache exists.
   * Uses the explicit path rather than reading from vscodeService.config()
   * because the config may not have been updated yet during switch coordination.
   */
  private async loadSessionsForWorkspace(workspacePath: string): Promise<void> {
    try {
      const normalizedPath =
        SessionLoaderService.normalizeCacheKey(workspacePath);

      const generation = this.listGeneration;
      const readSequence = ++this.listReadSequence;
      const result = await this.claudeRpcService.call('session:list', {
        workspacePath,
        limit: SessionLoaderService.SESSIONS_PAGE_SIZE,
        offset: 0,
        ...this.listQueryParams(),
      });
      if (this.currentWorkspacePath !== normalizedPath) return;
      if (generation !== this.listGeneration) return;

      if (result.success && result.data) {
        if (!this.claimListReply(workspacePath, readSequence)) return;
        this.displayedGeneration = generation;
        const page = readSessionListPage(result.data);
        this._organizationAvailable.set(page.organizationAvailable);
        this._sessions.set(page.sessions);
        this._totalSessions.set(page.total);
        this._hasMoreSessions.set(page.hasMore);
        this._sessionsOffset.set(page.sessions.length);
        this.updateCache(workspacePath);
      } else {
        console.error(
          '[SessionLoaderService] Failed to load sessions for workspace:',
          result.error,
        );
      }
    } catch (error) {
      console.error(
        '[SessionLoaderService] Failed to load sessions for workspace:',
        error,
      );
    }
  }

  /**
   * Switch to a different session and load its history
   *
   * Processes the `events` array through StreamingHandler to build an
   * ExecutionNode tree with tool calls, thinking blocks, etc.
   *
   * The backend returns FlatStreamEventUnion[] which we process exactly
   * like live streaming events, building the same execution tree.
   *
   * Resolves `staleSnapshot: true` only when a targeted compaction reload was
   * contained because the backend could not verify its boundary; the
   * compaction lifecycle uses it to retry that reload once. `replayed: true`
   * indicates the transcript replay completed and was applied to the tab.
   */
  async switchSession(
    sessionId: SessionId,
    opts?: SwitchSessionOptions,
  ): Promise<{ staleSnapshot: boolean; replayed: boolean }> {
    const unavailableUntil = this.unavailableSessionUntil.get(sessionId) ?? 0;
    if (
      unavailableUntil > Date.now() ||
      (opts?.reason === 'resync' && this.unavailableSessions().has(sessionId))
    ) {
      if (opts?.reason === 'resync' && opts.targetTabId) {
        const tab = this.tabManager.findTabByIdAcrossWorkspaces(
          opts.targetTabId,
        )?.tab;
        if (
          tab?.claudeSessionId === sessionId &&
          !this.historyReplayer.isReplaying(opts.targetTabId)
        ) {
          if (opts.liveSeed && opts.liveSeed.events.length > 0) {
            this.resetResyncTabBeforeSeed(opts.targetTabId);
            opts.liveSeed.apply(opts.liveSeed.events);
          }
          if (
            !opts.liveSeed?.events.some(
              (event) => event?.eventType === 'turn_state',
            )
          ) {
            void this.livenessReconciler.reconcileTab(
              opts.targetTabId,
              sessionId,
            );
          }
        }
      }
      return { staleSnapshot: false, replayed: false };
    }
    const targetTabId = opts?.targetTabId;
    const loadKey = targetTabId ? `${sessionId}:${targetTabId}` : sessionId;
    const targetedTab = targetTabId
      ? this.requireTargetTab(sessionId, targetTabId)
      : null;
    const isResync = opts?.reason === 'resync' && targetTabId !== undefined;
    const isBotHistory = !!targetedTab?.bot && opts?.reason === undefined;
    let switchGeneration = this.switchGeneration;
    let tabClosed = false;
    const isCurrentSwitch = () =>
      !tabClosed &&
      (targetTabId !== undefined ||
        this.switchGeneration === switchGeneration) &&
      (replayClaim === null || this.historyReplayer.isCurrent(replayClaim));
    // The banner belongs to the active tab, and a resync can target a tile.
    const ownsBanner = () =>
      !isResync || this.tabManager.activeTabSessionId() === sessionId;
    const startedAt = performance.now();
    let loadMs = 0;
    let resumeMs = 0;
    let replayMs = 0;
    let shellMs = 0;
    let replayedEvents = 0;
    const myGeneration = isResync ? ++this.resyncGeneration : null;
    if (myGeneration !== null) this.latestResync.set(loadKey, myGeneration);
    const prefixMark = isResync ? this.historyReplayer.liveArrivalMark() : null;
    if (isResync) this.historyReplayer.retirePersistedFilter(targetTabId);

    if (!isResync && this._inFlightSessions.has(loadKey)) {
      console.debug(
        '[SessionLoaderService] Skipping duplicate switchSession for:',
        sessionId,
      );
      return { staleSnapshot: false, replayed: false };
    }
    if (!targetTabId) switchGeneration = ++this.switchGeneration;

    const existingTab =
      targetedTab ?? this.tabManager.findTabBySessionId(sessionId);
    if (
      opts?.reason !== 'compaction' &&
      opts?.reason !== 'resync' &&
      existingTab?.hasLiveSession
    ) {
      const inActiveWorkspace = this.tabManager
        .tabs()
        .some((t) => t.id === existingTab.id);
      if (inActiveWorkspace) {
        this.tabManager.switchTab(existingTab.id);
        return { staleSnapshot: false, replayed: false };
      }
    }

    let replayClaim: ReplayClaim | null = null;
    let reservation: FenceReservation | null = null;
    let inFlight: InFlightLoad | null = null;
    let reservationOverflowed = false;
    let freshResyncNeeded = false;
    let reachedCompactionReset = false;
    let staleCompactionSnapshot = false;
    let currentAtEnd: boolean;
    const hasLiveSeedEvents = (opts?.liveSeed?.events.length ?? 0) > 0;
    let resyncApplied = false;
    let preservedContextSeed = false;
    let resumingTabId: string | null = null;
    try {
      if (
        isResync &&
        this._inFlightSessions.get(loadKey) &&
        this._inFlightSessions.get(loadKey)?.reason !== 'resync'
      ) {
        reservation = this.historyReplayer.reserveFence(sessionId);
      }
      while (isResync) {
        if (this.latestResync.get(loadKey) !== myGeneration) {
          return { staleSnapshot: false, replayed: false };
        }
        const current = this._inFlightSessions.get(loadKey);
        if (!current || current.reason === 'resync') break;
        if (!reservation)
          reservation = this.historyReplayer.reserveFence(sessionId);
        await current.settled;
      }
      if (isResync && this.latestResync.get(loadKey) !== myGeneration) {
        return { staleSnapshot: false, replayed: false };
      }
      if (targetTabId && isResync)
        this.requireTargetTab(sessionId, targetTabId);
      let resolveSettled: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });
      inFlight = {
        reason: opts?.reason ?? 'load',
        settled,
        resolve: resolveSettled,
        ...(targetTabId
          ? {
              abandon: {
                tabId: targetTabId,
                run: () => {
                  tabClosed = true;
                  this.releaseClosedTabClaim(replayClaim, sessionId);
                },
              },
            }
          : {}),
      };
      this._inFlightSessions.set(loadKey, inFlight);
      // A push can bind a bot tab while its first turn is already running.
      // Fence that turn before session:load, or the resume initializer below
      // will discard any chunks received during the metadata request.
      if (
        targetedTab &&
        (isBotHistory || isResync || opts?.reason === 'compaction')
      ) {
        replayClaim = this.historyReplayer.claim(
          targetedTab.id,
          sessionId,
          isResync ? opts?.liveSeed : undefined,
        );
      }
      if (reservation) {
        reservationOverflowed =
          this.historyReplayer.overflowedDuring(reservation);
        this.historyReplayer.releaseReservation(reservation);
        reservation = null;
      }
      const workspacePath = this.vscodeService.config().workspaceRoot;
      if (!workspacePath) {
        throw new Error(
          '[SessionLoaderService] No workspace path available for switchSession',
        );
      }
      const loadResult = await this.claudeRpcService.call('session:load', {
        sessionId,
      });
      loadMs = performance.now() - startedAt;
      if (!isCurrentSwitch()) return { staleSnapshot: false, replayed: false };
      if (
        isBotHistory &&
        targetTabId &&
        !this.tabOwnsSession(targetTabId, sessionId)
      ) {
        return { staleSnapshot: false, replayed: false };
      }

      if (replayClaim && !this.historyReplayer.isCurrent(replayClaim)) {
        return { staleSnapshot: false, replayed: false };
      }
      if (
        (isResync || isBotHistory) &&
        (reservationOverflowed ||
          (replayClaim && this.historyReplayer.overflowedDuring(replayClaim)))
      ) {
        freshResyncNeeded = true;
        if (
          targetTabId &&
          replayClaim &&
          hasLiveSeedEvents &&
          this.historyReplayer.isCurrent(replayClaim)
        ) {
          this.resetResyncTabBeforeSeed(targetTabId);
        }
        return { staleSnapshot: false, replayed: false };
      }

      if (!loadResult?.success) {
        throw new Error(
          `[SessionLoaderService] session:load failed for ${sessionId}: ${
            loadResult?.error ?? 'session not found'
          }`,
        );
      }
      const session = this._sessions().find((s) => s.id === sessionId);
      // Prefer the session-list name, then the existing tab's name (set by the
      // rewind rebind before this call), and only fall back to the raw session
      // id as a last resort. The bare-id fallback was the source of the
      // raw-UUID tab/tile title after a rewind fork (the forked session is not
      // yet in `_sessions()`).
      const title =
        session?.name || existingTab?.name || sessionId.substring(0, 50);
      const resolvedTabId = targetTabId
        ? this.requireTargetTab(sessionId, targetTabId).id
        : this.tabManager.openSessionTab(sessionId, title);
      // Claims the tab and opens the session's live-event fence BEFORE
      // `chat:resume` is sent: an `activate: true` resume starts the live query
      // on the backend before its reply arrives. The `finally` below releases
      // the claim on every exit, which closes the fence exactly once.
      replayClaim ??= this.historyReplayer.claim(resolvedTabId, sessionId);
      // This load replays the transcript itself; the restored-tab check has
      // nothing left to compare for this binding.
      this.checkedRestoredTabs.add(`${resolvedTabId}|${sessionId}`);

      // A compaction chunk may have queued a live-state write before this
      // targeted reload started. Close/reopen clears that queue through
      // StreamRouter; in-place reload must do the same or history finalization's
      // flush can reinstall the stale two-stub compaction state over the replay.
      if (targetTabId && !isResync) {
        this.streamingHandler.clearPendingUpdates(resolvedTabId);
      }
      // Targeted compaction and resync reloads must keep the existing transcript
      // visible until session:load and chat:resume succeed with replacement events.
      // Applying the normal resume initializer here would wipe messages before a
      // failed or staleSnapshot response can be contained.
      if ((opts?.reason !== 'compaction' && !isResync) || !targetTabId) {
        this.preWipeResyncMessages.delete(resolvedTabId);
        this.tabManager.applyResumingSession(resolvedTabId, {
          sessionId,
          name: title,
          title,
          streamingState: createEmptyStreamingState(),
          providerId: session?.providerId,
        });
        resumingTabId = resolvedTabId;
      }
      if (!isResync) {
        this.sessionManager.setNodeMaps(
          {
            agents: new Map(),
            tools: new Map(),
          },
          sessionId,
        );
        this.sessionManager.setSessionId(sessionId);
        this.sessionManager.setStatus('resuming');
        this.streamingHandler.cleanupSessionDeduplication(sessionId);
      }
      shellMs = performance.now() - startedAt;
      const activate = opts?.activate === true && !targetTabId;
      const resumeTab = activate
        ? this.tabManager.findTabByIdAcrossWorkspaces(resolvedTabId)?.tab
        : undefined;
      // The resumed tab is bound to the session, so its own provider decides.
      const delegateFirstProvider = knownDelegateFirstProviderFor(resumeTab);
      const systemPrompt =
        resumeTab && sessionPersonaFor(resumeTab, delegateFirstProvider);
      const sessionRole = resumeTab && commandCenterSessionRoleFor(resumeTab);
      const delegateFirst =
        resumeTab && chatDelegateFirstModeFor(resumeTab, delegateFirstProvider);
      // A resumed New Project wizard tab keeps its questions on the page.
      const questionCards = questionCardsFor(
        resumeTab,
        this.pageHostAvailable(),
      );
      const resumeStartedAt = performance.now();
      const resumeResult = await this.claudeRpcService.call(
        'chat:resume',
        {
          sessionId,
          tabId: resolvedTabId,
          ...(activate ? { activate: true } : {}),
          ...(systemPrompt ? { systemPrompt } : {}),
          ...(sessionRole ? { sessionRole } : {}),
          ...(delegateFirst ? { delegateFirst } : {}),
          ...(questionCards ? { questionCards } : {}),
          workspacePath,
          historyPage: this.historyPaging.tailRequest(),
          ...(replayClaim && (isResync || opts?.reason === 'compaction')
            ? { historyBlockOwners: true }
            : {}),
          // A user-opened tab takes over the follow-up queue of a session
          // that is live under an earlier tab id.
          ...(!targetTabId && !isResync && opts?.reason !== 'compaction'
            ? { adoptFollowUps: true as const }
            : {}),
          ...(this.vscodeService.isElectron ? { ptahUiFence: true } : {}),
        },
        { timeout: SessionLoaderService.RESUME_TIMEOUT_MS },
      );
      resumeMs = performance.now() - resumeStartedAt;
      if (isBotHistory && targetTabId) {
        if (
          !isCurrentSwitch() ||
          !this.tabOwnsSession(targetTabId, sessionId)
        ) {
          return { staleSnapshot: false, replayed: false };
        }
        if (this.historyReplayer.overflowedDuring(replayClaim)) {
          // Overflow has already delivered the live chunks into this tab.
          // Keep them intact and let the fresh resync recover the history.
          const tab =
            this.tabManager.findTabByIdAcrossWorkspaces(targetTabId)?.tab;
          if (tab?.status === 'resuming')
            this.tabManager.markLoaded(targetTabId);
          if (
            this.sessionManager.sessionId() === sessionId &&
            this.sessionManager.status() === 'resuming'
          ) {
            this.sessionManager.setStatus('loaded');
          }
          return { staleSnapshot: false, replayed: false };
        }
      }
      if (targetTabId) this.requireTargetTab(sessionId, targetTabId);
      if (replayClaim && !this.historyReplayer.isCurrent(replayClaim)) {
        return { staleSnapshot: false, replayed: false };
      }
      const enforced = resumeResult.data?.sessionRoleEnforced;
      if (typeof enforced === 'boolean') {
        this.tabManager.setCommandCenterRoleUnenforced(
          resolvedTabId,
          !enforced,
        );
      }
      if (resumeResult.success)
        this.applyResumedDelegateFirst(resolvedTabId, resumeResult.data);
      if (resumeResult.data?.errorCode === 'SESSION_FOLDER_UNAVAILABLE') {
        this.unavailableSessionUntil.delete(sessionId);
        this.unavailableSessionUntil.set(
          sessionId,
          Date.now() + SessionLoaderService.UNAVAILABLE_SESSION_RECHECK_MS,
        );
        while (this.unavailableSessionUntil.size > 128) {
          const oldest = this.unavailableSessionUntil.keys().next().value;
          if (oldest === undefined) break;
          this.unavailableSessionUntil.delete(oldest);
        }
        this.unavailableSessions.set(
          new Set(this.unavailableSessionUntil.keys()),
        );
        if (!isResync) {
          this.tabManager.applyResumeFailure(resolvedTabId);
          this.tabManager.markTabIdle(resolvedTabId);
          if (isCurrentSwitch()) this.sessionManager.setStatus('loaded');
        } else if (
          targetTabId &&
          replayClaim &&
          this.historyReplayer.isCurrent(replayClaim)
        ) {
          this.recoverSupersededResyncIfStuck(targetTabId, sessionId);
          if (hasLiveSeedEvents) {
            this.resetResyncTabBeforeSeed(targetTabId);
          }
        }
        return { staleSnapshot: false, replayed: false };
      }
      if (activate && resumeResult.data?.activated === true) {
        this.tabManager.markSessionActive(resolvedTabId);
      }

      if (targetTabId) {
        this.requireTargetTab(sessionId, targetTabId);
      }

      // A newer resume claimed this tab while this one awaited the RPC. Its
      // reply owns the tab; this older reply must write nothing into it.
      if (!this.historyReplayer.isCurrent(replayClaim)) {
        return { staleSnapshot: false, replayed: false };
      }

      if (resumeResult.data?.cancelled === true) {
        if (!isResync) {
          this.tabManager.applyResumeFailure(resolvedTabId);
          this.tabManager.markTabIdle(resolvedTabId);
          if (isCurrentSwitch()) this.sessionManager.setStatus('loaded');
        } else if (
          targetTabId &&
          replayClaim &&
          this.historyReplayer.isCurrent(replayClaim)
        ) {
          this.recoverSupersededResyncIfStuck(targetTabId, sessionId);
          if (hasLiveSeedEvents) {
            this.resetResyncTabBeforeSeed(targetTabId);
          }
        }
        return { staleSnapshot: false, replayed: false };
      }

      if (
        opts?.reason === 'compaction' &&
        targetTabId &&
        resumeResult.data?.staleSnapshot === true
      ) {
        // The backend could not verify this compaction snapshot's boundary.
        // Do not let its stale transcript, stats, or auxiliary state replace
        // the compaction marker and preloaded totals already on this tab.
        this.tabManager.applyResumeFailure(resolvedTabId);
        this.tabManager.markTabIdle(resolvedTabId);
        if (isCurrentSwitch()) this.sessionManager.setStatus('loaded');
        staleCompactionSnapshot = true;
        return { staleSnapshot: true, replayed: false };
      }

      const events = resumeResult.data?.events;
      const resyncReady =
        isResync &&
        resumeResult.success === true &&
        Array.isArray(events) &&
        events.length > 0;

      if (opts?.reason === 'compaction' && targetTabId) {
        this.preWipeResyncMessages.delete(resolvedTabId);
        this.tabManager.applyResumingSession(resolvedTabId, {
          sessionId,
          name: title,
          title,
          streamingState: createEmptyStreamingState(),
          providerId: session?.providerId,
        });
        reachedCompactionReset = true;
      } else if (resyncReady) {
        const existingSnapshot = this.preWipeResyncMessages.get(resolvedTabId);
        if (!existingSnapshot || existingSnapshot.sessionId !== sessionId) {
          const currentTab =
            this.tabManager.findTabByIdAcrossWorkspaces(resolvedTabId)?.tab;
          if (
            currentTab?.claudeSessionId === sessionId &&
            Array.isArray(currentTab.messages)
          ) {
            this.preWipeResyncMessages.set(resolvedTabId, {
              sessionId,
              messages: [...currentTab.messages],
            });
          }
        }
        this.streamingHandler.clearPendingUpdates(resolvedTabId);
        this.tabManager.applyResumingSession(resolvedTabId, {
          sessionId,
          name: title,
          title,
          streamingState: createEmptyStreamingState(),
          providerId: session?.providerId,
        });
        resumingTabId = resolvedTabId;
        resyncApplied = true;
        this.sessionManager.setNodeMaps(
          {
            agents: new Map(),
            tools: new Map(),
          },
          sessionId,
        );
        this.sessionManager.setSessionId(sessionId);
        this.sessionManager.setStatus('resuming');
        this.streamingHandler.cleanupSessionDeduplication(sessionId);
      }

      if (
        resumeResult.success &&
        resumeResult.data?.success &&
        (!isResync || resyncReady)
      ) {
        this.unavailableSessionUntil.delete(sessionId);
        this.unavailableSessions.update((current) => {
          const next = new Set(current);
          next.delete(sessionId);
          return next;
        });
        this.tabManager.setSessionProvider(
          resolvedTabId,
          sessionId,
          resumeResult.data.providerId,
        );
      }
      const stats = resumeResult.data?.stats;
      const resumableSubagents = resumeResult.data?.resumableSubagents;
      const cliSessions = resumeResult.data?.cliSessions;
      // BEFORE the transcript replay, not after it. The agent cards do not
      // depend on a single event below, and this is the ONLY path that
      // restores them on a reopen — `restoreCliSessionsForSession` refuses to
      // fetch twice per session per app run. Anything that throws while
      // replaying 250+ events (or a transcript that yields none at all, the
      // failure branch below) therefore cost the whole Agents panel silently.
      if (isCurrentSwitch() && (!isResync || resyncReady)) {
        this.applyCliSessions(cliSessions, sessionId);
      }
      if (stats && (!isResync || resyncReady)) {
        preservedContextSeed =
          isResync && this.compactionResyncTabs.has(targetTabId);
        this.applyResumeStats(resolvedTabId, sessionId, stats, {
          budget: resumeResult.data?.budget,
          preserveCompactionContextSeed:
            (opts?.reason === 'compaction' && targetTabId != null) ||
            preservedContextSeed,
        });
        if (preservedContextSeed && targetTabId)
          this.compactionResyncTabs.delete(targetTabId);
      } else if (
        !targetTabId &&
        resumeResult.success &&
        (events?.length ?? 0) > 0
      ) {
        // No snapshot in the reply: keep whatever accounting the tab already
        // holds for this session (an empty payload never erases it) and clear
        // only the context badge, which has no fresh frame to show.
        this.tabManager.setLiveModelStats(resolvedTabId, null);
      }
      if (resumeResult.success && events && events.length > 0) {
        try {
          const replayStartedAt = performance.now();
          if (targetedTab && (isResync || opts?.reason === 'compaction')) {
            this.historyReplayer.setPersistedFilterInputs(replayClaim, {
              ownerByEvent: historyBlockOwners(
                resumeResult.data?.historyBlockOwners,
                events,
              ),
              syntheticResults: historySyntheticToolResults(
                resumeResult.data?.historySyntheticToolResults,
                events,
              ),
              prefixMark:
                isResync && opts?.liveSeed !== undefined ? prefixMark : null,
            });
          }
          const outcome = await this.historyReplayer.replay(
            events,
            replayClaim,
            sessionId,
            resumableSubagents,
            resumeResult.data?.providerId ??
              session?.providerId ??
              existingTab?.providerId,
          );
          if (outcome === 'superseded') {
            return { staleSnapshot: false, replayed: false };
          }
          if (isResync) {
            this.preWipeResyncMessages.delete(resolvedTabId);
          }
          replayMs = performance.now() - replayStartedAt;
          replayedEvents = events.length;
        } catch (error: unknown) {
          // A throwing chunk must not leave a half-replayed tab that looks
          // complete: drop the partial state (and its queued flush) and settle
          // the tab through the ordinary failure branch.
          if (this.historyReplayer.isCurrent(replayClaim)) {
            if (isResync) {
              this.restorePreWipeResyncMessages(resolvedTabId, sessionId);
            }
            this.streamingHandler.clearPendingUpdates(resolvedTabId);
            this.tabManager.applyResumeFailure(resolvedTabId);
          }
          if (isCurrentSwitch()) this.sessionManager.setStatus('loaded');
          throw error;
        }

        this.historyPaging.recordTail(resolvedTabId, resumeResult.data);
        // The turn may have started before this tab joined the stream.
        if (
          !isResync &&
          opts?.reason !== 'compaction' &&
          this.historyReplayer.hasProviderHistory(resolvedTabId)
        ) {
          if (this.historyReplayer.overflowedDuring(replayClaim)) {
            if (!isBotHistory)
              void this.streamViewport.requestStreamResync(resolvedTabId);
          } else {
            void this.livenessReconciler.reconcileTab(resolvedTabId, sessionId);
          }
        }
        if (!isCurrentSwitch())
          return { staleSnapshot: false, replayed: false };
        this.sessionManager.setStatus('loaded');
        if (ownsBanner()) {
          this._resumableSubagents.set(
            this.withoutDismissed(resumableSubagents ?? []),
          );
          this._resumableSubagentsSessionId = sessionId;
        }
        this.showResumeActivationFailure(
          resolvedTabId,
          opts,
          targetTabId,
          resumeResult.data,
        );
      } else {
        if (!isResync) {
          this.tabManager.applyResumeFailure(resolvedTabId);
          if (isCurrentSwitch()) {
            this.sessionManager.setStatus('loaded');
            if (ownsBanner()) {
              this._resumableSubagents.set([]);
              this._resumableSubagentsSessionId = sessionId;
            }
          }
        }
        throw new Error(
          `[SessionLoaderService] chat:resume failed for ${sessionId}: ${
            resumeResult.error ?? 'No events found'
          }`,
        );
      }
      return { staleSnapshot: false, replayed: true };
    } catch (error: unknown) {
      if (!isCurrentSwitch() && resumingTabId === null) {
        return { staleSnapshot: false, replayed: false };
      }
      if (
        !isCurrentSwitch() &&
        resumingTabId !== null &&
        (!replayClaim || this.historyReplayer.isCurrent(replayClaim))
      ) {
        this.streamingHandler.clearPendingUpdates(resumingTabId);
        this.tabManager.applyResumeFailure(resumingTabId);
        this.tabManager.markTabIdle(resumingTabId);
      }
      if (
        isResync &&
        targetTabId &&
        replayClaim &&
        !resyncApplied &&
        this.historyReplayer.isCurrent(replayClaim)
      ) {
        this.recoverSupersededResyncIfStuck(targetTabId, sessionId);
        if (hasLiveSeedEvents) {
          this.resetResyncTabBeforeSeed(targetTabId);
        }
      }
      if (isCurrentSwitch() && ownsBanner() && !isResync) {
        this._resumableSubagents.set([]);
        this._resumableSubagentsSessionId = null;
      }
      throw error;
    } finally {
      let claimOverflowed: boolean;
      try {
        if (reservation) {
          reservationOverflowed ||=
            this.historyReplayer.overflowedDuring(reservation);
          this.historyReplayer.releaseReservation(reservation);
        }
        claimOverflowed =
          replayClaim !== null &&
          this.historyReplayer.overflowedDuring(replayClaim);
        currentAtEnd =
          replayClaim !== null && this.historyReplayer.isCurrent(replayClaim);
        if (
          !isResync &&
          inFlight &&
          this._inFlightSessions.get(loadKey) === inFlight
        ) {
          this._inFlightSessions.delete(loadKey);
        }
        this.historyReplayer.release(replayClaim);
      } finally {
        if (
          isResync &&
          inFlight &&
          this._inFlightSessions.get(loadKey) === inFlight
        ) {
          this._inFlightSessions.delete(loadKey);
        }
        inFlight?.resolve();
      }
      const latestAtEnd =
        myGeneration !== null &&
        this.latestResync.get(loadKey) === myGeneration;
      if (latestAtEnd) {
        this.latestResync.delete(loadKey);
      }
      if (isResync && (reservationOverflowed || claimOverflowed))
        freshResyncNeeded = true;
      if (
        isBotHistory &&
        claimOverflowed &&
        targetTabId &&
        this.tabOwnsSession(targetTabId, sessionId)
      ) {
        freshResyncNeeded = true;
      }
      if (
        opts?.reason === 'compaction' &&
        currentAtEnd &&
        reachedCompactionReset &&
        (claimOverflowed || opts.compactionDelayed === true)
      ) {
        freshResyncNeeded = true;
      }
      if (
        freshResyncNeeded &&
        targetTabId &&
        (isResync ? latestAtEnd && currentAtEnd : currentAtEnd)
      ) {
        if (opts?.reason === 'compaction' || preservedContextSeed)
          this.compactionResyncTabs.add(targetTabId);
        void this.streamViewport.requestStreamResync(targetTabId);
      }
      if (
        targetTabId &&
        currentAtEnd &&
        ((opts?.reason === 'compaction' &&
          (reachedCompactionReset ||
            staleCompactionSnapshot ||
            freshResyncNeeded)) ||
          (isResync &&
            !freshResyncNeeded &&
            !opts?.liveSeed?.events.some(
              (event) => event?.eventType === 'turn_state',
            ) &&
            this.tabOwnsSession(targetTabId, sessionId)))
      ) {
        void this.livenessReconciler.reconcileTab(targetTabId, sessionId);
      }
      if (!targetTabId && inFlight) {
        const bounded = (value: number) =>
          Math.min(600_000, Math.max(0, Math.round(value)));
        console.debug('[SessionLoaderService] cold switch timing', {
          loadMs: bounded(loadMs),
          resumeMs: bounded(resumeMs),
          replayMs: bounded(replayMs),
          replayedEvents: Math.min(100_000, replayedEvents),
          shellMs: bounded(shellMs),
        });
      }
    }
  }

  /**
   * A bot tab opens again with the same tab and session ids, so an id check
   * cannot tell the new tab from the closed one. Without this, the load of the
   * closed tab blocks the load of the new tab as a duplicate and then writes
   * its own late result into it.
   */
  private abandonLoadsOfClosedTab(tabId: string): void {
    for (const [key, load] of this._inFlightSessions) {
      if (load.abandon?.tabId !== tabId) continue;
      this._inFlightSessions.delete(key);
      load.abandon.run();
    }
  }

  /** Ends the replay of a closed tab and the `resuming` status it had set. */
  private releaseClosedTabClaim(
    claim: ReplayClaim | null,
    sessionId: SessionId,
  ): void {
    if (!claim) return;
    this.historyReplayer.release(claim);
    if (
      this.sessionManager.sessionId() === sessionId &&
      this.sessionManager.status() === 'resuming'
    ) {
      this.sessionManager.setStatus('loaded');
    }
  }

  private resetResyncTabBeforeSeed(tabId: string): void {
    this.streamingHandler.clearPendingUpdates(tabId);
    this.tabManager.setStreamingState(tabId, createEmptyStreamingState());
  }

  private restorePreWipeResyncMessages(
    tabId: string,
    sessionId: SessionId,
  ): boolean {
    const snapshot = this.preWipeResyncMessages.get(tabId);
    if (!snapshot) return false;
    this.preWipeResyncMessages.delete(tabId);
    if (snapshot.sessionId !== sessionId) return false;
    const currentTab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (currentTab?.claudeSessionId !== sessionId) return false;
    if (typeof this.tabManager.setMessages === 'function') {
      this.tabManager.setMessages(tabId, snapshot.messages);
    }
    return true;
  }

  private recoverSupersededResyncIfStuck(
    tabId: string,
    sessionId: SessionId,
  ): boolean {
    const currentTab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    const matchesSession = currentTab?.claudeSessionId === sessionId;
    const isStuckResuming = matchesSession && currentTab.status === 'resuming';
    if (!isStuckResuming) {
      if (this.preWipeResyncMessages.get(tabId)?.sessionId === sessionId) {
        this.preWipeResyncMessages.delete(tabId);
      }
      return false;
    }
    this.restorePreWipeResyncMessages(tabId, sessionId);
    this.streamingHandler.clearPendingUpdates(tabId);
    this.tabManager.applyResumeFailure(tabId);
    if (this.tabManager.activeTabSessionId() === sessionId) {
      this.sessionManager.setStatus('loaded');
    }
    return true;
  }

  private tabOwnsSession(tabId: TabId, sessionId: SessionId): boolean {
    const target =
      this.tabManager.tabs().find((t) => t.id === tabId) ??
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    return target?.claudeSessionId === sessionId;
  }

  private requireTargetTab(sessionId: SessionId, targetTabId: TabId): TabState {
    // Active set first: on a host that never activates a workspace partition
    // (the VS Code panel) it is the only set, and the cross-workspace lookup
    // finds nothing there (TASK_2026_584).
    const target =
      this.tabManager.tabs().find((t) => t.id === targetTabId) ??
      this.tabManager.findTabByIdAcrossWorkspaces(targetTabId)?.tab;
    const ownsDifferentSession =
      target?.claudeSessionId != null && target.claudeSessionId !== sessionId;
    if (!target || ownsDifferentSession) {
      throw new Error(
        `[SessionLoaderService] Compaction reload target ${targetTabId} no longer owns session ${sessionId}`,
      );
    }
    // A null owner is adoptable. applyResumingSession binds it after the
    // session-load re-check; later checks still reject a competing owner.
    return target;
  }

  /**
   * Install the resume reply's backend snapshot as-is (TASK_2026_533) and
   * derive the context badge from its separate `contextSnapshot`. Lifetime
   * totals are never treated as context fill, and rows are never rebuilt.
   * The reply's `budget` is installed together with that snapshot.
   */
  private applyResumeStats(
    tabId: TabId,
    sessionId: string,
    stats: NonNullable<ChatResumeResult['stats']>,
    options?: {
      budget?: ChatResumeResult['budget'];
      preserveCompactionContextSeed?: boolean;
    },
  ): void {
    // The reply crosses the RPC boundary: its declared type is not a runtime
    // guarantee. A malformed snapshot is rejected whole (accounting, model and
    // context badge alike) and the tab keeps what it shows.
    if (!isValidSessionStatsSnapshot(stats)) {
      console.warn(
        '[SessionLoaderService] chat:resume returned a malformed session snapshot; keeping the current one',
        { sessionId },
      );
      return;
    }
    // Capture before applying persisted stats: applyLoadedSessionStats creates a
    // unknown live-model placeholder, which would otherwise erase the fresh
    // post-compaction seed before this targeted-reload guard can preserve it.
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    const prior =
      tab?.claudeSessionId === sessionId ? (tab.liveModelStats ?? null) : null;
    const compactionContextSeed =
      options?.preserveCompactionContextSeed === true ? prior : null;

    this.tabManager.applyLoadedSessionStats(
      tabId,
      stats,
      stats.model ?? null,
      options?.budget,
    );

    // A targeted compaction reload reads immutable history, which may still
    // describe the pre-compaction generation. Its context snapshot must never
    // displace the fresh post-compaction seed; the next live usage frame owns
    // that replacement. Ordinary resumes retain their existing behavior.
    if (compactionContextSeed) {
      this.tabManager.setLiveModelStats(tabId, compactionContextSeed);
      return;
    }

    const snapshot = stats.contextSnapshot;
    if (!snapshot) {
      const carried =
        this.sameModel(prior, stats.model) &&
        trustedContextWindow(prior?.contextCapacity, prior?.model ?? '') !==
          null
          ? contextFillStats(prior, prior?.contextUsed)
          : null;
      this.tabManager.setLiveModelStats(
        tabId,
        carried ??
          (stats.model
            ? {
                model: stats.model,
                contextKnown: false,
                contextUsed: 0,
                contextWindow: 0,
                contextPercent: 0,
              }
            : null),
      );
      return;
    }
    const derived = deriveLiveModelStats(
      [
        {
          model: snapshot.model,
          inputTokens: 0,
          outputTokens: 0,
          costUSD: 0,
          contextWindow: snapshot.contextWindow ?? 0,
          contextCapacity: snapshot.contextCapacity,
          lastTurnContextTokens: snapshot.contextTokens,
        },
      ],
      { hasCompacted: false },
    );
    if (derived) {
      const carried =
        trustedContextWindow(
          derived.live.contextCapacity,
          derived.live.model,
        ) === null &&
        this.sameModel(prior, snapshot.model) &&
        trustedContextWindow(prior?.contextCapacity, prior?.model ?? '') !==
          null
          ? contextFillStats(prior, snapshot.contextTokens)
          : null;
      this.tabManager.setLiveModelStats(tabId, carried ?? derived.live);
    }
  }

  private sameModel(
    prior: LiveModelStatsPayload | null,
    model: string | null | undefined,
  ): boolean {
    return (
      !!model &&
      !!prior &&
      normalizeModelKey(prior.model) === normalizeModelKey(model)
    );
  }

  /**
   * Activating resume stays successful when the transcript loaded and the
   * live query did not. Append that failure the same way a failed start or
   * continue does, after the loaded messages are already on the tab.
   */
  private showResumeActivationFailure(
    tabId: string,
    opts: SwitchSessionOptions | undefined,
    targetTabId: TabId | undefined,
    data: ChatResumeResult | undefined,
  ): void {
    if (opts?.activate !== true || targetTabId !== undefined) return;
    if (!data || data.activated !== false) return;
    const activationError = data.activationError;
    if (typeof activationError !== 'string' || activationError.length === 0) {
      return;
    }
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (!tab) return;
    this.resumeNotice.flagIfResumeFailed(
      data.activationErrorCode,
      tabId,
      tab.claudeSessionId,
    );
    const text = mapChatSendFailureText(
      data.activationErrorCode,
      activationError,
      activationError,
    );
    this.tabManager.setMessages(tabId, [
      ...tab.messages,
      createExecutionChatMessage({
        id: MessageId.create(),
        role: 'assistant',
        rawContent: `Message delivery failed. ${text}`,
      }),
    ]);
  }

  /**
   * Push a `chat:resume` payload's CLI session references into the agent
   * monitor and record the session as hydrated, so a surface that resolves the
   * same session later skips its own `session:cli-sessions` fetch.
   */
  private applyCliSessions(
    cliSessions: CliSessionReference[] | undefined,
    sessionId: SessionId,
  ): void {
    if (!cliSessions || cliSessions.length === 0) return;
    this._cliSessionsRestored.add(sessionId);
    if (!this.hasCliOutputLoadState(sessionId, cliSessions)) {
      this.agentMonitorStore.loadCliSessions(cliSessions, sessionId);
    }
    this.releaseHaltedCliOutput(sessionId);
  }

  private cliOutputLoadKey(sessionId: string, agentId: string): string {
    return `${sessionId} ${agentId}`;
  }

  private currentBindingTabIds(sessionId: string): ReadonlySet<string> {
    return new Set(
      this.tabManager
        .tabs()
        .filter((tab) => tab.claudeSessionId === sessionId)
        .map((tab) => tab.id),
    );
  }

  private sameBindings(
    left: ReadonlySet<string>,
    right: ReadonlySet<string>,
  ): boolean {
    return (
      left.size === right.size && [...left].every((tabId) => right.has(tabId))
    );
  }

  private isCliOutputLoadCurrent(state: CliOutputLoadState): boolean {
    return (
      this.cliOutputLoads.get(
        this.cliOutputLoadKey(state.sessionId, state.agentId),
      ) === state &&
      this.sameBindings(
        state.bindingTabIds,
        this.currentBindingTabIds(state.sessionId),
      )
    );
  }

  private invalidateChangedCliOutputBindings(
    bindings: readonly {
      readonly tabId: string;
      readonly sessionId: string | null;
    }[],
  ): void {
    for (const [key, state] of this.cliOutputLoads) {
      const current = new Set(
        bindings
          .filter((binding) => binding.sessionId === state.sessionId)
          .map((binding) => binding.tabId),
      );
      if (this.sameBindings(state.bindingTabIds, current)) continue;
      state.abortController?.abort();
      this.cliOutputLoads.delete(key);
    }
  }

  private hasCliOutputLoadState(
    sessionId: SessionId,
    cliSessions: readonly CliSessionReference[],
  ): boolean {
    return cliSessions.some(({ agentId }) => {
      const key = this.cliOutputLoadKey(sessionId, agentId);
      const state = this.cliOutputLoads.get(key);
      if (!state) return false;
      if (this.isCliOutputLoadCurrent(state)) return true;
      state.abortController?.abort();
      this.cliOutputLoads.delete(key);
      return false;
    });
  }

  private serveCliOutputDemand(
    demand: readonly { readonly sessionId: string; readonly agentId: string }[],
  ): void {
    const demanded = new Set(
      demand.map(({ sessionId, agentId }) =>
        this.cliOutputLoadKey(sessionId, agentId),
      ),
    );
    for (const key of this.haltedCliOutputLoads.keys()) {
      if (!demanded.has(key)) this.haltedCliOutputLoads.delete(key);
    }
    for (const { sessionId, agentId } of demand) {
      if (this.cliOutputSessionsLoading.has(sessionId)) continue;
      if (
        this.haltedCliOutputLoads.has(this.cliOutputLoadKey(sessionId, agentId))
      )
        continue;
      this.cliOutputSessionsLoading.add(sessionId);
      void this.loadDemandedCliOutput(sessionId, agentId).finally(() => {
        this.cliOutputSessionsLoading.delete(sessionId);
        this._cliOutputServeEpoch.update((epoch) => epoch + 1);
      });
    }
  }

  private async loadDemandedCliOutput(
    sessionId: string,
    agentId: string,
  ): Promise<void> {
    const key = this.cliOutputLoadKey(sessionId, agentId);
    try {
      let outcome = await this.loadCliOutputForAgent(sessionId, agentId);
      if (outcome === 'stale') {
        this.restartCliOutputHistory(sessionId, agentId);
        outcome = await this.loadCliOutputForAgent(sessionId, agentId);
      }
      if (outcome === 'stale') {
        this.haltedCliOutputLoads.set(key, sessionId);
        console.warn(
          '[SessionLoaderService] CLI output cursor stayed stale after a restart',
          { sessionId, agentId },
        );
        return;
      }
      const state = this.cliOutputLoads.get(key);
      const progress = this.agentMonitorStore.cliOutputProgress(
        sessionId,
        agentId,
      );
      if (
        state?.done === true &&
        this.isCliOutputLoadCurrent(state) &&
        progress?.done !== true
      ) {
        this.haltedCliOutputLoads.set(key, sessionId);
      }
    } catch (error: unknown) {
      this.haltedCliOutputLoads.set(key, sessionId);
      this._cliSessionsRestored.delete(sessionId);
      console.warn('[SessionLoaderService] Failed to page CLI output', {
        sessionId,
        error,
      });
    }
  }

  private restartCliOutputHistory(sessionId: string, agentId: string): void {
    const key = this.cliOutputLoadKey(sessionId, agentId);
    this.cliOutputLoads.get(key)?.abortController?.abort();
    this.cliOutputLoads.delete(key);
    this.agentMonitorStore.resetCliOutputHistory(sessionId, agentId);
  }

  private releaseHaltedCliOutput(sessionId: string): void {
    for (const [key, haltedSessionId] of this.haltedCliOutputLoads) {
      if (haltedSessionId === sessionId) this.haltedCliOutputLoads.delete(key);
    }
    this._cliOutputServeEpoch.update((epoch) => epoch + 1);
  }

  private loadCliOutputForAgent(
    sessionId: string,
    agentId: string,
  ): Promise<CliOutputLoadOutcome> {
    const key = this.cliOutputLoadKey(sessionId, agentId);
    let state = this.cliOutputLoads.get(key);
    if (state && !this.isCliOutputLoadCurrent(state)) {
      state.abortController?.abort();
      this.cliOutputLoads.delete(key);
      state = undefined;
    }
    if (!state) {
      // A binding change drops the load state, not the card. Resume from what
      // the card already merged so a restart never re-requests merged pages; a
      // card rebuilt by `loadCliSessions` reports no progress and starts over.
      const progress = this.agentMonitorStore.cliOutputProgress(
        sessionId,
        agentId,
      );
      state = {
        sessionId,
        agentId,
        generation: ++this.cliOutputGeneration,
        bindingTabIds: this.currentBindingTabIds(sessionId),
        cursor: progress?.cursor,
        done: progress?.done ?? false,
        inFlight: null,
        abortController: null,
      };
      this.cliOutputLoads.set(key, state);
    }
    if (state.done) return Promise.resolve('settled');
    if (state.inFlight) return state.inFlight;

    const promise = this.runCliOutputLoad(state).finally(() => {
      if (state?.inFlight === promise) state.inFlight = null;
    });
    state.inFlight = promise;
    return promise;
  }

  private async runCliOutputLoad(
    state: CliOutputLoadState,
  ): Promise<CliOutputLoadOutcome> {
    while (!state.done && this.isCliOutputLoadCurrent(state)) {
      const requestCursor = state.cursor;
      const abortController = new AbortController();
      state.abortController = abortController;
      const result = await this.claudeRpcService.call(
        'session:cli-output-page',
        {
          sessionId: state.sessionId,
          agentId: state.agentId,
          cursor: requestCursor,
          maxBytes: 128 * 1024,
        },
        { signal: abortController.signal },
      );
      if (
        !this.isCliOutputLoadCurrent(state) ||
        state.generation !==
          this.cliOutputLoads.get(
            this.cliOutputLoadKey(state.sessionId, state.agentId),
          )?.generation ||
        state.cursor !== requestCursor
      ) {
        return 'settled';
      }
      state.abortController = null;
      if (!result.success && result.errorCode === 'OUTPUT_CURSOR_STALE') {
        return 'stale';
      }
      if (!result.success || !result.data) {
        throw new Error(result.error ?? 'CLI output page request failed');
      }
      const nextCursor = result.data.nextCursor ?? undefined;
      if (!result.data.done && (!nextCursor || nextCursor === requestCursor)) {
        throw new Error(
          'CLI output page returned an invalid continuation cursor',
        );
      }
      this.agentMonitorStore.appendCliOutputPage(
        state.sessionId,
        state.agentId,
        result.data.items,
        { requestCursor, nextCursor, done: result.data.done },
      );
      state.cursor = nextCursor;
      state.done = result.data.done;
    }
    return 'settled';
  }

  /**
   * Restore CLI agent sessions for the active tab after webview reopens.
   *
   * When the webview is first opened, tabs are restored from localStorage with
   * messages intact, but AgentMonitorStore starts empty. This method fetches
   * CLI sessions from the backend metadata for the active tab's session and
   * loads them into the agent monitor panel.
   */
  async restoreCliSessionsForActiveTab(): Promise<void> {
    const sessionId = this.tabManager.activeTab()?.claudeSessionId;
    if (!sessionId) return;
    await this.restoreCliSessionsForSession(sessionId);
  }

  /**
   * Restore CLI agent sessions for one specific session.
   *
   * Every chat surface calls this for its own session as soon as that session
   * resolves, so a canvas tile hydrates its agent panel whether or not it is
   * the active tab. The bootstrap-time active-tab restore only ever covered
   * one surface, which left every other tile permanently showing "No agents"
   * for CLI agents spawned in a prior run.
   *
   * Runs at most once per session per app run: re-fetching would resurrect
   * cards the user cleared by hand via "Clear completed".
   */
  async restoreCliSessionsForSession(sessionId: SessionId): Promise<void> {
    if (this._cliSessionsRestored.has(sessionId)) return;
    this._cliSessionsRestored.add(sessionId);

    try {
      const result = await this.claudeRpcService.call('session:cli-sessions', {
        sessionId,
      });

      const cliSessions = result?.data?.cliSessions;
      if (result?.success && cliSessions && cliSessions.length > 0) {
        if (!this.hasCliOutputLoadState(sessionId, cliSessions)) {
          this.agentMonitorStore.loadCliSessions(cliSessions, sessionId);
        }
        this.releaseHaltedCliOutput(sessionId);
        return;
      }
      if (!result?.success) {
        // A failed RPC RESOLVES here — `ClaudeRpcService.call` reports a
        // timeout or a handler error as `{ success: false }` and never throws.
        // Keeping the guard set on that path retired the session's only
        // retryable restore for the rest of the app run, so the panel stayed
        // empty however many times the user reopened the session.
        this._cliSessionsRestored.delete(sessionId);
        console.warn(
          '[SessionLoaderService] session:cli-sessions failed; will retry',
          { sessionId, error: result?.error },
        );
      }
    } catch (error) {
      this._cliSessionsRestored.delete(sessionId);
      console.warn(
        '[SessionLoaderService] Failed to restore CLI sessions:',
        error,
      );
    }
  }

  /**
   * Clear the resumable subagents signal.
   *
   * Called when the user sends a message that triggers context injection
   * (chat:continue), so the banner dismisses immediately at turn start.
   * The backend auto-injects interrupted agent context into the prompt
   * and clears them from the registry, so the frontend should mirror this.
   */
  clearResumableSubagents(): void {
    this._resumableSubagents.set([]);
  }

  /**
   * Replace the resumable subagents signal for a session.
   *
   * Called after a live abort (chat:abort) returns the subagents it
   * interrupted, so the resume banner appears without reloading the session.
   */
  setResumableSubagents(agents: SubagentRecord[], sessionId: string): void {
    this._resumableSubagents.set(this.withoutDismissed(agents));
    this._resumableSubagentsSessionId = sessionId;
  }

  /**
   * Remove a single resumable subagent by toolCallId.
   *
   * Called when the user resumes one specific agent so that only that
   * agent is removed from the banner while others remain visible.
   */
  removeResumableSubagent(toolCallId: string): void {
    this._resumableSubagents.update((agents) =>
      agents.filter((a) => a.toolCallId !== toolCallId),
    );
  }

  /**
   * Dismiss interrupted subagents for good (the banner's X).
   *
   * Removes them from the signal at once, then tells the backend per owning
   * session (`parentSessionId`) so the next `chat:resume` stops returning
   * them; a record with no owning session cannot be addressed and is only
   * hidden locally. A failed RPC is logged and not rolled back: the user
   * asked to hide these agents, and re-adding them would bring back the
   * banner they just closed.
   */
  async dismissResumableSubagents(agents: SubagentRecord[]): Promise<void> {
    if (agents.length === 0) return;

    for (const agent of agents) {
      this._dismissedSubagentIds.add(agent.toolCallId);
    }
    this._resumableSubagents.update((current) =>
      this.withoutDismissed(current),
    );

    const bySession = new Map<string, string[]>();
    for (const agent of agents) {
      if (!agent.parentSessionId) continue;
      const ids = bySession.get(agent.parentSessionId) ?? [];
      ids.push(agent.toolCallId);
      bySession.set(agent.parentSessionId, ids);
    }

    await Promise.all(
      [...bySession].map(async ([sessionId, toolCallIds]) => {
        try {
          // The id comes from the backend's own record, not from user input.
          const result = await this.claudeRpcService.call(
            'chat:dismiss-resumable-subagents',
            { sessionId: sessionId as SessionId, toolCallIds },
          );
          // A transport failure resolves as `success: false`; a handler
          // failure arrives as a successful call whose payload says so.
          if (!result.success || result.data?.success === false) {
            console.warn(
              '[SessionLoaderService] chat:dismiss-resumable-subagents failed; dismissed agents may return on reload',
              { sessionId, error: result.error ?? result.data?.error },
            );
          }
        } catch (error) {
          console.warn(
            '[SessionLoaderService] Failed to dismiss resumable subagents:',
            error,
          );
        }
      }),
    );
  }

  private withoutDismissed(agents: SubagentRecord[]): SubagentRecord[] {
    return agents.filter((a) => !this._dismissedSubagentIds.has(a.toolCallId));
  }

  /**
   * Called for the active tab and each canvas-visible tab bound to a session.
   * A binding first seen while `loaded` was restored from storage: queue its
   * one transcript check. Restore coerces every in-flight status to `loaded`,
   * but a liveness probe can mark a hidden restored tab as streaming before it
   * is first shown. A provider-session tab is checked then too, because its
   * journal holds the running reply. Any other binding first seen in another
   * status is never checked.
   */
  private observeSessionTab(
    sessionId: SessionId,
    tabId: string,
    status: string,
  ): void {
    const key = `${tabId}|${sessionId}`;
    if (
      status === 'loaded' &&
      this.staleRestoredTabs.has(key) &&
      this.tabManager.activeTabId() === tabId &&
      !this.anyTabStreaming()
    ) {
      this.staleRestoredTabs.delete(key);
      void this.reloadStaleRestoredTab(sessionId, TabId.from(tabId));
      return;
    }
    if (this.checkedRestoredTabs.has(key)) return;
    if (status === 'fresh' || status === 'draft') return;
    if (status !== 'loaded' || this.unidentifiedRestoredTabs.has(key)) {
      const restored = this.restoredBindings.has(key);
      const providerId = restored
        ? this.restoredProvider(sessionId, tabId)
        : undefined;
      if (restored && providerId === undefined) {
        // The session list can still be loading. Decide at the next status.
        this.unidentifiedRestoredTabs.add(key);
        return;
      }
      if (
        providerId === undefined ||
        !isProviderSessionProviderId(providerId)
      ) {
        this.checkedRestoredTabs.add(key);
        return;
      }
    }
    this.checkedRestoredTabs.add(key);
    this.restoredCheckQueue.push({ sessionId, tabId: TabId.from(tabId) });
    void this.drainRestoredTabChecks();
  }

  /** A tab gets its own provider id only from a resume, so ask the list too. */
  private restoredProvider(
    sessionId: SessionId,
    tabId: string,
  ): string | undefined {
    return (
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab.providerId ??
      this._sessions().find((session) => session.id === sessionId)?.providerId
    );
  }

  private async drainRestoredTabChecks(): Promise<void> {
    if (this.restoredCheckRunning) return;
    this.restoredCheckRunning = true;
    try {
      for (
        let next = this.restoredCheckQueue.shift();
        next;
        next = this.restoredCheckQueue.shift()
      ) {
        const key = `${next.tabId}|${next.sessionId}`;
        const stale = await this.refreshResumableSubagentsForSession(
          next.sessionId,
          next.tabId,
        );
        // Skipped (another load of the session was in flight) or failed:
        // forget the check so the next activation or reveal tries again.
        if (stale === null) {
          this.checkedRestoredTabs.delete(key);
          continue;
        }
        if (!stale) continue;
        if (stale === 'live') {
          await this.reloadStaleRestoredTab(next.sessionId, next.tabId, true);
          continue;
        }
        if (
          this.tabManager.activeTabId() === next.tabId &&
          !this.anyTabStreaming()
        ) {
          await this.reloadStaleRestoredTab(next.sessionId, next.tabId);
        } else {
          // A targeted load resets the global node maps and session id, so a
          // tile that is only visible waits until it is activated, and no
          // reload starts while another tab streams.
          this.staleRestoredTabs.add(key);
        }
      }
    } finally {
      this.restoredCheckRunning = false;
    }
  }

  /** A targeted reload resets shared session state; no tab may be streaming. */
  private anyTabStreaming(): boolean {
    return this.tabManager
      .tabs()
      .some((tab) => this.tabManager.isTabStreaming(tab.id));
  }

  /**
   * Replay the transcript into a restored tab whose cached messages are older
   * than the transcript on disk, in place and without `activate`. At most once
   * per tab binding per page, and never while the tab is busy, except for a
   * provider journal (`live`). That journal holds the running reply, and later
   * chunks have no message to join without it. The resync path fences those
   * chunks and accepts a tab with a live session.
   */
  private async reloadStaleRestoredTab(
    sessionId: SessionId,
    tabId: TabId,
    live = false,
  ): Promise<void> {
    const key = `${tabId}|${sessionId}`;
    if (this.reloadedRestoredTabs.has(key)) return;
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (!tab || tab.claudeSessionId !== sessionId) return;
    if (live) {
      // Replay writes active-workspace tabs only. Check again on return.
      if (!this.tabManager.tabs().some((candidate) => candidate.id === tabId)) {
        this.checkedRestoredTabs.delete(key);
        return;
      }
    } else if (tab.status !== 'loaded') {
      return;
    }
    this.reloadedRestoredTabs.add(key);
    try {
      await this.switchSession(sessionId, {
        targetTabId: tabId,
        ...(live ? { reason: 'resync' as const } : {}),
      });
    } catch (error) {
      console.warn(
        '[SessionLoaderService] Reloading a stale restored tab failed; it keeps its cached messages',
        { sessionId, error },
      );
    }
    if (!live) return;
    // A failed resync, or one that ended in another workspace, leaves the tab
    // cleared. Put the cached messages back.
    const after = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (after?.claudeSessionId !== sessionId) return;
    // A newer resync owns the tab until it settles.
    if (!this.latestResync.has(`${sessionId}:${tabId}`)) {
      if (after.messages.length === 0 && tab.messages.length > 0)
        this.tabManager.setMessages(tabId, tab.messages);
      if (after.status === 'resuming')
        this.tabManager.applyResumeFailure(tabId);
    }
    if (!this.tabManager.tabs().some((candidate) => candidate.id === tabId)) {
      this.reloadedRestoredTabs.delete(key);
      this.checkedRestoredTabs.delete(key);
    }
  }

  /**
   * Copies the child state or the Delegate first mode of a `chat:resume` reply
   * to its tab. A mode the tab already has can be an unsent toggle: it stays.
   */
  private applyResumedDelegateFirst(
    tabId: string,
    reply: ChatResumeResult | undefined,
  ): void {
    if (!reply || reply.cancelled === true) return;
    if (reply.isChildSession === true) {
      this.tabManager.setChildSession(tabId, true);
    } else if (
      (reply.delegateFirst === 'delegate-first' ||
        reply.delegateFirst === 'hands-on') &&
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab.delegateFirst ===
        undefined
    ) {
      this.tabManager.setDelegateFirst(
        tabId,
        reply.delegateFirst === 'delegate-first',
      );
    }
  }

  /**
   * Transcript check for a tab restored from storage. Calls chat:resume to
   * populate the backend registry and recover resumable subagents, stats and
   * CLI sessions, and compares the transcript tail with the cached messages.
   * Resolves `true` only when the tail proves the cache is behind, `'live'`
   * when a provider journal holds a reply that the cache lacks, and
   * `null` when the check was skipped or failed and may run again.
   */
  private async refreshResumableSubagentsForSession(
    sessionId: SessionId,
    tabId: TabId,
  ): Promise<boolean | 'live' | null> {
    if (this._inFlightSessions.has(sessionId)) {
      return null;
    }
    let stale: boolean | 'live' | null = false;

    try {
      let resolveSettled: () => void = () => undefined;
      const settled = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });
      this._inFlightSessions.set(sessionId, {
        reason: 'load',
        settled,
        resolve: resolveSettled,
      });
      const workspacePath = this.vscodeService.config().workspaceRoot;
      const result = await this.claudeRpcService.call(
        'chat:resume',
        {
          sessionId,
          tabId,
          workspacePath,
          historyPage: this.historyPaging.tailRequest(),
        },
        { timeout: SessionLoaderService.RESUME_TIMEOUT_MS },
      );
      if (!result.success) {
        console.warn(
          '[SessionLoaderService] chat:resume failed for a restored session; agent cards and resumable subagents were not recovered',
          { sessionId, error: result.error },
        );
        return null;
      }

      const restoredTab =
        this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
      if (!restoredTab || restoredTab.claudeSessionId !== sessionId) {
        return false;
      }
      this.applyResumedDelegateFirst(tabId, result.data);
      const cached = restoredTab.messages ?? [];
      const tail = result.data?.events ?? [];
      stale = providerReplyMissing(tail, sessionId, cached)
        ? 'live'
        : cachedMessagesBehindTail(cached, tail);

      // Cached tabs already have their parent messages, but the monitor and
      // child execution stores are new after a renderer or app restart.
      // A recovery failure must not skip the tail, stats and CLI updates below.
      try {
        this.historyReplayer.restoreNativeCompletedChildren(
          result.data?.events ?? [],
          tabId,
          sessionId,
          result.data?.providerId ?? restoredTab.providerId,
        );
      } catch (error) {
        console.error(
          '[SessionLoaderService] Native child recovery failed for cached tab',
          error,
        );
      }

      this.historyPaging.recordTail(tabId, result.data);

      const stats = result.data?.stats;
      if (stats) {
        this.applyResumeStats(tabId, sessionId, stats, {
          budget: result.data?.budget,
        });
      } else {
        // Keep the tab's snapshot; only the context badge is cleared.
        this.tabManager.setLiveModelStats(tabId, null);
      }

      const resumableSubagents = this.withoutDismissed(
        result.data?.resumableSubagents ?? [],
      );
      // The banner belongs to the active tab; a canvas tile checked while
      // another tab is active must not replace it.
      if (
        resumableSubagents.length > 0 &&
        this.tabManager.activeTabSessionId() === sessionId
      ) {
        this._resumableSubagents.set(resumableSubagents);
        this._resumableSubagentsSessionId = sessionId;
        console.log(
          '[SessionLoaderService] Populated resumableSubagents for restored session',
          { sessionId, count: resumableSubagents.length },
        );
      }

      // Repopulate the agent-monitor sidebar for a restored session. The
      // chat:resume payload carries the full (unfiltered) CLI session list,
      // unlike the session:cli-sessions endpoint used by
      // restoreCliSessionsForActiveTab() which drops ptah-cli refs lacking a
      // ptahCliId. Without this, CLI agents spawned in a prior run never
      // reappear in the sidebar after a webview/app reopen even though they
      // are persisted and returned by the backend.
      this.applyCliSessions(result.data?.cliSessions, sessionId);
    } catch (error) {
      console.warn(
        '[SessionLoaderService] Failed to check resumable subagents for restored session',
        error,
      );
      // A proven stale tab still reloads; anything else may be checked again.
      if (!stale) stale = null;
    } finally {
      const entry = this._inFlightSessions.get(sessionId);
      this._inFlightSessions.delete(sessionId);
      entry?.resolve();
    }
    return stale;
  }

  /**
   * Create a new session
   * Delegates to SessionManager for session creation logic
   */
  async createNewSession(): Promise<void> {}
}
