# Code Logic Re-Review Round 1 — `TASK_2026_2337_fed6`

Review family: antigravity (implementer: codex)

## Verdict

- **Status**: APPROVED
- **Score**: 8/10
- **Rationale**: All three prior defects (1 blocking, 2 minor) are cleanly fixed in commit `6a868e5a2e` with tight four-predicate guards so started runs are never touched, offline-safe retirement and cancellation, proper `unseen` badge clearing, and focused regression tests (162/162 passing across 3 suites). Score is 8/10 rather than 9–10 only because `agent-generation-run.page.spec.ts` covers the deferred-success cancel path of `closePreview` without an explicit spec for the `cancel -> false` error branch, and `setup-run.store.ts:595` retains a now-unreachable `case 'agent-generation':` branch inside `rerun()`. Neither causes a behavioural defect.

## Prior defects

1. **Defect 1 (blocking — stuck `agent-generation` `preview`/`needs-input` record)**: **FIXED**
   - **Local offline cancel + badge clear**: `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:425-426, 472-487` adds `cancelUnstartedPreview(record)`, which returns `false` unless `workflow === 'agent-generation'`, `status === 'needs-input'`, `step === 'preview'`, and `backendRunId === null`. When matched, it transitions the record to `cancelled` via `this.host.apply(record.id, { status: 'cancelled' })` and clears `unseen` via `this.host.patch(...)`, without calling `getBoundRunState` or `cancelBoundRun`. Verified by `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:1736-1751`.
   - **Restore retirement**: `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:369-373` invokes `cancelUnstartedPreview(record)` at the start of `reconcile()`, retiring persisted unstarted previews on activation even when `getResumableRun` rejects (`setup-run.store.ts:666-683`), persisting `status: 'cancelled'`, resetting `attentionCount()` to `0` and `activeRun()` to `null`, and letting `openSetup()` land on Setup Home and `openWorkflow('setup-agent-generation')` land on Team Builder. Verified by `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:416-443`.
   - **Run page exit actions**: `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:171-200, 402-421, 516-533` replaces the bare `routerLink` with primary `Open AI team builder` (`closePreview(['team-builder'])`) and ghost `Dismiss` (`closePreview([])`) buttons, both disabled while `busy()`. `closePreview` awaits `this.runs.cancel(id)` before calling `navigateWithinSetup(..., replaceUrl: true)`, aborts navigation if destroyed or if `shownId()` changed mid-flight (`:409`), still navigates if already cancelled (`cancelled || this.status() === 'cancelled'`, `:410`), surfaces fixed alert copy on failed cancel (`:416`) or failed navigation (`:532`), and always clears `busy` in `finally` (`:419`). Verified by `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts:303-335`.

2. **Defect 2 (minor — `SetupRunStore.rerun()` creating retired `agent-generation` records)**: **FIXED**
   - `libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:562-570` returns `null` when `previous.workflow === 'agent-generation'`, and `:580` restricts `status: 'needs-input'` to `'team-builder'`. Verified by `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:1989-1998` for both `'cancelled'` and `'completed'` records.

3. **Defect 3 (minor — missing multi-workspace regression spec for `SetupRunEntryService.openWorkflow()`)**: **FIXED**
   - `libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts:218-241` tests `SetupRunEntryService.openWorkflow('setup-agent-generation', 'host')` against a real persisted `SetupRunStore`, seeding a `running` `agent-generation` run in `/other` while active workspace is `/ws`, confirming `store.get('setup-other')?.status === 'running'`, `store.runs()` is empty, and routing lands on `['team-builder']`.

## New defects

None found in commit `6a868e5a2e`.

- **Scope examined**: Full diff of commit `6a868e5a2e` (`agent-generation-run.page.ts`, `agent-generation-run.page.spec.ts`, `setup-run.store.ts`, `setup-run.store.spec.ts`, `setup-run-bound.coordinator.ts`) read in full around every edit.
- **Specific regression checks**:
  - **(a) Started-run safety**: `cancelUnstartedPreview` (`setup-run-bound.coordinator.ts:472-479`) strictly requires all four predicates (`workflow === 'agent-generation'`, `status === 'needs-input'`, `step === 'preview'`, `backendRunId === null`); started runs (`step: 'generating'`, `backendRunId !== null`, `status: 'running'`) and all other workflows bypass it untouched.
  - **(b) Cancel-before-navigate & slow/failed cancel**: `closePreview` (`agent-generation-run.page.ts:402-421`) disables both buttons via `busy()` during a slow cancel, prevents stale navigation via `destroyRef.destroyed || this.shownId() !== id`, surfaces an alert and re-enables buttons if `cancel()` resolves `false`, and resets `busy` in `finally`. (`SetupRunStore.cancel` / `SetupRunBoundCoordinator.cancel` handle backend rejections internally and resolve `boolean`.)
  - **(c) Swallowed catches**: `git show 6a868e5a2e -- ':!.ptah/*'` adds zero `.catch(...)` or `catch` blocks.
- **Residual uncertainty**: `agent-generation-run.page.spec.ts` does not explicitly assert the `actionError` alert when `runs.cancel` returns `false` on a `needs-input` record, and full Electron runtime smoke testing was outside the allowed focused checks.

## Checks run

```sh
export PATH="/home/amun/ptah-extension/node_modules/.bin:$PATH"
npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^ngx-markdown$":"<rootDir>/src/__mocks__/ngx-markdown.ts"}'
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'
git show 6a868e5a2e -- ':!.ptah/*' | grep -nE '^\+.*(\.catch\(|catch\s*(\(|\{))' || echo "NO_NEW_CATCHES"
```

- `setup-wizard` (`setup-run.store.spec.ts`, `setup-run-entry.service.spec.ts`): **PASS** — 2/2 suites, 153/153 tests passed.
- `onboarding` (`agent-generation-run.page.spec.ts`): **PASS** — 1/1 suite, 9/9 tests passed.
- Catch audit on `6a868e5a2e`: `NO_NEW_CATCHES`.
