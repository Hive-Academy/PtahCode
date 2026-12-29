# Code Logic Review — `TASK_2026_2488_404a` (Batches A & C)

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10 |
| Verdict | **REVISE** |
| Blocking issues | 0 |
| Serious issues | 3 |
| Moderate issues | 2 |
| Minor issues | 1 |
| Failure modes found | 5 |

**Score justification (6/10 — "real gaps"):** Batch C is logically sound (8–9/10 in isolation: demotions target expected states only, `ArtifactStore` preserves strict validation without dropping valid records, and `RendererFrameMonitorService` drops hidden and hidden-spanning frames without throttling visible frames). Batch A's core design (`UnavailableGitRootsStore` 5s/15s/60s `git:remotes` recovery probe, additive `RpcCallResult.errorCode`, `GIT_ROOT_PROBE_FAILED` exclusion, and `InspectorGitSectionComponent` `role="status"` notice) is also well-structured, keeping the overall work above the 3–4 band. However, three Serious defects in Batch A — most notably tab/workspace switching prematurely releasing/clearing paused roots in the shared store — break Goal 1 during normal multi-tab usage and prevent a 7–8/10 approval.

---

## Findings Table

| ID | Severity | File:Line | Defect | Suggested Fix |
| --- | --- | --- | --- | --- |
| F1 | **Serious** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:204-220`, `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:264-273` | Switching tabs/workspaces calls `unavailableRoots.release()` (when leaving a tab) or `unavailableRoots.clear()` (when switching between two tabs sharing a missing root, or when `GitDockScopeStore` switches back to a paused root via `switchWorkspace`). Because `UnavailableGitRootsStore` is renderer-wide, this stops recovery probing, unpauses the missing root for all surfaces (Canvas, pinned Git Dock, Inspector), triggers immediate `resumed$` RPC bursts across all three pollers, resets probe backoff from 60s to 5s, flickers the Inspector notice, and re-logs console warnings on every tab switch. | Remove the `clear()` / `release()` branches from `SessionGitStatsStore`'s `activeTabSessionId` effect and from `GitBranchesService.switchWorkspace`. Let the shared `UnavailableGitRootsStore` recovery probe, a valid `GIT_STATUS_UPDATE` push, or explicit workspace removal (`removeWorkspaceState`) own recovery/release. Update `session-git-stats.store.spec.ts` to assert that tab switching preserves the pause. |
| F2 | **Serious** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:315-318` | `handleMessage` checks `if (!isGitInfo(payload) || payload.statusUnavailable) return;` before calling `this.unavailableRoots.clear(entry.root)`, omitting `!payload.isGitRepo` (which `ChangeSetStore:582` and `GitBranchesService:240` both require). A `GIT_STATUS_UPDATE` push with `{ isGitRepo: false, files: [] }` passes `isGitInfo`, clears the paused root globally, and emits `resumed$` — waking `ChangeSetStore` and `GitBranchesService` to dispatch fresh failing RPCs against a missing/non-git root. | Guard line 316 with `if (!isGitInfo(payload) || !payload.isGitRepo || payload.statusUnavailable) return;` to match `ChangeSetStore` and `GitBranchesService`. |
| F3 | **Serious** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:416-428` | `read()` returns early at line 416 (`if (this.unavailableRoots.isPaused(entry.root)) return;`) before handling a failed response with `pauseIfUnavailable` + `this.markFailed(entry, 'unavailable')`. When `ChangeSetStore` or `GitBranchesService` finishes its concurrent read first and pauses the root, `SessionGitStatsStore` exits early and leaves `entry.latest` and stale `{ kind: 'known', ... }` counts intact (unlike `ChangeSetStore:719,745` and `GitBranchesService:733-738`, which still clear local state). `freshInfoFor()` serves stale data and the Inspector briefly flashes stale counts on recovery. | Remove the unconditional early `return` on `isPaused` at line 416 for the error branch so `if (this.unavailableRoots.pauseIfUnavailable(entry.root, result)) { this.markFailed(entry, 'unavailable'); entry.readAt = Date.now(); return; }` still clears `entry.latest` and marks state unavailable (without duplicating the warning, since `pauseIfUnavailable` is idempotent). |
| F4 | **Moderate** | `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:197-201` | The `unavailableRoots.resumed$` subscription calls `refreshForCauses(['initial'])` without checking `this._isListening`. If the Git dock/status bar is disarmed (`stopListening()` or never armed) and another poller's paused root recovers, `GitBranchesService` still arms `_coalesceTimer` and fires 3 RPCs (`git:branches`, `git:stashList`, `git:lastCommit`) for an inactive surface. | Guard the `resumed$` handler with `if (!this._isListening || !isSameWorkingRoot(this.workspaceKey(), path)) return;`. |
| F5 | **Moderate** | `libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts:58-83` (caller: `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:691,733`) | `pauseIfUnavailable` does not reject empty/blank `path`. `GitBranchesService.safeRpc` passes `root = this.workspaceKey() ?? ''`; if a `GIT_ROOT_UNAVAILABLE` response arrives with no active workspace key, `pauseIfUnavailable('', result)` inserts key `''` (which also collides with `normalizeWorkspaceRoot('/') === ''` in `libs/shared/src/lib/utils/workspace-root-key.ts:47`) and schedules a `git:remotes` probe with `{ workspaceRoot: '' }`. Backend `GitRootResolver.resolve` (`libs/backend/rpc-handlers/src/lib/handlers/git-root-resolver.ts:162`) treats `!requested` as the default workspace folder, causing a false recovery success. | Guard both `isPaused(path)` and `pauseIfUnavailable(path, result)` with `if (!path.trim()) return false;`, and skip `pauseIfUnavailable` in `GitBranchesService.readRpc` when `root === ''`. |
| F6 | **Minor** | `libs/frontend/core/src/lib/services/rpc-call.util.spec.ts:296-312`, `libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts:65-92`, `libs/frontend/chat/src/lib/services/artifact.store.spec.ts:134-154` | Test coverage gaps on three edge contracts: (1) `rpc-call.util.spec.ts` only tests nested `error: { message, code/errorCode }`, never the actual production wire shape (`data.errorCode` at top level alongside string `data.error` as emitted by `webview-message-handler.service.ts:299-300` and `ipc-bridge.ts:631-632`); (2) `renderer-frame-monitor.service.spec.ts` checks `observer.disconnect()` on destroy but never asserts `document.removeEventListener('visibilitychange', ...)` is called; (3) `artifact.store.spec.ts` does not test rejection of unknown extra properties on the public MCP reply shape. | Add focused unit assertions for top-level `data.errorCode`, `removeEventListener('visibilitychange', ...)` on destroy, and extra-key rejection on the public MCP artifact reply. |

---

## Five Logic Questions

### 1. How does this fail silently?
- **Stale git stats preserved after pause (`session-git-stats.store.ts:416`):** When `ChangeSetStore` or `GitBranchesService` wins the race to call `pauseIfUnavailable`, `SessionGitStatsStore.read` hits `if (this.unavailableRoots.isPaused(entry.root)) return;` and skips `markFailed(entry, 'unavailable')`, silently keeping stale `entry.latest` and stale `{ kind: 'known', ... }` counts in `states`.
- **Silent unpausing on tab switch (`session-git-stats.store.ts:211-216`, `git-branches.service.ts:266-268`):** Switching away from a tab with a deleted worktree calls `release()` on the shared store, silently cancelling recovery probes and removing the pause for every other mounted consumer (Canvas card, pinned Git Dock, Inspector).
- **Empty path collision (`unavailable-git-roots.store.ts:71,91`):** Pausing `''` (when `GitBranchesService.workspaceKey()` is `null`) collides with `normalizeWorkspaceRoot('/')` and probes `{ workspaceRoot: '' }`, which backend `GitRootResolver.resolve` (`git-root-resolver.ts:162`) silently resolves to the default workspace instead of rejecting.
- **Batch C (`artifact.store.ts:105`):** A valid public MCP reply without a prior `artifact:published` notification or `artifacts:list` entry silently returns `null` (intentional by design — cannot fabricate `sessionId`/`createdAt` — and documented in `lane-c-report.md`).

### 2. What user action produces unexpected behaviour?
- **Switching tabs away from and back to a tab whose worktree is missing:** Triggers `SessionGitStatsStore` (`release` on leave, fresh `git:info` on return) and `GitBranchesService.switchWorkspace` (`clear` on return → synchronous `resumed$` across all three pollers + `refreshBranches()`). The user sees the Inspector notice flicker away and come back, while the console logs a fresh warning and all three pollers hit the missing worktree again on every round trip.
- **Switching between two tabs that share the same missing worktree:** `SessionGitStatsStore:212-213` sees `visible === true` and calls `unavailableRoots.clear(entry.root)`, immediately waking all three pollers and resetting probe backoff to 5s.
- **Opening/closing the Git dock while a missing root recovers:** `GitBranchesService:197-201` still fires `git:branches`/`git:stashList`/`git:lastCommit` on `resumed$` even after `stopListening()` disarmed it.

### 3. What input data produces a wrong answer?
- **`GIT_STATUS_UPDATE` with `{ workspaceRoot, isGitRepo: false, files: [] }` while root is paused:** `SessionGitStatsStore:316` treats it as a valid recovery and calls `unavailableRoots.clear(entry.root)`, waking `ChangeSetStore` and `GitBranchesService` even though `isGitRepo` is `false`.
- **Blank/empty root string `''` passed to `UnavailableGitRootsStore.pauseIfUnavailable`:** Normalized to `''`, colliding with `'/'` and probing `{ workspaceRoot: '' }` against the backend default workspace.
- **Linux case-differing paths (`/repo/Worktree` vs `/repo/worktree`):** `normalizeWorkspaceRoot` (`libs/shared/src/lib/utils/workspace-root-key.ts:44-50`) lowercases on all platforms (pre-existing repository-wide rule), so Windows case folding works as required, while two distinct Linux directories differing only in case would alias to one pause key (pre-existing constraint, not introduced by this diff).

### 4. What happens when a dependency fails?
- **Backend `GIT_ROOT_PROBE_FAILED` (transient probe failure):** `UnavailableGitRootsStore.pauseIfUnavailable` (`unavailable-git-roots.store.ts:67-70`) checks `errorCode === 'GIT_ROOT_UNAVAILABLE'` first (and exact `GIT_ROOT_MISSING_MESSAGE` / `GIT_ROOT_UNAVAILABLE_MESSAGE` only when `errorCode` is absent), so `GIT_ROOT_PROBE_FAILED` never pauses; all three pollers apply their 30s transient backoff (`change-set.store.ts:722`, `session-git-stats.store.ts:430`, `git-branches.service.ts:741`).
- **Recovery probe transport rejection / RPC timeout:** `UnavailableGitRootsStore.probe` (`unavailable-git-roots.store.ts:88-106`) catches transport errors, verifies `this.probes.get(key) === probe` (preventing stale/destroyed probe rescheduling), advances `attempt` through `[5_000, 15_000, 60_000]`, and re-arms the single timer.
- **Dynamic import failure in `ArtifactStore.adoptPublishResult` (`artifact.store.ts:114-118`):** Caught, logs warning, returns `null` without corrupting stored records.
- **`PerformanceObserver` unavailable or neither `long-animation-frame` nor `longtask` supported (`renderer-frame-monitor.service.ts:125-128,165`):** `type` is `null`; observer is not created and no `visibilitychange` listener is attached.

### 5. What is missing that the requirements never mentioned?
- **Cross-poller state invalidation on shared pause:** Goal 1 requires stopping all three pollers after the first failure, which implies a poller whose in-flight read loses the race to another poller must still clear its own stale state (`SessionGitStatsStore:416`).
- **Disarmed listener discipline on `resumed$`:** `GitBranchesService` enforces `_isListening` on push events, so recovery events from the shared store must honor the same gate (`git-branches.service.ts:197-201`).
- **Initial-hidden construction edge in `RendererFrameMonitorService`:** Initializing `visibleSince = document.hidden ? Infinity : 0` and resetting `visibleSince = Infinity` when `document.hidden` becomes `true` in `onVisibilityChange` (`renderer-frame-monitor.service.ts:130-133`) would also defend against any synthetic or out-of-order `document.hidden` flip before `visibilitychange` fires.

---

## Failure Modes

### 1. Tab-Switch Pause Erasure & RPC Re-Burst
- **Trigger:** User switches away from a tab bound to a missing worktree (to another tab or between two tabs sharing the missing worktree), or switches back to it while `GitDockScopeStore` follows sessions.
- **Symptom:** Recovery probing stops (`release`) or immediately wakes all three pollers (`clear` → `resumed$`), firing fresh failing RPCs, logging a new `[UnavailableGitRootsStore]` warning, resetting backoff to 5s, and flickering the Inspector's `'root-unavailable'` notice.
- **Evidence:** `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:204-220`; `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:264-273`.
- **Current handling:** Deliberately calls `clear()` / `release()` on session/workspace switch.
- **Recommendation:** Keep paused roots paused across tab/workspace switches; only clear on probe success, valid `isGitRepo && !statusUnavailable` status push, or actual workspace removal.

### 2. False Recovery on `isGitRepo: false` Status Push
- **Trigger:** Host emits `GIT_STATUS_UPDATE` with `{ workspaceRoot, isGitRepo: false, files: [] }` while the root is paused.
- **Symptom:** `SessionGitStatsStore` clears the pause and broadcasts `resumed$`, waking `ChangeSetStore` and `GitBranchesService` to poll a root that is not a live git repo.
- **Evidence:** `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:315-318` (vs. `change-set.store.ts:581-583` and `git-branches.service.ts:239-241`).
- **Current handling:** Checks `!isGitInfo(payload) || payload.statusUnavailable`, omitting `!payload.isGitRepo`.
- **Recommendation:** Add `!payload.isGitRepo` to the guard.

### 3. Stale `SessionGitStatsStore` State After Concurrent Pause Race
- **Trigger:** `SessionGitStatsStore` and `ChangeSetStore` (or `GitBranchesService`) both have `git:info` / branch RPCs in flight for a newly deleted worktree; the other store settles and pauses the root first.
- **Symptom:** `SessionGitStatsStore.read` returns at line 416 before `markFailed(entry, 'unavailable')`, leaving `entry.latest` and stale `{ kind: 'known', ... }` counts cached.
- **Evidence:** `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:416-428`.
- **Current handling:** Early returns on `isPaused` before updating failure state.
- **Recommendation:** Allow failed reads to run `pauseIfUnavailable` + `markFailed(entry, 'unavailable')` even when another poller already paused the root.

### 4. Disarmed `GitBranchesService` Polling on `resumed$`
- **Trigger:** `GitBranchesService.stopListening()` was called (or `startListening()` was never called), and `UnavailableGitRootsStore` later clears the root matching `workspaceKey()`.
- **Symptom:** `GitBranchesService` schedules a coalesced refresh pass and sends 3 git RPCs for a closed/disarmed surface.
- **Evidence:** `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:197-201, 225, 399-413`.
- **Current handling:** `resumed$` handler ignores `this._isListening`.
- **Recommendation:** Return early when `!this._isListening`.

### 5. Empty Root Path Pausing & False Probe Resolution
- **Trigger:** `GitBranchesService.readRpc` receives `GIT_ROOT_UNAVAILABLE` while `workspaceKey()` is `null` (`root = ''`).
- **Symptom:** `UnavailableGitRootsStore` pauses key `''` (aliasing `'/'`) and probes `git:remotes` with `{ workspaceRoot: '' }`, which backend `GitRootResolver.resolve` (`git-root-resolver.ts:162`) treats as the default workspace folder.
- **Evidence:** `libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts:65-94`; `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:691, 733`.
- **Current handling:** No empty/blank path check.
- **Recommendation:** Reject `!path.trim()` in `UnavailableGitRootsStore.isPaused` and `pauseIfUnavailable`, and guard `root` in `GitBranchesService.readRpc`.

---

## Data Flow

### Batch A — Missing Worktree Pause & Recovery
1. **RPC boundary (`rpc-call.util.ts:109-117`):** Extracts optional `errorCode` from `[data.errorCode, rawError?.errorCode, rawError?.code]` without changing `error` text or object shape when absent. All external `RpcCallResult` consumers (`tree-mutation-tracker.ts`, `commit-composer.component.ts`, `review-diff.service.ts`, `source-control.service.ts`, `spot-editor.component.ts`) only read `success`, `data`, `error` — **OK (additive)**.
2. **Admission (`unavailable-git-roots.store.ts:65-83`):** Rejects `GIT_ROOT_PROBE_FAILED`; pauses on `errorCode === 'GIT_ROOT_UNAVAILABLE'` (or legacy exact missing/unavailable messages); logs once per episode; stores `{ path, until: Infinity }` and schedules `git:remotes` probe at 5s → 15s → 60s. **Gap (F5):** accepts blank `path`.
3. **Poller suppression (`change-set.store.ts:658,673,719`, `session-git-stats.store.ts:352,394,424`, `git-branches.service.ts:329,447,515,693,733`):** All three check `isPaused` before dispatch and queued execution, and call `pauseIfUnavailable` on failure. **Gap (F3):** `SessionGitStatsStore.read` skips `markFailed` if another poller paused first.
4. **UI presentation (`inspector-git-section.component.ts:174-201`):** Keeps tab bound to paused preferred worktree instead of falling back to parent repo; renders one accessible `<p role="status">` notice replacing branch, counts, and `Review changes`; restores cleanly when `isPaused` flips `false`. **OK** (subject to F1 flicker on tab switch).
5. **Recovery & lifecycle (`unavailable-git-roots.store.ts:85-107,132-173`):** `git:remotes` passes backend `GitRootResolver` (`READ_PROBE_NEGATIVE_TTL_MS = 2_000` < 5s first probe) and `computeRemotes` returns `{ remotes: [] }` even on repos without remotes; `clear()` emits `resumed$`; `onDestroy` clears timer, clears `probes`, completes `resumed$`, and in-flight probes exit on `this.probes.get(key) !== probe`. **Gaps (F1, F2, F4):** session/workspace switch prematurely clears/releases pause; `SessionGitStatsStore` clears on `isGitRepo: false` push; `GitBranchesService` refreshes on `resumed$` even when disarmed.

### Batch C — Console Noise, Artifacts, Frame Monitor
1. **Compaction & unbound-tab logs:** Demoted to `debug` only on expected advisory/detached-tab/already-claimed states; failure warnings and malformed-payload warnings remain `warn`/`info` — **OK**.
2. **Artifact adoption (`artifact.store.ts:94-119`):** Validates `ArtifactRecordSchema` and `ArtifactPublishResultSchema` (stripping `savedPath`), plus strict `ArtifactRecordSchema.pick(...).extend({ note, hint })` for public MCP replies (empirically verified strict in installed Zod); resolves public replies via `recordById` without warning and rejects malformed payloads with a warning — **OK**.
3. **Frame visibility (`renderer-frame-monitor.service.ts:129-172`):** Drops callbacks when `document.hidden` and entries with `entry.startTime < visibleSince` before `lastLog` throttling; reports visible frames `> 200 ms` spaced `>= 10_000 ms`; detaches `visibilitychange` listener and disconnects `PerformanceObserver` on `DestroyRef.onDestroy` — **OK**.

---

## Requirements Fulfilment

| Requirement (from `context.md`) | Status | Gap |
| --- | --- | --- |
| Goal 1: Stop git polling across `ChangeSetStore`, `SessionGitStatsStore`, `GitBranchesService` after first failure; show one clear UI state; resume if folder returns | **PARTIAL** | Polling restarts and warnings re-fire on tab/workspace switch (F1), on `isGitRepo: false` push (F2), and `SessionGitStatsStore` can keep stale `known` counts on concurrent pause (F3); disarmed `GitBranchesService` polls on `resumed$` (F4). |
| Goal 4: PostCompact advisory fallback — find why boundary metrics are missing; fix or lower to debug | **COMPLETE** | Verified backend `PostCompact` hook intentionally omits metrics; fallback log lowered to `debug`; stale-retry `warn` retained. |
| Goal 5: "no tab bound" / "already claimed" logs dropped to debug when expected | **COMPLETE** | Only expected detached-tab / `already claimed` logs demoted; other skip reasons and malformed/error logs preserved. |
| Goal 6: ArtifactStore invalid publish result — find shape mismatch and validate safely | **COMPLETE** | Public MCP reply shape accepted strictly without warning; bad payloads still rejected with warning; `savedPath` excluded. |
| Goal 7: RendererFrame monitor — ignore frames while `document.hidden` | **COMPLETE** | Hidden and hidden-spanning frames dropped before throttle accounting; visible long frames still reported; listener removed on destroy. |

Implicit requirements not addressed: preserving pause across tab switches without resetting shared store state (F1); guarding empty/blank root strings (F5).

---

## Edge Cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| `GIT_ROOT_PROBE_FAILED` (coded or legacy message) | YES | `pauseIfUnavailable` returns `false`; 30s backoff applied in all 3 pollers | None |
| Windows path casing & slash normalization (`C:\A\` vs `c:/a`) | YES | Shared `normalizeWorkspaceRoot` / `isSameWorkingRoot` across store and all 3 pollers | Pre-existing repo-wide lowercase folding aliases case-differing Linux paths |
| Concurrent failure across pollers for same missing root | PARTIAL | Only 1 warning logged by `UnavailableGitRootsStore` | `SessionGitStatsStore:416` skips `markFailed` if paused first (F3) |
| Tab switch away/back with missing worktree | NO | `SessionGitStatsStore:211-216` & `GitBranchesService:266-268` release/clear shared pause | Re-triggers RPCs, warnings, backoff reset, and UI flicker (F1) |
| `GIT_STATUS_UPDATE` with `isGitRepo: false` while paused | PARTIAL | Ignored by `ChangeSetStore` & `GitBranchesService`, but clears pause in `SessionGitStatsStore:316` | Wakes all pollers via `resumed$` (F2) |
| Empty root string `''` | NO | Not guarded in `UnavailableGitRootsStore` or `GitBranchesService.readRpc` | Aliases `'/'` and probes default workspace (F5) |
| Service destroyed while recovery probe is in flight | YES | `onDestroy` clears timer & `probes` map; late probe exits at `this.probes.get(key) !== probe` | None |
| Malformed artifact publish payload (bad URL, bad `savedPath`, extra keys) | YES | Strict Zod schemas reject and log `console.warn` | Extra-key rejection not explicitly asserted in spec (F6) |
| Hidden-spanning long frame delivered right after unhiding | YES | `entry.startTime < visibleSince` drops before `lastLog` update | Minor: initializing `visibleSince = document.hidden ? Infinity : 0` and setting `Infinity` on hide would harden against out-of-order events |
| `RendererFrameMonitorService` destroyed | YES | `removeEventListener('visibilitychange', onVisibilityChange)` + `observer.disconnect()` | Listener removal not asserted in spec (F6) |

---

## Checks Run

| Check | Command / Tool | Result |
| --- | --- | --- |
| TypeScript diagnostics (scoped to all 27 Batch A & C files) | `ptah_get_diagnostics` | **0 errors** in all 14 production `.ts` files and all Batch A specs; 93 pre-existing `TabId`/`TurnModelUsage` errors on untouched lines of 4 legacy Batch C chat-store specs. |
| Jest — `core` (Batches A & C) | `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts libs/frontend/core/src/lib/services/rpc-call.util.spec.ts libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts` | **PASS** — 3 suites, 30 passed, 0 failed |
| Jest — `git-ui` (Batch A) | `npx jest --config libs/frontend/git-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts` | **PASS** — 1 suite, 80 passed, 0 failed |
| Jest — `chat` (Batches A & C) | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/change-set/change-set.store.spec.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts` | **PASS** — 9 suites, 326 passed, 0 failed |
| External `RpcCallResult` consumer audit | `ptah_lsp_references` + `ptah_grep` + `ptah_inspect` across `tree-mutation-tracker.ts`, `commit-composer.component.ts`, `review-diff.service.ts`, `source-control.service.ts`, `spot-editor.component.ts` | **PASS** — all external callers read only `success`/`data`/`error`; `errorCode?: string` is strictly additive. |
| Zod strictness check | `node -e` against installed `zod` (`z.strictObject(...).pick(...).extend(...)`) | **PASS** — `valid: true`, `extra: false` (strictness preserved). |

---

## Verdict

- **Recommendation:** **REVISE** (Batch C is ready to approve; Batch A requires fixes for F1–F5 before approval).
- **Confidence:** HIGH (all 14 production source files and all 13 spec diffs read in full; 436 focused unit tests executed and passing; backend `GitRootResolver`, `GitInfoService.getRemotes`, `artifact-tool-handlers.ts`, and all external `RpcCallResult` consumers verified).
- **Top risk:** Tab and workspace switching in `SessionGitStatsStore` and `GitBranchesService` erases the shared `UnavailableGitRootsStore` pause, re-creating the repeated failing RPCs and console warnings Goal 1 was designed to eliminate.
- **What a robust implementation would add:**
  1. Remove `release()`/`clear()` on session/workspace switches in `SessionGitStatsStore:211-216` and `GitBranchesService:266-268` so paused roots stay paused until probe recovery, valid `isGitRepo && !statusUnavailable` status push, or workspace removal.
  2. Add `!payload.isGitRepo` to `SessionGitStatsStore.handleMessage:316` and allow `SessionGitStatsStore.read:416` to run `markFailed(entry, 'unavailable')` when another poller paused first.
  3. Gate `GitBranchesService`'s `resumed$` handler on `this._isListening` and guard blank `path` in `UnavailableGitRootsStore`.
  4. Add the three targeted unit tests in F6 (top-level `data.errorCode`, `visibilitychange` listener removal on destroy, and extra-key rejection on the public MCP artifact reply).
