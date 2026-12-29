/**
 * The saved copy of a carried-over conversation, inside the user's project:
 * `<folder>/.ptah/carry-over/<old session id>.md`, next to a `.gitignore` that
 * ignores the whole directory. The new session reads it on demand.
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SessionId } from '@ptah-extension/shared';

/**
 * Writes the copy, replacing an older one of the same session, and returns
 * its path relative to `folder`. Rejects when the copy cannot be written
 * safely; the caller continues without it.
 */
export async function saveCarryOverCopy(
  folder: string,
  sessionId: SessionId,
  content: string,
): Promise<string> {
  if (!SessionId.validate(sessionId)) throw new Error('Invalid session id');
  const root = await realpath(folder);
  const ptahDirectory = join(root, '.ptah');
  const directory = join(ptahDirectory, 'carry-over');
  await ensureOwnDirectory(ptahDirectory);
  await ensureOwnDirectory(directory, 0o700);

  // First, so the transcript is never visible to git.
  await replaceFile(directory, '.gitignore', '*\n');
  const name = `${sessionId}.md`;
  await replaceFile(directory, name, content);
  return `.ptah/carry-over/${name}`;
}

/**
 * Deletes the session's copy; a missing copy is fine. Rejects when the
 * directory is not a plain one, because a symlink could lead out of the folder.
 */
export async function removeCarryOverCopy(
  folder: string,
  sessionId: SessionId,
): Promise<void> {
  if (!SessionId.validate(sessionId)) throw new Error('Invalid session id');
  try {
    const ptahDirectory = join(await realpath(folder), '.ptah');
    const directory = join(ptahDirectory, 'carry-over');
    await assertOwnDirectory(ptahDirectory);
    await assertOwnDirectory(directory);
    // Removes a link itself, never its target.
    await rm(join(directory, `${sessionId}.md`), { force: true });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    throw error;
  }
}

/** Creates `path` when missing and refuses anything but a real directory there. */
async function ensureOwnDirectory(path: string, mode?: number): Promise<void> {
  // The parent is already checked; `recursive` only accepts an existing entry.
  await mkdir(path, { recursive: true, mode });
  await assertOwnDirectory(path);
}

/** A symlink could lead out of the folder. */
async function assertOwnDirectory(path: string): Promise<void> {
  const stats = await lstat(path);
  if (!stats.isDirectory() || (await realpath(path)) !== path)
    throw new Error('The carry-over directory is not a plain directory');
}

/**
 * Writes a private temporary file (`wx` never follows a link) and renames it
 * over `name`; a rename replaces a link instead of writing through it.
 */
async function replaceFile(
  directory: string,
  name: string,
  content: string,
): Promise<void> {
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    // The directory may have been swapped since the first check.
    await assertOwnDirectory(directory);
    await rename(temporary, join(directory, name));
  } catch (error: unknown) {
    // degradation-audit: optional-capability - cleanup of the temporary file; the write failure is rethrown.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
