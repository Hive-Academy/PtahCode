# TASK_2026_2537_175d phase 2

## Files

- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.spec.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`
- `apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts`
- `.ptah/specs/TASK_2026_2537_175d/phase2-lane-report.md`

## Choices

- Dials remains the default. Only exact `bars` opts into the ledger.
- The root store mirrors the dock width store's event guards and teardown. Failed writes retain the selection in memory. Read and write failures warn once each.
- Native buttons expose pressed state. The active view determines the legend. Both views receive the same cells and session ID.
- The shot clears the preference before reload, keeps the existing Dials capture, captures Bars and restores Dials for each theme.

## Checks

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts .ptah/specs/TASK_2026_2537_175d/phase2-lane-report.md
```

1. Jest passed 4/4 suites, 90/90 tests. The initial run passed 89/90. Mocking the storage methods directly fixed the error identity assertion.
2. Chat UI library TypeScript passed with 0 errors.
3. Electron E2E TypeScript passed with 0 errors.
4. ESLint passed with 0 errors and 1 warning for the Markdown report, which has no matching configuration. All five TypeScript files were clean after removing three non-null assertions from the lanes test. The module boundaries rule skipped all five because the project graph was uncached.

## Uncertainty

- Neither Electron E2E tsconfig includes a design-preview glob. The root config references tsconfig.spec.json, so its passing result does not establish shot type coverage.
- The coordinator runs the Electron shot and checks the rendered layout in both themes. No visual run in this lane.
