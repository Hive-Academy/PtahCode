/**
 * Kimi Code plan usage from the official `kimi web --json` loopback server
 * (TASK_2026_2380).
 *
 * One read:
 * 1. pick a free loopback port and spawn `kimi web --json --port <port>`
 *    (argument array, no shell — never `-p`/`--print`, which would bill a
 *    model turn; stdin ignored, a fresh empty private temporary working
 *    directory, an allow-listed environment without provider keys so the
 *    reading is the signed-in CLI account's);
 * 2. wait for the single ready JSON line on stdout
 *    (`{origin, ws_url, token, ...}`);
 * 3. `GET {origin}/api/v1/oauth/usage` with the bearer token — a documented
 *    Server API route that runs no prompt, so there is no billing risk to
 *    guard against (unlike `agy -p /usage`, no circuit breaker);
 * 4. always attempt `POST {origin}/api/v1/shutdown` with the bearer token
 *    (live-verified: the route answers 401 without it) before resolving;
 *    `runFallbackUsage`'s own `stopRun()`/`killTree` backstops a server that
 *    stays up.
 *
 * The token lives only inside the executor: it is never resolved into the
 * result string, never thrown with, and never logged.
 *
 * Concurrency, the success cache and failure backoff come from
 * `runFallbackUsage`; this file adds no second cache or single-flight layer.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { z } from 'zod';
import { killProcessTree } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SLOW_LIMIT_LOOKUP_DEADLINE_MS,
  type PlanLimitStatusReason,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import {
  runFallbackUsage,
  type FallbackExecutor,
  type FallbackReason,
} from './fallback-usage.runner';
import { kimiCliStoreOwnerKey } from '../provider-owner.resolver';
import type { PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

/**
 * The full time window one read gets: a cold `kimi.exe` start plus the two
 * loopback HTTP round trips, short enough that the 12 s slow-lane lookup
 * deadline still covers it.
 */
export const KIMI_CLI_TIMEOUT_MS = 8_000;
/**
 * Window for reads until the first success in this process: the Python
 * server's first start at app launch is slower. Clamped one second inside
 * the 12 s slow-lane lookup deadline, so the snapshot read still sees the
 * runner's own `cli-timeout` (and its retry instant) instead of an abort.
 */
export const KIMI_CLI_COLD_TIMEOUT_MS = Math.min(15_000, SLOW_LIMIT_LOOKUP_DEADLINE_MS - 1_000);
/** Bound on the usage request itself, inside the overall window. */
export const KIMI_CLI_USAGE_HTTP_TIMEOUT_MS = 6_000;
/** Bound on the best-effort shutdown request. */
export const KIMI_CLI_SHUTDOWN_HTTP_TIMEOUT_MS = 2_000;
/** stdout kept while waiting for the ready line; more is a parse failure. */
export const KIMI_CLI_MAX_STDOUT_BYTES = 48 * 1024;
const KIMI_CLI_MAX_HTTP_BYTES = KIMI_CLI_MAX_STDOUT_BYTES;

/**
 * The only arguments this source ever passes. `web --json` starts the
 * loopback server with an ephemeral token (and implies `--no-open`); no code
 * path may add `-p`/`--print`, which would send a prompt and bill a turn.
 */
export function kimiCliArgs(port: number): readonly string[] {
  return ['web', '--json', '--port', String(port)];
}

/**
 * Environment names kimi may need: process basics, the profile and config
 * location, proxies and certificates. Provider keys (`KIMI_API_KEY`,
 * `MOONSHOT_API_KEY`, ...) are left out on purpose: with them the server
 * could answer for another credential than the signed-in account the card
 * shows. `KIMI_CODE_HOME` is honoured (verified against the installed CLI)
 * so a custom config home is read from the same account.
 */
const KIMI_ENV_ALLOW = new Set([
  'path', 'pathext', 'systemroot', 'systemdrive', 'windir', 'comspec',
  'temp', 'tmp', 'tmpdir', 'userprofile', 'appdata', 'localappdata',
  'programdata', 'programfiles', 'programfiles(x86)', 'homedrive', 'homepath',
  'home', 'user', 'username', 'userdomain', 'logname', 'computername', 'os',
  'processor_architecture', 'number_of_processors', 'lang', 'lc_all',
  'xdg_config_home', 'xdg_data_home', 'xdg_cache_home', 'xdg_state_home',
  'xdg_runtime_dir', 'dbus_session_bus_address',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'ssl_cert_file', 'ssl_cert_dir',
  'kimi_code_home',
]);

export function kimiCliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) =>
    value !== undefined && KIMI_ENV_ALLOW.has(name.toLowerCase())));
}

/**
 * Executables to try. POSIX: the first `kimi` on PATH (resolved to an
 * absolute path so a relative PATH entry survives the runner's later `cwd`
 * change), then bare `kimi` as an OS-resolved fallback, then the installer
 * binary. Windows: the same for `kimi.exe` on PATH, then
 * `%USERPROFILE%\.kimi-code\bin\kimi.exe` (the install location). A
 * `.cmd`/`.bat` shim is skipped: it needs a shell.
 */
export function kimiCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
  cwd: string = process.cwd(),
): readonly string[] {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toLowerCase() === name)?.[1]?.trim() ?? '';
  if (platform !== 'win32') {
    const onPath = variable('path').split(':').map((dir) => dir.trim()).filter(Boolean)
      .map((dir) => posix.join(posix.isAbsolute(dir) ? dir : posix.resolve(cwd, dir), 'kimi'))
      .find((path) => exists(path));
    const installed = join(homedir(), '.kimi-code', 'bin', 'kimi');
    const candidates = [onPath ?? 'kimi'];
    if (installed !== onPath && exists(installed)) candidates.push(installed);
    return candidates;
  }
  const candidates: string[] = [];
  const onPath = variable('path').split(';').map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
    .map((dir) => win32.join(win32.isAbsolute(dir) ? dir : win32.resolve(cwd, dir), 'kimi.exe'))
    .find((path) => exists(path));
  if (onPath) candidates.push(onPath);
  const profile = variable('userprofile') || homedir();
  if (profile) {
    const installed = win32.join(profile, '.kimi-code', 'bin', 'kimi.exe');
    if (!candidates.some((path) => path.toLowerCase() === installed.toLowerCase()) && exists(installed))
      candidates.push(installed);
  }
  return candidates;
}

/** A free loopback port for one server run; closed again before the spawn. */
export function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free loopback port'))));
    });
  });
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const ReadyLineSchema = z.object({ origin: z.string(), token: z.string() }).passthrough();

/**
 * The ready line of `kimi web --json`: one JSON object with a loopback HTTP
 * `origin` and a non-empty `token`. Anything else (a banner, a log line,
 * another JSON shape) is not the ready line; the line itself is never
 * logged — it carries the token.
 */
export function parseKimiReadyLine(
  line: string,
  port: number,
): { readonly origin: string; readonly token: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    // degradation-audit: reported - an unparseable candidate line is skipped; a server that
    // never prints a valid ready line is reported as bad-ready-line once the stream closes.
    return undefined;
  }
  const parsed = ReadyLineSchema.safeParse(value);
  if (!parsed.success || parsed.data.token.length === 0) return undefined;
  let url: URL;
  try {
    url = new URL(parsed.data.origin);
  } catch {
    // degradation-audit: reported - an unparseable origin is skipped; a server that never
    // prints a valid ready line is reported as bad-ready-line once the stream closes.
    return undefined;
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.port !== String(port) ||
    (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username || url.password) {
    return undefined;
  }
  return { origin: url.origin, token: parsed.data.token };
}

/** What one run reports to the parser; the token is never part of it. */
const EnvelopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('usage'), status: z.number().int(), body: z.string() }),
  z.object({ kind: z.literal('no-ready-line') }),
  z.object({ kind: z.literal('bad-ready-line') }),
  z.object({ kind: z.literal('fetch-failed') }),
]);

const UsageEntrySchema = z.object({
  usedRatio: z.number().finite(),
  resetAt: z.string().optional(),
}).passthrough();
const UsageBodySchema = z.object({
  code: z.number(),
  data: z.object({
    kind: z.string(),
    quota: z.object({
      usages: z.record(z.string(), UsageEntrySchema).optional(),
    }).passthrough().optional(),
  }).passthrough(),
}).passthrough();

/** `limit5h`/`limit7d`/`monthTotal`/`monthCode`, in a stable display order. */
const WINDOW_DEFINITIONS = [
  ['limit5h', { key: 'five_hour', kind: 'five_hour', label: '5 Hour', durationMins: 300 }],
  ['limit7d', { key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080 }],
  ['monthTotal', { key: 'monthly', kind: 'monthly', label: 'Monthly' }],
  ['monthCode', { key: 'other:monthCode', kind: 'other', label: 'Monthly (Code)' }],
] as const;

function kimiWindows(
  usages: Readonly<Record<string, z.infer<typeof UsageEntrySchema>>>,
  observedAt: number,
): PlanLimitWindow[] {
  const windows: PlanLimitWindow[] = [];
  const monthly = usages['monthTotal'];
  for (const [sourceKey, definition] of WINDOW_DEFINITIONS) {
    const entry = usages[sourceKey];
    if (!entry) continue;
    const percent = Math.round(Math.min(1, Math.max(0, entry.usedRatio)) * 1000) / 10;
    const resetsAt = Date.parse(entry.resetAt ?? '');
    // Kimi can report the same monthly quota under both keys.
    if (sourceKey === 'monthCode' && monthly?.usedRatio === entry.usedRatio &&
      (monthly.resetAt === entry.resetAt || resetsAt === Date.parse(monthly.resetAt ?? ''))) continue;
    windows.push({
      key: definition.key,
      kind: definition.kind,
      label: definition.label,
      ...('durationMins' in definition && { durationMins: definition.durationMins }),
      used: { kind: 'percent', percent },
      usedSource: 'provider-api',
      usedObservedAt: observedAt,
      ...(Number.isFinite(resetsAt) && { resetsAt, resetSource: 'provider-api' }),
      observedAt,
    });
  }
  return windows;
}

export type KimiUsageOutput =
  | { readonly kind: 'windows'; readonly windows: PlanLimitWindow[] }
  | { readonly kind: 'failed'; readonly reason: Extract<PlanLimitStatusReason,
      'cli-parse-failed' | 'cli-exit-error' | 'cli-not-signed-in' | 'cli-unavailable'> }
  /** The installed CLI has no usable `web --json` usage route. */
  | { readonly kind: 'unsupported' };

/**
 * Reads one run's envelope. `data.kind === 'error'` is the CLI saying it has
 * no signed-in usage to report; a 404 on the documented route (or a server
 * that never prints a ready line) means the installed version cannot serve
 * this source.
 */
export function parseKimiUsageOutput(output: string, observedAt: number): KimiUsageOutput | undefined {
  let envelopeJson: unknown;
  try {
    envelopeJson = JSON.parse(output);
  } catch {
    // degradation-audit: reported - the caller maps an undefined parse result to
    // cli-parse-failed and returns it as the reading's status.
    return undefined;
  }
  const envelope = EnvelopeSchema.safeParse(envelopeJson);
  if (!envelope.success) return undefined;
  const value = envelope.data;
  switch (value.kind) {
    case 'no-ready-line':
      return { kind: 'unsupported' };
    case 'bad-ready-line':
      return { kind: 'failed', reason: 'cli-parse-failed' };
    case 'fetch-failed':
      return { kind: 'failed', reason: 'cli-unavailable' };
    case 'usage':
      break;
  }
  if (value.status === 404) return { kind: 'unsupported' };
  if (value.status !== 200) return { kind: 'failed', reason: 'cli-exit-error' };
  let bodyJson: unknown;
  try {
    bodyJson = JSON.parse(value.body);
  } catch {
    return { kind: 'failed', reason: 'cli-parse-failed' };
  }
  const body = UsageBodySchema.safeParse(bodyJson);
  if (!body.success) return { kind: 'failed', reason: 'cli-parse-failed' };
  if (body.data.data.kind === 'error') return { kind: 'failed', reason: 'cli-not-signed-in' };
  const usages = body.data.data.quota?.usages;
  if (body.data.data.kind !== 'ok' || body.data.code !== 0 || !usages) {
    return { kind: 'failed', reason: 'cli-parse-failed' };
  }
  return { kind: 'windows', windows: kimiWindows(usages, observedAt) };
}

type KimiChild = Pick<ChildProcess, 'pid' | 'stdout' | 'kill'> & Pick<EventEmitter, 'on' | 'once'>;
export type KimiSpawn = (executable: string, args: string[], options: SpawnOptions) => KimiChild;
type FetchLike = typeof fetch;

export interface KimiCliExecutorOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly fetchFn?: FetchLike;
  readonly spawnProcess?: KimiSpawn;
  readonly killTree?: (pid: number) => Promise<void>;
}

async function readUsageBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const decoder = new TextDecoder();
  let body = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > KIMI_CLI_MAX_HTTP_BYTES) {
        // degradation-audit: optional-capability - a failed stream cancel still lets the
        // byte-limit error below propagate and the runner's own timeout/kill clean up.
        await reader.cancel().catch(() => undefined);
        throw new Error('usage response exceeds byte limit');
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * The shutdown request, fired after the usage answer is already in hand. It
 * must never hold back that answer: the runner's own deadline races the
 * whole run as one unit, so a shutdown that takes too long would otherwise
 * make a successful read look like a `cli-timeout` and discard it. Best
 * effort only — the runner's `stopRun()` kill, issued as soon as the usage
 * result settles, is the backstop for a server that stays up, and aborts
 * this request's `signal` at that point too.
 */
function requestShutdown(
  ready: { readonly origin: string; readonly token: string },
  fetchFn: FetchLike,
  signal: AbortSignal,
): void {
  const headers = { authorization: `Bearer ${ready.token}` };
  // degradation-audit: optional-capability - shutdown is best effort; stopRun kills what stays up.
  void fetchFn(`${ready.origin}/api/v1/shutdown`, {
    method: 'POST', headers, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(KIMI_CLI_SHUTDOWN_HTTP_TIMEOUT_MS)]),
  }).then((shutdown) => shutdown.body?.cancel())
    .catch(() => undefined);
}

/**
 * The usage read, with the bearer token. The resolved string is the response
 * envelope only — never the token. Shutdown is requested afterward without
 * being awaited (see `requestShutdown`).
 */
async function readUsageAndShutdown(
  ready: { readonly origin: string; readonly token: string },
  fetchFn: FetchLike,
  signal: AbortSignal,
): Promise<string> {
  const headers = { authorization: `Bearer ${ready.token}` };
  const response = await fetchFn(`${ready.origin}/api/v1/oauth/usage`, {
    headers, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(KIMI_CLI_USAGE_HTTP_TIMEOUT_MS)]),
  });
  const body = await readUsageBody(response);
  signal.throwIfAborted();
  requestShutdown(ready, fetchFn, signal);
  return JSON.stringify({ kind: 'usage', status: response.status, body });
}

/**
 * The runner's process executor for `kimi web --json`. A run resolves with
 * the usage envelope once the ready line arrived and the usage and shutdown
 * requests settled; it resolves with a no/bad-ready-line envelope when the
 * child closes before a usable ready line, and rejects only when no process
 * ran or stdout overflowed.
 */
export function createKimiCliExecutor(options: KimiCliExecutorOptions): FallbackExecutor {
  const fetchFn = options.fetchFn ?? fetch;
  const spawnProcess = options.spawnProcess ?? spawn;
  const treeKill = options.killTree ?? ((pid: number) => killProcessTree(pid, 'SIGKILL'));
  return { start(executable, args, cwd) {
    const port = Number(args[3]);
    const http = new AbortController();
    const child = spawnProcess(executable, [...args], { shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'], cwd, env: options.env });
    const pid = child.pid;
    let exited = false;
    let closedFully = false;
    let settled = false;
    let buffer = '';
    let size = 0;
    let sawOutput = false;
    let ready: { readonly origin: string; readonly token: string } | undefined;
    let closedResolve: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => { closedResolve = resolve; });
    const result = new Promise<string>((resolve, reject) => {
      const settle = (finish: () => void): void => {
        if (!settled) {
          settled = true;
          finish();
        }
      };
      child.once('error', (error: Error) => settle(() => reject(error)));
      child.stdout?.on('data', (chunk: Buffer) => {
        if (settled || ready) return;
        size += chunk.length;
        if (size > KIMI_CLI_MAX_STDOUT_BYTES) {
          settle(() => reject(new Error('output-cap')));
          return;
        }
        buffer += chunk.toString('utf8');
        let newline = buffer.indexOf('\n');
        while (newline >= 0 && !ready) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) {
            sawOutput = true;
            const parsed = parseKimiReadyLine(line, port);
            if (parsed) {
              ready = parsed;
              void readUsageAndShutdown(parsed, fetchFn, http.signal).then(
                (envelope) => settle(() => resolve(envelope)),
                () => settle(() => resolve(JSON.stringify({ kind: 'fetch-failed' }))),
              );
            }
          }
          newline = buffer.indexOf('\n');
        }
      });
      child.once('exit', () => { exited = true; });
      child.once('close', () => {
        exited = true;
        closedFully = true;
        // Once the ready line arrived the usage flow owns the result.
        if (!ready) {
          settle(() => resolve(JSON.stringify(
            sawOutput || buffer.trim().length > 0 ? { kind: 'bad-ready-line' } : { kind: 'no-ready-line' })));
        }
        closedResolve();
      });
    });
    return {
      pid, result, closed, exited: () => exited, isClosed: () => closedFully,
      kill: () => {
        http.abort();
        child.kill();
      },
      killTree: async () => {
        http.abort();
        if (pid) await treeKill(pid);
      },
      dispose: () => http.abort(),
    };
  } };
}

const productionCwd = {
  create: () => mkdtemp(join(tmpdir(), 'ptah-kimi-usage-')),
  remove: (cwd: string) => rm(cwd, { recursive: true, force: true }),
};

export interface KimiCliUsageOptions {
  readonly ownerKey: string;
  /** A manual refresh: bypass the runner's success cache. */
  readonly refresh?: boolean;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly env?: NodeJS.ProcessEnv;
  readonly executables?: readonly string[];
  readonly spawnProcess?: KimiSpawn;
  readonly fetchFn?: FetchLike;
  readonly pickPort?: () => Promise<number>;
  readonly killTree?: (pid: number) => Promise<void>;
  readonly temporaryCwd?: { create(): Promise<string>; remove(cwd: string): Promise<void> };
}

/** True once a read in this process succeeded; until then reads get the cold window. */
let kimiWarm = false;

export function resetKimiCliUsageForTests(): void {
  kimiWarm = false;
}

function runnerFailure(reason: FallbackReason, retryAfter?: number): PlanUsageReading {
  // The runner's stderr sign-in guess never reaches the user: kimi failures
  // come from the executor's typed envelopes, not from process stderr.
  const shown = reason === 'cli-busy' ? 'cli-unavailable' : reason === 'cli-not-signed-in' ? 'cli-exit-error' : reason;
  return { status: 'service-unavailable', statusReason: shown, windowSetEstablished: false, windows: [],
    ...(retryAfter !== undefined && { retryAfter }) };
}

/** A typed failure from the executor's envelope; its reason is trustworthy. */
function parsedFailure(
  reason: Extract<KimiUsageOutput, { readonly kind: 'failed' }>['reason'],
): PlanUsageReading {
  return { status: 'service-unavailable', statusReason: reason, windowSetEstablished: false, windows: [] };
}

/** One guarded `kimi web --json` usage read for the active CLI store. */
export async function readKimiCliUsage(
  signal: AbortSignal | undefined,
  options: KimiCliUsageOptions,
): Promise<PlanUsageReading> {
  const now = options.now ?? Date.now;
  if (signal?.aborted) return runnerFailure('cli-unavailable');
  const executables = options.executables ?? kimiCliCandidates(options.env);
  if (executables.length === 0) return runnerFailure('cli-not-found');
  let port: number;
  try {
    port = await (options.pickPort ?? pickFreeLoopbackPort)();
  } catch {
    return runnerFailure('cli-unavailable');
  }
  const executor = createKimiCliExecutor({
    env: kimiCliEnv(options.env ?? process.env),
    fetchFn: options.fetchFn,
    spawnProcess: options.spawnProcess,
    killTree: options.killTree,
  });
  let failure: FallbackReason | undefined;
  for (const executable of executables) {
    if (signal?.aborted) return runnerFailure('cli-unavailable');
    const windowMs = kimiWarm ? KIMI_CLI_TIMEOUT_MS : KIMI_CLI_COLD_TIMEOUT_MS;
    const result = await runFallbackUsage<KimiUsageOutput>({
      sourceId: 'kimi', ownerKey: options.ownerKey, executable, version: 'web-usage-v1',
      accountFingerprint: options.ownerKey, args: kimiCliArgs(port), executor,
      temporaryCwd: options.temporaryCwd ?? productionCwd,
      timeoutMs: windowMs, deadline: now() + windowMs,
      bypassCache: options.refresh === true,
      parse: parseKimiUsageOutput,
      signal, now, logger: options.logger,
    });
    if (result.ok) {
      const output = result.value;
      if (output.kind === 'windows') {
        kimiWarm = true;
        return { status: 'available', fetchedAt: result.readAt, windowSetEstablished: true,
          windows: output.windows, source: 'provider-cli', readAt: result.readAt };
      }
      if (output.kind === 'unsupported') {
        return { status: 'cli-version-unsupported', windowSetEstablished: false, windows: [] };
      }
      return parsedFailure(output.reason);
    }
    if (result.cancelled) return runnerFailure(result.reason);
    if (result.reason !== 'cli-not-found') return runnerFailure(result.reason, result.retryAfter);
    failure = result.reason;
  }
  return runnerFailure(failure ?? 'cli-not-found');
}

export function createKimiCliUsageReader(logger: Logger, now: () => number = Date.now): PlanUsageReader {
  return async ({ target, signal, refresh }) => {
    const ownerKey = kimiCliStoreOwnerKey();
    if (target.ownerRef.identityKind !== 'cli-store' || target.ownerRef.key !== ownerKey) {
      return { status: 'service-unavailable', windows: [], windowSetEstablished: false, sourceInvalid: true };
    }
    return readKimiCliUsage(signal, { ownerKey, logger, now, refresh });
  };
}
