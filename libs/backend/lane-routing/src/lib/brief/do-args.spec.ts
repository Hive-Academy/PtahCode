import type { BriefOption } from './brief.types';
import { spawnDoOf } from './do-args';
import { REFERENCE_LANES } from './__fixtures__/reference-route';

const context = {
  routeId: 'route-1', phaseId: 'implement', taskKind: 'implement', tier: 'opus', namedAccountParent: false,
} as const;

function option(candidate: BriefOption['candidate'], extra: Partial<BriefOption> = {}): BriefOption {
  return { candidate, model: 'm-1', laneDefault: false, effort: 'high', effortSent: true, total: 60, n: 3, ...extra };
}

describe('spawnDoOf (R2)', () => {
  it('no modelTier on non-Claude system CLI cards (R2.5)', () => {
    expect(spawnDoOf(option(REFERENCE_LANES.codex), context)).toEqual({
      tool: 'ptah_agent_spawn',
      args: { cli: 'codex', model: 'm-1', effort: 'high', taskKind: 'implement', route: { routeId: 'route-1', phaseId: 'implement' } },
    });
  });

  it('sends modelTier and ptahCliId for a Ptah CLI agent', () => {
    expect(spawnDoOf(option(REFERENCE_LANES.anubis), context).args).toEqual({
      ptahCliId: 'anubis-code', model: 'm-1', modelTier: 'opus', effort: 'high', taskKind: 'implement',
      route: { routeId: 'route-1', phaseId: 'implement' },
    });
  });

  it('omits the lane-default model and an effort the lane does not take (R2.4)', () => {
    expect(spawnDoOf(option(REFERENCE_LANES.opencode, { model: 'lane-default', laneDefault: true, effortSent: false }), context).args)
      .toEqual({ cli: 'opencode', taskKind: 'implement', route: { routeId: 'route-1', phaseId: 'implement' } });
  });

  it('names a subagent by its type and tier, without a route (R2.2)', () => {
    expect(spawnDoOf(option({ kind: 'subagent', id: 'subagent:implement', phaseKind: 'implement', family: 'claude' }), context))
      .toEqual({ tool: 'Agent', args: { subagent_type: 'implement', model: 'opus' } });
    expect(spawnDoOf(option({ kind: 'subagent', id: 'subagent:backend-developer', role: 'backend-developer', family: 'claude' }), context))
      .toEqual({ tool: 'Agent', args: { subagent_type: 'backend-developer', model: 'opus' } });
  });

  it('starts a child session with model and effort only (R2.2)', () => {
    expect(spawnDoOf(option({ kind: 'child-session', id: 'child-session', family: 'claude' }), context))
      .toEqual({ tool: 'ptah_session_start', args: { model: 'm-1', effort: 'high' } });
  });

  it('omits model for a named-account parent, so the host never sees the guaranteed model-catalog-unavailable refusal', () => {
    expect(spawnDoOf(
      option({ kind: 'child-session', id: 'child-session', family: 'claude' }),
      { ...context, namedAccountParent: true },
    )).toEqual({ tool: 'ptah_session_start', args: { effort: 'high' } });
  });

  it('keeps sending model for an ambient parent (unchanged)', () => {
    expect(spawnDoOf(
      option({ kind: 'child-session', id: 'child-session', family: 'claude' }),
      { ...context, namedAccountParent: false },
    )).toEqual({ tool: 'ptah_session_start', args: { model: 'm-1', effort: 'high' } });
  });
});
