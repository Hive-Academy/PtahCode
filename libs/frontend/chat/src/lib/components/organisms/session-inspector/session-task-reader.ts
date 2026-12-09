import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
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

/** Settled outcome of an explicit user-triggered `recheck()` call (Bug A / R2-1). */
export type TaskRecheckOutcome =
  | 'loaded'
  | 'carrier-missing'
  | 'absent'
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

/** The session's resolved task link; `null` = unknown (section not rendered). */
interface TaskLink {
  readonly lead: SessionTaskLinkSummary;
  readonly related: readonly SessionTaskLinkSummary[];
  /**
   * The root every task read uses: the checkout the host resolved the lead
   * folder from (a worktree, 0f-S1.1-S1.3), else the tab's workspace.
   */
  readonly workspaceRoot: string | null;
}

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
  private readonly result = signal<{
    readonly key: string;
    readonly state: SectionState<TaskSectionData>;
  } | null>(null);
  private readonly _openError = signal<TaskDocumentOpenError | null>(null);
  private readonly _preview = signal<TaskDocumentPreview | null>(null);
  private readonly _rechecking = signal(false);
  private readonly _recheckError = signal<string | null>(null);
  readonly preview = computed(() => {
    const link = this.link();
    return (link ? linkKey(link) : null) === this.previewTaskKey ? this._preview() : null;
  });
  private readonly previewCache = new Map<string, string>();
  readonly progress = computed(() => this.state()?.data?.digest?.progress ?? null);
  private previewSequence = 0;
  private previewTaskKey: string | null = null;

  private activeAttemptToken = 0;
  private activeContextKey: string | null = null;
  private activeRecheckToken: number | null = null;
  private recheckHandledTarget: {
    readonly token: number;
    readonly key: string;
    readonly missing: boolean;
  } | null = null;
  private readSequence = 0;
  private inFlightReadSeq: number | null = null;
  private normalSwitchPending = false;
  private inFlight = false;
  private dirty = false;
  private destroyed = false;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** `tasks:changed` events up to this sequence predate the reader. */
  private readonly seenSeq = this.feed.changes()?.seq ?? 0;

  /** Whether documents can be opened in this host. */
  readonly canOpen = this.opener !== null;
  readonly openError = this._openError.asReadonly();
  readonly rechecking = this._rechecking.asReadonly();
  readonly recheckError = this._recheckError.asReadonly();

  private readonly context = computed<{
    readonly tabId: string;
    readonly sessionId: string;
  } | null>(
    () => {
      const tabId = this.tabIdSource()?.();
      if (!tabId) return null;
      const found = this.tabs.findTabByIdAcrossWorkspaces(tabId);
      const sessionId = found?.tab.claudeSessionId;
      return sessionId ? { tabId, sessionId } : null;
    },
    {
      equal: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.tabId === b.tabId &&
          a.sessionId === b.sessionId),
    },
  );

  readonly link = computed<TaskLink | null>(
    () => {
      const tabId = this.tabIdSource()?.();
      if (!tabId || !this.chatStore.organizationAvailable()) return null;
      const found = this.tabs.findTabByIdAcrossWorkspaces(tabId);
      const sessionId = found?.tab.claudeSessionId;
      if (!sessionId) return null;
      // The cache serves the loaded `session:list` row and, for a session
      // outside it (paging, filters), one `session:getOrganization` read that
      // `session:organizationChanged` refreshes — so the link also resolves
      // for tabs whose session row is not loaded (TASK_2026_854).
      const tasks = this.organizationCache.organizationFor(sessionId)()?.tasks;
      if (!tasks) return null;
      return resolveLink(
        tasks,
        found.workspacePath ?? this.appState.workspaceInfo()?.path ?? null,
      );
    },
    { equal: sameDisplayLink },
  );

  /** Only emits when the digest target (`workspaceRoot`, `taskId`, `missing`) changes. */
  private readonly digestTarget = computed<TaskLink | null>(() => this.link(), {
    equal: sameDigestTarget,
  });

  /** Section state; `null` while the link is unknown (no section, D27). */
  readonly state = computed<SectionState<TaskSectionData> | null>(() => {
    const link = this.link();
    if (!link) return null;
    const held = this.result();
    if (held && held.key === linkKey(link)) {
      if (!held.state.data) return held.state;
      // Lead and related come from the link, so display-only metadata changes
      // (searchedWorktrees, otherWorktreeCount, branch, resolvedFrom) show
      // immediately without re-reading the digest.
      return {
        ...held.state,
        data: {
          ...held.state.data,
          lead: this.leadOf(link),
          related: this.relatedOf(link),
        },
      };
    }
    return { status: 'loading', data: this.sectionData(link, null) };
  });

  constructor() {
    // Re-read on every change of the tab/session context or digest target
    // (lead, root, missing). Display-only metadata updates bypass this effect.
    effect(() => {
      const ctx = this.context();
      const ctxKey = ctx ? `${ctx.tabId}\0${ctx.sessionId}` : null;
      const target = this.digestTarget();
      const key = target ? linkKey(target) : null;
      const contextChanged = ctxKey !== this.activeContextKey;

      if (contextChanged) {
        this.activeContextKey = ctxKey;
        this.activeAttemptToken++;
        this.activeRecheckToken = null;
        this.recheckHandledTarget = null;
        this._rechecking.set(false);
        this._recheckError.set(null);
      }

      const targetKeyChanged = key !== this.previewTaskKey;
      if (targetKeyChanged || contextChanged) {
        this.previewTaskKey = key;
        this.closePreview();
        this._openError.set(null);
        this.result.set(null);
        if (this.refreshTimer !== null) {
          clearTimeout(this.refreshTimer);
          this.refreshTimer = null;
        }
      }

      if (!target) {
        if (!contextChanged) {
          this.activeAttemptToken++;
          this.activeRecheckToken = null;
          this.recheckHandledTarget = null;
          this._rechecking.set(false);
          this._recheckError.set(null);
        }
        return;
      }

      const handled = this.recheckHandledTarget;
      if (
        handled &&
        handled.token === this.activeAttemptToken &&
        handled.key === key &&
        handled.missing === target.lead.missing
      ) {
        this.recheckHandledTarget = null;
        return;
      }

      if (!contextChanged) {
        this.activeAttemptToken++;
        this.activeRecheckToken = null;
        this._rechecking.set(false);
        this._recheckError.set(null);
      }

      untracked(() => {
        if (this.inFlight) this.normalSwitchPending = true;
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
        const held = this.result();
        const folder = held?.key === linkKey(link)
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
      if (!isWorktreeRead(this.link())) return;
      const timer = setInterval(() => {
        if (document.visibilityState !== 'hidden') this.refreshWorktreeRead();
      }, WORKTREE_REFRESH_MS);
      onCleanup(() => clearInterval(timer));
    });

    let selected: { readonly tabId: string; readonly active: boolean } | null = null;
    effect(() => {
      const tabId = this.tabIdSource()?.();
      if (!tabId || !isWorktreeRead(this.link())) {
        selected = null;
        return;
      }
      const active = this.tabs.activeTabId() === tabId;
      const reselected = selected?.tabId === tabId && !selected.active && active;
      selected = { tabId, active };
      if (reselected) untracked(() => this.refreshWorktreeRead());
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && isWorktreeRead(untracked(this.link))) {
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
    void this.read();
  }

  /**
   * Session-scoped fresh task-link resolution + single forced digest read
   * (TASK_2026_2435 Bug A, §8.1 R2-1).
   */
  async recheck(): Promise<TaskRecheckOutcome> {
    if (this.destroyed || this._rechecking()) return 'ignored';
    const ctx = untracked(this.context);
    if (!ctx) return 'ignored';
    const { tabId: targetTabId, sessionId: targetSessionId } = ctx;
    const prevTarget = untracked(this.digestTarget);

    // Advance ownership at click time so any older in-flight digest or fallback
    // listing settling during this Re-check is dropped cleanly (R2-1 #2, #4).
    const token = ++this.activeAttemptToken;
    this.activeRecheckToken = token;
    this.recheckHandledTarget = null;
    this.dirty = false;
    this.normalSwitchPending = false;
    this._rechecking.set(true);
    this._recheckError.set(null);

    const refreshResult =
      await this.organizationCache.refreshOrganization(targetSessionId);

    if (!this.isRecheckCurrent(token, targetTabId, targetSessionId)) {
      return 'superseded';
    }

    if (refreshResult.kind === 'superseded') {
      this.activeRecheckToken = null;
      this._rechecking.set(false);
      return 'superseded';
    }

    if (refreshResult.kind === 'failed') {
      this.activeRecheckToken = null;
      this._rechecking.set(false);
      this._recheckError.set('Could not re-check task folder. Try again.');
      return 'failed';
    }

    // `applied`: recompute link synchronously from the fresh override.
    const nextLink = untracked(this.link);
    if (!nextLink) {
      this.activeRecheckToken = null;
      this.recheckHandledTarget = null;
      this.previewTaskKey = null;
      this.closePreview();
      this._openError.set(null);
      this.result.set(null);
      this._rechecking.set(false);
      return 'unlinked';
    }

    const nextKey = linkKey(nextLink);
    if (nextKey !== this.previewTaskKey) {
      this.previewTaskKey = nextKey;
      this.closePreview();
      this._openError.set(null);
      this.result.set(null);
      if (this.refreshTimer !== null) {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = null;
      }
    }
    if (!sameDigestTarget(prevTarget, nextLink)) {
      this.recheckHandledTarget = {
        token,
        key: nextKey,
        missing: nextLink.lead.missing,
      };
    }

    // Force exactly ONE digest read on the returned root even when the link
    // compares equal (R2-1 #3).
    await this.read(false, {
      attemptToken: token,
      forceLink: nextLink,
      force: true,
    });

    if (!this.isRecheckCurrent(token, targetTabId, targetSessionId)) {
      return 'superseded';
    }
    this.activeRecheckToken = null;
    this._rechecking.set(false);

    const settled = untracked(this.state);
    if (!settled) return 'unlinked';
    if (settled.status === 'ready') return 'loaded';
    if (settled.status === 'error') return 'error';
    if (settled.data?.nullDigestOutcome === 'carrier-missing') {
      return 'carrier-missing';
    }
    return 'absent';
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
    const sequence = ++this.previewSequence;
    if (this.destroyed) return;
    const taskId = this.openableTaskId(file);
    if (!link || !taskId) {
      this._preview.set({ file, status: 'error', content: '', reason: 'not-openable' });
      return;
    }

    const key = linkKey(link);
    const cacheKey = `${key}\0${file}`;
    const cached = this.previewCache.get(cacheKey);
    if (cached !== undefined) {
      this._preview.set({ file, status: 'ready', content: cached });
      return;
    }

    const shown = this._preview();
    if (!(background && shown?.file === file && shown.status === 'ready')) {
      this._preview.set({ file, status: 'loading', content: '' });
    }
    const params = { workspaceRoot: link.workspaceRoot ?? undefined, taskId, file };
    try {
      const result = isDocFile(file)
        ? await rpcCall<TasksGetArtifactResult>(this.vscode, 'tasks:getArtifact', params)
        : await rpcCall<TasksReadFolderMarkdownResult>(this.vscode, 'tasks:readFolderMarkdown', params);
      if (sequence !== this.previewSequence || !this.isCurrent(key)) return;
      const document = result.success && result.data?.file === file ? result.data : null;
      let reason: TaskDocumentFailure = 'unavailable';
      if (this.openableTaskId(file) !== taskId) {
        reason = 'not-openable';
      } else if (document && (!('state' in document) || document.taskId === taskId)) {
        if ('state' in document && document.state !== 'ready') {
          reason = document.state;
        } else if (document.content !== null) {
          const excerpt = documentExcerpt(document.content);
          this.previewCache.set(cacheKey, excerpt);
          this._preview.set({ file, status: 'ready', content: excerpt });
          return;
        }
      }
      this._preview.set({ file, status: 'error', content: '', reason });
    } catch (error: unknown) {
      if (sequence !== this.previewSequence || !this.isCurrent(key)) return;
      this.logger.error('SessionTaskReader', 'Could not preview task document', error instanceof Error ? error : new Error(String(error)));
      this._preview.set({ file, status: 'error', content: '', reason: 'unavailable' });
    }
  }

  async openDocument(file: string, origin?: Element | null): Promise<void> {
    if (this.destroyed) return;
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
    const openToken = this.activeAttemptToken;
    this._openError.set(null);
    try {
      const response = await rpcCall<TasksReadFolderMarkdownResult>(this.vscode, 'tasks:readFolderMarkdown', {
        workspaceRoot: root, taskId, file,
      });
      if (this.destroyed) return;
      if (!this.isTokenCurrent(openToken, key) || !this.isStateOpenable()) {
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

      // The editor reopens this path for reading. The file can change between
      // the contained backend check and the editor's own path open. The
      // root goes along so the opener does not fall back to the tab root.
      const path = taskDocumentPath(root, taskId, file);
      await this.opener.open({ path, workspaceRoot: root, origin });
    } catch (error: unknown) {
      if (this.destroyed) return;
      this.logger.error('SessionTaskReader', 'Could not open a task document', error instanceof Error ? error : new Error(String(error)));
      const current = this.isTokenCurrent(openToken, key) && this.isStateOpenable();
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

  /**
   * The worktree stand-in for a `tasks:changed` event (D18 sends none): drop
   * this task's cached previews, reload the open preview in place, and re-read
   * the digest in the background.
   */
  private refreshWorktreeRead(): void {
    const link = untracked(this.link);
    if (link) {
      const prefix = `${linkKey(link)}\0`;
      for (const cacheKey of [...this.previewCache.keys()]) {
        if (cacheKey.startsWith(prefix)) this.previewCache.delete(cacheKey);
      }
      const shown = untracked(this._preview);
      if (shown && shown.status !== 'loading') void this.loadPreview(shown.file, true);
    }
    void this.read(true);
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.read();
    }, REFRESH_DEBOUNCE_MS);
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
      readonly forceLink?: TaskLink;
      readonly force?: boolean;
    },
  ): Promise<void> {
    if (this.destroyed) return;
    const force = options?.force === true;
    if (this.inFlight && !force) {
      this.dirty = true;
      return;
    }
    const link = options?.forceLink ?? untracked(this.link);
    if (!link) return;
    const myToken = options?.attemptToken ?? this.activeAttemptToken;
    const myReadSeq = ++this.readSequence;
    const taskId = link.lead.taskId;
    const key = linkKey(link);
    const held = untracked(this.result);
    const data = held?.key === key && held.state.data
      ? held.state.data
      : this.sectionData(link, null);
    this.inFlight = true;
    this.inFlightReadSeq = myReadSeq;
    if (!(background && held?.key === key && held.state.status !== 'loading')) {
      this.result.set({ key, state: { status: 'loading', data } });
    }
    try {
      const params = {
        workspaceRoot: link.workspaceRoot ?? undefined,
        taskId,
      } satisfies TasksGetDigestParams;
      const response = await rpcCall<TasksGetDigestResult>(this.vscode, 'tasks:getDigest', params);
      if (!this.isTokenCurrent(myToken, key)) return;
      const digest = response.data?.digest;
      if (!response.success || digest === undefined ||
        (digest && (digest.task.id !== taskId || digest.task.folderName !== taskId))) {
        await this.handleDigestFailure(myToken, key, link, data);
        return;
      }

      if (digest) {
        const next = this.sectionData(link, digest);
        this.result.set({
          key,
          state: { status: 'ready', data: next },
        });
      } else {
        // `{ digest: null }`: inspect the same resolved root once to distinguish
        // a carrierless folder (Bug B) from a confirmed miss, incomplete search,
        // or listing failure (R2-3).
        let outcome: TaskNullDigestOutcome | null = null;
        let documents: readonly string[] = [];
        if (link.workspaceRoot !== null) {
          const inspected = await this.inspectNullDigestFolder(link);
          if (!this.isTokenCurrent(myToken, key)) return;
          outcome = inspected.outcome;
          documents = inspected.documents;
        }
        const next: TaskSectionData = {
          ...this.sectionData(link, null, outcome),
          documents,
        };
        this.result.set({
          key,
          state: { status: 'unknown', data: next },
        });
      }

      const previewFile = this._preview()?.file;
      if (previewFile && !this.openableTaskId(previewFile)) {
        this.previewSequence++;
        this._preview.set({ file: previewFile, status: 'error', content: '', reason: 'not-openable' });
      }
    } catch (error: unknown) {
      if (!this.isTokenCurrent(myToken, key)) return;
      this.logger.error('SessionTaskReader', 'Could not load the task', error instanceof Error ? error : new Error(String(error)));
      await this.handleDigestFailure(myToken, key, link, data);
    } finally {
      if (this.inFlightReadSeq === myReadSeq) {
        this.inFlight = false;
        this.inFlightReadSeq = null;
        // Drain `dirty` only when the attempt token owns the cleanup (or a normal
        // link/tab switch queued behind this read with no active Re-check).
        const tokenOwnsCleanup =
          myToken === this.activeAttemptToken ||
          (this.activeRecheckToken === null && this.normalSwitchPending);
        if (this.dirty && !this.destroyed && tokenOwnsCleanup) {
          this.dirty = false;
          this.normalSwitchPending = false;
          void this.read();
        }
      }
    }
  }

  private isRecheckCurrent(
    token: number,
    targetTabId: string,
    targetSessionId: string,
  ): boolean {
    if (
      this.destroyed ||
      this.activeAttemptToken !== token ||
      this.activeRecheckToken !== token
    ) {
      return false;
    }
    const ctx = untracked(this.context);
    return (
      ctx !== null &&
      ctx.tabId === targetTabId &&
      ctx.sessionId === targetSessionId
    );
  }

  private isTokenCurrent(token: number, key: string): boolean {
    const link = untracked(this.link);
    return (
      !this.destroyed &&
      token === this.activeAttemptToken &&
      link !== null &&
      linkKey(link) === key
    );
  }

  private isCurrent(key: string): boolean {
    const link = untracked(this.link);
    return !this.destroyed && link !== null && linkKey(link) === key;
  }

  private async handleDigestFailure(
    token: number,
    key: string,
    link: TaskLink,
    held: TaskSectionData,
  ): Promise<void> {
    let data = held;
    // Without a digest the file list comes from a listing; list again so a
    // retry or refresh drops renamed files. A failed listing keeps the held list.
    if (held.digest === null) {
      const documents = await this.listFallbackDocuments(link);
      if (!this.isTokenCurrent(token, key)) return;
      if (documents !== null) data = { ...this.sectionData(link, null), documents };
    }
    if (!this.isTokenCurrent(token, key)) return;
    this.result.set({
      key,
      state: { status: 'error', data, error: 'Could not load task details' },
    });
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
