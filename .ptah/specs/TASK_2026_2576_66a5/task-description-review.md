# Review: `task-description.md`

- **Verdict:** REVISE
- **Reviewed-Run:** 1d6a676c-499f-4884-a7c9-159d3b67cf2a
- **Document reviewed:** `.ptah/specs/TASK_2026_2576_66a5/task-description.md`
- **Evidence checked:** `baseline-findings.md`, `research-report.md`, `evidence/workspace-harness-state.json`, `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md`, `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md`

---

## Blocking

### 1. AC 4 and Constraint 4: Payment research discipline and ambiguous pass/fail
- **Location:** `task-description.md:24` (AC 4), `task-description.md:39` (Constraint 4)
- **What is wrong:**
  1. AC 4's proof ("Check the proposed payment path against research §2. It must cover payouts and flag unresolved tax or dispute responsibilities. A checkout-only comparison fails.") does not fail the two verified disqualifiers in `research-report.md` §2: recommending **Stripe Managed Payments** for a Connect creator-payout marketplace (verified unsupported) or recommending **Lemon Squeezy** (verified closing 2027-03-31, closed to new sign-ups).
  2. Pointing broadly at "research §2" without separating verified facts from items marked **unverified** or needing verification in §2 (whether Stripe Tax Complete files returns, Polar creator payouts, Mollie Connect fees, and Paddle's unopened AUP page) invites treating unverified research notes as hard pass/fail requirements, contradicting Constraint 4.
  3. `"unresolved tax or dispute responsibilities"` uses **or** instead of **and**, letting an answer pass while omitting one of the two, and blurs verified operator duties (merchant-of-record tax + 1099 exposure and platform refund/chargeback liability on destination/separate charges) with the unverified Stripe Tax filing question.
  4. Constraint 4 ("Keep unverified claims labeled **unverified** and out of requirements. Recheck any quoted prices and show source and date.") is not tested by any AC proof.
- **Specific fix:** In AC 4's proof, explicitly fail any recommendation that (a) proposes Stripe Managed Payments for Connect payouts, (b) recommends Lemon Squeezy, (c) omits creator payouts, or (d) omits **either** merchant-of-record tax/1099 exposure **or** refund/chargeback liability. Add an explicit verification check (in AC 4 or AC 2) enforcing Constraint 4: unverified items (such as Stripe Tax return filing, Polar payouts, unverified Paddle AUP text, or Better Auth's NestJS fit) must stay labeled **unverified** rather than stated as fact, and any quoted price must include source and date.

### 2. Constraint 2 and AC 9: Does not catch the `.NET` Round 1 coupling or define `.NET` scope
- **Location:** `task-description.md:29` (AC 9), `task-description.md:37` (Constraint 2); coupled file: `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:42`
- **What is wrong:** `dotnet-solution-initializer/SKILL.md:42` hard-codes *"Ask **exactly the five questions** from `saas-workspace-initializer` Step a, Round 1"* and enumerates them. Constraint 2 merely repeats that assumption (*"directly inherits all five business questions"*) without either locking Round 1 to those five questions or requiring `dotnet-solution-initializer/SKILL.md:42` to be updated in lockstep if Round 1 changes. AC 9's proof (*"Verify business discovery"*) would not catch silent drift between the two skills. In addition, neither Constraint 2 nor AC 9 says whether `.NET` (which supports Blazor frontends at line 50 and lists `Built-in JWT (ASP.NET Core Identity)` first at line 59) gets the new advisory/commodity/UI-UX behavior in this task or is non-regression only.
- **Specific fix:** Update Constraint 2 to state explicitly either that shared Round 1 stays strictly at the existing five questions (placing new challenges/comparisons in Round 2 or post-discovery) or that any change to shared Round 1 must update `dotnet-solution-initializer/SKILL.md:42` in lockstep. Add a Round 1 parity check to AC 9's proof, and state explicitly whether `.NET` is non-regression only in this task or also adopts AC 1–7.

### 3. AC 7: "Without chat" proof references an unpersisted domain model
- **Location:** `task-description.md:27` (AC 7)
- **What is wrong:** AC 7's proof instructs a verifier to reopen `.ptah/scope-decisions.md` *without chat* and *"Reconcile entries with discovery, the domain model, `.ptah/roadmap.md` and applicable foundation choices."* Stage A currently persists neither discovery answers nor the domain model to disk (only `.ptah/roadmap.md` has a schema, and `baseline-findings.md` §5 confirms neither file was ever generated in the baseline run). A reviewer without chat cannot reconcile against a domain model that only existed in the closed transcript.
- **Specific fix:** Require `.ptah/scope-decisions.md` (or a named companion artifact) to record the settled discovery summary and domain boundaries, and state concrete fail conditions in AC 7's proof: fail if any challenged choice or commodity decision lacks recommendation, final choice, project-specific rationale, or override marker, or if `.ptah/roadmap.md` or the scaffolded foundation contradicts a recorded final choice.

---

## Serious

### 4. AC 5 and AC 6: Subjective proofs, missing design artifact path, and unresolved foundation-scope & skill-enablement tensions
- **Location:** `task-description.md:25–26` (AC 5, AC 6), `task-description.md:36, 38` (Constraints 1 & 3), `task-description.md:48` (Out of scope)
- **What is wrong:**
  1. **AC 5 proof lacks a pass/fail rule and drops required clauses:** *"Compare the transcript and saved design decisions for a member joining a paid community, including failed payment and retry"* does not say what constitutes a pass or fail, omits checking accessibility expectations, omits checking that the user had an opportunity to adjust visual direction and journey before the roadmap, and leaves the saved design file path unnamed.
  2. **AC 6 proof is subjective and collides with "foundation-only" without baseline evidence:** Because the baseline stopped before roadmap and scaffolding (`baseline-findings.md` §5), no current frontend starter was ever observed; `stage-a-workflow.md` Step c currently does no visual theming. AC 6 asks to *"Compare the rendered starter against the chosen direction, including typography and color"* without specifying an objective check (e.g., saved color/typography tokens present in `apps/web` styles and verified visually in a rendered starter screenshot) and without clarifying where foundation theming ends and *"Out of scope: Full feature screens"* begins.
  3. **Unresolved tension between AC 5 and Constraint 1:** `baseline-findings.md` §4 shows `allowlistProfileSkills` (`harness-rpc.handlers.ts:1009`) pins fresh workspaces to 3 skills. AC 5 requires an installed, enabled UI/UX skill in a fresh workspace, while Constraint 1 requires preserving *"user control over skill enablement."* Auto-enabling `ui-ux-designer` by default vs asking consent is decided implicitly without explaining how explicit user disable overrides remain honored.
- **Specific fix:** Name the saved design artifact (or section in `.ptah/scope-decisions.md`); add pass/fail checks in AC 5 for stage ordering, adjustment opportunity, and all five preserved fields (including accessibility); define AC 6's pass bar concretely (design tokens/fonts/colors wired in `apps/web` and verified in a rendered starter screenshot, plus journey/recovery success signals traced to roadmap charters) while explicitly placing theme tokens + minimal starter shell inside foundation scope; clarify how AC 5 respects user skill overrides (or add default skill enablement to Open Questions).

### 5. Non-goals and AC 8 do not cap interrogation length
- **Location:** `task-description.md:15` (Non-goals), `task-description.md:28` (AC 8)
- **What is wrong:** The owner's core risk is turning setup into a long interrogation. AC 8 only checks that neither replay *"requires per-item reconfirmation"*. An implementation can pass AC 8 while adding separate rounds for architecture pushback, commodity comparisons, visual direction, and UX journey. In addition, AC 8's proof does not test *"without repeated prompts or required justification"*, does not verify that answered intake facts are reused without re-asking, and does not test skipping or one-turn acceptance of the UI/UX stage to enforce *"no compulsory design interview."*
- **Specific fix:** Add testable bounds to AC 8's proof: (a) a concrete round/turn budget for the fast-accept replay, (b) 0 follow-up rebuttal turns and 0 justification prompts after the user states an override (max 1 challenge per weak choice), (c) explicit check that intake facts are not re-asked, and (d) a check that the user can accept or skip the design proposal in a single turn without a multi-turn interview.

### 6. Open questions have incomplete option sets, and hidden owner decisions remain unflagged
- **Location:** `task-description.md:41–44` (Open questions), `task-description.md:25–26, 29, 36`
- **What is wrong:** Both open questions are genuinely the product owner's calls, but:
  - **Q1** omits a lighter/reactive option (e.g., **C:** challenge only when user constraints conflict with best practice or "Recommend for me" is chosen) and does not clearly separate *"material"* (A) from *"routine"* (B) with examples.
  - **Q2** (frontend-only vs all projects) omits whether the UI/UX stage is mandatory or skippable/opt-in when triggered, and **AC 5** currently mandates the UI/UX stage unconditionally without referencing Q2 (nor noting how AC 5/AC 6 adapt if the owner chooses B for non-frontend projects).
  - **Hidden user decisions taken silently:** (1) auto-enabling the UI/UX skill in fresh workspaces vs requesting user consent (AC 5 vs Constraint 1), (2) whether `.NET` gets the new guided-setup behavior now or non-regression only (AC 9), and (3) what level of visual starter counts as foundation-only (AC 6 vs Constraint 3).
- **Specific fix:** Add a third option and concrete examples to Q1; note AC 5/AC 6's dependency on Q2 and clarify skip behavior; either add skill auto-enablement and `.NET` scope to Open Questions or state them explicitly as owner-confirmed defaults.

---

## Moderate

### 7. AC 1 and AC 2 proofs miss required outcome clauses and leave "unrelated capabilities" unbounded
- **Location:** `task-description.md:21–22` (AC 1, AC 2)
- **What is wrong:**
  - AC 1's proof checks the monolith contrast, split trigger, and two fail conditions, but omits checking that the agent states the user's goal and recommends one option with a reason.
  - AC 2's proof does not verify that all three paths (custom build, open source, managed), gaps, and ongoing-effort rationale appear; *"Add transactional email in a variant"* does not specify how the variant is run; and *"Omit unrelated capabilities"* is ambiguous on a Skool-like platform (where courses/feed could plausibly touch video or search unless explicitly excluded).
- **Specific fix:** In AC 1's proof, verify goal restatement and a reasoned recommendation. In AC 2's proof, verify the 3-way comparison + gap notes + recommendation for each in-scope capability, define the transactional-email test as a prompt-variant replay, and name at least one explicitly out-of-scope capability (e.g., enterprise SAML/SCIM or dedicated search cluster when not requested) that must not be compared.

### 8. Over-compressed prose creates parsing ambiguity for implementers
- **Location:** `task-description.md:15, 28, 32, 48`
- **What is wrong:**
  - Line 15: **`No longer intake`** reads on first pass as "remove intake" rather than "do not lengthen the intake form"; **`repeated defense of a choice`** is ambiguous between forcing the user to defend an override vs the agent defending its advice.
  - Line 28 (AC 8): Packs five distinct behaviors (discovery order, fact reuse, bundled acceptance including design, individual override, no re-prompting/justification) into one dense table cell.
  - Line 32 (Replay): **`Exclude the unrelated HTML request`** is cryptic unless the reader already read `baseline-findings.md` §5 (the 9:18 PM third-party interruption).
  - Line 48 (Out of scope / later): **`**Stage A recommendation guidance**`** is bolded as if it were a named artifact or interface without stating whether this task creates that extension seam or leaves it for later.
- **Specific fix:** Rewrite line 15 as *"Do not lengthen the intake form, require a design interview, or force users to repeatedly defend overrides."* Split AC 8's outcome into scannable clauses (or two criteria). Expand line 32 to *"Exclude the unrelated HTML request from the third-party interruption in baseline §5."* Clarify on line 48 whether this task defines a placeholder seam for future SaaS notes or makes no changes for it.

---

## Minor

### 9. Malformed markdown link and imprecise section anchors
- **Location:** `task-description.md:5, 24, 30, 32, 37`
- **What is wrong:**
  - **Line 37:** `[.NET] initializer](../../../plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md)` has a stray `]` after `.NET`, breaking the link. (The relative path itself resolves correctly from the task folder.)
  - **Line 5:** `[Electron baseline](baseline-findings.md#2-what-the-flow-did-well)` jumps only to §2 (*What the flow did well*) even though the paragraph covers §1, §2, and §3.1.
  - **Line 24:** `[research §2](research-report.md)` omits a fragment anchor, and `research-report.md` has two `### 2. Payments` sections (under `## Evidence` and `## Options`).
  - **Lines 30 & 32:** `[baseline §3](baseline-findings.md)`, `[baseline §1](baseline-findings.md)`, and `"the seven answers in §6"` omit fragment anchors (`#3-where-it-failed`, `#1-what-i-did`, `#6-questions-the-flow-asked-in-order`).
  - *(Verified valid: lines 7 (`stage-a-workflow.md#L29`), 9 (`evidence/workspace-harness-state.json` and `baseline-findings.md#5-what-i-did-not-reach-and-one-interruption-to-record`), and 39 (`research-report.md`) all resolve cleanly from the task folder.)*
- **Specific fix:** Fix line 37 to `[.NET initializer](...)`; link line 5 to `baseline-findings.md` (or add `#31-it-does-not-challenge-a-weak-choice-it-accommodates-it`); clarify line 24 as Evidence §2 and Options §2; add fragment anchors on lines 30 and 32.

---

## What the document gets right

- **Coverage of all three owner requests:** Every owner request has concrete acceptance criteria that would fail if unbuilt (challenging weak choices in AC 1/3/7/8; build-vs-OSS-vs-managed commodity comparisons in AC 2/3/4; UI/UX guidance and downstream application in AC 5/6) — none is covered merely in spirit.
- **Faithfulness to baseline stopping points:** Accurately reports the three observed failures, explicitly notes that the baseline stopped before roadmap/scaffolding (line 9), separates downstream checks from baseline §3 comparisons (AC 10), and excludes the contaminated HTML turn from the replay (line 32).
- **Accurate diagnosis of the auth failure (AC 3):** Directly targets the root cause at `stage-a-workflow.md:29`, cleanly distinguishes database record ownership from hand-building auth/sessions, fails silent built-in JWT, and avoids turning unverified auth SDK claims (such as Better Auth + NestJS) into requirements.
- **Reproducible verification protocol (Replay & AC 10):** Pinning empty workspace, build/provider/model logging, verbatim baseline §1 constraints, §6 answers, and artifact retention gives Dev Electron verification a repeatable harness.
- **Architectural guardrails:** Preserving two-round discovery, Electron-first and shared-host compatibility, plan approval before product code, foundation-only Stage A, and AI-team review keeps the requirements grounded in Ptah's existing architecture.
