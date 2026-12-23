#!/usr/bin/env node
/**
 * verify-packed-run-as-node.js
 *
 * Post-package gate. Starts the packaged app executable as plain Node
 * (`ELECTRON_RUN_AS_NODE=1`) with the flags of the `execute_code` execution
 * process and fails the build unless the process:
 *
 * - starts with `--permission --allow-worker` (the flags must be accepted by
 *   the Node that ships inside the app, with the signing and fuses of this
 *   build);
 * - sees none of the parent's environment variables (the system itself adds a
 *   few names to every Windows process);
 * - cannot read a file or start a child process (the permission model holds);
 * - can still run one worker thread;
 * - completes a real run: start, one API call, a small result, a result of
 *   several MB, and a clean end. This uses the same host code and child
 *   source text as the app (bundled from this checkout) with the packed
 *   executable as the child.
 *
 * `execute_code` runs agent code in such a process. If a release cannot start
 * it, `execute_code` fails with a clear message (it never falls back to the
 * host process), so the build must fail first.
 *
 * `PTAH_PACKED_EXECUTABLE` overrides the executable (used to try the script
 * against a development Electron).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../../..');
const RELEASE_DIR = path.join(ROOT, 'dist', 'release');

function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/** The app executable of the unpacked build for this OS. */
function findExecutable() {
  const override = process.env.PTAH_PACKED_EXECUTABLE;
  if (override) return override;
  const dirs = listDirs(RELEASE_DIR);
  if (process.platform === 'win32') {
    for (const dir of dirs.filter((d) => path.basename(d) === 'win-unpacked')) {
      const exe = path.join(dir, 'Ptah.exe');
      if (fs.existsSync(exe)) return exe;
    }
  } else if (process.platform === 'darwin') {
    for (const dir of dirs.filter((d) => path.basename(d).startsWith('mac'))) {
      const exe = path.join(dir, 'Ptah.app', 'Contents', 'MacOS', 'Ptah');
      if (fs.existsSync(exe)) return exe;
    }
  } else {
    for (const dir of dirs.filter(
      (d) => path.basename(d) === 'linux-unpacked',
    )) {
      const exe = path.join(dir, 'ptah-desktop');
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error(`Packaged executable not found under ${RELEASE_DIR}`);
}

/** Runs inside the packaged executable, under the permission flags. */
const PROBE = [
  "var wt = require('node:worker_threads');",
  'var out = { node: process.versions.node, env: Object.keys(process.env) };',
  "try { require('node:fs').readFileSync(process.execPath); out.fsDenied = false; }",
  "catch (e) { out.fsDenied = e.code === 'ERR_ACCESS_DENIED'; }",
  "try { require('node:child_process').spawnSync(process.execPath, ['-v']); out.spawnDenied = false; }",
  "catch (e) { out.spawnDenied = e.code === 'ERR_ACCESS_DENIED'; }",
  'var worker = new wt.Worker(\'require("node:worker_threads").parentPort.postMessage(7)\', { eval: true, env: {} });',
  "worker.on('message', function (m) { out.worker = m; console.log(JSON.stringify(out)); process.exit(0); });",
  "worker.on('error', function (e) { out.worker = 'error:' + e.code; console.log(JSON.stringify(out)); process.exit(1); });",
].join('\n');

/**
 * Run the host code of `execute_code` against the packed executable. A frame
 * lost at the end of a run, or a child that does not end, fails the check.
 */
async function checkRoundTrip(executable) {
  const dir = path.join(
    ROOT,
    'libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core',
  );
  const built = require('esbuild').buildSync({
    stdin: {
      contents:
        `export * from './sandbox-process';` +
        `export { buildSandboxMainSource } from './sandbox-child-source';`,
      resolveDir: dir,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    require,
  );
  const {
    runInSandbox,
    buildSandboxEnv,
    buildSandboxFlags,
    buildSandboxMainSource,
  } = mod.exports;
  const ended = [];
  const launcher = () => {
    const child = spawn(
      executable,
      [...buildSandboxFlags(), '-e', buildSandboxMainSource()],
      {
        env: buildSandboxEnv(),
        cwd: require('os').tmpdir(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      },
    );
    ended.push(new Promise((resolve) => child.once('exit', resolve)));
    return child;
  };
  const run = (source, big) =>
    runInSandbox(
      {
        source,
        shapeJson: '{"probe":{"echo":1}}',
        scope: new Set(['probe.echo']),
        timeoutMs: 60000,
        timeoutMessage: 'timeout',
        cancelledMessage: 'cancelled',
        invoke: async () =>
          JSON.stringify({
            ok: true,
            value: big ? 'y'.repeat(4 * 1024 * 1024) : 'pong',
          }),
        onLog: () => undefined,
      },
      launcher,
    );
  const MB8 = 8 * 1024 * 1024;
  const results = [
    [await run('return await ptah.probe.echo("ping")'), { k: 's', v: 'pong' }],
    [await run('return { n: 1 }'), { k: 'j', v: '{"n":1}' }],
    [await run(`return 'x'.repeat(${MB8})`), { k: 's', v: 'x'.repeat(MB8) }],
    [
      await run('return (await ptah.probe.echo("big")).length', true),
      { k: 'j', v: String(4 * 1024 * 1024) },
    ],
  ];
  results.forEach(([got, want], index) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`round trip ${index + 1} returned an unexpected outcome`);
    }
  });
  let timeout;
  const timer = new Promise((resolve) => {
    timeout = setTimeout(() => resolve('stuck'), 20000);
  });
  const outcome = await Promise.race([Promise.all(ended), timer]);
  clearTimeout(timeout);
  if (outcome === 'stuck') {
    throw new Error('a run did not end its process');
  }
}

async function main() {
  const executable = findExecutable();
  // The same environment rule as the host: one variable to run as Node, plus
  // SystemRoot on Windows. The sentinel proves the parent's variables do not
  // reach the process.
  const env = { ELECTRON_RUN_AS_NODE: '1' };
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT;
  if (process.platform === 'win32' && systemRoot) env.SystemRoot = systemRoot;
  process.env.PTAH_VERIFY_PARENT_SECRET = 'must-not-reach-the-process';
  const result = spawnSync(
    executable,
    ['--permission', '--allow-worker', '--no-warnings', '-e', PROBE],
    {
      env,
      cwd: require('os').tmpdir(),
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `Packaged executable could not run the execution process: ` +
        `${result.error ? result.error.message : `exit ${result.status}`}\n` +
        `${(result.stderr || '').slice(0, 1000)}`,
    );
  }
  const out = JSON.parse(result.stdout.trim().split('\n').pop());
  const problems = [];
  if (out.fsDenied !== true) problems.push('file read was not denied');
  if (out.spawnDenied !== true) problems.push('child process was not denied');
  if (out.worker !== 7)
    problems.push(`worker thread did not run (${out.worker})`);
  if (out.env.some((name) => /secret|PTAH_VERIFY/i.test(name))) {
    problems.push('the parent environment reached the process');
  }
  // The system adds a few variables to every Windows process, so the check
  // skips those names there.
  const userNames =
    process.platform === 'win32'
      ? /^(home|user|appdata|localappdata|computername|tmp)$/i
      : /^(path|home|user(name|profile)?|appdata|localappdata|computername|temp|tmp)$/i;
  const extra = out.env.filter((name) => userNames.test(name));
  if (extra.length > 0) {
    problems.push(`the process received host variables: ${extra.join(', ')}`);
  }
  if (problems.length > 0) {
    throw new Error(`Execution process check failed: ${problems.join('; ')}`);
  }
  await checkRoundTrip(executable);
  console.log(
    `[verify] OK  ${path.relative(ROOT, executable)} runs the execution process ` +
      `(Node ${out.node}, permission model on, no unexpected host variables, worker thread ok, ` +
      `round trip with a call, a small and a large result ok)`,
  );
}

main().catch((error) => {
  console.error(
    `[verify] FAIL ${error instanceof Error ? error.message : error}`,
  );
  process.exit(1);
});
