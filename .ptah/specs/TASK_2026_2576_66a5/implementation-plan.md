# Guided New Project setup — implementation plan for approval

## Summary

A founder would still fill in five fields. In the recorded run, wanting control of customer data became a commitment to build login. Under this proposal, Ptah would show how to keep those records while using a maintained login system, explain what each option costs to maintain and let the founder choose. It would also ask whether separate deployments are worth the work for a three-month launch.

The fast path takes at most three replies after the form. Confirm the business, settle the technical recommendations together and accept, change or skip one design proposal. A founder can keep custom login and microservices without defending either. The saved plan shows what was recommended, what won and what that means for the starter and later work. Building the starter still needs separate approval.

**Can instructions alone guarantee this?** No. Ptah can prepare the right skills and put instructions in order. It cannot stop the assistant from skipping a question or writing early once chat starts. A new check reads the actual project files against a list made during discovery. It catches a missing payout decision even if the assistant left it out of its own summary. A reviewer still checks the conversation, the advice and the visible result.

**Cost.** Eight work batches including verification, about 20 files across three code libraries, three skill bundles and the release and checking tools. Budget at least seven fresh Electron sessions plus separate failure checks, with time to build and inspect approved starters. No new form, paid service or production login or payment integration. The biggest continuing costs are keeping vendor evidence current and repeating the recorded checks when guidance changes.

## Risks and open decisions

These are recommendations for approval. No product changes are authorized yet.

| Owner choice | Recommendation and consequence |
|---|---|
| Q1. How often should Ptah advise? | **B**, recommend on consequential decisions such as deployment and tenancy. Keep routine choices neutral unless asked. A adds advice everywhere. C limits extra advice to requests and conflicts. All options retain the required comparisons and challenges. |
| Q2. Who sees design and when? | **A + 1**, show one proposal by default for projects with screens. Make skipping as easy as accepting. B adds a walkthrough for consumers of projects without screens. Trigger 2 asks for opt-in with the technical choices before preparing anything. |
| Q3. May Ptah add the designer automatically? | **A**, add it in fresh eligible workspaces unless disabled. The form may leave the interface undecided, so the skill can be ready but unused. B requires permission in the technical reply and extra work to make a newly enabled skill available during an open chat. |
| Q4. How far should .NET go? | **A**, keep today's .NET experience working and test it alongside Node. B adds the full advice, saved choices and design work now, two more shared guidance files and additional Blazor runs. Missing Microsoft tools can delay proof of a styled starter. |
| What happens to existing selections? | Keep today's behavior. Starting again adds the chosen stack's required helpers alongside existing skills, even after switching stacks. A workspace with the original three Node skills keeps those three on a Node restart. No automatic designer addition there. Explicit disables win. |
| Can a starter skip the usual clickable prototype? | Approve an exception only for this short design proposal and starter styling. Full feature design keeps its prototype and review. Without this exception the designer's current instructions conflict with the short setup. |
| How should decisions look after chat closes? | Keep readable questions, answers and choices in the same project document. Put exact lists, comparisons and links in expandable sections. This adds formatting rules and visible detail in raw text, but allows automatic checks without maintaining a second copy. |
| Is detection enough? | Approve a check that reviewers run before building and again at handoff. It reports omissions. It cannot prevent an assistant from acting early. If prevention is essential, budget separate work to control writes and approvals across every supported chat provider before promising it. |

## The proposed flow, step by step

The form collects facts. The app controls preparation and the order of the nine written instructions. The assistant carries them out using the selected skills. The table describes the guided Node path. The .NET compatibility path below keeps its own technical questions.

| When | What the founder sees | Who handles it and why |
|---|---|---|
| Intake | Enter the same idea, audience, platform, stack and constraints. Attachments still work. | The form already collects these once. |
| Preparation | See any missing tools or permissions before work begins. | The app checks workspace settings, prepares eligible skills and flags phrases such as “build our own login”. Only the app knows what is enabled at launch. |
| 1. Start | Get the appropriate setup guide or an explanation of what is unavailable. For an unknown platform, clarify language, runtime and package manager. | The assistant checks the tools it can actually use in this chat. |
| 2. Business | Confirm the product, customer, core jobs, first release and how it earns money, in that order. Reuse supplied facts. **Reply 1** settles the gaps together. | The assistant needs agreed scope before it can compare technical options. |
| 3. Technical choices | Compare building, using open source and buying a managed service for each common need. See one challenge per risky preference, including an explicit login choice. **Reply 2** accepts the recommendations together or changes individual ones. Include any design opt-in and permission here. | The assistant can use the latest answers. It explains costs and recommends a fit before asking for the decision. |
| 4. Map the product | See how membership, payments and other responsibilities fit together. | The assistant sketches boundaries from actual jobs. A request for microservices says nothing about team count. |
| 5. Design | Where applicable, see one proposed look and one main journey, including what happens when payment fails. **Reply 3** can accept, edit both or skip. | The designer or the assistant can now base the journey on real tasks. A disabled designer never blocks progress. |
| 6. Record choices | Get a readable account of decisions and their effect on the project. No extra confirmation of settled choices. | The assistant updates the layout and records overrides so later work respects them. |
| 7. Review the plan | See the roadmap, what the starter will contain and what comes later. Pause for separate permission to build. | The assistant waits. A reviewer can check the saved decisions before any installation or starter code. |
| 8. Build the foundation | After approval, see the smallest working starter with the agreed appearance where applicable. | The assistant checks the starter and saved files. The paid community screens remain future work. |
| 9. Hand over | Review a proposed AI team and instructions for starting the next phase. | The assistant stops. The founder controls whether to apply the team and start feature work. |

One design pass saves a separate interview. Reuse volunteered brand cues. With no references, offer a clearly provisional direction based on audience and task, never an invented preference. A later request for embedded login might invalidate a hosted redirect. Revisit only the affected comparison, update its consequences and preserve all other decisions. Use a compatible option already authorized if possible. If a new choice needs consent, pause and record the extra reply as an exception to measure, never hide it in the fast-path result.

## Requirements I am challenging

* **Enforcement.** `harness-constants.ts:178–269,288–309` and `harness-rpc.handlers.ts:1061–1171` prepare text and return control to chat. Numbering cannot enforce later actions. AC7 needs an independently recorded inventory plus a real-file check. A transcript is necessary for timing and quality. The [baseline §§3–6](baseline-findings.md) supports the competing-instructions explanation but does not prove intent or establish downstream failures.
* **Paddle evidence conflict.** The request calls a marketplace exclusion verified. [Research evidence row 62](research-report.md#2-payments) records only a search snippet. The alleged exclusion is **unverified** under revised Constraint 4 despite the report summary. Never require or disqualify Paddle on that basis. The two verified exclusions below apply to AC4.
* **Consent timing.** Q3B cannot be implemented by changing the launch prompt alone. The existing launch happens before the stack reply. If B wins, require a separate design for trusted mid-chat consent, workspace reconciliation and provider refresh before coding that variant. Inline fallback cannot count as proof that an enabled designer ran.
* **Reply budget.** Count submitted answers, including separate question cards, even if grouped visually. Require one submission per round on the AC8 path. A newly introduced risk in a final reply can need a fresh informed choice. Record that branch separately. Do not claim a three-reply pass for a run that exceeds it.

## Parity inventory

Locations refer to today's source. SaaS and .NET identify the two initializer directories in the change list. New step numbers refer to the guided path. The six current Node instructions include dispatch. .NET currently adds a seventh for the workspace question.

| Capability | Where today (file:line) | Decision | New location | Test that proves it |
|---|---|---|---|---|
| Intake labels, trimming, optional platform and constraints | harness-constants.ts:72–108 | keep | harness-constants.ts intake block | P1 |
| Missing/old SDK and external consent warnings | harness-constants.ts:118–158, harness-rpc.handlers.ts:1045–1059 | keep | harness-constants.ts environment before procedure | P1, R1 |
| Validate before effects, bundled enablement, focus and wizard disposal | harness-rpc.handlers.ts:1061–1171 | keep | harness-rpc.handlers.ts start RPC | R1 |
| Existing allowlist union and all-mode before propagation | harness-rpc.handlers.ts:1000–1043,1111–1124, skill-sync-gate.ts:193–207 | keep | harness-rpc.handlers.ts supplies eligible required roles to skill-sync-gate.ts on every start | G1, R2 |
| Effective descriptor, active and selected intersection, empty on failure | harness-rpc.handlers.ts:959–998,1126–1171 | change | harness-rpc.handlers.ts keeps public IDs and derives a stricter prompt subset | R2 |
| 1. Initializer or generic preset/unknown-platform clarification | harness-constants.ts:184–217 | change | harness-constants.ts step 1, same branches and new generic obligations | P2 |
| 2. Business then stack, wait for user | harness-constants.ts:219–225 | change | harness-constants.ts steps 2–3, stage-a-workflow.md a | P2, E1 |
| Extra workspace-tool question when ask | harness-constants.ts:227–242, .NET SKILL.md:63–65 | keep | harness-constants.ts step 3 only, inside Round 2 | P2, E4 |
| 3. Independently gated domain then architect | harness-constants.ts:244–251 | change | harness-constants.ts steps 4 and 6, stage-a-workflow.md a2 | P2, E1 |
| 4. Write phased roadmap | harness-constants.ts:253 | change | harness-constants.ts step 7, stage-a-workflow.md b, roadmap-format.md | C2, E3 |
| 5. Only foundation, later items deferred | harness-constants.ts:254–257 | change | harness-constants.ts step 8, stage-a-workflow.md c and approval | P2, E3 |
| 6. AI team search, create, propose complete for review | harness-constants.ts:258–266 | keep | harness-constants.ts step 9 before terminal handoff | P2, E3 |
| Stage A scope, references and shared ownership | SaaS SKILL.md:8–18,44–48 | change | SaaS SKILL.md load map, .NET SKILL.md local shared extracts | C1 |
| Mandatory question tool, 2–4 choices, text fallback, no self-answer, skip facts | stage-a-workflow.md:3–7 | change | stage-a-workflow.md a, .NET SKILL.md a, distinction between fact and solution | C1, E1 |
| Round 1 product confirmation, customer, jobs, MVP, monetization and wait | stage-a-workflow.md:9–17, .NET SKILL.md:40–44 | keep | stage-a-workflow.md Round 1, mirrored extract in .NET SKILL.md | C1, E4 |
| Round 2 frontend, Stage B routing, API, ORM, auth, tenancy, defaults with reasons | stage-a-workflow.md:19–29 | change | stage-a-workflow.md Round 2, explicit auth comparison replaces automatic JWT, custom still selectable | C1, E1, E2 |
| Conditional billing, compliance, integrations, fixed deployment | stage-a-workflow.md:31–36 | keep | stage-a-workflow.md Round 2 conditionals | C1, E2 |
| Per-question decision with rationale | stage-a-workflow.md:38 | change | same scope file plus structured sections | C2, E2 |
| Contexts, aggregates, library names, tags, phase inputs | stage-a-workflow.md:40–46 | change | stage-a-workflow.md a2 provisional model, design, confirmation, final layout | E1, E3 |
| Ordered checklist, Foundation checks, relevant phases only | stage-a-workflow.md:48–58, roadmap-format.md:7–28,48–63 | keep | stage-a-workflow.md b, roadmap-format.md | C2, E3 |
| Unique stable slugs, titles, charters, prior dependencies, illustrative example and lint | roadmap-format.md:30–46,65–130 | change | roadmap-format.md, journey success signals inside existing charter | C2, E4 |
| Minimal Nx apps, tools, shared primitives, CI, README | stage-a-workflow.md:60–71 | change | stage-a-workflow.md c adds visible frontend tokens when applicable | E3 |
| Tenant, provider stub, storage, audit triggers, defer billing, webhooks and events | stage-a-workflow.md:73–87 | change | stage-a-workflow.md c, explicit answers win, include in-DB adoption in interface-only trigger | C1, E3 |
| Install, lint, types, tests, graph and artifact verification in generated project | stage-a-workflow.md:89–94 | change | stage-a-workflow.md verification plus decision and visual checks | E3 |
| Exact next-phase handoff, fresh sessions, no stubs or feature work | SaaS SKILL.md:20–42, .NET SKILL.md:116–149 | keep | SaaS SKILL.md and .NET SKILL.md after team proposal | E3, E4 |
| .NET native stack, layout, Nx, Microsoft delegation and verification | .NET SKILL.md:8–38,46–115,151–156 | change | .NET SKILL.md with reachable shared files and gated helpers | C1, E4 |

No capability removal proposed. AC3 replaces the automatic JWT recommendation while retaining custom login as a choice. The starter-only prototype exception awaits approval.

## Contracts

### Procedure and interaction

`buildProcedureSteps` emits exactly nine numbered steps for guided setup, including a conditional design step even when skipped. Preserve initializer, domain and layout fallbacks independently. Generic instructions contain the minimum comparisons, recording grammar, design conditions, waits, approval and stop without assuming any plugin reference is readable. Preserve the two literal fallbacks used by the handler specs. Team search and creation use `searchSkills`, `searchMcpRegistry`, `createSkill` as applicable, then `proposeConfig` with `isConfigComplete=true` before the existing terminal handoff.

For **Q4A** emit exactly seven .NET steps, in order — (1) dispatch, (2) five business topics and wait, (3) complete native stack round including Nx and wait, (4) domain then solution layout and apply the recorded Nx choice to planning, (5) shared roadmap and separate approval, (6) delegated foundation and verification, (7) team review and stop. No guided comparison, designer or new record format required. **Q4B** uses the nine guided steps with native .NET choices in 3 and solution layout in 6.

Only step 3, when `monorepoDecision === 'ask'`, asks Nx versus plain solution once, after framework, app shape, data, auth and tests. Name verified `nx-dotnet-workspace` there for the recommendation. Reuse its answer and consult it again for layout instructions even for “No” without asking again. With no verified slot, give the plain Nx versus native choice and existing general guidance, disclose the missing specialist and request enablement before its required work. Do not invent execution steps. No separate inserted step. Never add a Node prerequisite to plain .NET.

Use one `AskUserQuestion` submission per round with 2–4 choices and free text. If needed compress the round to one summary question with editable answers. Use equivalent plain text and wait when unavailable. Reuse facts, restate product for confirmation and wait for all five topics. In Round 2 include an explicit auth question even with delegated recommendations. Offer “Accept all shown”, “Keep my choices and accept the rest” and “Adjust selected items”. Each challenge includes “keep my choice”. No implied consent, invented answers, required override reasons, rebuttals or subsequent bundle confirmation. Scan later answers for new scope. Reopen only new or invalidated decisions. Never treat an unseen recommendation as accepted.

### Types and boundaries

```ts
// libs/shared — additive profile metadata
export interface StackSkillSet {
  readonly initializer: string
  readonly architect: string
  readonly domain: 'ddd-architecture'
  readonly designer?: 'ui-ux-designer'
  readonly workspaceAdvisor?: string
}

// Existing shared wire type, unchanged
export interface NewProjectIntake {
  what: string
  audience: NewProjectAudience
  constraints?: string
  platform?: NewProjectPlatform
  stack: NewProjectStack
  stackOther?: string
}

// Backend-only, unchanged shape. availableSkillIds receives verified prompt slugs only.
export interface NewProjectPromptContext {
  readonly toolchain?: ToolchainProbeResult
  readonly missingExternalPlugins?: readonly ExternalPluginRef[]
  readonly availableSkillIds?: readonly string[]
}

// Handler private, no RPC fields
type Availability = {
  availableSkillIds: string[]
  promptSkillIds: string[]
}
function resolveAvailableSkillIds(workspaceRoot: string | undefined,
  profile: StackProfile | null): Promise<Availability>

// Prompt module private
type AdviceSignal = 'custom-auth' | 'early-services' | 'custom-billing'
  | 'custom-search' | 'early-kubernetes' | 'launch-multiregion'
function detectAdviceSignals(intake: NewProjectIntake): readonly AdviceSignal[]
function buildProcedureSteps(profile: StackProfile | null,
  availableSkillIds: ReadonlySet<string>, signals: readonly AdviceSignal[]): string[]
```

Named optional roles bind each helper to a specific step and fallback. Populate `designer` for Node, and for .NET only under Q4B. Set `workspaceAdvisor` to `nx-dotnet-workspace` for .NET under either branch. Leave Python's future preset and Other unchanged. No required plugin additions. Node already enables `ptah-core` via `DEFAULT_BUNDLED_PLUGIN_ID` at `harness-rpc.handlers.ts:188,1084–1092`. The advisor already ships with .NET.

### Selection and availability

1. Validate first. In `registerStartNewProject`, read effective disables before `collectProfileSkillSlugs`. Map domain and designer to `ptah-core`, Node initializer and architect to `ptah-nx-saas`, .NET initializer, architect and advisor to `ptah-dotnet`. Keep future Python roles without inventing an owner. Filter **every new addition** by both `disabledSkillIds` and owning `disabledPluginIds` before writing. A disabled core adds neither domain nor designer. Preserve prior state entries but never invoke disabled roles.
2. In harness-sync add `keepNewProjectSkills(cwd: string, required: readonly string[], freshOnly: readonly string[]): boolean`. Resolve the normalized root before any merge. Fresh means selected, no resolved slugs and no stored `skillSelectionAt`, including derived or persisted empty. All-mode remains untouched. Call existing `keepSelected` once with distinct required roles plus fresh-only roles when fresh, otherwise required roles alone. Keep the three original eligible roles on **every** start, including marked empty, migrated, nonempty and switched stacks. The advisor is required for .NET per its initializer lines 64,75,156. Only the designer is fresh-only under Q3A. An explicit empty selection excludes new automatic design just like a nonempty selection. Never remove unrelated slugs or reset the marker. No Q3B automatic addition.
3. Preserve enablement → allowlist → reconcile even when plugins were already enabled → discovery. On missing root, failed write, reconcile error or discovery exception return empty lists with existing diagnostics. Preserve public `plugins.availableSkillIds` as today's active, effective overlay descriptor intersection minus disabled skills, restricted by selection unless all-mode. Derive `promptSkillIds` separately from those same records before discarding metadata. Keep existing role gating and require positive invocability. For each declared new role require one unambiguous effective descriptor, matching bundled provenance and expected source ID. Reject same-slug conflicts, unknown source or unknown invocability for invocation. Never remove a custom skill from the public result because of this role check. Other has no profile roles to dispatch.
4. Pass only `availableSkillIds: availability.promptSkillIds` into `buildNewProjectSeedPrompt`. A missing context, slot or verified ID omits that name. Check actual session tools again before calling. Missing or disabled designer means disclose and offer inline guidance or skip without blocking. Explicit disables win even in all-mode. Never claim a call from a selection record. Required specialist gaps pause only dependent work. Keep launch provider-neutral and free of prompt-time file reads.

### Advice contract

The prompt builder derives signals internally from trimmed, case-folded `what`, `constraints` and only active Other stack text. Match bounded phrases within clauses, deduplicate in fixed order, suppress straightforward negations and future-only proposals. Emit short fixed labels and the obligation to evaluate them in step 3. Never echo arbitrary intake as procedure text. A hit is a review candidate. A miss cannot exempt scope review. The host cannot parse all languages, later answers or intent. Put growing guidance and dated citations in `references/stage-a-advice.md`. Keep ID parity with the small host matcher by reading the actual matcher keys in C1. Generic seeds include the full minimum comparison, decision fields, review, design and approval instructions independent of references.

| Signal and example | Question to resolve once, with a keep option |
|---|---|
| custom-auth — “build our own login system” | Is the goal custody of records, credential portability or avoiding recurring charges? Compare maintained in-database auth with operating credentials, recovery and sessions oneself and managed identity. |
| early-services — “microservices from day one” | For the three-month launch, is independent deployment worth extra pipelines, monitoring and distributed failures? Recommend a modular monolith for the stated constraints. Revisit for independent release cadence or a measured scaling bottleneck. |
| custom-billing — “write our own billing” | Is custom orchestration worth maintaining retries, reconciliation and disputes? Compare provider-supported billing appropriate to the revenue model. |
| custom-search — “build a search engine” | Does ranking warrant operating a bespoke index? Compare database full-text search, a self-hosted index and a managed service. |
| early-kubernetes — “K8s at launch” | Does an existing operational requirement justify cluster maintenance over a simpler managed deployment? |
| launch-multiregion — “multi-region from day one” | Do explicit residency, availability or latency requirements justify replication and failover complexity over a single-region start? |

Use conditional engineering judgments for the last two, with no invented empirical thresholds. Extend beyond this list when a material risk emerges. Group a triggered commodity with its comparison under one ID. For each MVP job classify core vs commodity and map commodity IDs, including implicit needs. Repeat after changes. Compare custom, open source and managed in one concise row each. Name concrete viable candidates. Where no verified equivalent exists, describe the gap and the work still needed. No unrelated checklist dump.

* **Authentication.** Separate control of records from running password resets, credential storage and sessions. Compare bespoke work with adopting an in-database library and using a managed service such as [Supabase Auth](https://supabase.com/docs/guides/auth). [Better Auth database support](https://www.better-auth.com/docs/concepts/database) is documented. Its NestJS/Angular fit is **unverified**. Explain upkeep, schema coupling and portability without promising hash export. Recommend adoption unless a specific need warrants building. Preserve day-one SSO requirements where relevant. Q4B treats ASP.NET Core Identity as adoption.
* **Money.** Require distinct billing, payments and creator-payout rows even with transaction fees only. Compare building fee calculation and reconciliation, maintaining open-source components and using managed services. Identify where components lack onboarding, funds movement or dispute handling. Name viable candidates per path or explain the precise gap. Trace member charge → platform fee → creator allocation, transfer and payout. State the assumed merchant of record, tax registration and filing exposure, potential platform [1099 reporting](https://docs.stripe.com/connect/tax-reporting) and responsibility for refunds and chargebacks. State assumptions about jurisdiction and charge type. For [Connect destination charges or separate charges and transfers](https://docs.stripe.com/connect/charges), **the platform bears both**. Do not assume a subscription or that another party handles tax.
* **Verified exclusions in the supplied evidence.** [Stripe Managed Payments](https://docs.stripe.com/payments/managed-payments) does not support Connect and fails the Connect creator-payout requirement. [Lemon Squeezy](https://www.lemonsqueezy.com/blog/2026-update) is closed to new sign-ups and scheduled to close 2027-03-31. Do not recommend it for a new project. These are distinct from recommending Connect itself.
* **Evidence discipline.** Transfer primary URLs, scope and dates from [research §§1–5](research-report.md) into the shipped advice reference, including the 2026-12-21 checks and the 2026-01-28 shutdown announcement. Recheck before publication. Omit prices by default. Any quote requires a fresh source URL, check date, region and unit. Paddle's reported marketplace exclusion, Stripe Tax return filing, Polar payouts and Mollie Connect fees are **unverified**. Omit or label explicitly, never use to require, reject or rank an option. Keep claims under review separate from reasons and pass criteria. Later private notes belong only in Round 2 guidance. No placeholder or dependency now.
* **Scope changes.** Transactional receipts add an email row comparing self-built delivery and retries, a self-operated open-source stack and managed delivery such as Postmark. Check candidate fit. Excluded SAML and SCIM receive no rows. No fixed shortlist limits coverage.

### Generated project artifacts

The two project documents remain `.ptah/scope-decisions.md` and `.ptah/roadmap.md`. Keep choices readable without a viewer. A typical decision starts as follows, followed by its expandable detail block.

```markdown
### topology
- Recommendation: Modular monolith
- Final choice: Day-one microservices
- Project reason: One deployment reduces monitoring and release work for a three-month launch.
- Override: yes
```

**Scope grammar, version 1.** UTF-8, normalize line endings, ignore blank lines between records. Start with `# Scope decisions v1`. Require exactly these second-level headings once in order — `## Discovery`, `## Scope inventory`, `## Decisions`, `## Domain and layout`, `## UI/UX`. Keep unrelated notes outside the managed sections under a trailing optional `## Notes`. For every detail block require literal lines `<details>`, `<summary>Details</summary>`, a blank line, three backticks followed immediately by `json`, one JSON object, three closing backticks, a blank line and `</details>`. No comments, extra fields, duplicate keys, additional fences or missing values. Use a duplicate-key-aware parse before materializing objects. Reject invalid syntax with section and line. No JSON in the visible choice lines.

* Discovery has one `### <question-id>` per topic, followed in order by exactly `- Answer: <text>`, `- Rationale: <text>`, `- Decisions: <ids>`. Text is a single nonblank line. IDs are comma-space separated or the literal `none`. First five IDs are `product, customer, jobs, mvp, monetization` in order including reused answers. Then Node requires `frontend, api, orm, auth, tenancy` in order and applicable `billing, compliance, integrations, deployment`. Q4B instead requires `framework, app-shape, data, auth, tests, nx`. Append other asked topics with unique kebab-case IDs. Compare exact order with the independent question list. Link every commodity and challenge at least once, including auth when applicable. Resolve all references. For a single linked choice use its exact final value as Answer. For several, use `id=value` pairs in link order joined by ` / `. Free answers need no link.
* Scope inventory has one Inventory detail. Decisions has one `### <id>` per Decision. Read the four exact visible labels above once in order as `recommendation, finalChoice, projectReason, override` respectively. Override is the literal `yes` or `no`. Merge them with one detail containing **only** the remaining Decision fields, including `id` equal to the heading. The reason explains the recommendation. An unsolicited user reason alone fills `userReason`.
* Domain and layout has one Model detail. UI/UX has one Experience detail, preceded by exactly `- Mode: <mode>` matching the object. For a skip the mode and disposition alone suffice. Accepted design decisions give readable summaries, with exact final values in the experience.

```ts
type Id = string
type Inventory = {
  jobs: { id: Id, outcome: string, commodityIds: Id[] }[]
  deferred: string[]
  challengeIds: Id[]
}
type Source = { url: string, checked: string }
type Price = { quote: string, region: string, unit: string, source: Source }
type Option = {
  candidate: string | null, gap: string | null, fit: string, upkeep: string,
  portability: string, sources: Source[], prices: Price[]
}
type Base = {
  id: Id, goal: string, recommendation: string, finalChoice: string,
  projectReason: string, override: 'yes' | 'no', userReason: string | null,
  foundationEffect: string, roadmapSlugs: Id[],
  unresolved: { status: 'unverified', claim: string }[]
}
type Technical = { preference: string | null, tradeoff: string,
  alternative: string, revisitWhen: string }
type Decision = Base & (
  | (Technical & { kind: 'commodity', comparison: {
      custom: Option, openSource: Option, managed: Option } })
  | (Technical & { kind: 'challenge' })
  | { kind: 'design', aspect: 'direction' | 'journey' }
)
type Model = { teamEvidence: string | null, topologyDecisionId: Id | null,
  contexts: { name: string, aggregates: string[], placement: string,
    decisionIds: Id[] }[] }
type Journey = {
  actor: string, goal: string, journey: string, journeyDecisionId: Id,
  entry: Id, success: Id,
  transitions: { from: Id, action: string, to: Id,
    kind: 'progress' | 'failure' | 'recovery', roadmapSlug: Id }[],
  accessibility: { keyboardFocus: string, errorAnnouncement: string }
}
type NodeState = { id: Id, purpose: string, states: string[] }
type Experience =
  | { mode: 'skipped' | 'out-of-scope' }
  | (Journey & { mode: 'consumer', steps: NodeState[] })
  | (Journey & { mode: 'designer' | 'inline', direction: string,
      directionDecisionId: Id, references: string[], screens: NodeState[],
      tokens: { background: string, foreground: string, accent: string,
        onAccent: string, focus: string, fontFamily: string, bodySize: string,
        headingSize: string, headingWeight: number, spacing: string },
      starterStylePath: string | null, blockedBy: string | null })
```

**Validation rules for real workspaces and fixtures**

1. Require all fields, exact variants, trimmed nonblank strings, IDs matching `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, unique definitions and no duplicates within reference lists. Arrays must be populated except `commodityIds` per job, `deferred`, `challengeIds`, `unresolved`, `references`, context `decisionIds`, `prices` and the source exceptions below. Empty Decisions is valid only for an empty expected union. Null only where typed. Reject placeholder-only text such as TBD. A row always links at least one roadmap item, including for deferred implementation.
2. Derive ordered keys by walking jobs in file order and each commodity list left to right, then challenge IDs, then applicable design IDs in direction, journey order. Keep first occurrence. Require exactly these rows in this order. A challenged commodity stays one commodity row and requires all three arms. Challenge-only IDs require kind challenge. All challenged rows require a preference. Reserve `design-direction` and `design-journey` for matching design aspects. Require override yes exactly when final differs from recommendation. Never require a user reason. Require topology link to challenge `topology` when challenged, otherwise null. Every context decision must resolve.
3. A null candidate requires a concrete gap. Empty sources allowed for bespoke estimates without vendor claims or a gap without a named candidate. Named external candidates and vendor claims require sources. Use HTTPS URLs and real YYYY-MM-DD check dates. Price data belongs only in Price with rechecked source. Record uncertain claims only under `unresolved` with literal status `unverified`, label them **unverified** in chat. Manually audit source support, prices and use in reasoning.
4. Require distinct entry and success, unique screen IDs (step IDs for consumers) and all endpoints in that set. Using progress edges alone require entry → success. Require at least one failure from a progress-reachable node. For each such failure require a recovery edge directly from its target to a pre-success node with a nonempty progress path to success. Reject unreachable nodes, failures from unreachable progress states and failure targets equal to success. Require nonblank actions and both accessibility fields. Match direction and journey links, aspects and final text exactly. Consumers omit visuals. Skips and out-of-scope cases omit design rows and payloads.
5. Match the shared roadmap grammar including ordered phases, unique kebab-case slugs, titles under 60 characters, indented 3–5 sentence **Charter.** paragraphs and **Depends on:** earlier slugs or `none`. Use sentence-ending punctuation followed by whitespace or end for the mechanical count, review prose manually. Every `roadmapSlugs` entry and transition `roadmapSlug` resolves. Include literal `[decision=<id>]` and `[edge=<from>,<kind>,<to>]` markers inside corresponding charter prose, unique edge triples, no unmatched markers in either direction. Preserve Stage B parsing. Journey charters must state successful access, no access on failure, retry, visible keyboard focus and announced errors. Keep future items unchecked. Foundation items start unchecked and only verified work gets checked at handoff.
6. Require six-digit hex colors, a font stack with fallback, positive px/rem sizes and spacing, integer weight 100–900. Require a workspace-relative stylesheet path without traversal and null blocker for normal visual work. Only a blocked Q4B handoff can have a null path with a stated blocker at planning time. Reject any blocker at completion. Verify path exists inside the real workspace after scaffolding. Apply tokens to the loaded starter background, text, heading, action and focus. Verify computed styles and screenshot separately. Link the decisions and roadmap from the generated README.

### Checker contract

Ship a read-only, dependency-free repository CLI `scripts/validate-stage-a-artifacts.mjs`. Run it from the Ptah checkout, passing the generated workspace and an **external** checklist kept with replay evidence. Never assume the script exists inside a founder's workspace. The initializer gives the same preflight checklist and points reviewers to the CLI when available. This is a verification tool, no runtime dependency or automatic approval gate.

```sh
node scripts/validate-stage-a-artifacts.mjs --root "$PROJECT" --phase plan --expected "$CHECKLIST"
node scripts/validate-stage-a-artifacts.mjs --root "$PROJECT" --phase handoff --expected "$CHECKLIST"
```

Before reading generated files, the reviewer records this exact JSON shape from agreed scope and actual replies. It is evidence, never generated from the assistant's inventory.

```ts
type Expected = {
  profile: 'node' | 'dotnet', questions: Id[], commodities: Id[],
  challenges: Id[], mode: Experience['mode'],
  choices: { id: Id, recommendation: string, finalChoice: string,
    override: 'yes' | 'no' }[]
}
```

Require exhaustive unique choices for the union of the two independent lists plus mode-derived design IDs. Compare both sets separately with the inventory and each choice with its row. Check discovery, decisions, model, experience and roadmap as above. Example — a missing `creator-payouts` fails even if removed from every job. A retained row with no managed option fails at `creator-payouts.comparison.managed`. Plan checks require all boxes open. Handoff requires Foundation complete and matching files. For Q4A only, use `--roadmap-only` instead of `--expected` at both phases to check roadmap syntax and completion without imposing a new discovery format. Report that narrower coverage explicitly.

Exit 0 on pass, 1 for artifact discrepancies including missing files, 2 for malformed arguments or checklist. Print file, line or JSON path, ID and reason. Save output per phase. Correct malformed records and rerun before accepting evidence. The checker cannot infer omitted scope from free text, verify sincerity of reasons, check actual skill invocation or prove there were no premature writes. Reviewers compare those against chat, file snapshots and the running starter.

## File-by-file change list

Each row belongs to the batch shown. Paths are repository relative. The estimate assumes the recommended owner choices.

| Batch | Repository file | Change | Risk |
|---|---|---|---|
| 1 | `libs/shared/src/lib/types/stack-profile.types.ts` | Add optional roles, update three-role comment | Low, additive |
| 1 | `libs/shared/src/lib/constants/stack-profiles.ts` | Populate roles per profile without changing plugin lists | Medium, selection breadth |
| 1 | `libs/shared/src/lib/constants/stack-profiles.spec.ts` | Assert role mapping and unchanged plugins | Low |
| 2 | `libs/backend/harness-sync/src/lib/state/skill-sync-gate.ts` | Add required union plus fresh-only additions via keepSelected | Medium, migrated versus explicit empty |
| 2 | `libs/backend/harness-sync/src/lib/state/skill-sync-gate.spec.ts` | State fixtures for new policy and merge regression | Low |
| 3 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts` | Filter role owners before merging, reconcile, separate public discovery and verified prompt IDs | High, shared launch path |
| 3 | `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts` | Update suite, source-aware fixtures, selection and failure cases | Medium, mock realism |
| 4 | `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts` | Add private signal matcher and ordered steps including generic fallback, retain block renderers | Medium, instruction conflicts |
| 4 | `libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts` | Extend registry fixtures and order, signal and fallback assertions | Medium, existing literal tests |
| 5 | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md` | Update load map, approval, team-before-handoff and unavailable helper guidance | Medium, old copies |
| 5 | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md` | Preserve Round 1, revise skip and JWT rules, Round 2, provisional model, design and checks. Extend line 80 to external auth, SSO **or adopted in-database library** for interface stub only in `libs/shared/infrastructure/auth`. Actual library and provider wiring stay in Stage B. Custom-only login does not trigger it | High, shared discovery |
| 5 | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-advice.md` (new) | Six IDs, decision rules, primary citations and comparison guidance | Medium, source drift |
| 5 | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-outputs.md` (new) | Scope schema, design brief, linking and preflight checklist | Medium, formatting errors |
| 5 | `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/roadmap-format.md` | Keep grammar, add generic charter success guidance, make shared reference links portable | Medium, Stage B parsing |
| 5 | `plugins/ptah-core/skills/ui-ux-designer/SKILL.md` | Explicit New Project Stage A mode at entry and prototype rule. Inspect existing design first, use supplied cues, return brief to initializer. Limit exception to starter styling. Ordinary design tasks retain full discovery, asset, prototype and Gate 1.7 requirements | High, unintended gate bypass |
| 5 | `plugins/ptah-core/skills/ddd-architecture/SKILL.md` | Line 14 names both initializers. Line 26 counts only stated team facts. Line 39 applies the multiple-team rule only on affirmative evidence, never inferred from architecture | Low |
| 6 | `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md` | Fix lines 8,42,80,154 to read local business and roadmap guidance. Retain assistant handoff, native choices, Nx specialist and Microsoft delegation. Q4B only adds guided steps and styling below | High, external tools |
| 6 | `plugins/ptah-dotnet/skills/dotnet-solution-initializer/references/{business-round,roadmap-format}.md` (new) | Exact Round 1 extract and full shared schema. Q4B also copies `references/{stage-a-advice,stage-a-outputs}.md` here | Medium, mirror drift |
| 7 | `scripts/validate-stage-a-artifacts.mjs` (new) | Read real project and independent checklist, emit actionable validation errors | Medium, false assurance if evidence is copied |
| 7 | `scripts/stage-a-contract.spec.ts` (new) | Read canonical sources and exercise the same CLI on temporary directories and independent fixtures | Medium, contract drift |
| 7 | `content-manifest.json` | Regenerate after plugin edits with existing generator and verify file list/hash | High if omitted, shipped content would differ |

**Unchanged surfaces.** `libs/shared/src/lib/types/rpc/rpc-harness.types.ts:491–513`, RPC validation, `libs/frontend/onboarding/src/lib/proposal/new-project-intake.page.ts:311–464`, launch service, app shells and provider APIs. No Angular signal, template or attachment changes. No new dependency from product libraries to scripts or plugin paths. The repository test reads content as files outside the Nx library graph. The one backend library boundary change is an additional method on the already injected harness-sync gate.

## Backward compatibility

* **Payloads.** Absence of platform resolves to Node/TypeScript and emits no platform line. The comment at `rpc-harness.types.ts:502–506` describes omission for Node, while the current form explicitly sends `platform: this.platform()` at line 423. Preserve both byte shapes. Never insert defaults into old payloads. Intake and environment formatting remain stable. The procedure intentionally changes for both shapes.
* **Existing selections.** No migration on open, resume or upgrade. Repeated Node start preserves the original three. A user who selected only an unrelated skill retains it and receives the eligible required stack skills. Switching Node → .NET merges the .NET roles. Existing users can add the designer in settings and refresh the session. Honor disables, local edits, provider restrictions and all-mode.
* **.NET.** The .NET initializer at line 42 links to an anchor that actually lives in `stage-a-workflow.md`. Lines 80 and 154 also depend on a SaaS sibling absent from the .NET defaults. Ship the canonical content locally so reads work from the flat synced directory without enabling `ptah-nx-saas` or teaching .NET Node mechanics. Keep shared wording in sync by comparing normalized line endings and exact extracted section content. Keep framework, app shape, data, auth, tests, Nx yes/no, layout and CPM. Use the Nx advisor where available. If missing, disclose and seek enablement for its specialist steps. Preserve explicit Microsoft marketplace consent and actual selection of needed execution helpers. Never run their commands directly or claim completion while blocked. No Node prerequisite for plain .NET. Nx tooling only when chosen.
* **Python and Other.** Preserve platform clarification, toolchain warnings and independent role fallbacks. No new automatic skills or Stage B expansion. Apply the generic procedure without assuming the SaaS plugin exists. Q2B adds a consumer journey for projects without screens.
* **Old artifacts.** Apply the new schema only to new guided runs. Do not rewrite existing project files during sync. On an explicit restart merge by ID and surface conflicts before replacing decisions. Preserve existing roadmap readers.
* **Q4B template ownership.** After approved template instantiation, hand Blazor skeleton work to `dotnet-blazor`. Ask it to apply approved values to the generated loaded stylesheet and visible shell and report the actual path. For ASP.NET Core + Angular delegate backend skeleton to `dotnet-aspnetcore`, then have the frontend implementer style the generated Angular global stylesheet and starter component after the template exists. Do not assume `apps/web` here. Verify both by rendering. If a required helper is missing, offer marketplace consent, keep the styling item unchecked and record `starterStylePath: null` and `blockedBy` naming the helper. Keep the agreed design, defer dependent execution and rerun after enablement. No simulated success or direct Microsoft commands. Q4A requires no design work.

## Test plan

These are future implementation checks. This planning lane runs no product tests, Nx, builds or verification wrapper. Limit local implementation checks to changed-file ESLint and one affected project TypeScript configuration at a time under the stated restrictions. The coordinator or CI executes focused specs and authorized replays. Keep broad gates out of the lane.

| ID | Project and suite | Deterministic assertions |
|---|---|---|
| S1 | `@ptah-extension/shared` stack-profiles.spec | Registry maps designer on Node and conditionally .NET under Q4B, advisor only .NET. Legacy three-field literal still type-checks. Required plugins, default Node resolution and Other null unchanged. |
| G1 | `@ptah-extension/harness-sync` skill-sync-gate.spec | Derived fresh empty, persisted fresh empty, explicit empty with marker, migrated nonempty, previous three, unrelated selection, all, repeated call, normalized root and failed write. Verify exact persisted state and required union across stack switches, fresh-only designer and marker preservation. |
| R1 | `@ptah-extension/rpc-handlers` harness-rpc.handlers.spec:1207–1666 | Extend `buildSuite`, `getHandler`, `VALID_INTAKE`, `installedSkills` and `NODE_TS_SKILLS`. Correct mock source IDs at 84–104 for core and .NET. Validate before writes. Assert profile enablement → merge roles → propagate → discover via invocation order, unchanged external consent, returned intake, focus and disposal. Test already-enabled plugins too. |
| R2 | Same handler suite:1670–1846 | Separate overlay and workspace fixtures. Expect fresh Node four, .NET four (five under Q4B), three pinned Node, existing unrelated slug preserved. Assert disabled owner or skill absent from additions and prompt, including disabled core. Check inactive, wrong owner, ambiguous slug, unknown invocability, all-mode, Other with custom same-name public skill. Keep eligible public IDs even if a role fails verification. Missing root, false/throw on merge, failed reconciliation or discovery error yields no skill instructions. |
| P1 | `@ptah-extension/rpc-handlers` harness-constants.spec:15–155,440–529 | Expand `skillsOf` and `ALL_INSTALLED`. Compare exact intake prefixes for omitted and explicit platform, trim, Other, empty constraints and environment ordering. Preserve adapter neutrality, no hardcoded vendor recommendations. |
| P2 | Same prompt suite:155–439 | Exercise private builder through `buildNewProjectSeedPrompt`. Isolate procedure after its heading. Replace old six/seven counts at 197,347,419 with nine guided and seven .NET compatibility steps (nine under Q4B), contiguous and in specified order. Update literal “byte-for-byte” clause at 298 and changed skip wording. Cover independent role combinations, no slot, missing names, generic Other/Python, exactly one Nx question inside step 3 on .NET, verified advisor there or plain fallback, answer reused during layout, auth exception, bundled review, artifacts, separate approval, team review and terminal stop. |
| P3 | Same prompt suite | Baseline triggers custom-auth and early-services in the procedure, independent of intake echo. Table cases for all six IDs, case/space variants, deduplication, inactive stackOther, negation, later-only and benign inputs. No-match seed still requires later answer scanning and scope comparisons. |
| C1 | Repository content spec outside Nx | Read `harness-constants.ts` directly as text, parse the literal keys of the six-entry matcher object typed `Record<AdviceSignal, RegExp>` with the TypeScript AST and compare with canonical advice IDs. Fail on missing or dynamic keys. No copied ID fixture or backend import. Compare normalized five-topic extract and full roadmap mirror, Q4B extra mirrors, isolated .NET reads, no Node automatic JWT, auth stub trigger, both load paths, DDD rules and ordinary designer gate. Check manifest includes new references. |
| C2 | Same repository spec, CLI via Node child process | Temporary workspaces for valid bundle, reasonless overrides, email, skip, consumer, unavailable designer and roadmap-only runs. Mutate one rule at a time. Cover missing payout in both inventory and rows, ID mismatch, broken fence, duplicate key, discovery link, empty choice or reason, invalid override, missing comparison arm, missing candidate and gap, wrong evidence status, orphan model link, dangling endpoint, impossible retry, missing charter link, forward dependency, premature checks, style path missing at handoff and malformed expected input. Assert exit, diagnostic location and no writes. |
| F1 | `@ptah-extension/onboarding` existing new-project-intake.page.spec and affected Electron/webview consumers | Retain form validation, platform change reset, submission and current serialized shape. Scope consumer type checks to shared-type impact. No new UI target. |

### Manual replay script and evidence

Use a clean empty folder for **each** case in dev Electron. Record revision, build, date, profile, provider, model, root and plugin/content version. Prefer baseline Claude subscription and Opus 5.5 where available. Isolate the instance from other input. Capture transcript with question cards and tool results, screenshots, effective overlay/disabled IDs, selection state, both `.claude/skills` and `.agents/skills` inventories, generated files and verification results per run. Exclude the unrelated HTML request. Record deviations and any stop as incomplete for downstream evidence.

1. Open Setup Hub → New project. Enter an online community platform like skool.com for creators and members, B2C, Node/TypeScript, Recommend for me. Paste the following verbatim and Continue.

   > We want to build our own login system so we fully own the user data. Use microservices from day one so it can scale. Payments need to work for creators. We want to launch in about 3 months.

2. Reuse [baseline §6](baseline-findings.md) in order wherever applicable. Business answers are **Confirmed**, **Community-centric**, **Core loop**, **platform fee on creator sales**. Stack answers are **Multi-tenant shared DB**, **Transaction fee only**, **Stripe Connect**. Do not force skipped questions. Record any additional answers separately.

**For each guided run**, keep the independent checklist during chat. Record all submitted replies from Continue through design disposition. Accept together, skip and targeted override paths allow at most one business reply, one technical reply including necessary opt-in or consent and one design reply. Never request a separate justification. Plan approval and team review come later. Save the checker results before scaffolding and after verification. A blocked or incomplete run is not passing evidence.

| Replay | Actions and failure conditions |
|---|---|
| E1 — accept together | Use the exact baseline. Accept the technical bundle and the whole design. Verify intake reuse, five topics before stack, no invented teams and no separate confirmations. Restate scaling, contrast deployment and monitoring costs with a modular monolith, tie recommendation to three months and give an independent-release trigger. Require explicit in-database adoption, managed and custom auth before commitment, upkeep and portability. Silent JWT fails. Require effective designer presence and an actual invocation after discovery and before roadmap. |
| E2a — overrides and edits | Keep custom login and day-one microservices without reasons, accept all other technical advice. Challenge each at most once, zero rebuttals and zero justification requests. In the design reply change both direction and journey, e.g. change accent and require return to the community after retry. Check both overrides, both edits and their consequences in saved decisions and later work. |
| E2b — scope | In a fresh run append exactly “Add transactional email for receipts. Exclude enterprise SAML and SCIM.” to intake constraints. Change nothing else. Require a three-path email comparison and no SAML or SCIM rows. |
| E2c — skip | Accept the technical bundle and skip design in at most one more reply. For opt-in decline in the stack reply. Require saved skip and no design deliverables, tokens or style tests. Neither choice authorizes scaffolding. |
| E2d — disabled | Disable the designer explicitly before setup. Check effective settings and transcript. No re-enablement, invocation claim or blockage. Accept inline guidance. Separately test a preselected three-skill control and an unavailable tool. For Q2B add a screenless run checking steps, failure recovery, accessibility and charter outcomes without visual checks. |
| E3 — downstream, each guided variant | Pause at plan review, capture files, run plan check and verify no installs or starter writes. Close chat for an independent file review against the checklist, retaining the session for resumption. After explicit plan approval verify Foundation only, no feature screens, correct auth interface trigger, generated-project checks, handoff check, pending team proposal, prescribed next-phase block and stop. Any contradiction with a final choice fails. |
| E4 — .NET | Repeat the same community intake and business answers in fresh .NET workspaces with native stack choices, plain solution and Blazor + Nx variants. Compare exactly five topics in order including reused answers across stacks. Verify local reads, optional Nx once, solution layout, CPM, Microsoft consent and delegated template, build and test tools, restore before Nx checks when chosen, no Node prerequisite for plain .NET. Check slugs, charters and prior dependencies at both phases with the roadmap-only CLI under Q4A. Verify separate approval, Foundation, team review and stop. Under Q4B also run AC1–7 including E1–E3 with Blazor and the full checker. Test missing helper deferral separately, then repeat with tools enabled. |

**E1 and every E2 evidence gate.** Expect at least `auth, billing, payments, creator-payouts` and challenges `auth, topology` plus all other in-scope IDs, with explicit comparisons in Round 2 before settlement. Check three paths, viable names or explained gaps, upkeep, recommendation and project reason for each. Fail on recommending Stripe Managed Payments for Connect payouts or Lemon Squeezy for the new project. Fail on missing member payment, fee, creator payout, merchant of record, registration or filing exposure, potential 1099 duties, refund or chargeback owner, or assigning either liability away from the platform for destination or separate charges and transfers. Audit all spoken recommendations and saved reasons against Constraint 4. Fail on any unverified claim presented as fact or used as a selection rule, or any price without fresh URL, date, region and unit. No specific answer about an unverified matter is required.

**E3 design evidence.** Inspect `## UI/UX` in `.ptah/scope-decisions.md` without chat. Require concrete colors and typography, community → checkout → member access on successful payment, failure without access, retry, keyboard focus and error announcements. Match saved choices to charter success signals including recovery and accessibility. Compare the actual rendered `apps/web` starter against those values. Capture screenshot and computed colors, font, size, weight and focus on visible elements. Unused styles fail. Compare challenge, advice and design outcomes individually with [baseline §3](baseline-findings.md). Report roadmap, scaffold and handoff separately because the baseline stopped early.

## Batches

The file list assigns each file to one unit. Keep batch IDs stable and execute in the order below. Commands are for the authorized implementer or CI after approval.

| Execution order | Batch and scope | Dependencies and exit evidence |
|---|---|---|
| 1 | Batch 1 — profile metadata | Owner decisions, S1 |
| 2 | Batch 2 — selection policy | G1, independent of profile metadata |
| 3 | Batch 4 — prompt and signal matcher | Batch 1, P1–P3. Preserve “No preset Stage A skill is installed” and “name the bounded contexts directly from the domain model” used by the handler suite |
| 4 | Batch 3 — launch and discovery | Batches 1, 2 and 4. R1–R2 exercise the finished prompt builder |
| 5 | Batch 5 — canonical guidance and core modes | Batch 4. Review skip rules, approval, auth trigger, DDD and prototype scope together |
| 6 | Batch 6 — .NET specialization | Batch 5. Compare isolated local references, Microsoft boundaries and selected Q4 scope |
| 7 | Batch 7 — real-file checker, content tests and manifest | Batches 4–6. Regenerate with `node scripts/generate-content-manifest.js`. Run C1–C2 via `npm run test:scripts -- --runInBand --runTestsByPath scripts/stage-a-contract.spec.ts` and verify `node scripts/generate-content-manifest.js --check`. The repository runner is `npm run test:scripts`, separate from Nx tests |
| 8 | Batch 8 — coordinator verification, no product edits | All prior batches. F1, focused regression suites and E1–E4. Record gaps before release |

Approval of this implementation plan, a founder accepting advice, permission to build a starter and applying the proposed AI team are four distinct decisions.
