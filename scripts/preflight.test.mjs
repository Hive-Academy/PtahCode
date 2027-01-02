// node --test scripts/preflight.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import {
  ALLOWED_SKIPS,
  GUARDS,
  WHOLE_TREE_SPECS,
  commandTimeoutSeconds,
  formatList,
  formatTotal,
  jestRunResult,
  jestSummaryProblem,
  missingToolsProblem,
  nxSummaryProblem,
  run,
  runSelected,
  selectGuards,
  skipLine,
  specEnv,
  specsKey,
  stampCovers,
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
  'node --test scripts/verify-disk.test.mjs',
  'node --test scripts/open-work-check.test.mjs',
  'node --test scripts/perf/clean-stale-nx.test.mjs',
  'node --test scripts/seo/check-site.test.mjs',
  'node --test tools/ci/rerun-unacquired.test.mjs',
  'node --test tools/ci/assign-test-shard.test.mjs',
  'node_modules/.bin/nx affected -t build --exclude=ptah-docs --parallel=3',
  'node scripts/seo/check-site.mjs --dir dist/ptah-landing-page/browser',
  // Preflight runs the same list in its spec guards.
  'node tools/ci/run-whole-tree-specs.mjs',
  'node_modules/.bin/nx affected -t lint --parallel=2',
  'node_modules/.bin/nx affected -t validate-deps',
  'npm run report:bundle-size -- --summary-file "$GITHUB_STEP_SUMMARY" || true',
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
  ['content-manifest.yml', 'check'],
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
    ...runLines('content-manifest.yml', 'check'),
  ]);
  const stale = GUARDS.flatMap((guard) => guard.ciCommands).filter(
    (line) => !lines.has(line),
  );
  assert.deepEqual(stale, []);
});

test('the content-manifest guard runs the manifest check and its self-test', () => {
  const guard = GUARDS.find((entry) => entry.name === 'content-manifest');
  assert.ok(guard);
  const lines = guard.commands.map((command) => command.join(' '));
  assert.ok(lines.includes('npm run manifest:check'));
  assert.ok(lines.includes('npm run manifest:self-test'));
  assert.ok(
    lines.indexOf('npm run manifest:self-test') <
      lines.indexOf('npm run manifest:check'),
    'the self-test runs first, as in CI',
  );
});

test('the whole-tree specs exist, one time each', () => {
  assert.deepEqual(
    WHOLE_TREE_SPECS.filter((spec) => !existsSync(new URL(spec, root))),
    [],
  );
  assert.equal(new Set(WHOLE_TREE_SPECS).size, WHOLE_TREE_SPECS.length);
});

test('each allowed-skip file is a whole-tree spec and exists', () => {
  for (const file of Object.keys(ALLOWED_SKIPS)) {
    assert.ok(WHOLE_TREE_SPECS.includes(file), file);
    assert.ok(existsSync(new URL(file, root)), file);
  }
});

// On Node 23.5 or later nothing skips, so only this test sees a new skip site.
test('each allowed-skip file has as many skip sites as its maximum', () => {
  for (const [file, { max, sites: expected = max, ci }] of Object.entries(
    ALLOWED_SKIPS,
  )) {
    const source = readFileSync(new URL(file, root), 'utf8');
    // Also `x` forms, `.concurrent.skip`, and `.only` or `f` forms, which
    // skip the rest.
    const sites =
      source.match(
        /\b(?:[xf](?:it|test|describe)\s*\(|(?:it|test|describe)(?:\.concurrent)?\.(?:skip|only)\b)/g,
      ) ?? [];
    assert.equal(sites.length, expected, file);
    assert.ok(Number.isInteger(max) && max > 0 && ci, file);
  }
});

const [ALLOWED] = Object.keys(ALLOWED_SKIPS);
const OTHER = 'libs/a/other.spec.ts';

/** A Jest --json report; `files` maps a spec to the status of each test. */
function report(files, overrides = {}) {
  const states = Object.values(files).flat();
  const count = (state) => states.filter((s) => s === state).length;
  return JSON.stringify({
    success: count('failed') === 0,
    numTotalTestSuites: Object.keys(files).length,
    numFailedTestSuites: count('failed') ? 1 : 0,
    numRuntimeErrorTestSuites: 0,
    numFailedTests: count('failed'),
    numPendingTests: count('pending'),
    numTodoTests: count('todo'),
    testResults: Object.entries(files).map(([file, tests]) => ({
      name: fileURLToPath(new URL(file, root)),
      assertionResults: tests.map((status) => ({ status })),
    })),
    ...overrides,
  });
}

test('an allowed skip passes and gives a line with the count and file', () => {
  const result = jestRunResult(
    report({
      [ALLOWED]: ['passed', 'pending', 'pending'],
      [OTHER]: ['passed'],
    }),
    '',
    [ALLOWED, OTHER],
  );
  assert.equal(result.problem, null);
  assert.deepEqual(result.skips, [{ file: ALLOWED, count: 2 }]);
  assert.equal(
    skipLine(result.skips[0]),
    `2 tests skipped on this machine in ${ALLOWED}; ${ALLOWED_SKIPS[ALLOWED].ci}`,
  );
});

test('a shell-step spec may skip its 18 jq tests or all 27, not one more', () => {
  const file = 'apps/ptah-electron/src/config/sync-release-branch.spec.ts';
  const run = (pending) =>
    jestRunResult(
      report({ [file]: ['passed', ...Array(pending).fill('pending')] }),
      '',
      [file],
    );
  assert.equal(run(18).problem, null);
  assert.equal(run(27).problem, null);
  assert.match(run(28).problem, /ALLOWED_SKIPS allows 27/);
});

test('spec guards pass Jest a relative report path', () => {
  for (const guard of GUARDS.filter((g) => g.specs)) {
    const args = guard.commands[0].filter((a) => a.startsWith('--outputFile='));
    assert.equal(args.length, 1, guard.name);
    const file = args[0].slice('--outputFile='.length);
    assert.ok(!path.isAbsolute(file), guard.name);
    assert.equal(path.resolve(fileURLToPath(root), file), guard.report);
  }
});

test('more skips than the maximum of the file are an error', () => {
  const { max } = ALLOWED_SKIPS[ALLOWED];
  const result = jestRunResult(
    report({ [ALLOWED]: Array(max + 1).fill('pending') }),
    '',
    [ALLOWED],
  );
  assert.match(
    result.problem,
    new RegExp(`${max + 1} skipped tests in .*allows ${max}`),
  );
  assert.deepEqual(result.skips, []);
});

test('a skip outside the allow-list and a todo are errors', () => {
  const specs = [ALLOWED, OTHER];
  const problem = (files) => jestRunResult(report(files), '', specs).problem;
  assert.match(
    problem({ [ALLOWED]: ['passed'], [OTHER]: ['pending'] }),
    /1 skipped or todo tests in libs\/a\/other\.spec\.ts/,
  );
  assert.match(
    problem({ [ALLOWED]: ['todo'], [OTHER]: ['passed'] }),
    /skipped or todo/,
  );
});

test('a missing or unreadable JSON report is an error', () => {
  const clean =
    'Test Suites: 1 passed, 1 total\nTests:       1 passed, 1 total\n';
  for (const content of [null, '', '{', '{}'])
    assert.match(
      jestRunResult(content, clean, [OTHER]).problem,
      /no readable Jest JSON report/,
    );
  assert.match(jestRunResult(null, '', [OTHER]).problem, /no summary/);
});

test('fewer suites or a failed test are errors', () => {
  assert.match(
    jestRunResult(report({ [ALLOWED]: ['passed'] }), '', [ALLOWED, OTHER])
      .problem,
    /expected 2 test suites/,
  );
  assert.match(
    jestRunResult(report({ [ALLOWED]: ['failed', 'pending'] }), '', [ALLOWED])
      .problem,
    /1 failed tests/,
  );
  assert.match(
    jestRunResult(report({ [OTHER]: ['passed'] }, { numPendingTests: 1 }), '', [
      OTHER,
    ]).problem,
    /names 0/,
  );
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

test('a guard summary must show every suite or task as run', () => {
  const jest = (suites, tests) =>
    `\u001b[1mTest Suites: \u001b[22m${suites}\nTests:       ${tests}\n`;
  assert.equal(
    jestSummaryProblem(jest('3 passed, 3 total', '9 passed, 9 total'), 3),
    null,
  );
  assert.match(
    jestSummaryProblem(jest('2 passed, 2 total', '9 passed, 9 total'), 3),
    /expected/,
  );
  assert.match(
    jestSummaryProblem(
      jest('1 skipped, 2 passed, 2 of 3 total', '9 passed, 9 total'),
      3,
    ),
    /expected/,
  );
  assert.match(
    jestSummaryProblem(
      jest('3 passed, 3 total', '1 skipped, 8 passed, 9 total'),
      3,
    ),
    /only passed/,
  );
  assert.match(jestSummaryProblem('No tests found', 3), /no summary/);
  // A retry leaves two summaries; the last one decides.
  assert.equal(
    jestSummaryProblem(
      jest('1 failed, 2 passed, 3 total', '1 failed, 8 passed, 9 total') +
        jest('3 passed, 3 total', '9 passed, 9 total'),
      3,
    ),
    null,
  );
  assert.equal(
    nxSummaryProblem(' NX   8 tasks: 8 succeeded, 4 cached', 8),
    null,
  );
  assert.match(nxSummaryProblem(' NX   7 tasks: 7 succeeded', 8), /expected/);
  assert.match(nxSummaryProblem('No tasks were run', 8), /no summary/);
});

test('a recorded pass covers only the same HEAD, a clean tree and the same specs', () => {
  const key = specsKey(['a.spec.ts']);
  const stamp = { head: 'abc', key };
  assert.equal(stampCovers(stamp, { head: 'abc', clean: true }, key), true);
  assert.equal(stampCovers(stamp, { head: 'abd', clean: true }, key), false);
  assert.equal(stampCovers(stamp, { head: 'abc', clean: false }, key), false);
  assert.equal(
    stampCovers(stamp, { head: 'abc', clean: true }, specsKey(['b.spec.ts'])),
    false,
  );
  assert.equal(stampCovers(null, { head: 'abc', clean: true }, key), false);
});

test('--hook selects the full set and refuses filters', () => {
  const fake = [{ name: 'a' }, { name: 'c', specs: true }];
  const selection = selectGuards(['--hook'], fake);
  assert.equal(selection.hook, true);
  assert.equal(selection.full, true);
  assert.deepEqual(
    selection.guards.map((guard) => guard.name),
    ['a', 'c'],
  );
  assert.throws(() => selectGuards(['--hook', '--skip-specs'], fake), /--hook/);
  assert.throws(() => selectGuards(['--hook', '--only', 'a'], fake), /--hook/);
  assert.equal(selectGuards(['--only', 'a'], fake).full, false);
});

test('formatTotal counts the time before the guards as lock wait', () => {
  assert.equal(
    formatTotal('1000', 31_000, 37_500),
    'preflight: 36.5 s in total, of which 30.0 s before the guards started (mostly the verify lock wait)',
  );
});

test('formatTotal prints nothing for a missing or implausible start', () => {
  for (const startedAt of [undefined, '', 'abc', '0', '-5', '40000']) {
    assert.equal(formatTotal(startedAt, 31_000, 37_500), null, startedAt);
  }
  const day = 24 * 60 * 60 * 1000;
  assert.equal(formatTotal('1000', 2000, 1000 + day + 1), null);
});

test('Nx guards name the summary style that nxSummaryProblem reads', () => {
  const commands = GUARDS.flatMap((guard) =>
    Array.isArray(guard.commands) ? guard.commands : [],
  ).filter((command) => command.includes('run-many'));
  assert.equal(commands.length, 2);
  for (const command of commands)
    assert.ok(command.includes('--output-style=summary'), command.join(' '));
  const diLint = GUARDS.find((guard) => guard.name === 'di-lint');
  assert.ok(diLint.commands[0].includes('--skip-nx-cache'));
});

test('missing node_modules is reported instead of a download', () => {
  const none = path.join(path.sep, 'no-such-checkout');
  assert.match(missingToolsProblem(none), /nx and jest not found/);
});

// Removed after the test, when the descendant named in `pid` is killed first.
function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptah-preflight-test-'));
  t.after(() => {
    const pid = readPid(path.join(dir, 'pid'));
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('a full run that fails or stops leaves no earlier pass', async (t) => {
  const stampFile = path.join(tempDir(t), 'specs-pass.json');
  const state = () => ({ head: 'abc', clean: true });
  const guards = [{ name: 'spec:a', specs: true }];
  const full = { hook: false, full: true, guards };
  const passed = async () => ({ code: 0, skips: [] });
  const failed = async () => ({ code: 1, skips: [] });

  await runSelected(full, { stampFile, state, execute: passed });
  assert.ok(existsSync(stampFile));
  await runSelected(full, { stampFile, state, execute: failed });
  assert.equal(existsSync(stampFile), false);

  for (const run of [full, { ...full, full: false }]) {
    await runSelected(full, { stampFile, state, execute: passed });
    await assert.rejects(
      runSelected(run, {
        stampFile,
        state,
        // Already gone when the guards start, so a killed run leaves none.
        execute: async () => {
          assert.equal(existsSync(stampFile), false);
          throw new Error('stopped');
        },
      }),
      /stopped/,
    );
  }

  // A run without specs says nothing about them.
  await runSelected(full, { stampFile, state, execute: passed });
  await runSelected(
    { hook: false, full: false, guards: [{ name: 'lint' }] },
    { stampFile, state, execute: failed },
  );
  assert.ok(existsSync(stampFile));
});

// A group leader that exits on the first signal, with a descendant that
// ignores it. The descendant writes its PID once its handlers are set, and
// ends by itself after 30 s so that a failing test leaves nothing behind.
function stubbornTree(pidFile) {
  const descendant = `
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});
    require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setTimeout(() => {}, 30000);`;
  return `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' });
    setTimeout(() => {}, 30000);`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
  return true;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const readPid = (file) =>
  existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;

const posixOnly = { skip: process.platform === 'win32' && 'POSIX groups' };

test(
  'a timeout kills descendants that outlive the leader',
  posixOnly,
  async (t) => {
    const dir = tempDir(t);
    const pidFile = path.join(dir, 'pid');
    const fd = openSync(path.join(dir, 'log'), 'w');
    t.after(() => closeSync(fd));

    const ok = await run(
      ['node', '-e', stubbornTree(pidFile)],
      fd,
      process.env,
      1,
      200,
    );
    assert.equal(ok, false);
    const pid = readPid(pidFile);
    assert.ok(pid, 'the descendant started');
    assert.ok(await until(() => !alive(pid), 2000), 'the descendant survived');
  },
);

test(
  'a cancel kills descendants that outlive the leader',
  posixOnly,
  async (t) => {
    const dir = tempDir(t);
    const pidFile = path.join(dir, 'pid');
    const startedFile = path.join(dir, 'next-guard-started');
    const name = `test-cancel-${process.pid}`;
    const preflight = new URL('./preflight.mjs', import.meta.url);
    t.after(() =>
      rmSync(new URL(`.ptah/tmp/preflight/${name}.log`, root), { force: true }),
    );
    const script = path.join(dir, 'driver.mjs');
    const next = `require('node:fs').writeFileSync(${JSON.stringify(startedFile)}, '')`;
    writeFileSync(
      script,
      `import { runAll } from ${JSON.stringify(preflight.href)};
     await runAll([
       { name: ${JSON.stringify(name)}, commands: [['node', '-e', ${JSON.stringify(stubbornTree(pidFile))}]] },
       { name: ${JSON.stringify(name)}, commands: [['node', '-e', ${JSON.stringify(next)}]] },
     ], { graceMs: 500 });`,
    );
    const driver = spawn(process.execPath, [script], {
      env: { ...process.env, PTAH_PREFLIGHT_PARALLEL: '1', TMPDIR: dir },
      stdio: 'ignore',
    });
    t.after(() => driver.kill('SIGKILL'));
    const exited = new Promise((resolve) => driver.on('exit', resolve));

    assert.ok(await until(() => readPid(pidFile) > 0), 'the tree started');
    const pid = readPid(pidFile);
    driver.kill('SIGTERM');
    await sleep(100);
    driver.kill('SIGTERM'); // the repeat that verify.mjs can send
    assert.equal(await exited, 1);
    assert.ok(await until(() => !alive(pid), 2000), 'the descendant survived');
    assert.equal(existsSync(startedFile), false, 'no further guard starts');
  },
);
