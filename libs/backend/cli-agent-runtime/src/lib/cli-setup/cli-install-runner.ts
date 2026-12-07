/**
 * Runs a provider's official native installer for "Install for me"
 * (TASK_2026_2421, implementation-plan §4).
 *
 * Security: the command is built only from `CLI_SETUP_CATALOG` constants,
 * keyed by provider id and OS — never from RPC params — and every spawn is an
 * argv array:
 *
 *  - POSIX script: `<bash|sh> -c 'set -o pipefail …; curl -fsSL "$1" | <bash|sh>'
 *    ptah-install <scriptUrl>`. The script text is constant; the URL arrives as
 *    the positional `$1`, so it is never parsed as shell.
 *  - Windows script: `powershell.exe -EncodedCommand <base64 UTF-16LE>` of a
 *    constant `irm '<url>' | iex` (the `claude-login-console.ts` precedent).
 *  - Windows winget: `winget install --id <constant id> --exact …`.
 *
 * One run per provider. Output is ANSI-stripped, capped (200 lines × 500
 * chars) and pushed at most every {@link CLI_INSTALL_FLUSH_MS}. Cancel and the
 * {@link CLI_INSTALL_TIMEOUT_MS} timeout kill the whole process tree. A clean
 * exit adds the install folders to PATH and re-runs detection, which decides
 * success. Output lines are never logged.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import {
  killProcessTree,
  type IProcessSpawner,
  type SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import {
  cliSetupEntry,
  isCliSetupPlatform,
  nativeInstallerFor,
  type CliInstallErrorCode,
  type CliInstallLine,
  type CliInstallStartResult,
  type CliInstallState,
  type CliInstallStatus,
  type CliNativeInstaller,
  type CliSetupProviderId,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { stripAnsiCodes } from '../cli-agents/cli-adapters/cli-adapter.utils';
import { cliInstallDirectories } from './cli-install-dirs';
import {
  findInstalledCli,
  type CliSetupDetectionDeps,
} from './cli-setup-detection';

export const CLI_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
export const CLI_INSTALL_FLUSH_MS = 150;
export const CLI_INSTALL_MAX_LINES = 200;
export const CLI_INSTALL_MAX_LINE_CHARS = 500;

/** Constant POSIX script; the installer URL is its `$1`. */
const POSIX_SCRIPT = {
  'posix-curl-bash': 'set -o pipefail 2>/dev/null; curl -fsSL "$1" | bash',
  'posix-curl-sh': 'set -o pipefail 2>/dev/null; curl -fsSL "$1" | sh',
} as const;

export type CliInstallStateListener = (state: CliInstallState) => void;

export interface CliInstallRunnerDeps {
  readonly spawner: IProcessSpawner;
  readonly detection: CliSetupDetectionDeps;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  /** Puts the install folders on PATH; `addPathDirectories` in production. */
  readonly addPathDirectories: (dirs: readonly string[]) => boolean;
  /** Absolute path of `name` on PATH, or null; `resolveCliPath` in production. */
  readonly resolveOnPath: (name: string) => Promise<string | null>;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly now?: () => number;
  readonly killTree?: typeof killProcessTree;
  readonly timeoutMs?: number;
  readonly flushMs?: number;
}

interface ActiveRun {
  state: CliInstallState;
  readonly handle: SpawnedProcessHandle;
  readonly onState: CliInstallStateListener;
  readonly partial: Record<CliInstallLine['stream'], string>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean;
  /** Set once the run reached a final status; later events are ignored. */
  finished: boolean;
}

interface InstallerCommand {
  readonly command: string;
  readonly args: readonly string[];
}

export class CliInstallRunner {
  private readonly platform: NodeJS.Platform;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly homeDir: string;
  private readonly now: () => number;
  private readonly killTree: typeof killProcessTree;
  private readonly timeoutMs: number;
  private readonly flushMs: number;
  /** The last state per provider, kept until the app exits. */
  private readonly states = new Map<CliSetupProviderId, CliInstallState>();
  private readonly active = new Map<CliSetupProviderId, ActiveRun>();
  /** Providers between the start call and the spawn (pre-checks running). */
  private readonly starting = new Set<CliSetupProviderId>();

  constructor(private readonly deps: CliInstallRunnerDeps) {
    this.platform = deps.platform ?? process.platform;
    this.env = deps.env ?? process.env;
    this.homeDir = deps.homeDir ?? homedir();
    this.now = deps.now ?? Date.now;
    this.killTree = deps.killTree ?? killProcessTree;
    this.timeoutMs = deps.timeoutMs ?? CLI_INSTALL_TIMEOUT_MS;
    this.flushMs = deps.flushMs ?? CLI_INSTALL_FLUSH_MS;
  }

  getState(providerId: CliSetupProviderId): CliInstallState | null {
    return this.states.get(providerId) ?? null;
  }

  /**
   * Start the installer. `onState` receives every state change of this run,
   * the first `running` snapshot included.
   */
  async start(
    providerId: CliSetupProviderId,
    onState: CliInstallStateListener,
  ): Promise<CliInstallStartResult> {
    if (!isCliSetupPlatform(this.platform)) {
      return { ok: false, reason: 'unavailable' };
    }
    const installer = nativeInstallerFor(providerId, this.platform);
    if (!installer) return { ok: false, reason: 'no-installer' };
    if (this.active.has(providerId) || this.starting.has(providerId)) {
      return { ok: false, reason: 'already-running' };
    }

    this.starting.add(providerId);
    let command: InstallerCommand | null;
    try {
      if (await this.isAlreadyInstalled(providerId)) {
        return { ok: false, reason: 'already-installed' };
      }
      command = await this.installerCommand(installer);
    } finally {
      this.starting.delete(providerId);
    }
    if (!command) return { ok: false, reason: 'no-installer' };
    return { ok: true, state: this.spawn(providerId, command, onState) };
  }

  /** Stop a running install and its whole process tree. */
  cancel(providerId: CliSetupProviderId): boolean {
    const run = this.active.get(providerId);
    if (!run || run.finished) return false;
    this.stop(providerId, run, 'cancelled');
    return true;
  }

  private async isAlreadyInstalled(
    providerId: CliSetupProviderId,
  ): Promise<boolean> {
    try {
      const installed = await findInstalledCli(
        this.deps.detection,
        cliSetupEntry(providerId),
        'last',
        { allowBundledCodex: false },
      );
      return installed !== null;
    } catch (error: unknown) {
      // degradation-audit: reported — an unreadable detection row must not
      // block the install the user asked for; the installer itself is
      // idempotent, so the run goes ahead.
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} pre-check failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return false;
    }
  }

  private async installerCommand(
    installer: CliNativeInstaller,
  ): Promise<InstallerCommand | null> {
    switch (installer.kind) {
      case 'posix-curl-bash':
      case 'posix-curl-sh': {
        const shell = installer.kind === 'posix-curl-bash' ? '/bin/bash' : '/bin/sh';
        return {
          command: shell,
          args: ['-c', POSIX_SCRIPT[installer.kind], 'ptah-install', installer.scriptUrl],
        };
      }
      case 'windows-irm-iex':
        return {
          command: path.win32.join(
            this.env['SystemRoot'] ?? 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe',
          ),
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-EncodedCommand',
            encodePowerShell(
              `$ErrorActionPreference='Stop'; irm '${installer.scriptUrl}' | iex`,
            ),
          ],
        };
      case 'windows-winget': {
        const winget = await this.deps.resolveOnPath('winget');
        if (!winget) return null;
        return {
          command: winget,
          args: [
            'install',
            '--id',
            installer.wingetId,
            '--exact',
            '--accept-source-agreements',
            '--accept-package-agreements',
            '--disable-interactivity',
          ],
        };
      }
    }
  }

  private spawn(
    providerId: CliSetupProviderId,
    command: InstallerCommand,
    onState: CliInstallStateListener,
  ): CliInstallState {
    const handle = this.deps.spawner.spawnProcess({
      command: command.command,
      args: command.args,
      cwd: this.homeDir,
      env: this.env,
      // POSIX: own process group, so the tree kill reaches curl and the shell.
      detached: this.platform !== 'win32',
    });
    const run: ActiveRun = {
      state: {
        providerId,
        runId: randomUUID(),
        status: 'running',
        startedAt: this.now(),
        lines: [],
      },
      handle,
      onState,
      partial: { stdout: '', stderr: '' },
      flushTimer: null,
      timeoutTimer: null,
      dirty: false,
      finished: false,
    };
    this.active.set(providerId, run);
    this.states.set(providerId, run.state);

    handle.stdin?.end();
    handle.stdout?.on('data', (chunk: Buffer | string) =>
      this.onOutput(run, 'stdout', chunk),
    );
    handle.stderr?.on('data', (chunk: Buffer | string) =>
      this.onOutput(run, 'stderr', chunk),
    );
    handle.once('error', () => {
      this.finish(providerId, run, 'failed', { errorCode: 'spawn-failed' });
    });
    handle.once('close', (code) => {
      void this.onClose(providerId, run, code);
    });
    run.timeoutTimer = setTimeout(
      () => this.stop(providerId, run, 'timeout'),
      this.timeoutMs,
    );
    run.timeoutTimer.unref?.();

    this.emit(run);
    return run.state;
  }

  private onOutput(
    run: ActiveRun,
    stream: CliInstallLine['stream'],
    chunk: Buffer | string,
  ): void {
    if (run.finished) return;
    const text = run.partial[stream] + chunk.toString();
    const parts = text.split(/\r\n|\r|\n/);
    run.partial[stream] = (parts.pop() ?? '').slice(-CLI_INSTALL_MAX_LINE_CHARS * 4);
    this.appendLines(run, stream, parts);
  }

  private appendLines(
    run: ActiveRun,
    stream: CliInstallLine['stream'],
    raw: readonly string[],
  ): void {
    const lines = raw
      .map((line) => stripAnsiCodes(line).trimEnd())
      .filter((line) => line.length > 0)
      .map((line) => ({ stream, text: line.slice(0, CLI_INSTALL_MAX_LINE_CHARS) }));
    if (lines.length === 0) return;
    run.state = {
      ...run.state,
      lines: [...run.state.lines, ...lines].slice(-CLI_INSTALL_MAX_LINES),
    };
    run.dirty = true;
    if (run.flushTimer === null) {
      run.flushTimer = setTimeout(() => {
        run.flushTimer = null;
        if (run.dirty && !run.finished) this.emit(run);
      }, this.flushMs);
      run.flushTimer.unref?.();
    }
  }

  private flushPartialLines(run: ActiveRun): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const rest = run.partial[stream];
      run.partial[stream] = '';
      if (rest) this.appendLines(run, stream, [rest]);
    }
  }

  private async onClose(
    providerId: CliSetupProviderId,
    run: ActiveRun,
    code: number | null,
  ): Promise<void> {
    if (run.finished) return;
    this.flushPartialLines(run);
    if (code !== 0) {
      this.finish(providerId, run, 'failed', {
        exitCode: code,
        errorCode: 'exit-nonzero',
      });
      return;
    }
    this.deps.addPathDirectories(
      cliInstallDirectories(this.platform, this.env, this.homeDir, [providerId]),
    );
    let installed = false;
    try {
      installed =
        (await findInstalledCli(
          this.deps.detection,
          cliSetupEntry(providerId),
          'full-refresh',
          { allowBundledCodex: false },
        )) !== null;
    } catch (error: unknown) {
      // degradation-audit: reported — the re-scan failed, so the binary
      // cannot be confirmed; the run ends as not-found and the log says why.
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} re-detection failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    if (installed) {
      this.finish(providerId, run, 'succeeded', { exitCode: 0 });
    } else {
      this.finish(providerId, run, 'failed', {
        exitCode: 0,
        errorCode: 'not-found-after-install',
      });
    }
  }

  /** Cancel or timeout: final state now, then kill the tree. */
  private stop(
    providerId: CliSetupProviderId,
    run: ActiveRun,
    status: 'cancelled' | 'timeout',
  ): void {
    if (run.finished) return;
    this.finish(providerId, run, status, {});
    void run.handle.whenSpawned.then((pid) => {
      if (pid === null) return;
      return this.killTree(pid, 'SIGKILL', (error: unknown) => {
        this.deps.logger.warn(
          `[cli-setup] install ${providerId} tree kill failed`,
          error instanceof Error ? error : new Error(String(error)),
        );
      });
    });
  }

  private finish(
    providerId: CliSetupProviderId,
    run: ActiveRun,
    status: Exclude<CliInstallStatus, 'running'>,
    extra: { exitCode?: number | null; errorCode?: CliInstallErrorCode },
  ): void {
    if (run.finished) return;
    run.finished = true;
    if (run.flushTimer !== null) clearTimeout(run.flushTimer);
    if (run.timeoutTimer !== null) clearTimeout(run.timeoutTimer);
    run.flushTimer = null;
    run.timeoutTimer = null;
    run.state = { ...run.state, ...extra, status, endedAt: this.now() };
    if (this.active.get(providerId) === run) this.active.delete(providerId);
    this.deps.logger.info(
      `[cli-setup] install ${providerId} ${status} exit=${String(extra.exitCode ?? 'none')}`,
    );
    this.emit(run);
  }

  private emit(run: ActiveRun): void {
    run.dirty = false;
    this.states.set(run.state.providerId, run.state);
    run.onState(run.state);
  }
}

/** PowerShell `-EncodedCommand` takes base64 of the UTF-16LE script. */
function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}
