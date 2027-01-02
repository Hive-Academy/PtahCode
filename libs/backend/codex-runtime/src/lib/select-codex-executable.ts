import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, parse, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runProcessToCompletion, type IProcessSpawner } from '@ptah-extension/platform-core';

export const CODEX_MIN_SUPPORTED_VERSION = '0.165.0';
export const CODEX_API_MIN_SUPPORTED_VERSION = '0.177.3';
export const CODEX_API_APP_SERVER_ARGS = Object.freeze([
  'app-server',
  '-c', 'shell_environment_policy.ignore_default_excludes=false',
  '-c', 'features.shell_snapshot=false',
] as const);
const PROBE_TIMEOUT_MS = 7_000;
export type CodexExecutableOrigin = 'installed' | 'bundled';
export interface CodexExecutableSelection {
  readonly path: string;
  readonly version: string;
  readonly source: CodexExecutableOrigin;
  readonly reason: string;
  /** Raw `--version` output (bounded), so prerelease and stable builds stay distinct. */
  readonly reportedVersion?: string;
}
export interface CodexExecutableProbes {
  installedCandidates(): Promise<readonly string[]>;
  bundledCandidate(): Promise<string | undefined>;
  canonicalNativePath(path: string): Promise<string | undefined>;
  readVersion(path: string, timeoutMs: number): Promise<string>;
}
export interface CodexSelection {
  readonly selected: CodexExecutableSelection;
  readonly bundledFallback?: CodexExecutableSelection;
}
export interface CodexSelectionSnapshotPort {
  selectForOpen(): Promise<CodexSelection>;
  current(): CodexExecutableSelection | undefined;
  activateFallback(failed: CodexExecutableSelection, method?: string): Promise<CodexExecutableSelection>;
  markUnsupported(failed: CodexExecutableSelection, method: string): void;
}

const versionPattern = /(?:^|[^\w.])v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?=$|[^\w.+-])/;
function versionParts(value: string): { parts: readonly number[]; prerelease: boolean } | undefined {
  const match = versionPattern.exec(value.trim());
  if (!match) return undefined;
  if ([match[1], match[2], match[3]].some((part) => part.length > 1 && part.startsWith('0'))) return undefined;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (parts.some((part) => !Number.isSafeInteger(part))) return undefined;
  return { parts, prerelease: Boolean(match[4]) };
}
export function parseCodexVersion(output: string): string | undefined {
  const parsed = versionParts(output);
  return parsed?.parts.join('.');
}
export function isCodexVersionSupported(version: string, minimum = CODEX_MIN_SUPPORTED_VERSION): boolean {
  const candidate = versionParts(version);
  const floor = versionParts(minimum);
  if (!candidate || !floor) return false;
  for (let index = 0; index < 3; index++) {
    if (candidate.parts[index] !== floor.parts[index])
      return candidate.parts[index] > floor.parts[index];
  }
  return !candidate.prerelease || floor.prerelease;
}

const guardRefusal = /shell_snapshot|ignore_default_excludes|unexpected argument|unknown option/i;
const configRefusal = /config.*(?:error|invalid|reject|unknown|failed|refus)|(?:error|invalid|reject|unknown|failed|refus).*config/i;
const guardChecks = new Map<string, { mtimeMs: number; size: number; result: Promise<boolean> }>();

/** Keep only OS paths required to start a native process, never caller credentials. */
function guardProbePaths(): NodeJS.ProcessEnv {
  const paths: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(process.env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (/^(SYSTEMROOT|WINDIR|TMP|TEMP|TMPDIR)$/.test(name)) paths[name] = process.env[key];
  }
  return paths;
}

/**
 * Codex writes notifications (for example configWarning) after the initialize reply,
 * so read stdout as JSON lines and accept only a successful reply with id 1.
 */
export function initializeAccepted(stdout: string): boolean {
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    let reply: { id?: unknown; error?: unknown; result?: { userAgent?: unknown } };
    try {
      reply = JSON.parse(line);
    } catch {
      // degradation-audit: reported - malformed startup replies fail the pre-key gate.
      return false;
    }
    if (reply?.id === 1) return !reply.error && typeof reply.result?.userAgent === 'string';
  }
  return false;
}

/** No project config, login, thread or model requests. */
async function probeApiGuards(path: string): Promise<boolean> {
  const home = await mkdtemp(join(tmpdir(), 'ptah-codex-probe-'));
  try {
    return await new Promise<boolean>((resolveProbe) => {
      const child = execFile(path, CODEX_API_APP_SERVER_ARGS, {
        cwd: home,
        env: {
          ...guardProbePaths(),
          HOME: home, USERPROFILE: home, CODEX_HOME: home,
          CODEX_DISABLE_NETWORK: '1',
          HTTP_PROXY: 'http://127.0.0.1:0', HTTPS_PROXY: 'http://127.0.0.1:0',
        },
        windowsHide: true, timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024, encoding: 'utf8',
      }, (error, stdout, stderr) => {
        if (error || guardRefusal.test(stderr) || configRefusal.test(stderr)) {
          resolveProbe(false);
          return;
        }
        resolveProbe(initializeAccepted(stdout));
      });
      // Keep stdin open through initialize. EOF before a reply can race startup.
      child.stdin?.on('error', () => child.kill('SIGKILL'));
      child.stdout?.on('data', (chunk: string) => {
        if (chunk.includes('\n')) child.stdin?.end();
      });
      child.stdin?.write(JSON.stringify({
        id: 1, method: 'initialize',
        params: {
          clientInfo: { name: 'ptah_guard_probe', version: '1' },
          capabilities: { experimentalApi: true },
        },
      }) + '\n');
    });
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 2 });
  }
}

async function acceptsApiGuards(path: string): Promise<boolean> {
  const { mtimeMs, size } = await stat(path);
  const cached = guardChecks.get(path);
  if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.result;
  const result = probeApiGuards(path);
  guardChecks.set(path, { mtimeMs, size, result });
  let supported = false;
  try {
    supported = await result;
    return supported;
  } finally {
    // Share pending probes, but never let failure evict a newer binary's check.
    if (!supported && guardChecks.get(path)?.result === result) guardChecks.delete(path);
  }
}

/** Call before reading credentials and again when switching to a fallback binary. */
export async function assertCodexApiExecutableSupported(
  executable: CodexExecutableSelection,
  fallback?: CodexExecutableSelection,
): Promise<void> {
  for (const candidate of fallback ? [executable, fallback] : [executable]) {
    const reported = candidate.reportedVersion ?? candidate.version;
    if (isCodexVersionSupported(reported, CODEX_API_MIN_SUPPORTED_VERSION)) {
      try {
        if (await acceptsApiGuards(candidate.path)) continue;
      } catch {
        // degradation-audit: reported - withhold paths, diagnostics and error causes.
      }
    }
    const version = parseCodexVersion(reported) ?? 'unknown';
    throw new Error(
      'Installed Codex ' + version + ' does not support Codex (API) ' +
      '(requires 0.177.3 or newer with shell isolation guards). Update Codex CLI to use Codex (API).',
    );
  }
}

export class CodexExecutableUnavailableError extends Error {
  constructor(minimum: string) {
    // No "or update Ptah's bundled Codex" any more: Ptah ships no Codex copy
    // (`.ptah/specs/drop-bundled-codex-sdk/`), so installing or updating the
    // CLI is the only remedy this message can honestly offer.
    super(`No supported Codex is available. Install Codex ${minimum} or newer.`);
    this.name = 'CodexExecutableUnavailableError';
  }
}

export async function selectCodexExecutable(
  probes: CodexExecutableProbes,
  minimum = CODEX_MIN_SUPPORTED_VERSION,
): Promise<CodexSelection> {
  const seen = new Set<string>();
  let oldInstalled: string | undefined;
  const inspect = async (candidate: string, source: CodexExecutableOrigin): Promise<CodexExecutableSelection | undefined> => {
    try {
      const path = await probes.canonicalNativePath(candidate);
      if (!path || seen.has(path)) return undefined;
      seen.add(path);
      const output = await probes.readVersion(path, PROBE_TIMEOUT_MS);
      const version = parseCodexVersion(output);
      if (!version || !isCodexVersionSupported(output, minimum)) {
        if (source === 'installed' && version) oldInstalled ??= version;
        return undefined;
      }
      return { path, version, source, reportedVersion: output.trim().slice(0, 128), reason: source === 'installed'
        ? `Using installed Codex ${version}.`
        : oldInstalled
          ? `Installed Codex ${oldInstalled} is below the supported minimum ${minimum}; using bundled Codex ${version}.`
          : `Installed Codex was not found or could not be started; using bundled Codex ${version}.` };
    } catch {
      // degradation-audit: reported - an unreadable candidate is skipped; a supported bundle or terminal error reports the outcome.
      return undefined;
    }
  };
  let installed: readonly string[] = [];
  try {
    installed = await probes.installedCandidates();
  } catch {
    // degradation-audit: reported - a failed installed discovery is represented by the bundled selection reason.
  }
  const bundle = async (): Promise<string | undefined> => {
    try { return await probes.bundledCandidate(); }
    catch {
      // degradation-audit: reported - the selector raises a safe unavailable error when the bundle cannot be found.
      return undefined;
    }
  };
  for (const candidate of installed) {
    const selected = await inspect(candidate, 'installed');
    if (selected) {
      const bundledPath = await bundle();
      const bundledFallback = bundledPath ? await inspect(bundledPath, 'bundled') : undefined;
      return { selected, ...(bundledFallback ? { bundledFallback } : {}) };
    }
  }
  const bundledPath = await bundle();
  const selected = bundledPath ? await inspect(bundledPath, 'bundled') : undefined;
  if (!selected) throw new CodexExecutableUnavailableError(minimum);
  return { selected };
}

/** One snapshot per host scope. selectForOpen always probes again. */
export class CodexSelectionSnapshot implements CodexSelectionSnapshotPort {
  private selection?: CodexSelection;
  private generation = 0;
  private readonly fallbackByInstalled = new WeakMap<CodexExecutableSelection, CodexExecutableSelection>();
  /** The fallback that an earlier call activated, so a repeated call (a reopen that a grant held) gets the same one. */
  private readonly activatedFallback = new WeakMap<CodexExecutableSelection, CodexExecutableSelection>();
  // Keyed by canonical path + reported version: another executable, or a new
  // build at the same path, is probed again instead of inheriting the mark.
  private readonly unsupportedInstalled = new Map<string, string>();
  private static unsupportedKey(selection: CodexExecutableSelection): string {
    return `${selection.path}\u0000${selection.reportedVersion ?? selection.version}`;
  }
  constructor(private readonly probes: CodexExecutableProbes) {}
  async selectForOpen(): Promise<CodexSelection> {
    const generation = ++this.generation;
    const resolved = await selectCodexExecutable(this.probes);
    const method = resolved.selected.source === 'installed'
      ? this.unsupportedInstalled.get(CodexSelectionSnapshot.unsupportedKey(resolved.selected)) : undefined;
    const bundledFallback = resolved.bundledFallback;
    const selected = method && bundledFallback
      ? { ...bundledFallback,
        reason: `Installed Codex ${resolved.selected.version} lacks required method ${method}; using bundled Codex ${bundledFallback.version}.` }
      : resolved.selected;
    const selection: CodexSelection = Object.freeze({
      selected: Object.freeze(selected),
      ...(bundledFallback ? { bundledFallback: Object.freeze(bundledFallback) } : {}),
    });
    if (selection.selected.source === 'installed' && selection.bundledFallback)
      this.fallbackByInstalled.set(selection.selected, selection.bundledFallback);
    if (generation === this.generation) this.selection = selection;
    return selection;
  }
  current(): CodexExecutableSelection | undefined { return this.selection?.selected; }
  markUnsupported(failed: CodexExecutableSelection, method: string): void {
    if (failed.source !== 'installed') return;
    this.unsupportedInstalled.set(CodexSelectionSnapshot.unsupportedKey(failed), method);
    const bundledFallback = this.fallbackByInstalled.get(failed);
    if (this.selection?.selected === failed && bundledFallback)
      this.selection = { selected: {
        ...bundledFallback,
        reason: `Installed Codex ${failed.version} lacks required method ${method}; using bundled Codex ${bundledFallback.version}.`,
      } };
  }
  async activateFallback(failed: CodexExecutableSelection, method?: string): Promise<CodexExecutableSelection> {
    const activated = this.activatedFallback.get(failed);
    if (activated) return activated;
    const wasCurrent = this.selection?.selected === failed;
    if (failed.source === 'installed') this.markUnsupported(failed, method ?? 'unknown');
    const bundledFallback = this.fallbackByInstalled.get(failed);
    if (failed.source !== 'installed' || !bundledFallback)
      throw new CodexExecutableUnavailableError(CODEX_MIN_SUPPORTED_VERSION);
    this.fallbackByInstalled.delete(failed);
    const fallback = { ...bundledFallback,
      reason: `Installed Codex ${failed.version} lacks required method ${method ?? 'unknown'}; using bundled Codex ${bundledFallback.version}.` };
    this.activatedFallback.set(failed, fallback);
    if (wasCurrent)
      this.selection = { selected: fallback };
    return fallback;
  }
}

export interface NodeCodexExecutableProbeOptions {
  /**
   * Runs `--version` through this spawner. Electron passes its off-thread
   * spawner: a direct `execFile` is a synchronous `CreateProcessW` on Windows
   * that blocks the main process. Without one the probe calls `execFile`.
   */
  readonly processSpawner?: IProcessSpawner;
}

/** Host supplies its bundled native path through a callback; no package dependency enters this library. */
export function createNodeCodexExecutableProbes(
  bundledCandidate: () => Promise<string | undefined>,
  options: NodeCodexExecutableProbeOptions = {},
): CodexExecutableProbes {
  const versionCache = new Map<string, {
    readonly mtimeMs: number;
    readonly size: number;
    readonly parsedVersion: string;
    readonly output: string;
  }>();
  const windows = process.platform === 'win32';
  const nativeName = windows ? 'codex.exe' : 'codex';
  const target = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const triple = windows ? `${target}-pc-windows-msvc`
    : process.platform === 'darwin' ? `${target}-apple-darwin`
      : process.platform === 'linux' ? `${target}-unknown-linux-musl` : undefined;
  const packageName = triple ? `codex-${process.platform === 'win32' ? 'win32' : process.platform}-${process.arch}` : undefined;
  const nativePackageCandidates = (cliPath: string): string[] => {
    if (!triple || !packageName) return [];
    const cliDir = dirname(cliPath);
    const roots = [
      join(cliDir, 'node_modules', '@openai', packageName),
      join(cliDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', packageName),
      join(dirname(cliDir), 'lib', 'node_modules', '@openai', packageName),
    ];
    if (basename(cliDir) === 'bin' && basename(dirname(cliDir)) === 'codex') {
      const scopeDir = dirname(dirname(cliDir));
      roots.push(join(scopeDir, packageName));
      roots.push(join(dirname(scopeDir), 'node_modules', '@openai', packageName));
    }
    return roots.flatMap((root) => ['bin', 'codex'].map((layout) =>
      join(root, 'vendor', triple, layout, nativeName)));
  };
  const runVersion = async (
    path: string,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string }> => {
    const spawner = options.processSpawner;
    if (!spawner) {
      return promisify(execFile)(path, ['--version'], {
        timeout: timeoutMs, windowsHide: true, shell: false, maxBuffer: 16 * 1024,
      });
    }
    const result = await runProcessToCompletion(
      spawner,
      { command: path, args: ['--version'], env: process.env },
      { timeoutMs, maxOutputBytes: 16 * 1024 },
    );
    // Same failures as execFile: a timeout or a non-zero exit rejects.
    if (result.timedOut)
      throw new Error(`Codex --version timed out after ${timeoutMs} ms`);
    if (result.exitCode !== 0)
      throw new Error(`Codex --version exited with ${result.exitCode ?? result.signal}`);
    return result;
  };
  return {
    async installedCandidates() {
      const home = homedir();
      const pathDirs = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean);
      const dirs = [...pathDirs, join(home, '.codex', 'bin'), join(home, '.local', 'bin'),
        join(home, '.npm-global', 'bin'), '/usr/local/bin', '/usr/bin',
        '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin',
        ...(process.env['NVM_BIN'] ? [process.env['NVM_BIN']] : []),
        ...(windows ? [join(process.env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), 'npm')] : [])];
      const names = windows ? ['codex.exe', 'codex.cmd', 'codex.ps1'] : ['codex'];
      return dirs.flatMap((dir) => names.map((name) => join(dir, name)));
    },
    bundledCandidate,
    async canonicalNativePath(candidate) {
      const ext = parse(candidate).ext.toLowerCase();
      let resolvedCandidate: string;
      try {
        if (!(await stat(candidate)).isFile()) return undefined;
        resolvedCandidate = await realpath(resolve(candidate));
      } catch {
        // degradation-audit: reported - an absent or unreadable candidate is skipped; selection reports the eventual outcome.
        return undefined;
      }
      const resolvedExt = parse(resolvedCandidate).ext.toLowerCase();
      const shim = ext === '.cmd' || ext === '.ps1' || ext === '.js' ||
        resolvedExt === '.cmd' || resolvedExt === '.ps1' || resolvedExt === '.js';
      const candidates = shim
        ? [join(dirname(candidate), nativeName), ...nativePackageCandidates(candidate),
          ...nativePackageCandidates(resolvedCandidate)]
        : [resolvedCandidate];
      for (const item of candidates) {
        try {
          const path = await realpath(resolve(item));
          const info = await stat(path);
          if (!info.isFile() || (windows && parse(path).ext.toLowerCase() !== '.exe') ||
              ['.cmd', '.ps1', '.js'].includes(parse(path).ext.toLowerCase())) continue;
          await access(path, windows ? constants.F_OK : constants.X_OK);
          return path;
        } catch {
          // degradation-audit: reported - continue to the next native candidate; selector reports exhaustion.
        }
      }
      return undefined;
    },
    async readVersion(path, timeoutMs) {
      const info = await stat(path);
      const cached = versionCache.get(path);
      if (cached?.mtimeMs === info.mtimeMs && cached.size === info.size)
        return cached.output;
      const { stdout, stderr } = await runVersion(path, timeoutMs);
      const output = stdout || stderr;
      const parsedVersion = parseCodexVersion(output);
      // Keep the raw response too: the selector checks prerelease suffixes.
      if (parsedVersion) versionCache.set(path, {
        mtimeMs: info.mtimeMs, size: info.size, parsedVersion, output,
      });
      else versionCache.delete(path);
      return output;
    },
  };
}
