// node --test scripts/preflight.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

import {
  GUARDS,
  WHOLE_TREE_SPECS,
  commandTimeoutSeconds,
  formatList,
  selectGuards,
  specEnv,
} from './preflight.mjs';

const root = new URL('../', import.meta.url);

// CI lines that preflight does not run: setup, builds, affected tasks and the
// suites that need more than a fast local run.
const CI_ONLY = [
  'if ! command -v rg >/dev/null 2>&1; then',
  'sudo apt-get update',
  'sudo apt-get install -y ripgrep',
  'fi',
  'rg --version | head -1',
  'npm run test:scripts',
  'node --test scripts/jest-cache.test.mjs',
  'node --test scripts/perf/clean-stale-nx.test.mjs',
  'node --test scripts/seo/check-site.test.mjs',
  'node_modules/.bin/nx affected -t build --exclude=ptah-docs --parallel=3',
  'node scripts/seo/check-site.mjs --dir dist/ptah-landing-page/browser',
  'node_modules/.bin/nx affected -t lint --skip-nx-cache --parallel=2',
  'node_modules/.bin/nx affected -t validate-deps',
  'npm run gate:eager-closure',
  'npm ci --ignore-scripts --no-audit --no-fund',
];

function runLines(workflow, job) {
  const { jobs } = parse(
    readFileSync(new URL(`.github/workflows/${workflow}`, root), 'utf8'),
  );
  return jobs[job].steps
    .flatMap((step) => (step.run ?? '').split('\n'))
    .map((line) => line.trim())
    .filter(Boolean);
}

for (const [workflow, job] of [
  ['ci.yml', 'checks'],
  ['task-carrier-check.yml', 'check-task-carriers'],
]) {
  test(`each run line of ${workflow} is in preflight or CI_ONLY`, () => {
    const covered = new Set(GUARDS.flatMap((guard) => guard.ciCommands));
    const missing = runLines(workflow, job).filter(
      (line) => !covered.has(line) && !CI_ONLY.includes(line),
    );
    assert.deepEqual(
      missing,
      [],
      `add these ${workflow} lines to a guard in scripts/preflight.mjs or to CI_ONLY:\n${missing.join('\n')}`,
    );
  });
}

test('each ciCommands line is still in a workflow', () => {
  const lines = new Set([
    ...runLines('ci.yml', 'checks'),
    ...runLines('task-carrier-check.yml', 'check-task-carriers'),
  ]);
  const stale = GUARDS.flatMap((guard) => guard.ciCommands).filter(
    (line) => !lines.has(line),
  );
  assert.deepEqual(stale, []);
});

test('the whole-tree specs exist, one time each', () => {
  assert.deepEqual(
    WHOLE_TREE_SPECS.filter((spec) => !existsSync(new URL(spec, root))),
    [],
  );
  assert.equal(new Set(WHOLE_TREE_SPECS).size, WHOLE_TREE_SPECS.length);
});

test('guard names are unique and --list prints them', () => {
  const names = GUARDS.map((guard) => guard.name);
  assert.equal(new Set(names).size, names.length);
  const { list, guards } = selectGuards(['--list']);
  assert.equal(list, true);
  assert.deepEqual(formatList(guards).split('\n'), names);
});

test('the command time limit is 300 s unless a positive integer is set', () => {
  assert.equal(commandTimeoutSeconds(undefined), 300);
  assert.equal(commandTimeoutSeconds('45'), 45);
  for (const bad of ['0', '-1', '1.5', 'x', ''])
    assert.throws(
      () => commandTimeoutSeconds(bad),
      /PTAH_PREFLIGHT_TIMEOUT_SEC/,
    );
});

test('--only and --skip-specs select guards', () => {
  const fake = [{ name: 'a' }, { name: 'b' }, { name: 'c', specs: true }];
  const names = (argv) =>
    selectGuards(argv, fake).guards.map((guard) => guard.name);
  assert.deepEqual(names(['--only', 'c, a']), ['a', 'c']);
  assert.deepEqual(names(['--only=a', '--only', 'b']), ['a', 'b']);
  assert.deepEqual(names(['--skip-specs']), ['a', 'b']);
  assert.throws(() => names(['--only', 'x']), /unknown guard in --only: x/);
  assert.throws(() => names(['--only', ',']), /unknown guard/);
  assert.throws(() => names(['--only', 'c', '--skip-specs']), /no guard/);
});

test('spec guards get a fresh home folder and keep the Jest cache', () => {
  const env = {
    HOME: '/real',
    USERPROFILE: 'C:\\real',
    XDG_CONFIG_HOME: '/real/.config',
    XDG_CACHE_HOME: '/real/.cache',
    PATH: '/bin',
  };
  assert.deepEqual(specEnv(env, '/tmp/h', '/real/.cache/ptah-jest'), {
    HOME: '/tmp/h',
    USERPROFILE: '/tmp/h',
    APPDATA: path.join('/tmp/h', 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join('/tmp/h', 'AppData', 'Local'),
    PATH: '/bin',
    PTAH_JEST_CACHE_DIR: '/real/.cache/ptah-jest',
  });
  assert.equal(
    specEnv({ PTAH_JEST_CACHE_DIR: '/set' }, '/tmp/h', '/other')
      .PTAH_JEST_CACHE_DIR,
    '/set',
  );
});
