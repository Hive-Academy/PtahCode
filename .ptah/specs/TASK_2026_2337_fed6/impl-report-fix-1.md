# TASK_2026_2337_fed6 round 1 revision

## Fixes

Paths below are relative to `libs/frontend/`.

| Review defect                                        | Implementation                                                                                                                                                                                   | Regression spec                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a. Unstarted preview could not be cancelled offline | `setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:425` and `:472` cancel the legacy preview locally and clear its unseen flag so it stops contributing to the Setup badge. | `setup-wizard/src/lib/services/setup-run.store.spec.ts:1736` asserts cancellation, zero attention, no active run, and zero bound-state or cancellation RPCs.                                      |
| 1b. Restore kept the preview active                  | `setup-wizard/src/lib/services/setup-run/setup-run-bound.coordinator.ts:369` retires the preview during reconciliation.                                                                          | `setup-wizard/src/lib/services/setup-run.store.spec.ts:416` covers persistence, a rejected backend probe, zero attention, a null `activeRun()`, and entry routing to Setup Home and Team Builder. |
| 1c. The page left the record active on exit          | `onboarding/src/lib/analyze/agent-generation-run.page.ts:171` and `:402` cancel before opening Team Builder or dismissing to Setup Home.                                                         | `onboarding/src/lib/analyze/agent-generation-run.page.spec.ts:303` exercises both buttons with a deferred cancel and verifies each destination.                                                   |
| 2. Rerun could create a retired preview              | `setup-wizard/src/lib/services/setup-run.store.ts:562` returns `null` for agent generation.                                                                                                      | `setup-wizard/src/lib/services/setup-run.store.spec.ts:1989` checks completed and cancelled inputs and verifies the store creates no additional record.                                           |
| 3. Workspace isolation lacked a regression spec      | `setup-wizard/src/lib/services/setup-run.store.spec.ts:218` exercises the existing entry route with a real persisted, workspace-scoped store.                                                    | The spec verifies that a running record for `/other` is present but excluded from active workspace `/ws`, and the workflow entry routes to `/onboarding/team-builder`.                            |

## Checks run

The worktree used the parent checkout's installed tools and a Jest mapper for its installed Marked UMD bundle.

```sh
export PATH=/home/amun/ptah-extension/node_modules/.bin:$PATH
s=libs/frontend/setup-wizard/src/lib/services
o=libs/frontend/onboarding/src/lib/analyze

npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath "$s/setup-run.store.spec.ts" "$s/setup-run-entry.service.spec.ts" --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js","^ngx-markdown$":"<rootDir>/src/__mocks__/ngx-markdown.ts"}'
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath "$o/agent-generation-run.page.spec.ts" --moduleNameMapper '{"^marked$":"/home/amun/ptah-extension/node_modules/marked/lib/marked.umd.js"}'

for project in libs/frontend/setup-wizard libs/frontend/onboarding; do
  npx tsc --noEmit --project "$project/tsconfig.lib.json"
  npx tsc --noEmit --project "$project/tsconfig.spec.json"
done

files=("$s/setup-run.store.ts" "$s/setup-run.store.spec.ts" "$s/setup-run/setup-run-bound.coordinator.ts" "$o/agent-generation-run.page.ts" "$o/agent-generation-run.page.spec.ts")
npx eslint "${files[@]}"
npx prettier --check "${files[@]}"
git diff --check
```

- Jest passed 162 tests across 3 suites. Setup Wizard passed 153 tests and Onboarding passed 9 tests.
- TypeScript reported 1 error in each library check, 11 errors in the Setup Wizard spec check, and 15 errors in the Onboarding spec check. All diagnostics point to unchanged files.
- ESLint completed with 0 errors and 14 existing non-null assertion warnings. It skipped the module-boundary rule because the cached project graph was unavailable.
- Prettier passed for all 5 changed TypeScript files. `git diff --check` passed.
- Inspected a Ptah browser screenshot of the Angular TestBed preview DOM styled with the existing Electron renderer CSS in the default dark theme at 440 × 660. Against the existing preview page and button conventions, both labels fit and the primary Team Builder action and secondary Dismiss action were visually distinct. The temporary snapshot was removed.
- The Ptah dependency index remained in its building state. Used Ptah text search and native `rg` for caller lookup. Loaded the Angular frontend and UI design skills from the workspace's `.claude/skills` catalog because this session exposed no native Codex skill loader.

## Not done

- Project type checks remain red on the merged baseline. Both library checks report the unresolved `normalizeWorkspacePath` in `wizard-analysis-runner.service.ts:513`. Both spec checks also report the BigInt target mismatch in shared and worker-protocol sources. Onboarding's spec check additionally reports four errors in `stack-skill-review.component.spec.ts`, `onboarding-ready-host.guard.spec.ts`, and `onboarding-workspace.store.spec.ts`.
- Visual verification covered the rendered preview snapshot. The full Electron app was outside the focused check commands.
