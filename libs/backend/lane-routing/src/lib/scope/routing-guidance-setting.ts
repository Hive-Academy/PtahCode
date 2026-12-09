import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { sanitizeGuidance } from '../decision-model/decision-payload';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type { WorkspaceRoutingOverridesReader } from './workspace-routing-overrides';

const GUIDANCE_KEY = 'agentOrchestration.routingGuidance';

/**
 * Standing routing guidance for the decision model. The workspace overlay
 * value replaces the global one. The text is sanitised on read and always
 * framed as an untrusted user preference by the payload builder.
 */
export class RoutingGuidanceSetting {
  constructor(
    private readonly workspace: IWorkspaceProvider,
    private readonly logger: LaneRoutingLogger,
    private readonly overrides?: Pick<WorkspaceRoutingOverridesReader, 'read'>,
  ) {}

  /** Returns `''` when no guidance is set or the settings cannot be read. */
  async read(workspaceRoot?: string): Promise<string> {
    try {
      if (this.overrides !== undefined) {
        const { overrides } = await this.overrides.read(
          workspaceRoot ?? this.workspace.getWorkspaceRoot(),
        );
        if (overrides?.routingGuidance !== undefined) {
          return sanitizeGuidance(overrides.routingGuidance);
        }
      }
      const stored = this.workspace.getConfiguration<unknown>('ptah', GUIDANCE_KEY);
      return typeof stored === 'string' ? sanitizeGuidance(stored) : '';
    } catch (error: unknown) {
      // degradation-audit: reported - unreadable settings mean no guidance.
      this.logger.warn('Routing guidance setting read failed', {
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
      return '';
    }
  }
}
