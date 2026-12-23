// Shared by the synchronous Jest preset and the verification wrapper.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DAY = 86_400_000;
const OWNER = '.ptah-jest-cache';
const TRANSFORM = /^jest-transform-cache-[a-f0-9]{32}-[a-f0-9]{32}$/;
const INDEX =
  /^(?:haste-map-[a-f0-9]{32}|perf-cache)-[a-f0-9]{32}-[a-f0-9]{32}$/;
const CODE = /^\w*_([a-f0-9]{32})(?:\.map)?$/;

function cacheDirectory(env = process.env, platform = process.platform, home) {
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

// Never adopt an existing nonempty directory, even when an override points
// at another Jest installation. Jest can still use it without maintenance.
function prepareCache(root = cacheDirectory()) {
  try {
    if (!root) return undefined;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.accessSync(
      root,
      fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK,
    );
    const owner = path.join(root, OWNER);
    if (!fs.existsSync(owner) && fs.readdirSync(root).length === 0)
      fs.mkdirSync(owner, { recursive: true });
    return root;
  } catch {
    return undefined;
  }
}

function directory(dir) {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
}

function* candidates(root) {
  for (const name of fs.readdirSync(root)) {
    const entry = path.join(root, name);
    if (INDEX.test(name)) yield entry;
    if (!TRANSFORM.test(name) || !directory(entry)) continue;
    for (const shard of fs.readdirSync(entry)) {
      const dir = path.join(entry, shard);
      if (!/^[a-f0-9]{2}$/.test(shard) || !directory(dir)) continue;
      for (const file of fs.readdirSync(dir)) {
        if (CODE.exec(file)?.[1].startsWith(shard)) yield path.join(dir, file);
      }
    }
  }
}

function pruneCache(root, idle, now = Date.now()) {
  if (!root) return;
  try {
    const owner = path.join(root, OWNER);
    // Reject symlinks in the root path as well as in the cache itself.
    if (fs.realpathSync.native(root) !== root || !directory(owner) || !idle())
      return;
    const stamp = path.join(owner, 'last-prune');
    const lock = path.join(owner, 'running');
    // A terminated background worker may have left an empty lock behind.
    const running = fs.lstatSync(lock, { throwIfNoEntry: false });
    if (running?.isDirectory() && now - running.mtimeMs >= DAY)
      fs.rmdirSync(lock);
    fs.mkdirSync(lock);
    try {
      const last = fs.lstatSync(stamp, { throwIfNoEntry: false });
      if (last && (!last.isFile() || now - last.mtimeMs < DAY)) return;
      if (last) fs.lutimesSync(stamp, new Date(now), new Date(now));
      else fs.writeFileSync(stamp, '', { flag: 'wx' });

      // Leave directories in place for writers. Jest on POSIX can throw
      // between existsSync and readFileSync, so yield to incoming checks.
      let scanned = 0;
      for (const file of candidates(root)) {
        if (scanned++ % 256 === 0 && !idle()) return;
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        // relatime may lag and noatime leaves only the write time as a hint.
        if (
          !stat?.isFile() ||
          Math.max(stat.atimeMs, stat.mtimeMs) >= now - 3 * DAY
        )
          continue;
        if (!idle()) return;
        try {
          fs.unlinkSync(file);
        } catch {
          // A concurrent writer may already have replaced or locked it.
        }
      }
    } finally {
      fs.rmdirSync(lock);
    }
  } catch {
    // Missing, busy or inaccessible caches never affect verification.
  }
}

function schedulePrune() {
  try {
    const child = spawn(process.execPath, [__filename], {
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

if (require.main === module) {
  import('./verify-lock.mjs')
    .then(({ readHolders }) =>
      pruneCache(cacheDirectory(), () => readHolders()?.length === 0),
    )
    .catch(() => undefined);
}

module.exports = { cacheDirectory, prepareCache, pruneCache, schedulePrune };
