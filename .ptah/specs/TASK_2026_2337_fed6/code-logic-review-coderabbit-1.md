# Code-Logic Review — PR #1539 CodeRabbit Follow-Up (Round 1)

- **Task:** `TASK_2026_2337_fed6`
- **Branch / Worktree:** `feat/setup-agent-generation-start` (`/home/amun/ptah-extension/.claude-worktrees/setup-agent-generation-start`)
- **Reviewed diff:** Uncommitted working-tree changes across 6 files in `libs/frontend/onboarding` and `libs/frontend/setup-wizard`
- **Implementer report:** `.ptah/specs/TASK_2026_2337_fed6/pr-review-fix-coderabbit-1.md`
- **Score:** 9/10
- **Verdict:** **APPROVED**

---

## Summary

Both CodeRabbit findings are resolved cleanly, minimally, and without regressions:

1. **Cancelled unstarted preview recovery (`libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:201-225`):**
   - When `closePreview` cancels an unstarted preview (`step: 'preview'`, `backendRunId: null`) and subsequent navigation to `/onboarding/team-builder` fails (`router.navigate` returns `false` or throws), `record.status` is now `'cancelled'` and `busy()` returns to `false` in `finally`.
   - The `@case ('cancelled')` template branch wraps its actions in `<div class="flex flex-wrap gap-2">` and conditionally renders `<a ptahButton variant="primary" routerLink="/onboarding/team-builder" [replaceUrl]="true">Open AI team builder</a>` only when `!busy() && current.step === 'preview' && current.backendRunId === null`.
   - `record()` (`agent-generation-run.page.ts:250-257`) already restricts `current` to `workflow === 'agent-generation'` in the active workspace.
   - Started/running/resumed/checkpointed generation runs always transition to `step: 'generating'` (`setup-run-bound.coordinator.ts:154,357,503,604`), so cancelling a real generation run does not display the team-builder recovery link.
   - Gating on `!busy()` prevents the recovery link from flashing between `runs.cancel(id)` settling and `navigateWithinSetup(...)` completing.
   - Using `RouterLink` directly with `[replaceUrl]="true"` navigates to `/onboarding/team-builder` without re-invoking `runs.cancel` or `runs.retry`, keeping the record cancelled and dropping stale `tab`/`analysis` query parameters.
   - Angular template validity confirmed: `PtahButtonDirective` matches `a[ptahButton]` (`libs/frontend/ui/src/lib/button/button.directive.ts:19`) with `variant="primary"`, `RouterLink` is imported on `AgentGenerationRunPage` (`agent-generation-run.page.ts:56`), and `/onboarding/team-builder` matches `ONBOARDING_ROUTES` (`libs/frontend/onboarding/src/lib/onboarding.routes.ts:102`).

2. **Shared unstarted-preview predicate (`libs/frontend/setup-wizard/src/lib/services/setup-run.types.ts:110-120`, `setup-run-entry.service.ts:40-45`, `setup-run/setup-run-bound.coordinator.ts:473-474`):**
   - `isUnstartedAgentGenerationPreview(record)` checks `record.workflow === 'agent-generation' && record.status === 'needs-input' && record.step === 'preview' && record.backendRunId === null`.
   - In `SetupRunBoundCoordinator.cancelUnstartedPreview` (`setup-run-bound.coordinator.ts:473-474`), `!isUnstartedAgentGenerationPreview(record)` is logically identical by De Morgan's Law to the prior 4-way disjunction (`workflow !== 'agent-generation' || status !== 'needs-input' || step !== 'preview' || backendRunId !== null`) — zero behavior change.
   - In `SetupRunEntryService.openWorkflow` (`setup-run-entry.service.ts:38-45`), adding `&& !isUnstartedAgentGenerationPreview(record)` excludes unstarted previews before `reconcile` retires them, so `openWorkflow('setup-agent-generation', ...)` either picks a subsequent live `agent-generation` run or falls back to `onboardingHarnessTarget('configure-harness').subPath` (`['team-builder']`). `project-guidance` records are unaffected because `record.workflow === 'agent-generation'` is false for them.
   - No circular dependencies introduced (`setup-run.types.ts` only imports the `AnalysisStatus` type from `@ptah-extension/shared`).

3. **Regression spec coverage:**
   - `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts:337-377` reproduces Finding 1 end-to-end: seeds an unstarted preview, simulates `runs.cancel` transitioning the record to `cancelled`, forces `router.navigate` to return `false`, asserts the error alert, clicks the rendered `a[href="/onboarding/team-builder"]`, and confirms `router.navigateByUrl` targets `/onboarding/team-builder` while the record stays `{ status: 'cancelled', backendRunId: null }`, `runs.cancel` ran once, and `runs.retry` was never called.
   - `agent-generation-run.page.spec.ts:379-385` continues to verify that a cancelled started run (`step: 'generating'`, `backendRunId: 'generation-1'`) renders the Review skills link as its first `<a>` (confirming the team-builder link is absent).
   - `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts:123-139` and `141-162` cover both Finding 2 cases: an unstarted preview alone routes to `['team-builder']` without calling `targetOf`, and an unstarted preview ahead of a live `running` generation skips the preview and opens the live run.

---

## Defects

No blocking defects found.

### Non-blocking notes

1. **`libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts:370-373` (minor test assertion gap):** The new recovery test asserts the destination URL passed to `router.navigateByUrl`, but does not assert the `{ replaceUrl: true }` navigation extras or that the recovery link stays hidden while `busy()` is `true` during in-flight navigation. Low risk given the static `[replaceUrl]="true"` binding and `!busy()` template guard.
2. **`libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:203-215` (minor edge-case note):** If the user clicks "Dismiss" (`closePreview([])`) on an unstarted preview and navigation to `/onboarding` fails, the cancelled state shows "Open AI team builder" and "Return to Review skills" (no dedicated "Back to Setup" retry link, though shell navigation remains available). Outside Finding 1's scope and acceptable.

---

## Verification Evidence

All focused checks were executed in `/home/amun/ptah-extension/.claude-worktrees/setup-agent-generation-start` without editing source files or modifying git state:

1. **Setup-wizard Jest specs:**
   ```sh
   npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts
   ```
   - Exit 0: 2 suites passed, 159/159 tests passed (3.875s).

2. **Onboarding Jest spec:**
   - Bare run failed only because the worktree has no local `node_modules/marked` symlink (`libs/frontend/onboarding/jest.config.ts` resolves `<rootDir>` relative to worktree root). Re-ran read-only via Jest CLI `--moduleNameMapper` pointing to the parent checkout's `marked.umd.js`:
   ```sh
   npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --moduleNameMapper='{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}' --runTestsByPath libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts
   ```
   - Exit 0: 1 suite passed, 10/10 tests passed (21.525s).

3. **TypeScript checks:**
   ```sh
   npx tsc --noEmit -p libs/frontend/onboarding/tsconfig.lib.json
   npx tsc --noEmit -p libs/frontend/setup-wizard/tsconfig.lib.json
   ```
   - Both exited 0 with no diagnostics. (`ptah_get_diagnostics` timed out at 45s on background TS compilation, so direct `npx tsc --noEmit` was used as fallback.)

4. **ESLint on the 6 changed files:**
   ```sh
   npx eslint libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.types.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts
   ```
   - Exit 0: 0 errors. (Only expected `@nx/enforce-module-boundaries` warning because the worktree has no cached Nx ProjectGraph.)

5. **Tooling / skill notes:**
   - No matching frontend/review skills were exposed in the available skills list for this session; review was conducted directly against the Angular codebase conventions, directive contracts, and route definitions.
   - `ptah_code_search_symbols` returned an empty index (`0 symbols`), and `ptah_grep` was not present in the declared tool list; read-only `git grep` and `read_file` were used as fallbacks.
