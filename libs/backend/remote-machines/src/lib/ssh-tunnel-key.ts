import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  SUPPORTED_PROTOCOL_RANGE,
  WORKER_LIMITS,
  WorkerClient,
  type WebSocketLike,
} from '@ptah-extension/worker-protocol';
import { resolveMachineSecurityProfile } from '@ptah-extension/shared';
import WebSocket from 'ws';
import type {
  MachineSecurityRecord,
  MachineSecurityStore,
} from './machine-security-store';
import { sshOptions, validateSshAlias } from './ssh-alias';
import type { PinnedSshInvocation } from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';

const WORKER_PORT = 41873;
const WORKER_ADDRESS = '127.0.0.1:' + WORKER_PORT;
const HELPER = '/opt/Ptah/resources/bin/ptah-tunnel-key';
// `sudo -n` wording under LC_ALL=C. Ubuntu 26.04 ships sudo-rs as its default sudo.
const SUDO_PASSWORD_REQUIRED: ReadonlySet<string> = new Set([
  'sudo: a password is required',
  'sudo: interactive authentication is required', // sudo-rs
]);
const READY = 'ptah-tunnel-key-ready\n';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PUBLIC_KEY =
  /^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-P][A-Za-z0-9+/]{42}$/;

type Verb = 'install' | 'remove';
type HelperVerb = Verb | 'preflight';
type KeyRequest = Pick<TunnelKeyIntent, 'operationId' | 'tag' | 'publicKey'>;
export type TunnelKeyIntent = NonNullable<
  MachineSecurityRecord['pendingCleanup']
>;
export type TunnelKeyChecks = Record<
  | 'workerForward'
  | 'shellDenied'
  | 'commandDenied'
  | 'subsystemDenied'
  | 'reverseForwardDenied'
  | 'otherDestinationDenied',
  boolean
>;

type HelperFailure =
  | 'helper-missing'
  | 'helper-untrusted'
  | 'helper-version-mismatch'
  | 'sudo-password-required'
  | 'sudo-denied'
  | 'unsupported-sshd-layout'
  | 'helper-failed'
  | 'rollback-failed'
  | 'ssh-unreachable';

type Failure =
  | HelperFailure
  | 'trust-required'
  | 'unsupported-tunnel-port'
  | 'local-key-failed'
  | 'journal-failed'
  | 'verification-failed'
  | 'cleanup-required'
  | 'stale';

export type TunnelKeyCleanup =
  | { status: 'not-needed' | 'removed' }
  | {
      status: 'pending';
      operationId: string;
      reason: Failure;
      terminalCommand?: string;
    };

export type TunnelKeyInstallResult =
  | {
      status: 'verified';
      intent: TunnelKeyIntent;
      identityFile: string;
      checks: TunnelKeyChecks;
    }
  | {
      status: 'failed';
      reason: Failure;
      disposition: 'not-hardened' | 'refused';
      cleanup: TunnelKeyCleanup;
      checks?: TunnelKeyChecks;
      terminalCommand?: string;
    };

interface InstallOptions {
  machineId: string;
  profile: MachineSecurityRecord['profile'];
  invocation: PinnedSshInvocation;
  workerPort: number;
  ptahVersion: string;
}

interface CleanupOptions {
  machineId: string;
  operationId: string;
  invocation: PinnedSshInvocation;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID.exec(value)?.[0] === value;
}

function isPublicKey(value: unknown): value is string {
  // The prefix fixes both SSH wire fields, including the exact 32-byte key length.
  return (
    typeof value === 'string' && value.length === 80 && PUBLIC_KEY.test(value)
  );
}

function canonicalRequest(input: unknown): string {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).length !== 3 ||
    !['operationId', 'tag', 'publicKey'].every((key) =>
      Object.hasOwn(input, key),
    )
  )
    throw new Error('Invalid tunnel key request.');
  const { operationId, tag, publicKey } = input as Partial<KeyRequest>;
  if (!validId(operationId) || !validId(tag) || !isPublicKey(publicKey))
    throw new Error('Invalid tunnel key request.');
  return JSON.stringify({ operationId, tag, publicKey }) + '\n';
}

export function renderTunnelKeyTerminalCommand(
  verb: Verb,
  input: unknown,
): string {
  if (verb !== 'install' && verb !== 'remove')
    throw new Error('Invalid tunnel key operation.');
  const request = canonicalRequest(input);
  return `sudo ${HELPER} ${verb} <<'PTAH_TUNNEL_KEY'\n${request}PTAH_TUNNEL_KEY`;
}

function publicRequest({
  operationId,
  tag,
  publicKey,
}: TunnelKeyIntent): KeyRequest {
  return { operationId, tag, publicKey };
}

function endpoint({
  route,
  hostKeyAlias,
}: PinnedSshInvocation): TunnelKeyIntent['endpoint'] {
  return {
    alias: validateSshAlias(route.alias),
    host: route.host,
    port: route.port,
    user: route.user,
    pinRef: hostKeyAlias,
  };
}

function matchesEndpoint(
  intent: TunnelKeyIntent,
  invocation: PinnedSshInvocation,
): boolean {
  const current = endpoint(invocation);
  const original = intent.endpoint;
  return (
    original.alias === current.alias &&
    original.host === current.host &&
    original.port === current.port &&
    original.user === current.user &&
    original.pinRef === current.pinRef
  );
}

function sameIntent(
  current: TunnelKeyIntent | undefined,
  expected: TunnelKeyIntent,
): boolean {
  return (
    !!current &&
    current.operationId === expected.operationId &&
    current.tag === expected.tag &&
    current.publicKey === expected.publicKey &&
    current.endpoint.pinRef === expected.endpoint.pinRef &&
    current.endpoint.alias === expected.endpoint.alias &&
    current.endpoint.host === expected.endpoint.host &&
    current.endpoint.port === expected.endpoint.port &&
    current.endpoint.user === expected.endpoint.user
  );
}

// All paths and exit statuses belong to the packaged protocol. The remote
// shell receives this fixed script as one argument, with the request on stdin.
function helperCommand(verb: HelperVerb): string {
  const script = `export LC_ALL=C PATH=/usr/bin:/bin
check_path() {
  [ ! -L "$1" ] || exit 41
  metadata=$(/usr/bin/stat -c '%u:%g:%a' -- "$1") || exit 41
  case "$metadata" in
    0:0:*) ;;
    *) exit 41 ;;
  esac
  case "$metadata" in
    *[2367]?|*[2367]) exit 41 ;;
  esac
}
for path in / /opt /opt/Ptah /opt/Ptah/resources /opt/Ptah/resources/bin; do
  [ ! -L "$path" ] || exit 41
  [ -d "$path" ] || exit 40
  check_path "$path"
done
for path in ${HELPER} /opt/Ptah/resources/bin/tunnel-key-core.cjs /opt/Ptah/ptah-desktop; do
  [ ! -L "$path" ] || exit 41
  [ -e "$path" ] || exit 40
  [ -f "$path" ] || exit 41
  check_path "$path"
done
[ -x ${HELPER} ] && [ -x /opt/Ptah/ptah-desktop ] || exit 41
version=$(${HELPER} --version && printf .) || exit 42
[ "$version" = "$(printf '1\\n.')" ] || exit 42
printf 'ptah-tunnel-key-ready\\n'
${
  verb === 'preflight'
    ? 'exit 0'
    : `[ -x /usr/bin/sudo ] || exit 43
exec /usr/bin/sudo -n ${HELPER} ${verb}`
}`;
  return "/bin/sh -c '" + script.replaceAll("'", "'\\''") + "'";
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

type Execute = (
  file: 'ssh' | 'ssh-keygen',
  args: string[],
  stdin: string,
  timeout: number,
  stopOnStderr?: RegExp,
) => Promise<CommandResult>;

const execute: Execute = (file, args, stdin, timeout, stopOnStderr) =>
  new Promise((resolveResult) => {
    const child = execFile(
      file,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        resolveResult({
          code: typeof code === 'number' ? code : null,
          stdout,
          stderr,
        });
      },
    );
    if (stopOnStderr) {
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4096);
        if (stopOnStderr.test(stderr)) child.kill();
      });
    }
    // An early remote exit can close stdin before the write completes. The SSH
    // exit status and fixed output still determine the outcome.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(stdin);
  });

type HelperResult =
  | { status: 'ok' }
  | { status: 'failed'; reason: HelperFailure; unchanged: boolean };

async function runHelper(
  run: Execute,
  invocation: PinnedSshInvocation,
  verb: HelperVerb,
  intent: TunnelKeyIntent,
): Promise<HelperResult> {
  const stdin =
    verb === 'preflight' ? '' : canonicalRequest(publicRequest(intent));
  const { code, stdout, stderr } = await run(
    'ssh',
    [
      ...invocation.args,
      '-T',
      '--',
      validateSshAlias(invocation.route.alias),
      helperCommand(verb),
    ],
    stdin,
    60_000,
  );
  if (stdout !== READY) {
    if (stdout === '') {
      if (code === 40)
        return { status: 'failed', reason: 'helper-missing', unchanged: true };
      if (code === 41)
        return {
          status: 'failed',
          reason: 'helper-untrusted',
          unchanged: true,
        };
      if (code === 42)
        return {
          status: 'failed',
          reason: 'helper-version-mismatch',
          unchanged: true,
        };
    }
    // A lost reply or unexpected stdout leaves mutation uncertain.
    return { status: 'failed', reason: 'ssh-unreachable', unchanged: false };
  }
  if (code === 0 && stderr === '') return { status: 'ok' };
  if (code === 43)
    return { status: 'failed', reason: 'sudo-denied', unchanged: true };
  if (code === 1) {
    if (SUDO_PASSWORD_REQUIRED.has(stderr.trim()))
      return {
        status: 'failed',
        reason: 'sudo-password-required',
        unchanged: true,
      };
    if (
      /^(?:sudo: (?:sorry, you must have a tty to run sudo|a terminal is required to read the password)|(?:Sorry, )?user [^\r\n]+ is not allowed to execute [^\r\n]+|[^\r\n]+ is not in the sudoers file)(?:[.\r\n]|$)/im.test(
        stderr,
      )
    )
      return { status: 'failed', reason: 'sudo-denied', unchanged: true };
    if (stderr.trim() === 'ptah-tunnel-key: unsupported-sshd-layout')
      return {
        status: 'failed',
        reason: 'unsupported-sshd-layout',
        unchanged: false,
      };
    if (stderr.trim() === 'ptah-tunnel-key: rollback-failed')
      return { status: 'failed', reason: 'rollback-failed', unchanged: false };
  }
  return {
    status: 'failed',
    reason: code === null || code === 255 ? 'ssh-unreachable' : 'helper-failed',
    unchanged: false,
  };
}

async function workerHello(
  invocation: PinnedSshInvocation,
  identityFile: string,
  ptahVersion: string,
): Promise<void> {
  const transport = createSshStdioTransport(
    {
      ...invocation,
      args: ['-l', 'ptah-tunnel', ...invocation.args],
    },
    identityFile,
    WORKER_PORT,
  );
  // ws accepts the SSH Duplex at runtime (the declaration expects net.Socket).
  const wsOptions = {
    createConnection: () => transport,
    maxPayload: WORKER_LIMITS.maxPayloadBytes,
    handshakeTimeout: 8_000,
  } as unknown as WebSocket.ClientOptions;
  let ws: WebSocket | undefined;
  const client = new WorkerClient({
    createSocket: () => {
      ws = new WebSocket(`ws://${WORKER_ADDRESS}/rpc`, wsOptions);
      const socket: WebSocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send: (data) => ws?.send(data),
        close: () => ws?.terminate(),
      };
      ws.on('open', () => socket.onopen?.());
      ws.on('message', (data) => socket.onmessage?.({ data: data.toString() }));
      ws.on('close', (code, reason) =>
        socket.onclose?.({ code, reason: reason.toString() }),
      );
      ws.on('error', (error) => socket.onerror?.(error));
      return socket;
    },
  });
  const timer = setTimeout(() => {
    client.close();
    transport.destroy();
  }, 12_000);
  try {
    await client.connect();
    await client.call('hello', {
      protocol: SUPPORTED_PROTOCOL_RANGE,
      client: { name: 'Ptah Electron', version: ptahVersion },
    });
  } finally {
    clearTimeout(timer);
    client.close();
    ws?.terminate();
    transport.destroy();
  }
}

const AUTHENTICATED =
  /^(?:Authenticated to [^\r\n]+ using "publickey"\.|debug1: Authentication succeeded \(publickey\)\.)\r?$/m;
const SESSION_REFUSED =
  /^channel \d+: open failed: (?:connect failed|administratively prohibited): open failed\r?$/m;
const DESTINATION_REFUSED =
  /^channel \d+: open failed: administratively prohibited:[^\r\n]*\r?$/m;
const REVERSE_REFUSED =
  /^(?:Error: )?remote port forwarding failed for listen port 0\r?$/m;
const REVERSE_ACCEPTED =
  /^Allocated port \d+ for remote forward to 127\.0\.0\.1:41873\r?$/m;
const CHANNEL_ACCEPTED =
  /^debug2: channel \d+: open confirm rwindow \d+ rmax \d+\r?$/m;

async function deniedProbes(
  run: Execute,
  invocation: PinnedSshInvocation,
  identityFile: string,
  publicKey: string,
  checks: TunnelKeyChecks,
): Promise<void> {
  const fingerprint =
    'SHA256:' +
    createHash('sha256')
      .update(Buffer.from(publicKey.slice('ssh-ed25519 '.length), 'base64'))
      .digest('base64')
      .replace(/=+$/, '');
  const directory = await mkdtemp(join(tmpdir(), 'ptah-tunnel-probe-'));
  try {
    const destination = 'ptah-tunnel-probe-' + randomUUID();
    const config = join(directory, 'config').replaceAll('\\', '/');
    const identity =
      process.platform === 'win32'
        ? identityFile.replaceAll('\\', '/')
        : identityFile;
    if (
      !isAbsolute(identityFile) ||
      /[\p{Cc}"\\%]|\$\{/u.test(identity) ||
      (invocation.route.proxyJump && !/^[a-zA-Z0-9_./:-]+$/.test(config))
    )
      throw new Error('Invalid tunnel probe paths.');
    // The target receives no user config. ProxyJump intermediaries still
    // resolve their own aliases and credentials in the operator's config.
    await writeFile(
      config,
      invocation.route.proxyJump
        ? `Match originalhost *,!${destination}\n    Include ~/.ssh/config\n`
        : '',
      { mode: 0o600, flag: 'wx' },
    );
    const args = [
      '-F',
      config,
      '-l',
      'ptah-tunnel',
      ...sshOptions(['ClearAllForwardings=no']),
      ...invocation.args,
      ...sshOptions([
        `IdentityFile="${identity}"`,
        'IdentitiesOnly=yes',
        'IdentityAgent=none',
        'CertificateFile=none',
        'PubkeyAcceptedKeyTypes=-*-cert-v01@openssh.com,sk-*',
        'PKCS11Provider=none',
        'PreferredAuthentications=publickey',
        'PasswordAuthentication=no',
        'KbdInteractiveAuthentication=no',
        'HostbasedAuthentication=no',
        'GSSAPIAuthentication=no',
        'ExitOnForwardFailure=yes',
        'FingerprintHash=sha256',
        'LogLevel=DEBUG2',
      ]),
    ];
    const denied = async (
      options: string[],
      refusal: RegExp,
      remote: string[] = [],
      stop = CHANNEL_ACCEPTED,
    ) => {
      const { code, stderr } = await run(
        'ssh',
        [...args, ...options, '--', destination, ...remote],
        '',
        12_000,
        stop,
      );
      if (code !== 255) return false;
      // ProxyJump diagnostics share stderr. Require the staged key's
      // fingerprint before accepting the authentication and refusal signals.
      const lines = stderr.split(/\r?\n/);
      const keyAccepted = lines.findIndex(
        (line) =>
          /^(?:debug1: Server accepts key: |debug2: input_userauth_pk_ok: fp )/.test(
            line,
          ) && line.split(' ').includes(fingerprint),
      );
      if (keyAccepted < 0) return false;
      const authenticated = lines.findIndex(
        (line, index) => index > keyAccepted && AUTHENTICATED.test(line),
      );
      if (authenticated < 0) return false;
      const afterAuthentication = lines.slice(authenticated + 1).join('\n');
      return (
        !stop.test(afterAuthentication) && refusal.test(afterAuthentication)
      );
    };
    checks.shellDenied = await denied(['-tt'], SESSION_REFUSED);
    checks.commandDenied = await denied(['-T'], SESSION_REFUSED, [
      '/usr/bin/true',
    ]);
    checks.subsystemDenied = await denied(['-T', '-s'], SESSION_REFUSED, [
      'sftp',
    ]);
    checks.reverseForwardDenied = await denied(
      ['-N', '-T', '-R', `127.0.0.1:0:${WORKER_ADDRESS}`],
      REVERSE_REFUSED,
      [],
      REVERSE_ACCEPTED,
    );
    const otherPortDenied = await denied(
      ['-W', '127.0.0.1:41874'],
      DESTINATION_REFUSED,
    );
    const otherHostDenied = await denied(
      ['-W', `127.0.0.2:${WORKER_PORT}`],
      DESTINATION_REFUSED,
    );
    checks.otherDestinationDenied = otherPortDenied && otherHostDenied;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export class SshTunnelKeyProvisioner {
  private readonly operations = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: MachineSecurityStore,
    private readonly identityRoot = join(
      homedir(),
      '.ptah',
      'tunnel-identities',
    ),
    private readonly run: Execute = execute,
  ) {}

  install(options: InstallOptions): Promise<TunnelKeyInstallResult> {
    return this.serialize(options.machineId, () => this.setup(options));
  }

  /** Resolve the controller-local identity for a durable, accepted intent. */
  identityFile(machineId: string, operationId: string): string {
    return join(this.identityDirectory(machineId, operationId), 'id_ed25519');
  }

  /** The terminal's output is not evidence. Repeat pinned preflight and every probe. */
  confirmInstall(
    options: InstallOptions & { operationId: string },
  ): Promise<TunnelKeyInstallResult> {
    return this.serialize(options.machineId, () =>
      this.setup(options, options.operationId),
    );
  }

  /**
   * Use the original verified invocation. The same method retries pending
   * cleanup after a terminal remove. Only helper acknowledgement clears it.
   */
  cleanup(options: CleanupOptions): Promise<TunnelKeyCleanup> {
    return this.serialize(options.machineId, async () => {
      const { machineId, operationId, invocation } = options;
      let intent: TunnelKeyIntent | undefined;
      try {
        const record = await this.store.read(machineId);
        intent = record?.pendingCleanup ?? record?.tunnelKey;
        if (!intent) return { status: 'not-needed' };
        if (intent.operationId !== operationId)
          return {
            status: 'pending',
            operationId: intent.operationId,
            reason: 'stale',
          };
        if (!record?.pendingCleanup)
          await this.journal(machineId, record?.profile, intent, true);
        if (!matchesEndpoint(intent, invocation))
          return { status: 'pending', operationId, reason: 'trust-required' };
      } catch {
        return { status: 'pending', operationId, reason: 'journal-failed' };
      }
      return this.remove(machineId, invocation, intent);
    });
  }

  private serialize<T>(
    machineId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    const previous = this.operations.get(machineId);
    // degradation-audit: reported - The prior action caller receives its rejection. This queue wait lets the next action proceed.
    const current = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(action);
    this.operations.set(machineId, current);
    return current.finally(() => {
      if (this.operations.get(machineId) === current)
        this.operations.delete(machineId);
    });
  }

  private identityDirectory(machineId: string, operationId: string): string {
    if (!validId(operationId)) throw new Error('Invalid tunnel key operation.');
    return resolve(
      this.identityRoot,
      createHash('sha256').update(machineId).digest('hex') + '-' + operationId,
    );
  }

  private async generateKey(directory: string): Promise<string> {
    await mkdir(this.identityRoot, { recursive: true, mode: 0o700 });
    const root = await lstat(this.identityRoot);
    if (
      !root.isDirectory() ||
      (process.platform !== 'win32' && (root.mode & 0o077) !== 0)
    )
      throw new Error('Unsafe tunnel identity directory.');
    await mkdir(directory, { mode: 0o700 });
    const identityFile = join(directory, 'id_ed25519');
    try {
      const result = await this.run(
        'ssh-keygen',
        ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', identityFile],
        '',
        12_000,
      );
      if (result.code !== 0) throw new Error('Unable to generate tunnel key.');
      await chmod(identityFile, 0o600);
      const publicKey = (
        await readFile(identityFile + '.pub', 'utf8')
      ).trimEnd();
      if (!isPublicKey(publicKey))
        throw new Error('Invalid generated tunnel key.');
      return publicKey;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  private async journal(
    machineId: string,
    profile: InstallOptions['profile'] | undefined,
    intent: TunnelKeyIntent,
    committed = false,
  ): Promise<void> {
    await this.store.update(machineId, (current) => {
      if (
        current?.pendingCleanup ||
        (committed && !sameIntent(current?.tunnelKey, intent))
      )
        throw new Error('Tunnel key journal changed.');
      const base = current ?? (profile && { profile });
      if (!base) throw new Error('Missing tunnel key profile.');
      return { ...base, pendingCleanup: intent };
    });
  }

  private async clear(
    machineId: string,
    intent: TunnelKeyIntent,
    status: 'removed' | 'not-needed' = 'removed',
  ): Promise<TunnelKeyCleanup> {
    try {
      await rm(this.identityDirectory(machineId, intent.operationId), {
        recursive: true,
        force: true,
      });
      await this.store.update(machineId, (record) => {
        if (!record || !sameIntent(record.pendingCleanup, intent))
          throw new Error('Tunnel key journal changed.');
        const next = { ...record };
        delete next.pendingCleanup;
        if (sameIntent(next.tunnelKey, intent)) delete next.tunnelKey;
        return next;
      });
      return { status };
    } catch {
      return {
        status: 'pending',
        operationId: intent.operationId,
        reason: 'journal-failed',
      };
    }
  }

  private async remove(
    machineId: string,
    invocation: PinnedSshInvocation,
    intent: TunnelKeyIntent,
    rollbackFailed = false,
  ): Promise<TunnelKeyCleanup> {
    const operationId = intent.operationId;
    try {
      const result = await runHelper(this.run, invocation, 'remove', intent);
      if (result.status === 'ok')
        return rollbackFailed
          ? { status: 'pending', operationId, reason: 'rollback-failed' }
          : this.clear(machineId, intent);
      return {
        status: 'pending',
        operationId,
        reason: result.reason,
        ...(result.reason === 'sudo-password-required' && {
          terminalCommand: renderTunnelKeyTerminalCommand(
            'remove',
            publicRequest(intent),
          ),
        }),
      };
    } catch {
      return { status: 'pending', operationId, reason: 'ssh-unreachable' };
    }
  }

  private async setup(
    options: InstallOptions,
    confirmation?: string,
  ): Promise<TunnelKeyInstallResult> {
    const { invocation, machineId, profile } = options;
    const { effective } = resolveMachineSecurityProfile(profile);
    const failed = (
      reason: Failure,
      cleanup: TunnelKeyCleanup = { status: 'not-needed' },
      detail?: { checks: TunnelKeyChecks } | { terminalCommand: string },
    ): TunnelKeyInstallResult => ({
      status: 'failed',
      reason,
      disposition:
        cleanup.status === 'pending' ||
        reason === 'journal-failed' ||
        effective.tunnelKey === 'required'
          ? 'refused'
          : 'not-hardened',
      cleanup,
      ...detail,
    });
    let record: MachineSecurityRecord | undefined;
    try {
      record = await this.store.read(machineId);
    } catch {
      return failed('journal-failed');
    }
    let intent = record?.pendingCleanup;
    if (
      intent &&
      (intent.operationId !== confirmation ||
        sameIntent(record?.tunnelKey, intent))
    )
      return failed('cleanup-required', {
        status: 'pending',
        operationId: intent.operationId,
        reason: 'cleanup-required',
      });
    if (confirmation !== undefined && !intent) return failed('stale');
    if (intent && !matchesEndpoint(intent, invocation))
      return failed('trust-required', {
        status: 'pending',
        operationId: intent.operationId,
        reason: 'trust-required',
      });
    if (options.workerPort !== WORKER_PORT)
      return failed(
        'unsupported-tunnel-port',
        intent && (await this.remove(machineId, invocation, intent)),
      );

    if (!intent) {
      let boundEndpoint: TunnelKeyIntent['endpoint'];
      try {
        boundEndpoint = endpoint(invocation);
      } catch {
        return failed('trust-required');
      }
      const operationId = randomUUID();
      const directory = this.identityDirectory(machineId, operationId);
      let publicKey: string;
      try {
        publicKey = await this.generateKey(directory);
      } catch {
        return failed('local-key-failed');
      }
      intent = {
        operationId,
        tag: operationId,
        publicKey,
        endpoint: boundEndpoint,
      };
      try {
        await this.journal(machineId, profile, intent);
      } catch {
        // A write error after publication can leave a durable journal.
        try {
          const pending = (await this.store.read(machineId))?.pendingCleanup;
          if (!sameIntent(pending, intent)) {
            await rm(directory, { recursive: true, force: true });
            return failed(
              'journal-failed',
              pending && {
                status: 'pending',
                operationId: pending.operationId,
                reason: 'journal-failed',
              },
            );
          }
        } catch {
          // The publication state is uncertain. Retain the key for recovery.
        }
        return failed('journal-failed', {
          status: 'pending',
          operationId,
          reason: 'journal-failed',
        });
      }
    }

    let result: HelperResult;
    try {
      result = await runHelper(
        this.run,
        invocation,
        confirmation === undefined ? 'install' : 'preflight',
        intent,
      );
    } catch {
      result = {
        status: 'failed',
        reason: 'ssh-unreachable',
        unchanged: false,
      };
    }
    if (result.status === 'failed') {
      if (
        confirmation === undefined &&
        result.reason === 'sudo-password-required'
      )
        return failed(
          result.reason,
          {
            status: 'pending',
            operationId: intent.operationId,
            reason: result.reason,
          },
          {
            terminalCommand: renderTunnelKeyTerminalCommand(
              'install',
              publicRequest(intent),
            ),
          },
        );
      const cleanup =
        confirmation === undefined && result.unchanged
          ? await this.clear(machineId, intent, 'not-needed')
          : await this.remove(
              machineId,
              invocation,
              intent,
              result.reason === 'rollback-failed',
            );
      return failed(result.reason, cleanup);
    }
    const identityFile = this.identityFile(machineId, intent.operationId);
    const checks: TunnelKeyChecks = {
      workerForward: false,
      shellDenied: false,
      commandDenied: false,
      subsystemDenied: false,
      reverseForwardDenied: false,
      otherDestinationDenied: false,
    };
    try {
      const key = await lstat(identityFile);
      if (
        !key.isFile() ||
        (process.platform !== 'win32' && (key.mode & 0o777) !== 0o600)
      )
        throw new Error('Unsafe tunnel identity.');
      // Re-derive the public bytes on terminal retry so a changed local file
      // cannot prove a different key that happens to work for this account.
      if (confirmation !== undefined) {
        const derived = await this.run(
          'ssh-keygen',
          ['-y', '-P', '', '-f', identityFile],
          '',
          12_000,
        );
        if (derived.code !== 0 || derived.stdout.trimEnd() !== intent.publicKey)
          throw new Error('Staged tunnel key changed.');
      }
      await workerHello(invocation, identityFile, options.ptahVersion);
      checks.workerForward = true;
      await deniedProbes(
        this.run,
        invocation,
        identityFile,
        intent.publicKey,
        checks,
      );
      if (Object.values(checks).every(Boolean))
        return { status: 'verified', intent, identityFile, checks };
    } catch {
      // Expose only the check state. Child output and key paths stay internal.
      return failed(
        'verification-failed',
        await this.remove(machineId, invocation, intent),
        { checks },
      );
    }
    return failed(
      'verification-failed',
      await this.remove(machineId, invocation, intent),
      { checks },
    );
  }
}
