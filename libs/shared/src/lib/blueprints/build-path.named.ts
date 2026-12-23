/**
 * A build platform that the user named in their own words ("use Supabase").
 * That is the user's choice, not a score: the build-path suggestion never
 * recommends another path next to it. Shared by the blueprint seed and the
 * refresh, so both treat a named platform the same way. Pure and zod-free.
 */

import type {
  ProjectBuildPath,
  ProjectDecisionOption,
  ProjectFact,
} from '../types/project-state.types';
import { refusedPlatform } from './build-path.negation';
import { NOT_ENOUGH_FACTS } from './build-path.suggestion';

export type NamedPlatform = Extract<ProjectBuildPath, 'supabase' | 'convex'>;

const PLATFORMS = ['supabase', 'convex'] as const;
const LABELS: Record<NamedPlatform, string> = {
  supabase: 'Supabase',
  convex: 'Convex',
};

/** The opening of the text that says the user named a platform. */
const NAMED_PREFIX = 'You named ';

const CONNECTOR = '(?:or|vs\\.?|versus|instead of)';
const OPTION =
  '(?:supabase|convex|firebase|custom|another|an? alternative|a different)';
const directAfter = new RegExp(`^\\s+${CONNECTOR}\\s+\\w`);
const directBefore = new RegExp(`\\w\\s+${CONNECTOR}\\s+$`);
const otherAfter = new RegExp(
  `^(?:\\s+[\\w'-]+){0,3}\\s+${CONNECTOR}\\s+(?:a |the )?${OPTION}\\b`,
);
const otherBefore = new RegExp(
  `\\b${OPTION}(?:\\s+[\\w'-]+){0,3}\\s+${CONNECTOR}(?:\\s+[\\w'-]+){0,3}\\s+$`,
);

export function buildPlatformPreferences(facts: readonly ProjectFact[]): {
  named: NamedPlatform[];
  refused: NamedPlatform[];
} {
  const named = new Set<NamedPlatform>();
  const refused = new Set<NamedPlatform>();
  for (const fact of facts) {
    if (
      fact.id === 'name' ||
      (fact.source !== 'text' && fact.source !== 'user')
    )
      continue;
    const words = fact.quote ?? (fact.source === 'user' ? fact.value : null);
    if (!words) continue;
    for (const clause of words
      .toLowerCase()
      .replace(/’/g, "'")
      .replace(/\bvs\./g, 'vs')
      .split(/[.;!?,\n]|\bbut\b/)) {
      for (const match of clause.matchAll(/\b(?:supabase|convex)\b/g)) {
        const platform = match[0] as NamedPlatform;
        const before = clause.slice(0, match.index);
        const after = clause.slice(match.index + platform.length);
        if (refusedPlatform(before, after)) {
          refused.add(platform);
        } else if (
          !directBefore.test(before) &&
          !otherBefore.test(before) &&
          !directAfter.test(after) &&
          !otherAfter.test(after)
        ) {
          named.add(platform);
        }
      }
    }
  }
  return {
    named: PLATFORMS.filter((id) => named.has(id) && !refused.has(id)),
    refused: [...refused],
  };
}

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
export function isHostWritten(why: string | undefined): boolean {
  return (
    !why?.trim() ||
    why.startsWith('Ptah suggests ') ||
    why.startsWith(NOT_ENOUGH_FACTS) ||
    why.startsWith(NAMED_PREFIX)
  );
}

/**
 * The options and Simple text of a build-path decision when the user named a
 * platform: `recommended` stays only on a named option, and a `why` that the
 * host wrote (or none) becomes the named-platform text. A `why` the agent
 * wrote stays.
 */
export function applyNamedPlatform<T extends ProjectDecisionOption>(
  options: readonly T[],
  why: string | undefined,
  names: readonly NamedPlatform[],
): { options: T[]; why: string } {
  const offered = names.filter((name) =>
    options.some((option) => option.id === name),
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
        : isHostWritten(why)
          ? describeNamedPlatform(offered)
          : (why ?? ''),
  };
}
