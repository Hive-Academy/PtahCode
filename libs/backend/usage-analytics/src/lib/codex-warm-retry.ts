/**
 * One background re-read of the live Codex source after a usage summary's
 * Codex read stopped at its time budget.
 *
 * A cold Codex read parses every rollout file of the range; the summary gives
 * it `SOURCE_BUDGET_MS`, so the first summary after start can show only part
 * of Codex spend. `FileFactsCache` keeps every file parsed to the end, so a
 * second read off the request path, with a longer budget, fills the cache;
 * the sink then tells the views to re-read the summary, which is now fast.
 *
 * - Scheduled on a timer, never awaited by the summary: the RPC is not slowed.
 * - At most one read in flight; a request while one runs is dropped.
 * - At most {@link CODEX_WARM_MAX_ATTEMPTS} reads per process for one day range. A read that
 *   also hits its budget still progressed the cache, and still notifies; the
 *   re-read it causes may schedule the next attempt, so the cap ends the loop.
 */
import type { UsageSourceResult } from './usage-source.types';
import type { UsageLedgerChangedSink } from './usage-reconciliation.types';

/** Background re-reads allowed per process. */
export const CODEX_WARM_MAX_ATTEMPTS = 3;
const DAY_MS = 86_400_000;
const MAX_TRACKED_RANGES = 64;
/** Budget of one background re-read. */
export const CODEX_WARM_BUDGET_MS = 60_000;

export type CodexWarmRead = (workspacePath: string, since: number, until: number, signal: AbortSignal) => Promise<UsageSourceResult>;

export class CodexWarmRetry {
  private inFlight = false;
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly read: CodexWarmRead,
    private readonly sink: UsageLedgerChangedSink,
    private readonly logger: { warn(message: string, context?: unknown): void },
    private readonly budgetMs = CODEX_WARM_BUDGET_MS,
  ) {}

  /** Start one background read unless one is running or the cap is reached. Returns whether it started. */
  schedule(workspacePath: string, since: number, until: number): boolean {
    // A different day range starts its own series; the same range stays bounded,
    // however often reads complete (a range above the cache size never warms).
    const key = `${Math.floor(since / DAY_MS)}:${Math.floor(until / DAY_MS)}`;
    const used = this.attempts.get(key) ?? 0;
    if (this.inFlight || used >= CODEX_WARM_MAX_ATTEMPTS) return false;
    this.inFlight = true;
    if (this.attempts.size >= MAX_TRACKED_RANGES) this.attempts.clear();
    this.attempts.set(key, used + 1);
    const start = setTimeout(() => void this.run(workspacePath, since, until), 0);
    start.unref?.();
    return true;
  }

  private async run(workspacePath: string, since: number, until: number): Promise<void> {
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), this.budgetMs);
    timer.unref?.();
    try {
      await this.read(workspacePath, since, until, budget.signal);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the summary keeps its
      // partial Codex status and the next summary reads Codex again.
      this.logger.warn('[UsageAnalytics] Background Codex read failed', { reason: error instanceof Error ? error.name : 'unknown' });
      return;
    } finally {
      clearTimeout(timer);
      this.inFlight = false;
    }
    this.notify();
  }

  private notify(): void {
    try {
      this.sink.notifyLedgerChanged('codex-warm');
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the views keep the
      // summary they have and re-read it on their next load.
      this.logger.warn('[UsageAnalytics] Usage change notification failed', { reason: error instanceof Error ? error.name : 'unknown' });
    }
  }
}
