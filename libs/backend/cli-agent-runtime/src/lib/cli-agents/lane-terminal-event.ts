import type {
  LaneChangesEvent,
  LaneEndedEvent,
} from '@ptah-extension/agent-sdk';
import type {
  AgentProcessInfo,
  LaneCompletionSignal,
} from '@ptah-extension/shared';
import { resolveTaskKind } from '@ptah-extension/lane-outcomes';
import type { LaneCompletionContext } from './lane-completion-notifier.service';
import { phaseKindFromAgentInfo } from './lane-completion-result';
import { classifyLaneFailureClass } from './limits/lane-failure-class';

/** A lane whose result is text says nothing about implementation lanes. */
function isTextLane(info: AgentProcessInfo): boolean {
  const { taskKind } = resolveTaskKind(
    info.taskKind ?? null,
    phaseKindFromAgentInfo(info),
    info.role ?? null,
  );
  return (
    taskKind === 'review' || taskKind === 'research' || taskKind === 'plan'
  );
}

/** The terminal event of one lane ending, for the session that owns the lane. */
export function laneEndedEvent(
  info: AgentProcessInfo,
  signal: LaneCompletionSignal,
  context: Pick<
    LaneCompletionContext,
    'authMatched' | 'rateLimited' | 'infrastructureMatched' | 'toolCalls'
  >,
  runKey: string,
  parentId: string,
): LaneEndedEvent {
  return {
    runKey,
    parentId,
    verdict: signal.verdict,
    textLane: isTextLane(info),
    startedAt: Date.parse(info.startedAt),
    failureClass: classifyLaneFailureClass({
      verdict: signal.verdict,
      status: info.status,
      failureKind: info.failureKind,
      authMatched: context.authMatched ?? false,
      rateLimited: context.rateLimited,
      infrastructureMatched: context.infrastructureMatched,
    }),
    ...(context.toolCalls !== undefined
      ? { toolCalls: context.toolCalls }
      : {}),
  };
}

/** The later changed-file count of the same ending. */
export function laneChangesEvent(
  ended: LaneEndedEvent,
  filesChanged: number | null,
): LaneChangesEvent {
  const { runKey, parentId, verdict, textLane, startedAt } = ended;
  return { runKey, parentId, verdict, textLane, startedAt, filesChanged };
}
