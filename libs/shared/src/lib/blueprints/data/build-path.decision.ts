import type { BlueprintDecision } from '../blueprint.types';
import {
  describeBuildPathSuggestion,
  markSuggestedOption,
} from '../build-path.suggestion';
import type { BuildPathSuggestion } from '../build-path.suggestion';

/**
 * The "How do you want to build it?" decision, shared by every blueprint. It
 * holds only what does not depend on the product kind: the three build paths,
 * their profile lines and the plain text. Product names appear here and
 * nowhere else in a blueprint, each marked as an example.
 *
 * Facts come from `research/build-paths.md` of the project-page task, read on
 * 2026-12-22. A line that the research could not confirm says so; the custom
 * path was not researched and says so. Scores are relative estimates, not
 * measured costs. The decision is never answered here: the user picks.
 */

const READ_ON = 'Read 2026-12-22; check current terms.';
const EXAMPLE_ONLY = 'Example only. Check current terms.';

export const BUILD_PATH_DECISION: BlueprintDecision = {
  id: 'build-path',
  kind: 'build-path',
  title: 'How do you want to build it?',
  explain:
    'Pick what the product stands on. A ready-made platform gives you sign-in, a database and file storage on day one. Your own code gives full control but takes longer. Price and limit lines were read on 2026-12-22. Check current terms before you pay. Scores are estimates.',
  simple: {
    what: 'Choose what your product stands on.',
    meaning:
      'A ready-made platform gets you to a first version sooner. Moving to another base later means rewriting much of the code.',
    example:
      'Like renting a furnished flat or building a house: the flat is ready sooner, the house is all yours.',
  },
  expensive: true,
  blocksStage: true,
  affects: [],
  options: [
    {
      id: 'supabase',
      label: 'Supabase',
      description:
        'Hosted Postgres database with sign-in, file storage, live updates and access rules inside the database. Payouts and subscription logic stay custom.',
      costNow: `Low to medium (estimate). Pro starts at $25 a month. ${READ_ON}`,
      costLater:
        'Medium (estimate). Cost grows with members, files and traffic. You can self-host if you leave.',
      simple: {
        label: 'Ready-made data platform',
        meaning:
          'Sign-in, data and files come ready. Your team writes the rules for who may see what, and the money logic.',
      },
      scoreNow: 2,
      scoreLater: 3,
      profile: {
        cost: `Free: 500 MB data, no backups, paused after 1 week idle. Pro from $25 a month, 100,000 monthly active users, daily backups for 7 days. ${READ_ON}`,
        limits: `Upload cap 50 MB on Free. Queues is in public alpha and Cron is in beta. Edge functions stop after 150 s (Free) or 400 s (Pro). Pro includes 500 peak live connections. ${READ_ON}`,
        lockIn:
          'The repository is Apache-2.0. Self-hosting with Docker Compose is supported, without branching, managed backups or official support. Component licences were not confirmed.',
        leave:
          'Download a copy with a database dump. Backups cannot be downloaded and do not include stored files.',
      },
      examples: [
        {
          name: 'Supabase',
          type: `Hosted database platform. ${EXAMPLE_ONLY}`,
        },
      ],
    },
    {
      id: 'convex',
      label: 'Convex',
      description:
        'Hosted live-data platform. The data model and the server code are TypeScript. Screens update live by default.',
      costNow: `Low to medium (estimate). Professional starts at $25 per developer a month. ${READ_ON}`,
      costLater:
        'Medium to high (estimate). Extra calls cost about $2 per 1M. Leaving means a large rewrite.',
      simple: {
        label: 'Ready-made live-data platform',
        meaning:
          'Screens update live without extra work. Your team writes everything in one programming language. Leaving later takes a rewrite.',
      },
      scoreNow: 2,
      scoreLater: 4,
      profile: {
        cost: `Free and Starter from $0. Professional $25 per developer a month. Extra calls about $2 per 1M. ${READ_ON}`,
        limits: `Free: 1M calls, 0.5 GB data, 1 GB files. Queries run up to 1 s and read up to 16 MiB. Built-in sign-in v2 has no second step and no company sign-in. ${READ_ON}`,
        lockIn:
          'Open source with self-hosting. The licence is described as fair source (FSL Apache 2.0); the licence file was not read, so this is not confirmed.',
        leave:
          'Export a zip from the dashboard or by command line. Whether the zip holds files is not confirmed. Streaming export needs Professional.',
      },
      examples: [
        {
          name: 'Convex',
          type: `Hosted live-data platform. ${EXAMPLE_ONLY}`,
        },
      ],
    },
    {
      id: 'custom',
      label: 'Custom application',
      description:
        'Your own services for sign-in, data, files, payments and hosting. Nothing is limited by a platform. Not researched.',
      costNow:
        'High (estimate). Build time for every part. The slowest to a first version.',
      costLater:
        'Medium (estimate). The lowest cost to leave, but you run and secure every part.',
      simple: {
        label: 'Build it all yourself',
        meaning:
          'Full control and the lowest cost to leave. The longest time to a first version.',
      },
      scoreNow: 5,
      scoreLater: 3,
      profile: {
        cost: 'No platform fee. You pay for hosting and build time (estimate). Not researched.',
        limits:
          'No platform limits. Your own team sets and meets them. Not researched.',
        lockIn: 'The lowest lock-in. Not researched.',
        leave: 'You hold all code and data. Not researched.',
      },
      examples: [
        {
          name: 'Your own services',
          type: 'Built and run by your team',
        },
      ],
    },
  ],
  learn: {
    explain:
      'Each platform gives you sign-in, data storage, files and access rules. They differ in how you write the rules, how you leave and what each part costs. Your own code has no platform limits and takes the longest to start. Price and limit lines were read on 2026-12-22; check current terms.',
    compare: [
      'Supabase: tables you query with SQL, access rules in the data, a plain Postgres exit.',
      'Convex: TypeScript only, live screens by default, a rewrite to leave.',
      'Custom: full control, the longest build, the lowest exit cost.',
    ],
    ask: 'Compare Supabase, Convex and a custom build for my project. Which fits best and why?',
    sources: [
      { title: 'Supabase pricing', url: 'https://supabase.com/pricing' },
      {
        title: 'Supabase self-hosting',
        url: 'https://supabase.com/docs/guides/self-hosting',
      },
      { title: 'Convex pricing', url: 'https://www.convex.dev/pricing' },
      {
        title: 'Convex limits',
        url: 'https://docs.convex.dev/production/state/limits',
      },
    ],
  },
};

/** What differs between blueprints; the rest is `BUILD_PATH_DECISION`. */
export interface BuildPathDecisionInput {
  /** Part ids the build path affects. */
  affects: string[];
  /** Mistakes people make with this kind of product. */
  mistakes: string[];
  /** Text for the composer, never sent by the page. */
  ask: string;
  /**
   * The suggestion computed from the user's facts and the blueprint's needs
   * (`suggestBuildPath`). Absent in a blueprint data file: the seed applies it
   * once the facts are known. Never a fixed winner.
   */
  suggestion?: BuildPathSuggestion;
}

/**
 * The decision with the suggestion applied: `recommended` on the suggested
 * option only when the status is `suggested`, and the Simple text says why.
 * Any `recommended` flag already on an option is cleared first.
 */
export function applyBuildPathSuggestion(
  decision: BlueprintDecision,
  suggestion: BuildPathSuggestion,
): BlueprintDecision {
  return {
    ...decision,
    simple: {
      ...decision.simple,
      why: describeBuildPathSuggestion(suggestion),
    },
    options: markSuggestedOption(decision.options, suggestion),
  };
}

/** The shared decision with this blueprint's affected parts and advice. */
export function buildPathDecisionFor(
  input: BuildPathDecisionInput,
): BlueprintDecision {
  const shared = JSON.parse(
    JSON.stringify(BUILD_PATH_DECISION),
  ) as typeof BUILD_PATH_DECISION;
  const decision: BlueprintDecision = {
    ...shared,
    affects: [...input.affects],
    ...(shared.learn === undefined
      ? {}
      : {
          learn: {
            ...shared.learn,
            mistakes: [...input.mistakes],
            ask: input.ask,
          },
        }),
  };
  return input.suggestion === undefined
    ? decision
    : applyBuildPathSuggestion(decision, input.suggestion);
}
