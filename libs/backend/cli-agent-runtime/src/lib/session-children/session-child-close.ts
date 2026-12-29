/**
 * Unified child session close action (TASK_2026_2529_f5c5, P6 of TASK_2026_2512_e30c).
 *
 * Ends a quiet child, clears it from the parent's child registry, and closes
 * its renderer tab in one lifecycle step. Refuses with a structured code when
 * a child has active work, queued messages, unsent input, a pending
 * permission, or an in-flight handoff.
 * When a finished child's tab cannot close immediately because a turn is still
 * winding down, schedules a deferred tab close until that turn finishes.
 *
 * Never deletes worktrees, branches, or transcripts.
 */
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import {
  SessionId,
  type AgentSessionCloseTabTarget,
  type ChildTabCloseSkipReason,
} from '@ptah-extension/shared';
import type { ChildTabCloseOutcome } from './child-tab-closer.port';
import {
  hasUndeliveredWakingCompletion,
  type SessionChildRecord,
} from './session-child.registry';
import type {
  SessionChildCloseForTaskQuery,
  SessionChildCloseForTaskResult,
  SessionChildCloseQuery,
  SessionChildCloseRefusalReason,
  SessionChildCloseResult,
  SessionChildCloseTabOutcome,
  SessionChildLookupRefusal,
} from './session-spawner.port';

export const DEFERRED_TAB_CLOSE_RETRY_MS = 500;
export const DEFERRED_TAB_CLOSE_MAX_ATTEMPTS = 10;

export interface SessionChildCloseHost {
  readonly isDisposed: () => boolean;
  readonly ownedPending: (
    callerSessionId: string | undefined,
    childSessionId: string,
  ) => SessionChildRecord | undefined;
  readonly resolveOwned: (
    callerSessionId: string | undefined,
    childSessionId: string,
  ) =>
    | { readonly ok: true; readonly child: SessionChildRecord }
    | { readonly ok: false; readonly refusal: SessionChildLookupRefusal };
  readonly getRecord: (
    childSessionId: string,
  ) => SessionChildRecord | undefined;
  readonly listAllRecords: () => readonly SessionChildRecord[];
  readonly isStartupInProgress: (childSessionId: string) => boolean;
  readonly hasPendingHandoff: (childSessionId: string) => boolean;
  readonly hasPendingDelivery: (id: string) => boolean;
  readonly hasPendingPermission: (child: SessionChildRecord) => boolean;
  readonly hasQueuedMessages: (child: SessionChildRecord) => boolean;
  readonly hasLiveTurn: (child: SessionChildRecord) => boolean;
  readonly reserveCloseOwnership: (childSessionId: string) => () => void;
  readonly endQuietChild: (
    childSessionId: string,
    sdkSessionId?: string,
  ) => Promise<{ readonly stopped: boolean; readonly detail?: string }>;
  readonly finalizeEndedChild: (childSessionId: string) => void;
  /** Clear an ended child; an undelivered quiet note stays collectable. */
  readonly removeEndedChild: (childSessionId: string) => boolean;
  readonly closeTabs: (
    targets: readonly AgentSessionCloseTabTarget[],
  ) => Promise<readonly ChildTabCloseOutcome[]>;
  readonly watchTurnEnd: (
    childSessionId: string,
    sdkSessionId: string | null,
    onQuiet: () => void,
  ) => boolean;
  readonly log: (message: string) => void;
}

interface DeferredTabCloseEntry {
  readonly target: Extract<
    AgentSessionCloseTabTarget,
    { sessionId: string | null }
  >;
  attempts: number;
  inFlight: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const LIVE_TAB_REFUSAL: Partial<
  Record<ChildTabCloseSkipReason, SessionChildCloseRefusalReason>
> = {
  'unsent-input': 'unsent-input',
  'queued-message': 'queued-messages',
  'permission-prompt': 'pending-permission',
  'live-turn': 'live-turn',
  'background-work': 'live-turn',
};

function refuse(
  reason: SessionChildCloseRefusalReason,
  detail: string,
): SessionChildCloseResult {
  return { ok: false, reason, detail };
}

function toTabOutcome(
  reply: ChildTabCloseOutcome | undefined,
): SessionChildCloseTabOutcome {
  if (!reply) return { outcome: 'unavailable' };
  return reply.outcome === 'skipped'
    ? { outcome: 'skipped', reason: reply.reason }
    : { outcome: reply.outcome };
}

function matchesTaskOrBranch(
  child: SessionChildRecord,
  query: SessionChildCloseForTaskQuery,
  normalizedRoot: string,
  sessionIds: ReadonlySet<string>,
): boolean {
  if (
    !normalizedRoot ||
    normalizeWorkspaceRoot(child.workspaceRoot) !== normalizedRoot
  ) {
    return false;
  }
  // A branch can be reused after merge. A newer task link takes priority.
  if (child.taskId) return child.taskId === query.taskId;
  if (query.branch && child.branch === query.branch) return true;
  if (sessionIds.has(child.childSessionId)) return true;
  if (child.sdkSessionId && sessionIds.has(child.sdkSessionId)) return true;
  return false;
}

export class SessionChildCloseController {
  private readonly closing = new Set<string>();
  private readonly deferredTabs = new Map<string, DeferredTabCloseEntry>();

  constructor(
    private readonly host: SessionChildCloseHost,
    private readonly retryDelayMs: number = DEFERRED_TAB_CLOSE_RETRY_MS,
    private readonly maxRetryAttempts: number = DEFERRED_TAB_CLOSE_MAX_ATTEMPTS,
  ) {}

  async close(query: SessionChildCloseQuery): Promise<SessionChildCloseResult> {
    const caller = SessionId.safeParse(query.callerSessionId?.trim());
    if (!caller) {
      return refuse('unattributed-caller', 'Caller session id is required.');
    }

    const pending = this.host.ownedPending(
      query.callerSessionId,
      query.childSessionId,
    );
    if (pending) {
      return refuse(
        'starting',
        `session ${pending.childSessionId} is still starting (branch ${pending.branch}); nothing was closed.`,
      );
    }

    const owned = this.host.resolveOwned(
      query.callerSessionId,
      query.childSessionId,
    );
    if (!owned.ok) {
      return refuse(owned.refusal.reason, owned.refusal.detail);
    }

    const child = owned.child;
    const id = child.childSessionId;
    if (this.host.isStartupInProgress(id)) {
      return refuse(
        'starting',
        `session ${id} is still starting (branch ${child.branch}); nothing was closed.`,
      );
    }
    if (this.closing.has(id) || this.host.isDisposed()) {
      return refuse(
        'still-active',
        'Session close is already running or the host is shutting down.',
      );
    }
    this.closing.add(id);
    try {
      return await this.closeOwned(child);
    } finally {
      this.closing.delete(id);
    }
  }

  matchingChildren(
    query: SessionChildCloseForTaskQuery,
  ): readonly SessionChildRecord[] {
    const normalizedRoot = query.mainRoot
      ? normalizeWorkspaceRoot(query.mainRoot)
      : '';
    const linkedIds = new Set(
      (query.sessionIds ?? []).map((id) => id.trim()).filter(Boolean),
    );
    return this.host
      .listAllRecords()
      .filter((child) =>
        matchesTaskOrBranch(child, query, normalizedRoot, linkedIds),
      );
  }

  async closeForTask(
    query: SessionChildCloseForTaskQuery,
  ): Promise<SessionChildCloseForTaskResult> {
    const candidates = this.matchingChildren(query);
    const closed: string[] = [];
    const deferred: string[] = [];
    const skipped: {
      readonly sessionId: string;
      readonly reason: SessionChildCloseRefusalReason;
    }[] = [];

    for (const child of candidates) {
      // Earlier closes can yield to relinking or succession.
      if (this.host.getRecord(child.childSessionId) !== child) continue;
      const result = await this.close({
        callerSessionId: child.parentSessionId,
        childSessionId: child.childSessionId,
      });
      if (result.ok) {
        closed.push(result.childSessionId);
        if (result.tab.outcome === 'deferred') {
          deferred.push(result.childSessionId);
        }
      } else {
        skipped.push({
          sessionId: child.childSessionId,
          reason: result.reason,
        });
      }
    }

    return { closed, deferred, skipped };
  }

  /** Notify when a session turn settles or ends so any deferred tab close retries immediately. */
  onTurnSettled(sessionId: string): void {
    const key = sessionId.trim();
    if (!key || this.host.isDisposed()) return;
    for (const [tabId, entry] of this.deferredTabs) {
      if (tabId === key || entry.target.sessionId === key) {
        entry.attempts = 0;
        void this.retryDeferredTab(tabId);
      }
    }
  }

  hasDeferredTab(tabId: string): boolean {
    return this.deferredTabs.has(tabId);
  }

  dispose(): void {
    for (const entry of this.deferredTabs.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.deferredTabs.clear();
  }

  private checkBlockers(
    child: SessionChildRecord,
  ): SessionChildCloseResult | null {
    const id = child.childSessionId;
    if (
      this.host
        .listAllRecords()
        .some(
          (record) =>
            record.parentSessionId === id ||
            record.parentSessionId === child.sdkSessionId,
        )
    ) {
      return refuse('still-active', 'This session still owns child sessions.');
    }
    if (this.host.hasPendingHandoff(id)) {
      return refuse(
        'pending-handoff',
        `session ${id} has a handoff or succession in flight; nothing was closed.`,
      );
    }
    const completion = this.checkCompletion(child);
    if (completion) return completion;
    if (this.host.hasPendingPermission(child)) {
      return refuse(
        'pending-permission',
        `session ${id} has a pending permission request; resolve it before closing.`,
      );
    }
    if (
      child.undeliveredHeldMessages?.length ||
      this.host.hasQueuedMessages(child)
    ) {
      return refuse(
        'queued-messages',
        `session ${id} has queued messages waiting to run; nothing was closed.`,
      );
    }
    if (this.host.hasLiveTurn(child)) {
      return refuse(
        'live-turn',
        `session ${id} has a live turn or background work running; wait for it to finish or stop it with ptah_session_stop first.`,
      );
    }
    return null;
  }

  private checkCompletion(
    child: SessionChildRecord,
  ): SessionChildCloseResult | null {
    // A quiet note does not refuse: `removeEndedChild` keeps it collectable.
    return hasUndeliveredWakingCompletion(child) ||
      this.host.hasPendingDelivery(child.childSessionId)
      ? refuse('held-completion', 'The child has an undelivered completion.')
      : null;
  }

  private async closeOwned(
    child: SessionChildRecord,
  ): Promise<SessionChildCloseResult> {
    const id = child.childSessionId;
    const blocker = this.checkBlockers(child);
    if (blocker) return blocker;

    // Probe without closing. Recheck ownership before retiring the child so
    // renderer-only blockers (unsent input, queued follow-ups, permission
    // prompts, or an in-flight streaming turn) refuse cleanly without ending
    // or removing the child.
    const target: Extract<
      AgentSessionCloseTabTarget,
      { sessionId: string | null }
    > = {
      tabId: id,
      sessionId: child.sdkSessionId ?? null,
    };
    const [tabReply] = await this.host.closeTabs([
      { tabId: id, checkSessionId: target.sessionId },
    ]);
    if (
      !tabReply ||
      tabReply.tabId !== id ||
      tabReply.outcome === 'unavailable' ||
      tabReply.outcome === 'closed'
    ) {
      return refuse(
        'still-active',
        'The renderer could not confirm that the tab is safe to close.',
      );
    }
    let deferred =
      !!child.terminalStatus &&
      tabReply?.outcome === 'skipped' &&
      tabReply.reason === 'live-turn';
    if (
      tabReply.outcome === 'skipped' &&
      tabReply.reason !== 'safe-to-close' &&
      !deferred
    ) {
      return refuse(
        LIVE_TAB_REFUSAL[tabReply.reason] ?? 'still-active',
        `session ${id} tab cannot close (${tabReply.reason}); nothing was closed.`,
      );
    }

    const current = this.host.getRecord(id);
    if (
      !current ||
      this.host.isDisposed() ||
      current.parentSessionId !== child.parentSessionId ||
      current.sdkSessionId !== child.sdkSessionId ||
      current.taskId !== child.taskId ||
      current.branch !== child.branch ||
      current.succeededBy !== child.succeededBy
    ) {
      return refuse('still-active', 'Session changed during tab close.');
    }
    const postBlocker = this.checkBlockers(current);
    if (postBlocker) return postBlocker;
    if (!current.terminalStatus) {
      const releaseOwnership = this.host.reserveCloseOwnership(id);
      try {
        const stop = await this.host.endQuietChild(id, current.sdkSessionId);
        if (!stop.stopped) {
          return refuse(
            'still-active',
            stop.detail ??
              `session ${id} is still active and could not be ended quietly; nothing was cleared.`,
          );
        }
        const stoppedChild = this.host.getRecord(id);
        if (
          !stoppedChild ||
          this.host.isDisposed() ||
          stoppedChild.sdkSessionId !== current.sdkSessionId
        ) {
          return refuse('still-active', 'Session changed during stop.');
        }
        this.host.finalizeEndedChild(id);
        const completion = this.checkCompletion(stoppedChild);
        if (completion) return completion;
      } finally {
        releaseOwnership();
      }
    }

    const cleared = this.host.removeEndedChild(id);
    let tab = toTabOutcome(tabReply);
    if (!deferred && tabReply.outcome !== 'not-open') {
      const [reply] = await this.host.closeTabs([target]);
      tab = toTabOutcome(reply);
      deferred =
        tab.outcome === 'unavailable' ||
        (tab.outcome === 'skipped' && tab.reason === 'live-turn');
    }
    if (deferred)
      this.scheduleDeferredTabClose(target, tab.outcome === 'unavailable');
    return {
      ok: true,
      childSessionId: id,
      label: child.label,
      alreadyFinished: !!child.terminalStatus,
      cleared,
      tab: deferred ? { outcome: 'deferred' } : tab,
    };
  }

  private scheduleDeferredTabClose(
    target: Extract<AgentSessionCloseTabTarget, { sessionId: string | null }>,
    unavailable: boolean,
  ): void {
    if (this.host.isDisposed()) return;
    const existing = this.deferredTabs.get(target.tabId);
    if (existing?.timer) clearTimeout(existing.timer);
    const entry: DeferredTabCloseEntry = {
      target,
      attempts: 0,
      inFlight: false,
    };
    this.deferredTabs.set(target.tabId, entry);

    const watchingRoot = this.host.watchTurnEnd(
      target.tabId,
      target.sessionId,
      () => {
        void this.retryDeferredTab(target.tabId);
      },
    );
    if (!watchingRoot || unavailable) {
      this.armRetryTimer(entry);
    }
  }

  private armRetryTimer(
    entry: DeferredTabCloseEntry,
    delay = this.retryDelayMs,
  ): void {
    if (this.host.isDisposed()) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void this.retryDeferredTab(entry.target.tabId);
    }, delay);
    entry.timer.unref?.();
  }

  private async retryDeferredTab(tabId: string): Promise<void> {
    if (this.host.isDisposed()) return;
    const entry = this.deferredTabs.get(tabId);
    if (!entry || entry.inFlight) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    entry.inFlight = true;
    entry.attempts += 1;
    try {
      const [reply] = await this.host.closeTabs([entry.target]);
      if (this.deferredTabs.get(tabId) !== entry) return;
      if (!reply || reply.outcome === 'unavailable') {
        this.retryUnavailableTab(entry);
        return;
      }
      if (reply.outcome === 'skipped' && reply.reason === 'live-turn') {
        if (entry.attempts < this.maxRetryAttempts) {
          this.armRetryTimer(entry);
        } else {
          this.host.log(
            `deferred tab close for ${tabId} waiting for a turn event after ${entry.attempts} attempts`,
          );
        }
        return;
      }
      this.deferredTabs.delete(tabId);
      this.host.log(
        `deferred tab close for ${tabId} settled: ${reply?.outcome ?? 'unavailable'}`,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - deferred close never disrupts host lifecycle.
      if (this.deferredTabs.get(tabId) === entry)
        this.retryUnavailableTab(entry);
      this.host.log(
        `deferred tab close for ${tabId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      entry.inFlight = false;
    }
  }

  private retryUnavailableTab(entry: DeferredTabCloseEntry): void {
    const exponent = Math.min(
      6,
      Math.max(0, entry.attempts - this.maxRetryAttempts + 1),
    );
    this.armRetryTimer(
      entry,
      Math.min(30_000, this.retryDelayMs * 2 ** exponent),
    );
  }
}
