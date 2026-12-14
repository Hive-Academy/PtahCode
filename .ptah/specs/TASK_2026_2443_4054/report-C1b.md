# C1b · TASK_2026_2443_4054 · #1732

Completed the shared Codex catalogue, role matrix and seed changes.

## Changed files

- `libs/shared/src/lib/providers/claude-connection-ids.ts` — Maps `codex-api` to the `openai-codex` model catalogue.
- `libs/shared/src/lib/providers/claude-connection-ids.spec.ts` — Checks both IDs against the seed provider type, shared catalogue, separate stored identities in both directions and independent quota ownership.
- `libs/shared/src/lib/providers/background-role-matrix.ts` — Replaces four deferred API placeholders with the same supported Codex cells, including evidence and disclosures.
- `libs/shared/src/lib/providers/background-role-matrix.spec.ts` — Checks policy equality and supported status in all four columns and includes the API connection in native coverage.
- `libs/shared/src/lib/types/session-runtime.types.ts` — Uses the existing `CodexConnectionId` union for `CodexProfileSeed.providerId`.

No migration, credential access, fallback or key fixtures were introduced. Backend authentication and launch behavior remain outside this batch.

## Focused checks

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts` — exit 0, 2/2 suites passed, 38/38 tests passed, 0 snapshots, 0.599 s. Node warned that it failed to load libs/shared/jest.config.ts as an ES module. Jest ran both requested paths.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0, no output.
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0, no output.
- `npx eslint libs/shared/src/lib/providers/claude-connection-ids.ts libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/providers/background-role-matrix.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/types/session-runtime.types.ts` — exit 0, no output.

## Coordinator

No open C1b issues. No changes to concurrent lanes.
