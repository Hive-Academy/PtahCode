import 'reflect-metadata';
/**
 * Schema compatibility of the Decision Brief with the tools its cards name
 * (TASK_2026_2404_442d R2.1, R2.2, R11.3): the agent copies `do.args` and
 * `report` and adds only the phase prompt, branch, target and paths.
 */
import { OutcomeReportArgsSchema } from '@ptah-extension/lane-outcomes';
import type { BriefCard, SpawnDo } from '@ptah-extension/lane-routing';
import { referenceRouteBrief } from '@ptah-extension/lane-routing/testing';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';
import { SessionStartArgsSchema } from './session-tool-args.schema';

const brief = referenceRouteBrief();
const chosen = brief.phases.filter((card) => card.status === 'chosen');

function laneDos(cards: readonly BriefCard[]): { phase: string; spawn: SpawnDo }[] {
  return cards.flatMap((card) => [
    ...(card.do === null ? [] : [{ phase: card.phase, spawn: card.do }]),
    ...card.fallbacks.map((fallback) => ({ phase: card.phase, spawn: fallback.do })),
  ]).filter(({ spawn }) => spawn.tool === 'ptah_agent_spawn');
}

describe('Decision Brief schema compatibility', () => {
  it('feeds every lane card and lane fallback to ptah_agent_spawn with only a task added (R2.1)', () => {
    const lanes = laneDos(brief.phases);
    expect(lanes.length).toBeGreaterThan(0);
    expect(brief.phases.some((card) => card.fallbacks.some((f) => f.do.tool === 'ptah_agent_spawn')))
      .toBe(true);
    for (const { phase, spawn } of lanes) {
      const parsed = AgentSpawnArgsSchema.safeParse({ ...spawn.args, task: 'x' });
      expect({ phase, success: parsed.success, error: parsed.error?.message })
        .toEqual({ phase, success: true, error: undefined });
    }
  });

  it('feeds a child-session card to ptah_session_start with task and branch added (R2.2)', () => {
    const spawn: SpawnDo = { tool: 'ptah_session_start', args: { model: 'gpt-5', effort: 'high' } };
    const card: BriefCard = { ...chosen[0], do: spawn };
    if (card.do?.tool !== 'ptah_session_start') throw new Error('child-session card expected');
    expect(SessionStartArgsSchema.safeParse({ ...card.do.args, task: 'x', branch: 'feat/x' }).success)
      .toBe(true);
    expect(card.do.args).not.toHaveProperty('route');
  });

  it('names a non-lane subagent without a route (R2.2)', () => {
    for (const card of brief.phases) {
      for (const spawn of [card.do, ...card.fallbacks.map((f) => f.do)]) {
        if (spawn !== null && spawn.tool !== 'ptah_agent_spawn') {
          expect(spawn.args).not.toHaveProperty('route');
        }
      }
    }
  });

  it('feeds every chosen card report to ptah_outcome_report (R11.3)', () => {
    expect(chosen.length).toBeGreaterThan(0);
    for (const card of chosen) {
      expect(card.report).toBeDefined();
      const args = card.report?.kind === 'review'
        ? { ...card.report, target: { agentId: 'a' }, verdict: 'approved' }
        : { ...card.report, target: { agentId: 'a' }, paths: ['x.md'] };
      const parsed = OutcomeReportArgsSchema.safeParse(args);
      expect({ phase: card.phase, success: parsed.success, error: parsed.error?.message })
        .toEqual({ phase: card.phase, success: true, error: undefined });
    }
  });
});
