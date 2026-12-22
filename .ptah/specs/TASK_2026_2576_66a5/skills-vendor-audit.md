# Vendor / tool audit of the skills the New Project flow loads

Audit only. No skill file, source file or config was changed.

## How the skill list was derived

1. `libs/shared/src/lib/types/stack-profile.types.ts:107-111` — `StackSkillSet` is exactly three
   slugs: `initializer`, `architect`, `domain`, with `domain` pinned to the literal
   `'ddd-architecture'`.
2. `libs/shared/src/lib/constants/stack-profiles.ts` — the three profiles and their slugs:
   `node-ts` at lines 59-64, `dotnet` at 118-131, `python` at 182-187.
3. `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1000-1007`
   (`collectProfileSkillSlugs`) allowlists **only** those three slugs; lines 1087-1092 add
   `DEFAULT_BUNDLED_PLUGIN_ID = 'ptah-core'` (declared at line 188) to the enabled bundled plugins
   alongside the profile's `requiredPlugins`.
4. Enabling a plugin makes **every** skill in it loadable, not just the allowlisted slug. So a
   `node-ts` new project gets all 7 `ptah-nx-saas` skills plus all 10 `ptah-core` skills; a
   `dotnet` new project gets all 3 `ptah-dotnet` skills plus `ptah-core`.

### Duplicate copies

Every audited skill that exists in both `plugins/*/skills/<slug>/` and `.claude/skills/<slug>/` was
compared with `diff -rq`: **all copies are byte-identical**. Line numbers below are therefore valid
for both paths. The `plugins/` path is the one quoted.
`ptah-dotnet` skills exist only under `plugins/ptah-dotnet/skills/`.

### Occurrence-counting rule (read this before Section 2)

A literal "one row per raw string match" is not possible inside the deliverable budget: `prisma`
alone matches 479 times, overwhelmingly as the identifier `this.prisma.<model>` repeated inside one
code sample. The rule used instead:

- **One row per distinct declaration** — a prose sentence, a heading, an `npm install` line, an env
  var, a dependency-table row, a `prisma`/schema fenced block, an `import`, or a `switch` case.
- Repeated identifier uses inside a single code sample fold into that sample's row, with the
  in-file count stated.
- The complete per-file census is in Section 1b so nothing is hidden.

---

## Section 1 — Skill list

| Stack profile | Skill slug | Directory audited | Files read |
| --- | --- | --- | --- |
| `node-ts` (profile `initializer`) | `saas-workspace-initializer` | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/` (identical copy at `.claude/skills/saas-workspace-initializer/`) | 3 |
| `node-ts` (profile `architect`) | `nx-workspace-architect` | `plugins/ptah-nx-saas/skills/nx-workspace-architect/` (identical copy in `.claude/skills/`) | 6 |
| all three (profile `domain`) | `ddd-architecture` | `plugins/ptah-core/skills/ddd-architecture/` (identical copy in `.claude/skills/`) | 8 |
| `node-ts` (via `requiredPlugins: ['ptah-nx-saas']`) | `nestjs-backend-patterns` | `plugins/ptah-nx-saas/skills/nestjs-backend-patterns/` (identical copy in `.claude/skills/`) | 6 |
| `node-ts` (same plugin) | `saas-platform-patterns` | `plugins/ptah-nx-saas/skills/saas-platform-patterns/` (identical copy in `.claude/skills/`) | 5 |
| `node-ts` (same plugin) | `webhook-architecture` | `plugins/ptah-nx-saas/skills/webhook-architecture/` (identical copy in `.claude/skills/`) | 4 |
| `node-ts` (same plugin) | `nestjs-deployment` | `plugins/ptah-nx-saas/skills/nestjs-deployment/` (identical copy in `.claude/skills/`) | 5 |
| `node-ts` (same plugin) | `resilient-nestjs-patterns` | `plugins/ptah-nx-saas/skills/resilient-nestjs-patterns/` (identical copy in `.claude/skills/`) | 6 |
| `dotnet` (profile `initializer`) | `dotnet-solution-initializer` | `plugins/ptah-dotnet/skills/dotnet-solution-initializer/` | 1 |
| `dotnet` (profile `architect`) | `dotnet-solution-architect` | `plugins/ptah-dotnet/skills/dotnet-solution-architect/` | 3 |
| `dotnet` (via `requiredPlugins: ['ptah-dotnet']`) | `nx-dotnet-workspace` | `plugins/ptah-dotnet/skills/nx-dotnet-workspace/` | 1 |
| `python` (profile `initializer`) | `python-workspace-initializer` | **does not exist** anywhere in the repo | 0 |
| `python` (profile `architect`) | `python-workspace-architect` | **does not exist** anywhere in the repo | 0 |
| all three (`ptah-core` auto-enabled) | `agent-lanes` | `plugins/ptah-core/skills/agent-lanes/` | 1 |
| all three (`ptah-core`) | `humanize-library` | `plugins/ptah-core/skills/humanize-library/` | 5 |
| all three (`ptah-core`) | `orchestration` | `plugins/ptah-core/skills/orchestration/` | 25 |
| all three (`ptah-core`) | `ptah-surface-authoring` | `plugins/ptah-core/skills/ptah-surface-authoring/` | 3 |
| all three (`ptah-core`) | `session-handoff` | `plugins/ptah-core/skills/session-handoff/` | 1 |
| all three (`ptah-core`) | `skill-creator` | `plugins/ptah-core/skills/skill-creator/` | 5 |
| all three (`ptah-core`) | `technical-content-writer` | `plugins/ptah-core/skills/technical-content-writer/` | 5 |
| all three (`ptah-core`) | `tribunal` | `plugins/ptah-core/skills/tribunal/` | 7 |
| all three (`ptah-core`) | `ui-ux-designer` | `plugins/ptah-core/skills/ui-ux-designer/` | 8 |

Not audited: `ptah-angular` and `ptah-react` skills. No profile lists them in `requiredPlugins`;
`stage-a-workflow.md:22-23` only *names* them as Stage B hand-offs, so the New Project RPC never
enables them.

`python` has **zero** required plugins (`stack-profiles.ts:187`) and both its named skills are
missing, so a Python new project loads `ddd-architecture` + `ptah-core` only.

### Section 1b — Per-file vendor census (raw case-insensitive match counts)

| File (under the directories above) | prisma | zenstack | other vendors |
| --- | ---: | ---: | --- |
| `nestjs-deployment/references/database-migrations.md` | 72 | 0 | — |
| `nestjs-backend-patterns/references/prisma-zenstack.md` | 62 | 13 | — |
| `nestjs-deployment/references/docker-multistage.md` | 44 | 0 | railway 2 |
| `ddd-architecture/references/repository-pattern.md` | 37 | 0 | — |
| `webhook-architecture/references/three-layer-pattern.md` | 33 | 0 | stripe 2, paddle 3, twilio 1 |
| `saas-platform-patterns/references/freemium-model.md` | 32 | 0 | — |
| `nestjs-backend-patterns/references/multitenancy.md` | 31 | 6 | — |
| `resilient-nestjs-patterns/references/domain-service-layering.md` | 25 | 0 | — |
| `saas-platform-patterns/references/license-lifecycle.md` | 25 | 0 | redis 4 |
| `saas-platform-patterns/references/subscription-state-machine.md` | 19 | 0 | stripe 1, paddle 1, lemonsqueezy 1 |
| `ddd-architecture/references/cqrs-pattern.md` | 14 | 0 | — |
| `saas-platform-patterns/references/checkout-and-portal.md` | 12 | 0 | stripe 2, paddle 2 |
| `nestjs-deployment/references/webpack-bundling.md` | 10 | 0 | workos 3, paddle 3, resend 3, sendgrid 1, clerk 1, firebase 1, sentry 1, stripe 1 |
| `ddd-architecture/references/domain-events.md` | 10 | 0 | rabbitmq 1 |
| `webhook-architecture/references/resilience-and-recovery.md` | 10 | 0 | redis 7, bullmq 5 |
| `nestjs-backend-patterns/references/authentication.md` | 0 | 0 | clerk 4, auth0 5, workos 4, passport-jwt 3 |
| `nestjs-backend-patterns/references/third-party-integration.md` | 0 | 0 | stripe 11, paddle 3, lemonsqueezy 3, clerk 1, auth0 1, workos 1, firebase 1, sendgrid 1, resend 1, mailgun 1, cloudflare 1 |
| `webhook-architecture/references/signature-verification.md` | 0 | 0 | stripe 10, paddle 9, cloudflare 1 |
| `saas-workspace-initializer/references/stage-a-workflow.md` | 7 | 3 | clerk 1, auth0 1, workos 1, supabase 1 |
| `saas-workspace-initializer/references/roadmap-format.md` | 5 | 2 | stripe 2, clerk 4 |
| `nestjs-backend-patterns/SKILL.md` | 5 | 3 | — |
| `resilient-nestjs-patterns/references/dynamic-modules.md` | 2 | 0 | paddle 4, sendgrid 3 |
| `nestjs-deployment/references/production-hardening.md` | 6 | 0 | — |
| `nx-workspace-architect/references/library-types.md` | 5 | 0 | — |
| `nx-workspace-architect/references/workspace-setup.md` | 1 | 1 | stripe 2 |
| `ddd-architecture/references/value-objects.md` | 2 | 0 | — |
| `nestjs-backend-patterns/references/authorization.md` | 0 | 2 | — |
| `nestjs-deployment/SKILL.md` | 2 | 0 | — |
| `resilient-nestjs-patterns/SKILL.md` | 1 | 0 | — |
| `orchestration/references/agent-catalog.md` | 1 | 1 | — |
| `ui-ux-designer/NICHE-DISCOVERY.md` | 0 | 0 | stripe 4, vercel 2, railway 1 |
| `ui-ux-designer/REFERENCE-LIBRARY.md` | 0 | 0 | stripe 3, vercel 2 |
| `ui-ux-designer/DEVELOPER-HANDOFF.md` | 0 | 0 | stripe 1, typeorm 1 |
| `dotnet-solution-initializer/SKILL.md` | 0 | 0 | auth0 1, okta 1 |

Zero vendor hits in: `ddd-architecture/SKILL.md`, `ddd-architecture/references/discovery.md`,
`entities-aggregates.md`, `layer-layout.md`, all of `agent-lanes`, `humanize-library`,
`ptah-surface-authoring`, `session-handoff`, `skill-creator` (except the Apache licence text),
`technical-content-writer`, `tribunal`, `nx-dotnet-workspace`, `dotnet-solution-architect`,
`saas-platform-patterns/SKILL.md`, `webhook-architecture/SKILL.md`, and 24 of 25 `orchestration`
files.

---

## Section 2 — Findings

### 2.1 `saas-workspace-initializer` — `references/stage-a-workflow.md`

| # | Skill | File:line | Vendor / tool | Verbatim quote (<= 25 words) | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | saas-workspace-initializer | stage-a-workflow.md:25 | Prisma, ZenStack | "**DB/ORM** — Prisma + ZenStack / Other / Recommend for me" | comparison | yes | The line *is* the question; L5 forbids answering on the user's behalf |
| 2 | saas-workspace-initializer | stage-a-workflow.md:26 | Clerk, Auth0, WorkOS, Cognito, Supabase | "External provider (Clerk, Auth0, WorkOS, Cognito, Supabase Auth, etc.) / SSO/SAML required from day one / Recommend for me" | comparison | yes | The line *is* the question (Round 2 item 4) |
| 3 | saas-workspace-initializer | stage-a-workflow.md:29 | Prisma, ZenStack | "choose Angular, NestJS, Prisma + ZenStack for multi-tenant (Prisma otherwise), and built-in JWT unless SSO or an external provider was requested" | instruction-default | conditional | Fires only on the "Recommend for me" option of the question at L25; L29 closes "Discovery answers override these defaults" |
| 4 | saas-workspace-initializer | stage-a-workflow.md:79 | Prisma, ZenStack | "Prisma + ZenStack baseline, tenant context middleware stub, `libs/shared/infrastructure/tenant`" | scaffold | conditional | L75: the table "are the default when the user picks 'Recommend for me'"; an explicit L25 answer overrides the row |
| 5 | saas-workspace-initializer | stage-a-workflow.md:81 | Prisma | "Prisma library + initial `schema.prisma` with `User` + `Tenant` (if multi-tenant) only" | scaffold | conditional | Same L75 preamble. Trigger is "true for almost all SaaS", so this row fires by default |
| 6 | saas-workspace-initializer | stage-a-workflow.md:85 | Prisma | "Add audit-log primitive to Prisma schema; defer the rest to a Compliance phase" | scaffold | conditional | Same L75 preamble; compliance trigger itself is conditional (L34) |

### 2.2 `saas-workspace-initializer` — `references/roadmap-format.md`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 7 | saas-workspace-initializer | roadmap-format.md:43 | Stripe | "Examples: `tenant-context`, `user-auth-jwt`, `billing-stripe`, `webhook-stripe-subscriptions`" | example | no | File contains no question and no `AskUserQuestion`; the word "Examples" frames it |
| 8 | saas-workspace-initializer | roadmap-format.md:83 | Prisma, ZenStack | "- [x] tenant-baseline: Prisma + ZenStack with Tenant + User models" | example | no | L65 heading: "Full example (illustrative only — do not copy verbatim)"; L63 forbids copying |
| 9 | saas-workspace-initializer | roadmap-format.md:84 | Prisma, ZenStack | "Add a Prisma library, an initial `schema.prisma` with `Tenant` and `User`, ZenStack policies stubbed for row-level isolation" | example | no | Same L63/L65 framing; no question in file |
| 10 | saas-workspace-initializer | roadmap-format.md:89 | Clerk | "- [ ] auth-clerk: Clerk authentication integration" | example | no | Same L63/L65 framing; no question in file |
| 11 | saas-workspace-initializer | roadmap-format.md:90 | Clerk | "Wire Clerk as the auth provider behind the `AuthProvider` interface in `libs/shared/infrastructure/auth`" | example | no | Same L63/L65 framing |
| 12 | saas-workspace-initializer | roadmap-format.md:94 | Clerk | "When a new user signs up via Clerk, create a `Tenant` row ... and a Clerk webhook handler for `user.created`" | example | no | Same L63/L65 framing |
| 13 | saas-workspace-initializer | roadmap-format.md:114 | Prisma | "a deploy job that runs `prisma migrate deploy` and pushes the Docker image to the chosen registry" | example | no | Same L63/L65 framing |

### 2.3 `nx-workspace-architect`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 14 | nx-workspace-architect | references/workspace-setup.md:46 | Prisma, ZenStack | "# Database library (for Prisma/ZenStack)" (comment above `nx g @nx/js:lib database`, L47) | scaffold | no | No question anywhere in the skill (6 files, zero `AskUserQuestion`) |
| 15 | nx-workspace-architect | references/workspace-setup.md:189 | Stripe | "STRIPE_SECRET_KEY=sk_test_xxx" in the prescribed `.env.local` | scaffold | no | Same: no question in the skill; L183 says "Create `.env` files" |
| 16 | nx-workspace-architect | references/workspace-setup.md:194 | Stripe | "STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}" in the prescribed `.env.production` | scaffold | no | Same |
| 17 | nx-workspace-architect | references/library-types.md:135 | Prisma | "constructor(private prisma: PrismaService) {}" (sample repository; 5 `prisma` uses, L135-146) | scaffold | no | No question in the skill; section L130 is "Repositories and database access" |

### 2.4 `ddd-architecture` (ptah-core; the `domain` slug of **all three** profiles)

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 18 | ddd-architecture | references/repository-pattern.md:30 | Prisma | "## Prisma Implementation" — the only concrete implementation heading in the file | instruction-default | no | `references/discovery.md:5-18` asks nine discovery questions, **none about persistence or ORM**. The only alternative section is L378 "In-Memory Repository (Testing)" |
| 19 | ddd-architecture | references/repository-pattern.md:37 | Prisma | "export class PrismaOrderRepository implements OrderRepository {" (sample spans L33-110) | scaffold | no | Same — no ORM question in the skill |
| 20 | ddd-architecture | references/repository-pattern.md:168 | Prisma | "imports: [PrismaModule]," with "useClass: PrismaOrderRepository" (L172) | scaffold | no | Same |
| 21 | ddd-architecture | references/repository-pattern.md:224 | Prisma | "toQuery(): Prisma.OrderWhereInput;" — the Specification interface itself is typed to Prisma | scaffold | no | Same. Note: this leaks the ORM into the *domain* specification contract |
| 22 | ddd-architecture | references/repository-pattern.md:293 | Prisma | "export class PrismaUnitOfWork implements UnitOfWork {" (L294 `Prisma.TransactionClient`) | scaffold | no | Same |
| 23 | ddd-architecture | references/repository-pattern.md:299 | Prisma | "// Prisma doesn't support long-running transactions" | example | no | Same |
| 24 | ddd-architecture | references/repository-pattern.md:328 | Prisma | "describe('PrismaOrderRepository', () => {" (spec sample L327-343) | scaffold | no | Same |
| 25 | ddd-architecture | references/cqrs-pattern.md:142 | Prisma | "private readonly prisma: PrismaService // Direct DB access for reads" (14 `prisma` uses, L142-325) | scaffold | no | Same — no ORM question |
| 26 | ddd-architecture | references/cqrs-pattern.md:268 | Prisma | "imports: [CqrsModule, PrismaModule]," | scaffold | no | Same |
| 27 | ddd-architecture | references/domain-events.md:97 | Prisma | "export class PrismaOrderRepository implements OrderRepository {" (10 `prisma` uses, L97-316) | scaffold | no | Same |
| 28 | ddd-architecture | references/domain-events.md:231 | RabbitMQ | "private readonly messageBroker: MessageBrokerService // RabbitMQ, etc." | example | no | "etc." plus an abstract service name; no broker question in the skill |
| 29 | ddd-architecture | references/value-objects.md:375 | Prisma | "await this.prisma.order.create({" (also L390) | scaffold | no | Same — no ORM question |

### 2.5 `nestjs-backend-patterns`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 30 | nestjs-backend-patterns | SKILL.md:3 | Prisma | description: "Use for API providers, Prisma, multitenancy, auth, RBAC, or repositories." | instruction-default | no | Skill has no question of its own; it inherits whatever Stage A decided at `stage-a-workflow.md:25` |
| 31 | nestjs-backend-patterns | SKILL.md:14 | Prisma | "Place shared Prisma, auth, and provider adapters under `shared/`" | instruction-default | no | Same |
| 32 | nestjs-backend-patterns | SKILL.md:20 | Prisma, ZenStack | "For Prisma or ZenStack setup and access policies, load [Prisma and ZenStack](references/prisma-zenstack.md)." | instruction-default | no | Same |
| 33 | nestjs-backend-patterns | references/prisma-zenstack.md:1 | Prisma, ZenStack | "# Prisma + ZenStack Setup in Nx" | instruction-default | no | File has no alternative-ORM section and no question |
| 34 | nestjs-backend-patterns | references/prisma-zenstack.md:5 | Prisma, ZenStack | "Prisma provides type-safe database access. ZenStack extends Prisma with declarative access policies defined in the schema." | instruction-default | no | Same |
| 35 | nestjs-backend-patterns | references/prisma-zenstack.md:17 | Prisma, ZenStack | "npm install prisma @prisma/client @zenstackhq/runtime" | scaffold | no | Same — a dependency written straight into `package.json` |
| 36 | nestjs-backend-patterns | references/prisma-zenstack.md:18 | ZenStack | "npm install -D zenstack @nx-tools/nx-prisma" | scaffold | no | Same |
| 37 | nestjs-backend-patterns | references/prisma-zenstack.md:22 | Prisma | "npx prisma init" (L23: "npx zenstack init") | scaffold | no | Same |
| 38 | nestjs-backend-patterns | references/prisma-zenstack.md:152 | Prisma | "### Prisma Service" — the injected service every downstream sample uses | scaffold | no | Same (remaining 50+ `prisma`/`zenstack` uses, L29-331, fold into these rows) |
| 39 | nestjs-backend-patterns | references/multitenancy.md:15 | ZenStack | "shared schema with tenant ID**, enforced at the application layer using ZenStack" | instruction-default | no | The Approaches table at L9-13 compares *tenancy models*, never ORMs; no question in the file |
| 40 | nestjs-backend-patterns | references/multitenancy.md:17 | ZenStack | "## Implementation with ZenStack" — only implementation offered | instruction-default | no | Same |
| 41 | nestjs-backend-patterns | references/multitenancy.md:99 | Prisma | "### 2. Enhanced Prisma Client" (L105 `import { enhance } from '@zenstackhq/runtime'`) | scaffold | no | Same |
| 42 | nestjs-backend-patterns | references/authorization.md:10 | ZenStack | "Request → Guard → Decorator → Controller → Service → ZenStack Policy" | instruction-default | no | The architecture diagram presumes ZenStack; no question in the file |
| 43 | nestjs-backend-patterns | references/authorization.md:226 | ZenStack | "For fine-grained access (e.g., \"can this user edit THIS project?\"), use ZenStack policies" | instruction-default | no | Same |
| 44 | nestjs-backend-patterns | references/authentication.md:12 | Passport | "npm install @nestjs/passport @nestjs/jwt passport passport-jwt" | scaffold | no | No question in the file; Stage A's auth question is at `stage-a-workflow.md:26` |
| 45 | nestjs-backend-patterns | references/authentication.md:219 | Clerk, Auth0, WorkOS | "For integrating with external providers (Clerk, Auth0, WorkOS, etc.):" | comparison | no | Open-ended "etc."; the choice was asked upstream at `stage-a-workflow.md:26`, not here |
| 46 | nestjs-backend-patterns | references/authentication.md:251 | Clerk | "case 'clerk': const { ClerkAdapter } = await import('./adapters/clerk.adapter');" | scaffold | no | Factory writes all three adapters; selection is runtime config, not a question |
| 47 | nestjs-backend-patterns | references/authentication.md:255 | Auth0 | "case 'auth0': ... return new Auth0Adapter(config.get('AUTH0_DOMAIN'), config.get('AUTH0_CLIENT_ID'));" | scaffold | no | Same |
| 48 | nestjs-backend-patterns | references/authentication.md:259 | WorkOS | "case 'workos': ... return new WorkOSAdapter(config.get('WORKOS_API_KEY'));" | scaffold | no | Same |
| 49 | nestjs-backend-patterns | references/authentication.md:372 | Clerk, Auth0, WorkOS | "AUTH_PROVIDER=jwt  # or 'clerk', 'auth0', 'workos'" | instruction-default | no | `jwt` is the written default value; alternatives are a comment. No question in the file |
| 50 | nestjs-backend-patterns | references/authentication.md:373 | Clerk | "CLERK_SECRET_KEY=sk_xxx" under heading "# For external providers (optional)" (L371) | scaffold | no | L371 marks it optional, but the keys are still written into `.env` |
| 51 | nestjs-backend-patterns | references/authentication.md:374 | Auth0 | "AUTH0_DOMAIN=your-domain.auth0.com" (L375 `AUTH0_CLIENT_ID=xxx`) | scaffold | no | Same |
| 52 | nestjs-backend-patterns | references/authentication.md:376 | WorkOS | "WORKOS_API_KEY=xxx" | scaffold | no | Same |
| 53 | nestjs-backend-patterns | references/third-party-integration.md:51 | Stripe | "const provider = configService.get<string>('PAYMENT_PROVIDER', 'stripe');" | instruction-default | no | `'stripe'` is the hard-coded fallback default. No payments question exists in **any** audited skill (see Section 4) |
| 54 | nestjs-backend-patterns | references/third-party-integration.md:55 | Stripe | "case 'stripe': ... return new StripeAdapter(apiKey);" (L57-58) | scaffold | no | Same |
| 55 | nestjs-backend-patterns | references/third-party-integration.md:60 | Paddle | "case 'paddle': ... return new PaddleAdapter(apiKey);" (L61-62) | comparison | no | Offered next to Stripe/LemonSqueezy, but nothing asks the user which |
| 56 | nestjs-backend-patterns | references/third-party-integration.md:64 | Lemon Squeezy | "case 'lemonsqueezy': ... return new LemonSqueezyAdapter(apiKey);" (L65-66) | comparison | no | Same |
| 57 | nestjs-backend-patterns | references/third-party-integration.md:79 | Stripe | "// libs/shared/[service]/src/lib/adapters/stripe.adapter.ts" with "import Stripe from 'stripe';" (L80) | scaffold | no | Stripe is the only adapter actually implemented (L79-120); Paddle/LemonSqueezy are names only |
| 58 | nestjs-backend-patterns | references/third-party-integration.md:87 | Stripe | "this.stripe = new Stripe(apiKey, { apiVersion: '2024-01-01' });" | scaffold | no | Same |
| 59 | nestjs-backend-patterns | references/third-party-integration.md:201 | Stripe | "@Headers('stripe-signature') signature: string // Or appropriate header" | scaffold | no | Same |
| 60 | nestjs-backend-patterns | references/third-party-integration.md:260 | Stripe, Paddle, Lemon Squeezy | "PAYMENT_PROVIDER=stripe        # or 'paddle', 'lemonsqueezy'" | instruction-default | no | `stripe` written as the `.env` value; alternatives are a comment |
| 61 | nestjs-backend-patterns | references/third-party-integration.md:275 | SendGrid, Resend, AWS SES, Mailgun | "// Adapters: SendGrid, Resend, AWS SES, Mailgun" | comparison | no | A code comment under an interface; no email question anywhere (Section 4) |
| 62 | nestjs-backend-patterns | references/third-party-integration.md:288 | Cloudflare R2, S3, GCS | "// Adapters: S3, Cloudflare R2, Google Cloud Storage" | comparison | no | Same — no storage question anywhere |
| 63 | nestjs-backend-patterns | references/third-party-integration.md:300 | Clerk, Auth0, WorkOS, Firebase | "// Adapters: Clerk, Auth0, WorkOS, Firebase Auth" | comparison | no | Overlaps the Stage A auth question at `stage-a-workflow.md:26`, which omits Firebase |

### 2.6 `saas-platform-patterns`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 64 | saas-platform-patterns | references/subscription-state-machine.md:5 | Stripe, Paddle, LemonSqueezy | "It is **provider-agnostic** -- the same state transitions apply whether you use Stripe, Paddle, LemonSqueezy, or any other billing platform." | comparison | no | Explicitly vendor-neutral prose; no question in the skill (SKILL.md L16-22 compares *business models*, not vendors) |
| 65 | saas-platform-patterns | references/subscription-state-machine.md:9 | Prisma | "## Prisma Schema" with a fenced ` ```prisma ` block at L11 | scaffold | no | Persistence is fixed to Prisma with no alternative and no question |
| 66 | saas-platform-patterns | references/subscription-state-machine.md:124 | Prisma | "import { PrismaService } from '../prisma/prisma.service';" (19 `prisma` uses, L124-436) | scaffold | no | Same |
| 67 | saas-platform-patterns | references/license-lifecycle.md:5 | Prisma | "This reference covers key generation, the Prisma data model, the license status machine, the public verification endpoint, caching" | instruction-default | no | Prisma named as *the* data model; no question in the skill |
| 68 | saas-platform-patterns | references/license-lifecycle.md:49 | Prisma | "## Prisma Schema" with a ` ```prisma ` block at L51 | scaffold | no | Same |
| 69 | saas-platform-patterns | references/license-lifecycle.md:366 | Redis | "For high-volume verification (thousands of requests per second), replace the in-memory `Map` with Redis." | comparison | conditional | Conditioned on a throughput threshold stated in the same sentence, not on a user answer; no question in the skill |
| 70 | saas-platform-patterns | references/license-lifecycle.md:369 | Redis | "// Redis-based cache (drop-in replacement)" (L371, L376 `this.redis.get/set`) | scaffold | conditional | Same L366 condition |
| 71 | saas-platform-patterns | references/freemium-model.md:109 | Prisma | "import { PrismaService } from '../prisma/prisma.service';" (32 `prisma` uses, L109-549) | scaffold | no | No ORM question in the skill |
| 72 | saas-platform-patterns | references/freemium-model.md:547 | Prisma | "## Prisma Schema Additions" with a ` ```prisma ` block at L549 | scaffold | no | Same |
| 73 | saas-platform-patterns | references/checkout-and-portal.md:14 | Prisma | "import { PrismaService } from '../prisma/prisma.service';" (12 `prisma` uses, L14-375) | scaffold | no | Same |
| 74 | saas-platform-patterns | references/checkout-and-portal.md:155 | Stripe, Paddle | "\|  (Stripe/Paddle)  \|" inside the flow diagram | example | no | Diagram label for "payment provider"; no question |
| 75 | saas-platform-patterns | references/checkout-and-portal.md:274 | Paddle, Stripe | "opaque identifiers from your payment provider (e.g., `pri_01abc...` for Paddle, `price_1Abc...` for Stripe)" | example | no | Illustrates ID shape only; no question |

### 2.7 `webhook-architecture`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 76 | webhook-architecture | references/signature-verification.md:29 | Stripe | "### Stripe" with "import Stripe from 'stripe';" (L32) | scaffold | no | No question in the skill; `stage-a-workflow.md:35` asks "which webhooks land on day one" only when the user mentions external services |
| 77 | webhook-architecture | references/signature-verification.md:35 | Stripe | "const stripe = new Stripe(this.configService.getOrThrow('STRIPE_SECRET_KEY'));" | scaffold | no | Same |
| 78 | webhook-architecture | references/signature-verification.md:45 | Paddle | "### Paddle" with "import { Environment, Paddle, EventEntity } from '@paddle/paddle-node-sdk';" (L48) | scaffold | no | Same |
| 79 | webhook-architecture | references/signature-verification.md:51 | Paddle | "const paddle = new Paddle(this.configService.getOrThrow('PADDLE_API_KEY'), {" | scaffold | no | Same |
| 80 | webhook-architecture | references/signature-verification.md:64 | GitHub | "### GitHub" with `GITHUB_WEBHOOK_SECRET` at L71 | scaffold | no | Same |
| 81 | webhook-architecture | references/signature-verification.md:119 | Paddle | "// Format: \"ts=1234567890;h1=abc123...\" (Paddle-style)" | example | no | Header-format illustration |
| 82 | webhook-architecture | references/signature-verification.md:129 | Stripe | "// Format: \"t=1234567890,v1=abc123...\" (Stripe-style)" | example | no | Same |
| 83 | webhook-architecture | references/signature-verification.md:139 | GitHub | "// Format: \"sha256=abc123...\" (GitHub-style, no timestamp)" | example | no | Same |
| 84 | webhook-architecture | references/signature-verification.md:198 | Stripe | "STRIPE_WEBHOOK_SECRET=whsec_abc123..." | scaffold | no | Written into `.env` (L199 Paddle, L200 GitHub) |
| 85 | webhook-architecture | references/signature-verification.md:219 | Cloudflare | "Use ngrok, localtunnel, or Cloudflare Tunnel for local development." | comparison | no | Three alternatives offered; no question |
| 86 | webhook-architecture | references/three-layer-pattern.md:69 | Stripe, Paddle, GitHub, Twilio | "\| Stripe   \| `stripe-signature`      \|" (table L69-72 also Paddle, GitHub, Twilio) | example | no | Header-name reference table; no question |
| 87 | webhook-architecture | references/three-layer-pattern.md:84 | Prisma | "import { PrismaService } from '../prisma/prisma.service';" (33 `prisma` uses, L84-384) | scaffold | no | No ORM question in the skill |
| 88 | webhook-architecture | references/three-layer-pattern.md:290 | Prisma | "## Prisma Schema Models" with a ` ```prisma ` block at L292 | scaffold | no | Same |
| 89 | webhook-architecture | references/three-layer-pattern.md:337 | Prisma | "└── schema.prisma                    # FailedWebhook + ProcessedWebhookEvent models" | scaffold | no | Same — directory layout prescribes a `prisma/` folder |
| 90 | webhook-architecture | references/resilience-and-recovery.md:13 | Prisma | a ` ```prisma ` fenced schema block for the dedup table | scaffold | no | Same |
| 91 | webhook-architecture | references/resilience-and-recovery.md:65 | Redis | "### Strategy 3: Redis Deduplication (High Throughput)" | comparison | conditional | L67 conditions it on "thousands of webhooks per minute"; L84 ranks it against two alternatives in a table |
| 92 | webhook-architecture | references/resilience-and-recovery.md:73 | Redis | "const result = await this.redis.set(key, '1', 'EX', 86400, 'NX');" | scaffold | conditional | Same L67 condition |
| 93 | webhook-architecture | references/resilience-and-recovery.md:92 | Prisma | "### Prisma Model" with a ` ```prisma ` block at L94 | scaffold | no | No ORM question |
| 94 | webhook-architecture | references/resilience-and-recovery.md:219 | BullMQ | "For automatic retry without manual intervention, use BullMQ with exponential backoff." | instruction-default | no | Imperative "use BullMQ"; no job-queue question anywhere (Section 4). L280 does rank it by volume |
| 95 | webhook-architecture | references/resilience-and-recovery.md:222 | BullMQ | "npm install @nestjs/bullmq bullmq" | scaffold | no | Dependency written into `package.json` |
| 96 | webhook-architecture | references/resilience-and-recovery.md:280 | BullMQ | "\| Medium (100-10,000/day)      \| BullMQ retry queue                     \|" | comparison | no | Volume-based recommendation table, not a user question |

### 2.8 `nestjs-deployment`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 97 | nestjs-deployment | SKILL.md:12 | Prisma | "Run `prisma migrate deploy` in the container start command before serving traffic." | instruction-default | no | Imperative; no question in the skill. `stage-a-workflow.md:36` asks deployment target only "if user has a fixed target" |
| 98 | nestjs-deployment | SKILL.md:19 | Prisma | "For Prisma deploy migrations and rollback, load [database migrations](references/database-migrations.md)." | instruction-default | no | Same |
| 99 | nestjs-deployment | references/database-migrations.md:5 | Prisma | "This guide covers Prisma migration strategy across environments, the PrismaService pattern for NestJS, and safe deployment workflows." | instruction-default | no | Only migration tool in the file (72 `prisma` matches, 0 alternatives) |
| 100 | nestjs-deployment | references/database-migrations.md:54 | Prisma | "## Prisma Configuration (Prisma 7+)" — "Prisma 7 introduced `prisma.config.ts`" (L56) | scaffold | no | Same; pins a major version too |
| 101 | nestjs-deployment | references/database-migrations.md:95 | Prisma | "### Prisma 7 CLI Commands" (commands at L100-118) | scaffold | no | Same |
| 102 | nestjs-deployment | references/database-migrations.md:121 | Prisma | "## PrismaService Pattern" (L180 "Why Extend PrismaClient?") | scaffold | no | Same |
| 103 | nestjs-deployment | references/docker-multistage.md:9 | Prisma | "Prisma needs system-level dependencies (`openssl`, `libc6-compat`) and a generate step" | scaffold | no | Drives the Dockerfile base image; no question |
| 104 | nestjs-deployment | references/docker-multistage.md:33 | Prisma | "# System dependencies for Prisma and native modules" | scaffold | no | Same |
| 105 | nestjs-deployment | references/docker-multistage.md:48 | Prisma | "# prisma.config.ts must be at the app root for Prisma 7+ CLI commands" (COPY at L49) | scaffold | no | Same |
| 106 | nestjs-deployment | references/docker-multistage.md:254 | PostgreSQL | "image: postgres:16-alpine" in the prescribed `docker-compose.yml` | scaffold | no | No database-engine question anywhere; `postgresql://` is also hard-coded at L286 |
| 107 | nestjs-deployment | references/docker-multistage.md:409 | Railway, AWS, DigitalOcean, Google Cloud | "Regardless of provider (DigitalOcean, AWS ECS, Google Cloud Run, Railway), the workflow is the same" | comparison | conditional | Explicitly provider-neutral; the host question exists only at `stage-a-workflow.md:36` and only "if user has a fixed target" |
| 108 | nestjs-deployment | references/docker-multistage.md:421 | Railway, Render | "**Railway / Render**: Auto-detect Dockerfile or specify in config." | comparison | conditional | Same |
| 109 | nestjs-deployment | references/production-hardening.md:252 | Prisma | "constructor(private readonly prisma: PrismaService) {}" in the health-check indicator (L257 `$queryRaw`) | scaffold | no | No ORM question |
| 110 | nestjs-deployment | references/production-hardening.md:299 | Prisma | "- Prisma query engine memory" | example | no | A memory-budget bullet |
| 111 | nestjs-deployment | references/webpack-bundling.md:63 | Prisma | "\| Native binaries ... \| `@prisma/client`, `bcrypt`, `sharp` \|" | scaffold | no | Presumes these packages are present; no question |
| 112 | nestjs-deployment | references/webpack-bundling.md:64 | WorkOS, Resend | "\| ESM/CJS conflicts ... \| `@workos-inc/node`, `resend` \|" | scaffold | no | Same |
| 113 | nestjs-deployment | references/webpack-bundling.md:66 | Paddle | "\| Complex package structures \| Missing files after bundling \| `@paddle/paddle-node-sdk` \|" | scaffold | no | Same |
| 114 | nestjs-deployment | references/webpack-bundling.md:89 | Prisma | "'@prisma/client': 'commonjs @prisma/client'," in the prescribed webpack `externals` | scaffold | no | Written into build config |
| 115 | nestjs-deployment | references/webpack-bundling.md:92 | WorkOS | "'@workos-inc/node': 'commonjs @workos-inc/node'," | scaffold | no | Same |
| 116 | nestjs-deployment | references/webpack-bundling.md:95 | Paddle | "'@paddle/paddle-node-sdk': 'commonjs @paddle/paddle-node-sdk'," | scaffold | no | Same |
| 117 | nestjs-deployment | references/webpack-bundling.md:98 | Resend | "resend: 'commonjs resend'," | scaffold | no | Same |
| 118 | nestjs-deployment | references/webpack-bundling.md:219 | Prisma | "@prisma/client \\" / "prisma \\" in the prescribed install list (L218-219) | scaffold | no | Same |
| 119 | nestjs-deployment | references/webpack-bundling.md:231 | Prisma | "\| Database   \| `@prisma/client`, `pg`, `pg-native`, `mysql2` \|" | comparison | no | Lists DB drivers side by side, but as externals bookkeeping, not a choice step |
| 120 | nestjs-deployment | references/webpack-bundling.md:232 | WorkOS, Clerk, Firebase | "\| Auth       \| `@workos-inc/node`, `@clerk/backend`, `firebase-admin` \|" | comparison | no | Same |
| 121 | nestjs-deployment | references/webpack-bundling.md:233 | Paddle, Stripe | "\| Payments   \| `@paddle/paddle-node-sdk`, `stripe` \|" | comparison | no | Same |
| 122 | nestjs-deployment | references/webpack-bundling.md:234 | Resend, SendGrid, Nodemailer | "\| Email      \| `resend`, `@sendgrid/mail`, `nodemailer` \|" | comparison | no | Same — the only place email options appear besides `third-party-integration.md:275` |
| 123 | nestjs-deployment | references/webpack-bundling.md:235 | AWS S3 | "\| Storage    \| `@aws-sdk/client-s3`, `sharp` \|" | comparison | no | Same |
| 124 | nestjs-deployment | references/webpack-bundling.md:236 | Sentry | "\| Monitoring \| `@sentry/node` \|" | comparison | no | Single option, no alternative and no question |

### 2.9 `resilient-nestjs-patterns`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 125 | resilient-nestjs-patterns | SKILL.md:20 | Prisma | "Controller calls Prisma, owns transactions, or mixes HTTP mapping with business rules" | example | no | A symptom description in the routing table; no question in the skill |
| 126 | resilient-nestjs-patterns | references/dynamic-modules.md:73 | Paddle | "const { PaddleProductionClient } = await import('./clients/paddle-production.client');" | scaffold | no | The prod/sandbox example is written entirely in Paddle terms; no payments question |
| 127 | resilient-nestjs-patterns | references/dynamic-modules.md:77 | Paddle | "const { PaddleSandboxClient } = await import('./clients/paddle-sandbox.client');" | scaffold | no | Same |
| 128 | resilient-nestjs-patterns | references/dynamic-modules.md:91 | SendGrid | "// Email: SendGrid (prod) vs console (dev)" | instruction-default | no | SendGrid is the only production email client shown; no email question anywhere |
| 129 | resilient-nestjs-patterns | references/dynamic-modules.md:96 | SendGrid | "const { SendGridClient } = await import('./clients/sendgrid.client');" (L97 `SENDGRID_API_KEY`) | scaffold | no | Same |
| 130 | resilient-nestjs-patterns | references/dynamic-modules.md:233 | Paddle | "│   ├── paddle-production.client.ts" (L234 `paddle-sandbox.client.ts`) in the prescribed tree | scaffold | no | Same |
| 131 | resilient-nestjs-patterns | references/domain-service-layering.md | Prisma | 25 `prisma` matches, all `PrismaService` injection in the layering samples | scaffold | no | No ORM question in the skill |

### 2.10 `ptah-core` skills other than `ddd-architecture`

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 132 | orchestration | references/agent-catalog.md:82 | Prisma, ZenStack | "\| NestJS providers, Prisma/ZenStack, auth, RBAC, multitenancy          \| `nestjs-backend-patterns` \|" | instruction-default | no | A routing row that sends any persistence work to the Prisma-only skill; the file asks nothing |
| 133 | ui-ux-designer | NICHE-DISCOVERY.md:17 | Vercel, Railway, GitHub | "\| **Developer Tools** \| Dark themes, code snippets, terminal aesthetics ... \| GitHub, Vercel, Railway \|" | example | no | Visual-reference column, not a tooling choice |
| 134 | ui-ux-designer | NICHE-DISCOVERY.md:20 | Stripe | "\| **FinTech**         \| Secure, minimal, sophisticated, dark blues/greens \| Stripe, Plaid, Mercury \|" | example | no | Same |
| 135 | ui-ux-designer | NICHE-DISCOVERY.md:150 | Stripe | "\| **Stripe**   \| Gradient sophistication \| Signature purple-blue-green gradients \|" | example | no | Same |
| 136 | ui-ux-designer | NICHE-DISCOVERY.md:152 | Vercel | "\| **Vercel**   \| Terminal aesthetic      \| Black/white, monospace, command-line references \|" | example | no | Same |
| 137 | ui-ux-designer | NICHE-DISCOVERY.md:303 | Stripe | "\"I like Stripe\" → \"I like Stripe's gradient use in their hero\"" | example | no | Coaching on how the user phrases taste |
| 138 | ui-ux-designer | REFERENCE-LIBRARY.md:63 | Stripe | "- Stripe - gradient sophistication" (also L25, L485) | example | no | Inspiration list |
| 139 | ui-ux-designer | REFERENCE-LIBRARY.md:66 | Vercel | "- Vercel - developer-focused clean" (also L105) | example | no | Same |
| 140 | ui-ux-designer | DEVELOPER-HANDOFF.md:248 | TypeORM | "\| TypeORM-style repository   \|  <- Description (18px)" | example | no | Filler text inside a layout mock-up |
| 141 | ui-ux-designer | DEVELOPER-HANDOFF.md:469 | Stripe | "**Design Philosophy**: Light, Spacious, Modern (Apple/Stripe aesthetic)" | example | no | Aesthetic reference |

### 2.11 `ptah-dotnet` skills

| # | Skill | File:line | Vendor / tool | Verbatim quote | Kind | User asked first? | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 142 | dotnet-solution-initializer | SKILL.md:55 | EF Core, Dapper | "**Data access** — EF Core / Dapper / None (yet) / Recommend for me" | comparison | yes | The line *is* the question; L36 forbids answering for the user |
| 143 | dotnet-solution-initializer | SKILL.md:59 | Auth0, Okta, Entra ID | "**Auth shape** — Built-in JWT (ASP.NET Core Identity) / External provider (Entra ID, Auth0, Okta, etc.) / None yet / Recommend for me" | comparison | yes | Same. Note: unlike items 1, 5 and 6 of Round 2, this item states **no** "Recommend for me" resolution, so L67's "give the one-sentence rationale from the table above" has no row to cite |

The .NET path reuses `saas-workspace-initializer/references/roadmap-format.md` verbatim
(`dotnet-solution-initializer/SKILL.md:80`), so findings 7-13 (Stripe and Clerk in the example
roadmap) reach .NET projects too.

`dotnet-solution-architect` and `nx-dotnet-workspace` name no third-party vendor at all.

---

## Section 3 — The defaults that bypass the user

`instruction-default` and `scaffold` rows only, hardest to reverse first.

1. **Prisma as the persistence layer of `ddd-architecture` (rows 18-29).** This is the worst case
   because `ddd-architecture` is the `domain` slug of **all three** stack profiles
   (`stack-profile.types.ts:110` pins it as a literal) and its `references/discovery.md` asks nine
   questions, **none about persistence**. `repository-pattern.md:224` types the domain-layer
   `Specification.toQuery()` return as `Prisma.OrderWhereInput`, so the ORM is baked into a
   *domain* contract. Reversing it means rewriting every repository, specification, unit-of-work
   and spec file in every bounded context, and re-deriving the domain contracts the rest of the
   codebase imports.
2. **Prisma + ZenStack in the Stage A foundation (rows 3-6).** `stage-a-workflow.md:79-85` writes
   a Prisma library, `schema.prisma`, ZenStack policies and tenant middleware into the foundation
   commit. Reversing it means a new ORM, a data migration of whatever already shipped, and
   rewriting the ZenStack row-level-isolation policies as application code — ZenStack has no
   equivalent outside Prisma. Mitigation already present: `stage-a-workflow.md:25` asks, and L29
   plus L75 say discovery overrides the default.
3. **ZenStack as the authorization and tenant-isolation mechanism (rows 39-43).**
   `multitenancy.md:15-17` and `authorization.md:10` make policy enforcement a ZenStack schema
   concern. Changing ORM here also deletes the authorization model; row-level isolation would have
   to be re-implemented as guards, query filters and tests, and every tenant-isolation test rewritten.
4. **`PAYMENT_PROVIDER` defaulting to `'stripe'` (rows 53, 54, 57-60).** Stripe is the only payment
   adapter actually implemented (`third-party-integration.md:79-120`); Paddle and LemonSqueezy are
   `switch` cases pointing at files the skill never writes. No audited skill ever asks which
   payment provider to use (`stage-a-workflow.md:33` asks the *billing model*, not the vendor).
   Reversing it means writing the missing adapter, re-mapping price IDs, re-doing webhook
   signature verification and migrating live customer/subscription records at the provider.
5. **PostgreSQL 16 in the prescribed `docker-compose.yml` (row 106).** `docker-multistage.md:254`
   and the `postgresql://` URL at L286; no database-engine question exists anywhere. Reversing it
   means a new engine, new migrations and new provider config — and Prisma's provider is already
   set in the schema generated by row 5.
6. **Prisma 7 CLI + `prisma.config.ts` baked into the Dockerfile and CI (rows 97-105, 114, 118).**
   `nestjs-deployment/SKILL.md:12` makes `prisma migrate deploy` the container start command and
   `docker-multistage.md:9-49` makes the image layout depend on it. Reversing it means a new
   Dockerfile, a new container entrypoint, new webpack externals and a new deploy job.
7. **SendGrid as the production email client (rows 128, 129).** `dynamic-modules.md:91-97` is the
   only concrete email implementation in any audited skill. Moderate to reverse — one adapter
   behind `IEmailClient` — but domain verification and template migration are external work.
8. **BullMQ as the retry queue (rows 94, 95).** `resilience-and-recovery.md:219` is imperative
   ("use BullMQ") and L222 installs it. It drags in a Redis dependency that was never asked about.
   Moderate to reverse: the queue is behind a processor class, but the Redis infrastructure
   decision persists.
9. **Passport + `passport-jwt` for built-in auth (row 44).** The default auth shape
   (`stage-a-workflow.md:29`) routes here. Reversible at the strategy/guard layer; tokens already
   issued stay valid if the signing scheme is kept.
10. **Stripe/Paddle/GitHub webhook verification code and secrets (rows 76-84).** Written as
    concrete adapters plus `.env` keys. Easiest to reverse of the scaffold rows — delete the
    branch for the provider you do not use — but the `.env` keys and the dedup schema remain.
11. **`STRIPE_SECRET_KEY` in the generated `.env` files (rows 15, 16).** Cosmetic to reverse
    (delete two lines) but it tells the agent a payment provider was already chosen before any
    payments question was asked.

---

## Section 4 — Capabilities with no vendor named at all (silent gaps)

Commodity capabilities a paid SaaS needs, where the audited skills name no option **and** have no
comparison step. Verified by a repo-wide case-insensitive sweep of the audited directories.

| Capability | Status | Evidence |
| --- | --- | --- |
| **Search** | **Total silence.** Zero matches for `algolia`, `meilisearch`, `typesense`, `elasticsearch`, `opensearch` across all audited skill directories. No interface, no adapter comment, no discovery question, no roadmap phase. | Sweep returned no hits; `roadmap-format.md:50-59` lists eight standard phases, none of which is search |
| **Analytics / product telemetry** | **Total silence.** Zero matches for `posthog`, `mixpanel`, `amplitude`, `plausible`, or Segment. | Sweep returned no hits. `stage-a-workflow.md:9-36` has no analytics question across either round or the conditionals |
| **Background jobs / scheduling** | **No question, one unexplained default.** BullMQ appears only inside webhook retry (`resilience-and-recovery.md:219-222`, `280`). There is no general job-queue capability, no discovery question, and no roadmap phase for async work. | `roadmap-format.md:50-59` has "Resilience & Events" but `stage-a-workflow.md:84` defers all of it to Stage B with no vendor question |
| **File / object storage** | **Named once, never asked.** `third-party-integration.md:288` is a three-word code comment ("S3, Cloudflare R2, Google Cloud Storage") under `IStorageClient`; `webpack-bundling.md:235` lists `@aws-sdk/client-s3`. No adapter is implemented, no question exists, no roadmap phase covers it. | Those two lines are the entire coverage |
| **Email / transactional messaging** | **Named twice as comments, defaulted once, never asked.** `third-party-integration.md:275` and `webpack-bundling.md:234` list options in code comments; `dynamic-modules.md:91-97` hard-codes SendGrid for production. No discovery question anywhere. | `freemium-model.md:374-421` sends trial-reminder emails yet never names a sender |
| **Monitoring / error tracking** | **One option, no alternative, no question.** `webpack-bundling.md:236` names `@sentry/node` in an externals table; nothing else. | Single line of coverage |
| **Authentication** | *Not a gap.* Asked at `stage-a-workflow.md:26` (node-ts) and `dotnet-solution-initializer/SKILL.md:59` (.NET), with a comparison at `authentication.md:219`. | — |
| **Payments** | *Partial gap.* The **business model** is asked (`stage-a-workflow.md:33`) and three vendors are compared (`third-party-integration.md:51-66`), but the **vendor** is never a question and defaults to Stripe. See Section 3 item 4. | — |

---

## Section 5 — Known anchor facts

**Anchor 1 — CONFIRMED, with one correction to the wording.**
`plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:29`
(identical copy at `.claude/skills/saas-workspace-initializer/references/stage-a-workflow.md:29`):

> When the user picks "Recommend for me," choose Angular, NestJS, Prisma + ZenStack for
> multi-tenant (Prisma otherwise), and built-in JWT unless SSO or an external provider was
> requested.

Correction: the line is 29 exactly as reported, but the auth clause is the *tail* of a sentence that
also fixes the frontend (Angular), the API framework (NestJS) and the ORM (Prisma + ZenStack). The
report's framing — that only auth is decided — understates the scope. Three further defaults follow
in the same paragraph (shared-DB multi-tenancy for B2B, single-tenancy for B2C/internal, and
"Discovery answers override these defaults").

**Anchor 2 — CONFIRMED.** Same file, **line 7** exactly:

> If the seed prompt already contains an intake block (product, users, constraints), read it first.
> Acknowledge what it already answers and skip those questions; still ask everything the intake
> block leaves open.

The clause "still ask everything the intake block leaves open" is load-bearing and belongs with the
quote: the skip is scoped to questions the intake *actually answers*, not a licence to skip
discovery. The parallel rule for `ddd-architecture` is at
`plugins/ptah-core/skills/ddd-architecture/SKILL.md:14` and
`plugins/ptah-core/skills/ddd-architecture/references/discovery.md:3`.
