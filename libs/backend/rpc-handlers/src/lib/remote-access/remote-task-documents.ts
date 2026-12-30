import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { FileType, type DirectoryEntry } from '@ptah-extension/platform-core';
import type { ContainedTaskReadOptions } from '@ptah-extension/task-specs';
import {
  checkRemoteReadable,
  isRemoteRestrictedPath,
} from './remote-file-access-policy';
import { checkRemoteReadableFiles } from './remote-readable-files';

/**
 * Whether every Markdown document of a task folder passes the remote file
 * access policy. Task tools derive titles and types from these documents, so
 * a remote caller gets those fields only when all of them are readable.
 * A folder that does not exist has no documents and passes; any other
 * listing error fails.
 */
export async function remoteTaskFolderDocumentsReadable(
  root: string,
  folderName: string,
  registeredFolders: readonly string[],
): Promise<boolean> {
  const taskDir = path.join(root, '.ptah', 'specs', folderName);
  let entries: Dirent[];
  try {
    entries = await fs.readdir(taskDir, { withFileTypes: true });
  } catch (error: unknown) {
    // Any other read error counts as not readable.
    const code = (error as NodeJS.ErrnoException)?.code ?? '';
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
  const candidates = entries
    .filter(
      (entry) =>
        (entry.isFile() || entry.isSymbolicLink()) &&
        entry.name.toLowerCase().endsWith('.md'),
    )
    .map((entry) => `.ptah/specs/${folderName}/${entry.name}`);
  if (candidates.length === 0) return true;
  return (
    await checkRemoteReadable(root, candidates, undefined, registeredFolders)
  ).ok;
}

/** Whether the policy lets a remote caller open this folder of a task. */
export function isRemoteTaskDirectoryReadable(directory: string): boolean {
  // The policy judges documents, so ask for one directly inside the folder.
  return !isRemoteRestrictedPath(`.ptah/specs/${directory}/task.md`);
}

/**
 * Read options for a task folder on behalf of a remote caller: entries that
 * the caller cannot open are left out of listings and of all counts.
 */
export function remoteTaskReadOptions(
  root: string,
  folderName: string,
  registeredFolders: readonly string[],
): ContainedTaskReadOptions {
  return {
    singleLink: true,
    filterEntries: async (parts, entries) => {
      const pathOf = ({ name }: DirectoryEntry): string =>
        [folderName, ...parts, name].join('/');
      const others = entries.filter(({ type }) => type !== FileType.Directory);
      const readable = await checkRemoteReadableFiles(
        others.map((entry) => ({ root, file: `.ptah/specs/${pathOf(entry)}` })),
        registeredFolders,
      );
      const visible = new Set(others.filter((_, index) => readable[index]));
      return entries.filter((entry) =>
        entry.type === FileType.Directory
          ? isRemoteTaskDirectoryReadable(pathOf(entry))
          : visible.has(entry),
      );
    },
  };
}
