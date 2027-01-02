import { randomUUID } from 'crypto';
import * as fsPromises from 'fs/promises';
import * as path from 'path';

export interface WriteFileReplacingOptions {
  /**
   * The permission bits of a file that is new. Without it a new file gets the
   * default of the process (`0o666` without the bits of the umask). A file that
   * is replaced always keeps its own bits. Windows has only partial bits, so a
   * failed `chmod` is not an error.
   */
  readonly newFileMode?: number;
}

/** What the system gives a file that the process creates without a mode. */
function defaultNewFileMode(): number {
  try {
    return 0o666 & ~process.umask();
  } catch {
    // degradation-audit: optional-capability - a thread that cannot read the
    // umask gets the usual default.
    return 0o644;
  }
}

/** The bits of the regular file at `filePath`, or null when there is none. */
async function modeOfRegularFile(filePath: string): Promise<number | null> {
  try {
    // `lstat`: a symlink is replaced, so its target's mode is not the file's.
    const stats = await fsPromises.lstat(filePath);
    return stats.isFile() ? stats.mode & 0o7777 : null;
  } catch {
    // degradation-audit: optional-capability - no file there (or none that can
    // be read) is a new file.
    return null;
  }
}

/**
 * Writes `content` to `filePath` in one step: a new file in the same folder
 * takes the whole content and then replaces the destination. A write that fails
 * keeps the previous file and leaves no other file behind. A symlink at
 * `filePath` is itself replaced; the file it points to is not touched.
 *
 * The new file starts private (`0o600`), so nobody reads it while it is
 * written. Before the replacement it takes the mode of the regular file that it
 * replaces, or `options.newFileMode`, or the default of the process.
 */
export async function writeFileReplacing(
  filePath: string,
  content: Uint8Array,
  options: WriteFileReplacingOptions = {},
): Promise<void> {
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.ptah-${randomUUID()}.tmp`,
  );
  const handle = await fsPromises.open(temporaryPath, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
      const mode =
        (await modeOfRegularFile(filePath)) ??
        options.newFileMode ??
        defaultNewFileMode();
      try {
        await handle.chmod(mode);
      } catch {
        // degradation-audit: optional-capability - a volume without
        // permission bits (Windows, some mounts) keeps the private mode, which
        // is the safe one.
      }
    } finally {
      await handle.close();
    }
    await fsPromises.rename(temporaryPath, filePath);
  } catch (error: unknown) {
    // degradation-audit: reported - the error that stopped the save is rethrown
    // below; a failed removal must not hide it.
    await fsPromises.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
