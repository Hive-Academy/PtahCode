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
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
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
  const api = pathApi(platform);
  const profile = antigravityProfileDir(env, platform);
  return ANTIGRAVITY_ACCOUNT_FILES.some((parts) => exists(api.join(profile, ...parts)))
    ? 'present'
    : 'absent';
}
