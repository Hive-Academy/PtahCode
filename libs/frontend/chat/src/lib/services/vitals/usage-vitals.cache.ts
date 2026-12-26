import { Injectable, inject, type Signal } from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  LoggingService,
  type MessageHandler,
} from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  UsageSummarySchema,
  normalizeWorkspaceRoot,
  type UsageSummary,
} from '@ptah-extension/shared';
import {
  VITALS_EMPTY,
  VITALS_ERROR,
  VitalsLoadCache,
  vitalsReady,
  type VitalsLoad,
} from './vitals-load';

/**
 * Ranges the empty screens read: 7 days for the spend bars, 90 (the longest
 * the host serves) for the 91-cell grid; see `ACTIVITY_DAY_COUNT`.
 */
export type UsageVitalsRange = 7 | 90;

/**
 * Allow the host's external-source reads and transport to return a partial
 * summary (same budget as `analytics-usage.store.ts`).
 */
export const USAGE_VITALS_TIMEOUT_MS = 40_000;
export const USAGE_VITALS_ERROR_RETRY_MS = 30_000;
export const USAGE_VITALS_ERROR_RETRY_MAX_MS = 300_000;

/**
 * Minimum interval between consecutive `usage:ledgerChanged` invalidations so
 * rapid import passes do not force vitals screens to refetch on every tick.
 */
export const USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS = 120_000;

/**
 * Most entries kept. The screens read at most four keys at once (all
 * workspaces and the open one, 7 and 90 days); the rest are workspaces left
 * behind, evicted oldest first. A screen still holding an evicted entry's
 * signal keeps a working copy; it is only no longer shared.
 */
export const USAGE_VITALS_MAX_ENTRIES = 8;

/**
 * Shared `analytics:spendSummary` reads for the empty screens. One cache entry
 * per `scope|range`, so every tile that asks for the same scope shares one
 * call. `scope` is a workspace path, or `null` for all workspaces; it is keyed
 * by `normalizeWorkspaceRoot`, so two spellings of one folder share an entry.
 * The answer is re-validated with `UsageSummarySchema`.
 *
 * Fetches are gated on surface visibility (document visible and a vitals-capable
 * view active) so hidden tabs, Space overlays, and backgrounded windows do not
 * poll `analytics:spendSummary`.
 */
@Injectable({ providedIn: 'root' })
export class UsageVitalsCache implements MessageHandler {
  /**
   * `usage:ledgerChanged` marks cached entries stale (rate-limited by
   * {@link USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS} and deferred while
   * hidden), so visible screens refetch on their next read. Nothing is fetched
   * by the push itself.
   */
  readonly handledMessageTypes = [MESSAGE_TYPES.USAGE_LEDGER_CHANGED] as const;

  private readonly rpc = inject(ClaudeRpcService);
  private readonly logger = inject(LoggingService);
  private readonly appState = inject(AppStateManager, { optional: true });
  private readonly entries = new Map<string, VitalsLoadCache<UsageSummary>>();
  private lastLedgerInvalidationAt = Number.NEGATIVE_INFINITY;
  private pendingLedgerInvalidation = false;

  /** See {@link VitalsLoadCache.read}: safe in an effect, not in `computed()`. */
  summary(
    scope: string | null,
    range: UsageVitalsRange,
  ): Signal<VitalsLoad<UsageSummary>> {
    const workspace = scope === null || scope === '' ? undefined : scope;
    const key = `${normalizeWorkspaceRoot(workspace)}|${range}`;
    let entry = this.entries.get(key);
    if (entry) {
      // Re-insert so eviction drops the least recently read entry.
      this.entries.delete(key);
    } else {
      entry = new VitalsLoadCache(
        (failedAttempts) => this.fetch(failedAttempts, workspace, range),
        USAGE_VITALS_ERROR_RETRY_MS,
        USAGE_VITALS_ERROR_RETRY_MAX_MS,
      );
    }
    this.entries.set(key, entry);
    this.evictOverflow();
    if (!this.isVitalsSurfaceVisible()) {
      return entry.value;
    }
    this.applyPendingInvalidationIfDue();
    return entry.read();
  }

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== MESSAGE_TYPES.USAGE_LEDGER_CHANGED) return;
    this.pendingLedgerInvalidation = true;
    if (this.isVitalsSurfaceVisible()) {
      this.applyPendingInvalidationIfDue();
    }
  }

  private applyPendingInvalidationIfDue(): void {
    if (!this.pendingLedgerInvalidation) return;
    const now = Date.now();
    if (
      now - this.lastLedgerInvalidationAt <
      USAGE_VITALS_LEDGER_INVALIDATE_MIN_INTERVAL_MS
    ) {
      return;
    }
    this.pendingLedgerInvalidation = false;
    this.lastLedgerInvalidationAt = now;
    for (const entry of this.entries.values()) entry.invalidate();
  }

  private isVitalsSurfaceVisible(): boolean {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    if (!this.appState) return true;
    const view = this.appState.currentView?.();
    if (view === undefined) return true;
    if (view === 'space') return false;
    const hasWorkspace = Boolean(this.appState.workspaceInfo?.()?.path);
    if (!hasWorkspace) {
      return (
        view !== 'machines' &&
        view !== 'bots' &&
        view !== 'apps' &&
        (this.appState.openConfigurationSurface?.() ?? null) === null
      );
    }
    return view === 'chat' || view === 'orchestra-canvas';
  }

  private evictOverflow(): void {
    while (this.entries.size > USAGE_VITALS_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }

  private async fetch(
    failedAttempts: number,
    workspace: string | undefined,
    range: UsageVitalsRange,
  ): Promise<VitalsLoad<UsageSummary>> {
    try {
      const result = await this.rpc.call(
        'analytics:spendSummary',
        { range, ...(workspace ? { workspace } : {}) },
        { timeout: USAGE_VITALS_TIMEOUT_MS },
      );
      if (!result.isSuccess()) {
        if (result.errorCode === 'WORKSPACE_NOT_OPEN') return VITALS_EMPTY;
        if (!failedAttempts) {
          this.logger.warn?.('UsageVitalsCache', 'Usage summary RPC failed', {
            errorCode: result.errorCode,
          });
        }
        return VITALS_ERROR;
      }
      const parsed = UsageSummarySchema.safeParse(result.data);
      if (!parsed.success) {
        if (!failedAttempts) {
          this.logger.warn?.('UsageVitalsCache', 'Usage summary result is invalid');
        }
        return VITALS_ERROR;
      }
      if (failedAttempts) {
        this.logger.info?.('UsageVitalsCache', 'Usage summary RPC recovered', {
          failedAttempts,
        });
      }
      return vitalsReady(parsed.data);
    } catch (error: unknown) {
      if (!failedAttempts) {
        this.logger.warn?.('UsageVitalsCache', 'Usage summary RPC rejected', {
          errorType: error instanceof Error ? error.name : 'unknown',
        });
      }
      return VITALS_ERROR;
    }
  }
}
