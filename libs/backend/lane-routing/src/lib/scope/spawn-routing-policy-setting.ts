import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { SpawnRoutingPolicy } from '@ptah-extension/shared';

export const DEFAULT_SPAWN_ROUTING_POLICY = 'advise' satisfies SpawnRoutingPolicy;

export class SpawnRoutingPolicySetting {
  constructor(private readonly workspace: Pick<IWorkspaceProvider, 'getConfiguration'>) {}

  /** Read once at spawn entry and keep the resulting value for that call. */
  read(): SpawnRoutingPolicy {
    try {
      const stored = this.workspace.getConfiguration<unknown>(
        'ptah', 'agentOrchestration.spawnRoutingPolicy',
      );
      if (stored === 'off' || stored === DEFAULT_SPAWN_ROUTING_POLICY || stored === 'enforce') {
        return stored;
      }
    } catch {
      // degradation-audit: reported - an unreadable setting uses the default policy.
    }
    return DEFAULT_SPAWN_ROUTING_POLICY;
  }
}
