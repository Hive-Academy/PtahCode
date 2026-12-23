#!/usr/bin/env node
/**
 * verify-packed-sandbox-runtime.js
 *
 * Post-package gate. Locates the bundled Node binary inside the packaged app
 * (`resources/sandbox-runtime/node` or `node.exe`), verifies it starts and
 * reports the pinned version, runs it with the execution-process permission
 * flags to confirm network, filesystem, child-process, and native-addon APIs
 * are denied while worker threads still work, and verifies nested macOS code
 * signing when running on a signed Darwin bundle.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');
const RELEASE_DIR = path.join(ROOT, 'dist', 'release');
const MANIFEST_PATH = path.join(__dirname, 'sandbox-runtime-versions.json');

function loadExpectedVersion(manifestPath = MANIFEST_PATH) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error(`Invalid sandbox runtime manifest: ${manifestPath}`);
  }
  return `v${manifest.version}`;
}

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

function parsePackedDirArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dir') {
      const value = argv[i + 1];
      if (!value) throw new Error('--dir requires a path');
      return value;
    }
    if (arg.startsWith('--dir=')) {
      const value = arg.slice('--dir='.length);
      if (!value) throw new Error('--dir requires a path');
      return value;
    }
    if (arg === '--release-dir') {
      i += 1;
      continue;
    }
    if (!arg.startsWith('-')) {
      return arg;
    }
  }
  return null;
}

/** Read `--release-dir <path>` or `--release-dir=<path>`; null when absent. */
function parseReleaseDirArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let value = null;
    if (arg === '--release-dir') value = argv[i + 1];
    else if (arg.startsWith('--release-dir='))
      value = arg.slice('--release-dir='.length);
    else continue;
    if (!value) throw new Error('--release-dir requires a path');
    return value;
  }
  return null;
}

function binaryNameForPlatform(platform = process.platform) {
  return platform === 'win32' ? 'node.exe' : 'node';
}

function resolveSandboxRuntimeBinary(
  packedAppDir,
  platform = process.platform,
) {
  const binName = binaryNameForPlatform(platform);
  const candidates = [
    path.join(packedAppDir, 'resources', 'sandbox-runtime', binName),
    path.join(
      packedAppDir,
      'Contents',
      'Resources',
      'sandbox-runtime',
      binName,
    ),
    path.join(packedAppDir, 'Resources', 'sandbox-runtime', binName),
    path.join(packedAppDir, 'sandbox-runtime', binName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(
    `Bundled sandbox runtime binary (${binName}) not found under ${packedAppDir}`,
  );
}

function findPackedSandboxBinaries(
  releaseDir = RELEASE_DIR,
  platform = process.platform,
) {
  // Only the folder of the target that ran is read. A missing folder is an error.
  if (!fs.existsSync(releaseDir)) {
    throw new Error(`Release folder not found: ${releaseDir}`);
  }
  const dirs = listDirs(releaseDir);
  const appDirs = [];
  if (platform === 'win32') {
    appDirs.push(...dirs.filter((d) => path.basename(d) === 'win-unpacked'));
  } else if (platform === 'darwin') {
    for (const macDir of dirs.filter((d) =>
      path.basename(d).startsWith('mac'),
    )) {
      for (const entry of listDirs(macDir)) {
        if (entry.endsWith('.app')) appDirs.push(entry);
      }
    }
  } else {
    appDirs.push(...dirs.filter((d) => path.basename(d) === 'linux-unpacked'));
  }
  if (appDirs.length === 0) {
    throw new Error(`No packaged app directory found under ${releaseDir}`);
  }
  return appDirs.map((dir) => resolveSandboxRuntimeBinary(dir, platform));
}

function buildMinimalEnv(platform = process.platform, source = process.env) {
  const env = {};
  const systemRoot = source.SystemRoot || source.SYSTEMROOT;
  if (platform === 'win32' && systemRoot) {
    env.SystemRoot = systemRoot;
  }
  return env;
}

// The flags of the execution process. A spec compares them with the host list.
const PROBE_FLAGS = [
  '--permission',
  '--allow-worker',
  '--no-warnings',
  '--experimental-vm-modules',
  '--max-old-space-size=192',
];

// Agent code runs in a worker: the same denials must hold there.
const WORKER_CHECK_SCRIPT = [
  "const { parentPort } = require('node:worker_threads');",
  "const fs = require('node:fs');",
  "const net = require('node:net');",
  "const os = require('node:os');",
  "const path = require('node:path');",
  'const out = {};',
  'let sent = false;',
  'let timer;',
  'function send() { if (sent) return; sent = true; clearTimeout(timer); parentPort.postMessage(out); }',
  "try { fs.writeFileSync(path.join(os.tmpdir(), 'ptah-probe-worker'), 'x'); out.fsWrite = 'ALLOWED'; } catch (e) { out.fsWrite = e.code || 'ERROR'; }",
  "process.on('uncaughtException', (e) => { out.netListen = (e && e.code) || 'ERROR'; send(); });",
  'try {',
  '  const srv = net.createServer();',
  "  srv.on('error', (e) => { out.netListen = (e && e.code) || 'ERROR'; send(); });",
  "  srv.listen(0, '127.0.0.1', () => { try { srv.close(); } catch {} out.netListen = 'ALLOWED'; send(); });",
  "} catch (e) { out.netListen = e.code || 'ERROR'; send(); }",
  'timer = setTimeout(() => { out.netListen = out.netListen || "TIMEOUT"; send(); }, 5000);',
].join('\n');

const PROBE_SCRIPT = [
  "'use strict';",
  "const cp = require('node:child_process');",
  "const dgram = require('node:dgram');",
  "const dns = require('node:dns');",
  "const fs = require('node:fs');",
  "const net = require('node:net');",
  "const { Worker } = require('node:worker_threads');",
  "const os = require('node:os');",
  "const path = require('node:path');",
  'function errorCode(err) {',
  '  if (!err) return "ALLOWED";',
  '  if (err.code) return err.code;',
  '  if (err.cause && err.cause.code) return err.cause.code;',
  '  return err.message || "ERROR";',
  '}',
  'function checkSync(fn) {',
  '  try { fn(); return "ALLOWED"; } catch (e) { return errorCode(e); }',
  '}',
  'function checkAsync(fn) {',
  '  return new Promise((resolve) => {',
  '    let settled = false;',
  '    const done = (value) => {',
  '      if (settled) return;',
  '      settled = true;',
  '      clearTimeout(timer);',
  '      resolve(value);',
  '    };',
  '    const timer = setTimeout(() => done("TIMEOUT"), 5000);',
  '    try { fn((err) => done(errorCode(err))); } catch (e) { done(errorCode(e)); }',
  '  });',
  '}',
  '(async () => {',
  '  const out = { version: process.version };',
  '  out.fsRead = checkSync(() => fs.readFileSync(process.execPath));',
  "  out.fsWrite = checkSync(() => fs.writeFileSync(path.join(os.tmpdir(), 'ptah-probe-main'), 'x'));",
  "  out.childSpawn = checkSync(() => cp.spawnSync(process.execPath, ['-v']));",
  "  out.nativeAddon = checkSync(() => process.dlopen({ exports: {} }, 'nonexistent.node'));",
  "  out.dnsLookup = await checkAsync((done) => dns.lookup('localhost', (err) => done(err || null)));",
  '  out.netListen = await checkAsync((done) => {',
  '    const srv = net.createServer();',
  "    srv.on('error', done);",
  '    srv.listen(0, () => { try { srv.close(); } catch {} done(null); });',
  '  });',
  '  out.tcpConnect = await checkAsync((done) => {',
  "    const sock = net.connect({ host: '127.0.0.1', port: 80 });",
  "    sock.on('error', done);",
  "    sock.on('connect', () => { sock.destroy(); done(null); });",
  '  });',
  '  out.unixConnect = await checkAsync((done) => {',
  "    const sock = net.connect('/tmp/ptah-sandbox-probe.sock');",
  "    sock.on('error', done);",
  "    sock.on('connect', () => { sock.destroy(); done(null); });",
  '  });',
  '  out.udpSend = await checkAsync((done) => {',
  "    const sock = dgram.createSocket('udp4');",
  "    sock.on('error', (err) => { try { sock.close(); } catch {} done(err); });",
  "    sock.send('x', 9999, '127.0.0.1', (err) => { try { sock.close(); } catch {} done(err || null); });",
  '  });',
  '  out.fetch = await checkAsync((done) => {',
  "    fetch('http://127.0.0.1:9999').then(() => done(null), done);",
  '  });',
  '  out.workerChecks = await new Promise((resolve) => {',
  '    const timer = setTimeout(() => resolve({ netListen: "TIMEOUT", fsWrite: "TIMEOUT" }), 8000);',
  '    try {',
  '      const w = new Worker(' +
    JSON.stringify(WORKER_CHECK_SCRIPT) +
    ', { eval: true, env: {} });',
  "      w.on('message', (m) => { clearTimeout(timer); resolve(m); w.terminate(); });",
  "      w.on('error', (e) => { clearTimeout(timer); const c = 'WORKER_START_ERROR:' + errorCode(e); resolve({ netListen: c, fsWrite: c }); });",
  '    } catch (e) {',
  '      clearTimeout(timer);',
  "      const c = 'WORKER_START_ERROR:' + errorCode(e);",
  '      resolve({ netListen: c, fsWrite: c });',
  '    }',
  '  });',
  '  out.worker = await new Promise((resolve) => {',
  '    const timer = setTimeout(() => resolve("TIMEOUT"), 5000);',
  '    try {',
  '      const w = new Worker(\'require("node:worker_threads").parentPort.postMessage(7)\', { eval: true, env: {} });',
  "      w.on('message', (m) => { clearTimeout(timer); resolve(m); });",
  "      w.on('error', (e) => { clearTimeout(timer); resolve(errorCode(e)); });",
  '    } catch (e) {',
  '      clearTimeout(timer);',
  '      resolve(errorCode(e));',
  '    }',
  '  });',
  '  console.log(JSON.stringify(out));',
  '})().catch((err) => {',
  '  console.error(err);',
  '  process.exit(1);',
  '});',
].join('\n');

function evaluateProbeOutcome(out, expectedVersion) {
  const failures = [];
  if (out.version !== expectedVersion) {
    failures.push(`expected version ${expectedVersion}, got ${out.version}`);
  }
  const accessDeniedChecks = [
    'tcpConnect',
    'udpSend',
    'dnsLookup',
    'unixConnect',
    'netListen',
    'fetch',
    'fsRead',
    'fsWrite',
    'childSpawn',
  ];
  for (const key of accessDeniedChecks) {
    if (out[key] !== 'ERR_ACCESS_DENIED') {
      failures.push(`${key} expected ERR_ACCESS_DENIED, got ${out[key]}`);
    }
  }
  if (
    out.nativeAddon !== 'ERR_DLOPEN_DISABLED' &&
    out.nativeAddon !== 'ERR_ACCESS_DENIED'
  ) {
    failures.push(
      `nativeAddon expected ERR_DLOPEN_DISABLED or ERR_ACCESS_DENIED, got ${out.nativeAddon}`,
    );
  }
  const inWorker = out.workerChecks || {};
  for (const key of ['netListen', 'fsWrite']) {
    if (inWorker[key] !== 'ERR_ACCESS_DENIED') {
      failures.push(
        `worker ${key} expected ERR_ACCESS_DENIED, got ${inWorker[key]}`,
      );
    }
  }
  if (out.worker !== 7) {
    failures.push(`worker expected 7, got ${out.worker}`);
  }
  return failures;
}

function findEnclosingAppBundle(filePath) {
  let current = path.dirname(path.resolve(filePath));
  while (true) {
    if (current.endsWith('.app')) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function parseCodesignOutput(output) {
  const text = output || '';
  const authorityMatch = text.match(/^Authority=(.+)$/m);
  const teamMatch = text.match(/^TeamIdentifier=(.+)$/m);
  const isAdhoc = /^Signature=adhoc$/m.test(text);
  return {
    authority: authorityMatch ? authorityMatch[1].trim() : null,
    teamIdentifier: teamMatch ? teamMatch[1].trim() : null,
    isAdhoc,
  };
}

function verifyMacCodesign(
  binaryPath,
  { platform = process.platform, spawnSyncImpl = spawnSync } = {},
) {
  if (platform !== 'darwin') {
    console.log(`[verify] NOTICE skipping macOS codesign check on ${platform}`);
    return { skipped: true, reason: `non-darwin (${platform})` };
  }

  const appBundle = findEnclosingAppBundle(binaryPath);
  if (!appBundle) {
    console.log(
      `[verify] NOTICE no enclosing .app bundle for ${binaryPath}; skipping nested codesign check`,
    );
    return { skipped: true, reason: 'no-app-bundle' };
  }

  const appResult = spawnSyncImpl('codesign', ['-dvv', appBundle], {
    encoding: 'utf8',
    shell: false,
  });
  const appText = `${appResult.stdout || ''}\n${appResult.stderr || ''}`;
  const appInfo = parseCodesignOutput(appText);
  if (appResult.error) {
    throw new Error(`codesign could not run: ${appResult.error.message}`);
  }
  if (appResult.status !== 0 && !/not signed/i.test(appText)) {
    throw new Error(`codesign failed on the app bundle: ${appText.trim()}`);
  }
  if (appResult.status !== 0 || appInfo.isAdhoc || !appInfo.authority) {
    console.log(
      `[verify] NOTICE macOS app is unsigned (or ad-hoc signed); skipping nested codesign check`,
    );
    return { skipped: true, reason: 'unsigned-app' };
  }

  const binDetail = spawnSyncImpl('codesign', ['-dvv', binaryPath], {
    encoding: 'utf8',
    shell: false,
  });
  const binText = `${binDetail.stdout || ''}\n${binDetail.stderr || ''}`;
  if (binDetail.error || binDetail.status !== 0) {
    throw new Error(
      `codesign -dvv failed for ${binaryPath}: ${binDetail.error ? binDetail.error.message : binText.trim()}`,
    );
  }
  const binInfo = parseCodesignOutput(binText);
  if (binInfo.isAdhoc || !binInfo.authority) {
    throw new Error(
      `Bundled runtime ${binaryPath} is not signed with a signing authority`,
    );
  }
  if (binInfo.authority !== appInfo.authority) {
    throw new Error(
      `Bundled runtime authority "${binInfo.authority}" does not match app authority "${appInfo.authority}"`,
    );
  }
  if (
    appInfo.teamIdentifier &&
    binInfo.teamIdentifier !== appInfo.teamIdentifier
  ) {
    throw new Error(
      `Bundled runtime team identifier "${binInfo.teamIdentifier}" does not match app "${appInfo.teamIdentifier}"`,
    );
  }

  const binVerify = spawnSyncImpl(
    'codesign',
    ['--verify', '--strict', '--verbose=2', binaryPath],
    { encoding: 'utf8', shell: false },
  );
  if (binVerify.error || binVerify.status !== 0) {
    const msg = `${binVerify.stdout || ''}\n${binVerify.stderr || ''}`.trim();
    throw new Error(
      `codesign --verify failed for ${binaryPath}: ${binVerify.error ? binVerify.error.message : msg}`,
    );
  }

  console.log(
    `[verify] OK  nested codesign valid for ${path.basename(binaryPath)} (${binInfo.authority})`,
  );
  return { skipped: false, authority: binInfo.authority };
}

function verifyRuntimeBinary(
  binaryPath,
  expectedVersion = loadExpectedVersion(),
  { platform = process.platform, spawnSyncImpl = spawnSync } = {},
) {
  const env = buildMinimalEnv(platform);
  const versionRun = spawnSyncImpl(binaryPath, ['-v'], {
    env,
    cwd: os.tmpdir(),
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    shell: false,
  });
  if (versionRun.error || versionRun.status !== 0) {
    throw new Error(
      `Bundled runtime failed to start (-v): ` +
        `${versionRun.error ? versionRun.error.message : `exit ${versionRun.status}`}\n` +
        `${(versionRun.stderr || '').slice(0, 1000)}`,
    );
  }
  const reportedVersion = (versionRun.stdout || '').trim();
  if (reportedVersion !== expectedVersion) {
    throw new Error(
      `Bundled runtime version mismatch: expected ${expectedVersion}, got "${reportedVersion}"`,
    );
  }

  const probeRun = spawnSyncImpl(
    binaryPath,
    [...PROBE_FLAGS, '-e', PROBE_SCRIPT],
    {
      env,
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
      shell: false,
    },
  );
  if (probeRun.error || probeRun.status !== 0) {
    throw new Error(
      `Bundled runtime probe failed: ` +
        `${probeRun.error ? probeRun.error.message : `exit ${probeRun.status}`}\n` +
        `${(probeRun.stderr || '').slice(0, 1000)}`,
    );
  }

  const lastLine = (probeRun.stdout || '').trim().split('\n').pop();
  let parsed;
  try {
    parsed = JSON.parse(lastLine || '');
  } catch (err) {
    throw new Error(
      `Could not parse probe JSON output "${lastLine}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  const failures = evaluateProbeOutcome(parsed, expectedVersion);
  if (failures.length > 0) {
    throw new Error(
      `Sandbox runtime probe check failed: ${failures.join('; ')}`,
    );
  }

  verifyMacCodesign(binaryPath, { platform, spawnSyncImpl });

  console.log(
    `[verify] OK  ${binaryPath} (${reportedVersion}, permission model checks and worker ok)`,
  );
}

function main(argv = process.argv.slice(2)) {
  const expectedVersion = loadExpectedVersion();
  const releaseDirArg = parseReleaseDirArg(argv);
  const explicitDir =
    parsePackedDirArg(argv) || process.env.PTAH_PACKED_APP_DIR || null;
  const binaries = explicitDir
    ? [resolveSandboxRuntimeBinary(path.resolve(explicitDir))]
    : findPackedSandboxBinaries(
        releaseDirArg ? path.resolve(ROOT, releaseDirArg) : RELEASE_DIR,
      );

  for (const binaryPath of binaries) {
    verifyRuntimeBinary(binaryPath, expectedVersion);
  }
}

module.exports = {
  PROBE_FLAGS,
  PROBE_SCRIPT,
  binaryNameForPlatform,
  buildMinimalEnv,
  evaluateProbeOutcome,
  findEnclosingAppBundle,
  findPackedSandboxBinaries,
  loadExpectedVersion,
  main,
  parseCodesignOutput,
  parsePackedDirArg,
  parseReleaseDirArg,
  resolveSandboxRuntimeBinary,
  verifyMacCodesign,
  verifyRuntimeBinary,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(
      `[verify] FAIL ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
