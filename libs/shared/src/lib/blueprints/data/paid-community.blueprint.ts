/* eslint-disable max-lines -- authored content, one data file per blueprint */
import type { Blueprint } from '../blueprint.types';
import { buildPathDecisionFor } from './build-path.decision';

/**
 * Blueprint: Paid community or membership platform. DRAFT content: days, weeks and cost words are estimates.
 * Part colours are state palette slots and entity owners are part ids; the
 * schema (`BlueprintSchema`) and its spec enforce both.
 */
export const PAID_COMMUNITY_BLUEPRINT: Blueprint = {
  schemaVersion: 1,
  id: 'paid-community',
  version: '1.0.0',
  provenance: {
    status: 'draft',
    maintainer: 'Ptah',
    reviewedOn: '2026-12-22',
    sourceLabel: 'From blueprint: Paid community, v1.0.0',
    note: "Draft for the user's review. Not yet checked against a real project.",
    estimateNote:
      'Days, weeks and the cost words Low, Medium and High are draft estimates, not quotes. Check them against your own team and prices.',
  },
  title: 'Paid community or membership platform',
  shortName: 'Paid community',
  summary:
    'People pay a recurring fee to join a members-only space run by a creator or an organization. Sized for a medium product: up to about 50,000 members and a few hundred communities.',
  matchHints: [
    'community',
    'membership',
    'members',
    'subscribe',
    'subscription',
    'creators',
    'paid',
  ],
  forWhom: [
    'A creator, club or organization that sells access to a members-only space.',
    'A product where discussion, files or events sit behind a subscription.',
  ],
  notFor: [
    {
      when: 'You sell one-time products or courses and need no community.',
      instead: 'A storefront or course platform.',
    },
    {
      when: 'Members must be checked by a regulator (health, finance, minors).',
      instead:
        'Start without a blueprint. Rules differ by country and need a specialist.',
    },
    {
      when: 'One company, internal members only.',
      instead: 'An internal tool: no billing, simpler sign-in.',
    },
    {
      when: 'You expect more than about 100,000 active members at launch.',
      instead: 'A scale-first design. This blueprint is sized for medium.',
    },
  ],
  groups: [
    {
      id: 'members',
      label: 'Members',
      description: 'People who pay to join and take part.',
      journeys: [
        {
          id: 'join',
          title: 'Join and pay',
          steps: [
            'Find a community',
            'Sign in or create an account',
            'Choose a plan and pay',
            'Get an invoice or a receipt, and a welcome notice',
            'Land in the community',
          ],
        },
        {
          id: 'take-part',
          title: 'Take part',
          steps: [
            'Read posts',
            'Reply and react',
            'Open shared files',
            'Join an event (optional: Events calendar)',
            'Follow a course (optional: Courses)',
          ],
        },
        {
          id: 'leave',
          title: 'Manage or cancel',
          steps: [
            'Open billing',
            'Change card, switch plan or cancel',
            'Keep access until the period ends',
            'Ask for a refund inside the refund window',
          ],
        },
      ],
    },
    {
      id: 'creators',
      label: 'Creators',
      description: 'People who run a community and get paid.',
      journeys: [
        {
          id: 'launch',
          title: 'Set up a community',
          steps: [
            'Create the community',
            'Set the price and the rules',
            "Connect payouts and pass the provider's identity check",
            'Invite the first members',
          ],
        },
        {
          id: 'run',
          title: 'Publish and moderate',
          steps: [
            'Post, pin and schedule',
            'Remove content and mute members',
            'Run an event (optional: Events calendar)',
          ],
        },
        {
          id: 'earn',
          title: 'Get paid',
          steps: [
            'See members and revenue',
            'See the platform fee',
            'Receive payouts on a schedule',
            'Handle a refund or a chargeback',
          ],
        },
      ],
    },
    {
      id: 'staff',
      label: 'Platform staff',
      description: 'Your own team.',
      journeys: [
        {
          id: 'support',
          title: 'Handle a case',
          steps: [
            'Find the member or community',
            'Read the audit trail',
            'Refund, suspend or restore',
            'Record the reason',
          ],
        },
      ],
    },
  ],
  parts: [
    {
      id: 'identity',
      name: 'Identity and access',
      class: 'adopt',
      vendorClass: 'managed sign-in service',
      role: 'Accounts, sign-in, password and device security, and who a person is. Roles per community are kept in Community.',
      talksTo: ['community'],
      removable: false,
      color: 'c1',
      glyph: 'I',
      grid: {
        col: 1,
        row: 1,
      },
      simple: {
        what: 'Checks who a person is when they sign in.',
        meaning:
          'A mistake lets the wrong person into a community. Changing the sign-in service after members arrive is costly.',
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Built in: email and password, email link, about 20 social providers, multi-factor (app code or phone code). Not confirmed: passkeys.',
        },
        convex: {
          how: 'partly',
          note: 'Convex Auth v2 is the stable release and covers password, email link, passkey and four social providers, but its docs do not mention multi-factor. Third-party sign-in providers (for example Clerk, WorkOS, Auth0) are the documented route for more.',
        },
        custom: {
          how: 'custom',
          note: 'You build and secure sign-in, password reset and lockout yourself.',
        },
      },
    },
    {
      id: 'community',
      name: 'Community',
      class: 'build',
      role: 'Communities, memberships, roles, posts, comments and reactions. This is the product. Every row carries a community id.',
      talksTo: [
        'identity',
        'content',
        'billing',
        'notify',
        'events',
        'staff',
        'courses',
        'directory',
        'leaderboard',
      ],
      removable: false,
      color: 'c2',
      glyph: 'C',
      grid: {
        col: 2,
        row: 1,
      },
      simple: {
        what: 'The product itself: communities, their members, posts, comments and reactions.',
        meaning:
          "This is where most of the build time goes. Keeping one community's data apart from another's is the hardest thing to change later.",
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'No built-in community object. You add a community id to every table and write row rules that compare it with a value the server puts in the sign-in token (a pattern the docs describe). A removed member keeps access until the token is refreshed.',
        },
        convex: {
          how: 'partly',
          note: 'No built-in community object. You add a community id to every record, keep a membership table and wrap every function so it checks membership. Third-party organization components exist: not vetted.',
        },
        custom: {
          how: 'custom',
          note: 'You design the community model, the access checks and the tests that prove separation.',
        },
      },
    },
    {
      id: 'content',
      name: 'Content and files',
      class: 'build',
      role: 'Posts with attachments and pinned items. Files go to object storage with signed links and size limits.',
      talksTo: ['community', 'storage', 'courses'],
      removable: true,
      color: 'c3',
      glyph: 'F',
      grid: {
        col: 3,
        row: 1,
      },
      simple: {
        what: 'Posts with files attached, and pinned items.',
        meaning:
          'Members share files here, so a wrong link would leak private material.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables and private storage buckets with expiring links are covered; access follows row rules and the upload size cap is set per plan (50 MB on Free). Daily database backups do not include stored files. The post screens are yours.',
        },
        convex: {
          how: 'partly',
          note: 'Document tables cover posts. File links never expire, so private files must go through an HTTP action that checks the caller. The post screens are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the post model, the attachment rules and the screens.',
        },
      },
    },
    {
      id: 'billing',
      name: 'Billing and payouts',
      class: 'adopt',
      vendorClass: 'payment provider with split payouts',
      role: "Plans, subscriptions, invoices, refunds, chargebacks and creator payouts. The provider holds card data. This part keeps only the provider's ids and the state of each subscription.",
      talksTo: ['community', 'notify', 'staff', 'payment'],
      removable: false,
      color: 'c4',
      glyph: 'B',
      grid: {
        col: 1,
        row: 2,
      },
      simple: {
        what: 'Charges members for a plan, keeps invoices, handles refunds and pays creators their share.',
        meaning:
          'This is how you earn. A failed payment, a wrong refund or a wrong payout costs money directly.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: "A payment webhook can be an Edge Function that reads the raw body and checks the provider's signature (official example). It has no duplicate-event protection. Creator onboarding to the provider's split-payout product, the payout schedule, refunds, tax, disputes and reconciliation are yours.",
        },
        convex: {
          how: 'partly',
          note: 'A webhook is an HTTP action. An official component lists checkout, subscriptions and data sync with signature checks; creator payouts are not mentioned. Actions run at most once, so webhook work must be safe to repeat.',
        },
        custom: {
          how: 'custom',
          note: 'You build the webhook endpoint, subscription logic, creator payouts, refunds and invoices.',
        },
      },
    },
    {
      id: 'notify',
      name: 'Notifications',
      class: 'adopt',
      vendorClass: 'transactional email service',
      role: 'Receipts, welcome and reset notices, event reminders, optional digests with unsubscribe.',
      talksTo: ['community', 'billing', 'events', 'email'],
      removable: false,
      color: 'c5',
      glyph: 'N',
      grid: {
        col: 2,
        row: 2,
      },
      simple: {
        what: 'Sends the emails: receipts, welcome notes and event reminders.',
        meaning: 'If these fail, members miss receipts and payment problems.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Sign-in emails are built in and a custom mail server can be set. The docs advise your own email provider before production. Product emails go through an outside service. Not confirmed: any other email product.',
        },
        convex: {
          how: 'partly',
          note: 'Actions can call an email service. No sender product was read. Not confirmed.',
        },
        custom: {
          how: 'custom',
          note: 'You connect an email service and build the templates and the send queue.',
        },
      },
    },
    {
      id: 'events',
      name: 'Events calendar',
      class: 'build',
      role: 'Create an event, sign up, remind. No video hosting: a link to an outside tool. Optional: off in the smaller first version.',
      talksTo: ['community', 'notify'],
      removable: true,
      color: 'c6',
      glyph: 'E',
      grid: {
        col: 3,
        row: 2,
      },
      simple: {
        what: 'Creators list an event; members sign up and get a reminder.',
        meaning:
          'Optional and off in the smaller first version. It adds about 2 weeks, as an estimate.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables and row rules cover events and sign-ups. Reminders need a scheduled job: Cron is listed as Beta. The feature itself is yours.',
        },
        convex: {
          how: 'partly',
          note: 'Tables cover events and sign-ups. Scheduled reminders were not examined here: not confirmed. The feature itself is yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the events, the sign-up and the reminder schedule.',
        },
      },
    },
    {
      id: 'staff',
      name: 'Staff tools',
      class: 'build',
      role: 'Find a member or community, refund, suspend, restore. Every action goes into the audit log with a reason.',
      talksTo: ['community', 'billing'],
      removable: false,
      color: 'c7',
      glyph: 'S',
      grid: {
        col: 2,
        row: 3,
      },
      simple: {
        what: 'The tools your support team uses to look up a member or a community, refund, suspend or restore.',
        meaning:
          'Without them every problem needs a developer, and nothing records who did what.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'The developer dashboard can read tables but is not a support console. Staff roles come from claims and row rules; the screens are yours.',
        },
        convex: {
          how: 'partly',
          note: 'The developer dashboard is not a support console. Staff roles come from function checks; the screens are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the console and the staff roles.',
        },
      },
    },
    {
      id: 'payment',
      name: 'Payment provider',
      class: 'outside',
      role: 'Moves the card money, checks creator identity, pays out.',
      talksTo: ['billing'],
      removable: false,
      color: 'outside',
      glyph: 'P',
      grid: {
        col: 1,
        row: 3,
      },
      simple: {
        what: "The outside company that moves card money, checks creators' identity and pays them out.",
        meaning:
          'You never store card numbers. Its fees and rules apply to every sale.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        convex: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        custom: {
          how: 'custom',
          note: 'An outside service you connect yourself.',
        },
      },
    },
    {
      id: 'email',
      name: 'Email service',
      class: 'outside',
      role: 'Sends the notices.',
      talksTo: ['notify'],
      removable: false,
      color: 'outside',
      glyph: 'M',
      grid: {
        col: 3,
        row: 3,
      },
      simple: {
        what: 'The outside company that delivers your emails.',
        meaning: 'It decides whether emails reach the inbox.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'An outside service. Supabase lets you set a custom mail server for sign-in emails.',
        },
        convex: {
          how: 'custom',
          note: 'An outside service that actions call.',
        },
        custom: {
          how: 'custom',
          note: 'An outside service you connect yourself.',
        },
      },
    },
    {
      id: 'storage',
      name: 'File storage',
      class: 'outside',
      role: 'Stores uploaded files.',
      talksTo: ['content'],
      removable: false,
      color: 'outside',
      glyph: 'D',
      grid: {
        col: 2,
        row: 4,
      },
      simple: {
        what: 'The outside place where uploaded files are kept.',
        meaning:
          "Files are members' private material: a wrong link would leak it.",
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Storage: private buckets, links that expire, access by row rules, upload size cap set per plan (50 MB on Free). Daily database backups do not include stored files.',
        },
        convex: {
          how: 'partly',
          note: 'File links never expire. Private files must go through an HTTP action that checks the caller.',
        },
        custom: {
          how: 'custom',
          note: 'You pick and run a storage service and the link rules.',
        },
      },
    },
    {
      id: 'courses',
      name: 'Courses',
      class: 'build',
      role: 'Lessons in a set order, grouped in sections, with progress for each member. A lesson can be locked by plan. Video is a link to an outside tool. Optional: off in the smaller first version.',
      talksTo: ['community', 'content', 'leaderboard'],
      removable: true,
      color: 'c8',
      glyph: 'O',
      grid: {
        col: 3,
        row: 4,
      },
      simple: {
        what: 'Lessons in a set order, with progress for each member.',
        meaning:
          'Optional and off in the smaller first version. It adds about 4 weeks, as an estimate.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables and row rules cover lessons and progress; locking a lesson by plan is a rule you write. Video is a link to an outside tool. The feature itself is yours.',
        },
        convex: {
          how: 'partly',
          note: 'Document tables cover lessons and progress; locking a lesson by plan is a check you write in each function. Video is a link to an outside tool. The feature itself is yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the lessons, the progress and the plan locks.',
        },
      },
    },
    {
      id: 'directory',
      name: 'Member directory',
      class: 'build',
      role: 'A list of members who opt in, each with a short profile. A member can hide the profile. Search by name or topic. Optional: off in the smaller first version.',
      talksTo: ['community'],
      removable: true,
      color: 'c1',
      glyph: 'R',
      grid: {
        col: 1,
        row: 4,
      },
      simple: {
        what: 'A list of members who choose to be listed, each with a short profile.',
        meaning:
          'Optional and off in the smaller first version. It adds about 1 week, as an estimate. Members must be able to hide their profile.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables and row rules cover profiles that a member can hide. Search beyond simple filters: not confirmed. The feature itself is yours.',
        },
        convex: {
          how: 'partly',
          note: 'Document tables cover profiles. Search features: not confirmed. The feature itself is yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the profile model, the opt-in and the search.',
        },
      },
    },
    {
      id: 'leaderboard',
      name: 'Leaderboard',
      class: 'build',
      role: 'Points for posts, replies and course steps, and a ranked list for each community. A member can opt out. The creator sets the rules. Optional: off in the smaller first version.',
      talksTo: ['community', 'courses'],
      removable: true,
      color: 'c2',
      glyph: 'L',
      grid: {
        col: 2,
        row: 5,
      },
      simple: {
        what: 'Points for posts and replies, and a ranked list for each community.',
        meaning:
          'Optional and off in the smaller first version. It adds about 1 week, as an estimate. Members can opt out.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables cover points; the ranked list is a query you write. A Realtime product for live updates is listed in the docs; its limits were not checked here.',
        },
        convex: {
          how: 'partly',
          note: 'Live updates are covered when you use the Convex client libraries. The points rules are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the points rules and the ranked list.',
        },
      },
    },
  ],
  entities: [
    {
      id: 'account',
      name: 'Account',
      ownerPartId: 'identity',
      note: 'One person. Email, display name. Credentials live with the sign-in service.',
    },
    {
      id: 'community',
      name: 'Community',
      ownerPartId: 'community',
      note: 'Name, slug, creator, rules, status. The tenant key for every other row.',
    },
    {
      id: 'membership',
      name: 'Membership',
      ownerPartId: 'community',
      note: 'Account in a community with a role (owner, moderator, member) and a state (active, past due, ended).',
    },
    {
      id: 'post',
      name: 'Post and comment',
      ownerPartId: 'community',
      note: 'Author, community, body, state. Soft delete for moderation.',
    },
    {
      id: 'file',
      name: 'File',
      ownerPartId: 'content',
      note: 'Storage key, size, type, uploader, community.',
    },
    {
      id: 'event',
      name: 'Event and sign-up',
      ownerPartId: 'events',
      note: 'Start, link, capacity, attendees.',
    },
    {
      id: 'plan',
      name: 'Plan',
      ownerPartId: 'billing',
      note: 'Price, interval, currency, creator. Provider price id.',
    },
    {
      id: 'subscription',
      name: 'Subscription',
      ownerPartId: 'billing',
      note: 'Member, plan, state, period end. Provider ids only. Never a card number.',
    },
    {
      id: 'payout',
      name: 'Payout, refund and chargeback',
      ownerPartId: 'billing',
      note: 'Amount, fee, state, provider id. A refund keeps its reason. A chargeback keeps its state and the evidence deadline.',
    },
    {
      id: 'notice',
      name: 'Notice',
      ownerPartId: 'notify',
      note: 'Template, recipient, send state. No message body kept beyond the retention period.',
    },
    {
      id: 'audit',
      name: 'Audit entry',
      ownerPartId: 'staff',
      note: 'Who, what, when, why. Append only.',
    },
    {
      id: 'course',
      name: 'Course, lesson and progress',
      ownerPartId: 'courses',
      note: 'Sections, lessons, the plan that unlocks them, and the step each member has finished.',
    },
    {
      id: 'profile',
      name: 'Directory profile',
      ownerPartId: 'directory',
      note: 'Opt in. Display name, short text, topics. A member can hide it at any time.',
    },
    {
      id: 'score',
      name: 'Score',
      ownerPartId: 'leaderboard',
      note: 'Points per member per community, with the reason for each. A member can opt out.',
    },
  ],
  decisions: [
    buildPathDecisionFor({
      affects: ['identity', 'community', 'content', 'billing', 'storage'],
      mistakes: [
        'Choosing on price alone. Check the limits at 50,000 members.',
        'Skipping the test that a member of one community cannot read another.',
      ],
      ask: 'Compare Supabase, Convex and a custom build for my paid community. Which fits best and why?',
    }),
    {
      id: 'deployment',
      title: 'One program or separate services?',
      explain:
        'A program is one thing you deploy. Separate services are many programs that deploy on their own.',
      simple: {
        what: 'Decides whether the product is one program or several that run on their own.',
        meaning:
          'Starting with one is simpler and cheaper. Splitting a live system later takes weeks.',
      },
      expensive: true,
      affects: ['community', 'billing', 'notify'],
      options: [
        {
          id: 'one',
          label: 'One program with internal modules',
          recommended: true,
          description:
            'One thing to deploy, watch and pay for. Modules mark where to split later.',
          costNow: 'Low.',
          costLater: 'High. Splitting a live system takes weeks.',
          simple: {
            label: 'One program, split into parts inside',
            meaning:
              'One thing to put online, watch and pay for. The parts inside are marked, so you can split them later.',
          },
        },
        {
          id: 'many',
          label: 'Separate services from day one',
          description:
            'Each part deploys alone. Fits teams that release on their own schedule.',
          costNow: 'About twice the setup. Needs someone to run it.',
          costLater: 'High.',
          simple: {
            label: 'Many small programs from day one',
            meaning:
              'Each part goes online on its own. Fits teams that release on their own schedule.',
          },
        },
      ],
    },
    {
      id: 'datastore',
      title: 'Which data store holds the core records?',
      explain:
        'The data store keeps accounts, memberships, posts and money records. Moving it later means moving every record.',
      simple: {
        what: 'Decides where the accounts, memberships, posts and money records are kept.',
        meaning: 'Moving them later means moving every record.',
      },
      expensive: true,
      affects: ['community', 'billing', 'content'],
      options: [
        {
          id: 'relational',
          label: 'One relational database',
          recommended: true,
          description:
            'Memberships, plans and money need transactions and clear relations. Posts fit well too at this size.',
          costNow: 'Low.',
          costLater: 'High.',
          simple: {
            label: 'One well-organised store',
            meaning:
              'Memberships, plans and money need clear links between records. Posts fit well too at this size.',
          },
        },
        {
          id: 'relational-search',
          label: 'Relational database plus a search service',
          description: 'Adds fast full-text search across posts.',
          costNow: 'Medium: a second system to run.',
          costLater: 'Medium: it can be added later without moving records.',
          simple: {
            label: 'A well-organised store plus a search tool',
            meaning: 'Adds fast search across posts.',
          },
        },
      ],
    },
    {
      id: 'tenancy',
      title: 'How are communities kept apart?',
      explain:
        'A tenant is one community. This choice decides how data from different communities is separated.',
      simple: {
        what: "Decides how one community's data is kept apart from another's.",
        meaning:
          'It cannot be changed cheaply once communities have data in the system.',
      },
      expensive: true,
      affects: ['community', 'identity'],
      options: [
        {
          id: 'shared',
          label: 'Shared tables, a community id on every row',
          recommended: true,
          description:
            'One database. A check in one place stops reads across communities. An automated test proves it.',
          costNow: 'Low.',
          costLater: 'High. Changing the model means moving data.',
          simple: {
            label: 'One shared store, each community labelled',
            meaning:
              'Everything sits in one place and every item says which community it belongs to. Cheaper and easier to run.',
          },
        },
        {
          id: 'separate',
          label: 'A separate database per community',
          description:
            'Strong separation. Fits a few large customers, not hundreds of small ones.',
          costNow: 'High: provisioning and migrations per community.',
          costLater: 'High.',
          simple: {
            label: 'A separate store for each community',
            meaning:
              'Strong separation. Fits a few large customers, not hundreds of small ones.',
          },
        },
      ],
    },
    {
      id: 'auth',
      title: 'How do members sign in?',
      explain:
        'A sign-in service checks who a person is, resets passwords and blocks attacks. Changing it after launch is costly, because every member must move.',
      simple: {
        what: 'Decides who runs the sign-in for your members.',
        meaning:
          'Changing it after launch means every member must move to the new sign-in.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['identity'],
      options: [
        {
          id: 'hosted',
          label: 'Managed sign-in service',
          recommended: true,
          description:
            'Email link and social sign-in. You still own your member records.',
          costNow: 'About 2 days.',
          costLater: 'Low before launch. High after.',
        },
        {
          id: 'own',
          label: 'Your own login',
          description:
            'Full control of data. You carry password reset, lockout and breach duty.',
          costNow: 'About 2 to 3 weeks.',
          costLater: 'Medium before launch. High after.',
          simple: {
            label: 'Your own login',
            meaning:
              'Full control of the data. You build password reset and the blocking of repeated wrong guesses, and you carry the duty if data leaks.',
          },
        },
      ],
    },
    {
      id: 'payments',
      title: 'How does money reach creators?',
      explain:
        'Split payouts mean the provider divides each payment between the platform and the creator. Payout accounts are costly to change after launch. Every creator must connect a new account, and subscriptions must move.',
      simple: {
        what: "Decides how a member's payment reaches the creator.",
        meaning:
          'Changing it after launch means every creator must connect a new account.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['billing'],
      options: [
        {
          id: 'split',
          label: 'Payment provider with split payouts',
          recommended: true,
          description:
            'The provider checks creator identity, handles tax forms where it supports them, and pays out. Tax rules for your case still need a professional (see the legal seller).',
          costNow: 'About 1 week.',
          costLater:
            'Low before launch. High after: creators must connect new accounts and subscriptions must move.',
          simple: {
            label: 'A payment provider pays creators',
            meaning:
              'The provider checks who each creator is, handles tax forms where it can, and pays them out. Tax rules for your case still need a professional (see the legal seller).',
          },
        },
        {
          id: 'own-ledger',
          label: 'The platform collects and pays creators itself',
          description:
            'More control. You may need money-transmitter licences in some countries.',
          costNow: 'Weeks, plus legal advice.',
          costLater: 'High before and after launch.',
          simple: {
            label: 'You collect and pay creators yourself',
            meaning:
              'More control. You may need special money-handling licences in some countries.',
          },
        },
      ],
    },
    {
      id: 'legal-seller',
      title: 'Who is the legal seller to the member?',
      explain:
        'The legal seller is the party that sells the membership to the member. It owes the sales tax or VAT, issues the invoice, and carries refunds and chargebacks. It is costly to change after launch, because subscriptions, invoices and payout accounts must move. Rules differ by country. Ptah gives no tax or legal advice. Confirm this with a tax adviser or a lawyer before you decide.',
      simple: {
        what: 'Decides which party sells the membership to the member, in law.',
        meaning:
          'That party owes the sales tax, issues the invoice and carries chargebacks. Ask a tax adviser or a lawyer before you decide.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['billing', 'staff'],
      options: [
        {
          id: 'merchant-of-record',
          label: 'A merchant-of-record service',
          recommended: true,
          description:
            'A service sells to the member in its own name. It handles tax, invoices and chargebacks for you. It takes a higher fee. Check that it can pay creators.',
          costNow:
            'Medium: a higher fee on each sale, and a check of its creator payout support.',
          costLater:
            'Low before launch. High after: subscriptions and invoices must move.',
          simple: {
            label: 'A service sells to members for you',
            meaning:
              'A service sells in its own name. It handles tax, invoices and disputed card payments for you. It takes a higher fee. Check that it can pay creators.',
          },
        },
        {
          id: 'platform',
          label: 'The platform',
          description:
            'You sell to the member. You register for tax, issue invoices, handle chargebacks and then pay creators their share.',
          costNow:
            'Medium to high: tax registration, invoice set-up and professional advice.',
          costLater:
            'Low before launch. High after: subscriptions and invoices must move.',
          simple: {
            label: 'You sell to members',
            meaning:
              'You register for tax, send invoices, handle disputed card payments and then pay creators their share.',
          },
        },
        {
          id: 'creator',
          label: 'Each creator',
          description:
            'The creator sells in their own name. Each creator carries tax, invoices and chargebacks. This fits creators who run a business.',
          costNow:
            'Medium: each creator needs tax details and an identity check.',
          costLater:
            'Low before launch. High after: every creator must change how they sell.',
          simple: {
            label: 'Each creator sells',
            meaning:
              'The creator sells in their own name and carries tax, invoices and disputed card payments. Fits creators who run a business.',
          },
        },
      ],
    },
    {
      id: 'files',
      title: 'How are uploaded files stored?',
      explain:
        'Object storage keeps files outside the database and hands out time-limited links.',
      simple: {
        what: 'Decides whether members can upload files in the first version, and where the files are kept.',
        meaning:
          'Skipping uploads saves about 2 days. Adding them later is easy.',
      },
      expensive: false,
      affects: ['content'],
      options: [
        {
          id: 'object',
          label: 'Object storage with signed links',
          recommended: true,
          description: 'Size and type limits. Optional virus scan.',
          costNow: 'About 2 days.',
          costLater: 'Low.',
          simple: {
            label: 'Stored files with private download links',
            meaning: 'Size and type limits. Optional virus scan.',
          },
        },
        {
          id: 'none',
          label: 'No file uploads in the first version',
          description: 'Text and links only.',
          costNow: 'None.',
          costLater: 'Low.',
        },
      ],
    },
  ],
  crossCutting: [
    {
      id: 'signin',
      concern: 'Sign-in',
      approach:
        'A managed sign-in service. Email link and social sign-in. Multi-factor for staff and creators.',
      decisionId: 'auth',
    },
    {
      id: 'authz',
      concern: 'Authorization',
      approach:
        'Three roles per community: owner, moderator, member. One policy function answers every access question. Staff have separate roles.',
    },
    {
      id: 'tenant',
      concern: 'Tenant separation',
      approach:
        'Every community row carries a community id. One query layer adds it. A test proves a member of A cannot read B.',
      decisionId: 'tenancy',
    },
    {
      id: 'pay',
      concern: 'Payments, refunds and chargebacks',
      approach:
        "The provider holds card data. Webhooks are verified and idempotent. A refund is a provider call plus a membership update, recorded in the audit log. A chargeback is a reversal that the member's bank starts. The provider sends a webhook. The membership is paused, the evidence goes to the provider before the deadline, and the case goes into the audit log. The legal seller decides who bears the loss and the fee.",
      decisionId: 'payments',
    },
    {
      id: 'tax',
      concern: 'Tax and invoices',
      approach:
        'The legal seller decides who owes sales tax or VAT and who issues the invoice. Each sale gets an invoice or a receipt with the data your countries require. Tax rates and tax-ID checks come from the provider or a tax service. Know who registers, who collects and who files in each country. Tax rules differ by country and change. Confirm these questions with a tax adviser or a lawyer before launch. This blueprint is not tax or legal advice.',
      decisionId: 'legal-seller',
    },
    {
      id: 'email',
      concern: 'Email',
      approach:
        'Transactional notices only at first. Digests need an unsubscribe link and a consent record.',
    },
    {
      id: 'files',
      concern: 'Files',
      approach:
        'Object storage, signed links, size and type limits, one bucket per environment.',
      decisionId: 'files',
    },
    {
      id: 'audit',
      concern: 'Audit',
      approach:
        'Append-only log for money, role and staff actions. Kept for the period your country requires.',
    },
    {
      id: 'backup',
      concern: 'Backups',
      approach:
        'Daily database backup, 30-day retention, and a restore test before launch.',
    },
    {
      id: 'observe',
      concern: 'Observability',
      approach:
        'Structured logs, error tracking, an uptime check, and an alert when payment webhooks fail.',
    },
    {
      id: 'privacy',
      concern: 'Privacy',
      approach:
        'Collect the minimum. A member can export and delete their data. Country rules for consent and retention are a gap you fill.',
    },
  ],
  gaps: [
    {
      id: 'name',
      label: 'Project name',
      kind: 'text',
      why: 'Used for the folder, the repository and the first screen.',
    },
    {
      id: 'groups',
      label: 'User groups',
      kind: 'list',
      why: 'The blueprint assumes members, creators and staff. Add or remove groups.',
      prefill: ['Members', 'Creators', 'Platform staff'],
    },
    {
      id: 'countries',
      label: 'Countries for members and for creator payouts',
      kind: 'text',
      why: 'Decides which payment providers can work, tax and privacy rules, and currency. Confirm tax questions with a professional.',
    },
    {
      id: 'pricing',
      label: 'Pricing model and platform fee',
      kind: 'text',
      why: 'Creator sets the price or you set fixed tiers. The fee changes the payout design.',
    },
    {
      id: 'scale',
      label: 'Members in the first year',
      kind: 'text',
      why: 'Changes hosting and cost. The blueprint is sized for up to about 50,000.',
    },
    {
      id: 'deadline',
      label: 'Deadline',
      kind: 'text',
      why: 'Checked against the roadmap.',
    },
    {
      id: 'refund',
      label: 'Refund window and rules',
      kind: 'text',
      why: 'Sets the refund flow and how chargebacks are handled.',
    },
    {
      id: 'features',
      label: 'Features in or out',
      kind: 'features',
      why: 'The smaller first version is the recommendation. Each optional feature you turn on adds a part to the map and weeks to the roadmap.',
    },
  ],
  // Needs: product-kind knowledge for the build-path suggestion. The user's
  // own facts override each one.
  // - relationalData high: members, plans, posts, payouts and reports all
  //   join on a member or a community.
  // - liveScreens medium: comments and the feed gain from live updates, but
  //   a few seconds of delay is fine; nobody edits the same thing together.
  // - specialRules high: creator payouts, the platform fee and refunds are
  //   custom logic on every path.
  needs: {
    relationalData: 'high',
    liveScreens: 'medium',
    specialRules: 'high',
  },
  features: [
    {
      id: 'discussion',
      label: 'Posts, comments and reactions',
      summary: 'The core of the product.',
      kind: 'core',
      partIds: [],
      roadmapItemIds: [],
    },
    {
      id: 'files',
      label: 'File sharing',
      summary: 'Members attach files to posts.',
      kind: 'core',
      partIds: ['content'],
      roadmapItemIds: [],
    },
    {
      id: 'courses',
      label: 'Courses',
      summary: 'Lessons in sections, with progress for each member.',
      kind: 'optional',
      partIds: ['courses'],
      roadmapItemIds: ['r7'],
      weeksAdded: 4,
    },
    {
      id: 'events',
      label: 'Events calendar',
      summary: 'Events with sign-up and reminders.',
      kind: 'optional',
      partIds: ['events'],
      roadmapItemIds: ['r4'],
      weeksAdded: 2,
    },
    {
      id: 'directory',
      label: 'Member directory',
      summary: 'Members who opt in can find each other.',
      kind: 'optional',
      partIds: ['directory'],
      roadmapItemIds: ['r8'],
      weeksAdded: 1,
    },
    {
      id: 'leaderboard',
      label: 'Leaderboard',
      summary: 'Points and a ranked list for each community.',
      kind: 'optional',
      partIds: ['leaderboard'],
      roadmapItemIds: ['r9'],
      weeksAdded: 1,
    },
  ],
  scope: {
    v1: [
      'Sign up and sign in',
      'Create a community and set a price',
      'Join and pay, cancel, refund inside the window, handle chargebacks',
      'Invoices and tax set-up, confirmed with a professional',
      'Posts, comments and reactions',
      'Creator dashboard: members and revenue',
      'Creator payouts',
      'Staff tools for refund, suspend and audit',
      'Receipts and welcome notices by email',
    ],
    notYet: [
      {
        item: 'Direct messages',
        reason: 'Needs report and block tools first.',
        unblocks: 'After moderation tools are in use.',
      },
      {
        item: 'Mobile app',
        reason: 'The web app must work on a phone first.',
        unblocks: 'After 3 months of web usage data.',
      },
      {
        item: 'Live video hosting',
        reason: 'Costly vendor class. Link to an outside tool.',
        unblocks: 'When creators ask for it.',
      },
      {
        item: 'More than one currency',
        reason: 'Tax and payout rules multiply.',
        unblocks: 'After the first countries are stable.',
      },
      {
        item: 'Course certificates, quizzes and live cohorts',
        reason:
          'The optional Courses feature covers lessons and progress only.',
        unblocks: 'After Courses is in use and members ask for more.',
      },
      {
        item: 'Referral and affiliate',
        reason: 'Needs fraud checks.',
        unblocks: 'After payouts are stable.',
      },
      {
        item: 'Enterprise single sign-on',
        reason: 'No organization buyer in this blueprint.',
        unblocks: 'If the product moves to a B2B shape.',
      },
      {
        item: 'Public API',
        reason: 'No outside caller yet.',
        unblocks: 'When a partner needs it.',
      },
    ],
    v1Note:
      'The smaller first version has no optional feature. This is the recommendation. Add courses, an events calendar, a member directory or a leaderboard after launch, or turn them on in the next step.',
  },
  roadmap: [
    {
      id: 'r1',
      label: 'Foundation',
      weeks: 'Weeks 1 to 2',
      startWeek: 1,
      endWeek: 2,
      items: ['Sign-in and accounts', 'Create a community, roles'],
      dependsOnDecisions: ['auth', 'tenancy', 'deployment'],
      dependsOnParts: [],
    },
    {
      id: 'r1-access-rules',
      label: 'Access rules and tests',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write access rules for every table',
        'Test that one community cannot read another',
      ],
      dependsOnDecisions: ['build-path', 'tenancy'],
      dependsOnParts: ['community'],
      paths: ['supabase'],
      startWeek: 2,
      endWeek: 3,
    },
    {
      id: 'r1-function-checks',
      label: 'Access checks in code',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write the access check in every function',
        'Test that one community cannot read another',
      ],
      dependsOnDecisions: ['build-path', 'tenancy'],
      dependsOnParts: ['community'],
      paths: ['convex'],
      startWeek: 2,
      endWeek: 3,
    },
    {
      id: 'r1-custom',
      label: 'Set up your own services',
      weeks: 'Weeks 1 to 4',
      items: [
        'Choose and set up your own sign-in, data, files and hosting',
        'Write the access rules in your own code',
      ],
      dependsOnDecisions: ['build-path', 'deployment'],
      dependsOnParts: ['community'],
      paths: ['custom'],
      startWeek: 1,
      endWeek: 4,
    },
    {
      id: 'r2',
      label: 'Membership and billing',
      weeks: 'Weeks 3 to 5',
      startWeek: 3,
      endWeek: 5,
      items: [
        'Plans, join and pay',
        'Webhooks, receipts, invoices',
        'Cancel, refund and chargebacks',
      ],
      dependsOnDecisions: ['payments', 'legal-seller'],
      dependsOnParts: [],
    },
    {
      id: 'r3',
      label: 'Content',
      weeks: 'Weeks 6 to 8',
      startWeek: 6,
      endWeek: 8,
      items: ['Posts, comments, reactions', 'Files'],
      dependsOnDecisions: ['datastore', 'files'],
      dependsOnParts: ['content'],
    },
    {
      id: 'r4',
      label: 'Events calendar',
      weeks: 'Adds about 2 weeks',
      startWeek: 13,
      endWeek: 14,
      items: ['Events, sign-up, reminders'],
      dependsOnDecisions: [],
      dependsOnParts: ['events'],
    },
    {
      id: 'r5',
      label: 'Payouts and staff tools',
      weeks: 'Weeks 9 to 10',
      startWeek: 9,
      endWeek: 10,
      items: ['Creator payouts', 'Staff tools, audit log'],
      dependsOnDecisions: ['payments'],
      dependsOnParts: [],
    },
    {
      id: 'r7',
      label: 'Courses',
      weeks: 'Adds about 4 weeks',
      startWeek: 15,
      endWeek: 18,
      items: [
        'Sections and lessons',
        'Progress for each member',
        'Lock a lesson by plan',
      ],
      dependsOnDecisions: [],
      dependsOnParts: ['courses'],
    },
    {
      id: 'r8',
      label: 'Member directory',
      weeks: 'Adds about 1 week',
      startWeek: 19,
      endWeek: 19,
      items: ['Opt-in profiles', 'Search and hide profile'],
      dependsOnDecisions: [],
      dependsOnParts: ['directory'],
    },
    {
      id: 'r9',
      label: 'Leaderboard',
      weeks: 'Adds about 1 week',
      startWeek: 20,
      endWeek: 20,
      items: ['Points rules', 'Ranked list, opt out'],
      dependsOnDecisions: [],
      dependsOnParts: ['leaderboard'],
    },
    {
      id: 'r6',
      label: 'Hardening and launch',
      weeks: 'Weeks 11 to 12',
      startWeek: 11,
      endWeek: 12,
      items: [
        'Backup restore test',
        'Alerts, privacy export',
        'Launch checklist',
      ],
      dependsOnDecisions: [],
      dependsOnParts: [],
      followsOptional: true,
    },
  ],
  risks: [
    {
      id: 'risk-tax',
      label: 'Tax and invoices are not settled',
      kind: 'money',
      level: 'high',
      why: 'Nobody has chosen who sells to the member. That party owes the tax, and rules differ by country (estimate). Ptah gives no tax or legal advice. Ask a tax adviser or a lawyer.',
      decisionId: 'legal-seller',
    },
    {
      id: 'risk-time',
      label: 'The core plan fills about 12 weeks',
      kind: 'time',
      level: 'medium',
      why: 'The core plan fills about 12 weeks (estimate). Each optional feature adds weeks and moves the launch. The build path changes how long the first weeks take.',
      decisionId: 'build-path',
    },
    {
      id: 'risk-cost',
      label: 'Platform cost grows with members',
      kind: 'money',
      level: 'medium',
      why: 'Free plans do not fit a live community. Cost grows with members, files and traffic (estimate). Check current terms.',
      decisionId: 'build-path',
    },
    {
      id: 'risk-signin',
      label: 'Sign-in can still change cheaply',
      kind: 'time',
      level: 'low',
      why: 'Sign-in is not chosen yet. Changing it before launch is cheap. Changing it after launch moves every member (estimate).',
      decisionId: 'auth',
    },
  ],
  terms: [],
};
