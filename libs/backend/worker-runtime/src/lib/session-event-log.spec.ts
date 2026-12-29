import { NullSessionDriverLock } from '@ptah-extension/platform-core';
import { Transcript } from './transcript';
import { SessionLogWriter } from './session-log-writer';
import { SessionFanOut } from './fan-out';
import { Record2Schema } from '@ptah-extension/worker-protocol';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workerPaths } from './paths';
import {
  SessionEventLog,
  TranscriptUnavailableError,
} from './session-event-log';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ptah-log-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

it('recovers a torn tail and appends an interrupted turn in sequence', async () => {
  const paths = workerPaths(home);
  const log = await SessionEventLog.open(paths, 'session_1');
  await log.append('worker:turn.begin', { turnId: 'turn_1' });
  await log.close();
  const path = join(paths.events, 'session_1.jsonl');
  await writeFile(
    path,
    `${await readFile(path, 'utf8')}{"s":2,"t":"chat:chunk"`,
  );
  const reopened = await SessionEventLog.open(paths, 'session_1');
  expect(reopened.head).toBe(2);
  expect(reopened.replay().map((frame) => [frame.seq, frame.type])).toEqual([
    [1, 'worker:turn.begin'],
    [2, 'worker:turn.interrupted'],
  ]);
  await reopened.close();
});

it('rebuilds latestMark on open from the newest mark', async () => {
  const paths = workerPaths(home);
  const log = await SessionEventLog.open(paths, 'session_1');
  await log.append('worker:baseline', {
    events: [],
    historyMark: { count: 0, lastEventId: null },
  });
  await log.append('worker:history-mark', {
    turnId: 't',
    historyMark: { count: 2, lastEventId: 'e2' },
  });
  await log.close();
  const reopened = await SessionEventLog.open(paths, 'session_1');
  expect(reopened.latestMark).toEqual({ count: 2, lastEventId: 'e2' });
  await reopened.close();
});

it('rejects a malformed non-tail record with TRANSCRIPT_UNAVAILABLE', async () => {
  const paths = workerPaths(home);
  const log = await SessionEventLog.open(paths, 'session_1');
  await log.close();
  const path = join(paths.events, 'session_1.jsonl');
  await writeFile(path, `${await readFile(path, 'utf8')}{bad}\n`);
  await expect(SessionEventLog.open(paths, 'session_1')).rejects.toMatchObject({
    code: 'TRANSCRIPT_UNAVAILABLE',
  });
  expect(new TranscriptUnavailableError().code).toBe('TRANSCRIPT_UNAVAILABLE');
});

it('rejects unsafe names', async () => {
  const paths = workerPaths(home);
  await expect(SessionEventLog.open(paths, '../escape')).rejects.toThrow(
    TranscriptUnavailableError,
  );
});

it('imports rollback writes before deciding whether a turn needs interruption', async () => {
  const paths = workerPaths(home);
  const log = await SessionEventLog.open(paths, 's');
  await log.append('worker:turn.begin', { turnId: 't' });
  await log.close();
  const file = join(paths.events, 's.jsonl');
  await writeFile(
    file,
    JSON.stringify({ s: 2, t: 'worker:turn.end', ts: 20, p: { turnId: 't' } }) +
      '\n',
    { flag: 'a' },
  );
  const reopened = await SessionEventLog.open(paths, 's');
  expect(reopened.replayCanonical().map((frame) => frame.type)).toEqual([
    'worker:turn.begin',
    'worker:turn.end',
  ]);
  expect(reopened.epoch).toBe(log.epoch);
  expect((await reopened.append('chat:chunk', {})).seq).toBe(3);
  await reopened.close();
});

it('chooses the baseline in the requested view for stale and past-head cursors', async () => {
  const log = await SessionEventLog.open(workerPaths(home), 's');
  const writer = new SessionLogWriter(log, new SessionFanOut(), {
    onAppendFailed: jest.fn(),
  });
  const transcript = new Transcript(
    { readForResume: async () => ({ events: [] }) },
    new NullSessionDriverLock(),
    {
      kind: 'worker',
      hostname: 'host',
      pid: 1,
      label: 'worker',
      acquiredAt: '',
      responding: true,
    },
  );
  const hidden = Record2Schema.parse({
    type: 'worker:planning.changed',
    payload: {
      generation: 1,
      revision: 1,
      planning: true,
      changedBy: null,
      confirmed: { model: 'm', mode: 'plan', effort: null, catalogRevision: 1 },
    },
  });
  await writer.enqueue2(hidden);
  await transcript.baseline('s', writer);
  await writer.enqueue2(hidden);
  // A profile 1 cursor past the head stays, so the controller restarts.
  expect(await transcript.attach('s', log, writer, 2, true)).toMatchObject({
    epoch: log.epoch,
    fromSeq: 2,
    headSeq: 1,
  });
  for (const cursor of [
    null,
    { epoch: log.epoch, afterSeq: 3 },
    { epoch: log.canonicalEpoch, afterSeq: 4 },
  ]) {
    expect(
      await transcript.attach('s', log, writer, undefined, true, false, cursor),
    ).toMatchObject({ epoch: log.canonicalEpoch, fromSeq: 1, headSeq: 3 });
  }
  expect(
    await transcript.attach(
      's',
      log,
      writer,
      undefined,
      true,
      false,
      log.projection().canonical,
    ),
  ).toMatchObject({ fromSeq: 3, headSeq: 3 });
  await log.close();
});

it('appends and reopens a v1 completion carrying the fresh tab ID as sessionId', async () => {
  const paths = workerPaths(home);
  const log = await SessionEventLog.open(paths, 'session_1');
  const payload = { tabId: 'tab_1', sessionId: 'tab_1' };
  try {
    await log.append('chat:complete', payload);
  } finally {
    await log.close();
  }
  const reopened = await SessionEventLog.open(paths, 'session_1');
  try {
    expect(reopened.replay()).toMatchObject([
      { type: 'chat:complete', payload },
    ]);
  } finally {
    await reopened.close();
  }
});
