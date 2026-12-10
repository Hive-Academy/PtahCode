import { realpath, stat } from 'node:fs/promises';
import { isPathWithinRoots, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  normalizeWorkspaceRoot,
  type ITaskFolderVisibility,
} from '@ptah-extension/task-specs';
import { RpcUserError, knownWorktreeOwner, isWorktreeBeingRemoved, worktreeRemovalEpoch } from '@ptah-extension/vscode-core';

function denied(): never {
  throw new RpcUserError(
    'Access denied: task workspace is unavailable.',
    'UNAUTHORIZED_WORKSPACE',
  );
}

async function directoryIdentity(root: string): Promise<string | null> {
  try {
    const info = await stat(root, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
  } catch {
    // degradation-audit: optional-capability - fail closed: a missing or unreadable root has no identity and is denied.
    return null;
  }
}

export interface GuardedTaskRoot {
  readonly root: string;
  readonly scope: 'open' | 'sibling';
  readonly openRoot: string;
  assertCurrent(): void;
}

/**
 * Resolve guarded task reads and editor launches against current host state.
 * Pass the returned root to the actual I/O and call assertCurrent after any
 * intervening async preparation. The registration query performs no task I/O.
 */
export async function admitGuardedTaskRoot(
  requested: string | undefined,
  workspace: IWorkspaceProvider,
  visibility: ITaskFolderVisibility | null | undefined,
): Promise<GuardedTaskRoot> {
  const candidate = requested ?? workspace.getWorkspaceRoot();
  if (!candidate) return denied();
  const generation = worktreeRemovalEpoch();
  const openRoots = [...workspace.getWorkspaceFolders()];
  const assertCurrent = (): void => {
    if (worktreeRemovalEpoch() !== generation) denied();
    const currentOpenRoots = workspace.getWorkspaceFolders();
    if (openRoots.some((folder) => !currentOpenRoots.includes(folder))) denied();
  };
  // degradation-audit: optional-capability - fail closed: an unresolvable path is denied by the caller.
  const physicalPath = (value: string): Promise<string | null> =>
    realpath(normalizeWorkspaceRoot(value)).catch(() => null);
  const [root, ...physicalOpenRoots] = await Promise.all([
    physicalPath(candidate),
    ...openRoots.map(physicalPath),
  ]);
  if (!root || openRoots.length === 0) return denied();

  const admittingIndex = physicalOpenRoots.findIndex((folder) =>
    folder !== null && isPathWithinRoots(root, [folder]),
  );
  const admittingFolder = physicalOpenRoots[admittingIndex];
  if (isWorktreeBeingRemoved(root)) return denied();
  const knownWorktree = knownWorktreeOwner(root) ?? knownWorktreeOwner(candidate);

  const identity = await directoryIdentity(root);
  if (!identity) return denied();
  const registration =
    await visibility?.verifyTaskRootRegistration?.(root, openRoots) ?? 'ordinary';
  if (registration === 'removed' || (knownWorktree && registration !== 'registered')) return denied();
  if (registration === 'ordinary' && !admittingFolder) return denied();

  if (
    await directoryIdentity(root) !== identity ||
    (registration === 'ordinary' &&
      await physicalPath(openRoots[admittingIndex]) !== admittingFolder)
  ) return denied();
  assertCurrent();

  return registration === 'registered'
    ? { root, scope: 'sibling', openRoot: admittingFolder ?? openRoots[0], assertCurrent }
    : { root, scope: 'open', openRoot: admittingFolder ?? root, assertCurrent };
}
