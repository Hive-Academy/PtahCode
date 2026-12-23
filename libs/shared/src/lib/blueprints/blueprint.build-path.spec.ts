import { ProjectStateSchema } from '../types/project-state.schemas';
import {
  isCostlyDecision,
  selectBuildPath,
} from '../types/project-state.build-path';
import { listSimpleViewTerms } from '../types/project-state.terms';
import { PROJECT_STATE_LIMITS } from '../types/project-state.types';
import type { ProjectFact, ProjectState } from '../types/project-state.types';
import { BlueprintSchema } from './blueprint.schemas';
import { buildBlueprintSeedState } from './blueprint.seed';
import type { BlueprintSeedInput } from './blueprint.seed';
import type { Blueprint, BlueprintDecision } from './blueprint.types';
import { NOT_ENOUGH_FACTS } from './build-path.suggestion';
import { B2B_SAAS_WORKSPACE_BLUEPRINT } from './data/b2b-saas-workspace.blueprint';
import {
  BUILD_PATH_DECISION,
  applyBuildPathSuggestion,
  buildPathDecisionFor,
} from './data/build-path.decision';
import { ONLINE_STORE_BLUEPRINT } from './data/online-store.blueprint';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

const NOW = '2026-12-22T10:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const ALL: readonly (readonly [string, Blueprint])[] = [
  PAID_COMMUNITY_BLUEPRINT,
  B2B_SAAS_WORKSPACE_BLUEPRINT,
  ONLINE_STORE_BLUEPRINT,
].map((blueprint) => [blueprint.id, blueprint] as const);

function seed(
  blueprint: Blueprint,
  input: Partial<BlueprintSeedInput> = {},
): ProjectState {
  const result = buildBlueprintSeedState(
    blueprint,
    { name: 'My project', ...input },
    NOW,
    () => ID,
  );
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
  return result.state;
}

function issuePaths(value: unknown): string[] {
  const parsed = BlueprintSchema.safeParse(value);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => issue.path.join('.'));
}

function buildPathIndex(blueprint: Blueprint): number {
  return blueprint.decisions.findIndex((item) => item.kind === 'build-path');
}

describe.each(ALL)('build path, risks and weeks: %s', (_id, blueprint) => {
  it('parses and has exactly one open-ended costly build-path decision', () => {
    expect(BlueprintSchema.safeParse(blueprint).success).toBe(true);
    const decisions = blueprint.decisions.filter(
      (item) => item.kind === 'build-path',
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].id).toBe('build-path');
    expect(decisions[0].expensive).toBe(true);
    expect(decisions[0].options.map((option) => option.id)).toEqual([
      'supabase',
      'convex',
      'custom',
    ]);
  });

  it('marks the examples, the read date and the estimates', () => {
    const decision = blueprint.decisions[buildPathIndex(blueprint)];
    expect(decision.explain).toMatch(/2026-12-22/);
    expect(decision.explain).toMatch(/estimate/i);
    for (const option of decision.options) {
      expect(option.costNow).toMatch(/estimate/i);
      expect(option.scoreNow).toBeGreaterThanOrEqual(1);
      expect(option.scoreLater).toBeLessThanOrEqual(5);
      for (const example of option.examples ?? []) {
        if (option.id !== 'custom') {
          expect(example.type).toContain('Example only. Check current terms.');
        }
      }
    }
    for (const id of ['supabase', 'convex']) {
      const profile = decision.options.find((o) => o.id === id)?.profile;
      expect(profile?.cost).toContain('Read 2026-12-22; check current terms.');
    }
  });

  it('says the custom path was not researched', () => {
    const custom = blueprint.decisions[buildPathIndex(blueprint)].options.find(
      (option) => option.id === 'custom',
    );
    expect(Object.values(custom?.profile ?? {}).join(' ')).toMatch(
      /Not researched/,
    );
  });

  it('carries 2 to 4 risks that point at real decisions and say estimate', () => {
    const risks = blueprint.risks ?? [];
    expect(risks.length).toBeGreaterThanOrEqual(2);
    expect(risks.length).toBeLessThanOrEqual(4);
    const decisionIds = new Set(blueprint.decisions.map((item) => item.id));
    for (const risk of risks) {
      expect(['time', 'money']).toContain(risk.kind);
      expect(decisionIds.has(risk.decisionId ?? '')).toBe(true);
      expect(risk.why).toMatch(/estimate/i);
      if (/tax|legal/i.test(`${risk.label} ${risk.why}`)) {
        expect(risk.why).toContain('Ptah gives no tax or legal advice');
      }
    }
    expect(risks.some((risk) => /tax/i.test(risk.label))).toBe(true);
  });

  it('stores roadmap weeks as numbers inside 1..52 that match the text', () => {
    for (const item of blueprint.roadmap) {
      expect(Number.isInteger(item.startWeek)).toBe(true);
      expect(Number.isInteger(item.endWeek)).toBe(true);
      expect(item.startWeek).toBeGreaterThanOrEqual(1);
      expect(item.endWeek).toBeLessThanOrEqual(52);
      expect(item.startWeek).toBeLessThanOrEqual(item.endWeek);
      const stated = /^Weeks? (\d+)(?: to (\d+))?$/.exec(item.weeks);
      if (stated !== null) {
        expect(item.startWeek).toBe(Number(stated[1]));
        expect(item.endWeek).toBe(Number(stated[2] ?? stated[1]));
      }
    }
  });

  it('has a roadmap item for each build path where the path changes the work', () => {
    for (const path of ['supabase', 'convex', 'custom'] as const) {
      expect(blueprint.roadmap.some((item) => item.paths?.includes(path))).toBe(
        true,
      );
    }
  });

  it('seeds a valid state with an open, costly build-path decision', () => {
    const state = seed(blueprint);
    expect(ProjectStateSchema.safeParse(state).success).toBe(true);
    expect(JSON.stringify(state).length).toBeLessThan(
      PROJECT_STATE_LIMITS.maxStateChars,
    );
    const decision = state.decisions.find((item) => item.kind === 'build-path');
    expect(decision).toMatchObject({
      id: 'build-path',
      status: 'open',
      source: 'blueprint',
      blocksStage: true,
    });
    expect(decision?.answer).toBeUndefined();
    expect(decision !== undefined && isCostlyDecision(decision)).toBe(true);
    expect(selectBuildPath(state)).toBeNull();
  });

  it('seeds risks that point at real decisions, source blueprint', () => {
    const state = seed(blueprint);
    const decisionIds = new Set(state.decisions.map((item) => item.id));
    expect(state.risks?.length).toBe(blueprint.risks?.length);
    for (const risk of state.risks ?? []) {
      expect(risk.source).toBe('blueprint');
      expect(decisionIds.has(risk.decisionId ?? '')).toBe(true);
    }
  });

  it('seeds roadmap weeks and paths, and no deadline', () => {
    const state = seed(blueprint);
    expect(state.deadline).toBeUndefined();
    for (const [index, item] of state.roadmap.entries()) {
      expect(item.startWeek).toBe(blueprint.roadmap[index].startWeek);
      expect(item.endWeek).toBe(blueprint.roadmap[index].endWeek);
      expect(item.paths).toEqual(blueprint.roadmap[index].paths);
    }
  });

  it('leaves no technical word of the Simple text missing from the glossary', () => {
    const missing = listSimpleViewTerms(seed(blueprint)).filter(
      (row) => row.where === 'missing',
    );
    expect(missing).toEqual([]);
  });

  it('marks a deadline the user gave as user', () => {
    expect(seed(blueprint, { deadlineWeeks: 12 }).deadline).toEqual({
      label: 'Launch in about 12 weeks',
      weeks: 12,
      source: 'user',
    });
    expect(seed(blueprint, { deadlineWeeks: 1 }).deadline?.label).toBe(
      'Launch in about 1 week',
    );
  });

  it('rejects a deadline that is not a whole number of weeks', () => {
    for (const deadlineWeeks of [0, -3, 2.5, 521, Number.NaN]) {
      const result = buildBlueprintSeedState(
        blueprint,
        { name: 'My project', deadlineWeeks },
        NOW,
        () => ID,
      );
      expect(result.kind).toBe('invalid');
      if (result.kind === 'invalid') {
        expect(result.issues[0].path).toBe('deadlineWeeks');
      }
    }
  });
});

describe('BlueprintSchema on the build path, risks and weeks', () => {
  const base = (): Blueprint => structuredClone(PAID_COMMUNITY_BLUEPRINT);

  it('rejects a blueprint with no build-path decision, or two', () => {
    const none = base();
    none.decisions = none.decisions.filter((item) => item.kind === undefined);
    expect(issuePaths(none)).toContain('decisions');
    const two = base();
    two.decisions.push({ ...structuredClone(two.decisions[0]), id: 'again' });
    expect(issuePaths(two)).toContain('decisions');
  });

  it('rejects a build-path option that is not a build path, and a cheap build path', () => {
    const bad = base();
    const index = buildPathIndex(bad);
    bad.decisions[index].options[0].id = 'ready-made';
    bad.decisions[index].expensive = false;
    expect(issuePaths(bad)).toEqual(
      expect.arrayContaining([
        `decisions.${index}.options.0.id`,
        `decisions.${index}.expensive`,
      ]),
    );
  });

  it('rejects examples outside the build-path decision', () => {
    const bad = base();
    const other = bad.decisions.findIndex((item) => item.kind === undefined);
    bad.decisions[other].options[0].examples = [{ name: 'X', type: 'Y' }];
    expect(issuePaths(bad)).toContain(`decisions.${other}.options.0.examples`);
  });

  it('rejects too few or too many risks, a bad kind and a dangling decision', () => {
    const few = base();
    few.risks = few.risks?.slice(0, 1);
    expect(issuePaths(few)).toContain('risks');
    const many = base();
    many.risks = [...(many.risks ?? []), ...(many.risks ?? [])];
    expect(issuePaths(many)).toContain('risks');
    const kind = base() as unknown as { risks: { kind: string }[] };
    kind.risks[0].kind = 'other';
    expect(issuePaths(kind)).toContain('risks.0.kind');
    const dangling = base();
    dangling.risks = dangling.risks?.map((risk, index) =>
      index === 1 ? { ...risk, decisionId: 'ghost' } : risk,
    );
    expect(issuePaths(dangling)).toContain('risks.1.decisionId.0');
  });

  it('accepts a blueprint without risks', () => {
    const none = base();
    delete none.risks;
    expect(BlueprintSchema.safeParse(none).success).toBe(true);
  });

  it('rejects weeks that are missing or outside 1..52', () => {
    const bad = base() as unknown as {
      roadmap: { startWeek?: number; endWeek?: number }[];
    };
    delete bad.roadmap[0].startWeek;
    bad.roadmap[1].startWeek = 0;
    bad.roadmap[2].endWeek = 53;
    expect(issuePaths(bad)).toEqual([
      'roadmap.0.startWeek',
      'roadmap.1.startWeek',
      'roadmap.2.endWeek',
    ]);
  });

  it('rejects reversed weeks and weeks that differ from the text', () => {
    const bad = base();
    bad.roadmap[3].startWeek = 9;
    bad.roadmap[3].endWeek = 8;
    bad.roadmap[4].endWeek = 6;
    expect(issuePaths(bad)).toEqual(
      expect.arrayContaining(['roadmap.3.endWeek', 'roadmap.4.startWeek']),
    );
  });

  it('rejects an unknown build path in a roadmap item', () => {
    const bad = base() as unknown as {
      roadmap: { paths?: string[] }[];
    };
    bad.roadmap[0].paths = ['ready-made'];
    expect(issuePaths(bad)).toContain('roadmap.0.paths.0');
  });
});

describe('buildPathDecisionFor', () => {
  const input = { affects: ['a'], mistakes: ['One.'], ask: 'Ask.' };
  const recommendedIds = (decision: BlueprintDecision): string[] =>
    decision.options
      .filter((option) => option.recommended === true)
      .map((option) => option.id);

  it('keeps the shared constant unchanged and recommends nothing by itself', () => {
    const before = JSON.stringify(BUILD_PATH_DECISION);
    const decision = buildPathDecisionFor(input);
    expect(JSON.stringify(BUILD_PATH_DECISION)).toBe(before);
    expect(recommendedIds(decision)).toEqual([]);
    expect(decision.simple.why).toBeUndefined();
    expect(decision.learn?.mistakes).toEqual(['One.']);
    expect(decision.learn?.ask).toBe('Ask.');
  });

  it('marks the suggested option and says why in plain words', () => {
    const decision = buildPathDecisionFor({
      ...input,
      suggestion: {
        status: 'suggested',
        path: 'convex',
        because: ['You said your team writes only TypeScript: Convex fits.'],
        missing: ['budget'],
      },
    });
    expect(recommendedIds(decision)).toEqual(['convex']);
    expect(decision.simple.why).toContain('Ptah suggests Convex');
    expect(decision.simple.why).toContain('not an answer');
    expect(decision.simple.why).toContain('only TypeScript');
    expect(decision.simple.why).toContain('Still missing: budget.');
  });

  it('recommends nothing and says what is missing when there is no suggestion', () => {
    const decision = buildPathDecisionFor({
      ...input,
      suggestion: {
        status: 'not-enough-facts',
        because: [],
        missing: ['expected scale', 'budget'],
        note: NOT_ENOUGH_FACTS,
      },
    });
    expect(recommendedIds(decision)).toEqual([]);
    expect(decision.simple.why).toBe(
      'Not enough facts yet to suggest a path. Pick one of the three paths. Still missing: expected scale; budget.',
    );
  });

  it('keeps the tie note after the opening sentence', () => {
    const why = applyBuildPathSuggestion(buildPathDecisionFor(input), {
      status: 'not-enough-facts',
      because: [],
      missing: [],
      note: 'No clear leader among the three paths.',
    }).simple.why;
    expect(why).toBe(
      'Not enough facts yet to suggest a path. Pick one of the three paths. No clear leader among the three paths.',
    );
  });

  it('clears an earlier recommendation before it applies a new one', () => {
    const first = applyBuildPathSuggestion(buildPathDecisionFor(input), {
      status: 'suggested',
      path: 'supabase',
      because: [],
      missing: [],
    });
    const second = applyBuildPathSuggestion(first, {
      status: 'not-enough-facts',
      because: [],
      missing: [],
      note: NOT_ENOUGH_FACTS,
    });
    expect(recommendedIds(first)).toEqual(['supabase']);
    expect(recommendedIds(second)).toEqual([]);
  });
});

describe.each(ALL)(
  'build-path suggestion in the seed: %s',
  (_id, blueprint) => {
    const FACTS: ProjectFact[] = [
      { id: 'team', label: 'Team', value: 'yes', source: 'user' },
      { id: 'live', label: 'Live', value: 'yes', source: 'user' },
      { id: 'scale', label: 'Scale', value: '200', source: 'user' },
    ];
    const optionsOf = (state: ProjectState) =>
      state.decisions.find((item) => item.kind === 'build-path')?.options ?? [];

    it('carries no recommended option in the data file', () => {
      const decision = blueprint.decisions[buildPathIndex(blueprint)];
      expect(decision.options.some((option) => option.recommended)).toBe(false);
      expect(decision.simple.why).toBeUndefined();
    });

    it('recommends nothing and says what is missing when no facts are known', () => {
      const state = seed(blueprint);
      expect(optionsOf(state).some((option) => option.recommended)).toBe(false);
      const decision = state.decisions.find(
        (item) => item.kind === 'build-path',
      );
      expect(decision?.simple?.why).toMatch(
        /^Not enough facts yet to suggest a path\. Pick one of the three paths\. Still missing: /,
      );
    });

    it('recommends the suggested path when the facts are known, and still leaves it open', () => {
      const state = seed(blueprint, { facts: FACTS });
      const recommended = optionsOf(state).filter(
        (option) => option.recommended,
      );
      expect(recommended.map((option) => option.id)).toEqual(['convex']);
      const decision = state.decisions.find(
        (item) => item.kind === 'build-path',
      );
      expect(decision?.simple?.why).toContain('Ptah suggests Convex');
      expect(decision?.simple?.why).toContain('only TypeScript');
      expect(decision?.status).toBe('open');
      expect(decision?.answer).toBeUndefined();
      expect(ProjectStateSchema.safeParse(state).success).toBe(true);
    });

    it('keeps scale gap prose out of scoring', () => {
      const withoutScale = FACTS.filter((fact) => fact.id !== 'scale');
      const open = seed(blueprint, { facts: withoutScale });
      expect(optionsOf(open).some((option) => option.recommended)).toBe(false);
      const answered = seed(blueprint, {
        facts: withoutScale,
        gapAnswers: { scale: '200 people' },
      });
      expect(
        optionsOf(answered)
          .filter((option) => option.recommended)
          .map((option) => option.id),
      ).toEqual([]);
    });

    it('ignores unknown facts, so they never count as a no', () => {
      const state = seed(blueprint, {
        unknown: [
          { id: 'team', label: 'Team' },
          { id: 'live', label: 'Live' },
          { id: 'scale', label: 'Scale' },
        ],
      });
      expect(optionsOf(state).some((option) => option.recommended)).toBe(false);
    });
  },
);
