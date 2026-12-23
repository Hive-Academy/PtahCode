import type {
  ProjectBuildPath,
  ProjectFact,
} from '../types/project-state.types';
import { isCleanPlatformText } from './build-path.negation';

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
  const uncertain = new Set<NamedPlatform>();
  for (const fact of facts) {
    if (
      fact.id === 'name' ||
      (fact.source !== 'text' && fact.source !== 'user')
    )
      continue;
    const words = fact.quote ?? (fact.source === 'user' ? fact.value : null);
    const tokens = new Set(words?.toLowerCase().split(/[^\p{L}\p{N}_]+/u));
    const mentions = PLATFORMS.filter((platform) => tokens.has(platform));
    if (!mentions.length) continue;
    const evidence = isCleanPlatformText(`${fact.value ?? ''} ${fact.quote ?? ''}`)
      ? clean
      : uncertain;
    for (const platform of mentions) evidence.add(platform);
  }
  const named = [...clean].filter((platform) => !uncertain.has(platform));
  return {
    named: named.length === 1 ? named : [],
    ask: named.length !== 1 && (uncertain.size > 0 || named.length > 1),
  };
}
