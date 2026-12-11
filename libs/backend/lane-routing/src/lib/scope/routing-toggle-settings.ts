import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type { WorkspaceRoutingOverridesReader } from './workspace-routing-overrides';

/** Reads a boolean setting that is on unless it is explicitly `false`. */
function globalToggle(
  workspace: IWorkspaceProvider,
  logger: LaneRoutingLogger,
  key: string,
): boolean {
  try {
    return workspace.getConfiguration<unknown>('ptah', key) !== false;
  } catch (error: unknown) {
    // degradation-audit: reported - unreadable settings keep the default (on).
    logger.warn('Routing toggle setting read failed', {
      key,
      code: error instanceof Error ? error.name : 'UNKNOWN',
    });
    return true;
  }
}

/** `agentOrchestration.burnRatePenalty` (default on); the workspace overlay may override it. */
export class BurnRatePenaltySetting {
  constructor(
    private readonly workspace: IWorkspaceProvider,
    private readonly logger: LaneRoutingLogger,
    private readonly overrides?: Pick<WorkspaceRoutingOverridesReader, 'read'>,
  ) {}

  async isEnabled(workspaceRoot?: string): Promise<boolean> {
    try {
      if (this.overrides !== undefined) {
        const { overrides } = await this.overrides.read(
          workspaceRoot ?? this.workspace.getWorkspaceRoot(),
        );
        if (overrides?.burnRatePenalty !== undefined) return overrides.burnRatePenalty;
      }
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable overlay leaves the global value in force.
      this.logger.warn('Workspace burn-rate override read failed', {
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
    }
    return globalToggle(this.workspace, this.logger, 'agentOrchestration.burnRatePenalty');
  }
}

/** `agentOrchestration.laneHealthBreaker` (default on). Global only: a project file cannot turn it off. */
export class LaneHealthBreakerSetting {
  constructor(
    private readonly workspace: IWorkspaceProvider,
    private readonly logger: LaneRoutingLogger,
  ) {}

  isEnabled(): boolean {
    return globalToggle(this.workspace, this.logger, 'agentOrchestration.laneHealthBreaker');
  }
}

/** `agentOrchestration.childKeywordPromotion` (default off). Opt-in only: must be explicitly `true`. */
export class ChildKeywordPromotionSetting {
  constructor(
    private readonly workspace: IWorkspaceProvider,
    private readonly logger: LaneRoutingLogger,
  ) {}

  keywordPromotion(): boolean {
    try {
      return (
        this.workspace.getConfiguration<unknown>(
          'ptah',
          'agentOrchestration.childKeywordPromotion',
        ) === true
      );
    } catch (error: unknown) {
      // degradation-audit: reported - unreadable settings keep the default (off).
      this.logger.warn('Routing toggle setting read failed', {
        key: 'agentOrchestration.childKeywordPromotion',
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
      return false;
    }
  }
}
