import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cache from './jest-cache.cjs';

const { cacheDirectory, prepareCache, pruneCache } = cache;
const week = 7 * 86_400_000;
const now = 10 * week;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-jest-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

test('selects the platform cache root and resolves overrides', () => {
  for (const [platform, env, home, expected] of [
    ['linux', {}, '/user', '/user/.cache/ptah-jest/week-10'],
    ['linux', { XDG_CACHE_HOME: '/disk' }, '', '/disk/ptah-jest/week-10'],
    [
      'darwin',
      { XDG_CACHE_HOME: '/disk' },
      '/user',
      '/user/Library/Caches/ptah-jest/week-10',
    ],
    ['win32', {}, 'C:\\user', 'C:\\user\\AppData\\Local\\ptah-jest\\week-10'],
    [
      'win32',
      { LOCALAPPDATA: 'D:\\Local' },
      '',
      'D:\\Local\\ptah-jest\\week-10',
    ],
  ]) {
    assert.equal(cacheDirectory(env, platform, home, now), expected);
  }
  assert.equal(
    cacheDirectory({ PTAH_JEST_CACHE_DIR: 'local' }, process.platform, '', now),
    path.resolve('local', 'week-10'),
  );
});

test('switches generations at the epoch week boundary', () => {
  const env = { PTAH_JEST_CACHE_DIR: '/disk' };
  assert.equal(cacheDirectory(env, 'linux', '', now - 1), '/disk/week-9');
  assert.equal(cacheDirectory(env, 'linux', '', now), '/disk/week-10');
});

test('omits unusable defaults and still honors an explicit override', (t) => {
  t.mock.method(os, 'homedir', () => {
    throw new Error('unknown uid');
  });
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const home of [undefined, '', 'relative']) {
      assert.equal(
        cacheDirectory(
          { XDG_CACHE_HOME: 'local', LOCALAPPDATA: 'local' },
          platform,
          home,
        ),
        undefined,
      );
    }
  }
  assert.equal(cacheDirectory({}, process.platform, process.cwd()), undefined);
  const root = fixture(t);
  const env = { PTAH_JEST_CACHE_DIR: root };
  assert.equal(
    cacheDirectory(env, process.platform, undefined, now),
    path.join(root, 'week-10'),
  );
});

test('falls back when the root or generation is unusable', (t) => {
  const root = fixture(t);
  const file = path.join(root, 'file');
  fs.writeFileSync(file, '');
  assert.equal(
    prepareCache(cacheDirectory({ PTAH_JEST_CACHE_DIR: file })),
    undefined,
  );
  assert.equal(
    prepareCache(cacheDirectory({}, process.platform, file)),
    undefined,
  );
  assert.equal(prepareCache(file), undefined);
  const dir = path.join(root, 'week-10');
  const access = fs.accessSync;
  t.mock.method(fs, 'accessSync', (entry, mode) => {
    if (entry === dir && mode & fs.constants.W_OK) throw new Error('read-only');
    access(entry, mode);
  });
  assert.equal(prepareCache(dir), undefined);
});

test('prunes complete old generations and preserves neighboring entries on repeated passes', (t) => {
  const base = fixture(t);
  const root = path.join(base, 'cache');
  assert.equal(
    prepareCache(path.join(root, 'week-10')),
    path.join(root, 'week-10'),
  );
  for (const name of [
    'week-1',
    'week-8',
    'week-9',
    'week-11',
    'week-2.tmp',
    'xweek-3',
  ]) {
    fs.mkdirSync(path.join(root, name, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'nested', 'data'), '');
  }
  fs.writeFileSync(path.join(root, 'week-3'), '');
  const target = path.join(base, 'sentinel');
  fs.writeFileSync(target, 'outside');
  fs.symlinkSync(base, path.join(root, 'week-4'), 'junction');
  fs.symlinkSync(base, path.join(root, 'week-8', 'link'), 'junction');
  const alias = path.join(base, 'alias');
  fs.symlinkSync(root, alias, 'junction');
  pruneCache(alias, now);
  assert.ok(fs.existsSync(path.join(root, 'week-8')));
  for (let pass = 0; pass < 2; pass++) pruneCache(root, now);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'week-10',
    'week-11',
    'week-2.tmp',
    'week-3',
    'week-4',
    'week-9',
    'xweek-3',
  ]);
  assert.ok(fs.lstatSync(path.join(root, 'week-4')).isSymbolicLink());
  assert.equal(fs.readFileSync(target, 'utf8'), 'outside');
});

test('prunes through a symlinked parent but skips a symlinked root', (t) => {
  const base = fixture(t);
  const root = path.join(base, 'cache');
  prepareCache(path.join(root, 'week-10'));
  for (const name of ['week-8', 'week-9']) fs.mkdirSync(path.join(root, name));
  const alias = path.join(base, 'alias');
  fs.symlinkSync(root, alias, 'junction');
  pruneCache(alias, now);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'week-10',
    'week-8',
    'week-9',
  ]);
  const parent = path.join(base, 'parent');
  fs.symlinkSync(base, parent, 'junction');
  pruneCache(path.join(parent, 'cache'), now);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'week-10',
    'week-9',
  ]);
});

test('continues pruning after one generation cannot be removed', (t) => {
  const root = fixture(t);
  prepareCache(path.join(root, 'week-10'));
  for (const name of ['week-7', 'week-8']) fs.mkdirSync(path.join(root, name));
  const remove = fs.rmSync;
  let failed;
  const mock = t.mock.method(fs, 'rmSync', (entry, options) => {
    if (!failed) {
      failed = path.basename(entry);
      throw new Error('busy');
    }
    remove(entry, options);
  });
  pruneCache(root, now);
  mock.mock.restore();
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'week-10',
    failed,
  ]);
});

test('uses a nonempty unmarked override without adopting or pruning it', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'week-1'));
  const dir = cacheDirectory(
    { PTAH_JEST_CACHE_DIR: root },
    process.platform,
    '',
    now,
  );
  assert.equal(prepareCache(dir), dir);
  pruneCache(root, now);
  assert.deepEqual(fs.readdirSync(root).sort(), ['week-1', 'week-10']);
  fs.symlinkSync(dir, path.join(root, '.ptah-jest-cache'), 'junction');
  pruneCache(root, now);
  assert.ok(fs.existsSync(path.join(root, 'week-1')));
});

test('skips a missing root without creating it', (t) => {
  const root = path.join(fixture(t), 'missing');
  pruneCache(undefined, now);
  pruneCache(root, now);
  assert.ok(!fs.existsSync(root));
});
