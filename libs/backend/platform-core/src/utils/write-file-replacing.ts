import { randomUUID } from 'crypto';
import * as fsPromises from 'fs/promises';
import * as path from 'path';

/**
 * Writes `content` to `filePath` in one step: a new file in the same folder
 * takes the whole content and then replaces the destination. A write that fails
 * keeps the previous file and leaves no other file behind. A symlink at
 * `filePath` is itself replaced; the file it points to is not touched.
 */
export async function writeFileReplacing(
  filePath: string,
  content: Uint8Array,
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
