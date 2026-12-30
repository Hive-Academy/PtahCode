import * as path from 'node:path';
import type { SessionRewindResult } from '@ptah-extension/shared';
import { checkRemoteReadable } from './remote-file-access-policy';

export const REMOTE_REWIND_REFUSAL_MESSAGE =
  'This rewind changes a file that is not available on a remote device.';

async function isAvailable(
  file: string,
  registeredFolders: readonly string[],
): Promise<boolean> {
  if (!path.isAbsolute(file)) return false;
  for (const folder of registeredFolders) {
    const checked = await checkRemoteReadable(
      folder,
      [file],
      undefined,
      registeredFolders,
    );
    if (checked.ok) return true;
  }
  return false;
}

/**
 * The answer that stops a remote rewind, from its dry run. Undefined when each
 * file of the rewind is one that the device can also open. A dry run without a
 * file list cannot be checked, so it stops the rewind.
 */
export async function remoteRewindRefusal(
  preview: SessionRewindResult,
  registeredFolders: readonly string[],
): Promise<SessionRewindResult | undefined> {
  if (!preview.canRewind) return preview;
  const checked = await Promise.all(
    (preview.filesChanged ?? ['']).map((file) =>
      isAvailable(file, registeredFolders),
    ),
  );
  return checked.every(Boolean)
    ? undefined
    : { canRewind: false, error: REMOTE_REWIND_REFUSAL_MESSAGE };
}
