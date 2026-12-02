import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { PinnedSshInvocation } from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';

const identity = join(tmpdir(), 'dedicated worker key');
const pinned: PinnedSshInvocation = {
  route: {
    alias: 'remote',
    host: 'worker.example',
    port: 2222,
    user: 'worker',
    proxyJump: 'bastion,second-hop',
  },
  knownHostsFile: '/controller/known_hosts',
  hostKeyAlias: 'ptah-pinned-host',
  args: [
    '-o',
    'Hostname=worker.example',
    '-o',
    'Port=2222',
    '-o',
    'User=worker',
    '-o',
    'CanonicalizeHostname=no',
    '-o',
    'ProxyJump=bastion,second-hop',
    '-o',
    'UserKnownHostsFile=/controller/known_hosts',
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'KnownHostsCommand=none',
    '-o',
    'HostKeyAlias=ptah-pinned-host',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'VerifyHostKeyDNS=no',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-o',
    'BatchMode=yes',
  ],
};

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: jest.fn(),
  });
}

it('uses the pinned route and only the dedicated identity for forwarding', () => {
  const child = fakeChild();
  const spawn = jest.fn((_file: string, _args: string[]) => child);
  const stream = createSshStdioTransport(pinned, identity, 51900, spawn as never);
  const args = spawn.mock.calls[0][1];
  const config = args[1];
  const destination = args[args.length - 1];
  try {
    expect(destination).toMatch(/^ptah-forward-[a-f0-9-]+$/);
    expect(readFileSync(config, 'utf8')).toBe(
      `Match originalhost *,!${destination}\n    Include ~/.ssh/config\n`,
    );
    expect(spawn).toHaveBeenCalledWith(
      'ssh',
      [
        '-F', config,
        ...pinned.args,
        '-o',
        `IdentityFile="${process.platform === 'win32' ? identity.replaceAll('\\', '/') : identity}"`,
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        'IdentityAgent=none',
        '-o',
        'CertificateFile=none',
        '-o',
        'PubkeyAcceptedKeyTypes=-*-cert-v01@openssh.com,sk-*',
        '-o',
        'PKCS11Provider=none',
        '-o',
        'PreferredAuthentications=publickey',
        '-o',
        'PasswordAuthentication=no',
        '-o',
        'KbdInteractiveAuthentication=no',
        '-o',
        'HostbasedAuthentication=no',
        '-o',
        'GSSAPIAuthentication=no',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'ExitOnForwardFailure=yes',
        '-W',
        '127.0.0.1:51900',
        '--',
        destination,
      ],
      { shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    stream.destroy();
    expect(child.kill).toHaveBeenCalled();
    expect(existsSync(config)).toBe(true);
  } finally {
    stream.destroy();
    child.emit('close', 0);
  }
  expect(existsSync(config)).toBe(false);
});

it.each([0, 65536, 1.5])('rejects invalid worker port %s before spawning', (port) => {
  const spawn = jest.fn();
  expect(() =>
    createSshStdioTransport(pinned, identity, port, spawn as never),
  ).toThrow('Invalid worker port');
  expect(spawn).not.toHaveBeenCalled();
});

it('removes the isolated config when spawning fails synchronously', () => {
  let config = '';
  const spawn = (_file: string, args: string[]) => {
    config = args[1];
    throw new Error('local spawn failure');
  };
  expect(() =>
    createSshStdioTransport(pinned, identity, undefined, spawn as never),
  ).toThrow('SSH transport failed for remote.');
  expect(config).toBeTruthy();
  expect(existsSync(config)).toBe(false);
});

it('keeps the transitional alias forwarding entry point available to C07', () => {
  const child = fakeChild();
  const spawn = jest.fn(() => child);
  const stream = createSshStdioTransport('remote', 41873, spawn as never);
  expect(spawn).toHaveBeenCalledWith(
    'ssh',
    [
      '-o',
      'BatchMode=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ExitOnForwardFailure=yes',
      '-W',
      '127.0.0.1:41873',
      '--',
      'remote',
    ],
    { shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  stream.destroy();
  expect(child.kill).toHaveBeenCalled();
});

it('relays stdout to the Duplex reader and Duplex writes to stdin', async () => {
  const child = fakeChild();
  const stream = createSshStdioTransport(
    'remote',
    41873,
    (() => child) as never,
  );
  const received: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => received.push(chunk));
  const input: Buffer[] = [];
  child.stdin.on('data', (chunk: Buffer) => input.push(chunk));
  stream.write(Buffer.from('request'));
  child.stdout.write(Buffer.from('response'));
  await new Promise((resolve) => setImmediate(resolve));
  expect(Buffer.concat(input).toString()).toBe('request');
  expect(Buffer.concat(received).toString()).toBe('response');
  stream.destroy();
});

it('keeps captured stderr separate from error text on nonzero exit', async () => {
  const child = fakeChild();
  const stream = createSshStdioTransport(
    'remote',
    41873,
    (() => child) as never,
  );
  const error = new Promise<Error>((resolve) => stream.once('error', resolve));
  child.stderr.write('forward refused');
  child.emit('close', 255);
  await expect(error).resolves.toMatchObject({ stderr: 'forward refused' });
});

it('ends the readable side on exit zero', async () => {
  const child = fakeChild();
  const stream = createSshStdioTransport(
    'remote',
    41873,
    (() => child) as never,
  );
  stream.resume();
  const ended = new Promise<void>((resolve) => stream.once('end', resolve));
  child.emit('close', 0);
  await ended;
});

it('handles EPIPE after child close with one transport error', async () => {
  const child = fakeChild();
  const stream = createSshStdioTransport(
    'remote',
    41873,
    (() => child) as never,
  );
  const errors: Error[] = [];
  stream.on('error', (error: Error) => errors.push(error));
  child.emit('close', 0);
  expect(() => stream.write(Buffer.from('late write'))).not.toThrow();
  child.stdin.emit('error', new Error('EPIPE'));
  child.stdin.emit('error', new Error('EPIPE again'));
  await new Promise((resolve) => setImmediate(resolve));
  expect(errors).toHaveLength(1);
  expect(errors[0].message).toContain('SSH stdin failed');
});
