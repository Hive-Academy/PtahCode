import type {
  ProjectDecisionOption,
  ProjectFact,
} from '../types/project-state.types';
import {
  applyNamedPlatform,
  buildPlatformPreferences,
  describeNamedPlatform,
  isHostWritten,
  namedBuildPlatforms,
} from './build-path.named';
import {
  describeBuildPathSuggestion,
  NOT_ENOUGH_FACTS,
  suggestBuildPath,
} from './build-path.suggestion';

function fact(
  value: string | null,
  source: ProjectFact['source'] = 'user',
  quote?: string,
): ProjectFact {
  return {
    id: 'platform',
    label: 'Platform',
    value,
    source,
    ...(quote === undefined ? {} : { quote }),
  };
}

function option(id: string, recommended?: boolean): ProjectDecisionOption {
  return {
    id,
    label: id,
    description: `Use ${id}`,
    costNow: 'Low',
    costLater: 'Low',
    ...(recommended === undefined ? {} : { recommended }),
  };
}

describe('namedBuildPlatforms', () => {
  it('reads text quotes and direct user values', () => {
    expect(
      namedBuildPlatforms([fact('maybe', 'text', ' CONVEX.dev ')]),
    ).toEqual(['convex']);
    expect(
      namedBuildPlatforms([fact(' Supabase.COM ', 'user', 'maybe')]),
    ).toEqual(['supabase']);
    expect(
      buildPlatformPreferences([fact('Supabase', 'user', 'Convex')]),
    ).toEqual({ named: ['supabase'], ask: false });
  });

  it('ignores unrelated words beside a confirmed name', () => {
    expect(
      buildPlatformPreferences([fact('No Convex'), fact('Convex')]),
    ).toEqual({ named: ['convex'], ask: false });
  });

  it.each(['agent', 'blueprint', 'unknown'] as const)(
    'ignores a fact with source %s',
    (source) => {
      expect(namedBuildPlatforms([fact('Supabase', source)])).toEqual([]);
    },
  );

  it('matches whole words only', () => {
    expect(
      namedBuildPlatforms([
        fact('convexity of the curve'),
        fact('a supabased layer'),
        fact('nonconvex shapes'),
      ]),
    ).toEqual([]);
  });

  it('returns none for no facts, a null value and a missing quote', () => {
    expect(namedBuildPlatforms([])).toEqual([]);
    expect(namedBuildPlatforms([fact(null)])).toEqual([]);
  });
});

describe('describeNamedPlatform', () => {
  it('names one platform and says that no other path is suggested', () => {
    const text = describeNamedPlatform(['convex']);
    expect(text.startsWith('You named Convex. ')).toBe(true);
    expect(text).toContain('does not suggest another build path');
  });

  it('joins two platforms with "and"', () => {
    expect(describeNamedPlatform(['supabase', 'convex'])).toContain(
      'You named Supabase and Convex.',
    );
  });
});

const scoredText = describeBuildPathSuggestion(
  suggestBuildPath({
    facts: [
      { ...fact('yes'), id: 'team' },
      { ...fact('300'), id: 'scale' },
      { ...fact('yes'), id: 'live' },
    ],
    needs: {},
  }),
);

describe('isHostWritten', () => {
  it.each([
    ['no text', undefined],
    ['a suggestion', scoredText],
    [
      'the not-enough-facts note',
      `${NOT_ENOUGH_FACTS} Still missing: expected scale.`,
    ],
    [
      'a stored older host explanation',
      'Not enough facts yet to suggest a path. Still missing: expected scale.',
    ],
    ['the named-platform text', describeNamedPlatform(['convex'])],
  ])('is true for %s', (_name, why) => {
    expect(isHostWritten(why)).toBe(true);
  });

  it('is false for text the agent wrote', () => {
    expect(isHostWritten('I recommend Convex, you asked for it.')).toBe(false);
  });
});

describe('applyNamedPlatform', () => {
  const options = [
    option('supabase', true),
    option('convex'),
    option('custom', false),
  ];

  it('keeps recommended only on a named option', () => {
    const result = applyNamedPlatform(options, undefined, ['convex']);
    expect(result.options.map((item) => item.recommended)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.options.map((item) => item.id)).toEqual([
      'supabase',
      'convex',
      'custom',
    ]);
  });

  it('keeps the mark on the named option itself', () => {
    const result = applyNamedPlatform(options, undefined, ['supabase']);
    expect(result.options.map((item) => item.recommended)).toEqual([
      true,
      undefined,
      undefined,
    ]);
  });

  it('replaces a text the host wrote with the named-platform text', () => {
    const result = applyNamedPlatform(options, scoredText, ['convex']);
    expect(result.why).toBe(describeNamedPlatform(['convex']));
    expect(applyNamedPlatform(options, undefined, ['convex']).why).toBe(
      describeNamedPlatform(['convex']),
    );
  });

  it('keeps a text the agent wrote', () => {
    const why = 'I recommend Convex, because you asked for it.';
    expect(applyNamedPlatform(options, why, ['convex']).why).toBe(why);
  });

  it('recognizes an underscored removed platform in agent text', () => {
    const result = applyNamedPlatform(
      options.filter((item) => item.id !== 'convex'),
      'Choose __Convex__ for live screens.',
      ['supabase'],
    );
    expect(result.why).toBe(describeNamedPlatform(['supabase']));
  });

  it('does not change the options it was given', () => {
    const before = JSON.stringify(options);
    applyNamedPlatform(options, undefined, ['convex']);
    expect(JSON.stringify(options)).toBe(before);
  });
});
