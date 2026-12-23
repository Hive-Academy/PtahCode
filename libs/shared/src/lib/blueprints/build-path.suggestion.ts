/**
 * The build-path suggestion: a small, deterministic rule that suggests
 * `supabase`, `convex` or `custom` from the user's facts plus the blueprint's
 * needs. It never picks a default winner. Without enough facts, or without a
 * clear leader, it says so and suggests nothing. The result is always a
 * suggestion, never an answer: the user decides the build path.
 *
 * Plain TypeScript, no zod, no network, no randomness, so the renderer may
 * import it through the main barrel.
 *
 * How it works:
 *  - Eight signals. Each reads values only from its designated fact ids and classifies it as `yes`, `no` or unknown. A fact whose
 *    source is `unknown` or `blueprint`, or whose value is empty, is unknown.
 *    Unknown is never `no`.
 *  - A signal that the user answered adds points to the paths (see `SIGNALS`).
 *    Where the user said nothing, a blueprint need of `high` or `low` adds
 *    half of the points of `yes` or `no`: product-kind knowledge weighs less
 *    than what the user said.
 *  - A suggestion needs at least 3 signals known from the user's facts and a
 *    lead of at least 2 points over the next path.
 *
 * The weights are judgement calls drawn from the dated research
 * (`research/build-paths.md`): Supabase fits relational data and SQL reports
 * and has a plain Postgres exit; Convex fits live screens and TypeScript-only
 * teams; a custom build fits rules and constraints that no platform covers.
 */

import { buildPlatformPreferences } from './build-path.preferences';
import type {
  ProjectBuildPath,
  ProjectDecisionOption,
  ProjectFact,
} from '../types/project-state.types';
import type { BuildPathNeedLevel, BuildPathNeeds } from './blueprint.types';

export type BuildPathSignalId =
  | 'relational'
  | 'live'
  | 'team'
  | 'location'
  | 'rules'
  | 'existing'
  | 'scale'
  | 'budget';

export interface BuildPathSuggestionInput {
  facts: readonly ProjectFact[];
  excludedPaths?: readonly ProjectBuildPath[];
  /** Product-kind needs; a project without a blueprint passes `{}`. */
  needs: Partial<BuildPathNeeds>;
}

export type BuildPathSuggestion =
  | {
      status: 'suggested';
      path: ProjectBuildPath;
      /** One plain sentence for each fact or need that led to the path. */
      because: string[];
      /** Signals the user's facts do not answer yet. */
      missing: string[];
    }
  | {
      status: 'not-enough-facts';
      /** Always empty: nothing led to a path. */
      because: string[];
      missing: string[];
      /** Why there is no suggestion. */
      note: string;
    };

/** The sentence that opens every "no suggestion yet" text. */
const PREVIOUS_NO_SUGGESTION = 'Not enough facts yet to suggest a path.';
export const NOT_ENOUGH_FACTS =
  PREVIOUS_NO_SUGGESTION + ' Pick one of the three paths.';
/** Known signals the user's facts must answer before a path is suggested. */
export const BUILD_PATH_MIN_KNOWN_SIGNALS = 3;
/** Points the best path must lead by; a smaller lead is "no clear leader". */
export const BUILD_PATH_MIN_LEAD = 2;
/** A blueprint need counts for half of what the user's own fact counts for. */
const NEED_WEIGHT = 0.5;

type Answer = 'yes' | 'no';
type Points = Partial<Record<ProjectBuildPath, number>>;

interface SignalDefinition {
  id: BuildPathSignalId;
  /** Noun phrase for the "still missing" list. */
  missing: string;
  /** Fact ids written for this signal; a bare yes or no is accepted here. */
  ownIds: readonly string[];
  /** Points per path for each answer. */
  points: Record<Answer, Points>;
  /** What the user said, per answer; plain words, one short sentence start. */
  said: Record<Answer, string>;
  /** The blueprint need that stands in for the signal. */
  need?: {
    key: keyof BuildPathNeeds;
    label: string;
  };
}

/**
 * The signals, in the order their reasons are listed. Each row says which
 * facts it reads, how it reads them and what each answer is worth.
 *
 * | signal    | yes                          | no                      |
 * | --------- | ---------------------------- | ----------------------- |
 * | relational| supabase 3                   | convex 1                |
 * | live      | convex 3, supabase 1         | supabase 1              |
 * | team (TS) | convex 3                     | supabase 1, custom 1    |
 * | location  | custom 3, supabase 1         | none                    |
 * | rules     | custom 2                     | supabase 1, convex 1    |
 * | existing  | custom 3                     | supabase 1, convex 1    |
 * | scale     | custom 2, supabase 1 (large) | supabase 1, convex 1    |
 * | budget    | supabase 2, convex 1 (tight) | custom 1 (flexible)     |
 */
const SIGNALS: readonly SignalDefinition[] = [
  {
    id: 'relational',
    missing: 'relational or reporting data',
    ownIds: ['relational-data', 'relational', 'reporting', 'data-shape'],
    points: { yes: { supabase: 3 }, no: { convex: 1 } },
    said: {
      yes: 'You said your data is relational or needs reports',
      no: 'You said your data is not relational and needs no reports',
    },
    need: { key: 'relationalData', label: 'relational data and reports' },
  },
  {
    id: 'live',
    missing: 'live shared screens',
    ownIds: ['live-screens', 'live', 'realtime'],
    points: { yes: { convex: 3, supabase: 1 }, no: { supabase: 1 } },
    said: {
      yes: 'You said people work on live shared screens',
      no: 'You said you do not need live shared screens',
    },
    need: { key: 'liveScreens', label: 'live shared screens' },
  },
  {
    id: 'team',
    missing: 'whether your team writes only TypeScript',
    ownIds: ['team', 'team-skills', 'typescript-only', 'skills', 'language'],
    points: { yes: { convex: 3 }, no: { supabase: 1, custom: 1 } },
    said: {
      yes: 'You said your team writes only TypeScript',
      no: 'You said your team also writes other languages',
    },
  },
  {
    id: 'location',
    missing: 'a self-hosting or data-location rule',
    ownIds: [
      'location',
      'data-location',
      'self-hosting',
      'hosting',
      'residency',
    ],
    points: { yes: { custom: 3, supabase: 1 }, no: {} },
    said: {
      yes: 'You said your data must stay in one place or on your own machines',
      no: 'You said no data-location rule applies',
    },
  },
  {
    id: 'rules',
    missing: 'special business rules',
    ownIds: ['business-rules', 'special-rules', 'rules'],
    points: { yes: { custom: 2 }, no: { supabase: 1, convex: 1 } },
    said: {
      yes: 'You said your business rules are special',
      no: 'You said your business rules are standard',
    },
    need: { key: 'specialRules', label: 'special business rules' },
  },
  {
    id: 'existing',
    missing: 'existing systems to connect',
    ownIds: ['existing-systems', 'existing', 'integrations'],
    points: { yes: { custom: 3 }, no: { supabase: 1, convex: 1 } },
    said: {
      yes: 'You said you must connect existing systems',
      no: 'You said you start with no existing systems',
    },
  },
  {
    id: 'scale',
    missing: 'expected scale',
    ownIds: ['scale', 'expected-scale', 'users'],
    points: {
      yes: { custom: 2, supabase: 1 },
      no: { supabase: 1, convex: 1 },
    },
    said: {
      yes: 'You expect a large number of users',
      no: 'You expect a small number of users',
    },
  },
  {
    id: 'budget',
    missing: 'budget',
    ownIds: ['budget', 'money', 'cost'],
    points: { yes: { supabase: 2, convex: 1 }, no: { custom: 1 } },
    said: {
      yes: 'You said your budget is tight',
      no: 'You said your budget is flexible',
    },
  },
];

const PATH_NAME: Record<ProjectBuildPath, string> = {
  supabase: 'Supabase',
  convex: 'Convex',
  custom: 'A custom build',
};

const PATHS: readonly ProjectBuildPath[] = ['supabase', 'convex', 'custom'];

// Compare counts themselves, even when both fall in the same scoring band.
function structuredAnswer(
  id: BuildPathSignalId,
  field?: string | null,
): string | null {
  const text = field?.trim().toLowerCase() ?? '';
  if (id === 'scale') {
    const count = /^(\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+)[.!?]?$/.exec(
      text,
    );
    return count
      ? count[1].replace(/[, ]/g, '').replace(/^0+(?=\d)/, '')
      : null;
  }
  if (/^(yes|true)[.!?]*$/.test(text)) return 'yes';
  if (/^(no|false)[.!?]*$/.test(text)) return 'no';
  return null;
}

function readSignal(
  signal: SignalDefinition,
  facts: readonly ProjectFact[],
): Answer | null {
  for (const fact of facts) {
    if (!signal.ownIds.includes(fact.id)) continue;
    if (fact.source === 'unknown' || fact.source === 'blueprint') continue;
    const value = structuredAnswer(signal.id, fact.value);
    if (value === null) continue;
    if (
      fact.source !== 'user' &&
      structuredAnswer(signal.id, fact.quote) !== value
    )
      continue;
    if (value === 'yes' || value === 'no') return value;
    const count = Number(value);
    if (count >= 100_000) return 'yes';
    if (count <= 5_000) return 'no';
  }
  return null;
}

function needAnswer(level: BuildPathNeedLevel): Answer | null {
  return level === 'high' ? 'yes' : level === 'low' ? 'no' : null;
}

/** Suggest a build path, or say why none is suggested. Pure and deterministic. */
export function suggestBuildPath(
  input: BuildPathSuggestionInput,
  preferences = buildPlatformPreferences(input.facts),
): BuildPathSuggestion {
  if (preferences.ask || preferences.named.length > 0) {
    return {
      status: 'not-enough-facts',
      because: [],
      missing: [],
      note: NOT_ENOUGH_FACTS,
    };
  }
  return scoreSignals(
    SIGNALS.map((signal) => readSignal(signal, input.facts)),
    input.needs,
    input.excludedPaths,
  );
}

function scoreSignals(
  answers: readonly (Answer | null)[],
  needs: Partial<BuildPathNeeds>,
  excludedPaths?: readonly ProjectBuildPath[],
): BuildPathSuggestion {
  const scores: Record<ProjectBuildPath, number> = {
    supabase: 0,
    convex: 0,
    custom: 0,
  };
  const reasons: Record<ProjectBuildPath, string[]> = {
    supabase: [],
    convex: [],
    custom: [],
  };
  const missing: string[] = [];
  let known = 0;

  for (const [index, signal] of SIGNALS.entries()) {
    const given = answers[index];
    if (given === null) missing.push(signal.missing);
    else known += 1;

    const needLevel =
      signal.need === undefined ? undefined : needs[signal.need.key];
    const fromNeed =
      given === null && needLevel !== undefined ? needAnswer(needLevel) : null;
    const answer = given ?? fromNeed;
    if (answer === null) continue;

    const weight = given === null ? NEED_WEIGHT : 1;
    const said =
      given === null
        ? `This kind of product has a ${needLevel} need for ${signal.need?.label}`
        : signal.said[answer];
    for (const path of PATHS) {
      const points = signal.points[answer][path];
      if (points === undefined || points === 0) continue;
      scores[path] += points * weight;
      reasons[path].push(`${said}: ${PATH_NAME[path]} fits.`);
    }
  }

  if (known < BUILD_PATH_MIN_KNOWN_SIGNALS) {
    return {
      status: 'not-enough-facts',
      because: [],
      missing,
      note: NOT_ENOUGH_FACTS,
    };
  }
  const ranked = [...PATHS].sort((a, b) => scores[b] - scores[a]);
  const [best, second] = ranked;
  const excluded = excludedPaths?.includes(best);
  if (excluded || scores[best] - scores[second] < BUILD_PATH_MIN_LEAD) {
    return {
      status: 'not-enough-facts',
      because: [],
      missing,
      note: excluded
        ? NOT_ENOUGH_FACTS
        : 'No clear leader among the three paths.',
    };
  }
  return {
    status: 'suggested',
    path: best,
    because: reasons[best],
    missing,
  };
}

const PATH_LABEL: Record<ProjectBuildPath, string> = {
  supabase: 'Supabase',
  convex: 'Convex',
  custom: 'a custom build',
};

/** Most reasons the Simple text lists; the full list stays in the suggestion. */
const MAX_REASONS = 5;

/** The plain text that says why a path is suggested, or why none is. */
export function describeBuildPathSuggestion(
  suggestion: BuildPathSuggestion,
): string {
  const missing =
    suggestion.missing.length === 0
      ? ''
      : ` Still missing: ${suggestion.missing.join('; ')}.`;
  if (suggestion.status === 'not-enough-facts') {
    const extra =
      suggestion.note === NOT_ENOUGH_FACTS ? '' : ` ${suggestion.note}`;
    return `${NOT_ENOUGH_FACTS}${extra}${missing}`;
  }
  return (
    `Ptah suggests ${PATH_LABEL[suggestion.path]}, from your facts. ` +
    'This is a suggestion and an estimate, not an answer. ' +
    `${suggestion.because.slice(0, MAX_REASONS).join(' ')}${missing}`
  );
}

/**
 * Regenerate candidate texts for the missing signals in a stored explanation.
 * Eight yes/no signals bound the search to 256 scores, independent of fact count.
 */
export function isGeneratedSuggestion(
  text: string,
  needs: Partial<BuildPathNeeds>,
): boolean {
  // Validate stored host explanations from before the explicit pick instruction.
  if (
    text.startsWith(PREVIOUS_NO_SUGGESTION) &&
    !text.startsWith(NOT_ENOUGH_FACTS)
  ) {
    text = NOT_ENOUGH_FACTS + text.slice(PREVIOUS_NO_SUGGESTION.length);
  }
  if (!text.startsWith(NOT_ENOUGH_FACTS) && !text.startsWith('Ptah suggests '))
    return false;
  const missingText = text.split(' Still missing: ')[1] ?? '';
  const missing = SIGNALS.filter((signal) =>
    missingText.includes(signal.missing),
  );
  // Excluding the winning option can produce this note for any missing list.
  if (
    text ===
    describeBuildPathSuggestion({
      status: 'not-enough-facts',
      note: NOT_ENOUGH_FACTS,
      because: [],
      missing: missing.map((signal) => signal.missing),
    })
  )
    return true;
  const knownCount = SIGNALS.length - missing.length;
  for (let mask = 0; mask < 2 ** knownCount; mask++) {
    let bit = 0;
    const answers = SIGNALS.map((signal) =>
      missing.includes(signal) ? null : mask & (1 << bit++) ? 'yes' : 'no',
    );
    if (describeBuildPathSuggestion(scoreSignals(answers, needs)) === text)
      return true;
  }
  return false;
}

/**
 * The options with `recommended` on the suggested option only, and only when
 * the status is `suggested`. Any `recommended` flag already set is cleared.
 */
export function markSuggestedOption<T extends ProjectDecisionOption>(
  options: readonly T[],
  suggestion: BuildPathSuggestion,
): T[] {
  return options.map((option) => {
    const { recommended: _cleared, ...rest } = option;
    return suggestion.status === 'suggested' && option.id === suggestion.path
      ? ({ ...rest, recommended: true } as T)
      : (rest as T);
  });
}
