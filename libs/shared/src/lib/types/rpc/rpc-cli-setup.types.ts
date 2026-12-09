import type { CliSetupProviderId } from '../../providers/cli-setup-catalog';

/**
 * Guided CLI install and sign-in RPC types (TASK_2026_2421).
 *
 * Params carry only a provider id; the host picks the installer and the start
 * command from `CLI_SETUP_CATALOG`.
 */

export interface CliSetupProviderParams {
  providerId: CliSetupProviderId;
}

/** One line of installer output: ANSI stripped, at most 500 characters. */
export interface CliInstallLine {
  readonly stream: 'stdout' | 'stderr';
  readonly text: string;
}

export type CliInstallStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timeout';

export type CliInstallErrorCode =
  | 'spawn-failed'
  | 'exit-nonzero'
  | 'not-found-after-install'
  /** The installer exited 0, but Ptah could not finish checking for the CLI. */
  | 'verification-incomplete'
  /** Cancel or timeout could not confirm the installer tree was killed. */
  | 'kill-failed';

/** Snapshot of one install run; also the `agent:cliInstallProgress` push payload. */
export interface CliInstallState {
  readonly providerId: CliSetupProviderId;
  readonly runId: string;
  readonly status: CliInstallStatus;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly exitCode?: number | null;
  readonly errorCode?: CliInstallErrorCode;
  /** The newest lines, at most 200. */
  readonly lines: readonly CliInstallLine[];
}

export type CliInstallStartFailure =
  | 'no-installer'
  | 'already-running'
  | 'already-installed'
  | 'unavailable';

export type CliInstallStartResult =
  | { ok: true; state: CliInstallState }
  | { ok: false; reason: CliInstallStartFailure };

export interface CliInstallCancelResult {
  cancelled: boolean;
}

export interface CliInstallStateResult {
  state: CliInstallState | null;
}

export type CliSignInFailure = 'not-installed' | 'no-terminal' | 'launch-failed';

export type CliSignInOpenResult =
  | { ok: true }
  | { ok: false; reason: CliSignInFailure };
