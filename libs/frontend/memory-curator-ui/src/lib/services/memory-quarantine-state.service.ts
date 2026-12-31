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
} as const;

export function quarantineRestoredMessage(
  restored: number,
  requested: number,
  failed = 0,
): string {
  const noun = (n: number): string => (n === 1 ? 'memory' : 'memories');
  if (failed > 0) {
    return `Restored ${restored} of ${requested} ${noun(requested)}. ${failed} could not be restored. Try again, or open their workspace.`;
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
  private loadSeq = 0;
  /** Rows the host sent so far (before de-duplication): the offset of the next page. */
  private fetched = 0;
  private readonly _exhausted = signal(false);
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
   * the read failed.
   *
   * By default the old rows, ticks and messages go at once, so rows of another
   * scope never stay on screen under the new request. After a restore the list
   * is re-read in place (`keepContext`): it asks for as many rows as are loaded
   * (at most one page of 500), the messages and the rows stay if the read fails,
   * and ticks stay for the rows that are still listed.
   */
  public async load(options?: { keepContext?: boolean }): Promise<boolean> {
    const keep = options?.keepContext === true;
    const loaded = this._items().length;
    const request = this.buildRequest(
      0,
      keep
        ? Math.min(Math.max(loaded, QUARANTINE_PAGE_SIZE), MAX_PAGE)
        : undefined,
    );
    const seq = ++this.loadSeq;
    const previousStatus = this._status();
    this._loadingMore.set(false);
    if (!keep) {
      this.contextEpoch++;
      this.fetched = 0;
      this._exhausted.set(false);
      this._items.set([]);
      this._total.set(0);
      this._selected.set(new Set());
      this._notice.set(null);
      this._error.set(null);
    }
    if (request === null) {
      this._items.set([]);
      this._total.set(0);
      this._selected.set(new Set());
      this._status.set('error');
      this._error.set(QUARANTINE_MESSAGES.noWorkspace);
      return false;
    }
    this._status.set('loading');
    try {
      const page = await this.rpc.listQuarantined(request);
      if (seq !== this.loadSeq) return true;
      this._items.set(page.items);
      this._total.set(page.total);
      this.fetched = page.items.length;
      this._exhausted.set(page.items.length < request.limit);
      const listed = new Set(page.items.map((item) => item.id));
      this._selected.update(
        (current) => new Set([...current].filter((id) => listed.has(id))),
      );
      this._status.set('ready');
      return true;
    } catch (err: unknown) {
      // degradation-audit: reported - the caller shows the failure; a stale
      // response's error is dropped.
      if (seq !== this.loadSeq) return false;
      console.warn('[memory-quarantine] list failed', err);
      if (keep) {
        // Keep what is on screen; the caller reports the failed read.
        this._status.set(previousStatus);
        return false;
      }
      this._items.set([]);
      this._total.set(0);
      this._selected.set(new Set());
      this._status.set('error');
      this._error.set(QUARANTINE_MESSAGES.loadFailed);
      return false;
    }
  }

  /** Append the next page. */
  public async loadMore(): Promise<void> {
    if (this._status() !== 'ready' || this._loadingMore() || !this.hasMore()) {
      return;
    }
    const request = this.buildRequest(this.fetched);
    if (request === null) return;
    const seq = this.loadSeq;
    this._loadingMore.set(true);
    try {
      const page = await this.rpc.listQuarantined(request);
      if (seq !== this.loadSeq) return;
      const known = new Set(this._items().map((item) => item.id));
      const fresh = page.items.filter((item) => !known.has(item.id));
      this._items.update((items) => [...items, ...fresh]);
      this._total.set(page.total);
      this.fetched += page.items.length;
      // A short page, or a page with nothing new (rows shifted by a new
      // quarantine), ends the paging: it must not repeat the same request.
      this._exhausted.set(
        page.items.length < request.limit || fresh.length === 0,
      );
      this._error.set(null);
    } catch (err: unknown) {
      // degradation-audit: reported - shown to the user through _error.
      if (seq !== this.loadSeq) return;
      console.warn('[memory-quarantine] list more failed', err);
      this._error.set(QUARANTINE_MESSAGES.loadFailed);
    } finally {
      if (seq === this.loadSeq) this._loadingMore.set(false);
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

  public clearNotice(): void {
    this._notice.set(null);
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
    // One failed call (for example a workspace that is not open) must not stop
    // the other groups, so each chunk is sent on its own.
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
    try {
      // The list is re-read, not patched: rows may have changed meanwhile.
      const read = await this.load({ keepContext: true });
      // Stay silent when the scope changed meanwhile. The restore outcome is
      // always shown, also when the re-read failed; that failure is shown next to it.
      if (epoch === this.contextEpoch) {
        if (failed > 0 && restored === 0) {
          this._error.set(QUARANTINE_MESSAGES.restoreFailed);
        } else {
          this._notice.set(
            quarantineRestoredMessage(restored, rows.length, failed),
          );
          if (!read) this._error.set(QUARANTINE_MESSAGES.loadFailed);
        }
      }
      if (restored > 0) {
        await this.memory.refresh();
        await this.memory.loadStats();
      }
    } finally {
      this._restoring.set(false);
    }
    return restored > 0;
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
