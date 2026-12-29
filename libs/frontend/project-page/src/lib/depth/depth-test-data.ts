import type { ProjectState } from '@ptah-extension/shared';

/**
 * Trimmed copy of the dashboard sample state, used by the depth specs. The
 * glossary keeps every term so the term check has something to prove.
 */
export const depthTestState: ProjectState = {
  schemaVersion: 1,
  stateId: '3b1f6c52-7a0e-4d8b-9c41-5e2a8f90d6b7',
  revision: 7,
  updatedAt: '2026-12-22T09:00:00.000Z',
  title: 'Paid community platform',
  summary:
    'Sample data for the design check. A place where members pay to join and creators get paid. The plan targets up to about 50,000 members.',
  stage: {
    index: 3,
    total: 6,
    label: 'Choosing how to build it',
  },
  status: 'waiting',
  gate: {
    briefConfirmed: true,
    created: false,
  },
  facts: [
    {
      id: 'f-name',
      label: 'Project name',
      value: 'Paid community platform',
      source: 'text',
      quote: 'I want to build a paid community platform.',
    },
    {
      id: 'f-audience',
      label: 'Who it is for',
      value: 'Creators who run paid communities, and the members who join them',
      source: 'text',
      quote: 'Creators run communities. Members pay a monthly fee.',
    },
    {
      id: 'f-scale',
      label: 'Members in year one',
      value: 'Up to about 50,000 (estimate)',
      source: 'blueprint',
      why: 'The blueprint is sized for this. It changes hosting and cost.',
      simple: {
        what: 'How many people you expect in the first year.',
        meaning: 'More members mean a higher bill and more care for speed.',
        example:
          'A free plan that works for 50 members will not work for 50,000.',
      },
    },
  ],
  groups: [
    {
      id: 'members',
      label: 'Members',
      description: 'People who pay to join and take part.',
      source: 'blueprint',
    },
    {
      id: 'creators',
      label: 'Creators',
      description: 'People who run a community and get paid.',
      source: 'blueprint',
    },
    {
      id: 'staff',
      label: 'Platform staff',
      description: 'Your own team.',
      source: 'blueprint',
    },
  ],
  parts: [
    {
      id: 'identity',
      name: 'Identity and access',
      class: 'adopt',
      vendorClass: 'managed sign-in service',
      role: 'Accounts, sign-in, password and device safety. Roles per community are kept in Community.',
      talksTo: ['community'],
      removable: false,
      included: true,
      color: 'c1',
      glyph: 'I',
      grid: {
        col: 1,
        row: 1,
      },
      source: 'blueprint',
      simple: {
        what: 'How people create an account and sign in.',
        meaning: 'Members join with little effort. Staff get stronger checks.',
        why: 'A ready-made sign-in service is safer than a home-made one.',
        example: 'A member signs in with an email link or a social account.',
      },
      learn: {
        explain:
          'Sign-in checks who a person is. Safe sign-in needs limits on tries, reset steps and device checks. Staff and creators should also confirm with a second step.',
        mistakes: [
          'Storing passwords yourself.',
          'Letting staff sign in without a second step.',
        ],
        ask: 'Explain what sign-in must cover for a paid community and what I can buy ready-made.',
      },
    },
    {
      id: 'community',
      name: 'Community',
      class: 'build',
      role: 'Communities, memberships and roles. This is the product. Every row carries a community id.',
      talksTo: ['identity', 'content', 'billing'],
      removable: false,
      included: true,
      color: 'c2',
      glyph: 'C',
      grid: {
        col: 2,
        row: 1,
      },
      source: 'blueprint',
      simple: {
        what: 'The communities, who belongs to each and what each person may do.',
        meaning:
          'This is what members pay for. It also keeps one community apart from the others.',
        why: 'Every record carries a community id and one check enforces it.',
        example: 'A member of community A cannot open community B.',
      },
      learn: {
        explain:
          'A community has an owner, moderators and members. The state of each membership (active, past due, ended) decides access.',
        ask: 'Explain how roles and membership states should work in a paid community.',
      },
    },
    {
      id: 'content',
      name: 'Posts and comments',
      class: 'build',
      role: 'Posts, comments, reactions and pinned items.',
      talksTo: ['community'],
      removable: false,
      included: true,
      color: 'c3',
      glyph: 'P',
      grid: {
        col: 3,
        row: 1,
      },
      source: 'blueprint',
      simple: {
        what: 'Posts, comments and reactions.',
        meaning: 'This is why members stay and keep paying.',
        why: 'Moderators can hide a post without deleting it.',
        example: 'A member replies to a post and the author is notified.',
      },
      learn: {
        explain:
          'Posts are the daily life of the community. Moderation needs a hide state, a report flow and a record of who hid what.',
        ask: 'Explain the minimum moderation tools a paid community needs at launch.',
      },
    },
    {
      id: 'billing',
      name: 'Billing and payouts',
      class: 'adopt',
      vendorClass: 'payment provider with split payouts',
      role: 'Plans, subscriptions, invoices, refunds, chargebacks and creator payouts. Keeps only the provider ids and the state of each subscription.',
      talksTo: ['community'],
      removable: false,
      included: true,
      color: 'c4',
      glyph: 'B',
      grid: {
        col: 1,
        row: 2,
      },
      source: 'blueprint',
      simple: {
        what: 'Plans, payments, refunds and creator payouts.',
        meaning:
          'This is where your money moves. A mistake here costs real money.',
        why: 'The payment provider holds card data. Your product keeps only ids and the state of each subscription.',
        example: 'A member cancels. Access ends when the paid period ends.',
      },
      learn: {
        explain:
          'Billing has more states than it seems: trial, active, past due, cancelled, refunded, disputed. Each needs a rule and a test.',
        mistakes: ['Trusting a payment event twice.', 'Keeping card numbers.'],
        ask: 'List the billing states a paid community must handle and what each should do.',
      },
    },
  ],
  decisions: [
    {
      id: 'build-path',
      title: 'How do you want to build it?',
      explain:
        'Pick what the product stands on. A ready-made platform gives you sign-in, a database and file storage on day one. Your own code gives full control but takes longer. Prices and limits were read on 2026-12-22. Check current terms before you pay. Scores are estimates.',
      expensive: true,
      blocksStage: true,
      affects: ['identity', 'community', 'content', 'billing'],
      options: [
        {
          id: 'supabase',
          label: 'Supabase',
          recommended: true,
          description:
            'Hosted Postgres database with sign-in, file storage, live updates and access rules inside the database. Payouts and subscription logic stay custom.',
          costNow:
            'Low to medium (estimate). Pro starts at $25 a month, as read on 2026-12-22. Check current terms.',
          costLater:
            'Medium (estimate). Cost grows with members, files and traffic. You can self-host if you leave.',
          simple: {
            label: 'Ready-made data platform',
            meaning:
              'Sign-in, data and files come ready. Your team writes the access rules and the money logic.',
          },
          scoreNow: 2,
          scoreLater: 3,
        },
        {
          id: 'convex',
          label: 'Convex',
          description:
            'Hosted live-data platform. The data model and the server code are TypeScript. Screens update live by default.',
          costNow:
            'Low to medium (estimate). Professional starts at $25 per developer a month, as read on 2026-12-22. Check current terms.',
          costLater:
            'Medium to high (estimate). Extra calls cost about $2 per million calls. Leaving means a large rewrite.',
          simple: {
            label: 'Ready-made live-data platform',
            meaning:
              'Screens update live without extra work. Your team writes only TypeScript. Leaving later takes a rewrite.',
          },
          scoreNow: 2,
          scoreLater: 4,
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
        },
      ],
      status: 'open',
      source: 'blueprint',
      simple: {
        what: 'Choose what your product stands on.',
        meaning:
          'A ready-made platform gets you to a first version sooner. Moving to another base later means rewriting much of the code.',
        why: 'Ptah suggests Supabase for data made of members, plans and posts. This is a suggestion and an estimate.',
        example:
          'Like renting a furnished flat or building a house: the flat is ready sooner, the house is all yours.',
      },
      learn: {
        explain:
          'Each platform gives you sign-in, data storage, files and access rules. They differ in how you write the rules, how you leave and what each part costs. Your own code has no platform limits and takes the longest to start.',
        compare: [
          'Supabase: tables you query with SQL, access rules in the data, a plain Postgres exit.',
          'Convex: TypeScript only, live screens by default, a rewrite to leave.',
          'Custom: full control, the longest build, the lowest exit cost.',
        ],
        mistakes: [
          'Choosing on price alone. Check the limits at 50,000 members.',
          'Skipping the test that a member of one community cannot read another.',
        ],
        ask: 'Compare Supabase, Convex and a custom build for my paid community. Which fits best and why?',
        sources: [
          {
            title: 'Supabase pricing',
            url: 'https://supabase.com/pricing',
          },
          {
            title: 'Supabase self-hosting',
            url: 'https://supabase.com/docs/guides/self-hosting',
          },
          {
            title: 'Convex pricing',
            url: 'https://www.convex.dev/pricing',
          },
          {
            title: 'Convex limits',
            url: 'https://docs.convex.dev/production/state/limits',
          },
        ],
      },
      kind: 'build-path',
    },
    {
      id: 'tenancy',
      title: 'How are communities kept apart?',
      explain:
        'A tenant is one community. This choice sets how the data of different communities is separated. Changing it later means moving data.',
      expensive: true,
      blocksStage: true,
      affects: ['community', 'identity'],
      options: [
        {
          id: 'shared',
          label: 'Shared tables, a community id on every row',
          recommended: true,
          description:
            'All communities share the same tables. Every row carries a community id.',
          costNow: 'Low.',
          costLater: 'High. Changing the model means moving data.',
          simple: {
            label: 'Everyone in one shared store, each community labelled',
            meaning: 'One store for all. Cheaper and easier to run.',
          },
          scoreNow: 1,
          scoreLater: 4,
        },
        {
          id: 'separate',
          label: 'A separate database for each community',
          description: 'Each community gets its own data store.',
          costNow: 'High: set-up and updates for each community.',
          costLater: 'High.',
          simple: {
            label: 'Separate data for each community',
            meaning: 'Stronger walls, but much more work and cost.',
          },
          scoreNow: 5,
          scoreLater: 4,
        },
      ],
      status: 'open',
      source: 'blueprint',
      simple: {
        what: 'Decide how one community stays out of reach of the others.',
        meaning:
          'A mistake here can show one community to another. That hurts trust and may break privacy rules.',
        why: 'Keeping everyone in one shared store, with each community labelled, is the usual choice. It costs less and is simpler to run.',
        example:
          'Like one building with a lock on each flat, instead of one building for each flat.',
      },
      learn: {
        explain:
          'Shared tables are cheaper and simpler. They need one tested check that adds the community id to every query.',
        mistakes: [
          'Forgetting the community id in one query.',
          'No test that proves a member of A cannot read B.',
        ],
        ask: 'Explain how to keep communities apart in shared tables and how to test it.',
      },
    },
  ],
  questions: [
    {
      id: 'q-refund',
      label: 'How long is the refund window?',
      why: 'Sets the refund steps and how disputes are handled.',
      answer: '14 days',
      source: 'text',
      simple: {
        what: 'How many days a member can ask for money back.',
        meaning: 'A longer window is friendlier and costs more in refunds.',
      },
    },
    {
      id: 'q-payout-countries',
      label: 'In which countries do creators get paid?',
      why: 'Decides which payment providers can work.',
      answer: 'EU only at first',
      source: 'text',
    },
    {
      id: 'q-fee',
      label: 'What fee does the platform keep from each sale?',
      why: 'The fee changes how payouts are built.',
      answer: null,
      source: 'unknown',
      simple: {
        what: 'The share of each payment that you keep.',
        meaning: 'It decides your income and how big the creator payout is.',
      },
    },
  ],
  roadmap: [
    {
      id: 'r1',
      label: 'Foundation',
      weeks: 'Weeks 1 to 2',
      items: ['Sign-in and accounts', 'Create a community, roles'],
      dependsOnDecisions: ['tenancy'],
      dependsOnParts: ['identity', 'community'],
      startWeek: 1,
      endWeek: 2,
    },
    {
      id: 'r1-access-rules',
      label: 'Access rules and tests',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write access rules for every table',
        'Test that one community cannot read another',
      ],
      dependsOnDecisions: ['tenancy'],
      dependsOnParts: ['community'],
      paths: ['supabase'],
      startWeek: 2,
      endWeek: 3,
    },
  ],
  terms: [
    {
      id: 't-tenant',
      term: 'tenant',
      plain:
        'One community on the platform. Its data is kept apart from the others.',
    },
    {
      id: 't-database',
      term: 'database',
      plain:
        'The place where the product keeps its records, such as members and posts.',
    },
    {
      id: 't-backup',
      term: 'backup',
      plain:
        'A saved copy of your data that you can restore if something breaks.',
    },
    {
      id: 't-deployment',
      term: 'deployment',
      plain: 'Putting a new version of the product live.',
    },
    {
      id: 't-vendor-lock-in',
      term: 'vendor lock-in',
      plain: 'When leaving a supplier would take a large rewrite.',
    },
    {
      id: 't-merchant',
      term: 'merchant-of-record',
      plain:
        'A service that sells in its own name for you and handles tax and invoices.',
    },
    {
      id: 't-vat',
      term: 'VAT',
      plain: 'Value added tax, a sales tax charged in many countries.',
    },
    {
      id: 't-chargeback',
      term: 'chargeback',
      plain:
        'When a bank takes a payment back at the request of the card holder.',
    },
    {
      id: 't-payout',
      term: 'payout',
      plain: 'Money paid out to a creator.',
    },
    {
      id: 't-audit-log',
      term: 'audit log',
      plain: 'A record of who did what and when. Entries are never changed.',
    },
    {
      id: 't-provider',
      term: 'payment provider',
      plain: 'A company that moves card money and pays creators.',
    },
    {
      id: 't-typescript',
      term: 'TypeScript',
      plain: 'A programming language used to build web products.',
    },
    {
      id: 't-access-rules',
      term: 'access rules',
      plain: 'Rules that say who may see or change which record.',
    },
  ],
};
