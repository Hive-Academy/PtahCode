import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { PinnedSshInvocation } from './ssh-host-trust';
import { runSshWorkerCommand } from './ssh-worker-commands';
import { WORKER_REMOTE_COMMAND } from '@ptah-extension/worker-protocol';

const invocation: PinnedSshInvocation = {
  route: {
    alias: 'remote',
    host: 'worker.example.test',
    port: 2222,
    user: 'operator',
    proxyJump: 'bastion',
  },
  knownHostsFile: '/pins/known_hosts',
  hostKeyAlias: 'ptah-pin',
  args: [
    '-o',
    'Hostname=worker.example.test',
    '-o',
    'Port=2222',
    '-o',
    'User=operator',
    '-o',
    'ProxyJump=bastion',
    '-o',
    'UserKnownHostsFile=/pins/known_hosts',
    '-o',
    'HostKeyAlias=ptah-pin',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'BatchMode=yes',
  ],
};
const sshArgs = [
  ...invocation.args,
  '-T',
  '--',
  'remote',
  WORKER_REMOTE_COMMAND,
];
const workspace = {
  workspaceId: 'ws_abcdef123456',
  name: 'Project',
  path: '/work/project',
};
const otherWorkspaceId = 'ws_012345abcdef';
const pairOptions = { workspaces: [workspace.workspaceId], ttlSeconds: 600 };

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: jest.fn(),
  });
  return child;
}

it('uses exact argv and maps missing remote worker to version mismatch', async () => {
  const child = fakeChild();
  const spawn = jest.fn(() => child);
  const result = runSshWorkerCommand(invocation, 'status', {}, spawn as never);
  expect(spawn).toHaveBeenCalledWith('ssh', [...sshArgs, 'status', '--json'], {
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.write('command not found');
  child.emit('close', 127);
  await expect(result).rejects.toMatchObject({ code: 'version-mismatch' });
});

it('rejects invalid JSON from a successful command', async () => {
  const child = fakeChild();
  const result = runSshWorkerCommand(
    invocation,
    'pair',
    pairOptions,
    (() => child) as never,
  );
  child.stdout.write('{broken');
  child.emit('close', 0);
  await expect(result).rejects.toMatchObject({ code: 'invalid-output' });
});

it('times out after 15 seconds and kills the child', async () => {
  jest.useFakeTimers();
  try {
    const child = fakeChild();
    const result = runSshWorkerCommand(
      invocation,
      'status',
      {},
      (() => child) as never,
    );
    jest.advanceTimersByTime(15_000);
    expect(child.kill).toHaveBeenCalledTimes(1);
    await expect(result).rejects.toMatchObject({ code: 'unreachable' });
    expect(child.stdout.listenerCount('data')).toBe(0);
    expect(child.stderr.listenerCount('data')).toBe(0);
    child.emit('error', new Error('late child error'));
    child.emit('close', null);
  } finally {
    jest.useRealTimers();
  }
});

it('parses valid status JSON', async () => {
  const child = fakeChild();
  const result = runSshWorkerCommand(
    invocation,
    'status',
    {},
    (() => child) as never,
  );
  const status = {
    machineId: 'm',
    displayName: 'Machine',
    ptahVersion: '1.0',
    protocol: 1,
    readiness: { checks: [], ready: true },
    pairing: { open: false },
    grants: [],
    locks: [],
  };
  child.stdout.write(JSON.stringify(status));
  child.emit('close', 0);
  await expect(result).resolves.toMatchObject(status);
});

it('passes repeated workspace flags and the 600-second TTL over the pinned operator alias', async () => {
  const child = fakeChild();
  const spawn = jest.fn(() => child);
  const result = runSshWorkerCommand(
    invocation,
    'pair',
    { workspaces: [workspace.workspaceId, otherWorkspaceId], ttlSeconds: 600 },
    spawn as never,
  );
  expect(spawn).toHaveBeenCalledWith(
    'ssh',
    [
      ...sshArgs,
      'pair',
      '--json',
      '--workspace',
      workspace.workspaceId,
      '--workspace',
      otherWorkspaceId,
      '--ttl',
      '600',
    ],
    { shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stderr.write('private worker diagnostic');
  child.emit('close', 1);
  await expect(result).rejects.toMatchObject({
    code: 'unreachable',
    message: 'SSH command failed for remote.',
  });
});

it.each([
  undefined,
  {},
  { ttlSeconds: 600 },
  { workspaces: [], ttlSeconds: 600 },
  { workspaces: [workspace.workspaceId] },
  { ...pairOptions, ttlSeconds: 300 },
  { ...pairOptions, ttlSeconds: 600.5 },
])(
  'rejects incomplete or invalid pairing options before spawn (%p)',
  async (options) => {
    const spawn = jest.fn();
    await expect(
      runSshWorkerCommand(invocation, 'pair', options, spawn as never),
    ).rejects.toMatchObject({ code: 'invalid-options' });
    expect(spawn).not.toHaveBeenCalled();
  },
);

it('requires a verified context at the alias-only call boundary', async () => {
  const spawn = jest.fn();
  await expect(
    runSshWorkerCommand('remote', 'status', {}, spawn as never),
  ).rejects.toMatchObject({ code: 'pin-required' });
  expect(spawn).not.toHaveBeenCalled();
});

it('lists and projects the bare workspace array over the pinned operator alias', async () => {
  const child = fakeChild();
  const spawn = jest.fn(() => child);
  const result = runSshWorkerCommand(
    invocation,
    'workspace-list',
    {},
    spawn as never,
  );
  expect(spawn).toHaveBeenCalledWith(
    'ssh',
    [...sshArgs, 'workspace', 'list', '--json'],
    { shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.write(
    JSON.stringify([{ ...workspace, ignored: 'private metadata' }]),
  );
  child.emit('close', 0);
  await expect(result).resolves.toEqual([workspace]);
});

it.each<[unknown]>([
  [{ workspaces: [workspace] }],
  [[null]],
  [[{ ...workspace, workspaceId: 'ws_ABCDEF123456' }]],
  [[{ ...workspace, name: 42 }]],
  [[{ ...workspace, path: undefined }]],
  [[workspace, { ...workspace, name: 'Duplicate' }]],
])('rejects malformed workspace list output (%p)', async (output) => {
  const child = fakeChild();
  const result = runSshWorkerCommand(
    invocation,
    'workspace-list',
    {},
    (() => child) as never,
  );
  child.stdout.write(JSON.stringify(output));
  child.emit('close', 0);
  await expect(result).rejects.toMatchObject({ code: 'invalid-output' });
});

it.each([
  [
    'operator@worker.example.test: Permission denied (publickey).',
    'operator-unavailable',
  ],
  ['Host key verification failed.', 'trust-required'],
])(
  'classifies SSH failures without exposing stderr (%p)',
  async (stderr, code) => {
    const child = fakeChild();
    const result = runSshWorkerCommand(
      invocation,
      'pair',
      pairOptions,
      (() => child) as never,
    );
    child.stderr.write(stderr);
    child.emit('close', 255);
    await expect(result).rejects.toMatchObject({
      code,
      message: expect.not.stringContaining(stderr),
    });
  },
);

it('maps thrown spawn and oversized stdout', async () => {
  await expect(
    runSshWorkerCommand(invocation, 'status', {}, (() => {
      throw new Error('ENOENT');
    }) as never),
  ).rejects.toMatchObject({ code: 'unreachable' });
  const child = fakeChild();
  const result = runSshWorkerCommand(
    invocation,
    'status',
    {},
    (() => child) as never,
  );
  child.stdout.write('x'.repeat(1_000_001));
  await expect(result).rejects.toMatchObject({
    code: 'invalid-output',
    message: expect.stringMatching(/output too large/),
  });
  expect(child.kill).toHaveBeenCalledTimes(1);
  child.emit('error', new Error('late child error'));
  child.emit('close', null);
});

it('uses display name for version mismatch copy', async () => {
  const child = fakeChild();
  const result = runSshWorkerCommand(
    invocation,
    'status',
    {},
    (() => child) as never,
    'Office Mac',
  );
  child.emit('close', 127);
  await expect(result).rejects.toMatchObject({
    code: 'version-mismatch',
    message:
      'This Ptah build on Office Mac has no worker mode. Update the Ptah desktop app there.',
  });
});

it.each([
  '--all',
  '/work/project',
  'ws_ABCDEF123456',
  'a;b',
  '$(x)',
  '`x`',
  'a b',
  'a\nb',
])('rejects shell syntax in a workspace option: %p', async (workspace) => {
  const spawn = jest.fn();
  await expect(
    runSshWorkerCommand(
      invocation,
      'pair',
      { workspaces: [workspace], ttlSeconds: 600 },
      spawn as never,
    ),
  ).rejects.toThrow('Invalid workspace option');
  expect(spawn).not.toHaveBeenCalled();
});
