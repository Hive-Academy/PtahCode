import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  WORKER_METHOD_SCHEMAS,
  WORKER_REMOTE_COMMAND,
} from '@ptah-extension/worker-protocol';
import { validateSshAlias } from './ssh-alias';
import type { PinnedSshInvocation } from './ssh-host-trust';

type Spawn = typeof spawn;
export class SshWorkerCommandError extends Error {
  constructor(
    readonly code:
      | 'version-mismatch'
      | 'unreachable'
      | 'invalid-output'
      | 'invalid-options'
      | 'pin-required'
      | 'trust-required'
      | 'operator-unavailable',
    message: string,
  ) {
    super(message);
  }
}

export interface PairOptions {
  workspaces?: string[];
  ttlSeconds?: number;
}

export interface SshWorkerWorkspace {
  workspaceId: string;
  name: string;
  path: string;
}

const workspaceIdPattern = /^ws_[0-9a-f]{12}$/;

function parseWorkspaceList(value: unknown): SshWorkerWorkspace[] {
  if (!Array.isArray(value)) throw new Error('Expected a workspace list');
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object')
      throw new Error('Invalid workspace record');
    const { workspaceId, name, path } = entry as Record<string, unknown>;
    if (
      typeof workspaceId !== 'string' ||
      !workspaceIdPattern.test(workspaceId) ||
      ids.has(workspaceId) ||
      typeof name !== 'string' ||
      typeof path !== 'string'
    )
      throw new Error('Invalid workspace record');
    ids.add(workspaceId);
    return { workspaceId, name, path };
  });
}

function pairArgs({ workspaces, ttlSeconds }: PairOptions): string[] {
  if (!Array.isArray(workspaces) || workspaces.length === 0)
    throw new SshWorkerCommandError(
      'invalid-options',
      'Select at least one workspace.',
    );
  const args: string[] = [];
  for (const workspace of workspaces) {
    if (typeof workspace !== 'string' || !workspaceIdPattern.test(workspace))
      throw new SshWorkerCommandError(
        'invalid-options',
        'Invalid workspace option.',
      );
    args.push('--workspace', workspace);
  }
  if (ttlSeconds !== 600)
    throw new SshWorkerCommandError(
      'invalid-options',
      'TTL must be 600 seconds.',
    );
  return [...args, '--ttl', String(ttlSeconds)];
}

type WorkerCommand = 'status' | 'pair' | 'workspace-list';

export function runSshWorkerCommand(
  invocation: PinnedSshInvocation,
  command: 'workspace-list',
  options?: PairOptions,
  spawnChild?: Spawn,
  machineLabel?: string,
): Promise<SshWorkerWorkspace[]>;
export function runSshWorkerCommand(
  invocation: PinnedSshInvocation | string,
  command: 'status' | 'pair',
  options?: PairOptions,
  spawnChild?: Spawn,
  machineLabel?: string,
): Promise<unknown>;
export async function runSshWorkerCommand(
  invocation: PinnedSshInvocation | string,
  command: WorkerCommand,
  options: PairOptions = {},
  spawnChild: Spawn = spawn,
  machineLabel?: string,
): Promise<unknown> {
  if (typeof invocation === 'string')
    throw new SshWorkerCommandError(
      'pin-required',
      'Verify the SSH host before running worker commands.',
    );

  const alias = invocation.route.alias;
  try {
    validateSshAlias(alias);
  } catch {
    throw new SshWorkerCommandError('invalid-options', 'Invalid SSH alias.');
  }
  machineLabel ??= alias;

  let remoteArgs: string[];
  switch (command) {
    case 'status':
      remoteArgs = ['status', '--json'];
      break;
    case 'pair':
      remoteArgs = ['pair', '--json', ...pairArgs(options)];
      break;
    case 'workspace-list':
      remoteArgs = ['workspace', 'list', '--json'];
      break;
    default:
      throw new SshWorkerCommandError(
        'invalid-options',
        'Unsupported worker command.',
      );
  }
  const args = [
    ...invocation.args,
    '-T',
    '--',
    alias,
    WORKER_REMOTE_COMMAND,
    ...remoteArgs,
  ];
  return new Promise((resolve, reject) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawnChild('ssh', args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      // degradation-audit: reported - the caller receives the spawn failure as a
      // typed 'unreachable' rejection; `return` only stops this executor.
      reject(
        new SshWorkerCommandError(
          'unreachable',
          `Could not start SSH for ${machineLabel}.`,
        ),
      );
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.removeListener('data', onStdout);
      child.stderr.removeListener('data', onStderr);
      child.removeListener('close', onClose);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const fail = (error: SshWorkerCommandError, kill = false) => {
      if (settled) return;
      settled = true;
      if (kill) child.kill();
      cleanup();
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(
        new SshWorkerCommandError(
          'unreachable',
          `SSH timed out for ${machineLabel}.`,
        ),
        true,
      );
    }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const onStdout = (chunk: string) => {
      if (settled) return;
      stdout += chunk;
      if (stdout.length > 1_000_000) {
        fail(
          new SshWorkerCommandError(
            'invalid-output',
            `Worker output too large from ${machineLabel}.`,
          ),
          true,
        );
      }
    };
    const onStderr = (chunk: string) => {
      if (settled) return;
      stderr = (stderr + chunk).slice(-4096);
    };
    const onError = () => {
      fail(
        new SshWorkerCommandError(
          'unreachable',
          `SSH failed for ${machineLabel}.`,
        ),
      );
    };
    const onClose = (code: number | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 255 && /^Host key verification failed\.?\r?$/m.test(stderr)) {
        reject(
          new SshWorkerCommandError(
            'trust-required',
            'Verify the SSH host key before retrying.',
          ),
        );
        return;
      }
      if (
        code === 255 &&
        /^(?:[^\s]+: Permission denied(?: \([^\r\n]+\))?\.?|No more authentication methods to try\.)$/im.test(
          stderr,
        )
      ) {
        reject(
          new SshWorkerCommandError(
            'operator-unavailable',
            `SSH operator authentication failed for ${machineLabel}. Use a pairing code from the worker.`,
          ),
        );
        return;
      }
      if (code === 127 || (code !== 0 && /not found/i.test(stderr))) {
        reject(
          new SshWorkerCommandError(
            'version-mismatch',
            `This Ptah build on ${machineLabel} has no worker mode. Update the Ptah desktop app there.`,
          ),
        );
        return;
      }
      if (code !== 0) {
        reject(
          new SshWorkerCommandError(
            'unreachable',
            `SSH command failed for ${machineLabel}.`,
          ),
        );
        return;
      }
      try {
        const value: unknown = JSON.parse(stdout);
        if (command === 'workspace-list') {
          resolve(parseWorkspaceList(value));
          return;
        }
        const schema =
          command === 'status'
            ? WORKER_METHOD_SCHEMAS['admin.status'].result
            : WORKER_METHOD_SCHEMAS['admin.pairing.open'].result;
        resolve(schema.parse(value));
      } catch {
        reject(
          new SshWorkerCommandError(
            'invalid-output',
            `Invalid worker ${command} output from ${machineLabel}. Update Ptah on both machines.`,
          ),
        );
      }
    };
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    // Keep an inert error listener after settlement: a late child error must not throw.
    child.on('error', onError);
    child.once('close', onClose);
  });
}
