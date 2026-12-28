import type { GithubRepositoryRef } from '@ptah-extension/shared';

/** Field checks before a request. The host checks every value again. */

const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

export function repositoryNameError(
  name: string,
  platform: string | undefined,
): string | null {
  if (!name) return 'Enter a name.';
  if (!NAME.test(name))
    return 'Use letters, numbers, dot, hyphen or underscore. Do not start with a hyphen.';
  if (
    name === '.' ||
    name === '..' ||
    /\.git$/i.test(name) ||
    (platform === 'win32' &&
      (WINDOWS_RESERVED.test(name) || name.endsWith('.')))
  )
    return "This name can't be used on this computer.";
  return null;
}

/** `owner/name` or an https://github.com address. Null for each other text. */
export function parseRepositoryInput(
  text: string,
  platform: string | undefined,
): GithubRepositoryRef | null {
  const match = /^(?:https:\/\/github\.com\/)?([^/\s]+)\/([^/\s]+?)\/?$/i.exec(
    text.trim(),
  );
  if (!match) return null;
  const owner = match[1];
  const name = match[2].replace(/\.git$/, '');
  return OWNER.test(owner) && repositoryNameError(name, platform) === null
    ? { owner, name }
    : null;
}

/** The path that the host makes from the same parent and name. */
export function childPathOf(
  parentPath: string,
  name: string,
  platform: string | undefined,
): string {
  const separator = platform === 'win32' ? '\\' : '/';
  return parentPath.endsWith(separator)
    ? parentPath + name
    : parentPath + separator + name;
}
