/**
 * Grok account plan-usage reader.
 *
 * `grok usage --json` prints the signed-in account's plan limit. It is the
 * same record the ACP method `_x.ai/account/usage` returns (`kind: planUsage`),
 * read without starting an agent process. The session-scoped reader in
 * `grok-session-usage.reader.ts` is a different source and stays separate.
 *
 * The read takes about 3 s and needs the network, so the account reading is
 * cached here, once for every session that asks: 60 s for a success, 15 s for
 * a failure. Concurrent callers share one command run.
 */
import { z } from 'zod';
import type { PlanLimitStatusReason, PlanLimitWindow } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { defaultRun, type GrokCommandRunner } from './grok-session-usage.reader';
import type { PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

export const GROK_PLAN_USAGE_TIMEOUT_MS = 10_000;
export const GROK_PLAN_USAGE_SUCCESS_TTL_MS = 60_000;
export const GROK_PLAN_USAGE_FAILURE_TTL_MS = 15_000;
const WEEK_MINUTES = 10_080;
const MONTH_MINUTES = 43_200;

/**
 * `payAsYouGo.mode` values that stop use at the plan limit. None is known yet,
 * so a reported mode never blocks lanes; add a value here once the CLI names
 * one. An absent or unknown mode is treated as not blocking.
 */
const BLOCKING_PAY_AS_YOU_GO_MODES: ReadonlySet<string> = new Set();

const RawSchema = z
  .object({
    status: z.string(),
    period: z.string().optional(),
    usedPercent: z.number().finite().optional(),
    resetsAt: z.string().nullish(),
    payAsYouGo: z.object({ mode: z.string().optional() }).passthrough().nullish(),
  })
  .passthrough();

type RawUsage = z.infer<typeof RawSchema>;
type UnavailableReason = Extract<
  PlanLimitStatusReason,
  'cli-unavailable' | 'cli-not-found' | 'cli-timeout' | 'cli-not-signed-in' | 'cli-parse-failed' | 'cli-exit-error'
>;

interface CacheEntry {
  readonly until: number;
  readonly reading: PlanUsageReading;
}

export function createGrokPlanUsageReader(
  logger: Logger,
  now: () => number = Date.now,
  run: GrokCommandRunner = defaultRun,
): PlanUsageReader {
  let cached: CacheEntry | undefined;
  let inflight: Promise<PlanUsageReading> | undefined;

  const load = async (): Promise<PlanUsageReading> => {
    let timedOut = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, GROK_PLAN_USAGE_TIMEOUT_MS);
    try {
      const raw: unknown = JSON.parse(await run('grok', ['usage', '--json'], controller.signal));
      return toReading(RawSchema.safeParse(raw), now(), logger);
    } catch (error: unknown) {
      return unavailable(failureReason(error, timedOut));
    } finally {
      clearTimeout(timeout);
    }
  };

  return async ({ signal }) => {
    if (signal?.aborted) throw abortError();
    const at = now();
    if (cached && cached.until > at) return cached.reading;
    inflight ??= load().finally(() => {
      inflight = undefined;
    });
    const reading = await inflight;
    const ttl =
      reading.status === 'available' ? GROK_PLAN_USAGE_SUCCESS_TTL_MS : GROK_PLAN_USAGE_FAILURE_TTL_MS;
    cached = { until: now() + ttl, reading };
    return reading;
  };
}

function toReading(
  parsed: ReturnType<typeof RawSchema.safeParse>,
  observedAt: number,
  logger: Logger,
): PlanUsageReading {
  if (!parsed.success) {
    logger.warn('[PlanUsage] grok plan usage response rejected', {
      providerId: 'grok',
      reason: parsed.error.issues[0]?.code ?? 'invalid',
    });
    return unavailable('cli-parse-failed');
  }
  const value = parsed.data;
  if (value.status !== 'ok') {
    return unavailable(/auth|login|sign/i.test(value.status) ? 'cli-not-signed-in' : 'cli-exit-error');
  }
  const period = value.period;
  if (
    (period !== 'weekly' && period !== 'monthly') ||
    value.usedPercent === undefined ||
    value.usedPercent < 0
  ) {
    return unavailable('cli-parse-failed');
  }
  return {
    status: 'available',
    fetchedAt: observedAt,
    windowSetEstablished: true,
    windows: [planWindow(value, period, observedAt)],
  };
}

function planWindow(
  value: RawUsage,
  period: 'weekly' | 'monthly',
  observedAt: number,
): PlanLimitWindow {
  const monthly = period === 'monthly';
  const resetsAt = value.resetsAt ? Date.parse(value.resetsAt) : Number.NaN;
  const mode = value.payAsYouGo?.mode;
  const overageAllowed = mode === undefined || !BLOCKING_PAY_AS_YOU_GO_MODES.has(mode);
  return {
    key: monthly ? 'monthly' : 'weekly',
    kind: monthly ? 'monthly' : 'weekly',
    label: monthly ? 'Monthly' : 'Weekly',
    durationMins: monthly ? MONTH_MINUTES : WEEK_MINUTES,
    used: { kind: 'percent', percent: Math.max(0, value.usedPercent ?? 0) },
    usedSource: 'provider-api',
    usedObservedAt: observedAt,
    ...(Number.isFinite(resetsAt) && { resetsAt, resetSource: 'provider-api' as const }),
    ...(overageAllowed && { overageAllowed: true }),
    observedAt,
  };
}

/** Maps a failed command to the reason the card shows. */
function failureReason(error: unknown, timedOut: boolean): UnavailableReason {
  if (error instanceof SyntaxError) return 'cli-parse-failed';
  if (timedOut) return 'cli-timeout';
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'ENOENT') return 'cli-not-found';
  // On Windows the command runs through cmd.exe, so a missing binary exits
  // non-zero with a "not recognized" message instead of ENOENT.
  const stderr =
    typeof error === 'object' && error !== null ? (error as { stderr?: unknown }).stderr : undefined;
  if (typeof stderr === 'string' && /not recognized|not found|cannot find/i.test(stderr)) {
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

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}
