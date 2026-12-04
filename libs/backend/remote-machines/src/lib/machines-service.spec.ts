import type {
  WorkerMethod,
  WorkerMethodParams,
} from '@ptah-extension/worker-protocol';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MESSAGE_TYPES,
  MachinesSecurityStatePayloadSchema,
  type MachinePairingSelection,
  type MachineSecurityProfile,
} from '@ptah-extension/shared';
import {
  MachineConnection,
  type MachineConnectionOptions,
} from './machine-connection';
import { MachineRegistry, type MachineRegistryData } from './machine-registry';
import {
  MachineSecurityStore,
  type MachineSecurityRecord,
} from './machine-security-store';
import { MachineTokenStore } from './machine-token-store';
import {
  MachinesService,
  type MachinesServiceOptions,
} from './machines-service';
import {
  SshHostTrust,
  SshHostTrustError,
  type PinnedSshInvocation,
} from './ssh-host-trust';
import {
  SshWorkerCommandError,
  type PairOptions,
  type SshWorkerWorkspace,
} from './ssh-worker-commands';

const workspaceId = 'ws_0123456789ab';
const selection = {
  mode: 'selected',
  workspaceIds: [workspaceId],
} satisfies MachinePairingSelection;
const pairOptions = { selection, acknowledgePlaintext: true };
const code = 'ABCD-1234';
const lan = {
  preset: 'trusted-lan',
  overrides: {},
} satisfies MachineSecurityProfile;
const remote = {
  preset: 'remote-vps',
  overrides: { hostKey: 'auto-pin', tokenStorage: 'keyring-preferred' },
} satisfies MachineSecurityProfile;
const strict = {
  preset: 'strict',
  overrides: { hostKey: 'auto-pin', tokenStorage: 'keyring-preferred' },
} satisfies MachineSecurityProfile;

const endpoint = {
  alias: 'host',
  host: 'example.test',
  port: 22,
  user: 'operator',
  pinRef: 'test-pin',
};
const pin = {
  endpoint,
  fingerprint: 'SHA256:' + 'A'.repeat(43),
  verifiedBy: 'auto-pin',
} as const;
const tunnelKey = {
  endpoint,
  operationId: 'test-op',
  tag: 'test-op',
  publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + 'A'.repeat(43),
};
const invocation: PinnedSshInvocation = {
  route: {
    alias: 'host',
    host: endpoint.host,
    port: 22,
    user: endpoint.user,
    proxyJump: null,
  },
  knownHostsFile: '/test/known_hosts',
  hostKeyAlias: endpoint.pinRef,
  args: ['-o', 'StrictHostKeyChecking=yes'],
};

type ExchangeResult = Awaited<ReturnType<MachineConnection['exchange']>>;
function exchanged(workerMachineId = 'worker-a'): ExchangeResult {
  return {
    token: 'new-secret',
    tokenId: 'grant-id',
    workerMachineId,
    grant: { machineId: workerMachineId, workspaceIds: [workspaceId] },
  };
}

class TestConnection extends MachineConnection {
  readonly revoke = jest.fn(async () => undefined);
  readonly connectMock = jest.fn(async () => undefined);
  readonly exchangeMock = jest.fn(async () => exchanged());
  readonly requirementsChanged = jest.fn();
  readonly remoteCall = jest.fn();
  snapshot: NonNullable<MachineConnectionOptions['requirements']>;

  constructor(readonly init: MachineConnectionOptions) {
    super(init);
    if (!init.requirements) throw new Error('Missing requirements');
    this.snapshot = init.requirements;
  }

  override connect() {
    return this.connectMock();
  }

  override async setRequirements(requirements: typeof this.snapshot) {
    this.snapshot = requirements;
    this.requirementsChanged(requirements);
    return super.setRequirements(requirements);
  }

  override async exchange(
    ...[code, validate]: Parameters<MachineConnection['exchange']>
  ) {
    this.remoteCall('exchange', code);
    const result = await this.exchangeMock();
    await validate?.(result, this.revoke);
    return result;
  }

  override async call<M extends WorkerMethod>(
    method: M,
    params: WorkerMethodParams<M>,
  ) {
    this.remoteCall(method, params);
    return super.call(method, params);
  }
}

function latch() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

let root: string;
let services: MachinesService[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ptah-b15-'));
  services = [];
});

afterEach(async () => {
  for (const service of services) service.dispose();
  // Disposal schedules its reconciliation after queued serialized writes.
  await new Promise<void>((resolve) => setImmediate(resolve));
  await rm(root, { recursive: true, force: true });
});

async function fixture({
  entries = [{ machineId: 'local', alias: 'host' }],
  record = { profile: lan, pin },
  legacy = false,
  oldToken = false,
  autoList = true,
  protectedStorage = false,
  inspectStorage = false,
  hostTrust,
}: {
  entries?: MachineRegistryData['machines'];
  record?: MachineSecurityRecord;
  legacy?: boolean;
  oldToken?: boolean;
  autoList?: boolean;
  protectedStorage?: boolean;
  inspectStorage?: boolean;
  hostTrust?: SshHostTrust;
} = {}) {
  const registry = new MachineRegistry(join(root, 'machines.json'));
  await registry.write({ machines: entries });
  const security = new MachineSecurityStore(join(root, 'security.json'));
  if (!legacy) await security.update('local', () => record);
  const data = new Map<string, string>();
  if (oldToken)
    for (const { machineId } of entries)
      data.set('remote-machine:' + machineId + ':token', 'prior-secret');
  const get = jest.fn(async (key: string) => data.get(key));
  const removeSecret = jest.fn(async (key: string) => {
    data.delete(key);
  });
  const store = jest.fn(async (key: string, value: string) => {
    data.set(key, value);
  });
  const storeProtected = jest.fn(async (key: string, value: string) => {
    data.set(key, value);
  });
  const tokens = new MachineTokenStore({
    get,
    delete: removeSecret,
    store,
    ...(protectedStorage && {
      getStorageBackend: () => 'protected' as const,
      storeProtected,
    }),
    ...(inspectStorage && {
      getValueProtection: (key: string) =>
        !data.has(key)
          ? 'missing'
          : protectedStorage
            ? 'protected'
            : 'plaintext',
    }),
    onDidChange: () => ({
      dispose() {
        /* no subscriptions */
      },
    }),
  });
  const trust: MachinesServiceOptions['trust'] = {
    observe: jest.fn(async () => ({
      observationId: 'observed',
      fingerprint: pin.fingerprint,
      host: endpoint.host,
      port: 22,
    })),
    confirm: jest.fn(async () => ({
      status: 'pending-first-connect' as const,
      fingerprint: pin.fingerprint,
    })),
    async useApproved(request, _observationId, verify) {
      const candidate = {
        ...invocation,
        route: { ...invocation.route, alias: request.alias },
      };
      const result = await verify(candidate, new AbortController().signal);
      if (result.status === 'failed')
        throw new SshHostTrustError(result.reason);
      return {
        pin: { ...pin, endpoint: { ...endpoint, alias: request.alias } },
        value: result.value,
      };
    },
    pinned: jest.fn(async (alias) => ({
      ...invocation,
      route: { ...invocation.route, alias },
    })),
    retire: jest.fn(),
  };
  const operator = jest.fn(
    async (
      _target: PinnedSshInvocation | string,
      verb: 'status' | 'pair' | 'workspace-list',
      _options?: PairOptions,
    ) => (verb === 'pair' ? { code, expiresAt: 10, workspaces: [] } : {}),
  );
  const inventory = jest.fn(async (): Promise<SshWorkerWorkspace[]> => [
    { workspaceId, name: 'workspace', path: '/workspace' },
  ]);
  // Model both production overloads, including the inventory result type.
  function sshCommand(
    target: PinnedSshInvocation,
    verb: 'workspace-list',
    options?: PairOptions,
  ): Promise<SshWorkerWorkspace[]>;
  function sshCommand(
    target: PinnedSshInvocation | string,
    verb: 'status' | 'pair',
    options?: PairOptions,
  ): Promise<unknown>;
  function sshCommand(
    target: PinnedSshInvocation | string,
    verb: 'status' | 'pair' | 'workspace-list',
    options?: PairOptions,
  ): Promise<unknown> {
    return verb === 'workspace-list'
      ? inventory()
      : operator(target, verb, options);
  }
  const cleanup = jest.fn(
    async (): Promise<
      Awaited<ReturnType<MachinesServiceOptions['tunnel']['cleanup']>>
    > => ({ status: 'removed' }),
  );
  const install = jest.fn(
    async (): Promise<
      Awaited<ReturnType<MachinesServiceOptions['tunnel']['install']>>
    > => {
      await security.update(
        'local',
        (latest) => latest && { ...latest, pendingCleanup: tunnelKey },
      );
      return {
        status: 'failed',
        disposition: 'refused',
        reason: 'verification-failed',
        cleanup: {
          status: 'pending',
          operationId: tunnelKey.operationId,
          reason: 'ssh-unreachable',
        },
      };
    },
  );
  const verifyWorkerHost = jest.fn(async () => 'worker-a');
  const connections = new Map<string, TestConnection>();
  const broadcastMessage = jest.fn<
    ReturnType<MachinesServiceOptions['webviewManager']['broadcastMessage']>,
    Parameters<MachinesServiceOptions['webviewManager']['broadcastMessage']>
  >(async () => undefined);
  const sshAliases = jest.fn(async () => ['host']);
  const logger = { error: jest.fn() };
  const createConnection = jest.fn((options: MachineConnectionOptions) => {
    const connection = new TestConnection(options);
    connections.set(options.machineId, connection);
    return connection;
  });
  const options: MachinesServiceOptions = {
    registry,
    security,
    trust: hostTrust ?? trust,
    tokens,
    sshCommand,
    verifyWorkerHost,
    tunnel: {
      install,
      confirmInstall: install,
      cleanup,
      identityFile: () => '/test/id_ed25519',
    },
    createConnection,
    webviewManager: { broadcastMessage },
    sshAliases,
    logger,
    ptahVersion: '1',
  };
  const service = new MachinesService(options);
  let running = service;
  services.push(service);
  if (autoList) await service.list();
  function connection(id = 'local') {
    const conn = connections.get(id);
    if (!conn) throw new Error('Missing connection');
    return conn;
  }
  return {
    service,
    restart() {
      running.dispose();
      running = new MachinesService({
        ...options,
        registry: new MachineRegistry(registry.path),
        security: new MachineSecurityStore(security.path),
      });
      services.push(running);
      return running;
    },
    createConnection,
    broadcastMessage,
    sshAliases,
    logger,
    storeProtected,
    registry,
    security,
    tokens,
    trust,
    verifyWorkerHost,
    get,
    store,
    removeSecret,
    operator,
    inventory,
    cleanup,
    install,
    connection,
    data,
  };
}

describe('MachinesService', () => {
  it('registers valid aliases and serializes competing adds', async () => {
    const { service, registry } = await fixture();
    const results = await Promise.allSettled([
      service.add('other'),
      service.add('other'),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect((await registry.read()).machines.map(({ alias }) => alias)).toEqual([
      'host',
      'other',
    ]);
  });

  it('does not publish a registry row if the security write fails', async () => {
    const { service, registry, security, restart } = await fixture();
    const write = jest.spyOn(registry, 'write');
    jest.spyOn(security, 'update').mockRejectedValueOnce(new Error('disk failed'));
    await expect(service.add('other', strict)).rejects.toThrow('disk failed');
    expect(write).not.toHaveBeenCalled();
    await expect(restart().list()).resolves.toMatchObject({
      machines: [{ alias: 'host' }],
    });
  });

  it('keeps the chosen profile through a registry write failure and retires the orphan at boot', async () => {
    const { service, registry, security, restart } = await fixture();
    const write = jest
      .spyOn(registry, 'write')
      .mockRejectedValueOnce(new Error('disk failed'));
    await expect(service.add('other', strict)).rejects.toThrow('disk failed');
    const orphan = write.mock.calls[0][0].machines.find(
      ({ alias }) => alias === 'other',
    );
    if (!orphan) throw new Error('Missing unpublished registry entry');
    await expect(security.read(orphan.machineId)).resolves.toEqual({
      profile: strict,
    });
    await expect(restart().list()).resolves.toMatchObject({
      machines: [{ alias: 'host' }],
    });
    await expect(security.read(orphan.machineId)).resolves.toBeUndefined();
  });

  it('recovers a staged credential on restart and requires re-pairing', async () => {
    const h = await fixture();
    const stagedKey = 'remote-machine-pending:local:staged';
    const committedKey = 'remote-machine-pending:local:committed';
    h.data.set(stagedKey, 'staged-secret');
    h.data.set(committedKey, 'committed-secret');
    await h.security.update('local', (record) =>
      record && {
        ...record,
        credential: {
          committedSlot: 'committed',
          pending: { slot: 'staged', issuedId: 'issued' },
        },
      },
    );
    const restarted = h.restart();
    await expect(restarted.list()).resolves.toMatchObject({
      machines: [
        {
          state: 'unpaired',
          security: {
            pairing: 're-pair-required',
            remoteRevocation: 'unknown',
            tunnel: 'normal',
          },
        },
      ],
    });
    expect(h.removeSecret).toHaveBeenCalledWith(stagedKey);
    expect(h.data.has(stagedKey)).toBe(false);
    expect(h.data.get(committedKey)).toBe('committed-secret');
    expect((await h.security.read('local'))?.credential).toEqual({
      committedSlot: 'committed',
      remoteRevocation: 'unknown',
    });
    expect(h.connection().connectMock).not.toHaveBeenCalled();
    await expect(restarted.retry('local')).rejects.toMatchObject({
      code: 'MACHINE_RE_PAIR_REQUIRED',
    });
    await expect(restarted.pair('local', code, pairOptions)).resolves.toMatchObject({
      machine: { security: { pairing: 'paired' } },
    });
    expect(
      (await h.security.read('local'))?.credential?.remoteRevocation,
    ).toBeUndefined();
  });

  it('retains the staged journal after a failed boot deletion and recovers it on the next boot', async () => {
    const pending = { slot: 'staged' };
    const h = await fixture({
      record: { profile: lan, pin, credential: { pending } },
      autoList: false,
    });
    h.removeSecret.mockRejectedValueOnce(new Error('provider failed'));
    await expect(h.service.list()).resolves.toMatchObject({
      machines: [{ security: { tunnel: 'cleanup-pending' } }],
    });
    expect((await h.security.read('local'))?.credential?.pending).toEqual(pending);
    await expect(h.restart().list()).resolves.toMatchObject({
      machines: [{ security: { pairing: 're-pair-required', tunnel: 'normal' } }],
    });
    expect((await h.security.read('local'))?.credential?.pending).toBeUndefined();
  });

  it('requires re-pairing for an unmarked token under a keyring-required profile', async () => {
    const h = await fixture({
      oldToken: true,
      protectedStorage: true,
      record: {
        profile: { preset: 'strict', overrides: {} },
        pin,
        tunnelKey,
      },
    });
    await expect(h.service.list()).resolves.toMatchObject({
      machines: [{ security: { pairing: 're-pair-required' } }],
    });
    await expect(h.service.retry('local')).rejects.toMatchObject({
      code: 'MACHINE_RE_PAIR_REQUIRED',
    });
    expect(h.get).not.toHaveBeenCalled();
  });

  it('uses pinned status and discovery and binds All selection to that inventory', async () => {
    const { service, operator, inventory } = await fixture();
    const draft = await service.draftCreate({
      alias: 'host',
      machineId: 'local',
      profile: lan,
    });
    await service.sshStatus('local');
    expect(operator).toHaveBeenCalledWith(invocation, 'status', undefined);
    const result = await service.inventory(draft);
    expect(result.status).toBe('available');
    expect(inventory).toHaveBeenCalledTimes(1);
    await expect(
      service.pairViaSsh('local', {
        selection: {
          mode: 'all',
          inventoryId: 'unknown',
          workspaceIds: [workspaceId],
        },
        draft,
      }),
    ).rejects.toThrow('stale');
    expect(operator).toHaveBeenCalledTimes(1);
  });

  it('requires explicit scope and uses a single pinned assisted call with a 600 second TTL', async () => {
    const { service, operator, security, connection } = await fixture();
    await expect(service.pairViaSsh('local')).rejects.toThrow(
      'Select at least one workspace',
    );
    const first = service.pairViaSsh('local', pairOptions);
    await expect(service.pairViaSsh('local', pairOptions)).rejects.toThrow(
      'already in progress',
    );
    await expect(first).resolves.toMatchObject({
      machine: { machineId: 'local' },
    });
    expect(operator).toHaveBeenCalledTimes(1);
    expect(operator).toHaveBeenCalledWith(invocation, 'pair', {
      workspaces: [workspaceId],
      ttlSeconds: 600,
    });
    expect(connection().exchangeMock).toHaveBeenCalledTimes(1);
    expect(
      (await security.read('local'))?.credential?.committedSlot,
    ).toBeTruthy();
  });

  it('offers the manual route when the alias operator identity is unavailable', async () => {
    const { service, operator, connection } = await fixture();
    operator.mockRejectedValueOnce(
      new SshWorkerCommandError('operator-unavailable', 'Unavailable'),
    );
    await expect(
      service.pairViaSsh('local', pairOptions),
    ).rejects.toMatchObject({
      message: 'Use manual pairing',
      enrollment: { status: 'operator-unavailable' },
    });
    expect(connection().exchangeMock).not.toHaveBeenCalled();
    await expect(
      service.pair('local', code, pairOptions),
    ).resolves.toBeDefined();
  });

  it('rejects an exact stored worker mismatch and compensates on the exchange', async () => {
    const { service, connection, store } = await fixture({
      entries: [
        { machineId: 'local', alias: 'host', workerMachineId: 'worker-b' },
      ],
    });
    await expect(
      service.pair('local', code, pairOptions),
    ).rejects.toMatchObject({
      enrollment: { status: 'rejected-grant', reason: 'worker-mismatch' },
    });
    expect(connection().revoke).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
  });

  it('rejects a grant whose worker ID differs from hello without persisting it', async () => {
    const h = await fixture();
    const conn = h.connection();
    const result = exchanged();
    conn.exchangeMock.mockResolvedValueOnce({
      ...result,
      grant: { ...result.grant, machineId: 'different-grant-worker' },
    });
    const write = jest.spyOn(h.registry, 'write');
    await expect(
      h.service.pair('local', code, pairOptions),
    ).rejects.toMatchObject({
      enrollment: {
        status: 'rejected-grant',
        reason: 'worker-mismatch',
        compensation: {
          remoteRevocation: { status: 'revoked', tokenId: result.tokenId },
        },
      },
    });
    expect(conn.revoke).toHaveBeenCalledTimes(1);
    expect(conn.hasToken()).toBe(false);
    expect(h.store).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect((await h.security.read('local'))?.credential).toBeUndefined();
  });

  it('rolls back only the staged slot and preserves the legacy grant after a commit failure', async () => {
    const { service, registry, security, connection, data, removeSecret } =
      await fixture({ oldToken: true });
    jest
      .spyOn(security, 'commitCredential')
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(
      service.pair('local', code, pairOptions),
    ).rejects.toMatchObject({
      enrollment: { status: 'commit-failed' },
    });
    expect(connection().revoke).toHaveBeenCalledTimes(1);
    expect(removeSecret).toHaveBeenCalledWith(
      expect.stringMatching(/^remote-machine-pending:local:/),
    );
    expect(data.get('remote-machine:local:token')).toBe('prior-secret');
    expect(
      (await registry.read()).machines[0]?.workerMachineId,
    ).toBeUndefined();
  });

  it('retires old requirements before reconnect and invalidates enrollment on a profile edit', async () => {
    const { service, connection, store } = await fixture();
    const current = connection();
    const obsolete = current.snapshot;
    const pause = latch();
    const issuing = latch();
    current.exchangeMock.mockImplementationOnce(async () => {
      issuing.resolve();
      await pause.promise;
      return exchanged();
    });
    const pairing = service.pair('local', code, pairOptions);
    const rejected = expect(pairing).rejects.toMatchObject({
      enrollment: { status: 'stale' },
    });
    await issuing.promise;
    await service.saveProfile('local', 0, strict);
    await expect(
      obsolete.prepareTransport(new AbortController().signal),
    ).rejects.toThrow('stale');
    pause.resolve();
    await rejected;
    expect(current.revoke).toHaveBeenCalledTimes(1);
    expect(current.requirementsChanged).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
  });

  it('allows Remote advisory mode and blocks Strict operator, readiness and connection prerequisites', async () => {
    const { service, connection, operator } = await fixture({
      record: { profile: remote, pin },
      oldToken: true,
    });
    await expect(
      connection().snapshot.prepareTransport(new AbortController().signal),
    ).resolves.toMatchObject({ identityFile: '' });
    await service.sshStatus('local');
    await service.saveProfile('local', 0, strict);
    await expect(service.sshStatus('local')).rejects.toThrow('verified tunnel');
    await expect(service.call('local', 'machine.info', {})).rejects.toThrow(
      'verified tunnel',
    );
    await expect(
      connection().snapshot.prepareTransport(new AbortController().signal),
    ).rejects.toThrow('verified tunnel');
    await expect(service.readiness('local')).resolves.toMatchObject({
      remote: null,
      local: { checks: expect.any(Array) },
    });
    expect(operator).toHaveBeenCalledTimes(1);
  });

  it('cannot pair with cleanup pending and keeps a verified key on successful re-pair', async () => {
    const { service, operator, security } = await fixture({
      record: { profile: strict, pin, tunnelKey, pendingCleanup: tunnelKey },
    });
    await expect(service.pairViaSsh('local', pairOptions)).rejects.toThrow(
      'cleanup is pending',
    );
    expect(operator).not.toHaveBeenCalled();
    await security.update('local', () => ({ profile: strict, pin, tunnelKey }));
    await service.pairViaSsh('local', pairOptions);
    expect((await security.read('local'))?.tunnelKey).toEqual(tunnelKey);
  });

  it('allows the owning wizard to discover workspaces with a verified staged key before save', async () => {
    const { service, install, security, operator } = await fixture({
      record: { profile: strict, pin },
    });
    install.mockImplementationOnce(async () => {
      await security.update(
        'local',
        (record) => record && { ...record, pendingCleanup: tunnelKey },
      );
      return {
        status: 'verified',
        intent: tunnelKey,
        identityFile: '/test/id_ed25519',
        checks: {
          workerForward: true,
          shellDenied: true,
          commandDenied: true,
          subsystemDenied: true,
          reverseForwardDenied: true,
          otherDestinationDenied: true,
        },
      };
    });
    const draft = await service.draftCreate({
      alias: 'host',
      machineId: 'local',
      profile: strict,
    });
    await service.tunnelInstall(draft);
    await expect(service.inventory(draft)).resolves.toMatchObject({
      status: 'available',
    });
    await expect(service.pairViaSsh('local', pairOptions)).rejects.toThrow(
      'cleanup is pending',
    );
    expect(operator).not.toHaveBeenCalled();
    await expect(service.draftSave(draft)).resolves.toMatchObject({
      status: 'saved',
    });
    await expect(
      service.pairViaSsh('local', pairOptions),
    ).resolves.toBeDefined();
    expect((await security.read('local'))?.tunnelKey).toEqual(tunnelKey);
  });

  it('never promotes a failed install and keeps the intent pending on Cancel', async () => {
    const { service, cleanup, security } = await fixture();
    cleanup.mockResolvedValue({
      status: 'pending',
      operationId: tunnelKey.operationId,
      reason: 'ssh-unreachable',
    });
    const draft = await service.draftCreate({
      alias: 'host',
      machineId: 'local',
      profile: lan,
    });
    await expect(service.tunnelInstall(draft)).resolves.toMatchObject({
      status: 'failed',
    });
    await expect(service.draftSave(draft)).resolves.toEqual({
      status: 'cleanup-pending',
    });
    await expect(service.draftCancel(draft)).resolves.toMatchObject({
      status: 'pending',
    });
    expect((await security.read('local'))?.pendingCleanup).toEqual(tunnelKey);
  });

  it('blocks remote removal with invalid trust and supports explicit local-only recovery', async () => {
    const { service, cleanup, trust, security } = await fixture({
      oldToken: true,
      record: { profile: lan, pin, tunnelKey },
    });
    jest
      .mocked(trust.pinned)
      .mockRejectedValue(new SshHostTrustError('host-key-changed'));
    await expect(service.remove('local')).rejects.toThrow('host-key-changed');
    expect(cleanup).not.toHaveBeenCalled();
    await expect(service.remove('local', 'local-only')).resolves.toEqual({
      removed: true,
      revokeAttempted: false,
      revokedOnWorker: false,
      credentialExisted: true,
      cleanup: { status: 'pending', operationId: tunnelKey.operationId },
    });
    expect(cleanup).not.toHaveBeenCalled();
    expect((await security.read('local'))?.pendingCleanup).toEqual(tunnelKey);
  });

  it('distinguishes a revoke request from confirmation, and reports absent offline credentials', async () => {
    const { service, connection } = await fixture({
      oldToken: true,
      entries: [
        { machineId: 'local', alias: 'host' },
        { machineId: 'second', alias: 'second' },
      ],
    });
    connection().state = 'connected';
    await expect(service.remove('local')).resolves.toMatchObject({
      revokeAttempted: true,
      revokedOnWorker: false,
      credentialExisted: true,
    });
    expect(connection().remoteCall).toHaveBeenCalledWith(
      'token.revokeSelf',
      {},
    );
    await expect(service.remove('second')).resolves.toMatchObject({
      revokeAttempted: false,
      revokedOnWorker: false,
      credentialExisted: true,
    });
  });

  it('reports server-confirmed revocation over the existing authenticated connection', async () => {
    const { service, connection } = await fixture({ oldToken: true });
    const conn = connection();
    conn.state = 'connected';
    jest.spyOn(conn, 'call').mockResolvedValueOnce({});
    await expect(service.remove('local')).resolves.toMatchObject({
      revokeAttempted: true,
      revokedOnWorker: true,
      credentialExisted: true,
    });
  });

  it('retains the row and exact cleanup intent if standard removal times out', async () => {
    const { service, cleanup, registry, security } = await fixture({
      record: { profile: lan, pin, tunnelKey },
    });
    const started = latch();
    const release = latch();
    const set = globalThis.setTimeout;
    const timer = jest
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((callback, delay, ...args) =>
        set(callback, delay === 5_000 ? 10 : delay, ...args),
      );
    try {
      cleanup.mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return {
          status: 'pending',
          operationId: tunnelKey.operationId,
          reason: 'ssh-unreachable',
        };
      });
      const removal = service.remove('local');
      const failed = expect(removal).rejects.toThrow('cleanup is pending');
      await started.promise;
      await failed;
      expect((await registry.read()).machines).toHaveLength(1);
      expect((await security.read('local'))?.pendingCleanup).toEqual(tunnelKey);
    } finally {
      release.resolve();
      timer.mockRestore();
    }
  });

  it('stops before issuance when preferred storage has no plaintext acknowledgment', async () => {
    const { service, operator, store } = await fixture();
    await expect(
      service.pairViaSsh('local', { selection }),
    ).rejects.toMatchObject({
      enrollment: { status: 'acknowledgment-required' },
    });
    expect(operator).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });

  it('reloads a recovered credential on startup retry of a cached unpaired connection', async () => {
    const { service, connection, data, createConnection } = await fixture({
      legacy: true,
    });
    const cached = connection();
    expect(cached.init.token).toBeUndefined();
    expect(cached.state).toBe('unpaired');
    data.set('remote-machine:local:token', 'prior-secret');
    await service.retry('local');
    expect(cached.hasToken()).toBe(true);
    expect(cached.connectMock).toHaveBeenCalledTimes(1);
    expect(createConnection).toHaveBeenCalledTimes(1);
  });

  it('keeps a durable cleanup entry on failed shutdown cleanup', async () => {
    const { service, cleanup, security } = await fixture({
      record: { profile: lan, pin, pendingCleanup: tunnelKey },
    });
    const started = latch();
    cleanup.mockImplementationOnce(async () => {
      started.resolve();
      return {
        status: 'pending',
        operationId: tunnelKey.operationId,
        reason: 'ssh-unreachable',
      };
    });
    service.dispose();
    await started.promise;
    expect((await security.read('local'))?.pendingCleanup).toEqual(tunnelKey);
  });

  it('boots gatsby, horus and chappie with their exact legacy credential keys and persists identity after verification', async () => {
    const entries = [
      { machineId: 'gatsby', alias: 'gatsby', workerMachineId: 'worker-a' },
      { machineId: 'horus', alias: 'horus' },
      { machineId: 'chappie', alias: 'chappie' },
    ];
    const { service, registry, security, get, connection, removeSecret } =
      await fixture({ entries, legacy: true, oldToken: true });
    for (const { machineId } of entries) {
      const conn = connection(machineId);
      expect(get).toHaveBeenCalledWith(
        'remote-machine:' + machineId + ':token',
      );
      expect(conn.init.token).toBe('prior-secret');
      expect(conn.connectMock).toHaveBeenCalledTimes(1);
      const signal = new AbortController().signal;
      await conn.snapshot.prepareTransport(signal);
      expect(await security.read(machineId)).toBeUndefined();
      await conn.snapshot.persistWorkerIdentity?.('worker-a', signal);
      expect((await security.read(machineId))?.pin?.endpoint.alias).toBe(
        machineId,
      );
    }
    expect((await registry.read()).machines).toEqual(
      entries.map((entry) => ({ ...entry, workerMachineId: 'worker-a' })),
    );
    expect(removeSecret).not.toHaveBeenCalled();
    expect((await service.list()).machines).toHaveLength(3);
  });

  it('stops legacy migration before handing a transport to auth when bearer-free hello disagrees', async () => {
    const { connection, security, verifyWorkerHost } = await fixture({
      entries: [
        { machineId: 'local', alias: 'host', workerMachineId: 'worker-a' },
      ],
      legacy: true,
      oldToken: true,
    });
    verifyWorkerHost.mockResolvedValueOnce('wrong');
    await expect(
      connection().snapshot.prepareTransport(new AbortController().signal),
    ).rejects.toThrow('verification-failed');
    expect(await security.read('local')).toBeUndefined();
  });

  it('retains a legacy credential and does not publish a pin on worker identity mismatch', async () => {
    const { connection, security, data } = await fixture({
      entries: [
        { machineId: 'local', alias: 'host', workerMachineId: 'worker-a' },
      ],
      legacy: true,
      oldToken: true,
    });
    const controller = new AbortController();
    await connection().snapshot.prepareTransport(controller.signal);
    await expect(
      connection().snapshot.persistWorkerIdentity?.('wrong', controller.signal),
    ).rejects.toThrow();
    controller.abort();
    expect(await security.read('local')).toBeUndefined();
    expect(data.get('remote-machine:local:token')).toBe('prior-secret');
  });
});

describe('MachinesService parity regressions', () => {
  it('creates one connection for concurrent lists', async () => {
    const h = await fixture({ autoList: false });
    const started = latch();
    const release = latch();
    h.get.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return undefined;
    });
    const first = h.service.list();
    await started.promise;
    const second = h.service.list();
    release.resolve();
    const [left, right] = await Promise.all([first, second]);
    expect(left).toEqual(right);
    expect(left.machines.map(({ machineId }) => machineId)).toEqual(['local']);
    expect(h.createConnection).toHaveBeenCalledTimes(1);
  });

  it('keeps listing other machines when one credential read fails or is malformed', async () => {
    const h = await fixture({
      autoList: false,
      entries: ['a', 'b', 'c'].map((id) => ({ machineId: id, alias: id })),
      oldToken: true,
    });
    h.get.mockRejectedValueOnce(new Error('sensitive provider diagnostic'));
    // Model a provider that violates its declared return type at runtime.
    h.get.mockResolvedValueOnce({
      secret: 'invalid-provider-value',
    } as unknown as string);
    const { machines } = await h.service.list();
    expect(machines.map(({ state }) => state)).toEqual([
      'unpaired',
      'unpaired',
      'offline',
    ]);
    expect(
      h.createConnection.mock.calls.map(([options]) => options.token),
    ).toEqual([undefined, undefined, 'prior-secret']);
    expect(h.logger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toMatch(
      /sensitive provider diagnostic|invalid-provider-value/,
    );
  });

  it('L10 returns local readiness when remote machine.info rejects', async () => {
    const h = await fixture({ oldToken: true });
    const conn = h.connection();
    conn.state = 'connected';
    const call = jest
      .spyOn(conn, 'call')
      .mockRejectedValueOnce(new Error('offline'));
    const result = await h.service.readiness('local');
    expect(call).toHaveBeenCalledWith('machine.info', {});
    expect(result.remote).toBeNull();
    expect(result.local.checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'driver-lock' })]),
    );
  });

  it('L13 handles rejecting event and state broadcasts', async () => {
    const h = await fixture();
    const stateFailureLogged = latch();
    h.logger.error.mockImplementation((message: string) => {
      if (message === 'Could not broadcast machine state.')
        stateFailureLogged.resolve();
    });
    h.broadcastMessage.mockImplementation(async (type) => {
      throw new Error(`private broadcast detail for ${type}`);
    });
    const { onEvent, onState } = h.connection().init;
    const event = {
      machineId: 'local',
      sessionId: 's',
      epoch: 'e',
      seq: 1,
      type: 'chat:chunk',
      payload: {},
    };
    const state = { machineId: 'local', state: 'unpaired' as const };
    onEvent?.(event);
    onState?.(state);
    await stateFailureLogged.promise;
    expect(h.logger.error.mock.calls).toEqual([
      ['Could not broadcast machine event.'],
      ['Could not broadcast machine state.'],
    ]);
    expect(h.broadcastMessage.mock.calls).toEqual([
      [MESSAGE_TYPES.MACHINES_EVENT, event],
      [
        MESSAGE_TYPES.MACHINES_STATE,
        expect.objectContaining({
          ...state,
          security: expect.objectContaining({ revision: 0 }),
        }),
      ],
    ]);
    expect(
      MachinesSecurityStatePayloadSchema.safeParse(
        h.broadcastMessage.mock.calls[1][1],
      ).success,
    ).toBe(true);
    await expect(h.service.list()).resolves.toMatchObject({
      machines: [{ machineId: 'local' }],
    });
  });

  it('reports a failed host-key state push and still rejects transport preparation', async () => {
    const h = await fixture({
      oldToken: true,
      record: { profile: lan, pin },
    });
    const stateFailureLogged = latch();
    h.logger.error.mockImplementation(() => stateFailureLogged.resolve());
    h.broadcastMessage.mockRejectedValue(new Error('private broadcast detail'));
    jest
      .mocked(h.trust.pinned)
      .mockRejectedValue(new SshHostTrustError('host-key-changed'));

    await expect(
      h.connection().snapshot.prepareTransport(new AbortController().signal),
    ).rejects.toMatchObject({ reason: 'host-key-changed' });
    await stateFailureLogged.promise;
    expect(h.logger.error.mock.calls).toEqual([
      ['Could not broadcast machine state.'],
    ]);
    await expect(h.service.list()).resolves.toMatchObject({
      machines: [{ machineId: 'local', security: { trust: 'changed' } }],
    });
  });

  it('reports a failed profile state push and still returns the saved revision', async () => {
    const h = await fixture();
    const stateFailureLogged = latch();
    h.logger.error.mockImplementation(() => stateFailureLogged.resolve());
    h.broadcastMessage.mockRejectedValue(new Error('private broadcast detail'));

    await expect(
      h.service.saveProfile('local', 0, remote),
    ).resolves.toMatchObject({
      machine: { security: { profile: remote, revision: 1 } },
    });
    await stateFailureLogged.promise;
    expect(h.logger.error.mock.calls).toEqual([
      ['Could not broadcast machine state.'],
    ]);
  });

  it('accepts a valid alias absent from the SSH suggestion list', async () => {
    const h = await fixture();
    await expect(h.service.sshAliases()).resolves.toEqual({
      aliases: ['host'],
    });
    const result = await h.service.add('typed-alias');
    expect(result.machine.alias).toBe('typed-alias');
    expect((await h.registry.read()).machines).toContainEqual({
      alias: 'typed-alias',
      machineId: result.machine.machineId,
    });
  });

  it('persists only after the verified exchange and reconnects with the committed credential', async () => {
    const h = await fixture();
    const conn = h.connection();
    const started = latch();
    const release = latch();
    conn.exchangeMock.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return exchanged();
    });
    conn.connectMock.mockImplementationOnce(async () => {
      const record = await h.security.read('local');
      expect(record?.credential?.pending).toBeUndefined();
      expect(record?.credential?.committedSlot).toBeDefined();
      expect(
        await h.tokens.get(
          'local',
          'keyring-preferred',
          record?.credential?.committedSlot,
        ),
      ).toBe('new-secret');
    });
    const pairing = h.service.pair('local', code, pairOptions);
    await started.promise;
    try {
      expect(h.store).not.toHaveBeenCalled();
      expect(
        (await h.registry.read()).machines[0]?.workerMachineId,
      ).toBeUndefined();
      expect((await h.security.read('local'))?.credential).toBeUndefined();
      expect(conn.connectMock).not.toHaveBeenCalled();
    } finally {
      release.resolve();
    }
    const result = await pairing;
    await conn.connectMock.mock.results[0]?.value;
    expect(conn.connectMock).toHaveBeenCalledTimes(1);
    expect(h.store).toHaveBeenCalledWith(
      expect.stringMatching(/^remote-machine-pending:local:/),
      'new-secret',
    );
    expect((await h.registry.read()).machines[0]?.workerMachineId).toBe(
      'worker-a',
    );
    expect(JSON.stringify(result)).not.toContain('new-secret');
  });

  it('L9 revokes a new worker token if protected keyring persistence fails', async () => {
    const h = await fixture({ protectedStorage: true });
    const conn = h.connection();
    h.storeProtected.mockRejectedValueOnce(new Error('provider refused write'));
    await expect(
      h.service.pair('local', code, pairOptions),
    ).rejects.toMatchObject({
      enrollment: {
        status: 'commit-failed',
        compensation: {
          remoteRevocation: { status: 'revoked', tokenId: 'grant-id' },
          localCleanup: 'removed',
        },
      },
    });
    expect(h.storeProtected).toHaveBeenCalledTimes(1);
    expect(h.store).not.toHaveBeenCalled();
    expect(conn.revoke).toHaveBeenCalledTimes(1);
    expect(conn.hasToken()).toBe(false);
    expect(conn.connectMock).not.toHaveBeenCalled();
    expect((await h.security.read('local'))?.credential).toBeUndefined();
  });

  it('L9 rejects manual and assisted pairing on a connected machine and preserves its link', async () => {
    const h = await fixture({ oldToken: true });
    const conn = h.connection();
    conn.state = 'connected';
    const dispose = jest.spyOn(conn, 'dispose');
    const clearToken = jest.spyOn(conn, 'clearToken');
    await expect(h.service.pair('local', code, pairOptions)).rejects.toThrow(
      'Disconnect before pairing',
    );
    await expect(h.service.pairViaSsh('local', pairOptions)).rejects.toThrow(
      'Disconnect before pairing',
    );
    expect(h.operator).not.toHaveBeenCalled();
    expect(conn.exchangeMock).not.toHaveBeenCalled();
    expect(clearToken).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(conn.state).toBe('connected');
    expect(conn.hasToken()).toBe(true);
  });

  it('rejects a concurrent assisted pair after the first has requested a code', async () => {
    const h = await fixture();
    const started = latch();
    const release = latch();
    h.operator.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { code, expiresAt: 10, workspaces: [] };
    });
    const first = h.service.pairViaSsh('local', pairOptions);
    await started.promise;
    try {
      await expect(h.service.pairViaSsh('local', pairOptions)).rejects.toThrow(
        'already in progress',
      );
      expect(h.operator).toHaveBeenCalledTimes(1);
      expect(h.connection().exchangeMock).not.toHaveBeenCalled();
    } finally {
      release.resolve();
    }
    await first;
    expect(h.connection().exchangeMock).toHaveBeenCalledTimes(1);
    expect(h.operator).toHaveBeenCalledTimes(1);
  });

  it('returns an offline summary after a saved pairing has a retryable connection failure', async () => {
    const h = await fixture();
    const conn = h.connection();
    conn.connectMock.mockImplementationOnce(async () => {
      conn.state = 'offline';
      conn.nextRetryAt = 100;
      throw new Error('transient disconnect');
    });
    await expect(
      h.service.pair('local', code, pairOptions),
    ).resolves.toMatchObject({
      machine: { state: 'offline', nextRetryAt: 100 },
    });
    expect(h.store).toHaveBeenCalledTimes(1);
    expect(
      (await h.security.read('local'))?.credential?.committedSlot,
    ).toBeDefined();
    expect((await h.registry.read()).machines[0]?.workerMachineId).toBe(
      'worker-a',
    );
    expect(conn.revoke).not.toHaveBeenCalled();
  });

  it('revokes before deleting the token, registry entry and transport', async () => {
    const h = await fixture({ oldToken: true });
    const conn = h.connection();
    conn.state = 'connected';
    const revoke = jest.spyOn(conn, 'call').mockResolvedValueOnce({});
    const write = jest.spyOn(h.registry, 'write');
    const dispose = jest.spyOn(conn, 'dispose');
    await expect(h.service.remove('local')).resolves.toMatchObject({
      removed: true,
      revokedOnWorker: true,
      revokeAttempted: true,
      credentialExisted: true,
    });
    expect(revoke).toHaveBeenCalledWith('token.revokeSelf', {});
    const order = [revoke, h.removeSecret, write, dispose].map(
      (mock) => mock.mock.invocationCallOrder[0],
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect((await h.registry.read()).machines).toEqual([]);
    expect(h.data.has('remote-machine:local:token')).toBe(false);
  });

  it('disposes the connection and keeps the registry entry when credential deletion fails', async () => {
    const h = await fixture({ oldToken: true });
    const dispose = jest.spyOn(h.connection(), 'dispose');
    const write = jest.spyOn(h.registry, 'write');
    h.removeSecret.mockRejectedValueOnce(new Error('provider failed'));
    await expect(h.service.remove('local')).rejects.toMatchObject({
      code: 'MACHINE_UNREACHABLE',
    });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dispose.mock.invocationCallOrder[0]).toBeGreaterThan(
      h.removeSecret.mock.invocationCallOrder[0],
    );
    expect(write).not.toHaveBeenCalled();
    expect((await h.registry.read()).machines).toEqual([
      { machineId: 'local', alias: 'host' },
    ]);
    expect(h.data.has('remote-machine:local:token')).toBe(true);
  });

  it('leaves an unpaired entry if the registry write fails after token deletion', async () => {
    const h = await fixture({ oldToken: true });
    const conn = h.connection();
    const dispose = jest.spyOn(conn, 'dispose');
    jest
      .spyOn(h.registry, 'write')
      .mockRejectedValueOnce(new Error('disk failed'));
    await expect(h.service.remove('local')).rejects.toMatchObject({
      code: 'MACHINE_UNREACHABLE',
    });
    expect(h.data.has('remote-machine:local:token')).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    expect((await h.registry.read()).machines).toHaveLength(1);
    await expect(h.service.list()).resolves.toMatchObject({
      machines: [{ machineId: 'local', state: 'unpaired' }],
    });
    expect(h.connection()).toBe(conn);
    await expect(h.service.remove('local')).resolves.toMatchObject({
      removed: true,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('serializes add and offline removal while deleting local credentials', async () => {
    const h = await fixture({ oldToken: true });
    const started = latch();
    const release = latch();
    h.removeSecret.mockImplementationOnce(async (key) => {
      started.resolve();
      await release.promise;
      h.data.delete(key);
    });
    const removal = h.service.remove('local');
    await started.promise;
    const add = h.service.add('other');
    release.resolve();
    await expect(removal).resolves.toMatchObject({
      removed: true,
      credentialExisted: true,
      revokeAttempted: false,
      revokedOnWorker: false,
    });
    const { machine } = await add;
    expect((await h.registry.read()).machines).toEqual([
      { machineId: machine.machineId, alias: 'other' },
    ]);
    expect(h.data.has('remote-machine:local:token')).toBe(false);
  });

  it('finishes plain local removal after a five-second worker revoke timeout', async () => {
    const h = await fixture({ oldToken: true });
    const conn = h.connection();
    conn.state = 'connected';
    const started = latch();
    const release = latch();
    const revoke = jest.spyOn(conn, 'call').mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return {};
    });
    const dispose = jest.spyOn(conn, 'dispose');
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const removal = h.service.remove('local');
      await started.promise;
      await jest.advanceTimersByTimeAsync(4_999);
      expect(h.removeSecret).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await expect(removal).resolves.toMatchObject({
        removed: true,
        credentialExisted: true,
        revokeAttempted: true,
        revokedOnWorker: false,
        cleanup: { status: 'not-needed' },
      });
      expect(revoke).toHaveBeenCalledWith('token.revokeSelf', {});
      expect(h.removeSecret).toHaveBeenCalledWith('remote-machine:local:token');
      expect(dispose).toHaveBeenCalledTimes(1);
      expect((await h.registry.read()).machines).toEqual([]);
      expect(h.cleanup).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      jest.useRealTimers();
    }
  });
});

describe('profile RPC service contracts', () => {
  const target = { machineId: 'local', revision: 0 };
  const confirmProfile = {
    preset: 'remote-vps',
    overrides: {},
  } satisfies MachineSecurityProfile;
  const pasteProfile = {
    preset: 'strict',
    overrides: {},
  } satisfies MachineSecurityProfile;

  async function withLanAutoPin() {
    const trust = new SshHostTrust(root, undefined, async (executable) => ({
      status: 'exited',
      code: 0,
      stdout:
        executable === 'ssh-keyscan'
          ? `${endpoint.host} ${tunnelKey.publicKey}\n`
          : `hostname ${endpoint.host}\nport 22\nuser ${endpoint.user}\n`,
      stderr: '',
    }));
    const request = {
      scope: 'machine:local',
      revision: 0,
      alias: endpoint.alias,
      policy: 'auto-pin',
    } as const;
    const { observationId } = await trust.observe(request);
    await trust.confirm(request, observationId, { kind: 'auto-pin' });
    const { pin: lanPin } = await trust.useApproved(
      request,
      observationId,
      async () => ({ status: 'verified', value: undefined }),
    );
    return fixture({
      record: { profile: lan, pin: lanPin },
      hostTrust: trust,
      entries: [
        { machineId: 'local', alias: endpoint.alias },
        { machineId: 'other', alias: 'other' },
      ],
    });
  }

  it('requires proposed Remote confirmation after a LAN auto-pin and refreshes connection requirements', async () => {
    const { service, security, connection, verifyWorkerHost } =
      await withLanAutoPin();
    const current = connection();
    const obsolete = current.snapshot;
    await expect(
      service.saveProfile('local', 0, confirmProfile),
    ).rejects.toMatchObject({
      reason: 'confirmation-required',
    });

    const { observationId } = await service.hostKeyObserve({
      ...target,
      proposedProfile: confirmProfile,
    });
    await expect(
      service.saveProfile('local', 0, confirmProfile, observationId),
    ).resolves.toMatchObject({
      machine: { security: { profile: confirmProfile, revision: 1 } },
    });
    await expect(security.read('local')).resolves.toMatchObject({
      profile: confirmProfile,
      pin: { verifiedBy: 'confirm' },
    });
    expect(verifyWorkerHost).toHaveBeenCalledWith(
      expect.objectContaining({
        invocation: expect.objectContaining({
          args: expect.arrayContaining(['StrictHostKeyChecking=yes']),
        }),
      }),
      '1',
      expect.any(AbortSignal),
    );
    expect(current.requirementsChanged).toHaveBeenCalledTimes(1);
    await expect(
      obsolete.prepareTransport(new AbortController().signal),
    ).rejects.toThrow('stale');
  });

  it('requires a fresh matching paste for a Strict change and retires a mismatch', async () => {
    const { service, security, verifyWorkerHost } = await withLanAutoPin();
    const proposed = { ...target, proposedProfile: pasteProfile };
    const withoutPaste = await service.hostKeyObserve(proposed);
    await expect(
      service.saveProfile('local', 0, pasteProfile, withoutPaste.observationId),
    ).rejects.toMatchObject({ reason: 'confirmation-required' });

    const { observationId, fingerprint } =
      await service.hostKeyObserve(proposed);
    await expect(
      service.saveProfile(
        'local',
        0,
        pasteProfile,
        observationId,
        pin.fingerprint,
      ),
    ).rejects.toMatchObject({ reason: 'fingerprint-mismatch' });
    await expect(
      service.saveProfile('local', 0, pasteProfile, observationId, fingerprint),
    ).rejects.toMatchObject({ reason: 'stale' });
    await expect(security.read('local')).resolves.toMatchObject({
      profile: lan,
      pin: { verifiedBy: 'auto-pin' },
    });
    expect(verifyWorkerHost).not.toHaveBeenCalled();

    const fresh = await service.hostKeyObserve(proposed);
    await expect(
      service.saveProfile(
        'local',
        0,
        pasteProfile,
        fresh.observationId,
        ` ${fingerprint}\n`,
      ),
    ).resolves.toMatchObject({
      machine: { security: { profile: pasteProfile, revision: 1 } },
    });
    await expect(security.read('local')).resolves.toMatchObject({
      profile: pasteProfile,
      pin: { fingerprint, verifiedBy: 'paste' },
    });
  });

  it('rejects a saved-policy observation for a profile apply that changes the policy', async () => {
    const { service, verifyWorkerHost } = await withLanAutoPin();
    const { observationId } = await service.hostKeyObserve(target);
    await expect(
      service.saveProfile('local', 0, confirmProfile, observationId),
    ).rejects.toMatchObject({ reason: 'stale' });
    expect(verifyWorkerHost).not.toHaveBeenCalled();
  });

  it('retires a same-key re-read and binds the new observation to its machine revision', async () => {
    const { service, verifyWorkerHost } = await withLanAutoPin();
    const proposed = { ...target, proposedProfile: confirmProfile };
    const previous = await service.hostKeyObserve(proposed);
    const current = await service.hostKeyObserve(proposed);
    expect(current.fingerprint).toBe(previous.fingerprint);
    expect(current.observationId).not.toBe(previous.observationId);
    await expect(
      service.saveProfile('local', 0, confirmProfile, previous.observationId),
    ).rejects.toMatchObject({ reason: 'stale' });
    await expect(
      service.saveProfile('other', 0, confirmProfile, current.observationId),
    ).rejects.toMatchObject({ reason: 'stale' });
    await service.saveProfile('local', 0, lan);
    await expect(
      service.saveProfile('local', 1, confirmProfile, current.observationId),
    ).rejects.toMatchObject({ reason: 'stale' });
    expect(verifyWorkerHost).not.toHaveBeenCalled();
  });

  it('checks ownership and the revision before issuing remote cleanup', async () => {
    const h = await fixture({ record: { profile: lan, pin, tunnelKey } });
    await expect(
      h.service.tunnelCleanup(
        { machineId: 'local', revision: 1 },
        tunnelKey.operationId,
      ),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    await expect(
      h.service.tunnelCleanup({ machineId: 'local', revision: 0 }, 'foreign'),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    expect(h.cleanup).not.toHaveBeenCalled();
    await expect(
      h.service.tunnelCleanup(
        { machineId: 'local', revision: 0 },
        tunnelKey.operationId,
      ),
    ).resolves.toEqual({ status: 'removed' });
    expect(h.cleanup).toHaveBeenCalledWith({
      machineId: 'local',
      operationId: tunnelKey.operationId,
      invocation,
    });
  });

  it('binds staged cleanup to its draft and rejects the same operation on a sibling', async () => {
    const h = await fixture();
    const draft = await h.service.draftCreate({
      alias: 'host',
      machineId: 'local',
      profile: remote,
    });
    const sibling = await h.service.draftCreate({
      alias: 'host',
      machineId: 'local',
      profile: remote,
    });
    const ref = { draftId: draft.draftId, revision: draft.revision };
    await h.service.tunnelInstall(ref);
    const { revision } = await h.service.securitySettings('local');
    await expect(
      h.service.tunnelCleanup(
        { machineId: 'local', revision },
        tunnelKey.operationId,
      ),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    await expect(
      h.service.tunnelCleanup(
        {
          draftId: sibling.draftId,
          revision: sibling.revision,
        },
        tunnelKey.operationId,
      ),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    expect(h.cleanup).not.toHaveBeenCalled();
    await expect(
      h.service.tunnelCleanup(ref, tunnelKey.operationId),
    ).resolves.toEqual({ status: 'removed' });
  });

  it('permits orphan cleanup only for the exact retained operation after local removal', async () => {
    const h = await fixture({ record: { profile: lan, pin, tunnelKey } });
    const target = { machineId: 'local', orphaned: true } as const;
    await expect(
      h.service.tunnelCleanup(target, tunnelKey.operationId),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    await h.service.remove('local', 'local-only', 0);
    expect(h.cleanup).not.toHaveBeenCalled();
    await expect(
      h.service.tunnelCleanup(target, 'foreign'),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
    expect(h.cleanup).not.toHaveBeenCalled();
    await expect(
      h.service.tunnelCleanup(target, tunnelKey.operationId),
    ).resolves.toEqual({ status: 'removed' });
  });

  it('preflights the current draft profile and never reads the credential', async () => {
    const h = await fixture({ oldToken: true, inspectStorage: true });
    const draft = await h.service.draftCreate({
      machineId: 'local',
      alias: 'host',
      profile: { preset: 'strict', overrides: {} },
    });
    const readCount = h.get.mock.calls.length;
    await expect(
      h.service.storagePreflight({
        draftId: draft.draftId,
        revision: draft.revision,
      }),
    ).resolves.toEqual({
      keyring: 'unknown',
      credentialStorage: 'plaintext',
      decision: 'blocked',
    });
    await expect(
      h.service.storagePreflight({ machineId: 'local', revision: 0 }),
    ).resolves.toEqual({
      keyring: 'unknown',
      credentialStorage: 'plaintext',
      decision: 'acknowledgement-required',
    });
    expect(h.get).toHaveBeenCalledTimes(readCount);
    await expect(
      h.service.storagePreflight({ draftId: draft.draftId, revision: 1 }),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
  });

  it('publishes revisioned, validated security pushes with provider protection only', async () => {
    const h = await fixture({
      oldToken: true,
      inspectStorage: true,
      protectedStorage: true,
    });
    const stateBroadcast = latch();
    h.broadcastMessage.mockImplementation(async (type, payload) => {
      if (
        type === MESSAGE_TYPES.MACHINES_STATE &&
        MachinesSecurityStatePayloadSchema.safeParse(payload).data?.security
          .revision === 1
      )
        stateBroadcast.resolve();
    });
    const result = await h.service.saveProfile('local', 0, remote);
    await stateBroadcast.promise;
    const pushes = h.broadcastMessage.mock.calls.filter(
      ([type]) => type === MESSAGE_TYPES.MACHINES_STATE,
    );
    expect(pushes.length).toBeGreaterThan(0);
    for (const [, payload] of pushes)
      expect(
        MachinesSecurityStatePayloadSchema.safeParse(payload).success,
      ).toBe(true);
    expect(result.machine.security).toMatchObject({
      revision: 1,
      keyring: 'available',
      credentialStorage: 'keyring',
    });
    expect(JSON.stringify(pushes)).not.toMatch(
      /prior-secret|privateKey|stderr|test-pin/,
    );
  });

  it('reports typed cleanup and deletion failures without remote credential operations', async () => {
    const h = await fixture({
      record: { profile: lan, pin, pendingCleanup: tunnelKey },
    });
    await expect(
      h.service.pairViaSsh('local', pairOptions),
    ).rejects.toMatchObject({ failure: { reason: 'cleanup-pending' } });
    expect(h.operator).not.toHaveBeenCalled();
    h.cleanup.mockResolvedValueOnce({
      status: 'pending',
      reason: 'ssh-unreachable',
      operationId: tunnelKey.operationId,
    });
    await expect(
      h.service.remove('local', 'standard', 0),
    ).rejects.toMatchObject({
      failure: {
        reason: 'tunnel-cleanup-pending',
        cleanup: { status: 'pending', operationId: tunnelKey.operationId },
      },
    });
    h.removeSecret.mockRejectedValueOnce(new Error('raw provider error'));
    const { revision } = await h.service.securitySettings('local');
    await expect(
      h.service.remove('local', 'local-only', revision),
    ).rejects.toMatchObject({
      failure: { reason: 'local-delete-failed' },
    });
    await h.service.list();
    expect(
      (await h.service.securitySettings('local')).revision,
    ).toBeGreaterThan(revision);
    await expect(
      h.service.remove('local', 'local-only', revision),
    ).rejects.toMatchObject({ failure: { reason: 'stale' } });
  });
});
