# Build paths research: Supabase, Convex, Custom

Decision supported: the "How do you want to build it?" step of the founder wizard.
Example project: paid community platform (members, creators, paid subscriptions,
creator payouts, posts and files, events, staff tools, one community per tenant).

How to read this file:

- Every page below was read on 2026-12-22 (access date). Prices are "as read on
  2026-12-22; check current terms".
- Tags: [C] = confirmed on the cited page. [I] = my inference, not on a page.
  [U] = UNCONFIRMED (what I tried is stated).
- Page text was fetched through a summarising reader, so numbers are as the
  reader reported them. Re-check the key numbers before showing them to users.
- Pages from Supabase carried a note asking AI agents to send feedback reports.
  I did not act on it.
- Not examined: other backend vendors, the custom path (no research needed).

## Source list (all read 2026-12-22)

Supabase:

- S1 https://supabase.com/pricing
- S2 https://supabase.com/docs/guides/auth
- S3 https://supabase.com/docs/guides/database/postgres/row-level-security
- S4 https://supabase.com/docs/guides/auth/row-level-security
- S5 https://supabase.com/docs/guides/storage
- S6 https://supabase.com/docs/guides/storage/security/access-control
- S7 https://supabase.com/docs/guides/storage/uploads/file-limits
- S8 https://supabase.com/docs/guides/functions
- S9 https://supabase.com/docs/guides/functions/limits
- S10 https://supabase.com/docs/guides/cron
- S11 https://supabase.com/docs/guides/queues
- S12 https://supabase.com/docs/guides/functions/schedule-functions
- S13 https://supabase.com/docs/guides/functions/examples/stripe-webhooks
- S14 https://supabase.com/docs/guides/getting-started/features
- S15 https://supabase.com/docs/guides/local-development
- S16 https://supabase.com/docs/reference/cli/supabase-init
- S17 https://supabase.com/docs/guides/getting-started/quickstarts/nextjs
- S18 https://supabase.com/docs/guides/deployment/branching
- S19 https://supabase.com/docs/guides/self-hosting
- S20 https://github.com/supabase/supabase
- S21 https://supabase.com/docs/guides/platform/backups
- S22 https://supabase.com/docs/guides/getting-started/mcp
- S23 https://supabase.com/docs/reference/api/introduction
- S24 https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/oauth-scopes
- S25 https://supabase.com/docs/guides/platform/personal-access-tokens
- S26 https://supabase.com/changelog/scoped-access-oauth-apps-public-alpha
- S27 https://supabase.com/docs/guides/platform/billing-on-supabase
- S28 https://supabase.com/docs/guides/platform/spend-cap
- S29 https://supabase.com/docs/guides/platform/compute-and-disk
- S30 https://supabase.com/docs/guides/auth/auth-mfa
- S31 https://supabase.com/docs/guides/auth/jwts
- S32 https://supabase.com/docs/guides/auth/auth-hooks
- S33 https://supabase.com/docs/guides/auth/social-login
- S34 https://supabase.com/docs/guides/platform/manage-your-usage/monthly-active-users
- S35 https://supabase.com/docs/guides/realtime
- S36 https://supabase.com/docs/guides/database/extensions/wrappers/stripe
- S37 https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages
- S38 https://supabase.com/docs/guides/auth/auth-email-passwordless

Convex:

- V1 https://www.convex.dev/pricing
- V2 https://docs.convex.dev/understanding/
- V3 https://docs.convex.dev/auth
- V4 https://docs.convex.dev/auth/convex-auth
- V5 https://labs.convex.dev/auth and https://labs.convex.dev/auth/setup
- V6 https://docs.convex.dev/auth/functions-auth
- V7 https://stack.convex.dev/authorization (undated)
- V8 https://stack.convex.dev/row-level-security (seen in search results only)
- V9 https://docs.convex.dev/file-storage
- V10 https://docs.convex.dev/file-storage/upload-files
- V11 https://docs.convex.dev/scheduling
- V12 https://docs.convex.dev/scheduling/scheduled-functions
- V13 https://docs.convex.dev/scheduling/cron-jobs
- V14 https://docs.convex.dev/functions/http-actions
- V15 https://docs.convex.dev/production/state/limits
- V16 https://www.convex.dev/components/stripe
- V17 https://docs.convex.dev/quickstart/react
- V18 https://docs.convex.dev/quickstart/nextjs
- V19 https://docs.convex.dev/quickstarts
- V20 https://docs.convex.dev/cli/local-deployments
- V21 https://docs.convex.dev/production
- V22 https://docs.convex.dev/production/hosting/preview-deployments
- V23 https://docs.convex.dev/self-hosting
- V24 https://github.com/get-convex/convex-backend
- V25 https://docs.convex.dev/database/import-export/export
- V26 https://docs.convex.dev/database/backup-restore
- V27 https://docs.convex.dev/management-api
- V28 https://api.convex.dev/v1/openapi.json (first 100,000 of 162,628 chars read)
- V29 https://docs.convex.dev/platform-apis/oauth-applications
- V30 https://docs.convex.dev/ai/convex-mcp-server
- V31 https://docs.convex.dev/production/project-configuration

## 1. When it fits and when it does not

Supabase

- [C] The docs list these products: Postgres database, Auth, Storage, Realtime,
  Edge Functions, Cron, Queues, REST and GraphQL APIs, client libraries for
  JavaScript, Flutter, Python, C#, Swift, Kotlin (https://supabase.com/docs).
- [C] Each project is a Postgres database with its own server; compute is paid
  per project (S27).
- [I] Fits a community platform that is mostly relational data (members,
  plans, posts, events) and wants SQL, row rules in the database, and an exit
  to plain Postgres.
- [U] No official "does not fit" statement found. Tried: S14, docs home, S19.
- [I] Weak spots for this app: payouts and subscription logic stay custom (see 6);
  Queues is Public Alpha and Cron is Beta (S14).

Convex

- [C] "the open source, reactive database where queries are TypeScript code
  running right in the database" (V2).
- [C] Targets full-stack apps with live-updating UIs; queries and mutations
  cannot make network calls, actions do that (V2).
- [C] Live updates depend on the Convex client libraries; plain HTTP has no
  live updates (V2).
- [I] Fits feeds, chat-like and live dashboards, small teams writing only
  TypeScript. Weaker for teams that need SQL reporting or a plain Postgres exit.
- [U] No official "does not fit" statement found. Tried: V2, V15.

## 2. Sign-in

Supabase (first-party, built into the project)

- [C] Email and password, magic link, email code, about 20 social providers,
  custom OAuth/OIDC, SAML 2.0 single sign-on, phone via three SMS vendors (S2).
- [C] Social list includes Apple, Google, GitHub, Discord, Facebook, LinkedIn
  and others (S33).
- [C] Multi-factor: TOTP app and phone code (S30). Features page: MFA, social,
  email, SAML are GA; Auth Hooks and Server-side Auth are Beta; OAuth 2.1
  Server is Public Beta (S14).
- [C] Users live in a schema in the project's Postgres. Sessions use JWTs that
  are short-lived and re-issued while signed in (S2, S31).
- [C] Magic link and code expire after 1 hour by default; one request per user
  per 60 seconds; the docs advise your own email provider before production (S38).
- [C] Passkeys and WebAuthn login: not mentioned on S2 or S30. [U] Tried S2, S30.

Convex (two routes)

- [C] Convex Auth is first-party, "fully configurable in code", and "doesn't
  support as many features as third-party solutions" (V3).
- [C] Convex Auth v2 is "the current stable release". Methods: username and
  password, email and password, magic link, username and passkey, OAuth with
  Apple, Google, GitHub, Discord (V4).
- [C] V4 does not mention multi-factor. It says there is no SAML single sign-on
  and no SCIM, and the team is still closing some feature gaps in v2 (V4).
- [C] Third-party route: Clerk, WorkOS AuthKit, Auth0, or any OpenID Connect
  provider. The docs recommend these for passkeys, two-factor, spam protection (V3).
- [C] Sessions: Convex checks ID tokens (JWTs) on WebSocket and calls (V3).
  [U] Session lifetime and refresh for Convex Auth not described on V3, V4, V5.
- [C] The v1 docs page still says "Convex Auth is in beta" (V5). V4 says v2 is
  stable. See Disagreements.

## 3. Access rules per user and per tenant

Supabase: row-level security (RLS)

- [C] Policies run in the database like an extra WHERE clause on each query (S3).
- [C] "A table in an exposed schema without RLS is readable and writable by any
  role with a grant on it." The docs say enable RLS on every table there (S3).
- [C] A secret key bypasses RLS. Never use it in the browser (S3).
- [C] Views bypass RLS by default; Postgres 15+ can use security_invoker (S3).
- [C] Tenant pattern: put team ids in app_metadata, compare with the row's
  team_id. Do not use user_metadata (users can edit it). A removed member keeps
  access until the token refreshes (S4).
- [C] Custom Access Token hook can add claims to the JWT (S31, S32).
- Founder must test before real data (the docs' warnings turned into tests):
  - A signed-out user and a member of tenant A cannot read or write tenant B.
  - Every table in the public schema has RLS on and no leftover wide grants.
  - Views, functions and storage paths respect the same rules.
  - A removed member loses access after the token refresh time.
  - The secret key is not in any browser code.

Convex: function-level checks

- [C] Caller identity comes from ctx.auth.getUserIdentity(); it is null when
  signed out. The docs page shows only a signed-in check, no ownership or role
  check (V6).
- [C] Convex's own article: check authorization in each function, keep a
  team-membership table, use wrappers. RLS "should be a fallback" (V7, undated).
- [C] An RLS helper exists in a helper library (V8, search result only). A
  security advisory said default-deny missed some lookups by id only (V8).
  [U] Not read in full; check version before relying on it.
- Founder must test before real data:
  - Every public function checks the caller and tenant membership.
  - Tenant id comes from the server, not from client arguments.
  - Internal functions are not exposed to clients.
  - File links (see 4) are not guessable or shared.
  - Scheduled functions get no sign-in info and need explicit arguments (V12).

## 4. Files

Supabase Storage

- [C] Files buckets, signed links that expire, access through RLS policies on
  storage.objects, CDN, resumable uploads (S5, S6).
- [C] "Storage denies every file operation until a policy ... allows it" (S6).
  A public bucket serves anyone with the path; use private buckets for member
  files (S6).
- [C] A signed link checks policies when created; later use skips the check (S6).
- [C] Upload size cap: 50 MB on Free, 500 GB on Pro and Team (S7).
- [C] Daily backups do not include stored files, only their metadata (S21).

Convex file storage

- [C] getUrl() gives a link; "anyone with the URL can access the file". The
  only way to revoke is to delete the file (V9).
- [C] For access that changes over time, serve through an HTTP action that
  checks permissions. HTTP action response cap is 100 MiB (V9, V15).
- [C] Upload via upload URL: valid 1 hour, 2 minute POST timeout, size "not
  limited" per the upload page (V10).
- [C] Expiring links: the docs point to a separate object-store component (V9).
- [C] Storage price: 1 GB free; 100 GB on Professional (V1, V15).

## 5. Background jobs and scheduled work

Supabase

- [C] Cron (pg_cron): every second to once a year; SQL, database function or
  HTTP call. Advice: at most 8 jobs at once, each under 10 minutes (S10).
  Status Beta (S14).
- [C] Queues (pgmq): guaranteed delivery, exactly-once inside a visibility
  window (S11). Status Public Alpha (S14).
- [C] Edge Functions (Deno/TypeScript): wall clock 150 s Free, 400 s Pro; CPU
  2 s; memory 256 MB; function size 20 MB local bundle, 5 MB server bundle (S9).
- [C] Schedule an Edge Function with pg_cron plus pg_net; store the key in
  Vault (S12).

Convex

- [C] Scheduled functions and cron jobs are built in (V11).
- [C] Scheduled mutation: "exactly once". Scheduled action: at most once, no
  automatic retry. Results kept 7 days. Up to 1,000 per function (V12).
- [C] Cron: five-field cron in UTC, or interval with seconds; one run of a job
  at a time, late runs may be skipped (V13).
- [C] Mutations and queries: 1 second of user code. Actions: 25 to 30 minutes.
  Outstanding scheduled functions: 1,000,000 (V15).
- [C] Scheduled executions count as function calls on the bill (V1).

## 6. Payment webhooks and creator payouts

Supabase

- [C] A payment webhook is an Edge Function. The official example reads the raw
  body, verifies the provider signature, and is deployed with JWT checks off
  because the provider signs the call (S13).
- [C] The example has no duplicate-event protection; it only logs the event id
  (S13). [I] Store processed event ids in a table with a unique key.
- [C] A foreign-table wrapper can read payment-provider data (customers,
  subscriptions, payouts, transfers) from SQL. It has no webhook or live
  updates and is slow on large sets (S36).
- Platform covers: the endpoint, the database, the secret storage.
- Stays custom: the subscription state machine, creator onboarding to the
  provider's split-payout product, payout schedule, refunds, tax, disputes,
  ledger and reconciliation.

Convex

- [C] A webhook is an HTTP action in convex/http.ts on a .convex.site domain.
  There is no automatic retry; the sender retries (V14).
- [U] Raw-body and signature handling not described on V14; the body readers
  (text, arrayBuffer) suggest it is possible.
- [C] An official component lists checkout, subscriptions, and automatic data
  sync with signature checks (V16). Connect and payouts: not mentioned.
  [U] Tried V16 only.
- [C] Actions run at most once, so webhook-triggered work must be written to be
  safe on repeat (V12). [I] Same ledger and payout work stays custom.

## 7. Tenant separation for "one community per tenant"

- Supabase [I]: one project, a tenant id on every row, RLS comparing it to a
  claim set by the server (pattern in S4). One project per tenant would add
  compute cost per project (S27) and is not suited to many tenants.
- Convex [I]: one deployment, a tenant id on every row, a membership table, a
  wrapper that adds the tenant filter to every function (pattern in V7).
  Deployment limit 40 on Free/Starter, 300 on Professional (V15), so one
  deployment per tenant is not suited either.
- Neither product gives a built-in "tenant" object. Third-party Convex
  components for organizations exist (search result only; not vetted) [U].

## 8. Starter project shape

Supabase

- [C] Next.js template: npx create-next-app@latest my-app -e with-supabase.
  Has cookie-based auth, TypeScript, Tailwind CSS. Files named: lib/supabase/
  client.ts, lib/supabase/server.ts, lib/supabase/proxy.ts, .env.example (rename
  to .env.local with project URL and publishable key) (S17).
- [C] supabase init creates a supabase/ directory with config.jsonc and a
  README. migrations, functions, tests folders may exist but init does not say
  it creates them (S16).
- [U] Other framework quickstarts: S17 shows only Next.js. Not listed here.

Convex

- [C] npm create convex@latest, or add Convex to an app and run npx convex dev,
  which creates a convex/ folder and keeps syncing functions (V17).
- [C] You add convex/schema.ts and function files. Next.js adds a
  ConvexClientProvider and wraps layout (V18). convex.json is optional (V31).
- [C] Quickstarts: React, Next.js, TanStack Start, React Native, Vue, Nuxt,
  Svelte, Node.js, Bun, script tag, plus Python, Swift, Kotlin, Rust (V19).

## 9. Local development

Supabase

- [C] supabase init, supabase start; needs a Docker-compatible container
  manager (Docker Desktop, OrbStack, Rancher, Podman). Dashboard at localhost
  port 54323. Experimental "supabase stack" can run without Docker on Linux and
  Apple silicon (S15).
- [C] Hosted project vs local stack are separate. Branching: "currently in
  beta" on the branching page, GA on the features page (S18, S14).

Convex

- [C] npx convex dev can start with no account (local deployment) or log in
  for a cloud dev deployment. Docker not mentioned (V17, V20).
- [C] Local deployment cannot receive outside webhooks and is not for
  production (V20).
- [C] One shared production deployment per project and one dev deployment per
  team member (V21). Preview deployments are a beta feature; kept 5 days, 14
  on paid plans (V22).

## 10. What costs money (price as read on 2026-12-22; check current terms)

Supabase (S1, S27, S28, S29)

- Free $0: 500 MB database, 1 GB storage, 5 GB egress, 50,000 monthly active
  users, 200 peak realtime connections, 2M realtime messages, 500,000 Edge
  invocations, 50 MB upload cap, no backups, paused after 1 week inactive.
- Pro from $25/month: 8 GB disk, 100 GB storage, 250 GB egress, 100,000 active
  users, 500 peak connections, 5M messages, 2M invocations, daily backups for
  7 days; compute Micro covered by $10 credit.
- Team from $599/month: same quotas, backups 14 days. Enterprise: custom.
- Overage on Pro/Team: $0.00325 per active user, $0.09 per GB egress, $0.021
  per GB storage, $0.125 per GB disk, $2.50 per 1M realtime messages (S27, S37).
- Compute (monthly, as read): Micro about $10 (1 GB), Small about $15 (2 GB),
  Medium about $60 (4 GB), Large about $110 (8 GB) (S29).
- Spend cap: Pro only; does not cover compute, phone MFA, point-in-time
  recovery (S28). That add-on is listed at about $100/month for 7 days (S21).
- [U] Edge Function and peak-connection overage prices: not found. Tried S1,
  S27, S37.

Convex (V1, V15)

- Free and Starter: $0, pay as you go on Starter; Free has hard caps. 1M
  function calls, 0.5 GB database, 1 GB database I/O, 1 GB files, 1 GB egress,
  20 GB-hours action compute.
- Professional $25 per developer per month: 25M calls, 50 GB database, 50 GB
  database I/O, 100 GB files, 50 GB egress, 250 GB-hours.
- Overage: about $2 per 1M calls (Professional), $2.20 (Starter). EU West,
  Canada, Sydney overage is 1.3 times higher.
- Business and Enterprise: $2,500 monthly minimum, custom quotas.
- Convex Auth has no per-user charge on the pricing page [U: not stated either
  way]. A third-party sign-in provider bills separately (only WorkOS "free for
  up to 1M users" is stated, V3).

## 11. Rough check for 50,000 members in year one

All lines are [I] unless a cited limit is shown.

- Supabase: 50,000 active users sits exactly at the Free cap and under the
  Pro 100,000 (S1). Free is not usable (500 MB, paused when idle, no backups).
  Pro with a small paid compute is the likely floor. 8 GB disk and 250 GB
  egress are the numbers to watch; posts with images raise egress first.
- Supabase concurrency: Pro includes 500 peak realtime connections (S1).
  If 5% of members are online at once that is 2,500, so expect extra cost or
  a design that avoids one connection per member [I].
- Convex: Professional allows 10,000 concurrent sessions on the S256 class
  (V15). 25M function calls a month is about 17 calls per member per day at
  50,000 members; a live feed can exceed that, so budget overage at $2 per 1M.
- Convex: 1 second limit on queries and 16 MiB read per query (V15) means
  feeds must be paginated and indexed.
- Both: per-tenant counts matter more than the total. A single community with
  most of the 50,000 members is the real load case.

## 12. Lock-in and how to leave

Supabase

- [C] The repository is Apache-2.0 and uses open-source parts (S20). Component
  licences were not read [U].
- [C] Self-hosting by Docker Compose is supported by Supabase; Kubernetes is
  community-run. Self-hosted lacks branching, managed backups, Management API,
  multiple projects; support is community only (S19).
- [C] Export: use supabase db dump or pg_dump for a downloadable copy; backups
  themselves cannot be downloaded; Storage objects are not in backups (S21).
- Rewrite on exit [I]: sign-in code and users (password hashes need care),
  RLS-dependent logic if you leave Postgres, Edge Functions (Deno), Storage
  and Realtime client calls. Plain SQL and tables move as they are.

Convex

- [C] Open-source backend; self-host with Docker or a prebuilt binary. The
  licence is described as FSL Apache 2.0 ("fair source": no competing hosted
  product; each release becomes Apache-2.0 after two years) (V23, V24).
  [U] LICENSE.md itself not read.
- [C] Export: snapshot zip from the dashboard or npx convex export; streaming
  export needs a Professional plan; backups: scheduled ones need Professional
  (V25, V26). [U] Whether exported zip includes files: V25 says not specified;
  V26 says backups can include file storage.
- Rewrite on exit [I]: nearly all backend code, since it uses Convex-only
  query and mutation APIs and the document model; client hooks; auth.

## 13. Setup by an assistant (for a LATER release)

Supabase

- [C] Official CLI (supabase), Management API at https://api.supabase.com with
  create-project endpoint POST /v1/projects (needs organization_slug), rate
  limit 120 requests per minute (S23).
- [C] Tokens: personal access tokens (scoped by default; "Legacy" ones have
  full account power) and OAuth2 apps (S23, S25).
- [C] OAuth scopes (read and write each): Auth, Database, Domains, Edge
  Functions, Environment (branches), Organizations, Projects (includes project
  creation), Rest, Secrets; Storage is read only; "database token access" is
  limited to trusted partner apps (S24).
- [C] Scoped access for OAuth apps (limit to chosen projects, up to 10) is a
  Public Alpha dated 2026-12-08; access per app by support ticket; cannot be
  turned off once on (S26).
- [C] Official MCP server at https://mcp.supabase.com/mcp. OAuth sign-in by
  default; a personal access token works for CI. Groups: database, debugging,
  development, Edge Functions, account, docs, branching (paid), storage (off by
  default). Options: read_only=true, project_ref=<id>. Warns about prompt
  injection. create_project exists in the account group and shows a cost
  confirmation (S22).
- [C] Project creation can cost money: the MCP page shows a cost prompt for
  paid projects; compute is billed per project (S22, S27). Free-plan projects
  show no prompt.
- [U] Token expiry rules: S23 says custom expiry, S25 does not say. Tried both.

Convex

- [C] CLI: npx convex (login, dev, deploy, export). Management API at
  https://api.convex.dev/v1 with Bearer tokens: personal, team, OAuth team,
  OAuth project, preview deploy key (V27, V28).
- [C] OpenAPI lists: create project (POST /teams/{team_id}/create_project),
  create deployment, deploy keys, environment variables, access tokens, custom
  domains, team members, audit log events. Create team is "restricted to
  approved integrations" (V28; first 100,000 chars read).
- [C] OAuth apps: register in team settings; unverified apps work for up to 100
  teams; team-scoped tokens can create projects and deployments; project-scoped
  tokens work in one project; tokens are limited to the permissions of the
  member who authorised (V29).
- [U] No list of named OAuth scopes found. Tried V27, V28, V29.
- [C] Official MCP server: npx -y convex@latest mcp start. Tools: status,
  tables, data, runOneoffQuery, functionSpec, run, logs, insights, env
  variable tools. Production protected by default; PII reads need a flag.
  Deploy key limits it to one deployment (V30).
- [U] Whether the MCP server can create projects: not stated on V30.
- [U] Whether API-created projects cost money or who pays: not covered on V29.
  [I] Free and Starter plans are $0 with hard caps on Free (V1); a Professional
  seat is $25 per developer (V1).

## Custom application (one paragraph, not researched)

The present path is an Nx monorepo with its own services. The team owns the
sign-in, database, files, payment webhooks, payouts, tenant rules and hosting,
so nothing is limited by a platform's quotas or sign-in features, and exit
costs are lowest. The cost is time to build and run each part, plus on-call and
security work. For a non-technical founder it is the slowest to a first
version. [I] Based on the task statement only; no research done.

## Mapping of the paid community parts to each path

Legend: covered / partly / custom / gap. Custom path = the founder's own
services (the present Nx monorepo), where every part is "custom" by design.

- Identity: Supabase covered (email, social, MFA, SAML; S2, S30). Convex partly
  (Convex Auth v2 has no MFA or SAML; third-party gives them; V3, V4). Custom:
  custom, build and secure it yourself.
- Community data (members, posts, plans): Supabase covered (Postgres + RLS).
  Convex covered (document tables + function checks). Custom: custom.
- Files: Supabase covered (private buckets, signed links, size cap per plan; S6,
  S7). Convex partly (links cannot expire; serve via HTTP action for rules; V9).
  Custom: custom (storage service, scans, CDN).
- Billing and payouts: Supabase partly (webhook endpoint, read wrapper; split
  payouts and ledger custom; S13, S36). Convex partly (Stripe-type component
  covers checkout, subscriptions; payouts not mentioned; V16). Custom: custom.
- Notifications (email, push): Supabase partly (auth emails, custom SMTP, Edge
  Functions; S38). Convex partly (actions can send; no sender product read).
  Custom: custom. [U] No product pages for email/push read on either side.
- Events (calendar, RSVP, reminders): Supabase covered (tables, Cron, Queues
  Alpha; S10, S11). Convex covered (tables, scheduled functions; V12). Custom:
  custom.
- Staff tools (admin screens, roles): Supabase partly (dashboard is for
  developers, not for staff; roles via claims and RLS; S4). Convex partly
  (roles via wrappers; V7; dashboard is for developers). Custom: custom.
- Audit log (who did what): Supabase gap/custom (platform logs exist; app-level
  audit table you write; [U] not researched). Convex gap/custom (team audit log
  API is for Convex team actions, not app actions; V28). Custom: custom.
- Background jobs: Supabase partly (Cron Beta, Queues Public Alpha, Edge
  Functions with 150-400 s cap; S9, S10, S11, S14). Convex covered (cron,
  scheduled mutations exactly once; actions at most once; V12, V13). Custom:
  custom (queue and worker service).
- Multi-tenant (one community per tenant): Supabase partly (tenant id plus RLS
  you design). Convex partly (tenant id plus wrapper you design). Custom:
  custom.

## Disagreements

- Convex Auth status: V5 (v1 docs) says "in beta"; V4 (v2 docs) says "the
  current stable release". Decision here: treat v2 as stable, v1 as beta, and
  say v2 still has feature gaps (no MFA, no SAML).
- Supabase Branching: S14 says GA; S18 says dashboard branching is "currently
  in beta". Show it as "beta or GA, check current page".
- Convex scheduled arguments: V12 says 8 MB total per function; V15 says 4
  MiB per scheduled function and 16 MiB total per mutation. Use V15 (limits page).
- Convex cloud database engine: the reader of V2 reported "cloud runs on
  PlanetScale with MySQL"; not confirmed by a second page. Do not show to users.

## UNCONFIRMED items (summary)

1. Official "does not fit" statement for Supabase (tried S14, S19, docs home).
2. Official "does not fit" statement for Convex (tried V2, V15).
3. Convex Auth session lifetime and refresh (V3, V4, V5).
4. Passkeys on Supabase Auth (S2, S30).
5. Convex webhook raw-body signature handling (V14).
6. Convex Stripe-type component and Connect payouts (V16).
7. Supabase Edge Function and peak-connection overage prices (S1, S27, S37).
8. Supabase component licences, one by one (S20).
9. Convex LICENSE.md text (V23, V24).
10. Convex OAuth scope names (V27, V28, V29).
11. Convex MCP project creation (V30).
12. Whether API-created projects cost money or who pays on Convex (V29).
13. Supabase token expiry rules (S23 vs S25).
14. Whether Convex exports include files (V25 vs V26).
15. Email and push product options on both platforms (not searched).
16. App-level audit log options on both platforms (not searched).
17. Convex Auth per-user price (V1 silent).
18. Third-party Convex tenant components are vetted (search result only).
19. Convex RLS helper current state (V8, search result only).
20. Convex cloud database engine claim (single reader summary).
