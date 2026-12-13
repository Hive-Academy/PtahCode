import {
  execFile,
  type ExecFileOptionsWithStringEncoding,
} from 'node:child_process';
import { stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import which from 'which';
import { BIND_HOST, EXPOSURE } from '../remote-access.constants';
import type { OwnershipRecordV1 } from '../store/remote-access-settings-store';

export type TailscaleCommand =
  | { kind: 'version' }
  | { kind: 'status' }
  | { kind: 'serve-status' }
  | { kind: 'serve-add'; tailnetPort: number; localPort: number }
  | { kind: 'serve-off'; record: OwnershipRecordV1 };

function port(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 65535)
    throw new RangeError('Invalid port');
  return value;
}
export function localTarget(localPort: number): string {
  return 'http://' + BIND_HOST + ':' + port(localPort);
}

export function ownershipLocalPort(record: OwnershipRecordV1): number {
  const localPort = Number(record.target.split(':').pop());
  const expected = buildArgs({
    kind: 'serve-add',
    tailnetPort: record.tailnetPort,
    localPort,
  });
  if (
    record.path !== '/' ||
    record.target !== expected[3] ||
    !Array.isArray(record.addArgv) ||
    record.addArgv.length !== expected.length ||
    expected.some((arg, i) => arg !== record.addArgv[i])
  )
    throw new Error('Invalid ownership record');
  return localPort;
}

export function buildArgs(cmd: TailscaleCommand): readonly string[] {
  switch (cmd.kind) {
    case 'version':
      return ['version'];
    case 'status':
      return ['status', '--json'];
    case 'serve-status':
      return ['serve', 'status', '--json'];
    case 'serve-add':
      return [
        'serve',
        '--bg',
        '--https=' + port(cmd.tailnetPort),
        localTarget(cmd.localPort),
      ];
    case 'serve-off': {
      const argv = Array.from(cmd.record.addArgv);
      ownershipLocalPort({ ...cmd.record, addArgv: argv });
      return [...argv, 'off'];
    }
    default:
      throw new Error('Unsupported Tailscale command');
  }
}

export function manualServeCommand(
  tailnetPort: number,
  localPort: number,
): string {
  return [
    'tailscale',
    ...buildArgs({ kind: 'serve-add', tailnetPort, localPort }),
  ].join(' ');
}

export interface CliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  failure?: 'timeout' | 'overflow' | 'exec';
}
export interface TailscaleCli {
  readonly path: string;
  run(command: TailscaleCommand): Promise<CliResult>;
}

type Execute = (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding,
) => Promise<CliResult>;
const execute: Execute = (file, args, options) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { ...options, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve({ exitCode: 0, stdout, stderr });
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve({
            exitCode: null,
            stdout: '',
            stderr: '',
            failure: 'overflow',
          });
        if (error.killed)
          return resolve({
            exitCode: null,
            stdout,
            stderr,
            failure: 'timeout',
          });
        if (typeof error.code === 'number')
          return resolve({ exitCode: error.code, stdout, stderr });
        resolve({ exitCode: null, stdout: '', stderr: '', failure: 'exec' });
      },
    );
  });

function locations(platform: NodeJS.Platform, programFiles: string): string[] {
  switch (platform) {
    case 'darwin':
      return [
        '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
        '/opt/homebrew/bin/tailscale',
        '/usr/local/bin/tailscale',
      ];
    case 'win32':
      return [win32.join(programFiles, 'Tailscale', 'tailscale.exe')];
    case 'linux':
      return [
        '/usr/bin/tailscale',
        '/usr/sbin/tailscale',
        '/usr/local/bin/tailscale',
        '/snap/bin/tailscale',
      ];
    default:
      return [];
  }
}

export async function findTailscale({
  platform = process.platform,
  env = process.env,
  lookup = async () => which('tailscale', { nothrow: true }),
  isFile = async (path: string) => (await stat(path)).isFile(),
  runFile = execute,
}: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  lookup?: () => Promise<string | null>;
  isFile?: (path: string) => Promise<boolean>;
  runFile?: Execute;
} = {}): Promise<TailscaleCli | null> {
  // degradation-audit: optional-capability - a failed PATH lookup falls back to the fixed install paths.
  const onPath = await lookup().catch(() => null);
  const paths = platform === 'win32' ? win32 : posix;
  const minimal: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'LOCALAPPDATA',
    'XDG_RUNTIME_DIR',
  ])
    if (env[key]) minimal[key] = env[key];
  for (const path of [
    onPath,
    ...locations(platform, env['ProgramFiles'] ?? 'C:\\Program Files'),
  ]) {
    if (
      !path ||
      !paths.isAbsolute(path) ||
      // degradation-audit: optional-capability - an unreadable candidate is skipped; no CLI shows the manual command.
      !(await isFile(path).catch(() => false))
    )
      continue;
    return {
      path,
      async run(command) {
        const args = buildArgs(command);
        try {
          return await runFile(path, args, {
            encoding: 'utf8',
            shell: false,
            windowsHide: true,
            timeout: EXPOSURE.cliTimeoutMs,
            killSignal: 'SIGKILL',
            maxBuffer: EXPOSURE.cliOutputMaxBytes,
            env: minimal,
          });
        } catch {
          return { exitCode: null, stdout: '', stderr: '', failure: 'exec' };
        }
      },
    };
  }
  return null;
}
