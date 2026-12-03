import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MACHINE_SSH_ALIAS_PATTERN } from '@ptah-extension/shared';

export function validateSshAlias(alias: string): string {
  if (!MACHINE_SSH_ALIAS_PATTERN.test(alias))
    throw new Error(
      'Invalid SSH alias. Use 1–64 letters, digits, dots, underscores or hyphens, starting with a letter or digit.',
    );
  return alias;
}

export async function listSshAliases(
  read: (path: string, encoding: 'utf8') => Promise<string> = readFile,
  home: string = homedir(),
): Promise<string[]> {
  let config: string;
  try {
    config = await read(join(home, '.ssh', 'config'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const aliases = new Set<string>();
  for (const line of config.split(/\r?\n/)) {
    const match = /^\s*Host\s+(.+?)\s*(?:#.*)?$/i.exec(line);
    if (!match) continue;
    for (const alias of match[1].split(/\s+/)) {
      if (MACHINE_SSH_ALIAS_PATTERN.test(alias)) aliases.add(alias);
    }
  }
  return [...aliases];
}

export interface SshRoute {
  readonly alias: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly proxyJump: string | null;
}

export interface SshCommandResult {
  readonly status: 'exited' | 'timeout' | 'failed';
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type RunSshCommand = (
  executable: 'ssh' | 'ssh-keyscan',
  args: readonly string[],
  options: { signal?: AbortSignal; env?: NodeJS.ProcessEnv },
) => Promise<SshCommandResult>;

export const runSshCommand: RunSshCommand = (executable, args, options) =>
  new Promise((resolve) => {
    execFile(
      executable,
      [...args],
      {
        ...options,
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: 12_000,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        const status =
          typeof code === 'number'
            ? 'exited'
            : error?.killed && error.signal === 'SIGKILL'
              ? 'timeout'
              : 'failed';
        resolve({
          status,
          code: typeof code === 'number' ? code : null,
          stdout,
          stderr,
        });
      },
    ).stdin?.end();
  });

export function sshOptions(options: readonly string[]): string[] {
  return options.flatMap((option) => ['-o', option]);
}

export function resolvedSshOptions(route: SshRoute): string[] {
  return [
    'Hostname=' + route.host,
    'Port=' + route.port,
    'User=' + route.user,
    'CanonicalizeHostname=no',
    route.proxyJump ? 'ProxyJump=' + route.proxyJump : 'ProxyCommand=none',
  ];
}

export async function readOpenSshVersion(
  run: RunSshCommand,
  signal: AbortSignal,
): Promise<{ tooOld: boolean; supportsReporter: boolean } | undefined> {
  const version = await run('ssh', ['-V'], { signal });
  const match = /(?:^|\n)OpenSSH(?:_for_Windows)?_(\d+)\.(\d+)/.exec(
    version.stderr + '\n' + version.stdout,
  );
  if (version.status !== 'exited' || version.code !== 0 || !match) return;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return {
    tooOld: major < 7 || (major === 7 && minor < 6),
    supportsReporter: major > 8 || (major === 8 && minor >= 5),
  };
}

const unsupportedKnownHostsCommand =
  /^command-line(?::? line 0)?: (?:Bad|Unsupported) configuration option: knownhostscommand\s*$/im;

export async function lacksKnownHostsCommand(
  alias: string,
  stderr: string,
  run: RunSshCommand,
  signal: AbortSignal,
): Promise<boolean> {
  if (!unsupportedKnownHostsCommand.test(stderr)) return false;
  // A remote banner can appear in stderr. Confirm the parse error offline.
  const config = await run(
    'ssh',
    ['-G', '-o', 'KnownHostsCommand=none', '--', validateSshAlias(alias)],
    { signal },
  );
  return (
    config.status === 'exited' &&
    config.code === 255 &&
    unsupportedKnownHostsCommand.test(config.stderr)
  );
}

export class SshAliasResolutionError extends Error {
  constructor(readonly reason: 'invalid-route' | 'ssh-unreachable') {
    super(
      reason === 'invalid-route'
        ? 'Unsupported SSH alias route'
        : 'Could not resolve SSH alias',
    );
    this.name = 'SshAliasResolutionError';
  }
}

const safeUser = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function safeHost(host: string): boolean {
  return (
    host.length <= 253 &&
    (/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(host) ||
      (!host.includes('%') && isIP(host) === 6))
  );
}

function validPort(port: string): boolean {
  return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
}

function normalizeJump(jump: string): string {
  // OpenSSH builds its own ProxyCommand for ProxyJump. Keep shell metacharacters
  // out of the user, host and port it interpolates into that command.
  const match =
    /^(?:ssh:\/\/)?(?:([^@]+)@)?(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(jump);
  if (!match) throw new SshAliasResolutionError('invalid-route');
  const [, user, address, port] = match;
  const bracketed = address.startsWith('[');
  const host = bracketed ? address.slice(1, -1) : address;
  if (
    (user && !safeUser.test(user)) ||
    !safeHost(host) ||
    (bracketed && !isIP(host)) ||
    (port && !validPort(port))
  ) {
    throw new SshAliasResolutionError('invalid-route');
  }
  return `${user ? `${user}@` : ''}${address}${port ? `:${Number(port)}` : ''}`;
}

export async function resolveSshAlias(
  alias: string,
  signal?: AbortSignal,
  run: RunSshCommand = runSshCommand,
): Promise<SshRoute> {
  validateSshAlias(alias);
  // Let OpenSSH apply Host, Match and conditional Include in operator order.
  const result = await run('ssh', ['-G', '--', alias], { signal });
  if (result.status !== 'exited' || result.code !== 0 || signal?.aborted) {
    throw new SshAliasResolutionError('ssh-unreachable');
  }
  const config = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const separator = line.indexOf(' ');
    if (separator > 0)
      config.set(line.slice(0, separator), line.slice(separator + 1));
  }
  const host = config.get('hostname') ?? '';
  const port = config.get('port') ?? '';
  const user = config.get('user') ?? '';
  const jump = config.get('proxyjump');
  const proxyCommand = config.get('proxycommand');
  if (
    !safeHost(host) ||
    !validPort(port) ||
    !safeUser.test(user) ||
    (proxyCommand && proxyCommand !== 'none') ||
    (jump && jump.length > 1024)
  ) {
    throw new SshAliasResolutionError('invalid-route');
  }
  const proxyJump =
    jump && jump !== 'none'
      ? jump.split(',').map(normalizeJump).join(',')
      : null;
  return {
    alias,
    host: host.toLowerCase(),
    port: Number(port),
    user,
    proxyJump,
  };
}
