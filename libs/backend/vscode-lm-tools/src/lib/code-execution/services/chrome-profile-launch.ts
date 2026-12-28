/**
 * Launch, lock check and graceful close of Chrome on a persistent profile.
 *
 * A profile keeps real logins, so it does not use the chrome-launcher default
 * flags: several of them weaken cookie encryption, phishing protection or
 * extensions. It is also never killed while it can still exit by itself,
 * because SIGKILL can lose recent cookie and login writes.
 */

import { mkdir, open, readlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BrowserProfileLaunch } from '../namespace-builders/browser-namespace.builder';
import { writeNoPreloadPreference } from './chrome-preferences';

/** Flags that every profile launch uses. */
export const PROFILE_CHROME_FLAGS: readonly string[] = Object.freeze([
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--metrics-recording-only',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-hang-monitor',
]);

/**
 * Flags that a profile launch must never use: 13 chrome-launcher defaults and
 * 4 flags of the sandbox launch (2 are in both lists). An entry that ends in
 * "=" is a prefix and covers every value.
 */
export const DROPPED_PROFILE_FLAGS: readonly string[] = Object.freeze([
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-client-side-phishing-detection',
  '--disable-features=',
  '--password-store=basic',
  '--use-mock-keychain',
  '--disable-prompt-on-repost',
  '--disable-ipc-flooding-protection',
  '--mute-audio',
  '--force-fieldtrials=',
  '--propagate-iph-for-testing',
  '--disable-gpu',
  '--disable-translate',
]);

/** Time Chrome gets to exit after Browser.close before it is killed. */
export const PROFILE_CLOSE_TIMEOUT_MS = 10_000;
/** Time a killed Chrome gets to disappear, so that its lock is stale. */
const PROFILE_KILL_SETTLE_MS = 2_000;

/** The part of chrome-launcher's LaunchedChrome that a profile session uses. */
export interface LaunchedProfileChrome {
  readonly port: number;
  readonly process?: {
    readonly exitCode?: number | null;
    readonly signalCode?: string | null;
    once(event: 'exit', listener: () => void): unknown;
    removeListener(event: 'exit', listener: () => void): unknown;
  };
  kill(): unknown;
}

export interface ProfileLaunchOptions {
  userDataDir: string;
  ignoreDefaultFlags: true;
  chromeFlags: string[];
  port: 0;
  chromePath?: string;
}

/** Host access of checkProfileLock(). */
export interface ProfileLockDeps {
  readonly platform: NodeJS.Platform;
  readonly hostname: () => string;
  readonly readlink: (filePath: string) => Promise<string>;
  /** Opens the file for reading and closes it again. */
  readonly probeOpen: (filePath: string) => Promise<void>;
  /** Signal 0: throws ESRCH when no process has this id. */
  readonly kill: (pid: number, signal: 0) => unknown;
}

const defaultLockDeps: ProfileLockDeps = {
  platform: process.platform,
  hostname: () => os.hostname(),
  readlink: (filePath) => readlink(filePath),
  probeOpen: async (filePath) => {
    const handle = await open(filePath, 'r');
    await handle.close();
  },
  kill: (pid, signal) => process.kill(pid, signal),
};

export class BrowserProfileInUseError extends Error {
  readonly code = 'PROFILE_IN_USE';

  constructor(readonly profileId: string) {
    super(
      `Browser profile "${profileId}" is already open in another Chrome window. ` +
        `Close that window (or finish "Sign in to profile"), then try again.`,
    );
    this.name = 'BrowserProfileInUseError';
  }
}

export function buildProfileChromeFlags(
  viewport: { readonly width: number; readonly height: number },
  headless: boolean,
): string[] {
  return [
    ...(headless ? ['--headless'] : []),
    ...PROFILE_CHROME_FLAGS,
    `--window-size=${viewport.width},${viewport.height}`,
  ];
}

/** True when both describe the same browser process. Callbacks are ignored. */
export function sameProfileLaunch(
  left: BrowserProfileLaunch | undefined,
  right: BrowserProfileLaunch | undefined,
): boolean {
  if (!left || !right) {
    return left === right;
  }
  return (
    left.id === right.id &&
    left.userDataDir === right.userDataDir &&
    left.chromePath === right.chromePath &&
    left.allowDownloads === right.allowDownloads &&
    left.downloadDir === right.downloadDir
  );
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * True when a Chrome process has the profile directory open. A second launch
 * on an open directory hands over to the first process and exits, so it must
 * be refused before the launch. A lock that cannot be judged counts as in use.
 */
export async function checkProfileLock(
  userDataDir: string,
  deps: ProfileLockDeps = defaultLockDeps,
): Promise<boolean> {
  if (deps.platform === 'win32') {
    // Chrome holds this file with no sharing, so a live owner makes the open
    // fail with EBUSY or EPERM. A file that opens is left over from a crash.
    try {
      await deps.probeOpen(path.join(userDataDir, 'lockfile'));
      return false;
    } catch (error) {
      return errorCode(error) !== 'ENOENT';
    }
  }
  let owner: string;
  try {
    owner = await deps.readlink(path.join(userDataDir, 'SingletonLock'));
  } catch (error) {
    return errorCode(error) !== 'ENOENT';
  }
  const match = /^(.+)-([1-9]\d*)$/.exec(owner);
  if (!match || match[1] !== deps.hostname()) {
    return true;
  }
  try {
    deps.kill(Number(match[2]), 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

/**
 * Starts Chrome on the profile directory.
 *
 * @throws BrowserProfileInUseError when the directory is already open. No
 *   process is started in that case.
 */
export async function launchProfileChrome<
  TChrome extends LaunchedProfileChrome,
>(
  profile: BrowserProfileLaunch,
  chromeFlags: string[],
  launch: (options: ProfileLaunchOptions) => Promise<TChrome>,
  lockDeps: ProfileLockDeps = defaultLockDeps,
): Promise<TChrome> {
  if (await checkProfileLock(profile.userDataDir, lockDeps)) {
    throw new BrowserProfileInUseError(profile.id);
  }
  await mkdir(profile.userDataDir, { recursive: true, mode: 0o700 });
  await writeNoPreloadPreference(profile.userDataDir);
  // chrome-launcher reads the DevTools port from this log and only appends to
  // it. In a directory that is used again, the port of the previous run is
  // still there, and the launcher would wait for that dead port until it fails.
  await writeFile(path.join(profile.userDataDir, 'chrome-err.log'), '', {
    mode: 0o600,
  });
  return launch({
    userDataDir: profile.userDataDir,
    ignoreDefaultFlags: true,
    chromeFlags,
    port: 0,
    ...(profile.chromePath ? { chromePath: profile.chromePath } : {}),
  });
}

/** Resolves true on exit, false when `timeoutMs` passes first. */
function waitForExit(
  chromeProcess: NonNullable<LaunchedProfileChrome['process']>,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      chromeProcess.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    chromeProcess.once('exit', onExit);
  });
}

/**
 * Asks Chrome to exit and waits for it. Chrome is killed only when it is still
 * running after PROFILE_CLOSE_TIMEOUT_MS.
 *
 * `chrome.kill()` is also called after a confirmed exit. It ends nothing then:
 * it is the only way to make chrome-launcher close its two log files and
 * forget the process. It never deletes a user data directory that the caller
 * supplied.
 *
 * @param requestClose - Sends the CDP command Browser.close. Its result is not
 *   needed: Chrome can drop the connection before it answers, and only the
 *   exit of the process proves the close.
 */
export async function closeProfileChrome(
  chrome: LaunchedProfileChrome,
  requestClose: () => Promise<unknown>,
): Promise<void> {
  const chromeProcess = chrome.process;
  if (!chromeProcess) {
    await chrome.kill();
    return;
  }
  if (
    typeof chromeProcess.exitCode === 'number' ||
    typeof chromeProcess.signalCode === 'string'
  ) {
    await chrome.kill();
    return;
  }
  const exited = waitForExit(chromeProcess, PROFILE_CLOSE_TIMEOUT_MS);
  // degradation-audit: optional-capability - a failed request leaves Chrome
  // running, and the kill below then ends it.
  requestClose().catch((_closeError: unknown) => undefined);
  if (await exited) {
    await chrome.kill();
    return;
  }
  const killed = waitForExit(chromeProcess, PROFILE_KILL_SETTLE_MS);
  await chrome.kill();
  await killed;
}
