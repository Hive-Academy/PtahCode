# CodeRabbit follow-up for PR #1539

Task `TASK_2026_2337_fed6` · Branch `feat/setup-agent-generation-start`

## Finding 1 · CONFIRMED

- **Evidence.** `closePreview` awaits cancellation before attempting navigation (`libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:417`). The coordinator sets the record to `cancelled` (`libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:473`). Before the fix, the cancelled branch showed only “Return to Review skills.” The new spec reproduced the missing team-builder action when the router returned `false`.
- **Change.** The cancelled branch offers “Open AI team builder” when the record is a preview without a backend run and the initial action has settled. The link uses the existing primary button styling and replaces the retired route in history. It invokes the router directly and leaves the cancelled record in place. `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts:201`
- **Regression spec.** The test simulates successful cancellation followed by refused navigation. It clicks the recovery link, verifies the team-builder destination, and checks that cancellation ran once, no generation retry ran, and the record stayed cancelled with no backend run. `libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts:337`

## Finding 2 · CONFIRMED

- **Evidence.** The store publishes saved records on construction (`libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:203`). Reconciliation awaits `getResumableRun` before dispatching per-record reconciliation (`libs/frontend/setup-wizard/src/lib/services/setup-run.store.ts:666`). Before the fix, `openWorkflow` selected the first matching non-terminal record, which included the saved `needs-input` preview. The new cases reproduced routing to that preview both when it was alone and when it preceded a live run.
- **Change.** `openWorkflow` skips unstarted previews using the same exported predicate as `cancelUnstartedPreview`. It opens the next matching live record or falls back to the team builder. `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts:37`, `libs/frontend/setup-wizard/src/lib/services/setup-run.types.ts:111`, `libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:473`
- **Regression spec.** A saved unstarted preview alone routes to the team builder without resolving the preview target. A saved unstarted preview before a live run preserves the live run's navigation identity. `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts:123` and `libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts:141`

## Verification

Native Codex skill discovery did not expose the matching skills in this session. I used the workspace copies of `angular-frontend-patterns` and `ui-ux-designer`. Ptah's dependency graph was still building during impact analysis, so I used Ptah text search to trace the route, entry providers, and coordinator callers.

The Angular fixture rendered and exercised the cancelled recovery state. The design reference was the existing preview action row, including the primary button variant and wrapping row. There was no active browser session for the worktree, so visual screenshot and Electron runtime verification were unavailable within the permitted check commands.

### Before the fixes

The initial onboarding command could not resolve the Jest mapper's worktree-local `node_modules/marked` path. I temporarily linked the worktree's `node_modules` to the existing checkout dependencies with `ln -s ../../node_modules node_modules` and removed the link after verification.

```sh
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts
```

Exit 1 after dependency resolution. The single new case failed on the missing recovery action. The other nine passed.

```sh
npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts
```

Exit 1. The two preview selection cases failed. The other seven passed.

### After the fixes

```sh
npx prettier --write libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.types.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts
```

Exit 0. All six TypeScript files were processed.

```sh
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts
```

Exit 0. All 10 tests passed.

```sh
npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.store.spec.ts
```

Exit 0. Both suites passed, with 159 tests passing.

```sh
npx tsc --noEmit -p libs/frontend/onboarding/tsconfig.lib.json
npx tsc --noEmit -p libs/frontend/setup-wizard/tsconfig.lib.json
```

Both exited 0 with no diagnostics.

```sh
npx eslint libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.ts libs/frontend/onboarding/src/lib/analyze/agent-generation-run.page.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.ts libs/frontend/setup-wizard/src/lib/services/setup-run-entry.service.spec.ts libs/frontend/setup-wizard/src/lib/services/setup-run.types.ts libs/frontend/setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts
```

Exit 0. ESLint skipped `@nx/enforce-module-boundaries` because the worktree had no cached project graph. The other rules reported no issues.

```sh
npx prettier --write .ptah/specs/TASK_2026_2337_fed6/pr-review-fix-coderabbit-1.md
```

Exit 0.
