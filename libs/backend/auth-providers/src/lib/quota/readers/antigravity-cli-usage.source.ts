/**
 * Antigravity plan usage from `agy -p /usage` (issue 1459, TASK_2026_2302).
 *
 * Quota is read through the official CLI command.
 *
 * Guarded so it never bills more than one model turn per process:
 * - argument array, no shell (a shell or MSYS rewrites `/usage` into a path
 *   and the text reaches the model), stdin ignored, a fresh empty private
 *   temporary working directory, an allow-listed environment without API
 *   keys (the reading must be the signed-in agy account's);
 * - `--output-format json`, `--print-timeout`, and the cheapest model in case
 *   a future agy sends `/usage` to a model;
 * - a reading counts only when agy exits 0 with `command.name === 'usage'`,
 *   `num_turns === 0` and every usage counter at 0;
 * - after every run that started a process, stdout is inspected whatever the
 *   exit code: a turn count above 0 or a non-zero counter trips a
 *   process-lifetime circuit breaker (billing proof);
 * - a run our timeout had to kill is not billing proof by itself (a slow
 *   start can cause it). It backs off with a growing delay, and only
 *   {@link ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS} kills in a row disable the
 *   source. A manual refresh can still try again, at most once per
 *   {@link ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS} after a run; a billing trip is final;
 *
 * Concurrent reads share one process (`runFallbackUsage`); a reading is
 * reused for {@link ANTIGRAVITY_CLI_CACHE_MS} and a failure backs off, so a
 * chat turn never starts its own `agy`.
 */
import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { z } from 'zod';
import { killProcessTree } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  PlanLimitStatusReason,
  PlanLimitWindow,
} from '@ptah-extension/shared';
import {
  invalidateFallbackUsage,
  runFallbackUsage,
  type FallbackExecutor,
  type FallbackReason,
  type FallbackStopCause,
} from './fallback-usage.runner';
import {
  FALLBACK_PARSE_BACKOFF_MS,
  FALLBACK_SHORT_BACKOFF_MS,
} from './fallback-usage.constants';
import { antigravityCliStoreOwnerKey } from '../provider-owner.resolver';
import {
  ANTIGRAVITY_PROFILE_OVERRIDE_VARS,
  antigravityAccountEvidence,
  antigravityUserHome,
  isTrustedAntigravityOverride,
} from '../antigravity-home';
import type {
  PlanUsageReader,
  PlanUsageReading,
} from './plan-usage-reader.types';
import {
  parseAntigravityUsageGroups,
  parseAntigravityUsageTsv,
} from './antigravity-usage.parser';

/** agy's own `--print-timeout`: agy ends a slow run by itself, with a clean exit. */
export const ANTIGRAVITY_CLI_PRINT_TIMEOUT_MS = 10_000;
/** Extra time after agy's own timeout before Ptah kills the process. */
export const ANTIGRAVITY_CLI_KILL_GRACE_MS = 3_000;
/**
 * The full time window one run gets, and the hard kill at its end. A probe
 * answers in 3-4 s, but app start can slow it down (file indexing, other
 * readers). The kill comes after agy's own 10 s timeout, never before it, so
 * a slow run ends by agy itself and a kill is the last resort.
 */
export const ANTIGRAVITY_CLI_TIMEOUT_MS =
  ANTIGRAVITY_CLI_PRINT_TIMEOUT_MS + ANTIGRAVITY_CLI_KILL_GRACE_MS;
/** Kills in a row (no completed run between them) that disable the source. */
export const ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS = 3;
/** Wait after the first and the second kill in a row. */
export const ANTIGRAVITY_CLI_KILL_BACKOFF_MS: readonly number[] = [
  30_000, 120_000,
];
/** Minimum time since the latest process start or close to accept a manual refresh. */
export const ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS = 10_000;
/**
 * How long one successful reading is reused. Kept short: agy exposes no
 * account identity to check, so after an agy account switch that the CLI
 * store does not show, the previous account's windows can show this long.
 * A manual refresh drops the cached reading and runs agy again, so it never
 * shows the older account's windows, also when that run fails. A refresh
 * inside {@link ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS} of the last run is paced
 * like a normal read and may still be served from the cache.
 */
export const ANTIGRAVITY_CLI_CACHE_MS = 60_000;
/** stdout kept per run; more is treated as a run that did not answer like `/usage`. */
export const ANTIGRAVITY_CLI_MAX_STDOUT_BYTES = 48 * 1024;
/**
 * The model passed with `/usage`. agy 1.5.14 answers `/usage` itself; the
 * model is only a guard in case a later build sends it to one. This id is
 * the one the 2026-11-22 probe ran with.
 */
export const ANTIGRAVITY_CLI_MODEL = 'gemini-4-hydrogen-low';
export const ANTIGRAVITY_CLI_ARGS: readonly string[] = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  '--print-timeout',
  `${ANTIGRAVITY_CLI_PRINT_TIMEOUT_MS / 1000}s`,
  '--model',
  ANTIGRAVITY_CLI_MODEL,
];

/**
 * Environment names agy may need: process basics, the profile and keyring
 * location, proxies and certificates. API keys and ADC variables are left
 * out on purpose: with them agy would read another credential's quota than
 * the signed-in account the card shows. Nothing else from Ptah's environment
 * (MCP endpoints, provider keys, session ids) reaches agy.
 *
 * Home-derived names are filtered again by {@link antigravityCliEnv}: being on
 * this list means agy may have the value, not that it gets the host's.
 */
const AGY_ENV_ALLOW = new Set([
  'path',
  'pathext',
  'systemroot',
  'systemdrive',
  'windir',
  'comspec',
  'temp',
  'tmp',
  'tmpdir',
  'userprofile',
  'appdata',
  'localappdata',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'homedrive',
  'homepath',
  'home',
  'user',
  'username',
  'userdomain',
  'logname',
  'computername',
  'os',
  'processor_architecture',
  'number_of_processors',
  'lang',
  'lc_all',
  'xdg_config_home',
  'xdg_data_home',
  'xdg_cache_home',
  'xdg_state_home',
  'xdg_runtime_dir',
  'dbus_session_bus_address',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'ssl_cert_file',
  'ssl_cert_dir',
  'antigravity_home',
]);

/**
 * The environment the agy child may see: the allow-listed host values, with
 * every home-derived location pinned to the one home this profile was read
 * from (issue #1795).
 *
 * agy resolves `~` from `USERPROFILE` on Windows and from `HOME` elsewhere, so
 * a profile that overrides only `HOME` would still hand it the developer's
 * real profile through `USERPROFILE`. Pinning both, plus `HOMEDRIVE`/
 * `HOMEPATH`, makes the child look where {@link antigravityProfileDir} looked.
 * Config/data directories outside the home are dropped rather than rewritten
 * (agy then falls back under the pinned home); the keyring transport
 * (`XDG_RUNTIME_DIR`, D-Bus) and the OS install locations (`APPDATA`,
 * `LOCALAPPDATA`) are not credentials and stay untouched.
 */
export function antigravityCliEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const scoped: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) =>
        value !== undefined && AGY_ENV_ALLOW.has(name.toLowerCase()),
    ),
  );
  // Only a named home is scoped: with none there is nothing to pin, and the
  // child keeps exactly the environment the caller passed (as before).
  if (!env['HOME']?.trim() && !env['USERPROFILE']?.trim()) return scoped;
  const home = antigravityUserHome(env, platform);
  // Remove every case variant before writing: on Windows `Home` and `HOME` are
  // one variable to the OS but two keys in a plain object.
  const pin = (name: string, value: string): void => {
    for (const key of Object.keys(scoped)) {
      if (key.toLowerCase() === name.toLowerCase()) delete scoped[key];
    }
    scoped[name] = value;
  };
  pin('HOME', home);
  if (platform === 'win32') {
    pin('USERPROFILE', home);
    // Only a drive-letter home has a drive and a path part; a UNC home has no
    // HOMEDRIVE, so leave any inherited pair alone rather than write nonsense.
    if (/^[A-Za-z]:/.test(home)) {
      pin('HOMEDRIVE', home.slice(0, 2));
      pin('HOMEPATH', home.slice(2) || '\\');
    }
  }
  for (const [name, value] of Object.entries(scoped)) {
    const folded = name.toLowerCase();
    if (
      ANTIGRAVITY_PROFILE_OVERRIDE_VARS.has(folded) &&
      value &&
      !isTrustedAntigravityOverride(home, value, platform, name)
    ) {
      delete scoped[name];
    }
  }
  return scoped;
}

/**
 * Executables to try. POSIX: `agy` on PATH. Windows: the first `agy.exe` on
 * PATH, then `%LOCALAPPDATA%\agy\bin\agy.exe`. A `.cmd`/`.bat` shim is
 * skipped: it needs a shell, and a shell is exactly what rewrites `/usage`.
 */
export function antigravityCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): readonly string[] {
  if (platform !== 'win32') return ['agy'];
  const variable = (name: string) =>
    Object.entries(env)
      .find(([key]) => key.toLowerCase() === name)?.[1]
      ?.trim() ?? '';
  const candidates: string[] = [];
  const onPath = variable('path')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
    .map((dir) => win32.join(dir, 'agy.exe'))
    .find((path) => exists(path));
  if (onPath) candidates.push(onPath);
  const localAppData = variable('localappdata');
  if (localAppData) {
    const installed = win32.join(localAppData, 'agy', 'bin', 'agy.exe');
    if (
      !candidates.some(
        (path) => path.toLowerCase() === installed.toLowerCase(),
      ) &&
      exists(installed)
    )
      candidates.push(installed);
  }
  return candidates;
}

/** What one run reports to the parser: its exit code and its stdout. */
const RunSchema = z.object({
  exitCode: z.number().nullable(),
  stdout: z.string(),
});
const TurnProofSchema = z
  .object({
    num_turns: z.literal(0),
    usage: z.record(z.string(), z.unknown()),
  })
  .passthrough();
const ReplySchema = z
  .object({
    response: z.string().optional(),
    command: z
      .object({ name: z.string(), data: z.unknown().optional() })
      .passthrough()
      .optional(),
    status: z.string().optional(),
    error: z
      .union([z.string(), z.object({ message: z.string() }).passthrough()])
      .optional(),
  })
  .passthrough();

type AgyFailureReason = Extract<
  PlanLimitStatusReason,
  'cli-exit-error' | 'cli-parse-failed' | 'cli-not-signed-in'
>;
export type AgyUsageOutput =
  | { readonly kind: 'windows'; readonly windows: PlanLimitWindow[] }
  /** stdout shows a model turn or non-zero token counters. */
  | { readonly kind: 'billed' }
  | { readonly kind: 'failed'; readonly reason: AgyFailureReason };

function countersAllZero(value: unknown): boolean {
  if (typeof value === 'number') return value === 0;
  if (value !== null && typeof value === 'object')
    return Object.values(value).every(countersAllZero);
  return true;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A model turn or a non-zero usage counter in one agy JSON reply. */
function hasBillingEvidence(body: Record<string, unknown>): boolean {
  return (
    (typeof body['num_turns'] === 'number' && body['num_turns'] > 0) ||
    (plainObject(body['usage']) && !countersAllZero(body['usage']))
  );
}

/** True when the partial stdout of a killed run already shows billing evidence. */
export function killedRunShowsBilling(partialStdout: string): boolean {
  const body = lastJsonObject(partialStdout);
  return body !== undefined && hasBillingEvidence(body);
}

/** The last complete JSON object in `text`, so a banner line before it is tolerated. */
export function lastJsonObject(
  text: string,
): Record<string, unknown> | undefined {
  const end = text.lastIndexOf('}');
  for (
    let start = text.lastIndexOf('{', end);
    start >= 0;
    start = start === 0 ? -1 : text.lastIndexOf('{', start - 1)
  ) {
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (plainObject(value)) return value;
    } catch {
      // degradation-audit: optional-capability - a slice that is not one JSON object; an earlier brace may start it.
    }
  }
  return undefined;
}

/** agy's own JSON error naming a missing sign-in; stderr text never counts. */
function repliesNotSignedIn(reply: z.infer<typeof ReplySchema>): boolean {
  const text =
    typeof reply.error === 'string'
      ? reply.error
      : (reply.error?.message ?? '');
  return /not\s+(?:signed|logged)\s+in|sign[\s-]?in\s+required|login\s+required|unauthenticated/i.test(
    text,
  );
}

/**
 * Reads one run. Billing evidence beats everything; a reading is accepted
 * only with exit 0 and the full no-turn proof.
 */
export function parseAgyUsageOutput(
  run: string,
  observedAt: number,
): AgyUsageOutput {
  let parsedRun: z.infer<typeof RunSchema>;
  try {
    parsedRun = RunSchema.parse(JSON.parse(run));
  } catch {
    // degradation-audit: reported - an unreadable run record is returned as a parse failure and backs off.
    return { kind: 'failed', reason: 'cli-parse-failed' };
  }
  const { exitCode, stdout } = parsedRun;
  const fallback: AgyUsageOutput = {
    kind: 'failed',
    reason: exitCode === 0 ? 'cli-parse-failed' : 'cli-exit-error',
  };
  const body = lastJsonObject(stdout);
  if (!body) return fallback;
  if (hasBillingEvidence(body)) return { kind: 'billed' };
  if (!TurnProofSchema.safeParse(body).success) return fallback;
  const reply = ReplySchema.safeParse(body);
  if (!reply.success) return fallback;
  if (repliesNotSignedIn(reply.data))
    return { kind: 'failed', reason: 'cli-not-signed-in' };
  if (exitCode !== 0) return fallback;
  const { command, response } = reply.data;
  const windows = command
    ? command.name === 'usage'
      ? parseAntigravityUsageGroups(command.data, observedAt)
      : undefined
    : response !== undefined
      ? parseAntigravityUsageTsv(response, observedAt)
      : undefined;
  return windows ? { kind: 'windows', windows } : fallback;
}

type AgyChild = Pick<ChildProcess, 'pid' | 'stdout' | 'kill'> &
  Pick<EventEmitter, 'on' | 'once'>;
export type AgySpawn = (
  executable: string,
  args: string[],
  options: SpawnOptions,
) => AgyChild;

/**
 * The runner's process executor for agy. A run resolves with its exit code
 * and stdout whatever the exit code (so stdout is always inspected) and
 * rejects only when no process ran or stdout overflowed. `onKill` fires once
 * per run when a started process has to be killed; it gets the stdout read
 * so far, so the caller can look for billing evidence.
 */
export function createAntigravityCliExecutor(
  env: NodeJS.ProcessEnv,
  onKill: (partialStdout: string, cause?: FallbackStopCause) => void,
  spawnProcess: AgySpawn = spawn,
  killTree: (pid: number) => Promise<void> = (pid) =>
    killProcessTree(pid, 'SIGKILL'),
  onBillingEvidence?: () => void,
): FallbackExecutor {
  return {
    start(executable, args, cwd) {
      const child = spawnProcess(executable, [...args], {
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'ignore'],
        cwd,
        env,
      });
      const pid = child.pid;
      let exited = false;
      let closedFully = false;
      let stdout = '';
      let size = 0;
      let killReported = false;
      // A run stopped for too much output is a parse failure, not a slow run.
      let overflowed = false;
      const inspectBilling = (): void => {
        if (onBillingEvidence && killedRunShowsBilling(stdout))
          onBillingEvidence();
      };
      const reportKill = (cause?: FallbackStopCause): void => {
        inspectBilling();
        if (killReported || overflowed) return;
        killReported = true;
        onKill(stdout, cause);
      };
      const result = new Promise<string>((resolve, reject) => {
        child.stdout?.on('data', (chunk: Buffer) => {
          const remaining = ANTIGRAVITY_CLI_MAX_STDOUT_BYTES - size;
          if (remaining > 0)
            stdout += chunk.subarray(0, remaining).toString('utf8');
          size += Math.min(chunk.length, remaining);
          if (chunk.length > remaining) {
            overflowed = true;
            reject(new Error('output-cap'));
          }
        });
        child.on('error', reject);
        child.on('close', (code: number | null) => {
          inspectBilling();
          resolve(JSON.stringify({ exitCode: code, stdout }));
        });
      });
      child.once('exit', () => {
        exited = true;
      });
      const closed = new Promise<void>((resolve) =>
        child.once('close', () => {
          exited = true;
          closedFully = true;
          resolve();
        }),
      );
      // A spawn that failed (agy not found) has no pid and never ran: no kill counts.
      return {
        pid,
        result,
        closed,
        exited: () => exited,
        isClosed: () => closedFully,
        kill: (cause) => {
          if (pid) reportKill(cause);
          child.kill();
        },
        killTree: async (cause) => {
          if (!pid) return;
          reportKill(cause);
          await killTree(pid);
        },
      };
    },
  };
}

const productionCwd = {
  create: () => mkdtemp(join(tmpdir(), 'ptah-agy-usage-')),
  remove: (cwd: string) => rm(cwd, { recursive: true, force: true }),
};

/**
 * Process-lifetime circuit breaker: the cause it tripped on, once tripped.
 * `billed` is final. `killed` (repeated kills) ends only on a manual refresh
 * that reads a good answer.
 */
let disabledBy: 'billed' | 'killed' | undefined;
/**
 * State of agy runs, shared by every owner: agy has one signed-in account per
 * process, so one run history is enough.
 * Kills in a row, without a completed run between them:
 */
let killStreak = 0;
/** Number of kills seen; a change during a read shows that the read ended in a kill. */
let killsSeen = 0;
/** No new run before this instant after a kill without billing evidence. Set by the kill, so it holds whoever waited for the run. */
let killRetryAt = 0;
/** When the last agy process started or ended; paces manual refreshes. */
let lastRunAt = 0;
/** Failure backoff for each CLI store. */
const backoff = new Map<
  string,
  { readonly until: number; readonly reading: AntigravityUsageReading }
>();

interface StoreRead {
  readonly controller: AbortController;
  readonly refresh: boolean;
  readonly promise: Promise<AntigravityUsageReading>;
  waiters: number;
}

// The active read's identity is also its store generation.
const storeReads = new Map<string, StoreRead>();

export function resetAntigravityCliUsageForTests(): void {
  disabledBy = undefined;
  killStreak = 0;
  killsSeen = 0;
  killRetryAt = 0;
  lastRunAt = 0;
  backoff.clear();
  storeReads.clear();
}

export interface AntigravityCliUsageOptions {
  readonly ownerKey: string;
  /** A manual refresh: may start a run through a kill backoff or a kill-disable. */
  readonly refresh?: boolean;
  readonly onRefreshInvalidated?: () => void;
  /**
   * Ends this caller's wait when its owner goes away. The run stops if no
   * other caller is waiting.
   */
  readonly runSignal?: AbortSignal;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly env?: NodeJS.ProcessEnv;
  /** File check for the profile's account material; defaults to `fs.existsSync`. */
  readonly exists?: (path: string) => boolean;
  readonly executables?: readonly string[];
  readonly spawnProcess?: AgySpawn;
  readonly killTree?: (pid: number) => Promise<void>;
  readonly temporaryCwd?: {
    create(): Promise<string>;
    remove(cwd: string): Promise<void>;
  };
}

type CliCause = FallbackReason | 'cli-guard-rejected' | 'cli-disabled';

type AntigravityUsageReading = PlanUsageReading & {
  readonly sourceFailures?: readonly {
    readonly source: 'cli-command';
    readonly reason: PlanLimitStatusReason;
    readonly cause: CliCause;
  }[];
};

function cliFailure(
  reason: PlanLimitStatusReason,
  cause: CliCause,
): AntigravityUsageReading {
  return {
    status: 'service-unavailable',
    statusReason: reason,
    windowSetEstablished: false,
    windows: [],
    sourceFailures: [{ source: 'cli-command', reason, cause }],
  };
}

function noUsageSourceReading(
  reason: PlanLimitStatusReason,
  cause: CliCause,
): AntigravityUsageReading {
  return {
    status: 'no-usage-source',
    statusReason: reason,
    windowSetEstablished: false,
    windows: [],
    sourceFailures: [{ source: 'cli-command', reason, cause }],
  };
}

function runnerFailure(reason: FallbackReason): AntigravityUsageReading {
  // The runner's stderr sign-in guess never reaches the user: only the
  // CLI JSON reply may say "not signed in".
  const shown =
    reason === 'cli-busy'
      ? 'cli-unavailable'
      : reason === 'cli-not-signed-in'
        ? 'cli-exit-error'
        : reason;
  return cliFailure(shown, reason);
}

function trip(cause: 'billed', logger: Logger | undefined): void {
  if (disabledBy === 'billed') return;
  disabledBy = cause;
  logger?.warn(
    '[PlanUsage] agy /usage run showed a model turn; CLI usage source disabled until restart',
    {
      providerId: 'antigravity',
      cause,
    },
  );
}

/**
 * A kill is not billing proof by itself: app start can make a run slow.
 * Without billing evidence the kill backs off and counts; the source stops
 * only after {@link ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS} kills in a row.
 */
function recordKill(logger: Logger | undefined, now: () => number): void {
  if (disabledBy === 'billed') return;
  killStreak += 1;
  killsSeen += 1;
  killRetryAt = now() + killBackoffMs();
  if (killStreak >= ANTIGRAVITY_CLI_MAX_CONSECUTIVE_KILLS) {
    disabledBy ??= 'killed';
    // A kill has no stdout to inspect when agy prints its JSON only at the end,
    // so a model turn could have run unseen. Log it for the record.
    logger?.warn(
      '[PlanUsage] agy /usage run killed repeatedly; CLI usage source disabled until a manual refresh succeeds',
      {
        providerId: 'antigravity',
        kills: killStreak,
      },
    );
    return;
  }
  logger?.warn(
    '[PlanUsage] agy /usage run killed without billing evidence; will retry after a delay',
    {
      providerId: 'antigravity',
      kills: killStreak,
      retryAfterMs: killBackoffMs(),
    },
  );
}

function killBackoffMs(): number {
  const steps = ANTIGRAVITY_CLI_KILL_BACKOFF_MS;
  return (
    steps[Math.min(Math.max(killStreak, 1), steps.length) - 1] ??
    FALLBACK_SHORT_BACKOFF_MS
  );
}

function backoffFor(reading: AntigravityUsageReading): number {
  return reading.statusReason === 'cli-parse-failed'
    ? FALLBACK_PARSE_BACKOFF_MS
    : FALLBACK_SHORT_BACKOFF_MS;
}

const disabledReading = (): AntigravityUsageReading =>
  cliFailure('cli-unavailable', 'cli-disabled');
/** A read refused inside the kill backoff; it may run again at {@link killRetryAt}. */
const killBackoffReading = (): AntigravityUsageReading => ({
  ...cliFailure('cli-timeout', 'cli-timeout'),
  retryAfter: killRetryAt,
});

/** Retire all process-local evidence for a signed-out store. */
export function retireAntigravityCliUsage(key: string): void {
  invalidateFallbackUsage('antigravity', key);
  backoff.delete(key);
  const flight = storeReads.get(key);
  storeReads.delete(key);
  flight?.controller.abort();
}

/** One guarded `/usage` read for the active CLI store. */
export async function readAntigravityCliUsage(
  signal: AbortSignal | undefined,
  options: AntigravityCliUsageOptions,
): Promise<AntigravityUsageReading> {
  const now = options.now ?? Date.now;
  const key = options.ownerKey;
  const waitSignal =
    signal && options.runSignal
      ? AbortSignal.any([signal, options.runSignal])
      : (signal ?? options.runSignal);
  const unavailable = () => runnerFailure('cli-unavailable');
  if (waitSignal?.aborted) return unavailable();
  const env = { ...(options.env ?? process.env) };
  // When local account material is absent, retire any earlier cached reading
  // or backoff and report signed-out immediately without probing the keyring.
  if (antigravityAccountEvidence(env, options.exists) !== 'present') {
    retireAntigravityCliUsage(key);
    options.onRefreshInvalidated?.();
    return noUsageSourceReading('cli-not-signed-in', 'cli-not-signed-in');
  }
  if (disabledBy === 'billed') return disabledReading();

  const previous = storeReads.get(key);
  const mayRetry =
    options.refresh === true &&
    !previous?.refresh &&
    now() - lastRunAt >= ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS;
  if (!mayRetry && previous && !previous.controller.signal.aborted) {
    return waitForStoreRead(previous, waitSignal);
  }
  if (disabledBy === 'killed' && !mayRetry) return disabledReading();
  if (killRetryAt > now() && !mayRetry) return killBackoffReading();
  const held = backoff.get(key);
  if (held && held.until > now() && !mayRetry)
    return { ...held.reading, retryAfter: held.until };

  const controller = new AbortController();
  const isCurrentGeneration = () => storeReads.get(key) === flight;
  const promise = Promise.resolve()
    .then(async () => {
      // The runner holds its source slot until the previous child settles.
      if (previous) await Promise.allSettled([previous.promise]);
      if (!isCurrentGeneration() || controller.signal.aborted)
        return unavailable();
      const killsBefore = killsSeen;
      const { cancelled, ...reading } = await readOnce(
        controller.signal,
        { ...options, env },
        now,
        mayRetry,
        isCurrentGeneration,
      );
      if (antigravityAccountEvidence(env, options.exists) !== 'present') {
        retireAntigravityCliUsage(key);
        return noUsageSourceReading('cli-not-signed-in', 'cli-not-signed-in');
      }
      if (!isCurrentGeneration()) return unavailable();
      if (cancelled || controller.signal.aborted) return reading;
      const cause = reading.sourceFailures?.[0]?.cause;
      if (
        reading.status === 'available' ||
        cause === 'cli-disabled' ||
        cause === 'cli-busy' ||
        killsSeen !== killsBefore
      ) {
        backoff.delete(key);
        // A kill without billing evidence waits for its kill backoff; a disabled source has no retry instant.
        return killsSeen !== killsBefore && !disabledBy && killRetryAt > now()
          ? { ...reading, retryAfter: killRetryAt }
          : reading;
      }
      const until = now() + backoffFor(reading);
      backoff.set(key, { until, reading });
      return { ...reading, retryAfter: until };
    })
    .finally(() => {
      if (isCurrentGeneration()) storeReads.delete(key);
    });
  const flight: StoreRead = {
    controller,
    refresh: mayRetry,
    promise,
    waiters: 0,
  };
  storeReads.set(key, flight);
  const waiting = waitForStoreRead(flight, waitSignal);
  if (mayRetry) {
    invalidateFallbackUsage('antigravity', key);
    backoff.delete(key);
    previous?.controller.abort();
    options.onRefreshInvalidated?.();
  }
  return waiting;
}

function waitForStoreRead(
  flight: StoreRead,
  signal: AbortSignal | undefined,
): Promise<AntigravityUsageReading> {
  flight.waiters += 1;
  if (!signal) return flight.promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      flight.waiters -= 1;
      if (flight.waiters === 0) flight.controller.abort();
      else resolve(runnerFailure('cli-unavailable'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void flight.promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function readOnce(
  runSignal: AbortSignal,
  options: AntigravityCliUsageOptions,
  now: () => number,
  mayRetry: boolean,
  isCurrentGeneration: () => boolean,
): Promise<AntigravityUsageReading & { readonly cancelled?: true }> {
  const { logger } = options;
  const key = options.ownerKey;
  const blocked = (): boolean =>
    disabledBy === 'billed' || (disabledBy === 'killed' && !mayRetry);
  const env = options.env ?? process.env;
  // The OS keyring is shared by every profile of one OS user and no home
  // variable scopes it (TASK_2026_2444_0645 probe). A profile without its own
  // Antigravity account material therefore has no account to report, whatever
  // the keyring holds: answer "not signed in" instead of spending a run whose
  // answer would belong to the developer's real account (issue #1795).
  if (antigravityAccountEvidence(env, options.exists) !== 'present')
    return noUsageSourceReading('cli-not-signed-in', 'cli-not-signed-in');
  const executables = options.executables ?? antigravityCliCandidates(env);
  if (executables.length === 0)
    return cliFailure('cli-not-found', 'cli-not-found');
  const envForSpawn = antigravityCliEnv(env);
  const inner = createAntigravityCliExecutor(
    envForSpawn,
    (_stdout, cause) => {
      if (cause !== 'cancel' && isCurrentGeneration()) recordKill(logger, now);
    },
    options.spawnProcess,
    options.killTree,
    () => trip('billed', logger),
  );
  const executor: FallbackExecutor = {
    start: (executable, args, cwd) => {
      if (antigravityAccountEvidence(env, options.exists) !== 'present')
        throw new Error('cli-not-signed-in');
      // Revalidate overrides after asynchronous working-directory preparation.
      const checkedEnv = antigravityCliEnv(env);
      for (const name of Object.keys(envForSpawn)) {
        if (!(name in checkedEnv)) delete envForSpawn[name];
      }
      Object.assign(envForSpawn, checkedEnv);
      lastRunAt = now();
      const handle = inner.start(executable, args, cwd);
      // The refresh gap counts from the end of a run, not from its start.
      void handle.closed.then(() => {
        lastRunAt = now();
      });
      return handle;
    },
  };
  let failure: FallbackReason | undefined;
  for (const executable of executables) {
    if (runSignal.aborted)
      return { ...runnerFailure('cli-unavailable'), cancelled: true };
    if (blocked()) return disabledReading();
    if (killRetryAt > now() && !mayRetry) return killBackoffReading();
    const result = await runFallbackUsage({
      sourceId: 'antigravity',
      ownerKey: options.ownerKey,
      executable,
      version: 'usage-json-v3',
      accountFingerprint: options.ownerKey,
      args: ANTIGRAVITY_CLI_ARGS,
      executor,
      temporaryCwd: options.temporaryCwd ?? productionCwd,
      timeoutMs: ANTIGRAVITY_CLI_TIMEOUT_MS,
      deadline: now() + ANTIGRAVITY_CLI_TIMEOUT_MS,
      cacheMs: ANTIGRAVITY_CLI_CACHE_MS,
      // This source owns its failure backoff (kill backoff, refresh bypass).
      cacheFailures: false,
      // A parsed failure (agy error reply) is not a reading: the source backoff holds it, so a refresh can run again.
      cacheable: (output) => output.kind === 'windows',
      // Billing evidence remains actionable even after invalidation.
      parse: (run: string, observedAt: number) => {
        const parsed = parseAgyUsageOutput(run, observedAt);
        if (parsed.kind === 'billed') trip('billed', logger);
        else if (isCurrentGeneration() && !runSignal.aborted) {
          // A failed reply holds back the next run even when the caller that
          // started it stopped waiting.
          if (parsed.kind === 'failed') {
            const failed = cliFailure(parsed.reason, parsed.reason);
            backoff.set(key, {
              until: now() + backoffFor(failed),
              reading: failed,
            });
          }
          // A run that completed ends a series of kills; a good answer proves
          // the source works again. Done here, in the shared flight, so it
          // holds when the caller that started the run stopped waiting.
          killStreak = 0;
          killRetryAt = 0;
          // A good answer ends an older failure backoff, even when its caller left.
          if (parsed.kind === 'windows') backoff.delete(key);
          if (parsed.kind === 'windows' && disabledBy === 'killed')
            disabledBy = undefined;
        }
        return parsed;
      },
      runSignal,
      now,
      logger,
    });
    if (antigravityAccountEvidence(env, options.exists) !== 'present') {
      retireAntigravityCliUsage(key);
      return noUsageSourceReading('cli-not-signed-in', 'cli-not-signed-in');
    }
    if (result.ok) {
      const output = result.value;
      if (output.kind === 'billed') {
        trip('billed', logger);
        return cliFailure('cli-unavailable', 'cli-guard-rejected');
      }
      if (output.kind === 'failed') {
        return output.reason === 'cli-not-signed-in'
          ? noUsageSourceReading(output.reason, output.reason)
          : cliFailure(output.reason, output.reason);
      }
      return {
        status: 'available',
        fetchedAt: result.readAt,
        windowSetEstablished: true,
        windows: output.windows,
        source: 'cli-command',
        readAt: result.readAt,
      };
    }
    if (result.cancelled)
      return { ...runnerFailure(result.reason), cancelled: true };
    if (result.reason !== 'cli-not-found') return runnerFailure(result.reason);
    failure = result.reason;
  }
  return runnerFailure(failure ?? 'cli-not-found');
}

/**
 * Start the shared quota read before launching ACP, off the session's critical
 * path. Session teardown releases its wait. The last waiter stops the run
 * and its temporary directory is removed when the child closes.
 */
export function prewarmAntigravityCliUsage(
  logger?: Logger,
  signal?: AbortSignal,
): void {
  if (signal?.aborted) return;
  const ownerKey = antigravityCliStoreOwnerKey();
  void readAntigravityCliUsage(signal, { ownerKey, logger }).catch(
    (error: unknown) => {
      logger?.debug('[PlanUsage] Antigravity quota warmup failed', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    },
  );
}

export function createAntigravityCliUsageReader(
  logger: Logger,
  now: () => number = Date.now,
): PlanUsageReader {
  return async ({ target, signal, refresh, onRefreshInvalidated }) => {
    const ownerKey = antigravityCliStoreOwnerKey();
    if (
      target.ownerRef.providerId !== 'antigravity' ||
      target.ownerRef.identityKind !== 'cli-store' ||
      target.ownerRef.key !== ownerKey
    ) {
      return {
        status: 'service-unavailable',
        statusReason: 'account-unverified',
        windows: [],
        windowSetEstablished: false,
        sourceInvalid: true,
      };
    }
    const reading = await readAntigravityCliUsage(signal, {
      ownerKey,
      logger,
      now,
      refresh,
      onRefreshInvalidated,
    });
    for (const failure of reading.sourceFailures ?? []) {
      logger.debug('[PlanUsage] Antigravity usage source failed', failure);
    }
    return reading;
  };
}
