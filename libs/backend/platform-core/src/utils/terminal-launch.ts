import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { EditorTarget } from '../interfaces/editor-launcher.interface';
import type {
  IProcessSpawner,
  ProcessErrorListener,
  ProcessExitListener,
  ProcessSpawnRequest,
  SpawnedProcessHandle,
} from '../interfaces/process-spawner.interface';

/** Display name of the `terminal` editor target on every host. */
export const TERMINAL_DISPLAY_NAME = 'Terminal';

/** The command the PATH pass of detection looks for, per host OS. */
export function terminalCommand(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'git-bash';
  if (platform === 'darwin') return 'open';
  return 'x-terminal-emulator';
}

/**
 * Where an external terminal launcher may live, in preference order.
 *
 * Windows: Git Bash beside the git install found on PATH (`Git\cmd`,
 * `Git\bin`, `Git\mingw64\bin` all sit under the folder holding
 * `git-bash.exe`), then the conventional Git for Windows install folders, then
 * Windows Terminal's app alias, then `cmd.exe`. macOS: `open` (which starts
 * Terminal.app). Linux: the Debian alternatives link, then common emulators.
 *
 * Detection probes each path; only an existing executable becomes a target.
 */
export function terminalExecutableCandidates(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): readonly string[] {
  if (platform === 'darwin') return ['/usr/bin/open'];
  if (platform !== 'win32') {
    return [
      '/usr/bin/x-terminal-emulator',
      '/usr/bin/gnome-terminal',
      '/usr/bin/konsole',
      '/usr/bin/xfce4-terminal',
      '/usr/bin/xterm',
    ];
  }

  const win = path.win32;
  const localAppData =
    env['LOCALAPPDATA'] ?? win.join(homeDir, 'AppData', 'Local');
  const candidates: string[] = [];

  const pathValue = env['PATH'] ?? env['Path'] ?? '';
  for (const directory of pathValue.split(';').filter(Boolean)) {
    const name = win.basename(directory).toLowerCase();
    if (name !== 'cmd' && name !== 'bin') continue;
    const parent = win.dirname(directory);
    const gitRoot =
      win.basename(parent).toLowerCase() === 'mingw64'
        ? win.dirname(parent)
        : parent;
    candidates.push(win.join(gitRoot, 'git-bash.exe'));
  }

  for (const programFiles of [
    env['ProgramFiles'] ?? 'C:\\Program Files',
    env['ProgramW6432'],
    env['ProgramFiles(x86)'],
  ]) {
    if (programFiles)
      candidates.push(win.join(programFiles, 'Git', 'git-bash.exe'));
  }
  candidates.push(win.join(localAppData, 'Programs', 'Git', 'git-bash.exe'));
  candidates.push(win.join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe'));
  candidates.push(
    env['ComSpec'] ??
      win.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'),
  );

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = win.normalize(candidate).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The argv, cwd and console mode one terminal launch uses. */
export interface TerminalLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly detached: boolean;
  readonly needsConsole: boolean;
}

/**
 * Whether a path is absolute under EITHER convention.
 *
 * The guard exists to reject a relative path, and both conventions agree on
 * what relative looks like. `path.isAbsolute` alone is the HOST's convention,
 * which is wrong whenever the target platform is not the host: `C:\Git\…` is
 * not absolute to POSIX, and `/usr/bin/xterm` is not absolute to win32. In
 * production the two always match, so only the suite crosses them — and it
 * crosses them in both directions, on a Windows workstation and on Linux CI.
 */
function isAbsoluteOnEitherPlatform(candidate: string): boolean {
  return path.win32.isAbsolute(candidate) || path.posix.isAbsolute(candidate);
}

function launcherName(executablePath: string): string {
  const base = executablePath.split(/[\\/]/).pop() ?? '';
  return base.toLowerCase().replace(/\.exe$/, '');
}

/**
 * Build the launch for a detected terminal.
 *
 * Every argument is an argv element — nothing is joined into a shell string.
 * `wt.exe` and `cmd.exe` receive NO path at all: both start in `cwd`, which
 * keeps the root away from `wt`'s `;` sub-command parser and from `cmd`'s own
 * command-line re-parsing.
 *
 * Windows GUI launchers (`git-bash.exe`, `wt.exe`) get `needsConsole` so the
 * spawner does not start them hidden; the `cmd.exe /c start` trampoline stays
 * hidden and `start` opens the visible console.
 */
export function prepareTerminalLaunch(
  target: EditorTarget,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): TerminalLaunch {
  if (target.id !== 'terminal')
    throw new Error(`${target.displayName} is not a terminal`);
  if (!target.executablePath)
    throw new Error(`${target.displayName} has no executable launch path`);
  if (!isAbsoluteOnEitherPlatform(workspaceRoot))
    throw new Error('Workspace root must be absolute');
  if (!isAbsoluteOnEitherPlatform(target.executablePath))
    throw new Error('Terminal executable must be absolute');

  const cwd = path.normalize(workspaceRoot);
  const command = path.normalize(target.executablePath);
  const detached = platform !== 'win32';
  const base = { command, cwd, detached };

  switch (launcherName(command)) {
    case 'git-bash':
      return { ...base, args: [`--cd=${cwd}`], needsConsole: true };
    case 'wt':
      return { ...base, args: ['-d', '.'], needsConsole: true };
    case 'cmd':
      return {
        ...base,
        args: ['/d', '/c', 'start', '', 'cmd.exe'],
        needsConsole: false,
      };
    case 'open':
      return { ...base, args: ['-a', 'Terminal', cwd], needsConsole: false };
    case 'gnome-terminal':
    case 'xfce4-terminal':
      return {
        ...base,
        args: [`--working-directory=${cwd}`],
        needsConsole: false,
      };
    case 'konsole':
      return { ...base, args: ['--workdir', cwd], needsConsole: false };
    default:
      // x-terminal-emulator, xterm and anything else start in their cwd.
      return { ...base, args: [], needsConsole: false };
  }
}

/**
 * How long a freshly started terminal candidate is watched for an early exit.
 *
 * The window has to cover the stub's error print (`wt.exe`'s app alias with an
 * uninstalled package starts, prints and exits within a few hundred
 * milliseconds), and it is the price every healthy GUI terminal adds to the
 * launch call. 1.5 s keeps both inside budget.
 */
export const TERMINAL_EXIT_PROBE_MS = 1500;

/**
 * Launch a detected external terminal at `workspaceRoot`.
 *
 * Goes through the host's `IProcessSpawner` like every editor launch. POSIX
 * launches are detached (own process group), so closing Ptah leaves the
 * terminal open. The port exposes no `unref`; the spawner owns the child's
 * lifetime bookkeeping.
 *
 * The detected executable is only the FIRST candidate. Every platform's
 * built-in list ({@link terminalExecutableCandidates}) supplies the rest, and
 * a candidate that never starts, reports an `error`, or exits non-zero inside
 * {@link TERMINAL_EXIT_PROBE_MS} hands the launch to the next one — the
 * broken `WindowsApps\wt.exe` app-alias stub is exactly such a start-then-die.
 * Every candidate is watched, including the last one: a process that starts
 * and then dies inside the probe window is still a failed launch even when no
 * fallback remains.
 * This is the ONE fallback location; the RPC layer does not retry candidates.
 */
export async function spawnTerminalProcess(
  spawner: IProcessSpawner,
  target: EditorTarget,
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const candidatePaths: string[] = [];
  const executablePath = target.executablePath;
  if (executablePath) {
    candidatePaths.push(executablePath);
    const all = terminalExecutableCandidates(
      platform,
      process.env,
      os.homedir(),
    );
    const targetIndex = all.findIndex(
      (candidate) =>
        normalizeForComparison(candidate, platform) ===
        normalizeForComparison(executablePath, platform),
    );
    const fallbackStart = targetIndex >= 0 ? targetIndex + 1 : 0;
    for (let i = fallbackStart; i < all.length; i++) {
      const nextCandidate = all[i];
      if (!candidatePaths.includes(nextCandidate)) {
        candidatePaths.push(nextCandidate);
      }
    }
  }

  if (candidatePaths.length === 0) {
    const launch = prepareTerminalLaunch(target, workspaceRoot, platform);
    const handle = spawner.spawnProcess({
      command: launch.command,
      args: launch.args,
      cwd: launch.cwd,
      env: process.env,
      detached: launch.detached,
      needsConsole: launch.needsConsole,
    });
    if ((await handle.whenSpawned) === null)
      throw new Error(`Failed to launch ${target.displayName}`);
    return;
  }

  let lastError: Error | undefined;
  for (const candidatePath of candidatePaths) {
    try {
      const candidateTarget: EditorTarget = {
        ...target,
        executablePath: candidatePath,
      };
      const launch = prepareTerminalLaunch(
        candidateTarget,
        workspaceRoot,
        platform,
      );
      const handle = spawner.spawnProcess({
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        env: process.env,
        detached: launch.detached,
        needsConsole: launch.needsConsole,
      });
      const pid = await handle.whenSpawned;
      if (pid !== null && !(await exitsInsideProbeWindow(handle))) {
        return;
      }
      lastError = new Error(`Failed to launch ${target.displayName}`);
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error(`Failed to launch ${target.displayName}`);
}

/**
 * One candidate path compared the way the built-in list is compared: Windows
 * paths case-insensitively through `path.win32`, POSIX paths through
 * `path.posix`.
 */
function normalizeForComparison(
  candidatePath: string,
  platform: NodeJS.Platform,
): string {
  const normalized = (platform === 'win32' ? path.win32 : path.posix).normalize(
    candidatePath,
  );
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * Watch a freshly started candidate for {@link TERMINAL_EXIT_PROBE_MS} and
 * decide whether it died inside the window.
 *
 * Resolves `true` (failed, next candidate) on an `error` or an exit with any
 * code but `0`. Resolves `false` (stable) once the window passes with the
 * child alive, or the child exits `0`: `git-bash.exe`, the `cmd.exe /c start`
 * trampoline and a healthy `wt.exe` app alias all exit `0` at once on purpose
 * once the terminal they hand the request to owns it, and that is a working
 * launch. A `WindowsApps` alias whose package is missing exits NON-zero, so
 * the exit code alone separates the two — inferring breakage from the alias
 * path would send a good Windows Terminal launch on to `cmd.exe` and open two
 * windows.
 *
 * Everything comes off the `IProcessSpawner`'s handle — `exitCode` covers the
 * child that died between `whenSpawned` and the listeners, the listeners
 * cover the rest, and the timer never keeps the host alive past a quit.
 */
function exitsInsideProbeWindow(
  handle: SpawnedProcessHandle,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (failed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      handle.off('exit', onExit);
      handle.off('error', onError);
      resolve(failed);
    };
    const onExit: ProcessExitListener = (code) => {
      finish(code !== 0);
    };
    const onError: ProcessErrorListener = () => finish(true);
    const timer = setTimeout(() => finish(false), TERMINAL_EXIT_PROBE_MS);
    timer.unref();
    handle.once('exit', onExit);
    handle.once('error', onError);
    if (handle.exitCode !== null) {
      finish(handle.exitCode !== 0);
    }
  });
}

/** How a "run this program in a terminal window" launch ended. */
export type ProgramTerminalLaunchResult =
  | 'launched'
  | 'no-terminal'
  | 'launch-failed';

/** macOS: Terminal.app runs `item 1 of argv`, quoted by AppleScript itself. */
const MAC_OSASCRIPT = '/usr/bin/osascript';

/**
 * The argv that opens `terminalPath` with `program` running inside it
 * (TASK_2026_2421: the guided CLI sign-in).
 *
 * `program` is ONE argv element on every emulator — never a shell string.
 * Linux flags are pinned per emulator (A8): gnome-terminal takes the command
 * after `--` (`-e` is deprecated since 3.26), xfce4-terminal after `-x`, and
 * konsole, xterm and the Debian `x-terminal-emulator` link after `-e`. macOS
 * goes through `osascript`, which receives the path as a script argument and
 * quotes it with `quoted form of`, so the path is never AppleScript source.
 */
export function prepareProgramTerminalLaunch(
  terminalPath: string,
  program: string,
): { readonly command: string; readonly args: readonly string[] } {
  if (!isAbsoluteOnEitherPlatform(terminalPath))
    throw new Error('Terminal executable must be absolute');
  if (!isAbsoluteOnEitherPlatform(program))
    throw new Error('Program must be absolute');

  switch (launcherName(terminalPath)) {
    case 'osascript':
      return {
        command: terminalPath,
        args: [
          '-e',
          'on run argv',
          '-e',
          'tell application "Terminal" to do script (quoted form of item 1 of argv)',
          '-e',
          'tell application "Terminal" to activate',
          '-e',
          'end run',
          program,
        ],
      };
    case 'gnome-terminal':
      return { command: terminalPath, args: ['--', program] };
    case 'xfce4-terminal':
      return { command: terminalPath, args: ['-x', program] };
    case 'konsole':
    case 'xterm':
    case 'x-terminal-emulator':
      return { command: terminalPath, args: ['-e', program] };
    default:
      throw new Error(`Unsupported terminal: ${launcherName(terminalPath)}`);
  }
}

/**
 * Windows: the argv of the hidden `cmd.exe` trampoline that opens `program` in
 * a new console window (TASK_2026_2421 review: the sign-in window must be the
 * CLI's real standard input and output).
 *
 * `start` creates the console without redirecting the program's standard
 * handles, so they ARE that console, whatever the trampoline's own stdio is.
 * The empty argument is `start`'s window title, which keeps a quoted program
 * path from being read as the title. `/d` skips the user's AutoRun commands.
 *
 * `program` is one argv element, but `cmd` re-parses its command line, and
 * Node quotes an element only when it holds whitespace. A path holding a `cmd`
 * metacharacter (`% " & | < > ^ , ; = !`) or a line break is therefore refused
 * (`null`) rather than handed to `cmd` as source. None occurs in a normal
 * install path; the guide then keeps its manual sign-in steps.
 */
export function prepareWindowsProgramLaunch(
  program: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly command: string; readonly args: readonly string[] } | null {
  if (!path.win32.isAbsolute(program)) throw new Error('Program must be absolute');
  // `, ; =` split an unquoted cmd token; `!` expands under delayed expansion.
  if (/[%"&|<>^,;=!\r\n]/.test(program)) return null;
  const cmd =
    env['ComSpec'] ??
    path.win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe');
  return { command: cmd, args: ['/d', '/c', 'start', '', program] };
}

/**
 * Open a visible terminal window running `program` (an absolute path) in
 * `cwd`. Ptah never reads the window's input or output.
 *
 * - Windows: a hidden `cmd.exe /d /c start "" <program>` trampoline (see
 *   {@link prepareWindowsProgramLaunch}). `start` creates a NEW console and
 *   gives the program that console's input and output, so the user can read
 *   and answer the CLI's prompts. Spawning the program directly would not:
 *   the spawner binds an output-free child's stdio to the null device, so a
 *   visible window would show nothing and accept no input.
 * - macOS: Terminal.app through `osascript`. A non-zero exit (typically a
 *   denied Automation permission) is `launch-failed` (A4).
 * - Linux: the first installed emulator of {@link terminalExecutableCandidates}
 *   that stays up through {@link TERMINAL_EXIT_PROBE_MS}; none installed is
 *   `no-terminal`, every one failing is `launch-failed`.
 *
 * Every launch is watched for the same early death as {@link spawnTerminalProcess}.
 */
export async function spawnProgramInTerminal(
  spawner: IProcessSpawner,
  program: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = (candidate) =>
    fs.existsSync(candidate),
): Promise<ProgramTerminalLaunchResult> {
  if (!isAbsoluteOnEitherPlatform(program))
    throw new Error('Program must be absolute');

  if (platform === 'win32') {
    const launch = prepareWindowsProgramLaunch(program, process.env);
    if (launch === null) return 'launch-failed';
    // The trampoline is hidden and output-free; `start` opens the visible
    // console and `cwd` reaches the program through the trampoline's own cwd.
    return startAndProbe(spawner, {
      command: launch.command,
      args: launch.args,
      cwd,
      env: process.env,
      ignoreStdio: true,
    });
  }

  const terminals =
    platform === 'darwin'
      ? [MAC_OSASCRIPT]
      : terminalExecutableCandidates(platform, process.env, os.homedir()).filter(
          exists,
        );
  if (terminals.length === 0) return 'no-terminal';

  for (const terminal of terminals) {
    const launch = prepareProgramTerminalLaunch(terminal, program);
    const result = await startAndProbe(spawner, {
      command: launch.command,
      args: launch.args,
      cwd,
      env: process.env,
      detached: true,
    });
    if (result === 'launched') return result;
  }
  return 'launch-failed';
}

async function startAndProbe(
  spawner: IProcessSpawner,
  request: ProcessSpawnRequest,
): Promise<'launched' | 'launch-failed'> {
  try {
    const handle = spawner.spawnProcess(request);
    const pid = await handle.whenSpawned;
    if (pid === null) return 'launch-failed';
    return (await exitsInsideProbeWindow(handle)) ? 'launch-failed' : 'launched';
  } catch {
    // degradation-audit: reported — a spawn that throws is a failed launch;
    // the caller maps it to `launch-failed` and the user keeps the manual steps.
    return 'launch-failed';
  }
}
