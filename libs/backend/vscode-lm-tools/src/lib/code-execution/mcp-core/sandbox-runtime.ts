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

/** Fixed probe script. It reads only the process version and its own permissions. */
const PROBE_SOURCE = `
let netDenied = false;
try { netDenied = process.permission.has('net') === false; } catch { netDenied = false; }
process.stdout.write(JSON.stringify({ version: process.versions.node, netDenied }));
`;

export interface SandboxRuntimeConfig {
  /** Absolute path of the bundled runtime. Omit when the host ships none. */
  readonly bundledPath?: string | undefined;
  /** Receives one warning when a runtime without network denial is used. */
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
  warned: boolean;
}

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
  const warnOnce = (message: string): void => {
    if (current.warned) return;
    current.warned = true;
    try {
      warn?.(message);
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
  for (const executable of candidates) {
    const probe = await prober(executable);
    if (!probe) {
      if (executable === bundledPath) {
        warnOnce(
          'The bundled script runtime did not start. The host runtime is used for execute_code.',
        );
      }
      continue;
    }
    if (!nodeSupportsPermissionFlag(probe.version)) continue;
    if (probe.netDenied) return executable;
    fallback ??= { executable, version: probe.version };
  }
  if (fallback) {
    warnOnce(
      `The runtime for execute_code (Node ${fallback.version}) has no network denial. Use a runtime with Node 26 or newer.`,
    );
    return fallback.executable;
  }
  throw new SandboxUnavailableError(
    'no runtime with the permission flag is available (needs Node 23.5 or newer)',
  );
}

/**
 * Executable for the next run. The first call probes the candidates and
 * keeps the answer until {@link configureSandboxRuntime} runs again. A
 * failed selection is not kept, so the next run tries again.
 */
export function resolveSandboxExecutable(): Promise<string> {
  const current = state;
  if (!current.selection) {
    current.selection = selectExecutable(current).catch((error: unknown) => {
      if (state === current) current.selection = undefined;
      throw error;
    });
  }
  return current.selection;
}
