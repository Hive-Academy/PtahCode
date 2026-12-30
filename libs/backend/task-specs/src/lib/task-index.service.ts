/**
 * TaskIndexService — lazy start, file watcher, debounced reindex, and the
 * `onDidChangeIndex` event that drives the `tasks:changed` push.
 *
 * ## Why the watcher is the workspace watch host (TASK_2026_2502 F1)
 *
 * It used to be `IFileSystemProvider.createFileWatcher('.ptah/specs/**')`, which
 * on Linux is chokidar, and chokidar opens one inotify watch per FILE. A specs
 * tree of 705 directories and 5,523 files cost 6,228 watches PER WORKSPACE ROOT:
 * seven roots held 41,804 of the user's 65,536 watches, and unrelated builds then
 * died with `ENOSPC`. `IWorkspaceWatcher` is `@parcel/watcher` in the supervised
 * watch host, which watches DIRECTORIES only — 705 for the same tree, and none
 * at all when the host already watches an ancestor of it, because the kernel
 * returns the existing watch descriptor for an inode already watched by that
 * inotify instance.
 *
 * `createFileWatcher` remains the fallback for a host with no watch host wired
 * and for a `watch()` that throws. On Windows and macOS it is ONE recursive
 * `fs.watch` handle, so the fallback is cheap exactly where chokidar is not used.
 *
 * Responsibilities (R3.2–R3.5, R4.5, NFR-2, D3):
 *  - `ensureStarted(root)`: lazy full reindex + a single watcher. Keyed
 *    per normalized workspace root; idempotent.
 *  - `stop(root)`: releases one root's watcher and state, and a
 *    least-recently-used cap releases idle roots on its own (F2), so a session
 *    that touches twenty worktrees does not hold twenty watchers.
 *  - Watcher events are filtered to `<root>/.ptah/specs/`, ignoring
 *    `registry.md` (self-write) and `.archive/` + dot-folders, coalesced into a
 *    pending set behind a 300ms debounce so a burst of N writes in one folder
 *    yields ONE reindex + ONE event (NFR-2).
 *  - `reindex(root)` replaces the workspace from a full scan. Watcher and writer
 *    rebuilds scan changed folders and apply their rows in one transaction.
 *  - Write-order invariant (R3.5): `TaskWriterService` mutates `task.md` FIRST,
 *    then calls `applyFolderChange` (this class, via `ITaskIndexNotifier`),
 *    which reparses from disk — the DB is never written except from a parse of
 *    the file just written.
 */
import { inject, injectable } from 'tsyringe';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  PLATFORM_TOKENS,
  createEvent,
  FileType,
  type IFileSystemProvider,
  type IFileWatcher,
  type IEvent,
  type IDisposable,
  type IWorkspaceProvider,
  type IWorkspaceWatcher,
  type WorkspaceChangeBatch,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  CARRIER_FILE,
  isReadableTaskFolderMarkdownName,
  isSingleTaskPathSegment,
  SPECS_README_FILE,
  renderSpecsReadme,
  roundJudgeFile,
  filterTasks,
  mergeStatusTypeFacets,
  type DocFile,
  type ExcludedTaskFolder,
  type TaskSpecDetail,
  type TaskSpecSummary,
  type TasksReadFolderMarkdownResult,
  type TasksListFolderEntriesResult,
} from '@ptah-extension/shared';
import {
  ContainedTaskFolder,
  type ContainedTaskOpen,
  type ContainedTaskReadOptions,
} from './contained-task-folder';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { parseTaskFile } from './task-frontmatter';
import { TaskScannerService } from './task-scanner.service';
import { logRebuildTiming } from './rebuild-timing';
import { TASK_SPECS_TOKENS } from './di/tokens';
import {
  effectiveTaskStatus,
  mergeKnowledgeOf,
  mergedEvidenceField,
  type MergeKnowledge,
  type MergeObservation,
  type TaskStatusOverlay,
} from './task-status-overlay';
import type { ITaskIndexStore } from './task-index.store';
import type { ITaskIndexNotifier } from './task-index.port';
import { TaskIndexRebuildQueue } from './task-index-rebuild-queue';

/** Fired whenever the derived index changes. Drives the `tasks:changed` push. */
export interface TaskIndexChangeEvent {
  /** normalized workspace root. */
  workspaceRoot: string;
  /**
   * folders touched by this change (empty for a full reindex). For
   * `'overlay'`: the task IDs whose merge overlay changed, or empty when unknown.
   */
  folderNames: string[];
  /**
   * `'overlay'`: only the host merge overlay changed; no carrier, folder or
   * session link did (TASK_2026_2412 D21). Subscribers that read carriers ignore it.
   */
  reason: 'watcher' | 'write' | 'reindex' | 'overlay';
}

/** Result of an explicit `reindex()` call (the `tasks:reindex` RPC). */
export interface ReindexResult {
  indexedCount: number;
  excludedCount: number;
  durationMs: number;
}

/** Board/list payload assembled from the derived index. */
export interface IndexListResult {
  tasks: TaskSpecSummary[];
  /**
   * Every skipped folder BY NAME with its typed reason. `excludedCount` stays
   * alongside it as the authoritative total, so a store that lost its rows can
   * still report the magnitude honestly rather than claiming zero.
   */
  excluded: ExcludedTaskFolder[];
  excludedCount: number;
  specsDirExists: boolean;
}

/** Per-workspace watcher + debounce state. */
interface WorkspaceState {
  started: boolean;
  /**
   * The in-flight first start, if any. Concurrent callers JOIN it instead of
   * returning early: since TASK_2026_179 step 11 the host calls `ensureStarted`
   * at activation, so an RPC can now arrive while the very first scan is still
   * running. Returning early there would hand that RPC an empty index.
   */
  startPromise: Promise<RebuildResult> | null;
  watcher: IFileWatcher | null;
  /**
   * Which mechanism is armed, or `null` for none. `'host'` is the batched
   * workspace watch host (directory watches); `'file'` is the per-path
   * `createFileWatcher` fallback. Also the re-arm guard: a root whose
   * `.ptah/specs` did not exist yet keeps `null` and is armed by a later
   * `ensureStarted`.
   */
  watchKind: 'host' | 'file' | null;
  /**
   * The armed watcher is the fallback, armed while `.ptah/specs` did not exist.
   * The next `ensureStarted` swaps it for a host subscription once it does.
   */
  awaitingSpecsDir: boolean;
  /**
   * The in-flight `startWatcher`, if any. Concurrent callers JOIN it: the
   * directory probe is awaited, and two callers that both got past the guard
   * would otherwise arm two watchers and leak the first.
   */
  arming: Promise<void> | null;
  subscriptions: IDisposable[];
  /**
   * Monotonic use counter — the cap's order. A sequence rather than a clock:
   * two `ensureStarted` calls in the same millisecond must not tie, or the cap
   * releases whichever the map happens to list first.
   */
  lastUsedSeq: number;
  /** Flushes started for this root and not yet settled ({@link isIdle}). */
  flushing: number;
  specsDirExists: boolean;
  pending: Set<string>;
  pendingUnknown: boolean;
  writerFolders: Set<string>;
  writerWaiters: Array<{
    resolve: (persisted?: false) => void;
    reject: (error: unknown) => void;
  }>;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<RebuildResult> | null;
  trailing: Promise<RebuildResult> | null;
  trailingFolders: Set<string>;
  trailingForceFull: boolean;
  trailingEmit: boolean;
  trailingReason: TaskIndexChangeEvent['reason'];
  trailingCount: number;
  flushRetries: Map<string, number>;
  fingerprints: Map<string, string | null>;
  eventsDuringRebuild: Set<string>;
  firstEventAt: number | null;
  eventClasses: Map<string, number>;
}

const DEBOUNCE_MS = 300;
const MAX_WAIT_MS = 1000;
const MAX_FOLDER_REBUILD = 64;
const FULL_FINGERPRINT_WORKERS = 4;
const FLUSH_RETRY_MS = [1000, 5000, 30000] as const;
const UNKNOWN_FLUSH_RETRY = '\u0000unknown';
export const TASK_INDEX_CLOCK = Symbol('task-index.clock');
const REGISTRY_FILE = 'registry.md';
/**
 * Watched RELATIVE to the workspace root (see `startWatcher`), which is what
 * lets every adapter resolve it exactly: `RelativePattern` in VS Code, and a
 * concrete `<root>/.ptah/specs` directory in the chokidar-backed adapters.
 */
const SPECS_GLOB = '.ptah/specs/**';
/** `<root>/.ptah/specs`, the directory the watch host subscribes to. */
const SPECS_SEGMENTS = ['.ptah', 'specs'] as const;

/**
 * Most workspace roots that keep a live watcher at once (TASK_2026_2502 F2).
 *
 * It is a SOFT cap, the same shape as `WorkspaceFileIndexService`'s
 * `MAX_CACHED_FOLDERS`: `releaseWatcherOverflow` never releases the root it was
 * called for, never a root the workspace provider still lists as open, and never
 * a root with pending work. When every candidate is protected the map simply
 * exceeds the cap — a hard cap would evict a root the user is looking at and
 * re-scan it on the next RPC.
 *
 * Eight covers a multi-root workspace. The roots over it are the ones a
 * `tasks:*` RPC warmed for an agent worktree nobody has open, which is exactly
 * what filled the watch table: each one cost a full watcher for the rest of the
 * session, because nothing ever released a root.
 */
const MAX_WATCHED_ROOTS = 8;

/**
 * Host kinds mapped to the vocabulary the `eventClasses` telemetry already
 * counts, so one log line means the same thing before and after F1.
 */
const WATCH_EVENT_KINDS = {
  create: 'create',
  update: 'change',
  delete: 'delete',
} as const;

/**
 * Exclusions handed to the watch host: NONE.
 *
 * The subscribed root is `<root>/.ptah/specs`, which no other subscriber
 * watches as a root of its own, so the host's exclusion INTERSECTION has
 * nothing to narrow here — the usual reason to pass the shared workspace policy
 * does not apply. Every exclusion this index needs it applies itself, in
 * `extractFolder`: anything outside the specs tree, the generated root files,
 * `.archive/` and every dot-folder.
 *
 * Passing the shared policy instead would be actively WRONG here.
 * `excludeDirNames` matches EVERY path segment, so a task folder named `dist`
 * or `tmp` — the scanner accepts any non-dot name — would be indexed by a full
 * scan and then never updated again. `nestedRepoDetection` is worse: one `.git`
 * entry inside a task folder would suppress that folder for the life of the
 * subscription, even after the entry is removed.
 */
const SPECS_WATCH_OPTIONS = {
  excludeGlobs: [] as readonly string[],
  excludeDirNames: [] as readonly string[],
  excludeSegmentRules: [] as readonly (readonly string[])[],
  nestedRepoDetection: false,
} as const;

interface RebuildResult {
  indexedCount: number;
  excludedCount: number;
  indexWritten: boolean;
}

/**
 * Files this service itself generates at the ROOT of `.ptah/specs/`.
 *
 * Watcher events for these are dropped — they are our own writes, and a
 * self-triggered rebuild loop is the whole hazard here (`ensureStarted` writes
 * `README.md` into the very directory it watches). Suppression is path-based
 * rather than a timing window on purpose: a window is racy under a slow or
 * coalescing watcher, whereas these paths are NEVER a task folder, so dropping
 * them is unconditionally correct.
 */
const GENERATED_ROOT_FILES: readonly string[] = [
  REGISTRY_FILE,
  SPECS_README_FILE,
];

@injectable()
export class TaskIndexService implements ITaskIndexNotifier {
  private readonly states = new Map<string, WorkspaceState>();
  private readonly activeFlushes = new Set<Promise<void>>();
  private readonly rootRebuildCounts = new Map<string, number>();
  /** The over-cap notice is logged once per crossing ({@link releaseWatcherOverflow}). */
  private overCapNoticeLogged = false;
  /** Monotonic source of {@link WorkspaceState.lastUsedSeq}. */
  private useSequence = 0;
  private readonly triggerRebuildCounts = new Map<string, number>();
  private readonly _onDidChangeIndex: IEvent<TaskIndexChangeEvent>;
  private readonly fireChange: (e: TaskIndexChangeEvent) => void;
  private readonly now: () => number;
  private readonly rebuildQueue = new TaskIndexRebuildQueue(
    (waitedMs, depth) => {
      if (waitedMs > 100 || depth > 0)
        this.logger.info('[task-specs] rebuild queue', { waitedMs, depth });
    },
  );

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(TASK_SPECS_TOKENS.TASK_SCANNER)
    private readonly scanner: TaskScannerService,
    @inject(TASK_SPECS_TOKENS.TASK_INDEX_STORE)
    private readonly store: ITaskIndexStore,
    @inject(TASK_INDEX_CLOCK, { isOptional: true })
    now?: () => number,
    @inject(TASK_SPECS_TOKENS.TASK_STATUS_OVERLAY, { isOptional: true })
    private readonly statusOverlay?: TaskStatusOverlay,
    /**
     * Optional so a host without the port — and every existing test — keeps the
     * `createFileWatcher` fallback instead of failing to resolve.
     */
    @inject(PLATFORM_TOKENS.WORKSPACE_WATCHER, { isOptional: true })
    private readonly workspaceWatcher?: IWorkspaceWatcher,
    /** Optional: without it the cap cannot tell an open root from an idle one. */
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspaceProvider?: IWorkspaceProvider,
  ) {
    const [event, fire] = createEvent<TaskIndexChangeEvent>();
    // Each listener is guarded: a listener that throws must not stop the
    // listeners after it (the RPC broadcast is one of them).
    this._onDidChangeIndex = (listener) =>
      event((e) => this.callListener(listener, e));
    this.fireChange = fire;
    this.now = now ?? (() => performance.now());
  }

  private callListener(
    listener: (e: TaskIndexChangeEvent) => void,
    e: TaskIndexChangeEvent,
  ): void {
    try {
      listener(e);
    } catch (error: unknown) {
      // degradation-audit: reported — logged at warn; the other listeners still run.
      this.logger.warn('[task-specs] index change listener failed', {
        error: new Error('Index change listener failed'),
        errorClass: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  /** Subscribe to derived-index changes (the RPC handler broadcasts these). */
  get onDidChangeIndex(): IEvent<TaskIndexChangeEvent> {
    return this._onDidChangeIndex;
  }

  /**
   * Whether `ensureStarted` has latched this root (a first start may still be
   * warming). Never starts anything.
   */
  isStarted(workspaceRoot: string): boolean {
    return (
      this.states.get(normalizeWorkspaceRoot(workspaceRoot))?.started === true
    );
  }

  /**
   * Signal a host-side status change without rebuilding the carrier index.
   *
   * A no-op for a root this index has never started (TASK_2026_2412 D18/N1).
   * No subscriber holds state for such a root, and a subscriber that reacts by
   * listing it would start a watcher and write a README in a checkout that was
   * only read — a sibling worktree, for example. The root's first
   * `ensureStarted` reads the overlay fresh, so nothing is lost.
   *
   * "Ever started" is the presence of the root's state, not the `started`
   * latch: a failed warm-up un-latches `started`, but a view may already show
   * that root from `list()`, and it must still be told the overlay moved.
   */
  notifyStatusOverlayChanged(
    workspaceRoot: string,
    taskIds?: readonly string[],
  ): void {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    // Gate on "ever started" (state exists), not on the `started` latch, so a root
    // whose warm-up failed still hears overlay changes (PR #1697 finding 4).
    if (!this.states.has(root)) return;
    this.fireChange({
      workspaceRoot: root,
      folderNames: taskIds ? this.overlayFolderNames(root, taskIds) : [],
      reason: 'overlay',
    });
  }

  /**
   * Overlay task IDs as listed folder names. Git evidence upper-cases IDs
   * (`TASK_2026_1_9EFB`), while subscribers such as the chat inspector match
   * the folder name (`TASK_2026_1_9efb`) exactly. An ID the store does not
   * list passes through. A failed store read returns `[]` ("unknown"), which
   * subscribers treat as the whole root, so no view misses the change.
   */
  private overlayFolderNames(
    root: string,
    taskIds: readonly string[],
  ): string[] {
    try {
      const byId = new Map(
        this.store
          .listByWorkspace(root)
          .map((row) => [row.id.toUpperCase(), row.folderName]),
      );
      return taskIds.map((id) => byId.get(id.toUpperCase()) ?? id);
    } catch (error: unknown) {
      // degradation-audit: reported — logged at warn; an empty list widens the
      // notification to the whole root instead of dropping it.
      this.logger.warn('[task-specs] overlay folder lookup failed', {
        error: error instanceof Error ? error : new Error(String(error)),
      });
      return [];
    }
  }

  /**
   * Lazy start: first call for a workspace performs a full (silent) reindex,
   * creates the watcher and writes the specs README. Idempotent — later calls
   * are cheap no-ops, and concurrent first calls collapse into exactly ONE
   * rebuild and ONE README write (R4).
   *
   * Two callers race in practice: the host at activation and `tasks:*` RPCs.
   * `started` is latched SYNCHRONOUSLY before the first `await`, so the second
   * caller can never begin a rebuild of its own; it awaits the first instead.
   */
  async ensureStarted(workspaceRoot: string): Promise<RebuildResult | null> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const existing = this.states.get(root);
    if (existing?.started) {
      existing.lastUsedSeq = ++this.useSequence;
      // A root whose `.ptah/specs` did not exist at its first start holds the
      // fallback, or nothing at all. EVERY `tasks:*` RPC and every task write
      // comes through here, so this is where it is upgraded to a host
      // subscription once the directory appears.
      if (existing.watchKind === null || existing.awaitingSpecsDir) {
        await this.startWatcher(root, existing);
      }
      // Join a still-warming first call rather than returning an empty index.
      if (existing.startPromise) return existing.startPromise;
      return null;
    }

    const state: WorkspaceState = existing ?? {
      started: false,
      startPromise: null,
      watcher: null,
      watchKind: null,
      awaitingSpecsDir: false,
      arming: null,
      subscriptions: [],
      lastUsedSeq: 0,
      flushing: 0,
      specsDirExists: false,
      pending: new Set<string>(),
      pendingUnknown: false,
      writerFolders: new Set<string>(),
      writerWaiters: [],
      timer: null,
      running: null,
      trailing: null,
      trailingFolders: new Set<string>(),
      trailingForceFull: false,
      trailingEmit: false,
      trailingReason: 'watcher',
      trailingCount: 0,
      flushRetries: new Map(),
      eventsDuringRebuild: new Set(),
      fingerprints: new Map(),
      firstEventAt: null,
      eventClasses: new Map(),
    };
    state.started = true;
    state.lastUsedSeq = ++this.useSequence;
    this.states.set(root, state);
    this.releaseWatcherOverflow(root);

    const start = this.performStart(root, state);
    state.startPromise = start;
    try {
      const result = await start;
      if (!result.indexWritten) {
        // The README landed but the derived index did not — most often a store
        // whose SQLite connection is not open yet. Un-latch so the next caller
        // performs a real warm-up instead of inheriting an empty index for the
        // rest of the session.
        //
        // TASK_2026_306 defect E gave that "next caller" a trigger rather than
        // leaving it to chance: `startTaskSpecsIndex` re-warms on the
        // connection's `onDidOpen`. This latch is still what makes that second
        // call do real work, and it remains the only recovery for hosts and
        // paths with no open signal — do not remove it as redundant.
        state.started = false;
      }
      return result;
    } catch (error: unknown) {
      state.started = false;
      throw error;
    } finally {
      state.startPromise = null;
    }
  }

  /**
   * The actual first-start work. Returns whether the derived index was written;
   * the README write is independent and happens either way, because a host that
   * cannot index yet still needs the contract doc on disk.
   */
  private async performStart(
    root: string,
    state: WorkspaceState,
  ): Promise<RebuildResult> {
    await this.startWatcher(root, state);
    // Initial index is silent — the caller (RPC handler) returns the data
    // itself, so an extra push would be redundant noise.
    const result = await this.scheduleRebuild(root, [], 'reindex', false);
    await this.ensureSpecsReadme(root, state);
    return result;
  }

  /**
   * Write `.ptah/specs/README.md` when its content differs from what we render.
   *
   * This is the data-plane doc: the ONLY channel that states the carrier
   * contract to a user whose `.claude/` clone has diverged from the shipped
   * orchestration skill. It is deliberately NOT a migration — nothing under a
   * `TASK_*` folder is read, touched or rewritten here (automatic migration
   * inside `ensureStarted` is explicitly rejected by the design).
   *
   * Only written when `.ptah/specs/` already exists: a workspace that has never
   * used tasks should not have the tree materialized under it just by opening.
   *
   * Never throws — a read-only or otherwise unwritable workspace must degrade
   * to "no README", not to a failed activation.
   */
  private async ensureSpecsReadme(
    root: string,
    state: WorkspaceState,
  ): Promise<void> {
    if (!state.specsDirExists) return;
    const readmePath = path.join(root, '.ptah', 'specs', SPECS_README_FILE);
    try {
      const rendered = renderSpecsReadme();
      // Content comparison IS the hash comparison, minus the collision risk.
      // `renderSpecsReadme` is deterministic, so a matching file means there is
      // genuinely nothing to do and we must not rewrite it — an unconditional
      // write would touch the file on every activation.
      let current: string | null = null;
      if (await this.fs.exists(readmePath)) {
        current = await this.fs.readFile(readmePath);
      }
      if (current === rendered) return;
      await this.fs.writeFile(readmePath, rendered);
      this.logger.info('[task-specs] wrote .ptah/specs/README.md');
    } catch (error: unknown) {
      this.logger.warn('[task-specs] failed to write specs README', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Explicit full reindex (`tasks:reindex`). Emits `reason: 'reindex'` so open
   * boards refresh.
   */
  async reindex(workspaceRoot: string): Promise<ReindexResult> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const t0 = Date.now();
    const started = await this.ensureStarted(root);
    let indexedCount: number;
    let excludedCount: number;
    if (started?.indexWritten) {
      ({ indexedCount, excludedCount } = started);
      this.fireChange({
        workspaceRoot: root,
        folderNames: [],
        reason: 'reindex',
      });
    } else {
      ({ indexedCount, excludedCount } = await this.scheduleRebuild(
        root,
        [],
        'reindex',
        true,
      ));
    }
    return { indexedCount, excludedCount, durationMs: Date.now() - t0 };
  }

  /**
   * Write-order hook (R3.5, `ITaskIndexNotifier`). Called by
   * `TaskWriterService` AFTER the `task.md` mutation. Reparses from disk and
   * emits `reason: 'write'` for the touched folder. Resolves with `false` when
   * the rebuild ran but the store was offline, so nothing was persisted.
   */
  async applyFolderChange(
    workspaceRoot: string,
    folderName: string,
  ): Promise<false | void> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    await this.ensureStarted(root);
    const state = this.states.get(root);
    if (!state) {
      const result = await this.scheduleRebuild(root, [folderName], 'write');
      return result.indexWritten ? undefined : false;
    }
    return new Promise<false | void>((resolve, reject) => {
      const now = Date.now();
      state.pending.add(folderName);
      state.writerFolders.add(folderName);
      state.writerWaiters.push({ resolve, reject });
      if (state.firstEventAt === null) state.firstEventAt = now;
      this.armFlush(root, state, this.nextDebounceDelay(state, now));
    });
  }

  /** Read the derived index for a workspace (list/board RPCs). */
  async list(
    workspaceRoot: string,
    filters?: Parameters<ITaskIndexStore['listByWorkspace']>[1],
  ): Promise<IndexListResult> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    await this.ensureStarted(root);
    let tasks: TaskSpecSummary[] = [];
    try {
      const stored = this.store.listByWorkspace(root);
      const merged =
        this.statusOverlay?.mergedTaskIds(root) ?? new Set<string>();
      const git = this.gitEvidence(root);
      const projected = stored.map((row) => {
        const merge = mergeKnowledgeOf(merged, git, row.id);
        return this.project(
          row,
          merge,
          mergedEvidenceField(row.status, merge, git, row.id),
        );
      });
      const spec = filters
        ? mergeStatusTypeFacets(filters.filter, filters.status, filters.type)
        : undefined;
      tasks =
        spec === null ? [] : spec ? filterTasks(projected, spec) : projected;
    } catch (error: unknown) {
      this.logger.error(
        '[task-specs] index list failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    const meta = this.safeGetMeta(root);
    const state = this.states.get(root);
    return {
      tasks,
      excluded: meta?.excluded ?? [],
      excludedCount: meta?.excludedCount ?? 0,
      specsDirExists: state?.specsDirExists ?? false,
    };
  }

  /**
   * Read a single task's full detail (`tasks:get`). Reads the folder directly
   * (the index only stores summaries) — body + folder artifacts.
   */
  async getDetail(
    workspaceRoot: string,
    folderName: string,
    options?: ContainedTaskReadOptions,
  ): Promise<TaskSpecDetail | null> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const carrier = options
      ? await this.readFolderMarkdown(root, folderName, CARRIER_FILE, options)
      : await this.readFolderMarkdown(root, folderName, CARRIER_FILE);
    if (carrier.state === 'missing') return null;
    if (carrier.state !== 'ready' || carrier.content === null) {
      this.logger.warn('[task-specs] getDetail carrier read failed', {
        folderName,
        state: carrier.state,
      });
      throw new Error(`Task carrier read failed: ${carrier.state}`);
    }
    try {
      const raw = carrier.content;
      const parsed = parseTaskFile(folderName, raw);
      if (parsed.kind !== 'task') return null;
      const listing = await this.listFolderEntries(
        root,
        folderName,
        '',
        options,
      );
      if (listing.state !== 'ready') {
        this.logger.warn('[task-specs] getDetail listing failed', {
          folderName,
          state: listing.state,
        });
        throw new Error(`Task folder listing failed: ${listing.state}`);
      }
      const entries = listing.entries
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
      const artifacts = entries.map((entry) => entry.name);
      return {
        ...this.withEffectiveTaskStatus(
          parsed.task,
          this.mergeObservation(root, parsed.task.id),
        ),
        body: parsed.body,
        artifacts,
        entries,
      };
    } catch (error: unknown) {
      this.logger.warn('[task-specs] getDetail failed', {
        folderName,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Read ONE workflow document out of a task folder (`tasks:getArtifact`).
   *
   * `file` is a {@link DocFile} — a member of the contract's closed document
   * set, already narrowed at the Zod boundary. It is joined onto the folder
   * path, so accepting a free string here would turn this into an
   * arbitrary-file read primitive; the type is the guard, and it is why this
   * method takes `DocFile` rather than `string`.
   *
   * A missing document returns `null`, not an error. Most tasks carry three or
   * four of the fifteen recognised documents, and one that has not been planned
   * yet has no `implementation-plan.md` to read — that is the ordinary case.
   */
  async readArtifact(
    workspaceRoot: string,
    folderName: string,
    file: DocFile,
    options?: ContainedTaskReadOptions,
  ): Promise<string | null> {
    const read = options
      ? await this.readFolderMarkdown(workspaceRoot, folderName, file, options)
      : await this.readFolderMarkdown(workspaceRoot, folderName, file);
    if (read.state === 'missing') return null;
    if (read.state === 'ready') return read.content;
    this.logger.warn('[task-specs] readArtifact failed', {
      folderName,
      file,
      state: read.state,
    });
    throw new Error(`Task document read failed: ${read.state}`);
  }

  /** Which overlay source, if any, says this task merged (close-out first). */
  mergeKnowledge(workspaceRoot: string, taskId: string): MergeKnowledge {
    return this.mergeObservation(workspaceRoot, taskId).merge;
  }

  /**
   * One overlay read for one task. Pass the same observation to
   * {@link withEffectiveTaskStatus} (and to any cache signature) so both see
   * one git snapshot.
   */
  mergeObservation(workspaceRoot: string, taskId: string): MergeObservation {
    if (!this.statusOverlay) return { merge: 'none' };
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const git = this.gitEvidence(root);
    return {
      merge: mergeKnowledgeOf(
        this.statusOverlay.mergedTaskIds(root),
        git,
        taskId,
      ),
      git,
    };
  }

  /** Project the effective status; a `git` observation also attaches `mergedEvidence`. */
  withEffectiveTaskStatus(
    task: TaskSpecSummary,
    observation: MergeObservation,
  ): TaskSpecSummary {
    const { merge, git } = observation;
    return this.project(
      task,
      merge,
      mergedEvidenceField(task.status, merge, git, task.id),
    );
  }

  private project(
    task: TaskSpecSummary,
    merge: MergeKnowledge,
    mergedEvidence: TaskSpecSummary['mergedEvidence'],
  ): TaskSpecSummary {
    const projected: TaskSpecSummary = {
      ...task,
      carrierStatus: task.status,
      status: effectiveTaskStatus(task.status, merge),
    };
    if (mergedEvidence) projected.mergedEvidence = mergedEvidence;
    else delete projected.mergedEvidence;
    return projected;
  }

  /**
   * Strong git evidence for a root, or `undefined`. A throwing provider
   * degrades to the close-out set alone (0d.8): logged, never per task.
   */
  private gitEvidence(
    root: string,
  ): ReturnType<NonNullable<TaskStatusOverlay['gitEvidence']>> | undefined {
    if (!this.statusOverlay?.gitEvidence) return undefined;
    try {
      return this.statusOverlay.gitEvidence(root);
    } catch (error: unknown) {
      // degradation-audit: reported — logged at warn; the overlay falls back to
      // the close-out store set (0d.8), which is today's behaviour.
      this.logger.warn('[task-specs] git evidence overlay failed', {
        error: error instanceof Error ? error : new Error(String(error)),
      });
      return undefined;
    }
  }

  openContainedTask(
    workspaceRoot: string,
    taskId: string,
  ): Promise<ContainedTaskOpen> {
    return ContainedTaskFolder.open(
      this.fs,
      normalizeWorkspaceRoot(workspaceRoot),
      taskId,
    );
  }

  async readFolderMarkdown(
    workspaceRoot: string,
    taskId: string,
    file: string,
    options?: ContainedTaskReadOptions,
  ): Promise<TasksReadFolderMarkdownResult> {
    const result = (
      state: TasksReadFolderMarkdownResult['state'],
      content: string | null = null,
    ): TasksReadFolderMarkdownResult => ({ taskId, file, state, content });
    if (!isReadableTaskFolderMarkdownName(file)) return result('rejected');
    const opened = await this.openContainedTask(workspaceRoot, taskId);
    if (opened.state !== 'ready') return result(opened.state);
    const inspected = await opened.folder.inspect(file, options);
    if (inspected.state === 'other') return result('rejected');
    if (inspected.state !== 'file') return result(inspected.state);
    const limit = 1024 * 1024;
    if (inspected.size > limit) return result('too_large');
    const read = await opened.folder.read(file, limit, options);
    if (read.state === 'ready') return result('ready', read.content);
    if (read.state === 'capped' || (read.state === 'binary' && read.capped))
      return result('too_large');
    return result(read.state);
  }

  async listFolderEntries(
    workspaceRoot: string,
    taskId: string,
    directory: string,
    options?: ContainedTaskReadOptions,
  ): Promise<TasksListFolderEntriesResult> {
    const result = (
      state: TasksListFolderEntriesResult['state'],
      entries: TasksListFolderEntriesResult['entries'] = [],
    ): TasksListFolderEntriesResult => ({ taskId, directory, state, entries });
    const parts = directory === '' ? [] : directory.split('/');
    if (!ContainedTaskFolder.validParts(parts, 4)) return result('rejected');
    const opened = await this.openContainedTask(workspaceRoot, taskId);
    if (opened.state !== 'ready') return result(opened.state);
    const listed = await opened.folder.list(parts, 4, options);
    if (listed.state !== 'ready') return result(listed.state);
    if (listed.entries.length > 200) return result('too_many');
    return result(
      'ready',
      listed.entries.map(({ name, type }) => ({
        name,
        kind:
          type === FileType.File
            ? 'file'
            : type === FileType.Directory
              ? 'directory'
              : type === FileType.SymbolicLink
                ? 'symlink'
                : 'other',
      })),
    );
  }

  /**
   * Read one Crucible judge report from a task folder.
   *
   * `round` is a NUMBER and the filename is composed HERE, from the shared
   * contract's {@link roundJudgeFile}. That is the security boundary: a number
   * cannot carry a separator or a `..`, so no caller input reaches the join as
   * a path fragment. `readArtifact` gets the same guarantee from the `DocFile`
   * enum; `round-N-judge.md` cannot be a `DocFile` (`N` is a parameter), so it
   * gets it from the shape of the parameter instead. Neither method screens a
   * string, because neither method accepts one.
   *
   * A missing report returns `null`, not an error. An unjudged round is the
   * ORDINARY state of a Crucible in progress — round 2 has no report while
   * round 1 is still being revised — and reporting that as a fault would make
   * every live run look broken.
   */
  async readRoundJudge(
    workspaceRoot: string,
    folderName: string,
    round: number,
  ): Promise<string | null> {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const file = roundJudgeFile(round);
    const target = path.join(root, '.ptah', 'specs', folderName, file);
    try {
      if (!(await this.fs.exists(target))) return null;
      return await this.fs.readFile(target);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; null reads as "no
      // judge verdict for this round yet".
      this.logger.warn('[task-specs] readRoundJudge failed', {
        folderName,
        round,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Release ONE root: its watcher, its timers and its state (TASK_2026_2502 F2).
   *
   * The host calls it when a workspace folder closes. The next `ensureStarted`
   * for the same root starts it again from a full scan, so stopping is never
   * more than a cost: the derived index itself lives in the store.
   */
  stop(workspaceRoot: string): void {
    const root = normalizeWorkspaceRoot(workspaceRoot);
    const state = this.states.get(root);
    if (!state) return;
    this.states.delete(root);
    // Registered as active flushes, so a `dispose()` that lands right after a
    // `stop()` still waits for the queued write instead of disposing the
    // rebuild queue under it and failing the writer.
    for (const write of this.releaseRoot(root, state)) {
      this.activeFlushes.add(write);
      void write.finally(() => this.activeFlushes.delete(write));
    }
    this.logger.debug('[task-specs] released a workspace root', {
      root,
      watchedRoots: this.states.size,
    });
  }

  /** Tear down all watchers + pending timers (container disposal). */
  dispose(): void {
    const pendingWrites: Promise<void>[] = [];
    for (const [root, state] of this.states) {
      pendingWrites.push(...this.releaseRoot(root, state));
    }
    this.states.clear();
    if (pendingWrites.length > 0 || this.activeFlushes.size > 0) {
      void Promise.allSettled([...pendingWrites, ...this.activeFlushes]).then(
        () => this.rebuildQueue.dispose(),
      );
    } else {
      this.rebuildQueue.dispose();
    }
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /**
   * Dispose one root's watcher and timers, and settle its writer waiters.
   *
   * The waiters are the one thing a release may not simply drop: a writer is
   * awaiting the rebuild that persists what it just wrote to disk. So the
   * rebuild is still scheduled and its result still delivered, exactly as a
   * container disposal does. Returns those pending writes for the caller to
   * await (or to let settle).
   *
   * The state is NOT removed from `states` here — the two callers remove it,
   * one root or all of them.
   */
  private releaseRoot(root: string, state: WorkspaceState): Promise<void>[] {
    const pendingWrites: Promise<void>[] = [];
    state.flushRetries.clear();
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    const folders = [...state.writerFolders];
    const waiters = state.writerWaiters.splice(0);
    state.writerFolders.clear();
    if (waiters.length > 0) {
      pendingWrites.push(
        this.scheduleRebuild(root, folders, 'write', false).then(
          (result) => {
            try {
              this.assertIndexPersisted(result);
              waiters.forEach(({ resolve }) =>
                resolve(result.indexWritten ? undefined : false),
              );
            } catch (error: unknown) {
              waiters.forEach(({ reject }) => reject(error));
            }
          },
          (error: unknown) => waiters.forEach(({ reject }) => reject(error)),
        ),
      );
    }
    for (const sub of state.subscriptions) sub.dispose();
    state.subscriptions = [];
    state.watcher?.dispose();
    state.watcher = null;
    state.watchKind = null;
    return pendingWrites;
  }

  /**
   * Keep at most {@link MAX_WATCHED_ROOTS} roots, least recently used first.
   *
   * Three protections, in the shape `WorkspaceFileIndexService.evictOverflow`
   * uses: never the root this call is for, never a root the workspace provider
   * still lists as open, and never a root with work in flight. A root with a
   * pending flush, a running rebuild or a writer waiter is doing something for
   * somebody; releasing it would turn the cap into a second failure mode.
   */
  private releaseWatcherOverflow(activeRoot: string): void {
    if (this.states.size <= MAX_WATCHED_ROOTS) {
      this.overCapNoticeLogged = false;
      return;
    }
    const openKeys = this.openWorkspaceRoots();
    if (openKeys === 'unknown') {
      // Releasing now could take a root the user has open: without the open
      // list there is no way to tell. The cap waits for the next call.
      return;
    }
    const releasable = [...this.states.entries()]
      .filter(
        ([key, state]) =>
          key !== activeRoot && !openKeys.has(key) && this.isIdle(state),
      )
      .sort(([, a], [, b]) => a.lastUsedSeq - b.lastUsedSeq);
    let excess = this.states.size - MAX_WATCHED_ROOTS;
    for (const [key, state] of releasable) {
      if (excess <= 0) break;
      this.states.delete(key);
      // `isIdle` guarantees there are no writer waiters, so this returns [].
      this.releaseRoot(key, state);
      excess--;
      this.logger.debug('[task-specs] released an idle workspace root', {
        root: key,
        watchedRoots: this.states.size,
      });
    }
    if (excess <= 0) {
      this.overCapNoticeLogged = false;
      return;
    }
    // Once per crossing, not per call: `ensureStarted` runs on every RPC.
    if (this.overCapNoticeLogged) return;
    this.overCapNoticeLogged = true;
    this.logger.debug(
      '[task-specs] more roots are in use than the watcher cap; keeping them all rather than re-scanning a root in use',
      { watchedRoots: this.states.size, cap: MAX_WATCHED_ROOTS },
    );
  }

  /**
   * Nothing in flight: no armed flush, no flush between its timer and its
   * rebuild, no running or trailing rebuild, no pending events and no writer.
   */
  private isIdle(state: WorkspaceState): boolean {
    return (
      state.timer === null &&
      state.flushing === 0 &&
      state.arming === null &&
      state.running === null &&
      state.trailing === null &&
      state.pending.size === 0 &&
      !state.pendingUnknown &&
      state.writerFolders.size === 0 &&
      state.writerWaiters.length === 0
    );
  }

  /**
   * Open workspace folders as normalized keys.
   *
   * `'unknown'` means the provider FAILED, which is different from a host that
   * has no provider at all: a failure must stop the cap (it cannot tell an open
   * root from an idle one), while a host without the port has no open folders
   * to protect and the cap runs on recency alone.
   */
  private openWorkspaceRoots(): Set<string> | 'unknown' {
    if (!this.workspaceProvider) return new Set();
    try {
      const folders = this.workspaceProvider.getWorkspaceFolders() ?? [];
      return new Set(folders.map((folder) => normalizeWorkspaceRoot(folder)));
    } catch (error: unknown) {
      // degradation-audit: optional-capability — the cap is skipped for this
      // call rather than releasing a root the user may still have open.
      this.logger.warn(
        '[task-specs] could not read the open workspace folders (keeping every root)',
        { error: error instanceof Error ? error.message : String(error) },
      );
      return 'unknown';
    }
  }

  /**
   * Arm ONE watcher for `root`, preferring the workspace watch host.
   *
   * Which mechanism, and why:
   *  - `.ptah/specs` exists and the host is wired → a directory-level
   *    subscription on that directory (F1). One watch per directory, and none
   *    at all when the host already watches an ancestor of it.
   *  - the host is missing, refuses, or `.ptah/specs` does not exist yet → the
   *    `createFileWatcher` fallback, exactly as before this change. A host
   *    without the watch port has nothing else, and a MISSING directory cannot
   *    be subscribed: `planGlobWatch` walks up to the nearest existing ancestor
   *    and prunes every branch that cannot lead to `.ptah/specs`, so the
   *    fallback then watches a handful of directories, not the workspace tree.
   *    That keeps a specs directory created from outside visible live.
   *  - the fallback armed that way is swapped for the host subscription the
   *    first time `ensureStarted` runs after the directory appears. Without the
   *    swap, chokidar would start adding a watch per file again as tasks
   *    accumulate under the newly created tree.
   */
  private startWatcher(root: string, state: WorkspaceState): Promise<void> {
    // Two callers that both pass the guard would arm two watchers and leak the
    // first, because only the last one is reachable through the state.
    if (state.arming) return state.arming;
    if (state.watchKind !== null && !state.awaitingSpecsDir) {
      return Promise.resolve();
    }
    const arming = this.armWatcher(root, state).finally(() => {
      if (state.arming === arming) state.arming = null;
    });
    state.arming = arming;
    return arming;
  }

  private async armWatcher(root: string, state: WorkspaceState): Promise<void> {
    const specsDir = path.join(root, ...SPECS_SEGMENTS);
    let specsDirExists = false;
    try {
      specsDirExists = await this.fs.exists(specsDir);
    } catch (error: unknown) {
      // degradation-audit: optional-capability — an unreadable root is treated
      // as "no directory yet": the fallback still watches for its creation.
      this.logger.debug('[task-specs] specs directory probe failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // The root may have been stopped, released by the cap, or disposed while
    // the probe ran. Arming here would attach a watcher to a detached state,
    // which nothing can ever dispose.
    if (this.states.get(root) !== state) return;

    const upgrading = state.watchKind !== null;
    if (upgrading) {
      // A fallback armed before the directory existed. Replace it only when
      // the host can really take over now.
      if (!specsDirExists || !this.workspaceWatcher) return;
      this.disarmWatcher(state);
    }
    state.awaitingSpecsDir = !specsDirExists;
    if (!specsDirExists || !this.startHostWatch(root, state, specsDir)) {
      this.startFileWatcher(root, state);
    }
    if (upgrading) {
      // The tree was EMPTY when this root was scanned, and a watch host takes
      // its first snapshot silently: without a rescan here, every task folder
      // created before the handoff would stay invisible until something else
      // changed.
      this.queueFullRescan(root, state, 'the specs directory appeared');
    }
  }

  /**
   * Ask for ONE full rebuild of a root whose tree cannot be trusted — lost
   * events, or a watcher armed after the tree already had content.
   */
  private queueFullRescan(
    root: string,
    state: WorkspaceState,
    reason: string,
  ): void {
    state.pendingUnknown = true;
    const now = Date.now();
    if (state.firstEventAt === null) state.firstEventAt = now;
    this.logger.info('[task-specs] full reindex queued', { root, reason });
    this.armFlush(root, state, this.nextDebounceDelay(state, now));
  }

  /** Release the armed watcher, keeping every other part of the state. */
  private disarmWatcher(state: WorkspaceState): void {
    for (const sub of state.subscriptions) sub.dispose();
    state.subscriptions = [];
    state.watcher?.dispose();
    state.watcher = null;
    state.watchKind = null;
  }

  /** The watch host. Returns false when it is absent or refuses. */
  private startHostWatch(
    root: string,
    state: WorkspaceState,
    specsDir: string,
  ): boolean {
    const watcher = this.workspaceWatcher;
    if (!watcher) return false;
    try {
      state.subscriptions.push(
        watcher.watch(specsDir, SPECS_WATCH_OPTIONS, (batch) =>
          this.onWatchBatch(root, batch),
        ),
      );
      state.watchKind = 'host';
      this.logger.debug('[task-specs] watching the specs tree', {
        root,
        mechanism: 'workspace-watch-host',
      });
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — falls through to `createFileWatcher`,
      // which is correct everywhere and only expensive on Linux.
      this.logger.warn(
        '[task-specs] the watch host refused the specs tree; falling back to the file watcher',
        { error: error instanceof Error ? error.message : String(error) },
      );
      return false;
    }
  }

  /**
   * The `IFileSystemProvider` fallback: one callback per path event.
   *
   * Scoped to THIS root, not a bare cross-workspace glob. `extractFolder`
   * already discards anything outside `<root>/.ptah/specs/`, so an unscoped
   * watch only bought every root a copy of every other root's events.
   */
  private startFileWatcher(root: string, state: WorkspaceState): void {
    try {
      const watcher = this.fs.createFileWatcher(SPECS_GLOB, { cwd: root });
      state.watcher = watcher;
      state.watchKind = 'file';
      state.subscriptions.push(
        watcher.onDidChange((p) => this.onWatchEvent(root, p, 'change')),
        watcher.onDidCreate((p) => this.onWatchEvent(root, p, 'create')),
        watcher.onDidDelete((p) => this.onWatchEvent(root, p, 'delete')),
      );
      this.logger.debug('[task-specs] watching the specs tree', {
        root,
        mechanism: 'file-watcher',
      });
    } catch (error: unknown) {
      // A host without a real watcher (or a failure) degrades to
      // reindex-on-RPC — the index is still correct, just not live.
      this.logger.warn('[task-specs] watcher unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * One coalesced batch from the watch host.
   *
   * `overflow` and `truncated` both mean the batch does not describe the tree:
   * events were lost, suppressed by a storm, or dropped over the per-batch cap.
   * Either one asks for ONE full rebuild, which is what `pendingUnknown` makes
   * `flush` do. The paths of a truncated batch are still applied — they are
   * real — and the full rebuild subsumes them.
   *
   * A rename arrives as a delete of the old path and a create of the new one.
   * Both map to their task folder through `extractFolder`, so a rename inside a
   * folder rebuilds it once and a rename OF a folder rebuilds both names: the
   * old one drops out of the index and the new one is read from disk.
   */
  private onWatchBatch(root: string, batch: WorkspaceChangeBatch): void {
    const state = this.states.get(root);
    if (!state) return;
    if (batch.overflow || batch.truncated) {
      this.queueFullRescan(
        root,
        state,
        `the watcher lost events (overflow=${batch.overflow}, truncated=${batch.truncated}, dropped=${batch.droppedCount})`,
      );
    }
    for (const change of batch.changes) {
      this.onWatchEvent(root, change.path, WATCH_EVENT_KINDS[change.kind]);
    }
  }

  private onWatchEvent(root: string, rawPath: string, eventKind: string): void {
    const folderName = this.extractFolder(root, rawPath);
    const state = this.states.get(root);
    if (!state) return;
    const now = Date.now();
    if (!folderName) {
      const norm = rawPath.replace(/\\/g, '/').toLowerCase();
      const specs = `${root.replace(/\\/g, '/').toLowerCase()}/.ptah/specs`;
      if (norm !== specs && !norm.startsWith(`${specs}/`)) return;
      const leaf = norm.slice(specs.length + 1).split('/')[0];
      if (
        leaf &&
        (leaf.startsWith('.') ||
          GENERATED_ROOT_FILES.some((name) => name.toLowerCase() === leaf))
      )
        return;
      state.pendingUnknown = true;
    } else {
      state.pending.add(folderName);
      if (state.running) state.eventsDuringRebuild.add(folderName);
    }
    if (state.firstEventAt === null) state.firstEventAt = now;
    const leaf = path.basename(rawPath);
    const kind =
      leaf === CARRIER_FILE
        ? 'carrier'
        : leaf.endsWith('.md')
          ? 'markdown'
          : 'other';
    const category = `${eventKind}:${kind}`;
    state.eventClasses.set(
      category,
      (state.eventClasses.get(category) ?? 0) + 1,
    );
    this.armFlush(root, state, this.nextDebounceDelay(state, now));
  }

  private nextDebounceDelay(state: WorkspaceState, now: number): number {
    return Math.min(
      DEBOUNCE_MS,
      Math.max(0, MAX_WAIT_MS - (now - (state.firstEventAt ?? now))),
    );
  }

  private armFlush(
    root: string,
    state: WorkspaceState,
    delayMs: number,
    isRetry = false,
  ): void {
    // A timer armed by a newer watcher event during the failed flush stays:
    // its flush reads `state.pending`, which holds the retried folders too.
    if (isRetry && state.timer) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      // Counted for `isIdle`: between clearing its timer and setting `running`,
      // a flush is awaiting I/O with nothing else to show it is busy, and the
      // cap must not release the root underneath it.
      state.flushing++;
      const active = this.flush(root).finally(() => {
        state.flushing--;
      });
      this.activeFlushes.add(active);
      void active.finally(() => this.activeFlushes.delete(active));
    }, delayMs);
  }

  /**
   * Map a raw watcher path to the affected task folder name, or null when the
   * event is outside `<root>/.ptah/specs/`, is the generated `registry.md`, or
   * targets `.archive/` / a dot-folder.
   */
  private extractFolder(root: string, rawPath: string): string | null {
    const norm = rawPath.replace(/\\/g, '/');
    const prefix = `${root.replace(/\\/g, '/')}/.ptah/specs/`;
    if (norm.toLowerCase().indexOf(prefix.toLowerCase()) !== 0) return null;
    const rest = norm.slice(prefix.length);
    if (rest.length === 0) return null;
    const folderName = rest.split('/')[0];
    if (!folderName) return null;
    // Our own generated files at the specs root (registry.md, README.md).
    if (GENERATED_ROOT_FILES.includes(folderName)) return null;
    if (folderName.startsWith('.')) return null; // .archive/ + dot-dirs
    return folderName;
  }

  private async flush(root: string): Promise<void> {
    const state = this.states.get(root);
    if (!state) return;
    state.timer = null;
    const folderNames = [...state.pending];
    const unknown = state.pendingUnknown;
    state.pendingUnknown = false;
    state.pending.clear();
    const writerFolders = new Set(state.writerFolders);
    state.writerFolders.clear();
    const waiters = state.writerWaiters.splice(0);
    state.firstEventAt = null;
    const eventClasses = Object.fromEntries(state.eventClasses);
    state.eventClasses.clear();
    if (folderNames.length > 0)
      this.logger.debug('[task-specs] watcher batch', {
        folders: folderNames.length,
        writers: writerFolders.size,
        activeRoots: this.states.size,
        eventClasses,
      });
    try {
      // degradation-audit: reported - this only waits for the earlier rebuild
      // to settle; its rejection reaches the caller that scheduled it
      // (scheduleRebuild returns that promise).
      if (state.running) await state.running.catch(() => undefined);
      const changed: string[] = [];
      for (const name of folderNames) {
        try {
          const current = await this.fingerprintFolder(root, name);
          if (
            writerFolders.has(name) ||
            !state.fingerprints.has(name) ||
            current !== state.fingerprints.get(name)
          )
            changed.push(name);
        } catch (error: unknown) {
          this.logger.debug(
            '[task-specs] watcher carrier comparison unavailable',
            {
              error: error instanceof Error ? error.message : String(error),
            },
          );
          changed.push(name);
        }
      }
      const reason = writerFolders.size > 0 ? 'write' : 'watcher';
      const result =
        unknown || folderNames.length > MAX_FOLDER_REBUILD
          ? await this.scheduleRebuild(root, [], reason, true, true)
          : changed.length > 0
            ? await this.scheduleRebuild(root, changed, reason)
            : null;
      if (result) this.assertIndexPersisted(result);
      // A tolerated offline rebuild (store not ready) persisted nothing: tell
      // the writers so a create reports `indexPending`.
      const persisted = result && !result.indexWritten ? false : undefined;
      for (const { resolve } of waiters) resolve(persisted);
      const suppressed = folderNames.length - changed.length;
      if (suppressed > 0)
        this.logger.info('[task-specs] watcher echoes suppressed', {
          suppressed,
        });
      for (const name of folderNames) state.flushRetries.delete(name);
      if (unknown) state.flushRetries.delete(UNKNOWN_FLUSH_RETRY);
    } catch (error: unknown) {
      for (const { reject } of waiters) reject(error);
      for (const name of writerFolders) state.writerFolders.add(name);
      if (unknown) state.pendingUnknown = true;
      let nextDelay = Number.POSITIVE_INFINITY;
      for (const name of folderNames) {
        const attempts = state.flushRetries.get(name) ?? 0;
        state.flushRetries.set(
          name,
          Math.min(attempts + 1, FLUSH_RETRY_MS.length),
        );
        state.pending.add(name);
        nextDelay = Math.min(
          nextDelay,
          FLUSH_RETRY_MS[Math.min(attempts, FLUSH_RETRY_MS.length - 1)],
        );
      }
      if (unknown) {
        const attempts = state.flushRetries.get(UNKNOWN_FLUSH_RETRY) ?? 0;
        state.flushRetries.set(
          UNKNOWN_FLUSH_RETRY,
          Math.min(attempts + 1, FLUSH_RETRY_MS.length),
        );
        nextDelay = Math.min(
          nextDelay,
          FLUSH_RETRY_MS[Math.min(attempts, FLUSH_RETRY_MS.length - 1)],
        );
      }
      const retry =
        (state.pending.size > 0 || unknown) && Number.isFinite(nextDelay);
      this.logger.debug('[task-specs] watcher flush failed', {
        error: error instanceof Error ? error.name : 'Unknown error',
        retryInMs: retry ? nextDelay : null,
      });
      if (retry && this.states.get(root) === state)
        this.armFlush(root, state, nextDelay, true);
    }
  }

  private assertIndexPersisted(result: RebuildResult): void {
    if (!result.indexWritten && this.store.isReady()) {
      throw new Error('task index write not persisted');
    }
  }

  private scheduleRebuild(
    root: string,
    folders: string[],
    reason: TaskIndexChangeEvent['reason'],
    emit = true,
    forceFull = false,
  ): Promise<RebuildResult> {
    const state = this.states.get(root);
    if (!state)
      return this.rebuildQueue.enqueue(
        root,
        (queuedFolders, queuedForceFull) =>
          this.rebuild(
            root,
            queuedFolders,
            reason,
            emit,
            0,
            1,
            queuedForceFull,
          ),
        folders,
        forceFull,
      );
    if (state.running) {
      for (const folder of folders) state.trailingFolders.add(folder);
      state.trailingForceFull ||= forceFull;
      state.trailingEmit ||= emit;
      if (
        reason === 'reindex' ||
        (reason === 'write' && state.trailingReason === 'watcher')
      ) {
        state.trailingReason = reason;
      }
      state.trailingCount++;
      if (!state.trailing) {
        const running = state.running;
        const queuedAt = this.now();
        // degradation-audit: reported - this only waits for the running
        // rebuild to settle; its rejection reaches the caller that scheduled
        // it (scheduleRebuild returned that promise).
        const trailing = running
          .catch(() => undefined)
          .then(() => {
            const nextFolders = [...state.trailingFolders];
            const nextReason = state.trailingReason;
            const nextForceFull = state.trailingForceFull;
            const nextEmit = state.trailingEmit;
            const count = state.trailingCount;
            state.trailingFolders.clear();
            state.trailingCount = 0;
            state.trailingReason = 'watcher';
            state.trailingForceFull = false;
            state.trailingEmit = false;
            const next = this.rebuildQueue.enqueue(
              root,
              (queuedFolders, queuedForceFull) =>
                this.rebuild(
                  root,
                  queuedFolders,
                  nextReason,
                  nextEmit,
                  this.now() - queuedAt,
                  count,
                  queuedForceFull,
                ),
              nextFolders,
              nextForceFull,
            );
            state.running = next;
            state.trailing = null;
            void next.then(
              () => {
                if (state.running === next && !state.trailing)
                  state.running = null;
              },
              () => {
                if (state.running === next && !state.trailing)
                  state.running = null;
              },
            );
            return next;
          });
        state.trailing = trailing;
        void trailing
          .finally(() => {
            if (state.trailing === trailing) state.trailing = null;
          })
          .catch((error: unknown) => {
            this.logger.warn('[task-specs] trailing rebuild failed', {
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }
      return state.trailing;
    }
    const run = this.rebuildQueue.enqueue(
      root,
      (queuedFolders, queuedForceFull) =>
        this.rebuild(root, queuedFolders, reason, emit, 0, 1, queuedForceFull),
      folders,
      forceFull,
    );
    state.running = run;
    void run.then(
      () => {
        if (state.running === run && !state.trailing) state.running = null;
      },
      () => {
        if (state.running === run && !state.trailing) state.running = null;
      },
    );
    return run;
  }

  /**
   * Full scans replace the workspace; changed-folder scans apply a transaction.
   * `emit` gates the push so the silent warm-up doesn't broadcast.
   *
   * The scan is unconditional; only the WRITE is skipped when the store reports
   * it cannot accept one yet. `indexWritten` in the result says which happened,
   * and it is what `ensureStarted` latches on.
   * Folder results equal a full scan when every change was observed by the watcher
   * or preceded by a written full scan.
   * Earlier-session meta can enable folder mode before this session's first full write; its excluded rows come from the persisted `excluded_json` (migration 0091).
   */
  private async rebuild(
    root: string,
    folderNames: string[],
    reason: TaskIndexChangeEvent['reason'],
    emit: boolean,
    waitedMs: number,
    coalesced: number,
    forceFull = false,
  ): Promise<RebuildResult> {
    const started = this.now();
    let enumerateMs = 0;
    let readMs = 0;
    let parseValidateMs = 0;
    let replaceMs = 0;
    let listenerMs = 0;
    let carriers = 0;
    let rows = 0;
    let failed = true;
    let fingerprintMs = 0;
    let scanMs = 0;
    let mode: 'full' | 'folders' = 'full';
    try {
      const state = this.states.get(root);
      if (state) {
        state.eventsDuringRebuild.clear();
        const fingerprintStarted = this.now();
        await this.captureFingerprints(root, state, folderNames);
        fingerprintMs = this.now() - fingerprintStarted;
      }
      const scanStarted = this.now();
      let folderScan: Awaited<
        ReturnType<TaskScannerService['scanFolders']>
      > | null = null;
      let stored: TaskSpecSummary[] = [];
      const canScanFolders =
        !forceFull &&
        reason !== 'reindex' &&
        folderNames.length > 0 &&
        folderNames.length <= MAX_FOLDER_REBUILD &&
        folderNames.every(isSingleTaskPathSegment) &&
        this.store.isReady();
      const metaRead = canScanFolders ? this.safeGetMeta(root) : null;
      // The SQLite store persists the excluded rows (migration 0091). Meta written
      // before 0091 has a count but no rows, so a folder update would overwrite the
      // count from an empty baseline. Use a full scan until the rows match it.
      const priorMeta =
        metaRead !== null && metaRead.excluded.length === metaRead.excludedCount
          ? metaRead
          : null;
      if (metaRead !== null && priorMeta === null) {
        this.logger.debug(
          '[task-specs] folder rebuild needs a full scan: excluded rows not loaded',
          {
            excludedCount: metaRead.excludedCount,
          },
        );
      }
      if (priorMeta !== null) {
        try {
          folderScan = await this.scanner.scanFolders(root, folderNames);
          stored = this.store.listByWorkspace(root);
          const oldByFolder = new Map(
            stored.map((task) => [task.folderName, task]),
          );
          const sameGraph = (a: TaskSpecSummary, b: TaskSpecSummary): boolean =>
            a.id === b.id &&
            a.parent === b.parent &&
            JSON.stringify([a.dependsOn, a.duplicates, a.relatesTo]) ===
              JSON.stringify([b.dependsOn, b.duplicates, b.relatesTo]);
          const changedPresence = new Set([
            ...folderScan.tasks
              .filter((task) => !oldByFolder.has(task.folderName))
              .map((task) => task.folderName),
            ...folderScan.deletedFolders,
          ]);
          const referenced = [...changedPresence].some((name) =>
            stored.some(
              (task) =>
                task.folderName !== name &&
                [
                  task.parent,
                  ...task.dependsOn,
                  ...task.duplicates,
                  ...task.relatesTo,
                ].some(
                  (ref) =>
                    ref !== undefined &&
                    (ref === name ||
                      ref === oldByFolder.get(name)?.id ||
                      ref ===
                        folderScan?.tasks.find(
                          (scanned) => scanned.folderName === name,
                        )?.id),
                ),
            ),
          );
          if (
            referenced ||
            folderScan.tasks.some((task) => {
              const old = oldByFolder.get(task.folderName);
              return old !== undefined && !sameGraph(task, old);
            })
          ) {
            folderScan = null;
          } else {
            const touched = new Set(folderNames);
            const graph = stored.filter(
              (task) => !touched.has(task.folderName),
            );
            this.scanner.mergeCrossFileIssues(folderScan.tasks, [
              ...graph,
              ...folderScan.tasks,
            ]);
            mode = 'folders';
          }
        } catch (error: unknown) {
          folderScan = null;
          stored = [];
          this.logger.warn(
            '[task-specs] folder rebuild failed; retrying full scan',
            {
              error: error instanceof Error ? error.message : String(error),
            },
          );
        }
      }
      const scan = folderScan ?? (await this.scanner.scan(root));
      scanMs = this.now() - scanStarted;
      enumerateMs = scan.timing?.enumerateMs ?? 0;
      readMs = scan.timing?.readMs ?? 0;
      parseValidateMs = scan.timing?.parseValidateMs ?? 0;
      carriers = scan.timing?.carriers ?? 0;
      // Keep unsafe names visible in the board's excluded list instead of
      // silently dropping them from the scanner's directory candidates.
      const excluded = [...scan.excluded];
      const readableTasks = scan.tasks.filter((task) => {
        if (isSingleTaskPathSegment(task.folderName)) return true;
        excluded.push({ folderName: task.folderName, reason: 'unreadable' });
        return false;
      });
      const summaries: TaskSpecSummary[] = readableTasks.map(
        ({ body: _body, ...summary }) => summary,
      );
      rows = summaries.length;
      let indexWritten = true;
      if (!this.store.isReady()) {
        // The one PREDICTABLE offline case, and the whole reason `isReady()`
        // exists (TASK_2026_306 task 4.4). Both Electron and the CLI register the
        // store in the same DI pass as the activation warm-up but call
        // `openAndMigrate` hundreds of log lines later, so this first warm-up runs
        // against a connection that is certain to reject the write. Attempting it
        // anyway produced `Persistence is offline` as a WARN on every clean boot —
        // an expected outcome in the channel reserved for unexpected ones, which
        // is how a reader learns to ignore the channel.
        //
        // ONLY the write is skipped. The scan above already ran, so
        // `state.specsDirExists` below is set from it and `ensureSpecsReadme` still
        // writes the contract doc — which is why this guard costs nothing on a host
        // where `openAndMigrate` genuinely never succeeds. `indexWritten: false`
        // still un-latches `ensureStarted`, so the `onDidOpen` re-warm in
        // `di/start-index.ts` performs the real rebuild moments later.
        indexWritten = false;
        this.logger.debug(
          '[task-specs] index rebuild write skipped — store not ready yet',
        );
      } else {
        try {
          const replaceStarted = this.now();
          try {
            if (folderScan)
              this.store.applyFolderChanges(
                root,
                summaries,
                folderScan.deletedFolders,
                excluded,
              );
            else this.store.replaceWorkspace(root, summaries, excluded);
          } finally {
            replaceMs = this.now() - replaceStarted;
          }
        } catch (error: unknown) {
          if (folderScan) {
            this.logger.warn(
              '[task-specs] folder index write failed; retrying full scan',
              {
                error: error instanceof Error ? error.message : String(error),
              },
            );
            return this.rebuild(
              root,
              folderNames,
              reason,
              emit,
              waitedMs,
              coalesced,
              true,
            );
          }
          indexWritten = false;
          // WARN, not ERROR: this is recoverable, not a defect. `ensureStarted`
          // treats it as "not started" and a later call performs a real rebuild.
          //
          // Reaching here means a store that reported itself READY failed anyway —
          // a closed connection, a full disk, a corrupt page. That is unpredicted
          // and belongs in this channel. The guard above removed the one predicted
          // failure from it; it did not remove the channel.
          this.logger.warn('[task-specs] index rebuild write failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (state && 'specsDirExists' in scan)
        state.specsDirExists = scan.specsDirExists;
      if (state) {
        if (!indexWritten) state.fingerprints.clear();
        for (const name of state.eventsDuringRebuild)
          state.fingerprints.delete(name);
        state.eventsDuringRebuild.clear();
      }
      if (emit) {
        const listenerStarted = this.now();
        try {
          this.fireChange({ workspaceRoot: root, folderNames, reason });
        } finally {
          listenerMs = this.now() - listenerStarted;
        }
      }
      failed = !indexWritten && this.store.isReady();
      return {
        indexedCount: folderScan
          ? stored.filter((task) => !folderNames.includes(task.folderName))
              .length + summaries.length
          : summaries.length,
        excludedCount: folderScan
          ? (priorMeta?.excluded ?? []).filter(
              (row) => !folderNames.includes(row.folderName),
            ).length + excluded.length
          : excluded.length,
        indexWritten,
      };
    } finally {
      if (failed) this.states.get(root)?.fingerprints.clear();
      const trigger =
        reason === 'write'
          ? 'writer'
          : reason === 'reindex' && !emit
            ? 'activation'
            : reason;
      const rootRebuilds = (this.rootRebuildCounts.get(root) ?? 0) + 1;
      const triggerRebuilds = (this.triggerRebuildCounts.get(trigger) ?? 0) + 1;
      this.rootRebuildCounts.set(root, rootRebuilds);
      this.triggerRebuildCounts.set(trigger, triggerRebuilds);
      logRebuildTiming(this.logger, {
        trigger,
        rootId: createHash('sha256').update(root).digest('hex').slice(0, 8),
        activeRoots: this.states.size,
        fingerprintMs,
        scanMs,
        rootRebuilds,
        triggerRebuilds,
        enumerateMs,
        readMs,
        parseValidateMs,
        sqliteReplaceMs: replaceMs,
        listenerMs,
        waitedMs,
        totalMs: this.now() - started + waitedMs,
        carriers,
        rows,
        coalesced,
        failed,
        mode,
      });
    }
  }

  private async fingerprintFolder(
    root: string,
    name: string,
  ): Promise<string | null> {
    const folder = path.join(root, '.ptah', 'specs', name);
    if (!(await this.fs.exists(folder))) return null;
    const entries = await this.fs.readDirectory(folder);
    if (entries.length > 128)
      throw new Error('Task folder fingerprint limit exceeded');
    const hash = createHash('sha256');
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      hash.update(entry.name);
      hash.update(String(entry.type));
      if (entry.type !== FileType.File) continue;
      const file = path.join(folder, entry.name);
      const stat = await this.fs.lstat(file);
      hash.update(String(stat.size));
      const read = await this.fs.readFileBoundedNoFollow(file, 1024 * 1024);
      if (read.truncated)
        throw new Error('Task file fingerprint limit exceeded');
      hash.update(read.bytes);
    }
    return hash.digest('hex');
  }

  private async captureFingerprints(
    root: string,
    state: WorkspaceState,
    touched: string[],
  ): Promise<void> {
    try {
      const full = touched.length === 0;
      const entries = full
        ? await this.fs.readDirectory(path.join(root, '.ptah', 'specs'))
        : [];
      const names = entries
        .filter(
          (entry) =>
            entry.type === FileType.Directory &&
            isSingleTaskPathSegment(entry.name),
        )
        .slice(0, 512)
        .map((entry) => entry.name);
      const next = full
        ? new Map<string, string | null>()
        : new Map(state.fingerprints);
      if (full) {
        const fingerprints: Array<string | null | undefined> = new Array(
          names.length,
        );
        const pending = names.entries();
        const worker = async (): Promise<void> => {
          for (const [index, name] of pending) {
            try {
              fingerprints[index] = await this.fingerprintFolder(root, name);
            } catch (error: unknown) {
              // degradation-audit: reported - logged at debug; an uncached folder will be checked on its next event.
              this.logger.debug('[task-specs] folder fingerprint unavailable', {
                error: error instanceof Error ? error.name : 'UnknownError',
              });
            }
          }
        };
        await Promise.all(
          Array.from(
            { length: Math.min(FULL_FINGERPRINT_WORKERS, names.length) },
            worker,
          ),
        );
        // Keep insertion order independent of I/O completion so eviction follows enumeration order.
        for (const [index, name] of names.entries()) {
          const fingerprint = fingerprints[index];
          if (fingerprint !== undefined) next.set(name, fingerprint);
        }
      }
      for (const name of touched) {
        try {
          next.set(name, await this.fingerprintFolder(root, name));
        } catch (error: unknown) {
          // degradation-audit: reported - logged at debug; discard the stale baseline so the next event is checked.
          next.delete(name);
          this.logger.debug(
            '[task-specs] touched folder fingerprint unavailable',
            {
              error: error instanceof Error ? error.name : 'UnknownError',
            },
          );
        }
      }
      while (next.size > 512) {
        const oldest = next.keys().next();
        if (oldest.done) break;
        next.delete(oldest.value);
      }
      state.fingerprints = next;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at debug; clear baselines so subsequent events are checked.
      this.logger.debug('[task-specs] fingerprint capture unavailable', {
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      state.fingerprints.clear();
    }
  }

  private safeGetMeta(root: string): ReturnType<ITaskIndexStore['getMeta']> {
    try {
      return this.store.getMeta(root);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; null reads as "no
      // index metadata", the same as an index that was never written.
      this.logger.warn('[task-specs] index getMeta failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
