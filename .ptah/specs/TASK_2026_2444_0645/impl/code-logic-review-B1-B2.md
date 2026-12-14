Verdict: REVISE
Review family: claude (implementer: codex)

Scope: B1 (shared contracts), B2 (migration 0095), coordinator exception E-2. Uncommitted
diff in the worktree `feat/codex-multi-account`. Whole files read for the changed contract
files, the 0095 migration and its spec, and the consumers of `PROVIDER_ACCOUNT_PROVIDERS` and
`PROVIDER_ACCOUNT_RESULT_CODES`.

## Defects

### 1. Blocking — an out-of-batch spec no longer compiles, so CI `test` for cli-agent-runtime fails

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts:906-915`
  declares `const binding: ProviderAccountBinding = { ..., provider: 'codex', ... }`.
- B1 removes `'codex'` from `PROVIDER_ACCOUNT_PROVIDERS`
  (`libs/shared/src/lib/types/provider-account.types.ts:12`).
- Evidence: `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`
  gives exactly one error:
  `codex-app-server-lane.adapter.spec.ts(908,5): error TS2322: Type '"codex"' is not assignable to type '"claude" | "openai-codex" | "codex-api"'.`
- Failure scenario: the project `typecheck` target checks only `tsconfig.lib.json`
  (`libs/backend/cli-agent-runtime/project.json:31-35`), so a local typecheck passes. But the
  jest config keeps ts-jest diagnostics on (`libs/backend/cli-agent-runtime/jest.config.ts:11`,
  only code 151002 ignored). The whole suite then fails with "Test suite failed to run". The
  shared change makes cli-agent-runtime affected, so PR CI `test` fails on the first push.
- E-2 covered three source copy maps and one rpc-handlers spec, but not this spec. The
  file is outside every batch write set.
- Proposed fix: a coordinator exception (E-3, same form as E-2) that changes line 908 to
  `provider: 'openai-codex'`. The fixture only feeds `options.accountBinding` through the
  Codex adapter, so the new id keeps the test intent. Record it in `decisions.md`. No other
  spec in the repository types an account provider as `'codex'` (grep of every spec that names
  a `ProviderAccount*` type or a `provider:*Account*` method, plus spec tsc runs for shared,
  auth-providers, rpc-handlers and frontend core).

### 2. Minor — no spec proves that `apiKey` on sign-in is refused today

- `libs/shared/src/lib/types/rpc/rpc-provider-accounts.types.ts:226` adds `apiKey?: string`.
  The header comment (`:12-14`) says handlers refuse it.
- The refusal exists by construction: `ProviderStartAccountSignInSchema` is `.strict()`
  (`libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts:100-102`), and
  `parse` throws `invalid params` without echoing values
  (`provider-account-rpc.handlers.ts:352-355`).
- Failure scenario: a later edit adds `apiKey` to that schema "to match the type" before
  API-1, and no test stops it. The only credential field on the wire then reaches handlers.
- Proposed fix (B6a, or now under E-2): a handler spec case that sends
  `provider:startAccountSignIn` with `apiKey` for `claude` and `openai-codex` and expects
  `invalid params`, no service call and no broadcast.

### 3. Minor — `ProviderAccountsSnapshotSchema` is looser than sibling wire schemas

- `libs/shared/src/lib/types/provider-account.schemas.ts:121`: `workspaceRoot: z.string()`
  accepts `''`. It also accepts an `ambient` summary for `provider: 'claude'`, where the plan
  defines no ambient summary.
- There is no runtime consumer yet (only the spec uses the schema), so nothing fails today.
- Proposed fix: `z.string().min(1)`, and either refuse `ambient` unless the provider is a
  Codex id (`superRefine`) or record that a Claude ambient summary is allowed.

## Answers

### 1. Does B1 match the contract? Do runtime consumers change behavior?

B1 matches the "Contracts" block (plan lines 830-861) exactly:
- Tuple order `['claude', 'openai-codex', 'codex-api']` (A-15). `CodexAccountProvider` is an
  `Extract`. `CodexCredentialKind` is `'chatgpt' | 'apiKey'`.
- The 5 codes are appended at the end of `PROVIDER_ACCOUNT_RESULT_CODES` in plan order
  (`provider-account.types.ts:60-64`).
- `ProviderAmbientAccountSummary` has all fields readonly. `kind` is nullable, not optional.
- `ProviderAccountsSnapshot.ambient` is optional. `ProviderAccountPreview`,
  `ProviderRenameAmbientAccountParams`/`Result` and `ProviderReleaseCodexHomeHoldParams` (with
  `confirm: true`) match. `apiKey?` and `authUrl?` are declared. No new RPC method is registered,
  as the B1 row expects.

Runtime consumers:
- Renderer `libs/frontend/core/src/lib/services/provider-accounts-state.service.ts:173` now
  makes three slots. `:428` (`resetForWorkspace`) refreshes only slots with `opened === true`
  (`:438`). `open` sets that flag (`:220-223`). Every `open` caller passes `'claude'`
  (`claude-lane-account-cell.component.ts:215`, `providers-settings.component.ts:1214`,
  `main-agent-reassign-popover.component.ts:416`, `session-list-row.component.ts:431`,
  `agent-monitor.store.ts:930`). So the renderer sends no RPC for `openai-codex` or
  `codex-api`. There is no `wrong-provider` banner and no failed refresh. **No regression in
  the Electron renderer.**
- `:785` (`isSnapshot`) now accepts a pushed snapshot for a Codex id. The backend pushes only
  for `SERVED_PROVIDER = 'claude'` (`provider-account-rpc.handlers.ts:175,363-578`), so nothing
  changes.
- `provider-account-rpc.schema.ts:28` now accepts the Codex ids. The handler then refuses them
  with `wrong-provider`, which the updated spec cases prove. The old literal `'codex'` now gets
  `invalid params` instead of `wrong-provider`. No production caller sends it.
- `lane-resume-gate.ts:197`, `agent-rpc.handlers.ts:273`,
  `chat-slash-command-router.service.ts:93` and `provider-account-rpc.handlers.ts:840` only
  look up codes. The new codes have no producer yet, so the output is unchanged.
- Stored bindings: `classifyProviderAccountBinding` now fails a stored `'codex'` binding where
  it parsed before. Both callers already refuse every non-Claude binding
  (`lane-resume-gate.ts:211-218,236-240`), so the outcome (`null` sentinel or `invalid-bound`)
  is the same.

### 2. Is `ProviderAccountsSnapshotSchema` correct and strict? Is the import safe?

- Every object level is `.strict()`: the root, `selections`, each scope entry and the
  ambient summary. Scope keys are bound to literals. The selection revision is the union of
  the `-1` sentinel and a non-negative safe integer. That matches `ProviderAccountScopeSelection`
  and `PROVIDER_ACCOUNT_ABSENT_SELECTION_REVISION = -1` (`rpc-provider-accounts.types.ts:62,101-105`).
  Accounts reuse the strict `ProviderAccountSummarySchema`. The spec refuses an extra
  `directory` field. Gaps are in defect 3.
- Circular import: there is no hazard. `rpc-provider-accounts.types.ts` has only `import type`
  statements (`:28-37`), which are erased at compile time, and it never imports the schemas
  module. The value import in `provider-account.schemas.ts:34` is a one-way edge to a module
  whose only runtime export is a constant.

### 3. Is 0095 additive, idempotent and static? Do the columns match R1-B and R1-D?

- Additive (P-3): the SQL holds only `CREATE TABLE IF NOT EXISTS` (3) and
  `CREATE INDEX IF NOT EXISTS` (1). It has no `UPDATE`, `DELETE`, `ALTER`, `INSERT` or `DROP`.
  It is a plain string with no interpolation. The spec proves that Claude rows are unchanged,
  that a second runner pass skips version 95, and that a raw replay of the SQL changes neither
  `schema_version` nor `total_changes()`.
- Columns: `provider_account_ambient_routes` matches R1-B (`route_fingerprint` PK,
  `canonical_path`, `registered_provider TEXT NOT NULL`, `label`, `label_revision`,
  `updated_at`). `provider_account_last_picks` matches R1-B, including the composite PK.
  `provider_account_codex_run_evidence` matches R1-D, with the `profile_id` index. Registration
  is version 95, right after 0094 (`migrations/index.ts:611-615`).
- Constraints: enum columns have no `CHECK`, as in 0058 (write-boundary validation, header
  comment). `profile_id` (ambient = NULL) and `account_ref` (cleared on removal) are nullable,
  which fits R1-B and the removal rule. `identity_hash` is nullable, which fits
  `CodexRunEvidence.identityHash: string | null`. No later batch needs a constraint that is
  missing. Residual note for B3a/B4: `canonical_path` in the ambient table is not unique, so a
  replaced ambient directory makes a second row with the same path. R1-B allows this (keyed by
  fingerprint), but readers must select by fingerprint, not by path.

### 4. Is the P-4 claim true?

Yes. Every provider write in `provider-account.store.ts` binds the literal `'claude'`:
run bindings `:221-223`, profiles `:343-345`, selections `:409-410`, leases `:459-462`,
operations `:484-487` and `:535-538`. `provider-account.service.ts:302-303` also binds
`'claude'`. Session links (`:254-255`) bind `input.provider` only after it equals the stored
binding provider (`:240-242`), which is always `'claude'`. The only other SQL writer is
migration `0060` (`UPDATE` of lease epoch and state, no provider column). Settings bindings come
from the store (`'claude'`). So no stored account row can carry `'codex'`.

### 5. Are the E-2 copy strings safe?

Yes. The 15 new strings (`claude-account-command.ts:31-35`, `claude-sdk-lane-runner.ts:899-908`,
`provider-account-rpc.handlers.ts:191-195`) are fixed text. They contain no path, email, token
or variable. The maps stay exhaustive `Record`s with unchanged lookup. The lane-runner entries
keep the `Claude account refused (<code>): ...` form. The Codex-only codes cannot occur on the
Claude path today, so the visible behavior is unchanged. E-2 missed one ripple (defect 1).

## Decisions

- Severity of defect 1: Blocking, not Serious. Options: Serious (local typecheck passes) or
  Blocking. Evidence: ts-jest diagnostics are on, so PR CI `test` fails, and CLAUDE.md requires
  green CI before review. Reversible: yes.

## What I ran

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  for the 3 shared specs: 3 suites, 89 tests passed.
- `npx jest ... libs/backend/persistence-sqlite/jest.config.ts ... 0095_provider_account_codex.spec.ts`:
  4 passed.
- `npx jest ... libs/backend/rpc-handlers/jest.config.ts ... provider-account-rpc.handlers.spec.ts`:
  87 passed.
- `npx tsc --noEmit --project <p>/tsconfig.lib.json` for shared, persistence-sqlite,
  auth-providers, cli-agent-runtime, rpc-handlers and frontend/core: 0 errors.
- `npx tsc --noEmit --project <p>/tsconfig.spec.json`: shared, auth-providers and rpc-handlers
  0 errors. cli-agent-runtime 1 error (defect 1). frontend/core 117 errors, none in
  provider-account files. They are in unrelated specs (`electron-layout`, `auth-state`,
  `codex-readiness`, ...) and in other shared files, so I take them as present before this
  change. I did not prove that against `main`.
- `npx eslint` on the 13 changed source and spec files: 0 errors, 2 warnings, both on lines
  E-2 did not touch (`claude-sdk-lane-runner.ts` `max-lines`, non-null assertion at `:1471`).
- I did not run the failing adapter spec itself. The brief limits jest runs to the listed
  specs, and the tsc result plus the ts-jest diagnostics setting are enough evidence.
- Not checked: whether `origin/main` has meanwhile registered another migration version 95.
