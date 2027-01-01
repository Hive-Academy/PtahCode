// Tests for the counting verify lock (scripts/verify-lock.mjs).
//
//   node scripts/verify.mjs --exec --task verify-lock-test -- node --test scripts/verify-lock.test.mjs
//
// Plain node:test, not Jest: verify-lock.mjs is an ES module script with no
// Nx project. The process tests start real `verify.mjs --exec` sleepers on a
// private lock directory, so they never touch the machine-wide lock. The
// compatibility test also starts the single-holder version of the scripts
// (`git show OLD_REF:scripts/...`) to prove that old and new
// clients share the lock without two owners of one slot.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  acquire,
  admission,
  breakStale,
  defaultLockDir,
  lockPaths,
  markPassed,
  minFreeBytes,
  prepareLockDir,
  readHolders,
  readQueue,
  recordChild,
  resolveLockDir,
  slotCount,
} from './verify-lock.mjs';
import { readLocks } from './perf/clean-stale-nx.mjs';

const GB = 1024 ** 3;
const here = path.dirname(fileURLToPath(import.meta.url));
// The last commit of the single-holder lock.
const OLD_REF = 'b72dd7a54';

const holder = (slot, startedAt = 0, extra = {}) => ({
  slot,
  holder: { pid: 1, task: `t${slot}`, worktree: 'w', startedAt, ...extra },
});
const ticket = (name, format = 2) => ({
  name,
  pid: 1,
  task: name,
  worktree: 'w',
  startedAt: 0,
  ...(format ? { format } : {}),
});
const base = {
  slots: 2,
  freeBytes: 20 * GB,
  minFree: 8 * GB,
  settle: 30_000,
  now: 100_000,
};

test('an empty lock admits the head even with no free memory', () => {
  const result = admission({
    ...base,
    ticketName: 'a',
    queue: [ticket('a')],
    holders: [],
    freeBytes: 0,
  });
  assert.deepEqual(result, { take: 0 });
});

test('a second run takes slot 1 when memory is free and the first settled', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('b')],
    holders: [holder(0, 10_000)],
  });
  assert.deepEqual(result, { take: 1 });
});

test('the memory gate holds the second slot', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('b')],
    holders: [holder(0, 10_000)],
    freeBytes: 7.9 * GB,
  });
  assert.match(result.wait, /^waiting for memory: 7\.9 GB free/);
});

test('a run that just started blocks a second admission until it settles', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('b')],
    holders: [holder(0, 90_000)],
  });
  assert.match(result.wait, /^waiting for the newest run to settle/);
});

test('all slots held: wait for a slot', () => {
  const result = admission({
    ...base,
    ticketName: 'c',
    queue: [ticket('c')],
    holders: [holder(0), holder(1)],
  });
  assert.match(
    result.wait,
    /^waiting for a slot: slots 0, 1 busy, 2 of 2 slots held; held by /,
  );
});

test('FIFO: a new ticket ahead takes the free slot first', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('a'), ticket('b')],
    holders: [],
  });
  assert.match(result.wait, /^waiting on queued/);
});

test('an old ticket at the head claims a free slot 0', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('old', 0), ticket('b')],
    holders: [],
  });
  assert.match(result.wait, /^waiting on queued .*\[old\]/);
});

test('an old ticket that cannot take slot 0 does not block a new waiter', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [ticket('old', 0), ticket('b')],
    holders: [holder(0)],
  });
  assert.deepEqual(result, { take: 1 });
});

test('a waiter whose ticket is not in the queue read does not take a slot', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [],
    holders: [],
  });
  assert.match(result.wait, /queue ticket is visible/);
});

test('a ticket ahead with fewer slots does not block a free higher slot', () => {
  const result = admission({
    ...base,
    ticketName: 'b',
    queue: [{ ...ticket('one-slot'), slots: 1 }, ticket('b')],
    holders: [holder(0)],
  });
  assert.deepEqual(result, { take: 1 });
});

test('a one-slot head with one free slot lets the next ticket pass', () => {
  const queue = [{ ...ticket('one-slot'), slots: 1 }, ticket('b')];
  for (const busy of [0, 1]) {
    const holders = [holder(busy)];
    const head = admission({
      ...base,
      slots: 1,
      ticketName: 'one-slot',
      queue,
      holders,
    });
    assert.match(
      head.wait,
      new RegExp(
        `^waiting for a slot: slot ${busy} busy, 1 of 2 slots held; this check starts only when no other check runs`,
      ),
    );
    assert.deepEqual(admission({ ...base, ticketName: 'b', queue, holders }), {
      take: 1 - busy,
    });
  }
});

test('a two-slot ticket waits for a one-slot waiter once the lock is empty', () => {
  const queue = [
    { ...ticket('one-slot'), slots: 1 },
    { ...ticket('two-slot'), slots: 2 },
  ];
  const later = admission({
    ...base,
    queue,
    ticketName: 'two-slot',
    holders: [],
  });
  assert.match(later.wait, /queued .*\[one-slot\]/);
  const first = admission({
    ...base,
    queue,
    ticketName: 'one-slot',
    slots: 1,
    holders: [],
  });
  assert.deepEqual(first, { take: 0 });
});

test('PTAH_VERIFY_SLOTS=1 keeps the single-holder behavior', () => {
  const result = admission({
    ...base,
    slots: 1,
    ticketName: 'b',
    queue: [ticket('b')],
    holders: [holder(0)],
  });
  assert.match(result.wait, /^waiting for a slot: slot 0 busy, 1 of 2 slots/);
});

test('a slot above this client slot count still counts as a held run', () => {
  const result = admission({
    ...base,
    slots: 2,
    ticketName: 'b',
    queue: [ticket('b')],
    holders: [holder(2, 10_000)],
    freeBytes: 1 * GB,
  });
  assert.match(result.wait, /^waiting for memory/);
});

test('two live holders block admission even when slot 1 is free', () => {
  const request = {
    ...base,
    ticketName: 'b',
    queue: [ticket('a'), ticket('b')],
    holders: [holder(0), holder(2)],
  };
  assert.match(
    admission(request).wait,
    /^waiting for a slot: slots 0, 2 busy, 2 of 3 slots held; held by .*queue position 2/,
  );
  request.holders.shift();
  assert.match(admission(request).wait, /^waiting on queued/);
  request.queue.shift();
  assert.deepEqual(admission(request), { take: 0 });
});

test('a stale holder is replaced and a nested call reuses the slot', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-stale-'));
  const saved = process.env;
  process.env = {
    ...saved,
    PTAH_VERIFY_LOCK_DIR: dir,
    PTAH_VERIFY_SLOTS: '1',
    PTAH_VERIFY_LOCK_TOKEN: '',
  };
  t.after(() => {
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'holder.json');
  fs.writeFileSync(file, JSON.stringify({ ...holder(0).holder, token: 'old' }));
  const messages = [];
  const options = {
    task: 'test',
    worktree: 'test',
    onWait: (message) => messages.push(message),
  };
  const lock = await acquire(options);
  try {
    assert.match(messages.join(' '), /stale slot 0 .*Taking over/);
    process.env.PTAH_VERIFY_LOCK_TOKEN = lock.entry.token;
    const nested = await acquire(options);
    assert.equal(nested.reentrant, true);
    nested.release();
    assert.ok(fs.existsSync(file));
  } finally {
    lock.release();
  }
  assert.ok(!fs.existsSync(file));
});

// ---- Lock folder ----------------------------------------------------------

const otherTmp = { TMPDIR: '/elsewhere' };
const userTemp = '/var/folders/ab/T';

test('linux uses /tmp whatever TMPDIR says', () => {
  assert.equal(
    defaultLockDir({ platform: 'linux', env: otherTmp, tmpdir: '/elsewhere' }),
    '/tmp/ptah-verify-lock',
  );
});

test('darwin uses the getconf folder and ignores TMPDIR', () => {
  const dir = defaultLockDir({
    platform: 'darwin',
    env: otherTmp,
    getconf: () => `${userTemp}/\n`,
    tmpdir: '/elsewhere',
  });
  assert.equal(dir, `${userTemp}/ptah-verify-lock`);
});

test('darwin falls back to tmpdir when getconf fails or is empty', () => {
  const failing = () => {
    throw new Error('no getconf');
  };
  for (const getconf of [failing, () => '\n']) {
    const notices = [];
    assert.equal(
      defaultLockDir({
        platform: 'darwin',
        env: {},
        getconf,
        tmpdir: userTemp,
        notice: (message) => notices.push(message),
      }),
      `${userTemp}/ptah-verify-lock`,
    );
    assert.deepEqual(notices, [
      `[verify-lock] getconf gave no user temp folder; using os.tmpdir() (${userTemp})`,
    ]);
  }
});

test('PTAH_VERIFY_LOCK_DIR wins over the default on every platform', () => {
  const env = { PTAH_VERIFY_LOCK_DIR: '/chosen', ...otherTmp };
  for (const platform of ['linux', 'darwin', 'win32'])
    assert.equal(
      defaultLockDir({ platform, env, tmpdir: '/elsewhere' }),
      '/chosen',
    );
});

test('the default lock folder on Windows is in the temp folder', () => {
  assert.equal(
    defaultLockDir({ platform: 'win32', env: {}, tmpdir: 'user-temp' }),
    path.join('user-temp', 'ptah-verify-lock'),
  );
});

const SHARED = '/tmp/ptah-verify-lock';
const OWN = `${SHARED}-1000`;
const fsError = (code) => Object.assign(new Error(code), { code });
const folder = (uid, directory = true) => ({
  uid,
  isDirectory: () => directory,
});

/** resolveLockDir() on a fake file system. Missing paths do not exist. */
function resolveFake(entries, { env = {}, readOnly = [] } = {}) {
  const notices = [];
  const stat = (dir) => {
    if (!(dir in entries)) throw fsError('ENOENT');
    return entries[dir];
  };
  const resolve = () =>
    resolveLockDir({
      platform: 'linux',
      env,
      uid: 1000,
      lstat: stat,
      stat,
      access: (dir) => {
        if (readOnly.includes(dir)) throw fsError('EACCES');
      },
      notice: (message) => notices.push(message),
    });
  return { resolve, notices };
}

test('a missing or own default folder is used without a notice', () => {
  for (const entries of [{}, { [SHARED]: folder(1000) }]) {
    const { resolve, notices } = resolveFake(entries);
    assert.equal(resolve(), SHARED);
    assert.deepEqual(notices, []);
  }
});

test('an unusable default folder falls back to a per-uid folder', () => {
  for (const [entry, options, why] of [
    [folder(1001), {}, 'belongs to another user'],
    // What lstat says about a symlink or a file.
    [folder(1000, false), {}, 'is not a real directory'],
    [folder(1000), { readOnly: [SHARED] }, 'is not writable for us'],
  ]) {
    const { resolve, notices } = resolveFake({ [SHARED]: entry }, options);
    assert.equal(resolve(), OWN);
    assert.deepEqual(notices, [`[verify-lock] ${SHARED} ${why}; using ${OWN}`]);
  }
});

test('two unusable default folders are a clear error', () => {
  const { resolve, notices } = resolveFake({
    [SHARED]: folder(1001),
    [OWN]: folder(1001),
  });
  assert.throws(resolve, /ptah-verify-lock-1000 belongs to another user\. /);
  assert.deepEqual(notices, []);
});

test('a folder another user creates before our mkdir is not used', () => {
  const entries = {};
  const made = [];
  const notices = [];
  const stat = (dir) => {
    if (!(dir in entries)) throw fsError('ENOENT');
    return entries[dir];
  };
  const resolve = (taken) =>
    resolveLockDir({
      platform: 'linux',
      env: {},
      uid: 1000,
      create: true,
      lstat: stat,
      access: () => undefined,
      mkdir: (dir, options) => {
        made.push([dir, options]);
        if (taken.includes(dir)) {
          entries[dir] = folder(1001);
          throw fsError('EEXIST');
        }
        entries[dir] = folder(1000);
      },
      notice: (message) => notices.push(message),
    });
  assert.equal(resolve([SHARED]), OWN);
  assert.deepEqual(made, [
    [SHARED, { mode: 0o700 }],
    [OWN, { mode: 0o700 }],
  ]);
  assert.deepEqual(notices, [
    `[verify-lock] ${SHARED} belongs to another user; using ${OWN}`,
  ]);
  delete entries[SHARED];
  delete entries[OWN];
  assert.throws(() => resolve([SHARED, OWN]), /-1000 belongs to another user/);
});

test('an unusable explicit folder is an error without a fallback', () => {
  const env = { PTAH_VERIFY_LOCK_DIR: '/chosen' };
  const file = resolveFake({ '/chosen': folder(1000, false) }, { env });
  assert.throws(file.resolve, /folder \/chosen is not a real directory/);
  const other = resolveFake({ '/chosen': folder(1001) }, { env });
  assert.equal(other.resolve(), '/chosen');
});

test('an unusable lock folder fails at once instead of waiting', async (t) => {
  const dir = privateLock(t);
  const file = path.join(dir, 'not-a-folder');
  fs.writeFileSync(file, '');
  process.env.PTAH_VERIFY_LOCK_DIR = file;
  assert.throws(() => readHolders(), /is not a real directory/);
  await assert.rejects(
    acquire({ task: 't', worktree: 'w' }),
    /is not a real directory/,
  );
});

test('the stale Nx cleanup reads the resolved folder and creates none', (t) => {
  const dir = privateLock(t);
  const notices = [];
  const notice = (message) => notices.push(message);
  writeFile(path.join(dir, 'holder.json'), liveEntry('running'));
  assert.equal(readLocks([], undefined, { notice }).length, 1);
  assert.deepEqual(notices, []);

  const missing = path.join(dir, 'missing');
  process.env.PTAH_VERIFY_LOCK_DIR = missing;
  const failures = [];
  assert.deepEqual(readLocks(failures, undefined, { notice }), []);
  assert.ok(!fs.existsSync(missing));
  const resolve = () => {
    throw new Error('not ours');
  };
  assert.deepEqual(failures, []);
  // An unusable folder is a failure, which stops --apply from removing anything.
  assert.deepEqual(readLocks(failures, undefined, { resolve, notice }), []);
  assert.deepEqual(failures, ['Cannot verify lock holders: not ours']);
  assert.deepEqual(notices, [
    `No verify lock folder at ${missing}; no holders seen`,
  ]);
});

// ---- Drain ----------------------------------------------------------------

const MIN = 60_000;
const late = { ...base, now: 11 * MIN, maxWait: 10 * MIN };
/** A ticket with a slot limit that a later waiter has already passed. */
const limited = (name, slots = 1) => ({
  ...ticket(name),
  slots,
  passed: true,
});
/** The decision for ticket `b` queued behind `first`, while slot 0 is busy. */
const behind = (first, extra = {}) =>
  admission({
    ...late,
    ticketName: 'b',
    queue: [first, limited('b', 2)],
    holders: [holder(0)],
    ...extra,
  });

test('a passed waiter drains the lock once it is over the limit', () => {
  assert.deepEqual(behind(limited('s'), { now: 10 * MIN - 1 }), { take: 1 });
  assert.match(
    behind(limited('s')).wait,
    /^waiting: the lock drains for pid 1 \[s\] .*, which has waited 11 min$/,
  );
});

test('the drained waiter starts when the lock is empty, ahead of later ones', () => {
  const queue = [limited('s'), limited('b', 2)];
  const holders = [];
  assert.match(
    admission({ ...late, ticketName: 'b', queue, holders }).wait,
    /^waiting on queued .*\[s\]/,
  );
  assert.deepEqual(
    admission({ ...late, slots: 1, ticketName: 's', queue, holders }),
    { take: 0 },
  );
});

test('a drain does not hold the tickets ahead of the passed waiter', () => {
  const result = admission({
    ...late,
    ticketName: 'a',
    queue: [limited('a', 2), limited('s')],
    holders: [holder(0)],
  });
  assert.deepEqual(result, { take: 1 });
});

test('PTAH_VERIFY_MAX_WAIT_SEC sets the limit and defaults to 600', (t) => {
  const saved = process.env.PTAH_VERIFY_MAX_WAIT_SEC;
  t.after(() => {
    if (saved === undefined) delete process.env.PTAH_VERIFY_MAX_WAIT_SEC;
    else process.env.PTAH_VERIFY_MAX_WAIT_SEC = saved;
  });
  const at = (now) =>
    behind(limited('s'), { now, maxWait: undefined, settle: 0 });
  delete process.env.PTAH_VERIFY_MAX_WAIT_SEC;
  assert.deepEqual(at(600_000 - 1), { take: 1 });
  assert.match(at(600_000).wait, /drains for/);
  process.env.PTAH_VERIFY_MAX_WAIT_SEC = '5';
  assert.deepEqual(at(4999), { take: 1 });
  assert.match(at(5000).wait, /drains for/);
});

test('9 waiters over the limit still run two at a time', () => {
  let queue = Array.from({ length: 9 }, (_, i) => limited(`w${i}`, 2));
  const holders = [];
  const counts = [];
  while (queue.length) {
    for (const waiter of [...queue]) {
      const decision = admission({
        ...late,
        ticketName: waiter.name,
        queue,
        holders,
      });
      if (!('take' in decision)) continue;
      holders.push(holder(decision.take));
      queue = queue.filter((other) => other !== waiter);
    }
    counts.push(holders.length);
    holders.shift();
  }
  assert.deepEqual(counts, [2, 2, 2, 2, 2, 2, 2, 2]);
});

test('dead, silent and cancelled tickets never cause a drain', (t) => {
  const dir = tempDir('dead');
  const saved = process.env.PTAH_VERIFY_LOCK_DIR;
  process.env.PTAH_VERIFY_LOCK_DIR = dir;
  t.after(() => {
    if (saved === undefined) delete process.env.PTAH_VERIFY_LOCK_DIR;
    else process.env.PTAH_VERIFY_LOCK_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'queue'));
  const write = (name, pid, ageMs = 0) => {
    const file = path.join(dir, 'queue', name);
    fs.writeFileSync(
      file,
      JSON.stringify({ ...limited(name), pid, startedAt: 0 }),
    );
    const time = new Date(Date.now() - ageMs);
    fs.utimesSync(file, time, time);
  };
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  write('1-dead.json', dead);
  write('2-silent.json', process.pid, 6 * MIN);
  write('3-cancelled.json', process.pid);
  fs.rmSync(path.join(dir, 'queue', '3-cancelled.json'));
  const queue = [...readQueue(), limited('b', 2)];
  assert.deepEqual(
    queue.map((entry) => entry.name),
    ['b'],
  );
  assert.deepEqual(
    admission({ ...late, ticketName: 'b', queue, holders: [holder(0)] }),
    { take: 1 },
  );
});

test('an unreadable ticket never causes a drain', () => {
  const unreadable = { name: 's', unreadable: true, reason: 'read' };
  const result = behind(unreadable, { holders: [holder(0)] });
  assert.doesNotMatch(result.wait ?? '', /drains for/);
});

test('an old-client ticket never causes a drain', () => {
  assert.deepEqual(behind(ticket('old', 0)), { take: 1 });
});

test('a waiter held by the memory or settle rule does not drain', () => {
  // The waiter `m` has the same limit as `b`: only the gates can stop it.
  const first = limited('m', 2);
  assert.match(
    behind(first, { freeBytes: 1 * GB }).wait,
    /^waiting on queued .*\[m\]/,
  );
  const holders = [holder(0, late.now - 1000)];
  assert.match(behind(first, { holders }).wait, /^waiting on queued .*\[m\]/);
  for (const extra of [{ freeBytes: 1 * GB }, { holders }]) {
    const alone = admission({
      ...late,
      ticketName: 'm',
      queue: [first],
      holders: [holder(0)],
      ...extra,
    });
    assert.match(alone.wait, /^waiting for (memory|the newest run)/);
  }
  // A one-slot waiter with nothing held is not stopped by its limit.
  assert.match(
    behind(limited('s'), { holders: [] }).wait,
    /^waiting on queued/,
  );
});

test('no drain until a later run has passed the waiter', () => {
  const { passed, ...unpassed } = limited('s');
  assert.deepEqual(behind(unpassed), { take: 1 });
  assert.match(behind({ ...unpassed, passed }).wait, /drains for/);
});

test('a passed waiter still drains after a long run', () => {
  const now = 100 * MIN;
  const holders = [holder(0, now - 90 * MIN)];
  assert.match(
    behind(limited('s'), { now, holders }).wait,
    /which has waited 100 min$/,
  );
});

test('each asker applies its own max wait', () => {
  const at = (maxWait) => behind(limited('s'), { maxWait });
  assert.match(at(5 * MIN).wait, /drains for/);
  assert.deepEqual(at(20 * MIN), { take: 1 });
});

test('a ticket with a start time in the future never drains', () => {
  const future = { ...limited('s'), startedAt: late.now + 60 * MIN };
  for (const maxWait of [0, 10 * MIN])
    assert.deepEqual(behind(future, { maxWait }), { take: 1 });
});

// ---- Files in a private lock directory ------------------------------------

/** Points this process at a new, empty lock directory for one test. */
function privateLock(t, env = {}) {
  const dir = tempDir('files');
  const saved = process.env;
  process.env = {
    ...saved,
    PTAH_VERIFY_LOCK_DIR: dir,
    PTAH_VERIFY_LOCK_TOKEN: '',
    ...env,
  };
  t.after(() => {
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'queue'));
  return dir;
}

const readFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeFile = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value));
const liveEntry = (token, extra = {}) => ({
  pid: process.pid,
  task: token,
  worktree: 'w',
  startedAt: Date.now(),
  token,
  format: 2,
  slots: 1,
  ...extra,
});

test('markPassed marks older lower-limit tickets and keeps them intact', (t) => {
  const dir = privateLock(t);
  const queueDir = path.join(dir, 'queue');
  for (const [name, slots] of [
    ['1.json', 1],
    ['2.json', 2],
    ['9.json', 1],
  ])
    writeFile(path.join(queueDir, name), liveEntry(name, { slots }));
  const before = fs.readFileSync(path.join(queueDir, '1.json'), 'utf8');
  const queue = [
    ...readQueue().slice(0, 2),
    { ...liveEntry('me'), name: '5.json' },
    { ...liveEntry('9.json', { slots: 1 }), name: '9.json' },
  ];
  markPassed({ queue, ticketName: '5.json', slots: 2 });
  assert.deepEqual(
    readQueue().map((entry) => [entry.name, entry.passed]),
    [
      ['1.json', true],
      ['2.json', false],
      ['9.json', false],
    ],
  );
  assert.equal(fs.readFileSync(path.join(queueDir, '1.json'), 'utf8'), before);
});

test('markPassed does not bring back a ticket its owner removed', (t) => {
  const dir = privateLock(t);
  const file = path.join(dir, 'queue', '1.json');
  writeFile(file, liveEntry('one'));
  const queue = [...readQueue(), { ...liveEntry('me'), name: '2.json' }];
  // The waiter leaves (it ran and released, or was cancelled) just before
  // markPassed writes. Its process is still alive, so a ghost would stay.
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (...args) => {
    mock.mock.restore();
    fs.rmSync(file);
    write(...args);
  });
  markPassed({ queue, ticketName: '2.json', slots: 2 });
  assert.deepEqual(readQueue(), []);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'queue')), []);
});

test('a run that takes a slot marks the older waiter it passed', async (t) => {
  const dir = privateLock(t, {
    PTAH_VERIFY_SLOTS: '2',
    PTAH_VERIFY_SETTLE_SEC: '0',
    PTAH_VERIFY_FAKE_FREE_GB: '20',
  });
  writeFile(path.join(dir, 'holder.json'), liveEntry('running'));
  const waiter = path.join(dir, 'queue', '000000000000001.json');
  writeFile(waiter, liveEntry('one-slot'));
  const lock = await acquire({ task: 'later', worktree: 'w' });
  lock.release();
  assert.equal(lock.slot, 1);
  assert.ok(fs.existsSync(`${waiter}.passed`));
});

test('a release removes only its own slot; a live holder keeps it', async (t) => {
  const dir = privateLock(t, { PTAH_VERIFY_SLOTS: '1' });
  const file = path.join(dir, 'holder.json');
  const a = await acquire({ task: 'a', worktree: 'w' });
  // Age A past the maximum, so B takes its slot over while A still runs.
  writeFile(file, { ...a.entry, startedAt: 0 });
  const b = await acquire({ task: 'b', worktree: 'w' });
  a.release();
  assert.equal(readFile(file).token, b.entry.token);
  b.release();
  assert.deepEqual(fs.readdirSync(dir), ['queue']);
});

test('the lock folder and its files are for the owner only', async (t) => {
  if (process.platform === 'win32') return t.skip('no POSIX modes');
  const umask = process.umask(0o002);
  t.after(() => process.umask(umask));
  const root = privateLock(t, { PTAH_VERIFY_SLOTS: '1' });
  const dir = path.join(root, 'fresh');
  const mode = (target) => fs.statSync(target).mode & 0o777;
  process.env.PTAH_VERIFY_LOCK_DIR = dir;

  const lock = await acquire({ task: 'a', worktree: 'w' });
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(path.join(dir, 'queue')), 0o700);
  assert.equal(mode(path.join(dir, 'holder.json')), 0o600);
  lock.release();

  // A folder an older copy made. A chosen folder keeps its mode.
  const paths = { dir, queue: path.join(dir, 'queue') };
  fs.chmodSync(dir, 0o775);
  prepareLockDir(paths);
  assert.equal(mode(dir), 0o775);
  prepareLockDir(paths, { tighten: true });
  assert.equal(mode(dir), 0o700);
});

/** Runs `change` just before the next rename, as another process would. */
function beforeRename(t, change) {
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    mock.mock.restore();
    change();
    rename(from, to);
  });
}

test('breakStale keeps a holder that replaced the stale one', (t) => {
  const dir = privateLock(t);
  const file = path.join(dir, 'holder.json');
  const stale = liveEntry('stale');

  // Replaced before the first read.
  writeFile(file, liveEntry('new'));
  breakStale(0, stale);
  assert.equal(readFile(file).token, 'new');

  // Replaced between the read and the rename.
  writeFile(file, stale);
  beforeRename(t, () => writeFile(file, liveEntry('newer')));
  breakStale(0, stale);
  assert.equal(readFile(file).token, 'newer');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['holder.json', 'queue']);

  writeFile(file, stale);
  breakStale(0, stale);
  assert.ok(!fs.existsSync(file));
});

test('putting a holder back never replaces a newer one or drops its own', async (t) => {
  const dir = privateLock(t, { PTAH_VERIFY_SLOTS: '1' });
  const file = path.join(dir, 'holder.json');
  const second = await acquire({ task: 'second', worktree: 'w' });
  const stale = liveEntry('stale');
  writeFile(file, stale);
  const rename = fs.renameSync;
  beforeRename(t, () => writeFile(file, second.entry));
  const link = t.mock.method(fs, 'linkSync', (from, to) => {
    link.mock.restore();
    // A third run takes the free path before the second one is put back.
    writeFile(to, liveEntry('third'));
    fs.linkSync(from, to);
  });
  breakStale(0, stale);
  assert.equal(fs.renameSync, rename);
  assert.deepEqual(
    readHolders().map((h) => [h.slot, h.holder.token]),
    [
      [0, 'third'],
      [1, second.entry.token],
    ],
  );
  recordChild(second.entry, process.pid, second.slot);
  assert.equal(readHolders()[1].holder.childPid, process.pid);
  second.release();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['holder.json', 'queue']);
  assert.equal(readFile(file).token, 'third');
});

test('--status reports a drain by the limits of the queued tickets', (t) => {
  const dir = privateLock(t);
  writeFile(path.join(dir, 'holder.json'), liveEntry('running'));
  const queue = path.join(dir, 'queue');
  writeFile(
    path.join(queue, '1.json'),
    liveEntry('one-slot', { startedAt: 0 }),
  );
  writeFile(path.join(queue, '1.json.passed'), '');
  const status = () =>
    spawnSync(process.execPath, [NEW_SCRIPT, '--status'], {
      env: { ...process.env, PTAH_VERIFY_SLOTS: '1' },
      encoding: 'utf8',
    }).stdout;
  assert.doesNotMatch(status(), /drain:/);
  writeFile(
    path.join(queue, '2.json'),
    liveEntry('two-slot', { slots: 2, maxWait: 0 }),
  );
  assert.match(
    status(),
    /drain: queued checks with a higher slot limit behind .*\[one-slot\]/,
  );
  assert.ok(status().split('\n').includes(`lock dir: ${dir}`));
});

// ---- Mixed versions -------------------------------------------------------

/** Admission of the previous multi-slot version (no held count, no drain). */
function previousAdmission({ ticketName, queue, holders, slots }) {
  const free = [...Array(slots).keys()].filter(
    (slot) => !holders.some((h) => h.slot === slot),
  );
  if (holders.length >= slots || !free.length) return { wait: 'slot' };
  const position = queue.findIndex((t) => t.name === ticketName);
  const ahead = queue
    .slice(0, position)
    .some((t, i) =>
      t.format !== 2
        ? i === 0 && free.includes(0)
        : free.some((slot) => slot < t.slots),
    );
  return ahead ? { wait: 'queued' } : { take: free[0] };
}

/** Admission of the single-holder client: slot 0, head of the queue only. */
function singleHolderAdmission({ ticketName, queue, holders }) {
  return queue[0]?.name === ticketName && !holders.some((h) => h.slot === 0)
    ? { take: 0 }
    : { wait: 'slot 0' };
}

const currentAdmission = (request) => admission({ ...late, ...request });

/**
 * Runs `waiters` until all started, one holder ending per round. Each waiter
 * polls in queue order, then in reverse. Fails on a third holder, a slot with
 * two owners, or a round with an empty lock and no start.
 */
function simulate(waiters, initial) {
  for (const reverse of [false, true]) {
    let queue = [...waiters];
    const holders = initial.map((slot) => holder(slot));
    while (queue.length) {
      const empty = !holders.length;
      const before = queue.length;
      for (const w of reverse ? [...queue].reverse() : [...queue]) {
        const decision = w.decide({
          ticketName: w.ticket.name,
          queue: queue.map((other) => other.ticket),
          holders,
          slots: w.ticket.slots ?? 1,
        });
        if (!('take' in decision)) continue;
        assert.ok(!holders.some((h) => h.slot === decision.take));
        holders.push(holder(decision.take));
        queue = queue.filter((other) => other !== w);
        assert.ok(holders.length <= 2, 'more than 2 slots held');
      }
      assert.ok(!empty || queue.length < before, 'deadlock');
      holders.shift();
    }
  }
}

for (const [label, older, limits] of [
  ['previous multi-slot', previousAdmission, [1, 2]],
  ['single-holder', singleHolderAdmission, [undefined]],
]) {
  test(`a ${label} client and a new one never exceed 2 slots or deadlock`, () => {
    for (const oldSlots of limits)
      for (const newSlots of [1, 2])
        for (const initial of [[], [0], [1], [0, 1]]) {
          const old = {
            ticket: oldSlots
              ? limited('old', oldSlots)
              : { ...ticket('old', 0) },
            decide: older,
          };
          const fresh = {
            ticket: limited('new', newSlots),
            decide: currentAdmission,
          };
          const extra = {
            ticket: limited('new2', 2),
            decide: currentAdmission,
          };
          simulate([old, fresh, extra], initial);
          simulate([fresh, old, extra], initial);
        }
  });
}

// ---- Real processes -------------------------------------------------------

const SLEEP_MS = 2500;
const SLEEPER = `
const fs = require('fs');
const [log, id] = process.argv.slice(1);
fs.appendFileSync(log, 'start ' + id + ' ' + Date.now() + '\\n');
const ms = Number(process.env.SLEEPER_MS ?? ${SLEEP_MS});
setTimeout(() => fs.appendFileSync(log, 'end ' + id + ' ' + Date.now() + '\\n'), ms);
`;

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `verify-lock-${name}-`));
}

/** Starts one `verify.mjs --exec` sleeper. Resolves with its exit code and output. */
function sleeper(script, { lockDir, log, id, env = {} }) {
  const child = spawn(
    process.execPath,
    [
      script,
      '--exec',
      '--task',
      id,
      '--',
      process.execPath,
      '-e',
      SLEEPER,
      log,
      id,
    ],
    {
      env: {
        ...process.env,
        PTAH_VERIFY_LOCK_DIR: lockDir,
        PTAH_JEST_CACHE_DIR: path.join(lockDir, 'jest-cache'),
        PTAH_VERIFY_LOCK_TOKEN: '',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  return new Promise((resolve) =>
    child.on('exit', (code) => resolve({ id, code, output })),
  );
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts sleepers 300 ms apart, so their queue order is fixed. */
async function runAll(specs) {
  const runs = [];
  for (const spec of specs) {
    runs.push(sleeper(spec.script, spec));
    await delay(300);
  }
  return Promise.all(runs);
}

/** The largest number of sleepers that ran at the same time. */
function maxOverlap(log) {
  const events = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [kind, id, time] = line.split(' ');
      return { kind, id, time: Number(time) };
    })
    .sort((a, b) => a.time - b.time || (a.kind === 'end' ? -1 : 1));
  let current = 0;
  let max = 0;
  for (const event of events) {
    current += event.kind === 'start' ? 1 : -1;
    max = Math.max(max, current);
  }
  return { max, events };
}

const NEW_SCRIPT = path.join(here, 'verify.mjs');
const fastGate = {
  PTAH_VERIFY_SLOTS: '2',
  PTAH_VERIFY_MIN_FREE_GB: '8',
  PTAH_VERIFY_FAKE_FREE_GB: '20',
  PTAH_VERIFY_SETTLE_SEC: '0',
};

test('three sleepers: two run at once, the third waits for a slot', async () => {
  const lockDir = tempDir('slots');
  const log = path.join(lockDir, 'events.log');
  const results = await runAll(
    ['a', 'b', 'c'].map((id) => ({
      script: NEW_SCRIPT,
      lockDir,
      log,
      id,
      env: fastGate,
    })),
  );
  for (const r of results) assert.equal(r.code, 0, r.output);
  assert.equal(maxOverlap(log).max, 2);
  const third = results.find((r) => r.id === 'c').output;
  assert.match(third, /waiting for a slot: slots 0, 1 busy, 2 of 2 slots held/);
});

test('a passed one-slot waiter drains the lock for later runs', async () => {
  const lockDir = tempDir('drain');
  const log = path.join(lockDir, 'events.log');
  const results = await runAll(
    [
      { id: 'a', env: fastGate },
      { id: 's', env: { ...fastGate, PTAH_VERIFY_SLOTS: '1' } },
      // p passes s, which is what allows the drain. It outlasts a.
      { id: 'p', env: { ...fastGate, SLEEPER_MS: '4500' } },
      { id: 'b', env: { ...fastGate, PTAH_VERIFY_MAX_WAIT_SEC: '0' } },
    ].map((spec) => ({ ...spec, script: NEW_SCRIPT, lockDir, log })),
  );
  for (const r of results) assert.equal(r.code, 0, r.output);
  assert.match(results[3].output, /the lock drains for .*\[s\]/);
  const { max, events } = maxOverlap(log);
  assert.ok(max <= 2);
  const started = events.filter((e) => e.kind === 'start').map((e) => e.id);
  assert.deepEqual(started, ['a', 'p', 's', 'b']);
});

test('the memory gate holds the second slot when free memory is low', async () => {
  const lockDir = tempDir('memory');
  const log = path.join(lockDir, 'events.log');
  const results = await runAll(
    ['a', 'b'].map((id) => ({
      script: NEW_SCRIPT,
      lockDir,
      log,
      id,
      env: { ...fastGate, PTAH_VERIFY_FAKE_FREE_GB: '2' },
    })),
  );
  for (const r of results) assert.equal(r.code, 0, r.output);
  assert.equal(maxOverlap(log).max, 1);
  assert.match(
    results.find((r) => r.id === 'b').output,
    /waiting for memory: 2\.0 GB free/,
  );
});

test('old single-holder clients and new clients never share a slot', async (t) => {
  const oldDir = tempDir('old-scripts');
  for (const file of ['verify.mjs', 'verify-lock.mjs']) {
    let text;
    try {
      text = execFileSync('git', ['show', `${OLD_REF}:scripts/${file}`], {
        cwd: here,
        encoding: 'utf8',
      });
    } catch {
      t.skip(`git show ${OLD_REF} is not available`);
      return;
    }
    fs.writeFileSync(path.join(oldDir, file), text);
  }
  const OLD_SCRIPT = path.join(oldDir, 'verify.mjs');
  const lockDir = tempDir('mixed');
  const log = path.join(lockDir, 'events.log');
  const results = await runAll(
    [
      // new1 takes slot 0. old1 needs slot 0 and waits at the head. new2 goes
      // past old1 into slot 1. old2 waits behind old1. new3 waits for a slot.
      { script: NEW_SCRIPT, id: 'new1' },
      { script: OLD_SCRIPT, id: 'old1' },
      { script: NEW_SCRIPT, id: 'new2' },
      { script: OLD_SCRIPT, id: 'old2' },
      { script: NEW_SCRIPT, id: 'new3' },
    ].map((spec) => ({ ...spec, lockDir, log, env: fastGate })),
  );
  for (const r of results) assert.equal(r.code, 0, `${r.id}: ${r.output}`);
  const { max, events } = maxOverlap(log);
  assert.equal(max, 2);

  // Old clients only use slot 0. No two runs that use slot 0 overlap.
  const slotOf = (r) =>
    r.id.startsWith('old')
      ? 0
      : Number(/lock slot (\d+) acquired/.exec(r.output)[1]);
  const spans = results.map((r) => ({
    id: r.id,
    slot: slotOf(r),
    start: events.find((e) => e.kind === 'start' && e.id === r.id).time,
    end: events.find((e) => e.kind === 'end' && e.id === r.id).time,
  }));
  for (const a of spans)
    for (const b of spans)
      if (a !== b && a.slot === b.slot)
        assert.ok(
          a.end <= b.start || b.end <= a.start,
          `${a.id} and ${b.id} overlap in slot ${a.slot}`,
        );
  assert.equal(spans.find((s) => s.id === 'new2').slot, 1);
  // new2 went past old1, which could not take the held slot 0.
  assert.ok(
    spans.find((s) => s.id === 'new2').start <
      spans.find((s) => s.id === 'old1').start,
  );
});

test('defaults: 3 heavy slots with a hard cap and a 12 GiB memory gate', () => {
  const saved = {
    slots: process.env.PTAH_VERIFY_SLOTS,
    minFree: process.env.PTAH_VERIFY_MIN_FREE_GB,
  };
  delete process.env.PTAH_VERIFY_SLOTS;
  delete process.env.PTAH_VERIFY_MIN_FREE_GB;
  try {
    assert.equal(slotCount(), 3);
    process.env.PTAH_VERIFY_SLOTS = '3';
    assert.equal(slotCount(), 3);
    process.env.PTAH_VERIFY_SLOTS = '99';
    assert.equal(slotCount(), 3);
    process.env.PTAH_VERIFY_SLOTS = '1';
    assert.equal(slotCount(), 1);
    process.env.PTAH_VERIFY_SLOTS = '2';
    assert.equal(slotCount(), 2);
    process.env.PTAH_VERIFY_SLOTS = '0';
    assert.equal(slotCount(), 3);
    assert.equal(minFreeBytes(), 12 * GB);
  } finally {
    if (saved.slots === undefined) delete process.env.PTAH_VERIFY_SLOTS;
    else process.env.PTAH_VERIFY_SLOTS = saved.slots;
    if (saved.minFree !== undefined) {
      process.env.PTAH_VERIFY_MIN_FREE_GB = saved.minFree;
    }
  }
});

// ---- Independent pools and shared memory ---------------------------------

const pooled = {
  now: 100_000,
  freeBytes: 64 * GB,
  minFree: 12 * GB,
  settle: 0,
  maxWait: 10_000,
  ticketName: 'new',
  queue: [{ ...ticket('new'), startedAt: 95_000 }],
  holders: [],
};

test('heavy and light admission clamp explicit limits to three and two', () => {
  for (const [light, cap] of [
    [false, 3],
    [true, 2],
  ]) {
    const request = { ...pooled, light, slots: 99 };
    for (let count = 0; count < cap; count++) {
      assert.deepEqual(
        admission({
          ...request,
          holders: Array.from({ length: count }, (_, i) => holder(i)),
        }),
        { take: count },
      );
    }
    assert.match(
      admission({
        ...request,
        holders: Array.from({ length: cap }, (_, i) => holder(i)),
      }).wait,
      /waiting for a slot/,
    );
    // Displaced holders count even when a normal slot is free.
    assert.match(
      admission({
        ...request,
        holders: Array.from({ length: cap }, (_, i) => holder(i + 5)),
      }).wait,
      /waiting for a slot/,
    );
  }
});

test('diagnostics retain requested one/two-slot limits and show the heavy cap', () => {
  for (const [slots, count, total] of [
    [1, 1, 2],
    [2, 2, 2],
    [3, 3, 3],
  ]) {
    const result = admission({
      ...pooled,
      slots,
      holders: Array.from({ length: count }, (_, i) => holder(i)),
    });
    assert.ok(result.wait.includes(`${count} of ${total} slots held`));
  }
});

test('young holders in both pools reserve memory until exactly 30 seconds', () => {
  for (const light of [false, true]) {
    for (const age of [0, 29_999, 30_000, 30_001]) {
      const young = age < 30_000;
      // One holder in each pool: 6 GiB young reserve, plus the vacant
      // opposite slots (one light or two heavy), regardless of its queue.
      const needed = (12 + (young ? 6 : 0) + (light ? 8 : 2)) * GB;
      const request = {
        ...pooled,
        light,
        holders: [holder(0, pooled.now - age)],
        otherHolders: [holder(0, pooled.now - age)],
      };
      assert.match(
        admission({ ...request, freeBytes: needed - 1 }).wait,
        /^waiting for memory/,
      );
      assert.deepEqual(admission({ ...request, freeBytes: needed }), {
        take: 1,
      });
    }
  }
});

test('unknown holder start times conservatively retain startup reserves', () => {
  for (const extra of [
    { startedAt: undefined },
    { unreadable: true, reason: 'read' },
  ]) {
    const request = {
      ...pooled,
      holders: [holder(0, 0, extra)],
      freeBytes: 20 * GB,
    };
    assert.deepEqual(admission(request), { take: 1 });
    assert.match(
      admission({ ...request, freeBytes: 20 * GB - 1 }).wait,
      /^waiting for memory/,
    );
  }
});

test('opposite vacant slots reserve potential starts even without queued tickets', () => {
  for (const light of [false, true]) {
    const needed = (12 + (light ? 12 : 4)) * GB;
    const request = { ...pooled, light, holders: [holder(0)] };
    assert.match(
      admission({ ...request, freeBytes: needed - 1 }).wait,
      /^waiting for memory/,
    );
    assert.deepEqual(admission({ ...request, freeBytes: needed }), { take: 1 });
  }
});

test('an empty local pool cannot bypass a live opposite holder or an unreadable pool', () => {
  for (const light of [false, true]) {
    assert.match(
      admission({
        ...pooled,
        light,
        otherHolders: [holder(0)],
        freeBytes: 0,
      }).wait,
      /^waiting for memory/,
    );
    assert.match(
      admission({ ...pooled, light, otherHolders: null }).wait,
      /cannot be read/,
    );
  }
});

test('no default settle; explicit settle applies only to heavy admissions and holders', (t) => {
  privateLock(t);
  delete process.env.PTAH_VERIFY_SETTLE_SEC;
  const { settle: _settle, ...request } = pooled;
  const young = [holder(0, pooled.now - 1)];
  assert.deepEqual(admission({ ...request, holders: young }), { take: 1 });
  process.env.PTAH_VERIFY_SETTLE_SEC = '5';
  assert.match(
    admission({ ...request, holders: young }).wait,
    /newest run to settle/,
  );
  assert.deepEqual(admission({ ...request, light: true, holders: young }), {
    take: 1,
  });
  assert.deepEqual(admission({ ...request, otherHolders: young }), { take: 0 });
  assert.deepEqual(
    admission({
      ...request,
      holders: [holder(0, pooled.now - 5000)],
    }),
    { take: 1 },
  );
});

test('cross-pool overdue fairness pauses newer opposite starts under pressure', () => {
  const old = { ...ticket('old'), startedAt: 1, maxWait: 10_000 };
  for (const light of [false, true]) {
    // Heavy with one old holder needs 16 GiB; the light pool needs 20.
    // With two old heavy holders, both pools need 16 GiB: 15 is pressure.
    const request = light
      ? {
          ...pooled,
          light,
          holders: [],
          otherHolders: [holder(0), holder(1)],
          freeBytes: 15 * GB,
        }
      : {
          ...pooled,
          holders: [holder(0)],
          freeBytes: 18 * GB,
        };
    const blocked = admission({ ...request, otherQueue: [old] });
    assert.match(
      blocked.wait,
      /drains for overdue .*\[old\] in w since .* in the other pool/,
    );
    assert.doesNotMatch(
      admission({ ...request, freeBytes: 64 * GB, otherQueue: [old] }).wait ??
        '',
      /drains for/,
    );
    assert.deepEqual(
      admission({
        ...request,
        holders: [],
        otherHolders: [],
        queue: [old],
        ticketName: 'old',
        otherQueue: pooled.queue,
        freeBytes: 0,
      }),
      { take: 0 },
    );
  }
});

test('both overdue pools select one deterministic oldest ticket, including ties', () => {
  for (const [heavyName, lightName, heavyWins] of [
    ['a', 'b', true],
    ['b', 'a', false],
    ['same', 'same', true],
  ]) {
    const heavyTicket = { ...ticket(heavyName), maxWait: 0 };
    const lightTicket = { ...ticket(lightName), maxWait: 0 };
    for (const light of [false, true]) {
      const own = light ? lightTicket : heavyTicket;
      const other = light ? heavyTicket : lightTicket;
      const result = admission({
        ...pooled,
        light,
        queue: [own],
        ticketName: own.name,
        otherQueue: [other],
        freeBytes: 0,
      });
      if (light !== heavyWins) assert.deepEqual(result, { take: 0 });
      else assert.match(result.wait, /waiting on queued/);
    }
  }
});

test('an overdue ticket its own pool cannot start does not pause the other pool', () => {
  const overdue = (name, extra = {}) => ({
    ...ticket(name),
    startedAt: 1,
    maxWait: 10_000,
    minFree: 32 * GB,
    ...extra,
  });
  for (const light of [false, true]) {
    const otherCap = light ? 3 : 2;
    const request = {
      ...pooled,
      light,
      holders: [holder(0)],
      // Above this pool's own gate, below the overdue ticket's 32 GB floor.
      freeBytes: 30 * GB,
    };
    const blockedByOwnLimit = {
      otherHolders: [holder(0)],
      otherQueue: [overdue('limit-one', { slots: 1 })],
    };
    const blockedByCap = {
      otherHolders: Array.from({ length: otherCap }, (_, i) => holder(i)),
      otherQueue: [overdue('full', { slots: 99 })],
    };
    const blockedByDrain = {
      otherHolders: [holder(0)],
      otherQueue: [
        overdue('drains', { slots: 1, passed: true }),
        overdue('behind-drain', { slots: 2 }),
      ],
    };
    for (const other of [blockedByOwnLimit, blockedByCap, blockedByDrain]) {
      assert.deepEqual(admission({ ...request, ...other }), { take: 1 });
    }
  }
});

test('a blocked older ticket does not hide an overdue memory waiter', () => {
  const blocked = { ...ticket('blocked'), startedAt: 1, maxWait: 0, slots: 1 };
  const waiter = { ...ticket('waiter'), startedAt: 2, maxWait: 0, slots: 2 };
  const result = admission({
    ...pooled,
    queue: [blocked, { ...ticket('new'), startedAt: 3 }],
    holders: [holder(0)],
    otherHolders: [holder(0)],
    otherQueue: [waiter],
    freeBytes: 18 * GB,
  });
  assert.match(result.wait, /drains for overdue .*\[waiter\]/);
});

test('unreadable and not-yet-overdue opposite tickets do not trigger a drain', () => {
  for (const other of [
    { name: 'old', unreadable: true },
    { ...ticket('old'), startedAt: pooled.now - 9999, maxWait: 10_000 },
  ]) {
    assert.deepEqual(
      admission({
        ...pooled,
        holders: [holder(0)],
        otherQueue: [other],
        freeBytes: 18 * GB,
      }),
      { take: 1 },
    );
  }
});

test('old single-holder and format-2 heavy clients retain FIFO beside light holders', () => {
  const request = {
    ...pooled,
    slots: 3,
    holders: [holder(0)],
    otherHolders: [holder(0), holder(1)],
  };
  assert.deepEqual(
    admission({
      ...request,
      queue: [ticket('old', 0), ...pooled.queue],
    }),
    { take: 1 },
  );
  assert.match(
    admission({
      ...request,
      holders: [],
      queue: [ticket('old', 0), ...pooled.queue],
    }).wait,
    /waiting on queued .*\[old\]/,
  );
  assert.match(
    admission({
      ...request,
      queue: [limited('old-format-2', 3), ...pooled.queue],
    }).wait,
    /waiting on queued .*\[old-format-2\]/,
  );
});

const immediate = {
  task: 'pool-test',
  worktree: 'w',
  onWait: (message) => {
    if (!message.startsWith('stale slot')) throw new Error(message);
  },
};
const ampleMemory = {
  PTAH_VERIFY_SLOTS: '3',
  PTAH_VERIFY_SETTLE_SEC: '0',
  PTAH_VERIFY_MIN_FREE_GB: '12',
  PTAH_VERIFY_FAKE_FREE_GB: '64',
};

test('light paths, caps, nested token, child PID and release stay independent', async (t) => {
  const root = privateLock(t, { ...ampleMemory, PTAH_VERIFY_SLOTS: '1' });
  const first = await acquire({ ...immediate, light: true });
  const second = await acquire({ ...immediate, light: true });
  t.after(() => {
    first.release();
    second.release();
  });
  assert.equal(first.entry.format, 2);
  assert.equal(first.entry.slots, 2);
  assert.equal(first.slot, 0);
  assert.equal(second.slot, 1);
  assert.equal(lockPaths().dir, root);
  assert.equal(lockPaths({ light: true }).dir, path.join(root, 'light'));
  assert.deepEqual(readHolders(), []);
  assert.equal(readHolders(true).length, 2);
  await assert.rejects(
    acquire({ ...immediate, light: true }),
    /waiting for a slot/,
  );
  process.env.PTAH_VERIFY_LOCK_TOKEN = first.entry.token;
  const nested = await acquire({ ...immediate, light: true });
  assert.equal(nested.reentrant, true);
  assert.equal(nested.entry.token, first.entry.token);
  nested.release();
  recordChild(first.entry, process.pid, first.slot, true);
  assert.equal(readHolders(true)[0].holder.childPid, process.pid);
  assert.deepEqual(readHolders(), []);
  await assert.rejects(
    acquire(immediate),
    /heavy check cannot run inside a light/,
  );
  assert.deepEqual(readHolders(), []);
  first.release();
  second.release();
  assert.deepEqual(readHolders(true), []);
});

test('heavy tokens cover nested light work without creating a light holder', async (t) => {
  privateLock(t, ampleMemory);
  const heavy = await acquire(immediate);
  t.after(heavy.release);
  process.env.PTAH_VERIFY_LOCK_TOKEN = heavy.entry.token;
  const nested = await acquire({ ...immediate, light: true });
  assert.equal(nested.reentrant, true);
  assert.equal(nested.entry.token, heavy.entry.token);
  nested.release();
  assert.equal(readHolders().length, 1);
  assert.deepEqual(readHolders(true), []);
});

test('stale light holders are replaced; stale opposite holders only get ignored', async (t) => {
  const root = privateLock(t, {
    ...ampleMemory,
    PTAH_VERIFY_FAKE_FREE_GB: '0',
  });
  prepareLockDir(lockPaths({ light: true }));
  const heavyFile = path.join(root, 'holder.json');
  const lightFile = path.join(root, 'light', 'holder.json');
  writeFile(heavyFile, liveEntry('stale-heavy', { startedAt: 0 }));
  writeFile(lightFile, liveEntry('stale-light', { startedAt: 0 }));
  const light = await acquire({ ...immediate, light: true });
  assert.equal(light.slot, 0);
  assert.equal(readFile(heavyFile).token, 'stale-heavy');
  assert.equal(readFile(lightFile).token, light.entry.token);
  light.release();
  writeFile(lightFile, liveEntry('stale-light-again', { startedAt: 0 }));
  const heavy = await acquire(immediate);
  assert.equal(heavy.slot, 0);
  assert.equal(readFile(lightFile).token, 'stale-light-again');
  heavy.release();
});

test('light queue pruning and passed markers never touch the heavy queue', (t) => {
  const root = privateLock(t);
  prepareLockDir(lockPaths({ light: true }));
  const heavyQueue = path.join(root, 'queue');
  const lightQueue = path.join(root, 'light', 'queue');
  for (const dir of [heavyQueue, lightQueue])
    writeFile(path.join(dir, '1.json'), liveEntry('one'));
  writeFile(path.join(lightQueue, '2.json'), liveEntry('two', { slots: 2 }));
  markPassed({
    queue: readQueue(Date.now(), true),
    ticketName: '2.json',
    slots: 2,
    light: true,
  });
  assert.equal(readQueue()[0].passed, false);
  assert.equal(readQueue(Date.now(), true)[0].passed, true);
  const silent = new Date(Date.now() - 6 * 60_000);
  fs.utimesSync(path.join(lightQueue, '1.json'), silent, silent);
  assert.deepEqual(
    readQueue(Date.now(), true).map((t) => t.name),
    ['2.json'],
  );
  assert.deepEqual(
    readQueue().map((t) => t.name),
    ['1.json'],
  );
});

test('light stale-replacement race preserves displaced holders in the light pool', async (t) => {
  const root = privateLock(t, ampleMemory);
  const second = await acquire({ ...immediate, light: true });
  t.after(second.release);
  const file = path.join(root, 'light', 'holder.json');
  const stale = liveEntry('stale');
  writeFile(file, stale);
  beforeRename(t, () => writeFile(file, second.entry));
  const link = t.mock.method(fs, 'linkSync', (from, to) => {
    link.mock.restore();
    writeFile(to, liveEntry('third'));
    fs.linkSync(from, to);
  });
  breakStale(0, stale, true);
  assert.deepEqual(
    readHolders(true).map((h) => [h.slot, h.holder.token]),
    [
      [0, 'third'],
      [1, second.entry.token],
    ],
  );
  assert.deepEqual(readHolders(), []);
  recordChild(second.entry, process.pid, second.slot, true);
  assert.equal(readHolders(true)[1].holder.childPid, process.pid);
  second.release();
  assert.deepEqual(
    readHolders(true).map((h) => h.holder.token),
    ['third'],
  );
});

test('both overdue pools drain toward the same winner, then the other progresses', () => {
  const heavy = { ...ticket('heavy'), startedAt: 1, maxWait: 0 };
  const lightTicket = { ...ticket('light'), startedAt: 2, maxWait: 0 };
  for (const light of [false, true]) {
    const own = light ? lightTicket : heavy;
    const other = light ? heavy : lightTicket;
    const request = {
      ...pooled,
      light,
      ticketName: own.name,
      queue: [own],
      otherQueue: [other],
      holders: [holder(0)],
      otherHolders: [holder(0)],
      freeBytes: 0,
    };
    const waiting = admission(request);
    if (light) assert.match(waiting.wait, /drains for overdue .*\[heavy\]/);
    else assert.match(waiting.wait, /^waiting for memory/);
    const drained = admission({ ...request, holders: [], otherHolders: [] });
    if (light) assert.match(drained.wait, /waiting on queued .*\[heavy\]/);
    else assert.deepEqual(drained, { take: 0 });
    assert.deepEqual(
      admission({ ...request, holders: [], otherHolders: [], otherQueue: [] }),
      { take: 0 },
    );
  }
});

test('missing old-client maxWait uses the same cross-pool deadline for both callers', () => {
  const old = { ...ticket('old', 0), startedAt: 1 };
  const request = {
    ...pooled,
    now: 700_000,
    holders: [holder(0)],
    otherQueue: [old],
    freeBytes: 18 * GB,
  };
  for (const maxWait of [0, 1_000_000])
    assert.match(
      admission({ ...request, maxWait }).wait,
      /drains for overdue .*\[old\]/,
    );
});

test('heavy acquisition enforces three slots even when an old shell requests more', async (t) => {
  privateLock(t, { ...ampleMemory, PTAH_VERIFY_SLOTS: '99' });
  const locks = [];
  t.after(() => locks.forEach((lock) => lock.release()));
  for (let slot = 0; slot < 3; slot++) {
    const lock = await acquire(immediate);
    locks.push(lock);
    assert.equal(lock.slot, slot);
    assert.equal(lock.entry.slots, 3);
    assert.equal(lock.entry.format, 2);
  }
  await assert.rejects(acquire(immediate), /waiting for a slot/);
  assert.equal(readHolders().length, 3);
});

test('--check-token accepts heavy tokens and rejects light tokens', async (t) => {
  privateLock(t, ampleMemory);
  const check = (token) =>
    spawnSync(process.execPath, [NEW_SCRIPT, '--check-token'], {
      env: {
        ...process.env,
        PTAH_VERIFY_LOCK_TOKEN: token,
        PTAH_VERIFY_SLOTS: '3',
        PTAH_VERIFY_SETTLE_SEC: '5',
        PTAH_VERIFY_MIN_FREE_GB: '12',
      },
      encoding: 'utf8',
    });
  const light = await acquire({ ...immediate, light: true });
  t.after(light.release);
  const rejected = check(light.entry.token);
  assert.equal(rejected.status, 1, rejected.stderr);
  const heavy = await acquire(immediate);
  t.after(heavy.release);
  const accepted = check(heavy.entry.token);
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('overdue opposite floor stops lower-floor starts until the lock drains', () => {
  for (const light of [false, true]) {
    const old = {
      ...ticket('old'),
      startedAt: 1,
      maxWait: 10_000,
      minFree: 32 * GB,
    };
    const request = {
      ...pooled,
      light,
      holders: [holder(0)],
      minFree: 12 * GB,
      freeBytes: 30 * GB,
    };
    assert.deepEqual(admission(request), { take: 1 });
    assert.match(
      admission({ ...request, otherQueue: [old] }).wait,
      /drains for overdue .*\[old\] in w since .* in the other pool/,
    );
    const needed = (32 + (light ? 2 : 8)) * GB;
    assert.match(
      admission({ ...request, otherQueue: [old], freeBytes: needed - 1 }).wait,
      /drains for overdue/,
    );
    assert.deepEqual(
      admission({ ...request, otherQueue: [old], freeBytes: needed }),
      { take: 1 },
    );
    assert.deepEqual(
      admission({
        ...request,
        light: !light,
        holders: [],
        queue: [old],
        ticketName: old.name,
        otherQueue: pooled.queue,
        minFree: old.minFree,
      }),
      { take: 0 },
    );
    for (const minFree of [undefined, -1, NaN, '32']) {
      assert.deepEqual(
        admission({ ...request, otherQueue: [{ ...old, minFree }] }),
        { take: 1 },
      );
    }
  }
});

test('queued tickets publish their configured memory floor in bytes', async (t) => {
  const root = privateLock(t, {
    ...ampleMemory,
    PTAH_VERIFY_SLOTS: '1',
    PTAH_VERIFY_MIN_FREE_GB: '32',
  });
  writeFile(path.join(root, 'holder.json'), liveEntry('running'));
  await assert.rejects(
    acquire({
      task: 'floor-test',
      worktree: 'w',
      onWait: () => {
        const queue = readQueue();
        assert.equal(queue.length, 1);
        assert.equal(queue[0].minFree, 32 * GB);
        throw new Error('floor observed');
      },
    }),
    /floor observed/,
  );
});

test('empty pools start independently with ample memory and serialize only under pressure', () => {
  for (const light of [false, true]) {
    for (const floor of [12, 32]) {
      for (const otherFloor of [12, 32, undefined]) {
        const old = {
          ...ticket('old'),
          startedAt: 1,
          minFree: otherFloor === undefined ? undefined : otherFloor * GB,
        };
        const request = {
          ...pooled,
          light,
          minFree: floor * GB,
          otherQueue: [old],
        };
        // Reserve every vacant opposite slot from each pool's perspective.
        const needed =
          Math.max(
            floor + (light ? 12 : 4),
            (otherFloor ?? floor) + (light ? 4 : 12),
          ) * GB;
        for (const freeBytes of [64 * GB, needed]) {
          assert.deepEqual(admission({ ...request, freeBytes }), { take: 0 });
        }
        for (const freeBytes of [0, needed - 1]) {
          assert.match(
            admission({ ...request, freeBytes }).wait,
            /waiting on queued .*\[old\] in w since .* in the other pool/,
          );
          // The deterministic oldest ticket still gets empty-lock progress.
          assert.deepEqual(
            admission({
              ...request,
              light: !light,
              queue: [old],
              ticketName: old.name,
              otherQueue: pooled.queue,
              minFree: (otherFloor ?? floor) * GB,
              freeBytes,
            }),
            { take: 0 },
          );
        }
      }
    }
  }
});

for (const light of [false, true]) {
  test(`empty publish race rechecks opposite holders (${light ? 'light' : 'heavy'})`, async (t) => {
    privateLock(t, { ...ampleMemory, PTAH_VERIFY_FAKE_FREE_GB: '0' });
    prepareLockDir(lockPaths({ light: !light }));
    const opposite = lockPaths({ light: !light }).holder;
    const other = liveEntry('concurrent-opposite');
    const link = fs.linkSync;
    const mock = t.mock.method(fs, 'linkSync', (from, to) => {
      mock.mock.restore();
      link(from, to);
      // The opposite caller published after our empty read, before we return.
      writeFile(opposite, other);
    });
    let waits = 0;
    let queuedToken;
    const lock = await acquire({
      task: 'publish-race',
      worktree: 'w',
      light,
      onWait: (message) => {
        assert.equal(++waits, 1, 'must make progress on the next poll');
        assert.match(message, /waiting for memory/);
        assert.deepEqual(readHolders(light), []);
        assert.deepEqual(readFile(opposite), other);
        const queue = readQueue(Date.now(), light);
        assert.equal(queue.length, 1, 'rollback must preserve our ticket');
        queuedToken = queue[0].token;
        // Memory becomes available; the opposite holder stays untouched.
        process.env.PTAH_VERIFY_FAKE_FREE_GB = '64';
      },
    });
    t.after(lock.release);
    assert.equal(waits, 1);
    assert.equal(lock.entry.token, queuedToken);
    assert.deepEqual(readQueue(Date.now(), light), []);
    assert.deepEqual(readFile(opposite), other);
  });

  for (const stale of [false, true]) {
    test(`empty publish preserves ${stale ? 'stale' : 'ample-memory'} opposite holder (${light ? 'light' : 'heavy'})`, async (t) => {
      privateLock(t, {
        ...ampleMemory,
        PTAH_VERIFY_FAKE_FREE_GB: stale ? '0' : '64',
      });
      prepareLockDir(lockPaths({ light: !light }));
      const opposite = lockPaths({ light: !light }).holder;
      const other = liveEntry('opposite', stale ? { startedAt: 0 } : {});
      const link = fs.linkSync;
      const mock = t.mock.method(fs, 'linkSync', (from, to) => {
        mock.mock.restore();
        link(from, to);
        writeFile(opposite, other);
      });
      const lock = await acquire({ ...immediate, light });
      t.after(lock.release);
      assert.equal(lock.reentrant, false);
      assert.deepEqual(readFile(opposite), other);
    });
  }
}

test('empty publish rolls back when the opposite pool becomes unreadable', async (t) => {
  privateLock(t, ampleMemory);
  prepareLockDir(lockPaths({ light: true }));
  const opposite = lockPaths({ light: true }).dir;
  const link = fs.linkSync;
  const readDir = fs.readdirSync;
  const mock = t.mock.method(fs, 'linkSync', (from, to) => {
    mock.mock.restore();
    link(from, to);
    const unreadable = t.mock.method(fs, 'readdirSync', (dir, ...args) => {
      if (dir === opposite) {
        unreadable.mock.restore();
        throw fsError('EACCES');
      }
      return readDir(dir, ...args);
    });
  });
  let waits = 0;
  const lock = await acquire({
    task: 'unreadable-publish',
    worktree: 'w',
    onWait: (message) => {
      assert.equal(++waits, 1);
      assert.match(message, /opposite lock files cannot be read/);
      assert.deepEqual(readHolders(), []);
      assert.equal(readQueue().length, 1);
    },
  });
  t.after(lock.release);
  assert.equal(waits, 1);
  assert.deepEqual(readQueue(), []);
});
