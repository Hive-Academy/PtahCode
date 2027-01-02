/**
 * Tab-state persistence projection.
 *
 * One place decides WHAT of a `TabState` reaches `localStorage` and WHEN a
 * write is worth making. Both persistence paths use it — the active workspace
 * (`TabManagerService._doSaveTabState`) and the background workspaces
 * (`TabWorkspacePartitionService._saveWorkspaceTabsToStorage`).
 *
 * ## Why the projection exists
 *
 * `TabState.streamingState` is the live flat-event model: `Map`s of every
 * event, per-message index, accumulators. Both readers
 * (`TabManagerService.loadTabState`, `_loadWorkspaceTabsFromStorage`) null it
 * on the way back in — a restored tab NEVER gets a streaming state — so every
 * byte spent serializing it was spent to be thrown away. `Map`s serialize to
 * `{}` so the visible size was mostly `messageEventIds` (up to
 * `STREAMING_EVENT_CAP` ids), but the object still had to be walked on every
 * save, and saves happen on every streaming flush.
 *
 * `attachedBinding` is documented on `TabState` as never persisted (a restored
 * tab is by definition not attached to a messaging binding) and both readers
 * null it too. Same deal.
 *
 * Everything else is kept verbatim, INCLUDING each message's finalized
 * `ExecutionNode` tree (`ExecutionChatMessage.streamingState`). That tree is
 * not redundant: nothing re-fetches a restored tab's transcript. On reload
 * `SessionLoaderService` calls `chat:resume` only to recover resumable
 * subagents and explicitly discards the returned `events` / `messages`
 * ("already cached from localStorage"), and `MessageBubbleComponent` renders
 * `message.streamingState` for finalized messages. Dropping it would blank
 * every restored tool call, thinking block and agent bubble.
 *
 * ## Why the equality check exists
 *
 * `saveTabState()` is called from `updateTabInternal`, i.e. on every streaming
 * flush. During a turn the only fields that move are `streamingState` (not
 * persisted) and `lastActivityAt`. Comparing the projected fields against the
 * last state actually written lets that whole class of call skip the
 * `JSON.stringify` + synchronous `localStorage.setItem` entirely, instead of
 * paying it for a byte-identical result. This is cheaper and stricter than
 * hashing the serialized string: it never materializes the string at all.
 *
 * The comparison is `===` per field, which is exact BECAUSE every mutator in
 * `TabManagerService` is immutable (`{ ...existingTab, ...updates }`, fresh
 * `messages` arrays). That is guideline 4 of the chat-state CLAUDE.md, not an
 * assumption made here. A future mutator that edits a tab field in place would
 * be missed by this check — and would also break the signal-equality contract
 * the whole lib rests on, so it is one bug, not two.
 */

import { z } from 'zod';
import {
  CHILD_SETTING_SOURCES,
  EFFORT_LEVELS,
  type ChildSettingSource,
  type EffortLevel,
} from '@ptah-extension/shared';
import { isWorkflowKind } from '@ptah-extension/chat-types';
import type {
  BotTabBinding,
  SessionStatus,
  TabAgentOrigin,
  TabState,
  TabViewMode,
} from '@ptah-extension/chat-types';
import { DEFAULT_SESSION_NAME_PATTERN } from './session-identity';
import { restoredHandoffLineage } from './tab-handoff-lineage';
import { readTabTarget } from './tab-owner';

/** A tab without a target is a local tab. Every other kind is not. */
export function isLocalTab(tab: Pick<TabState, 'target'>): boolean {
  return tab.target === undefined || tab.target.kind === 'local';
}

/**
 * The identity fields of one stored tab.
 *
 * A local tab keeps `target` absent, so its session id has one home. For every
 * other tab the session id is null: the record can never match a local session.
 */
function restoredIdentity(
  tab: TabState,
  workspaceKey: string | null,
): Pick<TabState, 'target' | 'claudeSessionId'> {
  // A record written with an undefined session id has no such key.
  const claudeSessionId = tab.claudeSessionId ?? null;
  const target = readTabTarget(
    { target: tab.target, claudeSessionId },
    workspaceKey,
  );
  if (target.kind !== 'local') return { target, claudeSessionId: null };
  if (target.workspaceKey !== workspaceKey) {
    return {
      target: {
        kind: 'quarantined',
        reason: 'The saved chat location does not match its folder.',
      },
      claudeSessionId: null,
    };
  }
  return { target: undefined, claudeSessionId };
}

function legacyTitleOrigin(tab: TabState): 'default' | 'history' {
  const isRecognizedDefaultName = (value: string): boolean =>
    value === 'New Chat' || DEFAULT_SESSION_NAME_PATTERN.test(value);
  return tab.claudeSessionId == null &&
    tab.messages.length === 0 &&
    isRecognizedDefaultName(tab.name) &&
    isRecognizedDefaultName(tab.title)
    ? 'default'
    : 'history';
}

/**
 * Storage-format version. UNCHANGED at 2 across the projection: the projection
 * only ever REMOVES fields that both readers already discard, so a blob written
 * by the old code and a blob written by the new one are read identically. No
 * migration is needed, and bumping the version would make every existing reader
 * (`state.version !== 2 → return`) silently drop the user's restored tabs.
 */
export const PERSISTED_TAB_STATE_VERSION = 2;

/**
 * Fields dropped on the way to storage. Both readers null these, so persisting
 * them is pure write amplification.
 */
const NON_PERSISTED_TAB_KEYS: ReadonlySet<string> = new Set([
  'streamingState',
  'attachedBinding',
  'commandCenterRoleUnenforced',
  'commandCenterRolePending',
  'lastTurnStateRevision',
  'lastTurnStateSessionId',
  'liveBudgetStage',
]);

/**
 * Granularity at which `lastActivityAt` alone is allowed to force a write.
 *
 * It advances on EVERY `updateTabInternal`, so treating it as a plain field
 * would make the equality check useless during streaming — the one case it
 * exists for. A drift smaller than this is not worth a synchronous
 * `localStorage` write across every open tab; the value is a display/ordering
 * timestamp, and it is written exactly as-is the moment anything else about the
 * tab changes (which a finished turn always does, via `messages`).
 */
export const LAST_ACTIVITY_PERSIST_GRANULARITY_MS = 30_000;

/** The serialized envelope both readers expect. */
export interface PersistedTabState {
  readonly tabs: readonly TabState[];
  readonly activeTabId: string | null;
  readonly version: number;
}

/** Strip the fields no reader restores. Shape is otherwise identical. */
export function projectTabForPersist(tab: TabState): TabState {
  return {
    ...tab,
    workflow: isWorkflowKind(tab.workflow) ? tab.workflow : undefined,
    firstMessagePreamble: isWorkflowKind(tab.workflow)
      ? tab.firstMessagePreamble
      : null,
    // Persist the once-only marker with the title. Without it, a reload could
    // mistake an auto-titled session for an untouched default and derive again.
    // Only recognized placeholder/generated names on a pre-feature empty draft
    // remain eligible. An unknown legacy name is conservatively user-owned.
    titleOrigin: tab.titleOrigin ?? legacyTitleOrigin(tab),
    streamingState: null,
    attachedBinding: null,
    commandCenterRoleUnenforced: undefined,
    commandCenterRolePending: undefined,
    lastTurnStateRevision: undefined,
    lastTurnStateSessionId: undefined,
    // A live budget stage belongs to the turn that produced it.
    liveBudgetStage: null,
  };
}

/**
 * Build the storage envelope for a tab set.
 *
 * Legacy Setup tabs (D6, TASK_2026_2330) are left out: Setup runs live in
 * Setup records now, so a tab of either Setup workflow is never written again.
 * An active id that pointed at one is written as `null`.
 */
export function buildPersistedTabState(
  tabs: readonly TabState[],
  activeTabId: string | null,
): PersistedTabState {
  const kept = tabs.filter((tab) => !isLegacySetupWorkflow(tab.workflow));
  return {
    tabs: kept.map(projectTabForPersist),
    activeTabId:
      activeTabId !== null && kept.some((tab) => tab.id === activeTabId)
        ? activeTabId
        : null,
    version: PERSISTED_TAB_STATE_VERSION,
  };
}

/** The two workflows whose tabs were replaced by Setup run records (D6). */
export type LegacySetupWorkflow =
  'setup-agent-generation' | 'setup-project-prompt';

/** One dropped Setup tab, handed once to the Setup run store. */
export interface LegacySetupTab {
  readonly tabId: string;
  readonly workflow: LegacySetupWorkflow;
  readonly workspacePath: string;
  readonly lastActivityAt: number;
}

function isLegacySetupWorkflow(value: unknown): value is LegacySetupWorkflow {
  return value === 'setup-agent-generation' || value === 'setup-project-prompt';
}

/**
 * Setup tabs dropped on restore and not yet consumed.
 *
 * Module state on purpose: chat-state cannot import setup-wizard, and the
 * restore path runs in the `TabManagerService` constructor, before any Setup
 * store exists. Bounded by the number of tabs in storage; drained by
 * {@link consumeLegacySetupTabs}.
 */
const pendingLegacySetupTabs = new Map<string, LegacySetupTab>();

/**
 * Take the Setup tabs dropped on restore since the last call (D6).
 *
 * One-shot: the queue is drained, so a second call returns `[]` until another
 * workspace with legacy Setup tabs is restored. `SetupRunStore` calls it on
 * init and adopts each entry into a Setup record.
 */
export function consumeLegacySetupTabs(): ReadonlyArray<LegacySetupTab> {
  const taken = [...pendingLegacySetupTabs.values()];
  pendingLegacySetupTabs.clear();
  return taken;
}

/**
 * Remove legacy Setup tabs from a restored set and queue them for hand-off.
 *
 * A tab restored without a known workspace (the pre-workspace global key)
 * is dropped without a hand-off entry: the contract needs a workspace path,
 * and the Setup store adopts such runs from `wizard:get-resumable-run`.
 */
function dropLegacySetupTabs(
  tabs: readonly TabState[],
  workspacePath: string | undefined,
): TabState[] {
  const kept: TabState[] = [];
  const workspace = workspacePath?.trim() ?? '';
  const now = Date.now();
  for (const tab of tabs) {
    if (!isLegacySetupWorkflow(tab.workflow)) {
      kept.push(tab);
      continue;
    }
    if (workspace && typeof tab.id === 'string' && tab.id) {
      const { lastActivityAt } = tab;
      pendingLegacySetupTabs.set(`${workspace}\u0000${tab.id}`, {
        tabId: tab.id,
        workflow: tab.workflow,
        workspacePath: workspace,
        lastActivityAt:
          Number.isFinite(lastActivityAt) &&
          lastActivityAt > 0 &&
          lastActivityAt <= now
            ? lastActivityAt
            : 0,
      });
    }
  }
  return kept;
}

/**
 * Statuses that describe work IN FLIGHT and therefore cannot survive a reload.
 *
 * Each one is a promise the process that made it can no longer keep:
 * `streaming` and `resuming` name an SDK query that died with the old page,
 * `switching` names a half-finished tab switch, `awaiting-background` names
 * background tasks whose completion event will never arrive, and `sleeping`
 * names session crons the old process registered. A tab restored in any of
 * them shows a spinner and a stop button forever, and the composer stays gated
 * on a turn that already ended. A restored tab re-learns its real state from
 * `session:status` (`SessionLivenessReconcilerService`).
 */
const NON_RESTORABLE_STATUSES: ReadonlySet<SessionStatus> = new Set([
  'streaming',
  'resuming',
  'switching',
  'awaiting-background',
  'sleeping',
]);

/** The retired view-mode value, only ever read from old stored blobs. */
const LEGACY_COMPACT_TALL_VIEW_MODE = 'compact-tall';

/**
 * Stored view mode, validated.
 *
 * Persisted JSON is external input. The one retired value is the legacy
 * `'compact-tall'` mode, which migrates to `'compact'`; every other value
 * passes through unchanged.
 */
function restoredViewMode(tab: TabState): TabViewMode | undefined {
  const storedMode: string | undefined = tab.viewMode;
  return storedMode === LEGACY_COMPACT_TALL_VIEW_MODE
    ? 'compact'
    : tab.viewMode;
}

const MAX_CHILD_MODEL_LENGTH = 200;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isValidChildModel(value: unknown): value is string {
  return isNonEmptyString(value) && value.length <= MAX_CHILD_MODEL_LENGTH;
}

function isEffortLevel(value: unknown): value is EffortLevel {
  return EFFORT_LEVELS.some((level) => level === value);
}

function isChildSettingSource(value: unknown): value is ChildSettingSource {
  return CHILD_SETTING_SOURCES.some((source) => source === value);
}

/**
 * Stored agent origin, validated (TASK_2026_584).
 *
 * `agentOrigin` is persisted on purpose — it is a fact of the session, not a
 * live flag — so it is written verbatim by {@link projectTabForPersist}. On
 * the way back in it is external input: a malformed record is dropped rather
 * than rendered, and the tab restores as an ordinary tab.
 */
function restoredAgentOrigin(tab: TabState): TabAgentOrigin | undefined {
  const raw: unknown = tab.agentOrigin;
  if (!raw || typeof raw !== 'object') return undefined;
  const origin = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(origin['parentTabId']) ||
    !isNonEmptyString(origin['label']) ||
    typeof origin['branch'] !== 'string' ||
    typeof origin['worktreePath'] !== 'string' ||
    typeof origin['startedAt'] !== 'number' ||
    !Number.isFinite(origin['startedAt'])
  ) {
    return undefined;
  }
  const parentSessionId = origin['parentSessionId'];
  const taskId = origin['taskId'];
  const model = origin['model'];
  const effort = origin['effort'];
  const modelSource = origin['modelSource'];
  const effortSource = origin['effortSource'];
  return {
    parentTabId: origin['parentTabId'],
    parentSessionId: isNonEmptyString(parentSessionId) ? parentSessionId : null,
    label: origin['label'],
    branch: origin['branch'],
    worktreePath: origin['worktreePath'],
    ...(isNonEmptyString(taskId) ? { taskId } : {}),
    startedAt: origin['startedAt'],
    ...(isValidChildModel(model) ? { model } : {}),
    ...(isEffortLevel(effort) ? { effort } : {}),
    ...(isChildSettingSource(modelSource) ? { modelSource } : {}),
    ...(isChildSettingSource(effortSource) ? { effortSource } : {}),
  };
}

/** Stored bot binding, validated. A malformed record is dropped. */
function restoredBotBinding(tab: TabState): BotTabBinding | undefined {
  const raw: unknown = tab.bot;
  if (!raw || typeof raw !== 'object') return undefined;
  const binding = raw as Record<string, unknown>;
  const botId = binding['botId'];
  const botName = binding['botName'];
  const workspaceRoot = binding['workspaceRoot'];
  const conversationId = binding['conversationId'];
  if (
    !isNonEmptyString(botId) ||
    !isNonEmptyString(botName) ||
    !isNonEmptyString(workspaceRoot) ||
    !isNonEmptyString(conversationId)
  ) {
    return undefined;
  }
  return { botId, botName, workspaceRoot, conversationId };
}

/** A persisted marker is trusted only after all of its fields are checked. */
export function validCommandCenterOrigin(
  value: unknown,
): value is NonNullable<TabState['commandCenterOrigin']> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const marker = value as Record<string, unknown>;
  return (
    isNonEmptyString(marker['workspaceId']) &&
    typeof marker['createdAt'] === 'number' &&
    Number.isFinite(marker['createdAt']) &&
    marker['createdAt'] >= 0 &&
    marker['version'] === 1
  );
}

/**
 * Bring one stored tab back to a state the running app can own.
 *
 * The single definition of "restored tab", used by BOTH readers —
 * `TabManagerService.loadTabState` (legacy/active-workspace key) and
 * `TabWorkspacePartitionService._loadWorkspaceTabsFromStorage` (per-workspace
 * keys). They were two hand-written object spreads that had already drifted:
 * the workspace loader coerced only `streaming` and `awaiting-background`
 * (leaving `resuming`/`switching` to restore as phantom in-flight tabs) and
 * never cleared `queuedContent`/`queuedOptions`, so a message the user typed
 * during a turn in a background workspace was auto-sent on the next turn
 * completion — days later, into whatever session the tab had by then.
 *
 * The projection written by {@link projectTabForPersist} is the mirror of this:
 * `streamingState` and `attachedBinding` are dropped on the way out and nulled
 * on the way back in, so neither can arrive from an older blob either.
 */
export function sanitizeRestoredTab(
  tab: TabState,
  workspaceKey: string | null = null,
): TabState {
  const identity = restoredIdentity(tab, workspaceKey);
  // Command Center records name local sessions only.
  const commandCenter =
    isLocalTab(identity) && validCommandCenterOrigin(tab.commandCenterOrigin);
  const providerId = z
    .string()
    .trim()
    .min(1)
    .max(128)
    .safeParse(tab.providerId);
  const bot = restoredBotBinding(tab);
  const sanitized: TabState & { compactHeightUnits?: unknown } = {
    ...tab,
    ...identity,
    providerId: providerId.success ? providerId.data : undefined,
    workflow: isWorkflowKind(tab.workflow) ? tab.workflow : undefined,
    firstMessagePreamble:
      isWorkflowKind(tab.workflow) &&
      typeof tab.firstMessagePreamble === 'string'
        ? tab.firstMessagePreamble
        : null,
    // Persisted, but external input on the way back: a malformed record is
    // dropped and the tab restores as an ordinary one.
    agentOrigin: restoredAgentOrigin(tab),
    bot,
    // The host decides whether a bot still runs. A stale live flag would also
    // stop the session loader from filling the restored tab.
    hasLiveSession: bot ? false : tab.hasLiveSession,
    isChildSession: tab.isChildSession === true ? true : undefined,
    handoffFrom: restoredHandoffLineage(tab.handoffFrom),
    commandCenterOrigin: commandCenter ? tab.commandCenterOrigin : undefined,
    commandCenterHandsOn: commandCenter && tab.commandCenterHandsOn === true,
    delegateFirst:
      !validCommandCenterOrigin(tab.commandCenterOrigin) &&
      !restoredAgentOrigin(tab) &&
      tab.isChildSession !== true &&
      typeof tab.delegateFirst === 'boolean'
        ? tab.delegateFirst
        : undefined,
    viewMode: restoredViewMode(tab),
    // Mirror projectTabForPersist explicitly. Only a recognized placeholder or
    // generated name on an empty draft is safe to treat as default.
    titleOrigin: tab.titleOrigin ?? legacyTitleOrigin(tab),
    // The live flat-event model belongs to a process that no longer exists.
    streamingState: null,
    status: NON_RESTORABLE_STATUSES.has(tab.status) ? 'loaded' : tab.status,
    // Follow-ups are not tab state any more (TASK_2026_884): the backend
    // holds them per session and `QueuedFollowUpStore` mirrors them, filled
    // again from `chat:queued-list` when the session view opens. A legacy
    // blob's renderer-side queue is dropped so nothing auto-sends it.
    queuedContent: null,
    queuedOptions: null,
    // Messaging attachment is a live, push-driven flag — a restored tab is
    // never attached. Clear so a stale flag can't leave it read-only.
    attachedBinding: null,
    commandCenterRoleUnenforced: undefined,
    commandCenterRolePending: undefined,
    // These tasks died with the old process. For a session the host still
    // runs, the reconciler's `turn_state` brings the list back.
    pendingBackgroundTasks: [],
    // The backend revision counter belongs to the old process too; the
    // reconciler's first `turn_state` must never be dropped as a replay.
    lastTurnStateRevision: undefined,
    lastTurnStateSessionId: undefined,
    // The live stage was an estimate for a turn that ended with the old
    // process; an older blob may still carry one, so it must not flash at the
    // start of the next turn.
    liveBudgetStage: null,
  };

  // Legacy tolerance: a pre-R9s blob can still carry the retired
  // `compactHeightUnits` key (the old compact-tile grid height). Dropped from
  // this fresh copy so it cannot re-enter memory — or, via the persist
  // spread, a later save.
  delete sanitized.compactHeightUnits;

  return sanitized;
}

/**
 * Bring a whole stored tab set back. See {@link sanitizeRestoredTab}.
 *
 * Tabs of the two legacy Setup workflows are dropped (D6) and, when the
 * workspace is known, queued for {@link consumeLegacySetupTabs}.
 */
export function sanitizeRestoredTabs(
  tabs: readonly TabState[],
  workspacePath?: string,
): TabState[] {
  return dropLegacySetupTabs(tabs, workspacePath).map((tab) =>
    sanitizeRestoredTab(tab, workspacePath ?? null),
  );
}

/**
 * True when two tabs would serialize to the same persisted bytes.
 *
 * Key-driven rather than field-listed so a new `TabState` field is compared
 * automatically instead of silently escaping persistence.
 */
export function tabPersistEqual(a: TabState, b: TabState): boolean {
  if (a === b) return true;

  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of keys) {
    if (NON_PERSISTED_TAB_KEYS.has(key)) continue;
    if (key === 'lastActivityAt') continue;
    if (left[key] !== right[key]) return false;
  }

  return (
    Math.abs((a.lastActivityAt ?? 0) - (b.lastActivityAt ?? 0)) <
    LAST_ACTIVITY_PERSIST_GRANULARITY_MS
  );
}

/** True when two tab sets (order included) would serialize identically. */
export function tabSetPersistEqual(
  a: readonly TabState[],
  b: readonly TabState[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!tabPersistEqual(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Snapshot of what was last written to a given storage key, held so the next
 * save can decide whether it has anything new to say.
 */
export interface PersistedSnapshot {
  readonly key: string;
  // A collected generation costs one extra save. Never pin old transcripts.
  readonly tabs: WeakRef<readonly TabState[]>;
  readonly activeTabId: string | null;
}

/** First back-off window after a failed write. */
export const PERSIST_BACKOFF_BASE_MS = 5_000;

/** Ceiling on the back-off window, however many writes have failed. */
export const PERSIST_BACKOFF_MAX_MS = 5 * 60_000;

/**
 * A failed tab-state write (INV-10).
 *
 * A `localStorage` quota failure is not transient in the way a retry loop
 * hopes: the payload only grows while the session runs, so every later save
 * fails the same way — after first paying `JSON.stringify` over every tab's
 * finalized transcript on the renderer main thread. The record lets the next
 * saves skip that work for a doubling window instead.
 */
export interface PersistFailure {
  readonly key: string;
  /** Epoch ms of the failure. */
  readonly failedAt: number;
  /** 0 for the first failure under `key`, +1 for each consecutive one. */
  readonly attempt: number;
  /** Size of the tab set that failed; a smaller set is retried at once. */
  readonly tabCount: number;
}

/** `min(5 s × 2^attempt, 5 min)`. */
export function persistBackoffMs(attempt: number): number {
  return Math.min(
    PERSIST_BACKOFF_BASE_MS * 2 ** attempt,
    PERSIST_BACKOFF_MAX_MS,
  );
}

/** The failure record after a write under `key` failed at `now`. */
export function nextPersistFailure(
  previous: PersistFailure | null,
  key: string,
  tabCount: number,
  now: number,
): PersistFailure {
  const attempt = previous?.key === key ? previous.attempt + 1 : 0;
  return { key, failedAt: now, attempt, tabCount };
}

/**
 * True when a save to `key` should be skipped without serializing anything.
 *
 * Only a failure under the same key backs off — another workspace's key is a
 * different payload. A closed tab shrinks the payload, which is exactly the
 * change that can make a quota-bound write succeed, so it retries immediately.
 * The teardown flush does not consult this at all.
 */
export function persistBackedOff(
  failure: PersistFailure | null,
  key: string,
  tabCount: number,
  now: number,
): boolean {
  if (!failure || failure.key !== key) return false;
  if (tabCount < failure.tabCount) return false;
  return now < failure.failedAt + persistBackoffMs(failure.attempt);
}

/** True when `tabs`/`activeTabId` under `key` differ from what was written. */
export function persistNeeded(
  snapshot: PersistedSnapshot | null,
  key: string,
  tabs: readonly TabState[],
  activeTabId: string | null,
): boolean {
  if (!snapshot) return true;
  if (snapshot.key !== key) return true;
  if (snapshot.activeTabId !== activeTabId) return true;
  const previous = snapshot.tabs.deref();
  return !previous || !tabSetPersistEqual(previous, tabs);
}
