import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import {
  buildCodexExecutionProfile,
  type CodexExecutionProfileInput,
} from './codex-execution-profile';
import type { CodexHomeAuthEvent } from './codex-home-auth-reader';
import { usageResult } from './codex-account-usage-client';
import type { CodexAccountUsageResult } from './codex-account-usage.types';
import {
  CodexAppServerProcess,
  CodexHomeMismatchError,
  type CodexAppServerHandlers,
} from './codex-app-server-process';
import { normalizeCodexHomeKey } from './codex-home-path';
import { isCodexSpawnRefusal } from './codex-spawn-gate';
import { CodexExecutableUnavailableError } from './select-codex-executable';
import type { CodexRequestResult } from './codex-protocol-validator';
import type {
  CodexExecutableSource,
  CodexRuntimeLogger,
  IProcessSpawner,
} from './codex-runtime-ports';
import type { CodexExecutionProfile } from './codex-runtime.types';

/** Bounds App Server start-up and every read of one probe. */
export const CODEX_ACCOUNT_PROBE_TIMEOUT_MS = 10_000;
/** How long a signed-in or signed-out answer is reused for a home and executable. */
export const CODEX_ACCOUNT_PROBE_CACHE_MS = 30_000;

/**
 * What the Codex App Server reports about the account of one home. The
 * account carries type and plan only; the email is never part of the result.
 */
type CodexAccountProbeBody =
  | {
      readonly status: 'signed-in';
      readonly account?: { readonly type: string; readonly planType?: string };
      readonly quota?: CodexAccountUsageResult;
    }
  | { readonly status: 'signed-out' }
  | {
      readonly status: 'unavailable';
      readonly stage: 'start' | 'home' | 'request';
      readonly missingExecutable?: true;
      /**
       * `stage: 'start'` only: the host spawn gate refused the process. This is
       * the error it threw, so the caller can keep its code.
       */
      readonly refusal?: Error;
      /**
       * `stage: 'home'` only: the Codex home directory itself does not exist
       * (first run, nothing configured yet) rather than existing but failing
       * to verify (a real error). Absent means the home exists.
       */
      readonly homeMissing?: true;
    }
  | { readonly status: 'timeout' };

export type CodexAccountProbeResult = {
  readonly source: 'provider-cli';
  readonly checkedAt: number;
} & CodexAccountProbeBody;

export interface CodexAccountProbeOptions {
  /** Also read `account/rateLimits/read` for a verified ChatGPT account. */
  readonly includeQuota?: boolean;
  /** Start a new App Server read even if a cached answer or flight exists. */
  readonly refresh?: boolean;
  /** Use the executable already resolved by the caller. */
  readonly executable?: CodexExecutableSource;
}

/** The part of one App Server generation the probe drives. */
export type CodexAccountProbeProcess = Pick<
  CodexAppServerProcess,
  'start' | 'request' | 'close' | 'verifiedCodexHome'
>;

/**
 * Whether the account read says ordinary usage is exhausted. Only the
 * server's explicit `ordinaryUsageAllowed: false` counts:
 * `rateLimitReachedType` alone can name a limit that still allows usage.
 */
export function codexQuotaExhausted(
  quota: CodexAccountUsageResult | undefined,
): boolean {
  return quota?.ordinaryUsageAllowed === false;
}

interface ProbeFlight {
  readonly includeQuota: boolean;
  readonly promise: Promise<CodexAccountProbeResult>;
}

interface ExecutableState {
  cached?: Extract<
    CodexAccountProbeResult,
    { status: 'signed-in' | 'signed-out' }
  >;
  flight?: ProbeFlight;
}

interface HomeState {
  sequence: number;
  readonly executables: Map<string | undefined, ExecutableState>;
}

/**
 * Reads sign-in state, and optionally quota, from a short-lived Codex App
 * Server per read. Answers are cached by home and executable, and compatible
 * callers share one read.
 */
export class CodexAccountProbe {
  private readonly homes = new Map<string, HomeState>();
  private readonly active = new Set<Promise<CodexAccountProbeResult>>();
  private closed = false;
  private readonly listeners = new Map<
    string,
    Set<(event: CodexHomeAuthEvent) => void>
  >();
  private generation = 0;

  watch(home: string, listener: (event: CodexHomeAuthEvent) => void) {
    const key = normalizeCodexHomeKey(home, process.platform);
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    const subscription = (event: CodexHomeAuthEvent) => listener(event);
    listeners.add(subscription);
    return {
      dispose: () => {
        listeners.delete(subscription);
        if (listeners.size === 0) this.listeners.delete(key);
      },
    };
  }

  accountUpdated(home: string): void {
    const key = normalizeCodexHomeKey(home, process.platform);
    this.clearCache(key);
    const event: CodexHomeAuthEvent = {
      home: key,
      generation: ++this.generation,
      kind: 'changed',
    };
    for (const listener of this.listeners.get(key) ?? []) {
      try {
        listener(event);
      } catch {
        // degradation-audit: reported - warn without exposing listener error data.
        this.logger.warn('Codex account update listener failed');
      }
    }
  }

  static forHost(host: {
    readonly spawner: IProcessSpawner;
    readonly executable: () => Promise<CodexExecutableSource>;
    readonly profileForHome: (home: string) => CodexExecutionProfile;
    readonly logger?: CodexRuntimeLogger;
  }): CodexAccountProbe {
    return new CodexAccountProbe(
      (home, handlers, executable) =>
        new CodexAppServerProcess(
          host.spawner,
          executable ?? host.executable,
          host.profileForHome(home),
          handlers,
          host.logger,
        ),
      Date.now,
      CODEX_ACCOUNT_PROBE_TIMEOUT_MS,
      host.executable,
      host.logger,
    );
  }

  constructor(
    private readonly createProcess: (
      home: string,
      handlers: CodexAppServerHandlers,
      executable?: CodexExecutableSource,
    ) => CodexAccountProbeProcess,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = CODEX_ACCOUNT_PROBE_TIMEOUT_MS,
    private readonly selectExecutable?: () => Promise<CodexExecutableSource>,
    private readonly logger: Pick<CodexRuntimeLogger, 'warn'> = console,
  ) {}

  async probe(
    home: string,
    options: CodexAccountProbeOptions = {},
  ): Promise<CodexAccountProbeResult> {
    if (this.closed)
      return this.result({ status: 'unavailable', stage: 'start' });
    let executable = options.executable;
    let timeoutMs = this.timeoutMs;
    if (!executable && this.selectExecutable) {
      const started = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), this.timeoutMs);
          timer.unref?.();
        });
        executable = await Promise.race([this.selectExecutable(), timeout]);
      } catch (error) {
        // degradation-audit: reported - executable selection is part of startup.
        return this.startFailure(error);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      timeoutMs -= performance.now() - started;
      if (this.closed)
        return this.result({ status: 'unavailable', stage: 'start' });
      if (!executable || timeoutMs <= 0)
        return this.result({ status: 'timeout' });
    }
    const key = normalizeCodexHomeKey(home, process.platform);
    const includeQuota = !!options.includeQuota;
    const homeState = this.stateFor(key);
    const path = executable?.path;
    const state = homeState.executables.get(path) ?? {};
    homeState.executables.set(path, state);
    const cached = state.cached;
    if (
      !options.refresh &&
      cached &&
      this.now() - cached.checkedAt < CODEX_ACCOUNT_PROBE_CACHE_MS &&
      (!includeQuota ||
        cached.status === 'signed-out' ||
        cached.account?.type !== 'chatgpt' ||
        cached.quota !== undefined)
    )
      return cached;
    const flight = state.flight;
    if (!options.refresh && flight && (flight.includeQuota || !includeQuota))
      return flight.promise;

    const sequence = ++homeState.sequence;
    const publish = (result: CodexAccountProbeResult): void => {
      if (state.flight === current) state.flight = undefined;
      if (
        !this.closed &&
        homeState.sequence === sequence &&
        (result.status === 'signed-in' || result.status === 'signed-out')
      )
        state.cached = result;
    };
    const promise = Promise.resolve().then(() =>
      this.perform(home, key, includeQuota, executable, timeoutMs, publish),
    );
    const current: ProbeFlight = { includeQuota, promise };
    state.flight = current;
    this.active.add(promise);
    void promise.finally(() => {
      this.active.delete(promise);
    });
    return promise;
  }

  clearCache(home: string): void {
    const state = this.homes.get(normalizeCodexHomeKey(home, process.platform));
    if (!state) return;
    state.sequence++;
    state.executables.clear();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.homes.clear();
    this.listeners.clear();
    await Promise.all(this.active);
  }

  private stateFor(key: string): HomeState {
    let state = this.homes.get(key);
    if (!state) {
      state = { sequence: 0, executables: new Map() };
      this.homes.set(key, state);
    }
    return state;
  }

  private result(body: CodexAccountProbeBody): CodexAccountProbeResult {
    return Object.freeze({
      source: 'provider-cli',
      checkedAt: this.now(),
      ...body,
    });
  }

  /** Never rejects: every failure becomes an `unavailable` or `timeout` result. */
  private async perform(
    home: string,
    key: string,
    includeQuota: boolean,
    executable: CodexExecutableSource | undefined,
    timeoutMs: number,
    publish: (result: CodexAccountProbeResult) => void,
  ): Promise<CodexAccountProbeResult> {
    if (this.closed)
      return this.result({ status: 'unavailable', stage: 'start' });
    let child: CodexAccountProbeProcess;
    try {
      child = this.createProcess(
        home,
        {
          // The account read is authoritative for this short-lived child.
          onNotification: () => undefined,
          onRequest: async () => {
            throw new Error('Unexpected Codex account probe server request');
          },
        },
        executable,
      );
    } catch {
      // degradation-audit: reported - a profile or process that cannot be built is the `start` stage of the result.
      const result = this.result({ status: 'unavailable', stage: 'start' });
      publish(result);
      return result;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeout = new Promise<CodexAccountProbeResult>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(this.result({ status: 'timeout' }));
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      const result = await Promise.race([
        this.read(child, key, includeQuota),
        timeout,
      ]);
      publish(result);
      return result;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // A timed-out read is abandoned: closing the child rejects its pending
      // requests, so the timeout answer is not held back by the close.
      const closed = this.closeChild(child);
      if (!timedOut) await closed;
    }
  }

  private async closeChild(child: CodexAccountProbeProcess): Promise<void> {
    try {
      await child.close();
    } catch {
      // degradation-audit: optional-capability - close is best-effort cleanup; the probe already has its answer.
    }
  }

  /**
   * `key` is the normalized home the caller requested, when known. It lets a
   * `CodexHomeMismatchError` from `child.start()` itself (the real first-run
   * path: the App Server's `initialize` rejects before any home was
   * verified) report `homeMissing` the same way the `verifiedCodexHome`
   * mismatch below does.
   */
  private startFailure(error: unknown, key?: string): CodexAccountProbeResult {
    const homeMismatch = error instanceof CodexHomeMismatchError;
    return this.result({
      status: 'unavailable',
      stage: homeMismatch ? 'home' : 'start',
      ...(isCodexSpawnRefusal(error) ? { refusal: error } : {}),
      ...(error instanceof CodexExecutableUnavailableError ||
      (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        ? { missingExecutable: true as const }
        : {}),
      // A home that does not exist yet is a neutral first run, not a real
      // failure; only flag the ones that exist but still could not be
      // verified (or whose existence cannot be determined) as unknown.
      ...(homeMismatch && key !== undefined && homeConfirmedMissing(key)
        ? { homeMissing: true as const }
        : {}),
    });
  }

  private async read(
    child: CodexAccountProbeProcess,
    key: string,
    includeQuota: boolean,
  ): Promise<CodexAccountProbeResult> {
    try {
      await child.start();
    } catch (error) {
      // degradation-audit: reported - start failures are the `start` or `home` stage of the result.
      return this.startFailure(error, key);
    }
    if (
      child.verifiedCodexHome === undefined ||
      normalizeCodexHomeKey(child.verifiedCodexHome, process.platform) !== key
    )
      return this.result({
        status: 'unavailable',
        stage: 'home',
        // The App Server could not confirm this home. A home that does not
        // exist yet is a neutral first run, not a real failure; only flag
        // the ones that exist but still could not be verified as unknown.
        ...(homeConfirmedMissing(key) ? { homeMissing: true as const } : {}),
      });
    let read: CodexRequestResult<'account/read'>;
    try {
      read = await child.request(
        'account/read',
        { refreshToken: false },
        this.timeoutMs,
      );
    } catch {
      // degradation-audit: reported - a failed account read is the `request` stage of the result.
      return this.result({ status: 'unavailable', stage: 'request' });
    }
    if (read.account === null) {
      // An auth-free provider has no OpenAI account or quota to report.
      return this.result({
        status: read.requiresOpenaiAuth === false ? 'signed-in' : 'signed-out',
      });
    }
    if (read.account?.type !== 'chatgpt' && read.account?.type !== 'apiKey')
      return this.result({ status: 'unavailable', stage: 'request' });
    const account = {
      type: read.account.type,
      ...(read.account.planType ? { planType: read.account.planType } : {}),
    };
    let quota: CodexAccountUsageResult | undefined;
    if (includeQuota && account.type === 'chatgpt') {
      try {
        quota = usageResult(
          await child.request('account/rateLimits/read', {}, this.timeoutMs),
          this.now(),
        );
      } catch {
        // degradation-audit: optional-capability - quota is optional; the sign-in answer stands without it.
        quota = undefined;
      }
    }
    return this.result({
      status: 'signed-in',
      account,
      ...(quota ? { quota } : {}),
    });
  }
}

/**
 * Whether `path` is confirmed to not exist, i.e. nothing at all is present at
 * that path. Uses `lstatSync` (does not follow a symlink) so a dangling
 * symlink — something IS present at `path`, it just points nowhere — is a
 * real, unresolved condition, not a confirmed "never configured" first run.
 * Any other outcome (the path exists, or a different error such as permission
 * denied) also returns `false`.
 *
 * `lstat` only skips following the final path component; every ancestor
 * component is still resolved by the OS. A dangling symlink higher up the
 * chain also makes every descendant unreachable (`ENOENT`), which would
 * otherwise look identical to a genuinely missing leaf. Re-checking the
 * immediate parent tells the two apart: if the parent itself cannot be
 * `lstat`-ed either, the problem is further up the chain, not a confirmed
 * "never configured" leaf — any single broken ancestor makes the parent
 * unreachable too, so this one extra check covers the whole chain.
 */
function homeConfirmedMissing(path: string): boolean {
  return isEnoent(path) && !isEnoent(dirname(path));
}

function isEnoent(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    // A native fs error does not reliably satisfy `instanceof Error` across a
    // realm boundary (e.g. Jest's sandboxed test environment); check `code`
    // directly, as the rest of the codebase already does for fs errors.
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    );
  }
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a missing home is valid before sign-in; its lexical path is its identity.
    return path;
  }
}

function pathEntry(
  path: string,
): { kind: 'directory'; realpath: string } | { kind: 'missing' } {
  try {
    const realpath = realpathSync(path);
    return statSync(realpath).isDirectory()
      ? { kind: 'directory', realpath }
      : { kind: 'missing' };
  } catch {
    // degradation-audit: optional-capability - the profile builder receives an explicit missing path and decides.
    return { kind: 'missing' };
  }
}

export function buildCodexAccountProbeProfile(
  home: string,
): CodexExecutionProfile {
  const cwd = realPath(tmpdir());
  const paths: CodexExecutionProfileInput['paths'] = {
    platform: process.platform === 'win32' ? 'win32' : 'posix',
    baseDirectory: cwd,
    entries: { [home]: pathEntry(home), [cwd]: pathEntry(cwd) },
  };
  return buildCodexExecutionProfile({
    session: {
      contextId: randomUUID(),
      consumer: 'usage',
      normalizedHome: home,
      providerId: 'codex',
      workspaceId: cwd,
      cwd,
      model: undefined,
      permissionLevel: 'ask',
    },
    paths,
  });
}
