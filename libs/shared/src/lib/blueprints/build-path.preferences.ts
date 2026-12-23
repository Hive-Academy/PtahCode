import type {
  ProjectBuildPath,
  ProjectFact,
} from '../types/project-state.types';

export type NamedPlatform = Extract<ProjectBuildPath, 'supabase' | 'convex'>;

/** Match the whole field against the supported names and domains. */
export function classifyPlatformField(
  field: string | null | undefined,
): NamedPlatform | undefined {
  switch (field?.trim().toLowerCase()) {
    case 'convex':
    case 'convex.dev':
      return 'convex';
    case 'supabase':
    case 'supabase.com':
      return 'supabase';
    default:
      return undefined;
  }
}

export function buildPlatformPreferences(facts: readonly ProjectFact[]): {
  named: NamedPlatform[];
  ask: boolean;
} {
  const names = new Set<NamedPlatform>();
  for (const fact of facts) {
    if (
      fact.id === 'name' ||
      (fact.source !== 'text' && fact.source !== 'user')
    )
      continue;
    for (const field of [fact.value, fact.quote]) {
      const platform = classifyPlatformField(field);
      if (platform) names.add(platform);
    }
  }
  return { named: names.size === 1 ? [...names] : [], ask: names.size > 1 };
}

/** The free-form gap can name a platform. Only stored scoring facts supply signals. */
export function buildPathEvidence(facts: ProjectFact[], scale?: ProjectFact) {
  return {
    scoringFacts: facts,
    preferences: buildPlatformPreferences(scale ? [...facts, scale] : facts),
  };
}
