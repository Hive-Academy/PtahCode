// Shared by the synchronous Jest preset and the verification wrapper.
//
// The cache root holds numbered generations (`gen-<n>`). New runs use the
// newest one. A generation above 5 GB or older than seven days gets a successor.
// Cleanup (pruneCache) runs only in a root that carries the owner marker:
//
// - The newest generation is always kept.
// - Any other generation is removed when no live process pins it and its direct
//   successor is at least 15 minutes old.
// - Only real `gen-<n>` directories directly inside the root are removed.
//   Symlinks and other entries are never touched or followed.
// - When it cannot decide (pid check error, unreadable or malformed pin, stat
//   error), it keeps the generation. A reused pid looks live, so it keeps it.
//
// Limit: a pin is a pid, so it protects only within one PID namespace. If a
// sandbox or container shares this cache, its live pid can look dead here and
// a generation in use can be removed. Jest rethrows cache write errors (except
// Windows EPERM), so a suite in that run can then fail. Give such a run its own
// PTAH_JEST_CACHE_DIR.
//
// Each measured generation records its size in `.ptah-size` for the low-disk
// warning in scripts/verify-disk.mjs.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SIZE_LIMIT = 5_000_000_000;
const SAFE_DELAY = 15 * 60_000;
const SCAN_INTERVAL = 15 * 60_000;
const WEEK = 7 * 86_400_000;
const OWNER = '.ptah-jest-cache';
const CREATED = '.ptah-created';
const SIZE = '.ptah-size';
const PIN_PREFIX = '.ptah-active-';
const PICK_TRIES = 3;

function cacheRoot(env = process.env, platform = process.platform, home) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  try {
    if (env.PTAH_JEST_CACHE_DIR) return paths.resolve(env.PTAH_JEST_CACHE_DIR);
    let base = platform === 'win32' ? env.LOCALAPPDATA : env.XDG_CACHE_HOME;
    if (platform === 'darwin' || !base || !paths.isAbsolute(base)) {
      home ??= os.homedir();
      if (!paths.isAbsolute(home)) return undefined;
      base = paths.join(home, '.cache');
      if (platform === 'darwin') base = paths.join(home, 'Library', 'Caches');
      if (platform === 'win32') base = paths.join(home, 'AppData', 'Local');
    }
    const root = paths.join(base, 'ptah-jest');
    const relative = paths.relative(paths.dirname(__dirname), root);
    if (paths.isAbsolute(relative) || relative.startsWith('..' + paths.sep))
      return root;
  } catch {
    // A container user may have no home directory.
  }
  return undefined;
}

function generations(entries) {
  return entries
    .filter((entry) => entry.isDirectory() && /^gen-\d+$/.test(entry.name))
    .map((entry) => ({ name: entry.name, number: BigInt(entry.name.slice(4)) }))
    .sort((a, b) => (a.number > b.number ? -1 : a.number < b.number ? 1 : 0));
}

const pins = new Set();
const coordinatorDirs = new Map();
let warned = false;

function pinGeneration(dir) {
  const pin = path.join(dir, `${PIN_PREFIX}${process.pid}`);
  if (pins.has(pin)) return;
  try {
    fs.mkdirSync(pin);
  } catch (error) {
    if (error.code !== 'EEXIST' || !fs.lstatSync(pin).isDirectory())
      throw error;
  }
  if (!pins.size)
    process.once('exit', () => {
      for (const active of pins) {
        try {
          fs.rmdirSync(active);
        } catch {
          continue;
        }
      }
    });
  pins.add(pin);
}

// True also when the answer is unknown: the caller then keeps the generation.
function hasLiveRun(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(PIN_PREFIX)) continue;
    const pid = name.slice(PIN_PREFIX.length);
    if (
      !/^[1-9]\d*$/.test(pid) ||
      !fs.lstatSync(path.join(dir, name)).isDirectory()
    )
      return true;
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch (error) {
      if (error.code !== 'ESRCH') return true;
    }
  }
  return false;
}

function creationTime(dir) {
  if (!fs.lstatSync(dir).isDirectory()) return Infinity;
  const stamp = path.join(dir, CREATED);
  let stat = fs.lstatSync(stamp, { throwIfNoEntry: false });
  if (!stat) {
    try {
      fs.writeFileSync(stamp, '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    stat = fs.lstatSync(stamp);
  }
  return stat.isFile() && Number.isFinite(stat.mtimeMs) && stat.mtimeMs > 0
    ? stat.mtimeMs
    : Infinity;
}

// Jest can use an unmarked root, but only empty roots are adopted for cleanup.
function prepareCache(root = cacheRoot(), { jestRun = false } = {}) {
  try {
    if (!root) throw new Error('no usable cache root or home directory');
    if (jestRun && coordinatorDirs.has(root)) return coordinatorDirs.get(root);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(root).isDirectory())
      throw new Error(`cache root is not a real directory: ${root}`);
    let entries = fs.readdirSync(root, { withFileTypes: true });
    const owner = path.join(root, OWNER);
    if (!entries.length) fs.mkdirSync(owner, { recursive: true, mode: 0o700 });
    const pin =
      jestRun && fs.lstatSync(owner, { throwIfNoEntry: false })?.isDirectory();
    let vanished = 0;
    for (;;) {
      const name = generations(entries)[0]?.name ?? 'gen-1';
      const dir = path.join(root, name);
      try {
        if (fs.mkdirSync(dir, { recursive: true, mode: 0o700 }))
          creationTime(dir);
        if (!fs.lstatSync(dir).isDirectory())
          throw new Error(`generation is not a real directory: ${dir}`);
        fs.accessSync(
          dir,
          fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
        );
        if (pin) pinGeneration(dir);
      } catch (error) {
        // Cleanup removed this generation while it was picked: pick again.
        if (error.code !== 'ENOENT' || ++vanished >= PICK_TRIES) throw error;
        entries = fs.readdirSync(root, { withFileTypes: true });
        continue;
      }
      if (pin) {
        entries = fs.readdirSync(root, { withFileTypes: true });
        if (generations(entries)[0]?.name !== name) continue;
      }
      if (jestRun) coordinatorDirs.set(root, dir);
      return dir;
    }
  } catch (error) {
    if (jestRun && !warned && !process.env.CI && !process.env.JEST_WORKER_ID) {
      warned = true;
      console.error(
        `Jest is using its default cache because ${error.message}. Set PTAH_JEST_CACHE_DIR to a writable dedicated directory.`,
      );
    }
    return undefined;
  }
}

// Allocated bytes of a generation, without following symlinks.
function measure(dir) {
  const pending = [dir];
  const stamp = path.join(dir, SIZE);
  let bytes = 0;
  while (pending.length) {
    const entry = pending.pop();
    if (entry === stamp) continue;
    try {
      const stat = fs.lstatSync(entry);
      if (stat.isFile())
        bytes +=
          Number.isFinite(stat.blocks) && stat.blocks >= 0
            ? stat.blocks * 512
            : stat.size;
      if (stat.isDirectory()) {
        for (const child of fs.readdirSync(entry))
          pending.push(path.join(entry, child));
      }
    } catch {
      continue;
    }
  }
  return bytes;
}

function recordSize(dir, bytes) {
  const stamp = path.join(dir, SIZE);
  try {
    // Unlink, then create exclusively: a symlink at this path is never followed.
    fs.rmSync(stamp, { force: true });
    fs.writeFileSync(stamp, String(bytes), { flag: 'wx', mode: 0o600 });
  } catch {
    // The size is only a hint for the low-disk warning.
  }
}

// Sums the recorded sizes. It reads one small file per generation and never
// walks a generation. `bytes` is undefined when no generation has a size.
function recordedSize(root) {
  let bytes;
  let unmeasured = 0;
  if (!root || !owned(root)) return { bytes, unmeasured };
  for (const { name } of generations(
    fs.readdirSync(root, { withFileTypes: true }),
  )) {
    try {
      const stamp = path.join(root, name, SIZE);
      if (!fs.lstatSync(stamp).isFile()) throw new Error('not a file');
      const text = fs.readFileSync(stamp, 'utf8');
      if (!/^\d+$/.test(text)) throw new Error('not a size');
      bytes = (bytes ?? 0) + Number(text);
    } catch {
      unmeasured++;
    }
  }
  return { bytes, unmeasured };
}

function owned(root) {
  return (
    fs.lstatSync(root).isDirectory() &&
    fs.lstatSync(path.join(root, OWNER)).isDirectory()
  );
}

function pruneCache(root, now = Date.now(), limit = SIZE_LIMIT) {
  try {
    if (!owned(root)) return;
    const ordered = generations(fs.readdirSync(root, { withFileTypes: true }));
    if (!ordered.length) return;
    const realRoot = fs.realpathSync.native(root);
    // A run can pick a generation in the moment it is removed here. Removal
    // needs an older-than-15-minutes successor, and prepareCache lists the root
    // again after it pins, so that run sees the successor and moves to it. If
    // the folder vanishes before the pin, prepareCache picks again. A pin added
    // during rmSync can make rmSync fail; a later scan retries. This race ends
    // before Jest writes, so it cannot change a test result. That does not hold
    // for a generation removed while in use (a pin from another PID namespace,
    // see the header): a cache write can then fail a suite.
    for (let i = ordered.length - 1; i >= 1; i--) {
      const entry = ordered[i];
      const successor = ordered[i - 1];
      if (
        entry.number >= ordered[0].number ||
        entry.number === successor.number
      )
        continue;
      try {
        if (now - creationTime(path.join(root, successor.name)) < SAFE_DELAY)
          continue;
        const dir = path.join(realRoot, entry.name);
        if (
          fs.lstatSync(dir).isDirectory() &&
          fs.realpathSync.native(dir) === dir &&
          !hasLiveRun(dir)
        )
          fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        continue;
      }
    }
    const current = ordered[0];
    const dir = path.join(root, current.name);
    if (!fs.lstatSync(dir).isDirectory()) return;
    const bytes = measure(dir);
    recordSize(dir, bytes);
    if (now - creationTime(dir) > WEEK || bytes > limit) {
      const next = path.join(root, `gen-${current.number + 1n}`);
      fs.mkdirSync(next, { mode: 0o700 });
      creationTime(next);
    }
  } catch {
    // Missing, busy or inaccessible caches never affect verification.
  }
}

function scanNumbers(owner) {
  return fs
    .readdirSync(owner)
    .filter((name) => /^scan-\d+$/.test(name))
    .map((name) => Number(name.slice(5)));
}

function claimScan(root, uptime, wallTime) {
  if (!owned(root)) return false;
  const owner = path.join(root, OWNER);
  const numbers = scanNumbers(owner);
  const last = Math.max(0, ...numbers);
  if (last) {
    const stamp = path.join(owner, `scan-${last}`);
    const stat = fs.lstatSync(stamp);
    if (!stat.isFile()) return false;
    const value = fs.readFileSync(stamp, 'utf8');
    const elapsed = (uptime ?? os.uptime() * 1000) - Number(value);
    // A reboot or a crash between exclusive creation and write leaves only wall time.
    const age =
      value && elapsed >= 0 ? elapsed : (wallTime ?? Date.now()) - stat.mtimeMs;
    if (age >= -1000 && age < SCAN_INTERVAL) return false;
  }
  const next = last + 1;
  try {
    fs.writeFileSync(
      path.join(owner, `scan-${next}`),
      String(uptime ?? os.uptime() * 1000),
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
  } catch {
    return false;
  }
  if (scanNumbers(owner).some((number) => number > next)) return false;
  for (const number of numbers) {
    try {
      fs.unlinkSync(path.join(owner, `scan-${number}`));
    } catch {
      continue;
    }
  }
  return true;
}

let scheduled = false;
function schedulePrune(root = cacheRoot()) {
  if (scheduled || process.env.CI || process.env.JEST_WORKER_ID || !root)
    return;
  try {
    if (!claimScan(root)) return;
    scheduled = true;
    const child = childProcess.spawn(process.execPath, [__filename, root], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // Cleanup is optional, including when spawning is unavailable.
  }
}

if (require.main === module) pruneCache(process.argv[2]);

module.exports = {
  cacheRoot,
  prepareCache,
  pruneCache,
  schedulePrune,
  claimScan,
  recordedSize,
};
