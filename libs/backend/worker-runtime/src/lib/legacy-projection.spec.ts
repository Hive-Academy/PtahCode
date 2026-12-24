import { execFileSync } from 'node:child_process';
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  Record2Schema,
  type EventFrame,
} from '@ptah-extension/worker-protocol';
import { SessionFanOut, type FitLegacy } from './fan-out';
import { workerPaths } from './paths';
import {
  SessionEventLog,
  TranscriptUnavailableError,
} from './session-event-log';
import { SessionLogWriter } from './session-log-writer';

let home: string;
let first: string;
let second: string;
let handles: FileHandle;
const fixture = join(
  __dirname,
  '../../../../worker-protocol/src/lib/testing/v2.1.4',
);
const settings = Record2Schema.parse({
  type: 'worker:settings.confirmed',
  payload: {
    generation: 1,
    revision: 1,
    planning: false,
    changedBy: null,
    confirmed: { mode: 'ask', model: 'm', effort: null, catalogRevision: 1 },
  },
});
const card = {
  workspaceId: 'w',
  workId: 'work',
  generation: 1,
  requestId: 'r',
  deadline: null,
  cause: null,
};
const question = Record2Schema.parse({
  type: 'worker:question.request',
  payload: {
    ...card,
    kind: 'question',
    questions: [],
    answerable: true,
    outcome: null,
  },
});
const always = Record2Schema.parse({
  type: 'worker:permission.outcome',
  payload: {
    ...card,
    kind: 'permission',
    tool: 'Edit',
    argumentsJson: '{}',
    always: true,
    outcome: {
      kind: 'permission',
      value: { decision: 'always' },
      by: { displayName: 'Ada', mine: false },
      operationId: 'op',
      source: 'client',
    },
  },
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'projection-'));
  first = join(workerPaths(home).events, 's1.jsonl');
  second = join(dirname(dirname(first)), 'events-v2', 's1.jsonl');
  const handle = await open(home, 'r');
  handles = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});
const reopen = () => SessionEventLog.open(workerPaths(home), 's1');

it('opens when directory sync is unsupported', async () => {
  const sync = jest
    .spyOn(handles, 'sync')
    .mockRejectedValue(
      Object.assign(new Error('directory sync unsupported'), { code: 'EPERM' }),
    );
  const log = await reopen();
  expect(sync).toHaveBeenCalledTimes(3);
  await log.close();
});

it('fails to open on other directory sync errors', async () => {
  const error = Object.assign(new Error('directory sync failed'), {
    code: 'EIO',
  });
  const sync = jest.spyOn(handles, 'sync').mockRejectedValue(error);
  await expect(reopen()).rejects.toBe(error);
  expect(sync).toHaveBeenCalledTimes(1);
});

const json = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, 'utf8'));
const rows = async (path: string): Promise<unknown[]> =>
  (await readFile(path, 'utf8'))
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
function frozen(input: unknown): unknown {
  return JSON.parse(
    execFileSync(process.execPath, [join(fixture, 'reader.cjs')], {
      input: JSON.stringify(input),
      encoding: 'utf8',
    }),
  );
}

it('matches the released trace and saved cursor for every suffix before and after a hidden tail', async () => {
  const trace = (await json(join(fixture, 'log.json'))) as unknown[];
  const cursor = await json(join(fixture, 'cursor.json'));
  await mkdir(dirname(first), { recursive: true });
  await writeFile(
    first,
    trace.map((value) => JSON.stringify(value) + '\n').join(''),
  );
  const log = await reopen();
  const original = log.replay();
  expect(
    original.map(({ seq, type, ts, payload }) => ({
      s: seq,
      t: type,
      ts,
      p: payload,
    })),
  ).toEqual(trace.slice(1));
  expect(log.projection().legacy).toEqual(cursor);
  await log.append2(question);
  await log.append2(settings);
  expect(log.projection()).toEqual({
    legacy: cursor,
    visible: false,
    canonical: { epoch: log.canonicalEpoch, afterSeq: 17 },
  });
  await log.close();
  const next = await reopen();
  expect(next.canonicalEpoch).toBe(log.canonicalEpoch);
  expect(next.epoch).not.toBe(next.canonicalEpoch);
  expect(next.canonicalHead).toBe(17);
  const suffixes = Array.from({ length: 16 }, (_, i) => next.replay(i));
  suffixes.forEach((suffix, i) => expect(suffix).toEqual(original.slice(i)));
  // Load the release bundle once for every frame in all 16 replay windows.
  const accepted = execFileSync(
    process.execPath,
    [
      '-e',
      `
    const {read}=require(process.argv[1]);
    const frames=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    process.stdout.write(JSON.stringify(frames.every(frame=>read(frame).ok)));
  `,
      join(fixture, 'reader.cjs'),
    ],
    { input: JSON.stringify(suffixes.flat()), encoding: 'utf8' },
  );
  expect(accepted).toBe('true');
  expect(await rows(first)).toEqual(trace);
  expect(frozen(await rows(first))).toMatchObject({ ok: true, cursor });
  const writer = new SessionLogWriter(next, new SessionFanOut(), {
    onAppendFailed: jest.fn(),
  });
  const live: EventFrame[] = [];
  writer.fanOut
    .subscribe((frame) => {
      if (frame.kind === 'evt') live.push(frame);
    }, 15)
    .finishReplay();
  await writer.enqueue2(always);
  expect(live).toEqual(next.replay(15));
  const answer = live[0];
  expect(answer).toMatchObject({
    seq: 16,
    type: 'worker:permission.answered',
    payload: { requestId: 'r', decision: 'allow', by: 'Ada' },
  });
  expect(frozen(answer)).toMatchObject({ ok: true });
  expect(next.replayCanonical(17)[0]).toMatchObject(always);
  await next.close();
  const again = await reopen();
  expect(again.projection(17).legacy).toEqual(cursor);
  expect(again.projection(18).legacy.afterSeq).toBe(16);
  await again.close();
});

it('fits buffered and live baselines only for the requesting subscriber', async () => {
  const log = await reopen();
  const fan = new SessionFanOut();
  const writer = new SessionLogWriter(log, fan, { onAppendFailed: jest.fn() });
  const full: EventFrame[] = [];
  const small: EventFrame[] = [];
  const sizes: number[] = [];
  const fit: FitLegacy = (events, bytes) => {
    sizes.push(bytes(events));
    return [];
  };
  const sub = fan.subscribe(
    (frame) => {
      if (frame.kind === 'evt') small.push(frame);
    },
    0,
    fit,
  );
  fan
    .subscribeCanonical((frame) => {
      if (frame.kind === 'evt') full.push(frame);
    }, 0)
    .finishReplay();
  const baseline = (
    (await json(join(fixture, 'log.json'))) as { p: unknown }[]
  )[1].p;
  await writer.enqueue2(settings);
  await writer.enqueue('worker:baseline', baseline);
  expect(small).toHaveLength(0);
  sub.finishReplay();
  await writer.enqueue('worker:baseline', baseline);
  await writer.enqueue2(always);
  expect(sizes).toEqual(
    log.replay(0, 2).map((frame) => Buffer.byteLength(JSON.stringify(frame))),
  );
  expect(small.map((frame) => frame.seq)).toEqual([1, 2, 3]);
  expect(small.slice(0, 2).map((frame) => frame.payload)).toEqual(
    [0, 1].map(() => expect.objectContaining({ events: [] })),
  );
  expect(full).toEqual(log.replayCanonical());
  expect(full[1].payload).toEqual(baseline);
  expect(log.replay()[0].payload).toEqual(baseline);
  expect(small[2].type).toBe('worker:permission.answered');
  expect(full[3].type).toBe('worker:permission.outcome');
  await log.close();
});

// Fail the actual FileHandle operation before it runs. Earlier writes remain
// on disk, including complete lines that have not yet reached datasync.
function fault(method: 'appendFile' | 'datasync' | 'sync', nth: number) {
  let count = 0;
  const original = handles[method];
  return jest.spyOn(handles, method).mockImplementation(async function (
    this: FileHandle,
    ...args: Parameters<FileHandle['appendFile']> | []
  ) {
    if (++count === nth) throw new Error('disk fault');
    await Reflect.apply(original, this, args);
  });
}
it.each([
  ['appendFile', 1, 0],
  ['datasync', 1, 1],
  ['appendFile', 2, 1],
  ['datasync', 2, 1],
] as const)(
  'fails closed on %s #%i and imports once',
  async (method, nth, survived) => {
    const log = await reopen();
    const writer = new SessionLogWriter(log, new SessionFanOut(), {
      onAppendFailed: jest.fn(),
    });
    const received = jest.fn();
    writer.fanOut.subscribe(received, 0).finishReplay();
    writer.fanOut.subscribeCanonical(received, 0).finishReplay();
    const spy = fault(method, nth);
    await expect(writer.enqueue('chat:chunk', { i: 1 })).rejects.toMatchObject({
      code: 'SESSION_LOG_FAILED',
    });
    expect(writer.degraded).toBe(true);
    expect(log.head).toBe(0);
    expect(log.canonicalHead).toBe(0);
    expect(received).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'evt' }),
    );
    await expect(log.append('chat:chunk', { i: 2 })).rejects.toThrow();
    spy.mockRestore();
    await log.close();
    for (let i = 0; i < 2; i++) {
      const next = await reopen();
      expect(next.head).toBe(survived);
      expect(next.canonicalHead).toBe(survived);
      expect(next.epoch).toBe(log.epoch);
      if (i === 1)
        expect((await next.append('chat:chunk', { i: 3 })).seq).toBe(
          survived + 1,
        );
      await next.close();
    }
  },
);

it.each(['appendFile', 'datasync'] as const)(
  'fences hidden %s failure without using a legacy number',
  async (method) => {
    const log = await reopen();
    const spy = fault(method, 1);
    await expect(log.append2(settings)).rejects.toThrow('disk fault');
    expect(log.canonicalHead).toBe(0);
    spy.mockRestore();
    await log.close();
    const next = await reopen();
    expect(next.canonicalHead).toBe(method === 'datasync' ? 1 : 0);
    expect(next.head).toBe(0);
    await next.close();
  },
);

it.each([1, 2])(
  'requires surviving tail datasync #%i even without import',
  async (nth) => {
    const log = await reopen();
    await log.append2(settings);
    await log.close();
    fault('datasync', nth);
    await expect(reopen()).rejects.toThrow('disk fault');
  },
);

it('syncs both surviving tails before importing rollback records and trims only an incomplete last line', async () => {
  const log = await reopen();
  await log.append2(settings);
  await log.close();
  await appendFile(
    first,
    JSON.stringify({ s: 1, t: 'chat:chunk', ts: 9, p: { text: 'é' } }) +
      '\n{"s":2',
  );
  await appendFile(second, '{"s":2');
  const sync = jest.spyOn(handles, 'datasync');
  const append = jest.spyOn(handles, 'appendFile');
  const next = await reopen();
  expect(sync.mock.invocationCallOrder[1]).toBeLessThan(
    append.mock.invocationCallOrder[0],
  );
  expect(sync.mock.invocationCallOrder[2]).toBeGreaterThan(
    append.mock.invocationCallOrder[0],
  );
  expect(next.replayCanonical(1)[0]).toMatchObject({
    seq: 2,
    payload: { text: 'é' },
  });
  expect(next.projection().legacy.afterSeq).toBe(1);
  await next.close();
});

it.each(['missing', 'bytes', 'epoch', 'canonical', 'link'])(
  'rejects a corrupt mapped prefix (%s)',
  async (problem) => {
    const log = await reopen();
    await log.append('chat:chunk', { i: 1 });
    await log.close();
    const file = problem === 'canonical' || problem === 'link' ? second : first;
    const original = await readFile(file, 'utf8');
    const changed = {
      missing: original.split('\n')[0] + '\n',
      bytes: original.replace('"i":1', '"i": 1'),
      epoch: original.replace(log.epoch, 'other'),
      canonical: original + 'bad\n',
      link: original.replace('"seq":1', '"seq":2'),
    };
    await writeFile(file, changed[problem as keyof typeof changed]);
    await expect(reopen()).rejects.toThrow(TranscriptUnavailableError);
  },
);

it.each([
  ['appendFile', 1],
  ['datasync', 1],
  ['sync', 1],
  ['sync', 2],
  ['appendFile', 2],
  ['datasync', 2],
  ['sync', 3],
] as const)(
  'recovers after failing header or directory %s #%i',
  async (method, nth) => {
    const spy = fault(method, nth);
    await expect(reopen()).rejects.toThrow('disk fault');
    spy.mockRestore();
    const log = await reopen();
    expect(log.canonicalHead).toBe(0);
    expect(log.head).toBe(0);
    await log.close();
  },
);

it.each([
  ['appendFile', 1],
  ['datasync', 3],
] as const)(
  'retries an interrupted suffix import after %s',
  async (method, nth) => {
    const log = await reopen();
    await log.close();
    await appendFile(
      first,
      JSON.stringify({
        s: 1,
        t: 'worker:turn.begin',
        ts: 1,
        p: { turnId: 't' },
      }) + '\n',
    );
    const spy = fault(method, nth);
    await expect(reopen()).rejects.toThrow('disk fault');
    spy.mockRestore();
    const next = await reopen();
    expect(next.replayCanonical().map((frame) => frame.type)).toEqual([
      'worker:turn.begin',
      'worker:turn.interrupted',
    ]);
    expect(next.head).toBe(2);
    await next.close();
  },
);

it('keeps heads, replay and both subscribers behind the second sync', async () => {
  const log = await reopen();
  const fan = new SessionFanOut();
  const writer = new SessionLogWriter(log, fan, { onAppendFailed: jest.fn() });
  const send = jest.fn();
  fan.subscribe(send, 0).finishReplay();
  fan.subscribeCanonical(send, 0).finishReplay();
  const original = handles.datasync;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const appends = jest.spyOn(handles, 'appendFile');
  const sync = jest
    .spyOn(handles, 'datasync')
    .mockImplementationOnce(original)
    .mockImplementationOnce(async function (this: FileHandle) {
      entered();
      await gate;
      await original.call(this);
    });
  const pending = writer.enqueue('worker:turn.begin', { turnId: 'x' });
  await waiting;
  expect(appends.mock.invocationCallOrder[0]).toBeLessThan(
    sync.mock.invocationCallOrder[0],
  );
  expect(sync.mock.invocationCallOrder[0]).toBeLessThan(
    appends.mock.invocationCallOrder[1],
  );
  expect(appends.mock.invocationCallOrder[1]).toBeLessThan(
    sync.mock.invocationCallOrder[1],
  );
  expect(log.head).toBe(0);
  expect(log.canonicalHead).toBe(0);
  expect(log.replay()).toEqual([]);
  expect(log.replayCanonical()).toEqual([]);
  expect(send).not.toHaveBeenCalled();
  release();
  await pending;
  expect(send).toHaveBeenCalledTimes(2);
  await log.close();
});

it('batches v1 deltas until one second or a boundary and fences decisions', async () => {
  const log = await reopen();
  let now = 0;
  const writer = new SessionLogWriter(log, new SessionFanOut(), {
    now: () => now,
    onAppendFailed: jest.fn(),
  });
  const sync = jest.spyOn(handles, 'datasync');
  try {
    await writer.enqueue('worker:turn.begin', { turnId: 't' });
    now = 999;
    await writer.enqueue('chat:chunk', { i: 1 });
    await writer.enqueue('chat:chunk', { i: 2 });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(await rows(first)).toHaveLength(4);
    expect(await rows(second)).toHaveLength(2);
    now++;
    await writer.enqueue('chat:chunk', { i: 3 });
    expect(sync).toHaveBeenCalledTimes(4);
    await writer.enqueue('chat:chunk', { i: 4 });
    await writer.enqueue2(settings);
    expect(sync).toHaveBeenCalledTimes(6);
    await writer.enqueue('worker:turn.end', { turnId: 't' });
    expect(sync).toHaveBeenCalledTimes(8);
  } finally {
    await log.close();
  }
});

it('syncs a complete imported suffix once after both surviving tails', async () => {
  const log = await reopen();
  await log.close();
  await appendFile(
    first,
    [1, 2, 3]
      .map(
        (s) =>
          JSON.stringify({ s, t: 'chat:chunk', p: { i: s }, ts: s }) + '\n',
      )
      .join(''),
  );
  const sync = jest.spyOn(handles, 'datasync');
  const next = await reopen();
  await next.close();
  expect(next.canonicalHead).toBe(3);
  expect(sync).toHaveBeenCalledTimes(3);
});

it('rejects a conflicting canonical session identity on append and reopen', async () => {
  const log = await reopen();
  const conflict = structuredClone(settings);
  Object.assign(conflict.payload, { sessionId: 'other' });
  await expect(log.append2(conflict)).rejects.toThrow(
    TranscriptUnavailableError,
  );
  expect(log.canonicalHead).toBe(0);
  await log.append2(settings);
  await log.close();
  await writeFile(
    second,
    (await readFile(second, 'utf8')).replace(
      '"generation":1',
      '"sessionId":"other","generation":1',
    ),
  );
  await expect(reopen()).rejects.toThrow(TranscriptUnavailableError);
});

it('syncs every v1 record outside a turn and flushes deferred turn records via an unrefed 1s timer cleared on close', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    const log = await reopen();
    let now = 0;
    const writer = new SessionLogWriter(log, new SessionFanOut(), {
      now: () => now,
      onAppendFailed: jest.fn(),
    });
    const sync = jest.spyOn(handles, 'datasync');
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    // Outside a turn: every record syncs immediately even within 1 second.
    await writer.enqueue('chat:chunk', { i: 0 });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(await rows(second)).toHaveLength(2);

    // Inside a turn: defers within 1 second and arms an unrefed 1000ms timer.
    await writer.enqueue('worker:turn.begin', { turnId: 't1' });
    expect(sync).toHaveBeenCalledTimes(4);
    now = 100;
    await writer.enqueue('chat:chunk', { i: 1 });
    expect(sync).toHaveBeenCalledTimes(4);
    expect(await rows(second)).toHaveLength(3);
    expect(setTimeoutSpy).toHaveBeenLastCalledWith(expect.any(Function), 1000);
    const timerHandle = setTimeoutSpy.mock.results.at(-1)?.value as
      { unref?: () => void } | undefined;
    expect(typeof timerHandle?.unref).toBe('function');

    // Firing the 1s timer flushes through the writer queue.
    const originalLogSync = log.sync.bind(log);
    let timerFlush!: Promise<void>;
    const logSyncSpy = jest.spyOn(log, 'sync').mockImplementationOnce(() => {
      timerFlush = originalLogSync();
      return timerFlush;
    });
    await jest.advanceTimersByTimeAsync(1000);
    expect(logSyncSpy).toHaveBeenCalledTimes(1);
    await timerFlush;
    expect(sync).toHaveBeenCalledTimes(6);
    expect(await rows(second)).toHaveLength(4);

    // Immediately after turn.end (now unchanged), outside a turn syncs at once.
    now = 100;
    await writer.enqueue('worker:turn.end', { turnId: 't1' });
    expect(sync).toHaveBeenCalledTimes(8);
    await writer.enqueue('chat:chunk', { i: 2 });
    expect(sync).toHaveBeenCalledTimes(10);
    expect(await rows(second)).toHaveLength(6);

    // Closing the writer clears any pending flush timer so it does not fire later.
    await writer.enqueue('worker:turn.begin', { turnId: 't2' });
    await writer.enqueue('chat:chunk', { i: 3 });
    expect(sync).toHaveBeenCalledTimes(12);
    await writer.close();
    const afterClose = sync.mock.calls.length;
    await jest.advanceTimersByTimeAsync(2000);
    expect(sync).toHaveBeenCalledTimes(afterClose);
  } finally {
    jest.useRealTimers();
  }
});

it('does not drop deferred canonical lines when sync or close runs during a held append', async () => {
  const log = await reopen();
  const writer = new SessionLogWriter(log, new SessionFanOut(), {
    onAppendFailed: jest.fn(),
  });
  await writer.enqueue('worker:turn.begin', { turnId: 't' });
  await writer.enqueue('chat:chunk', { i: 1 });

  const originalAppend = handles.appendFile;
  let entered!: () => void;
  const appendEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const appendGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(handles, 'appendFile').mockImplementationOnce(async function (
    this: FileHandle,
    ...args
  ) {
    entered();
    await appendGate;
    return Reflect.apply(originalAppend, this, args);
  });

  const held = writer.enqueue('chat:chunk', { i: 2 });
  await appendEntered;
  const closed = writer.close();
  release();
  await Promise.all([held, closed]);

  const next = await reopen();
  expect(next.canonicalHead).toBe(4);
  expect(next.replay().map((frame) => frame.type)).toEqual([
    'worker:turn.begin',
    'chat:chunk',
    'chat:chunk',
    'worker:turn.interrupted',
  ]);
  await next.close();
});

it('does not drop a deferred canonical line when log.sync runs during a held direct append', async () => {
  const log = await reopen();
  await log.append('chat:chunk', { i: 1 }, true);

  const originalAppend = handles.appendFile;
  let entered!: () => void;
  const appendEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const appendGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(handles, 'appendFile').mockImplementationOnce(async function (
    this: FileHandle,
    ...args
  ) {
    entered();
    await appendGate;
    return Reflect.apply(originalAppend, this, args);
  });

  const held = log.append('chat:chunk', { i: 2 }, true);
  await appendEntered;
  const synced = log.sync();
  release();
  await Promise.all([held, synced]);
  await log.close();

  const next = await reopen();
  expect(next.canonicalHead).toBe(2);
  expect(next.replay().map((frame) => frame.payload)).toEqual([
    { i: 1 },
    { i: 2 },
  ]);
  await next.close();
});
