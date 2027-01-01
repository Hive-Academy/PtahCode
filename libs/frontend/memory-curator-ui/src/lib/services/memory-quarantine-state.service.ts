import { Injectable, computed, inject, signal } from '@angular/core';
import { AppStateManager } from '@ptah-extension/core';
import type { QuarantinedMemoryWire } from '@ptah-extension/shared';
import { MemoryRpcService } from './memory-rpc.service';
import { MemoryStateService } from './memory-state.service';

/** Rows per page of the quarantine list. */
export const QUARANTINE_PAGE_SIZE = 50;

/** The restore call takes at most this many ids; the list call returns at most this many rows. */
const RESTORE_CHUNK = 500;
const MAX_PAGE = 500;

export type QuarantineLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * One fixed sentence per outcome. Rendered text never carries backend or
 * transport text; that detail goes to the console log only.
 */
export const QUARANTINE_MESSAGES = {
  noWorkspace:
    'Open a workspace to review its quarantined memories, or switch to "All workspaces".',
  loadFailed: 'Could not load the quarantined memories. Try again.',
  restoreFailed:
    'Could not restore the memories. Try again, or open the workspace they belong to.',
  restoreAndLoadFailed:
    'Could not restore the memories, and the list could not be read again. Try again, or open the workspace they belong to.',
} as const;

export function quarantineRestoredMessage(
  restored: number,
  requested: number,
  failed = 0,
): string {
  const noun = (n: number): string => (n === 1 ? 'memory' : 'memories');
  if (failed > 0) {
    // Rows that were neither restored nor failed changed since the list was read.
    const unchanged = Math.max(0, requested - restored - failed);
    const rest =
      unchanged > 0
        ? `${failed} could not be restored and ${unchanged} changed since the list was loaded.`
        : `${failed} could not be restored.`;
    return `Restored ${restored} of ${requested} ${noun(requested)}. ${rest} Try again, or open their workspace.`;
  }
  if (restored === 0) {
    return 'Nothing was restored. The rows may have changed since the list was loaded.';
  }
  if (restored < requested) {
    return `Restored ${restored} of ${requested} ${noun(requested)}. The rest changed since the list was loaded.`;
  }
  return `Restored ${restored} ${noun(restored)}.`;
}

/**
 * State of the quarantine review list on the Memory Health tab.
 *
 * The list follows the scope switch of {@link MemoryStateService}. In the
 * "All workspaces" scope each row carries its own workspace, and a restore is
 * sent once per workspace, because the restore call takes exactly one scope.
 * Every load and restore carries a sequence number so a late answer of an old
 * workspace or scope never replaces the current list.
 */
@Injectable({ providedIn: 'root' })
export class MemoryQuarantineStateService {
  private readonly rpc = inject(MemoryRpcService);
  private readonly memory = inject(MemoryStateService);
  private readonly appState = inject(AppStateManager);

  private readonly _items = signal<readonly QuarantinedMemoryWire[]>([]);
  private readonly _total = signal(0);
  private readonly _status = signal<QuarantineLoadStatus>('idle');
  private readonly _loadingMore = signal(false);
  private readonly _error = signal<string | null>(null);
  private readonly _selected = signal<ReadonlySet<string>>(new Set());
  private readonly _restoring = signal(false);
  private readonly _notice = signal<string | null>(null);
  private readonly _exhausted = signal(false);
  private readonly _rereading = signal(false);
  /** A read of the new context is pending while a change ended: re-read once after it. */
  private rereadAfterLoad = false;
  /** True while a restore reads the list again, after its calls have answered. */
  private restoreReading = false;
  /**
   * Bumped by every read that owns the list (a new context, or an in-place
   * re-read). An answer that carries an older number is dropped.
   */
  private listSeq = 0;
  /**
   * The number of the last owning read that has ended. The list is settled
   * when it equals `listSeq`: no read that owns the list is still running.
   */
  private settledSeq = 0;
  /** True when the read that ended last as the owner of the list failed. */
  private settledFailed = false;
  /** Callers that wait for the list to settle (a restore whose own read was replaced). */
  private settledWaiters: Array<() => void> = [];
  /** Rows the host sent so far (before de-duplication): the offset of the next page. */
  private fetched = 0;
  /** Bumped when the request context changes; a restore of an old context stays silent. */
  private contextEpoch = 0;

  public readonly items = this._items.asReadonly();
  public readonly total = this._total.asReadonly();
  public readonly status = this._status.asReadonly();
  public readonly loadingMore = this._loadingMore.asReadonly();
  public readonly error = this._error.asReadonly();
  public readonly selected = this._selected.asReadonly();
  public readonly restoring = this._restoring.asReadonly();
  public readonly notice = this._notice.asReadonly();
  /** True while an in-place re-read runs; Load more and Reload wait for it. */
  public readonly rereading = this._rereading.asReadonly();

  public readonly selectedCount = computed(() => this._selected().size);
  public readonly hasMore = computed(
    () => !this._exhausted() && this._items().length < this._total(),
  );
  public readonly allSelected = computed(
    () =>
      this._items().length > 0 &&
      this._items().every((item) => this._selected().has(item.id)),
  );

  /**
   * Load the first page for the current scope and workspace. Resolves false when
   * the read failed. The old rows, ticks and messages go at once, so rows of
   * another scope never stay on screen under the new request.
   */
  public async load(): Promise<boolean> {
    return (await this.runLoad()) !== 'failed';
  }

  /** 'stale': a newer read replaced this one, and its result counts. */
  private async runLoad(): Promise<'ok' | 'failed' | 'stale'> {
    const request = this.buildRequest(0);
    const seq = ++this.listSeq;
    this.contextEpoch++;
    this.fetched = 0;
    this._exhausted.set(false);
    this._loadingMore.set(false);
    this._rereading.set(false);
    this._items.set([]);
    this._total.set(0);
    this._selected.set(new Set());
    this._notice.set(null);
    this._error.set(null);
    if (request === null) {
      this._status.set('error');
      this._error.set(QUARANTINE_MESSAGES.noWorkspace);
      this.markSettled(seq, true);
      return 'failed';
    }
    this._status.set('loading');
    let failed = false;
    try {
      const page = await this.rpc.listQuarantined(request);
      if (seq !== this.listSeq) return 'stale';
      this._items.set(page.items);
      this._total.set(page.total);
      this.fetched = page.items.length;
      this._exhausted.set(page.items.length < request.limit);
      this._status.set('ready');
      if (this.rereadAfterLoad) {
        // A restore or a purge ended while this read was pending: its answer
        // may predate the change. One re-read settles it; it shows a failure.
        this.rereadAfterLoad = false;
        void this.rereadInBackground();
      }
      return 'ok';
    } catch (err: unknown) {
      // degradation-audit: reported - shown to the user through _error; a
      // stale response's error is dropped.
      if (seq !== this.listSeq) return 'stale';
      console.warn('[memory-quarantine] list failed', err);
      this._status.set('error');
      this._error.set(QUARANTINE_MESSAGES.loadFailed);
      failed = true;
      return 'failed';
    } finally {
      this.markSettled(seq, failed);
    }
  }

  /**
   * Re-read the rows that are loaded, in place: rows, ticks and messages stay
   * on screen while the read runs and when it fails. The range is read from
   * offset zero in requests of at most 500 rows, so the offsets are fresh
   * whatever changed since the last page. 'stale' means that another read owns
   * the list and reports for itself: a newer read replaced this one, a load is
   * pending (this re-read then runs once after it), or the list was not ready
   * and a fresh load ran, which shows its own failure.
   */
  public async refreshInPlace(minRows = 0): Promise<'ok' | 'failed' | 'stale'> {
    if (this._status() === 'loading') {
      this.rereadAfterLoad = true;
      return 'stale';
    }
    if (this._status() !== 'ready') {
      return (await this.runLoad()) === 'ok' ? 'ok' : 'stale';
    }
    const seq = ++this.listSeq;
    this._loadingMore.set(false);
    this._rereading.set(true);
    const target = Math.max(
      this._items().length,
      QUARANTINE_PAGE_SIZE,
      minRows,
    );
    let failed = false;
    try {
      const read = await this.readRange(target, seq);
      if (read === null) return 'stale';
      this._items.set(read.items);
      this._total.set(read.total);
      this.fetched = read.fetched;
      this._exhausted.set(read.exhausted);
      // Ticks are reconciled once, against the combined result.
      const listed = new Set(read.items.map((item) => item.id));
      this._selected.update(
        (current) => new Set([...current].filter((id) => listed.has(id))),
      );
      // A read that works clears the load failure of an earlier read, but not
      // the result of a restore.
      this.clearLoadError();
      return 'ok';
    } catch (err: unknown) {
      // degradation-audit: reported - the caller shows the failure; a stale
      // response's error is dropped.
      if (seq !== this.listSeq) return 'stale';
      console.warn('[memory-quarantine] re-read failed', err);
      failed = true;
      return 'failed';
    } finally {
      if (seq === this.listSeq) this._rereading.set(false);
      this.markSettled(seq, failed);
    }
  }

  /**
   * An owning read ended. Only the newest one settles the list: an older read
   * was replaced and is not awaited, so a replaced read that never answers
   * cannot hold a waiter.
   */
  private markSettled(seq: number, failed: boolean): void {
    if (seq !== this.listSeq) return;
    this.settledSeq = seq;
    this.settledFailed = failed;
    const waiters = this.settledWaiters;
    this.settledWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Resolves when no read that owns the list is running (a load, or an in-place re-read). */
  private whenListSettled(): Promise<void> {
    if (this.settledSeq === this.listSeq) return Promise.resolve();
    return new Promise<void>((resolve) => this.settledWaiters.push(resolve));
  }

  /**
   * A re-read that nobody waits for (after an old restore, or after a pending
   * load). It shows a load failure so that the list is not left silently stale.
   * 'failed' only comes from a read that no newer read replaced, so the context
   * is still the one it started in: a stale read stays silent. It never
   * overwrites a message that is already shown.
   */
  private async rereadInBackground(): Promise<void> {
    const outcome = await this.refreshInPlace();
    if (outcome === 'failed' && this._error() === null) {
      this._error.set(QUARANTINE_MESSAGES.loadFailed);
    }
  }

  /**
   * Re-read after a change from outside the list (for example a purge), and
   * show a failed read. A running restore re-reads when its calls end (in place for
   * the same context, in the background after the newer load for a changed one), and a
   * pending load is followed by one re-read. While the restore already reads the
   * list, this read goes ahead and takes the list over from it.
   */
  public async reread(): Promise<void> {
    // A restore whose calls are still running re-reads when they end and covers
    // this change. Once it reads the list, its pages may have passed the rows
    // that were just deleted, so this read goes ahead and takes over the list.
    if (this._restoring() && !this.restoreReading) return;
    const outcome = await this.refreshInPlace();
    if (outcome === 'failed') this.showLoadFailure();
  }

  /**
   * Show that a read of the list failed. A restore result that is already on
   * screen keeps its text and gains the read failure, whichever of the two
   * is written first.
   */
  private showLoadFailure(): void {
    const current = this._error();
    if (current === QUARANTINE_MESSAGES.restoreFailed) {
      this._error.set(QUARANTINE_MESSAGES.restoreAndLoadFailed);
    } else if (current !== QUARANTINE_MESSAGES.restoreAndLoadFailed) {
      this._error.set(QUARANTINE_MESSAGES.loadFailed);
    }
  }

  /** Append the next page. */
  public async loadMore(): Promise<void> {
    if (
      this._status() !== 'ready' ||
      this._loadingMore() ||
      this._rereading() ||
      !this.hasMore()
    ) {
      return;
    }
    const request = this.buildRequest(this.fetched);
    if (request === null) return;
    const seq = this.listSeq;
    this._loadingMore.set(true);
    try {
      const page = await this.rpc.listQuarantined(request);
      if (seq !== this.listSeq) return;
      const known = new Set(this._items().map((item) => item.id));
      const fresh = page.items.filter((item) => !known.has(item.id));
      if (
        page.total !== this._total() ||
        fresh.length < page.items.length ||
        fresh.length === 0
      ) {
        // The total changed, or the page repeats rows or brings none: the
        // offsets no longer line up with the list. Read the loaded range again
        // from the start.
        const outcome = await this.refreshInPlace(
          this._items().length + QUARANTINE_PAGE_SIZE,
        );
        if (outcome === 'failed') this.showLoadFailure();
        return;
      }
      this._items.update((items) => [...items, ...fresh]);
      this._total.set(page.total);
      this.fetched += page.items.length;
      this._exhausted.set(page.items.length < request.limit);
      this.clearLoadError(false);
    } catch (err: unknown) {
      // degradation-audit: reported - shown to the user through _error.
      if (seq !== this.listSeq) return;
      console.warn('[memory-quarantine] list more failed', err);
      this.showLoadFailure();
    } finally {
      if (seq === this.listSeq) this._loadingMore.set(false);
    }
  }

  public toggle(id: string): void {
    this._selected.update((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  public toggleAll(): void {
    if (this.allSelected()) {
      this._selected.set(new Set());
      return;
    }
    this._selected.set(new Set(this._items().map((item) => item.id)));
  }

  /** Restore the ticked rows. */
  public async restoreSelected(): Promise<boolean> {
    return this.restore(
      this._items().filter((item) => this._selected().has(item.id)),
    );
  }

  /** Restore one row. */
  public async restoreOne(id: string): Promise<boolean> {
    return this.restore(this._items().filter((item) => item.id === id));
  }

  /**
   * Read rows 0..target in requests of at most 500. Resolves null when a newer
   * read took over the list between two requests.
   */
  private async readRange(
    target: number,
    seq: number,
  ): Promise<{
    items: QuarantinedMemoryWire[];
    total: number;
    fetched: number;
    exhausted: boolean;
  } | null> {
    const items: QuarantinedMemoryWire[] = [];
    const seen = new Set<string>();
    let total = 0;
    let fetched = 0;
    let exhausted = false;
    while (fetched < target) {
      const request = this.buildRequest(
        fetched,
        Math.min(MAX_PAGE, target - fetched),
      );
      if (request === null) throw new Error('no workspace');
      const page = await this.rpc.listQuarantined(request);
      if (seq !== this.listSeq) return null;
      total = page.total;
      fetched += page.items.length;
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
      if (page.items.length < request.limit) {
        exhausted = true;
        break;
      }
    }
    return { items, total, fetched, exhausted };
  }

  /** Resolves true when at least one row came back. */
  private async restore(
    rows: readonly QuarantinedMemoryWire[],
  ): Promise<boolean> {
    if (rows.length === 0 || this._restoring()) return false;
    const epoch = this.contextEpoch;
    this._restoring.set(true);
    this._notice.set(null);
    this._error.set(null);
    let restored = 0;
    let failed = 0;
    try {
      // One failed call (for example a workspace that is not open) must not
      // stop the other groups, so each chunk is sent on its own.
      for (const group of groupByWorkspace(rows)) {
        for (let i = 0; i < group.ids.length; i += RESTORE_CHUNK) {
          const ids = group.ids.slice(i, i + RESTORE_CHUNK);
          try {
            const result = await this.rpc.restoreQuarantined({
              workspaceRoot: group.workspaceRoot,
              ids,
            });
            restored += result.restored;
          } catch (err: unknown) {
            // degradation-audit: reported - counted and shown to the user below.
            console.warn('[memory-quarantine] restore failed', err);
            failed += ids.length;
          }
        }
      }
      // When the scope or workspace changed meanwhile, the newer read owns the
      // list: do not re-read for the old context and stay silent about it.
      if (epoch !== this.contextEpoch) {
        // The newer read owns the list and shows no message about this restore.
        // A purge may have ended while this restore ran (reread() leaves it to
        // the restore), and the newer read's answer may predate the restore or
        // the purge, so the list is read once more whatever the count was
        // (after that read, when it is still pending).
        void this.rereadInBackground();
      } else {
        // Reset in the outer finally, together with _restoring: a reset right
        // after the read would leave a gap of a few microtasks in which a
        // purge's reread() is skipped although no read follows.
        this.restoreReading = true;
        await this.refreshInPlace();
        // A newer read (a purge's, or a load) may have replaced this one: the
        // restore ends after the read that owns the list, so that the panel
        // recovers focus from the list that stays. A load of another context
        // also settles the list, and then the epoch check below keeps the
        // restore silent.
        await this.whenListSettled();
        if (epoch === this.contextEpoch) {
          const unchanged = rows.length - restored - failed;
          // The read that owns the list failed (the restore's own, or the one
          // that replaced it): the list on screen may be out of date.
          const listFailed = this.settledFailed;
          if (failed > 0 && restored === 0 && unchanged === 0) {
            this._error.set(
              listFailed
                ? QUARANTINE_MESSAGES.restoreAndLoadFailed
                : QUARANTINE_MESSAGES.restoreFailed,
            );
          } else {
            this._notice.set(
              quarantineRestoredMessage(restored, rows.length, failed),
            );
            if (listFailed) this.showLoadFailure();
          }
        }
      }
    } finally {
      this.restoreReading = false;
      this._restoring.set(false);
    }
    if (restored > 0 || failed > 0) {
      // A call that failed in the renderer may still have committed in the
      // host, so the other tabs are refreshed then too. They do not hold the
      // controls of this list.
      void Promise.allSettled([this.memory.refresh(), this.memory.loadStats()]);
    }
    return restored > 0;
  }

  /**
   * A read that works clears the load failure. A restore failure stays, and
   * the combined text goes back to the restore failure alone, but only after
   * a full re-read: an appended page does not make a stale list fresh.
   */
  private clearLoadError(fullRead = true): void {
    const current = this._error();
    if (current === QUARANTINE_MESSAGES.loadFailed) {
      this._error.set(null);
    } else if (
      fullRead &&
      current === QUARANTINE_MESSAGES.restoreAndLoadFailed
    ) {
      this._error.set(QUARANTINE_MESSAGES.restoreFailed);
    }
  }

  private buildRequest(
    offset: number,
    limit = QUARANTINE_PAGE_SIZE,
  ): {
    scope: 'all' | 'workspace';
    workspaceRoot?: string;
    limit: number;
    offset: number;
  } | null {
    if (this.memory.scopeFilter() === 'all') {
      return { scope: 'all', limit, offset };
    }
    const root = this.appState.workspaceInfo()?.path ?? null;
    if (root === null) return null;
    return {
      scope: 'workspace',
      workspaceRoot: root,
      limit,
      offset,
    };
  }
}

function groupByWorkspace(
  rows: readonly QuarantinedMemoryWire[],
): { workspaceRoot: string | null; ids: string[] }[] {
  const groups = new Map<string | null, string[]>();
  for (const row of rows) {
    const ids = groups.get(row.workspaceRoot) ?? [];
    ids.push(row.id);
    groups.set(row.workspaceRoot, ids);
  }
  return [...groups].map(([workspaceRoot, ids]) => ({ workspaceRoot, ids }));
}
