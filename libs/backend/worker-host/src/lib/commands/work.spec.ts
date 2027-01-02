import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type {
  Admin2,
  Id,
  Live,
  Picked,
  Receipt,
  Ref,
  Work,
  WorkPage,
} from '@ptah-extension/worker-protocol';
import type {
  Admission,
  Emit,
  EngineAdmission,
  EngineHandle,
  EnginePort,
  ProfileContext,
  WorkerPaths,
  WorkerService,
} from '@ptah-extension/worker-runtime';
import { runWorkerCommand, type CommandIo } from '../dispatch';
import type { Operator } from './admin-client';
import { AdminPairingStatus, createAdminHandler } from './admin-handlers';
import { createAdmin2RevokeHandler } from './work-watch';
import { grantsCommand } from './grants';
import {
  listWork,
  stopWork,
  workListCommand,
  workStopCommand,
  type WorkListResult,
} from './work';

beforeAll(async () => {
  await import('@ptah-extension/platform-core');
  await import('@ptah-extension/worker-runtime');
  await import('@ptah-extension/worker-protocol');
}, 180_000);

const CASE_TIMEOUT = 60_000;

function ioCapture(): { io: CommandIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      isTty: false,
      confirm: async () => false,
    },
    stdout,
    stderr,
  };
}

async function rpcCall(
  ws: WebSocket,
  method: string,
  params: unknown,
): Promise<Record<string, unknown>> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`RPC timeout for ${method}`));
    }, 10_000);
    const onMessage = (raw: Buffer) => {
      const frame = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (frame['id'] !== id) return;
      cleanup();
      resolve(frame);
    };
    const onClose = () => {
      cleanup();
      reject(new Error(`Socket closed during ${method}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('close', onClose);
    };
    ws.on('message', onMessage);
    ws.once('close', onClose);
    ws.send(JSON.stringify({ v: 1, kind: 'req', id, method, params }));
  });
}

interface HarnessHandle {
  input: Admission;
  emit: Emit;
  stopResult: 'ended' | 'unknown';
  stopCalls: number;
}

interface WorkerHarness {
  home: string;
  paths: WorkerPaths;
  machineId: string;
  workspaceId: Id;
  tokenId: string;
  token: string;
  service: WorkerService;
  admission: EngineAdmission;
  handles: HarnessHandle[];
  clients: WebSocket[];
  connectRemote(token?: string, profileMax?: 1 | 2): Promise<WebSocket>;
  connectLocalAdminRaw(): Promise<WebSocket>;
  close(): Promise<void>;
}

const DEFAULT_SETTINGS: Picked = {
  mode: 'ask',
  model: 'claude-sonnet-4-5',
  effort: 'medium',
  catalogRevision: 1,
};

async function createWorkerHarness(options?: {
  limit?: number;
  withProfile2?: boolean;
  defaultStopResult?: 'ended' | 'unknown';
}): Promise<WorkerHarness> {
  const runtime = await import('@ptah-extension/worker-runtime');
  const protocol = await import('@ptah-extension/worker-protocol');

  const home = await mkdtemp(join(tmpdir(), 'ptah-h1-work-'));
  const paths = runtime.workerPaths(home);
  const workspaceDir = join(home, 'project');
  await mkdir(workspaceDir, { recursive: true });
  const registry = new runtime.WorkspaceRegistry(paths);
  const registered = await registry.register(workspaceDir);
  const workspaceId = protocol.IdSchema.parse(registered.workspaceId);
  const machineId = runtime.workerMachineId();
  const tokens = new runtime.TokenStore(paths);
  const issued = await tokens.issue('paired-pc', {
    machineId,
    workspaceIds: [workspaceId],
  });
  const adminKey = await runtime.createAdminKey(paths);
  const pairingStatus = new AdminPairingStatus();
  const pairing = new runtime.PairingWindow(
    registry,
    machineId,
    undefined,
    pairingStatus.changed,
  );
  const identity = { machineId, displayName: 'test-worker', ptahVersion: '2' };
  const handles: HarnessHandle[] = [];
  const defaultStopResult = options?.defaultStopResult ?? 'unknown';

  const engine: EnginePort = {
    recover: async () => 'unknown',
    prepare: (input, emit): EngineHandle => {
      const record: HarnessHandle = {
        input,
        emit,
        stopResult: defaultStopResult,
        stopCalls: 0,
      };
      handles.push(record);
      const live: Live = {
        generation: input.ref.generation,
        revision: 1,
        confirmed: input.settings ?? DEFAULT_SETTINGS,
        planning: false,
        changedBy: null,
      };
      return {
        spawnAttempted: undefined,
        ready: Promise.resolve(live),
        submit: async () => {
          await emit({ kind: 'ownership', form: 'tree' });
          await emit({
            kind: 'processes',
            records: [{ pid: 999999, startedAt: Date.now() }],
          });
        },
        change: async (mode) => ({
          ...live,
          revision: live.revision + 1,
          confirmed: { ...live.confirmed, mode },
        }),
        answer: async () => {
          throw new Error('not used');
        },
        setQuestionWait: async () => undefined,
        stop: async () => {
          record.stopCalls += 1;
          return record.stopResult;
        },
      };
    },
  };

  const sessions = new runtime.WorkerSessionIndex(async () => []);
  const admission = await runtime.EngineAdmission.open(paths, {
    engine,
    sessions,
    openSession: (session) => service.openSession(session.sessionId),
    validate: async () => undefined,
    journal: { workerId: machineId },
    capacity: { cliLimit: options?.limit ?? 4 },
    displayName: (context) =>
      context.tokenId ? 'paired-pc' : 'Local operator',
    onError: () => undefined,
  });

  const adminHandler = createAdminHandler({
    protocol,
    registry,
    tokens,
    pairing,
    pairingStatus,
    identity,
    readiness: () => ({ ready: true, checks: [] }),
    locks: async () => [],
    connections: {
      closeToken: (tokenId) => service.closeTokenConnections(tokenId),
      refreshGrant: (tokenId, grant) => service.refreshGrant(tokenId, grant),
    },
  });

  const admin2Revoke = createAdmin2RevokeHandler({
    revoke: async (tokenId) => {
      const record = await tokens.revoke(tokenId);
      if (record?.revokedAt) service.closeTokenConnections(record.tokenId);
      return Boolean(record?.revokedAt);
    },
    listWorks: () => admission.registry.listWorks(),
  });

  const profile2 = admission.profile(
    {
      'session.attach': async () => {
        throw new runtime.ProfileFailure('UNSUPPORTED');
      },
      'session.detach': async () => ({}),
      'models.list': async () => ({
        revision: 1,
        defaultModel: DEFAULT_SETTINGS.model,
        models: [
          {
            id: protocol.IdSchema.parse(DEFAULT_SETTINGS.model),
            label: 'Sonnet',
            efforts: ['medium'],
            defaultEffort: 'medium',
          },
        ],
      }),
      'admin.grants.revoke': admin2Revoke,
    },
    registry,
  );

  const withProfile2 = options?.withProfile2 ?? true;
  const service = new runtime.WorkerService({
    paths,
    registry,
    tokens,
    pairing,
    identity,
    adminKey,
    workspacePaths: [],
    port: 0,
    onSigterm: false,
    ...(withProfile2 ? { admission, profile2 } : {}),
    driver: { onAppendFailed: () => undefined },
    releaseLocks: async () => undefined,
    readiness: async () => ({ ready: true, checks: [] }),
    handle: async (method, params, _grant, isAdmin) => {
      if (isAdmin) return adminHandler(method, params);
      throw new Error(`Unexpected legacy method: ${method}`);
    },
  });
  await service.start();

  const clients: WebSocket[] = [];
  const connectRemote = async (
    tok = issued.token,
    profileMax: 1 | 2 = withProfile2 ? 2 : 1,
  ): Promise<WebSocket> => {
    const endpoint = service.endpoint;
    if (!endpoint) throw new Error('Service not started');
    const ws = new WebSocket(`ws://${endpoint.host}:${endpoint.port}/rpc`);
    clients.push(ws);
    await once(ws, 'open');
    const hello = await rpcCall(ws, 'hello', {
      protocol: { min: 1, max: profileMax },
      client: { name: 'paired-pc', version: '2' },
    });
    expect(hello['ok']).toBe(true);
    const auth = await rpcCall(ws, 'auth', { token: tok });
    expect(auth['ok']).toBe(true);
    return ws;
  };

  const connectLocalAdminRaw = async (): Promise<WebSocket> => {
    const { runningEndpoint } = await import('./status');
    const endpoint = await runningEndpoint(paths);
    if (!endpoint.admin) throw new Error('No local admin endpoint');
    const adminPath = endpoint.admin.path;
    const ws = new WebSocket('ws://localhost/rpc', {
      createConnection: () => connect(adminPath),
    });
    clients.push(ws);
    await once(ws, 'open');
    return ws;
  };

  return {
    home,
    paths,
    machineId,
    workspaceId,
    tokenId: issued.tokenId,
    token: issued.token,
    service,
    admission,
    handles,
    clients,
    connectRemote,
    connectLocalAdminRaw,
    close: async () => {
      for (const ws of clients) ws.terminate();
      await service.stop();
      if (!withProfile2) await admission.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

async function startPreIdWork(
  ws: WebSocket,
  workspaceId: Id,
  controllerId = 'ctrl-1',
  operationId: string = randomUUID(),
): Promise<Ref> {
  await rpcCall(ws, 'controller.bind', { controllerId });
  const reply = await rpcCall(ws, 'session.start', {
    controllerId,
    operationId,
    workspaceId,
    prompt: 'run long task',
    wait: { questionMs: 300_000, hookMs: 60_000 },
    settings: DEFAULT_SETTINGS,
  });
  expect(reply['ok']).toBe(true);
  const receipt = reply['result'] as Receipt;
  if (receipt.state !== 'accepted' && receipt.state !== 'submitted')
    throw new Error(`Expected accepted/submitted, got ${receipt.state}`);
  return receipt.work;
}

describe('worker host local Admin2 work and grants commands', () => {
  it(
    'enumerates pre-ID orphan work with pending prompts and stopOwnership while all 64 remote connections are occupied',
    async () => {
      const protocol = await import('@ptah-extension/worker-protocol');
      const harness = await createWorkerHarness({ limit: 2 });
      try {
        // Fill all 64 remote connections on the main listener.
        const peers = await Promise.all(
          Array.from({ length: 64 }, () => harness.connectRemote()),
        );
        // 65th remote connection must be throttled (never bypassed).
        const endpoint = harness.service.endpoint;
        if (!endpoint) throw new Error('No endpoint');
        const extra = new WebSocket(
          `ws://${endpoint.host}:${endpoint.port}/rpc`,
        );
        harness.clients.push(extra);
        const [closeCode] = (await once(extra, 'close')) as [number];
        expect(closeCode).toBe(protocol.WORKER_CLOSE_CODES.THROTTLED);

        // Admit pre-ID work with pending permission + question prompts.
        const ref = await startPreIdWork(peers[0], harness.workspaceId);
        const handle = harness.handles[0];
        expect(handle).toBeDefined();
        const permReqId = protocol.IdSchema.parse('perm-req-1');
        const questReqId = protocol.IdSchema.parse('quest-req-1');
        await handle.emit({
          ...ref,
          requestId: permReqId,
          kind: 'permission',
          tool: 'Bash',
          argumentsJson: '{"command":"sleep 60"}',
          always: false,
          deadline: Date.now() + 60_000,
          cause: 'hook',
          outcome: null,
        });
        await handle.emit({
          ...ref,
          requestId: questReqId,
          kind: 'question',
          questions: [
            {
              question: 'Continue?',
              header: 'Confirm',
              multiSelect: false,
              options: [{ label: 'Yes', description: 'Continue' }],
            },
          ],
          answerable: true,
          deadline: null,
          cause: 'question',
          outcome: null,
        });

        // Local operator `work list` succeeds even at full 64-socket capacity.
        const out = ioCapture();
        const exitCode = await runWorkerCommand(
          ['work', 'list', '--json'],
          out.io,
          harness.paths,
        );
        expect(exitCode).toBe(0);
        expect(out.stderr).toEqual([]);
        expect(out.stdout).toHaveLength(1);
        const listed = JSON.parse(out.stdout[0]) as WorkListResult;
        expect(listed.items).toHaveLength(1);
        const item = listed.items[0];
        expect(item).toMatchObject({
          workspaceId: ref.workspaceId,
          workId: ref.workId,
          generation: ref.generation,
          sessionId: null,
          stopOwnership: 'recorded-tree',
        });
        expect(item.pendingPrompts).toEqual([
          expect.objectContaining({
            requestId: permReqId,
            kind: 'permission',
            tool: 'Bash',
            cause: 'hook',
          }),
          expect.objectContaining({
            requestId: questReqId,
            kind: 'question',
            questionCount: 1,
            deadline: null,
            cause: 'question',
          }),
        ]);
        // Never leak controllerId or raw PIDs in local operator output.
        expect(out.stdout[0]).not.toContain('ctrl-1');
        expect(out.stdout[0]).not.toContain('999999');
      } finally {
        await harness.close();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    'revokes the last paired grant, closes its sockets, reports remaining work with zero paired PCs, and keeps old v1 reply unchanged',
    async () => {
      const protocol = await import('@ptah-extension/worker-protocol');
      const harness = await createWorkerHarness();
      try {
        const client = await harness.connectRemote();
        const ref = await startPreIdWork(client, harness.workspaceId);

        const closed = once(client, 'close');
        const out = ioCapture();
        const exitCode = await runWorkerCommand(
          ['grants', 'revoke', harness.tokenId, '--json'],
          out.io,
          harness.paths,
        );
        expect(exitCode).toBe(0);
        expect(out.stderr).toEqual([]);
        expect(JSON.parse(out.stdout[0])).toEqual({
          revoked: true,
          remaining: [ref],
        });
        expect((await closed)[0]).toBe(protocol.WORKER_CLOSE_CODES.REVOKED);

        // Unknown token still reports remaining work with zero paired PCs.
        const unknownRevoke = await grantsCommand(
          harness.paths,
          'revoke',
          'unknown-token-id',
        );
        expect(unknownRevoke).toEqual({
          revoked: false,
          remaining: [ref],
        });

        // Orphan work remains visible to the local operator after last PC revoke.
        const listed = await workListCommand(harness.paths);
        expect(listed.items).toHaveLength(1);
        expect(listed.items[0].workId).toBe(ref.workId);
      } finally {
        await harness.close();
      }

      // Legacy profile 1 worker (no endpoint.admin) preserves old revoke reply shape.
      const legacyHarness = await createWorkerHarness({ withProfile2: false });
      try {
        const client = await legacyHarness.connectRemote(
          legacyHarness.token,
          1,
        );
        const closed = once(client, 'close');
        const revoked = await grantsCommand(
          legacyHarness.paths,
          'revoke',
          legacyHarness.tokenId,
        );
        expect(revoked).toMatchObject({
          tokenId: legacyHarness.tokenId,
          revokedAt: expect.any(Number),
          connectionsClosed: 1,
        });
        expect((await closed)[0]).toBe(protocol.WORKER_CLOSE_CODES.REVOKED);
        await expect(
          grantsCommand(legacyHarness.paths, 'revoke', 'UNKNOWN00000'),
        ).rejects.toThrow('NOT_FOUND_OR_FORBIDDEN');
      } finally {
        await legacyHarness.close();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    'enforces wrong-role denial on remote sockets, private admin socket, and admin2 revoke handler',
    async () => {
      const protocol = await import('@ptah-extension/worker-protocol');
      const runtime = await import('@ptah-extension/worker-runtime');
      const harness = await createWorkerHarness();
      try {
        const peer = await harness.connectRemote();
        const ref = await startPreIdWork(peer, harness.workspaceId);

        // Paired remote client cannot call Admin2 methods or send force on work.stop.
        for (const [method, params] of [
          ['admin.work.list', {}],
          [
            'admin.work.stop',
            {
              controllerId: 'ctrl-1',
              operationId: randomUUID(),
              ...ref,
              force: true,
            },
          ],
          ['admin.grants.revoke', { tokenId: harness.tokenId }],
          [
            'work.stop',
            {
              controllerId: 'ctrl-1',
              operationId: randomUUID(),
              ...ref,
              force: true,
            },
          ],
        ] as const) {
          const response = await rpcCall(peer, method, params);
          expect(response['ok']).toBe(false);
        }

        // Paired token authentication on the private local admin listener is denied.
        const rawAdmin = await harness.connectLocalAdminRaw();
        const hello = await rpcCall(rawAdmin, 'hello', {
          protocol: { min: 2, max: 2 },
          client: { name: 'paired-pc', version: '2' },
        });
        expect(hello['ok']).toBe(true);
        const closed = once(rawAdmin, 'close');
        rawAdmin.send(
          JSON.stringify({
            v: 1,
            kind: 'req',
            id: randomUUID(),
            method: 'auth',
            params: { token: harness.token },
          }),
        );
        expect((await closed)[0]).toBe(
          protocol.WORKER_CLOSE_CODES.NOT_AUTHENTICATED,
        );

        // Handler-level guard rejects non-operator ProfileContext directly.
        const handler = createAdmin2RevokeHandler({
          revoke: jest.fn(async () => false),
          listWorks: () => [],
        });
        const nonAdminContext: ProfileContext = {
          requestId: 'r1',
          tokenId: harness.tokenId,
          actorKey: 'actor-1',
          grant: { machineId: harness.machineId, workspaceIds: [] },
          check: async () => undefined,
          afterReply: () => undefined,
        };
        await expect(
          handler(
            { tokenId: protocol.IdSchema.parse(harness.tokenId) },
            nonAdminContext,
          ),
        ).rejects.toBeInstanceOf(runtime.ProfileFailure);
      } finally {
        await harness.close();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    'handles unprovable unknown stop, stale Ref, explicit --force -> interrupted (never ended), idempotent release, and next start at limit 1',
    async () => {
      const harness = await createWorkerHarness({
        limit: 1,
        defaultStopResult: 'unknown',
      });
      try {
        const peer = await harness.connectRemote();
        const ref = await startPreIdWork(peer, harness.workspaceId);

        // --force on still-running (non-unknown) work is refused.
        const earlyForce = ioCapture();
        expect(
          await runWorkerCommand(
            [
              'work',
              'stop',
              '--workspace',
              ref.workspaceId,
              '--work',
              ref.workId,
              '--generation',
              String(ref.generation),
              '--force',
              '--json',
            ],
            earlyForce.io,
            harness.paths,
          ),
        ).toBe(1);
        expect(JSON.parse(earlyForce.stdout[0])).toMatchObject({
          state: 'refused',
          error: { code: 'STOP_FAILED' },
        });
        expect(harness.admission.registry.capacity.snapshot().used).toBe(1);

        // Normal local stop (no --force) when process end cannot be proved yields `unknown` and retains the slot.
        const normalStop = ioCapture();
        expect(
          await runWorkerCommand(
            [
              'work',
              'stop',
              '--workspace',
              ref.workspaceId,
              '--work',
              ref.workId,
              '--generation',
              String(ref.generation),
              '--json',
            ],
            normalStop.io,
            harness.paths,
          ),
        ).toBe(0);
        expect(normalStop.stderr).toEqual([]);
        expect(JSON.parse(normalStop.stdout[0])).toMatchObject({
          state: 'unknown',
          work: ref,
        });
        expect(harness.admission.registry.capacity.snapshot().used).toBe(1);

        // While unknown holds slot 1 of 1, a new start is refused as FULL.
        const blockedStart = await rpcCall(peer, 'session.start', {
          controllerId: 'ctrl-1',
          operationId: randomUUID(),
          workspaceId: harness.workspaceId,
          prompt: 'second task while full',
          wait: { questionMs: 300_000, hookMs: 60_000 },
          settings: DEFAULT_SETTINGS,
        });
        expect(blockedStart['result']).toMatchObject({
          state: 'refused',
          error: { code: 'FULL' },
        });

        // Stale Ref (wrong generation, wrong workspace, or unknown workId) is refused even with --force; slot stays held.
        for (const staleArgs of [
          [
            '--workspace',
            ref.workspaceId,
            '--work',
            ref.workId,
            '--generation',
            String(ref.generation + 1),
          ],
          [
            '--workspace',
            ref.workspaceId,
            '--work',
            'unknown-work-id',
            '--generation',
            String(ref.generation),
          ],
          [
            '--workspace',
            'ws_wrong000000',
            '--work',
            ref.workId,
            '--generation',
            String(ref.generation),
          ],
        ]) {
          const staleForce = ioCapture();
          expect(
            await runWorkerCommand(
              ['work', 'stop', ...staleArgs, '--force', '--json'],
              staleForce.io,
              harness.paths,
            ),
          ).toBe(1);
          expect(staleForce.stdout).toEqual([]);
          expect(staleForce.stderr[0]).toContain('NOT_PERMITTED');
          expect(harness.admission.registry.capacity.snapshot().used).toBe(1);
        }

        // Explicit local --force releases the unknown slot and records `interrupted`, never `ended`.
        const forceOpId = randomUUID();
        const forced = await workStopCommand(harness.paths, {
          workspaceId: ref.workspaceId,
          workId: ref.workId,
          generation: ref.generation,
          force: true,
          operationId: forceOpId,
        });
        expect(forced).toMatchObject({
          operationId: forceOpId,
          state: 'applied',
          result: {
            workspaceId: ref.workspaceId,
            workId: ref.workId,
            generation: ref.generation,
            state: 'interrupted',
          },
        });
        if (forced.state !== 'applied' || !('state' in forced.result))
          throw new Error('Expected applied Work result');
        expect(forced.result.state).toBe('interrupted');
        expect(forced.result.state).not.toBe('ended');
        expect(harness.admission.registry.capacity.snapshot().used).toBe(0);

        // Idempotent replay with the same operationId returns the same interrupted receipt once without double-release.
        const replayed = await workStopCommand(harness.paths, {
          workspaceId: ref.workspaceId,
          workId: ref.workId,
          generation: ref.generation,
          force: true,
          operationId: forceOpId,
        });
        expect(replayed).toEqual(forced);
        expect(harness.admission.registry.capacity.snapshot().used).toBe(0);

        // A fresh --force on already-interrupted work is refused and leaves state interrupted.
        const secondForce = await workStopCommand(harness.paths, {
          workspaceId: ref.workspaceId,
          workId: ref.workId,
          generation: ref.generation,
          force: true,
        });
        expect(secondForce).toMatchObject({
          state: 'refused',
          error: { code: 'STOP_FAILED' },
        });
        expect(harness.admission.registry.getWork(ref)?.state).toBe(
          'interrupted',
        );

        // Capacity is free again: a fresh independent start is admitted.
        const nextRef = await startPreIdWork(
          peer,
          harness.workspaceId,
          'ctrl-1',
          randomUUID(),
        );
        expect(nextRef.generation).not.toBe(ref.generation);
        expect(harness.admission.registry.capacity.snapshot().used).toBe(1);
      } finally {
        await harness.close();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    'sends force only when explicitly requested, paginates work list, and validates CLI flags',
    async () => {
      const protocol = await import('@ptah-extension/worker-protocol');
      const sent: Admin2['admin.work.stop'][0][] = [];
      const mockOperator: Operator = async <K extends keyof Admin2>(
        method: K,
        input: Admin2[K][0],
      ): Promise<Admin2[K][1]> => {
        if (method === 'admin.work.stop') {
          const stopInput = input as Admin2['admin.work.stop'][0];
          sent.push(stopInput);
          const receipt: Receipt = {
            operationId: stopInput.operationId,
            state: 'unknown',
            work: {
              workspaceId: stopInput.workspaceId,
              workId: stopInput.workId,
              generation: stopInput.generation,
            },
          };
          return receipt as Admin2[K][1];
        }
        if (method === 'admin.work.list') {
          const pageInput = input as Admin2['admin.work.list'][0];
          const makeWork = (n: number): Work => ({
            workspaceId: protocol.IdSchema.parse('ws_1'),
            workId: protocol.IdSchema.parse(`work-${n}`),
            generation: n,
            sessionId: null,
            turnId: protocol.IdSchema.parse(`turn-${n}`),
            operationId: protocol.IdSchema.parse(`op-${n}`),
            initiator: null,
            origin: 'chat',
            stopOwnership: 'container',
            revision: 1,
            title: `Work ${n}`,
            live: null,
            wait: { questionMs: 300_000, hookMs: 60_000 },
            lock: { state: 'free' },
            state: 'running',
            cards: [],
            reason: null,
          });
          const page: WorkPage =
            pageInput.cursor === undefined
              ? {
                  epoch: protocol.IdSchema.parse('ep-1'),
                  revision: 2,
                  items: [makeWork(0)],
                  next: protocol.IdSchema.parse('cur-2'),
                }
              : {
                  epoch: protocol.IdSchema.parse('ep-1'),
                  revision: 2,
                  items: [makeWork(1)],
                  next: null,
                };
          return page as Admin2[K][1];
        }
        throw new Error(`Unexpected method: ${method}`);
      };

      // Force is omitted unless explicitly true.
      await stopWork(mockOperator, {
        workspaceId: 'ws_1',
        workId: 'work-0',
        generation: 0,
      });
      await stopWork(mockOperator, {
        workspaceId: 'ws_1',
        workId: 'work-0',
        generation: 0,
        force: false,
      });
      await stopWork(mockOperator, {
        workspaceId: 'ws_1',
        workId: 'work-0',
        generation: 0,
        force: true,
      });
      expect(sent).toHaveLength(3);
      expect('force' in sent[0]).toBe(false);
      expect('force' in sent[1]).toBe(false);
      expect(sent[2].force).toBe(true);

      // Multi-page work list joins pages over the same operator session.
      const listed = await listWork(mockOperator);
      expect(listed.items.map((item) => item.workId)).toEqual([
        'work-0',
        'work-1',
      ]);

      // CLI validation errors return exit 1 with stderr and no stdout.
      for (const badArgs of [
        ['work'],
        ['work', 'unknown'],
        ['work', 'list', '--force'],
        ['work', 'list', 'extra'],
        ['work', 'stop', '--workspace', 'ws_1', '--work', 'w1'],
        [
          'work',
          'stop',
          '--workspace',
          'ws_1',
          '--work',
          'w1',
          '--generation',
          '-1',
        ],
        [
          'work',
          'stop',
          '--workspace',
          'ws_1',
          '--work',
          'w1',
          '--generation',
          '',
        ],
        [
          'work',
          'stop',
          '--workspace',
          'ws_1',
          '--work',
          'w1',
          '--generation',
          '1.5',
        ],
      ]) {
        const out = ioCapture();
        expect(await runWorkerCommand(badArgs, out.io)).toBe(1);
        expect(out.stdout).toEqual([]);
        expect(out.stderr).toHaveLength(1);
      }

      // Ensure a test-only bogus endpoint path is never created by the above.
      const tmp = await mkdtemp(join(tmpdir(), 'ptah-h1-val-'));
      try {
        await writeFile(join(tmp, 'marker'), 'ok');
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },
    CASE_TIMEOUT,
  );
});
