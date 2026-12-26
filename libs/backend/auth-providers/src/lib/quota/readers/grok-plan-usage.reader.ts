/**
 * Grok account plan-usage reader.
 *
 * `grok usage --json` prints the signed-in account's plan limit. It is the
 * same record the ACP method `_x.ai/account/usage` returns (`kind: planUsage`),
 * read without starting an agent process. The session-scoped reader in
 * `grok-session-usage.reader.ts` is a different source and stays separate.
 *
 * The read takes about 3 s and needs the network. The shared runner caches a
 * success for 60 s per account, backs off after a failure, and shares one
 * in-flight run between concurrent callers.
 */
import { z } from 'zod';
import { killProcessTree } from '@ptah-extension/platform-core';
import type { PlanLimitStatusReason, PlanLimitWindow } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  nodeFallbackExecutor,
  runFallbackUsage,
  type FallbackExecutor,
  type FallbackReason,
} from './fallback-usage.runner';
import type { PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

export const GROK_PLAN_USAGE_TIMEOUT_MS = 10_000;
export const GROK_PLAN_USAGE_SUCCESS_TTL_MS = 60_000;
/** Only `status` is required: a non-ok reply may omit the usage fields. */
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

/**
 * `payAsYouGo.mode` values that stop use at the plan limit. None is known yet,
 * so a reported mode never blocks lanes. An absent or unknown mode is not blocking.
 */
const BLOCKING_PAY_AS_YOU_GO_MODES: ReadonlySet<string> = new Set();

type UnavailableReason = Extract<
  PlanLimitStatusReason,
  'cli-unavailable' | 'cli-not-found' | 'cli-timeout' | 'cli-not-signed-in' | 'cli-parse-failed' | 'cli-exit-error' | 'cli-backoff'
>;
const WEEK_MINUTES = 10_080;
const MONTH_MINUTES = 43_200;
const SOURCE_ID = 'grok-account-usage';
const USAGE_VERSION = 'usage-json-v1';

/**
 * The account read goes through the shared fallback runner, so its run is
 * killed with its process tree on timeout, cancel and provider disposal
 * (`disposeFallbackRuns`). On Windows the command runs through `cmd.exe`
 * (a `.cmd` shim cannot be spawned directly); the tree killer then stops the
 * shell and the `grok` child together.
 */
function usageCommand(): { executable: string; args: readonly string[] } {
  return process.platform === 'win32'
    ? { executable: 'cmd.exe', args: ['/d', '/s', '/c', 'grok', 'usage', '--json'] }
    : { executable: 'grok', args: ['usage', '--json'] };
}

export function createGrokPlanUsageReader(
  logger: Logger,
  now: () => number = Date.now,
  executor: FallbackExecutor = nodeFallbackExecutor,
): PlanUsageReader {
  return async ({ target, signal }) => {
    if (signal?.aborted) throw abortError();
    const command = usageCommand();
    const outcome = await runFallbackUsage<PlanUsageReading>({
      sourceId: SOURCE_ID,
      ownerKey: target.ownerRef.key,
      accountFingerprint: target.ownerRef.key,
      executable: command.executable,
      args: command.args,
      version: USAGE_VERSION,
      executor,
      timeoutMs: GROK_PLAN_USAGE_TIMEOUT_MS,
      cacheMs: GROK_PLAN_USAGE_SUCCESS_TTL_MS,
      // Only a reading with a window is reused; a logged-out or error reply is asked again.
      cacheable: (reading) => reading.status === 'available',
      parse: (output, readAt) => parseUsage(output, readAt, logger),
      killTree: (pid) => killProcessTree(pid, 'SIGKILL'),
      signal,
      now,
      logger,
    });
    if (!outcome.ok) {
      if (outcome.cancelled && signal?.aborted) throw abortError();
      return unavailable(statusReasonOf(outcome.reason));
    }
    return outcome.value;
  };
}

/** Undefined when the output is not JSON, so the runner reports cli-parse-failed. */
function parseUsage(output: string, observedAt: number, logger: Logger): PlanUsageReading | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(output);
  } catch {
    return undefined;
  }
  return toReading(RawSchema.safeParse(raw), observedAt, logger);
}

function statusReasonOf(reason: FallbackReason): UnavailableReason {
  return reason === 'cli-busy' ? 'cli-backoff' : reason;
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
