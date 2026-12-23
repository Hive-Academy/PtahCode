import type {
  ProjectBuildPath,
  ProjectFact,
} from '../types/project-state.types';
import { hasPlatformCue } from './build-path.negation';

export type NamedPlatform = Extract<ProjectBuildPath, 'supabase' | 'convex'>;

const PLATFORMS = ['supabase', 'convex'] as const;

/**
 * Only a user's own words (the quote, or a user value) can name a platform.
 * Any refusal, comparison or doubt anywhere in the value or quote makes the
 * whole fact uncertain. Ask instead of scoring until one clean platform is
 * named. Two clean names also leave the choice open.
 */
export function buildPlatformPreferences(facts: readonly ProjectFact[]): {
  named: NamedPlatform[];
  ask: boolean;
} {
  const clean = new Set<NamedPlatform>();
  let uncertain = false;
  for (const fact of facts) {
    if (
      fact.id === 'name' ||
      (fact.source !== 'text' && fact.source !== 'user')
    )
      continue;
    const words = fact.quote ?? (fact.source === 'user' ? fact.value : null);
    const tokens = new Set(words?.toLowerCase().split(/\W+/));
    const mentions = PLATFORMS.filter((platform) => tokens.has(platform));
    if (!mentions.length) continue;
    if (hasPlatformCue(fact.value ?? '') || hasPlatformCue(fact.quote ?? '')) {
      uncertain = true;
    } else {
      for (const platform of mentions) clean.add(platform);
    }
  }
  const named = [...clean];
  return {
    named: named.length === 1 ? named : [],
    ask: named.length !== 1 && (uncertain || named.length > 1),
  };
}
