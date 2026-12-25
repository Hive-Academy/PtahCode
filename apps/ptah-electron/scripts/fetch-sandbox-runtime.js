#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const {
  resolveWindowsSystemExecutable,
} = require('./windows-system-executable.js');

const APP_ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(__dirname, 'sandbox-runtime-versions.json');
const OUTPUT_ROOT = path.join(APP_ROOT, 'resources', 'sandbox-runtime');
const DOWNLOAD_TIMEOUT_MS = 300_000;
const TARGET_NAME_RE = /^[a-z0-9-]+$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function loadManifest(manifestPath = MANIFEST_PATH) {
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    !raw ||
    typeof raw.version !== 'string' ||
    !raw.targets ||
    typeof raw.targets !== 'object'
  ) {
    throw new Error(`Invalid sandbox runtime manifest: ${manifestPath}`);
  }
  return raw;
}

function parseTargetArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--target requires a target name');
      }
      return value;
    }
    if (arg.startsWith('--target=')) {
      const value = arg.slice('--target='.length);
      if (!value) {
        throw new Error('--target requires a target name');
      }
      return value;
    }
  }
  return null;
}

function defaultTarget(platform = process.platform, arch = process.arch) {
  const osName =
    platform === 'win32'
      ? 'win'
      : platform === 'darwin'
        ? 'darwin'
        : platform === 'linux'
          ? 'linux'
          : platform;
  return `${osName}-${arch}`;
}

function resolveTarget({
  argv = process.argv.slice(2),
  platform = process.platform,
  arch = process.arch,
  manifest = loadManifest(),
} = {}) {
  const explicit = parseTargetArg(argv);
  const target = explicit || defaultTarget(platform, arch);
  if (!TARGET_NAME_RE.test(target)) {
    throw new Error(`Invalid sandbox runtime target name: ${target}`);
  }
  const spec = manifest.targets[target];
  if (!spec) {
    const supported = Object.keys(manifest.targets).join(', ');
    throw new Error(
      `Unsupported sandbox runtime target "${target}". Supported targets: ${supported}`,
    );
  }
  if (
    typeof spec.file !== 'string' ||
    typeof spec.url !== 'string' ||
    typeof spec.sha256 !== 'string' ||
    !SHA256_RE.test(spec.sha256)
  ) {
    throw new Error(`Invalid manifest entry for target "${target}"`);
  }
  return { target, version: manifest.version, spec };
}

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function assertSha256Match(actual, expected, label = 'archive') {
  if (!SHA256_RE.test(expected || '') || !SHA256_RE.test(actual || '')) {
    throw new Error(`Invalid SHA-256 digest for ${label}`);
  }
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(
      `SHA-256 mismatch for ${label}: expected ${expected.toLowerCase()}, got ${actual.toLowerCase()}`,
    );
  }
}

function verifyFileSha256(
  filePath,
  expectedSha256,
  label = path.basename(filePath),
) {
  const actual = computeFileSha256(filePath);
  assertSha256Match(actual, expectedSha256, label);
  return actual;
}

function getArchiveLayout(target, file) {
  const baseDir = file.replace(/\.(tar\.gz|tar\.xz|zip)$/, '');
  const isWindowsZip = target.startsWith('win-') || file.endsWith('.zip');
  if (isWindowsZip) {
    return {
      binaryEntry: `${baseDir}/node.exe`,
      licenseEntry: `${baseDir}/LICENSE`,
      outputBinaryName: 'node.exe',
    };
  }
  return {
    binaryEntry: `${baseDir}/bin/node`,
    licenseEntry: `${baseDir}/LICENSE`,
    outputBinaryName: 'node',
  };
}

function resolveTarExecutable(
  platform = process.platform,
  environment = process.env,
) {
  if (platform === 'win32') {
    return resolveWindowsSystemExecutable(
      path.win32.join('System32', 'tar.exe'),
      { platform, environment },
    );
  }
  return 'tar';
}

async function downloadArchive(url, destPath, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    throw new Error(
      `Failed to download ${url}: HTTP ${response.status} ${response.statusText}`,
    );
  }
  const bodyStream = Readable.fromWeb(response.body);
  await pipeline(bodyStream, fs.createWriteStream(destPath));
}

/** True for a regular, non-empty file. A symbolic link is refused. */
function isRegularNonEmptyFile(filePath) {
  try {
    const info = fs.lstatSync(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function extractArchiveEntries(archivePath, extractDir, layout, tarExe) {
  fs.mkdirSync(extractDir, { recursive: true });
  execFileSync(
    tarExe,
    [
      '-xf',
      archivePath,
      '-C',
      extractDir,
      layout.binaryEntry,
      layout.licenseEntry,
    ],
    {
      stdio: 'pipe',
      windowsHide: true,
    },
  );
  const extractedBinary = path.join(
    extractDir,
    ...layout.binaryEntry.split('/'),
  );
  const extractedLicense = path.join(
    extractDir,
    ...layout.licenseEntry.split('/'),
  );
  if (!isRegularNonEmptyFile(extractedBinary)) {
    throw new Error(
      `Extracted Node binary missing or empty: ${extractedBinary}`,
    );
  }
  if (!isRegularNonEmptyFile(extractedLicense)) {
    throw new Error(`Extracted LICENSE missing or empty: ${extractedLicense}`);
  }
  return { extractedBinary, extractedLicense };
}

async function main(argv = process.argv.slice(2)) {
  const { target, version, spec } = resolveTarget({ argv });
  const layout = getArchiveLayout(target, spec.file);
  const outDir = path.join(OUTPUT_ROOT, target);
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'ptah-sandbox-runtime-'),
  );

  try {
    const archivePath = path.join(tmpDir, spec.file);
    const extractDir = path.join(tmpDir, 'extract');

    console.log(
      `[sandbox-runtime] fetching Node v${version} for ${target} (${spec.file})...`,
    );
    await downloadArchive(spec.url, archivePath);
    verifyFileSha256(archivePath, spec.sha256, spec.file);
    console.log(`[sandbox-runtime] verified SHA-256 for ${spec.file}`);

    const tarExe = resolveTarExecutable();
    const { extractedBinary, extractedLicense } = extractArchiveEntries(
      archivePath,
      extractDir,
      layout,
      tarExe,
    );

    // Copy into a sibling folder and rename it at the end: a copy that stops
    // halfway never leaves a partial runtime in the output folder.
    const stagingDir = `${outDir}.staging`;
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const destBinary = path.join(outDir, layout.outputBinaryName);
    const stagedBinary = path.join(stagingDir, layout.outputBinaryName);
    const stagedLicense = path.join(stagingDir, 'LICENSE');
    fs.copyFileSync(extractedBinary, stagedBinary);
    fs.copyFileSync(extractedLicense, stagedLicense);
    if (process.platform !== 'win32') {
      fs.chmodSync(stagedBinary, 0o755);
      fs.chmodSync(stagedLicense, 0o644);
    }
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.renameSync(stagingDir, outDir);

    console.log(
      `[sandbox-runtime] installed ${path.relative(APP_ROOT, destBinary)} + LICENSE`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  assertSha256Match,
  computeFileSha256,
  defaultTarget,
  downloadArchive,
  extractArchiveEntries,
  getArchiveLayout,
  loadManifest,
  main,
  parseTargetArg,
  resolveTarExecutable,
  resolveTarget,
  verifyFileSha256,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(
      `[sandbox-runtime] FAIL ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
