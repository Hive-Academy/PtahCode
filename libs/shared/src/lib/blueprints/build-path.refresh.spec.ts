import { randomUUID } from 'node:crypto';

import { ProjectStateSchema } from '../types/project-state.schemas';
import type {
  ProjectDecision,
  ProjectFact,
  ProjectState,
} from '../types/project-state.types';
import { buildBlueprintSeedState } from './blueprint.seed';
import { refreshBuildPathSuggestion } from './build-path.refresh';
import { refreshBuildPathSuggestionForState } from './build-path.refresh.blueprint';
import { NOT_ENOUGH_FACTS } from './build-path.suggestion';
import { BUILD_PATH_DECISION } from './data/build-path.decision';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

const NOW = '2026-12-22T10:00:00.000Z';

function fact(id: string, value: string | null): ProjectFact {
  return {
    id,
    label: id,
    value,
    source: value === null ? 'unknown' : 'user',
  };
}

/** Three known signals: relational data, expected scale and budget. */
const THREE_SIGNALS: ProjectFact[] = [
  fact(
    'preferences',
    'We know SQL well and want plain Postgres, with reports for the finance team.',
  ),
  fact('scale', 'About 2,000 members in the first year'),
  fact('budget', 'Our budget is tight'),
];

function openDecision(patch: Partial<ProjectDecision> = {}): ProjectDecision {
  return {
    id: 'build-path',
    kind: 'build-path',
    title: BUILD_PATH_DECISION.title,
    explain: BUILD_PATH_DECISION.explain,
    expensive: true,
    affects: [],
    options: structuredClone(BUILD_PATH_DECISION.options),
    status: 'open',
    source: 'agent',
    ...patch,
  };
}

/** A state of a project that started from the user's own text. */
function ownText(
  facts: ProjectFact[],
  decisions: ProjectDecision[] = [openDecision()],
): ProjectState {
  return ProjectStateSchema.parse({
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 2,
    updatedAt: NOW,
    stage: { index: 1, total: 4, label: 'Understanding your idea' },
    status: 'working',
    facts,
    groups: [],
    parts: [],
    decisions,
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  });
}

function buildPath(state: ProjectState): ProjectDecision {
  const found = state.decisions.find((item) => item.id === 'build-path');
  if (found === undefined) throw new Error('no build-path decision');
  return found;
}

function recommended(state: ProjectState): string[] {
  return buildPath(state)
    .options.filter((option) => option.recommended === true)
    .map((option) => option.id);
}

describe('refreshBuildPathSuggestion: own-text project', () => {
  it('marks exactly one option and cites the facts when 3 or more signals are known', () => {
    const next = refreshBuildPathSuggestion(ownText(THREE_SIGNALS));
    expect(recommended(next)).toEqual(['supabase']);
    const why = buildPath(next).simple?.why ?? '';
    expect(why).toContain('Ptah suggests Supabase');
    expect(why).toContain('relational or needs reports');
    expect(why).toContain('budget is tight');
    expect(buildPath(next).status).toBe('open');
    expect(buildPath(next).answer).toBeUndefined();
  });

  it('marks no option and says "Not enough facts yet" with fewer than 3 known signals', () => {
    const state = ownText([
      fact('preferences', 'We want plain Postgres and reports.'),
      fact('budget', 'Our budget is tight'),
    ]);
    const next = refreshBuildPathSuggestion(state);
    expect(recommended(next)).toEqual([]);
    expect(buildPath(next).simple?.why).toContain(NOT_ENOUGH_FACTS);
    expect(buildPath(next).simple?.why).toContain('Still missing');
  });

  it.each([
    ['I already have a Convex account and want to use it.', NOT_ENOUGH_FACTS],
    ['I already have Convex and want to use it.', 'You named Convex'],
  ])('refreshes a platform mention conservatively: %s', (value, expected) => {
    const state = ownText([...THREE_SIGNALS, fact('preferences-2', value)]);
    const next = refreshBuildPathSuggestion(state);
    expect(recommended(next)).toEqual([]);
    expect(buildPath(next).simple?.why).toContain(expected);
    expect(buildPath(next).status).toBe('open');
    expect(buildPath(next).answer).toBeUndefined();
  });

  it('clears an earlier suggestion for another path when the facts later name a platform', () => {
    const first = refreshBuildPathSuggestion(ownText(THREE_SIGNALS));
    expect(recommended(first)).toEqual(['supabase']);
    const later = refreshBuildPathSuggestion({
      ...first,
      facts: [
        ...THREE_SIGNALS,
        {
          ...fact('platform', 'I want to use Convex'),
          source: 'text',
          quote: 'I want to use Convex',
        },
      ],
    });
    expect(recommended(later)).toEqual([]);
    expect(buildPath(later).simple?.why).toContain('You named Convex');
    expect(buildPath(later).simple?.why).not.toContain('Ptah suggests');
  });

  it('keeps the agent recommendation and text when they follow the named platform', () => {
    const decision = openDecision({
      simple: {
        what: 'w',
        meaning: 'm',
        why: 'I recommend Convex, because it is the one you asked for.',
      },
    });
    decision.options = decision.options.map((option) =>
      option.id === 'convex' ? { ...option, recommended: true } : option,
    );
    const state = ownText(
      [
        {
          ...fact('platform', 'Use Convex please'),
          source: 'text',
          quote: 'Use Convex please',
        },
      ],
      [decision],
    );
    expect(refreshBuildPathSuggestion(state)).toBe(state);
  });

  it('clears a recommendation on another path than the one the user named', () => {
    const decision = openDecision();
    decision.options = decision.options.map((option) =>
      option.id === 'custom' ? { ...option, recommended: true } : option,
    );
    const next = refreshBuildPathSuggestion(
      ownText([fact('platform', 'Supabase for sure')], [decision]),
    );
    expect(recommended(next)).toEqual([]);
  });

  it('does not touch a decision that is not of kind build-path, whatever its id', () => {
    const lookalike = openDecision({ kind: undefined });
    lookalike.options = lookalike.options.map(
      ({ examples: _examples, ...option }) => option,
    );
    const state = ownText(THREE_SIGNALS, [lookalike]);
    expect(refreshBuildPathSuggestion(state)).toBe(state);
  });

  it('refreshes a build-path decision whose id is not build-path', () => {
    const next = refreshBuildPathSuggestion(
      ownText(THREE_SIGNALS, [openDecision({ id: 'how-to-build' })]),
    );
    const found = next.decisions.find((item) => item.id === 'how-to-build');
    expect(
      found?.options.filter((option) => option.recommended === true),
    ).toHaveLength(1);
  });

  it('clears a recommendation the facts do not support', () => {
    const decision = openDecision();
    decision.options = decision.options.map((option) =>
      option.id === 'convex' ? { ...option, recommended: true } : option,
    );
    const next = refreshBuildPathSuggestion(ownText([], [decision]));
    expect(recommended(next)).toEqual([]);
  });

  it('follows the facts when they change', () => {
    const first = refreshBuildPathSuggestion(ownText(THREE_SIGNALS));
    const fewer = refreshBuildPathSuggestion({
      ...first,
      facts: THREE_SIGNALS.slice(0, 1),
    });
    expect(recommended(first)).toEqual(['supabase']);
    expect(recommended(fewer)).toEqual([]);
  });

  it.each([
    ['decided', { status: 'decided', answer: 'custom' }],
    ['deferred', { status: 'deferred' }],
    ['user-set', { source: 'user' }],
  ] as const)('leaves a %s decision unchanged', (_name, patch) => {
    const state = ownText(THREE_SIGNALS, [openDecision(patch)]);
    expect(refreshBuildPathSuggestion(state)).toBe(state);
  });

  it('is idempotent', () => {
    const once = refreshBuildPathSuggestion(ownText(THREE_SIGNALS));
    const twice = refreshBuildPathSuggestion(once);
    expect(twice).toBe(once);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  it('returns the same state when there is no build-path decision, and creates none', () => {
    const state = ownText(THREE_SIGNALS, []);
    expect(refreshBuildPathSuggestion(state)).toBe(state);
  });

  it('never changes facts or other decisions', () => {
    const hosting: ProjectDecision = {
      ...openDecision({ id: 'hosting' }),
      kind: undefined,
      options: openDecision().options.map(
        ({ examples: _examples, ...option }) => option,
      ),
    };
    const state = ownText(THREE_SIGNALS, [openDecision(), hosting]);
    const next = refreshBuildPathSuggestion(state);
    expect(next.facts).toEqual(state.facts);
    expect(next.decisions[1]).toEqual(hosting);
  });
});

describe('refreshBuildPathSuggestionForState: blueprint project', () => {
  /**
   * Three signals known (existing systems, scale, budget). Without the
   * blueprint needs the rule finds no clear leader; with them it suggests
   * Supabase, so the two sides of the refresh differ.
   */
  const FACTS: ProjectFact[] = [
    fact('existing', 'We have no existing system to connect'),
    fact('scale', 'About 2,000 members in the first year'),
    fact('budget', 'Our budget is tight'),
  ];

  function seeded(): ProjectState {
    const result = buildBlueprintSeedState(
      PAID_COMMUNITY_BLUEPRINT,
      { name: 'My project', facts: FACTS },
      NOW,
      randomUUID,
    );
    if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
    return result.state;
  }

  /** The seeded state as an agent could leave it: suggestion text and mark gone. */
  function stripped(state: ProjectState): ProjectState {
    return {
      ...state,
      decisions: state.decisions.map((item) =>
        item.kind === 'build-path'
          ? {
              ...item,
              options: item.options.map(
                ({ recommended: _gone, ...option }) => option,
              ),
              simple: {
                what: item.title,
                meaning: item.explain,
                ...item.simple,
                why: '',
              },
            }
          : item,
      ),
    };
  }

  it('seeds a suggestion, so the refresh below has something to restore', () => {
    expect(recommended(seeded())).toEqual(['supabase']);
  });

  it('restores the seed result on a stripped state, and stays stable on a second call', () => {
    const state = seeded();
    const once = refreshBuildPathSuggestionForState(stripped(state));
    expect(once.decisions).toEqual(state.decisions);
    expect(refreshBuildPathSuggestionForState(once)).toBe(once);
  });

  it('reads the blueprint needs: the refresh without them gives another result', () => {
    const state = seeded();
    expect(recommended(refreshBuildPathSuggestion(state))).toEqual([]);
    expect(recommended(refreshBuildPathSuggestionForState(state))).toEqual([
      'supabase',
    ]);
  });

  it('refreshes with no needs when the blueprint id is unknown', () => {
    const state = seeded();
    const unknown = {
      ...state,
      blueprint: { id: 'ghost', version: '1' },
    };
    expect(recommended(refreshBuildPathSuggestionForState(unknown))).toEqual(
      [],
    );
  });
});
