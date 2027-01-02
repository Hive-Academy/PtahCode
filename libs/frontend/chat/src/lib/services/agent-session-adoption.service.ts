import {
  DOCUMENT,
  DestroyRef,
  Injectable,
  Injector,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import {
  CHILD_SETTING_SOURCES,
  EFFORT_LEVELS,
  MESSAGE_TYPES,
  agentSessionStartupUpdateSchema,
  normalizeWorkspaceRoot,
  SessionId,
  type ChildSettingSource,
  type EffortLevel,
  type AgentSessionOpenedPayload,
  type AgentSessionStartupRow,
  type AgentSessionStartupSnapshot,
  type SessionHandoffLinkedPayload,
  type SessionHandoffOpenedPayload,
} from '@ptah-extension/shared';
import {
  TabId,
  TabManagerService,
  type AgentSessionAdoptionMode,
} from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import { SessionLoaderService } from './chat-store/session-loader.service';
import { readHiddenStarts, saveHiddenStarts } from './hidden-session-starts';

/**
 * A late-adopted agent tab whose history has not been loaded and that may be
 * loaded now: bound to a session, not live, not mid-turn, and empty.
 *
 * A tab that already holds messages is never reloaded. `switchSession`
 * replaces the transcript wholesale (`applyResumingSession` clears
 * `messages`, then the on-disk JSONL is replayed; `staleSnapshot` applies only
 * to compaction reloads), so loading over turns that streamed in before the
 * first activation could lose an in-flight turn. Such a tab is live anyway:
 * every streamed turn passes `turn_state: generating`, which sets
 * `hasLiveSession`.
 */
function needsAgentHistoryLoad(tab: TabState | null): tab is TabState & {
  claudeSessionId: SessionId;
} {
  return (
    tab?.agentOrigin !== undefined &&
    tab.claudeSessionId !== null &&
    tab.hasLiveSession !== true &&
    tab.status === 'loaded' &&
    tab.messages.length === 0
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Validate an `AgentSessionOpenedPayload` received from the backend, either
 * as the `agentSession:opened` push or inside a `chat:agent-sessions` result
 * (TASK_2026_584). Returns `null` for anything that is not one; the caller
 * logs and drops it. Hand-written like the other wire parsers, to keep Zod
 * out of the initial bundle.
 */
export function parseAgentSessionOpenedPayload(
  value: unknown,
): AgentSessionOpenedPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  const sessionId = p['sessionId'];
  const parentSessionId = p['parentSessionId'];
  const taskId = p['taskId'];
  if (
    !isNonEmptyString(p['tabId']) ||
    !isNonEmptyString(p['parentTabId']) ||
    !isNonEmptyString(p['workspaceRoot']) ||
    !isNonEmptyString(p['worktreePath']) ||
    typeof p['branch'] !== 'string' ||
    !isNonEmptyString(p['label']) ||
    typeof p['displayPrompt'] !== 'string' ||
    typeof p['startedAt'] !== 'number' ||
    !Number.isFinite(p['startedAt']) ||
    (sessionId !== null && !isNonEmptyString(sessionId)) ||
    (parentSessionId !== null && !isNonEmptyString(parentSessionId)) ||
    (taskId !== undefined && typeof taskId !== 'string')
  ) {
    return null;
  }
  return {
    tabId: p['tabId'],
    sessionId,
    parentTabId: p['parentTabId'],
    parentSessionId,
    workspaceRoot: p['workspaceRoot'],
    worktreePath: p['worktreePath'],
    branch: p['branch'],
    label: p['label'],
    ...(isNonEmptyString(taskId) ? { taskId } : {}),
    // The host resolved these for the child. Dropping them left the tab
    // dropdowns on the global default and made a follow-up send it.
    ...(isNonEmptyString(p['model']) ? { model: p['model'] } : {}),
    ...(isEffort(p['effort']) ? { effort: p['effort'] } : {}),
    ...(isSettingSource(p['modelSource'])
      ? { modelSource: p['modelSource'] }
      : {}),
    ...(isSettingSource(p['effortSource'])
      ? { effortSource: p['effortSource'] }
      : {}),
    displayPrompt: p['displayPrompt'],
    startedAt: p['startedAt'],
  };
}

function isEffort(value: unknown): value is EffortLevel {
  return (
    typeof value === 'string' &&
    (EFFORT_LEVELS as readonly string[]).includes(value)
  );
}

function isSettingSource(value: unknown): value is ChildSettingSource {
  return (
    typeof value === 'string' &&
    (CHILD_SETTING_SOURCES as readonly string[]).includes(value)
  );
}

/**
 * Validate a `SessionHandoffOpenedPayload` received as the
 * `sessionHandoff:opened` push (TASK_2026_655). Returns `null` for anything
 * that is not one; the caller logs and drops it. Hand-written like
 * {@link parseAgentSessionOpenedPayload}.
 */
export function parseSessionHandoffOpenedPayload(
  value: unknown,
): SessionHandoffOpenedPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  const fromSessionId = p['fromSessionId'];
  if (
    !isNonEmptyString(p['tabId']) ||
    !isNonEmptyString(p['fromTabId']) ||
    (fromSessionId !== null && !isNonEmptyString(fromSessionId)) ||
    !isNonEmptyString(p['workspaceRoot']) ||
    !isNonEmptyString(p['cwd']) ||
    !isNonEmptyString(p['label']) ||
    typeof p['displayPrompt'] !== 'string' ||
    typeof p['startedAt'] !== 'number' ||
    !Number.isFinite(p['startedAt'])
  ) {
    return null;
  }
  return {
    tabId: p['tabId'],
    fromTabId: p['fromTabId'],
    fromSessionId,
    workspaceRoot: p['workspaceRoot'],
    cwd: p['cwd'],
    label: p['label'],
    displayPrompt: p['displayPrompt'],
    ...(isNonEmptyString(p['model']) ? { model: p['model'] } : {}),
    startedAt: p['startedAt'],
  };
}

/**
 * Validate a `SessionHandoffLinkedPayload` received as the
 * `sessionHandoff:linked` push (TASK_2026_876): both ends of the durable
 * handoff edge are non-empty strings. Returns `null` for anything else; the
 * caller logs and drops it. Hand-written like
 * {@link parseSessionHandoffOpenedPayload}.
 */
export function parseSessionHandoffLinkedPayload(
  value: unknown,
): SessionHandoffLinkedPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  const fromSessionId = p['fromSessionId'];
  const toSessionId = p['toSessionId'];
  if (!isNonEmptyString(fromSessionId) || !isNonEmptyString(toSessionId)) {
    return null;
  }
  return { fromSessionId, toSessionId };
}

/**
 * AgentSessionAdoptionService — late adoption of agent-started child tabs
 * (TASK_2026_584).
 *
 * The `agentSession:opened` push reaches only a webview that is running when
 * the child starts. A webview that reloads, or a panel whose parent lives in
 * a workspace it had not loaded yet, asks the backend for the children still
 * live (`chat:agent-sessions`) and adopts the ones it is missing. Adoption is
 * `TabManagerService.adoptAgentSessionTab(..., 'late')`: idempotent and gated
 * on this panel holding the parent tab.
 *
 * Runs once at bootstrap and again on every active-workspace change, from a
 * single root effect on `activeWorkspacePath$` — no timer, no poll.
 *
 * A child this service adopted, or found already present, is remembered for
 * the page's lifetime, so a child tab the user closed is not reopened by the
 * next workspace switch. The set is bounded by the number of children started
 * while this page lives.
 */
@Injectable({ providedIn: 'root' })
export class AgentSessionAdoptionService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly appState = inject(AppStateManager);
  private readonly tabManager = inject(TabManagerService);
  private readonly injector = inject(Injector);

  private readonly settled = new Set<string>();
  /**
   * One-shot marker: agent tabs whose history load was started on this page.
   * Switching back to such a tab never reloads it. Cleared for a tab only
   * when its load fails, so the next activation can try again.
   */
  private readonly historyRequested = new Set<string>();
  private started = false;
  private readonly hostWindow = inject(DOCUMENT).defaultView;
  private readonly destroyRef = inject(DestroyRef);
  private readonly startupScope = signal<{ readonly root: string | null }>({
    root: null,
  });
  // A snapshot covers every row through its revision. Keep newer removals
  // alongside changed rows so a late snapshot cannot resurrect them.
  private snapshotRevision = -1;
  private readonly startupEntries = signal(
    new Map<
      string,
      {
        readonly revision: number;
        readonly row?: AgentSessionStartupRow;
      }
    >(),
  );
  /** Reconciliation cards the user dismissed. The backend record stays. */
  private readonly hiddenStarts =
    signal<ReadonlySet<string>>(readHiddenStarts());
  private readonly cancelling = signal<ReadonlySet<string>>(new Set());
  private readonly cancelNotice = signal('');
  private readonly startupScopeIsActive = computed(() => {
    const { root } = this.startupScope();
    return root !== null && root === this.tabManager.activeWorkspacePath$();
  });
  readonly startupRows = computed(() =>
    this.startupScopeIsActive()
      ? [...this.startupEntries().values()].flatMap(({ row }) =>
          row &&
          !(
            row.state.kind === 'reconciliation-required' &&
            this.hiddenStarts().has(row.childSessionId)
          )
            ? [row]
            : [],
        )
      : [],
  );
  readonly startupCancellations = computed(() =>
    this.startupScopeIsActive() ? this.cancelling() : new Set<string>(),
  );
  readonly startupCancelNotice = computed(() =>
    this.startupScopeIsActive() ? this.cancelNotice() : '',
  );

  private readonly onStartupMessage = (event: MessageEvent<unknown>): void => {
    const message = event.data;
    if (
      typeof message !== 'object' ||
      message === null ||
      !('type' in message) ||
      message.type !== MESSAGE_TYPES.AGENT_SESSION_STARTUP_CHANGED ||
      !('payload' in message)
    )
      return;
    const parsed = agentSessionStartupUpdateSchema.safeParse(message.payload);
    if (!parsed.success) return;
    const update = parsed.data;
    const identity = update.kind === 'changed' ? update.row : update;
    const activeRoot = this.tabManager.activeWorkspacePath$();
    if (
      !activeRoot ||
      normalizeWorkspaceRoot(activeRoot) !==
        normalizeWorkspaceRoot(identity.workspaceRoot)
    )
      return;
    this.useStartupScope(activeRoot);
    const { childSessionId, revision } = identity;
    if (
      revision <= this.snapshotRevision ||
      revision <= (this.startupEntries().get(childSessionId)?.revision ?? -1)
    )
      return;
    // A start that moved on (a retry, a removal) has a new state to show.
    if (
      this.hiddenStarts().has(childSessionId) &&
      !(
        update.kind === 'changed' &&
        update.row.state.kind === 'reconciliation-required'
      )
    ) {
      this.setHiddenStarts(
        [...this.hiddenStarts()].filter((id) => id !== childSessionId),
      );
    }
    const entries = new Map(this.startupEntries());
    if (update.kind === 'changed' && !this.settled.has(childSessionId)) {
      entries.set(childSessionId, { revision, row: update.row });
    } else {
      entries.set(childSessionId, { revision });
    }
    this.startupEntries.set(entries);
  };

  /**
   * `tabId|sessionId` of the active tab while it is a late-adopted agent tab
   * awaiting its history, else null. String-equal, so the effect below runs
   * once per activation, not on every streaming tick of the active tab.
   */
  private readonly pendingHistoryLoad = computed(() => {
    const tab = this.tabManager.activeTab();
    if (!needsAgentHistoryLoad(tab)) return null;
    if (this.tabManager.isTabStreaming(tab.id)) return null;
    return `${tab.id}|${tab.claudeSessionId}`;
  });

  /**
   * Install the workspace effect and the first-activation history effect.
   * Idempotent; called once from bootstrap. Two root effects in total — no
   * timer, observer or per-tab subscription.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.hostWindow?.addEventListener('message', this.onStartupMessage);
    this.destroyRef.onDestroy(() => {
      this.hostWindow?.removeEventListener('message', this.onStartupMessage);
    });
    effect(
      () => {
        const workspaceRoot = this.tabManager.activeWorkspacePath$();
        untracked(() => void this.adoptLiveChildren(workspaceRoot));
      },
      { injector: this.injector },
    );
    effect(
      () => {
        const pending = this.pendingHistoryLoad();
        if (pending === null) return;
        const [tabId, sessionId] = pending.split('|');
        void this.loadAgentHistory(tabId, sessionId);
      },
      { injector: this.injector },
    );
  }

  /**
   * Load a late-adopted agent tab's history the first time it is shown
   * (TASK_2026_584). Without this the tab stays empty until the user finds
   * the session in the sidebar.
   *
   * Goes through `SessionLoaderService.switchSession` targeted at this tab and
   * NEVER with `activate: true`: `chat:resume` without it only reads the
   * session's JSONL, so a child still running in the backend is not touched.
   * Live events that arrive during the load are fenced by the history
   * replayer and applied after it.
   */
  async loadAgentHistory(tabId: string, sessionId: string): Promise<void> {
    if (this.historyRequested.has(tabId)) return;
    const targetTabId = TabId.safeParse(tabId);
    const session = SessionId.safeParse(sessionId);
    if (!targetTabId || !session) return;
    this.historyRequested.add(tabId);
    try {
      await this.injector
        .get(SessionLoaderService)
        .switchSession(session, { targetTabId });
    } catch (error: unknown) {
      // degradation-audit: optional-capability - the tab keeps working and
      // the sidebar can still load the session; the marker is cleared so the
      // next activation retries.
      this.historyRequested.delete(tabId);
      console.warn(
        '[AgentSessionAdoption] history load for agent tab failed:',
        error,
      );
    }
  }

  /**
   * Ask the backend for live children (scoped to `workspaceRoot` when one is
   * active) and adopt each one this panel is missing. Never throws: a failed
   * RPC leaves the children reachable from the sidebar.
   */
  async adoptLiveChildren(workspaceRoot: string | null): Promise<void> {
    const scope = this.useStartupScope(workspaceRoot);
    let sessions: unknown;
    try {
      const result = await this.rpc.call(
        'chat:agent-sessions',
        workspaceRoot ? { workspaceRoot } : {},
      );
      if (!result.success) {
        console.warn(
          '[AgentSessionAdoption] chat:agent-sessions failed:',
          result.error,
        );
        return;
      }
      if (!this.isCurrentScope(scope)) return;
      if (workspaceRoot && result.data?.startup) {
        this.applyStartupSnapshot(workspaceRoot, result.data.startup);
      }
      sessions = result.data?.sessions;
    } catch (error: unknown) {
      // degradation-audit: optional-capability - late adoption is a recovery
      // path; the missed children stay listed in the sidebar and the next
      // workspace switch asks again.
      console.warn('[AgentSessionAdoption] chat:agent-sessions threw:', error);
      return;
    }
    if (!Array.isArray(sessions)) return;

    for (const raw of sessions) {
      const descriptor = parseAgentSessionOpenedPayload(raw);
      if (!descriptor) {
        console.warn(
          '[AgentSessionAdoption] malformed agent session descriptor — dropped',
        );
        continue;
      }
      this.adopt(descriptor, 'late');
    }
  }

  private useStartupScope(root: string | null): {
    readonly root: string | null;
  } {
    const scope = this.startupScope();
    if (scope.root === root) return scope;
    const next = { root };
    this.startupScope.set(next);
    this.snapshotRevision = -1;
    this.startupEntries.set(new Map());
    this.cancelling.set(new Set());
    this.cancelNotice.set('');
    return next;
  }

  private isCurrentScope(scope: { readonly root: string | null }): boolean {
    return (
      !this.destroyRef.destroyed &&
      scope === this.startupScope() &&
      (!this.started || scope.root === this.tabManager.activeWorkspacePath$())
    );
  }

  private applyStartupSnapshot(
    workspaceRoot: string,
    snapshot: AgentSessionStartupSnapshot,
  ): void {
    if (snapshot.revision < this.snapshotRevision) return;
    const entries = new Map<
      string,
      { revision: number; row?: AgentSessionStartupRow }
    >();
    for (const row of snapshot.rows) {
      if (
        normalizeWorkspaceRoot(row.workspaceRoot) ===
          normalizeWorkspaceRoot(workspaceRoot) &&
        !this.settled.has(row.childSessionId)
      ) {
        entries.set(row.childSessionId, { revision: row.revision, row });
      }
    }
    for (const [id, entry] of this.startupEntries()) {
      if (entry.revision > snapshot.revision) entries.set(id, entry);
    }
    this.snapshotRevision = snapshot.revision;
    this.startupEntries.set(entries);
    // The start can move on while no push reaches this page. An id missing here
    // can belong to another workspace, so only a listed row clears it.
    const hidden = [...this.hiddenStarts()];
    const kept = hidden.filter((id) => {
      const row = entries.get(id)?.row;
      return !row || row.state.kind === 'reconciliation-required';
    });
    if (kept.length < hidden.length) this.setHiddenStarts(kept);
  }

  async cancelQueuedStart(row: AgentSessionStartupRow): Promise<void> {
    const scope = this.startupScope();
    const id = row.childSessionId;
    if (
      !scope.root ||
      !this.isCurrentScope(scope) ||
      this.startupEntries().get(id)?.row?.state.kind !== 'queued' ||
      this.cancelling().has(id)
    )
      return;

    this.cancelling.update((pending) => new Set(pending).add(id));
    this.cancelNotice.set('');
    try {
      const result = await this.rpc.call('chat:cancel-queued-start', {
        workspaceRoot: scope.root,
        childSessionId: id,
      });
      if (!this.isCurrentScope(scope)) return;
      switch (result.success ? result.data?.kind : undefined) {
        case 'cancelled':
          this.cancelNotice.set(`Cancelled queued start for ${row.label}.`);
          break;
        case 'already-advanced':
          this.cancelNotice.set(
            `${row.label} has already advanced past the queue.`,
          );
          break;
        case 'unavailable':
          this.cancelNotice.set(
            `The queued start for ${row.label} is unavailable.`,
          );
          break;
        default:
          this.cancelNotice.set(
            `Could not cancel the queued start for ${row.label}.`,
          );
      }
    } catch (error: unknown) {
      console.warn(
        '[AgentSessionAdoption] queued start cancellation failed:',
        error,
      );
      if (this.isCurrentScope(scope)) {
        this.cancelNotice.set(
          `Could not cancel the queued start for ${row.label}.`,
        );
      }
    } finally {
      if (this.isCurrentScope(scope)) {
        this.cancelling.update((pending) => {
          const next = new Set(pending);
          next.delete(id);
          return next;
        });
      }
    }
  }

  /**
   * Remove a failed start from the startup list. The backend publishes the
   * removal, which drops the row; this only reports a refusal.
   */
  async dismissFailedStart(row: AgentSessionStartupRow): Promise<void> {
    const scope = this.startupScope();
    const id = row.childSessionId;
    if (
      !scope.root ||
      !this.isCurrentScope(scope) ||
      this.startupEntries().get(id)?.row?.state.kind !== 'failed' ||
      this.cancelling().has(id)
    )
      return;

    this.cancelling.update((pending) => new Set(pending).add(id));
    this.cancelNotice.set('');
    try {
      const result = await this.rpc.call('chat:dismiss-failed-start', {
        workspaceRoot: scope.root,
        childSessionId: id,
      });
      if (!this.isCurrentScope(scope)) return;
      switch (result.success ? result.data?.kind : undefined) {
        case 'dismissed':
          this.cancelNotice.set(`Dismissed failed start for ${row.label}.`);
          break;
        case 'not-dismissable':
          this.cancelNotice.set(
            `${row.label} is still in use and cannot be dismissed yet.`,
          );
          break;
        default:
          this.cancelNotice.set(
            `Could not dismiss the failed start for ${row.label}.`,
          );
      }
    } catch (error: unknown) {
      console.warn(
        '[AgentSessionAdoption] failed start dismissal failed:',
        error,
      );
      if (this.isCurrentScope(scope)) {
        this.cancelNotice.set(
          `Could not dismiss the failed start for ${row.label}.`,
        );
      }
    } finally {
      if (this.isCurrentScope(scope)) {
        this.cancelling.update((pending) => {
          const next = new Set(pending);
          next.delete(id);
          return next;
        });
      }
    }
  }

  /**
   * Hide a reconciliation card in this app only. The backend needs its record
   * to retry the start, and the worktree and branch stay, so nothing is sent.
   */
  hideReconciliationCard(row: AgentSessionStartupRow): void {
    const id = row.childSessionId;
    if (
      this.startupEntries().get(id)?.row?.state.kind !==
      'reconciliation-required'
    )
      return;
    this.setHiddenStarts([...this.hiddenStarts(), id]);
    this.cancelNotice.set(
      `Dismissed ${row.label}. Its worktree and branch were not changed.`,
    );
  }

  private setHiddenStarts(ids: readonly string[]): void {
    this.hiddenStarts.set(new Set(ids));
    saveHiddenStarts(ids);
  }

  /**
   * Adopt one child tab. Used by the `agentSession:opened` push (`live`) and
   * by {@link adoptLiveChildren} (`late`). A child already settled on this
   * page is skipped. Never throws: an adoption fault must not break the
   * message handler or the loop over the remaining descriptors.
   */
  adopt(
    descriptor: AgentSessionOpenedPayload,
    mode: AgentSessionAdoptionMode,
  ): void {
    if (this.settled.has(descriptor.tabId)) return;
    try {
      const outcome = this.tabManager.adoptAgentSessionTab(descriptor, mode);
      // `parent-absent` is NOT settled: the parent's workspace may simply not
      // be loaded yet, and the next workspace switch must try again.
      if (outcome === 'adopted' || outcome === 'exists') {
        this.settled.add(descriptor.tabId);
        const entry = this.startupEntries().get(descriptor.tabId);
        if (entry?.row) {
          const entries = new Map(this.startupEntries());
          entries.set(descriptor.tabId, { revision: entry.revision });
          this.startupEntries.set(entries);
        }
        this.requestCanvasTile(descriptor.tabId, descriptor.label, false);
      }
    } catch (error: unknown) {
      // degradation-audit: optional-capability - one child's adoption fault
      // must not break the message handler or the remaining descriptors; the
      // child stays reachable from the sidebar.
      console.error('[AgentSessionAdoption] adoption failed:', error);
    }
  }

  /**
   * Adopt the tab of a session another session handed off to
   * (`sessionHandoff:opened`, TASK_2026_655). Push-only: a handoff tab this
   * webview missed is reachable from the sidebar like any chat. Never throws.
   *
   * The canvas tile takes focus exactly when the tab manager focuses the new
   * tab, which it does only when the source was the active tab.
   */
  adoptHandoff(descriptor: SessionHandoffOpenedPayload): void {
    try {
      const outcome = this.tabManager.adoptHandoffTab(descriptor);
      if (outcome !== 'adopted') return;
      this.requestCanvasTile(
        descriptor.tabId,
        descriptor.label,
        this.tabManager.activeTabId() === descriptor.tabId,
      );
    } catch (error: unknown) {
      // degradation-audit: optional-capability - a handoff adoption fault must
      // not break the message handler; the session stays reachable from the
      // sidebar.
      console.error('[AgentSessionAdoption] handoff adoption failed:', error);
    }
  }

  /**
   * Ask the Orchestra Canvas to adopt the child tab as a tile
   * (TASK_2026_612). Same signal bridge the Tasks-board launch uses
   * (F-D3): the canvas is already mounted and hydrated, so nothing else would
   * tile a tab that appears after first-visit hydration. The canvas's
   * `adoptTab` dedups, so re-adoption (e.g. `chat:agent-sessions` on webview
   * bootstrap) never doubles a tile a fresh mount already restored. A child
   * asks with `focus: false` — a child opening must not steal the focused
   * tile; a handoff tab asks with the focus its adoption gave it.
   *
   * Only the partition the canvas is showing can host the tile:
   * `adoptTab` appends to the canvas's ACTIVE workspace grid, so a child is
   * requested only when it landed in the ACTIVE partition — or in the single
   * tab set when no workspace is active (VS Code panel, `null === null`). A
   * child adopted into a BACKGROUND partition (its parent lives in another
   * workspace) must not be tiled into the wrong grid; its tile comes from
   * first-visit hydration when the user switches to that workspace. The
   * request carries that workspace, so a canvas that only mounts later —
   * after a workspace switch — drops it rather than tiling a foreign
   * workspace's child into the now-active grid.
   */
  private requestCanvasTile(
    tabId: string,
    label: string,
    focus: boolean,
  ): void {
    const landed = this.tabManager.findTabByIdAcrossWorkspaces(tabId);
    // `findTabByIdAcrossWorkspaces` reports the ACTIVE partition's path for a
    // tab in the active set (non-null whenever a workspace is active), so
    // comparing with the active workspace path keeps the Electron host
    // working, and `null === null` the VS Code panel.
    if (
      !landed ||
      landed.workspacePath !== this.tabManager.activeWorkspacePath
    ) {
      return;
    }
    this.appState.requestCanvasTab(tabId, landed.workspacePath, label, focus);
  }
}
