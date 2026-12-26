/**
 * Grok account plan-usage reader.
 *
 * `grok usage --json` prints the signed-in account's plan limit. It is the
 * same record the ACP method `_x.ai/account/usage` returns (`kind: planUsage`),
 * read without starting an agent process. The session-scoped reader in
 * `grok-session-usage.reader.ts` is a different source and stays separate.
 */
import { z } from 'zod';
import type { PlanLimitWindow } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { defaultRun, type GrokCommandRunner } from './grok-session-usage.reader';
import type { PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

export const GROK_PLAN_USAGE_TIMEOUT_MS = 10_000;
const WEEK_MINUTES = 10_080;
const MONTH_MINUTES = 43_200;

const PlanUsageSchema = z.object({
  status: z.string(),
  plan: z.string().optional(),
  period: z.enum(['weekly', 'monthly']),
  usedPercent: z.number().finite(),
  resetsAt: z.string().nullish(),
});

type UnavailableReason =
  | 'cli-unavailable'
  | 'cli-not-found'
  | 'cli-timeout'
  | 'cli-parse-failed'
  | 'cli-exit-error';

export function createGrokPlanUsageReader(
  logger: Logger,
  now: () => number = Date.now,
  run: GrokCommandRunner = defaultRun,
): PlanUsageReader {
  return async ({ signal }) => {
    if (signal?.aborted) return unavailable('cli-unavailable');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, GROK_PLAN_USAGE_TIMEOUT_MS);
    try {
      const raw: unknown = JSON.parse(await run('grok', ['usage', '--json'], controller.signal));
      // A non-ok account status is an exit error even when the payload is partial.
      if (typeof raw === 'object' && raw !== null && (raw as { status?: unknown }).status !== 'ok') {
        return unavailable('cli-exit-error');
      }
      const parsed = PlanUsageSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn('[PlanUsage] grok plan usage response rejected', {
          providerId: 'grok',
          reason: parsed.error.issues[0]?.code ?? 'invalid',
        });
        return unavailable('cli-parse-failed');
      }

      const observedAt = now();
      const window = planWindow(parsed.data, observedAt);
      return {
        status: 'available',
        fetchedAt: observedAt,
        windowSetEstablished: true,
        windows: [window],
      };
    } catch (error: unknown) {
      if (signal?.aborted) throw error;
      logger.debug('[PlanUsage] grok plan usage command failed', {
        providerId: 'grok',
        reason: error instanceof SyntaxError ? 'parse' : 'exec',
      });
      return unavailable(failureReason(error, timedOut));
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  };
}

function planWindow(
  value: z.infer<typeof PlanUsageSchema>,
  observedAt: number,
): PlanLimitWindow {
  const monthly = value.period === 'monthly';
  const resetsAt = value.resetsAt ? Date.parse(value.resetsAt) : Number.NaN;
  return {
    key: monthly ? 'monthly' : 'weekly',
    kind: monthly ? 'monthly' : 'weekly',
    label: monthly ? 'Monthly' : 'Weekly',
    durationMins: monthly ? MONTH_MINUTES : WEEK_MINUTES,
    used: { kind: 'percent', percent: Math.max(0, value.usedPercent) },
    usedSource: 'provider-api',
    usedObservedAt: observedAt,
    ...(Number.isFinite(resetsAt) && { resetsAt, resetSource: 'provider-api' as const }),
    observedAt,
  };
}

/** Maps a failed command to the reason the card shows: missing binary, timeout, or a non-zero exit. */
function failureReason(error: unknown, timedOut: boolean): UnavailableReason {
  if (error instanceof SyntaxError) return 'cli-parse-failed';
  if (timedOut) return 'cli-timeout';
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') {
    return 'cli-not-found';
  }
  return 'cli-exit-error';
}

function unavailable(statusReason: UnavailableReason): PlanUsageReading {
  return {
    status: 'service-unavailable',
    statusReason,
    windowSetEstablished: false,
    windows: [],
  };
}
