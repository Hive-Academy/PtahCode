/**
 * The Antigravity CLI profile location (issue #1795).
 *
 * agy keeps its account material under `~/.gemini`: the Google account record
 * (`google_accounts.json`), the OAuth token (`oauth_creds.json`), the ACP
 * sign-in (`antigravity-acp/acp_token.json`) and its CLI settings. On Windows
 * `~` is `USERPROFILE`, which an isolation harness must override together with
 * `HOME`; a profile that leaves `USERPROFILE` at the developer's account still
 * resolves the real credentials.
 *
 * These helpers are the one place that decides which home that is, so the
 * quota child's environment, its credential check and the CLI-store owner key
 * cannot disagree about the profile they are talking about.
 */
import {
  existsSync,
  lstatSync,
  realpathSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/** Env variables that override where Antigravity or XDG stores profile state. */
export const ANTIGRAVITY_PROFILE_OVERRIDE_VARS: ReadonlySet<string> = new Set([
  'antigravity_home',
  'xdg_config_home',
  'xdg_data_home',
  'xdg_cache_home',
  'xdg_state_home',
]);

function isMissingFsError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    // degradation-audit: optional-capability - an uninspectable path counts as no link; every caller has already refused non-missing errors.
    return false;
  }
}

/**
 * Resolve symlinks on existing path prefixes while keeping any nonexistent
 * trailing segments. Walks segment-by-segment before `..` collapses so a
 * symlinked directory cannot hide a `..` escape, and rejects dangling symlinks.
 */
function resolveThroughLinks(
  target: string,
  platform: NodeJS.Platform,
): string | undefined {
  const api = pathApi(platform);
  if (!api.isAbsolute(target)) return undefined;
  const root = api.parse(target).root;
  let current: string;
  try {
    current = realpathSync.native(root);
  } catch {
    // degradation-audit: optional-capability - an unresolvable root leaves the path unresolved, so the caller refuses the candidate home.
    return undefined;
  }
  const splitPattern = platform === 'win32' ? /[\\/]+/ : /\/+/;
  const rest = target.slice(root.length);
  let missing = false;
  for (const segment of rest.split(splitPattern)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      current = api.dirname(current);
      if (missing) {
        try {
          current = realpathSync.native(current);
          missing = false;
        } catch (error: unknown) {
          // degradation-audit: optional-capability - a path that cannot be resolved leaves the candidate unresolved, so the caller refuses it.
          if (!isMissingFsError(error)) return undefined;
          if (isSymbolicLink(current)) return undefined;
        }
      }
      continue;
    }
    const next = api.join(current, segment);
    if (missing) {
      current = next;
      continue;
    }
    try {
      current = realpathSync.native(next);
    } catch (error: unknown) {
      // degradation-audit: optional-capability - a path that cannot be resolved leaves the candidate unresolved, so the caller refuses it.
      if (!isMissingFsError(error)) return undefined;
      if (isSymbolicLink(next)) return undefined;
      missing = true;
      current = next;
    }
  }
  return current;
}

function lexicallyInsideHome(
  api: typeof posix,
  home: string,
  candidate: string,
  platform: NodeJS.Platform,
): boolean {
  const fold = (value: string): string =>
    platform === 'win32' ? value.toLowerCase() : value;
  const relative = api.relative(
    api.resolve(fold(home)),
    api.resolve(fold(candidate)),
  );
  // `..config` is an ordinary descendant name; only the parent itself
  // (`..`), a parent-prefixed path (`..\x` / `../x`) or another absolute
  // path leaves the home.
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${api.sep}`) &&
      !api.isAbsolute(relative))
  );
}

/**
 * True when `candidate` is `home` or lies inside it (case-insensitive on
 * Windows). On the host platform, resolves symlinks including existing
 * ancestors of nonexistent targets so symlink escapes are rejected.
 */
export function isPathInsideHome(
  home: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const api = pathApi(platform);
  if (!api.isAbsolute(home) || !api.isAbsolute(candidate)) return false;
  const segments = platform === 'win32' ? /[\\/]+/ : /\/+/;
  if ([home, candidate].some((value) => value.split(segments).includes('..')))
    return false;
  if (!lexicallyInsideHome(api, home, candidate, platform)) return false;
  if (platform !== process.platform) return true;
  const resolvedHome = resolveThroughLinks(api.resolve(home), platform);
  const resolvedCandidate = resolveThroughLinks(candidate, platform);
  if (resolvedHome === undefined || resolvedCandidate === undefined)
    return false;
  return lexicallyInsideHome(api, resolvedHome, resolvedCandidate, platform);
}

/** Reject overrides beneath directories writable by another POSIX user. */
export function isTrustedAntigravityOverride(
  home: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
  name?: string,
): boolean {
  if (!isPathInsideHome(home, candidate, platform)) return false;
  if (name?.toLowerCase() === 'antigravity_home') {
    const profile = pathApi(platform).join(home, '.gemini');
    if (
      !isPathInsideHome(profile, candidate, platform) ||
      !isPathInsideHome(candidate, profile, platform)
    )
      return false;
  }
  if (platform !== process.platform || platform === 'win32') return true;
  const api = pathApi(platform);
  const resolvedHome = resolveThroughLinks(home, platform);
  let current = resolveThroughLinks(candidate, platform);
  if (!resolvedHome || !current) return false;
  while (true) {
    try {
      const stat = statSync(current);
      if ((stat.mode & 0o022) !== 0 || stat.uid !== process.getuid?.())
        return false;
    } catch (error: unknown) {
      // degradation-audit: optional-capability - an unreadable parent leaves the home unproven, so no account evidence is read.
      if (!isMissingFsError(error)) return false;
    }
    if (current === resolvedHome) return true;
    const parent = api.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** A HOME value a Windows process can actually use: a drive letter or UNC. */
function isNativeWindowsHome(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value);
}

/**
 * The user home the Antigravity CLI resolves its profile from.
 *
 * `HOME` is the variable every isolation harness overrides, so it wins when it
 * names a path the platform can use. On Windows a POSIX-style `HOME` (Git
 * Bash's `/c/Users/me`) is not a path Windows APIs read; `USERPROFILE` is, so
 * that spelling falls back to it. Without either, the OS answer.
 */
export function antigravityUserHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const home = env['HOME']?.trim();
  if (home && (platform !== 'win32' || isNativeWindowsHome(home))) return home;
  const profile = env['USERPROFILE']?.trim();
  if (profile) return profile;
  return homedir();
}

/** The Antigravity CLI profile directory: `<effective home>/.gemini`. */
export function antigravityProfileDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return pathApi(platform).join(antigravityUserHome(env, platform), '.gemini');
}

/**
 * Profile files that exist only once a Google account is established there.
 *
 * `google_accounts.json` records the active account, `oauth_creds.json` holds
 * its OAuth token, and the ACP sign-in writes `antigravity-acp/acp_token.json`.
 * Config and cache files are deliberately absent from this list: a plain agy
 * run creates those in a fresh home (config, projects, conversation caches),
 * so they cannot tell a signed-in profile from an empty one.
 */
export const ANTIGRAVITY_ACCOUNT_FILES: readonly (readonly string[])[] = [
  ['google_accounts.json'],
  ['oauth_creds.json'],
  ['antigravity-acp', 'acp_token.json'],
];

/**
 * Whether the effective profile holds Antigravity account material.
 *
 * `unknown` when the environment names no home at all: there is no profile to
 * judge, so the caller keeps its previous behaviour. A production process
 * always names one (`HOME` or `USERPROFILE`), so its answer is `present` or
 * `absent`, never `unknown`.
 *
 * This is the account the quota card represents. The OS keyring is per OS
 * user and is not scoped by any home variable (see the 2026-12-12 probe in
 * TASK_2026_2444_0645), so a profile without account files must not report
 * the keyring's account as its own.
 */
export function antigravityAccountEvidence(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform,
): 'present' | 'absent' | 'unknown' {
  if (!env['HOME']?.trim() && !env['USERPROFILE']?.trim()) return 'unknown';
  return validatedAccountEvidence(
    antigravityUserHome(env, platform),
    exists,
    platform,
  )
    ? 'present'
    : 'absent';
}

/**
 * The home directory an unchanged `agy acp` process resolves without
 * `antigravityCliEnv` pinning: `USERPROFILE` on Windows, `HOME` elsewhere.
 */
export function antigravityAcpLaunchHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform === 'win32') return env['USERPROFILE']?.trim() || undefined;
  return env['HOME']?.trim() || undefined;
}

/**
 * The verified profile directory an unchanged `agy acp` launch uses, or
 * `null` when the runtime cannot establish it (missing home, override outside
 * the launch home, or no local account material so `agy` may use the shared
 * OS keyring).
 */
export function antigravityAcpLaunchProfileDir(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const home = antigravityAcpLaunchHome(env, platform);
  if (!home) return null;
  for (const [name, value] of Object.entries(env)) {
    if (
      ANTIGRAVITY_PROFILE_OVERRIDE_VARS.has(name.toLowerCase()) &&
      value?.trim() &&
      !isTrustedAntigravityOverride(home, value, platform, name)
    ) {
      return null;
    }
  }
  const api = pathApi(platform);
  const profile = api.join(home, '.gemini');
  return validatedAccountEvidence(home, exists, platform) ? profile : null;
}

/** Validate only local, regular JSON account markers. Never expose their contents. */
function validatedAccountEvidence(
  home: string,
  exists: (path: string) => boolean,
  platform: NodeJS.Platform,
): boolean {
  const api = pathApi(platform);
  const profile = api.join(home, '.gemini');
  if (!isPathInsideHome(home, profile, platform)) return false;
  try {
    if (!statSync(profile).isDirectory()) return false;
    let present = false;
    for (const parts of ANTIGRAVITY_ACCOUNT_FILES) {
      const file = api.join(profile, ...parts);
      if (!isPathInsideHome(profile, file, platform)) return false;
      if (!exists(file)) continue;
      const stat = statSync(file);
      if (!stat.isFile() || stat.size === 0 || stat.size > 1024 * 1024)
        return false;
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
      const record = value as Record<string, unknown>;
      const fields =
        parts[0] === 'google_accounts.json'
          ? ['active']
          : ['access_token', 'refresh_token', 'token'];
      if (
        !fields.some(
          (field) =>
            typeof record[field] === 'string' &&
            record[field].trim().length > 0,
        )
      )
        return false;
      present = true;
    }
    return present;
  } catch {
    // degradation-audit: optional-capability - an unreadable or malformed marker is no account evidence; the lane then has no known owner.
    return false;
  }
}
