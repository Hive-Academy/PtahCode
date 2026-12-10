import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { ClaudeRpcService, LoggingService } from '@ptah-extension/core';
import type { SessionOrganizationSummary } from '@ptah-extension/shared';
import { ChatStore } from '../chat.store';

/** Most session ids the cache keeps; the least recently asked is dropped. */
export const SESSION_ORGANIZATION_CACHE_MAX = 64;

const LOG_CONTEXT = 'SessionOrganizationCache';

const UNKNOWN: Signal<SessionOrganizationSummary | null> = signal(null).asReadonly();

/** A `session:getOrganization` read: failed, or answered (summary may be null). */
type FetchResult =
  | { readonly ok: true; readonly summary: SessionOrganizationSummary | null }
  | { readonly ok: false; readonly error: string };

/** Three-way outcome of an explicit session-scoped `refreshOrganization` call (R2-1). */
export type OrganizationRefreshResult =
  | {
      readonly kind: 'applied';
      readonly summary: SessionOrganizationSummary | null;
    }
  | { readonly kind: 'superseded' }
  | { readonly kind: 'failed'; readonly error: string };

/** Per-session fresh-read override, valid while this session's list row and push epoch match. */
interface CacheOverride {
  readonly summary: SessionOrganizationSummary | null;
  /** This session's loaded `session:list` organization object when stamped (identity compare). */
  readonly listRow: SessionOrganizationSummary | undefined;
  readonly pushEpoch: number;
}

/** One cached session id. */
interface CacheEntry {
  /** The `session:getOrganization` result; null until read or when unknown. */
  readonly fetched: WritableSignal<SessionOrganizationSummary | null>;
  /** Explicit `refreshOrganization` override that supersedes a stale `session:list` row. */
  readonly override: WritableSignal<CacheOverride | null>;
  /** Monotonic push epoch for this id; incremented on every `onOrganizationChanged` push. */
  readonly pushEpoch: WritableSignal<number>;
  /** What {@link SessionOrganizationCache.organizationFor} returns. */
  readonly view: Signal<SessionOrganizationSummary | null>;
  /**
   * `idle`: no read done, due again, or the last read failed; `loading`: in
   * flight; `read`: done.
   */
  state: 'idle' | 'loading' | 'read';
  /** A change push arrived while the read was in flight: read again. */
  stale: boolean;
  /** Monotonic sequence for `refreshOrganization` calls on this entry. */
  refreshSeq: number;
  /** Monotonic counter incremented whenever an ordinary or forced read applies to `fetched`. */
  appliedEpoch: number;
  /** The `pushEpoch` for which the last accepted result was applied, or -1 if none. */
  lastAppliedPushEpoch: number;
}

/**
 * The organization record of any session id, for webview views that show a
 * session without owning the session list (TASK_2026_854): the compact
 * session card, and the git view (see `contract-for-git-view.md`).
 *
 * - `null` means unknown: not loaded yet, organization unavailable, or the
 *   id is not a persisted SDK session id yet.
 * - The loaded `session:list` row wins unless a fresher `refreshOrganization`
 *   override matches the current list and push epochs. A session outside the
 *   loaded list is read once with `session:getOrganization`.
 * - `session:organizationChanged` (routed by `ChatMessageHandler`) re-reads
 *   the cached ids it names and invalidates any override; loaded rows refresh
 *   with the list reload.
 * - When the host does not serve organization (VS Code) no RPC call is made.
 * - At most {@link SESSION_ORGANIZATION_CACHE_MAX} ids are kept (LRU). No
 *   timer runs.
 */
@Injectable({ providedIn: 'root' })
export class SessionOrganizationCache {
  private readonly chatStore = inject(ChatStore);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly logger = inject(LoggingService);

  /** Insertion order is recency: the first key is the least recently asked. */
  private readonly entries = new Map<string, CacheEntry>();

  /** Organization of each loaded `session:list` row, keyed by session id. */
  private readonly loadedRows = computed(() => {
    const rows = new Map<string, SessionOrganizationSummary>();
    for (const session of this.chatStore.sessions()) {
      if (session.organization) rows.set(session.id, session.organization);
    }
    return rows;
  });

  constructor() {
    // Read the cached ids the loaded list does not carry once organization
    // becomes available, and when a row leaves the list (paging, filters).
    effect(() => {
      if (!this.chatStore.organizationAvailable()) return;
      this.loadedRows();
      untracked(() => {
        for (const id of [...this.entries.keys()]) this.readIfMissing(id);
      });
    });
  }

  /**
   * The organization of a session, or null while unknown. The same signal is
   * returned for an id while it stays cached.
   */
  organizationFor(sessionId: string): Signal<SessionOrganizationSummary | null> {
    if (!sessionId) return UNKNOWN;
    const { entry, created } = this.ensureEntry(sessionId);
    if (created) {
      // Callers may ask from a computed or a template, where a read must not
      // start synchronously; the read runs once that pass has finished.
      queueMicrotask(() => this.readIfMissing(sessionId));
    }
    return entry.view;
  }

  /**
   * Force fresh host task-link resolution for one session (inspector Re-check).
   *
   * Sends `session:getOrganization` with `refreshTaskLinks: true` and stores a
   * per-session override stamped with `(listRow, pushEpoch)` so a stale
   * `session:list` row is superseded immediately without being disturbed by
   * unrelated session list mutations, while any newer row for this session,
   * organization push, or newer refresh invalidates the override or supersedes
   * this in-flight call. A failed RPC preserves the last usable data.
   */
  async refreshOrganization(
    sessionId: string,
  ): Promise<OrganizationRefreshResult> {
    if (!sessionId || !this.chatStore.organizationAvailable()) {
      return { kind: 'failed', error: 'Session organization is unavailable' };
    }
    const { entry } = this.ensureEntry(sessionId);
    const startListRow = untracked(() => this.loadedRows().get(sessionId));
    const startPushEpoch = untracked(entry.pushEpoch);
    const reqSeq = ++entry.refreshSeq;

    const result = await this.fetch(sessionId, true);

    const currentListRow = untracked(() => this.loadedRows().get(sessionId));
    const currentPushEpoch = untracked(entry.pushEpoch);
    if (
      this.entries.get(sessionId) !== entry ||
      !this.chatStore.organizationAvailable() ||
      currentListRow !== startListRow ||
      currentPushEpoch !== startPushEpoch ||
      reqSeq !== entry.refreshSeq
    ) {
      return { kind: 'superseded' };
    }
    if (!result.ok) {
      return { kind: 'failed', error: result.error };
    }
    entry.override.set({
      summary: result.summary,
      listRow: startListRow,
      pushEpoch: startPushEpoch,
    });
    entry.fetched.set(result.summary);
    entry.appliedEpoch++;
    entry.lastAppliedPushEpoch = startPushEpoch;
    entry.stale = false;
    if (entry.state !== 'loading') entry.state = 'read';
    return { kind: 'applied', summary: result.summary };
  }

  /** A `session:organizationChanged` push for these ids. */
  onOrganizationChanged(sessionIds: readonly string[]): void {
    for (const id of sessionIds) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      entry.pushEpoch.update((n) => n + 1);
      entry.override.set(null);
      // A missing worktree stays excluded here: this push does not show that
      // the folder is back, and a release would start one more refused Git
      // read per push. The exclusion ends on expiry, on a successful read or
      // on the host's `created` worktree notice.
      if (entry.state === 'loading') {
        entry.stale = true;
      } else {
        // `read`, or `idle` after a failed read: read it (again).
        entry.state = 'idle';
        this.readIfMissing(id);
      }
    }
  }

  private ensureEntry(sessionId: string): {
    readonly entry: CacheEntry;
    readonly created: boolean;
  } {
    const existing = this.entries.get(sessionId);
    if (existing) {
      this.entries.delete(sessionId);
      this.entries.set(sessionId, existing);
      return { entry: existing, created: false };
    }
    const fetched = signal<SessionOrganizationSummary | null>(null);
    const override = signal<CacheOverride | null>(null);
    const pushEpoch = signal(0);
    const view = computed(() => {
      if (!this.chatStore.organizationAvailable()) return null;
      const listRow = this.loadedRows().get(sessionId);
      const ov = override();
      if (
        ov !== null &&
        ov.listRow === listRow &&
        ov.pushEpoch === pushEpoch()
      ) {
        return ov.summary;
      }
      return listRow ?? fetched();
    });
    const entry: CacheEntry = {
      fetched,
      override,
      pushEpoch,
      view,
      state: 'idle',
      stale: false,
      refreshSeq: 0,
      appliedEpoch: 0,
      lastAppliedPushEpoch: -1,
    };
    this.entries.set(sessionId, entry);
    while (this.entries.size > SESSION_ORGANIZATION_CACHE_MAX) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return { entry, created: true };
  }

  /** Read an idle cached id the loaded list does not carry. */
  private readIfMissing(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.state !== 'idle') return;
    if (!this.chatStore.organizationAvailable()) return;
    if (this.loadedRows().has(sessionId)) return;
    void this.read(sessionId, entry);
  }

  private async read(sessionId: string, entry: CacheEntry): Promise<void> {
    entry.state = 'loading';
    entry.stale = false;
    const startAppliedEpoch = entry.appliedEpoch;
    const startPushEpoch = untracked(entry.pushEpoch);
    const result = await this.fetch(sessionId);
    // Evicted while in flight: nothing shows this entry any more.
    if (this.entries.get(sessionId) !== entry) return;

    const currentPushEpoch = untracked(entry.pushEpoch);
    const newerResultApplied = entry.appliedEpoch !== startAppliedEpoch;

    if (entry.stale) {
      entry.state = 'idle';
      this.readIfMissing(sessionId);
      return;
    }

    if (newerResultApplied) {
      // A forced refresh applied a newer result while this ordinary read was in
      // flight. Suppress the older ordinary write; mark complete only if that
      // accepted result still matches the current push epoch.
      if (entry.lastAppliedPushEpoch === currentPushEpoch) {
        entry.state = 'read';
      } else {
        entry.state = 'idle';
        this.readIfMissing(sessionId);
      }
      return;
    }

    if (!result.ok || currentPushEpoch !== startPushEpoch) {
      // Keep the last good value; the id stays retryable (the next push, list
      // change or availability change reads it again).
      entry.state = 'idle';
      return;
    }

    entry.fetched.set(result.summary);
    entry.appliedEpoch++;
    entry.lastAppliedPushEpoch = currentPushEpoch;
    entry.state = 'read';
  }

  /**
   * One `session:getOrganization` read. `ok: false` is a failed read (RPC or
   * transport error); an answered read of an unknown or unavailable session
   * is `ok: true` with a null summary.
   */
  private async fetch(
    sessionId: string,
    refreshTaskLinks = false,
  ): Promise<FetchResult> {
    try {
      const params = refreshTaskLinks
        ? { sessionId, refreshTaskLinks: true }
        : { sessionId };
      const response = await this.rpc.call('session:getOrganization', params);
      if (!response.isSuccess()) {
        this.logger.warn(
          LOG_CONTEXT,
          'Failed to read session organization',
          response.error,
        );
        return {
          ok: false,
          error: response.error ?? 'Failed to read session organization',
        };
      }
      // `session-not-found`: not persisted yet; `organization-unavailable`:
      // the host has no store. Both are expected and read as unknown.
      return {
        ok: true,
        summary: response.data.ok ? response.data.organization : null,
      };
    } catch (error) {
      this.logger.warn(
        LOG_CONTEXT,
        'Failed to read session organization',
        error,
      );
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
