VERDICT: REVISE

# Logic Review — Commit `0fc78cc1b5`

Focused review of commit `0fc78cc1b5` (`libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts`, `libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts`, and `.ptah/specs/TASK_2026_2576_66a5/decisions.md` rows 64–68).

## Six-Check Summary

| # | Check | Result | Evidence |
| - | ----- | ------ | -------- |
| 1 | `status` step placement in all four branches (`base`, `base+design`, `.NET+design`, `.NET` without design) and matching spec sequences | PASS | Derived from `buildProcedureSteps`: `stage-a` (`harness-constants.ts:267-289`), `round-1` (`:291-304`), `round-2a` (`:306-317`), optional `nx-decision` when `monorepoDecision === 'ask'` (`:322-334`), `domain-model` (`:350-358`), `topology` (`:360-375`), `sourcing` (`:377-393`), `record` (`:395-402`), `status` (`:404-415`), `layout` (`:417-421`), optional `design` when skill installed (`:423-437`), `roadmap` (`:439-442`), `scaffold` (`:443-446`), `ai-team` (`:447-455`). `STEP_MARKERS` entry `['status', /Give every recorded decision a status/]` (`harness-constants.spec.ts:53`) matches only `status` and collides with no other step. All four branch expectations (`harness-constants.spec.ts:526-557`, plus `other` at `:560-562`) match the builder output exactly. |
| 2 | Adding numbered `status` step changes step count without breaking "Stage N of `<count>`" page count | PASS | `NEW_PROJECT_IDENTITY` (`harness-constants.ts:42-49`) defines page count by enumerating the 6 page-producing stages by name (domain model, deployment units, sourcing decisions, library layout, design proposal, roadmap; 5 when design does not apply), not by counting numbered steps under `## How to proceed`. Neither `record` (`:395-402`) nor `status` (`:404-415`) requests a page, so the page count remains 6 (or 5 without design) while step counts increment by 1 (`12`–`14`). |
| 3 | Every new `toContain` assertion sits inside a single line of `NEW_PROJECT_IDENTITY` (newline-joined) or inside the single-line concatenated `status` step | PASS (with 1 minor coverage note) | `NEW_PROJECT_IDENTITY` joins lines with `'\n'` (`harness-constants.ts:79`). All 6 assertions in the in-place/fallback test (`harness-constants.spec.ts:587-594`) sit within single lines of `harness-constants.ts:51-57`. All 3 assertions in the "going deeper" test (`harness-constants.spec.ts:601-603`) sit within single lines of `harness-constants.ts:37-40`. All 5 assertions in the `status` test (`harness-constants.spec.ts:611-616`) match substrings of the concatenated single-line string at `harness-constants.ts:404-415`. None spans a newline. (See Minor defect below on `'one click, the'`.) |
| 4 | Contradictions with existing prompt rules (especially option-order pure-wait rule vs first-option-only `proposed` rule) | FAIL | Direct conflict between `harness-constants.ts:297-303` ("In every question card, make the first option the one that defers ... If a card comes back with that first option and nothing else, treat it as unanswered, say so, and do not proceed on it") and `harness-constants.ts:405-414` (treats a first-option-only reply as a `proposed` decision that proceeds to roadmap or is carried as `accepted`). Also self-contradicts inside `status`: `:406-407` ("is `proposed` and never `accepted`") vs `:413-414` ("carry it as `accepted` and move on"). |
| 5 | Whether "Do not re-ask a `proposed` decision that costs nothing to change later" can be read as permission to skip re-asking something costly | FAIL | `harness-constants.ts:409-414` names only three costly examples (topology, a provider, persistence engine), omits tenancy model, auth approach, frontend/API stack and workspace tool, gives no examples of cheap choices, lacks a "when unsure, treat as costly" tie-breaker, and pairs the carve-out with "carry it as `accepted`". Also defers re-asking until the roadmap (`:411`), after `layout` (`:417-421`) and `design` (`:423-437`) already depend on those choices. |
| 6 | Any new instruction an agent cannot carry out with the tools it has | FAIL | (1) In-place republishing (`harness-constants.ts:50-53`) is impossible: `ptah_artifact_publish` takes only `title` plus `html` or `path` (`additionalProperties: false`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tools.ts:13-24`, `libs/shared/src/mcp-apps-contracts/artifact.schemas.ts:35-38`) and always mints a new UUID at `revision: 1` (`libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:134-144,217`). Calling it again under the same title creates a second, indistinguishable card (`libs/frontend/chat/src/lib/services/artifact.store.ts:110-125`, `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-artifacts.ts:43-49`). (2) Mandatory `"Explain this first"` (`harness-constants.ts:39-40`) pushes the 4-option design card (`:430-433`) and 3–4-product sourcing cards (`:386-390` + deferral `:297-298`) past the 2–4 option cap of `AskUserQuestion` (`libs/shared/src/lib/type-guards/guards/exec.ts:91-92`). |

## Defects

### 1. [Blocking] In-place page republishing under the same title cannot be executed and actively creates duplicate identically-titled pages

- **Location:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:50-53` (and `.ptah/specs/TASK_2026_2576_66a5/decisions.md:75`, which contradicts Decision 15 at `decisions.md:26`).
- **Why it is wrong:**
  The new commitment instructs the agent to `"republish that same page updated, under the same title, rather than publishing a second one. I should never have to work out which of two pages is current."` With the shipped `ptah_artifact_publish` tool, the agent has no mechanism to replace or delete an existing artifact:
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tools.ts:13-24` explicitly declares `"Each publish creates a new artifact."` and sets `additionalProperties: false` with only `title`, `html`, and `path`.
  - `libs/shared/src/mcp-apps-contracts/artifact.schemas.ts:35-38` enforces `z.strictObject({ title, html })` / `z.strictObject({ title, path })`.
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tool-handlers.ts:74` replies `note: 'Each publish creates a new artifact.'`.
  - `libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:134-144` unconditionally allocates `randomUUID()` and `revision: 1`, and `:217` rejects any stored record whose `revision !== 1`.
  - `libs/frontend/chat/src/lib/services/artifact.store.ts:110-125` and `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-artifacts.ts:43-49` key artifacts by `id` (not `title`) and render one card per publish call.
  - The task's own Decision 15 (`.ptah/specs/TASK_2026_2576_66a5/decisions.md:26`) already proved `"In-place update needs a host change, not a prompt change"`.

  When an agent obeys `harness-constants.ts:50-53` today, calling `ptah_artifact_publish` again with the **same title** produces two separate cards with the exact same title and no marker showing which one is current — the exact failure mode this commit set out to prevent.
- **Smallest correct fix:**
  Until `ptah_artifact_publish` and `ElectronArtifactStore` actually ship an in-place replacement input (`replaces` / revision `n+1`), change `harness-constants.ts:50-53` (and update `harness-constants.spec.ts:587-588`) to match the real tool capability:
  - Replace the page in place when the artifact tool supports updating an existing page; otherwise publish the updated page with an explicit revision marker in its title (e.g., `Stage N of M — <stage> (updated)`) and state in the one-sentence chat reply that it supersedes the earlier page.

### 2. [Blocking] Direct conflict between option-order stop-and-wait rule and `status` rule, plus internal self-contradiction (`never accepted` vs `carry it as accepted`)

- **Location:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:404-415` vs `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:297-303`.
- **Why it is wrong:**
  1. **Unreconciled conflict on the same trigger:** `harness-constants.ts:297-301` applies to *"every question card"*: option 1 must be a pure deferral (`"Not sure yet"`, `"Leave this open"`, `"Stop here and wait for me"`), *"never as a decision"*, and *"If a card comes back with that first option and nothing else, treat it as unanswered, say so, and do not proceed on it."* The new `status` step at `:405-414` triggers on the exact same condition (*"A card that came back carrying only its first option, with nothing typed"*) and treats it as a `proposed` decision that either waits until the roadmap (`:411`) or is carried forward as `accepted` (`:414`). If `:297-301` is obeyed, a first-option-only card never yields a decision (making `proposed` unreachable and *"carry it as `accepted`"* nonsensical for `"Leave this open"`). If `:405-414` is followed instead, the agent puts a real choice in slot 1 or proceeds past an unanswered card — defeating the stop-and-wait safeguard of `:297-301` (and Decision 31).
  2. **Internal contradiction and silent status corruption:** Line `:406-407` says a first-option-only reply `"is proposed and never accepted"`, yet line `:413-414` instructs `"Do not re-ask a proposed decision that costs nothing to change later; carry it as accepted and move on."` Rewriting an unconfirmed `proposed` decision to `accepted` destroys the audit distinction in `.ptah/scope-decisions.md` and silently reports an auto-resolved choice as user-confirmed.
- **Smallest correct fix:**
  1. Frame the `proposed` rule at `harness-constants.ts:405-409` explicitly as the fallback when a card's first option was a concrete choice rather than a deferring wait (e.g., from an upstream skill), leaving `:297-301` intact: a pure deferring first option still halts the turn and is recorded as `open`.
  2. Change `:414` from `"carry it as accepted and move on"` to `"leave it as proposed and move on"` so unconfirmed decisions are never recorded as `accepted`.

### 3. [Serious] Ambiguous cheap-decision carve-out allows skipping confirmation of consequential choices, and roadmap confirmation arrives after dependent stages

- **Location:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:409-414`.
- **Why it is wrong:**
  1. The costly list (`"the deployment topology, a provider, the persistence engine"`, `:410`) omits other consequential choices the prompt explicitly governs: tenancy model (`:69-70`, `:308-309`), authentication approach/class (`:385-386`), frontend/API stack (`:308`), and workspace/monorepo tool (`:327-332`).
  2. There is no default-safe tie-breaker (*"when unsure whether a choice is costly to reverse, treat it as costly and re-ask"*) and no example of what genuinely *"costs nothing to change later"*. Because Stage A runs before scaffolding, an agent biased toward finishing can classify any choice outside the three named examples as cheap to change before code exists, skip re-asking, and silently record it as `accepted`.
  3. Re-asking *"when you reach the roadmap"* (`:411`) happens **after** `layout` (`:417-421`, which explicitly requires *"the contexts and the sourcing outcomes both settled"*) and `design` (`:423-437`). An unconfirmed topology, persistence engine, or provider can therefore be baked into the library layout page before being challenged.
- **Smallest correct fix:**
  In `harness-constants.ts:409-414`, name the full consequential set (`deployment topology, tenancy model, authentication approach, a provider, persistence engine, frontend/API stack, or workspace tool`), add an explicit tie-breaker (`"If you are unsure whether reversing a choice is costly, treat it as costly and re-ask"`), give one concrete zero-cost example (e.g., naming or formatting preference), and confirm costly `proposed` sourcing/topology items before deriving `layout` (or confirm any remaining costly `proposed` items before finalizing the roadmap).

### 4. [Serious] Mandatory `"Explain this first"` option exceeds `AskUserQuestion`'s 4-option ceiling on the design card and sourcing cards

- **Location:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:39-40` interacting with `harness-constants.ts:297-298`, `:386-390`, `:430-433`, and `libs/shared/src/lib/type-guards/guards/exec.ts:91-92`.
- **Why it is wrong:**
  `NEW_PROJECT_IDENTITY` (`harness-constants.ts:30-31`) outranks any single instruction below, and `:39-40` requires `"Every card that recommends something also offers 'Explain this first'"`. However, `AskUserQuestion` restricts each question to 2–4 options (`libs/shared/src/lib/type-guards/guards/exec.ts:91-92`):
  - The design proposal card (`harness-constants.ts:430-433`) already fixes 4 options (`"Leave this open"`, `"Skip the design stage"`, accept, edit); adding `"Explain this first"` requires 5 options.
  - Sourcing decision cards (`harness-constants.ts:386-390`) require a deferring option (`:297-298`), 3–4 products (`:386`), `"keep my choice"` (`:389`), and `"Explain this first"` (`:39-40`) — 5 to 7 options.

  An agent calling `AskUserQuestion` with 5+ options hits input schema validation failure, or must silently drop a required option (deferral, skip, a compared product, `"keep my choice"`, or `"Explain this first"`). Also, because `:36-37` already requires the explanatory page to exist before any question is asked, `:40` (*"and the explanation is the page"*) does not define what clicking `"Explain this first"` should do next (expand/walk through the page before re-asking).
- **Smallest correct fix:**
  Specify how `"Explain this first"` stays within the 4-option card limit (e.g., keep cards to at most 4 options by splitting deep comparisons across the page + follow-up card or clarifying the exact 4-option layout when `"Explain this first"` is included, and explicitly reconcile the 4-option design card at `:430-433`), and state what happens when selected (expand or walk through the page, then re-ask without advancing).

### 5. [Minor] Line-wrap truncation weakens one new test assertion and omits `"Never drop"`

- **Location:** `libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts:591-594`, `:602`.
- **Why it is wrong:**
  At `:602`, `expect(prompt).toContain('one click, the')` stops at the line wrap in `harness-constants.ts:38-39` (`'one click, the\n  same as accepting'`), so the test named `'makes going deeper cost the same as accepting'` never asserts `'same as accepting'`. Similarly, `:591-594` comments `"The failure mode worth naming: dropping the content, or claiming a page that was never published"` without asserting `'Never drop'` (`harness-constants.ts:55`).
- **Smallest correct fix:**
  Add `expect(prompt).toContain('same as accepting')` after `:602` and `expect(prompt).toContain('Never drop')` at `:593`.

## Verification Commands Run

1. `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts`
   - Result: **PASS** (1 suite, 46 passed, 46 total; 2.95 s).
2. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
   - Result: **PASS** (exit code 0, no errors).
3. `npx eslint libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts`
   - Result: **PASS** (exit code 0, no warnings or errors).
4. `ptah_get_diagnostics` on `harness-constants.ts` and `harness-constants.spec.ts`
   - Result: **PASS** (0 errors, 0 warnings, coverage clean).
