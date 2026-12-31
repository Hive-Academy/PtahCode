import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { SessionRewindResult } from '@ptah-extension/shared';
import { checkRemoteReadable } from './remote-file-access-policy';

export const REMOTE_REWIND_REFUSAL_MESSAGE =
  'This rewind changes a file that is not available on a remote device.';

/** Fixed text: the reason of the provider can name a protected file. */
export const REMOTE_REWIND_UNAVAILABLE_MESSAGE =
  'This rewind is not possible. Check the host for details.';

async function isAvailable(
  file: string,
  registeredFolders: readonly string[],
): Promise<boolean> {
  if (!path.isAbsolute(file)) return false;
  for (const folder of registeredFolders) {
    // A provider can report real paths for a folder that is open through a
    // link, so the file is compared with both names of the folder.
    const realFolder = await fs.realpath(folder).catch(() => folder);
    for (const root of new Set([folder, realFolder])) {
      const checked = await checkRemoteReadable(
        root,
        [file],
        undefined,
        registeredFolders,
      );
      if (checked.ok) return true;
    }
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
  previewOnly = false,
): Promise<SessionRewindResult | undefined> {
  if (!preview.canRewind)
    return {
      canRewind: false,
      error: previewOnly
        ? 'Ptah found no file changes that it can restore.'
        : REMOTE_REWIND_UNAVAILABLE_MESSAGE,
    };
  const checked = await Promise.all(
    (preview.filesChanged ?? ['']).map((file) =>
      isAvailable(file, registeredFolders),
    ),
  );
  return checked.every(Boolean)
    ? undefined
    : { canRewind: false, error: REMOTE_REWIND_REFUSAL_MESSAGE };
}

/** Provider notices may name files absent from filesChanged. */
export function remoteRewindResult(
  result: SessionRewindResult,
): SessionRewindResult {
  return {
    canRewind: result.canRewind,
    filesChanged: result.filesChanged,
    insertions: result.insertions,
    deletions: result.deletions,
    ...(result.error
      ? {
          error: result.canRewind
            ? 'Some changes may not be restored. Check the host for details.'
            : REMOTE_REWIND_UNAVAILABLE_MESSAGE,
        }
      : {}),
  };
}

export function sameRewindTargets(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (!a || !b) return false;
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((file) => right.has(file));
}
