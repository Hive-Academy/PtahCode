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

export function classifyPlatformField(field: string | null | undefined) {
  const normalized = (field ?? '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
  const squashed = normalized.replace(/[^\p{L}\p{N}]/gu, '');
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
