import { isPathWithinRoots } from '@ptah-extension/platform-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import * as fs from 'node:fs/promises';
import * as path from 'path';

/** Compare workspace roots, never their children, using the host's path rules. */
export function sameWorkspaceRoot(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!left || !right) return false;
  const paths = platform === 'win32' ? path.win32 : path;
  const normalized = (value: string): string => {
    const resolved = paths.normalize(paths.resolve(value));
    const root = paths.parse(resolved).root;
    const withoutTrailing =
      resolved === root ? resolved : resolved.replace(/[\\/]+$/, '');
    return platform === 'win32'
      ? withoutTrailing.toLowerCase()
      : withoutTrailing;
  };
  return normalized(left) === normalized(right);
}

/** Return the open folder's original spelling for all file and context operations. */
export function findOpenWorkspaceRoot(
  requestedRoot: string,
  workspaceProvider: IWorkspaceProvider,
): string | undefined {
  const folders = workspaceProvider.getWorkspaceFolders();
  if (!Array.isArray(folders)) return undefined;
  return folders.find((folder) => sameWorkspaceRoot(folder, requestedRoot));
}

/**
 * Checks whether `workspacePath` is an authorized workspace root or a path
 * inside one of the open workspace folders.
 *
 * The lexical containment MECHANISM (resolve → normalize → separator-boundary
 * compare, win32-only case fold) lives in `platform-core`'s
 * {@link isPathWithinRoots}, so any other consumer of the same rule shares one
 * implementation and cannot drift from this one. `platform` defaults to the
 * host and exists so specs can drive win32/POSIX separator rules on any OS.
 */
export function isAuthorizedWorkspace(
  workspacePath: string,
  workspaceProvider: IWorkspaceProvider,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!workspacePath) return false;
  const folders = workspaceProvider.getWorkspaceFolders();
  if (!folders || folders.length === 0) return false;

  return isPathWithinRoots(workspacePath, folders, platform);
}

/**
 * {@link isAuthorizedWorkspace}, and the real location of `workspacePath` is
 * also inside the real location of an open folder. Use it before a read that
 * follows links. A path that cannot be resolved is refused.
 */
export async function isAuthorizedRealWorkspace(
  workspacePath: string,
  workspaceProvider: IWorkspaceProvider,
): Promise<boolean> {
  if (!isAuthorizedWorkspace(workspacePath, workspaceProvider)) return false;
  const resolve = async (target: string): Promise<string | null> => {
    try {
      return await fs.realpath(target);
    } catch {
      // degradation-audit: optional-capability - a folder that cannot be
      // resolved authorizes nothing, and the caller reports the refusal.
      return null;
    }
  };
  const [real, ...folders] = await Promise.all(
    [workspacePath, ...workspaceProvider.getWorkspaceFolders()].map(resolve),
  );
  return (
    real !== null &&
    isPathWithinRoots(
      real,
      folders.filter((folder): folder is string => folder !== null),
      process.platform,
    )
  );
}
