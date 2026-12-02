import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { RunSshCommand, SshCommandResult } from './ssh-alias';
import {
  SshHostTrust,
  type PinnedSshInvocation,
  type SshHostTrustRequest,
} from './ssh-host-trust';

const request: SshHostTrustRequest = {
  scope: 'draft:one',
  revision: 1,
  alias: 'my-worker',
  policy: 'confirm',
};

const reporter = {
  executable: process.execPath,
  script: resolve(
    __dirname,
    '../../../../../apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs',
  ),
};

function publicKey(fill: number): string {
  const bytes = Buffer.alloc(51, fill);
  bytes.writeUInt32BE(11);
  bytes.write('ssh-ed25519', 4);
  bytes.writeUInt32BE(32, 15);
  return 'ssh-ed25519 ' + bytes.toString('base64');
}

const firstKey = publicKey(1);
const secondKey = publicKey(2);
const unknownCommand =
  'command-line: line 0: Bad configuration option: knownhostscommand\n';
const fingerprint = (key: string) =>
  'SHA256:' +
  createHash('sha256')
    .update(Buffer.from(key.split(' ')[1], 'base64'))
    .digest('base64')
    .replace(/=+$/, '');

function exited(code: number, stdout = '', stderr = ''): SshCommandResult {
  return { status: 'exited', code, stdout, stderr };
}

function option(args: readonly string[], name: string): string {
  const value = args
    .find((arg) => arg.startsWith(name + '='))
    ?.slice(name.length + 1);
  if (value === undefined) throw new Error('Missing SSH option ' + name);
  return value;
}

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

let root: string;
let knownHosts: string;
let key: string;
let jump: string;
let version: string;
let runProbe: (
  args: readonly string[],
  options: Parameters<RunSshCommand>[2],
) => Promise<SshCommandResult>;
let run: jest.Mock<ReturnType<RunSshCommand>, Parameters<RunSshCommand>>;
let trust: SshHostTrust;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'ptah ssh trust '));
  knownHosts = join(root, 'known_hosts');
  key = firstKey;
  jump = '';
  version = 'OpenSSH_9.6p1';
  runProbe = async () => exited(255, '', 'connection failed');
  run = jest.fn(async (executable, args, options) => {
    if (executable === 'ssh-keyscan')
      return exited(0, '[final.example]:2222 ' + key + '\n');
    if (args[0] === '-G')
      return exited(
        0,
        'hostname final.example\nport 2222\nuser alice\nproxyjump ' +
          jump +
          '\n',
      );
    if (args[0] === '-V') return exited(0, '', version);
    return runProbe(args, options);
  });
  trust = new SshHostTrust(root, reporter, run);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function expectStrict(invocation: PinnedSshInvocation): void {
  expect(invocation.args).toEqual(
    expect.arrayContaining([
      'StrictHostKeyChecking=yes',
      'GlobalKnownHostsFile=' +
        (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      'VerifyHostKeyDNS=no',
      'NoHostAuthenticationForLocalhost=no',
      'KnownHostsCommand=none',
      'UpdateHostKeys=no',
      'CheckHostIP=no',
      'ControlMaster=no',
      'ControlPath=none',
      'ControlPersist=no',
      'PermitLocalCommand=no',
      'ClearAllForwardings=yes',
      'RemoteCommand=none',
      'ForwardAgent=no',
      'UserKnownHostsFile="' +
        invocation.knownHostsFile.replaceAll('\\', '/') +
        '"',
      'HostKeyAlias=' + invocation.hostKeyAlias,
      'HostKeyAlgorithms=ssh-ed25519',
      'Hostname=final.example',
      'Port=2222',
      'User=alice',
    ]),
  );
  expect(invocation.route.alias).toBe(request.alias);
}

async function approve(input = request, replace = false) {
  const observed = await trust.observe(input);
  await trust.confirm(input, observed.observationId, {
    kind: 'confirm',
    replace,
  });
  return observed;
}

it('observes the exact direct endpoint, offers its fingerprint, and stages only the approved key', async () => {
  const observed = await trust.observe(request);
  expect(observed).toEqual({
    observationId: expect.any(String),
    fingerprint: fingerprint(firstKey),
    host: 'final.example',
    port: 2222,
  });
  expect(run).toHaveBeenCalledWith(
    'ssh-keyscan',
    ['-T', '8', '-p', '2222', '-t', 'ed25519,ecdsa,rsa', '--', 'final.example'],
    { signal: expect.anything() },
  );

  await expect(
    trust.confirm(request, observed.observationId, { kind: 'auto-pin' }),
  ).rejects.toMatchObject({ reason: 'confirmation-required' });
  await expect(
    trust.confirm(request, observed.observationId, { kind: 'confirm' }),
  ).rejects.toMatchObject({ reason: 'stale' });

  const fresh = await approve();
  let stage = '';
  const { pin, value } = await trust.useApproved(
    request,
    fresh.observationId,
    async (invocation, signal) => {
      expectStrict(invocation);
      expect(signal.aborted).toBe(false);
      stage = invocation.knownHostsFile;
      expect(await fs.readFile(stage, 'utf8')).toBe(
        invocation.hostKeyAlias + ' ' + firstKey + '\n',
      );
      expect(await exists(knownHosts)).toBe(false);
      return { status: 'verified', value: 'connection succeeded' };
    },
  );
  expect(value).toBe('connection succeeded');
  expect(stage).not.toBe('');
  expect(await exists(stage)).toBe(false);
  expect(pin.verifiedBy).toBe('confirm');
  expect(await fs.readFile(knownHosts, 'utf8')).toBe(
    pin.endpoint.pinRef + ' ' + firstKey + '\n',
  );
  if (process.platform !== 'win32')
    expect((await fs.stat(knownHosts)).mode & 0o777).toBe(0o600);

  const reloaded = new SshHostTrust(root, reporter, run);
  const committed = await reloaded.pinned(request.alias, request.policy, pin);
  expectStrict(committed);
  expect(committed.knownHostsFile).toBe(knownHosts);
  await expect(
    reloaded.pinned(request.alias, 'paste', pin),
  ).rejects.toMatchObject({ reason: 'confirmation-required' });
  await expect(
    trust.useApproved(request, fresh.observationId, jest.fn()),
  ).rejects.toMatchObject({ reason: 'stale' });
  expect(await fs.readdir(root)).toEqual(['known_hosts']);
});

it('retires approvals on fingerprint mismatch, same-text edits, and same-key re-reads', async () => {
  const strict = { ...request, policy: 'paste' } as const;
  const first = await trust.observe(strict);
  await expect(
    trust.confirm(strict, first.observationId, {
      kind: 'paste',
      expectedFingerprint: fingerprint(secondKey),
    }),
  ).rejects.toMatchObject({ reason: 'fingerprint-mismatch' });
  await expect(
    trust.confirm(strict, first.observationId, {
      kind: 'paste',
      expectedFingerprint: first.fingerprint,
    }),
  ).rejects.toMatchObject({ reason: 'stale' });

  const second = await trust.observe(strict);
  const third = await trust.observe(strict);
  expect(second.fingerprint).toBe(third.fingerprint);
  await expect(
    trust.confirm(strict, second.observationId, {
      kind: 'paste',
      expectedFingerprint: second.fingerprint,
    }),
  ).rejects.toMatchObject({ reason: 'stale' });
  await trust.confirm(strict, third.observationId, {
    kind: 'paste',
    expectedFingerprint: third.fingerprint,
  });
  trust.retire(strict.scope);
  const verify = jest.fn();
  await expect(
    trust.useApproved({ ...strict, revision: 3 }, third.observationId, verify),
  ).rejects.toMatchObject({ reason: 'stale' });
  expect(verify).not.toHaveBeenCalled();
});

it('blocks changed routes and aborts an in-flight strict attempt on cancellation', async () => {
  const first = await approve();
  jump = 'bastion';
  const verify = jest.fn();
  await expect(
    trust.useApproved(request, first.observationId, verify),
  ).rejects.toMatchObject({ reason: 'stale' });
  expect(verify).not.toHaveBeenCalled();
  expect(await fs.readdir(root)).toEqual([]);

  jump = '';
  const fresh = await approve();
  await expect(
    trust.useApproved(
      request,
      fresh.observationId,
      async (invocation, signal) => {
        expect(await exists(invocation.knownHostsFile)).toBe(true);
        trust.retire(request.scope);
        expect(signal.aborted).toBe(true);
        return { status: 'verified', value: undefined };
      },
    ),
  ).rejects.toMatchObject({ reason: 'stale' });
  expect(await fs.readdir(root)).toEqual([]);
});

it('aborts an in-flight routed observation and removes its private mailbox', async () => {
  jump = 'bastion';
  runProbe = async (_, { signal, env }) => {
    const directory = env?.PTAH_SSH_CANDIDATE_DIR;
    if (!directory) throw new Error('Missing reporter mailbox');
    expect(await exists(directory)).toBe(true);
    trust.retire(request.scope);
    expect(signal?.aborted).toBe(true);
    return exited(255);
  };
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'stale',
  });
  expect(await fs.readdir(root)).toEqual([]);
});

it('keeps a committed pin if swapped bytes fail verification and requires explicit replacement', async () => {
  const lan = { ...request, policy: 'auto-pin' } as const;
  const first = await trust.observe(lan);
  await trust.confirm(lan, first.observationId, { kind: 'auto-pin' });
  const { pin } = await trust.useApproved(
    lan,
    first.observationId,
    async () => ({ status: 'verified', value: undefined }),
  );
  const original = await fs.readFile(knownHosts, 'utf8');

  key = secondKey;
  const automatic = await trust.observe(lan);
  await trust.confirm(lan, automatic.observationId, { kind: 'auto-pin' });
  const verify = jest.fn();
  await expect(
    trust.useApproved(lan, automatic.observationId, verify),
  ).rejects.toMatchObject({ reason: 'host-key-changed' });
  expect(verify).not.toHaveBeenCalled();

  const replacement = await approve(request, true);
  await expect(
    trust.useApproved(
      request,
      replacement.observationId,
      async (invocation) => {
        expect(await fs.readFile(invocation.knownHostsFile, 'utf8')).toBe(
          invocation.hostKeyAlias + ' ' + secondKey + '\n',
        );
        expect(await fs.readFile(knownHosts, 'utf8')).toBe(original);
        return { status: 'failed', reason: 'host-key-changed' };
      },
    ),
  ).rejects.toMatchObject({ reason: 'host-key-changed' });
  expect(await fs.readFile(knownHosts, 'utf8')).toBe(original);
  expect(await fs.readdir(root)).toEqual(['known_hosts']);

  const retry = await approve(request, true);
  const updated = await trust.useApproved(
    request,
    retry.observationId,
    async () => ({ status: 'verified', value: undefined }),
  );
  expect(updated.pin.endpoint.pinRef).not.toBe(pin.endpoint.pinRef);
  expect(await fs.readFile(knownHosts, 'utf8')).toBe(
    updated.pin.endpoint.pinRef + ' ' + secondKey + '\n',
  );
  await expect(trust.pinned(lan.alias, lan.policy, pin)).rejects.toMatchObject({
    reason: 'host-key-changed',
  });
});

function expectCredentialFree(args: readonly string[]): void {
  expect(args.slice(-5)).toEqual(['-n', '-N', '-T', '--', request.alias]);
  expect(args).toEqual(
    expect.arrayContaining([
      'ProxyJump=bastion',
      'PreferredAuthentications=none',
      'PubkeyAuthentication=no',
      'IdentityAgent=none',
      'KbdInteractiveAuthentication=no',
      'PasswordAuthentication=no',
      'HostbasedAuthentication=no',
      'GSSAPIAuthentication=no',
      'GSSAPIKeyExchange=no',
      'ClearAllForwardings=yes',
      'ControlPath=none',
      'VerifyHostKeyDNS=no',
      'UpdateHostKeys=no',
      'PermitLocalCommand=no',
    ]),
  );
  expect(args).not.toEqual(expect.arrayContaining(['-F']));
}

it('publishes the typed OpenSSH too old reason before probing a routed host', async () => {
  jump = 'bastion';
  version = 'OpenSSH_7.5p1';
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'openssh-too-old',
    message: 'OpenSSH too old',
  });
  expect(run.mock.calls.map(([, args]) => args[0])).toEqual(['-G', '-V']);
  expect(await fs.readdir(root)).toEqual([]);
});

it('reports clients too old to resolve the effective config with ssh -G', async () => {
  run.mockImplementation(async (_, args) =>
    args[0] === '-V'
      ? exited(0, '', 'OpenSSH_7.2p1')
      : exited(255, '', 'unknown option -- G'),
  );
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'openssh-too-old',
  });
  expect(run.mock.calls.map(([, args]) => args[0])).toEqual(['-G', '-V']);
});

it.each(['OpenSSH_7.6p1', 'OpenSSH_8.4p1'])(
  'uses a private accept-new observation for %s and never reuses it as trust',
  async (legacyVersion) => {
    jump = 'bastion';
    version = legacyVersion;
    let probeFile = '';
    runProbe = async (args, options) => {
      expectCredentialFree(args);
      expect(option(args, 'StrictHostKeyChecking')).toBe('accept-new');
      expect(option(args, 'KnownHostsCommand')).toBe('none');
      expect(options.env).toBeUndefined();
      probeFile = option(args, 'UserKnownHostsFile').slice(1, -1);
      expect(await fs.readFile(probeFile, 'utf8')).toBe('');
      if (process.platform !== 'win32')
        expect((await fs.stat(probeFile)).mode & 0o777).toBe(0o600);
      await fs.writeFile(
        probeFile,
        option(args, 'HostKeyAlias') + ' ' + firstKey + '\n',
      );
      return exited(255);
    };
    const observed = await approve();
    expect(observed.fingerprint).toBe(fingerprint(firstKey));
    expect(await exists(probeFile)).toBe(false);
    await expect(
      trust.useApproved(request, observed.observationId, async (invocation) => {
        expectStrict(invocation);
        expect(invocation.args).toContain('ProxyJump=bastion');
        expect(invocation.knownHostsFile).not.toBe(probeFile);
        expect(await fs.readFile(invocation.knownHostsFile, 'utf8')).toBe(
          invocation.hostKeyAlias + ' ' + firstKey + '\n',
        );
        return { status: 'failed', reason: 'host-key-changed' };
      }),
    ).rejects.toMatchObject({ reason: 'host-key-changed' });
    expect(await fs.readdir(root)).toEqual([]);
  },
);

it('runs the modern Node reporter with argv, a private mailbox and no stdout trust', async () => {
  jump = 'bastion';
  runProbe = async (args, { env }) => {
    expectCredentialFree(args);
    expect(option(args, 'StrictHostKeyChecking')).toBe('yes');
    const directory = env?.PTAH_SSH_CANDIDATE_DIR;
    if (!directory) throw new Error('Missing reporter mailbox');
    const handle = basename(directory).slice(6);
    const file = join(directory, 'candidate');
    expect(env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(option(args, 'KnownHostsCommand')).toBe(
      '"' +
        reporter.executable.replaceAll('\\', '/') +
        '" "' +
        reporter.script.replaceAll('\\', '/') +
        '" ' +
        handle +
        ' %I %t %K',
    );
    const [type, bytes] = firstKey.split(' ');
    const report = (
      reason: string,
      encoded: string,
      operationHandle = handle,
    ) =>
      execFileSync(
        reporter.executable,
        [reporter.script, operationHandle, reason, type, encoded],
        { env, shell: false, encoding: 'utf8', timeout: 3_000 },
      );
    expect(report('ORDER', bytes)).toBe('');
    expect(report('HOSTNAME', bytes, '../bad')).toBe('');
    expect(report('HOSTNAME', bytes + '=')).toBe('');
    expect(await exists(file)).toBe(false);
    expect(report('HOSTNAME', bytes)).toBe('');
    expect(await fs.readFile(file, 'utf8')).toBe(firstKey + '\n');
    return exited(255, '', 'Host key verification failed.');
  };
  const observed = await approve();
  expect(observed.fingerprint).toBe(fingerprint(firstKey));
  expect(await fs.readdir(root)).toEqual([]);
  await expect(
    trust.useApproved(request, observed.observationId, async (invocation) => {
      expectStrict(invocation);
      expect(await fs.readFile(invocation.knownHostsFile, 'utf8')).toBe(
        invocation.hostKeyAlias + ' ' + firstKey + '\n',
      );
      return { status: 'failed', reason: 'host-key-changed' };
    }),
  ).rejects.toMatchObject({ reason: 'host-key-changed' });
  expect(await fs.readdir(root)).toEqual([]);
});

it('distinguishes genuine modern network failures from unsupported clients', async () => {
  jump = 'bastion';
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'ssh-unreachable',
    message: 'ssh-unreachable',
  });
  expect(run.mock.calls.filter(([, args]) => args[0] === '-o')).toHaveLength(1);
  expect(await fs.readdir(root)).toEqual([]);
  runProbe = async () => exited(255, '', unknownCommand);
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'ssh-unreachable',
  });
  expect(run.mock.calls.filter(([, args]) => args[0] === '-o')).toHaveLength(2);
  version = 'Unknown SSH';
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'unsupported-probe',
  });
});

it('tries the older observation only when the client positively rejects KnownHostsCommand', async () => {
  jump = 'bastion';
  const resolveCommand = run.getMockImplementation();
  if (!resolveCommand) throw new Error('Missing SSH runner');
  run.mockImplementation(async (executable, args, options) =>
    args[0] === '-G' && args.includes('KnownHostsCommand=none')
      ? exited(255, '', unknownCommand)
      : resolveCommand(executable, args, options),
  );
  runProbe = async (args) => {
    if (option(args, 'StrictHostKeyChecking') === 'yes')
      return exited(255, '', unknownCommand);
    const file = option(args, 'UserKnownHostsFile').slice(1, -1);
    await fs.writeFile(
      file,
      option(args, 'HostKeyAlias') + ' ' + firstKey + '\n',
    );
    return exited(255);
  };
  // OpenSSH commonly renders this diagnostic with a colon before "line 0".
  await expect(trust.observe(request)).resolves.toMatchObject({
    fingerprint: fingerprint(firstKey),
  });
  expect(run.mock.calls.filter(([, args]) => args[0] === '-o')).toHaveLength(2);
  expect(await fs.readdir(root)).toEqual([]);
});

it('rejects wrong-endpoint and malformed legacy observation records and still cleans up', async () => {
  jump = 'bastion';
  version = 'OpenSSH_8.3p1';
  runProbe = async (args) => {
    const file = option(args, 'UserKnownHostsFile').slice(1, -1);
    await fs.writeFile(
      file,
      'bastion ' +
        firstKey +
        '\n' +
        option(args, 'HostKeyAlias') +
        ' ssh-ed25519 AAAA\n',
    );
    return { status: 'timeout', code: null, stdout: '', stderr: '' };
  };
  await expect(trust.observe(request)).rejects.toMatchObject({
    reason: 'ssh-unreachable',
  });
  expect(await fs.readdir(root)).toEqual([]);
});
