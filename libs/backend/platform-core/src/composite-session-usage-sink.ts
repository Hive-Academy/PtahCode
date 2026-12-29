import type { FirstCallMetrics } from './first-call-metrics';
import type {
  SessionUsageContribution,
  SessionUsageSink,
  SessionUsageTotals,
} from './interfaces/session-usage-sink.interface';

/** The one log method the composite needs; hosts pass their own logger. */
export interface CompositeSessionUsageSinkLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

/**
 * Fans one `SESSION_USAGE_SINK` binding out to several sinks.
 *
 * The primary sink keeps the exact contract callers relied on before the
 * fan-out: its result (or rejection) is the composite's result, and it alone
 * answers `readSessionUsage`. Every secondary sink is isolated: a sync throw
 * or a rejection is logged here and never reaches the caller or another sink.
 */
export class CompositeSessionUsageSink implements SessionUsageSink {
  constructor(
    private readonly primary: SessionUsageSink,
    private readonly secondaries: readonly SessionUsageSink[],
    private readonly logger: CompositeSessionUsageSinkLogger,
  ) {}

  async recordFirstCall(sample: FirstCallMetrics): Promise<void> {
    try {
      await this.primary.recordFirstCall?.(sample);
    } catch {
      // The ledger and the fan-out error reporter must never see this sample.
    }
  }

  recordUsage(event: SessionUsageContribution): Promise<void> {
    return this.fanOut('recordUsage', (sink) => sink.recordUsage(event));
  }

  readSessionUsage(
    sessionId: string,
    producer: SessionUsageContribution['producer'],
  ): Promise<SessionUsageTotals | null> {
    return this.primary.readSessionUsage
      ? this.primary.readSessionUsage(sessionId, producer)
      : Promise.resolve(null);
  }

  requestFinalization(sessionId: string): Promise<void> {
    return this.fanOut('requestFinalization', (sink) =>
      sink.requestFinalization?.(sessionId),
    );
  }

  resumeSession(sessionId: string): Promise<void> {
    return this.fanOut('resumeSession', (sink) => sink.resumeSession?.(sessionId));
  }

  setLiveSessionIdsProvider(provider: () => readonly string[]): void {
    this.primary.setLiveSessionIdsProvider?.(provider);
    for (const sink of this.secondaries) {
      try {
        sink.setLiveSessionIdsProvider?.(provider);
      } catch (error: unknown) {
        this.report('setLiveSessionIdsProvider', error);
      }
    }
  }

  /** Waits for every sink, so shutdown drains the secondaries too. */
  flush(): Promise<void> {
    return this.fanOut('flush', (sink) => sink.flush?.(), true);
  }

  /**
   * Call every sink; a secondary's sync throw or rejection is reported and
   * swallowed. The returned promise follows the primary only and, unless
   * `waitForAll`, does not wait on a secondary's write.
   */
  private fanOut(
    method: string,
    call: (sink: SessionUsageSink) => Promise<void> | void,
    waitForAll = false,
  ): Promise<void> {
    const secondaries = this.secondaries.map((sink) => {
      try {
        return Promise.resolve(call(sink)).catch((error: unknown) =>
          this.report(method, error),
        );
      } catch (error: unknown) {
        this.report(method, error);
        return Promise.resolve();
      }
    });
    let primary: Promise<void>;
    try {
      primary = Promise.resolve(call(this.primary));
    } catch (error: unknown) {
      primary = Promise.reject(error);
    }
    if (!waitForAll) return primary;
    // Only index 0 (`primary`) is inspected: every secondary above is already
    // `.catch`-wrapped, so none can appear `'rejected'` here. `allSettled` is
    // used only to block until every sink (secondaries included) has settled.
    return Promise.allSettled([primary, ...secondaries]).then(([outcome]) => {
      if (outcome.status === 'rejected') throw outcome.reason;
    });
  }

  private report(method: string, error: unknown): void {
    this.logger.warn('[CompositeSessionUsageSink] secondary sink failed', {
      method,
      kind: error instanceof Error ? error.name : 'unknown',
    });
  }
}
