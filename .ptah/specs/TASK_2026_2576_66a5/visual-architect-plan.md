# The project-creation architect — identity, visuals and the decision order

Status: proposal. No product code is authorized by this document.

This plan amends [`implementation-plan.md`](implementation-plan.md). That document already covers
the guided flow, the build-or-adopt comparison and the UI/UX stage. This document adds four things
it does not have:

1. an identity for the orchestrator during project creation;
2. a visual output at each stage, updated in place;
3. a fixed decision order for every commodity capability, with the tool named last;
4. a return channel, so an edit made inside a visual reaches the agent.

Where a section repeats a contract from the earlier plan, it names the section instead of copying
it.

## 0. What version 1 contains

The user scoped version 1 to: the architect identity, the commodity-capability order with no hidden
vendor default, a UI/UX stage that uses the existing skills, and the `AskUserQuestion` timer kept
as it is.

**In version 1 — no host surface change is needed.**

| Item | Where it lands |
|---|---|
| The architect identity and the stage order | the seed prompt (`harness-constants.ts`) |
| The seven-step commodity order, including the vendor class | the seed prompt and the Stage A skill |
| The UI/UX stage, and the designer and surface skills reaching the workspace | `StackSkillSet` and `collectProfileSkillSlugs`, plus the step gating in `buildProcedureSteps` — a name is printed only when the skill is installed, and `platform: 'other'` resolves no profile and therefore no slugs |
| Visuals at each stage | the agent publishes them with `ptah_artifact_publish`, which it already has |
| The decision record | `.ptah/scope-decisions.md`, three fields added to the existing grammar (section 10.2) |
| The four Stage A vendor defaults | `ddd-architecture`, `stage-a-workflow.md` and `workspace-setup.md` (section 9.4) |
| The Stage B guard | the six handoff skills named in section 9.4 |
| The skill-mirror gate | `content-manifest.yml`, with the three drifted files baselined (section 9.5) |
| User edits returning to the agent | the page assembles one reply and the user copies it, as the prototype does today |

**Deferred, with a reason.** Two items from sections 5 and 6 change host surface and are **not** in
version 1:

- **In-place artifact update** (`replaces`, revision n+1). Additive and reversible, but it touches
  the store, the schema and the viewer. Version 1 publishes one artifact per stage and accepts the
  extra cards.
- **The `reply` message type.** This opens a new path from a sandboxed page into the chat composer.
  It is a security-surface change, so it is not something to add alongside a first release. The
  copy-based reply works today and the prototype proves it.

Both stay fully designed here so the later work is a build, not a redesign.

---

## 1. Why an identity, and not more instructions

The baseline proved that instruction text alone does not change behavior.

The Stage A contract was obeyed. The skill was invoked, both reference files were read, and both
question rounds were asked ([`baseline-findings.md` §2](baseline-findings.md)). The authentication
question still never fired, because `stage-a-workflow.md:7` tells the agent to skip what the intake
answers, and the agent read "build our own login system" as an answer. One instruction defeated
another.

Adding a tenth instruction to the same list repeats the same failure. An identity is different. It
states what the agent *is* during this flow, so each new instruction is read in a frame that
already decides the conflict. The six commitments below are written to resolve the exact conflicts
the baseline exposed.

---

## 2. The six commitments

| # | Commitment | The baseline failure it answers |
|---|---|---|
| C1 | **Teach before you ask.** No question reaches the user before the page that explains the question exists. | Round 2 asked a founder to pick a tenancy model from a one-line description. |
| C2 | **Show, do not tabulate.** Each stage produces a visual. Chat carries the one-sentence pointer and the question only. | Six bounded contexts, aggregates and a context map arrived as dense chat tables. |
| C3 | **Name the pattern before the tool.** State the obligations that hold for every option, then compare the options, then recommend. | "Stripe Connect (Recommended)" with no comparison, and "Prisma + ZenStack" written into a tenancy option. |
| C4 | **Challenge on the record.** A weak premise gets a visible entry with four cells: what you actually want, what the choice costs, the option you were never shown, and the cost of change. | "Build our own login" and "microservices from day one" were both absorbed into the analysis. |
| C5 | **Decide what is yours. Ask what is theirs.** Architecture gets a recommendation with reasons. Business gets a question. **Advise on the consequential and the commodity; stay neutral on the routine** (owner answer Q1). A Core capability gets neither a question nor advice — it is built, and the agent says so. | Three of seven questions asked a non-architect to make an architecture decision ([`baseline-findings.md` §8](baseline-findings.md)). |
| C6 | **Date every external fact. "Unknown" is a legal answer.** Each vendor claim carries a source and a check date, or the mark `unknown`. | No option anywhere cited a source, a price or a date. |

C3 and C6 are the new requirement. They are stated as commitments, not as a payments rule, because
the same failure appears for authentication, email, storage and search.

---

## 3. The decision order for a commodity capability

Every commodity capability follows the same seven steps, in this order. The agent may not skip a
step and may not reorder them. A capability is commodity when a maintained product already solves
it and it is not the reason the product exists: authentication, payments, transactional email, file
storage, search, background jobs, analytics.

| Step | What the agent produces | Who acts |
|---|---|---|
| **1. The pattern** | What is true whichever option wins. For payments: secrets server-side only, webhook signature verification, idempotency keys on every money-moving call, the platform's own ledger as the record of truth, and the provider behind one internal interface. | Agent states it. No question. |
| **2. The facts that decide it** | The short list of facts the agent does not have and cannot guess. For payments: the country of the business, the countries of the creators, who owes the sales tax, and whether money must reach a third party. | Agent asks. These are short factual questions, and they are the user's to answer. |
| **3. The vendor class** | Which *kind* of answer this will be, decided before any product is named. The class changes what the platform owes and what it must build, so comparing products across classes compares unlike things. | Agent proposes with reasons. User confirms when the class changes their obligations. |
| **4. The options** | Three or four real products **inside the chosen class**, compared on the rows that the step 2 facts move. Never one option plus "Other". | Agent produces. No question. |
| **5. The recommendation** | Conditional, not absolute: "Given that you confirmed X, option B, because of row R." If a step 2 fact is still unknown, the recommendation stays conditional and says what would change it. | Agent recommends. |
| **6. The decision** | The user accepts, changes, or keeps their own choice with a note. Keeping their own choice is always offered and never requires a defence. | User decides. |
| **7. Vendor-specific guidance** | Only now: the chosen vendor's own interfaces, test mode, webhook list and onboarding steps. | Agent writes it into the plan and the scaffold. |

**The rule that follows from the order:** a tool named inside a skill example is at step 7. It may
never arrive at step 5 or step 6 without steps 1 to 4 having happened first. A skill that writes
`Stripe` into generated code has pre-answered step 6 for the user.

### 3.1 The vendor class, and why it comes first

Step 3 is an addition from the knowledge-design session. The reason is that two products in
different classes do not differ in price. They differ in who owes the tax, who answers a chargeback,
and which events the platform must handle at all.

| Capability | The classes | What changes between them |
|---|---|---|
| **Payments** | Payment processor / Merchant of record | The processor leaves the platform as the seller: the platform registers for VAT and sales tax, files them, absorbs refunds and disputes, and handles the full webhook set. A merchant of record is the seller: it owes the tax and takes the dispute, and the platform sees a smaller, different event set. A platform that must also pay third parties narrows the field again, because not every product in either class supports it. |
| **Authentication** | Library inside your own application / Self-hosted service / Managed service | The library keeps the user records in the project's own database and the project owns upgrades and breach response. A self-hosted service adds an operational component to run, patch and back up. A managed service removes that work and moves the records out, which is the lock-in question the founder in the baseline was actually asking about. |
| **Transactional email** | Library plus your own SMTP / Managed sending API | Who owns deliverability, domain reputation and bounce handling. |
| **File storage** | Object store you operate / Managed object store / Managed store with a delivery network | Who owns durability, egress cost and access control. |

The classes for payments and authentication are fixed in this plan because both appear in the
baseline failures. For any other capability the agent states the classes it is using, in the same
shape, before it names a product.

**What this fixes in the baseline.** The Stage A contract's authentication question is
`stage-a-workflow.md:26`:

> **Auth shape** — Built-in JWT / External provider (Clerk, Auth0, WorkOS, Cognito, Supabase Auth,
> etc.) / SSO/SAML required from day one / Recommend for me

Two of those are classes, one is a requirement, and the self-hosted class is missing. Mixing a
requirement into a class list is why the question cannot be answered well. Under step 3 the
requirement moves to step 2, where it belongs: "do you need SSO or SAML at launch?" is a fact, and
it narrows the class.

The payments question is worse, because the Stage A contract has none. Round 2 at
`stage-a-workflow.md:19-29` asks Frontend, API, DB/ORM, Auth shape and Tenancy. The baseline agent
asked Tenancy, Billing and Payments instead, dropping the auth question and improvising a payments
question with "Stripe Connect (Recommended)" as its first option. A capability with no contract
gets whatever the model remembers.

### 3.2 The subdomain class decides whether to build at all

Input from the knowledge-inventory session, checked and confirmed here. The sourcing rule in the
user's own material is:

> Classify each subdomain, then decide sourcing. **Core:** build it. **Supporting:** build or
> outsource. **Generic:** adopt open source or buy.

This is the step that sits *above* section 3. Section 3 asks "which product"; this asks "should we
write this at all". Running section 3 without it is how a founder ends up comparing login
libraries for a capability nobody should have been building.

**The baseline proves the gap exactly.** The domain model classified every context, and
`evidence/raw/transcript-live-01.txt:38-43` reads:

> Identity · **Generic** · User (credentials, verified email, profile basics); Session (refresh
> tokens, revocation) · **Own login, JWT issuance.**

The agent wrote the class and the opposite sourcing decision in the same row, and nothing noticed.
The classification existed and had no consequence.

**Worse than the input assumed: the classification is not in any contract.** A search of
`plugins/ptah-core/skills/ddd-architecture/` for "generic", "supporting" or "subdomain" returns
**zero** hits. (An earlier draft said one, counting `# Core domain logic` at
`references/layer-layout.md:8`, which matches "core domain" and not any of the three terms. The
correction does not change the conclusion.) The skill has a
warrant score (`SKILL.md:18-39`), bounded contexts and the tactical patterns, and **no subdomain
classification at all**. The "Generic" label on Identity came from the model's own training, not
from the Stage A contract. So this plan must *add* the classification, not merely connect it.

### 3.3 Classify the capability, not only the context

The same input warns that a context-level label is too coarse, and the baseline confirms it.
`evidence/raw/transcript-live-01.txt:69-79` gives Billing the class **Core**, and its entity list is:

> Offer (price, interval, community, **Stripe price ref**); Subscription (state machine);
> CreatorAccount (**Stripe Connect account**, onboarding state); LedgerEntry (append-only: gross,
> platform fee, creator net, refunds)

Two different things share one label. The fee split, the append-only ledger and the subscription
state machine are genuinely core — they are the business. Card processing and payout rails are
generic, and both are carrying a vendor name inside a Core context's entity list.

**Correction after review.** An earlier draft said the vendor name arrived "before any payments
question was asked". That is wrong, and the order matters. Round 2 question 7 *was* asked and *was*
answered "Stripe Connect" (`baseline-findings.md` §7), and Round 2 runs before the domain model. The
defect is not a missing question. It is that the question offered **one named option plus "Other"**,
with no comparison, no class step and no sources — so the answer carried no information, and the
name then propagated into a Core context's entities unchallenged.

So the rule becomes two steps:

1. Classify each bounded context: Core, Supporting or Generic.
2. Inside each context, list its capabilities and classify each one. A Core context may contain a
   Generic capability, and that capability is sourced on its own merits. A Generic capability
   inside a Core context is the most common case and the easiest to miss.

| Context in the baseline | Context class | Capabilities inside it, classified |
|---|---|---|
| Identity | Generic | sign-in, sessions, password reset — all **Generic**. Nothing here is the business. |
| Billing | Core | fee split **Core**; ledger **Core**; subscription state **Core**; card processing **Generic**; payout rails **Generic**; tax calculation **Generic** |
| Community | Core | membership and roles **Core**; moderation **Core** (it defines the product's character) |
| Content | Core | the feed and its ranking **Core**; media storage and transcoding **Generic**; full-text search **Generic** |
| Learning | Core | courses and progress **Core** |
| Notifications | Supporting | delivery **Generic**; which events notify whom **Supporting** |

The user keeps the override. A founder may say "I want to build our own login anyway", and that is
recorded as `decidedBy: user` with their reason in `.ptah/scope-decisions.md` (section 10). What
changes is that the override is now visible as an override, instead of passing as the default.

### 3.4 The order change, assessed

If the class decides sourcing, the classification has to come before the sourcing questions. Today
it does not: Round 2 asks the stack and auth questions *before* the domain model runs
(`stage-a-workflow.md:19-29`, then step a2 at line 40). So the auth sourcing question is asked
before anything knows Identity is Generic.

**Assessment: yes, move the sourcing questions after the domain model. Do not move all of Round 2.**

| Round 2 item today | Move? | Reason |
|---|---|---|
| 1. Frontend | **Stay** | A delivery-technology choice. It depends on nothing the domain model produces, and the intake already collects the stack. |
| 2. API | **Stay** | Same. (An earlier draft said it selects which Stage B skills load. Corrected: `stage-a-workflow.md:21-25` maps only the *Frontend* answer to Stage B skills. The API answer still belongs in Round 2a, because it depends on nothing the domain model produces.) |
| 3. DB/ORM | **Move** | Persistence is Generic, and the domain model must be written without knowing the ORM. (`repository-pattern.md:224` is a static file example, not something the question order produced. It is fixed as a separate item in the section 9.4 table. Asking the ORM first is what makes the example read as instruction.) |
| 4. Auth shape | **Move** | The question this plan is fixing. It needs Identity's class and the §3.1 classes. |
| 5. Tenancy | **Move** | It needs the tenant-root aggregate, which the domain model names. In the baseline that was Community. |

The resulting order:

1. **Round 1, business** — and with the freed question budget, the core product questions instead
   of vendor questions (see 3.5).
2. **Domain model** — contexts, aggregates, and now a class per context and per capability.
3. **Sourcing pass** — the seven steps of section 3, once per Generic capability, and once per
   Supporting capability the user wants to outsource. Core capabilities are not asked about; they
   are built, and the agent says so.
4. **Library layout** — `nx-workspace-architect`, which now has both the contexts and the sourcing
   outcomes.
5. UI/UX direction, roadmap, foundation.

**What this costs, stated honestly.**

- The domain model is now produced before the persistence choice. This is correct DDD and it fixes
  an audited defect, but it means `ddd-architecture` must stop assuming an ORM. That is a change to
  a skill shared by all three stack profiles, so it is wider than the New Project path.
- The user waits longer for the first technical decision. The mitigation is that the domain model
  is itself a visual deliverable (section 4, stage 2), so the wait produces something to read.
- `nx-workspace-architect` is documented as taking "the Round 2 stack answers"
  (`stage-a-workflow.md:45`). With Round 2 split, its input is now Round 2a plus the sourcing
  outcomes. That line has to change with it, or the skill will ask for answers that do not exist
  yet.
- Round 2 currently has five questions in one card. Splitting it means two cards instead of one.
  The question *count* does not rise, and the three moved questions become part of the sourcing
  pass rather than a separate card.

  **The reply budget does not hold, and the review was right.** An earlier draft claimed the budget
  at [`implementation-plan.md` line 53](implementation-plan.md) was unaffected. Counting the actual
  submissions this flow now needs — discovery confirmation, Round 2a, the step 2 facts, the reply to
  each stage visual, the UI/UX reply, and build permission — it rises. That is the cost of not
  auto-selecting consent, and it is the right trade, but it has to be stated and the budget line has
  to move with it rather than be claimed intact. The replay run measures the real count.

### 3.5 Where the discovery effort should go instead

The knowledge inventory reports almost nothing on UI and UX, and nothing on creator payouts, feeds,
moderation, search or leaderboards. Two consequences:

1. **The design stage uses the existing skill.** `ui-ux-designer` ships in `plugins/ptah-core/skills/`
   and is already reachable once the skill slots are added (section 0). The plan does not write new
   design guidance; it routes the stage to the skill that exists.
2. **Round 1 asks about the product, not the vendors.** The questions a founder is uniquely able to
   answer are the Core ones: how the feed is ordered, who may moderate and with what powers, when a
   creator is paid and what happens to a refund after a payout, whether a leaderboard exists and
   what it ranks. These are the questions the baseline never asked, while it spent its budget asking
   a non-architect to choose a tenancy model.

**Stopping rule.** If a step 2 fact is unknown and the agent cannot continue without it, the agent
asks it as a quick question, and does not guess. If the user answers "I do not know yet", what
happens next depends on what the fact does, a distinction an earlier draft of this rule missed:

- **A fact that moves a comparison row** — cost, effort, lock-in — lets the decision proceed. The
  agent records the fact as open, recommends the option that is cheapest to change, and names the
  row that would move once the fact is known.
- **A fact that gates eligibility** — the country of the business, the countries the money must
  reach, who owes the sales tax — does **not**. Recommending here means recommending a vendor that
  may not legally serve this business at all, which is worse than no recommendation. The agent
  leaves the vendor decision `open` with `finalChoice: "undecided"`, shows the shortlist with the
  eligibility column marked `unknown`, and states the one fact that would resolve it.

---

## 4. The stage map: one visual per stage

Each stage publishes a visual. Chat keeps one sentence and, where the stage needs one, one question
card.

| Stage | The visual | What the reader learns | What chat still carries |
|---|---|---|---|
| **Intake** | None. The existing form. | — | — |
| **1. Discovery** | **The brief.** The product in plain language, the customer, the jobs the product does, the first release, and how it earns money. Each line marked `from your form`, `inferred` or `open`. | That the agent heard them correctly, and exactly what it assumed. | One card: confirm, or correct the `inferred` lines. |
| **2. Domain model** | **The map.** Bounded contexts as zones, context relations as lines, one real user story drawn as a route through the system, an entity table per context with the aggregate root marked, and terms explained where they are used. Each zone carries its class, and each capability inside it carries its own (section 3.3). | What the system is made of, how one real event travels through it, and which parts are the business rather than plumbing. | One sentence. No question. The map is the agent's output, not the user's decision. |
| **3. Sourcing and commodity decisions** | **The decisions page.** The class table first: what will be built, what will be adopted, and why — derived, not asked. Then section 3's seven steps for each Generic capability: the pattern, the facts, the vendor class, the comparison, the conditional recommendation, the user's control, and the cost of change. Challenged premises carry the four-cell "Pushing back" entry of C4. | Which parts are not worth writing, and for the rest, why each recommendation holds and what changing it costs. | One card for the step 2 facts only (country, jurisdiction, who owes tax). Everything else is decided inside the page. |
| **4. UI/UX direction** *(projects with screens only — owner answer Q2)* | **The direction sheet**, produced by the existing `ui-ux-designer` skill: one proposed visual direction and one main journey drawn end to end, including the failure path (a payment declines). Palette, type and spacing shown as applied, not listed. A headless project — an API, a worker, a CLI — skips this stage in version 1. | What the product will look like and how the main journey feels. | One card: accept, edit, or skip. Skipping is as easy as accepting, and the deferring option is first (section 7.2) so a timeout skips rather than accepts. |
| **5. Roadmap** | **The sequence.** What ships first, what is deferred, and the dependency between them, drawn against the stated launch date. Each deferred item names what unblocks it. | Whether the first release is achievable, and what was cut. | One sentence plus the build-approval question. |
| **6. Handover** | **The handover sheet.** The final decision record, the AI team proposal, and what to do next. | What was decided and by whom. | One sentence. |

The prototype in [`prototype/index.html`](prototype/index.html) is stage 2 and stage 3 built as one
page, so the shape is testable before any code is written.

### When publishing fails

Added after review. Every stage above assumed the artifact appears. It can fail, and
`artifact-tool-handlers.ts:22-44` already distinguishes the reasons: no session or workspace root,
an unsupported host, a page over the size cap, the workspace record quota, and a storage error.

The flow must not stall or skip a decision because a page did not render.

| Failure | What the agent does |
|---|---|
| Unsupported host (the surface is not available at all) | Write the same content to `.ptah/design/<stage>.md` in the workspace, say where it is, and continue. The decisions still happen; they happen in text. |
| Quota or storage error | Same fallback, plus name the cause so the user can clear it. |
| Over the size cap | Split the stage: the map and the decisions become two pages. Never silently truncate. |
| No workspace root | Fall back to the decisions as a chat message, with the same options and the same "keep my choice". |

In every case the approvals are unchanged. A failed publish never converts a user decision into an
agent decision, and never advances past a question the user has not answered. The replay run
(section 13) exercises one failed publish, not only the path where everything works.

### Why these are visuals and not chat tables

Stage 2 and stage 4 are structural, and a drawing shows a structure that a table only lists. The
user's recorded feedback is narrower than that and is quoted rather than extrapolated: they asked
that the agent write a document explaining the topic, which they read, edit inside, and send back. Stage 3 is comparative and needs controls the user
can operate: options, a note field, and a running count of what changed. Stages 1, 5 and 6 are
short, and could be chat text; they are visuals so that the whole project record lives in one place
and can be reopened after the chat closes.

---

## 5. Updating a visual in place

### What the host does today

`ElectronArtifactStore.publishOnce` creates a new identifier on every publish and writes
`revision: 1`:

- `libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:134` — `const id = randomUUID();`
- `libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:138` — `revision: 1,`
- `libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:143` — `savedPath: path.join(this.root, id, '1', 'index.html')`
- `libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:217` — `readRecord` rejects any record whose `revision !== 1`.

The tool result says so plainly: "Each publish creates a new artifact."

Six stages therefore leave six separate cards in the transcript, and the workspace quota check at
`electron-artifact-store.ts:129-132` counts all six against
`ARTIFACT_WORKSPACE_RECORD_LIMIT`. A user who wants the current state must scroll to find the newest
card.

### What is already prepared for revisions

The storage layout and the renderer already expect more than one revision:

- the on-disk path is `<root>/<id>/<revision>/index.html`, so revision 2 has a place to live;
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-artifacts.ts:143-144`
  keys records by `${id}@${revision}` and its own comment says "a republish under the same id is a
  new record";
- `libs/frontend/chat/src/lib/services/artifact.store.spec.ts` already exercises a record at
  revision 2.

So the change is narrow: publish accepts an optional reference to the artifact it replaces, the
store writes revision n+1 under the same identifier, and `readRecord` accepts the newest revision
instead of only revision 1.

### The proposed contract

`ptah_artifact_publish` gains one optional input, `replaces: <artifact id>`.

| Rule | Reason |
|---|---|
| The replaced artifact must belong to the same session and the same workspace root. | The scope check already exists at `publishOnce`; reuse it rather than adding a second rule. |
| A replacement writes revision n+1 under the same identifier. The earlier revision stays on disk. | The decision record must remain auditable. Nothing is overwritten. |
| The viewer shows the newest revision and offers the earlier ones. | The renderer already keys by `id@revision`. |
| A replacement does not consume a second quota slot. | Six stages must not exhaust the workspace limit. |
| `replaces` with an unknown or out-of-scope identifier is an error, not a silent new artifact. | A silent fallback would hide a broken stage sequence. |

The New Project flow holds one artifact identifier for the whole project, so stages 1 to 6 appear as
one card that changes, with a revision history behind it.

---

## 6. The return channel: how an edit reaches the agent

### The limit today, proven

The host accepts exactly two message types from an artifact page:

- `libs/shared/src/mcp-apps-contracts/artifact.schemas.ts:100-103` — the page-to-host schema is a
  discriminated union of `height` and `open-link`, and nothing else.
- `libs/frontend/chat-ui/src/lib/organisms/artifacts/artifact-viewer.component.ts:459-473` — three
  gates: the message must come from this frame's `contentWindow`, pass that schema, and echo the
  current bridge nonce.

The prototype states this limit on its own page and assembles a reply for the user to copy. That is
the correct behavior under the current contract, and it is also the reason the loop is not closed.

### The proposed third message type

A `reply` message, added to the same union and passed through the same three gates.

| Field | Rule |
|---|---|
| `type` | The literal `'reply'`. |
| `text` | Plain text. No markup. Length capped, in the same way `height` is clamped. A proposed cap is 8000 characters, which is far above the 592-character reply the prototype produced. |
| `nonce` | The current bridge nonce, as for the two existing types. |

**The message does not send a chat turn.** It places the text in the composer and focuses it. The
user presses send. This keeps three properties that matter:

1. a sandboxed page can never speak as the user;
2. the user sees the exact text before it goes;
3. the user can edit it, which is the behavior they asked for.

A second, stricter option exists and is recorded for the user's decision: the host shows a
confirmation card with the text, and sends only after an explicit press. It costs one more
interaction and gives no property the composer route lacks. The composer route is the
recommendation.

### What the agent does with the reply

The reply is one message covering every open decision in the current stage. The agent reads it,
updates its decision record, and republishes the same artifact at the next revision (section 5), so
the page the user is looking at becomes correct instead of being followed by a new one. Any decision
the user changed is marked as theirs in the record, with their note attached.

---

## 7. What stays a quick question

`AskUserQuestion` keeps its timer. The user has decided this and this plan does not revisit it.

### 7.1 The defect an earlier draft of this section contained

An earlier draft called several questions "harmless if the recommended option is auto-selected".
That was wrong, and the review caught it.

`ask-user-question.service.ts:255-264` auto-selects **the first option of every question** in the
card after five minutes, broadcasts `ASK_USER_QUESTION_AUTO_RESOLVED`, and resolves the tool call.
The agent then receives an ordinary answer. **Nothing in the reply tells the agent that no human
answered it.** So an auto-selected "accept all recommendations" is consent granted by a timer, and
an auto-selected "build the foundation now" is build permission granted by a timer. That
contradicts this plan's own commitment C5 and the whole point of the work.

The timer stays. What changes is what a timeout *means*.

### 7.2 Four rules that make the timer safe

**There are two silent paths, not one.** The idle timeout at
`ask-user-question.service.ts:197-226` is the known one. The second is non-delivery: lines 115-125
warn that the `ptah.main` webview was not found and call `autoPickRecommended`, which at lines
273-282 resolves the request with `recommendedAnswers` and broadcasts **nothing at all**. Both
paths end at the same function, `recommendedAnswers` at lines 254-264, which maps every question to
`q.options?.[0]?.label`. Lines 156-162 then return `{ behavior: 'allow', updatedInput: { ...input,
answers: response.answers } }` for a human click, an idle timeout and a lost webview alike. The
agent cannot tell them apart.

1. **The first option of every timed card is the deferring one.** `Not sure yet`, `Leave this open`
   or `Stop here and wait for me`, depending on the question. Because both silent paths pick the
   first option, a deferring first option turns a timeout and a lost webview into deferral instead
   of agreement. This is a change to the option order the agent writes, not to the service.
2. **This rule overrides the `(Recommended)`-first habit, deliberately.** The tool guidance says to
   put a recommended option first and label it `(Recommended)`, and the service's own comment at
   lines 251-252 relies on that: *"The SDK lists the recommended option first, so this is the same
   answer set the idle timeout picks."* For a consent or consequential card in this flow, that
   habit is the defect. The recommendation still appears — second, and still labelled — and the
   page states it in full. Only the option order changes.
3. **A consequential question is never satisfied by the default.** Jurisdiction and tax facts,
   vendor-class confirmation, accept-all, and build permission each require either a non-first
   option or a typed reply. If such a card comes back with the first option selected, the agent
   treats the item as unanswered.
4. **A deferring answer ends the turn; it never re-asks.** Because the agent cannot distinguish a
   timeout from a human who genuinely chose to defer, re-asking on the first option would spin in a
   tight loop whenever the webview is gone — the non-delivery path resolves immediately, with no
   five-minute pause to slow it down. So when a blocking or consent card returns its deferring
   first option, the agent states what is still open, in one sentence, and **ends its turn to wait
   for a normal user message**. Dependent work stays pending, never approved. A timed-out
   build-permission card does not scaffold.

These four rules need no host change, which keeps them inside version 1. They also rest entirely on
the agent following the prompt: see section 11, which states plainly what that does and does not
guarantee.

### 7.3 The split

**Stays a quick question.** Short, factual, and the user's to answer. Each is written with its
deferring option **first**, as rule 1 requires — which inverts how every one of these would
naturally be phrased:

| Question | First option (deferring) | Then |
|---|---|---|
| The product description | `Let me re-read it first` | `Yes, that is it` / correction |
| How the product earns money | `Not sure yet` | the named models |
| The country of the business, and the countries the money must reach | `I will check and tell you` | the named countries |
| Who owes the sales tax | `I do not know` | `We do` / `The platform does` |
| Accept recommendations, change some, or read the page first | `Let me read the page first` | `Change some` / `Accept all` |
| Build the foundation now | `Stop here and wait for me` | `Build it now` |

The last two are consent, so rules 3 and 4 both apply: a first-option answer on either one is not
an answer, and the agent ends its turn rather than proceeding or re-asking. The tax row and the
country row carry rule 3 as well, because section 3.5 makes a vendor recommendation depend on them.

**Moves into the visual.** Comparative, consequential, and wrong to auto-select:

- the bounded-context decomposition;
- the tenancy model;
- every commodity capability decision in section 3;
- the visual direction.

The visual has no timer. It also has no auto-select, which is the real reason these move. The reply
bar reports how many decisions are still at the recommendation, so a user who changes nothing sends
one message and continues.

---

## 8. The three content failures, and what fixes each

Presentation must not hide the content problems the baseline found.

### 8.1 Authentication was never asked

Evidence: Round 2 asked Tenancy, Billing and Payments only. The domain model then recorded "Own
login, JWT issuance" as settled. A grep of the whole transcript for `clerk|auth0|workos|supabase|
keycloak|better-auth|cognito` returned zero hits
([`baseline-findings.md` §3.2](baseline-findings.md)).

Fix: authentication is a commodity capability, so section 3 applies to it without exception. Step 1
states the pattern. Step 2 asks the deciding facts. Step 3 compares options that keep the user
records in the project's own database against options that do not — which is the distinction the
founder's own words asked for, and which the baseline never surfaced. The skip rule in
`stage-a-workflow.md:7` is overridden for commodity capabilities: a preference stated in the intake
is a *preference*, not an answer, and still enters the comparison at step 3 as the user's current
choice.

### 8.2 "Microservices" became evidence

Evidence: `evidence/raw/transcript-live-01.txt:28` — "Warrant score: 5 of 5 yeses (… and several teams
via microservices). So this is strategic DDD." A solo founder became "several teams" because the
founder had asked for microservices. Later the agent reduced six services to three but protected the
premise: "You still get microservices from day one."

Fix: C4. A stated preference may never be counted as evidence for the analysis that evaluates it.
The agent must mark any input used in a warrant as `stated by the user` or `observed`, and a
`stated` input scores zero. The topology decision then gets the four-cell challenge entry, and a
modular monolith is offered, which the baseline never did.

### 8.3 No build-or-adopt step at all

Fix: section 3 is that step, and it is mandatory for every commodity capability, including the ones
the user did not mention. A capability with no option named and no comparison is the silent failure
mode, and it is what produced "Stripe Connect (Recommended) / Other provider / Other".

---

## 9. Vendor neutrality inside the skills

Full result: [`skills-vendor-audit.md`](skills-vendor-audit.md) — 143 numbered findings across 34 skill/file
pairs, read only, nothing changed. The rows include examples and comparisons, not only defaults;
the defaults are §9.1 below.

The rule this section enforces:

> A tool named in a skill may be an example or a comparison entry. It may not become the user's
> choice. A skill that writes a vendor into generated code, a dependency list or a scaffold has
> made a step 6 decision at step 7, and must instead carry the capability through section 3 first.

### 9.1 The defaults that reach the user without a question

Ordered by how hard each is to reverse. The first is the worst defect the audit found.

| # | Where | What it does | Cost to reverse |
|---|---|---|---|
| 1 | `ddd-architecture/references/repository-pattern.md:224` | Types the **domain-layer** `Specification.toQuery()` as `Prisma.OrderWhereInput`. `ddd-architecture` is the `domain` slug of all three stack profiles and its `references/discovery.md:5-18` asks nine questions, **none about persistence**. | Rewrite every repository, specification and unit of work in every bounded context, then re-derive the domain contracts the rest of the code imports. |
| 2 | `stage-a-workflow.md:79-85` | Writes a Prisma library, `schema.prisma`, ZenStack policies and tenant middleware into the **foundation commit**. | A new ORM, a data migration of whatever shipped, and the row-level isolation rules rewritten as application code. |
| 3 | `multitenancy.md:15-17`, `authorization.md:10` | Make policy enforcement a ZenStack schema concern. | Changing the ORM also deletes the authorization model. Every tenant-isolation test is rewritten. |
| 4 | `third-party-integration.md:51` | `PAYMENT_PROVIDER` falls back to `'stripe'`. Stripe is the **only** adapter implemented (lines 79-120); Paddle and LemonSqueezy are `switch` cases pointing at files no skill writes. No audited skill asks which payment provider to use. | Write the missing adapter, re-map price identifiers, redo webhook verification, migrate live customer records at the provider. |
| 5 | `docker-multistage.md:254,286` | PostgreSQL 16 in the prescribed `docker-compose.yml`. No database-engine question exists anywhere. | New engine, new migrations, new provider configuration. |
| 6 | `dynamic-modules.md:91-97` | SendGrid as the only concrete production email client. | One adapter, plus domain verification and template migration outside the code. |
| 7 | `resilience-and-recovery.md:219-222` | "Use BullMQ", then installs it. Drags in a Redis dependency nobody asked about. | The queue is behind a processor class; the Redis decision persists. |
| 8 | `stage-a-workflow.md:29` | On "Recommend for me", fixes **Angular, NestJS, Prisma + ZenStack and built-in JWT** in one sentence. | Four decisions, one sentence, no comparison. |
| 9 | generated `.env` files (audit rows 15, 16) | `STRIPE_SECRET_KEY`. | Two lines to delete — but it tells the agent a payment provider was chosen before any payments question existed. |

### 9.2 The silent gaps

Capabilities a paid SaaS needs where the skills name no option **and** have no comparison step. A
silent gap is worse than a bad default, because nothing marks the decision as unmade.

| Capability | State |
|---|---|
| Search | **Total silence.** Zero matches for Algolia, Meilisearch, Typesense, Elasticsearch or OpenSearch in any audited skill. No question, no interface, no roadmap phase. |
| Analytics | **Total silence.** Zero matches for PostHog, Mixpanel, Amplitude, Plausible or Segment. |
| Background jobs | No question and no general capability. BullMQ appears only inside webhook retry. |
| File storage | Named once, in a three-word code comment. No adapter, no question, no roadmap phase. |
| Email | Named twice in comments, defaulted once to SendGrid, never asked. |
| Monitoring | One name in an externals table. Nothing else. |
| Authentication | **Not a gap.** Asked at `stage-a-workflow.md:26`. The defect is the shape of the question (section 3.1), not its absence. |
| Payments | **Partial gap.** The billing *model* is asked at `stage-a-workflow.md:33`. The *vendor* never is. |

### 9.3 Two findings that change the scope

- **Python new projects load no stack skills at all.** `python-workspace-initializer` and
  `python-workspace-architect` are named in `stack-profiles.ts:182-187` but **do not exist in the
  repository**. A Python project gets `ddd-architecture` plus the `ptah-core` skills, and
  `buildProcedureSteps` falls back to the generic contract. Version 1 does not fix this; it is
  recorded so it is not mistaken for a regression.
- **The two copies match for the eight skills audited in detail**, so every line number above is
  valid in both. The claim does **not** hold workspace-wide: the review found the plugin and local
  copies differing in `agent-lanes/SKILL.md`, `session-handoff/SKILL.md` and
  `ptah-surface-authoring/references/ptah-ui.md`. Reconciling those is separate work, named here so
  it is not lost.

### 9.4 The handoff loses the decision — and that is the whole mechanism

Input from the knowledge-design session, checked here. It is the sharpest statement of the problem
in this task folder:

> Stage A asks the user, but the Stage B skills do not read `.ptah/scope-decisions.md`, so the
> decision is lost and the vendor in the example becomes the default.

That is right, and it narrows the work considerably. The defaults in §9.1 are not really *defaults*
in the sense of someone choosing them. They are **the only vendor named in the room at the moment
the code gets written**, because the answer the user gave hours earlier never travelled.

Three facts confirm it:

- **Most** of the §9.1 offender table is Stage B, loaded after discovery — but not all of it, and
  the review was right to catch the overstatement. Four items are **Stage A**, on the path a new
  workspace actually loads: `ddd-architecture/references/repository-pattern.md:224`,
  `stage-a-workflow.md:79-85`, `stage-a-workflow.md:29`, and
  `nx-workspace-architect/references/workspace-setup.md:189,194`. Those four are in version 1 for
  that reason, as the table in this section states.
- **No code anywhere reads `scope-decisions`.** A grep across `libs apps tools scripts` for `.ts`,
  `.mjs` and `.js` returns zero hits. The file is a convention, nothing more.
- The baseline never wrote the file at all, although discovery completed
  (`evidence/final-state-capture.md`).

So the question is asked once, written nowhere, and read never.

**Version 1 closes the loop in two moves, both small.**

1. **Stage A writes the record.** Section 10.2 — the existing `json` grammar plus three fields —
   and the write becomes a named step of the sequence rather than a trusted habit.
2. **Every Stage B skill this flow hands off to gains the same short guard**, in the same words, at
   the top of its vendor-specific guidance:

   > Before any vendor-specific guidance, read `.ptah/scope-decisions.md`.
   > If this capability's decision is **open or absent**, do not pick a vendor — raise it with the
   > user and carry it through the seven steps.
   > If the user chose a **different vendor from the one in the examples below**, keep the pattern
   > and check that vendor's current documentation. The examples are illustrations, not a choice.

   The guard names no vendor, so it does not age.

   One caveat on where it lands: `react-best-practices` and `react-nx-patterns` exist only under
   `plugins/ptah-react/skills/` with no `.claude/skills/` mirror, as do four other plugin-only
   skills. For those two, the guard lands in the plugin copy alone, and section 9.5's mirror check
   must not report a missing mirror as drift.

**The handoff targets, named by the flow itself:**

| Skill | Where the flow names it |
|---|---|
| `saas-platform-patterns` | `stage-a-workflow.md:82` — "billing lives entirely in Stage B" |
| `webhook-architecture` | `stage-a-workflow.md:83` |
| `resilient-nestjs-patterns` | `stage-a-workflow.md:84` |
| `angular-frontend-patterns` / `react-best-practices` + `react-nx-patterns` | `stage-a-workflow.md:22-23` |
| `nestjs-backend-patterns` | It owns `third-party-integration.md`, where the `PAYMENT_PROVIDER` fallback lives |
| `nestjs-deployment` | §9.1 item 5 — it defaults the database to a Postgres 16 image and ships the Prisma CLI. Added after review, which found it missing from this table |

**Deferred, and stated so it is not mistaken for finished:** second examples for each interface, and
the clean-up of vendor defaults throughout the code samples. The guard makes the samples
*correctly read* as examples; it does not make them neutral. That is follow-up work.

### 9.5 Keeping the two skill copies in step

The audit states that `.claude/skills/<name>` is a byte-identical copy of
`plugins/<plugin>/skills/<name>`. **Verified, with one correction: it is a convention that has
already drifted.**

A `diff -rq` of every mirrored skill in this worktree, run today:

| Result | Skills |
|---|---|
| In step | 17, including every skill version 1 edits: `ddd-architecture`, `saas-workspace-initializer`, `nx-workspace-architect`, `ui-ux-designer`, `nestjs-backend-patterns`, `saas-platform-patterns`, `webhook-architecture`, `resilient-nestjs-patterns` |
| **Drifted** | `agent-lanes/SKILL.md`, `session-handoff/SKILL.md`, `ptah-surface-authoring/references/ptah-ui.md` |

**The repository's own mechanism exists and covers one skill.**
`scripts/validate-orchestration-skill.ts:219` `validateMirror()` lists both trees, reports a missing
file on either side, and byte-compares the rest. But `MIRROR_ROOT` at `:170-175` is hard-coded to
`.claude/skills/orchestration`, and `SKILL_ROOT` at `:149-155` to the plugin copy of the same skill.
It is exposed as `npm run validate-skill` (`package.json:48`).

**Corrected after review: where to wire it is not obvious, and two plausible answers are both
wrong.** An earlier draft of this section said `validate-skill` was not wired into CI, and proposed
adding the mirror check to `validate-deps`. Both statements were wrong.

| Candidate | Why it does not work |
|---|---|
| `.github/workflows/ci.yml` | It **already runs** `npm run validate-skill` at lines 103-104. But lines 11-17 set `paths-ignore: ['**/*.md', 'docs/**', '.vscode/**', '.claude/**', 'LICENSE.md', '.do/**']`. A skill-only pull request is all markdown under `plugins/**` and `.claude/**`, so `ci.yml` never triggers for it. That is exactly how the three files drifted while a gate appeared to exist. |
| `.husky/pre-push` `validate-deps` | Lines 44-61 run `nx affected -t validate-deps`, the Electron bundle gate at `apps/ptah-electron/project.json:624-628`. It does not run when `ptah-electron` is unaffected, so a skill-only push skips it silently. |
| **`.github/workflows/content-manifest.yml`** | **Correct.** It already triggers on `paths: ['plugins/**', ...]`, and its own header comment says why it is a separate workflow: *"ci.yml carries `paths-ignore: '**/*.md'`, and 200 of the 234 manifest-tracked files ARE markdown."* Its script is dependency-free, so the job needs no install. |

**Version 1:** generalize the mirror comparison over every skill present in both trees, add
`.claude/skills/**` to the `content-manifest.yml` trigger, and run the check as a step there.

Two properties the check must have, both learned from this section:

- A skill present in only one tree is **not** drift. Six skills are plugin-only, including the two
  React skills section 9.4 hands off to.
- The three already-drifted files are **baselined in an explicit, commented allowlist**, not
  silently reconciled. Deciding which copy is canonical is the owner's call, not this task's, and
  failing every push in the repository over work nobody on this task did is a cost this task has no
  standing to impose. The allowlist fails if a baselined file becomes identical again, so the
  baseline cannot rot unnoticed.

**One consequence for this task's own commits.** `content-manifest.yml` exists to fail a pull
request whose `plugins/**` content changed without regenerating `content-manifest.json`. Every skill
edit in version 1 is a `plugins/**` change, so `npm run manifest:generate` must run and
`content-manifest.json` must be committed with them. `npm run manifest:check` verifies it.

**Corrected after review.** An earlier draft deferred the Prisma items while section 3.4 required
`ddd-architecture` to stop assuming an ORM. Those two statements cannot both hold: `ddd-architecture`
is the `domain` slug of every stack profile and is one of the three skills a new workspace actually
receives. The boundary is drawn by **which skill a new workspace loads**, not by audit item number.

| In version 1 | Why |
|---|---|
| `ddd-architecture` — add the subdomain classification; remove the ORM assumption from the domain-layer contract at `repository-pattern.md:222-224` | It is on the New Project path and sections 3.2 to 3.4 depend on it |
| `saas-workspace-initializer` — the seven-step order, the Round 2 split, the "Recommend for me" sentence at `stage-a-workflow.md:29`, the `.env` keys at `workspace-setup.md:189,194` | On the path |
| `harness-constants.ts` and the skill slots | On the path |
| The record grammar, moved to v2 | On the path |

| Deferred, with the reason |
|---|
| `nestjs-backend-patterns` (`PAYMENT_PROVIDER` default, the Stripe adapter), `nestjs-deployment` (Postgres image, Prisma CLI), `resilient-nestjs-patterns` (BullMQ), `dynamic-modules.md` (SendGrid). **These are Stage B skills that a new workspace does not receive.** They are reached only after the foundation exists, which version 1 does not change. |

Decision 20 in `decisions.md` named "audit items 4, 8 and 9", which in the audit's own numbering are
Stripe, BullMQ and Passport. That was not what the sentence meant. The boundary above replaces it,
stated by file rather than by item number.

---

## 10. The decision record, and where the knowledge memory connects

### 10.1 Extend `.ptah/scope-decisions.md`; do not add a second file

The knowledge-design session proposed extending the existing record rather than adding one. That is
correct, and the file is real: `stage-a-workflow.md:38` says

> Record answers in `.ptah/scope-decisions.md` (one section per question, with the chosen value and
> a one-sentence rationale).

`dotnet-solution-initializer/SKILL.md:114` and `stage-a-workflow.md:94` both make the file a Stage A
exit condition, and `init-saas.md:31` describes it as "Step a discovery answers, one section per
question with chosen value and rationale".

**One finding that must be fixed first.** The file was not written in the baseline run. Discovery
completed, so by the contract the record was due — yet the workspace contains no
`.ptah/scope-decisions.md` (full file list in `evidence/final-state-capture.md`). A record that the
knowledge memory is meant to read is today produced only when the agent remembers to. Version 1
makes the write a checked step, not a trusted one.

### 10.2 The format — three fields added to the existing grammar

**Correction after review.** Two earlier drafts of this section were wrong, in opposite ways. The
first invented a `## <Capability>` section with its own field table. The second kept the file but
invented `# Scope decisions v2` with a `tech-decisions` fence and a fresh field list. Both are
rejected. [`implementation-plan.md` lines 189-250](implementation-plan.md) already specifies one
strict grammar for this file, and that grammar already carries most of what the sourcing pass
needs. A second grammar means the writer, the parser, the fixtures and the checker disagree.

**What the existing grammar already gives us.** Read the `Decision` type at
[`implementation-plan.md` lines 207-215](implementation-plan.md). The `commodity` variant already
requires `comparison: { custom: Option, openSource: Option, managed: Option }` — the build,
open-source and managed arms of section 3, each with `fit`, `upkeep`, `portability`, `sources` and
`prices`. It already requires `sources: Source[]` with `Source = { url, checked }`, a real
`YYYY-MM-DD` check date, and HTTPS URLs. It already separates `recommendation` from `finalChoice`,
requires `override: 'yes'` exactly when they differ, and records `unresolved` claims under a
literal `status: 'unverified'`. Rule 3 at line 248 already requires sources for every named
external candidate.

So the sourcing pass needs no new file, no new fence and no new parser. It needs **three fields**.

**The change: three fields on the `Technical` member.**

```ts
type Technical = {
  preference: string | null, tradeoff: string,
  alternative: string, revisitWhen: string,
  // Added by TASK_2026_2576. All three are required on `kind: 'commodity'`
  // and on `kind: 'challenge'`, which is where `Technical` is mixed in.
  subdomainClass: 'core' | 'supporting' | 'generic',
  sourcingRule: 'build' | 'build-or-outsource' | 'adopt',
  vendorClass: string | 'none'
}
```

| Field | Rule |
|---|---|
| `subdomainClass` | Classified per capability, never inherited from the bounded context it sits in. Section 3.3 is the whole reason this is a separate field from the context: a Generic capability inside a Core context is the common case, and the context is already recorded by `Model.contexts[].decisionIds`. |
| `sourcingRule` | Derived from `subdomainClass` by the rule in section 3.2: `core` → `build`, `supporting` → `build-or-outsource`, `generic` → `adopt`. The derivation is mechanical, so the checker can verify it with no judgement. |
| `vendorClass` | The section 3.1 class, as free text from the skill's own class list, for example `payment-processor` or `merchant-of-record`. Required when `sourcingRule` is not `build`. The literal `none` when the capability has no real classes. Free text, not a closed enum: a closed list of eleven capabilities cannot express `card-processing` and `creator-payouts` as separate rows, which the baseline proved it must. |

**Nothing else changes.** The fence stays three backticks followed by `json`, as
[line 189](implementation-plan.md) requires. The `<details>` and `<summary>Details</summary>`
lines stay literal requirements. `Source.checked` keeps its name. The four visible labels stay
`recommendation, finalChoice, projectReason, override`, in that order, so a person reading the
file still sees recommendation, final choice, reason and override first. Every validation rule at
lines 246-251 keeps its current meaning, including "Never require a user reason" at line 247.

**One new validation rule, added to rule 2.** A `finalChoice` that contradicts its `sourcingRule`
— a `build` answer on an `adopt` rule, or the reverse — requires `override: yes`. That mismatch is
exactly the Identity defect of section 3.2, where the baseline labelled Identity "Generic" and then
assigned "Own login, JWT issuance". Making it an override forces the visible `Project reason` line
to carry the user's own justification, where a reader sees it. Consistent with line 247, no user
reason is required; the override flag and the project reason are.

**Two mechanisms considered and rejected.**

*A named `tech-decisions` fence, copying
[`stack-summary.extractor.ts`](../../../libs/backend/agent-generation/src/lib/services/wizard/stack-summary.extractor.ts).*
The precedent is real — a prompt writes the block, a regular expression at line 11 finds it, a zod
`strictObject` at lines 4-10 validates it — but it does not transfer. That extractor enforces
`blocks.length !== 1` at line 30 because one phase file carries exactly one summary. This file
carries one block **per decision**, so copying that rule rejects every project with two or more
decisions, which is every real project. Finding a block by regular expression also cannot validate
what this grammar is mostly about: the order of the five second-level headings, the four visible
lines, and `### <id>` matching the object's `id`. The structural parse the v1 grammar already
specifies is doing necessary work.

*YAML front matter per section.* It parses more cleanly, but an agent writing a long document
free-hand reproduces the existing shape more reliably than nested YAML, and a malformed YAML block
loses a whole section where a malformed line loses one field.

**Two rules keep the record honest**, both already consistent with v1:

1. A capability that was never discussed gets a Decision with `finalChoice: "undecided"` and its
   `unresolved` array carrying the claim. Silence is recorded, so the section 9.2 gaps become
   visible instead of invisible.
2. The checker verifies `sourcingRule` against `subdomainClass`, and `override` against
   `recommendation` versus `finalChoice`. It does **not** verify `decidedBy` against the
   transcript: the CLI at [`implementation-plan.md` lines 253-275](implementation-plan.md)
   receives a workspace and a checklist, never a transcript, so such a check could not run. An
   earlier draft of this section claimed it could. That claim is withdrawn.

**Version 1 scope.** The three fields and the one override rule land in the Stage A skill's record
instructions, so the agent writes them. The checker CLI at
[`implementation-plan.md` lines 253-275](implementation-plan.md) is not part of version 1 and does
not become part of it here; when it is built, it inherits these three fields with no grammar
change.

### 10.3 Where the knowledge memory connects

Another session designs the SaaS knowledge store. This plan does not design it. It leaves one named
seam so that the store can be connected without reopening this work.

Every external fact used at section 3 step 3 and step 4 passes through one interface:

```
AdviceSource.classes(capability) -> VendorClass[]
AdviceSource.lookup(capability, vendorClass, facts) -> AdviceEntry[]

VendorClass = { id, label, obligations, closedBy?: AdviceEntry }
AdviceEntry  = { option, row, claim, sourceUrl, checkedAt,
                 confidence: 'verified' | 'unverified' | 'unknown' }
```

`classes()` is separate because section 3 step 3 runs before step 4. `closedBy` is how a class is
ruled out with evidence rather than by omission — the two merchant-of-record products reviewed for
the payments example are each closed by their own acceptable-use page, and the prototype shows that reason to the user.

- **Now, corrected after review:** there is no bundled evidence file. An earlier draft of this
  bullet said version 1 reads one shipped with the skill, which contradicted section 10.4 on the
  same page and the user's own instruction that the flow must check these facts again at decision
  time. In version 1 the implementation of `lookup()` is the agent itself, checking the vendor's
  own pages at the moment of the decision and writing each `sourceUrl` and `checkedAt` into the
  record. `research-payments.md` in this task folder is replay evidence for the prototype, not a
  data file any skill reads.
- **When the check cannot run** — no network, a page that refuses the request — the entry is
  returned with `confidence: 'unknown'` and the claim goes into the record's `unresolved` array
  with its literal `status: 'unverified'`. The page says "unknown", labelled, rather than a stale
  number stated as fact. For a fact that *gates eligibility*, such as the country list, section 3.5
  applies instead: the vendor decision stays open rather than resolving to a recommendation that
  may be ineligible.
- **Later:** a second implementation backed by the knowledge store. The call sites do not change.

### 10.4 No vendor verdict is ever frozen into a skill

A skill file is edited rarely and shipped widely. A vendor policy changes without warning. Putting
one inside the other produces a rule that is confidently wrong for everybody.

This plan's own research is the proof. On 2026-12-21 the **two merchant-of-record products that
were reviewed** were each ruled out for this product: Paddle's acceptable-use page bans products
that let other sellers sell, and Polar's bans marketplaces. Scoped on purpose to those two, after
review: a class is not closed by two of its members, and the page a conclusion rests on must be
named. Paddle's page is dated 2026-04-13; Polar's carries no date, which is itself recorded. If that sentence were written into
`stage-a-workflow.md` as "do not use Paddle for marketplaces", it would keep ruling Paddle out long
after Paddle changed the policy — and nobody would know, because the file carries no date.

So the rule is:

> A skill may carry the **question**, the **vendor classes**, and the **rows to compare**. It may
> never carry the **answer**: no price, no country list, no policy verdict, no "recommended"
> vendor.

| Belongs in a skill | Belongs in the advice source, re-checked at decision time |
|---|---|
| "Payments has two vendor classes: processor and merchant of record." | Which products are in each class today |
| "Compare on country support, payouts, fee split, tax, cost, effort, lock-in." | What each cell says, with its URL and check date |
| "A merchant of record owes the tax; a processor does not." | Whether a given vendor still permits this business model |
| "Ask the business country before recommending." | The 44-country and 35-country lists |

**At decision time the flow re-checks.** When the agent reaches section 3 step 4 for a capability,
every entry it uses must carry a `checkedAt` inside the capability's freshness window. The windows,
stated here so that V4 is no longer an open decision without numbers:

| Fact | Window | Why |
|---|---|---|
| Price, fee, or fee split | **0 days** — always re-checked at decision time | A published price is the fact most likely to have moved, and the one a user will act on |
| Acceptable-use or eligibility policy | **0 days** — always re-checked | This is what closed the two merchant-of-record products above, and it is a yes-or-no gate |
| Supported country or payout-region list | **30 days** | Published lists change on a release cadence, not daily |
| Which products sit in a vendor class | **90 days** | New entrants are news, not a silent change |
| An architecture pattern or obligation, such as who owes the tax | **No window** — it is a property of the class, which is why section 10.4 allows it in a skill at all |

An entry outside its window is re-verified against the official page before it is shown. If that
re-check cannot run, the preceding bullet of section 10.3 applies: the cell is rendered as
`unknown` with its age visible, never as current data.

The research file in this task folder (`research-payments.md`) is a dated snapshot for the
prototype, not a rule set. Nothing in it is copied into a skill.

Two further rules make the seam safe before the store exists:

1. An entry with `confidence: 'unknown'` renders as the word `unknown` with the URL that was
   checked. It is never silently omitted and never replaced by a guess.
2. An entry older than a stated freshness window renders with its age shown, and the agent says
   that it is direction rather than current data. The prototype already does this for the service
   topology sources.

---

## 11. What this can guarantee, and what it cannot

This distinction is the user's original doubt and it is restated here without softening.

**The host can guarantee:** that the identity and the numbered steps are present in the seed text,
in a fixed order; that the skills named in the text are the ones actually installed, because
`buildProcedureSteps` gates every skill name on the live set; that the design and surface skills are
enabled at all, which before this task they were not; and that the artifact tool is available.

**The host cannot guarantee:** that the assistant asks every question, or that it does not write
code early. The seed prompt hands control to chat. The baseline is the proof: a contract that *was*
obeyed still produced the wrong result, because two of its own instructions conflicted.

So the plan buys reliability in three places that do not depend on mid-chat obedience:

1. **Ordering and framing** — the identity resolves instruction conflicts in advance.
2. **A visible record** — every decision, with its source and date, lands in one artifact the user
   can audit after the fact. A missing authentication decision is visible as a gap in the page.
3. **A file-level check** — a checker that compares the generated project against the decision
   record. It catches a missing payout decision even when the assistant's own summary omits it.
   **Not in version 1**: the CLI at [`implementation-plan.md` lines 253-275](implementation-plan.md)
   is a later batch. Until it exists, point 3 is a design property of the record, not an active
   gate, and this section should not be read as claiming otherwise.

**Timeout safety in version 1 rests on prompt compliance, not on host provenance.** Section 7.2 is
worth re-reading as a limitation and not only as a fix. The four rules work *if* the agent writes
the deferring option first. `ask-user-question.service.ts:156-162` returns the same shape for a
human click, an idle timeout and a webview that was never reached, and
`ASK_USER_QUESTION_AUTO_RESOLVED` is broadcast only to `'ptah.main'`, so the agent has no way to
tell them apart. A real fix is a host change — an `autoResolved` flag on the response, or
`behavior: 'deny'` on a consent timeout — and it is deliberately outside version 1.

A real interlock — one that blocks a write until a decision exists — needs session state and
write control across every provider. That is separate scope and this plan does not promise it.

---

## 12. Open decisions for the user

| # | Decision | Recommendation |
|---|---|---|
| V1 | Return channel: composer insert, or a host confirmation card? | **Composer insert.** The user still presses send, and can edit first. The card costs one more interaction for no extra property. |
| V2 | One artifact for the whole project, or one per stage? | **One, replaced at each stage** — when the host gains `replaces`. Until then version 1 publishes one per stage. Six cards is harder to navigate and consumes six quota slots; that is this plan's judgement, not a recorded user complaint. |
| V3 | Do stages 1, 5 and 6 need a visual, or is chat text enough? | **Visual.** It keeps the whole record in one reopenable place. If cost matters more, these three are the cheapest to drop. |
| V4 | ~~Does the freshness window apply per capability or globally?~~ **Settled.** | Per capability, with the five concrete windows now in section 10.4. No longer an open decision. |
| V5 | ~~Scope of section 9: fix the two confirmed skill defaults now, or wait for the full audit result?~~ **Settled.** | The audit is complete (143 findings). Section 9.4's table draws the version 1 boundary by which skill a new workspace loads. No longer an open decision. |

---

## 13. Cost

Split after review, which found the earlier single table mixed version 1 with the two deferred host
batches and omitted three version 1 items.

**Version 1 — what this task ships.**

| Item | Size |
|---|---|
| The identity text, the step order and the step gating | `harness-constants.ts` and its spec, 2 files |
| The five skill slots reaching a new workspace | `stack-profile.types.ts`, `stack-profiles.ts`, `harness-rpc.handlers.ts` and its spec, 4 files |
| The four Stage A vendor-default corrections, and the subdomain classification | 3 skills, both copies of each |
| The Stage B guard, one shared paragraph | 6 skills, plugin copy only for the 2 React ones |
| Three fields in the decision record, in the Stage A skill's instructions | 1 skill, both copies |
| The skill-mirror gate and its baseline | `scripts/**`, `package.json`, `content-manifest.yml`, 3 files |
| `content-manifest.json`, regenerated because `plugins/**` changed | 1 generated file |
| One comparison run in Electron against the baseline | 1 fresh session |

**Deferred — host surface, not version 1.** Sized here so the later work is a build, not a redesign.

| Item | Size |
|---|---|
| Artifact revision contract (schema, store, viewer, quota) — section 5 | 1 batch, about 6 files, 2 libraries |
| `reply` message type and composer insert — section 6 | 1 batch, about 5 files, 2 libraries |
| `autoResolved` provenance on an `AskUserQuestion` response — section 11 | 1 batch, 2 files, 1 library |
| The record checker CLI (`implementation-plan.md` lines 253-275) — section 11 point 3 | 1 batch, 1 script plus fixtures |
| Second examples per interface, and the vendor-default clean-up in code samples — section 9.4 | 1 batch, skills only, sized by the audit's remaining findings |
| Reconciling the three drifted mirror files — section 9.5 | small, but the owner decides which copy is canonical |

No new paid service. No production login or payment integration.
