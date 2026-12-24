import { open, type FileHandle } from 'node:fs/promises';

export async function syncDirectory(dirPath: string): Promise<void> {
  let dirHandle: FileHandle | undefined;
  try {
    dirHandle = await open(dirPath, 'r');
    await dirHandle.sync();
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined;
    // Windows and some filesystems do not support fsync on a directory handle.
    if (
      code === 'EINVAL' ||
      code === 'EISDIR' ||
      code === 'EBADF' ||
      code === 'EPERM'
    ) {
      return;
    }
    throw error;
  } finally {
    await dirHandle?.close();
  }
}
