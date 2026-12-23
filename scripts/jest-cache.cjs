// Shared by the synchronous Jest preset and the verification wrapper.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WEEK = 7 * 86_400_000;
const OWNER = '.ptah-jest-cache';

function cacheRoot(env, platform, home) {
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

function cacheDirectory(
  env = process.env,
  platform = process.platform,
  home,
  now = Date.now(),
) {
  const root = cacheRoot(env, platform, home);
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return root && paths.join(root, `week-${Math.floor(now / WEEK)}`);
}

// Jest can use an unmarked root, but only empty roots are adopted for cleanup.
function prepareCache(dir = cacheDirectory()) {
  if (!dir) return undefined;
  try {
    const root = path.dirname(dir);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const access = fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK;
    fs.accessSync(root, access);
    const owner = path.join(root, OWNER);
    if (!fs.existsSync(owner) && fs.readdirSync(root).length === 0)
      fs.mkdirSync(owner, { recursive: true });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) return undefined;
    fs.accessSync(dir, access);
    return dir;
  } catch {
    return undefined;
  }
}

function pruneCache(root, now = Date.now()) {
  if (!root) return;
  try {
    if (
      fs.lstatSync(root).isSymbolicLink() ||
      !fs.lstatSync(path.join(root, OWNER)).isDirectory()
    )
      return;
    const oldestKept = Math.floor(now / WEEK) - 1;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const week = /^week-(\d+)$/.exec(entry.name);
      if (entry.isDirectory() && week && Number(week[1]) < oldestKept) {
        try {
          fs.rmSync(path.join(root, entry.name), {
            recursive: true,
            force: true,
          });
        } catch {
          continue;
        }
      }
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

if (require.main === module)
  pruneCache(cacheRoot(process.env, process.platform));

module.exports = { cacheDirectory, prepareCache, pruneCache, schedulePrune };
