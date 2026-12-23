import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, type RawData } from 'ws';
import {
  HistoryLimits,
  HistoryPagesSchema,
  IdSchema,
  RefSchema,
  type HistoryHead,
  type HistoryPage,
  type V2,
} from '@ptah-extension/worker-protocol';
import { workerPaths } from './paths';
import { TokenStore } from './token-store';
import { PairingWindow } from './pairing-window';
import { WorkspaceRegistry } from './workspace-registry';
import { WorkRegistry } from './work-registry';
import { WorkerSessionIndex } from './worker-session-index';
import { createWorkerServer, type WorkerServer } from './worker-server';
import { computeCommandFingerprint } from './work-journal';
import type { ProfileContext, ProfileOptions } from './profile-dispatch';
import { HistoryChannel, type HistorySubscription } from './worker-methods';

const id = (s: string) => IdSchema.parse(s);
const session = { workspaceId: id('w'), sessionId: id('s') };
const controllerId = id('installation');
const key = {
  controllerId,
  operationId: id('operation'),
  workspaceId: session.workspaceId,
};
const turn = {
  ...key,
  ...session,
  prompt: 'Hello',
  settings: { model: 'model', mode: 'ask', effort: null, catalogRevision: 1 },
  wait: { questionMs: null, hookMs: 60000 },
};
const grant = { machineId: 'm', workspaceIds: ['w'] };
let home: string;
let tokens: TokenStore;
let credential: { token: string; tokenId: string };
let registry: WorkRegistry;
let registeredWorkspaces: Set<string>;
let server: WorkerServer;
let subscription: HistorySubscription | undefined;
const unused = jest.fn();
const models = jest.fn();
const sockets: WebSocket[] = [];
let events: HistoryPage['events'];
let logHead: number | undefined;
let handleGate: Promise<void> | undefined;
let serial = 0;
function send(ws: WebSocket, method: string, params: unknown) {
  const requestId = String(++serial);
  ws.send(JSON.stringify({ v: 1, kind: 'req', id: requestId, method, params }));
  return requestId;
}
interface ResponseFrame {
  id: string;
  ok: boolean;
  result: {
    work: { generation: number; workId: string; workspaceId: string };
    history: HistoryHead;
  };
}
async function call(ws: WebSocket, method: string, params: unknown) {
  return new Promise<ResponseFrame>((resolve) => {
    const requestId = send(ws, method, params);
    const onMessage = (data: RawData) => {
      const frame = JSON.parse(String(data)) as ResponseFrame;
      if (frame.id === requestId) {
        ws.off('message', onMessage);
        resolve(frame);
      }
    };
    ws.on('message', onMessage);
  });
}
function collect(ws: WebSocket, count: number): Promise<unknown[]> {
  return new Promise((resolve) => {
    const frames: unknown[] = [];
    const capture = (data: RawData) => {
      frames.push(JSON.parse(data.toString()));
      if (frames.length === count) {
        ws.off('message', capture);
        resolve(frames);
      }
    };
    ws.on('message', capture);
  });
}
async function connect(token = credential.token, max = 2) {
  const ws = new WebSocket('ws://127.0.0.1:' + server.port + '/rpc');
  sockets.push(ws);
  await once(ws, 'open');
  expect(
    await call(ws, 'hello', {
      protocol: { min: 1, max },
      client: { name: 'fixture', version: '1' },
    }),
  ).toMatchObject({ result: { protocol: max } });
  expect(await call(ws, 'auth', { token })).toMatchObject({ ok: true });
  return ws;
}
async function bound(token = credential.token) {
  const ws = await connect(token);
  expect(await call(ws, 'controller.bind', { controllerId })).toMatchObject({
    result: { bound: true },
  });
  return ws;
}
async function admit(p: V2['session.continue'][0], ctx: ProfileContext) {
  await ctx.check();
  const { receipt } = await registry.reserveWork({
    command: { controllerId: p.controllerId, operationId: p.operationId },
    scope: { workspaceId: p.workspaceId },
    sessionId: p.sessionId,
    actorKey: ctx.actorKey,
    displayName: 'Owner',
    fingerprint: computeCommandFingerprint('session.continue', session, p),
  });
  return receipt;
}
async function start(withWorkspaces = true) {
  const paths = workerPaths(home);
  registry = await WorkRegistry.open(paths, { journal: { workerId: 'm' } });
  const handlers: ProfileOptions['handlers'] = {
    'session.start': unused,
    'session.continue': admit,
    'session.attach': async (_, ctx) => {
      subscription = ctx.subscription;
      const fields = {
        lock: { state: 'free' } as const,
        liveState: null,
        work: [],
        outcomes: [],
        watermark: 0,
        next: null,
      };
      if (logHead !== undefined)
        return {
          mode: 'log',
          epoch: 'epoch',
          headSeq: logHead,
          fromSeq: 0,
          ...fields,
          watermark: logHead,
        };
      return { mode: 'snapshot', events: [...events], live: false, ...fields };
    },
    'session.detach': async () => ({}),
    'session.mode.set': unused,
    'models.list': models,
    'work.stop': unused,
    'work.policy.set': unused,
    'permission.respond': unused,
    'question.respond': unused,
    'admin.work.stop': unused,
    'admin.grants.revoke': unused,
  };
  const workspaces = {
    has: (workspaceId: string) => registeredWorkspaces.has(workspaceId),
  };
  server = await createWorkerServer({
    port: 0,
    tokens,
    pairing: new PairingWindow(new WorkspaceRegistry(paths), 'm'),
    identity: { machineId: 'm', displayName: 'worker', ptahVersion: '1' },
    ...(withWorkspaces ? { registry: workspaces } : {}),
    handle: async (method, _params, effectiveGrant) => {
      if (handleGate) await handleGate;
      if (method === 'workspaces.list') {
        return [...registeredWorkspaces].map((workspaceId) => ({
          workspaceId,
          name: workspaceId,
          path: '/' + workspaceId,
        }));
      }
      if (method === 'sessions.list') return [];
      return {
        machineId: 'm',
        displayName: 'worker',
        ptahVersion: '1',
        protocol: 1,
        grant: effectiveGrant ?? grant,
        readiness: { ready: true, checks: [] },
      };
    },
    profile2: {
      registry,
      ...(withWorkspaces ? { workspaces } : {}),
      sessions: new WorkerSessionIndex(async (w) => (w === 'w' ? ['s'] : [])),
      handlers,
    },
  });
}
async function stop() {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server.close();
  await registry.close();
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dispatch-'));
  tokens = new TokenStore(workerPaths(home));
  credential = await tokens.issue('pc', grant);
  registeredWorkspaces = new Set(['w']);
  events = [];
  subscription = undefined;
  logHead = undefined;
  handleGate = undefined;
  unused.mockReset();
  models.mockReset();
  await start();
});
afterEach(async () => {
  await stop();
  await rm(home, { recursive: true, force: true });
});

it('negotiates independently, binds once after auth and refuses old controls', async () => {
  const legacy = await connect(credential.token, 1);
  const ws = await connect();
  expect(await call(legacy, 'machine.info', {})).toMatchObject({
    result: { protocol: 1 },
  });
  expect(await call(ws, 'machine.info', {})).toMatchObject({
    result: { protocol: 2 },
  });
  expect(await call(ws, 'operation.get', key)).toMatchObject({
    error: { code: 'NOT_PERMITTED' },
  });
  await call(ws, 'controller.bind', { controllerId });
  expect(await call(ws, 'controller.bind', { controllerId })).toMatchObject({
    ok: false,
  });
  expect(
    await call(ws, 'operation.get', { ...key, controllerId: 'other' }),
  ).toMatchObject({ ok: false });
  expect(await call(ws, 'session.stop', { sessionId: 's' })).toMatchObject({
    ok: false,
  });
});
it('lookup on another socket fences delayed Continue through restart', async () => {
  const delayed = await bound();
  const lookup = await bound();
  const fenced = {
    ok: true,
    result: { state: 'refused', error: { code: 'NOT_FOUND' } },
  };
  expect(await call(lookup, 'operation.get', key)).toMatchObject(fenced);
  expect(await call(delayed, 'session.continue', turn)).toMatchObject(fenced);
  await stop();
  await start();
  expect(await call(await bound(), 'session.continue', turn)).toMatchObject(
    fenced,
  );
  expect(registry.listWorks()).toHaveLength(0);
});
it('claim wins across sockets and restart, without a second reservation', async () => {
  const first = await bound();
  const second = await bound();
  const { result } = await call(first, 'session.continue', turn);
  expect(result).toMatchObject({ state: 'accepted' });
  expect(await call(second, 'operation.get', key)).toMatchObject({ result });
  expect(await call(second, 'work.get', result.work)).toMatchObject({
    result: { initiator: { mine: true }, operationId: key.operationId },
  });
  const observer = await bound((await tokens.issue('other', grant)).token);
  const peer = await call(observer, 'work.get', result.work);
  expect(peer).toMatchObject({ result: { initiator: { mine: false } } });
  expect(peer.result).not.toHaveProperty('operationId', key.operationId);
  expect(
    await call(observer, 'question.respond', {
      ...key,
      ...result.work,
      requestId: 'missing',
      answers: {},
    }),
  ).toMatchObject({ ok: false });
  expect(
    await call(observer, 'work.stop', {
      ...key,
      ...result.work,
      generation: 999,
    }),
  ).toMatchObject({ ok: false });
  expect(unused).not.toHaveBeenCalled();
  await registry.journal.recordIntent(RefSchema.parse(result.work));
  await stop();
  await start();
  const recovered = await bound();
  expect(await call(recovered, 'operation.get', key)).toMatchObject({
    result: { state: 'unknown', work: result.work },
  });
  expect(await call(recovered, 'session.continue', turn)).toMatchObject({
    result: { state: 'unknown' },
  });
  expect(registry.listWorks()).toHaveLength(1);
});
it('does not write an outside-grant fence or expose hidden work', async () => {
  const restricted = await bound(
    (await tokens.issue('other', { ...grant, workspaceIds: ['other'] })).token,
  );
  expect(await call(restricted, 'operation.get', key)).toMatchObject({
    error: { code: 'NOT_PERMITTED' },
  });
  expect(
    await call(restricted, 'session.continue', {
      ...turn,
      workspaceId: 'other',
    }),
  ).toMatchObject({ ok: false });
  expect(await call(await bound(), 'session.continue', turn)).toMatchObject({
    result: { state: 'accepted' },
  });
  expect(await call(restricted, 'work.list', {})).toMatchObject({
    result: { items: [] },
  });
  expect(
    await call(restricted, 'operation.get', { ...key, workspaceId: null }),
  ).toMatchObject({ ok: false });
});
it('rechecks after revocation while waiting for the journal mutex', async () => {
  const ws = await bound();
  let unlock!: () => void;
  const gate = new Promise<void>((done) => {
    unlock = done;
  });
  const held = registry.journal.withLock(() => gate);
  const lock = jest.spyOn(registry.journal, 'withLock');
  const pending = call(ws, 'operation.get', key);
  while (!lock.mock.calls.length)
    await new Promise((done) => setImmediate(done));
  await tokens.revoke(credential.tokenId);
  unlock();
  await held;
  expect(await pending).toMatchObject({ error: { code: 'NOT_PERMITTED' } });
  expect(
    await registry.journal.withLock(async (tx) => tx.inspectCommand(key)),
  ).toEqual({ kind: 'missing' });
});
it('rejects outstanding request 65 with PRESSURE independent of turn capacity', async () => {
  const ws = await bound();
  let resume!: () => void;
  const gate = new Promise<void>((done) => {
    resume = done;
  });
  models.mockImplementation(async () => {
    await gate;
    return { revision: 0, defaultModel: null, models: [] };
  });
  for (let i = 0; i < 64; i++) send(ws, 'models.list', { workspaceId: 'w' });
  expect(await call(ws, 'capacity.get', {})).toMatchObject({
    error: { code: 'PRESSURE' },
  });
  resume();
});
function event(delta: string): HistoryPage['events'][number] {
  return {
    id: 'e',
    timestamp: 1,
    messageId: 'm',
    eventType: 'text_delta',
    delta,
    blockIndex: 0,
  };
}
it('sends ordered whole-event pages before a matching empty wire snapshot', async () => {
  const ws = await bound();
  events = [event('é'.repeat(300000)), event('b'.repeat(600000))];
  const received = collect(ws, 3);
  const requestId = send(ws, 'session.attach', session);
  const frames = await received;
  const pages = HistoryPagesSchema.parse(frames.slice(0, 2));
  expect(pages.flatMap((p) => p.events)).toEqual(events);
  expect(frames[2]).toMatchObject({
    ok: true,
    id: requestId,
    result: {
      events: [],
      history: { snapshotId: pages[0].snapshotId, requestId, pages: 2 },
    },
  });
});
it('returns only an attach error for an oversized snapshot, rejecting its sender', async () => {
  events = [event('a'), event('x'.repeat(HistoryLimits.frameBytes))];
  const ws = await bound();
  expect(await call(ws, 'session.attach', session)).toMatchObject({
    ok: false,
    error: { code: 'HISTORY_TOO_LARGE' },
  });
  expect(subscription?.signal.aborted).toBe(true);
});
function head(requestId: string): HistoryHead {
  return {
    ...session,
    requestId,
    snapshotId: id('snap'),
    source: 'baseline',
    seq: 1,
    ts: 2,
    historyMark: { count: 2, lastEventId: 'e' },
    pages: 1,
    eventCount: 2,
    watermark: { epoch: 'epoch', afterSeq: 1 },
  };
}
it('rejects a failed baseline and all queued events after exactly one HistoryError', async () => {
  const emit = jest.fn();
  const channel = new HistoryChannel(emit);
  const stream = channel.attach(session, 'req', async () => true);
  stream.bindLog('epoch', 0);
  const pending = stream.sendHistory(head('req'), [
    event('a'),
    event('x'.repeat(HistoryLimits.frameBytes)),
  ]);
  const later = stream.sendEvent({
    v: 1,
    kind: 'evt',
    type: 'worker:turn.begin',
    sessionId: 's',
    epoch: 'epoch',
    seq: 2,
    ts: 2,
    payload: { turnId: 't' },
  });
  await expect(pending).rejects.toThrow('HISTORY_TOO_LARGE');
  await expect(later).rejects.toThrow('HISTORY_FAILED');
  expect(emit).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledWith({
    v: 1,
    kind: 'history-error',
    requestId: 'req',
    sessionId: 's',
    watermark: head('req').watermark,
    code: 'TOO_LARGE',
  });
});
it('invalidates replaced and detached subscriptions before queued sends', async () => {
  const emit = jest.fn();
  const channel = new HistoryChannel(emit);
  const first = channel.attach(session, 'req', async () => true);
  first.bindLog('epoch', 0);
  const pending = first.sendHistory(head('req'), [event('a'), event('b')]);
  const next = channel.attach(session, 'next', async () => true);
  await expect(pending).rejects.toThrow();
  channel.detach(session);
  await expect(next.sendHistory(head('next'), [])).rejects.toThrow();
  expect(emit).not.toHaveBeenCalled();
});

it.each([0, 1])(
  'sends a single history-error on the socket for an oversized baseline with head %i',
  async (headSeq) => {
    logHead = headSeq;
    const ws = await bound();
    const { id: requestId } = await call(ws, 'session.attach', session);
    const stream = subscription;
    if (!stream) throw new Error('missing subscription');
    const error = once(ws, 'message');
    const baseline = {
      v: 1,
      kind: 'evt',
      type: 'worker:baseline',
      sessionId: 's',
      seq: 1,
      ts: 2,
      epoch: 'epoch',
      payload: {
        events: [event('a'), event('x'.repeat(HistoryLimits.frameBytes))],
        historyMark: { count: 2, lastEventId: 'e' },
      },
    } as const;
    await expect(stream.sendEvent(baseline)).rejects.toThrow(
      'HISTORY_TOO_LARGE',
    );
    expect(JSON.parse(String((await error)[0]))).toEqual({
      v: 1,
      kind: 'history-error',
      requestId,
      sessionId: 's',
      watermark: { epoch: 'epoch', afterSeq: 1 },
      code: 'TOO_LARGE',
    });
    await expect(stream.sendEvent({ ...baseline, seq: 2 })).rejects.toThrow();
    expect(await call(ws, 'capacity.get', {})).toMatchObject({ ok: true });
  },
);

it('serializes a multi-page baseline before queued live traffic and rejects stale grant delivery', async () => {
  logHead = 1;
  const ws = await bound();
  const { id: requestId } = await call(ws, 'session.attach', session);
  const stream = subscription;
  if (!stream) throw new Error('missing subscription');
  const received = collect(ws, 3);
  const baseline = {
    v: 1,
    kind: 'evt',
    type: 'worker:baseline',
    sessionId: 's',
    seq: 1,
    ts: 2,
    epoch: 'epoch',
    payload: {
      events: [event('a'.repeat(600000)), event('b'.repeat(600000))],
      historyMark: { count: 2, lastEventId: 'e' },
    },
  } as const;
  const turnBegin = {
    ...baseline,
    seq: 2,
    type: 'worker:turn.begin',
    payload: { turnId: 'turn' },
  };
  await Promise.all([stream.sendEvent(baseline), stream.sendEvent(turnBegin)]);
  const frames = await received;
  expect(HistoryPagesSchema.parse(frames.slice(0, 2))[0]).toMatchObject({
    requestId,
    source: 'baseline',
    seq: 1,
  });
  expect(frames[2]).toEqual(turnBegin);
  await tokens.revoke(credential.tokenId);
  await expect(stream.sendEvent({ ...turnBegin, seq: 3 })).rejects.toThrow();
  expect(frames).toHaveLength(3);
});

it('preflights the total history budget and rejects snapshot delivery before page zero', async () => {
  const emit = jest.fn();
  const channel = new HistoryChannel(emit);
  const stream = channel.attach(session, 'req', async () => true);
  const large = event('x'.repeat(1000000));
  await expect(
    stream.sendSnapshot(
      {
        mode: 'snapshot',
        events: Array.from({ length: 17 }, () => large),
        live: false,
        lock: { state: 'free' },
        liveState: null,
        work: [],
        outcomes: [],
        watermark: 0,
        next: null,
      },
      jest.fn(),
    ),
  ).rejects.toThrow('HISTORY_TOO_LARGE');
  expect(emit).not.toHaveBeenCalled();
});

it('keeps capacity commands idempotent and returns FULL independently from PRESSURE', async () => {
  const ws = await bound();
  const change = { controllerId, operationId: 'limit', limit: 1 };
  const { result } = await call(ws, 'capacity.set', change);
  expect(result).toMatchObject({ state: 'applied', result: { limit: 1 } });
  expect(await call(ws, 'capacity.set', change)).toMatchObject({ result });
  expect(
    await call(ws, 'operation.get', {
      controllerId,
      operationId: 'limit',
      workspaceId: null,
    }),
  ).toMatchObject({ result });
  expect(await call(ws, 'session.continue', turn)).toMatchObject({
    result: { state: 'accepted' },
  });
  const callStart = await registry.reserveWork({
    scope: { workspaceId: session.workspaceId },
    command: { controllerId, operationId: id('blocked') },
    fingerprint: 'blocked',
  });
  expect(callStart.receipt).toMatchObject({
    state: 'refused',
    error: { code: 'FULL' },
  });
});

it('fails closed on protocol 2 when workspace registry is absent', async () => {
  await stop();
  await start(false);
  const legacy = await connect(credential.token, 1);
  const ws = await bound();
  expect(await call(legacy, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 1, grant },
  });
  expect(await call(ws, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { machineId: 'm', workspaceIds: [] } },
  });
  expect(await call(ws, 'workspaces.list', {})).toMatchObject({
    ok: true,
    result: [],
  });
  expect(await call(ws, 'sessions.list', { workspaceId: 'w' })).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
  });
  expect(await call(ws, 'session.continue', turn)).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
});

it('blocks methods, watches, history, cards, and machine.info on live workspace removal while keeping protocol 1 unchanged', async () => {
  const ws = await bound();
  const legacy = await connect(credential.token, 1);
  logHead = 1;
  expect(
    await call(ws, 'work.watch', { epoch: 'previous', revision: 0 }),
  ).toMatchObject({
    ok: true,
    result: { items: [] },
  });
  expect(await call(ws, 'session.attach', session)).toMatchObject({
    ok: true,
    result: { mode: 'log' },
  });
  const stream = subscription;
  if (!stream) throw new Error('missing subscription');

  const continued = await call(ws, 'session.continue', turn);
  expect(continued).toMatchObject({
    ok: true,
    result: { state: 'accepted' },
  });
  const workRef = RefSchema.parse(continued.result.work);
  await registry.registerCard({
    ...workRef,
    requestId: id('perm-1'),
    kind: 'permission',
    tool: 'Bash',
    argumentsJson: '{}',
    always: false,
    deadline: null,
    cause: null,
    outcome: null,
  });
  await registry.registerCard({
    ...workRef,
    requestId: id('quest-1'),
    kind: 'question',
    questions: [
      {
        question: 'Proceed?',
        header: 'Confirm',
        multiSelect: false,
        options: [{ label: 'Yes', description: 'Continue' }],
      },
    ],
    answerable: true,
    deadline: null,
    cause: null,
    outcome: null,
  });

  // Remove the workspace from the live registry while the socket stays connected.
  registeredWorkspaces.delete('w');

  expect(await call(ws, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { machineId: 'm', workspaceIds: [] } },
  });
  expect(await call(ws, 'workspaces.list', {})).toMatchObject({
    ok: true,
    result: [],
  });
  expect(await call(ws, 'sessions.list', { workspaceId: 'w' })).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
  });
  // Protocol 1 keeps using its handle directly.
  expect(await call(legacy, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 1, grant },
  });

  for (const [method, params] of [
    ['models.list', { workspaceId: 'w' }],
    [
      'session.start',
      {
        controllerId,
        operationId: 'op-start',
        workspaceId: 'w',
        prompt: turn.prompt,
        settings: turn.settings,
        wait: turn.wait,
      },
    ],
    ['session.continue', { ...turn, operationId: 'op-cont' }],
    ['session.attach', session],
    ['session.detach', session],
    ['work.get', workRef],
    ['work.stop', { controllerId, operationId: 'op-stop', ...workRef }],
    [
      'work.policy.set',
      { controllerId, operationId: 'op-policy', ...workRef, questionMs: 5000 },
    ],
    [
      'session.mode.set',
      {
        controllerId,
        operationId: 'op-mode',
        target: workRef,
        revision: 0,
        mode: 'plan',
      },
    ],
    [
      'session.mode.set',
      {
        controllerId,
        operationId: 'op-mode-sess',
        target: session,
        revision: 0,
        mode: 'plan',
      },
    ],
    [
      'permission.respond',
      {
        controllerId,
        operationId: 'op-perm',
        ...workRef,
        requestId: 'perm-1',
        value: { decision: 'allow' },
      },
    ],
    [
      'question.respond',
      {
        controllerId,
        operationId: 'op-quest',
        ...workRef,
        requestId: 'quest-1',
        answers: { 'Proceed?': 'Yes' },
      },
    ],
    [
      'operation.get',
      { controllerId, operationId: 'op-fence', workspaceId: 'w' },
    ],
  ] as const) {
    expect(await call(ws, method, params)).toMatchObject({
      ok: false,
      error: { code: 'NOT_PERMITTED' },
    });
  }
  expect(
    await registry.journal.withLock(async (tx) =>
      tx.inspectCommand({ controllerId, operationId: id('op-fence') }),
    ),
  ).toEqual({ kind: 'missing' });

  expect(await call(ws, 'work.list', {})).toMatchObject({
    ok: true,
    result: { items: [] },
  });

  // Subscribed attach and watch streams emit no further frames for the removed workspace.
  const sentBefore = sockets.length;
  expect(sentBefore).toBeGreaterThan(0);
  const strayFrames: unknown[] = [];
  ws.on('message', (data) => strayFrames.push(JSON.parse(data.toString())));
  await expect(
    stream.sendEvent({
      v: 1,
      kind: 'evt',
      type: 'worker:turn.begin',
      sessionId: 's',
      seq: 1,
      ts: 2,
      epoch: 'epoch',
      payload: { turnId: 'turn' },
    }),
  ).rejects.toThrow('HISTORY_FAILED');
  await registry.recordEnded(workRef, 'ended', 'done');
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(strayFrames).toEqual([]);
});

it('stops multi-page history delivery before the next page when workspace access is removed', async () => {
  const emitted: unknown[] = [];
  const channel = new HistoryChannel((frame) => {
    emitted.push(frame);
    registeredWorkspaces.delete('w');
  });
  const stream = channel.attach(session, 'req-pages', async () =>
    registeredWorkspaces.has(session.workspaceId),
  );
  await expect(
    stream.sendSnapshot(
      {
        mode: 'snapshot',
        events: [event('a'.repeat(600000)), event('b'.repeat(600000))],
        live: false,
        lock: { state: 'free' },
        liveState: null,
        work: [],
        outcomes: [],
        watermark: 0,
        next: null,
      },
      jest.fn(),
    ),
  ).rejects.toThrow('HISTORY_FAILED');
  expect(emitted).toHaveLength(1);
});

it('rejects running requests in flight when the workspace is removed mid-flight', async () => {
  const ws = await bound();

  // 1) In-flight V2 models.list awaiting catalog resolution.
  let enteredModels!: () => void;
  const modelsEntered = new Promise<void>((done) => {
    enteredModels = done;
  });
  let releaseModels!: () => void;
  const modelsGate = new Promise<void>((done) => {
    releaseModels = done;
  });
  models.mockImplementation(async () => {
    enteredModels();
    await modelsGate;
    return { revision: 1, defaultModel: null, models: [] };
  });
  const inFlightModels = call(ws, 'models.list', { workspaceId: 'w' });
  await modelsEntered;

  // 2) In-flight V2 operation.get waiting behind the journal lock on a second socket.
  const wsOp = await bound();
  let releaseJournal!: () => void;
  const journalGate = new Promise<void>((done) => {
    releaseJournal = done;
  });
  const heldJournal = registry.journal.withLock(() => journalGate);
  const lockSpy = jest.spyOn(registry.journal, 'withLock');
  const inFlightOperation = call(wsOp, 'operation.get', {
    ...key,
    operationId: 'op-inflight',
  });
  while (!lockSpy.mock.calls.length)
    await new Promise((done) => setImmediate(done));
  lockSpy.mockRestore();

  // 3) In-flight inherited sessions.list awaiting options.handle on a second socket.
  const ws2 = await bound();
  let releaseHandle!: () => void;
  handleGate = new Promise<void>((done) => {
    releaseHandle = done;
  });
  const inFlightSessions = call(ws2, 'sessions.list', { workspaceId: 'w' });
  await new Promise((done) => setImmediate(done));

  // Remove the workspace while all three requests are in flight.
  registeredWorkspaces.delete('w');
  releaseModels();
  releaseJournal();
  releaseHandle();
  await heldJournal;

  expect(await inFlightModels).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
  expect(await inFlightOperation).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
  expect(await inFlightSessions).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
  });
  expect(
    await registry.journal.withLock(async (tx) =>
      tx.inspectCommand({
        controllerId,
        operationId: id('op-inflight'),
      }),
    ),
  ).toEqual({ kind: 'missing' });
});

it('drops queued incoming requests, buffered work pages, and queued outbound notices and history frames on workspace removal', async () => {
  const ws = await bound();
  logHead = 1;
  expect(
    await call(ws, 'work.watch', { epoch: 'previous', revision: 0 }),
  ).toMatchObject({ ok: true, result: { items: [] } });
  expect(await call(ws, 'session.attach', session)).toMatchObject({
    ok: true,
    result: { mode: 'log' },
  });
  const stream = subscription;
  if (!stream) throw new Error('missing subscription');

  // Seed two large works so work.list spans two pages and buffers page 2 in `this.page`.
  expect(
    await call(ws, 'capacity.set', {
      controllerId,
      operationId: 'cap-2',
      limit: 2,
    }),
  ).toMatchObject({ ok: true, result: { state: 'applied' } });
  const firstWork = await registry.reserveWork({
    command: { controllerId, operationId: id('op-page-1') },
    scope: { workspaceId: session.workspaceId },
    sessionId: session.sessionId,
    fingerprint: 'fp-1',
  });
  const secondWork = await registry.reserveWork({
    command: { controllerId, operationId: id('op-page-2') },
    scope: { workspaceId: session.workspaceId },
    sessionId: null,
    fingerprint: 'fp-2',
  });
  if (firstWork.status !== 'reserved' || secondWork.status !== 'reserved')
    throw new Error('Expected reserved works');
  const hugeArgs = 'x'.repeat(600_000);
  const firstRef = {
    workspaceId: firstWork.work.workspaceId,
    workId: firstWork.work.workId,
    generation: firstWork.work.generation,
  };
  const secondRef = {
    workspaceId: secondWork.work.workspaceId,
    workId: secondWork.work.workId,
    generation: secondWork.work.generation,
  };
  await registry.registerCard({
    ...firstRef,
    requestId: id('card-1'),
    kind: 'permission',
    tool: 'Bash',
    argumentsJson: hugeArgs,
    always: false,
    deadline: null,
    cause: null,
    outcome: null,
  });
  await registry.registerCard({
    ...secondRef,
    requestId: id('card-2'),
    kind: 'permission',
    tool: 'Bash',
    argumentsJson: hugeArgs,
    always: false,
    deadline: null,
    cause: null,
    outcome: null,
  });

  const page1 = (await call(ws, 'work.list', {})) as unknown as {
    ok: boolean;
    result: { items: unknown[]; next: string | null };
  };
  expect(page1.ok).toBe(true);
  expect(page1.result.items).toHaveLength(1);
  expect(page1.result.next).toEqual(expect.any(String));

  // Queue an in-flight call on ws so subsequent requests sit in WorkerConnection.receiving.
  let enteredModels!: () => void;
  const modelsEntered = new Promise<void>((done) => {
    enteredModels = done;
  });
  let releaseModels!: () => void;
  const modelsGate = new Promise<void>((done) => {
    releaseModels = done;
  });
  models.mockImplementation(async () => {
    enteredModels();
    await modelsGate;
    return { revision: 1, defaultModel: null, models: [] };
  });
  const headRequest = call(ws, 'models.list', { workspaceId: 'w' });
  await modelsEntered;

  const queuedPage2 = call(ws, 'work.list', { cursor: page1.result.next });
  const queuedContinue = call(ws, 'session.continue', {
    ...turn,
    operationId: 'op-queued-cont',
  });
  const queuedSessions = call(ws, 'sessions.list', { workspaceId: 'w' });

  // Also queue an outbound live event behind a queued baseline on HistorySubscription,
  // and emit a work change while the watch notices queue is triggered.
  const baseline = {
    v: 1,
    kind: 'evt',
    type: 'worker:baseline',
    sessionId: 's',
    seq: 1,
    ts: 2,
    epoch: 'epoch',
    payload: {
      events: [event('a'.repeat(600_000))],
      historyMark: { count: 1, lastEventId: 'e' },
    },
  } as const;
  const queuedEvent = {
    ...baseline,
    seq: 2,
    type: 'worker:turn.begin',
    payload: { turnId: 'turn' },
  } as const;

  const outboundAfterRemove: unknown[] = [];
  const capture = (data: RawData) =>
    outboundAfterRemove.push(JSON.parse(String(data)));
  ws.on('message', capture);

  const sendBaseline = stream.sendEvent(baseline);
  // Queue the follow-up event synchronously behind baseline, then remove workspace before either sends.
  const sendQueuedEvent = stream.sendEvent(queuedEvent);

  registeredWorkspaces.delete('w');
  await registry.recordEnded(firstRef, 'ended', 'done');
  releaseModels();

  expect(await headRequest).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
  expect(await queuedPage2).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
  expect(await queuedContinue).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
  expect(await queuedSessions).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
  });
  await expect(sendBaseline).rejects.toThrow('HISTORY_FAILED');
  await expect(sendQueuedEvent).rejects.toThrow('HISTORY_FAILED');
  await new Promise((done) => setTimeout(done, 25));
  ws.off('message', capture);

  // Only the 4 request replies were sent after removal; neither work.changed nor queuedEvent arrived.
  expect(
    outboundAfterRemove.filter((f) => (f as { kind?: string }).kind !== 'res'),
  ).toEqual([]);
});

it('applies the live workspace set on a later reconnect with the same token', async () => {
  const first = await bound();
  expect(await call(first, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { machineId: 'm', workspaceIds: ['w'] } },
  });
  first.close();

  registeredWorkspaces.delete('w');

  const reconnected = new WebSocket('ws://127.0.0.1:' + server.port + '/rpc');
  sockets.push(reconnected);
  await once(reconnected, 'open');
  expect(
    await call(reconnected, 'hello', {
      protocol: { min: 1, max: 2 },
      client: { name: 'fixture', version: '2' },
    }),
  ).toMatchObject({ ok: true, result: { protocol: 2 } });
  expect(
    await call(reconnected, 'auth', { token: credential.token }),
  ).toMatchObject({
    ok: true,
    result: {
      role: 'client',
      tokenId: credential.tokenId,
      grant: { machineId: 'm', workspaceIds: [] },
    },
  });
  expect(
    await call(reconnected, 'controller.bind', { controllerId }),
  ).toMatchObject({ ok: true });
  expect(await call(reconnected, 'machine.info', {})).toMatchObject({
    ok: true,
    result: { protocol: 2, grant: { machineId: 'm', workspaceIds: [] } },
  });
  expect(await call(reconnected, 'workspaces.list', {})).toMatchObject({
    ok: true,
    result: [],
  });
  expect(
    await call(reconnected, 'sessions.list', { workspaceId: 'w' }),
  ).toMatchObject({
    ok: false,
    error: { code: 'NOT_FOUND_OR_FORBIDDEN' },
  });
  expect(await call(reconnected, 'session.continue', turn)).toMatchObject({
    ok: false,
    error: { code: 'NOT_PERMITTED' },
  });
});
