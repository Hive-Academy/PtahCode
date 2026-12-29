import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { MachineSecurityStore } from './machine-security-store';
import type { PinnedSshInvocation } from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';
import {
  renderTunnelKeyTerminalCommand,
  SshTunnelKeyProvisioner,
} from './ssh-tunnel-key';

jest.mock('./ssh-stdio-transport');
const mockHelloFrames: unknown[] = [];
jest.mock('ws', () => ({
  __esModule: true,
  default: class extends EventEmitter {
    constructor() {
      super();
      queueMicrotask(() => this.emit('open'));
    }

    send(data: string): void {
      const frame = JSON.parse(data) as { id: string };
      mockHelloFrames.push(frame);
      queueMicrotask(() =>
        this.emit(
          'message',
          JSON.stringify({
            v: 1,
            kind: 'res',
            id: frame.id,
            ok: true,
            result: {
              protocol: 1,
              worker: {
                machineId: 'test',
                displayName: 'Fixture',
                ptahVersion: '1.0.0',
              },
            },
          }),
        ),
      );
    }

    terminate(): void {}
  },
}));

const publicKey =
  'ssh-ed25519 ' +
  Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519'),
    Buffer.from([0, 0, 0, 32]),
    Buffer.alloc(32, 13),
  ]).toString('base64');
const request = { operationId: 'op_1', tag: 'tag-2', publicKey };

const invocation: PinnedSshInvocation = {
  route: {
    alias: 'operator-alias',
    user: 'operator',
    host: 'worker.test',
    port: 2222,
    proxyJump: 'jump',
  },
  knownHostsFile: '/private/known_hosts',
  hostKeyAlias: 'test-pin',
  args: [
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'User=operator',
    '-o',
    'ClearAllForwardings=yes',
  ],
};
const remote = { preset: 'remote-vps', overrides: {} } as const;
const options = {
  machineId: 'machine',
  invocation,
  workerPort: 41873,
  profile: remote,
  ptahVersion: '1.0.0',
};
const ready = 'ptah-tunnel-key-ready\n';
const fingerprint =
  'SHA256:' +
  createHash('sha256')
    .update(Buffer.from(publicKey.slice(12), 'base64'))
    .digest('base64')
    .slice(0, -1);
const authenticated =
  'debug1: Server accepts key: ED25519 ' +
  fingerprint +
  '\n' +
  'Authenticated to worker.test ([127.0.0.1]:2222) using "publickey".\n';
const sessionDenied = 'channel 0: open failed: connect failed: open failed\n';
const passwordRequired = {
  code: 1,
  stdout: ready,
  stderr: 'sudo: a password is required\n',
};

type Execute = NonNullable<
  ConstructorParameters<typeof SshTunnelKeyProvisioner>[2]
>;

describe('terminal command construction', () => {
  it.each(['install', 'remove'] as const)(
    'renders the exact %s command and canonical public request',
    (verb) => {
      expect(
        renderTunnelKeyTerminalCommand(verb, {
          tag: request.tag,
          publicKey: request.publicKey,
          operationId: request.operationId,
        }),
      ).toBe(
        `sudo /opt/Ptah/resources/bin/ptah-tunnel-key ${verb} <<'PTAH_TUNNEL_KEY'\n` +
          JSON.stringify(request) +
          '\nPTAH_TUNNEL_KEY',
      );
    },
  );

  it.each([
    { ...request, operationId: 'op\n' },
    { ...request, operationId: 'op\r' },
    { ...request, operationId: 'a'.repeat(65) },
    { ...request, tag: 't\nPTAH_TUNNEL_KEY' },
    { ...request, tag: 't;touch' },
    { ...request, publicKey: 'ssh-rsa ' + publicKey.slice(12) },
    { ...request, publicKey: 'restrict ' + publicKey },
    { ...request, publicKey: publicKey + ' comment' },
    { ...request, publicKey: publicKey + '\r' },
    { ...request, publicKey: publicKey + '\n' },
    { ...request, publicKey: publicKey + '\0' },
    { ...request, publicKey: publicKey.slice(0, -1) },
    { ...request, publicKey: publicKey.slice(0, -1) + '=' },
    { ...request, publicKey: publicKey.replace('AAAAC3', 'AAAAD3') },
    { ...request, privateKey: 'unexpected' },
  ])('rejects a malformed request for both fixed verbs', (input) => {
    expect(() => renderTunnelKeyTerminalCommand('install', input)).toThrow(
      'Invalid tunnel key request.',
    );
    expect(() => renderTunnelKeyTerminalCommand('remove', input)).toThrow(
      'Invalid tunnel key request.',
    );
  });
});

describe('SshTunnelKeyProvisioner', () => {
  let directory: string;
  let identityRoot: string;
  let store: MachineSecurityStore;
  let run: jest.MockedFunction<Execute>;
  let sut: SshTunnelKeyProvisioner;
  let operator: jest.MockedFunction<Execute>;
  let probes: jest.MockedFunction<Execute>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ptah-tunnel-spec-'));
    identityRoot = join(directory, 'identities');
    store = new MachineSecurityStore(join(directory, 'machine-security.json'));
    operator = jest.fn<ReturnType<Execute>, Parameters<Execute>>(async () => ({
      code: 0,
      stdout: ready,
      stderr: '',
    }));
    probes = jest.fn<ReturnType<Execute>, Parameters<Execute>>(
      async (_file, args) => ({
        code: 255,
        stdout: '',
        stderr:
          authenticated +
          (args.includes('-R')
            ? 'Error: remote port forwarding failed for listen port 0\n'
            : args.includes('-W')
              ? 'channel 0: open failed: administratively prohibited: open failed\n'
              : sessionDenied),
      }),
    );
    run = jest.fn<ReturnType<Execute>, Parameters<Execute>>(async (...call) => {
      const [file, args] = call;
      if (file === 'ssh-keygen') {
        if (args.includes('-y'))
          return { code: 0, stdout: publicKey + '\n', stderr: '' };
        const path = args[args.indexOf('-f') + 1];
        await writeFile(path, 'private bytes', { mode: 0o644 });
        await writeFile(path + '.pub', publicKey + ' \n');
        return { code: 0, stdout: '', stderr: '' };
      }
      return args.includes(invocation.route.alias)
        ? operator(...call)
        : probes(...call);
    });
    mockHelloFrames.length = 0;
    jest
      .mocked(createSshStdioTransport)
      .mockReset()
      .mockImplementation(() => new PassThrough());
    sut = new SshTunnelKeyProvisioner(store, identityRoot, run);
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it('journals before one pinned operator install and proves the six capabilities with dedicated identity sessions', async () => {
    operator.mockImplementationOnce(async (_file, _args, stdin) => {
      const pending = (await store.read(options.machineId))?.pendingCleanup;
      expect(pending).toMatchObject({
        endpoint: {
          alias: 'operator-alias',
          host: 'worker.test',
          port: 2222,
          user: 'operator',
          pinRef: 'test-pin',
        },
        publicKey,
      });
      expect(stdin).toBe(
        JSON.stringify({
          operationId: pending?.operationId,
          tag: pending?.tag,
          publicKey,
        }) + '\n',
      );
      return { code: 0, stdout: ready, stderr: '' };
    });
    const result = await sut.install(options);
    expect(result.status).toBe('verified');
    if (result.status !== 'verified')
      throw new Error('Expected key verification.');
    expect(result.checks).toEqual({
      workerForward: true,
      shellDenied: true,
      commandDenied: true,
      subsystemDenied: true,
      reverseForwardDenied: true,
      otherDestinationDenied: true,
    });
    expect((await lstat(result.identityFile)).mode & 0o777).toBe(0o600);
    expect((await store.read(options.machineId))?.pendingCleanup).toEqual(
      result.intent,
    );
    expect((await store.read(options.machineId))?.tunnelKey).toBeUndefined();
    expect(run.mock.calls[0]).toEqual([
      'ssh-keygen',
      ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', result.identityFile],
      '',
      12_000,
    ]);
    expect(operator).toHaveBeenCalledTimes(1);
    const [, args, stdin] = operator.mock.calls[0];
    expect(args.slice(0, -1)).toEqual([
      ...invocation.args,
      '-T',
      '--',
      invocation.route.alias,
    ]);
    expect(args.at(-1)).toContain(
      '/opt/Ptah/resources/bin/ptah-tunnel-key --version',
    );
    expect(args.at(-1)).toContain('stat -c');
    expect(args.at(-1)).toContain('tunnel-key-core.cjs');
    expect(args.at(-1)).toContain(
      'exec /usr/bin/sudo -n /opt/Ptah/resources/bin/ptah-tunnel-key install',
    );
    expect(args.at(-1)).not.toContain('sudo -S');
    expect(stdin).not.toContain('private bytes');
    expect(createSshStdioTransport).toHaveBeenCalledWith(
      {
        ...invocation,
        args: ['-l', 'ptah-tunnel', ...invocation.args],
      },
      result.identityFile,
      41873,
    );
    expect(mockHelloFrames).toEqual([
      {
        v: 1,
        kind: 'req',
        id: expect.any(String),
        method: 'hello',
        params: {
          protocol: { min: 1, max: 1 },
          client: { name: 'Ptah Electron', version: '1.0.0' },
        },
      },
    ]);
    const probeArgs = probes.mock.calls.map(([, argv, input]) => {
      expect(input).toBe('');
      expect(argv).toEqual(
        expect.arrayContaining([
          '-F',
          '-l',
          'ptah-tunnel',
          'IdentitiesOnly=yes',
          'IdentityAgent=none',
          'CertificateFile=none',
          'PreferredAuthentications=publickey',
          'PasswordAuthentication=no',
          'KbdInteractiveAuthentication=no',
          `IdentityFile="${result.identityFile}"`,
        ]),
      );
      expect(argv.indexOf('ClearAllForwardings=no')).toBeLessThan(
        argv.indexOf('ClearAllForwardings=yes'),
      );
      expect(argv[argv.indexOf('--') + 1]).toMatch(/^ptah-tunnel-probe-/);
      return argv;
    });
    expect(probeArgs).toHaveLength(6);
    expect(probeArgs[0]).toContain('-tt');
    expect(probeArgs[1].at(-1)).toBe('/usr/bin/true');
    expect(probeArgs[2]).toEqual(expect.arrayContaining(['-s', 'sftp']));
    expect(probeArgs[3]).toEqual(
      expect.arrayContaining(['-R', '127.0.0.1:0:127.0.0.1:41873']),
    );
    expect(
      probes.mock.calls[3][4]?.test(
        'Allocated port 1234 for remote forward to 127.0.0.1:41873\n',
      ),
    ).toBe(true);
    expect(probeArgs[4]).toEqual(
      expect.arrayContaining(['-W', '127.0.0.1:41874']),
    );
    expect(probeArgs[5]).toEqual(
      expect.arrayContaining(['-W', '127.0.0.2:41873']),
    );
  });

  it('uses the saved intent for a password-required install and rechecks the helper and all probes after Done', async () => {
    operator.mockResolvedValueOnce(passwordRequired);
    const result = await sut.install(options);
    const pending = (await store.read(options.machineId))?.pendingCleanup;
    if (!pending) throw new Error('Expected cleanup journal.');
    const { operationId, tag } = pending;
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'sudo-password-required',
      disposition: 'refused',
      cleanup: { status: 'pending', operationId },
      terminalCommand: renderTunnelKeyTerminalCommand('install', {
        operationId,
        tag,
        publicKey,
      }),
    });
    expect(probes).not.toHaveBeenCalled();
    expect(createSshStdioTransport).not.toHaveBeenCalled();
    const retry = new SshTunnelKeyProvisioner(
      new MachineSecurityStore(store.path),
      identityRoot,
      run,
    );
    await expect(
      retry.confirmInstall({ ...options, operationId: 'wrong' }),
    ).resolves.toMatchObject({ reason: 'cleanup-required' });
    expect(operator).toHaveBeenCalledTimes(1);
    await expect(
      retry.confirmInstall({ ...options, operationId }),
    ).resolves.toMatchObject({
      status: 'verified',
      intent: pending,
    });
    expect(operator).toHaveBeenCalledTimes(2);
    expect(operator.mock.calls[1][1].at(-1)).toContain(' --version');
    expect(operator.mock.calls[1][1].at(-1)).not.toContain('sudo');
    expect(operator.mock.calls[1][2]).toBe('');
    expect(createSshStdioTransport).toHaveBeenCalledTimes(1);
    expect(probes).toHaveBeenCalledTimes(6);
  });

  it.each([
    [40, '', '', 'helper-missing'],
    [41, '', '', 'helper-untrusted'],
    [42, '', '', 'helper-version-mismatch'],
    [43, ready, '', 'sudo-denied'],
    [1, ready, 'sudo: sorry, you must have a tty to run sudo\n', 'sudo-denied'],
  ])(
    'types a pre-mutation failure (exit %s) and clears its staged key',
    async (code, stdout, stderr, reason) => {
      operator.mockResolvedValueOnce({ code, stdout, stderr });
      await expect(sut.install(options)).resolves.toEqual({
        status: 'failed',
        reason,
        disposition: 'not-hardened',
        cleanup: { status: 'not-needed' },
      });
      expect(operator).toHaveBeenCalledTimes(1);
      expect(
        (await store.read(options.machineId))?.pendingCleanup,
      ).toBeUndefined();
      expect(await readdir(identityRoot)).toEqual([]);
    },
  );

  it('offers the terminal command for the sudo-rs password message on install and removal', async () => {
    const sudoRsPasswordRequired = {
      ...passwordRequired,
      stderr: 'sudo: interactive authentication is required\n',
    };
    operator.mockResolvedValue(sudoRsPasswordRequired);
    const result = await sut.install(options);
    const pending = (await store.read(options.machineId))?.pendingCleanup;
    if (!pending) throw new Error('Expected cleanup journal.');
    const { operationId, tag } = pending;
    const publicRequest = { operationId, tag, publicKey };
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'sudo-password-required',
      terminalCommand: renderTunnelKeyTerminalCommand('install', publicRequest),
    });
    // Install must not attempt a removal: the terminal command needs the key.
    expect(operator).toHaveBeenCalledTimes(1);
    await expect(
      sut.cleanup({ ...options, operationId }),
    ).resolves.toMatchObject({
      status: 'pending',
      operationId,
      reason: 'sudo-password-required',
      terminalCommand: renderTunnelKeyTerminalCommand('remove', publicRequest),
    });
  });

  it('refuses Strict without sudo and rejects a non-default worker port before staging or SSH', async () => {
    await expect(
      sut.install({ ...options, workerPort: 1234 }),
    ).resolves.toMatchObject({
      status: 'failed',
      reason: 'unsupported-tunnel-port',
      disposition: 'not-hardened',
    });
    expect(run).not.toHaveBeenCalled();
    operator.mockResolvedValueOnce({ code: 43, stdout: ready, stderr: '' });
    await expect(
      sut.install({ ...options, profile: { preset: 'strict', overrides: {} } }),
    ).resolves.toMatchObject({
      status: 'failed',
      reason: 'sudo-denied',
      disposition: 'refused',
    });
  });

  it.each([
    [255, 'worker.test: Permission denied (publickey).\n' + sessionDenied],
    [
      255,
      authenticated.replace(fingerprint, 'SHA256:jump-identity') +
        sessionDenied,
    ],
    [255, authenticated + 'Connection closed by remote host\n'],
    [
      255,
      authenticated +
        'debug2: channel 0: open confirm rwindow 0 rmax 32768\n' +
        sessionDenied,
    ],
    [null, authenticated + sessionDenied],
    [0, authenticated + sessionDenied],
  ])(
    'requires positive evidence of channel refusal, then compensates with the exact original bytes',
    async (code, stderr) => {
      probes.mockResolvedValueOnce({ code, stderr, stdout: '' });
      const result = await sut.install(options);
      expect(result).toMatchObject({
        status: 'failed',
        reason: 'verification-failed',
        cleanup: { status: 'removed' },
        checks: { shellDenied: false },
      });
      expect(operator).toHaveBeenCalledTimes(2);
      expect(operator.mock.calls[1][1].slice(0, -1)).toEqual(
        operator.mock.calls[0][1].slice(0, -1),
      );
      expect(operator.mock.calls[1][1].at(-1)).toContain(
        'ptah-tunnel-key remove',
      );
      expect(operator.mock.calls[1][2]).toBe(operator.mock.calls[0][2]);
      expect(
        (await store.read(options.machineId))?.pendingCleanup,
      ).toBeUndefined();
    },
  );

  it('does not count an unreachable alternate destination as a denied forward', async () => {
    const defaultProbe = probes.getMockImplementation();
    if (!defaultProbe) throw new Error('Missing probe harness.');
    probes.mockImplementation((...args) =>
      args[1].includes('127.0.0.2:41873')
        ? Promise.resolve({
            code: 255,
            stdout: '',
            stderr:
              authenticated +
              'channel 0: open failed: connect failed: Connection refused\n',
          })
        : defaultProbe(...args),
    );
    await expect(sut.install(options)).resolves.toMatchObject({
      reason: 'verification-failed',
      checks: { otherDestinationDenied: false },
    });
  });

  it('retains a lost-reply rollback and manual cleanup through restart until the pinned helper acknowledges removal', async () => {
    operator
      .mockResolvedValueOnce({ code: null, stdout: ready, stderr: '' })
      .mockResolvedValueOnce(passwordRequired);
    const result = await sut.install(options);
    const pending = (await store.read(options.machineId))?.pendingCleanup;
    if (!pending) throw new Error('Expected cleanup journal.');
    const { operationId, tag } = pending;
    const terminalCommand = renderTunnelKeyTerminalCommand('remove', {
      operationId,
      tag,
      publicKey,
    });
    expect(result).toMatchObject({
      reason: 'ssh-unreachable',
      disposition: 'refused',
      cleanup: { status: 'pending', operationId, terminalCommand },
    });
    const retry = new SshTunnelKeyProvisioner(
      new MachineSecurityStore(store.path),
      identityRoot,
      run,
    );
    await expect(
      retry.cleanup({
        ...options,
        operationId,
        invocation: { ...invocation, hostKeyAlias: 'replacement-pin' },
      }),
    ).resolves.toMatchObject({ status: 'pending', reason: 'trust-required' });
    expect(operator).toHaveBeenCalledTimes(2);
    operator.mockResolvedValueOnce(passwordRequired);
    await expect(
      retry.cleanup({ ...options, operationId }),
    ).resolves.toMatchObject({
      status: 'pending',
      reason: 'sudo-password-required',
      terminalCommand,
    });
    expect((await store.read(options.machineId))?.pendingCleanup).toEqual(
      pending,
    );
    await expect(retry.cleanup({ ...options, operationId })).resolves.toEqual({
      status: 'removed',
    });
    expect(operator.mock.calls.map(([, , stdin]) => stdin)).toEqual(
      Array(4).fill(operator.mock.calls[0][2]),
    );
    expect(
      (await store.read(options.machineId))?.pendingCleanup,
    ).toBeUndefined();
  });

  it('retains the durable rollback when the install helper reports failed restoration', async () => {
    operator.mockResolvedValueOnce({
      code: 1,
      stdout: ready,
      stderr: 'ptah-tunnel-key: rollback-failed\n',
    });
    await expect(sut.install(options)).resolves.toMatchObject({
      reason: 'rollback-failed',
      cleanup: { status: 'pending', reason: 'rollback-failed' },
    });
    expect(operator).toHaveBeenCalledTimes(2);
    expect((await store.read(options.machineId))?.pendingCleanup).toBeDefined();
  });

  it('retains the cleanup journal when the remove helper reports a key conflict', async () => {
    const result = await sut.install(options);
    expect(result).toMatchObject({ status: 'verified' });
    const record = await store.read(options.machineId);
    const tunnelKey = record?.tunnelKey ?? record?.pendingCleanup;
    if (!tunnelKey) throw new Error('Missing tunnel key');
    operator.mockResolvedValueOnce({
      code: 1,
      stdout: ready,
      stderr: 'ptah-tunnel-key: key-conflict\n',
    });
    await expect(
      sut.cleanup({ ...options, operationId: tunnelKey.operationId }),
    ).resolves.toMatchObject({
      status: 'pending',
      operationId: tunnelKey.operationId,
    });
    expect((await store.read(options.machineId))?.pendingCleanup).toEqual(
      tunnelKey,
    );
  });

  it('journals committed removal even when trust changes and clears it only after the original pinned retry', async () => {
    const result = await sut.install(options);
    if (result.status !== 'verified')
      throw new Error('Expected key verification.');
    const { intent, identityFile } = result;
    const { operationId } = intent;
    const restarted = new SshTunnelKeyProvisioner(
      new MachineSecurityStore(store.path),
      identityRoot,
      run,
    );
    expect(restarted.identityFile(options.machineId, operationId)).toBe(
      identityFile,
    );
    await store.update(options.machineId, () => ({
      profile: remote,
      tunnelKey: intent,
    }));

    const differentRoute = {
      ...invocation,
      route: { ...invocation.route, port: 2223 },
    };
    await expect(
      sut.cleanup({ ...options, operationId, invocation: differentRoute }),
    ).resolves.toMatchObject({
      status: 'pending',
      reason: 'trust-required',
    });
    expect(operator).toHaveBeenCalledTimes(1);
    expect(await store.read(options.machineId)).toMatchObject({
      pendingCleanup: intent,
      tunnelKey: intent,
    });
    await expect(
      sut.confirmInstall({ ...options, operationId }),
    ).resolves.toMatchObject({ reason: 'cleanup-required' });
    await expect(sut.cleanup({ ...options, operationId })).resolves.toEqual({
      status: 'removed',
    });
    expect(operator.mock.calls[1][2]).toBe(operator.mock.calls[0][2]);
    expect(await store.read(options.machineId)).toEqual({ profile: remote });
    await expect(lstat(identityFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back failed Done against the exact intent without promoting the key', async () => {
    operator.mockResolvedValueOnce(passwordRequired);
    await sut.install(options);
    const pending = (await store.read(options.machineId))?.pendingCleanup;
    if (!pending) throw new Error('Expected cleanup journal.');
    jest.mocked(createSshStdioTransport).mockImplementationOnce(() => {
      throw new Error('not connected');
    });
    await expect(
      sut.confirmInstall({ ...options, operationId: pending.operationId }),
    ).resolves.toMatchObject({
      reason: 'verification-failed',
      checks: { workerForward: false },
      cleanup: { status: 'removed' },
    });
    expect(operator.mock.calls[2][1].at(-1)).toContain(
      'ptah-tunnel-key remove',
    );
    expect(operator.mock.calls[2][2]).toBe(operator.mock.calls[0][2]);
    expect((await store.read(options.machineId))?.tunnelKey).toBeUndefined();
  });
});
