/**
 * A build platform that the user named in their own words ("use Supabase").
 * That is the user's choice, not a score: the build-path suggestion never
 * recommends another path next to it. Shared by the blueprint seed and the
 * refresh, so both treat a named platform the same way. Pure and zod-free.
 */

import type {
  ProjectDecisionOption,
  ProjectFact,
} from '../types/project-state.types';
import { PROJECT_BUILD_PATHS } from '../types/project-state.types';
import {
  buildPlatformPreferences,
  type NamedPlatform,
} from './build-path.preferences';
import type { BuildPathNeeds } from './blueprint.types';
import {
  isGeneratedSuggestion,
  NOT_ENOUGH_FACTS,
} from './build-path.suggestion';

export { buildPlatformPreferences, type NamedPlatform };

const LABELS: Record<NamedPlatform, string> = {
  supabase: 'Supabase',
  convex: 'Convex',
};

/** The opening of the text that says the user named a platform. */
const NAMED_PREFIX = 'You named ';

export function namedBuildPlatforms(
  facts: readonly ProjectFact[],
): NamedPlatform[] {
  return buildPlatformPreferences(facts).named;
}

/** The plain text for a decision whose platform the user named. */
export function describeNamedPlatform(names: readonly NamedPlatform[]): string {
  return (
    `${NAMED_PREFIX}${names.map((name) => LABELS[name]).join(' and ')}. ` +
    'Ptah does not suggest another build path next to that. ' +
    'Check that this is what you want before you answer.'
  );
}

/** True for a `why` that the host wrote, so the host may replace it. */
const namedTexts = new Set([
  describeNamedPlatform(['convex']),
  describeNamedPlatform(['supabase']),
]);

export function isHostWritten(
  why: string | undefined,
  needs: Partial<BuildPathNeeds> = {},
): boolean {
  const text = why?.trim();
  return !text || namedTexts.has(text) || isGeneratedSuggestion(text, needs);
}

/**
 * The options and Simple text of a build-path decision when the user named a
 * platform: `recommended` stays only on a named option, and a `why` that the
 * host wrote (or none) becomes the named-platform text. A `why` the agent
 * wrote stays while its platforms are still offered.
 */
export function applyNamedPlatform<T extends ProjectDecisionOption>(
  options: readonly T[],
  why: string | undefined,
  names: readonly NamedPlatform[],
): { options: T[]; why: string } {
  const offered = names.filter((name) =>
    options.some((option) => option.id === name),
  );
  const words = new Set(why?.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  const stale = PROJECT_BUILD_PATHS.some(
    (path) => words.has(path) && !options.some((option) => option.id === path),
  );
  return {
    options: options.map((option) => {
      if (
        option.recommended === undefined ||
        (names as readonly string[]).includes(option.id)
      ) {
        return option;
      }
      const { recommended: _cleared, ...rest } = option;
      return rest as T;
    }),
    why:
      offered.length === 0
        ? NOT_ENOUGH_FACTS
        : stale || isHostWritten(why)
          ? describeNamedPlatform(offered)
          : (why ?? ''),
  };
}
