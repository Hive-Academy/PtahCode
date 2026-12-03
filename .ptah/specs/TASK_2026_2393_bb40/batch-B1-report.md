# Batch B1 report

The MCP intent store accepts v2 files and rejects v1 files with `read-failed`. Install-scope discovery records skills.sh roots and existing MCP ledger items still contribute to the migration notice.

## Changed files

- `libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts` — Accepts only the v2 schema. Writes the required empty compatibility key. Membership checks use active records.
- `libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts` — Covers read and write rejection of v1, byte preservation, discarded compatibility data, and v2 without the compatibility key.
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.ts` — Removes MCP intent discovery and its dependency from the retirement step. Preserves the ledger schema and notice mapping.
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.spec.ts` — Exercises skills.sh discovery with a v1 file present, keeps reconciliation failure and retry coverage, and uses a skills.sh row for the retired-only notice.
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.fixtures.spec.ts` — Uses reconcile rows for retry and deduplication coverage and a completed skills.sh ledger for the retired-only notice.
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-notice-rpc.handlers.spec.ts` — Checks that a completed ledger with an MCP item loads in place and contributes to notice counts.
- `libs/shared/src/lib/types/harness-sync.types.ts` — Removes the unused MCP ID helper and retains the `mcp:` ID type.
- `libs/shared/src/lib/types/origin-sidecar.types.spec.ts` — Drops the assertion for the deleted helper.

### Repository search and comment corrections

- `libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts` described three constructor overrides. The comment now describes defaulted parameters without an override count.
- `libs/backend/harness-sync/src/lib/targets/retirement-proof.ts` described retired MCP servers and an MCP facet planner as users of the proof. The comment now names the skills.sh copies and the two targets that use the proof.
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts` described every harness-config key without an intent as user-authored. The comment now describes removal behavior based on whether an active intent exists.
- The migration service comment implying MCP-only discovery now describes the registry condition in terms of the ledger's skills.sh entries.
- `ptah_grep` found zero relevant matches in `apps/` and a focused `rg` fallback confirmed those zero hits. The remaining resolver spec asserts that retired MCP keys are absent, and the retired Ptah slot sweep concerns harness config files. Both claims remain accurate.

`libs/backend/harness-sync/src/index.ts` required no edit because it exports none of the removed names. The three files listed as comment corrections are the only source changes outside the primary write set.

## Decisions

- Kept the compatibility key at serialization only. An explicit read schema field would retain compatibility data in the parsed model. The v2 Zod object drops the unknown key, and the plan requires the serialized key for Electron 2.0.0. This implementation choice is reversible.
- Kept reconcile-row accounting on its existing contract. Changing it to filter row kinds would expand the migration change beyond intent-file discovery. The production resolver supplies no retired MCP keys, and existing ledger entries remain readable. This implementation choice is reversible.
- Reused persisted skills.sh notice fixtures and existing reconcile rows for tests that needed an example retirement. Keeping the removed intent-store double would couple those tests to discovery. This test design choice is reversible.

## Verification

Focused checks run sequentially under `node scripts/verify.mjs --exec --task batch-B1` with an isolated temporary home. The selected config files were confirmed with `ptah_inspect`.

- Passed — 2 suites, 100 tests — `npx jest --config libs/backend/harness-sync/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts libs/backend/harness-sync/src/lib/sources/plugin-config-source-resolver.spec.ts`
- Passed on rerun — 3 suites, 56 tests — `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.spec.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.fixtures.spec.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-notice-rpc.handlers.spec.ts`
- Passed — 1 suite, 11 tests — `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/origin-sidecar.types.spec.ts`
- Passed — 1 suite, 90 tests — `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.spec.ts`
- Passed — `npx tsc --noEmit --project libs/backend/harness-sync/tsconfig.lib.json`
- Passed — `npx tsc --noEmit --project libs/backend/harness-sync/tsconfig.spec.json`
- Passed — `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
- Passed — `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json`
- Passed — `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
- Passed — `npx tsc --noEmit --project libs/shared/tsconfig.spec.json`
- Exit 0 — no errors — `npx eslint libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.spec.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.fixtures.spec.ts libs/backend/rpc-handlers/src/lib/install-scope/install-scope-notice-rpc.handlers.spec.ts libs/shared/src/lib/types/harness-sync.types.ts libs/shared/src/lib/types/origin-sidecar.types.spec.ts libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts libs/backend/harness-sync/src/lib/targets/retirement-proof.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts`

`ptah_get_diagnostics` was called on all 11 changed TypeScript files and returned unavailable after 45 seconds. All six focused compiler runs passed.

The initial RPC Jest run stopped on TS2552 in the service spec because the notice test could not see the nested ledger fixture helper. I moved the helper to file scope before the RPC spec typecheck and the Jest rerun.

Direct ESLint reported the migration service's existing `max-lines` warning. Its Nx module-boundary rule skipped because no cached project graph was available. Jest emitted Node warnings about loading several TypeScript config files as ES modules and still ran the selected suites.

## Unfinished work

All requested focused checks completed. Broader orchestrator verification and Electron smoke testing are outside the lane scope.
