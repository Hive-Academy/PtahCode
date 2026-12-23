import { TECHNICAL_TERM_LIST } from '../types/project-state.terms';
import type { ProjectFact } from '../types/project-state.types';
import type { BuildPathNeeds } from './blueprint.types';
import {
  BUILD_PATH_MIN_KNOWN_SIGNALS,
  NOT_ENOUGH_FACTS,
  suggestBuildPath,
} from './build-path.suggestion';
import type { BuildPathSuggestion } from './build-path.suggestion';
import { B2B_SAAS_WORKSPACE_BLUEPRINT } from './data/b2b-saas-workspace.blueprint';
import { ONLINE_STORE_BLUEPRINT } from './data/online-store.blueprint';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

const NEUTRAL: BuildPathNeeds = {
  relationalData: 'medium',
  liveScreens: 'medium',
  specialRules: 'medium',
};

function fact(id: string, value: string | null, label = id): ProjectFact {
  return {
    id,
    label,
    value,
    source: value === null ? 'unknown' : 'user',
  };
}

function suggest(
  facts: ProjectFact[],
  needs: BuildPathNeeds = NEUTRAL,
): BuildPathSuggestion {
  return suggestBuildPath({ facts, needs });
}

function suggestedPath(result: BuildPathSuggestion): string {
  expect(result.status).toBe('suggested');
  return result.status === 'suggested' ? result.path : '';
}

describe('suggestBuildPath: a path wins', () => {
  it('suggests Supabase for relational data, reports, a SQL-friendly team and a tight budget', () => {
    const result = suggest([
      fact('relational-data', 'yes'),
      fact('scale', '2,000'),
      fact('budget', 'yes'),
    ]);
    expect(suggestedPath(result)).toBe('supabase');
    if (result.status !== 'suggested') return;
    expect(result.because.join(' ')).toContain('relational or needs reports');
    expect(result.because.join(' ')).toContain('budget is tight');
    expect(
      result.because.every((line) => line.endsWith('Supabase fits.')),
    ).toBe(true);
  });

  it('suggests Convex for a TypeScript-only small team with live collaborative screens', () => {
    const result = suggest([
      fact('team', 'yes'),
      fact('live', 'yes'),
      fact('scale', '300'),
    ]);
    expect(suggestedPath(result)).toBe('convex');
    if (result.status !== 'suggested') return;
    expect(result.because).toContain(
      'You said your team writes only TypeScript: Convex fits.',
    );
    expect(result.because).toContain(
      'You said people work on live shared screens: Convex fits.',
    );
  });

  it('scores the structured live fact independently of an unrelated quote', () => {
    const facts = [fact('team', 'yes'), fact('scale', '300')];
    const live = {
      ...fact('live', 'yes'),
      quote: 'Avoid Cоnvex',
    };
    expect(suggestedPath(suggest([...facts, live]))).toBe('convex');
  });

  it('suggests a custom build for a data-location rule, existing systems, special rules and large scale', () => {
    const result = suggest([
      fact('data-location', 'yes'),
      fact('existing-systems', 'yes'),
      fact('rules', 'yes'),
      fact('scale', '2000000'),
    ]);
    expect(suggestedPath(result)).toBe('custom');
    if (result.status !== 'suggested') return;
    expect(result.because).toContain(
      'You said your data must stay in one place or on your own machines: A custom build fits.',
    );
    expect(result.because).toContain(
      'You expect a large number of users: A custom build fits.',
    );
  });

  it('lists the signals the facts leave open as missing', () => {
    const result = suggest([
      fact('team', 'yes'),
      fact('live', 'yes'),
      fact('scale', '50'),
    ]);
    expect(result.missing).toEqual([
      'relational or reporting data',
      'a self-hosting or data-location rule',
      'special business rules',
      'existing systems to connect',
      'budget',
    ]);
  });
});

describe('suggestBuildPath: no suggestion', () => {
  it('says not enough facts for no facts and for unknown facts', () => {
    for (const facts of [
      [],
      [fact('team', null), fact('scale', null), fact('preferences', null)],
      [fact('team', '   '), fact('scale', ''), fact('budget', '')],
    ]) {
      const result = suggest(facts);
      expect(result).toMatchObject({
        status: 'not-enough-facts',
        because: [],
        note: NOT_ENOUGH_FACTS,
      });
      expect(result.missing).toHaveLength(8);
    }
  });

  it('never counts an unknown fact as a no', () => {
    // Two known signals and one unknown: below the minimum, so no path.
    const result = suggest([
      fact('team', 'yes'),
      fact('live', 'yes'),
      fact('data-location', null),
    ]);
    expect(result.status).toBe('not-enough-facts');
    expect(result.missing).toContain('a self-hosting or data-location rule');
    // A fact with source `unknown` is unknown even when it has a value.
    const flagged: ProjectFact = {
      id: 'live',
      label: 'live',
      value: 'yes',
      source: 'unknown',
    };
    expect(
      suggest([fact('team', 'yes'), fact('scale', '20'), flagged]).status,
    ).toBe('not-enough-facts');
  });

  it('ignores a fact the blueprint wrote, which is not the user knowledge', () => {
    const fromBlueprint: ProjectFact = {
      id: 'team',
      label: 'team',
      value: 'yes',
      source: 'blueprint',
    };
    expect(suggest([fromBlueprint]).missing).toContain(
      'whether your team writes only TypeScript',
    );
  });

  it('says no clear leader when two paths tie', () => {
    const result = suggest([
      fact('relational-data', 'yes'),
      fact('team', 'yes'),
      fact('scale', '800'),
    ]);
    expect(result.status).toBe('not-enough-facts');
    expect(BUILD_PATH_MIN_KNOWN_SIGNALS).toBe(3);
    if (result.status === 'not-enough-facts') {
      expect(result.note).toBe('No clear leader among the three paths.');
      expect(result.because).toEqual([]);
    }
  });

  it('is not moved by blueprint needs alone', () => {
    const needsOnly = suggest([], {
      relationalData: 'high',
      liveScreens: 'low',
      specialRules: 'low',
    });
    expect(needsOnly.status).toBe('not-enough-facts');
  });
});

describe('suggestBuildPath: blueprint needs and the user', () => {
  it('adds the blueprint needs as half-weight product knowledge, named as such', () => {
    const facts = [
      fact('budget', 'yes'),
      fact('scale', '500'),
      fact('team', 'no'),
    ];
    const result = suggest(facts, {
      relationalData: 'high',
      liveScreens: 'medium',
      specialRules: 'medium',
    });
    expect(suggestedPath(result)).toBe('supabase');
    if (result.status !== 'suggested') return;
    expect(result.because).toContain(
      'This kind of product has a high need for relational data and reports: Supabase fits.',
    );
  });

  it('lets a fact of the user override the blueprint need', () => {
    const facts = [
      fact('relational-data', 'no'),
      fact('scale', '500'),
      fact('team', 'yes'),
    ];
    const needs: BuildPathNeeds = { ...NEUTRAL, relationalData: 'high' };
    const result = suggest(facts, needs);
    expect(suggestedPath(result)).toBe('convex');
    if (result.status !== 'suggested') return;
    expect(result.because.join(' ')).not.toContain('This kind of product');
  });

  it('is deterministic', () => {
    const facts = [
      fact('team', 'yes'),
      fact('live', 'yes'),
      fact('scale', '300'),
    ];
    expect(suggest(facts)).toEqual(suggest(facts));
  });

  it.each([
    ['paid community', PAID_COMMUNITY_BLUEPRINT.needs],
    ['B2B workspace', B2B_SAAS_WORKSPACE_BLUEPRINT.needs],
    ['online store', ONLINE_STORE_BLUEPRINT.needs],
  ])('gives no winner from the %s needs alone', (_name, needs) => {
    expect(suggest([], needs).status).toBe('not-enough-facts');
  });
});

describe('structured scoring evidence', () => {
  const two = [fact('team', 'yes'), fact('scale', '300')];
  const lead = [
    fact('relational', 'yes'),
    fact('scale', '300'),
    fact('existing', 'no'),
  ];
  it('ignores an incidental live keyword above and below the threshold', () => {
    const value = 'Would Convex live up to expectations?';
    expect(suggest(two).status).toBe('not-enough-facts');
    expect(suggestedPath(suggest(lead))).toBe('supabase');
    for (const facts of [two, lead]) {
      for (const source of ['user', 'text'] as const) {
        expect(
          suggest([...facts, { ...fact('live', value), source, quote: value }]),
        ).toEqual(suggest(facts));
      }
    }
  });

  it.each(['Yes.', 'Yes!', 'TRUE'])('scores live=%s', (value) => {
    expect(suggestedPath(suggest([...two, fact('live', value)]))).toBe(
      'convex',
    );
  });

  it.each(['300', '1,000', '300.'])('reads scale=%s', (value) => {
    expect(suggest([fact('scale', value)]).missing).not.toContain(
      'expected scale',
    );
  });
  it.each(['300 users', '~500 users', '300!!', '1,00', '40,000', 'yes'])(
    'leaves scale=%s unknown',
    (value) => {
      expect(suggest([fact('scale', value)]).missing).toContain(
        'expected scale',
      );
    },
  );

  it.each(['agent', 'text'] as const)(
    'requires matching structured evidence for %s',
    (source) => {
      for (const quote of [undefined, 'no', 'yes we need it']) {
        expect(
          suggest([...two, { ...fact('live', 'yes'), source, quote }]),
        ).toEqual(suggest(two));
      }
      expect(
        suggestedPath(
          suggest([...two, { ...fact('live', 'yes'), source, quote: 'YES!' }]),
        ),
      ).toBe('convex');
      expect(
        suggest([{ ...fact('scale', '300'), source, quote: '301' }]),
      ).toEqual(suggest([]));
    },
  );
});

describe('suggestBuildPath: wording', () => {
  const all: BuildPathSuggestion[] = [
    suggest([
      fact('relational-data', 'yes'),
      fact('budget', 'yes'),
      fact('scale', '100'),
      fact('team', 'no'),
      fact('live', 'no'),
      fact('rules', 'no'),
      fact('existing-systems', 'no'),
      fact('data-location', 'no'),
    ]),
    suggest([
      fact('data-location', 'yes'),
      fact('existing-systems', 'yes'),
      fact('rules', 'yes'),
      fact('scale', '5000000'),
      fact('budget', 'no'),
    ]),
    suggest([]),
  ];

  it('keeps every sentence short and free of technical words', () => {
    for (const result of all) {
      for (const sentence of [...result.because, ...result.missing]) {
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
        for (const term of TECHNICAL_TERM_LIST) {
          expect(sentence.toLowerCase()).not.toContain(` ${term} `);
        }
      }
    }
  });

  it('suggests only one of the three paths, or nothing', () => {
    for (const result of all) {
      if (result.status === 'suggested') {
        expect(['supabase', 'convex', 'custom']).toContain(result.path);
        expect(result.because.length).toBeGreaterThan(0);
      } else {
        expect(result.because).toEqual([]);
      }
    }
  });
});
