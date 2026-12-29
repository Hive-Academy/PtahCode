import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import cache from './jest-cache.cjs';

const { cacheRoot, prepareCache, pruneCache, claimScan } = cache;
const week = 7 * 86_400_000;
const hour = 3_600_000;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-jest-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

test('selects the platform cache root and resolves overrides', () => {
  for (const [platform, env, home, expected] of [
    ['linux', {}, '/user', '/user/.cache/ptah-jest'],
    ['linux', { XDG_CACHE_HOME: '/disk' }, '', '/disk/ptah-jest'],
    [
      'darwin',
      { XDG_CACHE_HOME: '/disk' },
      '/user',
      '/user/Library/Caches/ptah-jest',
    ],
    ['win32', {}, 'C:\\user', 'C:\\user\\AppData\\Local\\ptah-jest'],
    ['win32', { LOCALAPPDATA: 'D:\\Local' }, '', 'D:\\Local\\ptah-jest'],
  ]) {
    assert.equal(cacheRoot(env, platform, home), expected);
  }
  assert.equal(
    cacheRoot({ PTAH_JEST_CACHE_DIR: 'local' }, process.platform, ''),
    path.resolve('local'),
  );
});

test('omits unusable defaults and still honors an explicit override', (t) => {
  t.mock.method(os, 'homedir', () => {
    throw new Error('unknown uid');
  });
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const home of [undefined, '', 'relative']) {
      assert.equal(
        cacheRoot(
          { XDG_CACHE_HOME: 'local', LOCALAPPDATA: 'local' },
          platform,
          home,
        ),
        undefined,
      );
    }
  }
  assert.equal(cacheRoot({}, process.platform, process.cwd()), undefined);
  const root = fixture(t);
  const env = { PTAH_JEST_CACHE_DIR: root };
  assert.equal(cacheRoot(env, process.platform, undefined), root);
});

test('falls back when the root or generation is unusable', (t) => {
  const root = fixture(t);
  const file = path.join(root, 'gen-1');
  fs.writeFileSync(file, '');
  assert.equal(prepareCache(file), undefined);
  assert.equal(prepareCache(root), undefined);
});

function created(dir) {
  return fs.statSync(path.join(dir, '.ptah-created')).mtimeMs;
}

test('rolls over only above the size or age limit', (t) => {
  const root = fixture(t);
  const first = prepareCache(root);
  assert.equal(first, path.join(root, 'gen-1'));
  fs.mkdirSync(path.join(first, 'nested'));
  const data = path.join(first, 'nested', 'data');
  fs.writeFileSync(data, randomBytes(16384));
  const stat = fs.statSync(data);
  const bytes = stat.blocks >= 0 ? stat.blocks * 512 : stat.size;
  const start = created(first);
  pruneCache(root, start + week, bytes);
  assert.equal(prepareCache(root), first);
  pruneCache(root, start, bytes - 1);
  const second = prepareCache(root);
  assert.equal(second, path.join(root, 'gen-2'));
  const born = created(second);
  pruneCache(root, born - week, 5);
  assert.equal(prepareCache(root), second);
  pruneCache(root, born + week + 1, 5);
  assert.equal(prepareCache(root), path.join(root, 'gen-3'));
  assert.ok(fs.existsSync(first) && fs.existsSync(second));
});

test('retires each generation by its direct successor during sustained rotation', (t) => {
  const root = fixture(t);
  prepareCache(root);
  const now = Date.now();
  for (let n = 1; n <= 5; n++) {
    const dir = path.join(root, `gen-${n}`);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = path.join(dir, '.ptah-created');
    fs.writeFileSync(stamp, '');
    const born = (now - (5 - n) * 1.7 * hour - 5 * 60_000) / 1000;
    fs.utimesSync(stamp, born, born);
    fs.writeFileSync(path.join(dir, 'recent-entry'), '');
  }
  pruneCache(root, now);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'gen-3',
    'gen-4',
    'gen-5',
  ]);
});

test('a missing successor stamp starts its grace period at discovery', (t) => {
  const root = fixture(t);
  const first = prepareCache(root);
  const successor = path.join(root, 'gen-2');
  fs.mkdirSync(successor);
  fs.mkdirSync(path.join(root, 'gen-3'));
  fs.utimesSync(successor, 1, 1);
  pruneCache(root);
  assert.ok(fs.existsSync(first));
  pruneCache(root, created(successor) + 3 * hour + 1);
  assert.ok(!fs.existsSync(first));
});

test('measures allocated blocks, including sparse files, and falls back to logical size', (t) => {
  const stat = fs.lstatSync;
  const counts = new Map();
  t.mock.method(fs, 'lstatSync', (entry, options) => {
    const value = stat(entry, options);
    if (counts.has(entry)) value.blocks = counts.get(entry);
    return value;
  });
  for (const [blocks, limit, roll] of [
    [0, 0, false],
    [8, 4096, false],
    [8, 4095, true],
    [undefined, 5, false],
    [undefined, 4, true],
  ]) {
    const root = fixture(t);
    const first = prepareCache(root);
    const data = path.join(first, 'data');
    fs.writeFileSync(data, 'hello');
    counts.set(data, blocks);
    pruneCache(root, Date.now(), limit);
    assert.equal(prepareCache(root), roll ? path.join(root, 'gen-2') : first);
  }
});
test('keeps the two newest generations and delays deletion through a symlinked parent', (t) => {
  const base = fixture(t);
  const root = path.join(base, 'cache');
  const first = prepareCache(root);
  const newest = path.join(root, 'gen-10');
  fs.mkdirSync(path.join(root, 'gen-7'));
  fs.mkdirSync(newest);
  const stamp = path.join(root, 'gen-7', '.ptah-created');
  fs.writeFileSync(stamp, '');
  const start = fs.statSync(stamp).mtimeMs;
  const parent = path.join(base, 'parent');
  fs.symlinkSync(base, parent, 'junction');
  const alias = path.join(base, 'alias');
  fs.symlinkSync(root, alias, 'junction');
  pruneCache(alias, start + week);
  assert.ok(fs.existsSync(first));
  for (const name of ['gen-2.tmp', 'xgen-3'])
    fs.mkdirSync(path.join(root, name));
  fs.writeFileSync(path.join(root, 'gen-4'), '');
  fs.symlinkSync(base, path.join(root, 'gen-5'), 'junction');
  fs.symlinkSync(base, path.join(first, 'outside'), 'junction');
  fs.symlinkSync(base, path.join(newest, 'outside'), 'junction');
  fs.writeFileSync(path.join(base, 'sentinel'), 'outside');
  pruneCache(root, start + 3 * hour - 1, 0);
  assert.ok(fs.existsSync(first));
  pruneCache(path.join(parent, 'cache'), start + 3 * hour + 1, 0);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'gen-10',
    'gen-2.tmp',
    'gen-4',
    'gen-5',
    'gen-7',
    'xgen-3',
  ]);
  assert.equal(fs.readFileSync(path.join(base, 'sentinel'), 'utf8'), 'outside');
});

test('a busy generation and a vanished size entry do not stop maintenance', (t) => {
  const root = fixture(t);
  prepareCache(root);
  for (const i of [2, 3, 4]) fs.mkdirSync(path.join(root, `gen-${i}`));
  const dir = path.join(root, 'gen-4');
  fs.writeFileSync(path.join(dir, 'vanished'), '');
  fs.writeFileSync(path.join(dir, 'data'), randomBytes(16384));
  const remove = fs.rmSync;
  const stat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (entry, options) => {
    if (entry === path.join(dir, 'vanished')) throw new Error('vanished');
    return stat(entry, options);
  });
  const mock = t.mock.method(fs, 'rmSync', (entry, options) => {
    if (entry === path.join(root, 'gen-2')) throw new Error('busy');
    remove(entry, options);
  });
  pruneCache(root, Date.now() + 4 * hour, 2);
  mock.mock.restore();
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.ptah-jest-cache',
    'gen-2',
    'gen-3',
    'gen-4',
    'gen-5',
  ]);
});

test('does not adopt a nonempty root or trust an owner symlink', (t) => {
  const base = fixture(t);
  const root = path.join(base, 'cache');
  pruneCache(root);
  assert.ok(!fs.existsSync(root));
  fs.mkdirSync(path.join(root, 'gen-7'), { recursive: true });
  assert.equal(prepareCache(root), path.join(root, 'gen-7'));
  const now = Date.now() + 2 * week;
  pruneCache(root, now);
  assert.deepEqual(fs.readdirSync(root), ['gen-7']);
  fs.symlinkSync(base, path.join(root, '.ptah-jest-cache'), 'junction');
  pruneCache(root, now);
  assert.equal(prepareCache(root), path.join(root, 'gen-7'));
});

test('claims expire a full interval after creation, including across quarter-hour boundaries', (t) => {
  const root = fixture(t);
  prepareCache(root);
  const start = hour - 1000;
  assert.equal(claimScan(root, start, hour), true);
  assert.equal(claimScan(root, start + 2000, hour + 2000), false);
  assert.equal(claimScan(root, start + hour / 4 - 1, 0), false);
  assert.equal(claimScan(root, start + hour / 4, 0), true);
  const stamp = path.join(root, '.ptah-jest-cache', 'scan-2');
  fs.truncateSync(stamp);
  const crash = fs.statSync(stamp).mtimeMs;
  assert.equal(claimScan(root, start + hour / 4, crash), false);
  assert.equal(claimScan(root, start + hour / 2, crash + hour / 4), true);
});

function startPeer(t, root, work) {
  const child = childProcess.spawn(
    process.execPath,
    [
      '-e',
      `
    const cache = require('./scripts/jest-cache.cjs');
    const root = process.argv[1];
    process.send('ready');
    process.once('message', () => {
      ${work}
      process.disconnect();
    });
  `,
      root,
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  return child;
}

test('concurrent processes claim once and roll the same full generation to gen-2', async (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(prepareCache(root), 'data'), randomBytes(16384));
  const children = Array.from({ length: 6 }, () =>
    startPeer(
      t,
      root,
      `
    const claimed = cache.claimScan(root);
    cache.pruneCache(root, Date.now(), 1);
    process.send({claimed, dir: cache.prepareCache(root)});
  `,
    ),
  );
  await Promise.all(children.map((child) => once(child, 'message')));
  const replies = Promise.all(children.map((child) => once(child, 'message')));
  const exits = Promise.all(children.map((child) => once(child, 'exit')));
  for (const child of children) child.send('go');
  const results = (await replies).map(([result]) => result);
  assert.equal(results.filter((result) => result.claimed).length, 1);
  assert.ok(results.every((result) => result.dir === path.join(root, 'gen-2')));
  for (const [code] of await exits) assert.equal(code, 0);
});

test('a live Jest coordinator pins its generation past the grace period', async (t) => {
  const root = fixture(t);
  const first = prepareCache(root);
  const child = startPeer(
    t,
    root,
    `
    cache.prepareCache(root, {jestRun:true});
    process.send('pinned');
    process.once('disconnect', () => setInterval(() => {}, 60000));
  `,
  );
  await once(child, 'message');
  const pinned = once(child, 'message');
  child.send('go');
  await pinned;
  fs.mkdirSync(path.join(root, 'gen-2'));
  fs.mkdirSync(path.join(root, 'gen-3'));
  const now = Date.now() + 4 * hour;
  pruneCache(root, now);
  assert.ok(fs.existsSync(first));
  const exited = once(child, 'exit');
  child.kill();
  await exited;
  pruneCache(root, now);
  assert.ok(!fs.existsSync(first));
});

function loadPreset(root, mode) {
  const env = { ...process.env, PTAH_JEST_CACHE_DIR: root };
  delete env.CI;
  delete env.JEST_WORKER_ID;
  const result = childProcess.spawnSync(
    process.execPath,
    [
      '-e',
      `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const mode = process.argv[1];
      const root = process.env.PTAH_JEST_CACHE_DIR;
      if (mode === 'graph') global.NX_GRAPH_CREATION = true;
      async function check() {
        const preset = mode === 'devkit'
          ? await require('@nx/devkit/internal').loadConfigFile(require.resolve('./jest.preset'))
          : require('./jest.preset');
        assert.equal(preset.maxWorkers, 2);
        assert.ok(preset.moduleNameMapper['^marked$']);
        if (mode === 'run') {
          assert.equal(preset.cacheDirectory, path.join(root, 'gen-1'));
          assert.ok(fs.existsSync(path.join(preset.cacheDirectory, '.ptah-active-' + process.pid)));
          assert.ok(fs.readdirSync(path.join(root, '.ptah-jest-cache')).some(name => name.startsWith('scan-')));
        } else {
          assert.equal(preset.cacheDirectory, undefined);
        }
      }
      check().catch(error => { console.error(error); process.exitCode = 1; });
    `,
      mode,
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env,
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
}

test('Nx graph loads leave the cache untouched even with an unusable override', (t) => {
  const root = path.join(fixture(t), 'cache');
  loadPreset(root, 'graph');
  assert.ok(!fs.existsSync(root));
  fs.writeFileSync(root, 'unusable');
  loadPreset(root, 'graph');
  assert.equal(fs.readFileSync(root, 'utf8'), 'unusable');
});

test('direct Devkit config loading skips cache setup without the graph flag', (t) => {
  const root = path.join(fixture(t), 'cache');
  loadPreset(root, 'devkit');
  assert.ok(!fs.existsSync(root));
});

test('the Jest preset pins and claims maintenance in a fresh task process', (t) => {
  loadPreset(fixture(t), 'run');
});

test('fallback warns once per coordinator on stderr and stays silent in workers and CI', (t) => {
  const root = fixture(t);
  const file = path.join(root, 'file');
  fs.writeFileSync(file, '');
  const env = { ...process.env, PTAH_JEST_CACHE_DIR: file };
  delete env.CI;
  delete env.JEST_WORKER_ID;
  for (const flags of [{}, { CI: 'true' }, { JEST_WORKER_ID: '1' }]) {
    const result = childProcess.spawnSync(
      process.execPath,
      [
        '-e',
        `
      for (let i=0;i<2;i++) {
        delete require.cache[require.resolve('./jest.preset')];
        if (require('./jest.preset').cacheDirectory) process.exitCode=1;
      }
    `,
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: { ...env, ...flags },
        encoding: 'utf8',
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    if (Object.keys(flags).length) assert.equal(result.stderr, '');
    else {
      assert.equal(result.stderr.trim().split('\n').length, 1);
      assert.match(
        result.stderr,
        /default cache because .*PTAH_JEST_CACHE_DIR/,
      );
    }
  }
});

test('schedules once in the coordinator and skips workers, CI and claimed buckets', (t) => {
  const root = fixture(t);
  prepareCache(root);
  const env = { ...process.env };
  delete env.CI;
  delete env.JEST_WORKER_ID;
  const original = process.env;
  process.env = env;
  t.after(() => {
    process.env = original;
  });
  let unrefs = 0;
  const spawn = t.mock.method(childProcess, 'spawn', (_node, args, opts) => {
    assert.equal(args[1], root);
    assert.equal(opts.detached, true);
    assert.equal(opts.stdio, 'ignore');
    return {
      on(event) {
        assert.equal(event, 'error');
      },
      unref() {
        unrefs++;
      },
    };
  });
  let now = hour;
  t.mock.method(os, 'uptime', () => now / 1000);
  env.CI = 'true';
  cache.schedulePrune(root);
  delete env.CI;
  env.JEST_WORKER_ID = '1';
  cache.schedulePrune(root);
  delete env.JEST_WORKER_ID;
  assert.equal(claimScan(root, now), true);
  cache.schedulePrune(root);
  assert.equal(spawn.mock.callCount(), 0);
  now += hour;
  cache.schedulePrune(root);
  now += hour;
  cache.schedulePrune(root);
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal(unrefs, 1);
});

test('tracked Jest projects inherit the workspace preset cacheDirectory', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--', ':(glob)**/jest*config.*'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter((file) =>
      /(?:^|\/)jest(?:\.[^/]+)?\.config\.(?:[cm]?[jt]s|json)$/.test(file),
    );
  assert.ok(files.includes('jest.config.ts'));
  for (const file of files) {
    const source = fs
      .readFileSync(path.join(root, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(source, /\bcacheDirectory\b/, file);
    if (file === 'jest.config.ts') {
      assert.match(source, /projects:\s*await getJestProjectsAsync\(\)/, file);
    } else if (file === 'libs/backend/vscode-core/jest.real-git.config.ts') {
      assert.match(source, /import base from ['"]\.\/jest\.config['"]/, file);
      assert.match(
        source,
        /\{\s*coverageThreshold:\s*\w+,\s*\.\.\.rest\s*\}\s*=\s*base/,
        file,
      );
      assert.match(source, /export default\s*\{\s*\.\.\.rest/, file);
    } else {
      const preset = source.match(/\bpreset:\s*['"]([^'"]+)['"]/);
      assert.ok(preset, file);
      assert.equal(
        path.resolve(root, path.dirname(file), preset[1]),
        path.join(root, 'jest.preset.js'),
        file,
      );
    }
  }
});
