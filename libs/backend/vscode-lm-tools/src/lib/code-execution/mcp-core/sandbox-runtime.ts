/**
 * Choice of the runtime that executes `execute_code` runs.
 *
 * The host can ship a dedicated Node runtime. At the first run, each
 * candidate is started once with the flags of the execution process, and a
 * short fixed script (not influenced by agent code) reports its version and
 * whether the process permission model denies network access. The first
 * candidate with network denial is used. When none has it, the first runtime
 * that supports the permission flag is used and one warning is logged. When
 * no runtime supports the flag, the run fails as before.
 */

import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';

import {
  SandboxUnavailableError,
  buildSandboxEnv,
  buildSandboxFlags,
  nodeSupportsPermissionFlag,
} from './sandbox-process';

/** Longest time a runtime may take to answer the probe, in ms. */
const PROBE_TIMEOUT_MS = 15_000;

/**
 * Fixed probe script. It reads only the process version and its own
 * permissions. Network denial is proved by an attempt: a runtime that does not
 * know the permission scope also answers `false` to `has('net')`.
 */
const PROBE_SOURCE = `
(function () {
  var done = false;
  function finish(listenDenied) {
    if (done) return;
    done = true;
    var scopeDenied = false;
    try { scopeDenied = process.permission.has('net') === false; } catch (e) {}
    process.stdout.write(JSON.stringify({ version: process.versions.node, netDenied: listenDenied && scopeDenied }), function () { process.exit(0); });
  }
  // The runtime throws the denial in a later tick, outside any try block.
  process.on('uncaughtException', function (e) { finish(!!e && e.code === 'ERR_ACCESS_DENIED'); });
  try {
    var server = require('node:net').createServer();
    server.on('error', function (e) { finish(!!e && e.code === 'ERR_ACCESS_DENIED'); });
    server.listen(0, '127.0.0.1', function () { server.close(); finish(false); });
  } catch (e) { finish(!!e && e.code === 'ERR_ACCESS_DENIED'); }
})();
`;

export interface SandboxRuntimeConfig {
  /** Absolute path of the bundled runtime. Omit when the host ships none. */
  readonly bundledPath?: string | undefined;
  /**
   * The host ships a bundled runtime, but the file is gone. The choice states
   * this fact in its one warning, with the other facts of the choice.
   */
  readonly bundledMissing?: boolean | undefined;
  /**
   * Receives the one warning of a choice: a runtime without network denial is
   * used, or the bundled runtime failed or is missing and the host runtime is used.
   */
  readonly warn?: ((message: string) => void) | undefined;
}

export interface SandboxRuntimeProbe {
  readonly version: string;
  readonly netDenied: boolean;
}

/** Runs one probe. Replaceable in tests. */
export type SandboxRuntimeProber = (
  executable: string,
) => Promise<SandboxRuntimeProbe | null>;

interface RuntimeState {
  config: SandboxRuntimeConfig;
  selection?: Promise<string>;
  /** When set, the choice follows a failed bundled start and is made again after this time. */
  retryAt?: number;
  warned: boolean;
  /** The warning of a host that set no callback. The engine logs it once. */
  pendingWarning?: string;
}

/** Time after which a choice that followed a failed bundled start is made again, in ms. */
const RETRY_AFTER_MS = 60_000;

let state: RuntimeState = { config: {}, warned: false };
let prober: SandboxRuntimeProber = probeSandboxRuntime;

/**
 * Set the runtime candidates. Call once at host start. Compute the path at
 * each start: it can change between runs of the app. A new call discards the
 * earlier choice.
 */
export function configureSandboxRuntime(config: SandboxRuntimeConfig): void {
  state = { config, warned: false };
}

/** For tests: replace the probe and clear the configuration. */
export function resetSandboxRuntimeForTests(
  replacementProber?: SandboxRuntimeProber,
): void {
  state = { config: {}, warned: false };
  prober = replacementProber ?? probeSandboxRuntime;
}

/** Start `executable` with the flags of the execution process and read its answer. */
export function probeSandboxRuntime(
  executable: string,
): Promise<SandboxRuntimeProbe | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        executable,
        [...buildSandboxFlags(), '-e', PROBE_SOURCE],
        {
          env: buildSandboxEnv(),
          cwd: tmpdir(),
          timeout: PROBE_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 4096,
        },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(String(stdout)) as unknown;
            if (
              typeof parsed === 'object' &&
              parsed !== null &&
              typeof (parsed as SandboxRuntimeProbe).version === 'string' &&
              typeof (parsed as SandboxRuntimeProbe).netDenied === 'boolean'
            ) {
              const { version, netDenied } = parsed as SandboxRuntimeProbe;
              resolve({ version, netDenied });
              return;
            }
          } catch {
            /* an unreadable answer means the runtime is not usable */
          }
          resolve(null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

async function selectExecutable(current: RuntimeState): Promise<string> {
  const { bundledPath, warn } = current.config;
  const bundledMissing = current.config.bundledMissing === true && !bundledPath;
  const warnOnce = (message: string): void => {
    if (current.warned) return;
    current.warned = true;
    if (!warn) {
      current.pendingWarning = message;
      return;
    }
    try {
      warn(message);
    } catch {
      /* a failing logger must not stop the run */
    }
  };

  const candidates: string[] = [];
  if (bundledPath) candidates.push(bundledPath);
  if (!bundledPath || bundledPath !== process.execPath) {
    candidates.push(process.execPath);
  }

  let fallback: { executable: string; version: string } | undefined;
  let bundledFailed = false;
  // The part of the warning about a bundled runtime that failed or is gone.
  const bundledNote = (): string =>
    bundledFailed
      ? 'The bundled script runtime did not start. '
      : bundledMissing
        ? 'The bundled script runtime is missing from this app. '
        : '';
  for (const executable of candidates) {
    const probe = await prober(executable);
    if (!probe) {
      if (executable === bundledPath) bundledFailed = true;
      continue;
    }
    if (!nodeSupportsPermissionFlag(probe.version)) continue;
    if (probe.netDenied) {
      if (bundledFailed) current.retryAt = Date.now() + RETRY_AFTER_MS;
      if (bundledNote()) {
        warnOnce(`${bundledNote()}The host runtime is used for execute_code.`);
      }
      return executable;
    }
    // The first candidate stays: the bundled runtime comes before the host.
    fallback ??= { executable, version: probe.version };
  }
  if (fallback) {
    if (bundledFailed) current.retryAt = Date.now() + RETRY_AFTER_MS;
    // One message that states every fact of the choice.
    warnOnce(
      `${bundledNote()}The runtime for execute_code (Node ${fallback.version}) has no network denial. Use a runtime with Node 26 or newer.`,
    );
    return fallback.executable;
  }
  throw new SandboxUnavailableError(
    `${bundledNote()}no runtime with the permission flag is available (needs Node 23.5 or newer)`,
  );
}

/** A runtime choice, and the way to forget exactly this choice. */
export interface SandboxRuntimeChoice {
  readonly executable: string;
  /**
   * Forget this choice after the runtime failed to start. The next run makes
   * the choice again. It does nothing when a newer choice replaced this one,
   * so a late failure never removes the newer choice or its retry time.
   */
  readonly forget: () => void;
  /**
   * The warning of the configuration that made this choice, when its host
   * set no `warn` callback. It is given once: a later call returns
   * `undefined`. The caller logs it through its own logger.
   */
  readonly takeWarning: () => string | undefined;
}

/**
 * Runtime for the next run. The first call probes the candidates and keeps
 * the answer until {@link configureSandboxRuntime} runs again. A failed
 * selection is not kept, so the next run tries again.
 */
export async function resolveSandboxRuntime(): Promise<SandboxRuntimeChoice> {
  const current = state;
  if (
    current.selection &&
    current.retryAt !== undefined &&
    Date.now() >= current.retryAt
  ) {
    // The bundled runtime failed at the last choice: try it again.
    current.selection = undefined;
    current.retryAt = undefined;
  }
  if (!current.selection) {
    const selection: Promise<string> = selectExecutable(current).catch(
      (error: unknown) => {
        if (state === current && current.selection === selection) {
          current.selection = undefined;
        }
        throw error;
      },
    );
    current.selection = selection;
  }
  const selection = current.selection;
  const executable = await selection;
  return {
    executable,
    takeWarning: () => {
      const message = current.pendingWarning;
      current.pendingWarning = undefined;
      return message;
    },
    forget: () => {
      if (state === current && current.selection === selection) {
        current.selection = undefined;
        current.retryAt = undefined;
      }
    },
  };
}

/** Executable for the next run. See {@link resolveSandboxRuntime}. */
export async function resolveSandboxExecutable(): Promise<string> {
  return (await resolveSandboxRuntime()).executable;
}

export interface SandboxRuntimeWaitOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs: number;
  readonly cancelledMessage: string;
  readonly timeoutMessage: string;
}

/**
 * Like {@link resolveSandboxRuntime}, but the caller stops waiting when its
 * signal aborts or its time limit ends. The shared choice continues.
 */
export function resolveSandboxRuntimeWithin(
  options: SandboxRuntimeWaitOptions,
): Promise<SandboxRuntimeChoice> {
  const { signal, timeoutMs, cancelledMessage, timeoutMessage } = options;
  if (signal?.aborted) return Promise.reject(new Error(cancelledMessage));
  return new Promise<SandboxRuntimeChoice>((resolve, reject) => {
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const onAbort = (): void =>
      finish(() => reject(new Error(cancelledMessage)));
    const timer = setTimeout(
      () => finish(() => reject(new Error(timeoutMessage))),
      timeoutMs,
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    resolveSandboxRuntime().then(
      (choice) => finish(() => resolve(choice)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}
