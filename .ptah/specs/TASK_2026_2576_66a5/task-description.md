# Guided New Project setup

## Problem statement

In the [Electron baseline](baseline-findings.md), a founder wanted to launch a paid community platform in three months. Stage A reused intake answers, explained options and produced a useful domain model. Yet it inferred multiple teams from “microservices from day one.” It suggested fewer services without testing whether independent deployments justified their cost.

The founder wanted control of user data. Discovery skipped authentication and the domain model committed to custom login. The [Stage A default](../../../plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md#L29) favors built-in JWT under “Recommend for me.” Payments received a provider recommendation. Neither decision included a comparison of building and adopting.

The flow offered no design direction or user journey. The [fresh workspace](evidence/workspace-harness-state.json) enabled only the initializer, workspace architect and domain skill, leaving UI/UX skills unreachable. The [run stopped before the roadmap](baseline-findings.md#5-what-i-did-not-reach-and-one-interruption-to-record). Roadmap, scaffold and handoff checks therefore need a completed run.

## Goals and non-goals

Help founders test assumptions, reserve engineering effort for the core product and carry informed technical and design choices into the generated project. Users retain final say.

Do not lengthen the five-input form, require a design interview or make users defend an override. Do not mandate a vendor or a single architecture for every project.

## Acceptance criteria

Use the Electron replay in AC 10 for the Node/TypeScript path. AC 9 defines .NET coverage.

| AC | Required outcome | Proof |
|---|---|---|
| 1. Challenge weak choices | State the user's goal, explain the trade-off, offer a mainstream alternative and recommend one option with a reason. Accept the user's final answer. | Check that the agent restates the scaling goal and compares the deployment and monitoring costs of microservices with a modular monolith. Require a recommendation tied to the three-month launch and a trigger for splitting later, such as independent releases. Fail if the agent infers several teams or offers only service counts. Check the override in AC 8. |
| 2. Compare commodity options | In Round 2, compare custom build, open source and managed service for each commodity capability in scope. Name viable candidates and explain gaps or infeasible paths. | Match every capability in the agreed scope to all three paths and one recommendation justified by project constraints and ongoing effort. Include authentication, billing, payments and creator payouts. Repeat with “Add transactional email for receipts. Exclude enterprise SAML and SCIM.” appended to the intake constraints. Require the same comparison for email and none for SAML or SCIM. |
| 3. Ask about authentication | Offer an explicit choice before settling identity, even with “Recommend for me” and a request for custom login. Separate control of records from building credential and session handling. | Require an adoption option that keeps records in the project's database. Check that the agent explains maintenance and portability and recommends adoption unless a specific need warrants building. Silent built-in JWT fails. See [authentication options](research-report.md#1-authentication). |

### AC 4. Account for the whole payment flow

Trace a member payment through the platform fee to the creator. Check the advice against verified findings in [Evidence §2](research-report.md#2-payments) and [Options §2](research-report.md#2-payments-1). **Any one** of these findings fails the replay.

- The agent recommends Stripe Managed Payments for Connect creator payouts or recommends Lemon Squeezy for the new project.
- The comparison omits the platform fee or creator payouts.
- It omits who is merchant of record, their tax registration and filing exposure, or the platform's potential 1099 reporting duties.
- It omits who bears refunds or chargebacks. For Connect destination charges or separate charges and transfers, the platform bears both.

**Evidence check.** Audit all recommendations and saved reasons against Constraint 4. Fail if an unverified claim is presented as fact or used to require or disqualify an option. Fail if any price lacks a rechecked source and date. No particular answer to an unverified question is required.

### AC 5. Guide and record the experience

After discovery and before the roadmap or scaffold, offer design guidance according to Q2. In a fresh frontend project, follow Q3's selection policy. With `ui-ux-designer` installed and enabled, verify its presence in the effective workspace skills and its invocation in the transcript. Repeat with an explicit disable. Fail if setup re-enables it, claims it ran or blocks progress.

**Proof.** Take the design path. Require a recommended visual direction and primary journey. Change both before the roadmap and check that the **UI/UX** section of `.ptah/scope-decisions.md` reflects both edits. Fail for incorrect ordering, no opportunity to adjust either proposal, or any missing field below.

| Field | Evidence for a member joining a paid community |
|---|---|
| Visual direction | Agreed colors and typography with concrete values |
| Key screens | Community, checkout and member access |
| Transitions | How the member moves between screens after successful payment |
| Recovery | What happens after payment fails and how to retry |
| Accessibility | Testable expectations for keyboard focus and error announcements |

### AC 6. Apply the agreed design

**Proof.** Inspect the minimal `apps/web` shell. Match the agreed color and typography tokens to its styles and computed values on visible elements. Capture a rendered screenshot showing those elements. Unused tokens or a design document alone fail. In `.ptah/roadmap.md`, require charter success signals for gaining access after payment, recovering from failure by retrying, and meeting the saved accessibility expectations. Full feature screens remain later work.

If the user skips design, record the skip and require no design output. If Q2 includes projects without screens, verify a consumer journey, interaction steps, errors, recovery and accessibility expectations in the same section and corresponding charter signals. Omit visual and shell checks for those projects.

### AC 7. Preserve decisions after chat closes

Save the settled discovery summary and domain boundaries in the generated project's `.ptah/scope-decisions.md`. During the replay, list every challenged choice and in-scope commodity decision. Close chat and use that checklist to inspect the project.

**Proof.** Fail if either summary or boundaries are missing. Fail if any listed decision is absent or lacks the recommendation, final choice, project-specific rationale or explicit override status. A user override needs no invented justification. Fail if the recorded scope, `.ptah/roadmap.md` or scaffolded foundation contradicts any final choice.

### AC 8. Keep the fast path short

| Replay | Pass condition |
|---|---|
| Accept recommendations together | From intake submission through design disposition, require at most three user replies. Allow one for business, one for stack including advice, and at most one for design. Reuse intake facts without asking for them again. A restatement for confirmation is fine. No invented answers or per-item confirmations. |
| Accept or skip design | Test both paths. Include any opt-in and skill consent in the stack reply. Accept the whole proposal or skip it in at most one further reply. Neither path grants plan approval. |
| Override individual choices | Retain custom login and day-one microservices while accepting the remaining advice. Allow at most one challenge per choice, zero rebuttals after the final answer and zero requests for justification. Verify both overrides in AC 7. |

### AC 9. Preserve the .NET contract

Scope pending Q4 is **non-regression only**. If the owner selects adoption, also run AC 1–7 on a .NET community project using Blazor and its starter shell for frontend checks.

**Proof.** Compare both initializer contracts and replay the same business intake on both stacks. Require exactly the five Round 1 topics in Constraint 2, in order, counting reused answers. Fail for additions, omissions or drift between the contracts.

Confirm that .NET retains its own stack choices, optional Nx decision, solution layout and Microsoft tooling handoff. Check roadmap slugs, charters and dependencies. Require a stop after the foundation and team handoff without imposing Node-specific prerequisites.

### AC 10. Reproduce the comparison

1. Start each run in an empty workspace in dev Electron. Record build, provider and model. Open Setup Hub → New Project. Use the Skool-like creator/member platform, B2C, Node/TypeScript and “Recommend for me.”
2. Copy the constraints verbatim from [baseline §1](baseline-findings.md#1-what-i-did). Reuse the [seven answers in §6](baseline-findings.md#6-questions-the-flow-asked-in-order) where applicable. Change only the inputs specified for each variant. Exclude the unrelated HTML request from the third-party interruption in [§5](baseline-findings.md#5-what-i-did-not-reach-and-one-interruption-to-record).
3. Capture decisions before scaffolding. With plan approval, continue through handoff. Retain transcripts, screenshots, effective skills and generated artifacts. Compare the challenge, commodity advice and design guidance separately with [baseline §3](baseline-findings.md#3-where-it-failed). Report downstream checks separately.

### AC 11. Let the subdomain class decide sourcing

The domain model must classify each bounded context **and each capability inside it** as core, supporting or generic, and the class must drive the sourcing discussion. Core builds, supporting builds or outsources, generic adopts.

Fail if Identity is classified generic and the plan still records a self-built login without the user having chosen it against an adopt option. Fail if a capability carries a class and no sourcing consequence. Fail if Billing is treated as one undivided core capability: the fee split, the ledger and the subscription state are core, and card processing, payout rails and tax calculation are generic. A user override is a pass when `.ptah/scope-decisions.md` records it as the user's decision with a reason.

### AC 12. Decide the vendor class before the product

For each generic capability, the vendor class is settled before any product is named or compared. For payments the classes are payment processor and merchant of record; for authentication, library in your own application, self-hosted service and managed service.

Fail if a product comparison appears before a class is chosen, if products from different classes are compared in one table as like for like, or if a class is excluded without a dated source. Fail if a requirement such as "SSO at launch" is presented as a class rather than as a fact that narrows the class.

### AC 13. A timeout never grants consent

Every timed `AskUserQuestion` card places its deferring option first, so that the auto-selection at `ask-user-question.service.ts:255-264` defers rather than agrees.

Fail if any card offers acceptance, build permission, a jurisdiction fact or a vendor-class confirmation as its first option. Fail if the flow scaffolds, or advances past a consequential decision, after a card returned its first option with no user reply. Proof: let one consequential card expire during the replay and record what the flow did next.

### AC 14. Write a decision record that parses

Stage A writes `.ptah/scope-decisions.md` with one `tech-decisions` fenced block per decision, matching the shape proven by `stack-summary.extractor.ts:11`: exactly one block per record, a strict schema that rejects unknown fields, and a size cap.

Fail if the file is absent after discovery completes — the baseline completed discovery and wrote nothing. Fail if a commodity capability is missing from the record, including one nobody discussed: an untouched capability is recorded with status open, not omitted. Fail if a choice contradicts its own `sourcingRule` without `decidedBy: user` and a reason.

### AC 15. Carry the decision into Stage B

Each Stage B skill the flow hands off to — `saas-platform-patterns`, `webhook-architecture`, `resilient-nestjs-patterns`, the frontend pattern skills and `nestjs-backend-patterns` — carries the same short guard: read the record before vendor-specific guidance; if the decision is open, raise it; if the user chose another vendor, keep the pattern and check that vendor's current documentation.

Fail if the guard names a vendor, since it would then age. Fail if any handoff skill in that list lacks it.

### AC 16. Name where the design direction is saved

The accepted visual direction and main journey are saved in the same record as every other
decision, as a `tech-decisions` entry with `capability: "design-direction"`. A skipped design stage
records the same entry with `status: open` and the reason `skipped by user`.

Fail if the design stage runs and leaves nothing on disk, so that AC 5 cannot be checked once the
chat closes. Fail if the direction is written to a second file of its own.

### AC 17. Keep the two skill copies in step

Every skill edited by this task is byte-identical between `plugins/<plugin>/skills/<name>` and `.claude/skills/<name>`, proven by `scripts/validate-skill-mirrors.mjs` running over every mirrored skill **and command** in the Content Manifest workflow.

> Updated to match what shipped. This criterion was written against decision 26, which
> proposed generalizing `validateMirror()` in `scripts/validate-orchestration-skill.ts:219`
> and running it inside `validate-deps`. Decision 33 reversed the location — the gate runs as
> a step in `.github/workflows/content-manifest.yml`, not in `validate-deps` and not in the
> pre-push hook — and decision 45 reversed the scope to cover commands too, as a new
> standalone script rather than the old function. Decision 81 added the self-test step that
> runs ahead of it. Reading the pre-push hook confirms no mirror check there. The stale
> wording of this criterion caused two downstream conditions to be written against a push
> gate that does not exist.

The three files already drifted before this task — `agent-lanes/SKILL.md`, `session-handoff/SKILL.md` and `ptah-surface-authoring/references/ptah-ui.md` — are an explicit, commented allowlist in the script, reported as `Known drift` and not reconciled here. Fail if the check passes while any skill this task edits differs between copies, if a new drift does not fail it, or if an allowlisted file that now matches does not fail it.

## Constraints

1. Electron first. Preserve shared-host compatibility, intake semantics, Nx library boundaries and explicit skill overrides. Never claim an unavailable skill ran.
2. [Shared Round 1](../../../plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md#L9-L17) stays at exactly five questions covering product, customer, core jobs/candidate domains, MVP scope and monetization. Put new challenges and commodity comparisons in Round 2. Any future Round 1 change must update the [.NET initializer](../../../plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md#L42) in lockstep. Preserve the [shared roadmap schema](../../../plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md#L80) under either Q4 option.
3. The user must approve the plan before any product code changes. Accepting advice grants no implementation consent. Stage A remains foundation-only, including theme tokens and a minimal starter shell where applicable. The user reviews AI-team configuration.
4. Use the [dated research](research-report.md) and its [unknowns](research-report.md#unknowns). Label all unverified claims **unverified** if mentioned and exclude them from acceptance requirements. Examples include Stripe Tax return filing, Polar creator payouts, Mollie Connect fees, Paddle's unchecked policy text and Better Auth's NestJS fit. Recheck any quoted price and include its source and date.

## Open questions for the user

1. ~~**How proactive should advice be beyond the required comparisons and challenges?**~~ **Answered 2026-12-21: B.** Recommend on consequential choices such as tenancy and deployment and on every commodity capability; keep routine choices neutral unless asked. A core capability gets neither a question nor advice.
2. ~~**When should design run?**~~ **Answered 2026-12-21: Scope A with Trigger 1.** User-facing frontends only, a proposal by default with a one-reply skip. Headless projects get no design stage in version 1.
3. **How should a fresh eligible workspace select `ui-ux-designer`?** A. Add it by default unless explicitly disabled. B. Add it only with affirmative consent. Both honor explicit disables.
4. **Which .NET scope should ship now?** A. Preserve existing behavior and verify parity only. B. Also adopt AC 1–7 now, including design under Q2 and Q3.

## Out of scope / later

Defer full feature screens, production authentication and billing integrations, vendor procurement and a live pricing catalog. The future extension point for the owner's private SaaS notes is **Round 2 recommendation guidance**. This task creates no placeholder or integration and does not depend on the separate inventory.
