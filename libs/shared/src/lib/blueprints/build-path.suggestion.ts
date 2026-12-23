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
 *  - Eight signals. Each reads the free text of the facts whose id it knows
 *    (a few own ids, then the general start-screen facts such as
 *    `preferences`) and classifies it as `yes`, `no` or unknown. A fact whose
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

import {
  buildPlatformPreferences,
  classifyPlatformField,
} from './build-path.preferences';
import { negatedBefore } from './build-path.negation';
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
export const NOT_ENOUGH_FACTS = 'Not enough facts yet to suggest a path.';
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
  /** General start-screen facts that may mention the signal in free text. */
  generalIds: readonly string[];
  yes: readonly RegExp[];
  no: readonly RegExp[];
  /** Replaces the keyword rule (a number or a size word decides). */
  classify?: (text: string) => Answer | null;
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

function scaleOf(text: string): Answer | null {
  const numbers = /\d{1,3}(?:[,\s]\d{3}(?!\d))+|\d+(?:\.\d+)?/g;
  const suffix = /(?:\s*(thousand|million|k|m))?(?![\p{L}\p{N}])/iuy;
  for (const count of text.matchAll(numbers)) {
    suffix.lastIndex = count.index + count[0].length;
    const unitMatch = suffix.exec(text);
    if (!unitMatch) continue;
    const base = Number(count[0].replace(/[,\s]/g, ''));
    const unit = (unitMatch[1] ?? '').toLowerCase();
    const factor =
      unit === 'k' || unit === 'thousand'
        ? 1_000
        : unit === 'm' || unit === 'million'
          ? 1_000_000
          : 1;
    const size = base * factor;
    if (size >= 100_000) return 'yes';
    if (size <= 5_000) return 'no';
    return null;
  }
  if (
    /\b(millions?|huge|massive|very large|large scale|high traffic|internet scale)\b/.test(
      text,
    )
  ) {
    return 'yes';
  }
  if (
    /\b(a few|handful|dozens?|hundreds?|small|tiny|just me|friends|family|pilot|prototype|beta)\b/.test(
      text,
    )
  ) {
    return 'no';
  }
  return null;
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
    generalIds: ['preferences', 'what', 'earning'],
    yes: [
      /\brelational\b/,
      /\bsql\b/,
      /\bpostgres(ql)?\b/,
      /\breport(s|ing)?\b/,
      /\banalytics\b/,
      /\bledger\b/,
      /\bspreadsheets?\b/,
      /\baccounting\b/,
      /\bjoins?\b/,
    ],
    no: [/\bnosql\b/, /\bdocument (store|database|db)\b/],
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
    generalIds: ['preferences', 'what', 'platform'],
    yes: [
      /\blive\b/,
      /\breal[- ]?time\b/,
      /\bcollaborat\w*/,
      /\bmultiplayer\b/,
      /\bco[- ]?edit\w*/,
      /\bpresence\b/,
      /\binstant(ly)?\b/,
      /\bchat\b/,
      /\bshared (screens?|boards?|documents?|canvas)\b/,
      /\bwhiteboard\b/,
      /\b(at the same time|simultaneous\w*)/,
    ],
    no: [],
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
    generalIds: ['preferences'],
    yes: [
      /\b(only|just|exclusively|all)\s+(?:in\s+|use\s+|write\s+|know\s+|knows\s+|code\s+in\s+)?(typescript|javascript|ts|js)\b/,
      /\b(typescript|javascript|ts|js)\b[^.,;]{0,20}\bonly\b/,
    ],
    no: [
      /\b(python|java|csharp|golang|ruby|rails|php|rust|kotlin|swift|elixir|django|laravel)\b/,
      /\bc#/,
      /\.net\b/,
    ],
    points: { yes: { convex: 3 }, no: { supabase: 1, custom: 1 } },
    said: {
      yes: 'You said your team writes only TypeScript',
      no: 'You said your team also writes other languages',
    },
  },
  {
    id: 'location',
    missing: 'a self-hosting or data-location rule',
    ownIds: ['data-location', 'self-hosting', 'hosting', 'residency'],
    generalIds: ['preferences', 'platform', 'what'],
    yes: [
      /\bself[- ]?host\w*/,
      /\bhost (it )?ourselves\b/,
      /\bon[- ]?prem\w*/,
      /\bresidency\b/,
      /\bsovereign\w*/,
      /\bair[- ]?gapped\b/,
      /\bown servers?\b/,
      /\bin[- ]house (servers?|hosting)\b/,
      /\b(must|has to|have to|should|needs? to|required to)\s+(stay|remain|be (stored|kept|hosted))\b[^.]{0,30}\b(in|inside|within|on)\b/,
    ],
    no: [],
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
    generalIds: ['preferences', 'what', 'earning'],
    yes: [
      /\b(custom|complex|special|unusual|strict) (pricing|billing|logic|rules?|workflows?|calculations?|approvals?)\b/,
      /\b(special|custom|complex|unusual|strict) business (rules?|logic)\b/,
      /\bback[- ]?office workflows?\b/,
      /\bapproval (flows?|chains?|steps?)\b/,
      /\brevenue[- ]shar\w*/,
      /\bcommissions?\b/,
      /\btiered pricing\b/,
      /\bworkflow engine\b/,
    ],
    no: [
      /\b(standard|simple) (pricing|rules?|checkout|billing)\b/,
      /\bflat (price|pricing|fee)\b/,
      /\bnothing special\b/,
    ],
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
    generalIds: ['preferences', 'platform', 'what'],
    yes: [
      /\bexisting (database|db|system|systems|api|apis|backend|software|erp|crm|data|tools?|stack|infrastructure)\b/,
      /\blegacy\b/,
      /\bconnects? to (our|an|the existing)\b/,
      /\bintegrat\w+ with (our|the existing|an existing)\b/,
      /\bour (erp|crm|database)\b/,
    ],
    no: [
      /\bgreenfield\b/,
      /\bfrom scratch\b/,
      /\bbrand[- ]new\b/,
      /\bstarting fresh\b/,
      /\bnothing (yet|exists|existing)\b/,
    ],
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
    generalIds: [],
    yes: [],
    no: [],
    classify: scaleOf,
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
    generalIds: ['preferences'],
    yes: [
      /\b(tight|limited|small|low|shoestring|minimal|zero|no) (budget|funding|money)\b/,
      /\bbudgets? (is|are|stays?|remains?)\s+(very |quite |really |fairly )?(tight|limited|small|low|minimal)\b/,
      /\bbootstrapp\w*/,
      /\bas cheap as possible\b/,
      /\bcheapest\b/,
      /\bfree tier\b/,
      /\bside project\b/,
    ],
    no: [
      /\b(flexible|big|large|generous|healthy|ample|enough) (budget|funding|money)\b/,
      /\bbudgets? (is|are|stays?|remains?)\s+(very |quite |really |fairly )?(flexible|big|large|generous|healthy|ample|fine)\b/,
      /\bwell[- ]funded\b/,
      /\bfunded\b/,
    ],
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

const BARE_YES = /^(yes|y|yep|yeah|true|sure|definitely|needed|required)\b/;
const BARE_NO = /^(no|n|nope|false|none|not needed|not required)\b/;

function hits(
  patterns: readonly RegExp[],
  text: string,
): { plain: boolean; negated: boolean } {
  let plain = false;
  let negated = false;
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match === null) continue;
    if (negatedBefore(text, match.index)) negated = true;
    else plain = true;
  }
  return { plain, negated };
}

function classifyText(
  signal: SignalDefinition,
  text: string,
  own: boolean,
): Answer | null {
  if (signal.classify !== undefined) return signal.classify(text);
  if (own) {
    if (BARE_YES.test(text)) return 'yes';
    if (BARE_NO.test(text)) return 'no';
  }
  const yes = hits(signal.yes, text);
  const no = hits(signal.no, text);
  // A negated "yes" word ("no live updates") says no; a negated "no" word
  // ("no Python") says nothing.
  const saysYes = yes.plain;
  const saysNo = no.plain || yes.negated;
  if (saysYes === saysNo) return null;
  return saysYes ? 'yes' : 'no';
}

/** A fact says something only with a real value from the user, the text or the agent. */
function usableText(fact: ProjectFact): string | null {
  if (fact.source === 'unknown' || fact.source === 'blueprint') return null;
  const value = fact.value?.trim().toLowerCase() ?? '';
  return value === '' ? null : value;
}

function readSignal(
  signal: SignalDefinition,
  facts: readonly ProjectFact[],
): Answer | null {
  for (const [ids, own] of [
    [signal.ownIds, true],
    [signal.generalIds, false],
  ] as const) {
    for (const fact of facts) {
      if (!ids.includes(fact.id)) continue;
      const text = usableText(fact);
      if (text === null) continue;
      const answer = classifyText(signal, text, own);
      if (answer !== null) return answer;
    }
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
  // Platform-bearing prose belongs to the preference rule. In particular,
  // an agent value cannot turn an uncertain platform into a feature signal.
  const signalFacts = input.facts.filter((fact) =>
    [fact.value, fact.quote].every(
      (field) => classifyPlatformField(field).mentions.length === 0,
    ),
  );
  return scoreSignals(
    SIGNALS.map((signal) => readSignal(signal, signalFacts)),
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
