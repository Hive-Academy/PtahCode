# Code Logic Review — `TASK_2026_2337_fed6`

Review family: antigravity (implementer: codex)

## Verdict

- **Status**: REVISE
- **Score**: 6/10
- **Rationale**: Not 7–8 because Defect 1 leaves any user with a saved pre-generation (`step: 'preview'`, `status: 'needs-input'`) `agent-generation` record trapped with no UI path to cancel or dismiss it, permanently sticking the Electron Setup attention badge and hijacking `openSetup()` / `openWorkflow('setup-agent-generation')`. Not 3–4 because the retirement of new starts, legacy URL redirect, two-check readiness model, dead-code removal, skills-step preservation, and re-entry for `running`/`failed`/`interrupted`/`completed`/`cancelled` runs are all sound and introduce zero TypeScript errors.

## Defects

### 1. Saved `agent-generation` record at `preview` (`needs-input`) cannot be cancelled or dismissed, permanently hijacking Setup navigation and the attention badge

- **Severity**: blocking
- **Location**:
  - `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:166-178`
  - `libs/frontend/onboarding/src/lib/home/setup-runs-list.component.ts:374`
  - `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:135-142, 246-250, 488-495`
  - `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts:25-44`
  - `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:375-380`
- **Evidence**:
  - For a saved `agent-generation` record with `status: 'needs-input'`, `step: 'preview'`, `backendRunId: null` (still modeled in `setup-run.types.ts:48` and seeded in `setup-run-entry.service.spec.ts:9-21`), `isLive(record)` is `true` (`setup-run-host.ts:61-64, 74-76`) and `isTerminalSetupRunStatus('needs-input')` is `false` (`setup-run.types.ts:32-42`).
  - `AgentGenerationRunPage` (`agent-generation-run.page.ts:166-178`) renders only `<a ptahButton routerLink="/onboarding/team-builder">Open AI team builder</a>` inside `@case ('needs-input')`. Clicking it navigates away without cancelling or clearing the record, and no Stop/Cancel/Dismiss button is rendered (`ptah-generation-stop-control` exists only in `@case ('running')` at lines 115–120).
  - `SetupRunsListComponent` (`setup-runs-list.component.ts:374`) sets `canDismiss: isTerminalSetupRunStatus(record.status)` (`false`), and `SetupRunStore.dismiss()` (`setup-run.store.ts:488-490`) refuses non-terminal records.
  - `SetupRunBoundCoordinator.reconcile()` (`setup-run-bound.coordinator.ts:375-380`) explicitly skips `record.step === 'preview'`, so reloads never clear or expire the record.
  - Impact: The user loses the ability to cancel or dismiss this record. `SetupRunStore.attentionCount()` (`setup-run.store.ts:135-142`) stays `>= 1` indefinitely (driving the Electron titlebar warning badge in `electron-shell.component.ts:403-413, 817-828`), clicking Setup in the Electron titlebar (`electron-shell.component.ts:896-910` -> `SetupRunEntryService.openSetup()` -> `SetupRunStore.activeRun()`) perpetually reopens `/onboarding/analyze/generate?tab=<id>` instead of Setup Home, and `SetupRunEntryService.openWorkflow('setup-agent-generation', ...)` (`setup-run-entry.service.ts:37-44`) perpetually opens `/onboarding/analyze/generate?tab=<id>` instead of `/onboarding/team-builder`.
- **Fix**:
  1. In `SetupRunBoundCoordinator.cancel()` (`setup-run-bound.coordinator.ts:424-443`), short-circuit retired unstarted preview records (`record.workflow === 'agent-generation' && record.step === 'preview' && record.backendRunId === null`) to `this.host.apply(record.id, { status: 'cancelled' }); return true;` without requiring a backend RPC (so offline/disconnected cancellation cannot fail).
  2. In `AgentGenerationRunPage` (`agent-generation-run.page.ts:166-178`), replace the bare `routerLink` in `@case ('needs-input')` with actions that clear the record: cancel the record before navigating when the user clicks "Open AI team builder" AND offer an explicit "Dismiss" / "Cancel" button so the user can clear the run even without opening Team Builder.
  3. Optionally (recommended), during `SetupRunBoundCoordinator.reconcile()` (`setup-run-bound.coordinator.ts:375-380`), transition legacy `agent-generation` records stuck at `step === 'preview'` and `backendRunId === null` directly to `cancelled` (or treat them as non-blocking in `openWorkflow` / `activeRun`) so existing profiles are unstuck immediately on startup.

### 2. `SetupRunStore.rerun()` can still create a new retired `agent-generation` `needs-input` (`preview`) record

- **Severity**: minor
- **Location**: `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:563-603` (lines 575–584, 598–600); `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:1925-1931`
- **Evidence**: Calling `store.rerun(id)` on a `completed` or `cancelled` `agent-generation` record still calls `this.start('agent-generation', ..., { status: 'needs-input' })`, creating a new record at `step: 'preview'` that has no start UI and reproduces Defect 1. Currently unreachable from production UI (`SetupRunsListComponent:372` limits `canRerun` to `analysis`, and `GenerationWorkflowStore.regenerateGuidance:198` checks `binding.workflow !== 'setup-project-prompt'`), so severity is minor.
- **Fix**: Guard `if (previous.workflow === 'agent-generation') return null;` in `SetupRunStore.rerun()` (`setup-run.store.ts:565-570`) and update `setup-run.store.spec.ts:1925-1931` to assert `null`.

### 3. Missing multi-workspace regression test for `SetupRunEntryService.openWorkflow()`

- **Severity**: minor
- **Location**: `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts:52-61`; `apps/ptah-extension-webview/src/app/setup-run-entry-wiring.spec.ts:40-48`
- **Evidence**: Production workspace isolation relies on `SetupRunEntryService.openWorkflow()` (`setup-run-entry.service.ts:37-43`) reading `SetupRunStore.runs()`, which filters by `this.workspacePath()` (`setup-run.store.ts:123-132`). Both specs stub `SetupRunStore.runs` as a flat signal/function rather than exercising workspace filtering, so a future refactor to `allRuns` or a workspace-less lookup would not be caught.
- **Fix**: Add a spec (in `setup-run-entry-wiring.spec.ts` or `setup-run-entry.service.spec.ts`) with a workspace-scoped store containing a `running` `agent-generation` run for `/other` while the active workspace is `/ws`, asserting `openWorkflow('setup-agent-generation', 'host')` navigates to `/onboarding/team-builder`.

## Criteria

1. **PASS** — No Setup surface offers agent generation as a new start; `/onboarding/analyze/agents` redirects to `/onboarding/team-builder` (`onboarding.routes.ts:71-75`), `SetupRunEntryService.openWorkflow` (`setup-run-entry.service.ts:46-50`) and `SetupGenerationOpenHandler` (`setup-generation-open.handler.ts:58-72`) route to `['team-builder']`, Setup Home keeps three distinct tiles with a single AI team builder tile (`onboarding-home.component.ts:140-279`), summary offers `Build a team` (`analyze-done.page.ts:133-135, 278-280`), and Chat readiness offers only `open-library` / `run-setup` (`setup-status.store.ts:136-143`, `chat-empty-state-screen.component.ts:193-205`, `workspace-vitals.store.ts:96-99, 280-297`).
2. **PASS** — Chat readiness has exactly two checks (`skills`, `scan`): `ReadinessCheck['id']` is `'skills' | 'scan'` (`readiness-ring.component.ts:14`), `SetupStatusStore.readyCount`/`allReady` count 2 checks (`setup-status.store.ts:128-134`), `WorkspaceVitalsStore.readiness` (`workspace-vitals.store.ts:283-286`) and `ChatEmptyStateViewComponent.checks` (`chat-empty-state-screen.component.ts:193-196`) emit only those two, error copy dropped "agent setup" (`setup-status.store.ts:220,226`), and `git grep` across `libs/frontend` and `apps/ptah-extension-webview` confirmed no stale readiness `'agents'` IDs, copy, or 3-check counts.
3. **FAIL** — Re-entry for `running`, `failed`, `interrupted`, `completed`, and `cancelled` runs works (`onboarding.routes.ts:76-80`, `agent-generation-run.page.ts:114-189`, `setup-run-steps.ts:68-75`, `setup-runs-list.component.ts:30-36, 69-76, 236-247`, `wizard-rpc.service.ts:142-204, 266-278`, `setup-run-attempt.ts:305-307`), **but** a saved run at `step: 'preview'` (`status: 'needs-input'`) loses any cancel/dismiss path and permanently traps Setup navigation and the attention badge (Defect 1).
4. **PASS** — `git grep` across `libs/frontend` and `apps` confirmed zero remaining production or test callers and zero barrel exports for `previewGeneration`, `submitAgentSelection`, `launchGeneration`, `agentsReady`, `bindAgents`, `startAgents`, `retiredAgentRedirect`, `GenerationPreviewStore`, `AgentPreviewDialogComponent`, and all 7 removed `preview-decisions` modules (`libs/frontend/setup-wizard/src/index.ts:1-71`).
5. **PASS** — Legacy URL query/fragment dropped (`onboarding.routes.ts:71-75`, verified by `onboarding.routes.spec.ts:66-77`); restored tab with stale `?tab=` bypasses validation via `generationWorkflowForPath` returning `null` (`onboarding-routes.ts:146-159`, `surface-router.service.ts:209-223`, verified by `surface-router.service.spec.ts:715-738`); hosts without `SETUP_RUN_ENTRY` navigate directly to `['team-builder']` (`setup-generation-open.handler.ts:64-71`, verified by `setup-generation-open.handler.spec.ts:98-112`); foreign-workspace runs are isolated by `SetupRunStore.runs()` (`setup-run.store.ts:123-132`) and `isActiveWorkspaceTabSet` (`setup-generation-open.handler.ts:40-52`), with a minor test-coverage gap noted in Defect 3.
6. **PASS** — `git show 9b6643a3e8` adds zero `.catch(...)` or `catch` blocks.
7. **PASS** — `git show --name-only 9b6643a3e8` confirms `analyze-skills.page.ts` and `stack-skill.store.ts` are untouched.

## Five logic questions

1. **How does this fail silently?** Clicking "Open AI team builder" on a saved `needs-input` (`preview`) run (`agent-generation-run.page.ts:174-176`) appears to resolve the dead-end screen by navigating away, but silently leaves the non-terminal record active in `SetupRunStore` and `localStorage`, keeping the titlebar attention badge lit and causing the next Setup click to jump back to `analyze/generate` (Defect 1).
2. **What user action produces unexpected behaviour?** A user with a saved pre-generation `agent-generation` run clicks "Open AI team builder", then later clicks "Setup" in the Electron titlebar (`electron-shell.component.ts:398, 896-910`) expecting Setup Home, and is repeatedly pulled back to `/onboarding/analyze/generate?tab=<id>` with no Dismiss or Cancel button anywhere.
3. **What input data produces a wrong answer rather than an error?** A persisted `localStorage` `SetupRunRecord` with `{ workflow: 'agent-generation', status: 'needs-input', step: 'preview', backendRunId: null }` — valid per `setup-run.types.ts:48` and `setup-run-persistence.ts` — is skipped by `reconcile()` (`setup-run-bound.coordinator.ts:377`), counted by `attentionCount()` (`setup-run.store.ts:135-142`), and returned by `activeRun()` (`setup-run.store.ts:246-250`) and `openWorkflow()` (`setup-run-entry.service.ts:37-44`) as a live run even though no generation ever started and none can be started.
4. **What happens when a dependency fails, times out, or returns a bad shape?**
   - `setup-status:get-status` failing sets `SetupStatusStore.error()` (`setup-status.store.ts:218-226`), which does not break Chat readiness (`WorkspaceVitalsStore.readiness` checks only `scanError`, `workspaceNotOpen`, `catalog.error` at `workspace-vitals.store.ts:292-295`), while on Setup Home `OnboardingHomeComponent.statusUnavailable` (`onboarding-home.component.ts:373-377`) hides the scan chip and shows Retry (documented choice).
   - `SetupGenerationOpenHandler.open` (`setup-generation-open.handler.ts:63-75`) handles both `'failed'` results and rejected promises with `AGENT_OPEN_FAILURE_NOTICE` without throwing unhandled rejections.
   - `AgentGenerationRunPage` (`agent-generation-run.page.ts:367-463`) reports failed stops, refused resumes, and failed item retries via `actionError` without losing the run record.
5. **What is missing that the requirements never mentioned?** A lifecycle exit (cancel/dismiss or startup reconciliation) for already-persisted `agent-generation` records in `status: 'needs-input'` (`step: 'preview'`), and blocking `SetupRunStore.rerun()` from creating new records in that retired state (Defects 1 and 2).

## Checks run

- **TypeScript (`tsconfig.lib.json`)**:

  ```sh
  PATH="/home/amun/ptah-extension/node_modules/.bin:$PATH"
  npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
  npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
  npx tsc --noEmit --project libs/frontend/setup-wizard/tsconfig.lib.json
  npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
  ```
  - `core`: exit 0 (0 diagnostics).
  - `chat-ui`: exit 0 (0 diagnostics).
  - `setup-wizard`: exit 2 — 1 diagnostic only: `libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts(513,38): error TS2552: Cannot find name 'normalizeWorkspacePath'`. Confirmed pre-existing via `git log -1 --oneline -- libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts` -> `e86607c061 Merge origin/main into feat/setup-background-runs` (not touched by `9b6643a3e8`).
  - `onboarding`: exit 2 — 1 diagnostic only, the same pre-existing error in `wizard-analysis-runner.service.ts(513,38)`. Zero diagnostics in or caused by `9b6643a3e8`.

- **Focused Jest suites** (16 suites, 404 tests — all passed):

  ```sh
  PATH="/home/amun/ptah-extension/node_modules/.bin:$PATH"
  npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/routing/onboarding-routes.spec.ts libs/frontend/core/src/lib/routing/surface-router.service.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
  npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/onboarding.routes.spec.ts libs/frontend/onboarding/src/lib/home/onboarding-home.component.spec.ts libs/frontend/onboarding/src/lib/home/setup-runs-list.component.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-done.page.spec.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/onboarding/src/lib/analyze/generation-step.store.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
  npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-generation-open.handler.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-steps.spec.ts libs/frontend/setup-wizard/src/lib/services/generation-workflow.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^ngx-markdown$":"<rootDir>/src/__mocks__/ngx-markdown.ts"}'
  npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/setup-plugins/setup-status.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/vitals/readiness-ring.component.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^@ptah-extension/git-ui/diff-renderer$":"<rootDir>/src/__mocks__/ptah-git-ui-diff-renderer.ts"}'
  npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/setup-run-entry-wiring.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
  ```
  - `core`: 2/2 suites, 130/130 tests passed.
  - `onboarding`: 6/6 suites, 93/93 tests passed.
  - `setup-wizard`: 5/5 suites, 150/150 tests passed.
  - `chat-ui`: 2/2 suites, 28/28 tests passed.
  - `ptah-extension-webview`: 1/1 suite, 3/3 tests passed.

- **Static caller & scope checks** (`ptah_code_search_symbols` returned 0 symbols / empty index; fell back to read-only `git grep` and `git show` across `libs/frontend` and `apps`):
  - Zero remaining callers or exports of all removed symbols/files.
  - Zero stale readiness `'agents'` IDs or 3-check counts in `libs/frontend` and `apps/ptah-extension-webview`.
  - Zero new `.catch(` or `catch` blocks in `9b6643a3e8`.
  - Zero changes to `analyze-skills.page.ts` or `StackSkillStore` in `9b6643a3e8`.
