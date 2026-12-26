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
 * this reader, not by the shared fallback runner, so it takes none of the
 * runner's global slots.
 *
 * The spawn follows the sibling readers (Kimi, Antigravity): an absolute
 * executable found on PATH and no shell, a private temporary working folder,
 * an allowlisted environment, a detached process group on POSIX, and a
 * 64 KB output cap. A timeout, an output overflow or `disposeGrokPlanUsageRuns()`
 * kills the process tree (POSIX: the group; Windows: `taskkill /T`). A caller
 * that aborts ends only its own wait; the shared run continues for the others.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { killProcessTree } from '@ptah-extension/platform-core';
import type { PlanLimitStatusReason, PlanLimitWindow } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

export const GROK_PLAN_USAGE_TIMEOUT_MS = 10_000;
export const GROK_PLAN_USAGE_SUCCESS_TTL_MS = 60_000;
export const GROK_PLAN_USAGE_FAILURE_TTL_MS = 15_000;
export const GROK_PLAN_USAGE_MAX_OUTPUT_BYTES = 64 * 1024;
const WEEK_MINUTES = 10_080;
const MONTH_MINUTES = 43_200;

/**
 * `payAsYouGo.mode` values that stop use at the plan limit. None is known yet,
 * so a reported mode never blocks lanes; add a value here once the CLI names
 * one. An absent or unknown mode is treated as not blocking.
 */
const BLOCKING_PAY_AS_YOU_GO_MODES: ReadonlySet<string> = new Set();

/**
 * Environment names grok may need: process basics, the profile and config
 * home, proxies and certificates. Provider API keys are left out on purpose:
 * with one set, grok could read another credential's quota than the signed-in
 * login the card shows. A login that works only through such a key fails here.
 */
const GROK_ENV_ALLOW = new Set([
  'path', 'pathext', 'systemroot', 'systemdrive', 'windir', 'comspec',
  'temp', 'tmp', 'tmpdir', 'userprofile', 'appdata', 'localappdata',
  'programdata', 'programfiles', 'programfiles(x86)', 'homedrive', 'homepath',
  'home', 'user', 'username', 'userdomain', 'logname', 'computername', 'os',
  'processor_architecture', 'number_of_processors', 'lang', 'lc_all',
  'xdg_config_home', 'xdg_data_home', 'xdg_cache_home', 'xdg_state_home',
  'xdg_runtime_dir', 'dbus_session_bus_address',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'ssl_cert_file', 'ssl_cert_dir',
  'grok_home',
]);

export function grokCliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) =>
    value !== undefined && GROK_ENV_ALLOW.has(name.toLowerCase())));
}

/**
 * The grok executable as an absolute path, found on PATH. Relative PATH
 * entries are skipped so the run never depends on the working folder. On
 * Windows only `grok.exe` is used: a `.cmd` shim needs `cmd.exe`, and a shell
 * can run a `grok.cmd` placed in the working folder.
 */
export function grokExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const pathValue = Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  if (platform === 'win32') {
    return pathValue
      .split(';')
      .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
      .filter((dir) => win32.isAbsolute(dir))
      .map((dir) => win32.join(dir, 'grok.exe'))
      .find((path) => exists(path));
  }
  return pathValue
    .split(':')
    .filter((dir) => posix.isAbsolute(dir))
    .map((dir) => posix.join(dir, 'grok'))
    .find((path) => exists(path));
}

type UnavailableReason = Extract<
  PlanLimitStatusReason,
  'cli-unavailable' | 'cli-not-found' | 'cli-timeout' | 'cli-not-signed-in' | 'cli-parse-failed' | 'cli-exit-error'
>;

/** Per-run options: a private working folder, the allowlisted env, and the overflow stop. */
export interface GrokPlanRunOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Called once when stdout or stderr passes the output cap. The reader stops the run. */
  readonly onOverflow: () => void;
}

/** One spawned command. `result` settles with stdout, or rejects with the failure. */
export interface GrokPlanRun {
  readonly pid?: number;
  readonly result: Promise<string>;
  /** Settles when the direct child has closed. */
  readonly closed: Promise<void>;
  exited(): boolean;
  /** Kills the direct child only; the tree kill is done by the reader. */
  kill(): void;
}

export type GrokPlanRunner = (command: string, args: readonly string[], options: GrokPlanRunOptions) => GrokPlanRun;
export type GrokPlanTreeKill = (pid: number) => Promise<void>;
export type GrokSpawn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/** Dependencies of the reader. Each one defaults to the real process, folder, or PATH lookup. */
export interface GrokPlanUsageDeps {
  readonly runner?: GrokPlanRunner;
  readonly treeKill?: GrokPlanTreeKill;
  readonly resolveExecutable?: () => string | undefined;
  readonly env?: NodeJS.ProcessEnv;
  readonly tempDir?: { create(): string; remove(dir: string): Promise<void> };
}

interface CacheEntry {
  readonly until: number;
  readonly reading: PlanUsageReading;
}

/** Settles a run's wait with a known reason; the process is stopped by the reader. */
class RunStopped extends Error {
  constructor(readonly reason: UnavailableReason) {
    super(reason);
    this.name = 'RunStopped';
  }
}

interface LiveRun {
  run?: GrokPlanRun;
  readonly treeKill: GrokPlanTreeKill;
  readonly stop: (error: RunStopped) => void;
  stopping?: Promise<void>;
}

/** Every run that is still going, across all readers. Kept until its kill is complete. */
const liveRuns = new Set<LiveRun>();

/** Ends every live Grok usage run and waits until each process tree is killed. */
export async function disposeGrokPlanUsageRuns(): Promise<void> {
  await Promise.all([...liveRuns].map((live) => stopRun(live, new RunStopped('cli-unavailable'))));
}

const defaultTempDir = {
  create: () => mkdtempSync(join(tmpdir(), 'ptah-grok-usage-')),
  remove: (dir: string) => rm(dir, { recursive: true, force: true }),
};

export function createGrokPlanUsageReader(
  logger: Logger,
  now: () => number = Date.now,
  deps: GrokPlanUsageDeps = {},
): PlanUsageReader {
  const runner = deps.runner ?? createGrokPlanRunner();
  const treeKill = deps.treeKill ?? ((pid: number) => killProcessTree(pid, 'SIGKILL'));
  const resolveExecutable = deps.resolveExecutable ?? (() => grokExecutable());
  const env = deps.env ?? process.env;
  const tempDir = deps.tempDir ?? defaultTempDir;
  let cached: CacheEntry | undefined;
  let inflight: Promise<PlanUsageReading> | undefined;

  const load = async (): Promise<PlanUsageReading> => {
    const executable = resolveExecutable();
    if (!executable) return unavailable('cli-not-found');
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
    const live: LiveRun = { treeKill, stop };
    liveRuns.add(live);
    let cwd: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      cwd = tempDir.create();
      const run = runner(executable, ['usage', '--json'], {
        cwd,
        env: grokCliEnv(env),
        onOverflow: () => {
          void stopRun(live, new RunStopped('cli-parse-failed'));
        },
      });
      live.run = run;
      timer = setTimeout(() => {
        void stopRun(live, new RunStopped('cli-timeout'));
      }, GROK_PLAN_USAGE_TIMEOUT_MS);
      timer.unref?.();
      const stdout = await Promise.race([run.result, stopped]);
      return toReading(RawSchema.safeParse(JSON.parse(stdout)), now(), logger);
    } catch (error: unknown) {
      const reason = failureReason(error);
      return reason === 'cli-not-signed-in' ? noUsageSource(reason) : unavailable(reason);
    } finally {
      if (timer) clearTimeout(timer);
      // A run that is being killed leaves liveRuns when its kill completes.
      if (!live.stopping) liveRuns.delete(live);
      if (cwd) void removeWhenClosed(live.run?.closed, cwd, tempDir.remove);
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

/** Stops a run once: rejects its wait, then kills the tree and the direct child. */
function stopRun(live: LiveRun, error: RunStopped): Promise<void> {
  live.stop(error);
  live.stopping ??= killRun(live);
  return live.stopping;
}

async function killRun(live: LiveRun): Promise<void> {
  const run = live.run;
  try {
    // A process that already exited may have had its pid reused: never tree-kill it.
    if (run && run.pid !== undefined && !run.exited()) await live.treeKill(run.pid);
  } catch (_error: unknown) {
    // degradation-audit: optional-capability - the direct child kill below still runs.
  } finally {
    run?.kill();
    liveRuns.delete(live);
  }
}

/** Removes the private working folder once its process has closed. */
async function removeWhenClosed(
  closed: Promise<void> | undefined,
  dir: string,
  remove: (dir: string) => Promise<void>,
): Promise<void> {
  await closed;
  try {
    await remove(dir);
  } catch (_error: unknown) {
    // degradation-audit: optional-capability - a folder that cannot be removed is left for the OS to clean up.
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

/** The spawn options shared by every grok run. POSIX runs in its own group so the group can be killed. */
export function grokSpawnOptions(
  cwd: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): SpawnOptions {
  return {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  };
}

/** Collects a stream up to the output cap. Returns the decoded text; `onOverflow` fires once. */
function capped(stream: Readable | null, onOverflow: () => void): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  let overflowed = false;
  stream?.on('data', (chunk: Buffer) => {
    if (overflowed) return;
    size += chunk.length;
    if (size > GROK_PLAN_USAGE_MAX_OUTPUT_BYTES) {
      overflowed = true;
      onOverflow();
      return;
    }
    chunks.push(chunk);
  });
  return () => Buffer.concat(chunks).toString('utf8');
}

/** The runner that spawns grok. `spawnProcess` and `platform` are injectable for tests. */
export function createGrokPlanRunner(
  spawnProcess: GrokSpawn = spawn,
  platform: NodeJS.Platform = process.platform,
): GrokPlanRunner {
  return (executable, args, options) => {
    const child = spawnProcess(executable, [...args], grokSpawnOptions(options.cwd, options.env, platform));
    let exited = false;
    let resolveResult!: (stdout: string) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<string>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const overflow = (): void => {
      rejectResult(new RunStopped('cli-parse-failed'));
      options.onOverflow();
    };
    const stdout = capped(child.stdout, overflow);
    const stderr = capped(child.stderr, overflow);
    child.once('exit', () => {
      exited = true;
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      rejectResult(Object.assign(error, { stderr: stderr() }));
      resolveClosed();
    });
    child.once('close', (code: number | null) => {
      exited = true;
      if (code === 0) resolveResult(stdout());
      else rejectResult(Object.assign(new Error(`exit ${code}`), { code: 'EXIT', exitCode: code, stderr: stderr() }));
      resolveClosed();
    });
    return {
      pid: child.pid,
      result,
      closed,
      exited: () => exited,
      kill: () => {
        if (!exited) child.kill('SIGKILL');
      },
    };
  };
}

/** The JSON status values that mean signed out. Any other status is a failure. */
const SIGNED_OUT_STATUS = /^(not[-_ ]?signed[-_ ]?in|signed[-_ ]?out|login[-_ ]?required|auth[-_ ]?required|unauthenticated)$/i;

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
    // A signed-out CLI has no plan window to read: it is an absence of usage
    // source, not a failure, so lane routing does not penalise it.
    if (SIGNED_OUT_STATUS.test(value.status)) return noUsageSource('cli-not-signed-in');
    return unavailable('cli-exit-error');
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
  const stderr =
    typeof error === 'object' && error !== null ? (error as { stderr?: unknown }).stderr : undefined;
  // A signed-out grok exits 1 with "Error: Not signed in" on stderr and no JSON.
  if (typeof stderr === 'string' && /not signed in/i.test(stderr)) return 'cli-not-signed-in';
  if (typeof stderr === 'string' && /not recognized|not found|cannot find/i.test(stderr)) {
    return 'cli-not-found';
  }
  return 'cli-exit-error';
}

type RawUsage = z.infer<typeof RawSchema>;

const RawSchema = z
  .object({
    status: z.string(),
    period: z.string().optional(),
    usedPercent: z.number().finite().optional(),
    resetsAt: z.string().nullish(),
    payAsYouGo: z.object({ mode: z.string().optional() }).passthrough().nullish(),
  })
  .passthrough();

function unavailable(statusReason: UnavailableReason): PlanUsageReading {
  return {
    status: 'service-unavailable',
    statusReason,
    windowSetEstablished: false,
    windows: [],
  };
}

/** A signed-out CLI: no usage source for this account, with the sign-in reason kept for the card. */
function noUsageSource(statusReason: 'cli-not-signed-in'): PlanUsageReading {
  return {
    status: 'no-usage-source',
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
