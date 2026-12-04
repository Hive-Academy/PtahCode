# Implementation plan — remove v1 MCP intent support

This plan replaces the earlier Restore plan. The user cancelled Restore at the plan gate
(2026-12-03) and approved the removal; see `parity-inventory.md` and `decisions.md`.
The earlier review (`implementation-plan-review.md`) applies to the cancelled plan only.

## Behaviour after the change

1. `McpIntentStore` accepts only `version: 2`. A v1 file is an unknown version: every read and
   write throws `McpIntentPersistError('read-failed')` and the file stays untouched. No code
   detects or converts v1.
2. No retired list exists: no `retired` in the in-memory shape, no `listRetired`, no
   `RetiredMcpIntent`; `has()` answers from active records only.
3. Compatibility: release `electron-v2.0.0` requires a `retired` object in a v2 file and shares
   `~/.ptah` with newer builds. Every write therefore still emits `"retired": {}`. On read the key
   is optional and its content is ignored (so it is empty after the next write). Name it in one
   comment as a compatibility key.
4. The install-scope migration no longer reads the intent store and creates no MCP ledger items.
   The ledger schema keeps `kind: 'mcp'` so existing ledgers load, and the notice mapping stays.
5. `mcpRetiredItemId` is removed. The `HarnessRetiredItemId` type keeps the `mcp:` form.

## Batch B1 (one lane)

Write set:
- `libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts` and `.spec.ts`
- `libs/backend/harness-sync/src/index.ts` (only if it exports a removed name)
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.ts`,
  `.service.spec.ts`, `.fixtures.spec.ts`
- `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-notice-rpc.handlers.spec.ts`
- `libs/shared/src/lib/types/harness-sync.types.ts`, `origin-sidecar.types.spec.ts`

Details:
- Store: remove `McpIntentEntryV1Schema`, `McpIntentFileV1Schema`, the discriminated union,
  `McpRetiredServerSchema`, `retireV1`, the retired fields of the in-memory type, `RetiredMcpIntent`,
  `listRetired`, the `retired` half of `has`. Rewrite the file header: remove "v1 retirement" and
  fix every sentence that mentions retired or v1 (also the `record()` and `has()` comments).
  Keep the v2 legacy top-level `config` fallback (`normalizeV2`).
- Store specs: replace the "v1 retirement" block with: a v1 file throws on `listFor` and on
  `record`, and its bytes stay unchanged; a v2 file with a non-empty `retired` object reads, serves
  only `servers`, and is written back with `retired: {}`; a v2 file without `retired` reads.
- Migration service: remove `InstallScopeRetiredMcpSource`, the `mcpIntents` field and last
  constructor parameter, `createMcpIntentSource`, the MCP loop in `retire`, the unused imports, and
  update the header and comments that mention v1 MCP servers. `register-shared-rpc-handlers.ts`
  passes four arguments only, so it needs no change (update its comment only if it names a count
  of overrides).
- Migration specs: delete tests that exist only for MCP discovery (for example the `listRetired`
  failure test). Where a test used a retired MCP item only as an example item, keep the behaviour
  covered with a skills.sh item or with reconcile rows. Add or keep one test: an existing ledger
  with a `kind: 'mcp'` item loads (it is not set aside) and its counts show in the notice.

## Verification

- Lane: focused `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`.
- Orchestrator: `npm run verify -- --related -p harness-sync,rpc-handlers,shared` and
  `npm run verify -- -t lint,typecheck -p harness-sync,rpc-handlers,shared`.
- No renderer or template change, so no template check. Electron check: dev app with an isolated
  HOME; the Marketplace Installed tab loads with a v2 fixture. No visual change is expected.
