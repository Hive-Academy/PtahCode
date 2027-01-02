import { posix } from 'node:path';
import type { UnownedMemoryPartition } from '@ptah-extension/memory-contracts';
import {
  checkoutMemoryScope,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { MemoryStatsResult } from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';

/** The stored memories that a `workspaceRoot` param of a memory RPC names. */
export interface OpenMemoryScope<Root extends string | null | undefined> {
  /** `undefined` is every workspace, `null` the unscoped rows. */
  readonly root: Root;
  /**
   * The trailing partition argument of a read. It is present only for an open
   * linked worktree, which also reads its own old rows. Any other call reaches
   * the store with `root` alone. It never names a bot partition.
   */
  readonly partition:
    | readonly []
    | readonly [UnownedMemoryPartition & { readonly legacyRoot: string }];
}

/**
 * Short names of two different folders: their last parts, from the first one
 * that differs. `/a/repo/pkg` and `/a/wt/pkg` give `repo/pkg` and `wt/pkg`.
 */
function shortNames(a: string, b: string): [string, string] {
  const left = a.split(/[\\/]+/).filter(Boolean);
  const right = b.split(/[\\/]+/).filter(Boolean);
  let count = 1;
  while (
    count < Math.max(left.length, right.length) &&
    left.at(-count) === right.at(-count)
  ) {
    count += 1;
  }
  return [
    posix.join(...left.slice(-count)),
    posix.join(...right.slice(-count)),
  ];
}

/** What a screen calls the two folders of an open linked worktree. */
export function linkedWorktreeNames(
  scope: OpenMemoryScope<string | null | undefined>,
): MemoryStatsResult['linkedWorktree'] {
  const [partition] = scope.partition;
  if (partition === undefined || !scope.root) return undefined;
  const [checkout, worktree] = shortNames(scope.root, partition.legacyRoot);
  return { checkout, worktree };
}

/**
 * Only an open folder represents a checkout: an open linked worktree maps to
 * its main checkout plus its own old key. Other explicit keys are literal.
 */
export function openMemoryScope<Root extends string | null | undefined>(
  requested: Root,
  workspaceProvider: Pick<IWorkspaceProvider, 'getWorkspaceFolders'>,
): OpenMemoryScope<Root | string> {
  if (requested === undefined || requested === null) {
    return { root: requested, partition: [] };
  }
  if (typeof requested !== 'string' || !requested.trim()) {
    throw new RpcUserError('Invalid memory workspaceRoot', 'INVALID_PARAMS');
  }
  if (!workspaceProvider.getWorkspaceFolders()?.includes(requested)) {
    return { root: requested, partition: [] };
  }
  const { root, legacyRoot } = checkoutMemoryScope(requested);
  return {
    root,
    partition:
      legacyRoot === undefined ? [] : [{ kind: 'unowned', root, legacyRoot }],
  };
}
