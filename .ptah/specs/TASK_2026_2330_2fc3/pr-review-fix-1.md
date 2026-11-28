## Findings

### 1. CONFIRMED — A second workspace could create a phantom analysis run

- Evidence at the reviewed head. `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:680,1181,1191,1213` checks activity only for the current workspace and inserts a running record before calling the runner. `libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts:623` reuses the existing in-flight promise. `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-analysis.coordinator.ts:79,161` skips recovery for a live session record and only registers records from the runner's workspace for settlement.
- Fix. `libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts:180` exposes occupation during launch, backend tracking, and cancellation. `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts:1181,1221,1268,1281` refuses fresh starts and resumes before publishing a record and scopes lost-backend recovery to the active analysis. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:538,576` guards analysis retry and rerun before changing or creating a record.
- Regressions. `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts:1795`, “does not publish a second workspace analysis while the first launch is pending”. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:1986`, “leaves analysis retry and rerun records unchanged while the runner is busy”.

### 2. CONFIRMED — A workspace switch could settle a review against the wrong folder

- Evidence at the reviewed head. `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:29,43,47` awaits a stored lookup, requests judged recommendations by run ID, and promotes the original record on fulfillment. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1055,1075,1084,1168` resolves the active root independently in each handler and returns a successful empty recommendation if the analysis is absent.
- Fix. The two review requests carry the pinned root through `libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts:614,639`, `libs/shared/src/lib/types/rpc/rpc-setup.types.ts:244,260`, and `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.ts:29,33`. Both handlers use the active root after validation in `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1055,1172,1185`. They reject a mismatched root with `UNAUTHORIZED_WORKSPACE`. An absent analysis in the judged handler returns `ANALYSIS_LOAD_FAILED` at line 1083. `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts:30,62,93,113` drops stale replies for the owner and joined callers. A stale judged request restores the prior review state or marks the abandoned first review interrupted. The page's direct stored lookup also supplies the root at `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts:670`.
- Regressions. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:2057,2074`, “drops the stored lookup after a workspace switch without starting a judged review” and “ignores a late judged review for both the caller and a joined caller after a workspace switch”. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts:1886,2131`, “returns a typed failure when the run is missing in the pinned workspace” and “%s rejects a pinned workspace that is open but no longer active” for both methods.

### 3. CONFIRMED — Global restore could leave a removed Setup tab selected

- Evidence at the reviewed head. `libs/frontend/chat-state/src/lib/tab-persistence.ts:217,433` filters legacy Setup tabs. `libs/frontend/chat-state/src/lib/tab-manager.service.ts:3369,3370` stores the filtered array and blindly restores the active ID. `libs/frontend/chat/src/lib/services/message-sender.service.ts:706,727` uses that ID and creates a tab only when it has no target.
- Fix. `libs/frontend/chat-state/src/lib/tab-manager.service.ts:3369` accepts the saved active ID only when the sanitized array contains it. Clearing the ID enables the existing create-on-send branch.
- Regression. `libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts:168`, “clears the global active ID when its legacy Setup tab is dropped”.

### 4. CONFIRMED — A dismissed migrated run could return after restart

- Evidence at the reviewed head. `libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts:639,648` sanitizes the restored array in memory. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:488,657` removes a dismissed record but always adopts queued legacy tabs. `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-binding.ts:180,185` adopts the legacy tab ID with no backend run ID, so the existing backend-ID dismissal check cannot exclude this case.
- Fix. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:658` records migration provenance and checks dismissal before adoption. `libs/frontend/setup-wizard/src/lib/services/setup-run-persistence.ts:39,58,88,272` persists the provenance and tab marker. `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-dismissals.ts:38,82` distinguishes tab and backend IDs in the bounded dismissal index. Tab markers use the workspace, workflow, and legacy tab ID.
- Regression. `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:2132`, “keeps a dismissed migrated run hidden after restart without a chat save”. The test replays the original legacy handoff after recreating the store and uses a run without a backend ID.

## Decisions

- Guard the shared analysis runner synchronously at the reviewed entry points. The runner's existing promise sharing and the page's same-workspace attachment behavior support this reversible choice with no change to the runner's return types.
- Keep the review path optional on the wire for compatibility with run-ID-only callers. The Setup callers send it, and the backend validates against the active root even if the requested root is another open folder. The shared RPC error catalog already defines `UNAUTHORIZED_WORKSPACE`.
- Use a durable dismissal marker for migrated records. This avoids a cross-store write to the chat envelope while retaining backend-ID markers for ordinary passive adoption.

## Checks run

**Focused Jest** — 11 suites and 584 tests passed, with zero failures in the final runs.

- 3 suites passed, 124 tests passed, 0 failed (exit 0).
  `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.render.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts`
- 4 suites passed, 280 tests passed, 0 failed (exit 0).
  `npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-persistence.spec.ts`
- 2 suites passed, 59 tests passed, 0 failed (exit 0).
  `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/chat-state/src/lib/tab-persistence.legacy-setup.spec.ts`
- 2 suites passed, 121 tests passed, 0 failed (exit 0).
  `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.spec.ts`

The initial onboarding command also passed 124 tests. The initial chat command ran the one restore spec with 46 passing tests. The initial Setup Wizard run had 278 passing tests and 2 failing tests during implementation. The initial backend run had 16 passing schema tests and one suite blocked by a compile error. The final reruns above passed.

**Library type checks** — all five passed.

- Exit 0. `npx tsc --noEmit --project libs/frontend/setup-wizard/tsconfig.lib.json`
- Exit 0. `npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json`
- Exit 0. `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`
- Exit 0. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
- Exit 0. `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`

**ESLint** — exit 0, 0 errors, 25 warnings in existing code.

`npx eslint libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.render.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-persistence.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-dismissals.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.spec.ts libs/shared/src/lib/types/rpc/rpc-setup.types.ts`

**Prettier** — exit 1, 14 files passed and 5 reported pre-existing formatting differences. The remaining formatter hunks are outside the changes for these findings.

`npx prettier --check libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-workspace.render.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/wizard-analysis-runner.service.ts libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-persistence.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-dismissals.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-skill-review.coordinator.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.spec.ts libs/shared/src/lib/types/rpc/rpc-setup.types.ts`

Formatting differences remain in `analyze-workspace.page.spec.ts`, `analyze-workspace.render.spec.ts`, `analyze-skills.page.spec.ts`, `tab-manager.service.ts`, and `setup-rpc.schema.spec.ts`.

`ptah_get_diagnostics` was scoped to the 19 changed TypeScript files. The initial request timed out and the follow-up reported a 1024 MB memory limit. The five native project-scoped TypeScript checks above completed successfully.

## Not done

- Whole-file formatting of the unrelated hunks listed above.
- Electron screenshot and live-host verification. The Ptah browser had no connected session and the task limited verification to focused commands. The onboarding render suite exercised the Angular DOM, and the chat restore regression verified the active ID that the send path reads.
