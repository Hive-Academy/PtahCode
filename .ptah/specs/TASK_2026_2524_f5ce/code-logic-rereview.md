# Code-Logic Re-Review — TASK_2026_2524_f5ce

- **Scope:** Fix commits on top of `14a609f630` (`git diff 14a609f630..HEAD -- apps libs`):
  - `4a9a282028` — `fix(task-end-hook): reset path-bound refusals when a close-out run retargets`
  - `5adcd76f79` — `fix(ui,dashboard,chat-ui): typed empty usage state, Settings action, spend notice`
  - `7fab08501a` — `test(e2e): assert card for owners with readings and chip for Grok`
- **Baseline:** `.ptah/specs/TASK_2026_2524_f5ce/code-logic-review.md` (findings 1–8)
- **Skill availability:** `review-logic` is not registered in the CLI `<skills>` catalog (and local Ptah plugin skill search returned 0 local matches); loaded and applied `.claude/commands/review-logic.md` (`plugins/ptah-core/commands/review-logic.md`).
- **Focused checks run (all passing):**
  - `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts` — 52/52 passed
  - `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts` — 42/42 passed
  - `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts` — 67/67 passed
  - `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts` — 153/153 passed
  - `ptah_get_diagnostics` on all 9 changed non-spec files — 0 diagnostics in changed files
  - `npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json`, `libs/frontend/ui/tsconfig.lib.json`, `libs/frontend/dashboard/tsconfig.lib.json`, `libs/frontend/chat-ui/tsconfig.lib.json`, `apps/ptah-electron-e2e/tsconfig.json` — all exited 0 with 0 diagnostics

---

## Disposition of Prior Findings (1–8)

1. **Finding 1 (Blocking — brittle `API key · ` prefix & unavailable spend mislabeled as empty): Fixed.**
   - `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.types.ts:51-53` adds `readonly emptyState?: 'no-usage';` on `PlanLimitUsageOnlyVm`.
   - `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:432-454` sets `emptyState: 'no-usage'` only in the `usage.state === 'no-spend'` branch (`:448`), leaving it unset for `'unavailable'` (`:432-440`) and `'spend'` (`:458-475`).
   - `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:377-381` replaces `usageOnly?.summary.startsWith('API key · ')` with `usageOnly?.emptyState === 'no-usage'`.
   - Covered by `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts:421-441` and `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts:560-571, 687-715`.

2. **Finding 2 (Serious — `plan-limits-cards.shot.ts` asserted `provider-limit-card` for `grok:cli`): Fixed.**
   - `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts:31, 98-106` partitions assertions via `CHIP_PROVIDERS = new Set(['grok'])`: `grok:cli` strictly asserts `[data-testid="provider-limit-chip"][data-provider="grok"]`, while the four card-bearing owners (`codex`, `anthropic`, `codex-api`, `gemini-api`) strictly assert `[data-testid="provider-limit-card"][data-provider="..."]` containing `plan-limit-card`.

3. **Finding 3 (Serious — concrete close-out retarget left `git-refused` / `worktree-not-clean-and-merged` stuck in `refused`): Fixed.**
   - `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:227-233` resets `step IN ('worktree', 'branch')` where `state = 'refused' AND (reason IS NULL OR reason NOT IN ('pending-user-approval', 'learning-pending'))` on concrete retarget (`!placeholder`), clearing `reason` and `detail` while keeping `attempts`.
   - Covered by `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts:188-221`.

4. **Finding 4 (Serious — non-`apiConnection` `missing-api-key` + `no-open-session` offered `"Go to chat"` and kept cached `pools`): Fixed.**
   - `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:573-575, 639-642, 732, 743-750` sets `pools = []` when `missingKey` is true in `buildProviderLimitCard()` and sets `action: addKeyAction(...)` (`{ kind: 'add-key', label: 'Settings', providerId }`) in both `buildProviderLimitCard()` and `buildProviderLimitCompact()`.
   - Covered by `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts:518-544`.

5. **Finding 5 (Moderate — spend tile serialized into `card.notice` and stripped with `.replace()`): Fixed.**
   - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:50, 211, 245, 279-281, 291-295` excludes `SPEND_TILE_PREFIX` tiles from `cardNotice()` via `!isSpendTile(tile)` and passes `hasSpendTile` to `providerLimitCardVm()`.
   - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:63-64, 227-228` gates the `'Limits not tracked'` fallback on `!input.hasSpendTile`.
   - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts:266-272` removes the `.replace()` stripping from `reasonOf()`.
   - Covered by `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts:89-102`.

6. **Finding 6 (Moderate — `providerLimitCardVm` duplicated `usageOnly.reason` in `card.notice` and checked `input.notice` text for missing-key): Fixed.**
   - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:197-202, 224-226` checks `snapshot?.unknownReason === 'missing-api-key'` directly when computing `reason` and skips `appendCause` when `usageOnly?.reason` already contains `cause`.
   - Covered by `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts:219-236` and `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts:1447-1448`.

7. **Finding 7 (Minor — `getOrCreateCloseOut` skipped branch-only drift and bypassed `linked`/`running` guards on synthetic paths): Fixed.**
   - `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:202, 219-226, 251-259` admits `incomingPath !== storedPath || value.branch !== row.branch`, promotes `linked = 1` when replacing a placeholder with a linked concrete path, and blocks placeholder replacement while either `worktree` or `branch` is `'running'`.
   - Covered by `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts:223-256`.

8. **Finding 8 (Minor — `PlanLimitRowComponent` gated `"Estimated usage"` on `dense() && adjacentStatus()` while `status()` used `adjacentStatus()` alone): Fixed.**
   - `libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts:241` removes `dense() &&` so the estimate label and `status()` (`:291-297`) share the same `adjacentStatus()` gate.
   - Covered by `libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts:5-43`.

---

## Regression Audit

No regressions introduced (0 Blocking, 0 Serious, 0 Moderate, 0 Minor). Verified areas:

- **`PlanLimitUsageOnlyVm.emptyState?: 'no-usage'` (`plan-limit-card.types.ts:51-53`, `plan-limit-card.component.ts:377-408`, `provider-limit-card.view-model.ts:432-454`):** Only `apiKeyUsageOnly`'s `'no-spend'` path sets `emptyState: 'no-usage'`. For `'unavailable'`, both `emptyApiUsage()` and `hasRealUsageEvidence()` evaluate to `false`, so the card keeps non-quiet error styling, omits `<ptah-state-panel data-testid="plan-limit-usage-empty">`, renders the unavailable reason and Retry button, and avoids duplicate `plan-limit-status` badges. Even if rendered with `layout="bars"`, `emptyApiUsage()` consistently suppresses the `—` metric and keeps a single header status badge.
- **Missing-key `add-key` action & `pools = []` (`provider-limit-card.view-model.ts:573-575, 639-642, 732, 743-750`, `plan-limits-panel.component.ts:312-317`):** `addKeyAction()` matches `apiAccountTile()` (`provider-account-grouping.model.ts:42`), and `PlanLimitsPanelComponent.runAction()` routes `'add-key'` to `openSettings(action.providerId)`. Non-missing-key owners (`claude-cli`, `openai-codex` with `no-open-session`) continue to get `Go to chat`. Dropping `pools` when `missingKey` is true leaves `hit` and `rank` intact (`rank = 5`).
- **Spend-tile exclusion & `hasSpendTile` fallback (`stats-limit-view-model.ts:211, 245, 279-295`, `provider-limit-card-vm.ts:63-64, 227-228`, `inspector-limit-presentation.ts:266-272, 380-399`):** For an owner whose only reading is a spend tile (`windows: []`, `apiKeyUsage` with spend), `hasSpendTile` is `true`, suppressing `'Limits not tracked'` while `inspectorLimitProvider()` renders `extraTiles: [spendTile]`, `cells: []` (no `'No source'` placeholder), and `reason: null`. Owners with `no-spend` or `unavailable` spend emit no spend tile (`plan-limit-tiles.ts:274`), so `hasSpendTile` is `false` and the empty-card fallback is unchanged. Spend + active hit + cooldown yields clean `card.notice` / `model.reason` with no spend text or `'. .'`.
- **Close-out retarget refusal reset & `linked = 1` promotion (`sqlite-task-end.store.ts:202, 215-233, 251-259`, `task-close-out.service.ts:250-366`):**
  - *Policy refusals preserved:* Across `TaskCloseOutService.cleanupSteps()`, the only policy/ordering refusals that should survive a path/branch retarget are `'pending-user-approval'` and `'learning-pending'`, both explicitly excluded by `NOT IN ('pending-user-approval', 'learning-pending')`. All path/branch-bound refusals (`'git-refused'`, `'worktree-not-clean-and-merged'`, `'worktree-removal-pending'`, legacy `'no-task-worktree'`, `NULL`) safely reset to `'pending'` with `attempts` preserved.
  - *No retry loop:* Retargeting fires only when `incomingPath !== storedPath` (both normalized by `normalizeWorkspaceRoot`) or `value.branch !== row.branch`, so repeated calls with the updated path/branch are no-ops. If `branch` resets `'worktree-removal-pending'` while `worktree` stays on a policy refusal, `branch` observes `worktree.state !== 'ok'` once without touching git and returns to `'worktree-removal-pending'`.
  - *`linked = 1` promotion:* Gated on `value.linked === true`, `(placeholder || row.linked)`, and no `'running'` cleanup step on placeholder rows. Production unlinked runs store `worktreePath: '(no linked worktree)'` (`task-close-out.namespace.ts:136, 211`) with `linked = 0`, so `placeholder` and `row.linked` are both `false` and they are never promoted; legacy synthetic placeholder rows (`worktreePath === mainRoot`) now avoid an inconsistent `linked = 0` + concrete worktree state while keeping their existing `'no-task-worktree'` reset scope.

---

## Verdict

**APPROVED** — All 8 findings from `code-logic-review.md` are fixed with targeted regression tests and passing focused Jest and TypeScript checks; no regressions found.
