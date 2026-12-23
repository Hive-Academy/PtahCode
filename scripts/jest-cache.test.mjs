import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cache from './jest-cache.cjs';

const { cacheDirectory, prepareCache, pruneCache } = cache;
const day = 86_400_000;
const old = new Date(Date.now() - 4 * day);
const hash = 'a'.repeat(32);
const transform = `jest-transform-cache-${hash}-${hash}`;
const index = `haste-map-${hash}-${hash}-${hash}`;
const perf = `perf-cache-${hash}-${hash}`;
const idle = () => true;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-jest-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

function write(file, atime = old, mtime = old) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'data');
  fs.utimesSync(file, atime, mtime);
  return file;
}

test('uses the user cache on each platform and resolves overrides absolutely', () => {
  assert.equal(
    cacheDirectory({}, 'linux', '/home/me'),
    '/home/me/.cache/ptah-jest',
  );
  assert.equal(
    cacheDirectory({ XDG_CACHE_HOME: '/disk' }, 'linux'),
    '/disk/ptah-jest',
  );
  assert.equal(
    cacheDirectory({}, 'darwin', '/Users/me'),
    '/Users/me/Library/Caches/ptah-jest',
  );
  assert.equal(
    cacheDirectory({ LOCALAPPDATA: 'D:\\Local' }, 'win32'),
    'D:\\Local\\ptah-jest',
  );
  assert.equal(
    cacheDirectory({ PTAH_JEST_CACHE_DIR: 'local' }),
    path.resolve('local'),
  );
});

test('invalid homes never supply a default cache in the checkout', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const home of ['', 'relative']) {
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
});

test('missing home lookup skips cleanup and leaves overrides usable', (t) => {
  const root = fixture(t);
  t.mock.method(os, 'homedir', () => {
    throw new Error('unknown uid');
  });
  const missing = cacheDirectory({});
  assert.equal(missing, undefined);
  let checks = 0;
  pruneCache(missing, () => ++checks);
  assert.equal(checks, 0);
  assert.equal(cacheDirectory({ PTAH_JEST_CACHE_DIR: root }), root);
});

test('uncreatable defaults and overrides leave Jest its own cache', (t) => {
  const file = write(path.join(fixture(t), 'file'));
  assert.equal(
    prepareCache(cacheDirectory({}, process.platform, file)),
    undefined,
  );
  assert.equal(
    prepareCache(cacheDirectory({ PTAH_JEST_CACHE_DIR: file })),
    undefined,
  );
});

test('an existing cache must still be writable on every load', (t) => {
  const root = prepareCache(fixture(t));
  assert.ok(root);
  const access = t.mock.method(fs, 'accessSync', () => {
    throw new Error('read-only');
  });
  assert.equal(prepareCache(root), undefined);
  assert.ok(access.mock.calls[0].arguments[1] & fs.constants.W_OK);
});

test('prunes only stale Jest files and waits a full day between passes', (t) => {
  const root = prepareCache(fixture(t));
  const dir = path.join(root, transform, 'aa');
  const code = write(path.join(dir, `spec_${hash}`));
  const map = write(code + '.map');
  const recentRead = write(path.join(root, index), new Date());
  const recentWrite = write(path.join(root, perf), old, new Date());
  const unrelated = write(path.join(dir, 'report.txt'));
  pruneCache(root, idle);
  for (const file of [code, map]) assert.ok(!fs.existsSync(file));
  for (const file of [recentRead, recentWrite, unrelated])
    assert.ok(fs.existsSync(file));
  fs.utimesSync(recentRead, old, old);
  fs.utimesSync(recentWrite, old, old);
  pruneCache(root, idle, Date.now() + 23 * 3600000);
  assert.ok(fs.existsSync(recentRead));
  pruneCache(root, idle, Date.now() + day + 1000);
  assert.ok(!fs.existsSync(recentRead));
  assert.ok(!fs.existsSync(recentWrite));
});

test('does not adopt a nonempty override, even with Jest files', (t) => {
  const root = cacheDirectory({ PTAH_JEST_CACHE_DIR: fixture(t) });
  const file = write(path.join(root, index));
  prepareCache(root);
  pruneCache(root, idle);
  assert.deepEqual(fs.readdirSync(root), [path.basename(file)]);
});

test('skips symlinks at the root, shard and file levels', (t) => {
  const dir = fixture(t);
  const root = prepareCache(path.join(dir, 'cache'));
  const link = path.join(dir, 'alias');
  const outside = path.join(dir, 'outside');
  const target = write(path.join(outside, `spec_${hash}`));
  const file = write(path.join(root, index));
  fs.symlinkSync(root, link, 'junction');
  pruneCache(link, idle);
  assert.ok(fs.existsSync(file));
  fs.mkdirSync(path.join(root, transform));
  fs.symlinkSync(outside, path.join(root, transform, 'aa'), 'junction');
  const alias = path.join(root, perf);
  fs.symlinkSync(outside, alias, 'junction');
  pruneCache(root, idle);
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.lstatSync(alias).isSymbolicLink());
  assert.ok(fs.existsSync(target));
});

test('busy, missing or unreadable caches do not block a later cleanup', (t) => {
  const root = prepareCache(fixture(t));
  const file = write(path.join(root, perf));
  pruneCache(path.join(root, 'missing'), idle);
  pruneCache(root, () => false);
  pruneCache(root, () => {
    throw new Error('unavailable');
  });
  assert.ok(fs.existsSync(file));
  pruneCache(root, idle);
  assert.ok(!fs.existsSync(file));
});

test('stops when a verifier acquires a slot and recovers a stale prune lock', (t) => {
  const root = prepareCache(fixture(t));
  const file = write(path.join(root, index));
  const lock = path.join(root, '.ptah-jest-cache', 'running');
  fs.mkdirSync(lock);
  fs.utimesSync(lock, old, old);
  let checks = 0;
  pruneCache(root, () => ++checks < 3);
  assert.ok(fs.existsSync(file));
  assert.ok(!fs.existsSync(lock));
  pruneCache(root, idle, Date.now() + day + 1000);
  assert.ok(!fs.existsSync(file));
});
