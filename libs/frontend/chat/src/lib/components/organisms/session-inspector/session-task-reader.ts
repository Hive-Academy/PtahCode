import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import {
  AppStateManager,
  FILE_LINK_OPENER,
  LoggingService,
  VSCodeService,
  rpcCall,
} from '@ptah-extension/core';
import {
  CARRIER_FILE,
  isDocFile,
  isReadableTaskFolderMarkdownName,
  type SessionTaskLinkResolution,
  type SessionTaskLinkSummary,
  type TaskDigest,
  type TasksGetArtifactResult,
  type TasksGetDigestParams,
  type TasksGetDigestResult,
  type TasksListFolderEntriesParams,
  type TasksListFolderEntriesResult,
  type TasksReadFolderMarkdownResult,
  type TaskStatus,
} from '@ptah-extension/shared';
import { TasksChangedFeed } from '@ptah-extension/tasks-ui/presentation';
import { ChatStore } from '../../../services/chat.store';
import { SessionOrganizationCache } from '../../../services/session-organization/session-organization-cache.store';
import type { SectionState } from '../../../services/session-inspector';
import { normalizeWorkspaceRoot } from '../../../services/workspace-root';

/** The lead task as the host resolved it (TASK_2026_2412 0f-S1, TASK_2026_2435). */
export interface TaskSectionLead {
  readonly taskId: string;
  /** True only when the host searched every checkout and found no folder. */
  readonly missing: boolean;
  /** Present on confirmed misses when the host reported eligible worktrees checked (`0` vs `N` vs omitted). */
  readonly searchedWorktrees?: number;
  /** Where the host found the folder; null when it is missing or unresolved. */
  readonly resolution: SessionTaskLinkResolution | null;
}

/** Classification of a `{ digest: null }` response after inspecting the same root (Bug B / R2-3). */
export type TaskNullDigestOutcome =
  | 'carrier-missing'
  | 'folder-present-digest-null'
  | 'listing-missing'
  | 'listing-unreadable'
  | 'listing-rejected'
  | 'listing-too-many'
  | 'listing-failed';

/** Unified absence / carrierless classification shared by card and Re-check announcement (R2-3, F5). */
export type TaskAbsenceKind =
  | 'carrier-missing'
  | 'folder-present-digest-null'
  | 'listing-error'
  | 'confirmed-missing'
  | 'search-incomplete'
  | 'stale-positive';

/**
 * Single absence precedence rule (§8.1 R2-3), evaluated in order:
 * 1. Validated `ready` listing wins (`carrier-missing` or `folder-present-digest-null`).
 * 2. Listing failure (`unreadable`, `rejected`, `too-many`, `failed`) -> `listing-error`.
 * 3. Only a validated `missing` listing (or no listing when there is no root)
 *    may classify as `confirmed-missing`, `search-incomplete`, or `stale-positive`.
 */
export function classifyTaskAbsence(
  lead: TaskSectionLead,
  outcome: TaskNullDigestOutcome | null = null,
): TaskAbsenceKind {
  if (outcome === 'carrier-missing') return 'carrier-missing';
  if (outcome === 'folder-present-digest-null') return 'folder-present-digest-null';
  if (
    outcome === 'listing-unreadable' ||
    outcome === 'listing-rejected' ||
    outcome === 'listing-too-many' ||
    outcome === 'listing-failed'
  ) {
    return 'listing-error';
  }
  if (lead.missing) return 'confirmed-missing';
  if (!lead.resolution || lead.resolution.resolvedFrom === 'main-worktrees-unchecked') {
    return 'search-incomplete';
  }
  return 'stale-positive';
}

/** Settled outcome of an explicit user-triggered `recheck()` call (Bug A / R2-1, F5). */
export type TaskRecheckOutcome =
  | 'loaded'
  | TaskAbsenceKind
  | 'error'
  | 'failed'
  | 'superseded'
  | 'unlinked'
  | 'ignored';

export interface TaskSectionData {
  readonly lead: TaskSectionLead;
  readonly digest: TaskDigest | null;
  readonly task: TaskDigest['task'] | null;
  /** File names from the digest or an independent folder listing when the digest fails or is null. */
  readonly documents: readonly string[];
  /** Non-null only when `tasks:getDigest` succeeded with `{ digest: null }`. */
  readonly nullDigestOutcome: TaskNullDigestOutcome | null;
  readonly related: readonly {
    readonly taskId: string;
    readonly title: string | null;
    readonly status: TaskStatus | null;
  }[];
}

export type TaskDocumentFailure =
  | Exclude<TasksReadFolderMarkdownResult['state'], 'ready'>
  | 'unavailable'
  | 'not-openable'
  | 'stale';

export type TaskDocumentPreview =
  | { readonly file: string; readonly status: 'loading' | 'ready'; readonly content: string }
  | { readonly file: string; readonly status: 'error'; readonly content: ''; readonly reason: TaskDocumentFailure };

export interface TaskDocumentOpenError {
  readonly file: string;
  readonly reason: TaskDocumentFailure;
}

/** Trailing debounce of `tasks:changed` refreshes. */
const REFRESH_DEBOUNCE_MS = 300;

/**
 * Re-read period while the lead was read from a sibling worktree. The host
 * does not watch sibling worktrees (design D18), so no `tasks:changed` event
 * arrives for them.
 */
export const WORKTREE_REFRESH_MS = 30_000;
const WORKTREE_RETRY_MS = WORKTREE_REFRESH_MS * 2;
const REQUIRE_REGISTERED_TASK_ROOT = { requireRegisteredTaskRoot: true } as const;

/** The session's resolved task link; `null` = unknown (section not rendered). */
interface TaskLink {
  readonly lead: SessionTaskLinkSummary;
  readonly related: readonly SessionTaskLinkSummary[];
  /**
   * The resolved checkout or an open workspace for a legacy link. Null when
   * there is no eligible read target.
   */
  readonly workspaceRoot: string | null;
}

/** Whether a `read()` attempt published a settled state for the current target (F5). */
type ReadPublishResult =
  | { readonly published: false }
  | {
      readonly published: true;
      readonly state: SectionState<TaskSectionData>;
    };

/** Lead = the `primary` link, else the most recent `createdAt` (req 17, PM-12). */
function resolveLink(
  tasks: readonly SessionTaskLinkSummary[],
  tabWorkspaceRoot: string | null,
): TaskLink | null {
  if (tasks.length === 0) return null;
  const byNewest = [...tasks].sort((a, b) => b.createdAt - a.createdAt);
  const lead = tasks.find((task) => task.role === 'primary') ?? byNewest[0];
  return {
    lead,
    related: byNewest.filter((task) => task !== lead),
    workspaceRoot: lead.resolution?.root ?? tabWorkspaceRoot,
  };
}

function sameStringArray(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

function sameDisplayResolution(
  a: SessionTaskLinkResolution | undefined,
  b: SessionTaskLinkResolution | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.resolvedFrom === b.resolvedFrom &&
    a.branch === b.branch &&
    a.searchedWorktrees === b.searchedWorktrees &&
    a.otherWorktreeCount === b.otherWorktreeCount &&
    sameStringArray(a.otherWorktrees, b.otherWorktrees) &&
    normalizeWorkspaceRoot(a.root) === normalizeWorkspaceRoot(b.root)
  );
}

/**
 * Full display equality for `link()`: any display metadata change
 * (`searchedWorktrees`, `otherWorktreeCount`, `otherWorktrees`, `branch`,
 * `resolvedFrom`, `related`) emits a new `link()` so `state().data.lead`
 * updates immediately.
 */
function sameDisplayLink(a: TaskLink | null, b: TaskLink | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    normalizeWorkspaceRoot(a.workspaceRoot ?? '') ===
      normalizeWorkspaceRoot(b.workspaceRoot ?? '') &&
    a.lead.taskId === b.lead.taskId &&
    a.lead.missing === b.lead.missing &&
    a.lead.searchedWorktrees === b.lead.searchedWorktrees &&
    sameDisplayResolution(a.lead.resolution, b.lead.resolution) &&
    a.related.length === b.related.length &&
    a.related.every((task, i) => task.taskId === b.related[i].taskId)
  );
}

/**
 * Digest request target equality: display-only metadata changes
 * (`searchedWorktrees`, `otherWorktreeCount`, `otherWorktrees`, `branch`,
 * `resolvedFrom`, `related`) compare equal so they never trigger redundant
 * `tasks:getDigest` RPCs or invalidate the preview cache.
 */
function sameDigestTarget(a: TaskLink | null, b: TaskLink | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    normalizeWorkspaceRoot(a.workspaceRoot ?? '') ===
      normalizeWorkspaceRoot(b.workspaceRoot ?? '') &&
    a.lead.taskId === b.lead.taskId &&
    a.lead.missing === b.lead.missing
  );
}

/**
 * Re-check outcome target equality: extends `sameDigestTarget` with whether the
 * lead has a resolution (`search-incomplete` vs `stale-positive`), while still
 * allowing display-only worktree metadata changes to compare equal.
 */
function sameRecheckTarget(a: TaskLink | null, b: TaskLink | null): boolean {
  if (!sameDigestTarget(a, b)) return false;
  if (!a || !b) return true;
  return Boolean(a.lead.resolution) === Boolean(b.lead.resolution);
}

function linkKey(link: TaskLink): string {
  return `${normalizeWorkspaceRoot(link.workspaceRoot ?? '')}\0${link.lead.taskId}`;
}

/** Whether the lead was read from a sibling worktree, which the host does not watch. */
function isWorktreeRead(link: TaskLink | null): boolean {
  return link?.lead.resolution?.resolvedFrom === 'worktree';
}

/**
 * The document path under `root`, written with the root's own separator so a
 * Windows backslash root does not get mixed separators.
 */
export function taskDocumentPath(root: string, taskId: string, file: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const base = root.replace(/[\\/]+$/, '');
  return [base, '.ptah', 'specs', taskId, file].join(separator);
}

export function documentExcerpt(content: string): string {
  const body = content.replace(/^\uFEFF?---[ \t]*\r?\n(?=---[ \t]*(?:\r?\n|$)|[ \t]*[A-Za-z_][\w-]*[ \t]*:)(?:(?![ \t]*\r?\n|#{1,6}[ \t])[^\r\n]*\r?\n)*?---[ \t]*(?:\r?\n|$)/, '').trim();
  if (!body) return 'No content';
  const lines = body.slice(0, 1500).split(/\r?\n/);
  return lines.slice(0, 12).join('\n') + (body.length > 1500 || lines.length > 12 ? '…' : '');
}

/**
 * Reads the TASK section's data: resolves the session's lead task link from
 * the session organization, reads it with `tasks:getDigest`, refreshes it on
 * `tasks:changed`, and opens its documents through `FILE_LINK_OPENER`.
 *
 * Component-scoped (provided by the TASK section), so a closed inspector
 * fetches nothing. One read in flight; a trigger during flight re-reads once
 * after it; a result for a lead that changed meanwhile is dropped.
 */
@Injectable()
export class SessionTaskReader {
  private readonly chatStore = inject(ChatStore);
  private readonly organizationCache = inject(SessionOrganizationCache);
  private readonly tabs = inject(TabManagerService);
  private readonly appState = inject(AppStateManager);
  private readonly vscode = inject(VSCodeService);
  private readonly feed = inject(TasksChangedFeed);
  private readonly opener = inject(FILE_LINK_OPENER, { optional: true });
  private readonly logger = inject(LoggingService);

  private readonly tabIdSource = signal<Signal<string> | null>(null);
  /** Last settled state (`ready` | `error` | `unknown`), kept independent of the loading wrapper (F2, F6). */
  private readonly settled = signal<{
    readonly contextTransitionId: number;
    readonly key: string;
    readonly state: SectionState<TaskSectionData>;
  } | null>(null);
  /** Active foreground loading wrapper for an already-settled target, if any. */
  private readonly foregroundLoading = signal<{
    readonly contextTransitionId: number;
    readonly key: string;
  } | null>(null);
  private readonly _openError = signal<TaskDocumentOpenError | null>(null);
  private readonly _preview = signal<TaskDocumentPreview | null>(null);
  private readonly _rechecking = signal(false);
  private readonly _recheckError = signal<string | null>(null);
  readonly preview = computed(() => {
    const link = this.link();
    const ctxTransitionId = this.contextSnapshot().transitionId;
    return link !== null &&
      linkKey(link) === this.previewTaskKey &&
      ctxTransitionId === this.previewContextTransitionId
      ? this._preview()
      : null;
  });
  private readonly previewCache = new Map<string, string>();
  readonly progress = computed(() => this.state()?.data?.digest?.progress ?? null);
  private previewSequence = 0;
  private previewTaskKey: string | null = null;
  private previewContextTransitionId = -1;

  private tabIdEpochCounter = 0;
  private lastContextKey: string | null = null;
  private lastTabEpoch = -1;
  private contextTransitionCounter = 0;

  private activeAttemptToken = 0;
  private activeContextTransitionId = -1;
  private activeRecheckToken: number | null = null;
  /** Target the last Re-check outcome was classified for (r3 F5). */
  private recheckOutcomeTarget: TaskLink | null = null;
  private lastEffectDigestTarget: TaskLink | null = null;
  private recheckHandledTarget: {
    readonly token: number;
    readonly contextTransitionId: number;
    readonly key: string;
    readonly missing: boolean;
  } | null = null;
  private activeReadGeneration = 0;
  private inFlightReadGen: number | null = null;
  private pendingRead: {
    readonly background: boolean;
    readonly ownerToken: number;
  } | null = null;
  private targetChangeEpoch = 0;
  private openSequence = 0;
  private destroyed = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** `tasks:changed` events up to this sequence predate the reader. */
  private readonly seenSeq = this.feed.changes()?.seq ?? 0;

  /** Whether documents can be opened in this host. */
  readonly canOpen = this.opener !== null;
  readonly openError = this._openError.asReadonly();
  readonly rechecking = this._rechecking.asReadonly();
  readonly recheckError = this._recheckError.asReadonly();

  /**
   * Tracks every `tabId` signal write (including a coalesced away-and-back
   * before Angular effects flush) without reacting to unrelated tab updates.
   */
  private readonly tabIdEpoch = computed(() => {
    const tabId = this.tabIdSource()?.() ?? null;
    return { tabId, epoch: ++this.tabIdEpochCounter };
  });

  /**
   * Synchronous `(tabId, sessionId)` context identity with a monotonic
   * transition id that advances on every tab/session switch including a
   * coalesced away-and-back (F4).
   */
  private readonly contextSnapshot = computed<{
    readonly tabId: string | null;
    readonly sessionId: string | null;
    readonly key: string | null;
    readonly transitionId: number;
  }>(
    () => {
      const { tabId, epoch } = this.tabIdEpoch();
      let sessionId: string | null = null;
      if (tabId) {
        const found = this.tabs.findTabByIdAcrossWorkspaces(tabId);
        sessionId = found?.tab.claudeSessionId ?? null;
      }
      const key = tabId && sessionId ? `${tabId}\0${sessionId}` : null;
      if (key !== this.lastContextKey || epoch !== this.lastTabEpoch) {
        this.lastContextKey = key;
        this.lastTabEpoch = epoch;
        this.contextTransitionCounter++;
      }
      return {
        tabId,
        sessionId,
        key,
        transitionId: this.contextTransitionCounter,
      };
    },
    { equal: (a, b) => a.transitionId === b.transitionId },
  );

  /** Monotonic revision that advances synchronously on every tab or session change. */
  readonly contextRevision = computed(() => this.contextSnapshot().transitionId);

  private readonly organization = computed(() => {
    const sessionId = this.contextSnapshot().sessionId;
    if (!sessionId || !this.chatStore.organizationAvailable()) return null;
    return this.organizationCache.resolutionFor(sessionId);
  });

  private readonly organizationLink = computed<TaskLink | null>(
    () => {
      const tabId = this.tabIdSource()?.();
      if (!tabId || !this.chatStore.organizationAvailable()) return null;
      const found = this.tabs.findTabByIdAcrossWorkspaces(tabId);
      const sessionId = found?.tab.claudeSessionId;
      if (!sessionId) return null;
      const tasks = this.organization()?.tasks;
      if (!tasks) return null;
      // The guarded host read verifies aliases and current checkout registration.
      return resolveLink(tasks, found.workspacePath ?? this.appState.workspaceInfo()?.path ?? null);
    },
    { equal: sameDisplayLink },
  );

  // An inconclusive search retains the last worktree task for retry scheduling.
  private readonly lastWorktreeTaskId = linkedSignal({
    source: () => ({
      link: this.organizationLink(),
      unknown: this.organization() === undefined,
      context: this.contextRevision(),
    }),
    computation: ({ link, unknown, context }, previous): string | null => {
      const prior = previous?.source.context === context ? previous.value : null;
      // Removal can clear the organization while its replacement is in flight.
      if (!link) return unknown ? prior : null;
      const resolution = link.lead.resolution;
      if (resolution?.resolvedFrom === 'worktree') {
        return link.lead.taskId;
      }
      if (resolution && resolution.resolvedFrom !== 'main-worktrees-unchecked') return null;
      return prior === link.lead.taskId ? prior : null;
    },
  });

  readonly link = computed<TaskLink | null>(() => {
    const link = this.organizationLink();
    const prior = this.lastWorktreeTaskId();
    if (!link || !prior || isWorktreeRead(link)) return link;
    return !link.lead.missing || !link.lead.resolution ? { ...link, workspaceRoot: null } : link;
  }, { equal: sameDisplayLink });

  private readonly recoveringLink = linkedSignal({
    source: () => ({
      link: this.link(),
      unknown: this.organization() === undefined,
      context: this.contextRevision(),
    }),
    computation: ({ link, unknown, context }, previous): TaskLink | null => {
      if (link) return {
        ...link,
        lead: { ...link.lead, missing: false, resolution: undefined },
        workspaceRoot: null,
      };
      return unknown && previous?.source.context === context ? previous.value : null;
    },
  });

  private readonly worktreeRefreshPeriod = computed(() => {
    const link = this.link();
    const recovering = this.recoveringLink();
    if (isWorktreeRead(link)) return WORKTREE_REFRESH_MS;
    if (!link && recovering) return WORKTREE_RETRY_MS;
    return link && !link.lead.missing && this.lastWorktreeTaskId() ? WORKTREE_RETRY_MS : 0;
  });

  /** Only emits when the digest target (`workspaceRoot`, `taskId`, `missing`) changes. */
  private readonly digestTarget = computed<TaskLink | null>(() => this.link(), {
    equal: sameDigestTarget,
  });

  /** Section state, including a recoverable card while a known link is revalidated. */
  readonly state = computed<SectionState<TaskSectionData> | null>(() => {
    const link = this.link();
    if (!link) {
      const recovering = this.recoveringLink();
      return recovering
        ? { status: 'unknown', data: this.sectionData(recovering, null) }
        : null;
    }
    const ctxTransitionId = this.contextSnapshot().transitionId;
    const key = linkKey(link);
    const held = this.settled();
    const matchingSettled =
      held &&
      held.contextTransitionId === ctxTransitionId &&
      held.key === key
        ? held.state
        : null;
    const loading = this.foregroundLoading();
    if (
      loading &&
      loading.contextTransitionId === ctxTransitionId &&
      loading.key === key
    ) {
      const data = matchingSettled?.data
        ? {
            ...matchingSettled.data,
            lead: this.leadOf(link),
            related: this.relatedOf(link),
          }
        : this.sectionData(link, null);
      return { status: 'loading', data };
    }
    if (matchingSettled) {
      if (!matchingSettled.data) return matchingSettled;
      // Lead and related come from the link, so display-only metadata changes
      // (searchedWorktrees, otherWorktreeCount, branch, resolvedFrom) show
      // immediately without re-reading the digest.
      return {
        ...matchingSettled,
        data: {
          ...matchingSettled.data,
          lead: this.leadOf(link),
          related: this.relatedOf(link),
        },
      };
    }
    return { status: 'loading', data: this.sectionData(link, null) };
  });

  constructor() {
    effect(onCleanup => {
      const sessionId = this.contextSnapshot().sessionId;
      if (!sessionId || !this.chatStore.organizationAvailable()) return;
      onCleanup(untracked(() => this.organizationCache.pin(sessionId)));
    });

    // Re-read on every change of the tab/session context or digest target
    // (lead, root, missing). Display-only metadata updates bypass this effect.
    effect(() => {
      const ctx = this.contextSnapshot();
      const target = this.digestTarget();
      this.lastEffectDigestTarget = target;
      const key = target ? linkKey(target) : null;
      const contextChanged = ctx.transitionId !== this.activeContextTransitionId;

      if (contextChanged) {
        this.activeContextTransitionId = ctx.transitionId;
        this.activeAttemptToken++;
        this.activeReadGeneration++;
        this.activeRecheckToken = null;
        this.recheckOutcomeTarget = null;
        this.recheckHandledTarget = null;
        this.pendingRead = null;
        this.openSequence++;
        this._rechecking.set(false);
        this._recheckError.set(null);
      }

      const targetKeyChanged = key !== this.previewTaskKey;
      if (targetKeyChanged || contextChanged) {
        if (targetKeyChanged) {
          this.targetChangeEpoch++;
        }
        this.previewTaskKey = key;
        this.previewContextTransitionId = ctx.transitionId;
        this.closePreview();
        if (!target) this.previewCache.clear();
        this._openError.set(null);
        this.settled.set(null);
        this.foregroundLoading.set(null);
        if (this.refreshTimer !== null) {
          clearTimeout(this.refreshTimer);
          this.refreshTimer = null;
        }
      }

      if (!target) {
        if (!contextChanged) {
          this.activeAttemptToken++;
          this.activeReadGeneration++;
          this.activeRecheckToken = null;
          this.recheckOutcomeTarget = null;
          this.recheckHandledTarget = null;
          this.pendingRead = null;
          this._rechecking.set(false);
          this._recheckError.set(null);
        }
        return;
      }

      const handled = this.recheckHandledTarget;
      if (
        handled &&
        handled.token === this.activeAttemptToken &&
        handled.contextTransitionId === ctx.transitionId &&
        handled.key === key &&
        handled.missing === target.lead.missing
      ) {
        this.recheckHandledTarget = null;
        return;
      }

      if (!contextChanged) {
        this.activeAttemptToken++;
        this.activeReadGeneration++;
        this.activeRecheckToken = null;
        this.recheckOutcomeTarget = null;
        this.pendingRead = null;
        this._rechecking.set(false);
        this._recheckError.set(null);
      }

      untracked(() => {
        void this.read();
      });
    });

    // Live refresh on `tasks:changed` for this workspace and task folder.
    effect(() => {
      const event = this.feed.changes();
      if (!event || event.seq <= this.seenSeq) return;
      untracked(() => {
        const link = this.link();
        if (!link?.workspaceRoot) return;
        const change = event.change;
        if (
          normalizeWorkspaceRoot(change.workspaceRoot) !==
          normalizeWorkspaceRoot(link.workspaceRoot)
        )
          return;
        const held = this.settled();
        const ctxTransitionId = this.contextSnapshot().transitionId;
        const folder =
          held?.contextTransitionId === ctxTransitionId &&
          held.key === linkKey(link)
            ? held.state.data?.digest?.task.folderName
            : null;
        // An empty list means the affected folders are unknown (a root-wide
        // overlay change or a failed folder lookup): treat it as workspace-wide.
        const names = change.folderNames;
        if (names && names.length > 0 && folder && !names.includes(folder)) return;
        const key = linkKey(link);
        for (const cacheKey of this.previewCache.keys()) {
          if (cacheKey.startsWith(`${key}\0`)) this.previewCache.delete(cacheKey);
        }
        const previewFile = this._preview()?.file;
        if (previewFile) void this.previewDocument(previewFile);
        this.scheduleRefresh();
      });
    });

    // A worktree read gets no `tasks:changed` (D18), so it is re-read while
    // shown: on a modest period, and when the session is selected again or
    // the window becomes visible. Main-checkout reads rely on the event.
    effect((onCleanup) => {
      const period = this.worktreeRefreshPeriod();
      if (!period) return;
      const timer = setInterval(() => {
        if (document.visibilityState !== 'hidden') this.refreshWorktreeRead();
      }, period);
      onCleanup(() => clearInterval(timer));
    });

    let selected: { readonly tabId: string; readonly active: boolean } | null = null;
    effect(() => {
      const tabId = this.tabIdSource()?.();
      if (!tabId || !this.worktreeRefreshPeriod()) {
        selected = null;
        return;
      }
      const active = this.tabs.activeTabId() === tabId;
      const reselected = selected?.tabId === tabId && !selected.active && active;
      selected = { tabId, active };
      if (reselected) untracked(() => this.refreshWorktreeRead());
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && untracked(this.worktreeRefreshPeriod)) {
        this.refreshWorktreeRead();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    });
  }

  /** Bind the tab whose session is read (the section's `tabId` input). */
  bind(tabId: Signal<string>): void {
    this.tabIdSource.set(tabId);
  }

  /** `Retry loading task`. */
  retry(): void {
    if (!this.link() && this.recoveringLink()) {
      void this.recheck();
      return;
    }
    void this.read();
  }

  /**
   * Session-scoped fresh task-link resolution + single forced digest read
   * (TASK_2026_2435 Bug A, §8.1 R2-1).
   */
  async recheck(): Promise<TaskRecheckOutcome> {
    if (this.destroyed || this._rechecking()) return 'ignored';
    const ctx = untracked(this.contextSnapshot);
    if (!ctx.tabId || !ctx.sessionId) return 'ignored';
    const { transitionId: targetTransitionId, sessionId: targetSessionId } = ctx;
    const prevTarget = untracked(this.digestTarget);

    // Advance ownership and read generation at click time so any older
    // in-flight digest or fallback listing settling during or after this
    // Re-check is dropped cleanly (R2-1 #2, #4; F1, F2).
    const token = ++this.activeAttemptToken;
    this.activeRecheckToken = token;
    this.recheckOutcomeTarget = null;
    this.activeReadGeneration++;
    this.recheckHandledTarget = null;
    this.pendingRead = null;
    // Lift any foreground loading wrapper from an interrupted pre-click read
    // so the preserved settled state stays visible while Re-check runs (F2, F6).
    this.foregroundLoading.set(null);
    this._rechecking.set(true);
    this._recheckError.set(null);

    const refreshResult =
      await this.organizationCache.refreshOrganization(targetSessionId);

    if (!this.isRecheckCurrent(token, targetTransitionId)) {
      if (this.activeRecheckToken === token) {
        this.activeRecheckToken = null;
        this._rechecking.set(false);
      }
      return 'superseded';
    }

    if (refreshResult.kind === 'superseded') {
      this.releaseRecheckSlotWithoutDigest(token, targetTransitionId);
      return 'superseded';
    }

    if (refreshResult.kind === 'failed') {
      this._recheckError.set('Could not re-check task folder. Try again.');
      this.releaseRecheckSlotWithoutDigest(token, targetTransitionId);
      return 'failed';
    }

    // The pinned cache entry exposes the fresh override synchronously.
    const nextLink = untracked(this.link);
    if (!nextLink) {
      this.targetChangeEpoch++;
      this.activeRecheckToken = null;
      this.recheckHandledTarget = null;
      this.pendingRead = null;
      if (
        this.inFlightReadGen !== null &&
        this.inFlightReadGen < this.activeReadGeneration
      ) {
        this.inFlightReadGen = null;
      }
      this.previewTaskKey = null;
      this.previewContextTransitionId = -1;
      this.closePreview();
      this._openError.set(null);
      this.settled.set(null);
      this.foregroundLoading.set(null);
      this._rechecking.set(false);
      return 'unlinked';
    }

    const nextKey = linkKey(nextLink);
    if (
      nextKey !== this.previewTaskKey ||
      targetTransitionId !== this.previewContextTransitionId
    ) {
      if (nextKey !== this.previewTaskKey) {
        this.targetChangeEpoch++;
      }
      this.previewTaskKey = nextKey;
      this.previewContextTransitionId = targetTransitionId;
      this.closePreview();
      this._openError.set(null);
      this.settled.set(null);
      this.foregroundLoading.set(null);
      if (this.refreshTimer !== null) {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = null;
      }
    }
    if (!sameDigestTarget(prevTarget, nextLink)) {
      this.recheckHandledTarget = {
        token,
        contextTransitionId: targetTransitionId,
        key: nextKey,
        missing: nextLink.lead.missing,
      };
    }

    // Force exactly ONE digest read on the returned root even when the link
    // compares equal (R2-1 #3), preserving any matching settled card while the
    // forced digest is pending so the focused Re-check button stays mounted (F6).
    const readResult = await this.read(false, {
      attemptToken: token,
      contextTransitionId: targetTransitionId,
      forceLink: nextLink,
      force: true,
    });

    if (!this.isRecheckCurrent(token, targetTransitionId)) {
      if (this.activeRecheckToken === token) {
        this.activeRecheckToken = null;
        this.recheckHandledTarget = null;
        this._rechecking.set(false);
      }
      return 'superseded';
    }

    // If ownership was lost (e.g. a list update or organization push changed
    // the digest root/target while the forced digest was pending), return
    // quietly without classifying another target's loading state (F5).
    if (!readResult.published) {
      this.recheckHandledTarget = null;
      const currentLink = untracked(this.link);
      if (
        currentLink !== null &&
        sameDigestTarget(this.lastEffectDigestTarget, currentLink)
      ) {
        this.releaseRecheckSlotWithoutDigest(token, targetTransitionId);
      } else {
        this.activeRecheckToken = null;
        this.pendingRead = null;
        this._rechecking.set(false);
      }
      return 'superseded';
    }

    // The read published for `nextLink`, but a list update or organization
    // push may have moved the target in the gap before this continuation
    // resumed. Classifying now would report another target's state, so hand off
    // quietly; the link effect reads the new target (code review r3, F5).
    const classifiedTarget = untracked(this.link);
    if (!sameRecheckTarget(nextLink, classifiedTarget)) {
      this.recheckHandledTarget = null;
      this.activeRecheckToken = null;
      this.pendingRead = null;
      this._rechecking.set(false);
      return 'superseded';
    }

    this.activeRecheckToken = null;
    this._rechecking.set(false);
    this.recheckOutcomeTarget = classifiedTarget;

    const queued = this.takePendingRead(token);
    if (queued && !this.destroyed) {
      void this.read(true);
    }

    const published = readResult.state;
    if (published.status === 'ready') return 'loaded';
    if (published.status === 'error') return 'error';
    if (published.status === 'unknown' && published.data?.lead) {
      return classifyTaskAbsence(
        published.data.lead,
        published.data.nullDigestOutcome ?? null,
      );
    }
    return 'superseded';
  }

  /**
   * Whether the target the last Re-check outcome was classified for is still
   * the section's current target. The component checks it after awaiting
   * `recheck()` and again before moving focus, so a root, missing-flag, or
   * resolution-state change in between never gets an announcement meant for the
   * old target (code review r3, F5).
   */
  isRecheckTargetCurrent(): boolean {
    const current = untracked(this.link);
    return (
      this.recheckOutcomeTarget !== null &&
      current !== null &&
      sameRecheckTarget(current, this.recheckOutcomeTarget)
    );
  }

  closePreview(): void {
    this.previewSequence++;
    this._preview.set(null);
  }

  previewDocument(file: string): Promise<void> {
    return this.loadPreview(file, false);
  }

  /**
   * Load a preview. A `background` reload (a worktree refresh) keeps the shown
   * excerpt on screen until the new one arrives instead of flashing loading.
   */
  private async loadPreview(file: string, background: boolean): Promise<void> {
    const link = this.link();
    const myContextTransitionId = untracked(this.contextSnapshot).transitionId;
    const sequence = ++this.previewSequence;
    if (this.destroyed) return;
    const taskId = this.openableTaskId(file);
    if (!link?.workspaceRoot || !taskId) {
      this._preview.set({ file, status: 'error', content: '', reason: 'not-openable' });
      return;
    }

    const key = linkKey(link);
    const cacheKey = `${key}\0${file}`;
    const cached = this.previewCache.get(cacheKey);
    if (cached !== undefined && !isWorktreeRead(link)) {
      this._preview.set({ file, status: 'ready', content: cached });
      return;
    }

    const shown = this._preview();
    if (!(background && shown?.file === file && shown.status === 'ready')) {
      this._preview.set({ file, status: 'loading', content: '' });
    }
    const params = { workspaceRoot: link.workspaceRoot, taskId, file, ...REQUIRE_REGISTERED_TASK_ROOT };
    try {
      const result = isDocFile(file)
        ? await rpcCall<TasksGetArtifactResult>(this.vscode, 'tasks:getArtifact', params)
        : await rpcCall<TasksReadFolderMarkdownResult>(this.vscode, 'tasks:readFolderMarkdown', params);
      if (
        sequence !== this.previewSequence ||
        !this.isCurrent(key, myContextTransitionId)
      ) {
        return;
      }
      const document = result.success && result.data?.file === file ? result.data : null;
      let reason: TaskDocumentFailure = 'unavailable';
      if (this.openableTaskId(file) !== taskId) {
        reason = 'not-openable';
      } else if (document && (!('state' in document) || document.taskId === taskId)) {
        if ('state' in document && document.state !== 'ready') {
          reason = document.state;
        } else if (document.content !== null) {
          const excerpt = documentExcerpt(document.content);
          if (!isWorktreeRead(link)) this.previewCache.set(cacheKey, excerpt);
          this._preview.set({ file, status: 'ready', content: excerpt });
          return;
        }
      }
      this._preview.set({ file, status: 'error', content: '', reason });
    } catch (error: unknown) {
      if (
        sequence !== this.previewSequence ||
        !this.isCurrent(key, myContextTransitionId)
      ) {
        return;
      }
      this.logger.error('SessionTaskReader', 'Could not preview task document', error instanceof Error ? error : new Error(String(error)));
      this._preview.set({ file, status: 'error', content: '', reason: 'unavailable' });
    }
  }

  async openDocument(file: string, origin?: Element | null): Promise<void> {
    if (this.destroyed) return;
    const myOpenSeq = ++this.openSequence;
    const myContextTransitionId = untracked(this.contextSnapshot).transitionId;
    const link = this.link();
    const taskId = this.openableTaskId(file);
    const root = link?.workspaceRoot;
    if (!link || !root || !this.opener) {
      this._openError.set({ file, reason: 'unavailable' });
      return;
    }
    if (!taskId) {
      this._openError.set({ file, reason: 'not-openable' });
      return;
    }

    const key = linkKey(link);
    const openTargetEpoch = this.targetChangeEpoch;
    this._openError.set(null);
    try {
      const response = await rpcCall<TasksReadFolderMarkdownResult>(this.vscode, 'tasks:readFolderMarkdown', {
        workspaceRoot: root, taskId, file, ...REQUIRE_REGISTERED_TASK_ROOT,
      });
      if (!this.isOpenRequestCurrent(myOpenSeq, myContextTransitionId)) {
        return;
      }
      if (
        !this.isOpenTargetCurrent(openTargetEpoch, myContextTransitionId, key) ||
        !this.isStateOpenable()
      ) {
        this._openError.set({ file, reason: 'stale' });
        return;
      }
      const document = response.success ? response.data : null;
      if (!document || document.taskId !== taskId || document.file !== file) {
        this._openError.set({ file, reason: 'unavailable' });
        return;
      }
      if (document.state !== 'ready') {
        this._openError.set({ file, reason: document.state });
        return;
      }
      if (this.openableTaskId(file) !== taskId) {
        this._openError.set({ file, reason: 'not-openable' });
        return;
      }

      const path = taskDocumentPath(root, taskId, file);
      await this.opener.open({
        path,
        workspaceRoot: root,
        origin,
        ...REQUIRE_REGISTERED_TASK_ROOT,
      });
    } catch (error: unknown) {
      if (!this.isOpenRequestCurrent(myOpenSeq, myContextTransitionId)) {
        return;
      }
      this.logger.error('SessionTaskReader', 'Could not open a task document', error instanceof Error ? error : new Error(String(error)));
      const current =
        this.isOpenTargetCurrent(openTargetEpoch, myContextTransitionId, key) &&
        this.isStateOpenable();
      this._openError.set({ file, reason: current ? 'unavailable' : 'stale' });
    }
  }

  private isStateOpenable(): boolean {
    const state = this.state();
    if (!state) return false;
    if (state.status !== 'unknown') return true;
    const outcome = state.data?.nullDigestOutcome;
    return outcome === 'carrier-missing' || outcome === 'folder-present-digest-null';
  }

  private openableTaskId(file: string): string | null {
    if (!this.isStateOpenable()) return null;
    const data = this.state()?.data;
    if (!data || !isReadableTaskFolderMarkdownName(file)) return null;
    const openable = data.digest
      ? data.digest.documents.some(document => document.name === file && document.openable)
      : data.documents.includes(file);
    return openable ? data.lead.taskId : null;
  }

  private sectionData(
    link: TaskLink,
    digest: TaskDigest | null,
    nullDigestOutcome: TaskNullDigestOutcome | null = null,
  ): TaskSectionData {
    return {
      lead: this.leadOf(link),
      digest,
      task: digest?.task ?? null,
      documents: digest?.documents.map(document => document.name) ?? [],
      nullDigestOutcome,
      related: this.relatedOf(link),
    };
  }

  private leadOf(link: TaskLink): TaskSectionLead {
    return {
      taskId: link.lead.taskId,
      missing: link.lead.missing,
      ...(link.lead.searchedWorktrees !== undefined
        ? { searchedWorktrees: link.lead.searchedWorktrees }
        : {}),
      resolution: link.lead.resolution ?? null,
    };
  }

  private relatedOf(link: TaskLink): TaskSectionData['related'] {
    return link.related.map((task) => ({
      taskId: task.taskId,
      title: null,
      status: null,
    }));
  }

  private validatingSession: string | null = null;

  /**
   * The worktree stand-in for a `tasks:changed` event (D18 sends none): drop
   * this task's cached previews, reload the open preview in place, and re-read
   * the digest in the background.
   */
  private async refreshWorktreeRead(): Promise<void> {
    const previous = untracked(this.link);
    const context = untracked(this.contextSnapshot);
    if (!context.sessionId || !untracked(this.worktreeRefreshPeriod) || this._rechecking()) return;
    if (this.validatingSession === context.sessionId) return;
    this.validatingSession = context.sessionId;
    const result = await this.organizationCache.refreshOrganization(context.sessionId).finally(() => {
      if (this.validatingSession === context.sessionId) this.validatingSession = null;
    });
    if (result.kind !== 'applied' || this.destroyed || this._rechecking() ||
        untracked(this.contextSnapshot).transitionId !== context.transitionId) return;
    const link = untracked(this.link);
    // A new target is read by the digestTarget effect.
    if (!link?.workspaceRoot || !sameDigestTarget(link, previous)) return;
    const prefix = `${linkKey(link)}\0`;
    for (const cacheKey of [...this.previewCache.keys()]) {
      if (cacheKey.startsWith(prefix)) this.previewCache.delete(cacheKey);
    }
    const shown = untracked(this._preview);
    if (shown && shown.status !== 'loading') void this.loadPreview(shown.file, true);
    void this.read(true);
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.read();
    }, REFRESH_DEBOUNCE_MS);
  }

  private queuePendingRead(background: boolean, ownerToken: number): void {
    if (this.pendingRead && this.pendingRead.ownerToken === ownerToken) {
      this.pendingRead = {
        background: this.pendingRead.background && background,
        ownerToken,
      };
    } else {
      this.pendingRead = { background, ownerToken };
    }
  }

  private takePendingRead(
    ownerToken: number,
  ): { readonly background: boolean; readonly ownerToken: number } | null {
    const queued =
      this.pendingRead?.ownerToken === ownerToken ? this.pendingRead : null;
    this.pendingRead = null;
    return queued;
  }

  private hasMatchingSettled(ctxTransitionId: number, key: string): boolean {
    const held = untracked(this.settled);
    return (
      held !== null &&
      held.contextTransitionId === ctxTransitionId &&
      held.key === key
    );
  }

  /**
   * Release explicit Re-check ownership when it ends without applying a digest
   * (`failed` or same-target `superseded`): restores any preserved settled
   * state, drains queued live work for this owner, or hands off to a normal
   * read when no settled state exists yet (F2).
   */
  private releaseRecheckSlotWithoutDigest(
    token: number,
    ctxTransitionId: number,
  ): void {
    this.activeRecheckToken = null;
    this._rechecking.set(false);
    // Any pre-click read still on the wire has an obsolete generation and will
    // be dropped on settlement; release the slot so queued work or handoff runs.
    if (
      this.inFlightReadGen !== null &&
      this.inFlightReadGen < this.activeReadGeneration
    ) {
      this.inFlightReadGen = null;
    }
    const currentLink = untracked(this.link);
    if (!currentLink) {
      this.pendingRead = null;
      return;
    }
    const currentKey = linkKey(currentLink);
    const hasSettled = this.hasMatchingSettled(ctxTransitionId, currentKey);
    const queued = this.takePendingRead(token);
    if (queued) {
      void this.read(hasSettled ? true : queued.background);
    } else if (!hasSettled) {
      void this.read(false);
    }
  }

  /**
   * Read the lead's digest. A `background` refresh (the worktree period,
   * re-selection, visibility) keeps the held state on screen instead of
   * showing it as loading.
   */
  private async read(
    background = false,
    options?: {
      readonly attemptToken?: number;
      readonly contextTransitionId?: number;
      readonly forceLink?: TaskLink;
      readonly force?: boolean;
    },
  ): Promise<ReadPublishResult> {
    if (this.destroyed) return { published: false };
    const force = options?.force === true;
    // Reserve digest ownership while an explicit Re-check is pending or a
    // normal read is in flight; live triggers queue for the current owner (F1).
    if (
      !force &&
      (this.activeRecheckToken !== null || this.inFlightReadGen !== null)
    ) {
      this.queuePendingRead(background, this.activeAttemptToken);
      return { published: false };
    }
    const ctx = untracked(this.contextSnapshot);
    const myContextTransitionId =
      options?.contextTransitionId ?? ctx.transitionId;
    if (
      ctx.transitionId !== myContextTransitionId ||
      !ctx.tabId ||
      !ctx.sessionId
    ) {
      return { published: false };
    }
    const link = options?.forceLink ?? untracked(this.link);
    if (!link) return { published: false };
    const myToken = options?.attemptToken ?? this.activeAttemptToken;
    if (myToken !== this.activeAttemptToken) return { published: false };
    const myReadGen = ++this.activeReadGeneration;
    if (force) {
      // Any live update queued during the pending organization refresh is
      // subsumed by this forced digest starting now.
      this.pendingRead = null;
    }
    const taskId = link.lead.taskId;
    const key = linkKey(link);
    if (!link.workspaceRoot) {
      this.inFlightReadGen = null;
      const state: SectionState<TaskSectionData> = {
        status: 'unknown',
        data: this.sectionData(link, null),
      };
      this.settled.set({ contextTransitionId: myContextTransitionId, key, state });
      this.foregroundLoading.set(null);
      return { published: true, state };
    }
    const held = untracked(this.settled);
    const matchingSettled =
      held &&
      held.contextTransitionId === myContextTransitionId &&
      held.key === key
        ? held.state
        : null;
    const data = matchingSettled?.data
      ? matchingSettled.data
      : this.sectionData(link, null);
    this.inFlightReadGen = myReadGen;
    if (force) {
      // Same-target forced refresh keeps a settled card (e.g. absence or
      // carrierless card + focused Re-check button) mounted while `rechecking()`
      // indicates busy state (F6).
      this.foregroundLoading.set(null);
    } else if (!(background && matchingSettled)) {
      this.foregroundLoading.set({
        contextTransitionId: myContextTransitionId,
        key,
      });
    }
    try {
      const params = {
        workspaceRoot: link.workspaceRoot,
        taskId,
        ...REQUIRE_REGISTERED_TASK_ROOT,
      } satisfies TasksGetDigestParams;
      const response = await rpcCall<TasksGetDigestResult>(
        this.vscode,
        'tasks:getDigest',
        params,
      );
      const currentLink = this.currentReadLink(
        myReadGen,
        myToken,
        myContextTransitionId,
        link,
      );
      if (!currentLink) {
        return { published: false };
      }
      const digest = response.data?.digest;
      if (
        !response.success ||
        digest === undefined ||
        (digest &&
          (digest.task.id !== taskId || digest.task.folderName !== taskId))
      ) {
        return await this.handleDigestFailure(
          myReadGen,
          myToken,
          myContextTransitionId,
          key,
          currentLink,
          data,
        );
      }

      let publishedState: SectionState<TaskSectionData>;
      if (digest) {
        const next = this.sectionData(currentLink, digest);
        publishedState = { status: 'ready', data: next };
        this.settled.set({
          contextTransitionId: myContextTransitionId,
          key,
          state: publishedState,
        });
        this.foregroundLoading.set(null);
      } else {
        // `{ digest: null }`: inspect the same resolved root once to distinguish
        // a carrierless folder (Bug B) from a confirmed miss, incomplete search,
        // or listing failure (R2-3).
        const { outcome, documents } = await this.inspectNullDigestFolder(link);
        const latestLink = this.currentReadLink(
          myReadGen,
          myToken,
          myContextTransitionId,
          link,
        );
        if (!latestLink) {
          return { published: false };
        }
        const next: TaskSectionData = {
          ...this.sectionData(latestLink, null, outcome),
          documents,
        };
        publishedState = { status: 'unknown', data: next };
        this.settled.set({
          contextTransitionId: myContextTransitionId,
          key,
          state: publishedState,
        });
        this.foregroundLoading.set(null);
      }

      const previewFile = this._preview()?.file;
      if (previewFile && !this.openableTaskId(previewFile)) {
        this.previewSequence++;
        this._preview.set({ file: previewFile, status: 'error', content: '', reason: 'not-openable' });
      }
      return { published: true, state: publishedState };
    } catch (error: unknown) {
      const currentLink = this.currentReadLink(
        myReadGen,
        myToken,
        myContextTransitionId,
        link,
      );
      if (!currentLink) {
        return { published: false };
      }
      this.logger.error('SessionTaskReader', 'Could not load the task', error instanceof Error ? error : new Error(String(error)));
      return await this.handleDigestFailure(
        myReadGen,
        myToken,
        myContextTransitionId,
        key,
        currentLink,
        data,
      );
    } finally {
      if (this.inFlightReadGen === myReadGen) {
        this.inFlightReadGen = null;
        // Drain queued work only when no explicit Re-check owns the slot and
        // the queued work belongs to the current attempt owner.
        if (!this.destroyed && this.activeRecheckToken === null) {
          const queued = this.takePendingRead(this.activeAttemptToken);
          if (queued) {
            void this.read(queued.background);
          }
        }
      }
    }
  }

  private isRecheckCurrent(
    token: number,
    targetTransitionId: number,
  ): boolean {
    if (
      this.destroyed ||
      this.activeAttemptToken !== token ||
      this.activeRecheckToken !== token
    ) {
      return false;
    }
    return untracked(this.contextSnapshot).transitionId === targetTransitionId;
  }

  private currentReadLink(
    readGen: number,
    token: number,
    ctxTransitionId: number,
    target: TaskLink,
  ): TaskLink | null {
    if (
      this.destroyed ||
      readGen !== this.activeReadGeneration ||
      token !== this.activeAttemptToken
    ) {
      return null;
    }
    if (untracked(this.contextSnapshot).transitionId !== ctxTransitionId) {
      return null;
    }
    const current = untracked(this.link);
    return current !== null && sameDigestTarget(current, target) ? current : null;
  }

  private isOpenRequestCurrent(
    openSeq: number,
    ctxTransitionId: number,
  ): boolean {
    return (
      !this.destroyed &&
      openSeq === this.openSequence &&
      untracked(this.contextSnapshot).transitionId === ctxTransitionId
    );
  }

  private isOpenTargetCurrent(
    openTargetEpoch: number,
    ctxTransitionId: number,
    key: string,
  ): boolean {
    if (
      this.destroyed ||
      openTargetEpoch !== this.targetChangeEpoch ||
      untracked(this.contextSnapshot).transitionId !== ctxTransitionId
    ) {
      return false;
    }
    const link = untracked(this.link);
    return link !== null && linkKey(link) === key;
  }

  private isCurrent(key: string, ctxTransitionId: number): boolean {
    if (
      this.destroyed ||
      untracked(this.contextSnapshot).transitionId !== ctxTransitionId
    ) {
      return false;
    }
    const link = untracked(this.link);
    return link !== null && linkKey(link) === key;
  }

  private async handleDigestFailure(
    readGen: number,
    token: number,
    ctxTransitionId: number,
    key: string,
    link: TaskLink,
    held: TaskSectionData,
  ): Promise<ReadPublishResult> {
    let data = held;
    // Without a digest the file list comes from a listing; list again so a
    // retry or refresh drops renamed files. A failed listing keeps the held list.
    if (held.digest === null) {
      const documents = await this.listFallbackDocuments(link);
      const afterList = this.currentReadLink(
        readGen,
        token,
        ctxTransitionId,
        link,
      );
      if (!afterList) return { published: false };
      if (documents !== null) {
        data = { ...this.sectionData(afterList, null), documents };
      }
    }
    const currentLink = this.currentReadLink(
      readGen,
      token,
      ctxTransitionId,
      link,
    );
    if (!currentLink) return { published: false };
    const nextState: SectionState<TaskSectionData> = {
      status: 'error',
      data: {
        ...data,
        lead: this.leadOf(currentLink),
        related: this.relatedOf(currentLink),
      },
      error: 'Could not load task details',
    };
    this.settled.set({
      contextTransitionId: ctxTransitionId,
      key,
      state: nextState,
    });
    this.foregroundLoading.set(null);
    return { published: true, state: nextState };
  }

  /** Inspect the resolved root after `{ digest: null }` to classify carrierless vs absent/error. */
  private async inspectNullDigestFolder(link: TaskLink): Promise<{
    readonly outcome: TaskNullDigestOutcome;
    readonly documents: readonly string[];
  }> {
    const params = {
      workspaceRoot: link.workspaceRoot ?? undefined,
      taskId: link.lead.taskId,
      directory: '',
      ...REQUIRE_REGISTERED_TASK_ROOT,
    } satisfies TasksListFolderEntriesParams;
    try {
      const response = await rpcCall<TasksListFolderEntriesResult>(
        this.vscode,
        'tasks:listFolderEntries',
        params,
      );
      const listing = response.data;
      if (
        !response.success ||
        !listing ||
        listing.taskId !== params.taskId ||
        listing.directory !== params.directory
      ) {
        return { outcome: 'listing-failed', documents: [] };
      }
      switch (listing.state) {
        case 'ready': {
          if (!Array.isArray(listing.entries)) {
            return { outcome: 'listing-failed', documents: [] };
          }
          const hasCarrier = listing.entries.some(
            (entry) => entry?.kind === 'file' && entry.name === CARRIER_FILE,
          );
          const documents = listing.entries
            .filter(
              (entry) =>
                entry?.kind === 'file' &&
                typeof entry.name === 'string' &&
                isReadableTaskFolderMarkdownName(entry.name),
            )
            .map((entry) => entry.name);
          return {
            outcome: hasCarrier ? 'folder-present-digest-null' : 'carrier-missing',
            documents,
          };
        }
        case 'missing':
          return { outcome: 'listing-missing', documents: [] };
        case 'unreadable':
          return { outcome: 'listing-unreadable', documents: [] };
        case 'rejected':
          return { outcome: 'listing-rejected', documents: [] };
        case 'too_many':
          return { outcome: 'listing-too-many', documents: [] };
        default:
          return { outcome: 'listing-failed', documents: [] };
      }
    } catch (error: unknown) {
      this.logger.error(
        'SessionTaskReader',
        'Could not inspect the task folder after an empty digest',
        error instanceof Error ? error : new Error(String(error)),
      );
      return { outcome: 'listing-failed', documents: [] };
    }
  }

  /** Top-level readable Markdown names, or null when the listing failed. */
  private async listFallbackDocuments(link: TaskLink): Promise<readonly string[] | null> {
    const params = {
      workspaceRoot: link.workspaceRoot ?? undefined,
      taskId: link.lead.taskId,
      directory: '',
      ...REQUIRE_REGISTERED_TASK_ROOT,
    } satisfies TasksListFolderEntriesParams;
    try {
      const response = await rpcCall<TasksListFolderEntriesResult>(this.vscode, 'tasks:listFolderEntries', params);
      const listing = response.data;
      if (!response.success || listing?.state !== 'ready' || listing.taskId !== params.taskId ||
        listing.directory !== params.directory || !Array.isArray(listing.entries)) return null;
      return listing.entries
        .filter(entry => entry?.kind === 'file' && typeof entry.name === 'string' &&
          isReadableTaskFolderMarkdownName(entry.name))
        .map(entry => entry.name);
    } catch (error: unknown) {
      this.logger.error('SessionTaskReader', 'Could not list the task documents', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  }
}
