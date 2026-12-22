/* eslint-disable max-lines -- authored content, one data file per blueprint */
import type { Blueprint } from '../blueprint.types';
import { buildPathDecisionFor } from './build-path.decision';

/**
 * Blueprint: B2B SaaS workspace. DRAFT content: days, weeks and cost words are estimates.
 * Part colours are state palette slots and entity owners are part ids; the
 * schema (`BlueprintSchema`) and its spec enforce both.
 */
export const B2B_SAAS_WORKSPACE_BLUEPRINT: Blueprint = {
  schemaVersion: 1,
  id: 'b2b-saas-workspace',
  version: '0.1.0',
  provenance: {
    status: 'draft',
    maintainer: 'Ptah',
    reviewedOn: '2026-12-22',
    sourceLabel: 'From blueprint: B2B SaaS workspace, v0.1.0',
    note: 'Draft for the user\'s review. Not yet checked against a real project. Costs in days and weeks are estimates. Build-path notes come from research dated 2026-12-22; plans, prices and limits change, and items marked "not confirmed" were not found in the sources.',
    estimateNote:
      'Days, weeks and the cost words Low, Medium and High are draft estimates, not quotes. Check them against your own team and prices.',
  },
  title: 'B2B SaaS workspace',
  shortName: 'B2B workspace',
  summary:
    'A shared workspace that companies buy for their teams. Each company is an organization with members, roles, a plan and an admin console. Sized for a medium product: up to about 500 organizations and 20,000 seats.',
  matchHints: [
    'team',
    'teams',
    'workspace',
    'organization',
    'organisation',
    'seats',
    'saas',
    'b2b',
    'companies',
    'admin',
    'sso',
  ],
  forWhom: [
    'A company that sells a team product to other companies, billed per seat or per plan.',
    'A product where each customer is an organization with its own members, roles and settings.',
  ],
  notFor: [
    {
      when: 'You sell to individual people, not companies.',
      instead: 'A product with single accounts. No organizations or seats.',
    },
    {
      when: 'One company, internal users only.',
      instead: 'An internal tool: no billing, simpler sign-in.',
    },
    {
      when: 'Customers must be checked by a regulator or need a compliance certificate on day one (health, finance, public sector).',
      instead:
        'Start without a blueprint. Rules differ by country and need a specialist.',
    },
    {
      when: 'You expect more than about 2,000 organizations or 100,000 seats at launch.',
      instead: 'A scale-first design. This blueprint is sized for medium.',
    },
    {
      when: "You sell members-only access to a creator's community.",
      instead: 'The paid community blueprint.',
    },
  ],
  groups: [
    {
      id: 'members',
      label: 'Organization members',
      description: 'People who use the workspace every day.',
      journeys: [
        {
          id: 'join',
          title: 'Join and work',
          steps: [
            'Get an invitation by email',
            'Sign in or create an account',
            'Accept and land in the organization',
            'Use the core workspace',
            'Switch organization if you belong to several',
          ],
        },
        {
          id: 'leave',
          title: 'Leave',
          steps: [
            'Open the profile',
            'Leave the organization',
            'Keep your account for other organizations',
          ],
        },
      ],
    },
    {
      id: 'admins',
      label: 'Organization admins',
      description: 'Owners and admins who run an organization and pay for it.',
      journeys: [
        {
          id: 'start',
          title: 'Start an organization',
          steps: [
            'Create an account',
            'Create the organization',
            'Choose a plan and pay',
            'Get an invoice or a receipt',
            'Invite the first teammates',
          ],
        },
        {
          id: 'manage',
          title: 'Manage the team',
          steps: [
            'See members and seats in use',
            'Change a role or remove a member',
            'Add seats or change plan',
            'Set up single sign-on (optional: Single sign-on)',
            'Connect another tool (optional: Integrations and webhooks)',
          ],
        },
        {
          id: 'review',
          title: 'Review and cancel',
          steps: [
            'Read invoices',
            'Read the audit log',
            'Export data (optional: Data import and export)',
            'Cancel and keep access until the period ends',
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
            'Find the organization',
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
      name: 'Identity and sign-in',
      class: 'adopt',
      vendorClass: 'managed sign-in service',
      role: 'Accounts, sign-in, password and device security. One account belongs to one person and can belong to several organizations. The roles inside an organization are kept in Organizations.',
      talksTo: ['orgs', 'invites', 'sso'],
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
          "A mistake here lets the wrong person into a customer's data. Changing the sign-in service after customers arrive is costly.",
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
      id: 'orgs',
      name: 'Organizations, members and roles',
      class: 'build',
      role: 'Organizations (one per customer company), the people who belong to each, and their roles: owner, admin and member. This is the tenant: every row of data carries an organization id.',
      talksTo: [
        'identity',
        'core',
        'invites',
        'billing',
        'admin',
        'staff',
        'audit',
        'sso',
        'integrations',
        'roles',
        'data-io',
      ],
      removable: false,
      color: 'c2',
      glyph: 'O',
      grid: {
        col: 2,
        row: 1,
      },
      simple: {
        what: 'Keeps each customer company and its people apart from every other company.',
        meaning:
          "If this is wrong, one customer can see another customer's data. It is the hardest part to change later.",
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'No built-in organization object. You add an organization id to every table and write row rules that compare it with a value the server puts in the sign-in token (a pattern the docs describe). A removed member keeps access until the token is refreshed.',
        },
        convex: {
          how: 'partly',
          note: 'No built-in organization object. You add an organization id to every record, keep a membership table and wrap every function so it checks membership. Third-party organization components exist: not vetted.',
        },
        custom: {
          how: 'custom',
          note: 'You design the organization model, the access checks and the tests that prove separation.',
        },
      },
    },
    {
      id: 'core',
      name: 'Core workspace',
      class: 'build',
      role: 'The thing teams do together in your product: for example projects, documents, tickets or reports. You define it in the gaps step. Every item belongs to one organization.',
      talksTo: [
        'orgs',
        'billing',
        'notify',
        'audit',
        'storage',
        'integrations',
        'data-io',
      ],
      removable: false,
      color: 'c3',
      glyph: 'W',
      grid: {
        col: 3,
        row: 1,
      },
      simple: {
        what: 'The product itself: the shared space where a team gets its work done.',
        meaning:
          'This is where most of the build time goes. Its size depends on what you choose to build.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Database, row rules and file storage are covered. A Realtime product is listed in the docs (live updates); its limits were not checked here. The feature itself is yours.',
        },
        convex: {
          how: 'partly',
          note: 'Database and live updates are covered when you use the Convex client libraries. The feature itself is yours. Teams that need SQL reports or a plain Postgres exit are a weaker fit.',
        },
        custom: {
          how: 'custom',
          note: 'You build the data model, the screens and the live behaviour.',
        },
      },
    },
    {
      id: 'invites',
      name: 'Invitations',
      class: 'build',
      role: 'An admin invites a person by email. The link works once, expires, and joins the person to that organization with a chosen role. A person who already has an account can accept it without a second sign-up.',
      talksTo: ['identity', 'orgs', 'notify', 'admin'],
      removable: false,
      color: 'c4',
      glyph: 'T',
      grid: {
        col: 2,
        row: 2,
      },
      simple: {
        what: 'How a team grows: an admin sends a link and the new person joins.',
        meaning:
          'A weak invitation flow lets strangers join a company or leaves old invites open for ever.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'The invitation table, the one-time link and the expiry are yours. Sign-in emails are built in, but whether the platform can send an invitation into your own tables is not confirmed.',
        },
        convex: {
          how: 'custom',
          note: 'The invitation records and expiry are yours. Scheduled functions can clean up expired invitations.',
        },
        custom: {
          how: 'custom',
          note: 'You build the invitation records, links and expiry.',
        },
      },
    },
    {
      id: 'billing',
      name: 'Billing and seats',
      class: 'adopt',
      vendorClass: 'payment provider with subscription billing',
      role: "Plans, subscriptions per organization, seat counts or plan limits, invoices, refunds, chargebacks and payment failures. The provider holds card data. This part keeps only the provider's ids, the plan and the subscription state.",
      talksTo: ['orgs', 'core', 'notify', 'admin', 'staff', 'payment'],
      removable: false,
      color: 'c5',
      glyph: 'B',
      grid: {
        col: 1,
        row: 2,
      },
      simple: {
        what: 'Charges each company for its plan or its seats and keeps the invoices.',
        meaning:
          'This is how you earn. A failed payment or a wrong seat count costs money directly.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: "A payment webhook can be an Edge Function that reads the raw body and checks the provider's signature (official example). It has no duplicate-event protection. You still build plan limits, seat counting, subscription states, refunds, tax and dispute handling.",
        },
        convex: {
          how: 'partly',
          note: 'A webhook is an HTTP action. An official component lists checkout, subscriptions and data sync with signature checks; per-seat quantity is not confirmed. Actions run at most once, so webhook work must be safe to repeat.',
        },
        custom: {
          how: 'custom',
          note: 'You build the webhook endpoint, subscription logic, seat counting and invoices.',
        },
      },
    },
    {
      id: 'notify',
      name: 'Notifications',
      class: 'adopt',
      vendorClass: 'transactional email service',
      role: 'Invitations, receipts, payment-failed notices, password resets, plan-limit warnings and security notices. Marketing mail is a separate list with its own consent.',
      talksTo: ['core', 'invites', 'billing', 'admin', 'email'],
      removable: false,
      color: 'c6',
      glyph: 'N',
      grid: {
        col: 3,
        row: 2,
      },
      simple: {
        what: 'Sends the emails: invitations, receipts, warnings.',
        meaning:
          'If these fail, customers cannot join, do not see invoices and miss payment problems.',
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
      id: 'admin',
      name: 'Admin console',
      class: 'build',
      role: "The screens for an organization's owner and admins: members and roles, invitations, plan and seats, invoices, settings, and a view of the organization's audit log.",
      talksTo: ['orgs', 'invites', 'billing', 'notify', 'audit', 'roles'],
      removable: false,
      color: 'c7',
      glyph: 'A',
      grid: {
        col: 2,
        row: 3,
      },
      simple: {
        what: "The control panel a customer's admin uses to run their own team.",
        meaning:
          'Customers expect to manage people and billing without writing to you.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: "The platform dashboard is for developers, not for your customers' admins. You build these screens; roles come from token claims and row rules.",
        },
        convex: {
          how: 'partly',
          note: "The platform dashboard is for developers, not for your customers' admins. You build these screens; roles come from function checks.",
        },
        custom: {
          how: 'custom',
          note: 'You build the screens and the role checks.',
        },
      },
    },
    {
      id: 'staff',
      name: 'Support tools',
      class: 'build',
      role: "For your own team: find an organization, see its plan and state, refund, suspend, restore. Looking inside a customer's workspace needs a recorded reason. Every action goes into the audit log.",
      talksTo: ['orgs', 'billing', 'audit'],
      removable: false,
      color: 'c8',
      glyph: 'S',
      grid: {
        col: 1,
        row: 4,
      },
      simple: {
        what: 'The tools your support team uses to help or stop a customer.',
        meaning:
          'Without them every problem needs a developer, and there is no record of who did what.',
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
      id: 'audit',
      name: 'Audit log',
      class: 'build',
      role: "An append-only record of who did what and when: sign-ins, role changes, invitations, plan changes, exports and every staff action. Each customer admin sees their own organization's entries.",
      talksTo: [
        'orgs',
        'core',
        'admin',
        'staff',
        'sso',
        'integrations',
        'data-io',
      ],
      removable: false,
      color: 'c1',
      glyph: 'U',
      grid: {
        col: 2,
        row: 4,
      },
      simple: {
        what: 'A record of important actions that nobody can edit.',
        meaning:
          'Business customers ask for it before they buy, and it settles disputes.',
      },
      pathMap: {
        supabase: {
          how: 'gap',
          note: "Platform logs cover platform events, not your customers' actions. You write an app-level table that only accepts new rows. Not confirmed: any other audit option.",
        },
        convex: {
          how: 'gap',
          note: 'The team audit log covers actions on the Convex team, not actions in your app. You write your own table that only accepts new rows.',
        },
        custom: {
          how: 'custom',
          note: 'You build the log, its retention and its screens.',
        },
      },
    },
    {
      id: 'payment',
      name: 'Payment provider',
      class: 'outside',
      role: 'Moves the card money, keeps card data, sends invoices on request and reports failures.',
      talksTo: ['billing'],
      removable: false,
      color: 'outside',
      glyph: 'P',
      grid: {
        col: 1,
        row: 3,
      },
      simple: {
        what: 'The outside company that handles card payments.',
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
          note: 'An outside service on every path. You connect it yourself.',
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
      role: 'Stores files that teams attach in the workspace, with signed links, size limits and a scan if you choose.',
      talksTo: ['core', 'data-io'],
      removable: false,
      color: 'outside',
      glyph: 'D',
      grid: {
        col: 3,
        row: 4,
      },
      simple: {
        what: 'The outside place where uploaded files are kept.',
        meaning: 'Files are customer data: a wrong link would leak it.',
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Storage: private buckets, links that expire, access by row rules, upload size cap set per plan (50 MB on Free). Daily database backups do not include stored files.',
        },
        convex: {
          how: 'partly',
          note: 'File links never expire and anyone with the link can open the file; to apply rules, serve files through an HTTP action. An expiring-link component exists: not vetted.',
        },
        custom: {
          how: 'custom',
          note: 'You pick and run a storage service, the link rules and any virus scan.',
        },
      },
    },
    {
      id: 'sso',
      name: 'Single sign-on',
      class: 'adopt',
      vendorClass: 'sign-in service with enterprise single sign-on',
      role: "Lets a customer's staff sign in with the company's own identity system (for example a work Google or Microsoft account). An admin sets up the connection and may require it for all members. Optional: off in the smaller first version.",
      talksTo: ['identity', 'orgs', 'audit', 'customer-idp'],
      removable: true,
      color: 'c2',
      glyph: 'X',
      grid: {
        col: 1,
        row: 5,
      },
      simple: {
        what: 'Staff of a customer company sign in with their work account instead of a new password.',
        meaning:
          'Larger companies often require it before they buy. It also adds setup work for every such customer.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'SAML 2.0 single sign-on is listed as built in. Not confirmed: which plan includes it, automatic user provisioning and the setup work for each customer.',
        },
        convex: {
          how: 'gap',
          note: 'Convex Auth v2 has no SAML and no automatic user provisioning (its docs say so). A third-party sign-in provider may add them: not confirmed for any named provider.',
        },
        custom: {
          how: 'custom',
          note: 'You build SAML or OpenID Connect support for each customer, or buy a service.',
        },
      },
    },
    {
      id: 'customer-idp',
      name: 'Customer identity system',
      class: 'outside',
      role: 'The identity system a customer already runs. It proves that a person works at that company.',
      talksTo: ['sso'],
      removable: true,
      color: 'outside',
      glyph: 'Y',
      grid: {
        col: 1,
        row: 6,
      },
      simple: {
        what: "The customer's own company login system.",
        meaning: "You do not control it. Setup needs the customer's IT team.",
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Outside system owned by the customer.',
        },
        convex: {
          how: 'custom',
          note: 'Outside system owned by the customer.',
        },
        custom: {
          how: 'custom',
          note: 'Outside system owned by the customer.',
        },
      },
    },
    {
      id: 'integrations',
      name: 'Integrations and webhooks',
      class: 'build',
      role: "API keys for each organization, a public API and outgoing webhooks. A webhook is a message your product sends to a customer's system when something happens. Retries and a delivery log are included. Optional: off in the smaller first version.",
      talksTo: ['orgs', 'core', 'audit'],
      removable: true,
      color: 'c3',
      glyph: 'G',
      grid: {
        col: 2,
        row: 5,
      },
      simple: {
        what: 'Lets other tools read your data and get messages when something happens.',
        meaning:
          'Customers with their own systems often ask for it. It adds support work and a promise to keep the connection stable.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'A REST API over the tables and Edge Functions are available. Edge Functions have a time cap (150 s on Free, 400 s on Pro). Retry logic, key storage and delivery logs are yours. Cron is Beta and Queues is Public Alpha.',
        },
        convex: {
          how: 'partly',
          note: 'HTTP actions can serve an API. Actions run at most once with no automatic retry, so you build retries and delivery logs.',
        },
        custom: {
          how: 'custom',
          note: 'You build the API, key handling, delivery queue and retries.',
        },
      },
    },
    {
      id: 'roles',
      name: 'Custom roles',
      class: 'build',
      role: 'An admin builds their own role from a list of permissions. Without this feature there are three fixed roles. Optional: off in the smaller first version.',
      talksTo: ['orgs', 'admin'],
      removable: true,
      color: 'c4',
      glyph: 'R',
      grid: {
        col: 3,
        row: 5,
      },
      simple: {
        what: 'Customers define who may do what, beyond owner, admin and member.',
        meaning:
          'Useful for bigger teams. Every feature must then check permissions one by one.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Permissions can be stored in tables and checked in row rules or token claims; the editor and checks are yours.',
        },
        convex: {
          how: 'partly',
          note: 'Permissions can be stored in tables and checked in your function wrappers; the editor and checks are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the permission model and the editor.',
        },
      },
    },
    {
      id: 'data-io',
      name: 'Data import and export',
      class: 'build',
      role: "An admin exports their organization's data or imports it from a file. Large jobs run in the background. Optional: off in the smaller first version.",
      talksTo: ['orgs', 'core', 'audit', 'storage'],
      removable: true,
      color: 'c5',
      glyph: 'Z',
      grid: {
        col: 2,
        row: 6,
      },
      simple: {
        what: 'A customer can take their data out or bring existing data in.',
        meaning:
          'It lowers the fear of lock-in for buyers and helps with deletion requests.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: "A database dump gives you a copy, not one organization's data. Big exports need a background job because Edge Functions have a time cap. The export and import screens are yours.",
        },
        convex: {
          how: 'partly',
          note: 'A snapshot export covers the whole deployment, not one organization. Actions can run up to about 25 to 30 minutes. Per-organization export is yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build export and import, and the background jobs.',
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
      id: 'organization',
      name: 'Organization',
      ownerPartId: 'orgs',
      note: 'Name, slug, owner, status, plan. The tenant key for every other row.',
    },
    {
      id: 'member',
      name: 'Member',
      ownerPartId: 'orgs',
      note: 'An account in an organization with a role (owner, admin, member) and a state (invited, active, removed).',
    },
    {
      id: 'invitation',
      name: 'Invitation',
      ownerPartId: 'invites',
      note: 'Email, role, who invited, expiry, state. The link works once.',
    },
    {
      id: 'item',
      name: 'Workspace item',
      ownerPartId: 'core',
      note: 'The thing teams create. Organization, creator, content, state. Shape depends on your product.',
    },
    {
      id: 'file',
      name: 'File',
      ownerPartId: 'storage',
      note: 'Storage key, size, type, uploader, organization.',
    },
    {
      id: 'plan',
      name: 'Plan',
      ownerPartId: 'billing',
      note: 'Price, interval, seat rule, limits. Provider price id.',
    },
    {
      id: 'subscription',
      name: 'Subscription',
      ownerPartId: 'billing',
      note: 'Organization, plan, seat count, state, period end. Provider ids only. Never a card number.',
    },
    {
      id: 'invoice',
      name: 'Invoice, payment and dispute',
      ownerPartId: 'billing',
      note: 'Amount, tax data, state, provider id. A refund keeps its reason. A chargeback keeps its state and the evidence deadline.',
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
      ownerPartId: 'audit',
      note: 'Who, what, when, why, organization. Append only.',
    },
    {
      id: 'connection',
      name: 'Single sign-on connection',
      ownerPartId: 'sso',
      note: 'Organization, identity system, state, whether it is required.',
    },
    {
      id: 'api-key',
      name: 'API key and webhook',
      ownerPartId: 'integrations',
      note: 'Organization, scope, last used, target address, delivery log. Keys are stored hashed.',
    },
    {
      id: 'role',
      name: 'Custom role',
      ownerPartId: 'roles',
      note: 'Organization, name, permission list.',
    },
    {
      id: 'export',
      name: 'Export or import job',
      ownerPartId: 'data-io',
      note: 'Organization, kind, state, file, expiry of the download link.',
    },
  ],
  decisions: [
    buildPathDecisionFor({
      affects: ['identity', 'orgs', 'core', 'billing', 'storage'],
      mistakes: [
        'Choosing on price alone. Check the limits at your expected seats and organizations.',
        'Skipping the test that one organization cannot read another.',
        'Forgetting that single sign-on for a customer needs extra work on every path.',
      ],
      ask: 'Compare Supabase, Convex and a custom build for my B2B workspace. Which fits best and why?',
    }),
    {
      id: 'tenancy',
      title: 'How are customer organizations kept apart?',
      explain:
        'A tenant is one customer organization. This choice decides how data from different organizations is separated. Changing it later means moving every record.',
      simple: {
        what: "Decides how one company's data is kept apart from another's.",
        meaning:
          'It cannot be changed cheaply once customers have data in the system.',
      },
      expensive: true,
      affects: ['orgs', 'identity', 'core'],
      options: [
        {
          id: 'shared',
          label: 'Shared tables, an organization id on every row',
          recommended: true,
          description:
            'One database. A check in one place stops reads across organizations, and an automated test proves it.',
          costNow: 'Low.',
          costLater: 'High. Changing the model means moving data.',
          simple: {
            label: 'One shared store, each customer labelled',
            meaning:
              'Everything sits in one place and every item says which customer it belongs to. One check in one place stops reads across customers, and an automated test proves it.',
          },
        },
        {
          id: 'schema',
          label: 'A separate schema for each organization',
          description:
            'One database server, one set of tables for each customer. Easier to explain to a cautious buyer, harder to update: every change runs once for each customer.',
          costNow: 'Medium: scripts for each new customer and each update.',
          costLater: 'High.',
          simple: {
            label: 'One store, a separate section for each customer',
            meaning:
              'Each customer gets its own section inside one store. Easier to explain to a cautious buyer, harder to update: every change runs once for each customer.',
          },
        },
        {
          id: 'database',
          label: 'A separate database for each organization',
          description:
            'The strongest separation. Fits a few large customers, not hundreds of small ones.',
          costNow: 'High: set-up and updates for each customer.',
          costLater: 'High.',
          simple: {
            label: 'A separate store for each customer',
            meaning:
              'The strongest separation. Fits a few large customers, not hundreds of small ones.',
          },
        },
      ],
    },
    {
      id: 'auth',
      title: 'How do people sign in and belong to organizations?',
      explain:
        'The authentication model says who an account is and how it relates to organizations. A person can have one account that joins several organizations, or a separate account in each. A sign-in service checks identity, resets passwords and blocks attacks. Changing the model after launch is costly, because every account must move.',
      simple: {
        what: 'Decides whether one person has one account for all their companies, and who runs the sign-in.',
        meaning:
          'Moving people to a different model after launch means asking every customer to sign up again.',
      },
      expensive: true,
      affects: ['identity', 'orgs', 'invites', 'sso'],
      options: [
        {
          id: 'hosted-many',
          label: 'Managed sign-in service, one account for many organizations',
          recommended: true,
          description:
            'A person signs in once and switches organization. Invitations attach an existing account. You still own your member records.',
          costNow: 'About 1 week.',
          costLater: 'Low before launch. High after.',
        },
        {
          id: 'hosted-per-org',
          label:
            'Managed sign-in service, a separate account in each organization',
          description:
            'Simpler rules, but a consultant in three companies needs three accounts and three passwords.',
          costNow: 'About 1 week.',
          costLater:
            'High: merging accounts later means asking people to choose.',
        },
        {
          id: 'own',
          label: 'Your own login',
          description:
            'Full control of data. You carry password reset, lockout, multi-factor and breach duty.',
          costNow: 'About 3 to 4 weeks.',
          costLater: 'Medium before launch. High after.',
          simple: {
            label: 'Your own login',
            meaning:
              'Full control of the data. You build password reset, a second sign-in step and the blocking of repeated wrong guesses, and you carry the duty if data leaks.',
          },
        },
      ],
    },
    {
      id: 'datastore',
      title: 'Which data store holds the core records?',
      explain:
        'The data store keeps organizations, members, plans, workspace items and the audit log. Moving it later means moving every record.',
      simple: {
        what: 'Decides where all your records live.',
        meaning: 'Switching later is a migration project that can take weeks.',
      },
      expensive: true,
      affects: ['orgs', 'core', 'billing', 'audit'],
      options: [
        {
          id: 'relational',
          label: 'One relational database',
          recommended: true,
          description:
            'Organizations, members, plans and money need clear relations and all-or-nothing updates. It handles reports for customers well.',
          costNow: 'Low.',
          costLater: 'High.',
          simple: {
            label: 'One well-organised store',
            meaning:
              'Organizations, members, plans and money need clear links between records, and changes that either fully happen or not at all. Reports for customers are easy.',
          },
        },
        {
          id: 'relational-search',
          label: 'Relational database plus a search service',
          description: 'Adds fast full-text search inside a workspace.',
          costNow: 'Medium: a second system to run.',
          costLater: 'Medium: it can be added later without moving records.',
          simple: {
            label: 'A well-organised store plus a search tool',
            meaning: 'Adds fast search inside a workspace.',
          },
        },
        {
          id: 'document',
          label: 'A document database',
          description:
            'Fast to start when the shape of the data changes often. Weaker for reports and for money records that must stay consistent.',
          costNow: 'Low.',
          costLater: 'High.',
          simple: {
            label: 'A flexible store for loose records',
            meaning:
              'Fast to start when the shape of the data changes often. Weaker for reports and for money records that must stay consistent.',
          },
        },
      ],
    },
    {
      id: 'deployment',
      title: 'One program or separate services?',
      explain:
        'A program is one thing you deploy. Separate services are many programs that deploy on their own.',
      simple: {
        what: 'Decides whether the product runs as one piece or many pieces.',
        meaning:
          'One piece is cheaper and faster to run. Splitting a live system later takes weeks.',
      },
      expensive: true,
      affects: ['orgs', 'core', 'billing', 'integrations'],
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
      id: 'legal-seller',
      title: 'Who is the legal seller and billing owner?',
      explain:
        "The legal seller is the party that sells the subscription to the customer company. It owes the sales tax or VAT, issues the invoice, and carries refunds and chargebacks. A chargeback is a reversal that the customer's bank starts. It is costly to change after launch, because subscriptions, invoices and contracts must move. Rules differ by country. Ptah gives no tax or legal advice. Confirm this with a tax adviser or a lawyer before you decide.",
      simple: {
        what: 'Decides which company sells to your customers and owns tax, invoices and disputes.',
        meaning:
          'Changing it after launch means new contracts and moving every subscription. Ptah gives no tax or legal advice.',
      },
      expensive: true,
      affects: ['billing', 'staff', 'admin'],
      options: [
        {
          id: 'merchant-of-record',
          label: 'A merchant-of-record service',
          recommended: true,
          description:
            'A service sells to the customer in its own name. It handles tax, invoices and chargebacks for you. It takes a higher fee. Check that it supports business customers, invoices and your countries.',
          costNow: 'Medium: a higher fee on each sale.',
          costLater:
            'Low before launch. High after: subscriptions and invoices must move.',
          simple: {
            label: 'A service sells for you',
            meaning:
              'A service sells to the customer in its own name. It handles tax, invoices and disputed card payments for you. It takes a higher fee. Check that it supports business customers, invoices and your countries.',
          },
        },
        {
          id: 'your-company',
          label: "Your company, with the provider's tax tool",
          description:
            'You sell to the customer. You register for tax, issue invoices and handle chargebacks. A tax tool calculates the rates. In some countries a business customer reports the tax itself; whether that applies is for a tax adviser.',
          costNow:
            'Medium to high: tax registration, invoice set-up and professional advice.',
          costLater:
            'Low before launch. High after: subscriptions and invoices must move.',
          simple: {
            label: "Your company, with the provider's tax tool",
            meaning:
              'You sell to the customer. You register for tax, send invoices and handle disputed card payments. A tax tool calculates the rates. In some countries a business customer reports the tax itself; whether that applies is for a tax adviser.',
          },
        },
        {
          id: 'your-company-manual',
          label: 'Your company, with invoices made by hand',
          description:
            'Fits a small number of large contracts. Does not scale to many small customers.',
          costNow: 'Low at first, high as customers grow.',
          costLater: 'High.',
        },
      ],
    },
    {
      id: 'pricing',
      title: 'How do you charge?',
      explain:
        'A seat is one person who uses the product in an organization. A plan is a fixed package with a price and limits. Changing how you charge after customers have signed up usually needs their agreement.',
      simple: {
        what: 'Decides if customers pay per person, per package, or a mix.',
        meaning:
          'It sets your income and how it grows. Changing it later affects existing customers.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['billing', 'admin', 'core'],
      options: [
        {
          id: 'per-seat',
          label: 'Per seat',
          recommended: true,
          description:
            'The price grows with the number of people. The seat count must stay correct when people join or leave.',
          costNow: 'About 1 week more than flat plans.',
          costLater: 'Medium before launch. High after.',
        },
        {
          id: 'per-plan',
          label: 'Per plan, a flat price',
          description:
            'Packages with limits (for example projects or storage). Simple to explain and to build.',
          costNow: 'Base cost.',
          costLater: 'Medium before launch. High after.',
        },
        {
          id: 'hybrid',
          label: 'A plan with seats included and extra seats',
          description:
            'Combines both. More to explain, more to build and test.',
          costNow: 'About 2 weeks more than flat plans.',
          costLater: 'High after.',
        },
      ],
    },
    {
      id: 'payments',
      title: 'How do customers pay?',
      explain:
        'A payment provider holds card data and keeps your system out of card-industry security rules. Large customers often want a yearly invoice and a bank transfer instead of a card.',
      simple: {
        what: 'Decides how money reaches you: card, invoice or both.',
        meaning:
          'Large customers often refuse to pay by card. Adding invoices later is possible but needs new set-up.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['billing', 'payment'],
      options: [
        {
          id: 'card',
          label: 'Card payments through a payment provider',
          recommended: true,
          description:
            'Monthly or yearly subscription, charged by card. The provider holds card data.',
          costNow: 'About 1 week.',
          costLater:
            'Low before launch. High after: customers must enter their card again.',
        },
        {
          id: 'card-invoice',
          label: 'Card, plus invoice and bank transfer for larger customers',
          description:
            'Adds payment by invoice with a due date and reminders. Needs a person who checks that money arrived.',
          costNow: 'About 2 weeks.',
          costLater: 'Medium.',
        },
        {
          id: 'manual',
          label: 'Invoices only, handled by hand',
          description: 'Fits a few large contracts. No self-service sign-up.',
          costNow: 'Low.',
          costLater: 'High: every customer must change how they pay.',
        },
      ],
    },
    {
      id: 'region',
      title: 'Where is customer data stored?',
      explain:
        'Some customers need their data to stay in a country or a region. The place where the database and files run is chosen when you set up hosting. Moving later means moving all data and telling customers. Ptah gives no legal advice. Ask a lawyer which data-location rules apply to your customers.',
      simple: {
        what: 'Decides in which part of the world customer data is kept.',
        meaning:
          'Some customers will not sign without a region they trust. Moving later is slow.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['core', 'orgs'],
      options: [
        {
          id: 'one-region',
          label: 'One region, chosen for most customers',
          recommended: true,
          description:
            'One set-up to run. Tell customers where the data lives.',
          costNow: 'Low.',
          costLater: 'High: moving means copying all data.',
        },
        {
          id: 'per-region',
          label: 'A separate set-up for each region',
          description:
            'Fits when contracts require local storage. Every region needs its own deployment.',
          costNow: 'High.',
          costLater: 'High.',
          simple: {
            label: 'A separate set-up for each region',
            meaning:
              'Fits when contracts require local storage. Every region needs its own set-up to put online and run.',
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
        what: 'Decides where attachments are kept.',
        meaning:
          'Files are customer data: choose a place that can hide them from other organizations.',
      },
      expensive: false,
      affects: ['core', 'storage'],
      options: [
        {
          id: 'object',
          label: 'Object storage with signed links',
          recommended: true,
          description:
            'Size and type limits. Files sit under the organization id. Optional virus scan.',
          costNow: 'About 2 days.',
          costLater: 'Low.',
          simple: {
            label: 'Stored files with private download links',
            meaning:
              'Files are kept apart for each organization. Size and type limits. Optional virus scan.',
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
        'A managed sign-in service. Email link, password and social sign-in. Multi-factor for admins and staff. Single sign-on is the optional feature.',
      decisionId: 'auth',
    },
    {
      id: 'authz',
      concern: 'Authorization',
      approach:
        'Three fixed roles per organization: owner, admin, member. One policy function answers every access question. Staff roles are separate from customer roles. Custom roles are an optional feature.',
    },
    {
      id: 'tenant',
      concern: 'Tenant separation',
      approach:
        'Every organization row carries an organization id. One query layer adds it. An automated test proves that a member of A cannot read B, through the screens, the API and file links. The organization id comes from the server, never from the browser.',
      decisionId: 'tenancy',
    },
    {
      id: 'seats',
      concern: 'Seats and plan limits',
      approach:
        'The server counts seats and checks limits on every invite and every limited action. A downgrade below current use is blocked or has a grace period you choose. Seat changes update the provider.',
      decisionId: 'pricing',
    },
    {
      id: 'pay',
      concern: 'Payments, refunds and chargebacks',
      approach:
        "The provider holds card data. Webhooks are verified and safe to repeat. A refund is a provider call plus a subscription update, recorded in the audit log. A chargeback is a reversal that the customer's bank starts. The provider sends a webhook. The subscription is flagged, evidence goes to the provider before the deadline, and the case goes into the audit log. The legal seller decides who bears the loss and the fee.",
      decisionId: 'payments',
    },
    {
      id: 'tax',
      concern: 'Tax and invoices',
      approach:
        'The legal seller decides who owes sales tax or VAT and who issues the invoice. Each payment gets an invoice or a receipt with the data your countries require, and business customers can add a company name and a tax number. Tax rates and tax-ID checks come from the provider or a tax service. Know who registers, who collects and who files in each country. Tax rules differ by country and change. Confirm these questions with a tax adviser or a lawyer before launch. Ptah gives no tax or legal advice.',
      decisionId: 'legal-seller',
    },
    {
      id: 'email',
      concern: 'Email',
      approach:
        'Transactional notices only at first. Marketing mail needs an unsubscribe link and a consent record.',
    },
    {
      id: 'files',
      concern: 'Files',
      approach:
        'Object storage, signed links, size and type limits, one bucket per environment, paths that include the organization id.',
      decisionId: 'files',
    },
    {
      id: 'audit',
      concern: 'Audit',
      approach:
        'Append-only log for sign-ins, role, plan, export and staff actions. Customer admins read their own entries. Kept for the period your country and your contracts require.',
    },
    {
      id: 'backup',
      concern: 'Backups',
      approach:
        'Daily database backup, 30-day retention, and a restore test before launch. Check whether stored files are in the backup: on the Supabase path they are not. A restore for one customer must be possible without touching others.',
    },
    {
      id: 'observe',
      concern: 'Observability',
      approach:
        'Structured logs, error tracking, an uptime check, a public status page and an alert when payment webhooks fail. Logs carry the organization id but no personal content.',
    },
    {
      id: 'privacy',
      concern: 'Privacy',
      approach:
        "Collect the minimum. An admin can export the organization's data and a person can ask for deletion. Business customers often ask for a data processing agreement and a list of the outside services you use. A lawyer drafts these. Ptah gives no legal advice. Country rules for consent, retention and data location are a gap you fill.",
      decisionId: 'region',
    },
    {
      id: 'security',
      concern: 'Security basics',
      approach:
        'Secrets stay out of the browser. Rate limits on sign-in and invitations. Every table and every function checks the organization before it returns data. A review of access rules and a penetration test before the first paying customer.',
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
      id: 'core',
      label: 'What the core workspace does',
      kind: 'text',
      why: 'One or two sentences. It sets the data model, the screens and most of the build time.',
    },
    {
      id: 'groups',
      label: 'User groups',
      kind: 'list',
      why: 'The blueprint assumes organization members, organization admins and platform staff. Add or remove groups.',
      prefill: [
        'Organization members',
        'Organization admins',
        'Platform staff',
      ],
    },
    {
      id: 'buyers',
      label: 'Who buys',
      kind: 'text',
      why: 'Small teams that sign up and pay by card, or larger companies that ask for contracts, invoices and single sign-on. It changes billing, support and features.',
    },
    {
      id: 'countries',
      label: 'Countries of your customers',
      kind: 'text',
      why: 'Decides which payment providers can work, tax and privacy rules, currency and where data should live. Confirm tax questions with a professional.',
    },
    {
      id: 'pricing',
      label: 'Pricing and plans',
      kind: 'text',
      why: 'Price per seat or per plan, a free trial, and what each plan limits.',
    },
    {
      id: 'scale',
      label: 'Organizations and seats in the first year',
      kind: 'text',
      why: 'Changes hosting and cost. The blueprint is sized for up to about 500 organizations and 20,000 seats.',
    },
    {
      id: 'deadline',
      label: 'Deadline',
      kind: 'text',
      why: 'Checked against the roadmap.',
    },
    {
      id: 'refund',
      label: 'Refund and cancellation rules',
      kind: 'text',
      why: 'Sets the refund flow, what happens to data after a cancellation, and how chargebacks are handled.',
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
  // - relationalData high: organizations, seats, roles, plans, invoices and
  //   audit logs are linked records, and customers ask for reports.
  // - liveScreens medium: shared workspaces gain from live updates, but how
  //   much depends on the core workspace, which the user describes.
  // - specialRules medium: plan limits and per-seat rules are common to
  //   the kind; single sign-on and custom contracts need extra work on every path.
  needs: {
    relationalData: 'high',
    liveScreens: 'medium',
    specialRules: 'medium',
  },
  features: [
    {
      id: 'workspace',
      label: 'Core workspace',
      summary: 'The product itself.',
      kind: 'core',
      partIds: ['core'],
      roadmapItemIds: [],
    },
    {
      id: 'members',
      label: 'Organizations, members and invitations',
      summary: 'People join organizations with a role.',
      kind: 'core',
      partIds: ['orgs'],
      roadmapItemIds: [],
    },
    {
      id: 'audit-log',
      label: 'Audit log',
      summary: 'A record of important actions, per organization.',
      kind: 'core',
      partIds: ['audit'],
      roadmapItemIds: [],
    },
    {
      id: 'sso',
      label: 'Single sign-on',
      summary: 'Staff of a customer company sign in with their work account.',
      kind: 'optional',
      partIds: ['sso', 'customer-idp'],
      roadmapItemIds: ['r5'],
      weeksAdded: 3,
    },
    {
      id: 'integrations',
      label: 'Integrations and webhooks',
      summary:
        'API keys, a public API and outgoing messages for customer systems.',
      kind: 'optional',
      partIds: ['integrations'],
      roadmapItemIds: ['r6'],
      weeksAdded: 3,
    },
    {
      id: 'roles',
      label: 'Custom roles',
      summary: 'Admins build their own roles from permissions.',
      kind: 'optional',
      partIds: ['roles'],
      roadmapItemIds: ['r7'],
      weeksAdded: 2,
    },
    {
      id: 'data-io',
      label: 'Data import and export',
      summary: 'Customers take data out or bring it in.',
      kind: 'optional',
      partIds: ['data-io'],
      roadmapItemIds: ['r8'],
      weeksAdded: 2,
    },
  ],
  scope: {
    v1: [
      'Sign up and sign in, with multi-factor for admins',
      'Create an organization, invite people, set roles',
      'Core workspace for one kind of work',
      'Choose a plan, pay, change seats or plan, cancel, refunds, chargebacks',
      'Invoices and tax set-up, confirmed with a professional',
      'Admin console for owners and admins',
      'Audit log for each organization',
      'Support tools for refund, suspend and audit',
      'Receipts, invitations and warnings by email',
    ],
    notYet: [
      {
        item: 'Mobile app',
        reason: 'The web app must work on a phone first.',
        unblocks: 'After 3 months of web usage data.',
      },
      {
        item: "Automatic user provisioning from a customer's identity system",
        reason: 'Needs single sign-on first and a customer who asks.',
        unblocks: 'After Single sign-on is in use.',
      },
      {
        item: 'Usage-based pricing',
        reason:
          'Needs metering you can trust and a clear bill for the customer.',
        unblocks: 'After per-seat or per-plan billing is stable.',
      },
      {
        item: 'Separate database for each customer',
        reason: 'Costly to run for many small customers.',
        unblocks: 'When a large customer requires it in a contract.',
      },
      {
        item: 'More than one currency',
        reason: 'Tax and invoice rules multiply.',
        unblocks: 'After the first countries are stable.',
      },
      {
        item: 'Marketplace of third-party apps',
        reason: 'Needs the public API and review rules first.',
        unblocks: 'After Integrations and webhooks have users.',
      },
      {
        item: 'Compliance certification (for example SOC 2)',
        reason: 'Needs months of recorded practice. A specialist leads it.',
        unblocks: 'When a customer needs the report to sign.',
      },
    ],
    v1Note:
      'The smaller first version has no optional feature. This is the recommendation. Add single sign-on, integrations, custom roles or data import and export after launch, or turn them on in the next step.',
  },
  roadmap: [
    {
      id: 'r1',
      label: 'Foundation',
      weeks: 'Weeks 1 to 2',
      startWeek: 1,
      endWeek: 2,
      items: [
        'Sign-in and accounts',
        'Organizations, members, roles',
        'Tenant separation test',
      ],
      dependsOnDecisions: ['auth', 'tenancy', 'datastore', 'deployment'],
      dependsOnParts: ['identity', 'orgs'],
    },
    {
      id: 'r1-access-rules',
      label: 'Access rules and tests',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write access rules for every table',
        'Test that one organization cannot read another',
      ],
      dependsOnDecisions: ['build-path', 'tenancy'],
      dependsOnParts: ['orgs'],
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
        'Test that one organization cannot read another',
      ],
      dependsOnDecisions: ['build-path', 'tenancy'],
      dependsOnParts: ['orgs'],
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
      dependsOnParts: ['orgs'],
      paths: ['custom'],
      startWeek: 1,
      endWeek: 4,
    },
    {
      id: 'r2',
      label: 'Invitations and admin console',
      weeks: 'Weeks 3 to 4',
      startWeek: 3,
      endWeek: 4,
      items: [
        'Invite by email, accept, expire',
        'Members and roles screens',
        'Notices by email',
      ],
      dependsOnDecisions: [],
      dependsOnParts: ['invites', 'admin', 'notify'],
    },
    {
      id: 'r3',
      label: 'Billing and seats',
      weeks: 'Weeks 5 to 7',
      startWeek: 5,
      endWeek: 7,
      items: [
        'Plans, checkout, seat counting',
        'Webhooks, receipts, invoices',
        'Cancel, refund and chargebacks',
      ],
      dependsOnDecisions: ['pricing', 'payments', 'legal-seller'],
      dependsOnParts: ['billing'],
    },
    {
      id: 'r4',
      label: 'Core workspace',
      weeks: 'Weeks 8 to 11',
      startWeek: 8,
      endWeek: 11,
      items: [
        'The core feature for one kind of work',
        'Files',
        'Plan limits in the core feature',
      ],
      dependsOnDecisions: ['files', 'datastore'],
      dependsOnParts: ['core', 'storage'],
    },
    {
      id: 'r5',
      label: 'Single sign-on',
      weeks: 'Adds about 3 weeks',
      startWeek: 16,
      endWeek: 18,
      items: [
        'Connect a customer identity system',
        'Require it for all members',
        'Test with a real customer',
      ],
      dependsOnDecisions: [],
      dependsOnParts: ['sso'],
    },
    {
      id: 'r6',
      label: 'Integrations and webhooks',
      weeks: 'Adds about 3 weeks',
      startWeek: 19,
      endWeek: 21,
      items: ['API keys', 'Public API', 'Outgoing webhooks with retries'],
      dependsOnDecisions: [],
      dependsOnParts: ['integrations'],
    },
    {
      id: 'r7',
      label: 'Custom roles',
      weeks: 'Adds about 2 weeks',
      startWeek: 22,
      endWeek: 23,
      items: ['Permission list', 'Role editor', 'Checks in every feature'],
      dependsOnDecisions: [],
      dependsOnParts: ['roles'],
    },
    {
      id: 'r8',
      label: 'Data import and export',
      weeks: 'Adds about 2 weeks',
      startWeek: 24,
      endWeek: 25,
      items: [
        'Export one organization',
        'Import from a file',
        'Download link that expires',
      ],
      dependsOnDecisions: [],
      dependsOnParts: ['data-io'],
    },
    {
      id: 'r9',
      label: 'Audit log and support tools',
      weeks: 'Weeks 12 to 13',
      startWeek: 12,
      endWeek: 13,
      items: ['Audit log and customer view', 'Support console'],
      dependsOnDecisions: ['legal-seller'],
      dependsOnParts: ['audit', 'staff'],
    },
    {
      id: 'r10',
      label: 'Hardening and launch',
      weeks: 'Weeks 14 to 15',
      startWeek: 14,
      endWeek: 15,
      items: [
        'Backup restore test',
        'Access review and penetration test',
        'Alerts, privacy export',
        'Launch checklist',
      ],
      dependsOnDecisions: ['region'],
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
      why: 'Nobody has chosen who sells and bills the customer. That party owes the tax, and rules differ by country (estimate). Ptah gives no tax or legal advice. Ask a tax adviser or a lawyer.',
      decisionId: 'legal-seller',
    },
    {
      id: 'risk-time',
      label: 'The core plan fills about 15 weeks',
      kind: 'time',
      level: 'medium',
      why: 'The core plan fills about 15 weeks (estimate). Single sign-on for a customer adds about 3 weeks and needs extra work on every build path. Each optional feature moves the launch.',
      decisionId: 'build-path',
    },
    {
      id: 'risk-cost',
      label: 'Platform cost grows with customers',
      kind: 'money',
      level: 'medium',
      why: 'Free plans do not fit a live product. Cost grows with customers, seats and traffic (estimate). Check current terms.',
      decisionId: 'build-path',
    },
    {
      id: 'risk-region',
      label: 'Data location is not chosen',
      kind: 'time',
      level: 'medium',
      why: 'Where customer data is stored is not chosen. Moving it after launch means moving every customer (estimate).',
      decisionId: 'region',
    },
  ],
  terms: [
    {
      id: 'migration',
      term: 'migration',
      plain: 'Moving every record and every user from one setup to another.',
    },
    {
      id: 'webhook',
      term: 'webhook',
      plain:
        'A message that your product sends to another system when something happens, for example when an invoice is paid.',
    },
  ],
};
