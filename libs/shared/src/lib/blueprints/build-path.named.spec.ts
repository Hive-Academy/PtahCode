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
  it('finds a platform in the value of a user fact, ignoring case', () => {
    expect(namedBuildPlatforms([fact('we use SUPABASE')])).toEqual([
      'supabase',
    ]);
    expect(namedBuildPlatforms([fact('we like convex')])).toEqual([]);
  });

  it('finds a platform in the quote when the value does not name it', () => {
    expect(
      namedBuildPlatforms([fact('a database', 'text', 'Use Convex, please')]),
    ).toEqual([]);
    expect(
      namedBuildPlatforms([fact('a database', 'text', 'Use Convex please')]),
    ).toEqual(['convex']);
  });

  it('asks when both platforms are named cleanly', () => {
    expect(
      buildPlatformPreferences([fact('We use Convex'), fact('Supabase')]),
    ).toEqual({
      named: [],
      ask: true,
    });
  });

  it.each([
    'We decided on Supabase',
    'Supabase is a no-go',
    'prefer anything other than Convex',
    'anything but Convex',
    'No Convex',
    'Supabase vs. custom',
    'Supabase or custom tokens',
    'we ditched Convex',
    'Convex is dead to us',
    'drop Convex',
    'Convex—hard pass',
    'Convex is off-the-table',
    'Convex is prohibited',
    'pas de Convex',
    'Convex?',
    'skip Supabase',
    'بدون Supabase',
    'Supabase / custom',
    'Supabase compared with custom',
    'Supabase only',
    'we do not want Supabase',
    "we'd rather not use Supabase",
    'Supabase is out',
    'not Supabase',
    'anything but Convex',
    "we can't use Convex",
    'Supabase is off the table',
    'exclude Supabase',
    'Supabase is not an option',
    'use Supabase or Convex',
    'Supabase, or Convex?',
    'Supabase, not Convex',
    'Supabase instead of Convex',
    'Supabase instead of Firebase',
    'we use Supabase for auth or storage',
    'We use Supabase for auth or another feature',
    'Use Supabase for auth or custom tokens',
    'We ruled out Firebase. Convex is our choice.',
    ...(
      'except exclude avoid ban forbid reject rather cannot either than compare between alternative ' +
      'maybe perhaps unsure undecided consider might thinking wondering depends unless however'
    )
      .split(' ')
      .map((cue) => `Supabase, ${cue}.`),
    'We won’t use Convex',
    'NO Convex',
    'We do not want Supabase, they ran an outage on us',
    'We don’t use Supabase',
    'Supabase vs Firebase',
    'Supabase or Convex',
    'Supabase vs Convex',
    'Supabase or DynamoDB',
    'DynamoDB versus Convex',
    'We tried Convex and later ruled out Convex',
    'Supabase versus Firebase',
    'Supabase or Convex, undecided',
    'Convex instead of Supabase',
  ])('asks for a choice when the user says "%s"', (words) => {
    expect(buildPlatformPreferences([fact(words)])).toEqual({
      named: [],
      ask: true,
    });
    expect(namedBuildPlatforms([fact('Supabase', 'text', words)])).toEqual([]);
  });

  it('lets a separate clean fact establish one choice', () => {
    expect(
      buildPlatformPreferences([fact('Maybe Supabase'), fact('We use Convex')]),
    ).toEqual({ named: ['convex'], ask: false });
  });

  it('does not name a contested platform', () => {
    expect(
      buildPlatformPreferences([fact('No Convex'), fact('We use Convex')]),
    ).toEqual({ named: [], ask: true });
  });

  it.each([
    ['we use Supabase', 'supabase'],
    ['We want to use Convex.', 'convex'],
    ['Supabase', 'supabase'],
    ['We decided to use Supabase', 'supabase'],
  ] as const)('names a platform from neutral words: %s', (value, platform) => {
    expect(buildPlatformPreferences([fact(value)])).toEqual({
      named: [platform],
      ask: false,
    });
  });

  it('classifies only fields that mention a platform', () => {
    expect(buildPlatformPreferences([fact('Maybe', 'text', 'Convex')])).toEqual(
      { named: ['convex'], ask: false },
    );
  });

  it('requires the text quote itself to name the platform', () => {
    expect(namedBuildPlatforms([fact('Convex', 'text')])).toEqual([]);
    expect(namedBuildPlatforms([fact('Convex', 'text', 'a database')])).toEqual(
      [],
    );
  });

  it.each(['text', 'user'] as const)(
    'checks a refusal in a %s value even without a naming quote',
    (source) => {
      for (const quote of [undefined, 'backend', 'Convex']) {
        expect(
          buildPlatformPreferences([fact('No Convex', source, quote)]),
        ).toEqual({ named: [], ask: true });
      }
    },
  );

  it('counts a fact the user wrote', () => {
    expect(namedBuildPlatforms([fact('Supabase', 'user')])).toEqual([
      'supabase',
    ]);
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
      { ...fact('Only TypeScript'), id: 'team' },
      { ...fact('300 people'), id: 'scale' },
      { ...fact('Live collaborative editing'), id: 'live' },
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
