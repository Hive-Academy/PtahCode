import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type * as Runtime from '@ptah-extension/worker-runtime';
import type {
  Admission,
  Emit,
  ProfileContext,
  WorkerEndpointRecord,
  RecoveryOwner,
} from '@ptah-extension/worker-runtime';
import type { Picked, Id } from '@ptah-extension/worker-protocol';
import {
  createRemoteSessions,
  type RemoteSessionDeps,
} from './remote-sessions';
import { AdminPairingStatus, createAdminHandler } from './admin-handlers';

let runtime: typeof Runtime;
let id: (value: string) => Id;
beforeAll(async () => {
  runtime = await import('@ptah-extension/worker-runtime');
  const { IdSchema } = await import('@ptah-extension/worker-protocol');
  id = (value) => IdSchema.parse(value);
});
const settings: Picked = {
  mode: 'ask',
  model: 'model',
  effort: 'max',
  catalogRevision: 1,
};
const turn = (workspaceId: string, operationId: string) => ({
  workspaceId,
  operationId,
  controllerId: 'pc',
  prompt: '/plain',
  settings,
  wait: { hookMs: 1000, questionMs: null },
});
let home: string;
const clients: WebSocket[] = [];
const services: Runtime.WorkerService[] = [];
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'matrix-'));
  for (const name of ['a', 'b']) await mkdir(join(home, name));
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  for (const service of services.splice(0)) await service.stop();
  await rm(home, { recursive: true, force: true });
});
interface Frame {
  kind: string;
  id?: string;
  ok?: boolean;
  type?: string;
  result?: { adminChallenge: string; protocol: number; sessionId: string };
}
async function connect(address: string, max: number) {
  const ws = new WebSocket(address);
  clients.push(ws);
  await once(ws, 'open');
  const frames: Frame[] = [];
  const waiting = new Map<string, (frame: Frame) => void>();
  ws.on('message', (data) => {
    const frame = JSON.parse(String(data)) as Frame;
    frames.push(frame);
    if (frame.id) {
      waiting.get(frame.id)?.(frame);
      waiting.delete(frame.id);
    }
  });
  let sequence = 0;
  const call = (method: string, params: unknown = {}) =>
    new Promise<Frame>((resolve) => {
      const request = String(++sequence);
      waiting.set(request, resolve);
      ws.send(
        JSON.stringify({ v: 1, kind: 'req', id: request, method, params }),
      );
    });
  const hello = await call('hello', {
    protocol: { min: 1, max },
    client: { name: 'test', version: max === 1 ? '2.1.4' : '2' },
  });
  return { call, frames, hello };
}
async function boot({
  installed = true,
  form = 'systemd',
  proof = 'ended',
  mismatch = false,
  refuseBeforeSpawn = false,
}: {
  installed?: boolean;
  form?: 'tree' | 'systemd' | 'windows-job';
  proof?: 'ended' | 'unknown';
  mismatch?: boolean;
  refuseBeforeSpawn?: boolean;
} = {}) {
  const paths = runtime.workerPaths(home);
  const adminKey = await runtime.createAdminKey(paths);
  const registry = new runtime.WorkspaceRegistry(paths);
  await registry.load();
  const register = async (name: string) =>
    (await registry.register(join(home, name))).workspaceId;
  const a = await register('a');
  const b = await register('b');
  const tokens = new runtime.TokenStore(paths);
  await tokens.load();
  const machineId = 'machine_1';
  const submitted: string[] = [];
  const stopped: Admission[] = [];
  const recovered: RecoveryOwner[] = [];
  const prepared: Admission[] = [];
  const emits: Emit[] = [];
  const denied = jest.fn();
  const readiness = { ready: true, checks: [] };
  const deps: RemoteSessionDeps = {
    runtime,
    machineId,
    maxActiveTurns: 2,
    registry,
    logs: {
      openSession: (s) => service.openSession(s),
      findWriter: (s) => service.findWriter(s),
    },
    rpc: {
      handleMessage: async () => ({
        success: true,
        data: { sessions: [], total: 0, hasMore: false },
      }),
    },
    metadata: { get: async () => null },
    history: { readForResume: async () => ({ events: [] }) },
    permissions: {} as RemoteSessionDeps['permissions'],
    lock: {
      held: () => [],
      holder: async () => null,
    } as unknown as RemoteSessionDeps['lock'],
    workspaces: { addFolder: jest.fn() },
    providerReady: () => true,
    machineInfo: (grant) => ({
      machineId,
      displayName: 'Test',
      ptahVersion: '2',
      protocol: 1,
      grant,
      readiness,
    }),
    revokedCloseCode: 4001,
    clientName: () => 'Paired PC',
    revokeToken: jest.fn(),
    requestRelease: jest.fn(),
    log: jest.fn(),
  };
  const sessions = createRemoteSessions(deps);
  const protocol = await import('@ptah-extension/worker-protocol');
  const pairing = new runtime.PairingWindow(registry, machineId);
  const admin = createAdminHandler({
    protocol,
    registry,
    tokens,
    pairing,
    pairingStatus: new AdminPairingStatus(),
    identity: { machineId, displayName: 'Test', ptahVersion: '2' },
    readiness: () => readiness,
    locks: async () => [],
    connections: {
      closeToken: (tokenId) => service.closeTokenConnections(tokenId),
      refreshGrant: (tokenId, grant) => service.refreshGrant(tokenId, grant),
    },
  });
  const host = installed
    ? await sessions.install({
        paths,
        allowed: () => true,
        revoke: async (t) => !!(await tokens.revoke(t)),
        catalog: async () => ({
          revision: 1,
          defaultModel: 'model',
          models: [
            {
              id: id('model'),
              label: 'Model',
              efforts: ['max'],
              defaultEffort: 'max',
            },
          ],
        }),
        legacySettings: async () => settings,
        denyOverflow: denied,
        port: {
          async recover(owner) {
            recovered.push(owner);
            return proof;
          },
          prepare(input, emit) {
            prepared.push(input);
            emits.push(emit);
            let attempted: boolean | undefined;
            return {
              get spawnAttempted() {
                return attempted;
              },
              ready: (async () => {
                await Promise.resolve();
                attempted = !refuseBeforeSpawn;
                if (refuseBeforeSpawn)
                  throw {
                    code: 'named-unavailable',
                    summary: 'Choose Existing Claude login.',
                  };
                await emit({ kind: 'ownership', form });
                if (form === 'tree')
                  await emit({
                    kind: 'processes',
                    records: [
                      { pid: 1, startedAt: 42 },
                      { pid: 2, startedAt: 43 },
                    ],
                  });
                return {
                  generation: input.ref.generation,
                  revision: 1,
                  planning: false,
                  changedBy: null,
                  confirmed: mismatch
                    ? { ...settings, effort: null }
                    : settings,
                };
              })(),
              async submit(text) {
                submitted.push(text);
                if (input.profile === 1 && !input.sessionId)
                  await emit({ kind: 'session', sessionId: id('legacy') });
              },
              async stop() {
                stopped.push(input);
                return proof;
              },
              change: jest.fn(),
              answer: jest.fn(),
              setQuestionWait: jest.fn(),
            };
          },
        },
      })
    : undefined;
  const service = new runtime.WorkerService({
    paths,
    registry,
    workspacePaths: [],
    argv: [],
    onSigterm: false,
    port: 0,
    identity: { machineId, displayName: 'Test', ptahVersion: '2' },
    pairing,
    tokens,
    adminKey,
    admission: host?.admission,
    profile2: host?.profile2,
    driver: sessions,
    drainTurns: () => sessions.drain(),
    releaseLocks: () => sessions.releaseLocks(),
    readiness: async () => readiness,
    handle: async (method, params, grant, isAdmin, peer) => {
      if (isAdmin) return admin(method, params);
      if (!grant || !peer) throw new Error('Unauthenticated');
      return sessions.handle(method, params, grant, peer);
    },
  });
  services.push(service);
  await service.start();
  const endpoint = JSON.parse(
    await readFile(paths.endpoint, 'utf8'),
  ) as WorkerEndpointRecord;
  async function pair(workspace: string | string[], max = 2) {
    const token = await tokens.issue('PC', {
      machineId,
      workspaceIds: Array.isArray(workspace) ? workspace : [workspace],
    });
    const peer = await connect('ws://127.0.0.1:' + endpoint.port + '/rpc', max);
    expect(await peer.call('auth', { token: token.token })).toMatchObject({
      ok: true,
    });
    if (peer.hello.result?.protocol === 2)
      expect(
        await peer.call('controller.bind', { controllerId: 'pc' }),
      ).toMatchObject({ ok: true });
    return { ...peer, tokenId: token.tokenId, token: token.token };
  }
  return {
    a,
    b,
    admin,
    registry,
    service,
    deps,
    paths,
    adminKey,
    endpoint,
    host,
    pair,
    prepared,
    emits,
    submitted,
    stopped,
    denied,
    recovered,
  };
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Expected publication did not arrive');
}
it('keeps both the default negotiation and endpoint at the released surface', async () => {
  const worker = await boot({ installed: false });
  const peer = await worker.pair(worker.a);
  expect(peer.hello.result?.protocol).toBe(1);
  expect(worker.endpoint.admin).toBeUndefined();
});
it('isolates paired watches, shares capacity across profiles and stops only the current session', async () => {
  const w = await boot();
  const old = await w.pair(w.a, 1);
  const modern = await w.pair(w.a);
  const other = await w.pair(w.b);
  expect(old.hello.result?.protocol).toBe(1);
  expect(modern.hello.result?.protocol).toBe(2);
  for (const peer of [modern, other])
    expect(
      await peer.call('work.watch', { epoch: 'previous', revision: 0 }),
    ).toMatchObject({ result: { items: [] } });
  expect(
    await old.call('session.start', { workspaceId: w.a, prompt: 'one' }),
  ).toMatchObject({
    result: { sessionId: 'legacy', turnId: expect.any(String) },
  });
  await until(() => modern.frames.some((f) => f.type === 'work.changed'));
  expect(other.frames.some((f) => f.type === 'work.changed')).toBe(false);
  expect(await other.call('work.list')).toMatchObject({
    result: { items: [] },
  });
  expect(await modern.call('work.list')).toMatchObject({
    result: { items: [{ origin: 'legacy', sessionId: 'legacy' }] },
  });
  expect(
    await other.call('session.attach', {
      workspaceId: w.a,
      sessionId: 'legacy',
    }),
  ).toMatchObject({ ok: false });
  expect(
    await modern.call('session.attach', {
      workspaceId: w.a,
      sessionId: 'legacy',
    }),
  ).toMatchObject({ ok: true, result: { mode: 'log' } });
  await until(() => modern.frames.some((f) => f.kind === 'history'));
  expect(
    await old.call('session.attach', { sessionId: 'legacy' }),
  ).toMatchObject({ ok: true, result: { mode: 'log' } });
  expect(await other.call('session.start', turn(w.b, 'second'))).toMatchObject({
    ok: true,
  });
  await until(() => w.submitted.length === 2);
  expect(
    await old.call('session.start', { workspaceId: w.a, prompt: 'third' }),
  ).toMatchObject({ ok: false, error: { code: 'WORKER_BUSY' } });
  expect(await old.call('session.stop', { sessionId: 'legacy' })).toMatchObject(
    { result: { stopped: true } },
  );
  expect(w.stopped).toEqual([w.prepared[0]]);
  expect(
    old.frames.some(
      (f) =>
        f.type === 'worker:settings.confirmed' ||
        f.kind === 'history' ||
        f.type === 'work.changed',
    ),
  ).toBe(false);
  expect(w.prepared[0]).toMatchObject({
    profile: 1,
    wait: { questionMs: 300000, hookMs: 60000 },
  });
  const emit = w.emits[1];
  await emit({ kind: 'turn-ended', cycle: 0, outstanding: 0, reason: 'sleep' });
  expect(w.host?.admission.registry.capacity.snapshot().used).toBe(0);
  await emit({ kind: 'wake', cycle: 1 });
  await emit({ kind: 'wake', cycle: 1 });
  expect(w.host?.admission.registry.capacity.snapshot().used).toBe(1);
});
it('requires local proof, lists work, and removes the private endpoint on shutdown', async () => {
  const w = await boot();
  const { admin } = w.endpoint;
  if (!admin) throw new Error('Missing operator address');
  expect(runtime.isAdminAddress(w.paths, admin)).toBe(true);
  const client = await connect('ws+unix://' + admin.path + ':/rpc', 2);
  const challenge = client.hello.result?.adminChallenge;
  if (!challenge) throw new Error('Missing challenge');
  expect(
    await client.call('auth', {
      adminProof: runtime.adminProof(w.adminKey, challenge),
    }),
  ).toMatchObject({ ok: true });
  expect(await client.call('admin.work.list')).toMatchObject({
    ok: true,
    result: { items: [] },
  });
  await w.service.stop();
  await expect(stat(w.paths.endpoint)).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
it('refuses an unverified effort before input', async () => {
  const w = await boot({ mismatch: true });
  const peer = await w.pair(w.a);
  await peer.call('session.start', turn(w.a, 'mismatch'));
  await until(() => w.stopped.length === 1);
  expect(w.submitted).toEqual([]);
});
it('refuses no effort for a model with effort tiers before spawn', async () => {
  const w = await boot();
  const peer = await w.pair(w.a);
  expect(
    await peer.call('session.start', {
      ...turn(w.a, 'no-effort'),
      settings: { ...settings, effort: null },
    }),
  ).toMatchObject({
    ok: true,
    result: { state: 'refused', error: { code: 'SETTINGS_REFUSED' } },
  });
  expect(w.prepared).toEqual([]);
  expect(w.submitted).toEqual([]);
});
it.each(['tree', 'systemd', 'windows-job'] as const)(
  'recovers %s ownership before listening and fences only the unresolved session',
  async (form) => {
    const w = await boot({ form, proof: 'unknown' });
    const client = await w.pair(w.a);
    expect(
      await client.call('session.start', turn(w.a, 'first')),
    ).toMatchObject({ ok: true });
    await until(() => w.submitted.length === 1);
    await w.emits[0]({ kind: 'session', sessionId: id('s') });
    await w.service.stop();
    const next = await boot({ proof: 'unknown' });
    expect(next.recovered).toMatchObject([{ form, ref: w.prepared[0].ref }]);
    if (form === 'tree') expect(next.recovered[0].records).toHaveLength(2);
    expect(next.host?.current('s')?.state).toBe('unknown');
    const second = await next.pair(next.a);
    expect(
      await second.call('session.continue', {
        ...turn(next.a, 'again'),
        sessionId: 's',
      }),
    ).toMatchObject({
      result: { state: 'refused', error: { code: 'TURN_IN_FLIGHT' } },
    });
    expect(
      await second.call('session.start', turn(next.a, 'other')),
    ).toMatchObject({ result: { state: 'accepted' } });
  },
);
it('denies and records request 101 before ID while the first hundred remain reachable', async () => {
  const w = await boot();
  const peer = await w.pair(w.a);
  await peer.call('session.start', turn(w.a, 'pending'));
  await until(() => w.submitted.length === 1);
  const { ref } = w.prepared[0];
  for (let i = 0; i <= 100; i++)
    await w.emits[0]({
      ...ref,
      kind: 'permission',
      tool: 'Edit',
      argumentsJson: '{}',
      always: false,
      requestId: id('req-' + i),
      outcome: null,
      deadline: null,
      cause: null,
    });
  expect(w.denied).toHaveBeenCalledTimes(1);
  const cards = w.host?.admission.registry.getWork(ref)?.cards;
  expect(cards?.filter((c) => !c.outcome)).toHaveLength(100);
  expect(cards?.at(-1)).toMatchObject({
    requestId: 'req-100',
    outcome: { kind: 'overflow' },
  });
  expect(await peer.call('work.get', ref)).toMatchObject({
    ok: true,
    result: {
      cards: expect.arrayContaining([
        expect.objectContaining({ requestId: 'req-99' }),
      ]),
    },
  });
}, 30000);
it('pages an immutable snapshot before success, refuses a single oversized event and keeps the socket open', async () => {
  const w = await boot();
  const modern = await w.pair(w.a);
  const old = await w.pair(w.a, 1);
  const session = { workspaceId: w.a, sessionId: 'unlogged' };
  w.host?.profile2.sessions.remember(session.sessionId, w.a);
  const base = {
    messageId: 'm',
    timestamp: 1,
    eventType: 'text_delta' as const,
    blockIndex: 0,
  };
  const events = [
    { ...base, id: 'a', delta: 'x'.repeat(600000) },
    { ...base, id: 'b', delta: '語'.repeat(200000) },
  ];
  w.deps.history.readForResume = async () => ({ events });
  const reply = await modern.call('session.attach', session);
  expect(reply).toMatchObject({
    ok: true,
    result: {
      mode: 'snapshot',
      events: [],
      history: { source: 'snapshot', pages: 2, watermark: { afterSeq: 0 } },
    },
  });
  expect(modern.frames.slice(-3, -1)).toMatchObject([
    { kind: 'history', index: 0, events: [events[0]] },
    { kind: 'history', index: 1, events: [events[1]] },
  ]);
  expect(
    await old.call('session.attach', { sessionId: session.sessionId }),
  ).toMatchObject({
    result: {
      mode: 'snapshot',
      events: [
        { eventType: 'message_start' },
        { delta: 'Older history is not shown.' },
        { eventType: 'message_complete' },
      ],
    },
  });
  events[0].delta = 'y'.repeat(1048576);
  expect(await modern.call('session.attach', session)).toMatchObject({
    ok: false,
    error: { code: 'HISTORY_TOO_LARGE' },
  });
  expect(await modern.call('capacity.get')).toMatchObject({ ok: true });
  expect(w.service.findWriter(session.sessionId)).toBeUndefined();
});
it('allows a granted v1 peer to replay and stop a profile 2 session, excluding other grants', async () => {
  const w = await boot();
  const modern = await w.pair(w.a);
  const old = await w.pair(w.a, 1);
  const outside = await w.pair(w.b, 1);
  await modern.call('session.start', turn(w.a, 'new'));
  await until(() => w.submitted.length === 1);
  await w.emits[0]({ kind: 'session', sessionId: id('shared') });
  const session = { sessionId: 'shared' };
  for (const method of ['session.attach', 'session.stop'])
    expect(await outside.call(method, session)).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
    });
  expect(w.stopped).toHaveLength(0);
  expect(await old.call('session.attach', session)).toMatchObject({
    ok: true,
    result: { mode: 'log', fromSeq: 0, headSeq: 2 },
  });
  await until(() => old.frames.filter((f) => f.kind === 'evt').length >= 2);
  expect(old.frames.filter((f) => f.kind === 'evt').map((f) => f.type)).toEqual(
    ['worker:baseline', 'worker:turn.begin'],
  );
  expect(await old.call('session.stop', session)).toMatchObject({
    result: { stopped: true },
  });
  expect(w.stopped).toEqual([w.prepared[0]]);
});

it('rejects non-operator context in the installed admin.grants.revoke handler and allows operator revoke', async () => {
  const w = await boot();
  const peer = await w.pair(w.a);
  const started = await peer.call('session.start', turn(w.a, 'revoke-check'));
  expect(started).toMatchObject({ ok: true });
  await until(() => w.submitted.length === 1);

  const handler = w.host?.profile2.handlers['admin.grants.revoke'];
  expect(handler).toBeDefined();
  if (!handler)
    throw new Error('Expected installed admin.grants.revoke handler');

  const nonOperatorContext: ProfileContext = {
    requestId: 'req-non-op',
    tokenId: peer.tokenId,
    actorKey: 'actor-remote',
    grant: { machineId: w.endpoint.machineId, workspaceIds: [w.a] },
    check: async () => undefined,
    afterReply: () => undefined,
  };
  await expect(
    handler({ tokenId: id(peer.tokenId) }, nonOperatorContext),
  ).rejects.toBeInstanceOf(runtime.ProfileFailure);
  await expect(
    handler({ tokenId: id(peer.tokenId) }, nonOperatorContext),
  ).rejects.toMatchObject({
    code: 'NOT_PERMITTED',
  });

  const operatorContext: ProfileContext = {
    requestId: 'req-op',
    actorKey: null,
    tokenId: null,
    grant: null,
    check: async () => undefined,
    afterReply: () => undefined,
  };
  const revoked = await handler({ tokenId: id(peer.tokenId) }, operatorContext);
  expect(revoked).toMatchObject({
    revoked: true,
    remaining: [expect.objectContaining({ workspaceId: w.a })],
  });
});

it('revokes live protocol 2 access, events, and machine.info grant on admin.workspace.remove while keeping other workspaces and admin intact', async () => {
  const w = await boot();
  const sessionA = id('sess-a');
  const sessionB = id('sess-b');
  const sessionsByPath = new Map([
    [join(home, 'a'), [sessionA]],
    [join(home, 'b'), [sessionB]],
  ]);
  w.deps.rpc.handleMessage = async ({ params }) => {
    const workspacePath = (params as { workspacePath?: string })?.workspacePath;
    const ids = workspacePath ? (sessionsByPath.get(workspacePath) ?? []) : [];
    return {
      success: true,
      data: {
        sessions: ids.map((sessionId) => ({
          id: sessionId,
          name: sessionId,
          messageCount: 1,
          createdAt: 1,
          lastActivityAt: 1,
          isActive: false,
          providerId: 'claude',
        })),
        total: ids.length,
        hasMore: false,
      },
    };
  };

  const client = await w.pair([w.a, w.b]);
  expect(await client.call('machine.info')).toMatchObject({
    ok: true,
    result: {
      protocol: 2,
      grant: { workspaceIds: [w.a, w.b] },
    },
  });
  expect(
    await client.call('work.watch', { epoch: 'previous', revision: 0 }),
  ).toMatchObject({ ok: true, result: { items: [] } });
  const startedA = await client.call('session.start', turn(w.a, 'start-a'));
  expect(startedA).toMatchObject({ ok: true, result: { state: 'accepted' } });
  await until(() => w.submitted.length === 1);
  await w.emits[0]({ kind: 'session', sessionId: sessionA });
  await until(
    () =>
      w.host?.admission.registry.getWork(w.prepared[0].ref)?.sessionId ===
      sessionA,
  );

  expect(
    await client.call('session.attach', {
      workspaceId: w.a,
      sessionId: sessionA,
    }),
  ).toMatchObject({ ok: true, result: { mode: 'log' } });
  await until(() =>
    client.frames.some(
      (f) => f.kind === 'evt' && f.type === 'worker:turn.begin',
    ),
  );

  // Remove workspace `a` via admin.workspace.remove on the live worker.
  await expect(
    w.admin('admin.workspace.remove', { workspace: w.a }),
  ).resolves.toMatchObject({ workspaceId: w.a });

  expect(
    await client.call('sessions.list', { workspaceId: w.a }),
  ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND_OR_FORBIDDEN' } });
  expect(await client.call('machine.info')).toMatchObject({
    ok: true,
    result: {
      protocol: 2,
      grant: { workspaceIds: [w.b] },
    },
  });
  expect(await client.call('workspaces.list')).toMatchObject({
    ok: true,
    result: [expect.objectContaining({ workspaceId: w.b })],
  });
  expect(await client.call('work.list')).toMatchObject({
    ok: true,
    result: { items: [] },
  });

  const refA = w.prepared[0].ref;
  for (const [method, params] of [
    ['models.list', { workspaceId: w.a }],
    ['session.start', turn(w.a, 'after-remove')],
    ['session.continue', { ...turn(w.a, 'cont-a'), sessionId: sessionA }],
    ['session.attach', { workspaceId: w.a, sessionId: sessionA }],
    ['work.get', refA],
    ['work.stop', { controllerId: 'pc', operationId: 'stop-a', ...refA }],
  ] as const) {
    expect(await client.call(method, params)).toMatchObject({
      ok: false,
      error: { code: 'NOT_PERMITTED' },
    });
  }

  // Further work/session events for workspace `a` must not reach the connected protocol 2 client.
  const framesBefore = client.frames.length;
  await w.emits[0]({ kind: 'ended', reason: 'finished-after-remove' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(client.frames.slice(framesBefore)).toEqual([]);

  // Sibling workspace `b` continues working normally on the same connection.
  expect(
    await client.call('sessions.list', { workspaceId: w.b }),
  ).toMatchObject({ ok: true });
  expect(
    await client.call('session.start', turn(w.b, 'start-b')),
  ).toMatchObject({
    ok: true,
    result: { state: 'accepted' },
  });
  await until(() =>
    client.frames.some(
      (f) =>
        f.type === 'work.changed' &&
        (f as { payload?: { ref?: { workspaceId?: string } } }).payload?.ref
          ?.workspaceId === w.b,
    ),
  );

  // Local Admin2 operator channel still sees work from the removed workspace.
  const { admin: adminAddress } = w.endpoint;
  if (!adminAddress) throw new Error('Missing operator address');
  const adminClient = await connect(
    'ws+unix://' + adminAddress.path + ':/rpc',
    2,
  );
  const challenge = adminClient.hello.result?.adminChallenge;
  if (!challenge) throw new Error('Missing challenge');
  expect(
    await adminClient.call('auth', {
      adminProof: runtime.adminProof(w.adminKey, challenge),
    }),
  ).toMatchObject({ ok: true });
  expect(await adminClient.call('admin.work.list')).toMatchObject({
    ok: true,
    result: {
      items: expect.arrayContaining([
        expect.objectContaining({ workspaceId: w.a, workId: refA.workId }),
      ]),
    },
  });
});

it('enforces admin.workspace.remove on a later protocol 2 reconnect with the same token', async () => {
  const w = await boot();
  const initial = await w.pair([w.a, w.b]);
  expect(await initial.call('machine.info')).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { workspaceIds: [w.a, w.b] } },
  });

  await expect(
    w.admin('admin.workspace.remove', { workspace: w.a }),
  ).resolves.toMatchObject({ workspaceId: w.a });

  // Reconnect on a brand-new socket with the exact same token.
  const reconnect = await connect(
    'ws://127.0.0.1:' + w.endpoint.port + '/rpc',
    2,
  );
  expect(await reconnect.call('auth', { token: initial.token })).toMatchObject({
    ok: true,
    result: {
      role: 'client',
      grant: { workspaceIds: [w.b] },
    },
  });
  expect(
    await reconnect.call('controller.bind', { controllerId: 'pc-2' }),
  ).toMatchObject({ ok: true });
  expect(await reconnect.call('machine.info')).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { workspaceIds: [w.b] } },
  });
  expect(
    await reconnect.call('sessions.list', { workspaceId: w.a }),
  ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND_OR_FORBIDDEN' } });
  expect(
    await reconnect.call('session.start', {
      ...turn(w.a, 'reconn-a'),
      controllerId: 'pc-2',
    }),
  ).toMatchObject({ ok: false, error: { code: 'NOT_PERMITTED' } });
  expect(
    await reconnect.call('session.start', {
      ...turn(w.b, 'reconn-b'),
      controllerId: 'pc-2',
    }),
  ).toMatchObject({ ok: true, result: { state: 'accepted' } });
});

it('keeps protocol 1 behavior unchanged across admin.workspace.remove and workspace re-add', async () => {
  const w = await boot();
  const legacy = await w.pair([w.a, w.b], 1);
  expect(legacy.hello.result?.protocol).toBe(1);
  expect(await legacy.call('machine.info')).toMatchObject({
    ok: true,
    result: { protocol: 1, grant: { workspaceIds: [w.a, w.b] } },
  });

  await expect(
    w.admin('admin.workspace.remove', { workspace: w.a }),
  ).resolves.toMatchObject({ workspaceId: w.a });

  expect(
    await legacy.call('sessions.list', { workspaceId: w.a }),
  ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND_OR_FORBIDDEN' } });
  expect(
    await legacy.call('session.start', {
      workspaceId: w.a,
      prompt: 'legacy-a',
    }),
  ).toMatchObject({ ok: false, error: { code: 'NOT_FOUND_OR_FORBIDDEN' } });
  expect(await legacy.call('workspaces.list')).toMatchObject({
    ok: true,
    result: [expect.objectContaining({ workspaceId: w.b })],
  });
  expect(
    await legacy.call('sessions.list', { workspaceId: w.b }),
  ).toMatchObject({ ok: true });
  expect(
    await legacy.call('session.start', {
      workspaceId: w.b,
      prompt: 'legacy-b',
    }),
  ).toMatchObject({ ok: true });

  // Re-adding workspace `a` restores protocol 1 access on the same connection.
  await expect(
    w.admin('admin.workspace.add', { path: join(home, 'a') }),
  ).resolves.toMatchObject({ workspaceId: w.a });
  expect(
    await legacy.call('sessions.list', { workspaceId: w.a }),
  ).toMatchObject({ ok: true });
});

it('preserves pre-spawn refusal through the work-watch engine wrapper', async () => {
  const w = await boot({ refuseBeforeSpawn: true });
  const peer = await w.pair(w.a);
  await peer.call('session.start', turn(w.a, 'refusal'));
  await until(
    () =>
      w.prepared.length === 1 &&
      w.host?.admission.registry.getWork(w.prepared[0].ref)?.state ===
        'interrupted',
  );
  expect(w.submitted).toEqual([]);
  expect(w.host?.admission.registry.capacity.snapshot().used).toBe(0);
});
