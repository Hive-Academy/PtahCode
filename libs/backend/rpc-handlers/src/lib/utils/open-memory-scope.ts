import type { UnownedMemoryPartition } from '@ptah-extension/memory-contracts';
import {
  checkoutMemoryScope,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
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
