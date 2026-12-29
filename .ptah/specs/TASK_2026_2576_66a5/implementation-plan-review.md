# Review: `implementation-plan.md`

- **Verdict:** REVISE
- **Reviewed-Run:** 2951f2c9-eae3-4f5c-93eb-df0c7202be82
- **Document reviewed:** `.ptah/specs/TASK_2026_2576_66a5/implementation-plan.md`
- **Code & docs verified:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts`, `libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts`, `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts`, `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts`, `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.schema.ts`, `libs/backend/rpc-handlers/src/lib/harness/workspace/harness-workspace-context.service.ts`, `libs/backend/harness-sync/src/lib/state/skill-sync-gate.ts`, `libs/backend/harness-sync/src/lib/gitignore/harness-state-store.ts`, `libs/backend/agent-sdk/src/lib/helpers/plugin-loader.service.ts`, `libs/shared/src/lib/types/stack-profile.types.ts`, `libs/shared/src/lib/constants/stack-profiles.ts`, `libs/shared/src/lib/constants/stack-profiles.spec.ts`, `libs/shared/src/lib/types/rpc/rpc-harness.types.ts`, `libs/frontend/onboarding/src/lib/proposal/new-project-intake.page.ts`, `plugins/ptah-nx-saas/skills/saas-workspace-initializer/{SKILL.md,references/stage-a-workflow.md,references/roadmap-format.md}`, `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md`, `plugins/ptah-dotnet/skills/nx-dotnet-workspace/SKILL.md`, `plugins/ptah-core/skills/ui-ux-designer/SKILL.md`, `plugins/ptah-core/skills/ddd-architecture/SKILL.md`, `scripts/jest.config.ts`, `scripts/generate-content-manifest.js`, `task-description.md`, `task-description-review.md`, `baseline-findings.md`, `research-report.md`

---

## Blocking

### 1. `.NET` `workspaceAdvisor` role is missing from `buildProcedureSteps`, and the inserted `.NET` step splits Round 2
- **Location:** `implementation-plan.md:63, 65-75, 118, 122` (and `harness-constants.ts:230-242`)
- **What is wrong:**
  1. Line 118 adds `workspaceAdvisor?: 'nx-dotnet-workspace'` to `StackSkillSet`, and line 122 promises *"The seed names each optional role only when declared **and** verified."* Yet the 9-step procedure table (lines 65-75) never places `workspaceAdvisor` in any step.
  2. Line 63 says *"Insert the additional .NET workspace question immediately after 2 and renumber dynamically"*, while Step 2 (line 68) already says *"For .NET include the Nx choice once in stack discovery"*, and Step 3 (line 69) starts with *"Within Round 2, inventory MVP jobs..."*. Inserting the `.NET` step after Step 2 both duplicates the Nx instruction and splits Round 2 across Steps 2, 3 (inserted), and 4.
- **Specific fix:** Define the exact `.NET` step placement in `buildProcedureSteps`: remove the duplicate `.NET` Nx clause from Step 2 (or fold the conditional `monorepoDecision === 'ask'` clause directly into the Round 2 step instead of inserting a separate step between Steps 2 and 3), explicitly specify where `workspaceAdvisor` (`nx-dotnet-workspace`) is named when verified (and its plain fallback when absent), and lock the resulting `.NET` step count and ordering in P2.

### 2. Compensating detection is locked as test-only fixtures, and the `.ptah/scope-decisions.md` schema is underspecified for deterministic checking
- **Location:** `implementation-plan.md:20, 146-191, 217, 244, 258`
- **What is wrong:**
  1. **No runnable validator for real runs:** The plan's answer to the owner's main reliability concern is that the host cannot enforce runtime obedience, so `.ptah/scope-decisions.md` provides compensating detection. Yet Batch 7 (line 217) and C2 (line 244) keep the schema checker *"test-only"* inside `scripts/stage-a-contract.spec.ts` against hand-authored samples. Neither Stage A verification (Step 8) nor the manual Electron replays (E1–E4) can run that checker against a real generated workspace.
  2. **Schema ambiguities that prevent a checker from reliably detecting missing or broken rows:**
     - `## Discovery` (lines 149-150) uses unspecified *"Plain Markdown fields Answer, Rationale, optional Decision ID"* with no field grammar or `<question-id>` rules, yet line 187 and C2 expect cross-link checks from Discovery to Decisions.
     - `Decision` (lines 160-167) has no `kind` discriminator (`commodity` vs `challenge` vs `design`), yet forces `directionDecisionId` and `journeyDecisionId` into the same `Decision` type with *"nonempty substantive fields"* (line 187). It never specifies whether `roadmapSlugs`, `unresolved`, or `Option.sources` (particularly for `custom`, which has no vendor URL) may be `[]`, nor defines "inventory order" when a single ID appears in multiple jobs, `challengeIds`, and `Experience`.
     - `Experience` (lines 173-184) does not require `entry`, `success`, `transitions[].from`, and `transitions[].to` to be `screens[].id` values, nor define the exact graph invariant for *"an actionable recovery route back to progress"* (e.g., at least one reachable `failure` edge whose target has a `recovery` edge leading back to a node that reaches `success`).
     - Referential checks are omitted for `### <id>` heading === `Decision.id`, `Model.topologyDecisionId` → `Decisions`, `Model.contexts[].decisionIds` → `Decisions`, and `Experience.transitions[].roadmapSlug` → `.ptah/roadmap.md`.
     - No field or rule represents Constraint 4's **unverified** label inside `Option` or `Decision`.
     - Putting 4+ strict fenced JSON blocks inside a user-facing Markdown file (`AC 7` requires reopening it without chat) increases both human-reading friction and LLM JSON-formatting failure risk without a runtime parser to catch syntax errors.
- **Specific fix:** Extract the validator into a small standalone script (e.g., `scripts/validate-stage-a-artifacts.mjs` or `.ts`) tested by C2 on fixtures AND runnable on real generated workspaces in E1–E4 (and invokable during verification). Close every schema gap above: specify exact `## Discovery` field syntax (or JSON), define `Decision` empty-array rules and design-vs-commodity shape, enforce screen-ID graph invariants and all cross-reference checks, specify the ` ```json ` fence and heading-to-ID match, and add an explicit `unverified` convention.

### 3. Silent removal of `keepSelected` allowlist-union on non-empty workspaces, plus unflagged product-owner decisions
- **Location:** `implementation-plan.md:34, 57, 120, 225, 276-286` (verified against `skill-sync-gate.ts:193-207`, `harness-rpc.handlers.ts:1009-1043, 1111-1114`)
- **What is wrong:**
  1. Line 57 states *"No removal proposed."* Today, `allowlistProfileSkills` calls `skillSyncGate.keepSelected(workspaceRoot, slugs)`, which **unions** the profile's Stage A skills into any existing `'selected'` allowlist. Replacing it with `seedNewProjectDefaults` — which returns `true` without mutation for **any** nonempty selection — silently removes automatic Stage A skill allowlisting whenever a workspace already has even one unrelated skill selected, or when a user switches stack profiles (e.g., Node → `.NET`) on a repeated start. Line 284 acknowledges the break in passing, but it is not flagged as a removal or owner decision.
  2. Two other product-owner scope choices are decided silently rather than surfaced in "Risks and open decisions": (a) whether `.NET` receives the full AC 1–7 guided setup (and 4 mirrored reference files) in this task or is non-regression only (`task-description-review.md` #2 & #6), and (b) replacing plain Markdown in `.ptah/scope-decisions.md` with JSON-in-Markdown blocks.
- **Specific fix:** Either restrict the no-op guard to explicit user selections (`skillSelectionAt` present) and explicit disables (`disabledSkillIds` / `disabledPluginIds`) — or keep unioning required Stage A roles while only gating the new optional `designer` role on fresh workspaces — OR explicitly put the nonempty-workspace removal, `.NET` scope, and `.ptah/scope-decisions.md` format choice in the owner decision list at the top of the plan.

---

## Serious

### 4. Role source-verification conflicts with unchanged `NewProjectPromptContext` / RPC shape, and default seeding ignores `disabledPluginIds`
- **Location:** `implementation-plan.md:104-108, 120, 122` (verified against `harness-rpc.handlers.ts:959-988, 1074-1135, 1168`)
- **What is wrong:**
  1. Line 122 requires verifying bundled source (`ptah-core` / `ptah-dotnet`) and suppressing same-name collisions for the new roles (*"A slug alone cannot establish source"*), while keeping `NewProjectPromptContext` (`availableSkillIds?: readonly string[]`) and `HarnessStartNewProjectResult.plugins.availableSkillIds` unchanged. Today, `harness-rpc.handlers.ts:1126-1134, 1168` passes the single `availableSkillIds` array to both `buildNewProjectSeedPrompt` and the RPC result, and `resolveAvailableSkillIds(workspaceRoot)` does not even take `profile`. Filtering a user's custom `ui-ux-designer` out of `availableSkillIds` alters the public RPC result for unrelated/Other flows; not filtering it leaves `buildNewProjectSeedPrompt` unable to distinguish source.
  2. Line 120 filters `disabledSkillIds` before seeding optional defaults, but does not filter by `disabledPluginIds`: if `ptah-core` is globally disabled, `registerStartNewProject` (`harness-rpc.handlers.ts:1084-1092`) skips enabling `ptah-core`, yet still seeds `ddd-architecture` and `ui-ux-designer` into `enabledSkillSlugs` in `state.json`.
- **Specific fix:** Pass `profile` into availability resolution and explicitly separate (a) `plugins.availableSkillIds` (all active, allowed workspace skills) from (b) the source-verified role slugs supplied to `buildNewProjectSeedPrompt` (or document scoping the collision filter strictly to the active profile's declared optional roles). Before calling `seedNewProjectDefaults`, exclude slugs whose owning bundled plugin is in `disabledPluginIds` as well as slugs in `disabledSkillIds`.

### 5. Incomplete payment disqualifiers and unverified research discipline in Advice Contract and E1/E2
- **Location:** `implementation-plan.md:139-142, 256-257` (verified against `research-report.md:35, 57-64, 132, 146-150` and `task-description.md:24, 39`)
- **What is wrong:**
  1. Line 139 instructs comparing *"Better Auth in the project's database"* for the Node/NestJS/Angular baseline without marking its NestJS/Angular integration as **unverified** (`research-report.md:35, 132`).
  2. Lines 140-142 mention Stripe Managed Payments' Connect incompatibility and tax/dispute flags, but omit the verified **Lemon Squeezy shutdown (2027-03-31, closed to new sign-ups)** disqualifier and **1099 reporting** exposure (`research-report.md:59, 64`).
  3. E1 and E2 (lines 256-257) do not include explicit fail conditions for recommending Stripe Managed Payments for Connect payouts or recommending Lemon Squeezy, nor verify Constraint 4 (unverified claims stay labeled **unverified**; quoted prices include source URL, date, region, and unit).
- **Specific fix:** Add Lemon Squeezy's shutdown and 1099 exposure to the shipped advice contract, mark Better Auth's NestJS/Angular fit as **unverified** in the advice guidance, and add explicit fail checks for both payment disqualifiers and Constraint 4 to E1/E2.

### 6. Document is too terse and code-jargon-heavy for a product owner to approve
- **Location:** `implementation-plan.md:3-13, 15-24, 27, 120-122, 276-287`
- **What is wrong:** This plan goes to a non-coding product owner next, yet:
  - The Summary (lines 3-13) uses telegraphic internal phrasing (*"fresh profile selections"*, *"prior pins"*, *"generic fallbacks"*, *"obvious intake signals"*) and omits the single biggest honesty caveat (code cannot stop an AI from disobeying mid-chat; runtime enforcement is out of scope).
  - Eight single-letter file aliases (`H, R, G, S, I, W, M, D`, line 27) are used across the parity table, contracts, change list, and backward compatibility sections, making them unreadable without jumping back to the key.
  - There is no plain-language estimate of cost/scope (8 batches, ~18 files across 3 libs, 3 plugins, manifest, plus 4+ full manual Electron sessions) and the decisions requiring owner sign-off are buried at the very bottom (lines 276-286).
- **Specific fix:** Add a short, plain-language **Executive summary & decisions for approval** section at the top (no single-letter codes or class names) explaining: (1) what changes for a founder step-by-step, (2) what code guarantees vs what relies on AI compliance + verification, (3) implementation and replay cost, and (4) the exact owner decisions needed before coding starts (Q1, Q2, prototype exception, `.NET` scope, existing-workspace pin policy, and runtime-enforcement boundary). Replace single-letter aliases in prose with short readable names (e.g., `seed-prompt builder`, `.NET initializer`).

---

## Moderate

### 7. Design sequencing does not address UX-to-stack feedback or cold-start aesthetic direction
- **Location:** `implementation-plan.md:8, 68, 71-72, 77`
- **What is wrong:** One design pass after discovery and a provisional domain model is a sound choice for AC 5's ordering, avoiding a compulsory design interview, and keeping Round 1 at five topics. However, the strongest counter-argument — that UX/brand expectations (such as seamless embedded login vs hosted auth redirects, or rich interactive surfaces) can influence Round 2 stack decisions, and proposing visual tokens *cold* when intake contains no reference like "like skool.com" risks late rework in Step 6 — is not answered. Step 77 only allows reopening comparisons *"When scope changes"*, not when a Step 5/6 design adjustment invalidates a stack choice.
- **Specific fix:** Explicitly document the one-pass approach as a deliberate "recommend-first, adjust-if-needed" trade-off for speed, and state that if a Step 5/6 design adjustment contradicts an unsettled Round 2 choice (e.g., auth UX), only that affected decision row is revisited before locking in Step 6.

### 8. `.NET` frontend starter styling vs Microsoft skill handoff is unspecified
- **Location:** `implementation-plan.md:183, 189, 215, 259` (verified against `dotnet-solution-initializer/SKILL.md:94, 103, 147` and `stack-profiles.ts:134-135`)
- **What is wrong:** `DOTNET_PROFILE` offers `aspnetcore-blazor` and `aspnetcore-angular`, and E4 explicitly replays Blazor + Nx. Yet `dotnet-solution-initializer/SKILL.md:103, 147` requires handing Blazor project scaffolding off to Microsoft's external `dotnet-blazor` plugin (which is not in `requiredPlugins`) and forbids running Microsoft execution steps directly. The plan requires wiring approved CSS tokens into `starterStylePath` in Step 8 without explaining how `.NET` applies starter styles after `dotnet-blazor` handoff or degrades if `dotnet-blazor` is not installed.
- **Specific fix:** Specify in Batch 6 how `.NET` frontend projects (Blazor and ASP.NET Core + Angular) apply approved starter tokens after template handoff, and how Stage A records and defers styling when `dotnet-blazor` is unavailable.

### 9. Batch 3 / Batch 4 implicit test coupling, Batch 7 missing dependency & runner commands, and signal-ID drift risk
- **Location:** `implementation-plan.md:126, 217, 238-244, 265-274` (verified against `harness-rpc.handlers.spec.ts:1714, 1766, 1802` and `scripts/jest.config.ts:1-36`)
- **What is wrong:**
  1. All batches are file-disjoint, **but** Batch 3 (`harness-rpc.handlers.spec.ts`) imports `buildNewProjectSeedPrompt` from Batch 4 (`harness-constants.ts`) and asserts literal fallback phrases (`'No preset Stage A skill is installed'`, `'name the bounded contexts directly from the domain model'`). Because Batch 3 does not depend on Batch 4 (lines 269-270), parallel execution can fail Batch 3's specs if Batch 4 changes those strings.
  2. Batch 7 lists dependencies as `5–6` rather than `4–6`. Moreover, `scripts/jest.config.ts` only maps `@ptah-extension/shared` (not `@ptah-extension/rpc-handlers`), so testing signal-ID parity with a copied fixture in `scripts/stage-a-contract.spec.ts` will not catch drift in `harness-constants.ts`.
  3. Neither Batch 7 nor the Test Plan names the exact verification commands `npm run test:scripts` (invisible to `nx run-many -t test`) or `node scripts/generate-content-manifest.js --check`.
- **Specific fix:** Order Batch 4 before Batch 3 (or explicitly pin the shared fallback strings across both batches); list `4–6` as Batch 7's dependencies; either share the 6 signal IDs from `@ptah-extension/shared` or have C1 read them directly from `harness-constants.ts`; name `npm run test:scripts` and `node scripts/generate-content-manifest.js --check` in Batch 7.

### 10. Missing turn-budget check in E1/E2 and ambiguous Foundation auth-stub trigger for adopted in-DB auth libraries
- **Location:** `implementation-plan.md:52, 77, 256-258` (verified against `stage-a-workflow.md:80`)
- **What is wrong:**
  1. E1/E2 verify *"no repeated defense"* and single-bundle acceptance, but define no upper bound on discovery/design turns to prevent setup from turning into a multi-turn interrogation (`task-description.md:15, 28`).
  2. `stage-a-workflow.md:80` currently scaffolds `libs/shared/infrastructure/auth` only for *"External auth provider OR SSO required day one."* Row 22 (line 52) says *"adopted library integration deferred"* without stating whether adopting an in-DB auth library (e.g., Better Auth) triggers the `libs/shared/infrastructure/auth` interface stub in Foundation or defers the entire auth library to Stage B.
- **Specific fix:** Add concrete turn bounds to E1/E2 (at most 1 challenge per weak choice, 0 follow-up rebuttals after an override, and 1 turn to accept or skip design). Explicitly update `stage-a-workflow.md:80` in Batch 5 so the Foundation trigger unambiguously covers (or explicitly defers) adopted in-DB auth libraries.

---

## Minor

### 11. `ddd-architecture/SKILL.md` lines 14 and 39 also need updates alongside line 26
- **Location:** `implementation-plan.md:214` (verified against `plugins/ptah-core/skills/ddd-architecture/SKILL.md:14, 26, 39`)
- **What is wrong:** Clarifying only line 26 (*"Will multiple teams work on different parts?"*) leaves line 39 (*"Multiple teams | Bounded contexts, even when the rest of the score is low."*) open to the same misinference from "microservices," and line 14 still references only `saas-workspace-initializer`, omitting `dotnet-solution-initializer`.
- **Specific fix:** Update lines 14, 26, and 39 together in Batch 5.

### 12. Minor line-range citation and type-widening nits
- **Location:** `implementation-plan.md:19, 33, 90`
- **What is wrong:** Lines 19 and 33 cite `harness-rpc.handlers.ts` ending at line 1160, whereas `registerStartNewProject`'s return object extends to line 1171. Line 90 narrows `workspaceAdvisor` to `'nx-dotnet-workspace'` instead of `string`, unlike `initializer` and `architect`.
- **Specific fix:** Update the line reference to `1061–1171` (or `1126–1171`), and consider widening `workspaceAdvisor?: string` for future stack profiles.

---

## Verification checklist (11 review criteria)

1. **Three owner requests:** All three have concrete mechanisms (signal matcher + Round 2 challenge rule + `ddd-architecture` fix; Round 2 commodity inventory + 3-way comparison + auth default replacement; `ui-ux-designer` role + Stage A mode + starter CSS tokens + roadmap links). Gaps in payment disqualifiers and runtime validation are logged in Findings #2 and #5.
2. **Reliability argument:** Verified accurate against `harness-constants.ts:178–269, 288–309` and `harness-rpc.handlers.ts:1126–1171` — the host only returns numbered seed text and prepares the handoff, with no post-handoff turn/tool interlock. Compensating detection falls short because the checker is test-only (Finding #2).
3. **Code claims:** Verified accurate on `buildProcedureSteps` (6 Node / 7 .NET steps, independent domain fallback), `StackSkillSet` (3 fields today), `collectProfileSkillSlugs`, `allowlistProfileSkills`, `SkillSyncGate.keepSelected` (`skill-sync-gate.ts:193–207` unions slugs and leaves `'all'` untouched — confirming 3 slugs is a fresh-workspace effect, not a universal cap), and the `NewProjectIntake.platform` comment-vs-form mismatch (`rpc-harness.types.ts:502–506` vs `new-project-intake.page.ts:423`). Issues with `seedNewProjectDefaults`, `resolveAvailableSkillIds`, and `disabledPluginIds` are logged in Findings #3 and #4.
4. **Design sequencing:** Stated reason is mostly sound; unanswered UX-to-stack feedback and cold-start visual proposal trade-off logged in Finding #7.
5. **`.NET` path:** Keeping Round 1 at 5 topics holds, and localizing the 4 shared references fixes two real pre-existing bugs in `dotnet-solution-initializer/SKILL.md:42, 80, 154`. Remaining breaks (`workspaceAdvisor` placement, split Round 2, Blazor styling handoff, unflagged `.NET` scope decision) are logged in Findings #1, #3, and #8.
6. **Contracts & types:** `StackSkillSet` additive optional fields are backward compatible; `NewProjectIntake.platform` omission and explicit forms are both preserved byte-identically on the wire; no undeclared Nx library boundary crossings exist. `NewProjectPromptContext` vs source verification conflict is logged in Finding #4.
7. **Generated artifacts:** Schema is not yet precise enough for deterministic checking; all gaps logged in Finding #2.
8. **Parity:** All 6 (+1 .NET) steps of `buildProcedureSteps` and all Stage A contract sections are inventoried; silent removal of `keepSelected` union on nonempty workspaces and auth-stub ambiguity are logged in Findings #3 and #10.
9. **Test plan honesty:** Cleanly separates deterministic unit/fixture tests (S1, G1, R1–R2, P1–P3, C1–C2, F1) from manual Electron replays (E1–E4) with no flaky LLM assertions in CI. Missing runnable artifact validator, `npm run test:scripts` command, payment/Constraint 4 fail checks, and turn budget are logged in Findings #2, #5, #9, and #10.
10. **Batches:** Strictly file-disjoint; Batch 3/4 prompt-string coupling and Batch 7's missing Batch 4 dependency are logged in Finding #9.
11. **Readability for the owner:** Too terse and jargon-heavy for a non-technical owner; logged in Finding #6.

---

## What the plan gets right

- **Honest architectural boundary on enforcement:** Accurately proves from `harness-constants.ts` and `harness-rpc.handlers.ts` that the host only guarantees seed-prompt text and skill availability, refusing to overpromise runtime enforcement without a cross-adapter approval mechanism.
- **Root-cause accuracy on skills and `.NET` drift:** Correctly verifies `SkillSyncGate.keepSelected` union behavior, catches the mock `sourceId` bug in `harness-rpc.handlers.spec.ts:84–104`, catches the `rpc-harness.types.ts:502` vs `new-project-intake.page.ts:423` platform-payload reality, and catches the broken `dotnet-solution-initializer/SKILL.md:42, 80, 154` cross-plugin links.
- **Preserves existing contracts and boundaries:** Keeps the 5-input intake form, `NewProjectIntake` wire compatibility, adapter neutrality, foundation-only Stage A, separate approvals (advice acceptance vs foundation scaffold vs AI-team apply), and `content-manifest.json` regeneration.
- **Fixes real instruction conflicts:** Resolves the silent built-in JWT default (`stage-a-workflow.md:29`), isolates a narrow Stage A mode in `ui-ux-designer/SKILL.md` so ordinary feature tasks keep Gate 1.7 / prototypes intact, and moves AI-team proposal before the initializer's terminal stop.
- **Disciplined test separation:** Never puts non-deterministic LLM assertions into CI; isolates deterministic host/prompt/contract checks from recorded dev Electron replays.

---

## Plain-language summary of the proposal (comprehension check)

This plan keeps Ptah's existing five-field New Project form and two-round discovery chat, without adding new UI controls or making setup a long interview. When a founder submits the form, Ptah scans for a small set of risky architecture phrases (such as building custom login or starting with microservices), enables the right bundled skills—now adding the UI/UX designer for fresh workspaces—and sends an ordered seed prompt to the AI agent. During discovery, the AI treats business goals as facts but treats proposed technical solutions as preferences, challenging each weak choice once with concrete trade-offs and comparing custom-built, open-source, and managed options for every commodity feature in scope (including auth, member payments, and creator payouts). After discovery and a provisional domain model, front-end projects run one lightweight UI/UX design pass that proposes a visual direction, styling tokens, and a primary user journey including failure recovery and accessibility, rather than building a full clickable prototype. The AI then presents all open recommendations together so the founder can accept the whole bundle in one step or override specific choices (without being forced to justify overrides), records the final decisions in `.ptah/scope-decisions.md`, and drafts `.ptah/roadmap.md` linking those decisions and journeys to later work. Only after separate foundation approval does the AI scaffold the minimal starter, apply the approved styles to the starter web app, verify the build, propose an AI development team for review, and stop before building product features. The `.NET` setup flow keeps its existing five business questions and Microsoft tooling handoffs, while gaining local copies of the shared guidance files so it no longer breaks when the Node/SaaS plugin is absent. Because Ptah only controls the initial prompt and cannot block what the AI does mid-conversation, automated tests verify prompt generation, skill selection, and sample schemas, while four manual Electron runs verify that the AI actually gives good advice and styles the starter app.
