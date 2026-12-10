# Fix Round F-C Report — TASK_2026_2430_ac97 (Issue #1734)

## Scope & Files Changed (Write Set Only)

- `libs/backend/cron-scheduler/src/lib/job-runner.ts`
- `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts`
- `libs/backend/cron-scheduler/src/lib/output-schema.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`
- `libs/backend/lane-routing/src/lib/child-session/child-model-tier.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-model-tier.spec.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.spec.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts`

No files outside the assigned write set were touched. No commits or staging were performed.

---

## Findings & Fixes

### S1 (Serious) — Cron cap fallback sent bare tier alias instead of concrete resolved model
- **Fix:** In the `modelCap` block, whenever `resolveSnapshot(cappedAlias)` returns a snapshot, always adopt `cappedSnapshot.model` and `cappedSnapshot.auth` (never substitute a raw `sonnet`/`haiku`/`opus` alias unless the resolver itself returned it). When re-resolution returns `undefined` or throws, keep the original `model` and `auth` and log a warning. Only log the cap info event and append `[model-cap]` to the run summary when `model !== originalModel`.
- **Code:** `libs/backend/cron-scheduler/src/lib/job-runner.ts:606-659`
- **Tests:** `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts:1417-1545`
  - `S1: uses capped snapshot model and auth without [model-cap] note when re-resolution maps to the same concrete model`
  - `S1: keeps original model, warns, and omits [model-cap] note when capped alias re-resolution throws or returns undefined`
  - `S1: uses a bare alias only when the resolver itself returns it in the capped snapshot`

### M1 (Minor) — `result_summary` failed-tail redaction order and bare provider token coverage
- **Fix:** Added a local redaction pass `redactRunOutput` combining `redactMcpErrorText` with a `BARE_PROVIDER_TOKEN` regex covering bare `sk-ant-...`, `sk-...`, `gh[pousr]_...`, and `AKIA...` tokens, and `redactedTail` which redacts the entire output text before slicing the trailing 500 chars (`SUMMARY_CAP`) for `MissingOutputsError.tail` (`result_summary`). `terminalText` also uses `redactRunOutput`.
- **Code:** `libs/backend/cron-scheduler/src/lib/job-runner.ts:240-270`
- **Tests:** `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts:678-715`
  - `M1: redacts secrets straddling the 500-char tail boundary and bare provider tokens before slicing` (asserts raw `slice(-500)` splits `Bearer ` while leaving the secret intact, and verifies neither the split secret nor any bare provider token survives in `resultSummary`).

### S3 (Serious — doc clarification per D14) — Verdict marker prefix rule warning
- **Fix:** Kept the prefix-plus-whitespace/`:` matching rule per issue #1734 and D14, and extended both the `requiredOutputs` marker `.describe()` text and `ptah_cron_create`'s `requiredOutputs` description sentence to state that text after the marker is not inspected, so markers should be pass-only tokens. Updated `DESCRIPTION_BUDGETS.ptah_cron_create` from `799` to `873` (`ceil(784 * 1.1) + 10`) and refreshed only the `ptah_cron_create` / `ptah_cron_update` schema hashes in `effective-tool-list.spec.ts.snap` via `jest -u` on `effective-tool-list.spec.ts`.
- **Code:**
  - `libs/backend/cron-scheduler/src/lib/output-schema.ts:42-44`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.ts:227-229`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts:2696-2698`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap:7-8`
- **Tests:**
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts:154-164` (`documents requiredOutputs and verdict marker prefix matching on create and update` asserts both tool description and inputSchema include `'not inspected'` and `'pass-only token'`).
  - `mcp-contract.sweep.spec.ts` description budget verification and `effective-tool-list.spec.ts` snapshot verification.

### S2 (Serious) — Child-session `maxTier` cap fallback downward and explicit `cap-no-model`
- **Fix:**
  - Added `cappedTierOrder` in `child-model-tier.ts` so `childModelCandidates` falls back downward through all lower tiers when `maxTier` is set (`cap 1: 1 -> 0`, `cap 2: 2 -> 1 -> 0`, tier 3 still pin-only). Uncapped `TIER_ORDER` is unchanged.
  - Added `'cap-no-model'` to `ChildSettingRuleId` in `child-setting-rule.ts`. When a non-empty catalog has no model at or below `maxTier` and no caller pin is set, `rankChildSettings` returns `model: undefined`, `modelSource: 'default'`, `candidates: []`, and `reason: { rule: 'cap-no-model', input: 'maxTier <n>; <evidence>' }` without throwing.
  - Updated `ChildSettingRouterService.route` to log a warning (`[child-setting-router] no catalog model satisfies maxTier cap`) whenever `fallback.reason.rule === 'cap-no-model'`, and hardened `clampChildSettingDecision` so rejected/uncapped fallbacks also treat unknown tier (`'default'`) as exceeding `maxTier`, fall back downward via `childModelCandidates`, and preserve `modelSource: 'default'` + `reason.rule === 'cap-no-model'` when no model at or below `maxTier` exists.
- **Code:**
  - `libs/backend/lane-routing/src/lib/child-session/child-model-tier.ts:98-133`
  - `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.ts:5`, `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.ts:50-63`
  - `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts:130-137`, `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts:295-343`
- **Tests:**
  - `libs/backend/lane-routing/src/lib/child-session/child-model-tier.spec.ts:126-138` (`clamps both floor and fallback tiers to maxTier and falls back downward in childModelCandidates`)
  - `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.spec.ts:65-110` (`S2: falls back downward under maxTier and reports cap-no-model when no allowed model exists`)
  - `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts:414-482` (`clampChildSettingDecision` downward fallback & `cap-no-model`; `S2: falls back downward under maxTier and warns with cap-no-model when no catalog model fits`)

---

## Verification Checks

| Check | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Snapshot update (S3) | `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts -u` | `0` | 1 suite, 11/11 passed, 1 snapshot updated (only `ptah_cron_create` & `ptah_cron_update` hashes) |
| Jest (`cron-scheduler`) | `npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts` | `0` | 1 suite, 70/70 passed |
| Jest (`lane-routing`) | `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/child-session/child-model-tier.spec.ts libs/backend/lane-routing/src/lib/child-session/child-setting-rule.spec.ts libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts` | `0` | 3 suites, 111/111 passed |
| Jest (`vscode-lm-tools`) | `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/cron.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts` | `0` | 3 suites, 128/128 passed, 4/4 snapshots passed |
| Typecheck (`cron-scheduler` lib) | `npx tsc --noEmit --project libs/backend/cron-scheduler/tsconfig.lib.json` | `0` | 0 errors |
| Typecheck (`cron-scheduler` spec) | `npx tsc --noEmit --project libs/backend/cron-scheduler/tsconfig.spec.json` | `0` | 0 errors |
| Typecheck (`lane-routing` lib) | `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` | `0` | 0 errors |
| Typecheck (`lane-routing` spec) | `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` | `0` | 0 errors |
| Typecheck (`vscode-lm-tools` lib) | `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` | `0` | 0 errors |
| Typecheck (`vscode-lm-tools` spec) | `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` | `0` | 0 errors |
| ESLint (12 changed `.ts` files) | `npx eslint <12 changed files>` | `0` | 0 errors (21 pre-existing warnings in untouched lines of `mcp-contract.sweep.spec.ts`) |

---

## Open Questions

None.
