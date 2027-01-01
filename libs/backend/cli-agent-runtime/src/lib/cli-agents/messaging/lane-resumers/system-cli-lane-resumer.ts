import { LaneTurnInputRefusal } from '../../cli-adapters/cli-adapter.interface';
import { isDesktopGrantRefusal } from '../../agent-message-router.service';
import type {
  AgentProcessInfo,
  InlineImageAttachment,
} from '@ptah-extension/shared';
import type { AgentProcessManager } from '../../agent-process-manager.service';
import type { LimitedParent, ParentLaneLevel } from '../parent-lane-level';
import { LaneAccountResumeError } from '../../lane-resume-gate';
import { LaneSpawnPolicyError } from '../../lane-spawn-policy';
import {
  LaneResumeError,
  type LaneResumer,
  type LaneResumeResult,
} from './lane-resumer.port';

export type SystemCliLaneResumerManager = Pick<
  AgentProcessManager,
  'spawn' | 'releaseIdleForResume'
>;

/** Resumes a system CLI through the process manager's spawn and resume gate. */
export class SystemCliLaneResumer implements LaneResumer {
  constructor(
    private readonly manager: SystemCliLaneResumerManager,
    private readonly parentLevel?: ParentLaneLevel,
    private readonly limitedParent?: LimitedParent,
  ) {}

  async resume(
    info: AgentProcessInfo,
    task: string,
    files?: readonly string[],
    images?: readonly InlineImageAttachment[],
  ): Promise<LaneResumeResult> {
    if (!info.cliSessionId) {
      throw new LaneResumeError(
        'no-session',
        'No CLI session is available for resume.',
      );
    }
    const limited =
      info.limitedByChild === true ||
      this.limitedParent?.(info.parentSessionId, info.unrestrictedByChild) ===
        true;
    // A stored limit with no stored level, or with yolo, resumes at plan.
    const stored = info.effectivePolicy;
    const policy =
      limited && (!stored?.permission || stored.permission === 'yolo')
        ? { permission: 'plan' as const }
        : stored;
    try {
      await this.manager.releaseIdleForResume(info.agentId);
      return await this.manager.spawn({
        cli: info.cli,
        task,
        workingDirectory: info.workingDirectory,
        resumeSessionId: info.cliSessionId,
        // Keep the floor exclusion even when resume falls back to current settings.
        ...(info.routeFacts?.belowFloorModel && {
          routeFacts: info.routeFacts,
        }),
        ...(info.model ? { model: info.model } : {}),
        ...(info.reasoningEffort ? { effort: info.reasoningEffort } : {}),
        ...(files && files.length > 0 ? { files: [...files] } : {}),
        ...(images && images.length > 0 ? { turnImages: images } : {}),
        parentSessionId: info.parentSessionId,
        // A lane that a limited child started keeps its limit on every resume.
        ...(limited
          ? { limitedByChild: true }
          : info.unrestrictedByChild
            ? { unrestrictedByChild: true }
            : {}),
        ...(this.parentLevel && info.parentSessionId
          ? { parentLevel: this.parentLevel(info.parentSessionId) }
          : {}),
        ptahCliId: info.ptahCliId,
        resumedFromAgentId: info.agentId,
        permission: policy?.permission,
        network: policy?.network,
        resumePolicy: policy,
      });
    } catch (error: unknown) {
      // The host refused the start while an agent controls the desktop: keep
      // the refusal, so the dispatcher can tell it from a failed spawn.
      if (isDesktopGrantRefusal(error)) throw error;
      if (error instanceof LaneTurnInputRefusal)
        throw new LaneResumeError('turn-input-refused', error.reason);
      if (
        error instanceof LaneResumeError ||
        error instanceof LaneAccountResumeError
      ) {
        throw error;
      }
      // Fixed host text naming the policy source and the CLI's own reason.
      if (error instanceof LaneSpawnPolicyError)
        throw new LaneResumeError('policy-refused', error.message);
      throw new LaneResumeError(
        'spawn-failed',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
