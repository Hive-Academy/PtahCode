# Code Review — Guided New-Project Setup (v1)

- **Branch:** `feat/new-project-guided-setup` (uncommitted working tree vs `main`)
- **Worktree:** `<worktree>`
- **Scope:** Independent read-only correctness and contract review of the 34 modified files and `scripts/validate-skill-mirrors.mjs`.

---

## Findings

### 1. [Serious] Hardcoded `"for step 4"` in `buildProcedureSteps` points to the wrong step in every branch

- **File:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:279-284` (see also lines `33-35`, `207-209`, `289-338`)
- **What is wrong:**
  Step 3 of `buildProcedureSteps` hardcodes a step number:
  > `Then ask only the Round 2 questions that do not depend on the domain model: the frontend and the API. Leave persistence, authentication and tenancy for step 4 — they are sourcing decisions, and sourcing needs the model first.`

  Sourcing is **never** step 4 in any branch:
  - **`node-ts`, `python`, `other`** (`monorepoDecision !== 'ask'`):
    - Step 1: Initializer (or generic Stage A / `other` language question)
    - Step 2: Round 1 (business)
    - Step 3: Round 2 (frontend + API) — says *"Leave persistence, authentication and tenancy for step 4"*
    - **Step 4:** Domain modelling (`Once discovery is settled, ${domainClause}...`, lines `312-320`)
    - **Step 5:** Sourcing pass (`Now the sourcing pass...`, lines `322-338`)
  - **`.NET`** (`monorepoDecision === 'ask'`):
    - **Step 4:** Nx workspace-tool discovery question (`In that same discovery, ask me whether...`, lines `289-301`)
    - **Step 5:** Domain modelling
    - **Step 6:** Sourcing pass

  This directly breaks the invariant documented at lines `207-209` (*"Returned unnumbered; `buildNewProjectSeedPrompt` numbers them, so inserting the Nx-decision step for `.NET` does not leave the following steps mislabelled"*) and the rationale at lines `33-35` (*"so 'step 4' is never ambiguous"*). Refer to the sourcing pass by name (`"for the sourcing pass"`) or compute its 1-based ordinal dynamically instead of hardcoding `step 4`.
- **Verified:** Read `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:1-425` in full and traced every branch (`node-ts`, `dotnet`, `python`, `other`, with and without `ui-ux-designer`, and with `availableSkillIds` empty). Confirmed that no other Markdown numbered list (`^\d+\. `) competes with `## How to proceed` in any branch (`NEW_PROJECT_IDENTITY` lines `36-51` and `renderEnvironmentBlock` lines `171-188` use `- ` bullets; step 5 uses inline `(1)...(7)` prose on one line).

---

### 2. [Serious] `stage-a-workflow.md` contradicts its own timed-card option-order rule and its own 7-step sourcing order

- **Files:**
  - `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:15-16` vs `23, 26, 34, 37, 47` (and mirrored `.claude/skills/saas-workspace-initializer/references/stage-a-workflow.md`)
  - `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:81` vs `84` (and mirror)
- **What is wrong:**
  1. **Option order contradicts the new timeout rule:** Lines `15-16` mandate:
     > `1. Write the deferring option first — Not sure yet, Leave this open, Stop here and wait for me — so a card nobody answered defers instead of agreeing.`
     > `2. This overrides the usual habit of putting the recommended option first.`
     Immediately below, every single choice question in Round 1, Round 2a, and Conditional still puts a concrete commitment **first** and the deferring/undecided option **last**:
     - Line `23`: `Who is the customer? — B2B / B2C / Internal tool / Recommend for me`
     - Line `26`: `Monetization? — Yes / No / Undecided`
     - Line `34`: `Frontend — Angular / React / Recommend for me`
     - Line `37`: `API — NestJS / Other / Recommend for me`
     - Line `47`: `Billing model — freemium / trial-to-paid / usage-based, seat-based, or hybrid (ask which next) / undecided`

     An agent copying those option lists into `AskUserQuestion` cards will auto-select `B2B`, `Yes`, `Angular`, `NestJS`, and `freemium` on timeout or webview loss — the exact bug the new section was written to eliminate.
  2. **Step 7 contradicts Step 4:** Line `84` (Step 7) states:
     > `7. Only now, the vendor's own guidance. The product name appears here for the first time, and the current documentation is read at this point rather than recalled.`

     Three lines earlier, Step 4 (line `81`) compares `"Three or four options inside the chosen class"` (and `harness-constants.ts:331-335` explicitly names *"three or four real products inside that kind"* in step 4 and defers only *"that provider's own setup details"* to step 7). Product names appear in Step 4, not Step 7.
- **Verified:** Read `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:1-162` in full and compared against `harness-constants.ts:267-338` and `plugins/ptah-core/skills/orchestration/references/strategies.md:343-353`.

---

### 3. [Serious] `scripts/validate-skill-mirrors.mjs` misses symlink drift, stale allowlist entries, empty directories, and already-drifted command mirrors

- **Files:**
  - `scripts/validate-skill-mirrors.mjs:12-27`, `34-49`, `64-82`
  - Live unflagged drift in this diff: `plugins/ptah-nx-saas/commands/init-saas.md:20-31` vs `.claude/commands/init-saas.md:20-31`
- **What is wrong:**
  1. **Live command-mirror drift not checked:** This diff updated `plugins/ptah-nx-saas/commands/init-saas.md` to Round 2a (frontend/API only), 3-part Step a2 (`a2.1`/`a2.2`/`a2.3`), and the new `.ptah/scope-decisions.md` fields, but left `.claude/commands/init-saas.md` on the old Round 2 (`DB/ORM, auth shape, tenancy`) and 2-part Step a2 contract. Because `validate-skill-mirrors.mjs` only walks `plugins/*/skills` vs `.claude/skills` and ignores `plugins/*/commands` vs `.claude/commands`, `npm run validate-skill-mirrors` exited `0` (`Checked 20 skill mirrors.`) with real mirror drift in the working tree.
  2. **Symlinks bypass checks or crash:** `directories()` (line `15`) and `files()` (line `23`) rely on `Dirent.isDirectory()`, which returns `false` for symbolic links even when they point to directories.
     - A symlinked skill directory in `.claude/skills/<name>` (or under `plugins/<plugin>/skills/<name>`) is silently ignored by `directories()`, logged as `Plugin only:` / `Local only:`, and never compared (`exit 0`).
     - A symlinked subdirectory inside a skill directory takes the `else result.add(path)` branch in `files()` (line `24`): its nested files are never walked, and if a matching name exists on the other side, `readFileSync(path)` throws uncaught `EISDIR`. A dangling symlink throws uncaught `ENOENT`.
  3. **Allowlist rot guard misses removed/unvisited entries:** Lines `45-47` (`else if (ALLOWLIST.has(path)) fail('Files now match...')`) **do** fire and set `process.exitCode = 1` when an allowlisted file remains present on both sides and becomes byte-identical. However, the script never checks at the end that every entry in `ALLOWLIST` was visited — so deleting or renaming an allowlisted file, removing its `.claude/skills/<name>` mirror, or mistyping a path in `ALLOWLIST` leaves dead entries forever while exiting `0`. (Note also that because `ALLOWLIST` stores paths without hashes, further drift in the three baselined files passes silently.)
  4. **Empty directories on one side only pass silently:** `files()` (lines `20-27`) records only non-directory entries, so an empty directory (or nested empty directory) present on only one side adds nothing to `shipped`/`local` and exits `0`. Non-empty nested directories present on one side only **are** caught via their leaf files (`Missing mirror file:` / `Extra mirror file:`). Loose files directly under `.claude/skills/` or `plugins/<plugin>/skills/` (outside any skill subdirectory) are also ignored by `directories()`.
- **Verified:** Read `scripts/validate-skill-mirrors.mjs:1-83`, read both `plugins/ptah-nx-saas/commands/init-saas.md:1-38` and `.claude/commands/init-saas.md:1-38`, listed `.claude/commands/**` and `plugins/*/commands/**`, and executed `npm run validate-skill-mirrors`.

---

### 4. [Serious] Cross-file contradictions with `.NET` initializer, `saas-workspace-initializer/SKILL.md`, and `orchestration/references/strategies.md`

- **Files:**
  - `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:244, 279-284` vs `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:46-76`
  - `plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md:10-11` vs `references/stage-a-workflow.md:32-44`
  - `plugins/ptah-core/skills/orchestration/references/strategies.md:297-309, 348-368`
- **What is wrong:**
  1. **`.NET` flow contradiction:** On `platform: 'dotnet'`, `harness-constants.ts:244` tells the agent to run `dotnet-solution-initializer` Stage A, and lines `279-284` instruct it to ask *only* frontend and API in Round 2 and defer persistence, authentication, and tenancy to the sourcing pass. However, `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md` was not updated: its Round 2 (lines `46-66`) still requires asking `3. Data access (EF Core / Dapper / None)` and `4. Auth shape (Built-in JWT / External provider / None yet)` before Step a2, and its Step a2 (lines `69-76`) runs `dotnet-solution-architect` immediately after `ddd-architecture` with no sourcing pass.
  2. **`saas-workspace-initializer/SKILL.md` summary stale:** Lines `10-11` still state *"Complete discovery in two rounds: business first, then stack"* followed directly by *"Derive domain boundaries and Nx library layout from the answers"*, omitting the split of Round 2a and the Step a2.2 sourcing pass.
  3. **`orchestration/references/strategies.md` Phase 0 vs Phase 1:** The diff updated Phase 0 (lines `298-299, 348-350`) to remove persistence, auth, and tenancy from discovery and defer them to Step a2 sourcing, yet `Phase 1: plan` immediately below (lines `304-309, 361-368`) still runs directly after Phase 0 and requires `task-description.md` to already contain `1. TENANT MODEL` and `2. AUTHENTICATION - Provider choice with rationale`, with no sourcing pass in the `SAAS_INIT` flow diagram.
- **Verified:** Read `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:1-156`, `plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md:1-48`, and `plugins/ptah-core/skills/orchestration/references/strategies.md:280-370`.

---

### 5. [Moderate] Spec assertion in `harness-constants.spec.ts` now proves nothing, and `harness-rpc.handlers.spec.ts` never tests the two new skills end-to-end

- **Files:**
  - `libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts:463-469` (and `203-211`)
  - `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts:100-119`, `1242-1273`, `1786-1842`
- **What is wrong:**
  1. **Assertion that now proves nothing (`harness-constants.spec.ts:463-469`):**
     ```ts
     it('adds a seventh step for .NET and leaves the rest in order', () => {
       const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, ALL_INSTALLED);
       expect(prompt).toMatch(/^7\. /m);
       expect(prompt.indexOf('In that same discovery')).toBeLessThan(
         prompt.indexOf('`ddd-architecture`'),
       );
     });
     ```
     Before this change, Node/TS had 6 steps and `.NET` added a 7th. Now `BASE_INTAKE` has 10 steps (11 with `ALL_INSTALLED`) and `DOTNET_INTAKE` with `ALL_INSTALLED` has **12** steps. `expect(prompt).toMatch(/^7\. /m)` now matches every prompt even if the `.NET` Nx step were completely removed; it no longer proves `.NET` adds an extra step (should assert `/^12\. /m` and `not.toMatch(/^13\. /m)`, or compare ordinal counts against `BASE_INTAKE`).
  2. **New assertions in `harness-constants.spec.ts` — assessment:**
     - Lines `203-211` (`numbers every step, and stops at the AI-team step`): `expect(prompt).toMatch(/^10\. /m)` and `not.toMatch(/^11\. /m)` are real, but `expect(prompt).toContain("design this project's AI team")` only checks presence anywhere in the string, not that step 10 itself is the AI-team step.
     - Lines `213-222` (`numbers the steps once`), `224-233` (`adds the design step only when the design skill is installed`), `235-245` (`carries the architect identity`), `391-392`: all assert real behavior, though single-list numbering is only tested on `BASE_INTAKE` without `ALL_INSTALLED`, `DOTNET_INTAKE`, or `platform: 'other'`.
  3. **End-to-end discovery gap in `harness-rpc.handlers.spec.ts`:**
     - The three updated assertions (lines `1270-1273`, `1408-1411`, `1805-1811`) still test something real — they verify `keepSelected` (and the warning log on failure) receives all 5 slugs in `NODE_TS_PROFILE_SKILLS`.
     - However, `NODE_TS_SKILLS` (lines `100-104`) remained 3 slugs, and **no test in `harness-rpc.handlers.spec.ts` ever includes `'ui-ux-designer'` or `'ptah-surface-authoring'` in `discoverAvailableSkills`**. As a result, neither the allowlist-filtering test (`1821-1842`) nor the happy-path test (`1234-1293`) verifies that the two new `ptah-core` skills pass through `SkillSyncGate` into `payload.plugins.availableSkillIds` and enable the `ui-ux-designer` step in `payload.seedPrompt`, and the failure test (`1786-1819`) never verifies that `ui-ux-designer` is omitted from `seedPrompt` when `keepSelected` fails.
- **Verified:** Read `harness-constants.spec.ts:1-573` and the `harness:start-new-project` suite in `harness-rpc.handlers.spec.ts:83-125, 1222-1861`; ran Jest on both specs.

---

### 6. [Minor] Malformed fallback clause in `harness-constants.ts` when `architect` is null, plus stale doc comment

- **File:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:211`, `309-311`, `350`
- **What is wrong:**
  1. Lines `309-311` + `350` render:
     > `With the contexts and the sourcing outcomes both settled, derive the library layout using the conventions of the platform we settled on from them.`
     When `architect` is `null` (`platform: 'other'`, or any profile whose architect skill is not installed), the trailing `"from them."` attaches to `"settled on"` instead of `"library layout"`. (`harness-constants.spec.ts:328-329` dropped `"from them"` from `GENERIC_ARCHITECT`, hiding this.)
  2. Line `211` doc comment still says `` `availableSkillIds` gates the two skill names the profile carries ``; it now gates four (`initializer`, `architect`, `domain`, `design`).
- **Verified:** Read `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:204-355` and `harness-constants.spec.ts:326-330`.

---

### 7. [Minor] `.github/workflows/content-manifest.yml` — `if: ${{ !cancelled() }}` edge case and `.claude/commands/**` trigger

- **File:** `.github/workflows/content-manifest.yml:19-28`, `58-60`
- **What is verified:**
  - **PR changing only `.claude/skills/**`:** **Yes**, the workflow and mirror step will run because `'.claude/skills/**'` is listed in `on.pull_request.paths` (line `22`).
  - **When `manifest:check` fails:** **Yes**, `Check skill mirrors for drift` will still run because `if: ${{ !cancelled() }}` explicitly calls a status-check function, overriding GitHub Actions' implicit `success()` condition (and the job still fails overall).
- **Minor defect:**
  - `if: ${{ !cancelled() }}` also runs if `actions/checkout@v4` or `actions/setup-node@v4` fails, which would produce a spurious secondary error (`Cannot find "plugins"` or missing `npm`). Guarding on the setup step succeeding (e.g. `if: ${{ !cancelled() && steps.setup-node.outcome == 'success' }}`) avoids that while still running when `manifest:self-test` or `manifest:check` fails.
  - Once `commands/` mirror checking is added (Finding 3), add `'.claude/commands/**'` to `on.pull_request.paths`.
- **Verified:** Read `.github/workflows/content-manifest.yml:1-60`.

---

## Checks Verified Clean (not assumed)

- **`StackSkillSet` consumers and callers:**
  - Attempted `ptah_lsp_references` on `libs/shared/src/lib/types/stack-profile.types.ts:113:17` (desktop text-scan returned 0 references) and followed with `ptah_grep` across the full worktree for `StackSkillSet`, `StackProfile`, `STACK_PROFILES`, `getStackProfile`, `resolveStackProfileForPlatform`, and `.skills.(initializer|architect|domain|design|surface)`.
  - Confirmed `StackSkillSet` is only constructed in the three profiles in `libs/shared/src/lib/constants/stack-profiles.ts` (`NODE_TS_PROFILE`, `DOTNET_PROFILE`, `PYTHON_PROFILE`), all three populate `design: 'ui-ux-designer'` and `surface: 'ptah-surface-authoring'`, and no consumer assumes 3 slugs. (`libs/shared/src/lib/constants/stack-profiles.spec.ts:61-65` only asserts `.domain`, though TypeScript literal types enforce `.design` and `.surface`.)
- **Plugin ownership & auto-enablement for `ui-ux-designer` and `ptah-surface-authoring`:**
  - Confirmed both skills ship in `ptah-core`: `plugins/ptah-core/skills/ui-ux-designer/SKILL.md` and `plugins/ptah-core/skills/ptah-surface-authoring/SKILL.md` exist on disk and are listed in `content-manifest.json` (lines `86-88`, `107-114`).
  - Confirmed `ptah-core` is bundled in `AVAILABLE_PLUGINS` (`libs/backend/agent-sdk/src/lib/helpers/plugin-loader.service.ts:323`, `isDefault: true`) and auto-enabled by `registerStartNewProject` (`libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:188, 1098-1103`) for every resolved profile (`node-ts`, `dotnet`, `python`) unless globally disabled.
  - Confirmed `platform: 'other'` resolves `profile = null`, yields `[]` slugs, and `buildProcedureSteps` omits the design step when `ui-ux-designer` is absent from `availableSkillIds`.

---

## Command Verification Output

### 1. `npm run validate-skill-mirrors` & `npm run manifest:check`

```text
> @ptah-extension/source@0.0.0 validate-skill-mirrors
> node scripts/validate-skill-mirrors.mjs

Known drift: plugins/ptah-core/skills/agent-lanes/SKILL.md
Known drift: plugins/ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md
Known drift: plugins/ptah-core/skills/session-handoff/SKILL.md
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-architect
Plugin only: plugins/ptah-dotnet/skills/dotnet-solution-initializer
Plugin only: plugins/ptah-dotnet/skills/nx-dotnet-workspace
Plugin only: plugins/ptah-react/skills/composition-patterns
Plugin only: plugins/ptah-react/skills/react-best-practices
Plugin only: plugins/ptah-react/skills/react-nx-patterns
Local only: .claude/skills/angular-component
Local only: .claude/skills/angular-developer
Local only: .claude/skills/execute-phase-gated-task
Local only: .claude/skills/frontend-design
Local only: .claude/skills/nx-workspace
Local only: .claude/skills/playwright-cli
Local only: .claude/skills/tailwind-css-patterns
Local only: .claude/skills/typescript-advanced-types
Checked 20 skill mirrors.
--- MANIFEST CHECK ---

> @ptah-extension/source@0.0.0 manifest:check
> node scripts/generate-content-manifest.js --check

Warning: Directory does not exist: libs/backend/agent-generation/templates/agents
content-manifest.json is up to date (sha256:609d0c4f60abf5a9886237a0f372a8f14c8d960cbc74998801022df4be52cb62, 222 files).
```

Exit code: `0`.

### 2. Focused Jest run

Command:
`npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts`

```text
PASS rpc-handlers libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts (44.603 s)
PASS rpc-handlers libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts

Test Suites: 2 passed, 2 total
Tests:       149 passed, 149 total
Snapshots:   0 total
Time:        45.221 s
Ran all test suites within paths "libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts", "libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts".
```

Exit code: `0`.

### 3. Focused TypeScript checks

Command:
`npx tsc --noEmit --project libs/shared/tsconfig.lib.json && npx tsc --noEmit --project libs/shared/tsconfig.spec.json && npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json && npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json && echo "ALL TSC PASSED"`

```text
ALL TSC PASSED
```

Exit code: `0`.

### 4. Focused ESLint run

Command:
`npx eslint libs/shared/src/lib/types/stack-profile.types.ts libs/shared/src/lib/constants/stack-profiles.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts scripts/validate-skill-mirrors.mjs`

```text
libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts
  867:1  warning  File has too many lines (1055). Maximum allowed is 700  max-lines

✖ 1 problem (0 errors, 1 warning)
```

Exit code: `0`.

---

VERDICT: REVISE
