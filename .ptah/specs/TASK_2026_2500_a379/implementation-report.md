# TASK_2026_2500_a379 implementation report

## Scope and behavior

- §3A selects active quota windows by burn pressure first, then usage, with reset-only data as a fallback. In either input order, a high-pressure weekly window at 74% beats an 85% five-hour window just before reset.
- Each model receives its pool's window and burn before limit adjustment and total are recalculated. A missing window clears inherited burn. Unmapped models retain the conservative pool verdict. In the regression fixture, high burn lowers 55 to 43, switching to a quiet pool restores 55, and disabling burnRatePenalty keeps 55.
- §4 reads the system CLI fallback from the same workspace setting as spawn. Gather marks a matching concrete listed model as configured on each lookup, including catalog hits. Changes and clears take effect without waiting for the ten-minute catalog. Configured models remain eligible as alternates. Missing, unavailable, automatic or unlisted settings add no model.

## Affected Nx projects

- `@ptah-extension/lane-routing`
- `@ptah-extension/vscode-lm-tools`
- `@ptah-extension/cli-agent-runtime`
- `@ptah-extension/rpc-handlers`

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/lane-routing/src/lib/lane-model-listing.port.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/gather.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts`
- `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts`
- `libs/backend/lane-routing/src/lib/route-candidate-source.port.ts`
- `libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.spec.ts`
- `libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts`
- `.ptah/specs/TASK_2026_2500_a379/implementation-report.md`

## Verification

Focused Jest runs used each project's jest.config.ts with `--runInBand --coverage=false --runTestsByPath`. All 181 tests in eight suites passed.

| Project | Suites | Passed |
| --- | --- | ---: |
| lane-routing | gather, phase-plan, recent-limit, route-choice, route-off-golden | 118 |
| vscode-lm-tools | route-namespace.builder | 35 |
| cli-agent-runtime | agent-spawn-environment.settings-routing | 14 |
| rpc-handlers | lane-model-listing.adapter | 14 |

- `tsc --noEmit --project` passed for tsconfig.lib.json and tsconfig.spec.json in each of the four projects, eight checks total.
- ESLint on all 12 changed TypeScript files exited 0 with two warnings. gather.ts exceeds max-lines (1009/700) and agent-spawn-environment.service.ts:566 has a preserve-caught-error warning. The @nx/enforce-module-boundaries rule skipped because no cached project graph was available.
- Jest emitted module-loading warnings. Verification covered focused tests and static checks only. Live host integration and workspace-wide checks were outside scope.

Cost, exploration, limit cache peeking and Ollama remain deferred. No shared library changes.
