import type {
  ProjectBuildPath,
  ProjectFact,
} from '../types/project-state.types';

export type NamedPlatform = Extract<ProjectBuildPath, 'supabase' | 'convex'>;

const PLATFORMS = ['supabase', 'convex'] as const;

// Whitespace has already collapsed to one space. Each optional group has a
// fixed set of literal alternatives, so matching never retries input runs.
const AFFIRMATIVE = new RegExp(
  '^(?:(?:we|i|our team|we all) )?' +
    '(?:(?:want to|will|would like to|are going to|plan to|decided to|have decided to|already) )?' +
    '(?:(?:use|using|build on|building on|go with|going with|choose|chose|pick|picked|prefer|stick with|sticking with|stay on) )?' +
    '(?:the )?(supabase|convex)' +
    '(?: for (?:our |the )?(?:backend|database|platform|app|project|stack))?' +
    '(?: please)?[.,]?$',
);

const LOOKALIKES: Record<string, string> = {
  а: 'a',
  е: 'e',
  о: 'o',
  р: 'p',
  с: 'c',
  х: 'x',
  у: 'y',
  і: 'i',
  ѕ: 's',
  ј: 'j',
  к: 'k',
  м: 'm',
  н: 'h',
  т: 't',
  в: 'b',
  ο: 'o',
  υ: 'u',
  ν: 'v',
  ε: 'e',
  α: 'a',
  ι: 'i',
  κ: 'k',
  ρ: 'p',
  τ: 't',
  χ: 'x',
};

export function classifyPlatformField(field: string | null | undefined) {
  const text = field ?? '';
  let markCount = 0;
  for (const _mark of text.matchAll(/\p{M}/gu)) {
    if (++markCount > 64) return { mentions: [...PLATFORMS], clean: false };
  }
  const normalized = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
  const squashed = normalized
    .replace(/<[^>]{0,64}>|&[a-z#0-9]{1,10};/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(
      /[\p{Script=Cyrillic}\p{Script=Greek}]/gu,
      (ch) => LOOKALIKES[ch] ?? ch,
    )
    .replace(/[^\p{L}\p{N}]/gu, '');
  const mentions = PLATFORMS.filter((platform) => squashed.includes(platform));
  return {
    mentions,
    clean: mentions.length === 1 && AFFIRMATIVE.test(normalized),
  };
}

/**
 * Only a user's own words (the quote, or a user value) can name a platform.
 * Either field can contest a mention, even when the naming field is silent.
 * Exactly one uncontested platform qualifies.
 */
export function buildPlatformPreferences(facts: readonly ProjectFact[]): {
  named: NamedPlatform[];
  ask: boolean;
} {
  const clean = new Set<NamedPlatform>();
  const uncertain = new Set<NamedPlatform>();
  for (const fact of facts) {
    if (
      fact.id === 'name' ||
      (fact.source !== 'text' && fact.source !== 'user')
    )
      continue;
    const value = classifyPlatformField(fact.value);
    const quote = classifyPlatformField(fact.quote);
    for (const field of [value, quote]) {
      if (!field.clean) {
        for (const platform of field.mentions) uncertain.add(platform);
      }
    }
    const naming =
      fact.quote !== undefined
        ? quote
        : fact.source === 'user'
          ? value
          : undefined;
    if (naming?.clean) clean.add(naming.mentions[0]);
  }
  const named = [...clean].filter((platform) => !uncertain.has(platform));
  return {
    named: named.length === 1 ? named : [],
    ask: named.length !== 1 && (uncertain.size > 0 || named.length > 1),
  };
}

/** Always classify the scale answer, but prefer an existing scale fact for scoring. */
export function buildPathEvidence(facts: ProjectFact[], scale?: ProjectFact) {
  const all = scale ? [...facts, scale] : facts;
  const hasScale = facts.some(
    (fact) =>
      fact.id === 'scale' && fact.source !== 'unknown' && fact.value?.trim(),
  );
  return {
    scoringFacts: hasScale ? facts : all,
    preferences: buildPlatformPreferences(all),
  };
}
