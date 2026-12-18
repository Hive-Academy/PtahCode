# Code-Logic Review — TASK_2026_2524_f5ce

- **Scope:** `git diff origin/main...HEAD -- apps libs` (commits `90e49e7486`, `e558eb5788`, `52f615a81b`, `14a609f630`)
- **Context read:** `.ptah/specs/TASK_2026_2524_f5ce/triage.md`, `.ptah/specs/TASK_2026_2524_f5ce/decisions.md`
- **Skill availability:** `review-logic` is not registered in the CLI `<skills>` catalog; loaded and applied the workspace command prompt `.claude/commands/review-logic.md` (`plugins/ptah-core/commands/review-logic.md`) alongside task-specific correctness and boundary checks.
- **Focused checks run (all passing):**
  - `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts` (44/44)
  - `apps/ptah-electron/src/di/task-end-hook-composition.spec.ts` (35/35)
  - `libs/frontend/ui/src/lib/plan-limits/{plan-limit-badge,plan-limit-card,plan-limit-ring-row,plan-limit-row}.component.spec.ts` & `provider-model-picker.component.spec.ts` (139/139)
  - `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/{plan-limit-tiles.reasons,provider-limit-card-vm,stats-limit-view-model,inspector-limit-presentation}.spec.ts` (150/150)
  - `libs/frontend/dashboard/src/lib/components/plan-limits/{provider-limit-card.view-model,plan-limits-panel.component}.spec.ts` (64/64)

---

## Findings

### Blocking

#### 1. Empty API-key detection uses a brittle `API key · ` display-string prefix and mislabels an unavailable spend record as `"No usage recorded yet"`
- **Location:** `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:183-190`, `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:377-383`, `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts:421-433`
- **Why it is wrong:**
  1. `emptyApiUsage()` matches whenever `!pools.length && !!usageOnly?.summary.startsWith('API key · ') && !usageOnly.cells.length && !usageOnly.spendRows?.length && (!primary || primary.muted)`. When `readApiSpend` returns `state: 'unavailable'` (spend ledger could not be read), `apiKeyUsageOnly()` (`libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:432-440`) emits `summary: 'API key · usage unavailable'`, `cells: []`, and `primary.muted: true`. `emptyApiUsage()` therefore evaluates to `true` and renders `<ptah-state-panel state="empty" body="No usage recorded yet" />` directly above `<ptah-plan-limit-usage-rows>` whose reason text says `"Usage data unavailable. Ptah could not read its spend record."`. This contradicts the adjacent error copy and breaks the codebase invariant that unavailable/unknown spend must never be shown as empty/zero (`readApiSpend` in `libs/frontend/core/src/lib/services/api-spend-usage.ts:99-103`). The test at `plan-limit-card.component.spec.ts:421` currently codifies this bug by asserting `'API key · usage unavailable'` renders `"No usage recorded yet"`.
  2. Matching English display copy (`summary.startsWith('API key · ')`) inside `@ptah-extension/ui` couples a shared presentation component to `libs/frontend/dashboard`'s internal string formatting (`PlanLimitUsageOnlyVm.summary` is documented as a display digest, not a state discriminator). Any copy change, localization, or alternate adapter silently breaks quiet/empty-state rendering; it also avoids colliding with `MISSING_API_KEY_LABEL` (`'API key missing. Add it in Settings.'`) only by virtue of the middot character. Additionally, `emptyApiUsage()` is not gated on `rings()`, so a non-ring (`bars` / `dense`) card would still inject `<ptah-state-panel>` and suppress `showMetric()`.
- **Proposed fix:**
  Add an explicit typed discriminator on `PlanLimitUsageOnlyVm` (`libs/frontend/ui/src/lib/plan-limits/plan-limit-card.types.ts`), e.g. `readonly emptyState?: 'no-usage' | 'unavailable'` (or `readonly emptyBody?: string`), set by `apiKeyUsageOnly()` in `provider-limit-card.view-model.ts`:
  - Emit `emptyState: 'no-usage'` **only** when `usage.state === 'no-spend'`.
  - For `usage.state === 'unavailable'`, do **not** render `"No usage recorded yet"` (either omit the empty panel so the unavailable notice and `Cost unavailable` / Retry state remain honest, or render a dedicated error/unavailable state panel).
  - Replace `usageOnly?.summary.startsWith('API key · ')` in `PlanLimitCardComponent.emptyApiUsage` with a check on that typed field (and gate on `this.rings()` if the compact empty panel is intended for Analytics ring cards), and update `plan-limit-card.component.spec.ts:421` to verify `'no-spend'` shows `"No usage recorded yet"` while `'unavailable'` does not.

---

### Serious

#### 2. `plan-limits-cards.shot.ts` asserts every fixture owner renders a `provider-limit-card`, which fails on `grok:cli` (rendered as a compact chip)
- **Location:** `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts:99-104` (committed diff `14a609f630`)
- **Why it is wrong:**
  In `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.fixtures.ts:150-154`, owner #4 (`grok:cli`, `providerId: 'grok'`) has `windows: []`, `status: 'cli-unavailable'`, `statusReason: 'cli-not-signed-in'`, and no `localUsage` or `apiKeyUsage`. `groupProviderAccounts()` (`provider-account-grouping.model.ts:79-97`) places `grok:cli` in `withoutReadings`, and `isUsageOnlyOwner(grok)` (`provider-limit-card.view-model.ts:562-570`) returns `false` because its status is `'cli-unavailable'` rather than `'no-usage-source'`. Consequently, `PlanLimitsPanelComponent` (`plan-limits-panel.component.ts:261-263, 287-289`) renders `grok:cli` under `compacts()` as `[data-testid="provider-limit-chip"][data-provider="grok"]`, **not** as `[data-testid="provider-limit-card"][data-provider="grok"]`. The loop at lines 99–104 asserts `provider-limit-card` + `plan-limit-card` for every `owner` in `snapshot.owners` (even noting `"A compact chip is not a card"`), so the committed capture script fails on `grok:cli`.
  *(Note: an uncommitted working-tree edit on `plan-limits-cards.shot.ts` was observed relaxing the locator to `[data-testid="provider-limit-card"]${provider}, [data-testid="provider-limit-chip"]${provider}`; while that unblocks `grok:cli`, accepting either a card or a chip for every owner lets a regression that demotes `codex-api` or `gemini-api` to a chip pass silently.)*
- **Proposed fix:**
  Partition the assertions explicitly in `plan-limits-cards.shot.ts` so the four card-bearing fixture owners (`codex`, `anthropic`, `codex-api`, `gemini-api`) strictly assert `[data-testid="provider-limit-card"][data-provider="..."]` containing `plan-limit-card`, while `grok` strictly asserts `[data-testid="provider-limit-chip"][data-provider="grok"]` (or, if `grok:cli` is meant to exercise the `no-usage-source` card state rather than a compact chip, update the fixture owner's status to `'no-usage-source'`).

#### 3. Concrete close-out worktree replacement leaves real prior-path refusals (`git-refused`, `worktree-not-clean-and-merged`) stuck in `refused`
- **Location:** `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:225-228`
- **Why it is wrong:**
  When `getOrCreateCloseOut` replaces `worktree_path` and `branch` on an existing linked run (lines 213–228), the follow-up step-reset query only resets steps matching `AND state = 'refused' AND reason = 'no-task-worktree'`. Across the entire repository, `'no-task-worktree'` is never written by production code; when `TaskCloseOutService.cleanupSteps` refuses an earlier wrong/stale concrete worktree path, it writes `reason = 'git-refused'` (`task-close-out.service.ts:363`, covering `TaskCleanupAdapter`'s ineligible/missing/wrong-branch refusals) or `reason = 'worktree-not-clean-and-merged'` (`task-close-out.service.ts:353`), and `branch` writes `reason = 'worktree-removal-pending'`. Leaving `'git-refused'` / `'worktree-not-clean-and-merged'` in `state = 'refused'` after updating `worktree_path` has two consequences:
  1. `TaskCloseOutService.canStartStep()` (`task-close-out.service.ts:331-336`) only auto-retries `refused` steps with reasons `'pending-user-approval'`, `'worktree-removal-pending'`, or `'learning-pending'`, so automatic retries will never re-inspect the newly replaced worktree.
  2. `closeOutStatus` reports the new `worktreePath` paired with a stale refusal reason/detail that belonged to the old path.
- **Proposed fix:**
  When replacing `worktree_path`/`branch`, reset path-dependent refusals on `'worktree'` and `'branch'` while keeping policy/ordering refusals (`'pending-user-approval'`, `'learning-pending'`) and preserving `attempts`:
  ```sql
  UPDATE task_close_out_steps
  SET state = 'pending', reason = NULL, detail = NULL, updated_at = ?
  WHERE run_id = ? AND step IN ('worktree', 'branch')
    AND state = 'refused'
    AND (reason IS NULL OR reason NOT IN ('pending-user-approval', 'learning-pending'))
  ```
  Add a unit test in `sqlite-task-end.store.spec.ts` covering replacement after `'git-refused'` and `'worktree-not-clean-and-merged'` while confirming `'pending-user-approval'` / `'learning-pending'` are preserved.

#### 4. Non-`apiConnection` owners with `missing-api-key` and `no-open-session` still offer `"Go to chat"` instead of `"Settings"`
- **Location:** `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:647-655`, `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:727`, `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:738-745`
- **Why it is wrong:**
  In `apiSpendCard()` (`gemini-api` / `codex-api`), `tile` comes from `apiAccountTile()`, which provides `{ kind: 'add-key', label: 'Settings', providerId }`. By contrast, `buildProviderLimitCard()` and `buildProviderLimitCompact()` get `tile` from `buildPlanTile()` -> `tileAction()` (`plan-owner.model.ts:249-276`), which checks `status === 'service-unavailable' && unavailableReason === 'no-open-session'` and returns `{ kind: 'open-session', label: 'Go to chat' }` (and returns `null` for non-`ollama-cloud` `unsupported-config`). When a non-`apiConnection` owner (e.g. an Anthropic API-key credential or Ollama Cloud) arrives with `unknownReason: 'missing-api-key'` alongside `status: 'service-unavailable', unavailableReason: 'no-open-session'`, both functions display `MISSING_API_KEY_LABEL` (`"API key missing. Add it in Settings."`) while keeping `action: tile.action` = `"Go to chat"`. In addition, if `buildProviderLimitCard()` sees `missingKey` on a snapshot that still carries cached `windows`, it builds `pools` and leaves them populated on `vm.pools` alongside `usageOnly: missingKeyBody.usageOnly` (unused by the card body template).
- **Proposed fix:**
  In `buildProviderLimitCard()` and `buildProviderLimitCompact()`, when `missingKey` is true, set `action: { kind: 'add-key', label: 'Settings', providerId }` (matching `apiSpendCard` and `PlanLimitsPanelComponent.runAction`) and keep `pools = []` in `buildProviderLimitCard()`. Add a spec case in `provider-limit-card.view-model.spec.ts` for a non-`apiConnection` `missing-api-key` owner with `unavailableReason: 'no-open-session'`.

---

### Moderate

#### 5. Spend tile is injected into `card.notice` by `cardNotice()` and stripped with a brittle `.replace()` in `reasonOf()`
- **Location:** `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts:266-275`, `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:288`
- **Why it is wrong:**
  Because `spendTiles()` gives the tile `id: 'plan-status:spend:' + owner.key` with `kind: 'status'` and no `unavailableReason`, `cardNotice()` (`stats-limit-view-model.ts:288`) matches `tile.kind === 'status' && tile.id.startsWith('plan-status:') && !tile.unavailableReason` and appends `"$1.23: API key spend today"` into `card.notice`. `inspector-limit-presentation.ts:270` then tries to reverse this by running `notice?.replace(`${spend.value}: ${spend.resetLine}`, '').replace(/^\. |\. $/g, '')`. When `card.notice` also contains a leading `hitNotice` and a trailing `cooldown` (e.g. `"Limit hit … . $1.23: API key spend today. Cooldown: until …"`), `.replace()` removes only the middle token, producing malformed punctuation `". . "` in the rendered `dial-notice`. Meanwhile, `vm.sessionProviderCard.notice` itself is polluted with spend text that is not a notice.
- **Proposed fix:**
  Exclude spend tiles in `stats-limit-view-model.ts:288` (`!tile.id.startsWith(SPEND_TILE_PREFIX)`), so `cardNotice()` never serializes spend tiles into `card.notice`, and remove the string-replacement workaround from `inspector-limit-presentation.ts:266-274`.

#### 6. `providerLimitCardVm` duplicates `usageOnly.reason` inside `card.notice` on a `no-usage-source` lane card with another notice, and detects missing-key via `input.notice` text
- **Location:** `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts:216-224`
- **Why it is wrong:**
  1. On a `no-usage-source` lane row (`providerRow` in `stats-limit-view-model.ts:200`), `plan-status:` tiles are filtered out of `windows`. If that owner also has an active cooldown, `cardNotice(windows)` passes `input.notice = 'Cooldown: until ...'` (without `reason`). Previously `input.notice || reasonNotice` kept `reason` out of `notice` when `input.notice` was supplied. Now `appendCause` evaluates to `true` and builds `notice = 'Cooldown: until .... <reason>'`. Because `c.notice !== c.usageOnly?.reason`, `PlanLimitCardComponent` (`plan-limit-card.component.ts:242`) renders `<reason>` twice: once inside `<ptah-plan-limit-usage-rows>` and again inside `[data-testid="plan-limit-notice"]`.
  2. Suppressing the route reason via `!supplied?.includes(MISSING_API_KEY_LABEL)` (line 219) relies on callers passing `MISSING_API_KEY_LABEL` in `input.notice`. If `providerLimitCardVm` is called without `input.notice` for a snapshot with `unknownReason: 'missing-api-key'` and `unavailableReason: 'no-open-session'`, it emits `NO_OPEN_SESSION_LABEL` instead of `MISSING_API_KEY_LABEL`.
- **Proposed fix:**
  Check `snapshot?.unknownReason === 'missing-api-key'` directly when computing `reason` (returning `MISSING_API_KEY_LABEL` so the route `unavailableReason` never leaks even when `input.notice` is omitted), and prevent appending `cause` when `usageOnly !== null && supplied && usageOnly.reason === cause`.

---

### Minor

#### 7. `getOrCreateCloseOut` skips branch-only drift on the same worktree path and bypasses `row.linked`/`running` guards on synthetic paths
- **Location:** `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:218-221`
- **Why it is wrong:**
  1. Line 218 requires `incomingPath !== storedPath`, so if a linked run stored the right `worktreePath` with a stale `branch`, retrying with the same path and corrected `branch` will not update `branch`.
  2. Line 220 writes `(storedPath === storedRoot || (row.linked && this.canReplaceCloseOutWorktree(row.runId)))`. If an unlinked row ever had `worktreePath === mainRoot`, a `value.linked: true` call updates `worktree_path` and `branch` without setting `linked = 1` (leaving `linked = 0` with a concrete worktree path), and if either cleanup step were `running` on a synthetic row, the left disjunct would not check for `running`.
- **Proposed fix:**
  Allow replacement when `incomingPath !== storedPath || value.branch !== row.branch` (still requiring `incomingPath !== incomingRoot` and `value.branch.trim() !== ''`), and on the `storedPath === storedRoot` branch require `row.linked` (or explicitly guard against `running` steps on both branches).

#### 8. `PlanLimitRowComponent` gates `"Estimated usage"` on `dense() && adjacentStatus()` while `status()` gates `statusBadgeFor()` on `adjacentStatus()` alone
- **Location:** `libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts:241`
- **Why it is wrong:**
  `status()` (`plan-limit-row.component.ts:291-297`) calls `statusBadgeFor(this.row())` whenever `adjacentStatus()` is `true`, independent of `dense()`. If any caller uses `<ptah-plan-limit-row [adjacentStatus]="true" />` with default `density="comfortable"` on an estimated healthy row, `statusBadgeFor` withholds `"OK"` while line 241 skips `"Estimated usage"` because `dense()` is `false`, leaving the status slot wordless. (All current in-repo callers pass `[adjacentStatus]="dense()"` or `density="dense" [adjacentStatus]="true"`, so no live surface hits this today.)
- **Proposed fix:**
  Remove `dense() &&` from line 241 so the estimate label condition matches `status()`'s `adjacentStatus()` gate.

---

## Verified Clean Areas

- **`apps/ptah-electron/src/di/task-end-hook-composition.ts:584-589`:** Catching `GitInvalidRefError` from `GitInfoService.readPrStatus` (which delegates to `GitHubPrStatusReader.read` -> `assertSafeRef`) and returning `{ kind: 'unknown' }` without `lookupFailed` cleanly routes `task-close-out.namespace.ts:188` to refusal/fallback and prevents `task-pr-reconcile-scan.ts:119-128` from scheduling retry continuations, while `createPrStatusPort` (`openPrStatus`) remains fail-safe (`PR_ERROR`).
- **`sqlite-task-end.store.ts` transaction & conflict handling:** All reads/writes in `getOrCreateCloseOut` execute synchronously in one SQLite transaction; `fields.length > 0` records `identity_conflict` without mutating `worktree_path`/`branch`, and matching observations clear conflicts; completed `memory`/`learning` steps are never reset; `TaskCloseOutService.cleanupSteps` transitions `worktree` to `'running'` synchronously before any `await`, preventing replacement while removal is in flight.
- **`libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:714-728`:** `toolUseSummary` handles empty/loading (`null`), all-unknown (`N model(s) · tool use unknown`), none-unknown (`N model(s) · M support(s) tool use`), and mixed (`… · K unknown`) accurately, with `supportsToolUse: true` taking precedence over `toolUseUnknown: true` without double-counting.
- **`libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.ts:113` & `plan-limit-ring-row.component.ts:28-35, 73-86`:** `statusBadgeFor` withholds `OK` only for striped ok rows while preserving `stale`, `At limit` (estimated/confirmed), and `Near limit`. `PlanLimitRingRowComponent` uses `row.percent ?? 0`; because `window-state.ts:250` emits `'limit-reached'` strictly for active non-estimated exhaustion (`estimate-only` handles estimated 100%), confirmed limit hits fill to 100% and never display `"Estimated usage"` even when `usedSource === 'estimated'`.
- **`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts:113-183` (#1807):** Adding to `represented` only on single-owner groups (and initializing with `sessionOwnerKey`) ensures mixed lane groups (`Multiple accounts`) do not hide configured `ollama-cloud` / `grok` account cards, while single-owner groups and the session owner still avoid duplicate cards.
- **CLI-session `no-open-session` regression check (`plan-limit-tiles.ts:300-366`):** Claude/Codex owners with `status: 'service-unavailable', unavailableReason: 'no-open-session'` and no `unknownReason: 'missing-api-key'` take the unchanged route-reason path and keep `NO_OPEN_SESSION_LABEL` and `Go to chat`.
- **`apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts:99-105, 212-220`:** Selectors (`ptah-inspector-limits-lanes`, `[data-testid="limit-cell"][data-provider-id="session-provider"]`, `limit-cell-name`) and all five `SESSION_LABELS` match `InspectorLimitsLanesComponent`, `InspectorLimitsDialsComponent`, and `sessionProviderLabel()` / `planConnectionDisplayName()`.

---

## Verdict

**REVISE** — 1 Blocking, 3 Serious, 2 Moderate, 2 Minor findings.
