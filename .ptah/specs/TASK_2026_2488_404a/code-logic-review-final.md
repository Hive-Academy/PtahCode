# Code Logic Review (Final) — `TASK_2026_2488_404a`

> **Scope:** Whole task diff `git diff main...HEAD` (6 commits, HEAD `0fe300959b`: `31733d738b`, `5fe3b102ac`, `fe43634481`, `a4f899bda7`, `d396b95cdd`, `0fe300959b`; 57 files changed). Earlier resolved findings from `code-logic-review-ac.md` (`F1`–`F6`) are not repeated. `M1` and `M2` from `code-logic-review-b.md` are knowingly deferred per `decisions.md` (D15) and excluded from new-finding counts.
>
> **Provenance note (`decisions.md` D16):** Weaker-evidence label — this reviewer family wrote partial Batch B edits earlier in the task (completed by Codex and previously reviewed in `code-logic-review-b.md`). All four final-review focus areas were audited independently at HEAD by full-file reads, caller tracing, `ptah_get_diagnostics`, and 572 focused Jest tests.

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | **8/10**                             |
| Assessment          | **APPROVED**                         |
| Blocking issues     | 0                                    |
| Serious issues      | 0                                    |
| Moderate issues     | 1 (new; `M1`, `M2` knowingly deferred) |
| Minor issues        | 1                                    |
| Failure modes found | 1 (new)                              |

**Score justification (8/10 — "sound"):**
- **Separates from 5–6 ("real gaps"):** Zero Blocking and zero Serious defects across the entire 6-commit diff. Commit `fe43634481` resolves the `analytics:spendSummary` `ZodError` root cause cleanly with a linear-time `modelIdSchema`, preserves strict validation on `providerId`/`sourceId`/`sessionId`, keeps original IDs for pricing and deduplication, merges invalid IDs into `UNATTRIBUTED_MODEL_ID` / `UNKNOWN_USAGE_PROVIDER_ID` without losing counts or costs, and emits at most one sanitized warning per summary. Commit `5fe3b102ac`'s fix round resolves `M3` (held slash commands are restored to the composer and settled once on `SESSION_FOLDER_UNAVAILABLE`, and `FAILURE_REASON` names the unavailable folder) and `m1` (4 targeted regression tests). All external callers of changed exported symbols compile and remain behaviorally compatible, and `electron-launcher.ts` preserves the normal e2e default path when `PTAH_E2E_DIST_DIR` is unset or empty.
- **Separates from 9–10 ("exemplary"):** One Moderate cross-surface edge case in an external caller (`CommandCenterSessionCoordinator.send` does not surface `SESSION_FOLDER_UNAVAILABLE` copy or expose a retry clear control on the Command Center surface), two knowingly deferred Moderate items (`M1`, `M2` from `code-logic-review-b.md`), and one Minor test-coverage gap for multi-invalid-ID merging and invalid ledger `session_id`/`providerId` rows in `usage-summary.service.spec.ts`.

---

## Findings Table

| ID | Severity | File:Line | Defect | Fix |
| --- | --- | --- | --- | --- |
| **F-M1** | **Moderate** | `libs/frontend/command-center/src/lib/model/session-coordinator.ts:524-534` (callee: `libs/frontend/chat/src/lib/services/message-sender.service.ts:93,764-772`) | `CommandCenterSessionCoordinator.send` calls `MessageSenderService.send` directly on a surface that does not render `ChatInputComponent`. If a Command Center tab (e.g., a resumed worktree session chosen via `openAllSessions()` → `chooseSession()`) fails with `SESSION_FOLDER_UNAVAILABLE`, `MessageSenderService` marks `SessionFolderUnavailableStore` for `tabId` and returns `{ success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE', errorAlreadyShown: true }`. Command Center ignores `result.errorCode`/`result.error`, shows only the generic toast `"Could not send the Command Center message."`, and exposes no `"Enable retry"` button, leaving that tab blocked before RPC even after the folder returns until the user opens the tab in Chat/Canvas, starts a new Command Center session, or switches workspace. No data loss (`attachments?.removeSent()` is skipped on `!result.success`). | Surface `result.error` when `result.errorCode === SESSION_FOLDER_UNAVAILABLE_CODE` in `CommandCenterSessionCoordinator.send`, and export `SessionFolderUnavailableStore` from `@ptah-extension/chat` (or provide a clear-on-explicit-retry hook) so Command Center users can clear the block on that surface. |
| **F-m1** | **Minor** | `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:307-331,349`, `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:364-466` | Unit tests verify `<synthetic>` bucketing for a single ledger row and a live row alongside `opus[1m]`, plus single-warning throttling, but do not directly assert (1) additive token/cost merging when two distinct invalid model IDs (e.g. `<synthetic>` and `<error>`) collapse into `UNATTRIBUTED_MODEL_ID` on the same day, or (2) omission of an invalid ledger `row.session_id` in `getWorkspaceTopSessions` and fallback of an invalid `providerId` to `UNKNOWN_USAGE_PROVIDER_ID`. | Add focused cases in `usage-summary.service.spec.ts` covering two distinct invalid models summing into one `UNATTRIBUTED_MODEL_ID` fact, an invalid `providerId`, and an invalid ledger `session_id` in `topRows`. |

*(Knowingly deferred from `code-logic-review-b.md`, not re-counted: `M1` — `backgroundTabsRevision()` tracking in `SessionFolderUnavailableStore.key()`; `M2` — seeding `SessionFolderUnavailableStore` from `SessionLoaderService` `session:resume` failures.)*

---

## Focus Area Audits

### 1. Commit `fe43634481` — Usage Analytics & Shared RPC Analytics Schema

Reviewed full files:
- `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:1-111`
- `libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts:1-111`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:1-740`
- `libs/backend/usage-analytics/src/lib/usage-summary-status.ts:1-273`
- `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts:1-128`
- `libs/shared/src/lib/providers/usage-attribution.ts:1-73`

Checks verified:
1. **Model-ID regex & strictness (`rpc-analytics.types.ts:3-4,23,37`):**
   - `id = z.string().min(1).max(160).regex(/^[\w.\-:/]+$/)` remains unchanged for `providerId`, `sourceId`, and `sessionId` (rejects `<`, `>`, spaces, `@`, `[`, `]`, `(`, `)`).
   - `modelIdSchema = z.string().min(1).max(160).regex(/^[\w.\-:/@[\]()]+(?: [\w.\-:/@[\]()]+)*$/)` is linear-time (no catastrophic backtracking: space is excluded from the token class), rejects markup (`<script>`, `<synthetic>`), leading/trailing/consecutive spaces, empty strings, and `>160` chars, and accepts `[1m]`, `@1m`, `Gemini 3.1 Pro (High)`, and `UNATTRIBUTED_MODEL_ID` (`'__unattributed__'`).
2. **All schema consumers verified (7 files via `ptah_grep`):**
   - `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts:114` (`UsageSummarySchema.parse`) — 10/10 tests pass.
   - `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:122,130,350,549` — 92/92 tests pass.
   - `libs/backend/usage-analytics/src/lib/usage-summary-status.ts:219` (`usableModel` uses `UsageTopSessionSchema.shape.modelId.safeParse`) — now accepts bracketed Codex models while still rejecting `<synthetic>`/sentinels.
   - `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts:119` (renderer `UsageSummarySchema.safeParse`) — imports the shared schema directly; no mismatch with host.
   - `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts:552,588,637` + `usage-cost-donut.component.ts:83` + `usage-formatting.ts:350` — `slice.id` is used only in Angular `@for (...; track slice.id)` (never CSS/SVG `url(#...)`), and `UNATTRIBUTED_MODEL_ID` renders as `'Unattributed model'`; 46/46 dashboard tests pass.
3. **Invalid-ID bucketing preserves counts & costs (`usage-summary.service.ts:307-331,452-508`):**
   - Ledger loop (`:307-331`) runs `outputId` before building `key` and sums `inputUncachedTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd`, and `knownCostUsd` (`mergeKnownCost`) into any existing `groups` entry.
   - Live loop (`:452-508`) runs `outputId` after `seen.has(dedupKey)`, `ledgerHoldsTurn`, and `this.pricing.price(contribution, catalogBudget)` (`:450`), then sums tokens, `costUsd`, `cacheSavingsUsd`, and `requestCount` into `groups`, and merges into `sessionModels` under `[providerId, modelId]`.
   - Invalid `sessionId` is omitted from rankings (`validSession` at `:349` for ledger top sessions and `:460` for live sessions) while keeping facts intact.
4. **Pricing lookups & deduplication use original IDs (`usage-summary.service.ts:442-456`):**
   - `dedupKey` (`:442`), `ledgerHoldsTurn` (`:449`), and `this.pricing.price(contribution, catalogBudget)` (`:450`) all execute before `outputId` (`:454-456`). Ledger valuation (`:258-280`) also runs directly on raw SQLite rows before fact projection.
5. **One warning per summary, no raw invalid values (`usage-summary.service.ts:120-136`):**
   - Shared `let warnedInvalidId = false` gates both `outputId` (`{ field }` only) and `validSession` (`{ sourceId }` where `sourceId` is `'claude-ledger'` or already-sanitized `factSourceId`). Raw invalid values never enter logs.

### 2. Batch B Fix Round (`5fe3b102ac`: `follow-up-queue.service.ts` + `message-sender.service.ts`)

Reviewed full relevant paths:
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:151-175,1672-1742`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts:882-895,1323-1339`
- `libs/frontend/chat/src/lib/services/message-sender.service.ts:80-235,735-810,955-995,1069-1120,1197-1205,1422-1460`

Checks verified:
- `FAILURE_REASON` (`follow-up-queue.service.ts:155`) maps `[SESSION_FOLDER_UNAVAILABLE_CODE]` (`'SESSION_FOLDER_UNAVAILABLE'`, validated by `parseRpcUserErrorCode`) to `"the session's folder is not available"`.
- `sendCommand` (`:1679,1703-1713`) retains `outcome: SendOutcome | undefined` and routes `outcome?.errorCode === SESSION_FOLDER_UNAVAILABLE_CODE` to `this.fail(clientMessageId, FAILURE_REASON[SESSION_FOLDER_UNAVAILABLE_CODE])`.
- `this.fail` (`:1726-1742`) cancels any receipt check, settles the entry once (`this.store.settle(clientMessageId, 'failed')` returns `null` if already closed/cancelled, preventing double-settle or stale restore), restores `entry.content` via `this.toComposer`, and displays the folder-specific error banner, before `this.pump(tabId)` drains subsequent items (which now hit the pre-RPC block in `submitQueuedFollowUp` without firing an RPC).
- All non-folder command failures retain their existing handling (`else if (this.store.settle(clientMessageId, 'failed'))`).
- All `m1` regression tests in `message-sender.service.spec.ts` and `usage-vitals.cache.spec.ts` pass.

### 3. External Callers of Changed Exported Symbols

See **Callers Checked** table below. Note: `ptah_get_dependents` returned `incomplete: true` (`fileInGraph: false`, 5,000-file graph cap), so every symbol was verified via both `ptah_lsp_references` and exhaustive worktree-wide `ptah_grep` (git engine). Every external caller compiles cleanly and behaves correctly except the Moderate cross-surface UX gap noted in **F-M1** (`CommandCenterSessionCoordinator.send`).

### 4. E2E Launcher & Preview Spec (`d396b95cdd`)

Reviewed in full:
- `apps/ptah-electron-e2e/src/support/electron-launcher.ts:1-170`
- `apps/ptah-electron-e2e/missing-worktree-preview.config.ts:1-15`
- `apps/ptah-electron-e2e/src/specs/missing-worktree-preview/missing-worktree-preview.shot.ts:1-218`
- `apps/ptah-electron-e2e/playwright.config.ts:1-53`

Checks verified:
- `resolveElectronEntry()` (`electron-launcher.ts:81-95`): checks `const distDir = process.env['PTAH_E2E_DIST_DIR']; if (distDir) return path.resolve(distDir, 'main.mjs');`. When unset or `''`, it falls through to the exact unchanged default `path.resolve(__dirname, '..', '..', '..', '..', 'dist', 'apps', 'ptah-electron', 'main.mjs')`.
- Normal e2e config (`playwright.config.ts:21`) matches only `['**/*.spec.ts']`, so `missing-worktree-preview.shot.ts` is completely opt-in via `missing-worktree-preview.config.ts`.
- `missing-worktree-preview.shot.ts:135-155` restores the temporarily renamed scratch repo directory inside `finally`.

---

## Five Logic Questions

### 1. How does this fail silently?
- **No silent data loss or silent error swallowing found.**
  - `UsageAnalyticsService` (`usage-summary.service.ts:120-136,307-331,454-508`): invalid model/provider/source IDs are bucketed (never dropped), preserving token counts and costs, and emit one `console.warn` (`[UsageAnalytics] Invalid usage id replaced`) per summary; invalid session IDs emit one warning and omit only the ranking row while keeping facts.
  - `FollowUpQueueService.sendCommand` (`follow-up-queue.service.ts:1706-1708`): held slash commands refused with `SESSION_FOLDER_UNAVAILABLE` are restored to the composer via `this.fail(...)` instead of being silently dropped after `MessageSenderService` withdraws the optimistic prompt.
  - `ArtifactStore.adoptPublishResult` (`artifact.store.ts:99-108`): returns `null` without warning only for strictly validated public MCP replies whose full record is not yet cached (waiting for the host `artifact:published` notification or list); extra keys or invalid URLs still warn and return `null`.

### 2. What user action produces unexpected behaviour?
- **Sending from Command Center on a resumed tab whose folder is missing (`session-coordinator.ts:524-534`, Finding F-M1):** The user sees `"Could not send the Command Center message."` rather than the missing-folder explanation, and has no `"Enable retry"` button on the Command Center page to clear `SessionFolderUnavailableStore` if the folder is later restored without switching views or opening a new Command Center session.
- **Standard Chat composer (`chat-input.component.ts:174-190`) and Session details Git section (`inspector-git-section.component.ts:174-196`):** Both present explicit inline status/alert UI with non-trapping recovery paths (`Enable retry` / background 5 s→15 s→60 s probe).

### 3. What input data produces a wrong answer?
- **Analytics IDs (`rpc-analytics.types.ts:3-4`):** Non-model IDs remain strictly bounded by `/^[\w.\-:/]+$/`; `modelIdSchema` rejects HTML/angle brackets, control chars, leading/trailing/double spaces, and strings `>160` chars. `UNATTRIBUTED_MODEL_ID` (`__unattributed__`) and `UNKNOWN_USAGE_PROVIDER_ID` (`unknown`) satisfy their respective schemas.
- **Blank git root paths (`unavailable-git-roots.store.ts:59,67`):** Rejected before `normalizeWorkspaceRoot`, preventing `""` from aliasing `'/'`.
- **Vitals backoff (`vitals-load.ts:105-108`):** `Math.min(this.maxRetryMs, this.errorRetryMs * 2 ** (this.consecutiveFailures - 1))` safely clamps to `maxRetryMs` even at extreme failure counts (`>1024`).

### 4. What happens when a dependency fails?
- **SQLite / live usage source / pricing failures (`usage-summary.service.ts:282-291,376-383,516-528`):** Handled as partial/unavailable statuses; `UsageSummarySchema.parse` still fails closed on structural corruption of non-ID fields (mapped by `AnalyticsRpcHandlers` to `PERSISTENCE_UNAVAILABLE`). On the renderer, `UsageVitalsCache` backs off `30s → 60s → 120s → 240s → 300s` with one warning per episode and retains last-known `ready` data.
- **Host RPC failures on missing git roots (`rpc-call.util.ts:109-120`, `unavailable-git-roots.store.ts:66-108`):** `errorCode` is extracted additively without altering `error` text; `GIT_ROOT_PROBE_FAILED` stays out of pause mode; transport rejections in background probes reschedule at 5 s/15 s/60 s and respect `DestroyRef`.
- **Schema dynamic import failure in `ArtifactStore` (`artifact.store.ts:114-117`):** Caught, logged as a warning, and returns `null`.

### 5. What is missing that the requirements never mentioned?
- **Command Center surface integration (`session-coordinator.ts:524-534`, Finding F-M1):** `MessageSenderService` is shared with `CommandCenterSessionCoordinator`, which does not mount `ChatInputComponent` and therefore lacks the missing-folder explanation and `"Enable retry"` button when its tab hits `SESSION_FOLDER_UNAVAILABLE`.
- **Additive multi-invalid-ID merge test (`usage-summary.service.spec.ts`, Finding F-m1):** Verifying two distinct malformed model IDs summing into one `UNATTRIBUTED_MODEL_ID` bucket.

---

## Failure Modes

### Command Center Tab Stuck Blocked After `SESSION_FOLDER_UNAVAILABLE` (F-M1)
- **Trigger:** User opens Command Center, chooses an existing session (via `openAllSessions()` → `chooseSession()`) whose saved working directory is missing on disk, attempts to send, and later restores the folder on disk.
- **Symptom:** First send shows generic toast `"Could not send the Command Center message."`; subsequent sends fail immediately before RPC with the same generic toast and no `"Enable retry"` control on the Command Center page.
- **Evidence:** `libs/frontend/command-center/src/lib/model/session-coordinator.ts:524-534` and `libs/frontend/chat/src/lib/services/message-sender.service.ts:93,764-772`.
- **Current handling:** `MessageSenderService` blocks the tab in `SessionFolderUnavailableStore` and returns `{ success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE', errorAlreadyShown: true }`; Command Center only checks `!result.success` and calls `this.fail('Could not send the Command Center message.')`. User can work around by switching to Chat/Canvas for that tab (which renders `"Enable retry"`) or starting a new Command Center tab.
- **Recommendation:** Surface `result.error` for `SESSION_FOLDER_UNAVAILABLE` in Command Center and expose a retry clear path on that surface.

---

## Callers Checked

| Exported Symbol | File | External Callers Checked (Outside Diff) | Result |
| --- | --- | --- | --- |
| `UsageFactSchema`, `UsageTopSessionSchema`, `UsageSummarySchema` | `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts` | `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts:114`, `libs/backend/usage-analytics/src/lib/usage-summary-status.ts:219`, `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts:552,588,637` (+ `usage-cost-donut.component.ts:83`, `usage-formatting.ts:350`) | **OK** — all consumers share the widened model-ID schema; `usage-cost-donut` uses `modelId` only for Angular `track`; 10/10 handler + 46/46 dashboard tests pass. |
| `RpcCallResult`, `rpcCall` | `libs/frontend/core/src/lib/services/rpc-call.util.ts` | `libs/frontend/git-ui/src/lib/commit/commit-composer.component.ts:147,754`, `libs/frontend/git-ui/src/lib/review-canvas/tree-mutation-tracker.ts:23,72`, `libs/frontend/git-ui/src/lib/services/review-diff.service.ts:712`, `libs/frontend/git-ui/src/lib/services/source-control.service.ts:140` | **OK** — additive optional `errorCode?: string`; no caller performs strict object equality or schema-rejects extra keys on `RpcCallResult`; `error` string formatting unchanged. |
| `UnavailableGitRootsStore` | `libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts` | `libs/frontend/git-ui/src/lib/services/worktree.service.ts:48,336`, `libs/frontend/git-ui/src/lib/services/git-dock-scope.store.ts:289-290,338` (+ spec), `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts:322,603`, `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts:385` | **OK** — `WorktreeService` `clear()` resumes paused roots cleanly on `'created'`; `GitDockScopeStore` `mark()` no-ops on paused roots (`probes.has(...)`) and excludes `roots()`; `CompactSessionCardComponent` reads `roots()` safely; `git-dock-scope.store.spec.ts` passes. |
| `VitalsLoadCache` | `libs/frontend/chat/src/lib/services/vitals/vitals-load.ts` | `libs/frontend/chat/src/lib/services/vitals/host-inventory.cache.ts:24,37`, `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.ts:36`, `vitals-load.spec.ts`, `vitals-load.invalidate.spec.ts` | **OK** — optional `(failedAttempts: number)` param and `maxRetryMs = errorRetryMs` default preserve the exact fixed 5 s retry floor for both external consumers; both `vitals-load*.spec.ts` pass. |
| `ArtifactStore.adoptPublishResult` | `libs/frontend/chat/src/lib/services/artifact.store.ts` | `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-artifacts.ts:147` (+ spec), `libs/frontend/chat/src/lib/services/artifacts/published-artifact.ts:6` | **OK** — sole runtime caller fires-and-forgets `adoptPublishResult(artifact.result)`; strict public MCP reply acceptance eliminates false warnings without upserting incomplete records. |
| `MessageSenderService`, `SendOutcome`, `mapChatSendFailureText` | `libs/frontend/chat/src/lib/services/message-sender.service.ts` | `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts:175-219`, `libs/frontend/chat/src/lib/services/chat.store.ts:295-300`, `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts:1541`, `libs/frontend/chat/src/lib/services/agent-feedback/chat-agent-feedback-sender.service.ts:50`, `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:1752,1779`, `libs/frontend/onboarding/src/lib/launcher/harness-chat-launcher.service.ts:206`, `libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.ts:1317`, `libs/frontend/command-center/src/lib/model/session-coordinator.ts:524` | **OK with F-M1** — all Chat & Onboarding callers handle `SendOutcome` (`success`, `error`, `errorAlreadyShown`) and `mapChatSendFailureText` properly; `CommandCenterSessionCoordinator` has Moderate UX gap **F-M1**. |

---

## Checks Run

1. **`ptah_get_diagnostics`** on 11 focus files (`rpc-analytics.types.ts`, `rpc-analytics.types.spec.ts`, `usage-summary.service.ts`, `usage-summary.service.spec.ts`, `follow-up-queue.service.ts`, `follow-up-queue.service.spec.ts`, `message-sender.service.ts`, `message-sender.service.spec.ts`, `electron-launcher.ts`, `missing-worktree-preview.config.ts`, `missing-worktree-preview.shot.ts`):
   - **Coverage: clean.** **0 diagnostics in the 11 requested files.** (382 pre-existing errors in unrelated sibling `.spec.ts` files in `libs/frontend/chat`, unchanged from prior lane baseline.)
2. **Focused Jest runs** (`--runInBand --coverage=false --runTestsByPath`, run serially):
   - `libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts` — **1 suite, 31 passed** (0.40 s)
   - `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` — **1 suite, 92 passed** (8.47 s)
   - `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.spec.ts` — **1 suite, 10 passed** (17.70 s)
   - `libs/frontend/chat` (`follow-up-queue.service.spec.ts`, `message-sender.service.spec.ts`, `usage-vitals.cache.spec.ts`, `vitals-load.spec.ts`, `vitals-load.invalidate.spec.ts`, `artifact.store.spec.ts`) — **6 suites, 262 passed** (2.31 s)
   - `libs/frontend/core` (`unavailable-git-roots.store.spec.ts`, `rpc-call.util.spec.ts`, `renderer-frame-monitor.service.spec.ts`) — **3 suites, 32 passed** (0.85 s)
   - `libs/frontend/git-ui` (`git-branches.service.spec.ts`, `git-dock-scope.store.spec.ts`) — **2 suites, 99 passed** (4.93 s)
   - `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts` — **1 suite, 46 passed** (2.42 s)
   - **Total:** **15 suites, 572 tests passed, 0 failed.**

**Residual uncertainty:** No full Electron build, live e2e preview capture, Angular template check (`ngc`), or workspace-wide Nx dependency boundary check ran in this read-only lane; those remain for coordinator/CI verification.

---

## Verdict

- **Recommendation:** **APPROVED**
- **Confidence:** **HIGH**
- **Top risk:** Resuming a session with a missing working folder inside Command Center (`F-M1`) blocks sends without an inline `"Enable retry"` button on that surface until the user switches to the tab's Chat/Canvas view or opens a new Command Center session.
- **What a follow-up would add:** Export `SessionFolderUnavailableStore` (or a retry hook) to Command Center (`F-M1`), add multi-invalid-ID merge and ledger invalid-session/provider tests to `usage-summary.service.spec.ts` (`F-m1`), and address deferred Batch B items `M1` and `M2`.
