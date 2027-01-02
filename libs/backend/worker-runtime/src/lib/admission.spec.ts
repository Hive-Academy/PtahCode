import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  IdSchema,
  type Card,
  type Id,
  type Live,
  type Ref,
  type Turn,
  type Work,
} from '@ptah-extension/worker-protocol';
import {
  EngineAdmission,
  type Admission,
  type Answer,
  type Emit,
  type EngineHandle,
  type RecoveryOwner,
} from './engine-admission';
import { ProfileFailure } from './worker-methods';
import { workerDirectoryLockPath, workerPaths, workJournalPath } from './paths';
import { FileLockBusyError } from './file-lock';
import { WorkerSessionIndex } from './worker-session-index';
import type { ProfileContext } from './profile-dispatch';
import { WorkerService } from './worker-service';
import { WorkspaceRegistry } from './workspace-registry';
import { TokenStore } from './token-store';
import { PairingWindow } from './pairing-window';
import { isAdminAddress } from './worker-server';

const id = (s: string) => IdSchema.parse(s);
const workspaceId = id('project');
const sessionId = id('session');
const command = (name: string) => ({
  controllerId: id('controller'),
  operationId: id(name),
});
const turn = (name: string): Turn => ({
  ...command(name),
  workspaceId,
  prompt: '/plain',
  wait: { questionMs: null, hookMs: 1000 },
  settings: { mode: 'ask', model: 'model', effort: 'max', catalogRevision: 1 },
});
const peer: ProfileContext = {
  actorKey: 'actor',
  tokenId: 'token',
  grant: { workspaceIds: [workspaceId], machineId: 'worker' },
  requestId: 'request',
  check: async () => undefined,
  afterReply: () => undefined,
};
const admin: ProfileContext = {
  ...peer,
  actorKey: null,
  tokenId: null,
  grant: null,
};
function live(ref: Ref, revision = 1): Live {
  return {
    generation: ref.generation,
    revision,
    confirmed: turn('settings').settings,
    planning: false,
    changedBy: null,
  };
}
function permission(ref: Ref): Card {
  return {
    ...ref,
    kind: 'permission',
    tool: 'Edit',
    argumentsJson: '{}',
    always: true,
    deadline: null,
    cause: null,
    requestId: id('permission'),
    outcome: null,
  };
}
function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
let directory: string;
let runtime: EngineAdmission;
let service: WorkerService;
let submitted: string[];
let errors: unknown[];
let spawnAttempted: boolean | undefined;
let proof: 'ended' | 'unknown';
let prepared: Admission[];
let emit: Emit;
let ready: ReturnType<typeof gate<Live>>;
let stopped: Ref[];
let recovered: RecoveryOwner[];
let answered: Array<{ ref: Ref; requestId: Id; value: Answer }>;
/** Runs where the engine opens its gate for edits under the new mode. */
let onGateOpen: ((mode: Live['confirmed']['mode']) => void) | undefined;
/** Runs between the acknowledgement of a change and its record. */
let beforeRecord: ((next: Live) => Promise<void>) | undefined;
let submitGate: ReturnType<typeof gate<void>> | undefined;
let submitEntered: ReturnType<typeof gate<void>> | undefined;
const unavailable = async (): Promise<never> => {
  throw new Error('Unused host handler');
};
function profile() {
  return runtime.profile({
    'session.attach': unavailable,
    'session.detach': unavailable,
    'admin.grants.revoke': unavailable,
    'models.list': unavailable,
  });
}
function handlers() {
  return profile().handlers;
}
function work(ref: Ref): Work {
  const work = runtime.registry.getWork(ref);
  if (!work) throw new Error('Missing work');
  return work;
}
const used = () => runtime.registry.capacity.snapshot().used;
async function boot(limit = 1) {
  const paths = workerPaths(directory);
  const registry = new WorkspaceRegistry(paths);
  runtime = await EngineAdmission.open(paths, {
    journal: { workerId: 'worker' },
    capacity: { cliLimit: limit },
    sessions: new WorkerSessionIndex(async () => [sessionId]),
    openSession: (session) => service.openSession(session.sessionId),
    validate: async () => undefined,
    onError: (error) => errors.push(error),
    engine: {
      async recover(owner) {
        recovered.push(owner);
        return proof;
      },
      prepare(input, send) {
        prepared.push(input);
        emit = send;
        expect(runtime.registry.getWorkEntry(input.ref)?.stage).toBe('intent');
        expect(runtime.registry.listWorks()).toContainEqual(
          expect.objectContaining(input.ref),
        );
        const handle: EngineHandle = {
          ready: ready.promise,
          get spawnAttempted() {
            return spawnAttempted;
          },
          submit: async (text) => {
            submitted.push(text);
            submitEntered?.resolve();
            if (submitGate) await submitGate.promise;
          },
          async stop() {
            stopped.push(input.ref);
            return proof;
          },
          async change(mode, _operationId, confirm) {
            const current = work(input.ref).live ?? live(input.ref);
            const next: Live = {
              ...current,
              confirmed: { ...current.confirmed, mode },
              revision: current.revision + 1,
              changedBy: { mine: false, displayName: 'Controller' },
            };
            await beforeRecord?.(next);
            if (onGateOpen) {
              await confirm?.(next);
              onGateOpen(mode);
            }
            return next;
          },
          async answer(requestId, value, by) {
            answered.push({ ref: input.ref, requestId, value });
            const entry = runtime.registry
              .getWorkEntry(input.ref)
              ?.cards.get(requestId);
            if (!entry) throw new Error('Missing card');
            expect(entry.answerDelivery).toBe('claimed');
            if ('decision' in value && entry.card.kind === 'permission') {
              return {
                ...entry.card,
                outcome: {
                  kind: 'permission',
                  source: 'client',
                  value,
                  by: { mine: false, displayName: by.displayName },
                  operationId: by.operationId,
                },
              };
            }
            if ('answers' in value && entry.card.kind === 'question') {
              return {
                ...entry.card,
                outcome: {
                  kind: 'question',
                  source: 'client',
                  answers: value.answers,
                  by: { mine: false, displayName: by.displayName },
                  operationId: by.operationId,
                },
              };
            }
            throw new Error('Mismatched card answer kind');
          },
          async setQuestionWait() {
            return;
          },
        };
        return handle;
      },
    },
  });
  service = new WorkerService({
    paths,
    registry,
    workspacePaths: [],
    argv: [],
    onSigterm: false,
    driver: { onAppendFailed: jest.fn() },
    releaseLocks: async () => undefined,
    readiness: async () => ({ ready: true, checks: [] }),
    port: 0,
    identity: { machineId: 'worker', displayName: 'machine', ptahVersion: '1' },
    pairing: new PairingWindow(registry, 'worker'),
    tokens: new TokenStore(paths),
    handle: async () => ({}),
    admission: runtime,
    adminKey: new Uint8Array(32),
    profile2: profile(),
  });
  await service.start();
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'admit-'));
  proof = 'ended';
  spawnAttempted = undefined;
  submitted = [];
  errors = [];
  prepared = [];
  stopped = [];
  recovered = [];
  answered = [];
  ready = gate<Live>();
  onGateOpen = undefined;
  beforeRecord = undefined;
  submitGate = undefined;
  submitEntered = undefined;
  await boot();
});
afterEach(async () => {
  await service.stop();
  await rm(directory, { recursive: true, force: true });
});
async function start(name = 'start') {
  const result = await runtime.admit(turn(name), peer);
  if (result.state !== 'accepted') throw new Error(JSON.stringify(result));
  return result.work;
}
async function submit(ref: Ref) {
  const sent = gate<void>();
  const off = runtime.registry.onPublish((change) => {
    if (change.kind === 'work.changed' && change.work.state === 'running')
      sent.resolve();
  });
  ready.resolve(live(ref));
  await sent.promise;
  off();
}
it('publishes only the validated local address and removes both endpoints', async () => {
  const paths = workerPaths(directory);
  const record = JSON.parse(await readFile(paths.endpoint, 'utf8'));
  expect(isAdminAddress(paths, record.admin)).toBe(true);
  expect(Object.keys(record).sort()).toEqual([
    'admin',
    'host',
    'machineId',
    'pid',
    'port',
  ]);
  await service.stop();
  await expect(stat(paths.endpoint)).rejects.toMatchObject({ code: 'ENOENT' });
  if (process.platform !== 'win32')
    await expect(stat(record.admin.path)).rejects.toMatchObject({
      code: 'ENOENT',
    });
});

it('reserves before prepare, refuses queues, cancels before ready and fences late binding', async () => {
  const ref = await start();
  expect(used()).toBe(1);
  expect(await start()).toEqual(ref);
  expect(prepared).toHaveLength(1);
  expect(await runtime.admit(turn('other'), peer)).toMatchObject({
    state: 'refused',
    error: { code: 'FULL' },
  });
  await emit({ kind: 'ownership', form: 'systemd' });
  await handlers()['work.stop']({ ...ref, ...command('stop') }, peer);
  ready.resolve(live(ref));
  await emit({ kind: 'session', sessionId });
  expect(work(ref)).toMatchObject({ state: 'interrupted', sessionId: null });
  expect(stopped).toEqual([ref]);
  expect(submitted).toEqual([]);
  expect(used()).toBe(0);
});

it('confirms exact settings, supports pre-ID and idle mode changes, and spools decisions to both logs once', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'windows-job' });
  await submit(ref);
  expect(submitted).toEqual(['/plain']);
  expect(
    await handlers()['session.mode.set'](
      { ...command('mode'), target: ref, mode: 'plan', revision: 1 },
      peer,
    ),
  ).toMatchObject({ state: 'applied', result: { revision: 2 } });
  await emit(permission(ref));
  const params = {
    ...command('answer'),
    ...ref,
    requestId: id('permission'),
    value: { decision: 'always' as const },
  };
  const answer = await handlers()['permission.respond'](params, peer);
  expect(answer).toMatchObject({
    state: 'applied',
    result: { outcome: { kind: 'permission' } },
  });
  expect(await handlers()['permission.respond'](params, peer)).toEqual(answer);
  await handlers()['work.policy.set'](
    { ...command('wait'), ...ref, questionMs: 1200 },
    peer,
  );
  expect(work(ref).wait.questionMs).toBe(1200);
  await emit({ kind: 'session', sessionId });
  await emit({ kind: 'session', sessionId });
  const log = service.writer(sessionId).log;
  expect(log.replay().map((e) => e.type)).toEqual([
    'worker:permission.answered',
  ]);
  expect(log.replayCanonical().map((e) => e.type)).toEqual([
    'worker:settings.confirmed',
    'worker:settings.confirmed',
    'worker:permission.outcome',
  ]);
  await emit({ kind: 'ended', reason: 'done' });
  expect(used()).toBe(0);
  const idle = {
    ...command('idle'),
    target: { workspaceId, sessionId },
    mode: 'ask' as const,
    revision: 2,
  };
  expect(await handlers()['session.mode.set'](idle, peer)).toMatchObject({
    state: 'applied',
    result: { revision: 3 },
  });
  expect(
    await handlers()['session.mode.set'](
      { ...idle, ...command('stale') },
      peer,
    ),
  ).toMatchObject({ state: 'refused' });
  expect(log.canonicalHead).toBe(4);
  expect(errors).toEqual([]);
});

describe('the record of a mode change', () => {
  async function changing(record: () => Promise<void>) {
    const ref = await start();
    await emit({ kind: 'ownership', form: 'windows-job' });
    await submit(ref);
    const { registry } = runtime;
    const confirmLive = registry.confirmLive.bind(registry);
    const entered = gate<void>();
    const spy = jest
      .spyOn(registry, 'confirmLive')
      .mockImplementation(async (target, value) => {
        entered.resolve();
        await record();
        return confirmLive(target, value);
      });
    const opened: unknown[] = [];
    onGateOpen = (mode) => opened.push([mode, work(ref).live?.confirmed.mode]);
    const change = handlers()['session.mode.set'](
      { ...command('mode'), target: ref, mode: 'auto-edit', revision: 1 },
      peer,
    );
    return { ref, spy, opened, change, entered: entered.promise };
  }

  it('ends before the engine opens its gate and runs once', async () => {
    const recording = gate<void>();
    const { spy, opened, change, entered } = await changing(
      () => recording.promise,
    );
    await Promise.race([entered, change]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(opened).toEqual([]);
    recording.resolve();
    expect(await change).toMatchObject({
      state: 'applied',
      result: { revision: 2 },
    });
    expect(opened).toEqual([['auto-edit', 'auto-edit']]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('keeps the gate closed and the old revision when it fails', async () => {
    const { ref, opened, change } = await changing(async () => {
      throw new Error('disk full');
    });
    await expect(change).rejects.toThrow('disk full');
    expect(opened).toEqual([]);
    expect(work(ref).live).toMatchObject({
      revision: 1,
      confirmed: { mode: 'ask' },
    });
  });

  /** Another state of the engine arrives while the client's change runs. */
  async function overtaken(state: (next: Live) => Live) {
    const ref = await start();
    await emit({ kind: 'ownership', form: 'windows-job' });
    await submit(ref);
    const opened: string[] = [];
    onGateOpen = (mode) => opened.push(mode);
    beforeRecord = (next) => emit(state(next));
    const change = handlers()['session.mode.set'](
      { ...command('mode'), target: ref, mode: 'auto-edit', revision: 1 },
      peer,
    );
    return { ref, opened, change };
  }

  // Each state differs from the change in one field only.
  it.each<[string, (next: Live) => Live]>([
    [
      'the same number with another mode',
      (next) => ({ ...next, confirmed: { ...next.confirmed, mode: 'ask' } }),
    ],
    [
      'the same number with another planning flag',
      (next) => ({ ...next, planning: !next.planning }),
    ],
    [
      'a later number with the same settings',
      (next) => ({ ...next, revision: next.revision + 1 }),
    ],
  ])('fails when another state holds %s', async (_name, state) => {
    let stored: Live | undefined;
    const { ref, opened, change } = await overtaken(
      (next) => (stored = state(next)),
    );
    await expect(change).rejects.toThrow('was not recorded');
    expect(opened).toEqual([]);
    expect(stored).toBeDefined();
    expect(work(ref).live).toEqual(stored);
  });

  it('accepts a state that the engine already published', async () => {
    const { ref, opened, change } = await overtaken((next) => next);
    expect(await change).toMatchObject({
      state: 'applied',
      result: { revision: 2 },
    });
    expect(opened).toEqual(['auto-edit']);
    expect(work(ref).live).toMatchObject({ confirmed: { mode: 'auto-edit' } });
  });
});

it('counts newer wakes once above capacity and retains uncertain children until exact operator force', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'tree' });
  await emit({ kind: 'processes', records: [{ pid: 10, startedAt: 123 }] });
  await submit(ref);
  const send = emit;
  await send({ kind: 'turn-ended', cycle: 0, reason: 'sleep', outstanding: 1 });
  expect(used()).toBe(0);
  ready = gate<Live>();
  await start('another');
  await send({ kind: 'wake', cycle: 1 });
  await send({ kind: 'wake', cycle: 1 });
  expect(used()).toBe(2);
  proof = 'unknown';
  expect(
    await handlers()['work.stop']({ ...command('stop'), ...ref }, peer),
  ).toMatchObject({ state: 'unknown' });
  expect(work(ref)).toMatchObject({
    state: 'unknown',
    stopOwnership: 'recorded-tree',
  });
  expect(used()).toBe(2);
  const force = { ...command('force'), ...ref, force: true };
  const stop = handlers()['admin.work.stop'];
  await expect(stop(force, peer)).rejects.toThrow();
  expect(
    await stop(
      { ...force, ...command('wrong'), generation: ref.generation + 1 },
      admin,
    ),
  ).toMatchObject({ state: 'refused', error: { code: 'STALE' } });
  expect(used()).toBe(2);
  const interrupted = await stop(force, admin);
  expect(interrupted).toMatchObject({
    state: 'applied',
    result: { state: 'interrupted' },
  });
  expect(await stop(force, admin)).toEqual(interrupted);
  await send({ kind: 'ended', reason: 'late' });
  await send({ kind: 'wake', cycle: 2 });
  expect(used()).toBe(1);
  expect(work(ref).state).toBe('interrupted');
});

it('recovers uncertain children before admission with cumulative records, blocks the same session only', async () => {
  const ref = await start();
  await emit({ kind: 'session', sessionId });
  await emit({ kind: 'ownership', form: 'tree' });
  const records = [
    { pid: 10, startedAt: 123 },
    { pid: 11, startedAt: 456 },
  ];
  for (const record of records)
    await emit({ kind: 'processes', records: [record] });
  await submit(ref);
  proof = 'unknown';
  await service.stop();
  await boot(2);
  expect(recovered).toEqual([
    { ref, form: 'tree', records, containerName: prepared[0].containerName },
  ]);
  expect(runtime.registry.listWorks()).toContainEqual(
    expect.objectContaining({ ...ref, state: 'unknown' }),
  );
  expect(used()).toBe(1);
  expect(
    await runtime.admit({ ...turn('again'), sessionId }, peer),
  ).toMatchObject({ state: 'refused', error: { code: 'TURN_IN_FLIGHT' } });
  ready = gate<Live>();
  await start('other');
  expect(used()).toBe(2);
  proof = 'ended';
  expect(
    await handlers()['admin.work.stop'](
      { ...command('operator'), ...ref },
      admin,
    ),
  ).toMatchObject({ state: 'applied', result: { state: 'interrupted' } });
  expect(used()).toBe(1);
  expect(submitted).toEqual(['/plain']);
});

it('requires process evidence for tree recovery even when the port returns ended', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'tree' });
  await emit({ kind: 'ended', reason: 'CLI exit' });
  expect(used()).toBe(1);
  await service.stop();
  await boot();
  expect(work(ref)).toMatchObject({
    state: 'unknown',
    stopOwnership: 'unconfirmed',
  });
  expect(used()).toBe(1);
});

it('keeps staged outcomes and both heads private until projection sync', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'systemd' });
  await emit({ kind: 'session', sessionId });
  await submit(ref);
  await emit(permission(ref));
  const writer = service.writer(sessionId);
  const before = writer.log.canonicalHead;
  const entered = gate<void>(),
    release = gate<void>();
  const append = writer.log.append2.bind(writer.log);
  jest.spyOn(writer.log, 'append2').mockImplementationOnce(async (record) => {
    entered.resolve();
    await release.promise;
    return append(record);
  });
  const answer = handlers()['permission.respond'](
    {
      ...command('choice'),
      ...ref,
      requestId: id('permission'),
      value: { decision: 'deny' },
    },
    peer,
  );
  await entered.promise;
  try {
    expect(runtime.registry.getPendingPublications()).toHaveLength(1);
    expect(
      runtime.registry.projectWork(ref, 'actor')?.cards[0].outcome,
    ).toBeNull();
    expect(writer.log.canonicalHead).toBe(before);
    expect(writer.head).toBe(0);
  } finally {
    release.resolve();
  }
  await answer;
  expect(writer.head).toBe(1);
  expect(writer.log.canonicalHead).toBe(before + 1);
  expect(
    runtime.registry.projectWork(ref, 'actor')?.cards[0].outcome?.by.mine,
  ).toBe(true);
  expect(
    runtime.registry.projectWork(ref, 'peer')?.cards[0].outcome?.operationId,
  ).toBeNull();
});

it('refuses mismatched effort before input and never retries it', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'systemd' });
  const done = gate<void>();
  const off = runtime.registry.onPublish(() => {
    if (work(ref).state === 'interrupted') done.resolve();
  });
  ready.resolve({
    ...live(ref),
    confirmed: { ...turn('start').settings, effort: 'xhigh' },
  });
  await done.promise;
  off();
  expect(await runtime.admit(turn('start'), peer)).toMatchObject({
    state: 'refused',
    error: { code: 'SETTINGS_REFUSED' },
  });
  expect(submitted).toEqual([]);
  expect(stopped).toEqual([ref]);
  expect(used()).toBe(0);
});

it('signals after an unsynced process event and retains the slot despite a positive stop response', async () => {
  const ref = await start();
  await emit({ kind: 'ownership', form: 'tree' });
  await emit({ kind: 'processes', records: [{ pid: 20, startedAt: 200 }] });
  jest
    .spyOn(runtime.registry, 'recordProcesses')
    .mockRejectedValueOnce(new Error('sync failed'));
  const unknown = gate<void>();
  const off = runtime.registry.onPublish(() => {
    if (work(ref).state === 'unknown') unknown.resolve();
  });
  await expect(
    emit({ kind: 'processes', records: [{ pid: 21, startedAt: 201 }] }),
  ).rejects.toThrow('sync failed');
  await unknown.promise;
  off();
  await emit({ kind: 'ended', reason: 'late' });
  expect(used()).toBe(1);
  expect(stopped).toEqual([ref]);
  expect(work(ref).state).toBe('unknown');
});

it('runs the final grant check under the lock before creating the reservation', async () => {
  const check = jest
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('revoked'));
  await expect(
    runtime.admit(turn('revoked'), { ...peer, check }),
  ).rejects.toThrow('revoked');
  expect(prepared).toHaveLength(0);
  expect(used()).toBe(0);
});

it.each(['systemd', 'windows-job'] as const)(
  'proves the persisted %s container ended before a new turn',
  async (form) => {
    const ref = await start();
    await emit({ kind: 'ownership', form });
    proof = 'unknown';
    await service.stop();
    proof = 'ended';
    await boot();
    expect(recovered).toEqual([
      { ref, containerName: prepared[0].containerName, form, records: [] },
    ]);
    expect(work(ref).state).toBe('interrupted');
    expect(used()).toBe(0);
    await start('next');
    expect(used()).toBe(1);
  },
);

it('records refused when work ends before submit, and unknown when work ends or force-stops while submit is in flight', async () => {
  await start('before');
  await emit({ kind: 'ownership', form: 'systemd' });
  await emit({ kind: 'ended', reason: 'before submit' });
  expect(
    await runtime.registry.lookupOrFence({
      ...command('before'),
      workspaceId,
    }),
  ).toMatchObject({ state: 'refused', error: { code: 'CLOSING' } });

  ready = gate<Live>();
  submitGate = gate<void>();
  submitEntered = gate<void>();
  const midRef = await start('mid');
  await emit({ kind: 'ownership', form: 'systemd' });
  ready.resolve(live(midRef));
  await submitEntered.promise;
  await emit({ kind: 'ended', reason: 'during submit' });
  expect(
    await runtime.registry.lookupOrFence({ ...command('mid'), workspaceId }),
  ).toMatchObject({ state: 'unknown', work: midRef });
  submitGate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    await runtime.registry.lookupOrFence({ ...command('mid'), workspaceId }),
  ).toMatchObject({ state: 'unknown', work: midRef });

  ready = gate<Live>();
  submitGate = gate<void>();
  submitEntered = gate<void>();
  const forceRef = await start('force-mid');
  await emit({ kind: 'ownership', form: 'tree' });
  ready.resolve(live(forceRef));
  await submitEntered.promise;
  await emit({ kind: 'ended', reason: 'unproved during submit' });
  await handlers()['admin.work.stop'](
    { ...command('op-force'), ...forceRef, force: true },
    admin,
  );
  expect(
    await runtime.registry.lookupOrFence({
      ...command('force-mid'),
      workspaceId,
    }),
  ).toMatchObject({ state: 'unknown', work: forceRef });
  submitGate.resolve();
  await service.stop();
  await boot();
  expect(
    await runtime.registry.lookupOrFence({ ...command('mid'), workspaceId }),
  ).toMatchObject({ state: 'unknown', work: midRef });
  expect(
    await runtime.registry.lookupOrFence({
      ...command('force-mid'),
      workspaceId,
    }),
  ).toMatchObject({ state: 'unknown', work: forceRef });
});

function lockName(file: string): string {
  const absolute = resolve(file);
  const canonical = join(realpathSync(dirname(absolute)), basename(absolute));
  const digest = createHash('sha256')
    .update(canonical)
    .digest('hex')
    .slice(0, 32);
  return `ptah-worker-lock-${userInfo().uid}-${digest}`;
}

async function holdDirectoryLockInChild(file: string): Promise<ChildProcess> {
  const script = `
    const net = require('node:net');
    const server = net.createServer((socket) => socket.destroy());
    server.on('error', (error) => { console.error(error.code); process.exit(2); });
    server.listen('\\0' + process.argv[1], () => process.stdout.write('ready\\n'));
  `;
  const child = spawn(process.execPath, ['-e', script, lockName(file)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ready, fail) => {
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`holder exited ${code}`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('ready')) ready();
    });
  });
  child.removeAllListeners('exit');
  return child;
}

it('blocks a second start against a live composition without modifying journal bytes or calling engine.recover, and frees on failed start or dead process', async () => {
  const paths = workerPaths(directory);
  await start('owned-work');
  const liveBytes = await readFile(workJournalPath(paths));
  const secondRecover = jest.fn(async () => 'ended' as const);
  const openSecond = () =>
    EngineAdmission.open(paths, {
      journal: { workerId: 'worker' },
      capacity: { cliLimit: 1 },
      sessions: new WorkerSessionIndex(async () => []),
      openSession: () => {
        throw new Error('Should not open session');
      },
      validate: async () => undefined,
      onError: () => undefined,
      engine: {
        recover: secondRecover,
        prepare: () => {
          throw new Error('Should not prepare');
        },
      },
    });

  await expect(openSecond()).rejects.toBeInstanceOf(FileLockBusyError);
  expect(secondRecover).not.toHaveBeenCalled();
  expect(await readFile(workJournalPath(paths))).toEqual(liveBytes);

  await service.stop();

  // Failed WorkerService.start() releases the lock held by its admission.
  const failingAdmission = await EngineAdmission.open(paths, {
    journal: { workerId: 'worker' },
    capacity: { cliLimit: 1 },
    sessions: new WorkerSessionIndex(async () => []),
    openSession: () => {
      throw new Error('Should not open session');
    },
    validate: async () => undefined,
    onError: () => undefined,
    engine: {
      recover: secondRecover,
      prepare: () => {
        throw new Error('Should not prepare');
      },
    },
  });
  const registry = new WorkspaceRegistry(paths);
  const failingService = new WorkerService({
    paths,
    registry,
    workspacePaths: [],
    argv: [],
    onSigterm: false,
    driver: { onAppendFailed: jest.fn() },
    releaseLocks: async () => undefined,
    readiness: async () => ({
      ready: false,
      checks: [
        { id: 'provider', label: 'Provider', status: 'fail', detail: 'down' },
      ],
    }),
    port: 0,
    identity: { machineId: 'worker', displayName: 'machine', ptahVersion: '1' },
    pairing: new PairingWindow(registry, 'worker'),
    tokens: new TokenStore(paths),
    handle: async () => ({}),
    admission: failingAdmission,
    adminKey: new Uint8Array(32),
    profile2: failingAdmission.profile({
      'session.attach': unavailable,
      'session.detach': unavailable,
      'admin.grants.revoke': unavailable,
      'models.list': unavailable,
    }),
  });
  await expect(failingService.start()).rejects.toThrow('Worker is not ready');

  if (process.platform === 'linux') {
    const tornTail = '{"v":1,"kind":"reservation","truncated';
    await appendFile(workJournalPath(paths), tornTail, 'utf8');
    const tornBytes = await readFile(workJournalPath(paths));
    const child = await holdDirectoryLockInChild(
      workerDirectoryLockPath(paths),
    );
    try {
      await expect(openSecond()).rejects.toBeInstanceOf(FileLockBusyError);
      expect(secondRecover).not.toHaveBeenCalled();
      expect(await readFile(workJournalPath(paths))).toEqual(tornBytes);

      const exited = new Promise((done) => child.once('exit', done));
      child.kill('SIGKILL');
      await exited;
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
      throw error;
    }
  }

  await boot();
});

it('aborts before engine submit if workspace access is removed between session.start and submit', async () => {
  const liveWorkspaces = new Set<string>([workspaceId]);
  const livePeer: ProfileContext = {
    ...peer,
    check: async () => {
      if (!liveWorkspaces.has(workspaceId))
        throw new ProfileFailure('NOT_PERMITTED');
    },
  };
  const receipt = await runtime.admit(turn('mid-remove'), livePeer);
  expect(receipt).toMatchObject({ state: 'accepted' });
  if (receipt.state !== 'accepted')
    throw new Error('Expected accepted receipt');
  const ref = receipt.work;
  await emit({ kind: 'ownership', form: 'systemd' });

  const done = gate<void>();
  const off = runtime.registry.onPublish(() => {
    const state = work(ref).state;
    if (state === 'interrupted' || state === 'running') done.resolve();
  });

  liveWorkspaces.delete(workspaceId);
  ready.resolve(live(ref));
  await done.promise;
  await new Promise((resolve) => setImmediate(resolve));
  off();

  expect(submitted).toEqual([]);
  expect(stopped).toEqual([ref]);
  expect(used()).toBe(0);
});

it('blocks permission and question delivery when workspace access is removed between claim and delivery', async () => {
  const ref = await start('claim-gap');
  await emit({ kind: 'ownership', form: 'systemd' });
  await emit({ kind: 'session', sessionId });
  await submit(ref);
  await emit(permission(ref));
  await emit({
    ...ref,
    kind: 'question',
    requestId: id('question'),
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

  const liveWorkspaces = new Set<string>([workspaceId]);
  const livePeer: ProfileContext = {
    ...peer,
    check: async () => {
      if (!liveWorkspaces.has(workspaceId))
        throw new ProfileFailure('NOT_PERMITTED');
    },
  };

  const origWithLock = runtime.registry.journal.withLock.bind(
    runtime.registry.journal,
  );
  jest
    .spyOn(runtime.registry.journal, 'withLock')
    .mockImplementationOnce(async (fn) => {
      const result = await origWithLock(fn);
      liveWorkspaces.delete(workspaceId);
      return result;
    });

  await expect(
    handlers()['permission.respond'](
      {
        ...command('op-perm-gap'),
        ...ref,
        requestId: id('permission'),
        value: { decision: 'allow' },
      },
      livePeer,
    ),
  ).rejects.toMatchObject({ code: 'NOT_PERMITTED' });
  expect(answered).toEqual([]);
  expect(
    runtime.registry.getWorkEntry(ref)?.cards.get(id('permission'))?.card
      .outcome,
  ).toBeNull();

  liveWorkspaces.add(workspaceId);
  jest
    .spyOn(runtime.registry.journal, 'withLock')
    .mockImplementationOnce(async (fn) => {
      const result = await origWithLock(fn);
      liveWorkspaces.delete(workspaceId);
      return result;
    });

  await expect(
    handlers()['question.respond'](
      {
        ...command('op-quest-gap'),
        ...ref,
        requestId: id('question'),
        answers: { 'Proceed?': 'Yes' },
      },
      livePeer,
    ),
  ).rejects.toMatchObject({ code: 'NOT_PERMITTED' });
  expect(answered).toEqual([]);
  expect(
    runtime.registry.getWorkEntry(ref)?.cards.get(id('question'))?.card.outcome,
  ).toBeNull();
});

it.each([false, true])(
  'keeps open refusal proof safe when spawnAttempted=%s',
  async (attempted) => {
    spawnAttempted = attempted;
    const ref = await start();
    const state = attempted ? 'unknown' : 'interrupted';
    const done = gate<void>();
    const off = runtime.registry.onPublish(() => {
      if (work(ref).state === state) done.resolve();
    });
    const summary =
      'Remote chat cannot use a named Claude account yet. Choose Existing Claude login.';
    const finish = jest.spyOn(runtime.registry, 'recordEnded');
    ready.reject({ code: 'named-unavailable', summary });
    await done.promise;
    off();
    expect(work(ref).state).toBe(state);
    expect(used()).toBe(attempted ? 1 : 0);
    if (!attempted)
      expect(finish).toHaveBeenCalledWith(ref, 'interrupted', summary, {
        submitInFlight: false,
      });
    else expect(finish).not.toHaveBeenCalled();
  },
);

it('ends an operator stop before any spawn without process proof', async () => {
  spawnAttempted = false;
  const ref = await start();
  await handlers()['work.stop']({ ...ref, ...command('operator-stop') }, admin);
  expect(work(ref).state).toBe('interrupted');
  expect(used()).toBe(0);
  expect(submitted).toEqual([]);
});
