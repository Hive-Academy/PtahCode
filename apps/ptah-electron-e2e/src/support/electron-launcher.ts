import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

export interface LaunchOptions {
  /** Extra environment variables to merge into the Electron process env. */
  env?: Record<string, string>;
  /** Extra args appended after the entry point. */
  args?: string[];
  /** Override launch timeout in ms (default 30_000). */
  timeout?: number;
  /**
   * Profile directory to launch against. Defaults to a fresh `mkdtemp` dir that
   * is removed when the app exits. The docs-screenshot harness passes a
   * pre-seeded copy of the real profile so surfaces paint real data.
   */
  userDataDir?: string;
  /**
   * Wait until the preparing shell has navigated to the Angular renderer.
   * Defaults to true. Lifecycle specs that deliberately close during boot may
   * opt out and wait only for Electron's first (preparing) window.
   */
  waitForRenderer?: boolean;
  /** Playwright video recording for manual documentation capture. */
  recordVideo?: { dir: string; size: { width: number; height: number } };
}

const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;

/**
 * Wait for the reusable main window to leave the preparing shell and load the
 * real Angular renderer. Since TASK_2026_411 the preparing shell is Electron's
 * first window, so `electronApplication.firstWindow()` alone no longer means
 * the IPC/RPC surface has finished registering.
 */
export async function waitForPtahRenderer(
  app: ElectronApplication,
  timeoutMs = DEFAULT_LAUNCH_TIMEOUT_MS,
): Promise<Page> {
  const win = await app.firstWindow({ timeout: timeoutMs });
  await win.waitForURL(
    (url) =>
      url.protocol === 'file:' && url.pathname.endsWith('/renderer/index.html'),
    { timeout: timeoutMs },
  );
  return win;
}

/*
 * The database: `PTAH_DB_PATH` is honoured ahead of any profile by
 * `persistence-sqlite/src/lib/db-path.ts`, so every launch points it at a temp
 * file (TASK_2026_291). The folder stays after exit because specs read the rows
 * the app wrote (`skill-telemetry-db.ts`).
 */

/** Variables Node and the app consult to find the home directory. */
const HOME_KEYS = ['HOME', 'USERPROFILE'] as const;
/** XDG roots a Linux app may write under; moved with the home. */
const XDG_DIRS: Record<string, string[]> = {
  XDG_CONFIG_HOME: ['.config'],
  XDG_DATA_HOME: ['.local', 'share'],
  XDG_CACHE_HOME: ['.cache'],
  XDG_STATE_HOME: ['.local', 'state'],
};
/** Settings locations that an inherited shell value could point at a real profile. */
const DROPPED_INHERITED = [
  'PTAH_DB_PATH',
  'PTAH_SESSIONS_DB_PATH',
  'PTAH_SETTINGS_DIR',
  'PTAH_CONFIG_PATH',
] as const;
/**
 * Variables that name where a provider CLI keeps its login. An isolated launch
 * does not inherit them from the shell; a spec that needs a login passes them
 * explicitly through `realLoginEnv()`.
 */
const LOGIN_ROOT_KEYS = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GROK_HOME',
  'KIMI_CODE_HOME',
] as const;
/**
 * Marker that `realLoginEnv()` sets. It asks `resolveLaunchEnv` to link the
 * login folders of the providers that no variable names into the temporary home
 * of that launch. The app never sees it.
 */
export const LINK_LOGIN_HOMES_KEY = 'PTAH_E2E_LINK_LOGIN_HOMES';
/**
 * Login folders of the CLIs that find their login through the home directory
 * only (Antigravity, Copilot, Cursor), relative to the home.
 */
const LOGIN_HOME_DIRS: ReadonlyArray<readonly string[]> = [
  ['.gemini'],
  ['.copilot'],
  ['.cursor'],
  ['.config', 'cursor'],
];
/** Where the OpenCode login lives in the temporary home (`XDG_DATA_HOME` is `.local/share` there). */
const OPENCODE_DATA_DIR: readonly string[] = ['.local', 'share', 'opencode'];
const GIT_IDENTITY: ReadonlyArray<readonly [string, string, string]> = [
  ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME', 'user.name'],
  ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL', 'user.email'],
];

/**
 * The git identity of the real user, read once, so a launch that lost the real
 * home still commits with a name. Only reads git config; writes nothing.
 */
function realGitIdentity(key: string): string | undefined {
  try {
    const value = execFileSync('git', ['config', '--get', key], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    }).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Files that Ptah's own MCP install writes into these folders (relative to the
 * home). They are never linked: a run with a linked login must not edit the
 * developer's MCP configuration. Trace: harness-sync writes them only through
 * `McpInstallService.install` and `uninstall`, which the login specs do not
 * call; the one write at boot is the sweep of retired Ptah entries in
 * `.gemini/config/mcp_config.json` (`sweepRetiredPtahMcpEntries`). Keeping the
 * files out of the link keeps both away from the real ones.
 */
const MCP_CONFIG_FILES: ReadonlySet<string> = new Set([
  path.join('.gemini', 'config', 'mcp_config.json'),
  path.join('.copilot', 'mcp-config.json'),
  path.join('.cursor', 'mcp.json'),
]);

/**
 * Link one entry. A file link needs privileges on some Windows setups; when it
 * is refused the file is copied instead, which keeps a login readable.
 */
function linkEntry(from: string, to: string, isDir: boolean): void {
  if (isDir) {
    fs.symlinkSync(from, to, 'junction');
    return;
  }
  try {
    fs.symlinkSync(from, to, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    fs.copyFileSync(from, to);
  }
}

/**
 * Link the entries of one real login folder into the temporary home, one by
 * one. A folder that holds a file of {@link MCP_CONFIG_FILES} becomes a real
 * folder in the temporary home, so that file stays out of reach of the app.
 * An entry that cannot be linked (a dangling link, a refused permission) is
 * skipped with a warning, so it never leaves the entries after it unlinked.
 */
function linkEntries(source: string, target: string, rel: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    const entryRel = path.join(rel, name);
    if (MCP_CONFIG_FILES.has(entryRel)) continue;
    const from = path.join(source, name);
    const to = path.join(target, name);
    try {
      let isDir = false;
      try {
        isDir = fs.statSync(from).isDirectory();
      } catch (error) {
        // A dangling link has no target to stat; it is linked as a file.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        fs.lstatSync(from);
      }
      const holdsConfig = [...MCP_CONFIG_FILES].some((file) =>
        file.startsWith(entryRel + path.sep),
      );
      if (isDir && holdsConfig) linkEntries(from, to, entryRel);
      else linkEntry(from, to, isDir);
    } catch (error) {
      console.warn(
        `[e2e] login entry ${entryRel} was not linked: ${
          (error as Error).message
        }`,
      );
    }
  }
}

/**
 * Link the real login folders that exist into the temporary home, so a CLI
 * that reads its login from the home directory still finds it. Only these
 * folders are linked, never the home itself, and only when a spec asked for it.
 * The CLI may write its own state through the link, which a login run accepts;
 * Ptah's MCP configuration files are left out, see {@link MCP_CONFIG_FILES}.
 */
function linkLoginHomes(
  realHome: string,
  realDataHome: string,
  ownedHome: string,
): void {
  const pairs: ReadonlyArray<readonly [string, readonly string[]]> = [
    ...LOGIN_HOME_DIRS.map(
      (parts) => [path.join(realHome, ...parts), parts] as const,
    ),
    // OpenCode keeps its login in `<data root>/opencode`. Only that folder is
    // linked; the rest of the real data root stays out of reach.
    [path.join(realDataHome, 'opencode'), OPENCODE_DATA_DIR],
  ];
  for (const [source, parts] of pairs) {
    try {
      if (!fs.statSync(source).isDirectory()) continue;
      const target = path.join(ownedHome, ...parts);
      linkEntries(source, target, path.join(...parts));
    } catch (error) {
      // A login folder that is absent or cannot be linked is left out; the CLI
      // then reports that it is not logged in, like on a machine without it.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[e2e] login folder ${path.join(...parts)} was not linked: ${
            (error as Error).message
          }`,
        );
      }
    }
  }
}

/**
 * Remove every link below `dir` (without following one). Returns false when a
 * link could not be removed.
 */
function unlinkLinksIn(dir: string): boolean {
  let ok = true;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return true; // Not linked, or already gone.
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    // `lstat` as well as the Dirent: a Windows junction may be reported as a
    // directory, and must be removed, never walked into.
    let isLink = entry.isSymbolicLink();
    try {
      isLink = isLink || fs.lstatSync(full).isSymbolicLink();
    } catch {
      continue; // Gone meanwhile.
    }
    if (isLink) {
      try {
        fs.unlinkSync(full);
      } catch {
        ok = false;
      }
    } else if (entry.isDirectory()) {
      ok = unlinkLinksIn(full) && ok;
    }
  }
  return ok;
}

/**
 * Remove the links of {@link linkLoginHomes} first, so no removal can follow
 * one. Returns false when a link is left behind.
 */
function unlinkLoginHomes(ownedHome: string): boolean {
  let ok = true;
  for (const parts of [...LOGIN_HOME_DIRS, OPENCODE_DATA_DIR]) {
    const target = path.join(ownedHome, ...parts);
    try {
      if (fs.lstatSync(target).isSymbolicLink()) {
        fs.unlinkSync(target);
        continue;
      }
    } catch {
      continue; // Not linked.
    }
    ok = unlinkLinksIn(target) && ok;
  }
  return ok;
}

/**
 * Remove a temporary folder after the app exits. A helper process of the app
 * can still be writing into it for a moment (a cache download, a worker), so
 * the removal retries instead of giving up on the first non-empty folder.
 * When a link into a real login folder cannot be removed, the folder is left
 * in place rather than removed through the link.
 */
function removeTree(dir: string): void {
  if (!unlinkLoginHomes(dir)) {
    console.warn(
      `[e2e] a login link under ${dir} could not be removed; the folder is left in place`,
    );
    return;
  }
  const remove = () =>
    fs.rm(
      dir,
      { recursive: true, force: true, maxRetries: 20, retryDelay: 250 },
      () => undefined,
    );
  remove();
  // A helper process that outlives the main process can recreate a cache
  // folder just after the first removal, so sweep once more.
  setTimeout(remove, 3_000).unref();
}

/**
 * True for an absolute path of this platform. On Windows only a drive or a UNC
 * path counts: `/c/Users/x` is "absolute" to Node's path module, but names no
 * folder there.
 */
function isNativeAbsolute(candidate: string): boolean {
  return process.platform === 'win32'
    ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(candidate)
    : path.isAbsolute(candidate);
}

/**
 * The real home of the person who runs the suite. A shell value that is not a
 * real absolute path (Git Bash writes `/c/Users/x`) falls back to the operating
 * system's. Used by `resolveLaunchEnv` and `realLoginEnv` alike.
 */
function realHomeOf(base: NodeJS.ProcessEnv): string {
  const named = base['HOME'] || base['USERPROFILE'];
  return named && isNativeAbsolute(named) ? named : os.homedir();
}

/** The real `XDG_DATA_HOME`, or its default under the real home. */
function realDataHomeOf(base: NodeJS.ProcessEnv, realHome: string): string {
  const named = base['XDG_DATA_HOME'];
  return named && isNativeAbsolute(named)
    ? named
    : path.join(realHome, '.local', 'share');
}

export interface LaunchEnv {
  env: Record<string, string | undefined>;
  /** Temporary home created for this launch; the caller removes it. */
  ownedHome?: string;
}

/**
 * Build the environment of one launch.
 *
 * `--user-data-dir` moves Electron's userData, not `os.homedir()`. The app
 * keeps its settings and a database under `<home>/.ptah`, so a launch that
 * inherits the real home rewrites the developer's own files. Every launch
 * therefore gets its own temporary home (HOME, USERPROFILE and the XDG roots)
 * unless the caller passes a home through `opts.env`. What a spec needs from
 * the real home, such as a login, goes in by explicit `opts.env` entries.
 * Pure but for the temp folders it creates, so a spec can test it.
 */
export function resolveLaunchEnv(
  opts: Pick<LaunchOptions, 'env'> = {},
  base: NodeJS.ProcessEnv = process.env,
): LaunchEnv {
  const callerEnv = opts.env ?? {};
  const env: Record<string, string | undefined> = { ...base };
  for (const key of DROPPED_INHERITED) delete env[key];
  let ownedHome: string | undefined;
  if (!HOME_KEYS.some((key) => key in callerEnv)) {
    ownedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-e2e-home-'));
    for (const key of HOME_KEYS) env[key] = ownedHome;
    for (const [key, parts] of Object.entries(XDG_DIRS))
      env[key] = path.join(ownedHome, ...parts);
    // A login folder of the shell must not reach an isolated launch either.
    for (const key of LOGIN_ROOT_KEYS) delete env[key];
    if (callerEnv[LINK_LOGIN_HOMES_KEY] === '1') {
      const realHome = realHomeOf(base);
      linkLoginHomes(realHome, realDataHomeOf(base, realHome), ownedHome);
    }
    // Windows keeps per-user app data under these two variables.
    env['APPDATA'] = path.join(ownedHome, 'AppData', 'Roaming');
    env['LOCALAPPDATA'] = path.join(ownedHome, 'AppData', 'Local');
    // X11 finds its cookie under the real home when XAUTHORITY is not exported.
    const cookie = base['HOME'] ? path.join(base['HOME'], '.Xauthority') : '';
    if (!env['XAUTHORITY'] && cookie && fs.existsSync(cookie))
      env['XAUTHORITY'] = cookie;
    // An inherited identity stays; otherwise carry the real user's name and email.
    for (const [author, committer, key] of GIT_IDENTITY) {
      if (env[author] || env[committer]) continue;
      const value = realGitIdentity(key);
      if (value) {
        env[author] = value;
        env[committer] = value;
      }
    }
  }
  // A caller that passes only one of the two home variables gets the other
  // one set to the same folder, so neither points at the real profile.
  const passedHome = HOME_KEYS.map((key) => callerEnv[key]).find(Boolean);
  if (passedHome)
    for (const key of HOME_KEYS) if (!(key in callerEnv)) env[key] = passedHome;
  const ownedDbDir = callerEnv['PTAH_DB_PATH']
    ? undefined
    : fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-e2e-db-'));
  const launchEnv: Record<string, string | undefined> = {
    ...env,
    NODE_ENV: 'test',
    PTAH_E2E: '1',
    // A caller that wants a specific database passes it through `opts.env`.
    ...(ownedDbDir
      ? { PTAH_DB_PATH: path.join(ownedDbDir, 'ptah-e2e.sqlite') }
      : {}),
    ...callerEnv,
  };
  // The marker only steers this function; the app never sees it.
  delete launchEnv[LINK_LOGIN_HOMES_KEY];
  return { env: launchEnv, ownedHome };
}

/**
 * Where the provider CLIs keep their logins, by explicit variable. A spec that
 * needs a real login (a live or evidence run) merges this into `opts.env`; the
 * app then reads that folder while its own settings stay in the temporary
 * home. It names the folders only and reads nothing from them.
 *
 * Claude, Codex, Grok and Kimi have their own variables. OpenCode keeps its
 * login under `$XDG_DATA_HOME/opencode`; the real data root is not passed on,
 * because everything under it would then be written there. Antigravity
 * (`~/.gemini`), Copilot (`~/.copilot`) and Cursor (`~/.cursor`) find their
 * login through the home directory and no variable of theirs names it. For
 * OpenCode and for them the result carries {@link LINK_LOGIN_HOMES_KEY}:
 * `resolveLaunchEnv` then links the entries of those real folders and of
 * `<data root>/opencode` (only the folders that exist, never the home or the
 * data root, and never Ptah's MCP configuration files) into the temporary home
 * of the launch and removes the links first when it cleans up.
 */
export function realLoginEnv(
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const home = realHomeOf(base);
  return {
    CLAUDE_CONFIG_DIR: base['CLAUDE_CONFIG_DIR'] || path.join(home, '.claude'),
    CODEX_HOME: base['CODEX_HOME'] || path.join(home, '.codex'),
    GROK_HOME: base['GROK_HOME'] || path.join(home, '.grok'),
    KIMI_CODE_HOME: base['KIMI_CODE_HOME'] || path.join(home, '.kimi-code'),
    [LINK_LOGIN_HOMES_KEY]: '1',
  };
}

/**
 * Resolves the absolute path to the Electron main entry. The Nx build-dev
 * target writes `main.mjs` directly to `dist/apps/ptah-electron`.
 */
export function resolveElectronEntry(): string {
  const distDir = process.env['PTAH_E2E_DIST_DIR'];
  if (distDir) return path.resolve(distDir, 'main.mjs');
  return path.resolve(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    'dist',
    'apps',
    'ptah-electron',
    'main.mjs',
  );
}

/**
 * Launch the built Ptah Electron app and return the ElectronApplication
 * handle. The caller is responsible for closing it (the `electronApp`
 * fixture does this automatically).
 */
export async function launchPtah(
  opts: LaunchOptions = {},
): Promise<ElectronApplication> {
  const entry = resolveElectronEntry();

  if (!fs.existsSync(entry)) {
    throw new Error(
      `[ptah-electron-e2e] Electron entry not found at:\n  ${entry}\n\n` +
        `Run \`npx nx build-dev ptah-electron\` first (the 'e2e' Nx target\n` +
        `chains this via dependsOn).`,
    );
  }

  const { env, ownedHome } = resolveLaunchEnv(opts);
  // Publish the effective database back to the Playwright process so a spec
  // can read the rows the app just wrote (`skill-telemetry-db.ts`) without
  // re-deriving a path the launcher chose.
  process.env['PTAH_E2E_DB_PATH'] = env['PTAH_DB_PATH'];
  delete env['ELECTRON_RUN_AS_NODE'];
  const ciArgs = process.env['CI']
    ? ['--no-sandbox', '--disable-dev-shm-usage']
    : [];

  const userDataDir =
    opts.userDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-e2e-udd-'));
  const ownsUserDataDir = opts.userDataDir === undefined;

  let app: ElectronApplication;
  try {
    app = await _electron.launch({
      args: [
        entry,
        `--user-data-dir=${userDataDir}`,
        ...ciArgs,
        ...(opts.args ?? []),
      ],
      env: env as Record<string, string>,
      timeout: opts.timeout ?? DEFAULT_LAUNCH_TIMEOUT_MS,
      ...(opts.recordVideo ? { recordVideo: opts.recordVideo } : {}),
    });
  } catch (error: unknown) {
    // No process exists to remove the temporary home on exit.
    // Removing the folder must not hide the launch error.
    if (ownedHome) removeTree(ownedHome);
    throw error;
  }
  app.process().on('exit', () => {
    if (ownsUserDataDir) removeTree(userDataDir);
    // The temporary home goes with the temporary userData folder.
    if (ownedHome) removeTree(ownedHome);
  });
  app.process().stdout?.on('data', (chunk: Buffer) => {
    process.stderr.write(`[ptah-electron stdout] ${chunk.toString('utf8')}`);
  });
  app.process().stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(`[ptah-electron stderr] ${chunk.toString('utf8')}`);
  });

  if (opts.waitForRenderer !== false) {
    try {
      await waitForPtahRenderer(app, opts.timeout ?? DEFAULT_LAUNCH_TIMEOUT_MS);
    } catch (error: unknown) {
      await app.close().catch(() => undefined);
      throw error;
    }
  }

  return app;
}
