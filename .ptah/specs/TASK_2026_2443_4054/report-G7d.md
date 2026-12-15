# G7d report for TASK_2026_2443_4054 (#1732)

## Changes

- `libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts` retains the serialized owner/run/event upsert and skips persistence of duplicate and older revisions. Explicit sign-in routes cannot debit spend even with a conflicting API flag. Invalid events reject with a fixed error.
- `libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts` covers concurrent writes, restart, replay, changed owners, both API routes, both sign-in routes and malformed sentinel input.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` checks native session IDs, connection and owner. Gemini requires the session ledger’s exact credential owner. Antigravity requires a CLI store. Codex checks the normalized home owner and distinguishes API spend from ChatGPT. Scoped refresh uses requested session links and explicit owner keys to disambiguate owners of the same provider. Other listed plans remain available through ordinary reads.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` covers key replacement, absent links, same-home Codex billing modes, mismatched sessions, API lookup isolation and targeted refresh.

## Focused checks

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — exit 0 (1 suite, 40/40 tests passed)
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0 (no diagnostics)
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0 (no diagnostics)
- `npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts` — exit 0 (1 suite, 39/39 tests passed)
- `npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json` — exit 0 (no diagnostics)
- `npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.spec.json` — exit 0 (no diagnostics)
- `npx eslint libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — exit 0 (no diagnostics)

Both Jest invocations emitted the Node ES module loading warning for their TypeScript config and completed successfully. The initial vscode-core Jest run stopped at TS7030 before tests ran. I made queue callbacks return an explicit write decision on every path and reran successfully. No commits, pushes, Nx, or verification wrappers. No skills required by the brief.

## Open integration items

- D-34 requires a launch-bound owner. SessionRuntimeIdentity has no Gemini credential owner field. The snapshot leaves a Gemini session unresolved without a matching PlanLimitLedgerService.sessionOwners() link and discovered credential entry. The coordinator was notified to verify registration and G7c spend-only discovery. I did not infer an owner from the saved key or an unpaired list of requested keys.
- Codex API needs a known entry with the exact home key. The snapshot accepts an explicit codex-api owner or the existing openai-codex home owner with apiKeyUsage. Producers must retain the actual connection ID on spend contributions. A sign-in ID with API billing is ignored under D-12.
- Only the assigned backend units were exercised. End-to-end launch attribution and discovery across the other batches remain unverified.
