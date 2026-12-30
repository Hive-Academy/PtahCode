#!/usr/bin/env node
// Fast CI guards and whole-tree guard specs in one local run. The pre-push
// hook runs it, so these failures do not cost a CI cycle.
//
//   npm run preflight                        all guards
//   npm run preflight -- --list              print the guards
//   npm run preflight -- --only a,b          selected guards only
//   npm run preflight -- --skip-specs        no whole-tree specs
//   node scripts/preflight.mjs --hook        pre-push: skips the specs when a
//                                            full run passed for this HEAD
//
// PTAH_PREFLIGHT_PARALLEL sets how many guards run at once (default 2).
// PTAH_PREFLIGHT_TIMEOUT_SEC stops a command that runs longer (default 300).
// The log of each guard is .ptah/tmp/preflight/<guard>.log, and a spec guard
// writes its Jest JSON report next to it.
//
// A spec guard fails when a test did not run, except a test that skips itself
// in a file of ALLOWED_SKIPS. Each such skip is printed with its file.
//
// The run takes one slot of the verify lock (scripts/verify.mjs) unless this
// process tree already holds one. scripts/preflight.test.mjs fails when CI
// gets a guard line that is in neither a guard here nor its CI-only list.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { killTree, observeExit, stopWithFallback } from './lib/kill-tree.mjs';
import { isLinkedWorktree, nxChildEnv } from './verify-nx-env.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { cacheRoot } = createRequire(import.meta.url)('./jest-cache.cjs');
const LOG_DIR = path.join(ROOT, '.ptah', 'tmp', 'preflight');
const TAIL_LINES = 40;
const KILL_GRACE_MS = 10_000;
const NX = 'node_modules/.bin/nx run';

// nxSummaryProblem reads the "N tasks: N succeeded" line. Nx prints it by
// itself only when it detects an AI agent, so the style is named here.
function nxRunMany(targets, projects, ...flags) {
  return [
    'npx',
    'nx',
    'run-many',
    '-t',
    ...targets,
    '-p',
    projects,
    '--parallel=2',
    '--output-style=summary',
    ...flags,
  ];
}

/** Why the installed tools cannot run, or null. npx would download them. */
export function missingToolsProblem(root) {
  const missing = ['nx', 'jest'].filter(
    (tool) => !existsSync(path.join(root, 'node_modules', '.bin', tool)),
  );
  return missing.length
    ? `${missing.join(' and ')} not found in node_modules/.bin: run \`npm ci\`, or link node_modules in a worktree`
    : null;
}

// Specs that read files outside their own Nx project (Nx does not hash those
// files, and related-test runs do not select the specs), plus the guard specs
// that scan a whole tree. Add a new one here.
export const WHOLE_TREE_SPECS = [
  'apps/ptah-electron/src/config/local-production-build.spec.ts',
  'apps/ptah-electron/src/config/mac-microphone.spec.ts',
  'apps/ptah-electron/src/config/package-contents.spec.ts',
  'apps/ptah-electron/src/config/packaged-deps.spec.ts',
  'apps/ptah-electron/src/config/publish-release-rerun.spec.ts',
  'apps/ptah-electron/src/config/renderer-cache-key.spec.ts',
  'apps/ptah-electron/src/config/sandbox-runtime-packaging.spec.ts',
  'apps/ptah-electron/src/config/worker-host-packaging.spec.ts',
  'apps/ptah-electron/src/di/desktop-control-composition.spec.ts',
  // Not apps/ptah-electron/src/di/pi/pi-composition.spec.ts: it reads only the
  // root CLAUDE.md, and its file-watch timing tests fail on a busy machine.
  'apps/ptah-electron/src/di/pi/pi-prompt.spec.ts',
  'apps/ptah-electron/src/di/surface-composition.spec.ts',
  'apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts',
  'apps/ptah-electron/src/remote-access/browser/asset-parity.spec.ts',
  'apps/ptah-electron/src/remote-access/browser/bridge.spec.ts',
  'apps/ptah-electron/src/remote-access/remote-response-secrets.spec.ts',
  // Not apps/ptah-electron/src/windows/shell-csp.spec.ts: it starts a real
  // Electron window, which CI runs under xvfb.
  'apps/ptah-extension-webview/src/app/app.routes.spec.ts',
  'apps/ptah-extension-webview/src/app/design-tokens.spec.ts',
  'apps/ptah-extension-webview/src/app/git-window/git-window.config.spec.ts',
  'apps/ptah-extension-webview/src/app/glass-roles.spec.ts',
  'apps/ptah-extension-webview/src/app/glass-scrim.spec.ts',
  'apps/ptah-extension-webview/src/app/motion-presets.spec.ts',
  'apps/ptah-extension-webview/src/app/no-alpha-base-content.spec.ts',
  'apps/ptah-extension-webview/src/app/setup-wizard-entry.spec.ts',
  'apps/ptah-extension-webview/src/app/status-badge-contrast.spec.ts',
  'apps/ptah-extension-webview/src/app/surface-message-routing.spec.ts',
  'apps/ptah-extension-webview/src/app/theme-boot-lists.spec.ts',
  'apps/ptah-landing-page/src/app/no-alpha-base-content.spec.ts',
  'libs/backend/agent-generation/src/lib/services/generation-prompt-rules.spec.ts',
  'libs/backend/agent-sdk/src/lib/detector/no-shell-spawn.guard.spec.ts',
  'libs/backend/agent-sdk/src/lib/detector/windows-hide-spawn.guard.spec.ts',
  'libs/backend/agent-sdk/src/lib/permission/bot-host-denied-tools.spec.ts',
  'libs/backend/agent-sdk/src/lib/permission/sdk-permission-mode.guard.spec.ts',
  'libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts',
  'libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts',
  'libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts',
  'libs/backend/output-styles/src/lib/output-style-activation.resolver.spec.ts',
  'libs/backend/platform-cli/src/bots-host-compatibility.spec.ts',
  'libs/backend/platform-core/src/utils/git-direct-calls.guard.spec.ts',
  'libs/backend/platform-core/src/utils/yaml-frontmatter-options.spec.ts',
  'libs/backend/remote-access/src/lib/http/renderer-html.spec.ts',
  'libs/backend/remote-access/src/lib/http/upload-endpoint.spec.ts',
  'libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts',
  'libs/backend/rpc-handlers/src/lib/remote-access/permission-write-sites.spec.ts',
  'libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-services.spec.ts',
  'libs/backend/settings-core/src/settings-core.spec.ts',
  'libs/backend/task-specs/src/lib/contract.guard.spec.ts',
  'libs/backend/vscode-core/src/api-wrappers/host-attention-ingress.spec.ts',
  'libs/backend/vscode-core/src/testing/tokens-uniqueness.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/lane-rule-single-home.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-outliner.adapter.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/dashboard-propose-spec.tool.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-mandate-manifest.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/skill-description-shape.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/surface-catalog-reference.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts',
  'libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts',
  'libs/backend/workspace-intelligence/src/ast/grammar-manifest.spec.ts',
  'libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.lazy-boundary.spec.ts',
  'libs/frontend/chat/src/lib/components/templates/electron-welcome.lazy-boundary.spec.ts',
  'libs/frontend/declarative-dashboard/src/lib/trust-boundary.spec.ts',
  'libs/frontend/live-voice/src/lib/engine/speech-dispatch-guard.spec.ts',
  'libs/frontend/marketplace/src/lib/shell/marketplace-motion-key.spec.ts',
  'libs/frontend/project-page/src/lib/type-scale.spec.ts',
  'libs/frontend/ui/src/lib/button/button-css.spec.ts',
  'libs/frontend/ui/src/lib/dependency-boundaries.spec.ts',
  'libs/frontend/ui/src/lib/form-controls/form-controls-look.spec.ts',
  'libs/frontend/ui/src/lib/foundation/list-detail.component.spec.ts',
  'libs/frontend/ui/src/lib/surfaces/inbox-layout.component.spec.ts',
  'libs/frontend/ui/src/lib/tokens/ptah-tokens.spec.ts',
  'libs/shared/src/lib/providers/provider-env-vars.spec.ts',
  'scripts/agent-usage/codex-rollout.reader.spec.ts',
  'scripts/nav-benchmark/tasks.spec.ts',
];

/**
 * Spec files whose tests may skip themselves on a machine that lacks a
 * capability: the most tests that may skip there, and what CI does with them.
 * A new skip in such a file raises its count above `max`, so it fails too.
 */
export const ALLOWED_SKIPS = {
  // Needs Node 23.5 or later (the permission model with --allow-worker) for
  // the two real-process probe tests. CI uses Node 24.
  'apps/ptah-electron/src/config/sandbox-runtime-packaging.spec.ts': {
    max: 2,
    ci: 'CI runs them when ptah-electron is affected',
  },
};

/** The directory of the nearest Jest config above a spec, and that config. */
function jestProject(spec) {
  let dir = path.posix.dirname(spec);
  while (dir !== '.') {
    for (const name of ['jest.config.ts', 'jest.config.cjs']) {
      const config = `${dir}/${name}`;
      if (existsSync(path.join(ROOT, config))) return { dir, config };
    }
    dir = path.posix.dirname(dir);
  }
  throw new Error(`no Jest config for ${spec}`);
}

// A guard that could not run is an error, so each guard with a summary line
// checks that the summary shows every suite or task as run and passed.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** Null when Jest ran and passed all `suites` spec files, else the problem. */
export function jestSummaryProblem(log, suites) {
  const text = log.replace(ANSI, '');
  const summary = [...text.matchAll(/^Test Suites: (.+)$/gm)].at(-1)?.[1];
  if (summary !== `${suites} passed, ${suites} total`)
    return `expected "Test Suites: ${suites} passed, ${suites} total", got "${summary ?? 'no summary'}"`;
  const tests = [...text.matchAll(/^Tests: +(.+)$/gm)].at(-1)?.[1] ?? '';
  if (!/^\d+ passed, \d+ total$/.test(tests))
    return `expected only passed tests, got "${tests || 'no summary'}"`;
  return null;
}

/**
 * Checks the Jest JSON report of a spec guard: every file of `specs` ran, no
 * test failed, and each test that did not run is a skip in an allow-listed
 * file. `report` is the file content, or null when there is no file.
 * Returns the problem (or null) and the allowed skips per file.
 */
export function jestRunResult(report, log, specs, allowed = ALLOWED_SKIPS) {
  const fail = (problem) => ({ problem, skips: [] });
  let json;
  let files;
  try {
    json = JSON.parse(report);
    files = json.testResults.map((result) => ({
      file: path.relative(ROOT, result.name).split(path.sep).join('/'),
      states: result.assertionResults.map((test) => test.status),
    }));
  } catch {
    const text = jestSummaryProblem(log, specs.length);
    return fail(
      `no readable Jest JSON report${text ? `; ${text}` : ', so skipped tests cannot be checked'}`,
    );
  }
  if (
    json.numTotalTestSuites !== specs.length ||
    files.length !== specs.length ||
    !specs.every((spec) => files.some(({ file }) => file === spec))
  )
    return fail(
      `expected ${specs.length} test suites, the report has ${files.length} of ${json.numTotalTestSuites}`,
    );
  if (
    json.success !== true ||
    json.numFailedTests !== 0 ||
    json.numFailedTestSuites !== 0 ||
    json.numRuntimeErrorTestSuites !== 0
  )
    return fail(
      `${json.numFailedTests} failed tests and ${json.numFailedTestSuites} failed suites`,
    );
  const skips = [];
  let notRun = 0;
  for (const { file, states } of files) {
    const count = states.filter((state) => state !== 'passed').length;
    if (!count) continue;
    notRun += count;
    // A todo is not a test that skips itself for a missing capability.
    if (states.includes('todo') || !Object.hasOwn(allowed, file))
      return fail(`${count} skipped or todo tests in ${file}`);
    if (count > allowed[file].max)
      return fail(
        `${count} skipped tests in ${file}, but ALLOWED_SKIPS allows ${allowed[file].max}`,
      );
    skips.push({ file, count });
  }
  if (notRun !== json.numPendingTests + json.numTodoTests)
    return fail(
      `the report counts ${json.numPendingTests} skipped and ${json.numTodoTests} todo tests, but names ${notRun}`,
    );
  return { problem: null, skips };
}

/** The line that preflight prints for the allowed skips of one file. */
export function skipLine({ file, count }) {
  return `${count} ${count === 1 ? 'test' : 'tests'} skipped on this machine in ${file}; ${ALLOWED_SKIPS[file]?.ci ?? 'not in ALLOWED_SKIPS'}`;
}

/** Null when Nx ran and passed exactly `tasks` tasks, else the problem. */
export function nxSummaryProblem(log, tasks) {
  const match = [
    ...log.replace(ANSI, '').matchAll(/(\d+) tasks?: (\d+) succeeded/g),
  ].at(-1);
  if (!match || Number(match[1]) !== tasks || Number(match[2]) !== tasks)
    return `expected "${tasks} tasks: ${tasks} succeeded", got "${match?.[0] ?? 'no summary'}"`;
  return null;
}

function specGuards(specs) {
  const projects = new Map();
  for (const spec of specs) {
    const { dir, config } = jestProject(spec);
    const project = projects.get(dir) ?? { config, specs: [] };
    project.specs.push(spec);
    projects.set(dir, project);
  }
  return [...projects].map(([dir, project]) => {
    const name = `specs:${path.posix.basename(dir)}`;
    const report = path.join(LOG_DIR, `${name.replace(':', '-')}.json`);
    return {
      name,
      specs: true,
      ciCommands: [],
      report,
      specFiles: project.specs,
      commands: [
        [
          'npx',
          'jest',
          '--config',
          project.config,
          '--runInBand',
          '--coverage=false',
          '--json',
          // Relative to ROOT (the cwd): on Windows npx runs in a shell, so a
          // space in an absolute checkout path would split this argument.
          `--outputFile=${path.relative(ROOT, report)}`,
          '--runTestsByPath',
          ...project.specs,
        ],
      ],
    };
  });
}

function mergeBase() {
  try {
    return execFileSync('git', ['merge-base', 'origin/main', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error(
      'no merge base with origin/main: run `git fetch origin`, then try again',
    );
  }
}

// `commands` is a list, or a function for values that are known only at run
// time. `ciCommands` are the exact CI `run` lines that the guard covers.
export const GUARDS = [
  {
    name: 'home-paths',
    ciCommands: [
      'node --test scripts/check-home-paths.test.mjs',
      'node scripts/check-home-paths.mjs --all',
    ],
    commands: [
      ['node', '--test', 'scripts/check-home-paths.test.mjs'],
      ['node', 'scripts/check-home-paths.mjs', '--all'],
    ],
  },
  {
    // --skip-nx-cache: the DI check must scan the tree as it is. A cached pass
    // does not see files that are outside the Nx task hash (issue #1722).
    name: 'di-lint',
    ciCommands: [`${NX} di-lint:self-test`, `${NX} di-lint:lint`],
    commands: [nxRunMany(['self-test', 'lint'], 'di-lint', '--skip-nx-cache')],
    verify: (log) => nxSummaryProblem(log, 2),
  },
  {
    // One Nx process, so the project graph is built one time.
    name: 'repo-tools',
    ciCommands: [
      `${NX} degradation-audit:self-test`,
      `${NX} degradation-audit:lint`,
      `${NX} role-census:self-test`,
      `${NX} role-census:lint`,
      `${NX} ui-class-audit:test`,
      `${NX} ui-class-audit:lint`,
    ],
    commands: [
      nxRunMany(
        ['self-test', 'lint', 'test'],
        'degradation-audit,role-census,ui-class-audit',
      ),
    ],
    verify: (log) => nxSummaryProblem(log, 6),
  },
  {
    name: 'no-error-reporting',
    ciCommands: [
      'node --test scripts/check-no-error-reporting.test.mjs',
      'node scripts/check-no-error-reporting.mjs',
    ],
    commands: [
      ['node', '--test', 'scripts/check-no-error-reporting.test.mjs'],
      ['node', 'scripts/check-no-error-reporting.mjs'],
    ],
  },
  {
    name: 'validate-skill',
    ciCommands: ['npm run validate-skill'],
    commands: [['npm', 'run', 'validate-skill']],
  },
  {
    // This list itself: a new CI guard line fails here before CI.
    name: 'preflight-sync',
    ciCommands: ['node --test scripts/preflight.test.mjs'],
    commands: [['node', '--test', 'scripts/preflight.test.mjs']],
  },
  {
    name: 'landing-snapshot',
    ciCommands: ['node --test scripts/landing/write-release-snapshot.test.mjs'],
    commands: [
      ['node', '--test', 'scripts/landing/write-release-snapshot.test.mjs'],
    ],
  },
  {
    name: 'task-carriers',
    ciCommands: [
      'node --test scripts/check-task-carrier-pr-gate.test.mjs',
      'node scripts/check-task-carrier-pr-gate.mjs "$BASE_SHA" "$HEAD_SHA"',
    ],
    commands: () => [
      ['node', '--test', 'scripts/check-task-carrier-pr-gate.test.mjs'],
      ['node', 'scripts/check-task-carrier-pr-gate.mjs', mergeBase(), 'HEAD'],
    ],
  },
  ...specGuards(WHOLE_TREE_SPECS),
];

/** Parse the flags and select the guards. Throws on an unknown guard name. */
export function selectGuards(argv, guards = GUARDS) {
  const { values } = parseArgs({
    args: argv,
    options: {
      list: { type: 'boolean', default: false },
      only: { type: 'string', multiple: true },
      'skip-specs': { type: 'boolean', default: false },
      hook: { type: 'boolean', default: false },
    },
  });
  if (values.hook && (values.only || values['skip-specs']))
    throw new Error('--hook runs the full set; do not combine it');
  const only = values.only
    ?.flatMap((value) => value.split(','))
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = only?.filter((n) => !guards.some((g) => g.name === n)) ?? [];
  if (unknown.length || only?.length === 0)
    throw new Error(
      `unknown guard in --only: ${unknown.join(', ') || '(empty)'}. See --list.`,
    );
  const selected = guards.filter(
    (guard) =>
      (!only || only.includes(guard.name)) &&
      !(values['skip-specs'] && guard.specs),
  );
  if (!selected.length) throw new Error('no guard is selected');
  return {
    list: values.list,
    hook: values.hook,
    full: !only && !values['skip-specs'],
    guards: selected,
  };
}

export function formatList(guards) {
  return guards.map((guard) => guard.name).join('\n');
}

// A git hook exports these. A spec that makes a temporary repository would
// then work on this repository instead.
const GIT_HOOK_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
];

function childEnv() {
  const { env } = nxChildEnv(
    process.env,
    isLinkedWorktree(path.join(ROOT, '.git'), (entry) =>
      statSync(entry, { throwIfNoEntry: false }),
    ),
  );
  for (const name of GIT_HOOK_VARIABLES) delete env[name];
  return env;
}

/**
 * The environment of the spec guards: a fresh home folder, so code under test
 * that resolves the home folder (for example ~/.ptah) never writes into the
 * developer's real one. The Jest cache keeps its real location.
 */
export function specEnv(env, home, jestCacheDir) {
  const isolated = {
    ...env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    PTAH_JEST_CACHE_DIR: env.PTAH_JEST_CACHE_DIR ?? jestCacheDir,
  };
  // Unset, these default to folders under the temporary HOME.
  for (const name of [
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'XDG_CACHE_HOME',
  ])
    delete isolated[name];
  return isolated;
}

/** Seconds one command may run before preflight stops it and fails the guard. */
export function commandTimeoutSeconds(
  raw = process.env.PTAH_PREFLIGHT_TIMEOUT_SEC,
) {
  const seconds = raw === undefined ? 300 : Number(raw);
  if (!Number.isInteger(seconds) || seconds < 1)
    throw new Error('PTAH_PREFLIGHT_TIMEOUT_SEC must be a positive integer');
  return seconds;
}

// Live children, so a timeout or a stop signal ends their whole process tree.
const live = new Set();

// Set by a stop signal: no further command starts.
let stopping = false;

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

/**
 * Sends `signal` to the tree of `child`, then SIGKILL if it outlives the grace
 * period. On POSIX that is the whole process group: the leader can exit on the
 * first signal while its descendants stay alive. On Windows the first stop is
 * already a forced tree stop, and it is repeated if the child does not exit.
 */
async function stopGroup(child, signal, graceMs) {
  if (!child.pid) return; // it never started
  const posix = process.platform !== 'win32';
  const alive = posix
    ? () => groupAlive(child.pid)
    : () => child.exitCode === null && child.signalCode === null;
  if (!alive()) return;
  // By PID on POSIX: killTree() skips a child object whose leader has exited.
  const stop = (name) =>
    posix ? killTree(child.pid, name) : stopWithFallback(child, name);
  stop(signal);
  const deadline = Date.now() + graceMs;
  while (alive()) {
    if (Date.now() >= deadline) {
      stop('SIGKILL');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function run(
  [command, ...args],
  fd,
  env,
  timeoutSeconds,
  graceMs = KILL_GRACE_MS,
) {
  if (stopping) return Promise.resolve(false);
  // Windows starts npm and npx only through a shell.
  const shell =
    process.platform === 'win32' && (command === 'npx' || command === 'npm');
  return new Promise((resolve) => {
    const child = spawn(command === 'node' ? process.execPath : command, args, {
      cwd: ROOT,
      env,
      shell,
      // On POSIX the child leads its own process group, so killTree() reaches
      // the Jest and Nx workers too.
      detached: process.platform !== 'win32',
      stdio: ['ignore', fd, fd],
    });
    observeExit(child);
    live.add(child);
    // A command that runs out of time fails, even if it then exits with 0.
    let timedOut = false;
    let stopped;
    const timer = setTimeout(() => {
      timedOut = true;
      writeSync(fd, `\npreflight: stopped after ${timeoutSeconds} s\n`);
      stopped = stopGroup(child, 'SIGTERM', graceMs);
    }, timeoutSeconds * 1000);
    const settle = async (ok) => {
      clearTimeout(timer);
      await stopped;
      live.delete(child);
      resolve(ok && !timedOut && !stopping);
    };
    child.on('error', (error) => {
      writeSync(fd, `${error.message}\n`);
      settle(false);
    });
    child.on('close', (code) => settle(code === 0));
  });
}

async function runGuard(guard, env, timeoutSeconds) {
  const log = path.join(LOG_DIR, `${guard.name.replace(':', '-')}.log`);
  const fd = openSync(log, 'w');
  const start = Date.now();
  let ok = true;
  let retried = false;
  try {
    const commands =
      typeof guard.commands === 'function' ? guard.commands() : guard.commands;
    for (const command of commands) {
      // A report of an earlier run must never stand for this one.
      if (guard.report) rmSync(guard.report, { force: true });
      writeSync(fd, `$ ${command.join(' ')}\n`);
      ok = await run(command, fd, env, timeoutSeconds);
      // Some whole-tree spec files also hold timing tests that can fail on a
      // busy machine. One retry keeps a flaky test from blocking a push; CI
      // still runs every spec without this retry.
      if (!ok && guard.specs) {
        retried = true;
        writeSync(
          fd,
          `\npreflight: retry after a failure\n$ ${command.join(' ')}\n`,
        );
        if (guard.report) rmSync(guard.report, { force: true });
        ok = await run(command, fd, env, timeoutSeconds);
      }
      if (!ok) break;
    }
  } catch (error) {
    writeSync(fd, `${error.message}\n`);
    ok = false;
  } finally {
    closeSync(fd);
  }
  let problem = null;
  let skips = [];
  if (ok && guard.report) {
    ({ problem, skips } = jestRunResult(
      existsSync(guard.report) ? readFileSync(guard.report, 'utf8') : null,
      readFileSync(log, 'utf8'),
      guard.specFiles,
    ));
  } else if (ok) {
    problem = guard.verify?.(readFileSync(log, 'utf8'));
  }
  if (problem) {
    appendFileSync(
      log,
      `\npreflight: the guard did not run fully: ${problem}\n`,
    );
    ok = false;
  }
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  const note = problem
    ? `, did not run fully: ${problem}`
    : ok && retried
      ? ', passed on retry: see the log'
      : '';
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${guard.name} (${seconds} s${note})`);
  for (const skip of skips) console.log(`     ${skipLine(skip)}`);
  return { guard, ok, log, skips };
}

export async function runAll(guards, { graceMs = KILL_GRACE_MS } = {}) {
  const raw = process.env.PTAH_PREFLIGHT_PARALLEL;
  const parallel = raw === undefined ? 2 : Number(raw);
  if (!Number.isInteger(parallel) || parallel < 1)
    throw new Error('PTAH_PREFLIGHT_PARALLEL must be a positive integer');
  const timeoutSeconds = commandTimeoutSeconds();
  mkdirSync(LOG_DIR, { recursive: true });
  const env = childEnv();
  const home = mkdtempSync(path.join(os.tmpdir(), 'ptah-preflight-home-'));
  // A child that still writes must not fail a passing run; a folder left
  // behind under the temp directory is harmless.
  const removeHome = () => {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.warn(`preflight: could not remove ${home}: ${error.message}`);
    }
  };
  const specsEnv = specEnv(env, home, cacheRoot(process.env));
  const cancel = async (signal) => {
    // verify.mjs can signal this group twice. A repeat must neither end this
    // process before the SIGKILL below nor start a second stop.
    if (stopping) return;
    stopping = true;
    await Promise.all(
      [...live].map((child) => stopGroup(child, signal, graceMs)),
    );
    removeHome();
    process.exit(1);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, cancel);
  const queue = [...guards];
  const results = [];
  const worker = async () => {
    for (let guard; !stopping && (guard = queue.shift());)
      results.push(
        await runGuard(guard, guard.specs ? specsEnv : env, timeoutSeconds),
      );
  };
  const start = Date.now();
  try {
    await Promise.all(Array.from({ length: parallel }, worker));
  } finally {
    // A cancel removes it after the last child has ended, then exits.
    if (!stopping) removeHome();
  }
  if (stopping)
    return new Promise(() => {
      // Never settles: cancel() ends the process.
    });
  const failed = results.filter((result) => !result.ok);
  for (const { guard, log } of failed) {
    const lines = readFileSync(log, 'utf8').trimEnd().split('\n');
    console.log(`\n--- ${guard.name}: tail of ${path.relative(ROOT, log)}`);
    console.log(lines.slice(-TAIL_LINES).join('\n'));
  }
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  console.log(
    `preflight: ${results.length - failed.length}/${results.length} guards passed in ${seconds} s`,
  );
  // Again after the failure tails, so a skip is never lost above them.
  const skips = results.flatMap((result) => result.skips);
  for (const skip of skips) console.log(`preflight: ${skipLine(skip)}`);
  const total = formatTotal(process.env[STARTED_AT_ENV], start, Date.now());
  if (total) console.log(total);
  return { code: failed.length ? 1 : 0, skips };
}

// The first caller (the pre-push hook or `npm run preflight`) records its
// start time here before it waits for a verify-lock slot, so the total shows
// the real cost of a push.
const STARTED_AT_ENV = 'PTAH_PREFLIGHT_STARTED_AT';
const MAX_TOTAL_MS = 24 * 60 * 60 * 1000;

/** The total-time line, or null when the recorded start is missing or implausible. */
export function formatTotal(startedAt, guardsStartedAt, now) {
  const begin = Number(startedAt);
  if (
    !Number.isFinite(begin) ||
    begin <= 0 ||
    begin > guardsStartedAt ||
    now - begin > MAX_TOTAL_MS
  )
    return null;
  const total = ((now - begin) / 1000).toFixed(1);
  const wait = ((guardsStartedAt - begin) / 1000).toFixed(1);
  return `preflight: ${total} s in total, of which ${wait} s before the guards started (mostly the verify lock wait)`;
}

// A full run that passes on a clean tree records its HEAD. The pre-push hook
// then skips the whole-tree specs for that exact HEAD, so it stays short, and
// runs them itself for any other HEAD or a changed working tree.
const STAMP = path.join(LOG_DIR, 'specs-pass.json');

/** Changes when the spec list changes, so an old pass does not cover new specs. */
export function specsKey(specs = WHOLE_TREE_SPECS) {
  return createHash('sha256').update(specs.join('\n')).digest('hex');
}

/** True when the recorded pass covers this exact HEAD, a clean tree and this spec list. */
export function stampCovers(stamp, state, key) {
  return Boolean(
    stamp && state.clean && stamp.head === state.head && stamp.key === key,
  );
}

function gitState() {
  const git = (args) =>
    execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  return {
    head: git(['rev-parse', 'HEAD']),
    clean: git(['status', '--porcelain', '--untracked-files=all']) === '',
  };
}

function readStamp(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null; // no pass recorded: the hook runs the specs
  }
}

export async function runSelected(
  { hook, full, guards },
  { stampFile = STAMP, state = gitState, execute = runAll } = {},
) {
  const key = specsKey();
  const before = state();
  let selected = guards;
  const short = before.head.slice(0, 10);
  const stamp = readStamp(stampFile);
  if (hook && stampCovers(stamp, before, key)) {
    selected = guards.filter((guard) => !guard.specs);
    console.log(
      `whole-tree specs: passed for ${short} in \`npm run preflight\`; not run again`,
    );
    for (const skip of stamp.skips ?? [])
      console.log(`preflight: ${skipLine(skip)}`);
  } else if (hook) {
    console.log(
      `whole-tree specs: no pass recorded for ${short}${before.clean ? '' : ' with this working tree'}, so they run now. ` +
        'Run `npm run preflight` before the push to keep the hook short.',
    );
  }
  const runsSpecs = selected.some((guard) => guard.specs);
  // An older pass must not outlive a full run that fails or is stopped.
  if (full && runsSpecs) rmSync(stampFile, { force: true });
  const { code, skips } = await execute(selected);
  // Nor a failed run of some of the specs.
  if (code !== 0 && runsSpecs) rmSync(stampFile, { force: true });
  if (code === 0 && full && runsSpecs) {
    const after = state();
    if (before.clean && after.clean && after.head === before.head)
      writeFileSync(
        stampFile,
        `${JSON.stringify({ head: after.head, key, skips })}\n`,
      );
  }
  return code;
}

/** True when this process tree can run without taking a verify-lock slot. */
function lockCovered() {
  // The documented escape of the pre-push hook for a wedged lock.
  if (process.env.PTAH_SKIP_VERIFY_LOCK === '1') return true;
  return (
    spawnSync(process.execPath, ['scripts/verify.mjs', '--check-token'], {
      cwd: ROOT,
    }).status === 0
  );
}

async function main(argv) {
  const selection = selectGuards(argv);
  if (selection.list) {
    console.log(formatList(selection.guards));
    return 0;
  }
  const missing = missingToolsProblem(ROOT);
  if (missing) throw new Error(missing);
  // Kept when the pre-push hook set it, so its lock wait counts too.
  if (!process.env[STARTED_AT_ENV])
    process.env[STARTED_AT_ENV] = String(Date.now());
  if (lockCovered()) return runSelected(selection);
  console.log(
    'preflight: takes a verify-lock slot. If it waits, let the other check finish ' +
      '(see `node scripts/verify.mjs --status`). Set PTAH_SKIP_VERIFY_LOCK=1 only for a wedged lock.',
  );
  const locked = spawnSync(
    process.execPath,
    [
      'scripts/verify.mjs',
      '--exec',
      '--task',
      'preflight',
      '--',
      process.execPath,
      'scripts/preflight.mjs',
      ...argv,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  return locked.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`preflight: ${error.message}`);
    process.exitCode = 2;
  }
}
