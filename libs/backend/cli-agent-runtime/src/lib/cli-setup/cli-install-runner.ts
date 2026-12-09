/**
 * Runs a provider's official native installer for "Install for me"
 * (TASK_2026_2421, implementation-plan §4).
 *
 * Security: the command is built only from `CLI_SETUP_CATALOG` constants,
 * keyed by provider id and OS — never from RPC params — and every spawn is an
 * argv array:
 *
 *  - POSIX script: `<bash|sh> -c '… curl -fsSL "$1" | <bash|sh>' ptah-install
 *    <scriptUrl>`. The script text is constant; the URL arrives as the
 *    positional `$1`, so it is never parsed as shell.
 *  - Windows script: `powershell.exe -EncodedCommand <base64 UTF-16LE>` of a
 *    constant `irm '<url>' | iex` (the `claude-login-console.ts` precedent).
 *  - Windows winget: `winget install --id <constant id> --exact …`.
 *
 * The installer gets an allowlisted environment ({@link installerEnvironment}),
 * never the full process env, which can hold provider secrets.
 *
 * One run per provider. Output is ANSI-stripped, capped (200 lines × 500
 * chars) and pushed at most every {@link CLI_INSTALL_FLUSH_MS}. Cancel and the
 * {@link CLI_INSTALL_TIMEOUT_MS} timeout kill the whole process tree. A clean
 * exit adds the install folders to PATH and re-runs detection, which decides
 * success; the timeout also bounds that detection. A run whose kill failed
 * stays owned until its installer closes: no second start, and the quit kill
 * still reaches it. Output lines are never logged.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import {
  killProcessTree,
  preloadProcessTreeKill,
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
import { installerEnvironment } from './cli-install-env';
import {
  findInstalledCli,
  type CliSetupDetectionDeps,
} from './cli-setup-detection';

export const CLI_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
export const CLI_INSTALL_FLUSH_MS = 150;
export const CLI_INSTALL_MAX_LINES = 200;
export const CLI_INSTALL_MAX_LINE_CHARS = 500;

/**
 * `pipefail` where the shell has it. Tried in a subshell first: dash (the
 * `/bin/sh` of Debian and Ubuntu) exits on an unknown `set` option, and a
 * `2>/dev/null` redirect does not stop that.
 */
const PIPEFAIL = '(set -o pipefail) 2>/dev/null && set -o pipefail;';

/** Constant POSIX script; the installer URL is its `$1`. */
const POSIX_SCRIPT = {
  'posix-curl-bash': `${PIPEFAIL} curl -fsSL "$1" | bash`,
  'posix-curl-sh': `${PIPEFAIL} curl -fsSL "$1" | sh`,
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
  /**
   * Set while cancel or timeout kills the tree. The kill decides the final
   * status, so the close and error events it causes are ignored.
   */
  stopping: boolean;
  /** The installer closed; its pid may already belong to another process. */
  closed: boolean;
  /** The installer's exit code, once it closed. */
  closeCode: number | null;
  /** Post-install detection, started once after a clean exit. */
  verification: Promise<void> | null;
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
  /**
   * Runs published as `kill-failed` whose installer has not closed: it may
   * still be running, so it blocks a new start and is killed at quit.
   */
  private readonly unkilled = new Map<CliSetupProviderId, ActiveRun>();
  /** Providers between the start call and the spawn (pre-checks running). */
  private readonly starting = new Set<CliSetupProviderId>();
  private killPreloaded = false;
  /**
   * Set by `terminateAll()`. The host's `will-quit` sequence is one-shot and
   * commits to the quit, so no installer may start after it: neither a start
   * that arrives later nor one whose pre-checks span it.
   */
  private quitting = false;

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
    if (this.quitting) return { ok: false, reason: 'unavailable' };
    if (
      this.active.has(providerId) ||
      this.starting.has(providerId) ||
      this.unkilled.has(providerId)
    ) {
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
    if (this.quitting) {
      // The app began to quit during the pre-checks: spawning now would leave
      // an installer that terminateAll() never saw.
      this.deps.logger.info(`[cli-setup] install ${providerId} skipped at quit`);
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, state: this.spawn(providerId, command, onState) };
  }

  /**
   * Stop a running install and its whole process tree. Resolves `true` only
   * once the kill is confirmed; a failed kill ends the run as `failed` /
   * `kill-failed` and resolves `false`.
   */
  async cancel(providerId: CliSetupProviderId): Promise<boolean> {
    const run = this.active.get(providerId);
    if (!run || run.finished || run.stopping) return false;
    return this.stop(providerId, run, 'cancelled');
  }

  /**
   * App quit: kill every running installer tree now, in this tick. On POSIX
   * the group SIGKILL is sent synchronously; on win32 `taskkill` starts
   * synchronously because the module was preloaded at the first spawn. A run
   * whose pid is not known yet is killed once it is. The runs are abandoned:
   * timers cleared, nothing published to a renderer that is going away.
   */
  terminateAll(): void {
    this.quitting = true;
    for (const [providerId, run] of [...this.active]) {
      if (run.finished) continue;
      run.stopping = true;
      run.finished = true;
      this.clearTimers(run);
      this.active.delete(providerId);
      // Not published, but kept: getState() must not report a run that no
      // longer exists while the quit sequence drains.
      run.state = { ...run.state, status: 'cancelled', endedAt: this.now() };
      this.states.set(providerId, run.state);
      this.deps.logger.info(`[cli-setup] install ${providerId} abandoned at quit`);
      // Closed and only re-detecting: nothing left to kill.
      if (run.closed) continue;
      this.killAtQuit(providerId, run);
    }
    // A failed cancel or timeout kill: the installer may still be running.
    for (const [providerId, run] of [...this.unkilled]) {
      this.unkilled.delete(providerId);
      if (!run.closed) this.killAtQuit(providerId, run);
    }
  }

  private killAtQuit(providerId: CliSetupProviderId, run: ActiveRun): void {
    const onError = (error: unknown): void => {
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} quit kill failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
    };
    const pid = run.handle.pid;
    // A rejection is reported like a kill error, never left unhandled.
    if (pid !== undefined) {
      // degradation-audit: reported - onError logs the quit kill failure at warn.
      this.killTree(pid, 'SIGKILL', onError).catch(onError);
    } else {
      // degradation-audit: reported - onError logs the quit kill failure at warn.
      run.handle.whenSpawned
        .then((spawnedPid) =>
          spawnedPid === null
            ? undefined
            : this.killTree(spawnedPid, 'SIGKILL', onError),
        )
        .catch(onError);
    }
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
    this.preloadKill();
    let handle: SpawnedProcessHandle;
    try {
      handle = this.deps.spawner.spawnProcess({
        command: command.command,
        args: command.args,
        cwd: this.homeDir,
        env: installerEnvironment(this.env),
        // POSIX: own process group, so the tree kill reaches curl and the shell.
        detached: this.platform !== 'win32',
      });
    } catch (error: unknown) {
      // degradation-audit: reported - a spawner that throws ends the run as
      // failed / spawn-failed, the same answer as an async spawn `error`.
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} spawn threw`,
        error instanceof Error ? error : new Error(String(error)),
      );
      const now = this.now();
      const failed: CliInstallState = {
        providerId,
        runId: randomUUID(),
        status: 'failed',
        startedAt: now,
        endedAt: now,
        errorCode: 'spawn-failed',
        lines: [],
      };
      this.states.set(providerId, failed);
      onState(failed);
      return failed;
    }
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
      stopping: false,
      closed: false,
      closeCode: null,
      verification: null,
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
      // After close the exit code decides; a late error must not overwrite it.
      if (run.stopping || run.closed) return;
      this.finish(providerId, run, 'failed', { errorCode: 'spawn-failed' });
    });
    handle.once('close', (code) => {
      run.closed = true;
      run.closeCode = code;
      if (this.unkilled.get(providerId) === run) {
        // The installer whose kill failed has exited: the provider is free.
        this.unkilled.delete(providerId);
        this.deps.logger.info(`[cli-setup] install ${providerId} closed after a failed kill`);
      }
      if (run.stopping) return;
      void this.onClose(providerId, run, code);
    });
    run.timeoutTimer = setTimeout(() => {
      run.timeoutTimer = null;
      if (run.closed) {
        // The installer exited; only post-install detection is pending. The
        // deadline ends the run, and a later detection result is ignored.
        this.flushPartialLines(run);
        this.finish(providerId, run, 'timeout', { exitCode: run.closeCode });
        return;
      }
      void this.stop(providerId, run, 'timeout');
    }, this.timeoutMs);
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

  /** Decide the outcome from the exit; detection runs at most once per run. */
  private onClose(
    providerId: CliSetupProviderId,
    run: ActiveRun,
    code: number | null,
  ): Promise<void> {
    run.verification ??= this.verifyAfterClose(providerId, run, code);
    return run.verification;
  }

  private async verifyAfterClose(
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
    let verified = true;
    try {
      installed =
        (await findInstalledCli(
          this.deps.detection,
          cliSetupEntry(providerId),
          'full-refresh',
          { allowBundledCodex: false },
        )) !== null;
    } catch (error: unknown) {
      // degradation-audit: reported — the re-scan failed or could not finish
      // probing, so the binary is neither confirmed nor ruled out; the run
      // ends as verification-incomplete (the guide asks to check again).
      verified = false;
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} re-detection failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    if (installed) {
      this.finish(providerId, run, 'succeeded', { exitCode: 0 });
    } else if (!verified) {
      this.finish(providerId, run, 'failed', {
        exitCode: 0,
        errorCode: 'verification-incomplete',
      });
    } else {
      this.finish(providerId, run, 'failed', {
        exitCode: 0,
        errorCode: 'not-found-after-install',
      });
    }
  }

  /**
   * Cancel or timeout: kill the tree first, then publish. `cancelled` /
   * `timeout` is published only once the kill is confirmed; a kill that
   * reports an error (EPERM, failed `taskkill`) leaves the installer possibly
   * alive, so the run ends as `failed` / `kill-failed`, stays owned until the
   * installer closes, and this resolves false.
   */
  private async stop(
    providerId: CliSetupProviderId,
    run: ActiveRun,
    status: 'cancelled' | 'timeout',
  ): Promise<boolean> {
    if (run.finished || run.stopping) return false;
    run.stopping = true;
    let killError: unknown = null;
    try {
      const pid = await run.handle.whenSpawned;
      // terminateAll() took the run over (and killed it) during the await.
      if (run.finished) return false;
      if (run.closed) {
        // The installer exited on its own before the kill: its pid may belong
        // to another process by now, and its real exit decides the outcome.
        // The timeout timer stays armed, so it still bounds that detection;
        // a timeout reaching here has already spent its deadline.
        if (status === 'timeout') {
          this.flushPartialLines(run);
          this.finish(providerId, run, 'timeout', { exitCode: run.closeCode });
          return true;
        }
        await this.onClose(providerId, run, run.closeCode);
        return false;
      }
      if (run.timeoutTimer !== null) clearTimeout(run.timeoutTimer);
      run.timeoutTimer = null;
      if (pid !== null) {
        await this.killTree(pid, 'SIGKILL', (error: unknown) => {
          killError ??= error;
        });
      }
    } catch (error: unknown) {
      // degradation-audit: reported - handled below: logged, and the run
      // ends as failed / kill-failed (the installer may still be running).
      killError ??= error;
    }
    if (killError !== null) {
      this.deps.logger.warn(
        `[cli-setup] install ${providerId} tree kill failed`,
        killError instanceof Error ? killError : new Error(String(killError)),
      );
      this.flushPartialLines(run);
      // Published as failed, but the process stays owned until it closes.
      if (!run.closed) this.unkilled.set(providerId, run);
      this.finish(providerId, run, 'failed', { errorCode: 'kill-failed' });
      return false;
    }
    this.flushPartialLines(run);
    this.finish(providerId, run, status, {});
    return run.state.status === status;
  }

  private clearTimers(run: ActiveRun): void {
    if (run.flushTimer !== null) clearTimeout(run.flushTimer);
    if (run.timeoutTimer !== null) clearTimeout(run.timeoutTimer);
    run.flushTimer = null;
    run.timeoutTimer = null;
  }

  private preloadKill(): void {
    if (this.killPreloaded || this.deps.killTree !== undefined) return;
    this.killPreloaded = true;
    preloadProcessTreeKill().catch((error: unknown) => {
      // degradation-audit: reported - logged; the kill loads the module itself
      // when it runs, only not in the same tick at quit.
      this.deps.logger.warn(
        '[cli-setup] tree-kill preload failed',
        error instanceof Error ? error : new Error(String(error)),
      );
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
    this.clearTimers(run);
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
