# Stage A discovery, design, roadmap, and foundation

## Step a) Discovery — mandatory, `AskUserQuestion` throughout

Discovery is not optional and answers are never assumed. Ask every choice question through the `AskUserQuestion` tool (2-4 options each) — not as prose. If the `AskUserQuestion` tool is unavailable in this harness, ask the same question in plain text, listing the same options, and wait for the answer before proceeding — the tool may degrade, the question may not. Never answer a discovery question on the user's behalf. Never proceed to Step a2 or scaffolding while a required question is unanswered.

If the seed prompt already contains an intake block (product, users, constraints), read it first and acknowledge what it already answers.

**What "already answered" means, and what it does not.** The intake answers *facts*: what the product is, who it is for, which platform. It does not answer *decisions*. A technology named in the intake, in the product description, or in the user's own words is a preference to weigh — never a decision already taken, and never a reason to skip the question that would have examined it. Reading "we need microservices" as settled topology, or a named vendor as a settled vendor, is the single most common way this stage goes wrong.

### Option order in a timed card

`AskUserQuestion` has a five-minute idle timer, and on both timeout and a lost webview the host resolves the card by selecting **the first option of every question**. Nothing in the reply tells you that no human answered.

1. **Decide whether the card is consequential before you order its options.** It is consequential when it settles something costly to reverse — the topology, any provider, the persistence engine, the tenant model, the authentication approach, the frontend or API framework, the workspace tool — or when it asks a jurisdiction or tax fact, confirms a vendor class, asks the user to accept all recommendations, or asks permission to scaffold. If you are unsure, it is consequential.
2. **A consequential card writes the deferring option first** — `Not sure yet`, `Leave this open`, `Stop here and wait for me` — so a card nobody answered defers instead of agreeing. This overrides the usual habit of putting the recommended option first: the recommendation goes second and stays labelled. Only the order changes.
3. **A low-cost card keeps the recommended option first.** A choice the user can reverse for the price of an edit — the test runner, a framework version, a name — loses nothing to the timer, and leading it with a deferral turns a useful default into a stall. Label the recommendation and give its one-sentence reason exactly as elsewhere, and still offer a waiting option further down the list. The timer is meant to stay useful on the questions that do not matter much; spend the stall only where a wrong default is expensive. Because the recommendation is first here, a reply carrying only that first option may be a deliberate click or may be the timer, and nothing in the reply tells them apart: record that answer with status `proposed`, never `accepted`, and ask no second question — a confirmation round is the cost this classification exists to avoid.
4. **A consequential question is never satisfied by its default.** Jurisdiction and tax facts, vendor-class confirmation, "accept all recommendations", and permission to scaffold each need a non-first option or a typed reply.
5. **Every consequential option list in this file is already written deferring-first.** Keep it that way when you copy one into a card, and when you write a consequential question this file does not list. A consequential list that reads naturally — the commitment first, "not sure" last — is the broken one. A low-cost list reads naturally on purpose.
6. **A deferring answer ends your turn.** Do not re-ask: you cannot tell a timeout from a user who meant to defer, and on a lost webview a re-ask loops instantly. State in one sentence what is still open, then stop and wait for a normal message. Dependent work stays pending, never approved.
7. **Four options is the hard cap, and the deferral is never what gives way.** A consequential card that needs a deferral plus more real choices than fit — the four tenancy isolation models, or three or four compared products — does not drop the deferral and does not silently drop a choice. It carries the deferral, the recommendation and the strongest alternative, and the page published beside it lists every option in full with the comparison rows. Say on the card that the page holds the rest and that the user can reply with the name of any option on it. A typed name is not capped at four; a card is.

### Round 1 — Business (ask first, always)

1. **What are you building?** Free text. If the intake block already answers this, restate it back to the user for confirmation instead of re-asking.
2. **Who is the customer?** — Not sure yet / B2B / B2C / Internal tool. (Four options, the card limit. `Not sure yet` covers "recommend for me" here: with no customer type there is nothing to recommend from.)
3. **Core jobs-to-be-done.** Ask for 2-3 candidate domains (e.g., "Orders, Users, Billing"). Free text; offer example domain sets as options if the user is unsure.
4. **MVP scope.** What ships first vs. later. Free text.
5. **Monetization?** — Undecided / Yes / No

Spend any freed question budget here, on what the product actually does, rather than on vendor questions. For a product whose core is its own rules — how a feed is ordered, who may moderate and with what powers, when money reaches a payee and what a refund does after a payout, what a ranking ranks — ask that, and ask it before anything about a database.

Do not start Round 2a until every Round 1 question is answered.

### Round 2a — Delivery technology only (ask after Round 1 is complete)

1. **Frontend** — Not sure yet / Recommend for me / Angular / React
   - Angular -> loads `angular-frontend-patterns` in Stage B
   - React -> loads `react-best-practices` + `react-nx-patterns` in Stage B
2. **API** — Not sure yet / Recommend for me / NestJS / Other

These two stay here because they depend on nothing the domain model produces, and because the Frontend answer selects Stage B skills.

**Persistence, authentication and tenancy are deliberately not asked here.** They were, and asking them before the domain model existed is what put an ORM type into a domain contract and what turned "Identity is a generic subdomain" into "build our own login". Each is now a capability of the sourcing pass in Step a2, decided after its subdomain class is known.

When the user picks "Recommend for me", recommend one option, name it, and give a one-sentence reason that refers to this project. Recommend nothing you were not asked for: a frontend answer is not a license to also settle the ORM, the auth shape or the tenancy model. Discovery answers override any recommendation.

### Conditional (ask only when relevant)

3. **Billing model** (only if monetization = Yes): undecided / freemium / trial-to-paid / usage-based, seat-based or hybrid. If `usage-based, seat-based or hybrid` is chosen, a follow-up card asks which one, and it also leads with `Not sure yet`. Name the answer, never its position: the options are reordered whenever a deferring option is added.
4. **Compliance** (only if user mentions enterprise/health/finance) — free text, not a card: ask which regimes apply, and treat `I do not know yet` as a valid answer that leaves the item open. GDPR, SOC2, HIPAA and PCI are examples to offer, not options to choose between.
5. **Inbound integrations** (only if user mentions external services): which webhooks land on day one
6. **Deployment target** (only if user has a fixed target) — free text, not a card: Docker/K8s, serverless and PaaS are examples to offer. If asked as a card, the deferring option comes first.

The billing *model* is how the product charges. It is not the payment vendor, which the sourcing pass decides.

Record answers in `.ptah/scope-decisions.md` as you settle them, one section per question, with the chosen value and a one-sentence rationale. See "Recording a decision" below for the required shape. Write each record when the decision is made, not in one pass at the end — a record written from memory at the end is the record that never gets written.

## Step a2) Domain + Workspace Design

Run after discovery, before Step b (Roadmap) and before any scaffolding. The order of the four parts below is load-bearing: the domain model classifies each capability, the class decides whether the capability is built or adopted, and only then does the library layout have the inputs it needs.

### a2.1 Domain model, with a class per capability

Invoke the `ddd-architecture` skill (ptah-core plugin) with the Round 1 answers — jobs-to-be-done, candidate domains, MVP scope. It names the bounded contexts and aggregates. Discovery answers are already available; `ddd-architecture` does not re-ask its own discovery questions when invoked this way (see its "When to Engage User" note).

It also classifies each context **and each capability inside it** as `core`, `supporting` or `generic`. Classify the capability, not only the context: a core context routinely contains generic capabilities. Billing may be core because the fee split and the ledger are this product's own rules, while card processing and payout rails inside it are generic and bought.

**Reclassification happens on the published page, not on a card.** The a2.1 page lists every
capability with its class and one plain sentence of why it has that class. The page, and the chat
sentence that announces it, both tell the user the same thing: *to move a capability to another
class, reply with its name and the class.* When they do, record the new class with status
`accepted` — it is the user's own choice — and re-run a2.3 for that capability alone, leaving
every other capability where it is.

Follow the change as far as it actually reaches, though. **If a2.4 has already published the
library layout, re-derive it and publish the revision**, because that page reads the sourcing
outcomes and a moved capability can change which libraries exist. **If Step b has already written
the roadmap, revise it too**: a capability moved from `generic` to `core` is no longer an
integration item to be adopted but a phase item to be built, and its `Depends on:` lines change
with it. Leaving a stale roadmap behind is worse than leaving none, because Stage B follows it. A decision the new class
overturns is recorded as **superseded**, with the replacement beside it — never deleted and never
quietly overwritten, because the record exists to show what changed and when. The reply can arrive
at any point, including after the flow has moved on; accept it when it comes rather than holding
the flow open to wait for it.

Nothing is added to any card for this. The `AskUserQuestion` cap of two to four options is
unchanged, and the real choices on a sourcing card keep their places: a card already carrying
three or four products has no room for a reclassification option, and dropping a real choice to
make room is the defect this avoids. A page has no option cap, which is why the move belongs
there.

### a2.2 Topology — how many deployment units

Decide this after the contexts exist and before the sourcing pass, and publish it as its own page.

**Recommend one deployment unit with strictly separated modules — a modular monolith — as the
starting point.** It gives one release, one transaction across module boundaries, one log to
search and one command to run locally, while each module still owns its data and is reached only
through its front door, so moving one out later is a contained change rather than a rewrite. Say plainly what it is not: any rule that spanned the extracted module and the rest loses its shared transaction, and that rule needs new failure and consistency handling. The modules keep the extraction cheap; they do not make it free.

Recommend separate deployment units only for a reason that can be stated and checked:

- more than one team ships this product, and shared releases block them;
- one module has a genuinely different load or resource shape, in which case split that one module
  and not all of them;
- a compliance boundary requires separate processing or storage for one kind of data.

**A request for microservices is a goal, not an answer.** Treat it the way the identity requires:
name what the user actually wants — usually that the product keeps working as it grows — show both
layouts over the same contexts, state what the split costs on cross-module changes, debugging,
transactions and local runs, and what it buys. Define "deployment unit" and "module" before using
them; the distinction is the whole argument, and most people asking for microservices are asking
for the module separation they can have for free. Then let the user decide, and record an override
with their reason.

Record it as decision `topology`, with `subdomainClass` and `sourcingRule` omitted — it is a
structural decision, not a sourcing one — and no sources, because it rests on no outside fact that
expires.

### a2.3 Sourcing pass — once per capability that is not core

The class decides the question, before any product name is considered:

| Class | Sourcing rule | What to do |
|---|---|---|
| `core` | `build` | Not a question. It is built, because it is what the product is. Say so and move on. |
| `supporting` | `build-or-outsource` | Ask, with build as a real option. |
| `generic` | `adopt` | Ask, with adopt as the recommendation and build needing a stated reason. |

For each capability the rule sends to a question, run these seven steps **in this order**:

1. **State the pattern.** What is true whichever option wins — the obligations, the data that must be held, the failure that must be handled. No product name yet.
2. **Collect the facts the answer depends on.** For money: the country of the business, the countries the money must reach, and who owes the sales tax. For identity: whether single sign-on is required, and by when. Ask these as questions; do not infer them.
3. **Decide the vendor class, before the product.** Payments is `payment-processor` or `merchant-of-record` — a different allocation of tax liability and of who the customer legally buys from, not a different price. Identity is a library in your own process, a self-hosted server, or a managed service. A class ruled out by the facts in step 2 removes every product in it at once, for a reason the user can check.
4. **Compare real options on named rows.** Three or four options inside the chosen class, compared on the rows that matter for this capability — for money: country support, payout support, fee split, who owes the tax, cost, integration effort, lock-in. Every cell that is an outside fact carries the page it came from and the date it was read. A cell you could not verify says `unknown`; it never carries a remembered number.
5. **Recommend, conditionally.** The recommendation names the facts it depends on: "given that the business is in X and payees are in Y". Say plainly what would change it.
6. **The user decides.** Their answer is recorded, including a choice against the recommendation and against the sourcing rule.
7. **Only now, the chosen product's own guidance.** Read its current documentation at this point rather than recalling it. Products were named in step 4, as a compared shortlist with sources; what waits until step 7 is a product's own setup detail — its SDK, its configuration, its webhook shape. Nothing vendor-specific is written before the user has decided.

**When a step 2 fact is unknown**, what happens next depends on what the fact does:

- A fact that moves a comparison row — cost, effort, lock-in — lets the decision proceed. Record it as open, recommend the option that is cheapest to change, and name the row that would move.
- A fact that gates eligibility — business country, payee regions, tax liability — does not. Leave the decision open with `finalChoice: "undecided"`, show the shortlist with the eligibility row marked `unknown`, and state the one fact that would resolve it. Recommending here means recommending a vendor that may not lawfully serve this business.
  - **When the unknown fact is what decides the class itself**, there is no single shortlist to show: tax liability is exactly what separates a payment processor from a merchant of record, so with it unknown step 3 has not resolved and step 4 has no chosen class to compare inside. Show one short list per candidate class instead, say that the class is open too, and name the fact that closes both. Do not pick a class to make the comparison fit.

**Never state an outside fact you did not check.** Prices, supported-country lists and acceptable-use policies change without notice, and a remembered one is confidently wrong. Re-check price and policy at decision time, every time. Treat country and payout-region lists as good for about thirty days, and which products sit in a vendor class for about ninety. An obligation that belongs to the class — a merchant of record owes the tax, a processor does not — does not expire.

**Tenancy runs in this pass too, with step 3 replaced.** Nobody sells a tenant model, so step 3
asks for the isolation model instead of a vendor class: single-tenant, one shared schema with a
tenant column and a named row-isolation enforcement point, a schema per tenant, or a database per
tenant. Recommend the shared schema with row isolation as the starting point and say what would
change it — a compliance boundary that requires separate storage, one tenant large enough to need
its own resources, or a promise of per-tenant restore. The facts step 2 collects here are the
regulated data the product holds and any isolation already promised to a customer. **Steps 4 and 7
change with it**, because no product is ever chosen here: step 4 compares the four isolation models
against each other rather than options inside a class, on blast radius if one tenant's data leaks,
migration and backup cost, query and testing complexity, and per-tenant infrastructure cost at the
scale this product expects — rows the project can reason about, not vendor pages to cite. Step 7
has no product documentation to read, so what stands in its place is naming the enforcement point
in the code that the chosen model depends on — the row filter, the schema switch, the connection
per tenant — and the test that proves it holds. Steps 1, 5 and 6 are unchanged. Record it as
decision `tenancy` with `sourcingRule` and `vendorClass` omitted.

**Do this before Step c.** The foundation table there branches on the tenant model, so a tenancy
decision nobody asked for leaves that table without its input.

### a2.4 Library layout

Invoke the [`nx-workspace-architect`](../../nx-workspace-architect/SKILL.md) skill with the bounded contexts from a2.1, the topology from a2.2, the Round 2a answers, **and the sourcing outcomes from a2.3**. The sourcing outcomes are part of its input, not an afterthought: whether persistence is an ORM or a managed service, and whether identity is a library or a provider, changes which libraries exist.

All four outputs seed Step b's roadmap: the bounded contexts become Phase 3 (Domain Modules) items; the topology decides whether the Foundation phase builds one deployment unit or several; the lib layout becomes the Foundation phase's library list; each adopted capability becomes an integration item in its own phase.

### Recording a decision

Every decision from Round 1, Round 2a and the sourcing pass goes in `.ptah/scope-decisions.md`. Five lines are visible to a reader — recommendation, final choice, project reason, override, and the `status` defined below — and the detail block carries the rest as one JSON object.

**Every decision carries an `id`, and four of them are fixed.** Later stages and other features
read this record, and they cannot guess a name the domain model invented. The `id` is the key they
look up; the project's own name for the capability goes in `title`, which is what a reader sees.

| Decision | `id` | Recorded by |
|---|---|---|
| Deployment topology | `topology` | a2.2 |
| Tenant isolation model | `tenancy` | a2.3, the tenancy pass |
| The identity capability | `authentication` | a2.3, under whatever name a2.1 gave it |
| The billing or payments capability | `billing` | a2.3, under whatever name a2.1 gave it |

The last two are the point of this list. a2.1 names capabilities for the project, so identity may
arrive as "Login", "Accounts" or "Member access" and billing as "Subscriptions", "Checkout" or
"Payouts" — each is recorded under the fixed `id` above, with the project's own name in `title`.
Every other capability keeps the id a2.1 generated for it. Do not rename these four and do not
invent a fifth fixed id: a reader that cannot find `authentication` has to be able to conclude the
decision was never recorded, rather than wonder whether it was filed under another name.

**One reserved id never covers two decisions.** A product can hold two capabilities that both look
like one of these — subscriptions and seller payouts in a marketplace are both billing; end-user
login and workforce SSO are both identity. The capability the product's own customer transacts
through takes the reserved id, the other keeps its generated id, and the page says which took it
and why. Splitting one id across two decisions would give a later reader a duplicate key, which is
worse than a generated name it has to look up.

A sourcing decision carries three fields beyond the usual ones:

| Field | Value |
|---|---|
| `subdomainClass` | `core`, `supporting` or `generic`. Classified for this capability, never inherited from the context around it. |
| `sourcingRule` | `build`, `build-or-outsource` or `adopt`, derived from the class by the table in a2.3. |
| `vendorClass` | The step 3 class, for example `payment-processor` or `merchant-of-record`. The literal `none` when the capability has no real classes. Required whenever `sourcingRule` is not `build`. |

A final choice that contradicts its `sourcingRule` — building something the rule says to adopt, or the reverse — is legal, and requires `Override: yes` with the user's own reason on the visible `Project reason` line. That mismatch is worth seeing: labelling identity generic and then building a login is exactly the failure this record exists to make visible.

A capability nobody discussed is recorded too, with `undecided` as the final choice. Silence that is written down is a gap someone can find.

**Every decision also carries a `status`** of `accepted`, `proposed` or `open`, on its own visible
line. `accepted` is the user's own choice. `open` is a choice nobody has made yet — including any
card that came back carrying only its deferring first option, which is unanswered. What an `open`
decision may not carry is a **final choice** that names a product: `Final choice` stays
`undecided` until the user decides. Its `Recommendation` line may name one, labelled as a
recommendation and conditional on the facts it rests on, which is exactly what the unknown-fact
rule in a2.3 asks for when the missing fact only moves a comparison row. The exception is an
unknown that gates eligibility: there nothing is named, not even as a recommendation, because the
shortlist itself may not lawfully serve this business.

`proposed` covers every decision that carries no confirmed choice by the user: one this skill had
to settle to keep going because the step depended on it, and one a card handed back that the user
cannot be shown to have made. Whether the question was asked is not the test; whether the answer
is confirmed is. Mark it `proposed`, name it in the chat sentence of the stage that settled it,
and never write it as `accepted`. Before a2.4 and before the design stage, both of which read
these decisions, bring every `proposed` decision that is costly to reverse back to the user in one
short list and say plainly that they never confirmed it. Costly to reverse means the topology, any
provider, the persistence engine, the tenant model, the authentication approach, the frontend or
API framework, and the workspace tool; if you are unsure whether something is costly, it is costly.
Without this field a later reader cannot tell a confirmed decision from an unresolved one, and will
treat the unresolved one as settled.

**An `open` decision is not brought back in that list** — nobody needs telling they never
confirmed a choice nobody made — but a2.4 and the design stage still have to know what to do with
one, so say it here: they proceed without it. They name it as pending on the page they publish,
and they leave every library, module or screen that depends on it unbuilt rather than guessing a
model or a provider the record does not hold. Neither stage settles it on the user's behalf, and
neither stalls the whole run for it. This is the same rule the orchestration strategies apply to a
capability left open at Phase 0b.

## Step b) Roadmap

Write `.ptah/roadmap.md` following `roadmap-format.md`. Rules:

- **Markdown checklist**, grouped by phase, top-down dependency order.
- **Phase 1 is always "Foundation"** and contains only what Stage A will scaffold in step (c). Mark every Foundation item as `[x]` once scaffolded.
- Every other phase contains `[ ]` items. Each item has:
  - One-paragraph **charter** (what it builds, why it matters, success signal).
  - **Depends on:** line listing prior roadmap items by slug.
- Group remaining work into phases such as: Tenancy & Auth, Domain Modules, Billing & Monetization, Integrations & Webhooks, Resilience & Events, Deployment & Hardening, QA & Launch. Drop phases that discovery proved out of scope (e.g., no billing in MVP).
- Read `roadmap-format.md` before writing. Match the schema exactly so Stage B sessions can parse it.

## Step c) Foundation Scaffold

Scaffold ONLY what is load-bearing for Stage B. Decide scope from discovery answers. Do not bundle features.

### Always include

- Nx workspace with the frontend and API frameworks chosen in Round 2a discovery (NestJS is the default API framework).
- Base apps: one frontend (`apps/web`), one API (`apps/api`).
- ESLint with module-boundary rules; Prettier; Jest/Vitest test config.
- `libs/shared/domain` (base classes), `libs/api-interfaces` (DTOs/contracts), following the lib layout from Step a2.
- Minimal CI (lint + typecheck + test on PR). No deploy pipeline yet.
- README pointing future contributors at `.ptah/roadmap.md` and `.ptah/scope-decisions.md`.

### Include only when discovery makes them load-bearing

Each row below says what *kind* of thing the foundation needs. The product that fills it comes from the sourcing pass in a2.3 and from `.ptah/scope-decisions.md` — not from this table, which names no vendor on purpose.

| Trigger from discovery                                                  | Add to foundation                                                                               |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Multi-tenant from day one (any tenant model other than single-tenant)   | The persistence baseline chosen for this project, a tenant context middleware stub, and `libs/shared/infrastructure/tenant`. Row-level isolation needs an enforcement point; name it, whether it is a policy layer, database row-level security, or application-side filtering. |
| External auth provider OR SSO required day one                          | `libs/shared/infrastructure/auth` with a provider interface stub and no concrete provider        |
| Persistent storage required for first domain (true for almost all SaaS) | The persistence library chosen for this project, with an initial schema holding `User` and `Tenant` (if multi-tenant) only |
| Billing in MVP                                                          | Nothing in foundation — billing lives entirely in Stage B (`saas-platform-patterns`)            |
| Webhooks in MVP                                                         | Nothing in foundation — webhook layer lives in Stage B (`webhook-architecture`)                 |
| Real-time/SSE in MVP                                                    | Nothing in foundation — events live in Stage B (`resilient-nestjs-patterns`)                    |
| Compliance flagged (SOC2/HIPAA/PCI)                                     | Add an audit-log primitive to the schema; defer the rest to a Compliance phase                  |

If a trigger does not fire, do NOT scaffold the corresponding library. Stage B will create it with the right context.

### Verification before handoff

- `npm install` succeeds.
- `nx run-many -t lint,typecheck,test` passes (with empty/placeholder tests where needed).
- `nx graph` renders without errors.
- `.ptah/roadmap.md` and `.ptah/scope-decisions.md` exist and are committed-ready.
- `.ptah/scope-decisions.md` has a record for every capability the sourcing pass reached, including the ones left `undecided`.
