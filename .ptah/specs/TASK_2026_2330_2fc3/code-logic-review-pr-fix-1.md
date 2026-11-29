# Code Logic Review — PR #1533 Review-Finding Fixes (`TASK_2026_2330_2fc3`)

Review family: antigravity (implementer: codex)

## Verdict

- **Verdict**: REVISE
- **Score**: 5/10
- **Band justification**: The four original PR #1533 findings are addressed at their core and Findings 3 and 4 are sound and backward-compatible, which places this above 3–4 (needs a ground-up redo). It falls short of 7–8 (sound) because the diff introduces one blocking production regression in `[CR6]` lost-backend-run recovery (masked by a test mutation that sets an impossible runner state), one major race in `UNAUTHORIZED_WORKSPACE` handling during workspace switching, and two minor gaps in busy-rerun messaging and backend path-normalization reuse/coverage.

## Defects

### 1. [blocking] `AnalyzeWorkspacePage.retry()` breaks `[CR6]` lost-backend-run recovery with an impossible guard (masked by test mutation)

- **File**: `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1268-1279` and `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:378-390`
- **Evidence**:
  - `analyze-workspace.page.ts:1269-1277`:
    ```ts
    if (
      this.isAnalysisActive() &&
      this.runner.backendStatusUnknown?.() === true
    ) {
      // The watcher lost a backend run: re-check it, never restart it.
      this.stopRecovery.set(false);
      await this.runner.retry(this.workspacePath());
      return;
    }
    await this.continuePrevious();
    ```
  - In `libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts:429-441` (`handleBackendPollError`), the only place `_backendStatusUnknown` is set to `true` simultaneously sets `this._backendActive.set(false)` while `this._isRunning()` and `this._isCanceling()` are already `false` (lines 334–335, 363–364). It retains `this._activeWorkspacePath()` and copies it to `this._resultWorkspacePath` (`wizard-analysis-runner.service.ts:434-437`).
  - `WizardAnalysisRunner.isRunningForWorkspace()` (`wizard-analysis-runner.service.ts:190-195`) returns `false` whenever `!this._isRunning() && !this._isCanceling() && !this._backendActive()`.
  - Therefore `this.isAnalysisActive()` (`analyze-workspace.page.ts:678-683`) is **always `false`** when `this.runner.backendStatusUnknown()` is `true` — which is also why the template renders the Retry button in the `@else if (analysisError(); as rawError)` branch (`analyze-workspace.page.ts:323, 365-373`) only when `isAnalysisActive()` is `false`.
  - The real runner's own spec confirms this invariant at `libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.spec.ts:901-902`: `expect(runner.backendStatusUnknown()).toBe(true); expect(runner.isRunning()).toBe(false);`.
  - The diff mutated the existing `[CR6]` test at `analyze-workspace.page.spec.ts:380` to inject `runner.isRunning.set(true)` alongside `backendStatusUnknown: signal(true)`, constructing an impossible runtime state that hides the dead branch.
- **Impact**: In production, whenever the backend watcher loses contact with a running analysis (`backendStatusUnknown() === true`) and the user clicks Retry, `page.retry()` skips `runner.retry()` and falls through to `continuePrevious()` -> `runner.resumeAnalysis(workspace)`, restarting backend analysis work while the prior backend run may still be active.
- **Concrete fix**:
  1. Scope lost-backend recovery to the workspace owning the unknown run rather than `isAnalysisActive()` — e.g. add `isBackendStatusUnknownForWorkspace(workspacePath)` on `WizardAnalysisRunner` (checking `this._backendStatusUnknown() && (this._activeWorkspacePath() === null || normalizeSetupWorkspacePath(workspacePath) === this._activeWorkspacePath())`) or check `this.runner.backendStatusUnknown?.() === true && (typeof this.runner.isResultForWorkspace !== 'function' || this.runner.isResultForWorkspace(this.workspacePath()))` in `analyze-workspace.page.ts:1269-1272`.
  2. Remove the fabricated `runner.isRunning.set(true)` from `analyze-workspace.page.spec.ts:380`, and add a companion case verifying that `backendStatusUnknown` owned by `/workspace` does not hijack `retry()` on `/other`.

### 2. [major] `SetupRunSkillReviewCoordinator.judgeReview()` misclassifies `UNAUTHORIZED_WORKSPACE` as a run failure when backend switches before frontend signal updates

- **File**: `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:78-90`
- **Evidence**:
  - `setup-rpc.handlers.ts:1191-1202` now rejects `wizard:recommend-analysis-skills` with `RpcUserError(..., 'UNAUTHORIZED_WORKSPACE')` when the backend's active workspace root has switched away from the pinned `workspacePath`.
  - `wizard-rpc.service.ts:649-652` wraps that failure in `new WizardRpcError('Could not load skill recommendations.', result.errorCode)`.
  - In `setup-run-skill-review.coordinator.ts:78-90`:
    ```ts
    } catch (error: unknown) {
      if (!this.isCurrentWorkspace(record)) {
        this.interruptReview(record);
        return null;
      }
      this.host.apply(
        id,
        status === 'needs-input' || status === 'completed'
          ? { status, step: 'selecting' }
          : { status: 'failed', error: FAILURE_COPY['skill-review'] },
      );
      throw error;
    }
    ```
  - During a workspace switch, the host processes `workspace:switch` and updates `workspaceProvider.getWorkspaceRoot()` before the renderer receives the reply and updates `TabManagerService.activeWorkspacePath` / `SetupRunStore.workspacePath()`. If `recommendAnalysisSkills` is dispatched or fails in that window, `UNAUTHORIZED_WORKSPACE` arrives while `this.isCurrentWorkspace(record)` is still `true`. The coordinator then marks a first-run record as `status: 'failed'` instead of `'interrupted'` and rethrows to `AnalyzeSkillsPage` (which can flash a load error if its effect has not incremented `this.version` yet).
- **Concrete fix**: In `setup-run-skill-review.coordinator.ts:78-82`, treat `error instanceof WizardRpcError && error.code === 'UNAUTHORIZED_WORKSPACE'` the same as `!this.isCurrentWorkspace(record)`: call `this.interruptReview(record)` and return `null`, and add a unit test in `setup-run.store.spec.ts` covering an `UNAUTHORIZED_WORKSPACE` rejection before `workspace` updates.

### 3. [minor] Misleading busy notice when `?rerun=1` is refused because another workspace's analysis is running

- **File**: `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1139-1146`
- **Evidence**:
  - When Workspace A has an active analysis (`runner.isBusy() === true`) and the user triggers "Re-run" for Workspace B (`/onboarding/analyze?rerun=1`), `triggerRerun()` calls `this.setupRuns.rerun(source.id)`, which returns `null` at `setup-run.store.ts:576`.
  - `triggerRerun()` enters `if (!next)` and sets `this.rerunNotice.set('Could not re-run that analysis. Start a new analysis below.')`, directing the user to click "Start analysis" below, which immediately fails with `'Another analysis is in progress. Try again when it finishes.'` (`analyze-workspace.page.ts:1281-1287`).
- **Concrete fix**: Check `if (!this.canLaunchAnalysis()) { await this.consumePendingRerun(); return; }` in `triggerRerun()` before calling `this.setupRuns.rerun(source.id)` (or inspect `this.runner.isBusy()` in the `!next` branch) so the user sees the accurate busy message.

### 4. [minor] `skillReviewWorkspaceRoot()` duplicates lexical root comparison, short-circuits symlinked workspace aliases before `realpath`, and lacks normalized-path tests

- **File**: `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1185-1204` and `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts:2127-2141`
- **Evidence**:
  - `setup-rpc.handlers.ts:1194-1196` checks `!path.isAbsolute(workspacePath) || path.relative(activeRoot, workspacePath) !== '' || !(await sameWorkspacePath(workspacePath, activeRoot))`.
  - While `path.relative` handles trailing slashes and native Windows drive-letter/slash normalization, (a) it duplicates the shared lexical root comparator `sameWorkspaceRoot` in `libs/backend/rpc-handlers/src/lib/utils/workspace-authorization.ts:6-23`, (b) on macOS/Linux symlinked roots (e.g. `/var/folders/...` vs `/private/var/folders/...`) `path.relative !== ''` short-circuits before `sameWorkspacePath` (`fsPromises.realpath`) can match them, and (c) `setup-rpc.handlers.spec.ts` only tests exact `WORKSPACE` equality and mismatched `/other`, with no test for trailing-slash or symlink-traversal inputs.
- **Concrete fix**: Reuse `sameWorkspaceRoot` (or run `sameWorkspacePath` whenever `path.isAbsolute(workspacePath)` is true, matching `authorizeTabWorkspace` in `wizard-generation-binding.ts:229-252`), and add a spec in `setup-rpc.handlers.spec.ts` exercising a real temp directory with a trailing slash and a rejected `..`/symlink escape.

## Criteria

1. **Each of the 4 findings fixed & named regression specs fail without the fix — FAIL (blocking regression introduced in Finding 1)**
   - **Finding 1**: `analyze-workspace.page.spec.ts:1798` and `setup-run.store.spec.ts:1986` would both fail without the `canLaunchAnalysis()` / `runner.isBusy()` guards. However, the Finding 1 patch simultaneously broke `[CR6]` lost-backend recovery at `analyze-workspace.page.ts:1269-1272` and altered `analyze-workspace.page.spec.ts:380` to mask it (Defect #1).
   - **Finding 2**: `setup-run.store.spec.ts:2057,2074` and `setup-rpc.handlers.spec.ts:1886,2127` all exercise the exact pre-fix failure modes and would fail without the fix. Residual race on `UNAUTHORIZED_WORKSPACE` before frontend signal update (Defect #2).
   - **Finding 3**: `tab-restore-sanitize.spec.ts:168` would fail without the `tabs.some(...)` filter at `tab-manager.service.ts:3386`.
   - **Finding 4**: `setup-run.store.spec.ts:2132` replays the legacy handoff after recreating the store and would fail without persisted `legacyTab` provenance + `{ legacyTabId }` dismissal markers.

2. **Finding 1 fix (runner occupation guard: same-workspace join, visible busy refusal, cancellation) — FAIL (Defect #1, Defect #3)**
   - Same-workspace live runs still short-circuit via `hasLiveRun()` (`analyze-workspace.page.ts:1181,1221`) and `if (live) return live` (`setup-run.store.ts:575`) before `isBusy()`.
   - `startFresh()` and `continuePrevious()` show the busy refusal via `rerunNotice` rendered unconditionally at `analyze-workspace.page.ts:304-312` (not a silent no-op). `triggerRerun()` also shows a notice, though with misleading copy (Defect #3).
   - Cancellation still works: `stop()` (`analyze-workspace.page.ts:1291-1307`) calls `setupRuns.cancel(liveRecord.id)` -> `runner.cancel()`, which sets `_isCanceling(true)` (keeping `isBusy() === true` until `reset()` in `finally`).
   - **Failed**: `retry()` (`analyze-workspace.page.ts:1269-1272`) broke `[CR6]` lost-backend-run recovery by gating `backendStatusUnknown()` behind `this.isAnalysisActive()`, which is always `false` in that state (Defect #1).

3. **Finding 2 fix (workspace root on skill review RPCs, error handling across all callers, path normalization) — PARTIAL / FAIL (Defect #2, Defect #4)**
   - Verified every caller via `git grep` across `libs/` and `apps/`: `apps/ptah-extension-webview` has no direct callers outside `libs/frontend/onboarding` and `libs/frontend/setup-wizard`; `libs/backend/cli-engine` only references the method names in `rpc-surface.spec.ts:182-183` and does not invoke them.
   - `ANALYSIS_LOAD_FAILED` (missing analysis at `setup-rpc.handlers.ts:1082-1086`) is converted to `WizardRpcError` in `wizard-rpc.service.ts:649-652`, handled in `analyze-skills.page.ts:713-729` (`'Could not read the saved analysis.'` + `finally` clears `loading`), and records fixed copy in `setup-run-skill-review.coordinator.ts:87` — no raw error, no stuck UI.
   - `WORKSPACE_NOT_OPEN` (new on both handlers at `setup-rpc.handlers.ts:1189-1190`) is caught in `readStoredReview` (`setup-run-skill-review.coordinator.ts:144`), `reconcile` (`:127`), and `analyze-skills.page.ts:703-707` (`applyReviewFailure` fixed copy, `finally` clears `loading`).
   - `UNAUTHORIZED_WORKSPACE` is handled cleanly when `this.version` / `isCurrentWorkspace` already updated, but `judgeReview()` misclassifies it as `status: 'failed'` if the rejection lands before the frontend workspace signal updates (Defect #2).
   - Path normalization matches between `normalizeSetupWorkspacePath` (`setup-run-persistence.ts:183-194`) and `path.relative` + `sameWorkspacePath` (`setup-rpc.handlers.ts:1194-1196`) for Windows drive case, slashes, and trailing slashes (verified in Node for `win32` and `posix`), but `path.relative` short-circuits symlinked workspace aliases before `realpath` (Defect #4).

4. **Finding 3 fix (`tab-manager.service.ts` active ID; no regression on normal or partition restore) — PASS**
   - `tab-manager.service.ts:3381-3388` mirrors `tab-workspace-partition.service.ts:648-655` verbatim: keeps `activeTabId` when present in sanitized `tabs`, clears to `null` when dropped or absent.
   - Normal (non-legacy) restore preserves matching `activeTabId` and `null`; per-workspace partition restore (`tab-workspace-partition.service.ts:634-655`) is untouched and already validates `activeTabId`.
   - The other two hunks in `tab-manager.service.ts:1782-1792,2069-2075` are formatting-only wraps with no behavioural change.

5. **Finding 4 fix (dismissal provenance persistence, backward compatibility, bounded index) — PASS**
   - `setup-run-persistence.ts:272-277`: `legacyTab` is optional (`legacyTab?: true`, only kept for `agent-generation` / `project-guidance`), so old records without `legacyTab` load unchanged. Existing migrated records without `legacyTab` are also backfilled on next boot by `setup-run.store.ts:662-665`.
   - `setup-run-persistence.ts:88-112`: `parseDismissals` accepts both old `{ backendRunId }` markers and new `{ legacyTabId }` markers, keeping at most `MAX_SETUP_RUN_DISMISSALS` (200) newest valid entries.
   - `setup-run-dismissals.ts:15-52,82-90`: keys `['run', backendRunId]` and `['tab', legacyTabId]` distinctly inside one LRU-evicted `Map` bounded at `MAX_SETUP_RUN_DISMISSALS` (200). `createBoundRunRecord` (`setup-run-binding.ts:177`) already guarantees adopted `tabId` satisfies `isOnboardingIdentityValue`, so persisted `legacyTabId` markers always survive `parseDismissals`.

6. **No new `.catch(() => literal)` or empty catch without `// degradation-audit: optional-capability - <reason>` — PASS**
   - Inspected every `catch` in `git diff`: zero new `.catch(() => ...)` or empty `catch` blocks were introduced. Existing `catch` blocks touched in `setup-run-skill-review.coordinator.ts:127,144` retain their `// degradation-audit: optional-capability - ...` markers, and `judgeReview` (`:78-90`) handles or rethrows errors explicitly.

## Five logic questions

1. **How does this fail silently?**
   - `analyze-workspace.page.ts:1269-1272`: `this.isAnalysisActive() && this.runner.backendStatusUnknown?.() === true` silently evaluates to `false` on every real lost-backend run, bypassing `runner.retry()` and calling `continuePrevious()` instead (Defect #1).
   - `setup-run-skill-review.coordinator.ts:141-147`: `readStoredReview` swallows `UNAUTHORIZED_WORKSPACE` / `WORKSPACE_NOT_OPEN` and returns `null`, which is safe when `!this.isCurrentWorkspace(record)` catches it on line 42, but falls through into `judgeReview` if the frontend workspace signal has not yet updated (Defect #2).
2. **What user action produces unexpected behaviour?**
   - Clicking **Retry** after losing contact with a running backend analysis restarts a new analysis run instead of re-checking the existing backend run (Defect #1).
   - Clicking **Re-run** on Workspace B's completed analysis while Workspace A's analysis is running shows `"Could not re-run that analysis. Start a new analysis below."`, even though starting below is also blocked (Defect #3).
3. **What input data makes this produce a wrong answer rather than an error?**
   - On macOS/Linux, a symlinked workspace spelling differing from `activeRoot` (e.g. `/var/...` vs `/private/var/...`) is rejected with `UNAUTHORIZED_WORKSPACE` by `path.relative !== ''` before `sameWorkspacePath` (`realpath`) runs (Defect #4).
   - In `setup-run-persistence.ts:105-109`, if a hand-edited/corrupt dismissal object carries both `backendRunId` and `legacyTabId`, `if ... else if` keeps only `backendRunId` (benign; writer never produces both in one entry).
4. **What happens when a dependency fails, times out, or returns a shape it should not?**
   - Missing analysis in `wizard:recommend-analysis-skills` (`setup-rpc.handlers.ts:1082-1086`) now throws `ANALYSIS_LOAD_FAILED` instead of returning an empty success; `AnalyzeSkillsPage.applyReviewFailure` renders fixed copy and clears loading.
   - `wizard:get-skill-review` / `wizard:recommend-analysis-skills` throwing `WORKSPACE_NOT_OPEN` or `UNAUTHORIZED_WORKSPACE` are caught in all callers, except the `judgeReview` pre-switch race (Defect #2).
   - Corrupt or oversized `ptah.setup-runs.v1` dismissals are dropped individually and capped at 200 (`setup-run-persistence.ts:88-112`).
5. **What is missing that the requirements never mentioned?**
   - `setup-run-persistence.spec.ts` has no dedicated unit tests for `legacyTab` round-tripping/workflow-scoping or `{ legacyTabId }` dismissal cap eviction (covered only indirectly by `setup-run.store.spec.ts:2132`).
   - `analyze-workspace.page.spec.ts:1798` does not assert that `rerunNotice()` is populated on busy refusal.

## Checks run

Note: `ptah_code_search_symbols` returned an empty index (0 symbols); fell back to read-only `git grep` for caller discovery across `libs/` and `apps/`.

- **TypeScript (`tsc --noEmit`)** — all 5 passed (exit 0):
  - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/setup-wizard/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json`
- **Focused Jest** — all 11 suites / 584 tests passed (exit 0):
  - `libs/frontend/onboarding` (3 suites, 124 tests): `analyze-workspace.page.spec.ts`, `analyze-workspace.render.spec.ts`, `analyze-skills.page.spec.ts`
  - `libs/frontend/setup-wizard` (4 suites, 280 tests): `setup-run.store.spec.ts`, `wizard-analysis-runner.service.spec.ts`, `wizard-rpc.service.spec.ts`, `setup-run-persistence.spec.ts`
  - `libs/frontend/chat-state` (2 suites, 59 tests): `tab-restore-sanitize.spec.ts`, `tab-persistence.legacy-setup.spec.ts`
  - `libs/backend/rpc-handlers` (2 suites, 121 tests): `setup-rpc.handlers.spec.ts`, `setup-rpc.schema.spec.ts`
- **Node path-normalization probe**: verified `path.win32.relative` / `path.posix.relative` and `isAbsolute` on Windows drive-case, slash, UNC, and trailing-slash inputs.
