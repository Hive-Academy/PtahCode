#!/usr/bin/env node
/**
 * verify-packed-native.js
 *
 * Post-package gate. Inspects the better-sqlite3 binary that electron-builder
 * actually placed inside the packaged app (dist/release/<platform>-unpacked or
 * <ProductName>.app) and fails unless the target Electron can load it and run
 * a real SQLite query.
 *
 * Both checks are required:
 *   1. sha256 of the packed runtime binary == sha256 of the root runtime
 *      binary promoted by rebuild-native. This proves electron-builder packed
 *      the source rebuild rather than the original npm prebuild. On macOS the
 *      code signature is left out of both hashes (see nativeHash), because a
 *      signed build re-signs the packed copy.
 *   2. Electron itself loads the packed package with that nativeBinding and
 *      executes a query while reporting the expected NODE_MODULE_VERSION.
 *
 * Failing loudly here is the safety net against a first-run persistence
 * failure — it converts a silent "ships, then crashes every DB feature on
 * first run" into a red CI.
 *
 * TASK_2026_437 C8/C9 (Batch 10, Task 10.2) added a second, independent gate
 * below: `@parcel/watcher` (the workspace watch host's native dependency)
 * must be require()-able from the packed `app.asar.unpacked` tree AND must
 * actually subscribe on a real directory. `@parcel/watcher` needs no ABI
 * check — its prebuilds are N-API (ABI-stable across Node/Electron), unlike
 * `better-sqlite3` — so the packaging risk here is not "wrong ABI" but
 * "wrong siblings unpacked": `wrapper.js` requires `picomatch` and `is-glob`
 * (which requires `is-extglob`) from `app.asar.unpacked`, and `index.js`
 * requires `detect-libc` on Linux. A `require()` that succeeds but a
 * `subscribe()` that never resolves would still ship a host that hangs on
 * its first real watch, which is why this gate does not stop at `require()`.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  ROOT,
  getElectronVersion,
  getElectronAbi,
  getPrebuildTarget,
  resolveBetterSqliteRuntimeAddon,
  probeAddonWithElectron: probeNativeAddonWithElectron,
} = require('./lib/native-addon');

const RELEASE_DIR = path.join(ROOT, 'dist', 'release');

/** Verify the external resource is an x64 PE DLL outside app.asar. */
function verifyWindowsJobBinary(
  releaseDir = RELEASE_DIR,
  platform = process.platform,
  arch = process.arch,
) {
  if (platform !== 'win32' || arch !== 'x64') return;
  const packages = [];
  findWindowsPackages(releaseDir, packages);
  if (packages.length === 0) {
    throw new Error(`No win-unpacked package found under ${releaseDir}`);
  }
  for (const packageDir of packages) {
    verifyWindowsJobFile(releaseDir, packageDir);
  }
}

/** Find package roots without entering app resources or dependency trees. */
function findWindowsPackages(dir, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    if (entry.name === 'win-unpacked') {
      found.push(full);
    } else if (
      entry.name !== 'node_modules' &&
      entry.name !== 'resources' &&
      entry.name !== 'app.asar.unpacked'
    ) {
      findWindowsPackages(full, found);
    }
  }
}

function verifyWindowsJobFile(releaseDir, packageDir) {
  const binary = path.join(
    packageDir,
    'resources',
    'windows-job',
    'windows_job.node',
  );
  if (!fs.existsSync(binary)) {
    throw new Error(
      `Packed Windows job binary missing outside app.asar: ${binary}`,
    );
  }
  const contents = fs.readFileSync(binary);
  if (contents.length < 0x40 || contents.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error(`Packed Windows job binary is not a PE file: ${binary}`);
  }
  const peOffset = contents.readUInt32LE(0x3c);
  if (
    peOffset + 24 > contents.length ||
    contents.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0' ||
    contents.readUInt16LE(peOffset + 4) !== 0x8664 ||
    (contents.readUInt16LE(peOffset + 22) & 0x2000) === 0
  ) {
    throw new Error(
      `Packed Windows job binary is not a valid x64 PE DLL: ${binary}`,
    );
  }
  console.log(
    `[verify] OK  ${path.relative(releaseDir, binary)} (x64 PE DLL outside app.asar)`,
  );
}

const MH_MAGIC_64 = 0xfeedfacf;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;

/**
 * sha256 of a native addon that ignores its code signature.
 *
 * electron-builder re-signs every Mach-O in the app when a Developer ID
 * certificate is set. That replaces the signature blob at the end of the file
 * and changes three header fields (__LINKEDIT vmsize and filesize, and the
 * LC_CODE_SIGNATURE datasize). Code and data bytes stay the same. So on a
 * thin 64-bit Mach-O we hash everything before the signature with those three
 * fields zeroed. Any other file (Linux ELF, fat binaries) gets a plain sha256.
 */
function nativeHash(file) {
  const buf = Buffer.from(fs.readFileSync(file));
  if (buf.length < 32 || buf.readUInt32LE(0) !== MH_MAGIC_64) {
    return crypto.createHash('sha256').update(buf).digest('hex');
  }
  const ncmds = buf.readUInt32LE(16);
  let offset = 32;
  let end = buf.length;
  for (let i = 0; i < ncmds; i++) {
    const cmd = buf.readUInt32LE(offset);
    const cmdSize = buf.readUInt32LE(offset + 4);
    if (cmd === LC_SEGMENT_64) {
      const segName = buf
        .toString('latin1', offset + 8, offset + 24)
        .replace(/\0+$/, '');
      if (segName === '__LINKEDIT') {
        buf.fill(0, offset + 32, offset + 40); // vmsize
        buf.fill(0, offset + 48, offset + 56); // filesize
      }
    } else if (cmd === LC_CODE_SIGNATURE) {
      end = buf.readUInt32LE(offset + 8); // dataoff
      buf.fill(0, offset + 12, offset + 16); // datasize
    }
    offset += cmdSize;
  }
  return crypto.createHash('sha256').update(buf.subarray(0, end)).digest('hex');
}

function readNativeAbi(file) {
  try {
    const text = fs.readFileSync(file).toString('binary');
    const m = text.match(/node_register_module_v(\d+)/);
    if (m) return Number(m[1]);
  } catch {
    /* fall through */
  }
  return null;
}

/** Load a package/addon pair under Electron with strict ABI validation. */
function probeAddonWithElectron(
  packageRoot,
  addonPath,
  electronVersion,
  expectedAbi,
) {
  return probeNativeAddonWithElectron(
    packageRoot,
    addonPath,
    electronVersion,
    expectedAbi,
  );
}

/**
 * Recursively collect every file under `dir` whose path both (a) sits inside
 * an `app.asar.unpacked/node_modules/` tree and (b) ends with `suffix`.
 * Shared by the better-sqlite3 addon search and the `@parcel/watcher` search
 * below — the two used to be hand-copied, identical apart from the suffix
 * constant and their own name (code-style-review.md Batch 10 Serious #1).
 */
function findPackedFiles(dir, suffix, found) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findPackedFiles(full, suffix, found);
    } else if (
      full.includes(`app.asar.unpacked${path.sep}node_modules${path.sep}`) &&
      full.endsWith(suffix)
    ) {
      found.push(full);
    }
  }
}

const PARCEL_WATCHER_INDEX_SUFFIX = path.join('@parcel', 'watcher', 'index.js');

/** How long `subscribe()`/`unsubscribe()` may take before the gate fails loud
 * instead of hanging to the surrounding CI job's own timeout. A local
 * temp-dir subscribe is normally sub-second; a native binding that loads but
 * never resolves `subscribe()` is a real N-API failure mode, not hypothetical
 * (code-logic-review.md Batch 10 Serious #1). */
const PARCEL_WATCHER_SUBSCRIBE_TIMEOUT_MS = 30_000;

/** Rejects with `label` if `promise` does not settle within `ms`. */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} did not resolve within ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * require()s each packed `@parcel/watcher` and proves it works end to end:
 * subscribe on a real temp directory, then unsubscribe. A missing sibling
 * (picomatch/is-glob/is-extglob/detect-libc) fails at require() time; a
 * broken native binding or asar path issue fails at subscribe() time.
 */
async function verifyPackedParcelWatcher() {
  const found = [];
  findPackedFiles(RELEASE_DIR, PARCEL_WATCHER_INDEX_SUFFIX, found);
  if (found.length === 0) {
    throw new Error(
      `No packed @parcel/watcher found under ${RELEASE_DIR}. The module may ` +
        `be trapped inside app.asar (asarUnpack not applied) — the workspace ` +
        `watch host would crash on its first watch.`,
    );
  }

  for (const indexPath of found) {
    const rel = path.relative(RELEASE_DIR, indexPath);
    let watcher;
    try {
      watcher = require(indexPath);
    } catch (err) {
      throw new Error(
        `${rel}: require() failed — a sibling dep (picomatch/is-glob/` +
          `is-extglob/detect-libc) is likely still packed inside app.asar ` +
          `instead of asarUnpack'd. ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ptah-verify-parcel-watcher-'),
    );
    try {
      const noopListener = () => {
        /* no-op listener -- this gate only proves subscribe/unsubscribe settle, it does not need real events. */
      };
      const handle = await withTimeout(
        watcher.subscribe(tmpDir, noopListener),
        PARCEL_WATCHER_SUBSCRIBE_TIMEOUT_MS,
        `${rel}: subscribe()`,
      );
      await withTimeout(
        handle.unsubscribe(),
        PARCEL_WATCHER_SUBSCRIBE_TIMEOUT_MS,
        `${rel}: unsubscribe()`,
      );
      console.log(
        `[verify] OK  ${rel} (require + subscribe + unsubscribe succeeded)`,
      );
    } catch (err) {
      throw new Error(
        `${rel}: subscribe()/unsubscribe() failed on a real temp dir — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

/** Validate one packed addon, logging success or returning its failure message. */
function validatePackedAddon(
  file,
  addonRelative,
  rootHash,
  electronVersion,
  expectedAbi,
) {
  const rel = path.relative(RELEASE_DIR, file);
  const hash = nativeHash(file);
  const abi = readNativeAbi(file);
  const packageRoot = path.resolve(
    file,
    ...addonRelative.split(path.sep).map(() => '..'),
  );

  if (hash !== rootHash) {
    return (
      `${rel}: packed ABI ${abi ?? 'unknown'} / sha256 ${hash.slice(0, 12)} ` +
      `does NOT match the rebuilt runtime binary (${rootHash.slice(0, 12)}).`
    );
  }

  let probe;
  try {
    probe = probeAddonWithElectron(
      packageRoot,
      file,
      electronVersion,
      expectedAbi,
    );
  } catch (err) {
    return (
      `${rel}: hash matches the rebuilt binary, but Electron load/query failed: ` +
      `${err instanceof Error ? err.message : String(err)}`
    );
  }
  console.log(
    `[verify] OK  ${rel} (marker ABI ${abi ?? 'N-API'}, runtime ABI ` +
      `${probe.modules}, N-API ${probe.napi}, matches rebuilt binary, ` +
      `SQLite ${probe.sqlite})`,
  );
  return null;
}

/** Verify packed native addons and report packaging failures. */
async function main() {
  const electronVersion = getElectronVersion();
  const expectedAbi = await getElectronAbi(electronVersion);

  const rootAddon = resolveBetterSqliteRuntimeAddon();
  if (!fs.existsSync(rootAddon)) {
    throw new Error(
      `Reference binary missing: ${rootAddon}. Run rebuild-native before packaging.`,
    );
  }
  const rootHash = nativeHash(rootAddon);
  const rootAbi = readNativeAbi(rootAddon);
  const rootPackage = path.join(ROOT, 'node_modules', 'better-sqlite3');
  const rootProbe = probeAddonWithElectron(
    rootPackage,
    rootAddon,
    electronVersion,
    expectedAbi,
  );
  console.log(
    `[verify] Electron ${electronVersion} (ABI ${expectedAbi ?? '?'}); ` +
      `root better-sqlite3 ${path.relative(rootPackage, rootAddon)} ` +
      `(marker ABI ${rootAbi ?? 'N-API'}, runtime ABI ${rootProbe.modules}, ` +
      `N-API ${rootProbe.napi}) sha256 ${rootHash.slice(0, 12)}`,
  );

  if (!fs.existsSync(RELEASE_DIR)) {
    throw new Error(`No packaged output found at ${RELEASE_DIR}`);
  }

  const addonRelative = path.relative(rootPackage, rootAddon);
  const addonSuffix = path.join('better-sqlite3', addonRelative);
  const packed = [];
  findPackedFiles(RELEASE_DIR, addonSuffix, packed);
  if (packed.length === 0) {
    throw new Error(
      `No packed better-sqlite3 runtime binary (${addonRelative}) found under ${RELEASE_DIR}. ` +
        `The binary may be trapped inside app.asar (asarUnpack not applied) — ` +
        `it would crash on first DB access.`,
    );
  }

  verifyWindowsJobBinary();

  const failures = [];
  for (const file of packed) {
    const failure = validatePackedAddon(
      file,
      addonRelative,
      rootHash,
      electronVersion,
      expectedAbi,
    );
    if (failure) failures.push(failure);
  }

  if (failures.length > 0) {
    console.error(
      `\n❌ Packed better-sqlite3 has the WRONG ABI — shipping this crashes ` +
        `all DB features (Memory/Skills/Cron/Gateway/Corpus) on first run:`,
    );
    for (const f of failures) console.error(`   - ${f}`);
    console.error(
      `\n   Fix: ensure \`node apps/ptah-electron/scripts/rebuild-native.js\` ` +
        `runs (forced source build + promotion to the loader path) immediately ` +
        `before electron-builder.\n`,
    );
    process.exit(1);
  }

  console.log(
    `\n✅ All ${packed.length} packed better-sqlite3 binar${packed.length === 1 ? 'y' : 'ies'} match the source rebuild and execute under Electron ABI ${expectedAbi}.`,
  );

  await verifyPackedParcelWatcher();
  console.log(
    `\n✅ @parcel/watcher requires and subscribes from the packed tree.`,
  );
}

function handleFailure(err) {
  console.error(
    `[error] verify-packed-native failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}

if (require.main === module) main().catch(handleFailure);

module.exports = {
  verifyWindowsJobBinary,
  getPrebuildTarget,
  resolveBetterSqliteRuntimeAddon,
  findPackedFiles,
  probeAddonWithElectron,
  main,
};
