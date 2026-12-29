import type { WorkerPaths } from '@ptah-extension/worker-runtime';
import { adminCall, operatorCall } from './admin-client';
import { runningEndpoint } from './status';

export async function grantsCommand(
  paths: WorkerPaths,
  action: 'list' | 'add' | 'revoke',
  tokenId?: string,
  workspaces: readonly string[] = [],
): Promise<unknown> {
  if (action === 'list') return adminCall(paths, 'admin.grants.list', {});
  if (action === 'revoke') {
    if (!tokenId || workspaces.length > 0)
      throw new Error('grants revoke requires exactly one token ID');
    const endpoint = await runningEndpoint(paths);
    if (endpoint.admin) {
      const { IdSchema } = await import('@ptah-extension/worker-protocol');
      const parsed = IdSchema.safeParse(tokenId);
      if (!parsed.success) throw new Error('Invalid token ID');
      return operatorCall(paths, 'admin.grants.revoke', {
        tokenId: parsed.data,
      });
    }
    return adminCall(paths, 'admin.grants.revoke', { tokenId });
  }
  if (!tokenId || workspaces.length === 0)
    throw new Error('grants add requires a token ID and workspaces');
  return adminCall(paths, 'admin.grants.add', {
    tokenId,
    workspaces: [...workspaces],
  });
}
