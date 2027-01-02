import type { AISessionConfig } from '@ptah-extension/shared';

/**
 * The workspace a session's provider and auth are resolved for: its
 * `workspaceId`, else its `projectPath`. They differ for a session that runs in
 * a worktree: the worktree has no provider setting of its own, so a lookup by
 * its path gives the global default instead of the provider of the workspace.
 */
export function authWorkspaceOf(
  config: Pick<AISessionConfig, 'workspaceId' | 'projectPath'>,
): string | undefined {
  return config.workspaceId?.trim() || config.projectPath;
}
