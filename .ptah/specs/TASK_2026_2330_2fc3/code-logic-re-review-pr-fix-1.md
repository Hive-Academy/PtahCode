# Code Logic Re-Review (Round 1) — PR #1533 Review-Finding Fixes (`TASK_2026_2330_2fc3`)

Review family: antigravity (implementer: codex)

## Verdict

- **Verdict**: APPROVED
- **Score**: 8/10
- **Band justification**: All four defects from `code-logic-review-pr-fix-1.md` (1 blocking, 1 major, 2 minor) are cleanly resolved with regression tests exercising real runtime states, and focused Jest (8 suites / 481 tests), TypeScript (5 libraries), and ESLint (0 errors) all pass. This clears the 5–6 band (no remaining functional defects, races, or broken recovery paths) and sits in 7–8 (sound) rather than 9–10 due to minor non-blocking residual edge cases noted under Remaining Uncertainty (one benign extra RPC in the `force: false` pre-switch race window, and unexecuted live Windows/Electron runtime).

## Per-Defect Status

### 1. [blocking] `AnalyzeWorkspacePage.retry()` lost-backend-run recovery guard — **RESOLVED**

- **Evidence**:
  - `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1272-1285`: `retry()` replaced the impossible `this.isAnalysisActive()` gate with workspace-result ownership:
    ```ts
    const workspace = this.workspacePath();
    if (
      this.runner.backendStatusUnknown?.() === true &&
      (typeof this.runner.isResultForWorkspace !== 'function' ||
        this.runner.isResultForWorkspace(workspace))
    ) {
      this.stopRecovery.set(false);
      await this.runner.retry(workspace);
      return;
    }
    await this.continuePrevious();
    ```
  - Matches the real `WizardAnalysisRunner.handleBackendPollError()` state (`libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts:435-439`), where `_backendStatusUnknown` is `true`, `_backendActive`/`_isRunning`/`_isCanceling` are all `false`, and `_resultWorkspacePath` is copied from `_activeWorkspacePath`.
  - Verified no cross-workspace stale-flag regression: when another workspace falls through to `continuePrevious()` -> `runner.resumeAnalysis(workspace)` -> `runner.run()`, `wizard-analysis-runner.service.ts:753` clears `_backendStatusUnknown(false)` at run start; while `recheckLostBackendRun` is in flight on workspace A, `runner.launch()` holds `this.inFlight !== null`, so `runner.isBusy()` blocks workspace B via `canLaunchAnalysis()`.
  - **Spec runtime-state check**: `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:378-415` removes the fabricated `runner.isRunning.set(true)` from `[CR6] retry re-checks a lost backend run instead of resuming it` (runs with real `isRunning() === false`, `backendStatusUnknown() === true`, `isResultForWorkspace` matching `/workspace`) and adds the companion regression at lines 396–415 confirming that when `/other` is active and `/workspace` owns the unknown run, `retry()` skips `runner.retry()` and calls `runner.resumeAnalysis('/other')`.

### 2. [major] `SetupRunSkillReviewCoordinator.judgeReview()` `UNAUTHORIZED_WORKSPACE` pre-switch race — **RESOLVED**

- **Evidence**:
  - `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:78-86`: the `catch` block now treats `error instanceof WizardRpcError && error.code === 'UNAUTHORIZED_WORKSPACE'` identically to `!this.isCurrentWorkspace(record)`, invoking `this.interruptReview(record)` and resolving to `null` instead of marking the record `'failed'` and rethrowing.
  - Verified `interruptReview()` (`setup-run-skill-review.coordinator.ts:104-113`) only mutates records still in `'running'` (protecting concurrent cancel/dismiss), sets `{ status: 'interrupted' }` for first-run records, and restores `{ status, step, error }` for prior `needs-input`/`completed` records. Joined callers sharing `this.reviews.get(id)` both resolve to `null`.
  - Verified `AnalyzeSkillsPage` handling (`libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts:675-689, 927-931`): `null` return exits cleanly when `version` advances on workspace switch, or shows bounded fallback copy and clears `loading` in `finally` if the switch has not yet landed.
  - **Spec runtime-state check**: `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:2097-2112` seeds a real `'running'` `skill-review` record in `WS`, rejects `recommendAnalysisSkills` with `new WizardRpcError(..., 'UNAUTHORIZED_WORKSPACE')` while `store.workspacePath()` is still `WS`, and asserts `reviewSkills` resolves `null` and transitions the record to `'interrupted'`.

### 3. [minor] Misleading busy notice on `?rerun=1` while another workspace owns the runner — **RESOLVED**

- **Evidence**:
  - `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1137-1140`: `triggerRerun()` now checks `if (!this.canLaunchAnalysis()) { await this.consumePendingRerun(); return; }` after `hasLiveRun()` (preserving same-workspace join) and `findRerunSourceRecord()`, and before `setupRuns.rerun(source.id)`.
  - `canLaunchAnalysis()` (`analyze-workspace.page.ts:1287-1293`) sets `rerunNotice` to `'Another analysis is in progress. Try again when it finishes.'`, which renders unconditionally in the template (`analyze-workspace.page.ts:304-312`), and `consumePendingRerun()` clears `?rerun=1` from the URL.
  - **Spec runtime-state check**: `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:489-521` sets `activePath` to `'/other'`, `runnerActiveWorkspace` to `'/workspace'`, `runner.isRunning` to `true`, seeds a completed record for `'/other'`, invokes `ngOnInit()` with `rerun='1'`, and asserts the exact busy notice, `setupRuns.rerun` not called, records unchanged, and `?rerun=null` navigation.

### 4. [minor] `skillReviewWorkspaceRoot()` path comparison, symlink handling, and coverage — **RESOLVED**

- **Evidence**:
  - `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1185-1203`: removed the redundant lexical `path.relative(activeRoot, workspacePath) !== ''` short-circuit. Now rejects non-absolute `workspacePath`, accepts exact `workspacePath === activeRoot` equality without unnecessary I/O, and delegates any differing absolute spelling directly to `await sameWorkspacePath(workspacePath, activeRoot)` (`libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-binding.ts:115-131`, using `fsPromises.realpath` with `win32` case-folding and fail-closed `false` on resolution errors). Both handlers still return and use the trusted `activeRoot` spelling for storage.
  - **Spec runtime-state check**: `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts:2090-2153` uses real temp directories and symlinks (`fs.mkdtemp` + `fs.symlink(..., 'junction')`, cleaned up in `finally`) to verify:
    1. Trailing separator (`root + path.sep`) and symlink alias (`alias -> root`) both succeed and pass canonical `root` to `readSkillReview` (lines 2090–2124).
    2. Symlink + parent traversal (`<root>/link/..` where `link -> <outside>/child`) is rejected with `UNAUTHORIZED_WORKSPACE` before resolving storage (lines 2126–2153).

## New Defects

None.

## Scope Examined & Remaining Uncertainty

- **Scope examined**: Full uncommitted `git diff` across all 19 modified files, with full-file/full-method reads of `analyze-workspace.page.ts`, `wizard-analysis-runner.service.ts`, `setup-run-skill-review.coordinator.ts`, `setup-run-analysis.coordinator.ts`, `setup-run.store.ts`, `setup-run-persistence.ts`, `analyze-skills.page.ts`, `setup-rpc.handlers.ts`, `wizard-generation-binding.ts`, `workspace-authorization.ts`, and all newly added/updated regression specs.
- **Remaining uncertainty (non-blocking)**:
  - When `reviewSkills(id)` runs with `force: false` during the brief pre-switch window where the backend has switched workspaces but the frontend signal has not yet updated, `readStoredReview()` (`setup-run-skill-review.coordinator.ts:141-152`) catches `UNAUTHORIZED_WORKSPACE` on `getSkillReview` and proceeds to `judgeReview()`, where `recommendAnalysisSkills` also fails with `UNAUTHORIZED_WORKSPACE` and cleanly interrupts the record. This causes one benign extra RPC in that narrow race window with no state corruption.
  - Windows-specific `sameWorkspacePath` behavior (`c:/foo` vs `C:\foo` via `fsPromises.realpath` + `.toLowerCase()`) was verified by code inspection; runtime tests executed on Linux only.
  - Live Electron runtime / UI screenshot verification was not part of this logic re-review.

## Checks Run

- **Focused Jest** — all 8 suites / 481 tests passed (exit 0):
  - `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.render.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts` — 3 suites, 126 passed
  - `npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.spec.ts` — 2 suites, 186 passed
  - `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.spec.ts` — 2 suites, 123 passed
  - `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts` — 1 suite, 46 passed
- **TypeScript (`tsc --noEmit`)** — all 5 affected libraries passed (exit 0):
  - `libs/shared/tsconfig.lib.json`
  - `libs/backend/rpc-handlers/tsconfig.lib.json`
  - `libs/frontend/chat-state/tsconfig.lib.json`
  - `libs/frontend/setup-wizard/tsconfig.lib.json`
  - `libs/frontend/onboarding/tsconfig.lib.json`
- **ESLint** — exit 0 (0 errors, 17 pre-existing warnings, none on changed lines):
  - `npx eslint libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`
