# C5d · TASK_2026_2443_4054 · GitHub #1732

## Outcome

Codex API sessions select only known codex-api entries. The normalized home’s display owner takes priority over a matching legacy spend address. Both matches return the display key. A conflicting native ledger link leaves the session unresolved. API resolution never calls the ChatGPT owner resolver. An openai-codex snapshot carrying API spend cannot stand in for either connection. Discovery retains both entries and their availability status. Refresh clears stale session links when the matching entry disappears.

The shared analytics map groups raw codex-api with openai-codex and Codex rollout replay. No credential routing, ledger migration or collector changed.

## Changed files

- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
- `libs/shared/src/lib/providers/usage-attribution.ts`
- `libs/shared/src/lib/providers/usage-attribution.spec.ts`
- `.ptah/specs/TASK_2026_2443_4054/report-C5d.md`

## Focused checks

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — exit 0, 1 suite, 42/42 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/usage-attribution.spec.ts` — exit 0, 1 suite, 11/11 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/shared/src/lib/providers/usage-attribution.ts libs/shared/src/lib/providers/usage-attribution.spec.ts` — exit 0, 0 errors and 0 warnings.

Both Jest runs emitted Node’s ES module loading warning for jest.config.ts. Supplemental ptah_get_diagnostics exceeded its 1024 MB limit and left all four files unchecked. The four direct tsc checks above completed successfully.

## Coordinator handoff

No blocker or out-of-scope edit required. G7e covers canonical Codex checkpoints against raw codex replay in both orders with revision updates. SessionStatsRepository uses canonicalUsageProviderId and the SQL reader derives alias groups from USAGE_PROVIDER_ALIASES. Both shared paths now have raw codex-api assertions. No separate SQLite alias or additional dedup test appears necessary for this change. The repository spec does not directly exercise a raw codex-api checkpoint. SQLite, live accounts and Electron were outside these focused checks. No CLI skill required by the brief.
