import * as fs from 'node:fs/promises';
import { checkRemoteReadable } from './remote-file-access-policy';

/** Most files checked at once; a task board can hold thousands. */
const CHECK_CONCURRENCY = 32;

export interface RemoteFileCandidate {
  /** The folder that owns the file, as for `checkRemoteReadable`. */
  readonly root: string;
  readonly file: string;
}

/**
 * The remote file access policy for many files, in the order of `files`. Each
 * root and open folder is resolved once per call; nothing is kept afterwards,
 * so a changed link counts from the next request on.
 */
export async function checkRemoteReadableFiles(
  files: readonly RemoteFileCandidate[],
  registeredFolders: readonly string[],
): Promise<boolean[]> {
  const folders = [
    ...new Set([...registeredFolders, ...files.map(({ root }) => root)]),
  ];
  const settled = await Promise.allSettled(
    folders.map(async (folder) => fs.realpath(folder)),
  );
  // A folder that did not resolve is left out: the policy asks for it again
  // and applies its own rule to the error.
  const resolved = new Map(
    settled.flatMap((result, index) =>
      result.status === 'fulfilled'
        ? [[folders[index], result.value] as const]
        : [],
    ),
  );
  const realpath = async (target: string): Promise<string> =>
    resolved.get(target) ?? fs.realpath(target);
  // The policy calls only the plain string form of `realpath`.
  const api = { realpath: realpath as typeof fs.realpath, lstat: fs.lstat };

  const readable = new Array<boolean>(files.length).fill(false);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const index = next++;
      const { root, file } = files[index];
      readable[index] = (
        await checkRemoteReadable(root, [file], api, registeredFolders)
      ).ok;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CHECK_CONCURRENCY, files.length) }, worker),
  );
  return readable;
}
