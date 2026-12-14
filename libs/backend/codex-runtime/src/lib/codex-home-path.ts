import { homedir } from 'node:os';
import { isAbsolute, join, posix, resolve, win32 } from 'node:path';

/**
 * The configured Codex home as every reader must use it, or undefined when the
 * value is absent or blank.
 *
 * An absolute value keeps every character. A Codex lane passes CODEX_HOME to
 * the App Server verbatim, and a trimmed copy of a path that ends in a space
 * names another directory: a reader of the trimmed copy then reports the
 * history of that other directory as the history of the lane. Any other value
 * is trimmed, so a blank one reaches the default home instead of naming a
 * directory under the working directory.
 */
export function configuredCodexHome(
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  if (isAbsolute(value)) return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Resolve the configured Codex home or the OS profile's default. */
export function resolveCodexHome(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  homeDirectory: () => string = homedir,
): string {
  return resolve(
    configuredCodexHome(environment['CODEX_HOME']) ??
      join(homeDirectory(), '.codex'),
  );
}

/** Lexical identity only; composition resolves filesystem aliases before this boundary. */
export function normalizeCodexHomeKey(home: string, platform: string): string {
  const path = platform === 'win32' ? win32 : posix;
  if (
    !home.trim() ||
    home.includes('\0') ||
    !path.isAbsolute(home) ||
    (platform === 'win32' && /^[\\/](?![\\/])/.test(home))
  ) {
    throw new Error('Absolute Codex home required');
  }
  const normalized = path.normalize(home);
  const root = path.parse(normalized).root;
  const key =
    normalized.length > root.length
      ? normalized.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
      : normalized;
  return platform === 'win32' ? key.toLowerCase() : key;
}

/** Shared lexical identity for persisted and current absolute workspace paths. */
export function normalizeCodexWorkspaceKey(
  workspacePath: string,
  platform: string,
): string {
  const path = platform === 'win32' ? win32 : posix;
  const normalized = path.normalize(workspacePath);
  if (
    !workspacePath.trim() ||
    workspacePath.includes('\0') ||
    !path.isAbsolute(workspacePath) ||
    (platform === 'win32' && /^[\\/](?![\\/])/.test(normalized))
  ) {
    throw new Error('Absolute Codex workspace required');
  }
  const root = path.parse(normalized).root;
  const key =
    normalized.length > root.length
      ? normalized.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
      : normalized;
  return platform === 'win32' ? key.replace(/\\/g, '/').toLowerCase() : key;
}
