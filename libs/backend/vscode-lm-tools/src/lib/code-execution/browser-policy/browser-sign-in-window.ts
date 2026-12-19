/**
 * The plain Chrome window in which the user signs in to a profile. It has no
 * debugging port, so Ptah and its agents can neither see nor control it.
 */

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';

export interface SignInWindow {
  /** Resolves when Chrome ends. Never rejects. */
  readonly closed: Promise<void>;
}

export interface SignInWindowOptions {
  /** Empty: the installed Chrome is found. */
  readonly chromePath: string;
  readonly userDataDir: string;
}

export interface SignInWindowDeps {
  readonly spawn: (
    command: string,
    args: readonly string[],
    options: { detached: true; stdio: 'ignore'; windowsHide: false },
  ) => Pick<ChildProcess, 'once' | 'unref'>;
  readonly findChrome: () => Promise<string>;
}

const defaultDeps: SignInWindowDeps = {
  spawn: (command, args, options) => nodeSpawn(command, args, options),
  findChrome: async () => (await import('chrome-launcher')).getChromePath(),
};

export async function openSignInWindow(
  options: SignInWindowOptions,
  deps: SignInWindowDeps = defaultDeps,
): Promise<SignInWindow> {
  const command = options.chromePath || (await deps.findChrome());
  const child = deps.spawn(
    command,
    [
      `--user-data-dir=${options.userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
    ],
    // Chrome has no console, and `true` can hide the window that the user needs.
    { detached: true, stdio: 'ignore', windowsHide: false },
  );
  const closed = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', reject);
  });
  // The window belongs to the user and stays open when Ptah quits.
  child.unref();
  return { closed };
}
