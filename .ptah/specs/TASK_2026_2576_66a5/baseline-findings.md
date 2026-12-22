# Baseline run of the New Project flow

Date: 2026-12-21. Build: dev Electron (`nx build-dev ptah-electron`), profile `~/.ptah-dev`,
provider Claude (subscription), model Opus 5.5.
Project workspace: `<baseline-runs>/community-platform` (new, empty, outside the repository).

Evidence in this folder: `evidence/raw/transcript-live-01.txt`, `evidence/raw/latest-turn.txt`,
`evidence/shots/*.png`, `evidence/workspace-harness-state.json`, `evidence/platform-map.html`.

## 1. What I did

I drove the real Electron UI with Playwright over the Chrome DevTools Protocol. I acted as a
founder who is not an architect: an online community platform like skool.com, for creators and
their members, B2C, Node/TypeScript, stack "Recommend for me". I put two deliberately weak
requests in the constraints box:

> We want to build our own login system so we fully own the user data. Use microservices from
> day one so it can scale. Payments need to work for creators. We want to launch in about 3 months.

Path through the product: Setup Hub -> "New project" card -> intake form -> Continue.
The intake has five inputs: what you are building, audience, platform, stack, constraints.
Submit calls `harness:start-new-project`, which builds the seed prompt and auto-sends it as the
first chat turn. The user never sees the seed prompt.

## 2. What the flow did well

- It really invoked the Stage A skill. The transcript shows `Skill` followed by reads of
  `stage-a-workflow.md` and `roadmap-format.md`. The contract is not just advisory text.
- Discovery was two real rounds through the question card, not prose.
  - Round 1 (Business): Product, Domains, MVP scope, Monetization.
  - Round 2 (Stack): Tenancy, Billing, Payments.
- It skipped what the intake already answered and said so: "Intake already answers the customer
  type (B2C) and the product description, so I'll confirm the description and ask only the open
  Round 1 questions."
- Every option carried a short reason, and one option was marked Recommended. Some options
  carried a real warning, for example the full-feature MVP option: "Highest risk for a 3-month
  timeline."
- The domain model from `ddd-architecture` is strong: six MVP bounded contexts, three deferred
  read models, aggregates per context, a context map, an outbox rule and a tenant-key rule.
- Payments received a managed recommendation: "Stripe Connect (Recommended)", with a note that
  inbound webhooks are needed on day one.
- The agent corrected itself without being asked: "One correction: I said earlier that only
  payments could change a member's access. That was wrong, because creators also need to be able
  to remove someone."
- It paused before scaffolding and asked four follow-up questions.

## 3. Where it failed

### 3.1 It does not challenge a weak choice; it accommodates it

The constraint box said "use microservices from day one". The flow never questioned the premise.
It used the user's own claim as supporting evidence for its analysis
(`evidence/raw/transcript-live-01.txt:28`):

> Warrant score: 5 of 5 yeses (lifecycles such as membership and enrollment, rules spanning
> entities such as paid-gated content, shared terms like creator/member/community, an audit trail
> for payments, **and several teams via microservices**). So this is strategic DDD.

A solo founder with a three-month timeline was counted as "several teams" because the founder had
typed the word "microservices".

Later the agent did reduce the service count, but it explicitly protected the premise
(`evidence/raw/latest-turn.txt`):

> How many services should we launch with? Six is a lot to run on a three-month timeline. I
> recommend three: Identity, Billing, and one Community service that also holds the feed, courses
> and notifications. **You still get microservices from day one**, and can split out more later.

This is the exact behavior the user complained about. The flow optimizes inside the user's frame
instead of testing the frame. A modular monolith was never offered.

### 3.2 No build-or-adopt step for commodity capabilities

Round 2 asked Tenancy, Billing and Payments. **It never asked an authentication question at all.**
The domain model then recorded the home-grown decision as settled
(`evidence/raw/transcript-live-01.txt:43`):

> Identity | Generic | User (credentials, verified email, profile basics); Session (refresh
> tokens, revocation) | **Own login, JWT issuance.**

A search of the whole transcript for `clerk|auth0|workos|supabase|keycloak|better-auth|cognito`
returns zero hits. No option to adopt was ever shown, and no reason was recorded for building.

The root cause is in the shipped contract, not in the model. In
`plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:29`:

> When the user picks "Recommend for me," choose Angular, NestJS, Prisma + ZenStack for
> multi-tenant (Prisma otherwise), and **built-in JWT unless SSO or an external provider was
> requested**.

The default recommendation for the single most commodity capability in SaaS is to build it.
Payments escaped only because auth is the row that is hard-coded to self-build.

Note what the founder actually wanted: "so we fully own the user data". That is an objection about
lock-in, not about the login screen. Several adopt options keep the user records in the project's
own database. The flow never surfaced that distinction.

### 3.3 No UI or UX stage, and the UI/UX skills are physically unreachable

`buildProcedureSteps` (`libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:178`)
composes six steps: discovery, bounded contexts, library layout, roadmap, foundation scaffold,
AI team. There is no design step. Stage A Step a2 invokes only `ddd-architecture` and
`nx-workspace-architect`. The only frontend question in Round 2 is Angular versus React, and in
this run it was not even asked because the intake said "Recommend for me".

This is not only a missing instruction. The skills are not present. From the fresh project
workspace, `evidence/workspace-harness-state.json`:

```json
{
  "skillSyncMode": "selected",
  "enabledSkillSlugs": [
    "ddd-architecture",
    "nx-workspace-architect",
    "saas-workspace-initializer"
  ]
}
```

`.claude/skills/` and `.agents/skills/` in that workspace each contain exactly those three
directories. `ui-ux-designer` and `frontend-design` are absent for the whole Stage A session, so
no instruction could have invoked them.

## 4. The skill availability answer

A **fresh** project workspace ends with exactly three skills, by construction.

Correction to an earlier wording in this document: `keepSelected` does not prune an existing
allowlist. `libs/backend/harness-sync/src/lib/state/skill-sync-gate.ts:193` unions the new slugs
into the recorded allowlist, and under mode `all` it writes nothing at all. A new project workspace
still ends with three because its derived decision starts empty, so the union is just the three
profile slugs. The limit is therefore real for every new project, which is the case the user asked
about, but it is not a cap on workspaces that already admit more.

1. `registerStartNewProject`
   (`libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1061`) enables the
   profile's bundled plugins for the workspace, then calls `allowlistProfileSkills`.
2. `allowlistProfileSkills` (line 1009) calls `skillSyncGate.keepSelected(workspaceRoot, slugs)`
   with the output of `collectProfileSkillSlugs` (line 1000).
3. `collectProfileSkillSlugs` returns exactly three values, because `StackSkillSet`
   (`libs/shared/src/lib/types/stack-profile.types.ts:107`) has exactly three fields:
   `initializer`, `architect`, `domain`.
4. For `node-ts` those are `saas-workspace-initializer`, `nx-workspace-architect` and
   `ddd-architecture` (`libs/shared/src/lib/constants/stack-profiles.ts:59`).
5. `buildProcedureSteps` then only names a skill that `resolveAvailableSkillIds` confirms, which
   after the allowlist can only be one of those three.

So `saas-platform-patterns`, `nestjs-backend-patterns`, `webhook-architecture`,
`resilient-nestjs-patterns`, `angular-frontend-patterns`, `ui-ux-designer` and `frontend-design`
are all installed on the machine but excluded from a new project.

**What a new user gets by default:** the three skills above, plus whatever the user profile
already carries. The plugin `ptah-nx-saas` is auto-enabled for the workspace by the handler, so
its skills exist on disk; the allowlist is what hides them.

**Why the parent session sees a different list:** that session runs in the PtahCode workspace,
where `ptah-nx-saas` is not an enabled plugin and the session settings carry
`skillOverrides` with `"ptah-nx-saas:saas-platform-patterns": "off"` and similar entries for every
plugin skill. That is a separate mechanism from the new-project allowlist. Both end in the same
place: the SaaS and UI/UX skills are off.

## 5. What I did not reach, and one interruption to record

- **The roadmap step was never reached.** The agent paused after the domain model to ask four
  follow-up questions and waited for a "go". `.ptah/roadmap.md` and `.ptah/scope-decisions.md`
  were never written. Nothing was scaffolded and no package was installed, which was the intended
  stopping point.
- **Someone typed into the dev instance during the run.** At 9:18 PM a user turn appeared that I
  did not send: a request to publish a visual representation of the decisions and domains as HTML
  in the chat. The agent produced `.ptah/design/platform-map.html` (copied to
  `evidence/platform-map.html`). From 9:18 PM the run is no longer a clean baseline.
- **The dev instance was closed at about 9:24 PM.** The log shows a clean, graceful shutdown, not
  a crash. I did not stop it.

Neither event changes the three findings above. All of them were observed and captured before
9:18 PM.

## 6. Questions the flow asked, in order

Round 1 (Business):

1. Confirm the product. Options: Confirmed (Recommended) / Needs adjusting / Other.
2. Which candidate domains? Options: Community-centric (Recommended) / Minimal set /
   Feature-per-domain / Other.
3. What must ship in the first launch? Options: Core loop (Recommended) / Full feature set
   ("Highest risk for a 3-month timeline") / Feed + membership only / Other.
4. How does the platform make money? Options: platform fee on creator sales / SaaS subscription
   for creators / payments only, no platform revenue / Undecided / Other.

Round 2 (Stack):

5. Tenancy. Options: Multi-tenant shared DB (Recommended) / Single-tenant / Dedicated database
   per creator / Other.
6. Billing model. Options: Transaction fee only (Recommended) / Creator subscription + fee /
   Creator subscription only / Other.
7. Payments provider. Options: Stripe Connect (Recommended) / Other provider / Other.

My answers: Confirmed, Community-centric, Core loop, platform fee on creator sales,
Multi-tenant shared DB, Transaction fee only, Stripe Connect.

Not asked at any point: authentication, design direction, UX flows, accessibility, frontend
framework (suppressed by "Recommend for me"), and whether microservices are appropriate.

## 7. User evidence: the question format itself is wrong

The user watched this run in the dev instance and gave direct feedback. Recorded here as user
evidence, not as my inference.

> The flow asks about the domain, then tenancy, billing and payments as `AskUserQuestion`
> checkboxes. Most of these decisions cannot be made well that way: the user does not first learn
> what each choice means, and feels that a timer is running.

Their proposed shape:

> The agent writes a document that explains the topic, the user reads it, chooses and edits inside
> the document, then sends it back to the agent.

This is a fourth finding, independent of the three in section 3. Those three are about *what* the
flow decides. This one is about *how* it asks. The sections below are the evidence for it.

## 8. The question inventory, and who can really answer each question

Seven questions in two rounds: four in Round 1, three in Round 2. Each round is ONE multi-step
card, with a `0/4 answered` counter and Prev / Next / Submit controls. Every question is a
single-select radio list and every one carries an "Other — type a custom response" escape.

### Round 1 (business), four questions

| # | Question | Options, with the explanation each carried |
| - | -------- | ------------------------------------------ |
| 1 | Confirm the product (restates the intake). | **Confirmed (Recommended)** "The description above is accurate as written." / **Needs adjusting** "I'll correct or add detail in the Other box." / Other |
| 2 | "Which candidate domains (bounded contexts) should the platform be built around?" | **Community-centric (Recommended)** "Identity, Communities (membership and roles), Content (feed, posts, comments), Learning (courses), Events, Billing/Payouts, Notifications." / **Minimal set** "Identity, Communities, Content, Billing. Courses, events and leaderboard are folded into Content." / **Feature-per-domain** "Identity, Feed, Courses, Events, Directory, Leaderboard, Billing. One domain per user-facing feature." / Other |
| 3 | "What must ship in the first launch (MVP)?" | **Core loop (Recommended)** "Sign-up/login, creator community creation, discussion feed, paid membership, basic courses. Events, directory and leaderboard follow after launch." / **Full feature set** "All five features plus paid membership at launch. **Highest risk for a 3-month timeline.**" / **Feed + membership only** / Other |
| 4 | "How does the platform make money?" | **Yes: platform fee on creator sales** / **Yes: SaaS subscription for creators** / **Payments only, no platform revenue yet** / **Undecided** "leave billing out of the foundation and revisit." / Other |

### Round 2 (stack), three questions

| # | Question | Options, with the explanation each carried |
| - | -------- | ------------------------------------------ |
| 5 | "Each creator runs their own community... How should those communities be isolated?" | **Multi-tenant, shared DB (Recommended)** "One database; every community row carries a community/tenant id, enforced with row-level isolation (Prisma + ZenStack). **Cheapest and simplest for many small creators.**" / **Single-tenant, one platform** "Simpler, but weaker separation between creators." / **Dedicated database per creator** "Strongest isolation, but **expensive and slow to operate at scale**." / Other |
| 6 | "Which charging model fits?" | **Transaction fee only (Recommended)** "percentage of each member payment (marketplace-style). No platform subscription." / **Creator subscription + fee** (hybrid) / **Creator subscription only** / Other |
| 7 | "Which provider should back this?" | **Stripe Connect (Recommended)** "Stripe with Connect for creator onboarding, split payments and payouts. **Requires inbound webhooks for payment and account events on day one.**" / **Other provider** "Name the provider in the Other box (e.g., Paddle, Adyen, Mollie)." / Other |

### Does an option explain its consequences or the cost of changing it?

**Consequences: sometimes. Cost of change: never.**

Every option explains *what it is*. Five options out of twenty-one also carry a consequence, shown
in bold above: the schedule risk on question 3, the three cost and isolation notes on question 5,
and the webhook obligation on question 7. The other sixteen are descriptions only.

Not one option anywhere says how hard the decision is to reverse. That is the gap that matters
most. Question 5 is the clearest case: choosing single-tenant and later needing per-tenant
isolation is a data migration across every table, and the option text says only "Simpler, but
weaker separation". A founder reading that has no way to know they are choosing the expensive
mistake. No option cites a source, a price, or a date.

### Which questions a non-architect founder can really answer

| # | Topic | Verdict |
| - | ----- | ------- |
| 1 | Confirm the product | **Founder's.** It is their idea restated. Correct to ask. |
| 3 | MVP scope | **Founder's.** A priority call about what ships first. Correct to ask, and the schedule warning on the risky option is good practice. |
| 4 | Monetization | **Founder's.** A business-model decision. Correct to ask. |
| 6 | Billing model | **Founder's.** Also a business-model decision, once monetization is settled. Correct to ask. |
| 2 | Bounded contexts | **Not the founder's.** "Which candidate domains (bounded contexts) should the platform be built around?" asks a founder to choose between three domain decompositions. Nothing in the option text lets a non-architect judge them. The agent should propose one, explain why, and invite objection. |
| 5 | Tenancy | **Not the founder's.** Row-level isolation versus dedicated schema is an architecture, cost and compliance decision with a migration cost the question never states. The agent should recommend and justify. |
| 7 | Payments provider | **Mostly not the founder's.** The founder can supply constraints (where creators are, what they already use). Choosing between Stripe Connect, Paddle, Adyen and Mollie is a research decision, and section 3.2 of this document plus `research-report.md` show the real disqualifiers are not visible from the option labels. |

So four of seven questions are genuinely the founder's, and three ask a non-architect to make an
architecture decision from a one-line description. This matches the user's feedback exactly. Note
that the flow already *knows* its own answer in each case, because it marks one option
"Recommended". It has the recommendation and still makes the founder pick.

## 9. The countdown: the card says "No timeout" while a five-minute timer decides for you

The user said they feel a timer is running. They are right, and the interface tells them the
opposite.

**What the user sees.** The question card renders the literal text `No timeout`. I captured it in
the baseline transcript at the Round 1 card: `Input needed` / `No timeout`. It is not a glitch.
`libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:80` hard-codes
`timeoutAt: 0` on every `AskUserQuestion` request, and
`libs/frontend/chat-ui/src/lib/molecules/question-card.component.ts:94` renders `No timeout`
whenever that value is not positive. So an `AskUserQuestion` card **always** claims there is no
deadline. No countdown is ever shown.

**What actually happens.** `ask-user-question.service.ts:197` arms an idle timer for
`ASK_USER_QUESTION_IDLE_TIMEOUT_MS`, which line 29 sets to `5 * 60 * 1000`. When it fires
(lines 198 to 226) the host:

1. calls `recommendedAnswers(questions)`, which at lines 255 to 264 takes **the first option of
   every question**, since the SDK lists the recommended option first;
2. logs the warning `AskUserQuestion idle-timeout reached — auto-picking recommended options`;
3. clears the pending entry and broadcasts `ASK_USER_QUESTION_AUTO_RESOLVED`;
4. resolves the tool call with those answers, so the agent continues as though the user had chosen
   them.

**The timer covers the whole card, not one question.** `handleAskUserQuestion` builds a single
request from `input.questions` with one id and one timer. Round 1 was four questions. The founder
therefore had five minutes to read and decide all four, including "which bounded contexts should
the platform be built around?". That is the pressure the user reported.

**Net effect.** A founder who steps away for six minutes returns to a flow that silently adopted
the recommended domain decomposition, the recommended MVP scope, the recommended tenancy model and
the recommended payment provider, having been told on screen that there was no timeout. The only
trace is a `warn` line in the log and an `AUTO_RESOLVED` broadcast.

**How I verified this, and what I did not do.** I did not run a live expiry. Doing so would have
required relaunching the dev instance that the user asked me to shut down, and the behavior is
fully determined by the code path above. Instead I ran the existing focused suite:

```
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.spec.ts
```

24 of 24 tests passed, including `keys auto-timeout answers by q.question not q.header`
(line 336) and `settles a delivered request with an empty questions array once the idle timeout
elapses` (line 400). `codex-chat-user-questions.spec.ts:121-129` asserts the same auto-resolve and
the `ASK_USER_QUESTION_AUTO_RESOLVED` broadcast for the Codex host. The behavior is therefore
confirmed by passing tests, not only by reading the source.

**No contamination of the baseline.** I answered every card well inside five minutes, so nothing
in sections 1 to 6 was auto-answered. The longest gap on an open card was under one minute.

## 10. What this means for the proposed document-based format

The user's proposal — the agent writes a document explaining the topic, the user reads, chooses
and edits inside it, then sends it back — addresses all three problems above directly, and it is
worth recording why before any design work starts.

- It removes the deadline. A file has no idle timer, so the auto-pick in section 9 cannot fire.
- It gives room to explain consequences and reversibility, which a radio-button description
  cannot hold.
- It separates the four founder questions from the three architecture questions naturally: the
  agent can state its recommendation with reasoning and let the founder object in place, instead
  of presenting a decomposition choice as a quiz.

Open points this document does not settle, for the later design work: how the host knows the user
has finished editing and sent the document back, what happens if the user edits it into an invalid
state, and whether the fast path stays as short as the current three replies. These belong to
Phase 2, which is on hold.
