/**
 * "Is this provider's CLI installed, and where?" for the guided install and
 * sign-in (TASK_2026_2421).
 *
 * Two sources, because the `claude` detection row does not answer it: the
 * native Claude lane reports the SDK's bundled `cli.js` (`ClaudeCliAdapter.
 * detect`), which is present in every Electron build. The user's own Claude
 * Code binary is what `ClaudeCliDetector` finds — the same source as
 * `auth:getAuthStatus` → `claudeCliInstalled`. Every other provider uses its
 * `CliDetectionService` row.
 *
 * Codex: a row with `codexSource: 'bundled'` is Ptah's own copy. It does not
 * count as "installed" for the installer (the user still has no `codex`
 * command), but it is a runnable binary, so the terminal sign-in may use it.
 */
import type { CliDetectionResult, CliSetupEntry, CliType } from '@ptah-extension/shared';

/** The part of `CliDetectionService` the setup flow reads. */
export interface CliSetupDetectionSource {
  getDetection(
    cli: CliType,
    options?: { readonly waitForFresh?: boolean },
  ): Promise<CliDetectionResult | undefined>;
  refresh(options?: {
    readonly force?: boolean;
  }): Promise<CliDetectionResult[]>;
}

/** The part of `ClaudeCliDetector` the setup flow reads. */
export interface ClaudeInstallFinder {
  findExecutable(): Promise<{ readonly path: string } | null>;
  clearCache(): void;
}

export interface CliSetupDetectionDeps {
  readonly cliDetection: CliSetupDetectionSource;
  readonly claudeDetector: ClaudeInstallFinder;
}

/**
 * - `last`: the last answer the app already has (the install pre-check).
 * - `full-refresh`: drop every cache and rescan all CLIs (after an install,
 *   so `agent:detectClis` readers see the new binary too). Forced: it never
 *   joins a scan already running, which may predate the new binary.
 * - `fresh`: probe this one CLI again (the sign-in launch).
 */
export type CliSetupDetectionMode = 'last' | 'full-refresh' | 'fresh';

export interface InstalledCli {
  /** Absolute path of the binary, when the source reports one. */
  readonly path: string | undefined;
}

/** The detection could not finish probing the CLI: installed state unknown. */
export class CliProbeIncompleteError extends Error {
  constructor(readonly cli: CliType) {
    super(`The ${cli} probe could not finish; its installed state is unknown.`);
    this.name = 'CliProbeIncompleteError';
  }
}

/**
 * Throws {@link CliProbeIncompleteError} when the detection row says its probe
 * could not finish, so a caller does not read "unknown" as "absent".
 */
export async function findInstalledCli(
  deps: CliSetupDetectionDeps,
  entry: CliSetupEntry,
  mode: CliSetupDetectionMode,
  options: { readonly allowBundledCodex: boolean },
): Promise<InstalledCli | null> {
  if (entry.cliType === 'claude') {
    if (mode !== 'last') deps.claudeDetector.clearCache();
    const installation = await deps.claudeDetector.findExecutable();
    return installation ? { path: installation.path } : null;
  }

  const row =
    mode === 'full-refresh'
      ? (await deps.cliDetection.refresh({ force: true })).find(
          (r) => r.cli === entry.cliType,
        )
      : await deps.cliDetection.getDetection(entry.cliType, {
          waitForFresh: mode === 'fresh',
        });
  if (row?.probeIncomplete) throw new CliProbeIncompleteError(entry.cliType);
  if (!row?.installed) return null;
  if (row.codexSource === 'bundled' && !options.allowBundledCodex) return null;
  return { path: row.path };
}
