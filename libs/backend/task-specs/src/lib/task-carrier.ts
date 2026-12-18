import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isPathWithinRoots } from '@ptah-extension/platform-core';
import { CARRIER_FILE } from '@ptah-extension/shared';
import { parseTaskFile } from './task-frontmatter';

async function validCarrier(file: string, id: string): Promise<boolean> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return false;
    return parseTaskFile(id, await handle.readFile('utf8')).kind === 'task';
  } finally {
    await handle.close();
  }
}

/** Return the exact directory checked so artifact writers need not resolve it again. */
export async function resolveTaskCarrier(
  root: string,
  folder: string,
  expectedId?: string,
): Promise<{ directory: string; identity: Stats } | { error: string }> {
  const carrier = join(folder, CARRIER_FILE);
  const invalid = { error: `Invalid task carrier ${carrier}. Stop and report the invalid folder for repair.` };
  let checkedPath = folder;
  try {
    const directory = await realpath(folder);
    const id = basename(directory);
    if (expectedId !== undefined && id !== expectedId) return invalid;
    if (!isPathWithinRoots(directory, [await realpath(root)])) return invalid;
    const identity = await lstat(directory);
    if (!identity.isDirectory()) return invalid;
    const file = join(directory, CARRIER_FILE);
    checkedPath = file;
    if (await realpath(file) !== file || !(await validCarrier(file, id))) return invalid;
    return { directory, identity };
  } catch {
    // degradation-audit: reported - broken links at either level need repair.
    const missing = await lstat(checkedPath).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    );
    return missing
      ? { error: `Missing task carrier ${carrier}. Run ptah_task_create first.` }
      : invalid;
  }
}

export async function taskCarrierError(
  root: string,
  folder: string,
  expectedId?: string,
): Promise<string | undefined> {
  const result = await resolveTaskCarrier(root, folder, expectedId);
  return 'error' in result ? result.error : undefined;
}
