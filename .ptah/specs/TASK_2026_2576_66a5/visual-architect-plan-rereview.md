# Focused re-review of the visual architect plan

Reviewed-Run: subagent:none

**Not safe to implement as version 1 yet.** One Blocking defect remains unfixed (the v2 decision-record grammar in §10.2 contradicts both v1 and itself, and copies a single-block parser rule that rejects multi-decision files), one Blocking defect is only partly fixed (§7's timeout mitigation still has internal contradictions and no stop-turn rule against silent auto-resolution on timeout or undelivered webview), and the new §9.4/§9.5 sections contradict each other on v1 scope and wire the mirror gate into an Electron-only target that skips skill edits.

---

## Part 1 — Status of the three Blocking findings

### 1. Timeout can grant consent — **PARTLY FIXED**

> "The first option of every timed card is the deferring one. ... A consequential question is never satisfied by the default. ... These three rules need no host change, which keeps them inside version 1." (`visual-architect-plan.md:435-446`)

**Code verification (`libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts`):**
- Line 29 sets `ASK_USER_QUESTION_IDLE_TIMEOUT_MS = 5 * 60 * 1000`.
- Lines 197–226 and 255–264 resolve idle timeouts with `this.recommendedAnswers(questions)`, which unconditionally maps each question to `q.options?.[0]?.label`.
- Lines 115–125 and 273–282 add a **second** silent path: if `webviewManager.sendMessage` returns `delivered === false`, `autoPickRecommended` resolves immediately with `q.options?.[0]?.label` without even broadcasting `ASK_USER_QUESTION_AUTO_RESOLVED`.
- Lines 156–162 return `{ behavior: 'allow', updatedInput: { ...input, answers: response.answers } }` identically for human clicks, idle timeouts, and undelivered webviews. **The agent receives nothing that distinguishes an auto-resolved answer from a real one** (`ASK_USER_QUESTION_AUTO_RESOLVED` is broadcast only to `'ptah.main'`).

**Does putting the deferring option first work?** Mechanically, yes — `recommendedAnswers` picks `options?.[0]?.label`, so a deferring first option turns timeout and non-delivery into deferral rather than approval, *provided* the agent reliably writes the deferring option first.

**Remaining gaps:**
- **Blocking — §7.3 contradicts §7.2 Rule 2 and still puts approving labels first (`visual-architect-plan.md:453-460`).** Lines 453, 457, and 458 list *"confirm the product description"*, *"accept all recommendations, change some, or read the page first"*, and *"build the foundation now, or stop here"* with the affirmative choice first. Line 460 then says *"The last two carry rule 2: a defaulted answer on either one is not an answer"*, contradicting §7.2 Rule 2 (`:439-441`), which covers four categories (jurisdiction/tax facts, vendor-class confirmation, accept-all, and build permission).
- **Serious — No stop-turn rule on defer/non-delivery and unacknowledged prompt-only enforcement (`visual-architect-plan.md:433-446`, `ask-user-question.service.ts:115-125,251-252`).** Because the agent cannot tell timeout or `!delivered` from a human clicking option 0, re-asking immediately on option 0 would spin in a tight loop if the webview is undelivered. §7.2 must require the agent to **end its turn and wait for a normal user message** whenever a blocking/consent card returns its deferring first option, explicitly override the SDK/tool habit of putting `(Recommended)` first (`:251-252`), and note in §11 that timeout safety in v1 rests on prompt compliance rather than host provenance (until host-level `autoResolved` provenance or `behavior: 'deny'` on consent timeouts is added post-v1).

### 2. Two incompatible decision-record grammars — **NOT FIXED**

> "`# Scope decisions v2`. The headings, the ordering rules and the `<details>` mechanics are unchanged. What changes is the content of the Decision record's JSON object, which gains the sourcing fields. ... Version 2 keeps every v1 rule the earlier plan states..." (`visual-architect-plan.md:698-700,740`)

**Precedent verification (`libs/backend/agent-generation/src/lib/services/wizard/stack-summary.extractor.ts:4-11,18,30-33`):**
- Lines 4–11 (`z.strictObject` + `` /```stack-summary\s*\r?\n([\s\S]*?)\r?\n```/g ``), line 18 (conservative fallback for older runs), and lines 30–33 (`blocks.length !== 1 || blocks[0][1].length > 16_000`) exist exactly as cited.

**Why it is NOT FIXED (three breaking incompatibilities):**
- **Blocking — Copying `blocks.length !== 1` breaks every multi-decision file (`visual-architect-plan.md:753-761`).** `stack-summary.extractor.ts:30` expects one summary block per phase file. In `.ptah/scope-decisions.md`, each `### <id>` decision carries its own ```` ```tech-decisions ```` block (`:704-737`). Enforcing "Exactly one block, or warn" (`:760`) rejects any project with two or more decisions. Likewise, extracting by regex "without parsing Markdown structure" (`:753`) cannot validate v1's required `##` heading order, four visible lines, `### <id>` match, or `## Discovery` sections (`implementation-plan.md:189-193`).
- **Blocking — v2 does NOT keep v1's rules and contradicts itself on the same page (`visual-architect-plan.md:698-790` vs `implementation-plan.md:189-242`).**
  - `implementation-plan.md:189` mandates literal ```` ```json ```` and literal `<details>` lines; §10.2 switches to ```` ```tech-decisions ```` and makes `<details>` "purely cosmetic" (`:753-754,763-765`) while claiming `<details>` mechanics are unchanged (`:698`). It also leaves the fence name for `Scope inventory`, `Domain and layout`, and `UI/UX` unspecified.
  - Under `z.strictObject`, the §10.2 JSON example (`:717-734`) omits required v1 `Decision` fields (`goal`, `userReason`, `foundationEffect`, `roadmapSlugs`, `unresolved`, `preference`, `tradeoff`, `alternative`, `revisitWhen`, `kind`, `comparison`) and renames `Source.checked` (`implementation-plan.md:202`) to `checkedAt` plus `claim`.
  - The field table (`:767-780`) contradicts the JSON example directly above it: the example has `id`, `answerKind`, and `sources` array, whereas the table defines `capability` (an 11-value closed enum that cannot express separate `card-processing` vs `creator-payouts` or `design-direction`), `choice`, `reason` (duplicating visible lines forbidden by `implementation-plan.md:192`), and leftover table-grammar prose (`"The second table"` at `:777`, and `:788-790` still defending Markdown tables over YAML).
- **Serious — Unresolved rule conflicts (`visual-architect-plan.md:772,777,785-786`).** `:772` requires a user reason for overrides, contradicting `:95` and `implementation-plan.md:247` ("Never require a user reason"). `:777` permits zero sources unconditionally, contradicting `implementation-plan.md:248`. `:785-786` still claims the section 11 checker verifies `decidedBy: user` against the transcript, though `implementation-plan.md:253-275`'s CLI receives no transcript.

### 3. Implementation boundary inverted — **PARTLY FIXED**

> "`ddd-architecture` is the `domain` slug of every stack profile and is one of the three skills a new workspace actually receives. The boundary is drawn by **which skill a new workspace loads**, not by audit item number." (`visual-architect-plan.md:648-650`)

**Code verification:**
- `libs/shared/src/lib/types/stack-profile.types.ts:114-122` and `libs/shared/src/lib/constants/stack-profiles.ts:59-65,120-126,186-192` already define **five** required `StackSkillSet` slots (`initializer`, `architect`, `domain`, `design`, `surface`) across `node-ts`, `dotnet`, and `python` (uncommitted edits in this worktree).
- `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1009-1018` (`collectProfileSkillSlugs`) returns all **five** slugs for a resolved profile, and `[]` when `profile === null` (`platform === 'other'`, where `:1099` also skips auto-enabling `ptah-core`).
- `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:219-239` (`buildProcedureSteps`) gates `initializer`, `architect`, `domain`, and `design`, but does not yet gate `surface` (`ptah-surface-authoring`).

**What is fixed vs. still wrong:**
- Moving `ddd-architecture` (`repository-pattern.md:222-224`) into v1 and replacing Decision 20's audit numbers with file paths fixes the original inversion.
- **Serious — Boundary table contradicts §9.4 and is incomplete (`visual-architect-plan.md:597-617,632,649-662`).**
  - `:649` says "three skills" instead of five.
  - `:655` attributes `.env` keys (`workspace-setup.md:189,194`) to `saas-workspace-initializer`; that file lives in `plugins/ptah-nx-saas/skills/nx-workspace-architect/references/workspace-setup.md:189,194`.
  - The v1 table (`:652-657`) omits `nx-workspace-architect` (needed for both `.env` keys and the Round 2a input change at `:240-242`), `stage-a-workflow.md:79-85` (Prisma/ZenStack foundation triggers in `saas-workspace-initializer`), `.NET` on-path skills (`dotnet-solution-initializer`, `dotnet-solution-architect`), `harness-constants.ts` gating of `surface`, and the `platform: 'other'` `[]` gap.
  - `:659-661` defers `nestjs-backend-patterns` and `resilient-nestjs-patterns` as unloaded Stage B skills, directly contradicting §9.4 (`:597-616`) and §9.5 (`:632`), which put Stage B guard edits into v1.

---

## Part 2 — Review of newly added sections

### Section 0 (`visual-architect-plan.md:17-45`)
- **Moderate — Scope drift against the rest of the document.** The v1 table (`:25-32`) omits §9.4's Stage B guard edits and §9.5's mirror-check script, and assumes `StackSkillSet`/`collectProfileSkillSlugs` alone deliver `design`/`surface` (missing `harness-constants.ts:219-239` gating of `surface` and `platform: 'other'` returning `[]`). Meanwhile, the intro (`:10,12`), §12 (`:889,892` — V2 and V5 still marked open), and §13 (`:900-906` — budgets the two deferred host batches alongside v1 while omitting the v2 record parser/checker, Stage B guards, and mirror gate) are out of sync with §0. The two deferred host items (`:34-44`) are accurately bounded.

### Sections 3.2–3.5 (`visual-architect-plan.md:136-267`)
- **Evidence quotes verified:** `evidence/raw/transcript-live-01.txt:37-43` (starts at line 37, not 38) matches §3.2 (`:149-152`). `evidence/raw/transcript-live-01.txt:69-79` matches §3.3 (`:167-171`), with minor quote compression of `Subscription` and omission of line 79's "anti-corruption adapter" note. The post-review correction at `:177-182` fixes the earlier event-order error.
- **Minor — Inaccurate grep claim (`visual-architect-plan.md:157-160`).** Searching `plugins/ptah-core/skills/ddd-architecture/` (case-insensitive) for `generic|supporting|subdomain` returns **zero** hits, not one (`references/layer-layout.md:8` reads `# Core domain logic`, which matches `core domain`). The conclusion — that `ddd-architecture` has no subdomain classification taxonomy — is true.
- **Moderate — Unresolved Round 2 split issues (`visual-architect-plan.md:216-217,244-247,263-266`).**
  - `:216` claims API selects Stage B skills; `stage-a-workflow.md:21-25` maps only Frontend (Angular/React) to Stage B skills.
  - `:217` blames question ordering for `repository-pattern.md:224`, which is a static file example.
  - `:244-247` still cites `implementation-plan.md` "§53" (line 53) and claims splitting Round 2 keeps the submission budget intact, though the flow now requires separate submissions for Discovery confirmation, Round 2a, step-2 facts, Stage 3 visual reply, UI/UX, and build approval.
  - `:263-266`'s stopping rule still forces a "cheapest to change" vendor recommendation when a step-2 fact is unknown; for eligibility-gating facts (country, payee regions), leave vendor selection open instead of recommending an ineligible vendor.

### Section 4, "When publishing fails" (`visual-architect-plan.md:288-306`)
- **Mostly solid.** The failure causes (`:291-292`) match `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tool-handlers.ts:22-44`, and the consent invariant (`:303-305`) is clear.
- **Minor — Fallback table gaps (`visual-architect-plan.md:296-302`).** `artifact-tool-handlers.ts:23-26,40,81` also returns `INVALID_INPUT`, `INVALID_PATH`, `NOT_FOUND`, and unexpected host errors, and `:41-42` collapses missing `sessionId` and missing `workspaceRoot` into one error (label the row "No session or workspace root" and retry once on input/path error before falling back). When falling back to `.ptah/design/<stage>.md` (`:298-299`), specify that choices must still be collected via chat/`AskUserQuestion` (deferring option first) because `.md` has no interactive controls, and note `.ptah/design/` alongside `implementation-plan.md:179`'s two-document rule.

### Sections 9.4 and 9.5 (`visual-architect-plan.md:571-666`)
- **Serious — False claim that all §9.1 offenders are Stage B skills (`visual-architect-plan.md:585`).** Items 1 (`ddd-architecture/references/repository-pattern.md:224`), 2 (`stage-a-workflow.md:79-85`), 8 (`stage-a-workflow.md:29`), and 9 (`nx-workspace-architect/references/workspace-setup.md:189,194`) are **Stage A** skills. (The `:586-587` claim of zero `scope-decisions` hits across `libs apps tools scripts` is verified true.)
- **Moderate — Missing Stage B target (`visual-architect-plan.md:608-617`).** `nestjs-deployment` (§9.1 item 5, Postgres 16 default) is omitted from the Stage B guard table.
- **Serious — False CI claim and broken hook target (`visual-architect-plan.md:639-645`).**
  - `scripts/validate-orchestration-skill.ts:149-175,219-240` and `package.json:48` match the plan's description, **but** `:639-640`'s claim that `validate-skill` is *"not wired into CI"* is **false**: `.github/workflows/ci.yml:103-104` runs `npm run validate-skill`. Drift escaped because `ci.yml:11-17` sets `paths-ignore: ['**/*.md', '.claude/**']`.
  - Adding the mirror check to `validate-deps` (`:642-643`) **will silently skip skill-only pushes**: `.husky/pre-push:33-61` runs `nx affected -t validate-deps` (Electron's bundle dependency gate, `apps/ptah-electron/project.json:624-628`), which does not run when `ptah-electron` is unaffected. Wire the mirror check into `.github/workflows/content-manifest.yml` (adding `.claude/skills/**` to its `paths:` trigger) and/or an unconditional step in `.husky/pre-push`, and explicitly reconcile or baseline the three drifted files so the gate does not immediately break every push.
- **Mirror count verified (`diff -rq`):** Exactly **17 in step** and **3 drifted** (`agent-lanes/SKILL.md`, `ptah-surface-authoring/references/ptah-ui.md`, `session-handoff/SKILL.md`), matching `:630-633`. **Minor caveats:** `ptah-surface-authoring` is drifted *and* loaded on every v1 profiled workspace (`StackSkillSet.surface`); `react-best-practices` and `react-nx-patterns` (§9.4 `:615`) exist only under `plugins/ptah-react/skills/` with no `.claude/skills/` mirror (6 plugin-only skills total), so `:643`'s *"lands in both copies"* does not apply to them.

### Section 10.4 (`visual-architect-plan.md:816-856`)
- Core principle (skills hold questions, vendor classes, and comparison rows; never prices, country lists, or vendor verdicts) is sound.
- **Serious — Contradiction with §10.3 and missing v1 runtime path (`visual-architect-plan.md:812-814,840-847,891`).** §10.3 (`:812`) says v1 reads a *"bundled evidence file shipped with the skill"*, whereas §10.4 (`:846-847`) says `research-payments.md` is not copied into a skill and `:840-844` says the flow re-checks at decision time against per-capability freshness windows (citing V4, which `:891` still lists as an **open** decision with no numeric windows defined). Clarify what ships in v1 (live web verification with explicit offline/`unknown` fallback, or a dated non-skill data file with concrete window durations) so implementers do not hit a contradiction.
- **Minor — Over-broad class conclusion (`visual-architect-plan.md:821-823`).** Still states the entire merchant-of-record *class* was closed on `2026-12-21` based on two products (Paddle, updated `2026-04-13`, and Polar, undated, per `research-payments.md:21-24`); scope the claim to the reviewed products.

---

VERDICT: REVISE
