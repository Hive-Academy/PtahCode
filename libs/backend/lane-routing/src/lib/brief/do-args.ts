/**
 * Card `do`: the tool and the routing arguments to copy into its call (R2).
 * The agent adds only the phase prompt (and `branch` for a child session).
 */
import type { OutcomeTaskKind } from '@ptah-extension/shared';
import type { SpawnDo } from '../contracts/decision-brief.schema';
import type { ModelTier } from '../contracts/route-decide-result.schema';
import type { BriefOption } from './brief.types';

export interface SpawnDoContext {
  readonly routeId: string;
  readonly phaseId: string;
  readonly taskKind: OutcomeTaskKind;
  readonly tier: ModelTier;
}

export function spawnDoOf(option: BriefOption, context: SpawnDoContext): SpawnDo {
  const { candidate } = option;
  switch (candidate.kind) {
    case 'lane': {
      const ptahCli = candidate.cli === 'ptah-cli' && candidate.ptahCliId !== undefined;
      return {
        tool: 'ptah_agent_spawn',
        args: {
          ...(ptahCli ? { ptahCliId: candidate.ptahCliId } : { cli: candidate.cli }),
          ...(option.laneDefault ? {} : { model: option.model }),
          // Only Claude CLI and Ptah CLI spawns take a tier (R2.5).
          ...(candidate.cli === 'claude' || candidate.cli === 'ptah-cli'
            ? { modelTier: context.tier }
            : {}),
          ...(option.effortSent ? { effort: option.effort } : {}),
          taskKind: context.taskKind,
          route: { routeId: context.routeId, phaseId: context.phaseId },
        },
      };
    }
    case 'subagent':
      // Assumption A2: a phase-kind subagent (no role) is named by its phase kind,
      // which keeps `subagent:<type>` equal to the candidate id.
      return {
        tool: 'Agent',
        args: {
          subagent_type: candidate.role ?? candidate.phaseKind ?? candidate.id.replace(/^subagent:/, ''),
          model: context.tier,
        },
      };
    case 'child-session':
      // Assumption A5: `ptah_session_start` accepts `model` and `effort`.
      return {
        tool: 'ptah_session_start',
        args: {
          ...(option.laneDefault ? {} : { model: option.model }),
          ...(option.effortSent ? { effort: option.effort } : {}),
        },
      };
  }
}
