import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs, renameSync, type Stats } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { MachineSecuritySettings } from '@ptah-extension/shared';
import type { MachineSecurityRecord } from './machine-security-store';
import {
  lacksKnownHostsCommand,
  readOpenSshVersion,
  resolvedSshOptions,
  resolveSshAlias,
  runSshCommand,
  SshAliasResolutionError,
  sshOptions,
  type RunSshCommand,
  type SshRoute,
} from './ssh-alias';

const MAX_PIN_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PUBLIC_KEY_LENGTH = 4096;
const pinPrefixPattern = /^ptah-[a-f0-9]{32}-/;
const approvalStrength = { 'auto-pin': 0, confirm: 1, paste: 2 };
const hostAlgorithms = {
  'ssh-ed25519': 'ssh-ed25519',
  'ecdsa-sha2-nistp256': 'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384': 'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521': 'ecdsa-sha2-nistp521',
  'ssh-rsa': 'rsa-sha2-512,rsa-sha2-256',
} as const;

type HostKeyType = keyof typeof hostAlgorithms;
type HostKeyPolicy = MachineSecuritySettings['hostKey'];
export type SshHostPin = NonNullable<MachineSecurityRecord['pin']>;
export type SshHostTrustFailure =
  | 'stale'
  | 'fingerprint-mismatch'
  | 'confirmation-required'
  | 'host-key-changed'
  | 'ssh-unreachable'
  | 'invalid-route'
  | 'unsupported-probe'
  | 'openssh-too-old'
  | 'storage-failed'
  | 'verification-failed';

export class SshHostTrustError extends Error {
  constructor(readonly reason: SshHostTrustFailure) {
    super(reason === 'openssh-too-old' ? 'OpenSSH too old' : reason);
    this.name = 'SshHostTrustError';
  }
}

export interface SshHostTrustRequest {
  /** Host-owned draft or machine scope, prefixed by its kind. */
  readonly scope: string;
  readonly revision: number;
  readonly alias: string;
  readonly policy: HostKeyPolicy;
}

type Approval =
  | { readonly kind: 'auto-pin' }
  | { readonly kind: 'confirm'; readonly replace?: boolean }
  | {
      readonly kind: 'paste';
      readonly expectedFingerprint: string;
      readonly replace?: boolean;
    };

export interface PinnedSshInvocation {
  readonly route: SshRoute;
  readonly knownHostsFile: string;
  readonly hostKeyAlias: string;
  /** Local SSH options only. Append operation options, '--', then route.alias. */
  readonly args: readonly string[];
}

interface Observation {
  readonly observationId: string;
  readonly host: string;
  readonly port: number;
  readonly fingerprint: string;
}

interface Key {
  readonly type: HostKeyType;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly hash: string;
}

interface Candidate {
  readonly observation: Observation;
  readonly route: SshRoute;
  readonly key: Key;
}

interface Operation {
  readonly request: SshHostTrustRequest;
  readonly controller: AbortController;
  candidate?: Candidate;
  approved?: { candidate: Candidate; approval: Approval };
}

type Verification<T> =
  | { status: 'verified'; value: T }
  | {
      status: 'failed';
      reason: 'host-key-changed' | 'ssh-unreachable' | 'verification-failed';
    };

function parseKey(line: string): Key | undefined {
  if (line.length > MAX_PUBLIC_KEY_LENGTH) return;
  const match = /^([a-z0-9-]+) ([A-Za-z0-9+/]+={0,2})$/.exec(line);
  if (!match || match[0] !== line || !Object.hasOwn(hostAlgorithms, match[1]))
    return;
  const type = match[1] as HostKeyType;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.toString('base64') !== match[2]) return;

  // The public wire format is a sequence of length-prefixed fields.
  const fields: Buffer[] = [];
  let offset = 0;
  while (offset < bytes.length && fields.length < 3) {
    if (bytes.length - offset < 4) return;
    const end = offset + 4 + bytes.readUInt32BE(offset);
    if (end > bytes.length) return;
    fields.push(bytes.subarray(offset + 4, end));
    offset = end;
  }
  if (offset !== bytes.length || fields[0]?.toString() !== type) return;
  if (type === 'ssh-ed25519') {
    if (fields.length !== 2 || fields[1].length !== 32) return;
  } else if (type === 'ssh-rsa') {
    if (fields.length !== 3 || !fields.slice(1).every(isPositiveMpint)) return;
  } else {
    const curve = type.slice('ecdsa-sha2-'.length);
    const size = Math.ceil(Number(curve.slice(5)) / 8);
    if (
      fields.length !== 3 ||
      fields[1].toString() !== curve ||
      fields[2].length !== 1 + 2 * size ||
      fields[2][0] !== 4
    )
      return;
  }
  const digest = createHash('sha256').update(bytes).digest();
  return {
    type,
    publicKey: line,
    fingerprint: 'SHA256:' + digest.toString('base64').replace(/=+$/, ''),
    hash: digest.toString('hex'),
  };
}

function isPositiveMpint(field: Buffer): boolean {
  return (
    field.length > 0 &&
    field[0] < 128 &&
    (field[0] !== 0 || (field.length > 1 && field[1] >= 128))
  );
}

function routePrefix(route: SshRoute): string {
  const hash = createHash('sha256')
    .update(
      JSON.stringify([
        route.alias,
        route.host,
        route.port,
        route.user,
        route.proxyJump,
      ]),
    )
    .digest('hex');
  return 'ptah-' + hash.slice(0, 32) + '-';
}

function sshPath(path: string): string {
  const normalized =
    process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
  // OpenSSH versions differ in percent and environment expansion.
  if (!isAbsolute(path) || /[\p{Cc}"\\%]|\$\{/u.test(normalized)) {
    throw new SshHostTrustError('storage-failed');
  }
  return '"' + normalized + '"';
}

function connectionArgs(
  route: SshRoute,
  file: string,
  pinRef: string,
  hostKeyAlgorithms: string,
  checking = 'yes',
  knownHostsCommand = 'none',
): string[] {
  return sshOptions([
    'IgnoreUnknown=' +
      (knownHostsCommand === 'none' ? 'KnownHostsCommand,' : '') +
      'StdinNull,ForkAfterAuthentication,GSSAPIKeyExchange',
    ...resolvedSshOptions(route),
    'UserKnownHostsFile=' + sshPath(file),
    'GlobalKnownHostsFile=' +
      (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    'KnownHostsCommand=' + knownHostsCommand,
    'HostKeyAlias=' + pinRef,
    'HostKeyAlgorithms=' + hostKeyAlgorithms,
    'StrictHostKeyChecking=' + checking,
    'VerifyHostKeyDNS=no',
    'NoHostAuthenticationForLocalhost=no',
    'UpdateHostKeys=no',
    'CheckHostIP=no',
    'HashKnownHosts=no',
    'ControlMaster=no',
    'ControlPath=none',
    'ControlPersist=no',
    'ClearAllForwardings=yes',
    'ForwardAgent=no',
    'ForwardX11=no',
    'PermitLocalCommand=no',
    'RemoteCommand=none',
    'ForkAfterAuthentication=no',
    'StdinNull=no',
    'Tunnel=no',
    'GSSAPIKeyExchange=no',
    'BatchMode=yes',
    'ConnectTimeout=8',
    'ConnectionAttempts=1',
  ]);
}

function pinnedInvocation(
  route: SshRoute,
  file: string,
  pinRef: string,
  key: Key,
): PinnedSshInvocation {
  return Object.freeze({
    route: Object.freeze({ ...route }),
    knownHostsFile: file,
    hostKeyAlias: pinRef,
    args: Object.freeze(
      connectionArgs(route, file, pinRef, hostAlgorithms[key.type]),
    ),
  });
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function requirePrivate(stat: Stats, directory: boolean): void {
  const uid = process.getuid?.();
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))
  )
    throw new SshHostTrustError('storage-failed');
}

async function readPrivateFile(path: string, limit: number): Promise<string> {
  requirePrivate(await fs.lstat(path), false);
  const file = await fs.open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat();
    requirePrivate(stat, false);
    if (stat.size > limit) throw new SshHostTrustError('storage-failed');
    const bytes = Buffer.alloc(limit + 1);
    let total = 0;
    while (total <= limit) {
      const { bytesRead } = await file.read(
        bytes,
        total,
        bytes.length - total,
        total,
      );
      if (!bytesRead) return bytes.toString('utf8', 0, total);
      total += bytesRead;
    }
    throw new SshHostTrustError('storage-failed');
  } finally {
    await file.close();
  }
}

/** One instance per controller. Call retire on every edit, cancellation or disposal. */
export class SshHostTrust {
  private readonly operations = new Map<string, Operation>();
  private readonly knownHostsFile: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly controllerRoot: string,
    private readonly reporter?: { executable: string; script: string },
    private readonly run: RunSshCommand = runSshCommand,
  ) {
    this.knownHostsFile = join(controllerRoot, 'known_hosts');
    sshPath(this.knownHostsFile);
  }

  retire(scope: string): void {
    const operation = this.operations.get(scope);
    this.operations.delete(scope);
    operation?.controller.abort();
  }

  async observe(request: SshHostTrustRequest): Promise<Observation> {
    const previous = this.operations.get(request.scope);
    if (previous && request.revision < previous.request.revision)
      throw new SshHostTrustError('stale');
    this.retire(request.scope);
    const operation: Operation = {
      request: { ...request },
      controller: new AbortController(),
    };
    this.operations.set(request.scope, operation);
    try {
      const { signal } = operation.controller;
      const route = await this.resolve(request.alias, signal).catch(
        async (error: unknown) => {
          // OpenSSH releases before ssh -G cannot resolve even a routed alias.
          if (
            error instanceof SshHostTrustError &&
            error.reason === 'ssh-unreachable'
          ) {
            if ((await readOpenSshVersion(this.run, signal))?.tooOld)
              throw new SshHostTrustError('openssh-too-old');
          }
          throw error;
        },
      );
      const key = route.proxyJump
        ? await this.observeRouted(route, signal)
        : await this.observeDirect(route, signal);
      this.requireActive(operation);
      const observation = {
        observationId: randomUUID(),
        host: route.host,
        port: route.port,
        fingerprint: key.fingerprint,
      };
      operation.candidate = { observation, route, key };
      return { ...observation };
    } catch (error) {
      this.failOperation(operation, error, 'ssh-unreachable');
    }
  }

  async confirm(
    request: SshHostTrustRequest,
    observationId: string,
    approval: Approval,
  ): Promise<{ status: 'pending-first-connect'; fingerprint: string }> {
    const operation = this.current(request);
    const candidate = operation.candidate;
    if (candidate?.observation.observationId !== observationId)
      throw new SshHostTrustError('stale');
    delete operation.candidate;
    try {
      if (
        !(approvalStrength[approval.kind] >= approvalStrength[request.policy])
      )
        throw new SshHostTrustError('confirmation-required');
      if (
        approval.kind === 'paste' &&
        approval.expectedFingerprint.trim() !== candidate.key.fingerprint
      )
        throw new SshHostTrustError('fingerprint-mismatch');
      await this.checkRoute(operation, candidate.route);
      operation.approved = { candidate, approval: { ...approval } };
      return {
        status: 'pending-first-connect',
        fingerprint: candidate.key.fingerprint,
      };
    } catch (error) {
      this.failOperation(operation, error, 'ssh-unreachable');
    }
  }

  /**
   * Consume the proof once. The host callback must use this context and resolve
   * as verified only after a strict SSH operation succeeds on the supplied signal.
   */
  async useApproved<T>(
    request: SshHostTrustRequest,
    observationId: string,
    verify: (
      invocation: PinnedSshInvocation,
      signal: AbortSignal,
    ) => Promise<Verification<T>>,
  ): Promise<{ pin: SshHostPin; value: T }> {
    const operation = this.current(request);
    const approved = operation.approved;
    if (approved?.candidate.observation.observationId !== observationId)
      throw new SshHostTrustError('stale');
    delete operation.approved;
    try {
      const { route, key } = approved.candidate;
      const prefix = routePrefix(route);
      const pinRef = prefix + key.hash;
      const baseline = this.findPin(await this.readPins(), prefix);
      const { approval } = approved;
      if (
        baseline &&
        baseline !== pinRef &&
        (approval.kind === 'auto-pin' || !approval.replace)
      )
        throw new SshHostTrustError('host-key-changed');

      const value = await this.withDirectory('stage-', async (directory) => {
        const file = join(directory, 'known_hosts');
        await this.writePrivate(file, pinRef + ' ' + key.publicKey + '\n');
        await this.checkRoute(operation, route);
        const result = await verify(
          pinnedInvocation(route, file, pinRef, key),
          operation.controller.signal,
        );
        this.requireActive(operation);
        if (result.status !== 'verified')
          throw new SshHostTrustError(result.reason);
        return result.value;
      });

      await this.commit(operation, prefix, baseline, pinRef, key);
      return {
        pin: {
          endpoint: {
            alias: route.alias,
            host: route.host,
            port: route.port,
            user: route.user,
            pinRef,
          },
          fingerprint: key.fingerprint,
          verifiedBy: approval.kind,
        },
        value,
      };
    } catch (error) {
      this.failOperation(operation, error, 'verification-failed');
    }
  }

  /** Resolve again at reconnect or before handing a runner a committed pin. */
  async pinned(
    alias: string,
    policy: HostKeyPolicy,
    pin: SshHostPin,
    signal?: AbortSignal,
  ): Promise<PinnedSshInvocation> {
    if (!(approvalStrength[pin.verifiedBy] >= approvalStrength[policy]))
      throw new SshHostTrustError('confirmation-required');
    const route = await this.resolve(alias, signal);
    const prefix = routePrefix(route);
    const { pinRef } = pin.endpoint;
    const key = (await this.readPins()).get(pinRef);
    if (signal?.aborted) throw new SshHostTrustError('stale');
    if (
      !key ||
      pinRef !== prefix + key.hash ||
      pin.fingerprint !== key.fingerprint ||
      pin.endpoint.alias !== route.alias ||
      pin.endpoint.host !== route.host ||
      pin.endpoint.port !== route.port ||
      pin.endpoint.user !== route.user
    )
      throw new SshHostTrustError('host-key-changed');
    return pinnedInvocation(route, this.knownHostsFile, pinRef, key);
  }

  private current(request: SshHostTrustRequest): Operation {
    const operation = this.operations.get(request.scope);
    if (!operation) throw new SshHostTrustError('stale');
    if (
      operation.request.revision !== request.revision ||
      operation.request.alias !== request.alias ||
      operation.request.policy !== request.policy
    ) {
      if (request.revision >= operation.request.revision)
        this.retire(request.scope);
      throw new SshHostTrustError('stale');
    }
    return operation;
  }

  private requireActive(operation: Operation): void {
    if (this.operations.get(operation.request.scope) !== operation)
      throw new SshHostTrustError('stale');
  }

  private failOperation(
    operation: Operation,
    error: unknown,
    fallback: SshHostTrustFailure,
  ): never {
    this.requireActive(operation);
    this.retire(operation.request.scope);
    throw error instanceof SshHostTrustError
      ? error
      : new SshHostTrustError(fallback);
  }

  private async resolve(
    alias: string,
    signal?: AbortSignal,
  ): Promise<SshRoute> {
    try {
      return await resolveSshAlias(alias, signal, this.run);
    } catch (error) {
      throw new SshHostTrustError(
        signal?.aborted
          ? 'stale'
          : error instanceof SshAliasResolutionError
            ? error.reason
            : 'invalid-route',
      );
    }
  }

  private async checkRoute(
    operation: Operation,
    expected: SshRoute,
  ): Promise<void> {
    this.requireActive(operation);
    const actual = await this.resolve(
      expected.alias,
      operation.controller.signal,
    );
    this.requireActive(operation);
    if (routePrefix(actual) !== routePrefix(expected))
      throw new SshHostTrustError('stale');
  }

  private async observeDirect(
    route: SshRoute,
    signal: AbortSignal,
  ): Promise<Key> {
    const result = await this.run(
      'ssh-keyscan',
      [
        '-T',
        '8',
        '-p',
        String(route.port),
        '-t',
        'ed25519,ecdsa,rsa',
        '--',
        route.host,
      ],
      { signal },
    );
    if (result.status !== 'exited' || result.code !== 0)
      throw new SshHostTrustError('ssh-unreachable');
    const label =
      route.port === 22 ? route.host : '[' + route.host + ']:' + route.port;
    const keys = new Map<HostKeyType, Key>();
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line.startsWith(label + ' ')) continue;
      const key = parseKey(line.slice(label.length + 1));
      if (!key) continue;
      const previous = keys.get(key.type);
      if (previous && previous.hash !== key.hash)
        throw new SshHostTrustError('host-key-changed');
      keys.set(key.type, key);
    }
    for (const type of Object.keys(hostAlgorithms) as HostKeyType[]) {
      const key = keys.get(type);
      if (key) return key;
    }
    throw new SshHostTrustError('ssh-unreachable');
  }

  private async observeRouted(
    route: SshRoute,
    signal: AbortSignal,
  ): Promise<Key> {
    const version = await readOpenSshVersion(this.run, signal);
    if (signal.aborted) throw new SshHostTrustError('stale');
    if (!version) throw new SshHostTrustError('unsupported-probe');
    if (version.tooOld) throw new SshHostTrustError('openssh-too-old');
    return this.withDirectory('probe-', async (directory) => {
      const file = join(directory, 'known_hosts');
      await this.writePrivate(file, '');
      const label = routePrefix(route) + 'observation';
      const authentication = sshOptions([
        'PreferredAuthentications=none',
        'PubkeyAuthentication=no',
        'KbdInteractiveAuthentication=no',
        'PasswordAuthentication=no',
        'HostbasedAuthentication=no',
        'GSSAPIAuthentication=no',
        'GSSAPIDelegateCredentials=no',
        'IdentityAgent=none',
      ]);
      const runProbe = (
        checking: string,
        command?: string,
        env?: NodeJS.ProcessEnv,
      ) =>
        this.run(
          'ssh',
          [
            ...connectionArgs(
              route,
              file,
              label,
              Object.values(hostAlgorithms).join(','),
              checking,
              command,
            ),
            ...authentication,
            '-n',
            '-N',
            '-T',
            '--',
            route.alias,
          ],
          { signal, env },
        );

      if (version.supportsReporter) {
        if (!this.reporter) throw new SshHostTrustError('unsupported-probe');
        const { executable, script } = this.reporter;
        const handle = basename(directory).slice('probe-'.length);
        // OpenSSH splits KnownHostsCommand into argv and expands the key tokens.
        const command = [
          sshPath(executable),
          sshPath(script),
          handle,
          '%I',
          '%t',
          '%K',
        ].join(' ');
        const result = await runProbe('yes', command, {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          PTAH_SSH_CANDIDATE_DIR: directory,
        });
        if (signal.aborted) throw new SshHostTrustError('stale');
        if (result.status !== 'exited' || result.code !== 255)
          throw new SshHostTrustError('ssh-unreachable');
        const key = await this.readCandidate(join(directory, 'candidate'));
        if (key) return key;
        if (
          !(await lacksKnownHostsCommand(
            route.alias,
            result.stderr,
            this.run,
            signal,
          ))
        )
          throw new SshHostTrustError('ssh-unreachable');
        if (signal.aborted) throw new SshHostTrustError('stale');
      }

      const result = await runProbe('accept-new');
      if (signal.aborted) throw new SshHostTrustError('stale');
      if (result.status === 'failed')
        throw new SshHostTrustError('ssh-unreachable');
      const key = await this.readCandidate(file, label + ' ');
      if (key) return key;
      throw new SshHostTrustError('ssh-unreachable');
    });
  }

  private async readCandidate(
    path: string,
    prefix = '',
  ): Promise<Key | undefined> {
    const record = await readPrivateFile(
      path,
      MAX_PUBLIC_KEY_LENGTH + 128,
    ).catch((error) => {
      if (missing(error)) return '';
      throw new SshHostTrustError('storage-failed');
    });
    if (!record.startsWith(prefix) || !record.endsWith('\n')) return;
    return parseKey(record.slice(prefix.length, -1));
  }

  private async ensureRoot(): Promise<void> {
    await fs.mkdir(this.controllerRoot, { recursive: true, mode: 0o700 });
    requirePrivate(await fs.lstat(this.controllerRoot), true);
  }

  private async withDirectory<T>(
    prefix: string,
    use: (directory: string) => Promise<T>,
  ): Promise<T> {
    let directory: string;
    try {
      await this.ensureRoot();
      directory = await fs.mkdtemp(join(this.controllerRoot, prefix));
    } catch {
      throw new SshHostTrustError('storage-failed');
    }
    try {
      return await use(directory);
    } finally {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {
        throw new SshHostTrustError('storage-failed');
      });
    }
  }

  private async writePrivate(file: string, data: string): Promise<void> {
    try {
      await fs.writeFile(file, data, { mode: 0o600, flag: 'wx', flush: true });
    } catch {
      throw new SshHostTrustError('storage-failed');
    }
  }

  private async readPins(): Promise<Map<string, Key>> {
    try {
      await this.ensureRoot();
      const data = await readPrivateFile(
        this.knownHostsFile,
        MAX_PIN_FILE_BYTES,
      );
      const pins = new Map<string, Key>();
      if (!data) return pins;
      const prefixes = new Set<string>();
      for (const line of data.trimEnd().split('\n')) {
        const separator = line.indexOf(' ');
        const ref = line.slice(0, separator);
        const prefix = pinPrefixPattern.exec(ref)?.[0];
        const key = parseKey(line.slice(separator + 1));
        if (
          !prefix ||
          !key ||
          ref !== prefix + key.hash ||
          prefixes.has(prefix)
        )
          throw new SshHostTrustError('storage-failed');
        prefixes.add(prefix);
        pins.set(ref, key);
      }
      return pins;
    } catch (error) {
      if (missing(error)) return new Map();
      throw new SshHostTrustError('storage-failed');
    }
  }

  private findPin(pins: Map<string, Key>, prefix: string): string | undefined {
    return [...pins.keys()].find((ref) => ref.startsWith(prefix));
  }

  private commit(
    operation: Operation,
    prefix: string,
    baseline: string | undefined,
    pinRef: string,
    key: Key,
  ): Promise<void> {
    const write = this.writes.then(async () => {
      const pins = await this.readPins();
      if (this.findPin(pins, prefix) !== baseline)
        throw new SshHostTrustError('host-key-changed');
      if (baseline) pins.delete(baseline);
      pins.set(pinRef, key);
      const data = [...pins]
        .map(([ref, item]) => ref + ' ' + item.publicKey + '\n')
        .join('');
      if (Buffer.byteLength(data) > MAX_PIN_FILE_BYTES)
        throw new SshHostTrustError('storage-failed');
      const temp = join(this.controllerRoot, 'publish-' + randomUUID());
      try {
        await this.writePrivate(temp, data);
        // Publish in the same turn as the generation check.
        this.requireActive(operation);
        renameSync(temp, this.knownHostsFile);
        this.operations.delete(operation.request.scope);
      } catch (error) {
        await fs.rm(temp, { force: true });
        throw error instanceof SshHostTrustError
          ? error
          : new SshHostTrustError('storage-failed');
      }
    });
    // degradation-audit: reported - The pin publisher receives the original write rejection. The queue can accept later writes.
    this.writes = write.catch(() => undefined);
    return write;
  }
}
