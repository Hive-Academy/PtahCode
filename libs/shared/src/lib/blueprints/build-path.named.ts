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
import { negatedBefore } from './build-path.negation';
import { NOT_ENOUGH_FACTS } from './build-path.suggestion';

export type NamedPlatform = Extract<ProjectBuildPath, 'supabase' | 'convex'>;

const PLATFORMS: readonly { id: NamedPlatform; label: string; word: RegExp }[] =
  [
    { id: 'supabase', label: 'Supabase', word: /\bsupabase\b/i },
    { id: 'convex', label: 'Convex', word: /\bconvex\b/i },
  ];

/** The opening of the text that says the user named a platform. */
const NAMED_PREFIX = 'You named ';

/** Platforms that the user's text or the user's own facts name; none when they name none. */
export function namedBuildPlatforms(
  facts: readonly ProjectFact[],
): NamedPlatform[] {
  const said = facts
    .filter((fact) => fact.source === 'text' || fact.source === 'user')
    .map((fact) => fact.quote ?? (fact.source === 'user' ? fact.value : null))
    .filter(
      (text): text is string =>
        text != null && !/\b(or|vs|versus|instead\s+of)\b/i.test(text),
    )
    .map((text) => text.toLowerCase().replace(/’/g, "'"));
  return PLATFORMS.filter((platform) =>
    said.some((text) => {
      const match = platform.word.exec(text);
      return match !== null && !negatedBefore(text, match.index);
    }),
  ).map((platform) => platform.id);
}

function labelOf(id: NamedPlatform): string {
  return PLATFORMS.find((platform) => platform.id === id)?.label ?? id;
}

/** The plain text for a decision whose platform the user named. */
export function describeNamedPlatform(names: readonly NamedPlatform[]): string {
  return (
    `${NAMED_PREFIX}${names.map(labelOf).join(' and ')}. ` +
    'Ptah does not suggest another build path next to that. ' +
    'Check that this is what you want before you answer.'
  );
}

/** True for a `why` that the host wrote, so the host may replace it. */
export function isHostWritten(why: string | undefined): boolean {
  return (
    why === undefined ||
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
    why: isHostWritten(why) ? describeNamedPlatform(names) : (why ?? ''),
  };
}
