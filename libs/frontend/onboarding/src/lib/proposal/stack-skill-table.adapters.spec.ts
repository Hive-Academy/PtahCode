import type {
  SkillJudgeItem,
  SkillJudgeResult,
  SkillShEntry,
  StackSummaryItem,
} from '@ptah-extension/shared';
import {
  buildJudgeItemRows,
  buildJudgedStackCoverage,
  buildStackCoverage,
} from './stack-coverage';
import {
  toJudgedRowViews,
  toRecommendationCandidateViews,
  toRegistryCandidateView,
  toUnjudgedRowViews,
} from './stack-skill-table.adapters';

const angular: StackSummaryItem = {
  name: 'Angular',
  kind: 'framework',
  evidence: 'package.json lists Angular',
  sourcePhase: 'analysis',
};

function skill(skillId: string, installs: number): SkillShEntry {
  return {
    source: 'Acme/Tools',
    skillId,
    name: skillId,
    description: 'Registry description',
    installs,
    isInstalled: false,
  };
}

function judgeItem(
  itemId: string,
  changes: Partial<SkillJudgeItem> = {},
): SkillJudgeItem {
  return {
    itemId,
    item: angular,
    registry: 'matched',
    candidateIds: [],
    candidateAssessments: [],
    outcomes: [],
    judgedBy: 'decision',
    ...changes,
  };
}

describe('stack skill table adapters', () => {
  it('keeps chosen skills first, sorts the rest by installs and ID, and keeps evidence from filtered rows', () => {
    const candidates = [
      skill('Chosen', 2),
      skill('Rejected', 100),
      skill('Alternative', 100),
    ].map((entry) => ({
      candidateId: `acme/tools/${entry.skillId.toLowerCase()}`,
      selectionKey: `Acme/Tools/${entry.skillId}`,
      skill: { ...entry, id: `registry/${entry.skillId}` },
      deprecated: false,
    }));
    const [chosen, rejected] = candidates;
    const install = {
      verdict: 'install',
      candidateId: chosen.candidateId,
      stage: 'normal',
      reason: 'Matches this stack.',
    } as const;
    const judge: SkillJudgeResult = {
      method: 'mixed',
      counts: { decision: 1, normal: 1, notJudged: 0 },
      candidates,
      proposals: [],
      stages: [],
      items: [
        judgeItem('angular-1', {
          candidateIds: candidates.map(({ candidateId }) => candidateId),
          candidateAssessments: [
            {
              candidateId: rejected.candidateId,
              eligible: false,
              rejection: { stage: 'decision', reason: 'Overlaps.' },
            },
          ],
          outcomes: [
            install,
            {
              verdict: 'build',
              proposalId: 'local-style',
              stage: 'normal',
              reason: 'Add project rules.',
            },
          ],
          judgedBy: 'normal',
        }),
        judgeItem('nx-1', {
          item: { ...angular, name: 'Nx' },
          outcomes: [install],
        }),
      ],
    };
    const selected = new Map([['angular-1', new Set([rejected.candidateId])]]);
    const manual = skill('Manual', 120);
    const candidatesById = new Map(
      candidates.map((entry) => [entry.candidateId, entry]),
    );
    const rows = buildJudgeItemRows(
      judge,
      candidatesById,
      selected,
      new Map([['angular-1', [manual, rejected.skill]]]),
      new Map(),
      null,
    );
    const coverage = buildJudgedStackCoverage(judge, selected);
    const views = toJudgedRowViews(
      rows,
      [rows[0]],
      coverage,
      candidatesById,
      new Map([['acme/tools/manual', 'ACME/Tools/Manual']]),
    );

    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      itemId: 'angular-1',
      evidence: angular.evidence,
      verdicts: ['install', 'build'],
      proposalIds: ['local-style'],
      selectedCount: 1,
      coverage: 'covered',
      primary: {
        fullId: 'registry/Chosen',
        selectionKey: 'Acme/Tools/Chosen',
        covers: ['Angular', 'Nx'],
        reason: 'Normal model: Matches this stack.',
      },
    });
    expect(views[0].candidates.map((entry) => entry.name)).toEqual([
      'Chosen',
      'Manual',
      'Alternative',
      'Rejected',
    ]);
    expect(views[0].candidates[1]).toMatchObject({
      outcome: 'manual',
      selectionKey: 'ACME/Tools/Manual',
    });
    expect(views[0].candidates[3]).toMatchObject({
      outcome: 'rejected',
      stage: 'decision',
      reason: 'Decision model: Overlaps.',
    });
  });

  it('uses the pool for an Install outcome outside the item candidateIds', () => {
    const candidate = {
      candidateId: 'acme/tools/chosen',
      selectionKey: 'Acme/Tools/Chosen',
      skill: skill('Chosen', 2),
      deprecated: false,
    };
    const candidatesById = new Map([[candidate.candidateId, candidate]]);
    const judge: SkillJudgeResult = {
      method: 'decision',
      counts: { decision: 1, normal: 0, notJudged: 0 },
      candidates: [candidate],
      proposals: [],
      stages: [],
      items: [
        judgeItem('angular-1', {
          outcomes: [
            {
              verdict: 'install',
              candidateId: candidate.selectionKey,
              stage: 'decision',
              reason: 'Matches Angular.',
            },
          ],
        }),
      ],
    };
    const rows = buildJudgeItemRows(
      judge,
      candidatesById,
      new Map(),
      new Map(),
      new Map(),
      null,
    );
    expect(rows[0].candidates).toEqual([]);

    const [view] = toJudgedRowViews(rows, rows, [], candidatesById);
    expect(view.primary).toMatchObject({
      candidateId: candidate.candidateId,
      selectionKey: candidate.selectionKey,
      outcome: 'chosen',
      reason: 'Decision model: Matches Angular.',
      covers: ['Angular'],
    });
    expect(view.candidates).toEqual([view.primary]);
  });

  it('matches unjudged details by name and preserves failed searches even when covered', () => {
    const recommendations = [
      { skill: skill('Angular skill', 42), evidence: 'angular', score: 1 },
      {
        skill: skill('Other skill', 50),
        evidence: 'Angular workspace',
        score: 1,
      },
    ];
    const failures = [{ item: ' angular ', reason: 'Registry timeout' }];
    const coverage = buildStackCoverage(
      [angular],
      [],
      failures,
      recommendations,
      new Set(['Acme/Tools/Angular skill']),
    );
    expect(toUnjudgedRowViews(coverage, recommendations, failures)).toEqual([
      expect.objectContaining({
        itemId: 'framework:Angular',
        selectedCount: 1,
        totalCount: 1,
        coverage: 'covered',
        evidence: angular.evidence,
        originalSearchFailed: true,
        searchFailed: 'Registry timeout',
        candidates: [
          expect.objectContaining({ covers: ['Angular'], matchedByName: true }),
        ],
      }),
    ]);

    const teamBuilder = toRecommendationCandidateViews(recommendations);
    expect(teamBuilder.map(({ rawEvidence }) => rawEvidence)).toEqual([
      'Angular workspace',
      'angular',
    ]);
    expect(teamBuilder.every(({ matchedByName }) => !matchedByName)).toBe(true);
  });

  it('keeps case in fallback registry identity and rejects invalid links and install counts', () => {
    expect(
      toRegistryCandidateView({
        ...skill('Check', NaN),
        url: 'http://skills.sh/acme/tools/check',
      }),
    ).toMatchObject({
      candidateId: 'acme/tools/check',
      fullId: 'Acme/Tools/Check',
      selectionKey: 'Acme/Tools/Check',
      installs: null,
      url: null,
    });
  });
});
