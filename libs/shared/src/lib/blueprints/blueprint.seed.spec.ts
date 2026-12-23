import { isCostlyDecision } from '../types/project-state.build-path';
import { ProjectStateSchema } from '../types/project-state.schemas';
import { listSimpleViewTerms } from '../types/project-state.terms';
import { PROJECT_STATE_LIMITS } from '../types/project-state.types';
import type { ProjectFact, ProjectState } from '../types/project-state.types';
import { buildBlueprintSeedState } from './blueprint.seed';
import type { BlueprintSeedInput } from './blueprint.seed';
import type { Blueprint } from './blueprint.types';
import { B2B_SAAS_WORKSPACE_BLUEPRINT } from './data/b2b-saas-workspace.blueprint';
import { ONLINE_STORE_BLUEPRINT } from './data/online-store.blueprint';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

const NOW = '2026-12-22T10:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const ALL: readonly Blueprint[] = [
  PAID_COMMUNITY_BLUEPRINT,
  B2B_SAAS_WORKSPACE_BLUEPRINT,
  ONLINE_STORE_BLUEPRINT,
];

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
  if (result.kind !== 'ok') {
    throw new Error(JSON.stringify(result.issues));
  }
  return result.state;
}

describe.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
  'buildBlueprintSeedState: %s',
  (_id, blueprint) => {
    it('answers the deadline gap from the supplied weeks', () => {
      const state = seed(blueprint, { deadlineWeeks: 12 });
      expect(state.questions.find((q) => q.id === 'deadline')).toMatchObject({
        answer: '12 weeks',
        source: 'user',
      });
    });

    it('uses deadlineWeeks for a conflicting gap answer', () => {
      const state = seed(blueprint, {
        deadlineWeeks: 1,
        gapAnswers: { deadline: '12 weeks' },
      });
      expect(state.deadline?.weeks).toBe(1);
      expect(
        state.questions.find((question) => question.id === 'deadline'),
      ).toMatchObject({
        answer: '1 week',
        source: 'user',
      });
    });

    it('seeds a state that passes ProjectStateSchema and fits the size limit', () => {
      const state = seed(blueprint);
      expect(ProjectStateSchema.safeParse(state).success).toBe(true);
      expect(JSON.stringify(state).length).toBeLessThan(
        PROJECT_STATE_LIMITS.maxStateChars,
      );
      expect(state.blueprint).toEqual({
        id: blueprint.id,
        version: blueprint.version,
        status: 'draft',
        estimateNote: blueprint.provenance.estimateNote,
      });
      expect(state.stateId).toBe(ID);
      expect(state.gate).toEqual({ briefConfirmed: true, created: false });
    });

    it('leaves the Simple view with no technical word missing from the glossary', () => {
      const missing = listSimpleViewTerms(seed(blueprint)).filter(
        (row) => row.where === 'missing',
      );
      expect(missing).toEqual([]);
    });

    it('gives every option with technical wording a plain Simple label and meaning', () => {
      const jargon =
        /\b(tables?|rows?|schema|postgres|api|row-level|tenants?|deploy|relational|object storage|chargebacks?|merchant-of-record)\b/i;
      const technical = seed(blueprint).decisions.flatMap((decision) =>
        decision.options
          .filter(
            (option) =>
              option.simple === undefined &&
              jargon.test(`${option.label} ${option.description}`),
          )
          .map((option) => `${decision.id}/${option.id}`),
      );
      expect(technical).toEqual([]);
      const plain = seed(blueprint).decisions.flatMap((decision) =>
        decision.options
          .filter(
            (option) =>
              option.simple !== undefined &&
              jargon.test(`${option.simple.label} ${option.simple.meaning}`),
          )
          .map((option) => `${decision.id}/${option.id}`),
      );
      expect(plain).toEqual([]);
    });

    it('keeps every decision open, so no costly decision is answered', () => {
      const state = seed(blueprint);
      expect(state.decisions.length).toBe(blueprint.decisions.length);
      const costly = state.decisions.filter(isCostlyDecision);
      expect(costly.length).toBeGreaterThan(0);
      for (const decision of state.decisions) {
        expect(decision.status).toBe('open');
        expect(decision.answer).toBeUndefined();
      }
    });

    it('marks everything the blueprint supplies with source blueprint', () => {
      const state = seed(blueprint);
      const sources = [
        ...state.parts.map((part) => part.source),
        ...state.decisions.map((decision) => decision.source),
        ...state.groups.map((group) => group.source),
        ...(state.features ?? []).map((feature) => feature.source),
        ...state.questions.map((question) => question.source),
      ];
      expect(new Set(sources)).toEqual(new Set(['blueprint']));
    });

    it('turns every optional feature off and hides only their parts', () => {
      const state = seed(blueprint);
      const optional = blueprint.features.filter((f) => f.kind === 'optional');
      for (const feature of optional) {
        const seeded = state.features?.find((item) => item.id === feature.id);
        expect(seeded?.included).toBe(false);
        for (const partId of feature.partIds) {
          expect(state.parts.find((p) => p.id === partId)?.included).toBe(
            false,
          );
        }
      }
      const core = blueprint.features.filter((f) => f.kind === 'core');
      for (const feature of core) {
        for (const partId of feature.partIds) {
          expect(state.parts.find((p) => p.id === partId)?.included).toBe(true);
        }
      }
    });

    it('respects the feature choices of the user', () => {
      const feature = blueprint.features.find((f) => f.kind === 'optional');
      if (feature === undefined) throw new Error('no optional feature');
      const state = seed(blueprint, {
        featureChoices: { [feature.id]: true },
      });
      const seeded = state.features?.find((item) => item.id === feature.id);
      expect(seeded).toMatchObject({ included: true, source: 'user' });
      for (const partId of feature.partIds) {
        expect(state.parts.find((p) => p.id === partId)?.included).toBe(true);
      }
    });

    it('carries cross-cutting concerns, scope and a glossary-ready state', () => {
      const state = seed(blueprint);
      expect(state.crossCutting?.length).toBe(blueprint.crossCutting.length);
      expect(state.scope?.v1.length).toBeGreaterThan(0);
      expect(state.entities?.length).toBe(blueprint.entities.length);
    });
  },
);

describe('buildBlueprintSeedState inputs', () => {
  const blueprint = PAID_COMMUNITY_BLUEPRINT;

  it('records the name as the title and as a user fact', () => {
    const state = seed(blueprint, { name: '  Club House  ' });
    expect(state.title).toBe('Club House');
    expect(state.facts).toContainEqual({
      id: 'name',
      label: 'Project name',
      value: 'Club House',
      source: 'user',
    });
  });

  it('keeps the facts and unknown items from the start screen', () => {
    const state = seed(blueprint, {
      facts: [{ id: 'what', label: 'What', value: 'A club', source: 'text' }],
      unknown: [{ id: 'audience', label: 'Who it is for', why: 'Not said' }],
    });
    expect(state.facts.map((fact) => fact.id)).toEqual([
      'what',
      'name',
      'audience',
    ]);
    expect(state.facts[2]).toMatchObject({ value: null, source: 'unknown' });
  });

  it('keeps blueprint groups the user kept and adds the ones the user typed', () => {
    const state = seed(blueprint, { groups: ['members', 'Sponsors'] });
    expect(state.groups).toEqual([
      expect.objectContaining({ id: 'members', source: 'blueprint' }),
      { id: 'user-sponsors', label: 'Sponsors', source: 'user' },
    ]);
    expect(
      (state.journeys ?? []).every((journey) =>
        journey.id.startsWith('members-'),
      ),
    ).toBe(true);
  });

  it('turns unanswered gaps into open questions and answered ones into user answers', () => {
    const state = seed(blueprint, {
      gapAnswers: { countries: ['Egypt', ' ', 'Germany'], scale: ' ' },
    });
    const byId = new Map(state.questions.map((q) => [q.id, q]));
    expect(byId.get('countries')).toMatchObject({
      answer: 'Egypt, Germany',
      source: 'user',
    });
    expect(byId.get('scale')).toMatchObject({
      answer: null,
      source: 'blueprint',
    });
    expect(byId.has('name')).toBe(false);
    expect(byId.has('groups')).toBe(false);
    expect(byId.has('features')).toBe(false);
  });

  it('rejects an empty name and ids that are not in the blueprint', () => {
    const result = buildBlueprintSeedState(
      blueprint,
      {
        name: '   ',
        featureChoices: { ghost: true },
        gapAnswers: { ghost: 'x' },
      },
      NOW,
      () => ID,
    );
    expect(result).toEqual({
      kind: 'invalid',
      issues: [
        { path: 'name', message: 'a project name is required' },
        { path: 'featureChoices.ghost', message: 'unknown id "ghost"' },
        { path: 'gapAnswers.ghost', message: 'unknown id "ghost"' },
      ],
    });
  });

  it('does not change the blueprint it was given', () => {
    const before = JSON.stringify(blueprint);
    seed(blueprint, { featureChoices: { courses: true } });
    expect(JSON.stringify(blueprint)).toBe(before);
  });
});

describe('buildBlueprintSeedState: build path', () => {
  const blueprint = PAID_COMMUNITY_BLUEPRINT;
  const leaningConvex: ProjectFact[] = [
    {
      id: 'relational-data',
      label: 'Data',
      value: 'no',
      quote: 'no',
      source: 'text',
    },
    {
      id: 'live-screens',
      label: 'Live',
      value: 'yes',
      quote: 'yes',
      source: 'text',
    },
    {
      id: 'team',
      label: 'Team',
      value: 'yes',
      quote: 'yes',
      source: 'text',
    },
  ];

  function buildPath(state: ProjectState) {
    const found = state.decisions.find((item) => item.kind === 'build-path');
    if (found === undefined) throw new Error('no build-path decision');
    return found;
  }

  function recommendedIds(state: ProjectState): string[] {
    return buildPath(state)
      .options.filter((option) => option.recommended === true)
      .map((option) => option.id);
  }

  it('uses the complete extracted quote when the model shortens a refusal', () => {
    const decision = buildPath(
      seed(blueprint, {
        facts: [
          ...leaningConvex,
          {
            id: 'preferences',
            label: 'Preference',
            source: 'text',
            value: 'Convex',
            quote: 'Avoid Convex',
          },
        ],
      }),
    );
    expect(decision).toEqual(
      buildPath(seed(blueprint, { facts: leaningConvex })),
    );
    expect(JSON.stringify(decision)).not.toContain('You named Convex');
  });

  it('ignores a platform appearing only in the project name', () => {
    const state = seed(blueprint, { name: 'Convex Hull Club' });
    expect(buildPath(state).simple?.why).not.toContain('Convex');
  });

  it('suggests a path from the facts when the user named no platform', () => {
    const state = seed(blueprint, { facts: leaningConvex });
    expect(recommendedIds(state)).toEqual(['convex']);
  });

  it.each(['Maybe Supabase', 'Use Supabase and Convex'])(
    'keeps the independent scoring lead for "%s"',
    (quote) => {
      const state = seed(blueprint, {
        facts: [
          ...leaningConvex,
          {
            id: 'platform',
            label: 'Platform',
            value: quote,
            source: 'text',
            quote,
          },
        ],
      });
      expect(recommendedIds(state)).toEqual(['convex']);
      expect(buildPath(state).simple?.why).toContain('Ptah suggests Convex');
    },
  );

  it.each([
    ['Supabase', ' supabase.com '],
    ['Convex', ' CONVEX.dev '],
  ])('recommends no other path than the %s the user named', (label, said) => {
    const state = seed(blueprint, {
      facts: [
        ...leaningConvex,
        {
          id: 'platform',
          label: 'Platform',
          value: said,
          source: 'text',
          quote: said,
        },
      ],
    });
    expect(recommendedIds(state)).toEqual([]);
    expect(buildPath(state).simple?.why).toContain(`You named ${label}`);
    expect(buildPath(state).simple?.why).not.toContain('Ptah suggests');
    expect(buildPath(state).status).toBe('open');
  });
});

describe('buildBlueprintSeedState: user group ids', () => {
  const shared = 'A very long group label for the people who pay us ';
  const labels = [
    `${shared}in Europe`,
    `${shared}in Africa`,
    `${shared}in Asia`,
  ];

  it('keeps every generated group id within the id bound, and every id unique', () => {
    const state = seed(PAID_COMMUNITY_BLUEPRINT, { groups: labels });
    const ids = state.groups.map((group) => group.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(PROJECT_STATE_LIMITS.maxId);
    }
  });

  it('seeds a valid state when two labels share their first 60 characters', () => {
    const result = buildBlueprintSeedState(
      PAID_COMMUNITY_BLUEPRINT,
      { name: 'My project', groups: labels },
      NOW,
      () => ID,
    );
    expect(result.kind).toBe('ok');
  });
});
