import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { withGitHostOptions } from '@ptah-extension/platform-core';

const execFile = promisify(execFileCallback);

/**
 * Options for every Git call of a read tool. A repository's own settings can
 * name programs, and a read must not start them. `safe.bareRepository` stops
 * Git from using plain files in the work tree as a repository.
 */
export const SAFE_GIT: readonly string[] = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'log.showSignature=false',
  '-c',
  'safe.bareRepository=explicit',
];

/**
 * Environment for the same calls. Git can fetch an object that is missing, and
 * the repository names the program for that. A read works with local data only.
 * Older Git does not know the first variable, so the second one blocks fetches.
 */
export function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'none',
  };
}

let version: Promise<string> | undefined;

/** Older Git ignores `GIT_CONFIG_COUNT`, so its filters cannot be turned off. */
export function canTurnOffFilters(gitVersion: string): boolean {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(gitVersion) ?? [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 31);
}

async function requireFilterControl(): Promise<void> {
  version ??= execFile('git', withGitHostOptions(['--version']), {
    timeout: 10_000,
    windowsHide: true,
  }).then((result) => result.stdout);
  let found: string;
  try {
    found = await version;
  } catch (error: unknown) {
    version = undefined;
    throw error;
  }
  if (!canTurnOffFilters(found))
    throw new Error('This read needs Git 2.31 or later. Update Git.');
}

/**
 * Environment that turns off each content filter that the repository names.
 * Filters from the user's own global settings, such as Git LFS, stay on. The
 * environment form is used because a filter name can contain `=`.
 */
async function withoutRepositoryFilters(
  cwd: string,
): Promise<NodeJS.ProcessEnv> {
  await requireFilterControl();
  let listed = '';
  try {
    const args = withGitHostOptions([
      ...SAFE_GIT,
      'config',
      '--show-scope',
      '--name-only',
      '-z',
      '--get-regexp',
      '^filter\\.',
    ]);
    listed = (
      await execFile('git', args, {
        cwd,
        env: safeGitEnv(),
        timeout: 10_000,
        windowsHide: true,
      })
    ).stdout;
  } catch (error: unknown) {
    // Exit code 1 means that no filter is set.
    if ((error as { code?: unknown }).code !== 1) throw error;
  }
  const fields = listed.split('\0');
  const filters = new Set<string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === 'global' || fields[i] === 'system') continue;
    filters.add(fields[i + 1].slice(0, fields[i + 1].lastIndexOf('.')));
  }
  const env = safeGitEnv();
  let count = Number(env['GIT_CONFIG_COUNT']) || 0;
  for (const filter of filters)
    for (const [key, value] of [
      ['clean', ''],
      ['process', ''],
      ['required', 'false'],
    ]) {
      env[`GIT_CONFIG_KEY_${count}`] = `${filter}.${key}`;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count += 1;
    }
  env['GIT_CONFIG_COUNT'] = String(count);
  return env;
}

export async function runSafeGit(
  args: readonly string[],
  cwd: string,
): Promise<string> {
  // Only these two compare file content and so can run a filter.
  const compares = args.includes('status') || args.includes('diff');
  const result = await execFile(
    'git',
    withGitHostOptions([...SAFE_GIT, ...args]),
    {
      cwd,
      env: compares ? await withoutRepositoryFilters(cwd) : safeGitEnv(),
      timeout: 10_000,
      maxBuffer: 1_000_000,
      windowsHide: true,
    },
  );
  return result.stdout.trimEnd();
}
