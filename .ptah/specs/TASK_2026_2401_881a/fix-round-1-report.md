# TASK_2026_2401_881a fix round 1

## Files and behavior

- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts` shares the live-overlap predicate between replay writes and analytics reads. Workspace, repository, and session-range aggregates exclude stored billable replay rows when canonical provider, ownership, and coverage match billable live usage with tokens. Stored rows and billable flags are untouched. Top sessions include sentinel usage in totals but exclude it from model ranking. A sentinel-only session stays in the list with `unknown` model and provider.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` covers already-billable Claude/Anthropic and Codex/OpenAI Codex pairs inserted directly, workspace and repository totals, top sessions and message counts, replay outside the live coverage, and both sentinel ids.
- `libs/backend/usage-analytics/src/lib/repository-usage.spec.ts` brings the repository-usage test fixture up to date with the turn columns used by the shared predicate.
- `libs/shared/src/lib/utils/pricing.utils.ts` retains the base id after parenthetical effort stripping and emits generation-first ids for legacy Claude display names. Modern Claude names stay family-first. The change adds no rates.
- `libs/shared/src/lib/utils/pricing.utils.spec.ts` covers legacy and modern Claude display spelling, a Claude base rate with parenthetical effort, and a prefixed Kimi catalog rate with parenthetical effort.
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts` uses the existing reached-count rule for the near-limit badge by excluding last-known cards.
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts` verifies the rendered header counts one current near-limit owner and that the last-known card still displays its saved reading. The existing panel header and card served as the design reference. Verification used Angular TestBed DOM because this round disallowed serving the app.

## Verification

Commands ran sequentially. The final run results are below.

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` — 1 suite passed, 0 failed. 60 tests passed, 0 failed.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/pricing.utils.spec.ts` — 1 suite passed, 0 failed. 189 tests passed, 0 failed.
- `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts` — 1 suite passed, 0 failed. 10 tests passed, 0 failed.
- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` — 2 suites passed, 0 failed. 31 tests passed, 0 failed.
- `npx eslint libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/shared/src/lib/utils/pricing.utils.ts libs/shared/src/lib/utils/pricing.utils.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts` — Exit 0 across 7 files. 0 errors, 1 max-lines warning. The module-boundary rule skipped because the project graph cache was unavailable.

The initial repository and shared commands passed with 60 and 189 tests respectively. The initial dashboard command had 9 passes and 1 failure from the capitalization of the expected status text. The assertion was corrected and the rerun passed. The initial command `npx eslint libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/shared/src/lib/utils/pricing.utils.ts libs/shared/src/lib/utils/pricing.utils.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts` exited 0 across 6 files with 0 errors and 1 max-lines warning. The module-boundary rule skipped because the project graph cache was unavailable. The final ESLint command includes the repository-usage fixture as well.

Final Jest total was 5 suites and 290 tests passed, with zero failures. A separate TypeScript check and a browser screenshot were outside the verification performed.
