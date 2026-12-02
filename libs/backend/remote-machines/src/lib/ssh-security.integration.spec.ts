import 'reflect-metadata';
jest.mock('@ptah-extension/rpc-handlers', () => ({
  capabilities: (value: unknown) => value,
  RPC_CAPABILITIES: [],
}));

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createWorkerServer,
  PairingWindow,
  TokenStore,
  WorkspaceRegistry,
  workerPaths,
  type WorkerServer,
} from '@ptah-extension/worker-runtime';
import { MachineConnection } from './machine-connection';
import { MachineSecurityStore } from './machine-security-store';
import { runSshCommand } from './ssh-alias';
import { SshHostTrust, type PinnedSshInvocation } from './ssh-host-trust';
import {
  SshTunnelKeyProvisioner,
  type TunnelKeyIntent,
} from './ssh-tunnel-key';

type SshExecution = (
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv },
) => string[];
let mockSshExecution: SshExecution | undefined;
let mockFixtureTmpdir: string | undefined;

// Keep the production argv and child I/O, with product SSH invocations running
// inside the disposable client container.
jest.mock('node:child_process', () => {
  const actual =
    jest.requireActual<typeof import('node:child_process')>(
      'node:child_process',
    );
  function redirect(
    file: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv },
  ) {
    if (file !== 'ssh' && file !== 'ssh-keyscan') return [file, args];
    if (!mockSshExecution)
      throw new Error('SSH fixture client is unavailable.');
    return ['docker', mockSshExecution(file, args, options)];
  }
  return {
    ...actual,
    spawn: (
      file: string,
      args: string[],
      options: { env?: NodeJS.ProcessEnv },
    ) =>
      Reflect.apply(actual.spawn, undefined, [
        ...redirect(file, args, options),
        options,
      ]),
    execFile: (
      file: string,
      args: string[],
      options: { env?: NodeJS.ProcessEnv },
      callback: unknown,
    ) =>
      Reflect.apply(actual.execFile, undefined, [
        ...redirect(file, args, options),
        options,
        callback,
      ]),
  };
});
jest.mock('node:os', () => {
  const actual = jest.requireActual<typeof import('node:os')>('node:os');
  return { ...actual, tmpdir: () => mockFixtureTmpdir ?? actual.tmpdir() };
});

const repo = resolve(__dirname, '../../../../..');
const dockerfile =
  'libs/backend/remote-machines/test-fixtures/ssh-security/Dockerfile';
const helper = '/opt/Ptah/resources/bin/ptah-tunnel-key';
const dropIn = '/etc/ssh/sshd_config.d/60-ptah-tunnel.conf';
const authorized = '/var/lib/ptah-tunnel/.ssh/authorized_keys';
const version = '1.0.0';
const workerPort = 41873;
const profile = { preset: 'remote-vps', overrides: {} } as const;

function docker(
  args: string[],
  options: { input?: string; timeout?: number } = {},
) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    timeout: 10_000,
    ...options,
  });
}

function dockerUnavailable(): string | undefined {
  if (process.platform !== 'linux')
    return 'the fixture requires Linux Unix sockets';
  const context = docker([
    'context',
    'inspect',
    '--format',
    '{{.Endpoints.docker.Host}}',
  ]);
  const endpoint = process.env.DOCKER_CONTEXT
    ? context.stdout?.trim()
    : process.env.DOCKER_HOST || context.stdout?.trim();
  if (endpoint && !endpoint.startsWith('unix://'))
    return 'the Docker endpoint is not a local Unix socket';
  const result = docker(['version', '--format', '{{.Server.Version}}']);
  if (result.status === 0) return;
  return (
    result.error?.message ||
    result.stderr?.trim() ||
    'Docker server version unavailable'
  );
}

const unavailable = dockerUnavailable();
if (unavailable)
  process.stdout.write('Docker sshd fixture skipped: ' + unavailable + '\n');
const describeDocker = unavailable ? describe.skip : describe;

function checkedDocker(
  args: string[],
  label: string,
  input?: string,
  timeout?: number,
): string {
  const result = docker(args, { input, timeout: timeout ?? 10_000 });
  if (result.status !== 0)
    throw new Error(label + ' failed (Docker exit ' + result.status + ').');
  return result.stdout.trimEnd();
}

async function until(check: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 10_000;
  do {
    if (await check()) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(label + ' timed out.');
}

function localKey(file: string) {
  const result = spawnSync(
    'ssh-keygen',
    ['-q', '-t', 'ed25519', '-N', '', '-f', file],
    { timeout: 5_000 },
  );
  if (result.status !== 0)
    throw new Error('Unable to generate a disposable SSH key.');
}

function fingerprint(publicKey: string): string {
  const blob = Buffer.from(publicKey.split(' ')[1], 'base64');
  return (
    'SHA256:' +
    createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')
  );
}

function requestLine(intent: TunnelKeyIntent) {
  const { operationId, tag, publicKey } = intent;
  return JSON.stringify({ operationId, tag, publicKey });
}

function useTunnel(invocation: PinnedSshInvocation): PinnedSshInvocation {
  return { ...invocation, args: ['-l', 'ptah-tunnel', ...invocation.args] };
}

function changedBeforeUserAuth(stderr: string): boolean {
  return (
    /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(
      stderr,
    ) &&
    !/Offering public key|Server accepts key|Authenticated to |Sending command|send packet: type 50/i.test(
      stderr,
    )
  );
}

describeDocker('Docker sshd machine security', () => {
  const nonce = 'ptah-ssh-' + randomUUID().slice(0, 8);
  const target = nonce + '-target';
  const bastion = nonce + '-bastion';
  const legacy = nonce + '-legacy';
  const image = 'ptah-ssh-fixture:' + nonce;
  const legacyImage = image + '-legacy';
  const containers: string[] = [];
  const images: string[] = [];
  let networkCreated = false;
  let client = bastion;
  let acceptWorkerConnections = true;
  const bridgeSockets = new Set<Socket>();
  const installSessions: boolean[] = [];
  const controllerUid = String(process.getuid?.() ?? 0);
  let directory = '';
  let root = '';
  let bridge: ReturnType<typeof createServer> | undefined;
  let workerForward: ChildProcess | undefined;
  let worker: WorkerServer | undefined;
  let pairing: PairingWindow | undefined;
  let trust: SshHostTrust;
  let reporter: { executable: string; script: string };
  let targetKey: string;
  let targetIp: string;

  function onTarget(args: string[], label: string, input?: string) {
    return checkedDocker(['exec', '-i', target, ...args], label, input);
  }

  function build(tag: string, stage: string) {
    images.push(tag);
    checkedDocker(
      [
        'build',
        '--quiet',
        '-f',
        dockerfile,
        '--target',
        stage,
        '-t',
        tag,
        join(directory, 'image-context'),
      ],
      'Build ' + stage,
      undefined,
      240_000,
    );
  }

  function start(name: string, tag: string, args: string[], mount: string) {
    containers.push(name);
    checkedDocker(
      [
        'run',
        '--detach',
        '--name',
        name,
        '--hostname',
        name,
        '--network',
        nonce,
        // The helper reads the sshd master's proc metadata within this PID namespace.
        ...(name === target ? ['--cap-add', 'SYS_PTRACE'] : []),
        '--mount',
        'type=bind,source=' + mount + ',target=' + mount,
        tag,
        ...args,
      ],
      'Start ' + name,
    );
  }

  async function startWorker() {
    const paths = workerPaths(join(directory, 'worker-state'));
    pairing = new PairingWindow(new WorkspaceRegistry(paths), 'fixture-worker');
    const instance = await createWorkerServer({
      port: 0,
      identity: {
        machineId: 'fixture-worker',
        displayName: 'Fixture',
        ptahVersion: version,
      },
      pairing,
      tokens: new TokenStore(paths),
      handle: async (method) => {
        if (method === 'workspaces.list') return [];
        throw new Error('Unexpected fixture RPC method');
      },
    });
    worker = instance;
    // Keep the real worker on host loopback and gate the upgrade for AC5.
    const proxy = createServer();
    bridge = proxy;
    proxy.on('connection', (socket) => {
      bridgeSockets.add(socket);
      socket.on('close', () => bridgeSockets.delete(socket));
    });
    proxy.on('upgrade', (request, socket, head) => {
      if (!acceptWorkerConnections) {
        socket.destroy();
        return;
      }
      const upstream = netConnect(instance.port, '127.0.0.1');
      const headers: string[] = [];
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        const name = request.rawHeaders[i];
        const value =
          name.toLowerCase() === 'host'
            ? '127.0.0.1:' + instance.port
            : request.rawHeaders[i + 1];
        headers.push(name + ': ' + value);
      }
      upstream.write(
        ['GET ' + request.url + ' HTTP/1.1', ...headers, '', ''].join('\r\n'),
      );
      upstream.write(head);
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise<void>((ready, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', ready);
    });
    const address = proxy.address();
    if (!address || typeof address === 'string')
      throw new Error('Fixture worker TCP bridge is unavailable.');
    return address.port;
  }

  async function startWorkerForward(port: number) {
    // Bootstrap the fixture's reverse TCP relay over docker exec stdio. Both
    // ends stay on loopback, including on Docker Desktop's separate VM.
    const knownHosts = join(root, 'worker-forward-known-hosts');
    await writeFile(knownHosts, target + ' ' + targetKey + '\n', { mode: 0o600 });
    const connector = [
      'const socket = require("node:net").connect(22, "127.0.0.1");',
      'socket.on("error", () => { process.exitCode = 1; });',
      'socket.on("close", () => process.stdin.destroy());',
      'process.stdin.pipe(socket).pipe(process.stdout);',
    ].join(' ');
    const { spawn: spawnHost } = jest.requireActual<
      typeof import('node:child_process')
    >('node:child_process');
    const forward = spawnHost(
      'ssh',
      [
        '-F',
        '/dev/null',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'UserKnownHostsFile="' + knownHosts + '"',
        '-o',
        'GlobalKnownHostsFile=/dev/null',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        'IdentityAgent=none',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        "ProxyCommand=docker exec -i " + target + " node -e '" + connector + "'",
        '-i',
        join(root, 'operator'),
        '-N',
        '-R',
        '127.0.0.1:' + workerPort + ':127.0.0.1:' + port,
        '-R',
        '127.0.0.1:41875:127.0.0.1:' + port,
        'operator@' + target,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    workerForward = forward;
    let failure = '';
    forward.stderr.on('data', (chunk: Buffer) => {
      failure = (failure + chunk.toString()).slice(-1024);
    });
    forward.on('error', (error) => {
      failure = error.message;
    });
    await until(() => {
      if (forward.exitCode !== null || !forward.pid)
        throw new Error('Fixture worker relay failed: ' + failure.trim());
      return docker([
        'exec',
        target,
        'node',
        '-e',
        'const net = require("node:net");' +
          'for (const port of [41873, 41875]) {' +
          'const s = net.connect(port, "127.0.0.1", () => s.destroy());' +
          's.on("error", () => { process.exitCode = 1; });' +
          '}',
      ]).status === 0;
    }, 'Wait for target loopback worker ports');
  }

  async function stageController() {
    const resources = join(root, 'Ptah Resources');
    await mkdir(resources);
    const script = join(resources, 'ssh-host-key-candidate.cjs');
    await copyFile(
      join(
        repo,
        'apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs',
      ),
      script,
    );
    // The worker image has the same fixed Node-mode stand-in used by the helper.
    // A path with whitespace also exercises OpenSSH's KnownHostsCommand argv parsing.
    const executable = join(resources, 'ptah desktop');
    await writeFile(
      executable,
      '#!/bin/sh\nexec /opt/Ptah/ptah-desktop "$@"\n',
      { mode: 0o700 },
    );
    reporter = { executable, script };
    mockFixtureTmpdir = root;
    mockSshExecution = (file, args, options) => {
      const command = args.at(-1);
      if (command?.includes('/usr/bin/sudo -n ' + helper + ' install')) {
        installSessions.push(
          command.includes(helper + ' --version') &&
            command.includes('stat -c') &&
            args.includes('StrictHostKeyChecking=yes'),
        );
      }
      const environment = ['-e', 'LC_ALL=C'];
      for (const key of ['ELECTRON_RUN_AS_NODE', 'PTAH_SSH_CANDIDATE_DIR']) {
        const value = options.env?.[key];
        if (value !== undefined) environment.push('-e', key + '=' + value);
      }
      return [
        'exec',
        '-i',
        '--user',
        controllerUid,
        ...environment,
        client,
        'timeout',
        '--foreground',
        '15s',
        '/usr/bin/' + file,
        ...args,
      ];
    };
  }

  async function stageImageContext() {
    const files = [
      dockerfile,
      dirname(dockerfile) + '/fixture-entrypoint.sh',
      'apps/ptah-electron/worker-host/ptah-tunnel-key',
      'apps/ptah-electron/worker-host/tunnel-key-core.cjs',
    ];
    for (const file of files) {
      const destination = join(directory, 'image-context', file);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(repo, file), destination);
    }
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ptah-ssh-fixture-'));
    root = join(directory, 'controller');
    const targetFiles = join(directory, 'target-files');
    await mkdir(root);
    await mkdir(targetFiles);
    const proxyPort = await startWorker();
    for (const identity of ['operator', 'unrelated', 'bastion'])
      localKey(join(root, identity));
    for (const account of ['operator', 'unrelated']) {
      await copyFile(
        join(root, account + '.pub'),
        join(targetFiles, account + '.pub'),
      );
    }
    await stageImageContext();
    build(image, 'ssh-fixture');
    build(legacyImage, 'legacy-client');
    checkedDocker(
      ['network', 'create', '--internal', nonce],
      'Create isolated fixture network',
    );
    networkCreated = true;
    start(target, image, ['target', targetFiles], targetFiles);
    start(bastion, image, ['bastion', root], root);
    containers.push(legacy);
    checkedDocker(
      [
        'run',
        '--detach',
        '--name',
        legacy,
        '--network',
        nonce,
        '--mount',
        'type=bind,source=' + root + ',target=' + root,
        legacyImage,
        'sh',
        '-ec',
        'mkdir -m 700 /root/.ssh; exec sleep infinity',
      ],
      'Start legacy client',
    );
    targetIp = checkedDocker(
      [
        'inspect',
        '--format',
        '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
        target,
      ],
      'Read target address',
    );
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(targetIp))
      throw new Error('Fixture has no private IPv4 address.');
    await stageController();
    for (const name of [target, bastion]) {
      await until(
        async () =>
          (
            await runSshCommand(
              'ssh-keyscan',
              ['-T', '1', '-t', 'ed25519', name],
              {},
            )
          ).code === 0,
        'Wait for fixture SSH listener',
      );
    }
    const hostKey = (name: string) =>
      checkedDocker(
        [
          'exec',
          name,
          'cut',
          '-d',
          ' ',
          '-f',
          '1,2',
          '/etc/ssh/ssh_host_ed25519_key.pub',
        ],
        'Read fixture host public key',
      );
    targetKey = hostKey(target);
    await startWorkerForward(proxyPort);
    await writeFile(
      join(root, 'bastion-known-hosts'),
      bastion + ' ' + hostKey(bastion) + '\n',
      { mode: 0o600 },
    );
    const sshConfig = [
      'Host fixture-direct fixture-unrelated',
      '  HostName ' + targetIp,
      'Host fixture-overlay',
      '  HostName ' + target,
      'Host fixture-routed',
      '  HostName ' + target,
      '  ProxyJump fixture-jump',
      'Host fixture-jump',
      '  HostName ' + bastion,
      '  IdentityFile "' + join(root, 'bastion') + '"',
      '  UserKnownHostsFile "' + join(root, 'bastion-known-hosts') + '"',
      'Host fixture-unrelated',
      '  User unrelated',
      '  IdentityFile "' + join(root, 'unrelated') + '"',
      'Host fixture-direct fixture-overlay fixture-routed',
      '  IdentityFile "' + join(root, 'unrelated') + '"',
      '  IdentityFile "' + join(root, 'operator') + '"',
      'Host *',
      '  User operator',
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      '  StrictHostKeyChecking yes',
      '  BatchMode yes',
      '  ConnectTimeout 3',
    ].join('\n');
    for (const name of [bastion, legacy]) {
      checkedDocker(
        [
          'exec',
          '-i',
          name,
          'sh',
          '-ec',
          'getent passwd "$1" >/dev/null || useradd -m -u "$1" fixture-client; ' +
            'entry=$(getent passwd "$1"); user=$(printf "%s\\n" "$entry" | cut -d: -f1); ' +
            'home=$(printf "%s\\n" "$entry" | cut -d: -f6); ' +
            'install -d -o "$user" -m 0700 "$home/.ssh"; ' +
            'umask 077; cat >"$home/.ssh/config"; chown "$user" "$home/.ssh/config"',
          'fixture',
          controllerUid,
        ],
        'Install private fixture SSH client config',
        sshConfig + '\n',
      );
    }
    trust = new SshHostTrust(join(root, 'host-trust'), reporter);
    const modernVersion = await runSshCommand('ssh', ['-V'], {});
    client = legacy;
    const legacyVersion = await runSshCommand('ssh', ['-V'], {});
    client = bastion;
    if (
      !modernVersion.stderr.startsWith('OpenSSH_9.') ||
      !legacyVersion.stderr.startsWith('OpenSSH_8.4')
    ) {
      throw new Error(
        'Expected a modern OpenSSH client and OpenSSH 8.4 for the legacy route.',
      );
    }
    process.stdout.write(
      'Fixture OpenSSH: ' +
        modernVersion.stderr.trim() +
        ' / legacy: ' +
        legacyVersion.stderr.trim() +
        '\n',
    );
  }, 600_000);

  afterAll(async () => {
    mockSshExecution = undefined;
    mockFixtureTmpdir = undefined;
    const failures: string[] = [];
    workerForward?.kill();
    for (const name of containers.reverse()) {
      const result = docker(['rm', '-f', name]);
      if (result.status !== 0 && !result.stderr?.includes('No such container'))
        failures.push(name);
    }
    if (networkCreated && docker(['network', 'rm', nonce]).status !== 0)
      failures.push(nonce);
    for (const tag of images.reverse()) {
      const result = docker(['image', 'rm', tag]);
      if (result.status !== 0 && !result.stderr?.includes('No such image'))
        failures.push(tag);
    }
    pairing?.close();
    for (const socket of bridgeSockets) socket.destroy();
    await worker?.close();
    if (bridge?.listening)
      await new Promise<void>((done) => bridge?.close(() => done()));
    if (directory) await rm(directory, { recursive: true, force: true });
    expect(failures).toEqual([]);
  }, 60_000);

  async function operator(
    invocation: PinnedSshInvocation,
    args: string[],
    command: string,
  ) {
    return runSshCommand(
      'ssh',
      [...invocation.args, ...args, '--', invocation.route.alias, command],
      {},
    );
  }

  async function withPin(
    alias: string,
    action: (invocation: PinnedSshInvocation) => Promise<void>,
    policy: 'confirm' | 'auto-pin' = 'confirm',
    verifier = trust,
  ) {
    const request = { alias, scope: 'draft:' + alias, revision: 1, policy };
    const candidate = await verifier.observe(request);
    expect(candidate.fingerprint).toBe(fingerprint(targetKey));
    expect(candidate.host).toBe(
      alias === 'fixture-direct' || alias === 'fixture-unrelated'
        ? targetIp
        : target,
    );
    await verifier.confirm(request, candidate.observationId, { kind: policy });
    const { pin } = await verifier.useApproved(
      request,
      candidate.observationId,
      async (invocation) => {
        const result = await operator(invocation, ['-T'], '/usr/bin/id -un');
        expect(result.code).toBe(0);
        expect(result.stdout.trim()).toBe(
          alias === 'fixture-unrelated' ? 'unrelated' : 'operator',
        );
        await action(invocation);
        return { status: 'verified', value: null };
      },
    );
    const committed = await verifier.pinned(alias, policy, pin);
    const paths = await readdir(resolve(committed.knownHostsFile, '..'));
    expect(paths).toEqual(['known_hosts']);
    return committed;
  }

  async function pairAndReconnect(
    invocation: PinnedSshInvocation,
    identityFile: string,
    port = workerPort,
  ) {
    if (!pairing) throw new Error('Fixture worker pairing unavailable.');
    const options = {
      machineId: 'local-fixture',
      alias: invocation.route.alias,
      ptahVersion: version,
      port,
      requirements: {
        prepareTransport: async () => ({ invocation, identityFile }),
      },
    };
    const { code } = pairing.open(60, []);
    const enrollment = new MachineConnection(options);
    try {
      const paired = await enrollment.exchange(code);
      expect(paired.workerMachineId).toBe('fixture-worker');
      expect(paired.grant.workspaceIds).toEqual([]);
      for (let attempt = 0; attempt < 2; attempt++) {
        const connection = new MachineConnection({
          ...options,
          workerMachineId: paired.workerMachineId,
          token: paired.token,
        });
        try {
          await connection.connect();
          expect(connection.state).toBe('connected');
          expect(await connection.call('workspaces.list', {})).toEqual([]);
        } finally {
          connection.dispose();
        }
      }
    } finally {
      enrollment.dispose();
      pairing.close();
    }
  }

  function provisioner(name: string) {
    const store = new MachineSecurityStore(join(root, name + '.json'));
    const identities = join(root, name + '-identities');
    return {
      store,
      sut: new SshTunnelKeyProvisioner(store, identities),
      identities,
    };
  }

  function options(machineId: string, invocation: PinnedSshInvocation) {
    return { machineId, invocation, profile, workerPort, ptahVersion: version };
  }

  function listener() {
    const stat = onTarget(
      [
        'sh',
        '-ec',
        'pid=$(cat /run/sshd.pid); readlink "/proc/$pid/exe"; cat "/proc/$pid/stat"',
      ],
      'Read sshd listener identity',
    );
    const [executable, record] = stat.split('\n');
    expect(executable).toBe('/usr/sbin/sshd');
    const fields = record.slice(record.lastIndexOf(')') + 2).split(' ');
    return {
      pid: record.split(' ')[0],
      started: fields[19],
      stack: fields[25],
    };
  }

  function effective(account: string) {
    return onTarget(
      [
        '/usr/sbin/sshd',
        '-T',
        '-C',
        'user=' + account + ',host=localhost,addr=127.0.0.1',
      ],
      'Read effective sshd policy',
    );
  }

  async function streamLocal(
    invocation: PinnedSshInvocation,
    identityFile: string,
    allowed: boolean,
    expectedKey?: string,
  ) {
    const socket = '/tmp/' + nonce + (allowed ? '-operator.sock' : '-tunnel.sock');
    const args = [
      '-F',
      '/dev/null',
      '-o',
      'ClearAllForwardings=no',
      ...invocation.args,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'IdentityAgent=none',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'StreamLocalBindMask=0000',
      '-o',
      'LogLevel=DEBUG2',
      '-i',
      identityFile,
      '-NT',
      '-L',
      socket + ':/run/fixture-stream.sock',
      '--',
      invocation.route.alias,
    ];
    const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', (part: string) => {
      diagnostics += part;
    });
    try {
      await until(
        () =>
          diagnostics.includes('Authenticated to ') &&
          diagnostics.includes('Local forwarding listening on path'),
        'Authenticate for stream-local probe',
      );
      if (expectedKey)
        expect(
          diagnostics
            .split('\n')
            .some(
              (line) =>
                line.includes('Server accepts key:') &&
                line.includes(fingerprint(expectedKey)),
            ),
        ).toBe(true);
      // The Unix listener and its caller must share the same kernel.
      const probe = docker([
        'exec',
        '--user',
        controllerUid,
        client,
        'node',
        '-e',
        'const s = require("node:net").connect(process.argv[1]);' +
          's.setTimeout(3000, () => s.destroy(new Error("Stream-local probe timed out.")));' +
          's.on("error", (error) => { console.error(error.message); process.exitCode = 1; });' +
          's.pipe(process.stdout);',
        socket,
      ]);
      if (probe.status !== 0)
        throw new Error('Stream-local probe failed: ' + probe.stderr.trim());
      const response = probe.stdout;
      if (allowed) expect(response).toBe('fixture destination\n');
      else {
        expect(response).toBe('');
        expect(effective('ptah-tunnel')).toMatch(
          /^allowstreamlocalforwarding no$/m,
        );
        // OpenSSH 9.2 reports stream-local policy refusals as CONNECT_FAILED.
        await until(
          () =>
            /channel \d+: open failed: connect failed: open failed/.test(
              diagnostics,
            ),
          'Observe stream-local policy refusal',
        );
      }
    } finally {
      child.kill();
    }
  }

  it('AC4 installs via one pinned operator session, reloads sshd and verifies the restricted key', async () => {
    const { store, sut } = provisioner('capabilities');
    const mode = onTarget(
      [
        'stat',
        '-c',
        '%u:%g:%a',
        helper,
        '/opt/Ptah/resources/bin/tunnel-key-core.cjs',
      ],
      'Check staged helper metadata',
    );
    expect(mode.split('\n')).toEqual(['0:0:755', '0:0:755']);
    const beforePolicy = [effective('operator'), effective('unrelated')];
    const before = listener();
    await until(() => {
      const result = docker([
        'exec',
        target,
        'node',
        '-e',
        `
        const { connect } = require('node:net');
        for (const [host, port] of [['127.0.0.1', 41874], ['127.0.0.2', 41873]]) {
          const socket = connect(port, host);
          socket.setTimeout(1000, () => process.exit(1));
          socket.on('error', () => process.exit(1));
          socket.on('data', (chunk) => { if (chunk.toString() !== 'fixture destination\\n') process.exit(1); });
        }`,
      ]);
      return result.status === 0;
    }, 'Reach both forbidden TCP destinations from target loopback');
    let intent: TunnelKeyIntent | undefined;
    const installsBefore = installSessions.length;
    const invocation = await withPin('fixture-direct', async (staged) => {
      const result = await sut.install(options('live-capabilities', staged));
      expect(
        result.status === 'verified'
          ? result.checks
          : {
              reason: result.reason,
              checks: result.checks,
            },
      ).toEqual({
        workerForward: true,
        shellDenied: true,
        commandDenied: true,
        subsystemDenied: true,
        reverseForwardDenied: true,
        otherDestinationDenied: true,
      });
      if (result.status !== 'verified')
        throw new Error('Dedicated-key verification failed.');
      intent = result.intent;
      expect(
        (await store.read('live-capabilities'))?.pendingCleanup?.operationId,
      ).toBe(intent.operationId);
      const after = listener();
      expect(after.pid).toBe(before.pid);
      expect(after.started).toBe(before.started);
      expect(after.stack).not.toBe(before.stack);
      expect(installSessions.slice(installsBefore)).toEqual([true]);
      await streamLocal(staged, join(root, 'operator'), true);
      await streamLocal(
        useTunnel(staged),
        result.identityFile,
        false,
        result.intent.publicKey,
      );
      const asOperator = await operator(
        staged,
        ['-i', result.identityFile, '-F', '/dev/null'],
        '/usr/bin/true',
      );
      expect(
        asOperator.code === 255 &&
          /Permission denied \(publickey\)/.test(asOperator.stderr),
      ).toBe(true);
      const asTunnel = await operator(
        useTunnel(staged),
        ['-i', join(root, 'operator'), '-F', '/dev/null'],
        '/usr/bin/true',
      );
      expect(
        asTunnel.code === 255 &&
          /Permission denied \(publickey\)/.test(asTunnel.stderr),
      ).toBe(true);
      await pairAndReconnect(useTunnel(staged), result.identityFile);
    });
    expect([effective('operator'), effective('unrelated')]).toEqual(
      beforePolicy,
    );
    await withPin('fixture-unrelated', async () => undefined);
    if (!intent) throw new Error('Missing cleanup intent.');
    expect(
      await sut.cleanup({
        machineId: 'live-capabilities',
        operationId: intent.operationId,
        invocation,
      }),
    ).toEqual({ status: 'removed' });
  }, 120_000);

  function setPasswordRequired(required: boolean) {
    onTarget(
      [
        'sh',
        '-ec',
        'printf "%s\\n" "$1" >/etc/sudoers.d/ptah-fixture',
        'fixture',
        'operator ALL=(root) ' +
          (required ? 'PASSWD' : 'NOPASSWD') +
          ': ' +
          helper +
          ' install, ' +
          helper +
          ' remove',
      ],
      'Set fixture sudo policy',
    );
  }

  function terminal(verb: 'install' | 'remove', intent: TunnelKeyIntent) {
    onTarget(
      [
        'sh',
        '-ec',
        'SUDO_UID=$(id -u operator) exec "$1" "$2"',
        'fixture',
        helper,
        verb,
      ],
      'Execute helper with terminal-granted root privileges',
      requestLine(intent) + '\n',
    );
  }

  it('AC5 persists fallback and cleanup intents, rolls back a failed hello, and keeps the last-key policy', async () => {
    const invocation = await withPin('fixture-direct', async () => undefined);
    const { store, sut, identities } = provisioner('cleanup');
    setPasswordRequired(true);
    try {
      const install = await sut.install(options('first', invocation));
      const first = (await store.read('first'))?.pendingCleanup;
      if (!first || install.status !== 'failed')
        throw new Error('Missing sudo install fallback.');
      expect(install.reason).toBe('sudo-password-required');
      expect(
        install.terminalCommand ===
          'sudo ' +
            helper +
            " install <<'PTAH_TUNNEL_KEY'\n" +
            requestLine(first) +
            '\nPTAH_TUNNEL_KEY',
      ).toBe(true);
      terminal('install', first);
      expect(
        (
          await sut.confirmInstall({
            ...options('first', invocation),
            operationId: first.operationId,
          })
        ).status,
      ).toBe('verified');

      setPasswordRequired(false);
      // Close the bridge only: sshd can install the second key, but worker hello fails.
      acceptWorkerConnections = false;
      try {
        const rolledBack = await sut.install(options('rollback', invocation));
        expect(rolledBack).toMatchObject({
          status: 'failed',
          reason: 'verification-failed',
          cleanup: { status: 'removed' },
        });
        expect((await store.read('rollback'))?.pendingCleanup).toBeUndefined();
        const lines = onTarget(
          ['cat', authorized],
          'Read retained public key',
        ).split('\n');
        expect(lines.length).toBe(1);
        expect(lines[0].endsWith(first.publicKey + ' ' + first.tag)).toBe(true);
      } finally {
        acceptWorkerConnections = true;
      }

      setPasswordRequired(true);
      const restartedStore = new MachineSecurityStore(
        join(root, 'cleanup.json'),
      );
      const restarted = new SshTunnelKeyProvisioner(restartedStore, identities);
      const cleanup = {
        machineId: 'first',
        operationId: first.operationId,
        invocation,
      };
      const pending = await restarted.cleanup(cleanup);
      if (pending.status !== 'pending')
        throw new Error('Missing sudo removal fallback.');
      expect(pending.reason).toBe('sudo-password-required');
      expect(
        pending.terminalCommand ===
          'sudo ' +
            helper +
            " remove <<'PTAH_TUNNEL_KEY'\n" +
            requestLine(first) +
            '\nPTAH_TUNNEL_KEY',
      ).toBe(true);
      expect(
        (await restartedStore.read('first'))?.pendingCleanup?.operationId,
      ).toBe(first.operationId);
      terminal('remove', first);
      setPasswordRequired(false);
      expect(await restarted.cleanup(cleanup)).toEqual({ status: 'removed' });
      expect(
        (await restartedStore.read('first'))?.pendingCleanup,
      ).toBeUndefined();
      expect(
        onTarget(
          [
            'sh',
            '-ec',
            'test -f "$1" && test ! -s "$2" && getent passwd ptah-tunnel >/dev/null',
            'fixture',
            dropIn,
            authorized,
          ],
          'Check account and policy retained after last key',
        ),
      ).toBe('');
    } finally {
      setPasswordRequired(false);
    }
  }, 120_000);

  it.each([
    ['fixture-direct', false],
    ['fixture-overlay', false],
    ['fixture-routed', false],
    ['fixture-routed', true],
  ] as const)(
    'AC10 preserves %s reachability and reconnect (legacy=%s)',
    async (alias, oldClient) => {
      if (oldClient) client = legacy;
      try {
        const routeRoot = join(
          root,
          oldClient ? 'legacy-trust' : 'modern-' + alias,
        );
        let observedMethod = false;
        const verifier = new SshHostTrust(
          routeRoot,
          reporter,
          async (executable, args, opts) => {
            if (
              alias === 'fixture-routed' &&
              args.includes('PreferredAuthentications=none')
            ) {
              expect(
                args.some(
                  (arg) =>
                    arg.startsWith('KnownHostsCommand=') && arg.includes('%K'),
                ),
              ).toBe(!oldClient);
              expect(args.includes('StrictHostKeyChecking=accept-new')).toBe(
                oldClient,
              );
              expect(args.includes('ProxyJump=fixture-jump')).toBe(true);
              expect(args.includes('PubkeyAuthentication=no')).toBe(true);
              observedMethod = true;
            }
            return runSshCommand(executable, args, opts);
          },
        );
        await withPin(
          alias,
          (invocation) => pairAndReconnect(invocation, join(root, 'operator')),
          oldClient ? 'auto-pin' : 'confirm',
          verifier,
        );
        expect(observedMethod).toBe(alias === 'fixture-routed');
      } finally {
        client = bastion;
      }
    },
    60_000,
  );

  it('AC10 forwards a non-default worker port through the alias but refuses dedicated hardening for it', async () => {
    const { sut } = provisioner('unsupported-port');
    await withPin('fixture-overlay', async (invocation) => {
      await pairAndReconnect(invocation, join(root, 'operator'), 41875);
      const result = await sut.install({
        ...options('unsupported', invocation),
        workerPort: 41875,
      });
      expect(result).toMatchObject({
        status: 'failed',
        reason: 'unsupported-tunnel-port',
        cleanup: { status: 'not-needed' },
      });
    });
  }, 60_000);

  it('AC3 rejects a changed final host key before SSH user authentication or commands', async () => {
    const invocation = await withPin('fixture-direct', async () => undefined);
    const oldPins = await readFile(invocation.knownHostsFile, 'utf8');
    onTarget(
      [
        'sh',
        '-ec',
        'install -m 600 /run/changed_host_key /etc/ssh/ssh_host_ed25519_key; kill -HUP "$(cat /run/sshd.pid)"',
      ],
      'Rotate fixture SSH host key',
    );
    const replacement = onTarget(
      ['cut', '-d', ' ', '-f', '1,2', '/run/changed_host_key.pub'],
      'Read rotated host public key',
    );
    await until(async () => {
      const scanned = await runSshCommand(
        'ssh-keyscan',
        ['-T', '1', '-t', 'ed25519', target],
        {},
      );
      return scanned.code === 0 && scanned.stdout.includes(replacement);
    }, 'Wait for rotated listener');
    const command = await operator(
      invocation,
      ['-vvv', '-T'],
      '/usr/bin/id -un',
    );
    const forward = await runSshCommand(
      'ssh',
      [
        ...invocation.args,
        '-vvv',
        '-W',
        '127.0.0.1:41873',
        '--',
        invocation.route.alias,
      ],
      {},
    );
    for (const result of [command, forward]) {
      expect(result.code).toBe(255);
      expect(changedBeforeUserAuth(result.stderr)).toBe(true);
      expect(result.stdout).toBe('');
    }
    expect(
      (await readFile(invocation.knownHostsFile, 'utf8')) === oldPins,
    ).toBe(true);
  }, 60_000);
});
