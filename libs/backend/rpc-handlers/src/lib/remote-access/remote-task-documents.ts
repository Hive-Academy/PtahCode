import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { checkRemoteReadable } from './remote-file-access-policy';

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
