import { type LaneCandidate, defaultLaneFacts } from '../ranking/candidate.types';
import type { CandidateScore } from '../ranking/score';
import type { BriefOption } from './brief.types';
import { optionOf, rankedWithChosen } from './brief-input';
import { spawnDoOf } from './do-args';

function lane(cli: LaneCandidate['cli']): LaneCandidate {
  return { kind: 'lane', id: cli, cli, family: cli, installed: true, facts: defaultLaneFacts(), disabled: false, limitState: 'unknown' };
}

function scored(candidate: LaneCandidate, model = 'some-model'): CandidateScore {
  return {
    candidate, model, provenance: 'reported', effort: 'high', score: 50, total: 50,
    cell: { kind: 'unknown' }, profileModel: model, noProfile: true,
  };
}

const noListing = { models: new Map() };

describe('optionOf effortSent without a model listing (PR #1684 review)', () => {
  it('uses the CLI fallback policy: cursor and opencode send no effort', () => {
    for (const cli of ['cursor', 'opencode'] as const) {
      expect(optionOf(lane(cli), scored(lane(cli)), 'high', noListing).effortSent).toBe(false);
    }
  });

  it('keeps fallback efforts a CLI accepts', () => {
    expect(optionOf(lane('codex'), scored(lane('codex')), 'high', noListing).effortSent).toBe(true);
  });
});

describe('spawn arguments with a Ptah fallback effort list', () => {
  it.each([
    ['antigravity', 'gemini-4-hydrogen-high', [], undefined],
    ['antigravity', 'gemini-4-hydrogen', [], 'high'],
    ['antigravity', 'gemini-4-hydrogen-high', ['high'], 'high'],
    ['codex', 'gemini-4-hydrogen-high', [], 'high'],
  ] as const)('uses the effort policy for %s/%s with efforts %j', (cli, model, supported, expectedEffort) => {
    const candidate = lane(cli);
    const gathered = { models: new Map([[candidate.id, {
      models: [{ id: model, provenance: 'reported', efforts: { provenance: 'ptah-fallback', supported, default: null } }],
    }]] as const) };
    const option = optionOf(candidate, scored(candidate, model), 'high', gathered);
    const action = spawnDoOf(option, {
      routeId: 'route-1', phaseId: 'implement', taskKind: 'implement', tier: 'opus', namedAccountParent: false,
    });
    expect(action).toEqual({
      tool: 'ptah_agent_spawn',
      args: {
        cli, model, taskKind: 'implement', route: { routeId: 'route-1', phaseId: 'implement' },
        ...(expectedEffort === undefined ? {} : { effort: expectedEffort }),
      },
    });
  });
});

describe('rankedWithChosen (PR #1684 review)', () => {
  const option = (id: LaneCandidate['cli'], total: number, model = 'm'): BriefOption => ({
    candidate: lane(id), model, laneDefault: false, effort: 'high', effortSent: true, total, n: 0,
  });

  it('re-sorts descending after an alternate model with a lower total replaces its row', () => {
    const ranked = rankedWithChosen(
      [option('codex', 70), option('grok', 65), option('kimi', 60)],
      option('codex', 62, 'alternate'),
    );
    expect(ranked.map((entry) => [entry.candidate.id, entry.total, entry.model])).toEqual([
      ['grok', 65, 'm'], ['codex', 62, 'alternate'], ['kimi', 60, 'm'],
    ]);
  });
});
