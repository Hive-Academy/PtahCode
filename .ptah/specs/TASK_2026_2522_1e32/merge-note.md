# Merge Conflict Resolution Note (`origin/main` into `feat/router-pr4-adoption`)

- **Task:** `TASK_2026_2522_1e32` (PR4 — Adoption and real phase context)
- **Merge state:** `MERGE_HEAD` remains in progress (not aborted, not committed); 0 unmerged paths remain.

## What Was Done

1. **Regenerated golden fixture (`libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json`):**
   - Verified `sdk-query-options-builder.golden.json` was the only unmerged file (`UU`).
   - Verified merged source files (`ptah-core-prompt.ts`, `ptah-ui-hint.ts`, `sdk-query-options-builder.ts`, `sdk-query-options-builder.golden.spec.ts`) had no conflict markers and that the only source diff in `prompt-harness/` against `origin/main` was PR4 A2's `- **Discovery:**` line in `ptah-core-prompt.ts`.
   - Regenerated all 509 `sha256` digests and both `representativePayloads` directly from the merged `SdkQueryOptionsBuilder` using the exact 509 cases and fake clock in `sdk-query-options-builder.golden.spec.ts`, using the fixture's 2-space indented JSON + trailing newline format.
   - Restored `sdk-query-options-builder.golden.spec.ts` to its exact unchanged state and confirmed zero conflict markers remain.
   - Staged the resolved `sdk-query-options-builder.golden.json`.

2. **Confirmed golden diff against `origin/main` and `HEAD`:**
   - All 509 `sha256` keys match `origin/main` in identical order.
   - Comparing both representative payloads (`preset/openrouter/ui/user-padded/style-padded/guidance-padded/both` and `full/anthropic/ui/user-padded/style-padded/guidance-padded/both`) against `origin/main` shows **only** the PR4 A2 `- **Discovery:**` line change in `PTAH_CORE_SYSTEM_PROMPT`.
   - Comparing against `HEAD` confirms all `origin/main` changes are preserved without loss, including the updated `PTAH_UI_HINT` text from `ptah-ui-hint.ts` and the tightened `AskUserQuestion`, `Tool & Code Discipline`, and `Formatting` wording from `origin/main` commit `6131bf91de`.

3. **Resolved semantic budget conflict in `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts`:**
   - Running `ptah-core-prompt.spec.ts` caught a semantic merge conflict: `origin/main` (`6131bf91de`) shortened `PTAH_CORE_SYSTEM_PROMPT` to `8520` chars (`2130` tokens) and tightened the spec's "measured token budget plus one percent" guard from `<= 9000` / `<= 2261` to `<= 8600` / `<= 2150` (+0.94% headroom).
   - PR4 A2's planned Discovery line adds `+201` chars (`+51` tokens), making the merged `PTAH_CORE_SYSTEM_PROMPT` `8721` chars (`2181` tokens).
   - Updated the budget guard in `ptah-core-prompt.spec.ts` to `<= 8800` chars and `<= 2200` tokens (+0.91% / +0.87% headroom, preserving the 1% rule and exact 4 chars/token ratio while keeping PR4's planned prompt wording intact) and staged the change.

## Verification

- **Jest (`agent-sdk`):**
  `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.golden.spec.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ptah-ui-hint.spec.ts`
  - Result: **4/4 suites passed, 589/589 tests passed** (509 golden cases + prompt/ui-hint specs).
- **Jest (`vscode-lm-tools`):**
  `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`
  - Result: **1/1 suite passed, 79/79 tests passed**.
- **Typecheck (`ptah_get_diagnostics`):** 0 errors, 0 warnings on `ptah-core-prompt.spec.ts` and `sdk-query-options-builder.golden.spec.ts`.
- **ESLint:** `npx eslint libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts` — 0 errors, 0 warnings.
- **Git check:** `git diff --name-only --diff-filter=U` is empty; `MERGE_HEAD` is present.
