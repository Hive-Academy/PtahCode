import { randomUUID } from 'node:crypto';

import { ProjectStateSchema } from '../types/project-state.schemas';
import type {
  ProjectDecision,
  ProjectFact,
  ProjectState,
} from '../types/project-state.types';
import { refreshBuildPathSuggestionForState as refresh } from './build-path.refresh';
import { BUILD_PATH_DECISION } from './data/build-path.decision';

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
  fact('relational-data', 'yes'),
  fact('scale', '2,000'),
  fact('budget', 'yes'),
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

describe('refresh of an own-text project', () => {
  it('does not touch a decision that is not of kind build-path, whatever its id', () => {
    const lookalike = openDecision({ kind: undefined });
    lookalike.options = lookalike.options.map(
      ({ examples: _examples, ...option }) => option,
    );
    const state = ownText(THREE_SIGNALS, [lookalike]);
    expect(refresh(state)).toBe(state);
  });

  it('refreshes a build-path decision whose id is not build-path', () => {
    const next = refresh(
      ownText(THREE_SIGNALS, [
        openDecision({
          id: 'how-to-build',
          options: BUILD_PATH_DECISION.options.map((option) => ({
            ...option,
            recommended: true,
          })),
        }),
      ]),
    );
    const found = next.decisions.find((item) => item.id === 'how-to-build');
    expect(
      found?.options.filter((option) => option.recommended === true),
    ).toHaveLength(0);
  });

  it('clears a recommendation the facts do not support', () => {
    const decision = openDecision();
    decision.options = decision.options.map((option) =>
      option.id === 'convex' ? { ...option, recommended: true } : option,
    );
    const next = refresh(ownText([], [decision]));
    expect(recommended(next)).toEqual([]);
  });

  it.each([
    ['decided', { status: 'decided', answer: 'custom' }],
    ['deferred', { status: 'deferred' }],
    ['user-set', { source: 'user' }],
  ] as const)('leaves a %s decision unchanged', (_name, patch) => {
    const state = ownText(THREE_SIGNALS, [openDecision(patch)]);
    expect(refresh(state)).toBe(state);
  });

  it('clears obsolete marks on an answered decision and preserves the clicked answer', () => {
    const decision = openDecision({
      status: 'decided',
      answer: 'custom',
      source: 'user',
    });
    decision.options = decision.options.map((option) => ({
      ...option,
      recommended: true,
    }));
    const refreshed = refresh(ownText([], [decision]));
    expect(recommended(refreshed)).toEqual([]);
    expect(buildPath(refreshed)).toMatchObject({
      status: 'decided',
      answer: 'custom',
      source: 'user',
    });
  });

  it('is idempotent', () => {
    const once = refresh(ownText(THREE_SIGNALS));
    const twice = refresh(once);
    expect(twice).toBe(once);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  it('returns the same state when there is no build-path decision, and creates none', () => {
    const state = ownText(THREE_SIGNALS, []);
    expect(refresh(state)).toBe(state);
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
    const next = refresh(state);
    expect(next.facts).toEqual(state.facts);
    expect(next.decisions[1]).toEqual(hosting);
  });
});

it('marks no path across random fact values, and acknowledges only exact user names', () => {
  const base = ownText([]);
  const ids = [
    'relational',
    'live',
    'team',
    'location',
    'rules',
    'existing',
    'scale',
    'budget',
    'preferences',
  ];
  const sources = ['text', 'agent', 'user', 'unknown'] as const;
  const aliases = [' Supabase ', 'SUPABASE.COM', 'Convex', ' Convex.Dev '];
  let seed = 918273;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let i = 0; i < 2500; i++) {
    const alias = aliases[Math.floor(random() * aliases.length)];
    const noise = Array.from({ length: 1 + Math.floor(random() * 40) }, () =>
      String.fromCodePoint(32 + Math.floor(random() * 1000)),
    ).join('');
    const value = i % 11 === 0 ? alias : i % 2 ? noise + alias : alias + noise;
    const source = sources[i % sources.length];
    const state = refresh({
      ...base,
      facts: [
        {
          id: ids[i % ids.length],
          label: 'Answer',
          value,
          quote: alias,
          source,
        },
      ],
    });
    expect(recommended(state)).toEqual([]);
    expect(buildPath(state).simple?.why?.includes('You named')).toBe(
      source === 'user' &&
        /^(supabase(?:\.com)?|convex(?:\.dev)?)$/i.test(value.trim()),
    );
  }
});
