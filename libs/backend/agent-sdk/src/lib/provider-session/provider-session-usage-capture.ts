/**
 * Durable usage of the provider-session main chat (Antigravity, Grok,
 * OpenCode). Each completed turn with usage becomes one `'provider-session'`
 * contribution to the optional `SessionUsageSink`, so the session's totals
 * and the usage dashboard survive a restart. A resumed session reads the
 * persisted totals back to seed its `ProviderSessionUsageLedger`.
 *
 * Best effort on both sides: a missing sink, a rejected contribution or a
 * failed read is logged and never fails the turn or the resume.
 */
import type { Logger } from '@ptah-extension/vscode-core';
import type { SessionStatsEntry } from '@ptah-extension/shared';
import type { ProviderUsage } from '@ptah-extension/provider-session-contracts';
import { rateFromProvenance } from '@ptah-extension/shared';
import {
  parseSessionUsageContribution,
  usdToMicroUsd,
  type SessionUsageSink,
} from '../session-stats/session-usage-sink';
import type { IPricingProvider } from '../pricing.port';
import {
  ProviderSessionUsageLedger,
  providerSessionBillingMode,
  type ProviderSessionTurnUsage,
  type ProviderSessionUsageSeed,
} from './provider-session-usage-ledger';

/** The ingestion boundary these rows are written under. */
export const PROVIDER_SESSION_USAGE_PRODUCER = 'provider-session';

/**
 * A persisted-totals read longer than this resumes without a seed. Resume is
 * not latency critical and the read waits behind the sink's write queue, so
 * the bound is generous. A timeout costs only this process's seed: nothing
 * persisted changes, and the next resume reads every turn again.
 */
const RESTORE_TIMEOUT_MS = 15_000;

/** The longest a turn's pricing waits for the runtime price catalog, once. */
const PRICING_WAIT_MS = 3_000;

/** What one completed turn needs to become a contribution. */
export interface ProviderSessionUsageTurn {
  readonly sessionId: string;
  readonly providerId: string;
  /** Opaque identity captured from the process which handled this turn. */
  readonly ownerKey?: string;
  readonly nativeThreadId?: string;
  readonly workspacePath?: string;
  readonly turnId?: string;
  readonly model?: string;
  readonly usage: ProviderUsage;
  readonly recorded: Omit<ProviderSessionTurnUsage, 'snapshot'>;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

/** The contribution of one completed turn, before boundary validation. */
export function providerSessionUsageContribution(
  turn: ProviderSessionUsageTurn,
): Record<string, unknown> {
  const { turnPrice, billingMode, observedSubtotal } = turn.recorded;
  const knownCost = observedSubtotal === undefined ? turnPrice.totalCost : null;
  const costBasis =
    observedSubtotal === undefined ? turnPrice.costBasis : 'unknown';
  const knownCostMicroUsd =
    knownCost === null ? null : usdToMicroUsd(knownCost);
  const costAuthority =
    knownCostMicroUsd === null
      ? 'unpriced'
      : turnPrice.costBasis === 'reported' ||
          (billingMode === 'subscription' && turn.usage.costUsd === knownCost)
        ? 'provider-reported'
        : 'model-priced';
  const pricingVersion = turnPrice.priceProvenance?.catalogVersion;
  return {
    sessionId: turn.sessionId,
    producer: PROVIDER_SESSION_USAGE_PRODUCER,
    executorType: 'session',
    runId: turn.recorded.runId,
    turnId: turn.turnId ? turn.turnId : null,
    ...(turn.nativeThreadId ? { nativeThreadId: turn.nativeThreadId } : {}),
    // Unique per turn of this run; a replay of the same turn reuses it.
    eventKey: `${turn.recorded.runId}#${turn.recorded.runTurn}`,
    parentSessionId: null,
    subagentId: null,
    providerId: turn.providerId,
    billingMode,
    ...(billingMode === 'api-key' &&
    turn.providerId === 'gemini-api' &&
    turn.ownerKey?.startsWith('gemini-api#credential:')
      ? { ownerKey: turn.ownerKey }
      : {}),
    occurredAtMs: turn.endedAtMs,
    revision: turn.recorded.revision,
    models: [
      {
        modelId: turn.model ? turn.model : null,
        inputTokens: turn.usage.inputTokens,
        outputTokens: turn.usage.outputTokens,
        cacheReadTokens: turn.usage.cacheReadTokens ?? 0,
        cacheCreationTokens: turn.usage.cacheWriteTokens ?? 0,
        knownCostMicroUsd,
        costAuthority,
        costBasis,
        // The rate this turn was priced with, kept with the row (issue #1782).
        rate: rateFromProvenance(turnPrice.priceProvenance),
      },
    ],
    totalCostMicroUsd: knownCostMicroUsd,
    totalCostAuthority: costAuthority,
    totalCostBasis: costBasis,
    pricingVersion: pricingVersion ? pricingVersion : null,
    // Fallback only: the sessions row's workspace key wins in every read. The
    // raw path: the ledger derives its own key and keeps POSIX case.
    ...(turn.workspacePath ? { workspaceKey: turn.workspacePath } : {}),
    source: 'live',
    coverageStartMs: Math.min(turn.startedAtMs, turn.endedAtMs),
    coverageEndMs: turn.endedAtMs,
  };
}

export interface ProviderSessionUsagePersistence {
  /** Persist one completed turn. Never throws. */
  record(turn: ProviderSessionUsageTurn): void;
  /** Persisted totals of a resumed session; `null` when none or unreadable. */
  restore(sessionId: string): Promise<ProviderSessionUsageSeed | null>;
}

/** History is read-only. Opening a transcript must not reopen a finalized ledger. */
export async function readProviderSessionStats(
  sessionId: string,
  sink: SessionUsageSink | null | undefined,
  logger: Pick<Logger, 'warn' | 'error'>,
  profile: string,
  providerId?: string,
  billingBasis?: 'api-key',
): Promise<SessionStatsEntry | null> {
  if (!sink) return null;
  const seed = await readPersistedUsage(
    sessionId,
    sink,
    logger,
    RESTORE_TIMEOUT_MS,
  );
  if (!seed?.events) return null;
  return new ProviderSessionUsageLedger(
    sessionId,
    providerSessionBillingMode(profile, billingBasis, providerId),
    true,
    { profile, seed },
  ).snapshot();
}

export function createProviderSessionUsagePersistence(
  sink: SessionUsageSink | null | undefined,
  logger: Pick<Logger, 'warn' | 'error'>,
  restoreTimeoutMs = RESTORE_TIMEOUT_MS,
): ProviderSessionUsagePersistence {
  return {
    record(turn) {
      if (!sink) return;
      try {
        const contribution = parseSessionUsageContribution(
          providerSessionUsageContribution(turn),
        );
        if (contribution === null) {
          logger.warn(
            '[ProviderSessionChatAdapter] Usage contribution rejected at the capture boundary',
            { sessionId: turn.sessionId },
          );
          return;
        }
        // Sink failures can quote rejected input. Never log the payload.
        void Promise.resolve(sink.recordUsage(contribution)).catch(() => {
          logger.error(
            '[ProviderSessionChatAdapter] Usage capture failed',
            new Error('Usage sink rejected write'),
          );
        });
      } catch {
        // degradation-audit: reported - persistence never breaks the turn
        // it observed; the in-memory snapshot is already delivered.
        logger.error(
          '[ProviderSessionChatAdapter] Usage capture failed; the turn is unaffected',
          new Error('Usage contribution could not be recorded'),
        );
      }
    },
    async restore(sessionId) {
      if (!sink) return null;
      try {
        // A resumed session is live again: reopen a finalized stats row.
        void Promise.resolve(sink.resumeSession?.(sessionId)).catch(
          (error: unknown) => {
            logger.error(
              '[ProviderSessionChatAdapter] Usage ledger reopen failed',
              error instanceof Error ? error : new Error(String(error)),
            );
          },
        );
      } catch (error) {
        logger.error(
          '[ProviderSessionChatAdapter] Usage ledger reopen failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      return readPersistedUsage(sessionId, sink, logger, restoreTimeoutMs);
    },
  };
}

async function readPersistedUsage(
  sessionId: string,
  sink: SessionUsageSink,
  logger: Pick<Logger, 'warn' | 'error'>,
  restoreTimeoutMs: number,
): Promise<ProviderSessionUsageSeed | null> {
  try {
    if (!sink.readSessionUsage) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), restoreTimeoutMs);
      timer.unref?.();
    });
    const reading = Promise.resolve(
      sink.readSessionUsage(sessionId, PROVIDER_SESSION_USAGE_PRODUCER),
    );
    let timedOut = false;
    // A read that fails after the timeout won is reported here; one that
    // fails before it reaches the outer catch.
    reading.catch((error: unknown) => {
      if (!timedOut) return;
      logger.warn(
        '[ProviderSessionChatAdapter] Persisted usage read failed after its timeout',
        {
          sessionId,
          error: error instanceof Error ? error.message : 'unknown',
        },
      );
    });
    try {
      const read = await Promise.race([reading, timeout]);
      if (read === 'timeout') {
        timedOut = true;
        logger.warn(
          '[ProviderSessionChatAdapter] Persisted usage read timed out; totals restart from this turn',
          { sessionId },
        );
        return null;
      }
      return read;
    } finally {
      clearTimeout(timer);
    }
  } catch (error: unknown) {
    // degradation-audit: reported - an unreadable ledger resumes the
    // session with partial coverage, exactly as before persistence.
    logger.error(
      '[ProviderSessionChatAdapter] Persisted usage read failed; totals restart from this turn',
      error instanceof Error ? error : new Error(String(error)),
    );
    return null;
  }
}

/**
 * The first priced turn waits for the OpenRouter catalog warmup (bounded),
 * so a turn that ends right after boot is not priced against the bundled
 * table alone. The wait settles once; later turns never wait again.
 */
export function createPricingGate(
  pricing: Pick<IPricingProvider, 'ensureHydrated'> | null | undefined,
  logger: Pick<Logger, 'warn'>,
): () => Promise<void> {
  let wait: Promise<void> | undefined;
  const report = (error: unknown) => {
    logger.warn('[ProviderSessionChatAdapter] price catalog wait failed', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  };
  return () => {
    if (!pricing) return Promise.resolve();
    wait ??= new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PRICING_WAIT_MS);
      timer.unref?.();
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        pricing.ensureHydrated().then(done, (error: unknown) => {
          // Documented never to reject; a failed warmup prices against the
          // bundled table.
          report(error);
          done();
        });
      } catch (error: unknown) {
        // degradation-audit: reported - same as above, thrown synchronously.
        report(error);
        done();
      }
    });
    return wait;
  };
}
