import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  attemptsSize,
  diskStatus,
  freeDisk,
  jestSize,
  lowDiskWarning,
  nxSize,
} from './verify-disk.mjs';

const GB = 1024 ** 3;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-disk-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const low = { PTAH_VERIFY_FAKE_FREE_DISK_GB: '1' };

test('is silent above the threshold and calls no size source', () => {
  let calls = 0;
  const sources = [['Cache', () => ({ bytes: ++calls, how: 'x' })]];
  for (const env of [
    { PTAH_VERIFY_FAKE_FREE_DISK_GB: '10' },
    {
      PTAH_VERIFY_FAKE_FREE_DISK_GB: '3',
      PTAH_VERIFY_MIN_FREE_DISK_GB: '2',
    },
  ]) {
    assert.deepEqual(lowDiskWarning({ env, sources }), []);
    assert.equal(diskStatus({ env, sources }).length, 1);
  }
  assert.equal(calls, 0);
});

test('uses the lower free space of the home and repository folders', () => {
  const statfs = (folder) => ({
    bavail: folder === 'home' ? 30 : 20,
    bsize: GB,
  });
  const options = { env: {}, home: 'home', repoRoot: 'repo', statfs };
  assert.equal(freeDisk(options), 20 * GB);
  const broken = () => {
    throw new Error('no statfs');
  };
  assert.equal(freeDisk({ ...options, statfs: broken }), undefined);
  assert.deepEqual(lowDiskWarning({ ...options, statfs: broken }), []);
});

test('includes the free space of the Jest cache folder', () => {
  const jestRoot = path.resolve('jest-root');
  const statfs = (folder) => ({
    bavail: folder === jestRoot ? 4 : 40,
    bsize: GB,
  });
  const env = { PTAH_JEST_CACHE_DIR: jestRoot };
  assert.equal(
    freeDisk({ env, home: 'home', repoRoot: 'repo', statfs }),
    4 * GB,
  );
});

// Runs the real main() and --status with a temp lock and Jest cache folder. An
// overridden Nx cache directory keeps the real Nx database closed.
function verify(t, args, extra = {}) {
  const dir = fixture(t);
  const env = {
    ...process.env,
    PTAH_VERIFY_LOCK_DIR: path.join(dir, 'lock'),
    PTAH_VERIFY_LOCK_TOKEN: '',
    PTAH_JEST_CACHE_DIR: path.join(dir, 'jest'),
    NX_CACHE_DIRECTORY: path.join(dir, 'nx'),
    PTAH_VERIFY_FAKE_FREE_DISK_GB: '1',
    CI: '',
    ...extra,
  };
  const script = fileURLToPath(new URL('./verify.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, ...args(script)], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.match(/WARNING: low disk space/g)?.length ?? 0;
}

const noop = ['--exec', '--', process.execPath, '-e', '0'];

test('a run warns once, and a re-entrant run under it does not', (t) => {
  assert.equal(
    verify(t, () => noop),
    1,
  );
  const nested = (script) => [
    '--exec',
    '--',
    process.execPath,
    script,
    ...noop,
  ];
  assert.equal(verify(t, nested), 1);
});

test('CI gets no disk check from a run or from --status', (t) => {
  assert.equal(
    verify(t, () => noop, { CI: 'true' }),
    0,
  );
  assert.equal(
    verify(t, () => ['--status']),
    1,
  );
  assert.equal(
    verify(t, () => ['--status'], { CI: 'true' }),
    0,
  );
});

test('warns below the threshold, largest cache first and unknown last', () => {
  const lines = lowDiskWarning({
    env: low,
    sources: [
      ['Small', () => ({ bytes: GB, how: 'at last scan' })],
      [
        'Broken',
        () => {
          throw new Error('unreadable');
        },
      ],
      ['Large', () => ({ bytes: 20 * GB, how: 'estimate' })],
    ],
  });
  assert.match(lines[0], /^WARNING: low disk space, 1\.0 GB free .*10\.0 GB/);
  assert.deepEqual(lines.slice(1), [
    '  - Large: 20.0 GB (estimate)',
    '  - Small: 1.0 GB (at last scan)',
    '  - Broken: unknown',
  ]);
});

test('a missing database or size stamp gives unknown', (t) => {
  const dir = fixture(t);
  const env = { PTAH_JEST_CACHE_DIR: path.join(dir, 'jest') };
  assert.equal(
    lowDiskWarning({
      env: { ...env, ...low },
      sources: [['Jest', jestSize]],
    })[1],
    '  - Jest: unknown',
  );
  fs.mkdirSync(path.join(dir, 'jest', '.ptah-jest-cache'), {
    recursive: true,
  });
  fs.mkdirSync(path.join(dir, 'jest', 'gen-1'));
  assert.deepEqual(jestSize({ env }), {});
  assert.deepEqual(nxSize({ databaseFolder: dir }), {});
  const lines = lowDiskWarning({
    env: low,
    sources: [['Nx cache', () => nxSize({ databaseFolder: dir + '/none' })]],
  });
  assert.equal(lines[1], '  - Nx cache: unknown');
});

test('sums the recorded Jest and Nx sizes', (t) => {
  const dir = fixture(t);
  const root = path.join(dir, 'jest');
  fs.mkdirSync(path.join(root, '.ptah-jest-cache'), { recursive: true });
  for (const [name, size] of [
    ['gen-1', '5'],
    ['gen-2', '7'],
    ['gen-3', 'broken'],
  ]) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, '.ptah-size'), size);
  }
  assert.deepEqual(jestSize({ env: { PTAH_JEST_CACHE_DIR: root } }), {
    bytes: 12,
    how: 'at last scan, 1 generation(s) without a size',
  });
  const db = new DatabaseSync(path.join(dir, 'cache.db'));
  db.exec(
    'CREATE TABLE cache_outputs (size INTEGER); INSERT INTO cache_outputs VALUES (3), (4)',
  );
  db.close();
  assert.equal(nxSize({ databaseFolder: dir }).bytes, 7);
});

test('estimates review attempt copies from worktree paths only', () => {
  const output = [
    'worktree /repo',
    '',
    'worktree /data/review/attempts/one',
    '',
    'worktree C:\\data\\review\\attempts\\two',
    '',
    'worktree /data/review/attempts/gone',
    'prunable gitdir file points to non-existent location',
    '',
  ].join('\n');
  const result = attemptsSize({ run: () => output });
  assert.equal(result.bytes, 2 * 2.8 * GB);
  assert.equal(result.how, 'estimate: 2 x 2.8 GB');
});
