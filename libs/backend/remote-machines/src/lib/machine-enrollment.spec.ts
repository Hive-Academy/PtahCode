import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEvent,
  type ISecretStorage,
  type SecretChangeEvent,
} from '@ptah-extension/platform-core';
import { WorkerClientError } from '@ptah-extension/worker-protocol';
import {
  MachineEnrollment,
  type FinalizeMachineEnrollment,
  type MachineEnrollmentRequest,
} from './machine-enrollment';
import { MachineRegistry } from './machine-registry';
import { MachineSecurityStore } from './machine-security-store';
import { MachineTokenStore } from './machine-token-store';
import type { PinnedSshInvocation } from './ssh-host-trust';
import * as workerCommands from './ssh-worker-commands';

const machineId = 'machine-1';
const workerMachineId = 'worker-1';
const first = 'ws_0123456789ab';
const second = 'ws_abcdef012345';
const extra = 'ws_000000000000';
const code = 'ABCD1234';
const token = 'synthetic-bearer-for-test';
const tokenId = 'ABCDEFGHIJKM';
const legacyKey = 'remote-machine:machine-1:token';
const previousSlot = 'previous-slot';
const previousKey = 'remote-machine-pending:machine-1:previous-slot';
const selected = { mode: 'selected', workspaceIds: [first, second] } as const;
const operator: PinnedSshInvocation = {
  route: {
    alias: 'worker',
    host: 'worker.test',
    user: 'operator',
    port: 22,
    proxyJump: null,
  },
  knownHostsFile: '/test/known_hosts',
  hostKeyAlias: 'ptah-pin',
  args: ['-o', 'StrictHostKeyChecking=yes'],
};

const inventory = (...ids: string[]) =>
  ids.map((workspaceId) => ({ workspaceId, name: 'Workspace', path: '/work' }));

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'machine-enrollment-'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  await fs.rm(dir, { recursive: true, force: true });
});

async function setup() {
  const security = new MachineSecurityStore(join(dir, 'machine-security.json'));
  await security.update(machineId, () => ({
    profile: { preset: 'trusted-lan', overrides: {} },
    credential: { committedSlot: previousSlot },
  }));
  const registry = new MachineRegistry(join(dir, 'remote-machines.json'));
  await registry.write({
    machines: [{ machineId, alias: operator.route.alias }],
  });

  const values = new Map([
    [legacyKey, 'legacy-bearer'],
    [previousKey, 'previous-bearer'],
  ]);
  const [onDidChange] = createEvent<SecretChangeEvent>();
  const getStorageBackend = jest.fn<
    ReturnType<NonNullable<ISecretStorage['getStorageBackend']>>,
    []
  >(() => 'protected');
  const storeProtected = jest.fn(async (key: string, value: string) => {
    values.set(key, value);
  });
  const store = jest.fn(storeProtected);
  const remove = jest.fn(async (key: string) => {
    values.delete(key);
  });
  const tokens = new MachineTokenStore({
    onDidChange,
    getStorageBackend,
    get: async (key) => values.get(key),
    store,
    storeProtected,
    delete: remove,
  });
  const run = jest
    .spyOn(workerCommands, 'runSshWorkerCommand')
    .mockImplementation(async (_operator, command) =>
      command === 'pair'
        ? { code: 'ABCD-1234', expiresAt: 10, workspaces: [] }
        : inventory(second, first),
    );
  const enrollment = new MachineEnrollment(tokens, security);
  const paired = {
    token,
    tokenId,
    workerMachineId,
    grant: { machineId: workerMachineId, workspaceIds: [second, first] },
  };
  let clientOpen = false;
  const revoke = jest.fn(async () => {
    if (!clientOpen) throw new Error('Client closed');
  });
  const exchange = jest.fn(
    async (_code: string, finalize: FinalizeMachineEnrollment) => {
      clientOpen = true;
      try {
        await finalize(paired, revoke);
        return paired;
      } finally {
        clientOpen = false;
      }
    },
  );
  const isCurrent = jest.fn(() => true);
  const writeWorkerIdentity = jest.fn(async (id: string) => {
    if (!clientOpen) throw new Error('Client closed');
    const before = await registry.read();
    await registry.write({
      machines: before.machines.map((row) => ({ ...row, workerMachineId: id })),
    });
    return () => registry.write(before);
  });
  const request: MachineEnrollmentRequest = {
    machineId,
    effective: {
      workspaceScope: 'all-allowed',
      tokenStorage: 'keyring-required',
    },
    selection: {
      mode: selected.mode,
      workspaceIds: [...selected.workspaceIds],
    },
    method: { kind: 'manual', code: 'abcd-1234' },
    exchange,
    isCurrent,
    writeWorkerIdentity,
  };

  return {
    enrollment,
    request,
    registry,
    security,
    values,
    getStorageBackend,
    storeProtected,
    store,
    remove,
    run,
    paired,
    exchange,
    isCurrent,
    revoke,
    writeWorkerIdentity,
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
type Outcome = Awaited<ReturnType<MachineEnrollment['enroll']>>;

function expectSafe(outcome: Outcome) {
  expect(JSON.stringify(outcome)).not.toContain(token);
  expect(JSON.stringify(outcome)).not.toContain(code);
}

async function expectPreviousCredential(fixture: Fixture) {
  const { values, security } = fixture;
  expect(values.get(legacyKey)).toBe('legacy-bearer');
  expect(values.get(previousKey)).toBe('previous-bearer');
  await expect(security.read(machineId)).resolves.toHaveProperty(
    'credential.committedSlot',
    previousSlot,
  );
}

function all(request: MachineEnrollmentRequest): MachineEnrollmentRequest {
  return {
    ...request,
    operator,
    selection: {
      mode: 'all',
      inventoryId: 'inventory-1',
      workspaceIds: [first, second],
    },
  };
}

it.each(['manual', 'ssh'] as const)(
  'commits the same exact grant through %s enrollment',
  async (method) => {
    const f = await setup();
    const request =
      method === 'ssh'
        ? { ...f.request, operator, method: { kind: 'ssh' as const } }
        : f.request;

    const result = await f.enrollment.enroll(request);

    expect(result).toMatchObject({
      status: 'paired',
      workerMachineId,
      workspaceIds: [first, second],
    });
    if (result.status !== 'paired')
      throw new Error('Expected successful enrollment');
    expect(result.slotId).not.toBe(previousSlot);
    expect(
      f.values.get('remote-machine-pending:machine-1:' + result.slotId),
    ).toBe(token);
    await expect(f.security.read(machineId)).resolves.toMatchObject({
      credential: { committedSlot: result.slotId },
    });
    expect(
      (await f.security.read(machineId))?.credential?.pending,
    ).toBeUndefined();
    await expect(f.registry.read()).resolves.toMatchObject({
      machines: [{ workerMachineId }],
    });
    expect(f.exchange).toHaveBeenCalledWith(code, expect.any(Function));
    expect(f.revoke).not.toHaveBeenCalled();
    expectSafe(result);
    expect(await fs.readFile(f.security.path, 'utf8')).not.toContain(token);

    if (method === 'ssh') {
      expect(f.run).toHaveBeenCalledWith(operator, 'pair', {
        workspaces: [first, second],
        ttlSeconds: 600,
      });
    } else {
      expect(f.run).not.toHaveBeenCalled();
    }
  },
);

it.each([
  undefined,
  { mode: 'selected', workspaceIds: [] },
  { mode: 'selected', workspaceIds: ['/work/project'] },
  { mode: 'selected', workspaceIds: ['ws_ABCDEF012345'] },
  { mode: 'selected', workspaceIds: [first, first] },
])(
  'rejects missing or noncanonical intent before contacting the worker (%j)',
  async (selection) => {
    const f = await setup();
    await expect(
      f.enrollment.enroll({
        ...f.request,
        selection: selection as MachineEnrollmentRequest['selection'],
      }),
    ).resolves.toEqual({ status: 'invalid-selection' });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.exchange).not.toHaveBeenCalled();
  },
);

it('leaves manual selected enrollment available without an operator login', async () => {
  const f = await setup();
  f.run.mockRejectedValue(
    new workerCommands.SshWorkerCommandError('operator-unavailable', token),
  );

  await expect(
    f.enrollment.enroll({ ...f.request, operator, method: { kind: 'ssh' } }),
  ).resolves.toEqual({ status: 'operator-unavailable' });
  expect(f.exchange).not.toHaveBeenCalled();

  await expect(
    f.enrollment.enroll({ ...all(f.request), operator: undefined }),
  ).resolves.toEqual({ status: 'operator-unavailable' });
  await expect(f.enrollment.enroll(f.request)).resolves.toMatchObject({
    status: 'paired',
  });
});

it('requires renewed trust when SSH host verification fails during enrollment', async () => {
  const f = await setup();
  f.run.mockRejectedValue(
    new workerCommands.SshWorkerCommandError('trust-required', 'SSH diagnostic'),
  );
  await expect(
    f.enrollment.enroll({ ...f.request, operator, method: { kind: 'ssh' } }),
  ).resolves.toEqual({ status: 'trust-required' });
  expect(f.exchange).not.toHaveBeenCalled();
});

it('revalidates explicit All before exchange and again while the client is open', async () => {
  const f = await setup();
  await expect(f.enrollment.enroll(all(f.request))).resolves.toMatchObject({
    status: 'paired',
  });
  expect(f.run.mock.calls).toEqual([
    [operator, 'workspace-list'],
    [operator, 'workspace-list'],
  ]);
  expect(f.run.mock.invocationCallOrder[0]).toBeLessThan(
    f.exchange.mock.invocationCallOrder[0],
  );
  expect(f.run.mock.invocationCallOrder[1]).toBeGreaterThan(
    f.exchange.mock.invocationCallOrder[0],
  );
  expect(f.run.mock.invocationCallOrder[1]).toBeLessThan(
    f.storeProtected.mock.invocationCallOrder[0],
  );
});

it.each([[first], [first, second, extra]])(
  'requires reconfirmation if All changed before exchange (%j)',
  async (...ids) => {
    const f = await setup();
    f.run.mockResolvedValueOnce(inventory(...ids));
    await expect(f.enrollment.enroll(all(f.request))).resolves.toEqual({
      status: 'inventory-changed',
    });
    expect(f.exchange).not.toHaveBeenCalled();
  },
);

it.each([[first], [first, second, extra]])(
  'revokes if All changed during exchange (%j)',
  async (...ids) => {
    const f = await setup();
    f.run
      .mockResolvedValueOnce(inventory(first, second))
      .mockResolvedValueOnce(inventory(...ids));
    await expect(f.enrollment.enroll(all(f.request))).resolves.toEqual({
      status: 'inventory-changed',
      compensation: {
        remoteRevocation: { status: 'revoked', tokenId },
        localCleanup: 'not-needed',
      },
    });
    expect(f.storeProtected).not.toHaveBeenCalled();
    await expectPreviousCredential(f);
  },
);

it('blocks All when the effective profile requires selected scope', async () => {
  const f = await setup();
  const request = all(f.request);
  await expect(
    f.enrollment.enroll({
      ...request,
      effective: { ...request.effective, workspaceScope: 'selected' },
    }),
  ).resolves.toEqual({ status: 'invalid-selection' });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.exchange).not.toHaveBeenCalled();
});

it.each([
  { actual: [first, second, extra], display: [first, second, extra] },
  { actual: [first], display: [first] },
  { actual: [first, second, second], display: [first, second] },
  { actual: [first, token], display: [first] },
])(
  'rejects a manual grant that differs from the selection (%j)',
  async ({ actual, display }) => {
    const f = await setup();
    f.paired.grant.workspaceIds = actual;
    const result = await f.enrollment.enroll(f.request);
    expect(result).toEqual({
      status: 'rejected-grant',
      reason: 'workspace-mismatch',
      expectedWorkspaceIds: [first, second],
      grantedWorkspaceIds: display,
      compensation: {
        remoteRevocation: { status: 'revoked', tokenId },
        localCleanup: 'not-needed',
      },
    });
    expectSafe(result);
    expect(f.revoke).toHaveBeenCalledTimes(1);
    expect(f.storeProtected).not.toHaveBeenCalled();
    expect(f.writeWorkerIdentity).not.toHaveBeenCalled();
    await expectPreviousCredential(f);
  },
);

it.each(['hello', 'grant'])(
  'rejects worker identity mismatch against %s',
  async (source) => {
    const f = await setup();
    if (source === 'grant') f.paired.grant.machineId = 'other-grant-worker';
    const result = await f.enrollment.enroll({
      ...f.request,
      expectedWorkerMachineId:
        source === 'hello' ? 'previous-worker' : workerMachineId,
    });
    expect(result).toMatchObject({
      status: 'rejected-grant',
      reason: 'worker-mismatch',
      compensation: {
        remoteRevocation: { status: 'revoked', tokenId },
        localCleanup: 'not-needed',
      },
    });
    expect(f.storeProtected).not.toHaveBeenCalled();
  },
);

it('preflights required storage before code generation and again before exchange', async () => {
  const f = await setup();
  const request = { ...f.request, operator, method: { kind: 'ssh' as const } };
  f.getStorageBackend.mockReturnValue('basic_text');
  await expect(f.enrollment.enroll(request)).resolves.toEqual({
    status: 'storage-blocked',
  });
  expect(f.run).not.toHaveBeenCalled();

  f.getStorageBackend.mockReturnValueOnce('protected');
  await expect(f.enrollment.enroll(request)).resolves.toEqual({
    status: 'storage-blocked',
  });
  expect(f.run).toHaveBeenCalledTimes(1);
  expect(f.exchange).not.toHaveBeenCalled();
});

it('requires affirmative plaintext acknowledgment for preferred storage', async () => {
  const f = await setup();
  f.getStorageBackend.mockReturnValue('basic_text');
  const request = {
    ...f.request,
    effective: {
      ...f.request.effective,
      tokenStorage: 'keyring-preferred' as const,
    },
  };
  await expect(f.enrollment.enroll(request)).resolves.toEqual({
    status: 'acknowledgment-required',
  });
  expect(f.exchange).not.toHaveBeenCalled();
  await expect(
    f.enrollment.enroll({ ...request, acknowledgePlaintext: true }),
  ).resolves.toMatchObject({ status: 'paired' });
  expect(f.store).toHaveBeenCalledTimes(1);
});

it('blocks issuance when a live operation already owns the machine', async () => {
  const f = await setup();
  let finish!: () => void;
  let start!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const exchange = f.exchange.getMockImplementation()!;
  f.exchange.mockImplementationOnce(async (...args) => {
    start();
    await held;
    return exchange(...args);
  });

  const firstAttempt = f.enrollment.enroll(f.request);
  await started;
  try {
    await expect(f.enrollment.enroll(f.request)).resolves.toEqual({
      status: 'busy',
    });
  } finally {
    finish();
  }
  await expect(firstAttempt).resolves.toMatchObject({ status: 'paired' });
  expect(f.exchange).toHaveBeenCalledTimes(1);
});

it('compensates when a requirement revision changes during staging', async () => {
  const f = await setup();
  f.storeProtected.mockImplementationOnce(async (key, value) => {
    f.values.set(key, value);
    f.isCurrent.mockReturnValue(false);
  });
  await expect(f.enrollment.enroll(f.request)).resolves.toEqual({
    status: 'stale',
    compensation: {
      remoteRevocation: { status: 'revoked', tokenId },
      localCleanup: 'removed',
    },
  });
  expect(f.writeWorkerIdentity).not.toHaveBeenCalled();
  await expectPreviousCredential(f);
});

it('checks the storage backend again at the staged write after exchange', async () => {
  const f = await setup();
  f.getStorageBackend
    .mockReturnValueOnce('protected')
    .mockReturnValueOnce('protected')
    .mockReturnValue('unknown');
  await expect(f.enrollment.enroll(f.request)).resolves.toEqual({
    status: 'commit-failed',
    compensation: {
      remoteRevocation: { status: 'revoked', tokenId },
      localCleanup: 'removed',
    },
  });
  expect(f.storeProtected).not.toHaveBeenCalled();
  expect(f.store).not.toHaveBeenCalled();
  await expectPreviousCredential(f);
});

it.each(['secret', 'registry', 'security'] as const)(
  'cleans up both sides after a %s write failure',
  async (failure) => {
    const f = await setup();
    if (failure === 'secret') {
      f.storeProtected.mockImplementationOnce(async (key, value) => {
        f.values.set(key, value);
        throw new Error(token);
      });
    } else if (failure === 'registry') {
      jest.spyOn(f.registry, 'write').mockRejectedValueOnce(new Error(token));
    } else {
      jest
        .spyOn(f.security, 'commitCredential')
        .mockRejectedValueOnce(new Error(token));
    }

    const result = await f.enrollment.enroll(f.request);
    expect(result).toEqual({
      status: 'commit-failed',
      compensation: {
        remoteRevocation: { status: 'revoked', tokenId },
        localCleanup: 'removed',
      },
    });
    expectSafe(result);
    const [[stagedKey]] = f.storeProtected.mock.calls;
    expect(f.remove).toHaveBeenCalledWith(stagedKey);
    expect(f.values.has(stagedKey)).toBe(false);
    expect(
      (await f.security.read(machineId))?.credential?.pending,
    ).toBeUndefined();
    expect(
      (await f.registry.read()).machines[0].workerMachineId,
    ).toBeUndefined();
    await expectPreviousCredential(f);
  },
);

it.each([false, true])(
  'reports remote revoke failure independently of local failure (%j)',
  async (localFails) => {
    const f = await setup();
    jest
      .spyOn(f.security, 'commitCredential')
      .mockRejectedValueOnce(new Error(token));
    f.revoke.mockRejectedValueOnce(new Error(code));
    if (localFails) f.remove.mockRejectedValueOnce(new Error(token));

    const result = await f.enrollment.enroll(f.request);

    expect(result).toEqual({
      status: 'commit-failed',
      compensation: {
        remoteRevocation: { status: 'cleanup-failed', tokenId },
        localCleanup: localFails ? 'failed' : 'removed',
      },
    });
    expectSafe(result);
    await expectPreviousCredential(f);
    if (localFails) {
      expect(
        (await f.security.read(machineId))?.credential?.pending,
      ).toMatchObject({ issuedId: tokenId });
      await expect(f.enrollment.enroll(f.request)).resolves.toEqual({
        status: 'cleanup-pending',
      });
      expect(f.exchange).toHaveBeenCalledTimes(1);
    } else {
      expect(
        (await f.security.read(machineId))?.credential?.pending,
      ).toBeUndefined();
    }
  },
);

it('reports a failed revoke with the issued ID even when the rejected grant acquired no local slot', async () => {
  const f = await setup();
  f.paired.grant.workspaceIds.push(extra);
  f.revoke.mockRejectedValueOnce(new Error(token));
  const result = await f.enrollment.enroll(f.request);
  expect(result).toMatchObject({
    status: 'rejected-grant',
    compensation: {
      remoteRevocation: { status: 'cleanup-failed', tokenId },
      localCleanup: 'not-needed',
    },
  });
  expectSafe(result);
});

it('bounds same-client revoke and reports its timeout with the issued ID', async () => {
  const f = await setup();
  f.paired.grant.workspaceIds.push(extra);
  jest.useFakeTimers();
  let started!: () => void;
  const revoking = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.revoke.mockImplementationOnce(async () => {
    started();
    await new Promise<void>(() => undefined);
  });
  const result = f.enrollment.enroll(f.request);
  await revoking;
  await jest.advanceTimersByTimeAsync(5000);
  await expect(result).resolves.toMatchObject({
    status: 'rejected-grant',
    compensation: {
      remoteRevocation: { status: 'cleanup-failed', tokenId },
      localCleanup: 'not-needed',
    },
  });
  expect(jest.getTimerCount()).toBe(0);
});

it('reports a lost exchange reply as unknown without inventing an issued ID', async () => {
  const f = await setup();
  f.exchange.mockRejectedValueOnce(new WorkerClientError('CONNECTION_CLOSED'));
  const result = await f.enrollment.enroll(f.request);
  expect(result).toEqual({
    status: 'exchange-unknown',
    compensation: {
      remoteRevocation: { status: 'unknown' },
      localCleanup: 'not-needed',
    },
  });
  expectSafe(result);
  expect(f.revoke).not.toHaveBeenCalled();
  expect(f.storeProtected).not.toHaveBeenCalled();
  await expectPreviousCredential(f);
});

it('distinguishes an explicit worker rejection from a lost exchange reply', async () => {
  const f = await setup();
  f.exchange.mockRejectedValueOnce(new WorkerClientError('PAIRING_REJECTED'));
  await expect(f.enrollment.enroll(f.request)).resolves.toEqual({
    status: 'code-rejected',
  });
});
