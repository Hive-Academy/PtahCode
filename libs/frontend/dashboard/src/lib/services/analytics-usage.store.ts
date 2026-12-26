/**
 * AnalyticsUsageStore
 *
 * Signal-based view state for the Usage view of the analytics card
 * (TASK_2026_707 PR 2). Owns the 7/30/90-day range selection and exactly one
 * `analytics:spendSummary` request in flight.
 *
 * Every load increments a generation and gets its own `AbortController`.
 * A range change, a refresh or
 * `cancelLoad()` aborts the previous request, and a response is written only
 * while its generation is still current — a slow 30-day answer can never
 * overwrite a fresh 7-day one. The host call goes through `ClaudeRpcService`
 * only; the summary itself is folded by the pure usage view model.
 */
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  type MessageHandler,
} from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type { UsageRangeDays, UsageSummary } from '@ptah-extension/shared';
import {
  computeKpiDeltas,
  slicePreviousPeriod,
  widerRangeFor,
  type KpiDeltas,
  type PreviousUsagePeriod,
} from './kpi-delta';

export const USAGE_RANGE_OPTIONS: ReadonlyArray<{
  readonly value: UsageRangeDays;
  readonly label: string;
}> = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
];

/** Default dashboard range (matches the T3 Code Usage page). */
export const DEFAULT_USAGE_RANGE: UsageRangeDays = 30;

/**
 * The only error text the UI ever shows for a failed usage load. Raw RPC or
 * transport messages can carry paths and internal details, so they never
 * reach a signal the template renders; they are discarded, not logged.
 */
export const USAGE_LOAD_FAILED_MESSAGE = 'Could not load usage data.';

/** The scope a loaded summary answers for. */
interface UsageSummaryScope {
  readonly range: UsageRangeDays;
  readonly workspace: string;
}

/**
 * Quiet period after a `usage:ledgerChanged` push before the summary is
 * re-read; a burst of pushes gives one refetch.
 */
export const USAGE_LEDGER_REFETCH_DEBOUNCE_MS = 1_000;

/**
 * Minimum interval between consecutive `usage:ledgerChanged`-triggered
 * refetches while the usage view stays visible, so steady background imports
 * cannot spam `analytics:spendSummary`.
 */
export const USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS = 60_000;

@Injectable({ providedIn: 'root' })
export class AnalyticsUsageStore implements MessageHandler {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly appState = inject(AppStateManager);

  readonly handledMessageTypes = [MESSAGE_TYPES.USAGE_LEDGER_CHANGED] as const;

  /** Open usage views; a ledger push refetches only while one is open and visible. */
  private activeViews = 0;
  private ledgerTimer: ReturnType<typeof setTimeout> | null = null;
  /** A ledger push arrived while a load ran; refetch once it settles. */
  private refetchAfterLoad = false;
  /** A ledger push arrived while the view/window was hidden; refetch once visible again. */
  private pendingWhileHidden = false;
  /** Timestamp of the most recent ledger-triggered refetch (for rate limiting). */
  private lastLedgerRefetchAt = Number.NEGATIVE_INFINITY;
  private visibilityListener: (() => void) | null = null;

  constructor() {
    effect(() => {
      const currentView = this.appState.currentView?.();
      void currentView;
      untracked(() => this.flushPendingIfVisible());
    });
  }

  private readonly _range = signal<UsageRangeDays>(DEFAULT_USAGE_RANGE);
  private readonly _summary = signal<UsageSummary | null>(null);
  private readonly _isLoading = signal(false);
  private readonly _loadError = signal<string | null>(null);
  /** The wider-range summary the previous period is sliced from. */
  private readonly _widerSummary = signal<UsageSummary | null>(null);

  private generation = 0;
  private readonly _summaryGeneration = signal<number | null>(null);
  private controller: AbortController | null = null;
  /** The (range, workspace) the loaded summary belongs to. */
  private summaryScope: UsageSummaryScope | null = null;

  readonly range = this._range.asReadonly();
  readonly summary = this._summary.asReadonly();
  readonly isLoading = this._isLoading.asReadonly();
  readonly loadError = this._loadError.asReadonly();

  /**
   * The facts of the period directly before the loaded window, read from the
   * next wider range. Null for a 90-day range, while the wider answer is
   * missing or failed, or when it does not cover the whole previous period.
   */
  readonly previousPeriod = computed<PreviousUsagePeriod | null>(() => {
    const current = this._summary();
    const wider = this._widerSummary();
    return this._summaryGeneration() === this.generation && current && wider ? slicePreviousPeriod(current, wider) : null;
  });

  /** Spend and token change against `previousPeriod` (fraction, or null). */
  readonly kpiDeltas = computed<KpiDeltas>(() =>
    computeKpiDeltas(this._summary(), this.previousPeriod()),
  );

  /**
   * True while a request is in flight and an older summary stays on screen.
   * Only a same-scope refresh can do that: a scope change clears the old
   * summary first, so a different range or workspace is never answered with
   * the previous one.
   */
  readonly isSummaryStale = computed(
    () => this._summary() !== null && this._isLoading(),
  );

  /** The workspace usage is read for (`''` when none is open). */
  readonly workspacePath = computed(
    () => this.appState.workspaceInfo()?.path || '',
  );

  /** Select a new range; the previous request is aborted and reloaded. */
  setRange(range: UsageRangeDays): void {
    if (this.range() === range) return;
    this._range.set(range);
    void this.load();
  }

  /** Re-run the request for the current range and workspace. */
  refresh(): void {
    void this.load();
  }

  /**
   * Request the summary for the current range. The response is applied only
   * when its generation is still current; an aborted or superseded request
   * leaves every signal untouched. The loaded summary belongs to one
   * (range, workspace) scope: a request for a different scope clears the old
   * summary up front so the previous answer is never shown under the new
   * selection, while a same-scope refresh keeps it (marked stale through
   * `isSummaryStale`) until the answer arrives.
   */
  async load(): Promise<void> {
    const generation = ++this.generation;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;

    const range = this.range();
    const workspace = this.workspacePath();
    if (
      this.summaryScope !== null &&
      (this.summaryScope.range !== range ||
        this.summaryScope.workspace !== workspace)
    ) {
      this.summaryScope = null;
      this._summary.set(null);
      this._widerSummary.set(null);
    }
    const widerRange = widerRangeFor(range);
    this._widerSummary.set(null);
    this._summaryGeneration.set(null);
    this._isLoading.set(true);
    this._loadError.set(null);
    try {
      const request = this.rpc.call(
        'analytics:spendSummary',
        { range, ...(workspace ? { workspace } : {}) },
        // Allow external-source reads and transport to return a partial summary.
        { signal: controller.signal, timeout: 40_000 },
      );
      // The main request goes first; the wider one only feeds KPI deltas.
      if (widerRange !== null) {
        void this.loadWider(generation, controller, widerRange, workspace);
      }
      const result = await request;
      if (generation !== this.generation) return;
      if (!result.isSuccess()) {
        throw new Error(result.error || 'Failed to load usage');
      }
      this.summaryScope = { range, workspace };
      this._summary.set(result.data);
      this._summaryGeneration.set(generation);
    } catch {
      // degradation-audit: reported - the failure is surfaced through
      // `loadError` as a fixed user message with a retry. Raw error details
      // are discarded: the UI never renders them, and `console.*` calls are
      // not allowed in `libs`. The silent return guards only a superseded or
      // aborted request whose error belongs to a scope the user has left.
      if (generation !== this.generation) return;
      this._loadError.set(USAGE_LOAD_FAILED_MESSAGE);
    } finally {
      if (generation === this.generation) {
        this._isLoading.set(false);
        if (this.refetchAfterLoad) {
          this.refetchAfterLoad = false;
          this.refetchForLedgerChange();
        }
      }
    }
  }

  /**
   * Register an open usage view. Ledger pushes refetch only while at least
   * one view is open and visible. Returns the release, which also drops a
   * pending refetch once the last view closes.
   */
  attachView(): () => void {
    this.activeViews++;
    if (this.activeViews === 1 && typeof document !== 'undefined') {
      const onVisibilityChange = (): void => this.flushPendingIfVisible();
      this.visibilityListener = onVisibilityChange;
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeViews--;
      if (this.activeViews === 0) {
        if (this.visibilityListener && typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', this.visibilityListener);
          this.visibilityListener = null;
        }
        this.clearLedgerRefetch();
      }
    };
  }

  /**
   * `usage:ledgerChanged`: the host has newer usage than the loaded summary.
   * Refetches only while a usage view is visible, debounced by
   * {@link USAGE_LEDGER_REFETCH_DEBOUNCE_MS} and rate-limited to at most once
   * per {@link USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS}.
   */
  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== MESSAGE_TYPES.USAGE_LEDGER_CHANGED) return;
    if (this.activeViews === 0) return;
    if (this._summary() === null && !this._isLoading()) return;
    if (!this.isUsageViewVisible()) {
      this.pendingWhileHidden = true;
      return;
    }
    this.scheduleLedgerRefetch();
  }

  private isUsageViewVisible(): boolean {
    if (this.activeViews === 0) return false;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    const currentView = this.appState.currentView?.();
    if (currentView !== undefined && currentView !== 'analytics') {
      return false;
    }
    return true;
  }

  private flushPendingIfVisible(): void {
    if (!this.pendingWhileHidden || !this.isUsageViewVisible()) return;
    if (this._summary() === null && !this._isLoading()) {
      this.pendingWhileHidden = false;
      return;
    }
    this.pendingWhileHidden = false;
    this.scheduleLedgerRefetch();
  }

  private scheduleLedgerRefetch(): void {
    if (this.ledgerTimer !== null) clearTimeout(this.ledgerTimer);
    const remainingCooldown = Math.max(
      0,
      this.lastLedgerRefetchAt + USAGE_LEDGER_REFETCH_MIN_INTERVAL_MS - Date.now(),
    );
    const delayMs = Math.max(USAGE_LEDGER_REFETCH_DEBOUNCE_MS, remainingCooldown);
    this.ledgerTimer = setTimeout(() => {
      this.ledgerTimer = null;
      this.refetchForLedgerChange();
    }, delayMs);
  }

  /**
   * Reload the current scope, keeping the loaded summary on screen (marked
   * stale). Never runs beside a load: while one is in flight the refetch
   * waits for it and runs once.
   */
  private refetchForLedgerChange(): void {
    if (this.activeViews === 0) return;
    if (!this.isUsageViewVisible()) {
      this.pendingWhileHidden = true;
      return;
    }
    if (this._isLoading()) {
      this.refetchAfterLoad = true;
      return;
    }
    if (this._summary() === null) return;
    this.lastLedgerRefetchAt = Date.now();
    void this.load();
  }

  private clearLedgerRefetch(): void {
    if (this.ledgerTimer !== null) clearTimeout(this.ledgerTimer);
    this.ledgerTimer = null;
    this.refetchAfterLoad = false;
    this.pendingWhileHidden = false;
  }

  /**
   * Request the wider range for the previous-period delta, in parallel with
   * the main request. A failure only clears the delta: it never sets
   * `loadError`, because the summary itself is still valid.
   */
  private async loadWider(
    generation: number,
    controller: AbortController,
    range: UsageRangeDays,
    workspace: string,
  ): Promise<void> {
    try {
      const result = await this.rpc.call(
        'analytics:spendSummary',
        { range, ...(workspace ? { workspace } : {}) },
        { signal: controller.signal, timeout: 40_000 },
      );
      if (generation !== this.generation) return;
      this._widerSummary.set(result.isSuccess() ? result.data : null);
    } catch (error: unknown) {
      // degradation-audit: reported - a failed wider read only hides the
      // KPI deltas (they render as "no comparison"); the error is dropped
      // for the same reason as in `load`.
      void error;
      if (generation !== this.generation) return;
      this._widerSummary.set(null);
    }
  }

  /** Abort the request in flight, if any. Loaded data stays. */
  cancelLoad(): void {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
    this._isLoading.set(false);
  }
}
