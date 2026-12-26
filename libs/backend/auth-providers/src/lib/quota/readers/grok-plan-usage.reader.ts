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
 * a failure. Concurrent callers share one command run. The run is owned by
 * this reader, not by the shared fallback runner, so it does not take the
 * runner's global slots. A timeout or `disposeGrokPlanUsageRuns()` kills the
 * whole process tree, including the `cmd.exe` wrapper on Windows. A caller
 * that aborts ends only its own wait; the shared run continues for the others.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { killProcessTree } from '@ptah-extension/platform-core';
import type { PlanLimitStatusReason, PlanLimitWindow } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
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

/** One spawned command. `result` settles with stdout, or rejects with the failure. */
export interface GrokPlanRun {
  readonly pid?: number;
  readonly result: Promise<string>;
  /** Kills the direct child only; the tree kill is done by the reader. */
  kill(): void;
}

export type GrokPlanRunner = (command: string, args: readonly string[]) => GrokPlanRun;
export type GrokPlanTreeKill = (pid: number) => Promise<void>;

interface CacheEntry {
  readonly until: number;
  readonly reading: PlanUsageReading;
}

/** Settles a run's wait with a known reason; the process is stopped by the caller. */
class RunStopped extends Error {
  constructor(readonly reason: UnavailableReason) {
    super(reason);
    this.name = 'RunStopped';
  }
}

interface LiveRun {
  readonly run: GrokPlanRun;
  readonly treeKill: GrokPlanTreeKill;
  readonly stop: (error: RunStopped) => void;
}

/** Every run that is still going, across all readers in this process. */
const liveRuns = new Set<LiveRun>();

/** Ends every live Grok usage run and its process tree. Called on service dispose. */
export async function disposeGrokPlanUsageRuns(): Promise<void> {
  await Promise.all([...liveRuns].map((live) => stopRun(live, new RunStopped('cli-unavailable'))));
}

export function createGrokPlanUsageReader(
  logger: Logger,
  now: () => number = Date.now,
  runner: GrokPlanRunner = spawnGrokPlanRun,
  treeKill: GrokPlanTreeKill = (pid) => killProcessTree(pid, 'SIGKILL'),
): PlanUsageReader {
  let cached: CacheEntry | undefined;
  let inflight: Promise<PlanUsageReading> | undefined;

  const load = async (): Promise<PlanUsageReading> => {
    const [command, args] = usageCommand();
    const run = runner(command, args);
    let stop!: (error: RunStopped) => void;
    const stopped = new Promise<never>((_resolve, reject) => {
      stop = reject;
    });
    // Observed here so a stop after the run settled is not an unhandled rejection; the race reports a stop.
    stopped.catch((error: unknown) => {
      logger.debug('[PlanUsage] grok usage run stopped', {
        providerId: 'grok',
        reason: error instanceof RunStopped ? error.reason : 'unknown',
      });
    });
    const live: LiveRun = { run, treeKill, stop };
    liveRuns.add(live);
    const timer = setTimeout(() => {
      void stopRun(live, new RunStopped('cli-timeout'));
    }, GROK_PLAN_USAGE_TIMEOUT_MS);
    try {
      const stdout = await Promise.race([run.result, stopped]);
      const raw: unknown = JSON.parse(stdout);
      return toReading(RawSchema.safeParse(raw), now(), logger);
    } catch (error: unknown) {
      return unavailable(failureReason(error));
    } finally {
      clearTimeout(timer);
      liveRuns.delete(live);
    }
  };

  return async ({ signal }) => {
    if (signal?.aborted) throw abortError();
    const at = now();
    if (cached && cached.until > at) return cached.reading;
    inflight ??= load()
      .then((reading) => {
        const ttl =
          reading.status === 'available' ? GROK_PLAN_USAGE_SUCCESS_TTL_MS : GROK_PLAN_USAGE_FAILURE_TTL_MS;
        cached = { until: now() + ttl, reading };
        return reading;
      })
      .finally(() => {
        inflight = undefined;
      });
    return untilAborted(inflight, signal);
  };
}

/** Stops a run: rejects its wait, then kills the tree and the direct child. */
async function stopRun(live: LiveRun, error: RunStopped): Promise<void> {
  live.stop(error);
  const { pid } = live.run;
  try {
    if (pid !== undefined) await live.treeKill(pid);
  } catch (_error: unknown) {
    // degradation-audit: optional-capability - the direct child kill below still runs.
  } finally {
    live.run.kill();
  }
}

/**
 * Waits for the shared run. An aborted caller stops waiting; the run itself is
 * not stopped, so other callers still get the result.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** The command for this platform. On Windows, `grok` runs through `cmd.exe`. */
function usageCommand(): [string, string[]] {
  const args = ['usage', '--json'];
  return process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', 'grok', ...args]] : ['grok', args];
}

/** Spawns a command and collects its output. A failure keeps the exit code and stderr. */
export const spawnGrokPlanRun: GrokPlanRunner = (command, args) => {
  const child: ChildProcess = spawn(command, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const result = new Promise<string>((resolve, reject) => {
    child.once('error', (error: NodeJS.ErrnoException) => reject(Object.assign(error, { stderr })));
    child.once('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(`exit ${code}`), { code: 'EXIT', exitCode: code, stderr }));
    });
  });
  return {
    pid: child.pid,
    result,
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    },
  };
};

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

/** Maps a failed run to the reason the card shows. */
function failureReason(error: unknown): UnavailableReason {
  if (error instanceof RunStopped) return error.reason;
  if (error instanceof SyntaxError) return 'cli-parse-failed';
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
