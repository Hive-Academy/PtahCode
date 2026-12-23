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
      fact(
        'preferences',
        'We know SQL well and want plain Postgres, with reports for the finance team.',
      ),
      fact('scale', 'About 2,000 members in the first year'),
      fact('budget', 'Our budget is tight'),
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
      fact('team', 'Three people, we write only TypeScript'),
      fact('preferences', 'Several people edit one board at the same time.'),
      fact('scale', '300 people'),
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

  it('excludes an uncertain agent fact from feature scoring', () => {
    const facts = [
      fact('team', 'Only TypeScript'),
      fact('scale', '300 people'),
    ];
    const live: ProjectFact = {
      ...fact('live', 'Live collaborative editing'),
      source: 'agent',
    };
    expect(suggestedPath(suggest([...facts, live]))).toBe('convex');
    expect(
      suggest([...facts, { ...live, quote: 'No __Convex__' }]).status,
    ).toBe('not-enough-facts');
  });

  it.each(['agent', 'text', 'user'] as const)(
    'excludes a live signal quoting an uncertain platform for source %s',
    (source) => {
      const other = [
        fact('team', 'Only TypeScript'),
        fact('scale', '300 people'),
      ];
      for (const quote of ['Avoid Convex', 'Avoid Cоnvex']) {
        const live = {
          ...fact('live', 'Live collaborative editing'),
          source,
          quote,
        };
        expect(suggest([...other, live]).status).toBe('not-enough-facts');
      }
    },
  );

  it('suggests a custom build for a data-location rule, existing systems, special rules and large scale', () => {
    const result = suggest([
      fact('data-location', 'Patient data must stay in Germany'),
      fact('existing-systems', 'We must connect to our ERP and a legacy API'),
      fact('preferences', 'Complex pricing rules and back-office workflows.'),
      fact('scale', 'Around 2 million users'),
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
      fact('team', 'only TypeScript'),
      fact('live', 'yes'),
      fact('scale', '50 people'),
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
      fact('team', 'only TypeScript'),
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
      suggest([fact('team', 'only TypeScript'), fact('scale', '20'), flagged])
        .status,
    ).toBe('not-enough-facts');
  });

  it('ignores a fact the blueprint wrote, which is not the user knowledge', () => {
    const fromBlueprint: ProjectFact = {
      id: 'team',
      label: 'team',
      value: 'only TypeScript',
      source: 'blueprint',
    };
    expect(suggest([fromBlueprint]).missing).toContain(
      'whether your team writes only TypeScript',
    );
  });

  it('says no clear leader when two paths tie', () => {
    const result = suggest([
      fact('relational-data', 'yes'),
      fact('team', 'only TypeScript'),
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
      fact('budget', 'tight budget'),
      fact('scale', '500 members'),
      fact('team', 'we use Python and TypeScript'),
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
      fact('scale', '500 members'),
      fact('team', 'only TypeScript'),
    ];
    const needs: BuildPathNeeds = { ...NEUTRAL, relationalData: 'high' };
    const result = suggest(facts, needs);
    expect(suggestedPath(result)).toBe('convex');
    if (result.status !== 'suggested') return;
    expect(result.because.join(' ')).not.toContain('This kind of product');
  });

  it('is deterministic', () => {
    const facts = [
      fact('team', 'only TypeScript'),
      fact('live', 'real-time collaboration'),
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

describe('suggestBuildPath: phrasing of free text', () => {
  const isRead = (id: string, text: string, phrase: string): boolean =>
    !suggest([fact(id, text)]).missing.includes(phrase);
  const teamRead = (text: string): boolean =>
    isRead('team', text, 'whether your team writes only TypeScript');

  it('reads several phrasings of a TypeScript-only team', () => {
    for (const text of [
      'Only TypeScript',
      'we all write just TypeScript here',
      'TypeScript only',
      'The team uses JavaScript only',
      'exclusively typescript',
    ]) {
      expect(teamRead(text)).toBe(true);
    }
    for (const text of ['We like TypeScript', 'Some developers', 'maybe']) {
      expect(teamRead(text)).toBe(false);
    }
  });

  it('reads a negated or mixed team as not TypeScript-only', () => {
    const result = (text: string): BuildPathSuggestion =>
      suggest([
        fact('team', text),
        fact('scale', '20'),
        fact('budget', 'tight budget'),
        fact('relational-data', 'yes'),
      ]);
    for (const text of [
      'We write Python and TypeScript',
      'not only TypeScript, also Go',
      'Java and some C#',
    ]) {
      expect(result(text).status).toBe('suggested');
      expect(JSON.stringify(result(text))).toContain('other languages');
    }
    // "no Python" says nothing about other languages.
    const onlyTs = suggest([
      fact('team', 'only TypeScript, no Python'),
      fact('live', 'yes'),
      fact('scale', '20'),
    ]);
    expect(onlyTs).toMatchObject({ status: 'suggested', path: 'convex' });
    expect(JSON.stringify(onlyTs)).not.toContain('other languages');
  });

  it('reads negation of a live need', () => {
    const result = suggest([
      fact('preferences', 'We need no live updates, a page refresh is fine'),
      fact('scale', '50'),
      fact('budget', 'tight budget'),
    ]);
    expect(JSON.stringify(result)).toContain(
      'You said you do not need live shared screens',
    );
  });

  it('reads data-location phrasings', () => {
    for (const text of [
      'We want to self-host',
      'Everything runs on-premises',
      'Data residency in the EU is required',
      'Customer data has to be stored in Canada',
      'we want to host it ourselves',
    ]) {
      const result = suggest([
        fact('preferences', text),
        fact('scale', '3 million'),
        fact('existing-systems', 'a legacy system'),
      ]);
      expect(suggestedPath(result)).toBe('custom');
    }
  });

  it('reads scale from numbers, suffixes and size words', () => {
    const scaleRead = (text: string): boolean =>
      isRead('scale', text, 'expected scale');
    for (const text of [
      '1,000,000 users',
      '250k users',
      '2 million',
      'a few hundred',
      '40 members',
      '9'.repeat(1490) + 'x 400 users',
      'huge traffic',
    ]) {
      expect(scaleRead(text)).toBe(true);
    }
    // A mid-size number or a vague word is no signal.
    for (const text of [
      '40,000 members',
      'thousands',
      'quite a lot',
      '9'.repeat(1499) + 'x',
    ]) {
      expect(scaleRead(text)).toBe(false);
    }
  });

  it('reads yes and no answers of a fact written for the signal', () => {
    const a = suggest([
      fact('relational-data', 'Yes'),
      fact('budget', 'No'),
      fact('team', 'nope'),
    ]);
    expect(JSON.stringify(a)).toContain('relational or needs reports');
    expect(a.missing).not.toContain('budget');
    expect(a.missing).not.toContain('whether your team writes only TypeScript');
  });
});

describe('suggestBuildPath: wording', () => {
  const all: BuildPathSuggestion[] = [
    suggest([
      fact('relational-data', 'yes'),
      fact('budget', 'tight budget'),
      fact('scale', '100'),
      fact('team', 'Python'),
      fact('live', 'no'),
      fact('rules', 'standard pricing'),
      fact('existing-systems', 'from scratch'),
      fact('data-location', 'no'),
    ]),
    suggest([
      fact('data-location', 'self-hosted'),
      fact('existing-systems', 'legacy'),
      fact('rules', 'complex rules'),
      fact('scale', '5 million'),
      fact('budget', 'flexible budget'),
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
