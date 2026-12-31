import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  MachineDraftSchema,
  MachineProfileSummarySchema,
  MachinesSecurityStatePayloadSchema,
  MachineSecurityProfileSchema,
  MESSAGE_TYPES,
  resolveMachineSecurityProfile,
  type ChatIPC,
  type ChatReply,
  type MachineDraft,
  type MachineDraftRef,
  type MachinePairingSelection,
  type MachineSecurityProfile,
  type MachineSecurityState,
  type MachineSummary,
  type MachinesHostKeyObserveParams,
  type MachinesReadinessResult,
  type MachinesSessionAttachResult,
  type MachinesStatePayload,
  type MachinesStoragePreflightResult,
  type MachinesTunnelCleanupParams,
} from '@ptah-extension/shared';
import { KernelSessionDriverLock } from '@ptah-extension/platform-core';
import {
  SUPPORTED_PROTOCOL_RANGE,
  WORKER_LIMITS,
  WorkerClient,
  type WebSocketLike,
  type WorkerMethod,
  type WorkerMethodParams,
  type WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import {
  MachineChat,
  unavailableChat,
  type MachineChatOptions,
} from './chat-ipc';
import type { MachineRegistry, MachineRegistryData } from './machine-registry';
import {
  MachineCredentialProtectionError,
  type MachineTokenStore,
} from './machine-token-store';
import {
  MachineConnection,
  type MachineConnectionOptions,
  type MachineConnectionRequirements,
  type VerifiedMachineTransport,
} from './machine-connection';
import {
  MachineEnrollment,
  type MachineEnrollmentOutcome,
} from './machine-enrollment';
import {
  MachineSecurityStore,
  type MachineSecurityRecord,
} from './machine-security-store';
import { listSshAliases, validateSshAlias } from './ssh-alias';
import {
  SshHostTrustError,
  type PinnedSshInvocation,
  type SshHostTrust,
} from './ssh-host-trust';
import { createSshStdioTransport } from './ssh-stdio-transport';
import {
  SshTunnelKeyProvisioner,
  type TunnelKeyCleanup,
  type TunnelKeyInstallResult,
} from './ssh-tunnel-key';
import {
  runSshWorkerCommand,
  SshWorkerCommandError,
} from './ssh-worker-commands';

export type { ChatDocument } from './chat-ipc';

const LEGACY_PROFILE = {
  preset: 'trusted-lan',
  overrides: {},
} satisfies MachineSecurityProfile;
const WORKER_PORT = 41873;
const CLEANUP_BUDGET_MS = 5_000;
/** Profile 1 calls that change a session. Chat replaces them at profile 2. */
const V1_DRIVE_METHODS: ReadonlySet<WorkerMethod> = new Set<WorkerMethod>([
  'session.start',
  'session.continue',
  'session.stop',
  'permission.respond',
]);
type Entry = MachineRegistryData['machines'][number];
type PairOptions = {
  selection?: MachinePairingSelection;
  acknowledgePlaintext?: boolean;
  draft?: MachineDraftRef;
  revision?: number;
};
type SecurityTarget = MachineDraftRef | { machineId: string; revision: number };
type PairResult = { machine: MachineSummary };
type ServiceFailure =
  | {
      reason:
        | 'stale'
        | 'busy'
        | 'invalid-selection'
        | 'cleanup-pending'
        | 'storage-blocked'
        | 'tunnel-required'
        | 'local-delete-failed';
    }
  | {
      reason: 'tunnel-cleanup-pending';
      cleanup: Extract<TunnelKeyCleanup, { status: 'pending' }>;
    };
type Runtime = {
  token?: string;
  exchanging?: boolean;
  installing?: boolean;
  entry: Entry;
  connection: MachineConnection;
  revision: number;
  signal: AbortController;
  stateUpdate: number;
  reason?: MachinesStatePayload['reason'];
  hostKeyChanged?: boolean;
};
type DraftState = {
  draft: MachineDraft;
  inventory?: { id: string; workspaceIds: ReadonlySet<string> };
  provisional?: boolean;
  machineRevision?: number;
  ownedOperation?: string;
  verifiedOperation?: string;
};
type GateAction =
  'worker' | 'operator' | 'enroll' | 'install' | 'cleanup' | 'remove';

export interface MachinesBroadcaster {
  broadcastMessage(
    type:
      typeof MESSAGE_TYPES.MACHINES_EVENT | typeof MESSAGE_TYPES.MACHINES_STATE,
    payload: unknown,
  ): Promise<unknown>;
}

export interface MachinesServiceOptions {
  registry: Pick<MachineRegistry, 'read' | 'write'>;
  tokens: MachineTokenStore;
  security: MachineSecurityStore;
  trust: Pick<
    SshHostTrust,
    'observe' | 'confirm' | 'useApproved' | 'pinned' | 'retire'
  >;
  tunnel: Pick<
    SshTunnelKeyProvisioner,
    'install' | 'confirmInstall' | 'cleanup' | 'identityFile'
  >;
  webviewManager: MachinesBroadcaster;
  ptahVersion: string;
  createConnection?: (options: MachineConnectionOptions) => MachineConnection;
  sshAliases?: () => Promise<string[]>;
  sshCommand?: typeof runSshWorkerCommand;
  verifyWorkerHost?: typeof verifyWorkerHost;
  logger?: { error(message: string): void };
  /** Remote chat. Dormant until its protocol range includes profile 2. */
  chat?: MachineChatOptions;
}

export class MachineServiceError extends Error {
  constructor(
    readonly code:
      | 'MACHINE_NOT_FOUND_OR_FORBIDDEN'
      | 'MACHINE_PAIRING_REJECTED'
      | 'MACHINE_RE_PAIR_REQUIRED'
      | 'MACHINE_UNREACHABLE',
    message: string,
    readonly enrollment?: MachineEnrollmentOutcome,
    readonly failure?: ServiceFailure,
  ) {
    super(message);
  }
}

function blocked(
  message: string,
  failure?: ServiceFailure,
): MachineServiceError {
  return new MachineServiceError(
    'MACHINE_UNREACHABLE',
    message,
    undefined,
    failure,
  );
}

function sameEndpoint(
  invocation: PinnedSshInvocation,
  endpoint: NonNullable<MachineSecurityRecord['pin']>['endpoint'],
) {
  const { alias, host, port, user } = invocation.route;
  return (
    alias === endpoint.alias &&
    host === endpoint.host &&
    port === endpoint.port &&
    user === endpoint.user &&
    invocation.hostKeyAlias === endpoint.pinRef
  );
}

function pinnedTransport(alias: string, verified?: VerifiedMachineTransport) {
  if (!verified) throw new SshHostTrustError('confirmation-required');
  const { invocation, identityFile } = verified;
  if (identityFile) {
    return createSshStdioTransport(
      { ...invocation, args: ['-l', 'ptah-tunnel', ...invocation.args] },
      identityFile,
      WORKER_PORT,
    );
  }
  // Reuse the stream lifecycle with the operator's alias identity and the managed pin.
  const start = ((
    command: string,
    args: readonly string[],
    options: Parameters<typeof spawn>[2],
  ) =>
    spawn(command, [...invocation.args, ...args], {
      ...options,
      windowsHide: true,
    })) as typeof spawn;
  return createSshStdioTransport(alias, WORKER_PORT, start);
}

/**
 * Reads the worker ID from one hello and closes. It never authenticates, so it
 * keeps the 1 MiB limit for messages of an unauthenticated peer.
 */
export async function verifyWorkerHost(
  transport: VerifiedMachineTransport,
  ptahVersion: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const stream = pinnedTransport(transport.invocation.route.alias, transport);
  // ws accepts a Duplex at runtime. Its declarations restrict the hook to net.Socket.
  const options = {
    createConnection: () => stream,
    handshakeTimeout: CLEANUP_BUDGET_MS,
    maxPayload: WORKER_LIMITS.maxPayloadBytes,
  } as unknown as WebSocket.ClientOptions;
  const ws = new WebSocket(`ws://127.0.0.1:${WORKER_PORT}/rpc`, options);
  const socket: WebSocketLike = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data) => ws.send(data),
    close: () => ws.terminate(),
  };
  ws.on('open', () => socket.onopen?.());
  ws.on('message', (data) => socket.onmessage?.({ data: data.toString() }));
  ws.on('close', (code) => socket.onclose?.({ code, reason: '' }));
  ws.on('error', (error) => socket.onerror?.(error));
  const client = new WorkerClient({ createSocket: () => socket });
  const close = () => {
    client.close();
    ws.terminate();
    stream.destroy();
  };
  const timer = setTimeout(close, CLEANUP_BUDGET_MS);
  signal.addEventListener('abort', close, { once: true });
  try {
    await client.connect();
    const hello = await client.call('hello', {
      protocol: SUPPORTED_PROTOCOL_RANGE,
      client: { name: 'Ptah Electron', version: ptahVersion },
    });
    signal.throwIfAborted();
    return hello.worker.machineId;
  } finally {
    signal.removeEventListener('abort', close);
    clearTimeout(timer);
    close();
  }
}

async function within<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), CLEANUP_BUDGET_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class MachinesService {
  private readonly machines = new Map<string, Runtime>();
  private readonly retiredRevisions = new Map<string, number>();
  private readonly drafts = new Map<string, DraftState>();
  private readonly pairing = new Set<string>();
  private readonly removing = new Set<string>();
  private readonly committing = new Map<string, () => boolean>();
  private readonly enrollment: MachineEnrollment;
  private readonly sshCommand: typeof runSshWorkerCommand;
  private readonly remoteChat?: MachineChat;
  private mutation: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private reconciled = false;

  constructor(private readonly options: MachinesServiceOptions) {
    this.sshCommand = options.sshCommand ?? runSshWorkerCommand;
    if (options.chat && MachineChat.enabled(options.chat))
      this.remoteChat = new MachineChat(options.chat);
    this.enrollment = new MachineEnrollment(
      options.tokens,
      {
        read: (id) => options.security.read(id),
        update: (id, change) =>
          this.serialize(() => options.security.update(id, change)),
        commitCredential: (id, slot) =>
          this.serialize(() => {
            this.active();
            if (!this.committing.get(id)?.())
              throw blocked('Machine pairing is stale', { reason: 'stale' });
            return options.security.commitCredential(id, slot);
          }),
      },
      this.sshCommand,
    );
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.mutation.then(operation, operation);
    // degradation-audit: reported - Callers get next, including its rejection. Only the queue tail recovers.
    this.mutation = next.catch(() => undefined);
    return next;
  }

  private active(): void {
    if (this.disposed) throw blocked('Service disposed');
  }

  private machine(machineId: string): Runtime {
    this.active();
    if (this.removing.has(machineId))
      throw blocked('Machine removal is in progress', { reason: 'busy' });
    const machine = this.machines.get(machineId);
    if (!machine)
      throw new MachineServiceError(
        'MACHINE_NOT_FOUND_OR_FORBIDDEN',
        'Machine not found',
      );
    return machine;
  }

  private async readToken(id: string, record?: MachineSecurityRecord) {
    const policy = resolveMachineSecurityProfile(
      record?.profile ?? LEGACY_PROFILE,
    ).effective.tokenStorage;
    const rePair = () =>
      new MachineServiceError(
        'MACHINE_RE_PAIR_REQUIRED',
        'Pair the machine again to restore its credential.',
      );
    if (record?.credential?.remoteRevocation === 'unknown') throw rePair();
    const token: unknown = await this.options.tokens
      .get(id, policy, record?.credential?.committedSlot)
      .catch((error: unknown) => {
        if (error instanceof MachineCredentialProtectionError) throw rePair();
        throw error;
      });
    if (token !== undefined && typeof token !== 'string')
      throw blocked('Machine credential has an invalid format');
    return token;
  }

  /**
   * All target operations use the effective profile and a freshly resolved managed pin.
   * Recovery may repair storage/tunnel prerequisites but must still use the original pin.
   */
  private async gate(
    entry: Entry,
    signal: AbortSignal,
    action: GateAction,
    profile?: MachineSecurityProfile,
    candidate?: PinnedSshInvocation,
    verifiedDraftOperation?: string,
  ) {
    const record = await this.options.security.read(entry.machineId);
    const effective = resolveMachineSecurityProfile(
      profile ?? record?.profile ?? LEGACY_PROFILE,
    ).effective;
    const repairing = action === 'cleanup' || action === 'remove';
    if (!repairing && this.machines.get(entry.machineId)?.installing)
      throw blocked('Machine tunnel setup is in progress', { reason: 'busy' });
    const staged =
      action === 'operator' &&
      record?.pendingCleanup?.operationId === verifiedDraftOperation
        ? record?.pendingCleanup
        : undefined;
    if (
      (record?.credential?.pending || (record?.pendingCleanup && !staged)) &&
      !repairing &&
      action !== 'install'
    )
      throw blocked('Machine cleanup is pending', {
        reason: 'cleanup-pending',
      });
    if (
      effective.tokenStorage === 'keyring-required' &&
      !repairing &&
      this.options.tokens.preflight(effective.tokenStorage).backend !==
        'protected'
    )
      throw blocked('Protected machine credential storage is unavailable', {
        reason: 'storage-blocked',
      });
    if (action === 'worker') {
      const token = this.machines.get(entry.machineId)?.token;
      if (!token || token !== (await this.readToken(entry.machineId, record)))
        throw blocked('No usable machine credential');
    }
    const pin = record?.pin;
    const machine = this.machines.get(entry.machineId);
    const invocation =
      candidate ??
      (pin &&
        (await this.options.trust
          .pinned(entry.alias, effective.hostKey, pin, signal)
          .catch((error: unknown) => {
            if (
              machine &&
              !signal.aborted &&
              error instanceof SshHostTrustError &&
              error.reason === 'host-key-changed'
            ) {
              machine.hostKeyChanged = true;
              this.background(
                this.broadcastState(machine),
                'Could not broadcast machine state.',
              );
            }
            throw error;
          })));
    if (!invocation) throw new SshHostTrustError('confirmation-required');
    const key = staged ?? record?.tunnelKey;
    const verifiedKey =
      key && sameEndpoint(invocation, key.endpoint) ? key : undefined;
    if (
      !verifiedKey &&
      effective.tunnelKey === 'required' &&
      !repairing &&
      action !== 'install'
    )
      throw blocked('A verified tunnel key is required', {
        reason: 'tunnel-required',
      });
    if (signal.aborted) throw new SshHostTrustError('stale');
    return {
      invocation,
      identityFile: verifiedKey
        ? this.options.tunnel.identityFile(
            entry.machineId,
            verifiedKey.operationId,
          )
        : '',
      effective,
      record,
    };
  }

  private trustRequest(
    entry: Entry,
    revision: number,
    profile: MachineSecurityProfile,
    scope = 'machine:' + entry.machineId,
  ) {
    return {
      scope,
      revision,
      alias: entry.alias,
      policy: resolveMachineSecurityProfile(profile).effective.hostKey,
    };
  }

  private requirements(machine: Runtime): MachineConnectionRequirements {
    const { signal: generation, revision } = machine;
    const entry = machine.entry;
    const current = (signal: AbortSignal) =>
      !this.disposed &&
      !signal.aborted &&
      !generation.signal.aborted &&
      machine.revision === revision;
    let migration:
      | {
          complete(verified: boolean): void;
          pin: ReturnType<SshHostTrust['useApproved']>;
        }
      | undefined;

    const migrate = async (
      signal: AbortSignal,
    ): Promise<VerifiedMachineTransport> => {
      const request = this.trustRequest(entry, revision, LEGACY_PROFILE);
      const live = AbortSignal.any([signal, generation.signal]);
      let complete: ((verified: boolean) => void) | undefined;
      const stop = () => {
        this.options.trust.retire(request.scope);
        complete?.(false);
      };
      live.throwIfAborted();
      live.addEventListener('abort', stop, { once: true });
      try {
        const observed = await this.options.trust.observe(request);
        live.throwIfAborted();
        await this.options.trust.confirm(request, observed.observationId, {
          kind: 'auto-pin',
        });
        live.throwIfAborted();
        return new Promise((resolve, reject) => {
          const pin = this.options.trust.useApproved<void>(
            request,
            observed.observationId,
            async (invocation) => {
              const transport = await this.gate(
                entry,
                live,
                'worker',
                undefined,
                invocation,
              );
              if (entry.workerMachineId) {
                const observedId = await (
                  this.options.verifyWorkerHost ?? verifyWorkerHost
                )(transport, this.options.ptahVersion, live);
                if (observedId !== entry.workerMachineId)
                  return { status: 'failed', reason: 'verification-failed' };
              }
              live.throwIfAborted();
              return new Promise((done) => {
                complete = (verified) =>
                  done(
                    verified
                      ? { status: 'verified', value: undefined }
                      : { status: 'failed', reason: 'ssh-unreachable' },
                  );
                migration = { pin, complete };
                resolve(transport);
              });
            },
          );
          void pin.then(
            () => live.removeEventListener('abort', stop),
            (error: unknown) => {
              live.removeEventListener('abort', stop);
              reject(error);
            },
          );
        });
      } catch (error) {
        live.removeEventListener('abort', stop);
        throw error;
      }
    };

    return {
      prepareTransport: async (signal) => {
        if (!current(signal)) throw new SshHostTrustError('stale');
        const record = await this.options.security.read(entry.machineId);
        if (
          !record &&
          (await this.readToken(entry.machineId)) &&
          current(signal)
        )
          return migrate(signal);
        return this.gate(
          entry,
          AbortSignal.any([signal, generation.signal]),
          machine.exchanging ? 'enroll' : 'worker',
        );
      },
      persistWorkerIdentity: (id, signal) =>
        this.serialize(async () => {
          if (
            !current(signal) ||
            (entry.workerMachineId && entry.workerMachineId !== id)
          )
            throw new SshHostTrustError('stale');
          if (migration) {
            migration.complete(true);
            const { pin } = await migration.pin;
            if (!current(signal)) throw new SshHostTrustError('stale');
            await this.options.security.update(entry.machineId, (record) => ({
              ...(record ?? { profile: LEGACY_PROFILE }),
              pin,
            }));
            migration = undefined;
          }
          if (!current(signal)) throw new SshHostTrustError('stale');
          await this.writeIdentity(machine, id);
        }),
    };
  }

  private async writeIdentity(machine: Runtime, workerMachineId?: string) {
    const data = await this.options.registry.read();
    const entry = data.machines.find(
      ({ machineId }) => machineId === machine.entry.machineId,
    );
    if (!entry) throw blocked('Machine was removed');
    const updated = { ...entry, workerMachineId };
    await this.options.registry.write({
      machines: data.machines.map((item) => (item === entry ? updated : item)),
    });
    machine.entry = updated;
  }

  private background(work: Promise<unknown>, message: string): void {
    void work.catch(() => this.options.logger?.error(message));
  }

  private publish(machine: Runtime): void {
    machine.signal.abort();
    this.options.trust.retire('machine:' + machine.entry.machineId);
    machine.signal = new AbortController();
    machine.revision++;
    this.remoteChat?.unbind(machine.entry.machineId);
    this.background(
      machine.connection.setRequirements(this.requirements(machine)),
      'Could not reconnect machine.',
    );
    this.background(
      this.broadcastState(machine),
      'Could not broadcast machine state.',
    );
  }

  /**
   * Open the chat connection after the machine connection verified the pin, the
   * token and the worker ID. Thus chat never runs the pin migration itself.
   */
  private bindChat(machine: Runtime): void {
    const { entry, token, signal: generation } = machine;
    if (
      !this.remoteChat ||
      !token ||
      this.disposed ||
      this.machines.get(entry.machineId) !== machine
    )
      return;
    this.background(
      this.remoteChat.bind({
        machineId: entry.machineId,
        alias: entry.alias,
        label: entry.displayName ?? entry.alias,
        token,
        workerMachineId: entry.workerMachineId,
        createTransport: pinnedTransport,
        ptahVersion: this.options.ptahVersion,
        logger: this.options.logger,
        requirements: {
          prepareTransport: (signal) =>
            this.gate(
              entry,
              AbortSignal.any([signal, generation.signal]),
              'worker',
            ),
        },
      }),
      'Could not connect remote chat.',
    );
  }

  private async create(entry: Entry): Promise<Runtime> {
    this.active();
    let token: string | undefined;
    let record: MachineSecurityRecord | undefined;
    let reason: Runtime['reason'];
    try {
      record = await this.options.security.read(entry.machineId);
      token = await this.readToken(entry.machineId, record);
    } catch (error) {
      if (
        error instanceof MachineServiceError &&
        error.code === 'MACHINE_RE_PAIR_REQUIRED'
      ) {
        reason = 're-pair-required';
      } else {
        this.options.logger?.error(
          'Could not load machine credential or security settings.',
        );
      }
    }
    this.active();
    // Assign the transport after constructing its requirements. The callbacks run on use.
    const state = {
      entry,
      token,
      reason,
      revision: this.retiredRevisions.get(entry.machineId) ?? 0,
      signal: new AbortController(),
      stateUpdate: 0,
    };
    const machine: Runtime = {
      ...state,
      get connection() {
        return connection;
      },
    };
    const connection = (
      this.options.createConnection ?? ((opts) => new MachineConnection(opts))
    )({
      machineId: entry.machineId,
      alias: entry.alias,
      token,
      workerMachineId: record ? entry.workerMachineId : undefined,
      requirements: this.requirements(machine),
      createTransport: pinnedTransport,
      ptahVersion: this.options.ptahVersion,
      // Keep credentials on rejection so Fix and rollback can still recover them.
      onEvent: (event) => {
        if (!this.disposed && this.machines.get(entry.machineId) === machine)
          this.background(
            this.options.webviewManager.broadcastMessage(
              MESSAGE_TYPES.MACHINES_EVENT,
              event,
            ),
            'Could not broadcast machine event.',
          );
      },
      onState: (state) => {
        machine.reason = state.reason;
        if (state.state === 'connected') this.bindChat(machine);
        this.background(
          this.broadcastState(machine, state),
          'Could not broadcast machine state.',
        );
      },
    });
    this.machines.set(entry.machineId, machine);
    this.retiredRevisions.delete(entry.machineId);
    if (token)
      this.background(connection.connect(), 'Could not connect machine.');
    return machine;
  }

  private summary(machine: Runtime): MachineSummary {
    const { connection, entry } = machine;
    return {
      machineId: entry.machineId,
      alias: entry.alias,
      displayName: entry.displayName ?? entry.alias,
      state: connection.state,
      nextRetryAt: connection.nextRetryAt,
      versions: connection.versions,
      lastSeenAt: connection.lastSeenAt,
    };
  }

  private storageState(
    profile: MachineSecurityProfile,
    machineId?: string,
    record?: MachineSecurityRecord,
  ): MachinesStoragePreflightResult {
    const { tokenStorage } = resolveMachineSecurityProfile(profile).effective;
    const { backend, status } = this.options.tokens.preflight(tokenStorage);
    const protection = machineId
      ? this.options.tokens.inspect(
          machineId,
          record?.credential?.committedSlot,
        ).protection
      : 'missing';
    return {
      keyring:
        status === 'protected'
          ? 'available'
          : backend === 'unknown'
            ? 'unknown'
            : 'unavailable',
      credentialStorage:
        protection === 'protected'
          ? 'keyring'
          : protection === 'missing'
            ? 'none'
            : protection,
      decision:
        status === 'protected'
          ? 'allowed'
          : status === 'blocked'
            ? 'blocked'
            : 'acknowledgement-required',
    };
  }

  private async securityState(machine: Runtime): Promise<MachineSecurityState> {
    const { entry, revision } = machine;
    const record = await this.options.security.read(entry.machineId);
    const { keyring, credentialStorage } = this.storageState(
      record?.profile ?? LEGACY_PROFILE,
      entry.machineId,
      record,
    );
    const hasCredential = Boolean(
      machine.token ||
      (record?.credential?.committedSlot && credentialStorage !== 'none') ||
      credentialStorage === 'keyring' ||
      credentialStorage === 'plaintext',
    );
    const rePair =
      record?.credential?.remoteRevocation === 'unknown' ||
      machine.reason === 're-pair-required' ||
      machine.reason === 'worker-identity-changed';
    const cleanupPending = Boolean(
      record?.pendingCleanup || record?.credential?.pending,
    );
    return {
      revision,
      profile: record?.profile,
      profileState: record?.profile ? 'configured' : 'legacy',
      pairing: rePair
        ? 're-pair-required'
        : hasCredential && entry.workerMachineId
          ? 'paired'
          : 'unpaired',
      trust: machine.hostKeyChanged
        ? 'changed'
        : record?.pin
          ? 'verified'
          : 'unverified',
      fingerprint: record?.pin?.fingerprint,
      cleanupOperationId: record?.pendingCleanup?.operationId,
      tunnel: cleanupPending
        ? 'cleanup-pending'
        : record?.tunnelKey
          ? 'verified'
          : resolveMachineSecurityProfile(record?.profile ?? LEGACY_PROFILE)
                .effective.tunnelKey === 'optional'
            ? 'normal'
            : 'not-hardened',
      keyring,
      credentialStorage,
      remoteRevocation: record?.credential?.remoteRevocation,
    };
  }

  private async profileSummary(machine: Runtime) {
    const security = await this.securityState(machine);
    if (machine.signal.signal.aborted || machine.revision !== security.revision)
      throw blocked('Machine security settings are stale', { reason: 'stale' });
    return MachineProfileSummarySchema.parse({
      ...this.summary(machine),
      security,
    });
  }

  private async broadcastState(
    machine: Runtime,
    state?: MachinesStatePayload,
  ): Promise<void> {
    if (this.disposed || this.machines.get(machine.entry.machineId) !== machine)
      return;
    const update = ++machine.stateUpdate;
    const security = await this.securityState(machine);
    if (
      this.disposed ||
      this.machines.get(machine.entry.machineId) !== machine ||
      update !== machine.stateUpdate ||
      security.revision !== machine.revision
    )
      return;
    const {
      state: current,
      nextRetryAt,
      versions,
      lastSeenAt,
    } = state ?? this.summary(machine);
    const payload = MachinesSecurityStatePayloadSchema.parse({
      machineId: machine.entry.machineId,
      state: current,
      nextRetryAt,
      versions,
      lastSeenAt,
      reason: machine.reason,
      security,
    });
    await this.options.webviewManager.broadcastMessage(
      MESSAGE_TYPES.MACHINES_STATE,
      payload,
    );
  }

  async list(): Promise<{ machines: MachineSummary[] }> {
    // A reloaded renderer lists the machines first. Tell it about chat again.
    const document = this.remoteChat?.openDocument();
    if (document) this.remoteChat?.announceTo(document);
    return this.serialize(async () => {
      this.active();
      const { machines } = await this.options.registry.read();
      if (!this.reconciled) {
        try {
          // Reconcile once per boot and leave live enrollment to its owner.
          const pending = await this.options.security.reconcile(
            new Set(machines.map((item) => item.machineId)),
          );
          this.reconciled = true;
          for (const [id, record] of pending) {
            const slot = record.credential?.pending?.slot;
            if (!slot || this.pairing.has(id)) continue;
            try {
              await this.options.tokens.deletePending(id, slot);
              await this.options.security.recoverCredential(id, slot);
            } catch {
              this.options.logger?.error(
                'Could not recover a staged machine credential.',
              );
            }
          }
        } catch {
          this.options.logger?.error(
            'Could not reconcile machine security data.',
          );
        }
      }
      const summaries: MachineSummary[] = [];
      for (const entry of machines) {
        const machine =
          this.machines.get(entry.machineId) ?? (await this.create(entry));
        summaries.push(
          await this.profileSummary(machine).catch(() => this.summary(machine)),
        );
      }
      return { machines: summaries };
    });
  }

  async sshAliases(): Promise<{ aliases: string[] }> {
    return { aliases: await (this.options.sshAliases ?? listSshAliases)() };
  }

  private async register(
    alias: string,
    profile: MachineSecurityProfile,
  ): Promise<Runtime> {
    this.active();
    const data = await this.options.registry.read();
    if (data.machines.some((entry) => entry.alias === alias))
      throw new MachineServiceError(
        'MACHINE_PAIRING_REJECTED',
        'Machine already added',
      );
    const entry = { machineId: randomUUID(), alias };
    await this.options.security.update(entry.machineId, () => ({ profile }));
    await this.options.registry.write({ machines: [...data.machines, entry] });
    return this.create(entry);
  }

  async add(
    alias: string,
    input: MachineSecurityProfile | MachineDraftRef = LEGACY_PROFILE,
  ): Promise<PairResult> {
    validateSshAlias(alias);
    if ('draftId' in input) {
      const state = this.draft(input);
      if (state.draft.alias !== alias)
        throw blocked('Machine draft does not match the alias');
      const result = await this.draftSave(input);
      if (result.status !== 'saved' || !result.draft.machineId)
        throw blocked('Machine cleanup is pending', {
          reason: 'cleanup-pending',
        });
      return {
        machine: await this.profileSummary(
          this.machine(result.draft.machineId),
        ),
      };
    }
    const parsed = MachineSecurityProfileSchema.parse(input);
    return this.serialize(async () => ({
      machine: await this.profileSummary(await this.register(alias, parsed)),
    }));
  }

  private draft(ref: MachineDraftRef, checkMachine = true): DraftState {
    this.active();
    const state = this.drafts.get(ref.draftId);
    if (state?.draft.revision !== ref.revision)
      throw blocked('Machine draft is stale', { reason: 'stale' });
    const id = state.draft.machineId;
    if (
      checkMachine &&
      id &&
      state.machineRevision !== this.machine(id).revision
    )
      throw blocked('Machine security settings are stale', { reason: 'stale' });
    return state;
  }

  async draftCreate(
    input: Pick<MachineDraft, 'alias' | 'profile' | 'machineId'>,
  ): Promise<MachineDraft> {
    return this.serialize(async () => {
      this.active();
      const draft = MachineDraftSchema.parse({
        ...input,
        draftId: randomUUID(),
        revision: 0,
      });
      if (
        draft.machineId &&
        this.machine(draft.machineId).entry.alias !== draft.alias
      )
        throw blocked('A registered SSH alias cannot be edited');
      this.drafts.set(draft.draftId, {
        draft,
        machineRevision: draft.machineId
          ? this.machine(draft.machineId).revision
          : undefined,
      });
      return { ...draft };
    });
  }

  async draftUpdate(
    ref: MachineDraftRef,
    alias: string,
    profile: MachineSecurityProfile,
  ): Promise<MachineDraft> {
    return this.serialize(async () => {
      const state = this.draft(ref);
      const draft = MachineDraftSchema.parse({
        ...state.draft,
        alias,
        profile,
        revision: ref.revision + 1,
      });
      this.options.trust.retire('draft:' + ref.draftId);
      const changingAlias = alias !== state.draft.alias;
      if (changingAlias) delete draft.machineId;
      this.invalidateDraftEnrollment(state);
      const machineRevision = draft.machineId
        ? this.machine(draft.machineId).revision
        : undefined;
      this.drafts.set(
        ref.draftId,
        changingAlias
          ? { draft }
          : {
              ...state,
              draft,
              inventory: undefined,
              machineRevision,
            },
      );
      if (changingAlias) await this.cancelDraft(state);
      return { ...draft };
    });
  }

  async draftCancel(ref: MachineDraftRef): Promise<TunnelKeyCleanup> {
    return this.serialize(async () => {
      const state = this.draft(ref, false);
      this.drafts.delete(ref.draftId);
      this.options.trust.retire('draft:' + ref.draftId);
      this.invalidateDraftEnrollment(state);
      return this.cancelDraft(state);
    });
  }

  private invalidateDraftEnrollment(state: DraftState): void {
    const id = state.draft.machineId;
    const machine = id && this.machines.get(id);
    if (machine && this.pairing.has(machine.entry.machineId))
      this.publish(machine);
  }

  private async cancelDraft(state: DraftState): Promise<TunnelKeyCleanup> {
    const { machineId } = state.draft;
    if (!machineId) return { status: 'not-needed' };
    const cleanup = state.ownedOperation
      ? await this.cleanup(machineId, state.ownedOperation)
      : { status: 'not-needed' as const };
    const record = await this.options.security.read(machineId);
    if (cleanup.status === 'not-needed' && record?.pendingCleanup) {
      return {
        status: 'pending',
        operationId: record.pendingCleanup.operationId,
        reason: 'cleanup-required',
      };
    }
    if (
      state.provisional &&
      cleanup.status !== 'pending' &&
      !record?.pendingCleanup &&
      !record?.credential &&
      !record?.tunnelKey &&
      !this.pairing.has(machineId)
    ) {
      const data = await this.options.registry.read();
      await this.options.registry.write({
        machines: data.machines.filter(
          (entry) => entry.machineId !== machineId,
        ),
      });
      await this.options.security.update(machineId, () => undefined);
      const machine = this.machines.get(machineId);
      machine?.signal.abort();
      machine?.connection.dispose();
      this.machines.delete(machineId);
    }
    return cleanup;
  }

  private async draftMachine(state: DraftState): Promise<Runtime> {
    const { machineId, alias, profile } = state.draft;
    if (machineId) return this.machine(machineId);
    const machine = await this.register(alias, profile);
    state.provisional = true;
    state.machineRevision = machine.revision;
    state.draft = { ...state.draft, machineId: machine.entry.machineId };
    return machine;
  }

  async draftSave(ref: MachineDraftRef) {
    return this.serialize(async () => {
      const state = this.draft(ref);
      const machine = await this.draftMachine(state);
      const id = machine.entry.machineId;
      let saved = false;
      await this.options.security.update(id, (record) => {
        if (
          record?.credential?.pending ||
          (record?.pendingCleanup &&
            record.pendingCleanup.operationId !== state.verifiedOperation)
        )
          return record;
        const next = { ...record, profile: state.draft.profile };
        if (record?.pendingCleanup) {
          next.tunnelKey = record.pendingCleanup;
          delete next.pendingCleanup;
        }
        saved = true;
        return next;
      });
      if (!saved) return { status: 'cleanup-pending' } as const;
      this.publish(machine);
      this.options.trust.retire('draft:' + ref.draftId);
      state.draft = { ...state.draft, revision: ref.revision + 1 };
      state.ownedOperation = undefined;
      state.verifiedOperation = undefined;
      state.provisional = false;
      state.machineRevision = machine.revision;
      return { status: 'saved', draft: { ...state.draft } } as const;
    });
  }

  async saveProfile(
    machineId: string,
    revision: number,
    profile: MachineSecurityProfile,
    observationId?: string,
    expectedFingerprint?: string,
  ) {
    const parsed = MachineSecurityProfileSchema.parse(profile);
    return this.serialize(async () => {
      const machine = this.machine(machineId);
      if (machine.revision !== revision)
        throw blocked('Machine security settings are stale', {
          reason: 'stale',
        });
      const saved = await this.options.security.read(machineId);
      if (saved?.pendingCleanup || saved?.credential?.pending)
        throw blocked('Machine cleanup is pending', {
          reason: 'cleanup-pending',
        });
      const request = this.trustRequest(machine.entry, revision, parsed);
      const savedPolicy = resolveMachineSecurityProfile(
        saved?.profile ?? LEGACY_PROFILE,
      ).effective.hostKey;
      if (!observationId && request.policy !== savedPolicy)
        throw new SshHostTrustError('confirmation-required');
      const pin = observationId
        ? await this.confirmHostKey(
            machine,
            request,
            observationId,
            expectedFingerprint,
          )
        : saved?.pin;
      await this.options.security.update(machineId, (record) => ({
        ...record,
        profile: parsed,
        pin,
      }));
      if (observationId) machine.hostKeyChanged = false;
      this.publish(machine);
      return { machine: await this.profileSummary(machine) };
    });
  }

  private async trustTarget(
    target: SecurityTarget,
    proposedProfile?: MachineSecurityProfile,
  ) {
    if ('draftId' in target) {
      const state = this.draft(target);
      const { alias, profile, machineId } = state.draft;
      return {
        request: this.trustRequest(
          { alias, machineId: machineId ?? target.draftId },
          target.revision,
          profile,
          'draft:' + target.draftId,
        ),
        state,
      };
    }
    const machine = this.machine(target.machineId);
    if (machine.revision !== target.revision)
      throw blocked('Machine security settings are stale', { reason: 'stale' });
    const profile =
      proposedProfile ??
      (await this.options.security.read(target.machineId))?.profile ??
      LEGACY_PROFILE;
    return {
      request: this.trustRequest(machine.entry, target.revision, profile),
      machine,
    };
  }

  async hostKeyObserve(target: MachinesHostKeyObserveParams) {
    const proposedProfile =
      'proposedProfile' in target ? target.proposedProfile : undefined;
    const { request } = await this.trustTarget(target, proposedProfile);
    const observation = await this.options.trust.observe(request);
    await this.trustTarget(target, proposedProfile);
    return { status: 'observed' as const, ...observation };
  }

  async hostKeyConfirm(
    target: SecurityTarget,
    observationId: string,
    expectedFingerprint?: string,
  ) {
    return this.serialize(async () => {
      const { request, machine, state } = await this.trustTarget(target);
      const owner = machine ?? (state && (await this.draftMachine(state)));
      if (!owner) throw blocked('Machine does not exist');
      const pin = await this.confirmHostKey(
        owner,
        request,
        observationId,
        expectedFingerprint,
      );
      await this.options.security.update(owner.entry.machineId, (latest) => ({
        ...(latest ?? { profile: LEGACY_PROFILE }),
        pin,
      }));
      owner.hostKeyChanged = false;
      this.publish(owner);
      if (state) state.machineRevision = owner.revision;
      return { status: 'verified' as const, fingerprint: pin.fingerprint };
    });
  }

  private async confirmHostKey(
    owner: Runtime,
    request: ReturnType<MachinesService['trustRequest']>,
    observationId: string,
    expectedFingerprint?: string,
  ) {
    const id = owner.entry.machineId;
    const record = await this.options.security.read(id);
    const approval = expectedFingerprint
      ? { kind: 'paste' as const, expectedFingerprint, replace: true }
      : request.policy === 'auto-pin' && !record?.pin
        ? { kind: 'auto-pin' as const }
        : { kind: 'confirm' as const, replace: true };
    await this.options.trust.confirm(request, observationId, approval);
    const { pin } = await this.options.trust.useApproved(
      request,
      observationId,
      async (invocation, signal) => {
        const ownedKey = record?.pendingCleanup ?? record?.tunnelKey;
        if (ownedKey && !sameEndpoint(invocation, ownedKey.endpoint))
          return { status: 'failed', reason: 'host-key-changed' };
        try {
          const key = record?.tunnelKey;
          const identityFile =
            key && sameEndpoint(invocation, key.endpoint)
              ? this.options.tunnel.identityFile(id, key.operationId)
              : '';
          await (this.options.verifyWorkerHost ?? verifyWorkerHost)(
            { invocation, identityFile },
            this.options.ptahVersion,
            signal,
          );
          return signal.aborted
            ? { status: 'failed', reason: 'ssh-unreachable' }
            : { status: 'verified', value: undefined };
        } catch {
          return { status: 'failed', reason: 'verification-failed' };
        }
      },
    );
    this.active();
    return pin;
  }

  async securitySettings(machineId: string) {
    const machine = this.machine(machineId);
    const { revision, signal } = machine;
    const record = await this.options.security.read(machineId);
    signal.signal.throwIfAborted();
    return {
      revision,
      profile: record?.profile,
      fingerprint: record?.pin?.fingerprint,
      effective: resolveMachineSecurityProfile(
        record?.profile ?? LEGACY_PROFILE,
      ).effective,
      pendingCleanup: Boolean(
        record?.pendingCleanup || record?.credential?.pending,
      ),
    };
  }

  async credentialPreflight(profile: MachineSecurityProfile) {
    return this.options.tokens.preflight(
      resolveMachineSecurityProfile(profile).effective.tokenStorage,
    );
  }

  async storagePreflight(
    target: SecurityTarget,
  ): Promise<MachinesStoragePreflightResult> {
    return this.serialize(async () => {
      if ('draftId' in target) {
        const { draft } = this.draft(target);
        const record =
          draft.machineId &&
          (await this.options.security.read(draft.machineId));
        return this.storageState(
          draft.profile,
          draft.machineId,
          record || undefined,
        );
      }
      const machine = this.machine(target.machineId);
      if (target.revision !== machine.revision)
        throw blocked('Machine security settings are stale', {
          reason: 'stale',
        });
      const record = await this.options.security.read(target.machineId);
      return this.storageState(
        record?.profile ?? LEGACY_PROFILE,
        target.machineId,
        record,
      );
    });
  }

  async sshStatus(machineId: string) {
    const machine = this.machine(machineId);
    const { signal } = machine.signal;
    const { invocation } = await this.gate(machine.entry, signal, 'operator');
    const result = await this.sshCommand(invocation, 'status');
    signal.throwIfAborted();
    return result;
  }

  async inventory(ref: MachineDraftRef) {
    const state = this.draft(ref);
    if (!state.draft.machineId)
      return { ...ref, status: 'unavailable' } as const;
    const machine = this.machine(state.draft.machineId);
    const { signal } = machine.signal;
    try {
      const { invocation } = await this.gate(
        machine.entry,
        signal,
        'operator',
        state.draft.profile,
        undefined,
        state.verifiedOperation,
      );
      const workspaces = await this.sshCommand(invocation, 'workspace-list');
      if (signal.aborted || this.drafts.get(ref.draftId) !== state)
        return { ...ref, status: 'stale' } as const;
      const inventoryId = randomUUID();
      state.inventory = {
        id: inventoryId,
        workspaceIds: new Set(workspaces.map(({ workspaceId }) => workspaceId)),
      };
      return { ...ref, status: 'available', inventoryId, workspaces } as const;
    } catch (error) {
      if (signal.aborted) return { ...ref, status: 'stale' } as const;
      if (
        error instanceof SshWorkerCommandError &&
        error.code !== 'operator-unavailable'
      )
        throw error;
      return { ...ref, status: 'unavailable' } as const;
    }
  }

  async tunnelInstall(
    ref: MachineDraftRef,
    operationId?: string,
  ): Promise<TunnelKeyInstallResult> {
    return this.serialize(async () => {
      const state = this.draft(ref);
      const machine = await this.draftMachine(state);
      const { invocation, record } = await this.gate(
        machine.entry,
        machine.signal.signal,
        'install',
        state.draft.profile,
      );
      if (
        record?.tunnelKey &&
        sameEndpoint(invocation, record.tunnelKey.endpoint) &&
        !record.pendingCleanup
      )
        throw blocked('Machine already has a verified tunnel key');
      if (operationId && operationId !== state.ownedOperation)
        throw blocked('Tunnel key operation does not belong to this draft', {
          reason: 'stale',
        });
      const options = {
        machineId: machine.entry.machineId,
        profile: state.draft.profile,
        invocation,
        workerPort: WORKER_PORT,
        ptahVersion: this.options.ptahVersion,
      };
      machine.installing = true;
      this.publish(machine);
      try {
        const result = operationId
          ? await this.options.tunnel.confirmInstall({
              ...options,
              operationId,
            })
          : await this.options.tunnel.install(options);
        state.inventory = undefined;
        state.verifiedOperation =
          result.status === 'verified' ? result.intent.operationId : undefined;
        state.ownedOperation =
          result.status === 'verified'
            ? result.intent.operationId
            : result.cleanup.status === 'pending'
              ? result.cleanup.operationId
              : undefined;
        return result;
      } finally {
        machine.installing = false;
        if (!this.disposed) {
          this.publish(machine);
          state.machineRevision = machine.revision;
        }
      }
    });
  }

  private async cleanup(
    machineId: string,
    operationId: string,
  ): Promise<TunnelKeyCleanup> {
    const record = await this.options.security.read(machineId);
    const intent = record?.pendingCleanup ?? record?.tunnelKey;
    if (!record || !intent) return { status: 'not-needed' };
    if (intent.operationId !== operationId)
      return {
        status: 'pending',
        operationId: intent.operationId,
        reason: 'stale',
      };
    const endpoint = intent.endpoint;
    const machine = this.machines.get(machineId);
    try {
      const { invocation } = await this.gate(
        { machineId, alias: endpoint.alias },
        AbortSignal.timeout(CLEANUP_BUDGET_MS),
        'cleanup',
      );
      if (!sameEndpoint(invocation, endpoint))
        throw new SshHostTrustError('host-key-changed');
      return await this.options.tunnel.cleanup({
        machineId,
        operationId,
        invocation,
      });
    } catch {
      return { status: 'pending', operationId, reason: 'trust-required' };
    } finally {
      if (machine && !this.disposed) this.publish(machine);
    }
  }

  async tunnelCleanup(
    target: MachinesTunnelCleanupParams['target'],
    operationId: string,
  ): Promise<TunnelKeyCleanup> {
    return this.serialize(async () => {
      this.active();
      if ('orphaned' in target) {
        const { machineId } = target;
        const { machines } = await this.options.registry.read();
        const record = await this.options.security.read(machineId);
        if (
          machines.some((entry) => entry.machineId === machineId) ||
          record?.pendingCleanup?.operationId !== operationId
        )
          throw blocked('Tunnel cleanup does not match a retained operation', {
            reason: 'stale',
          });
        return this.cleanup(machineId, operationId);
      }
      const draft = 'draftId' in target ? this.draft(target) : undefined;
      const machineId =
        'machineId' in target ? target.machineId : draft?.draft.machineId;
      const machine = machineId && this.machines.get(machineId);
      if (
        !machine ||
        !machineId ||
        ('machineId' in target && machine.revision !== target.revision) ||
        (draft && draft.ownedOperation !== operationId) ||
        (!draft &&
          [...this.drafts.values()].some(
            (state) =>
              state.draft.machineId === machineId &&
              state.ownedOperation === operationId,
          ))
      )
        throw blocked('Tunnel cleanup does not match its current owner', {
          reason: 'stale',
        });
      if (this.pairing.has(machineId))
        throw blocked('Pairing is in progress', { reason: 'busy' });
      const record = await this.options.security.read(machineId);
      const intent = record?.pendingCleanup ?? record?.tunnelKey;
      if (intent?.operationId !== operationId)
        throw blocked('Tunnel cleanup does not match its current operation', {
          reason: 'stale',
        });
      const result = await this.cleanup(machineId, operationId);
      if (draft) {
        draft.machineRevision = machine.revision;
        if (result.status !== 'pending') {
          draft.ownedOperation = undefined;
          draft.verifiedOperation = undefined;
        }
      }
      return result;
    });
  }

  async pair(machineId: string, code: string, options: PairOptions = {}) {
    return this.pairWith(machineId, { kind: 'manual', code }, options);
  }

  async pairViaSsh(machineId: string, options: PairOptions = {}) {
    return this.pairWith(machineId, { kind: 'ssh' }, options);
  }

  private async pairWith(
    machineId: string,
    method: { kind: 'manual'; code: string } | { kind: 'ssh' },
    {
      selection,
      acknowledgePlaintext,
      draft,
      revision: expectedRevision,
    }: PairOptions,
  ) {
    if (this.pairing.has(machineId))
      throw new MachineServiceError(
        'MACHINE_PAIRING_REJECTED',
        'Pairing already in progress',
        undefined,
        { reason: 'busy' },
      );
    if (!selection)
      throw new MachineServiceError(
        'MACHINE_PAIRING_REJECTED',
        'Select at least one workspace',
        undefined,
        { reason: 'invalid-selection' },
      );
    this.pairing.add(machineId);
    try {
      const machine = this.machine(machineId);
      const { connection, signal: generation, revision } = machine;
      if (expectedRevision !== undefined && revision !== expectedRevision)
        throw blocked('Machine security settings are stale', {
          reason: 'stale',
        });
      const state = draft && this.draft(draft);
      const inventory = state?.inventory;
      if (
        (state && state.draft.machineId !== machineId) ||
        (selection.mode === 'all' &&
          (inventory?.id !== selection.inventoryId ||
            inventory.workspaceIds.size !== selection.workspaceIds.length ||
            !selection.workspaceIds.every((id) =>
              inventory.workspaceIds.has(id),
            )))
      )
        throw new MachineServiceError(
          'MACHINE_PAIRING_REJECTED',
          'Machine pairing selection is stale',
          undefined,
          { reason: 'invalid-selection' },
        );
      if (
        connection.state === 'connected' ||
        connection.state === 'reconnecting'
      )
        throw new MachineServiceError(
          'MACHINE_PAIRING_REJECTED',
          'Disconnect before pairing again',
        );
      const isCurrent = () =>
        !this.disposed &&
        !generation.signal.aborted &&
        machine.revision === revision &&
        (!draft || this.drafts.get(draft.draftId) === state) &&
        (selection.mode !== 'all' || state?.inventory === inventory);
      const { invocation, effective } = await this.gate(
        machine.entry,
        generation.signal,
        'enroll',
      );
      this.committing.set(machineId, isCurrent);
      const outcome = await this.enrollment.enroll({
        machineId,
        expectedWorkerMachineId: machine.entry.workerMachineId,
        selection,
        effective,
        acknowledgePlaintext,
        method,
        operator: invocation,
        isCurrent,
        exchange: async (code, finalize) => {
          machine.exchanging = true;
          try {
            return await connection.exchange(code, finalize);
          } finally {
            machine.exchanging = false;
          }
        },
        writeWorkerIdentity: (id) =>
          this.serialize(async () => {
            if (!isCurrent())
              throw blocked('Machine pairing is stale', { reason: 'stale' });
            const previous = machine.entry.workerMachineId;
            await this.writeIdentity(machine, id);
            return () =>
              this.serialize(() => this.writeIdentity(machine, previous));
          }),
      });
      if (outcome.status !== 'paired')
        throw new MachineServiceError(
          'MACHINE_PAIRING_REJECTED',
          outcome.status === 'operator-unavailable'
            ? 'Use manual pairing'
            : 'Machine pairing did not complete',
          outcome,
        );
      return await this.serialize(async () => {
        this.active();
        connection.setWorkerMachineId(outcome.workerMachineId);
        try {
          machine.token = await this.readToken(
            machineId,
            await this.options.security.read(machineId),
          );
        } catch {
          machine.token = undefined;
        }
        if (machine.token) connection.setToken(machine.token);
        else connection.clearToken();
        this.publish(machine);
        return { machine: await this.profileSummary(machine) };
      });
    } finally {
      this.committing.delete(machineId);
      this.pairing.delete(machineId);
    }
  }

  async remove(
    machineId: string,
    mode: 'standard' | 'local-only' = 'standard',
    revision?: number,
  ) {
    this.active();
    if (this.pairing.has(machineId))
      throw blocked('Pairing is in progress', { reason: 'busy' });
    if (this.removing.has(machineId))
      throw blocked('Machine removal is in progress', { reason: 'busy' });
    this.removing.add(machineId);
    try {
      return await this.serialize(async () => {
        this.active();
        const data = await this.options.registry.read();
        const entry = data.machines.find(
          (item) => item.machineId === machineId,
        );
        if (!entry)
          throw new MachineServiceError(
            'MACHINE_NOT_FOUND_OR_FORBIDDEN',
            'Machine not found',
          );
        const machine = this.machines.get(machineId);
        if (revision !== undefined && machine?.revision !== revision)
          throw blocked('Machine security settings are stale', {
            reason: 'stale',
          });
        const record = await this.options.security.read(machineId);
        const intent = record?.pendingCleanup ?? record?.tunnelKey;
        const canRevoke =
          mode === 'standard' &&
          machine?.connection.state === 'connected' &&
          !record?.pendingCleanup &&
          (await this.gate(entry, machine.signal.signal, 'worker').then(
            () => true,
            () => false,
          ));
        let revokeAttempted = false;
        let revokedOnWorker = false;
        if (intent)
          await this.options.security.update(
            machineId,
            (latest) => latest && { ...latest, pendingCleanup: intent },
          );
        try {
          if (mode === 'standard') {
            if (intent || machine?.connection.state === 'connected') {
              const { invocation } = await this.gate(
                entry,
                AbortSignal.timeout(CLEANUP_BUDGET_MS),
                'remove',
              );
              if (intent) {
                const cleanup = await within<TunnelKeyCleanup>(
                  this.options.tunnel.cleanup({
                    machineId,
                    operationId: intent.operationId,
                    invocation,
                  }),
                  {
                    status: 'pending',
                    operationId: intent.operationId,
                    reason: 'ssh-unreachable',
                  },
                );
                if (cleanup.status === 'pending')
                  throw blocked('Tunnel key cleanup is pending', {
                    reason: 'tunnel-cleanup-pending',
                    cleanup,
                  });
              }
              if (canRevoke && machine?.connection.state === 'connected') {
                revokeAttempted = true;
                revokedOnWorker = await within(
                  machine.connection.call('token.revokeSelf', {}).then(
                    () => true,
                    () => false,
                  ),
                  false,
                );
              }
            }
          }
        } catch (error) {
          if (machine && intent) this.publish(machine);
          throw error;
        }
        const slot = record?.credential?.committedSlot;
        let credentialExisted: boolean;
        let keepRuntime = false;
        try {
          try {
            const [credential, legacy] = await Promise.all([
              this.options.tokens.get(machineId, 'keyring-preferred', slot),
              slot ? this.options.tokens.get(machineId) : undefined,
            ]);
            credentialExisted = Boolean(credential || legacy);
            if (slot) await this.options.tokens.deletePending(machineId, slot);
            await this.options.tokens.delete(machineId);
            if (record?.credential?.pending)
              await this.options.tokens.deletePending(
                machineId,
                record.credential.pending.slot,
              );
          } catch {
            throw blocked(
              'Could not delete the machine credential. Retry removal.',
              { reason: 'local-delete-failed' },
            );
          }
          try {
            await this.options.registry.write({
              machines: data.machines.filter((item) => item !== entry),
            });
          } catch {
            keepRuntime = true;
            if (machine) {
              machine.token = undefined;
              machine.connection.clearToken();
              this.publish(machine);
            }
            throw blocked(
              'Could not update the machine registry. Retry removal.',
              { reason: 'local-delete-failed' },
            );
          }
        } finally {
          if (!keepRuntime) {
            if (machine) {
              this.retiredRevisions.set(machineId, machine.revision + 1);
              machine.signal.abort();
              machine.connection.dispose();
            }
            this.remoteChat?.unbind(machineId);
            this.machines.delete(machineId);
          }
        }
        this.retiredRevisions.delete(machineId);
        try {
          await this.options.security.update(machineId, (latest) =>
            latest?.pendingCleanup
              ? { ...latest, credential: undefined }
              : undefined,
          );
        } catch {
          this.options.logger?.error(
            'Could not retire removed machine security metadata.',
          );
        }
        return {
          removed: true as const,
          revokeAttempted,
          revokedOnWorker,
          credentialExisted,
          cleanup:
            mode === 'local-only' && intent
              ? { status: 'pending' as const, operationId: intent.operationId }
              : {
                  status: intent
                    ? ('removed' as const)
                    : ('not-needed' as const),
                },
        };
      });
    } finally {
      this.removing.delete(machineId);
    }
  }

  async retry(machineId: string): Promise<PairResult> {
    const machine = this.machine(machineId);
    const { connection } = machine;
    if (this.pairing.has(machineId))
      return { machine: await this.profileSummary(machine) };
    const revision = machine.revision;
    const token = await this.readToken(
      machineId,
      await this.options.security.read(machineId),
    );
    if (machine.revision !== revision || machine.signal.signal.aborted)
      throw blocked('Machine security settings changed', { reason: 'stale' });
    if (token) {
      if (machine.token !== token || !connection.hasToken()) {
        machine.token = token;
        this.remoteChat?.unbind(machineId);
        connection.setToken(token);
      }
      await connection.retry();
      if (this.remoteChat && connection.state === 'connected') {
        this.bindChat(machine);
        this.background(
          this.remoteChat.retry(machineId),
          'Could not connect remote chat.',
        );
      }
    } else {
      machine.token = undefined;
      this.remoteChat?.unbind(machineId);
      connection.clearToken();
    }
    return { machine: await this.profileSummary(machine) };
  }

  async readiness(machineId: string): Promise<MachinesReadinessResult> {
    const { connection } = this.machine(machineId);
    const local = localLockReadiness();
    const remote =
      connection.state === 'connected'
        ? await this.call(machineId, 'machine.info', {}).then(
            (info) => info.readiness,
            () => null,
          )
        : null;
    return { machineId, remote, local: await local };
  }

  private async worker(machineId: string): Promise<Runtime> {
    const machine = this.machine(machineId);
    await this.gate(machine.entry, machine.signal.signal, 'worker');
    return this.machine(machineId);
  }

  async call<M extends WorkerMethod>(
    machineId: string,
    method: M,
    params: WorkerMethodParams<M>,
  ): Promise<WorkerMethodResult<M>> {
    if (V1_DRIVE_METHODS.has(method) && this.remoteChat?.ownsDrive(machineId))
      throw new MachineServiceError(
        'MACHINE_NOT_FOUND_OR_FORBIDDEN',
        'This machine accepts session commands only through chat',
      );
    const { connection } = await this.worker(machineId);
    return connection.call(method, params);
  }

  /** Answers `machines:chat`. */
  async chat(input: ChatIPC): Promise<ChatReply> {
    return this.remoteChat
      ? this.remoteChat.handle(input)
      : unavailableChat(input);
  }

  async attach(
    machineId: string,
    sessionId: string,
    afterSeq = 0,
  ): Promise<MachinesSessionAttachResult> {
    const { connection } = await this.worker(machineId);
    return connection.attach(sessionId, afterSeq);
  }

  async detach(
    machineId: string,
    sessionId: string,
  ): Promise<{ detached: true }> {
    const { connection } = await this.worker(machineId);
    await connection.detach(sessionId);
    return { detached: true };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.remoteChat?.dispose();
    const drafts = [...this.drafts.values()];
    this.drafts.clear();
    for (const { draft } of drafts)
      this.options.trust.retire('draft:' + draft.draftId);
    for (const machine of this.machines.values()) {
      this.options.trust.retire('machine:' + machine.entry.machineId);
      machine.signal.abort();
      machine.connection.dispose();
    }
    this.machines.clear();
    const deadline = Date.now() + CLEANUP_BUDGET_MS;
    this.background(
      within(
        this.serialize(async () => {
          if (Date.now() >= deadline) return;
          const entries = await this.options.registry.read();
          const registered = new Set(
            entries.machines.map(({ machineId }) => machineId),
          );
          const pending = await this.options.security.reconcile(registered);
          for (const [machineId, record] of pending) {
            if (Date.now() >= deadline) break;
            if (registered.has(machineId) && record.pendingCleanup)
              await this.cleanup(machineId, record.pendingCleanup.operationId);
          }
        }),
        undefined,
      ),
      'Could not finish pending machine cleanup.',
    );
  }
}

export async function localLockReadiness() {
  const first = new KernelSessionDriverLock(() => false);
  const second = new KernelSessionDriverLock(() => false);
  const id = `machine-self-test-${randomUUID()}`;
  const holder = {
    kind: 'desktop' as const,
    hostname: 'localhost',
    pid: process.pid,
    label: 'Ptah self-test',
    acquiredAt: new Date().toISOString(),
    responding: true,
  };
  try {
    const initial = await first.acquire(id, holder);
    const refused = await second.acquire(id, holder);
    await first.dispose();
    const rebound = await second.acquire(id, holder);
    const ready = initial.ok && !refused.ok && rebound.ok;
    return {
      ready,
      checks: [
        {
          id: 'driver-lock',
          label: 'Local driver lock',
          status: ready ? ('pass' as const) : ('fail' as const),
        },
      ],
    };
  } catch {
    return {
      ready: false,
      checks: [
        {
          id: 'driver-lock',
          label: 'Local driver lock',
          status: 'fail' as const,
        },
      ],
    };
  } finally {
    await first.dispose();
    await second.dispose();
  }
}
