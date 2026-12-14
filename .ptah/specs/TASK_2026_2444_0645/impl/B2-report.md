# B2 implementation report

## Files changed

- `libs/backend/persistence-sqlite/src/lib/migrations/0095_provider_account_codex.ts` adds the three tables and the profile lookup index with static, idempotent DDL.
- `libs/backend/persistence-sqlite/src/lib/migrations/0095_provider_account_codex.spec.ts` verifies registration, the upgrade from 0094 on a fresh in-memory database, schema and index shape, Claude row preservation, and repeated execution.
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` registers version 95 after version 94.

## SQL schema

| Table | Columns |
| --- | --- |
| `provider_account_ambient_routes` | `route_fingerprint TEXT NOT NULL PRIMARY KEY`, `canonical_path TEXT NOT NULL`, `registered_provider TEXT NOT NULL`, `label TEXT NOT NULL`, `label_revision INTEGER NOT NULL DEFAULT 0 CHECK (label_revision >= 0)`, `updated_at INTEGER NOT NULL` |
| `provider_account_last_picks` | `workspace_root TEXT NOT NULL`, `provider TEXT NOT NULL`, `scope TEXT NOT NULL`, `account_ref TEXT`, `updated_at INTEGER NOT NULL`. Primary key is `(workspace_root, provider, scope)`. |
| `provider_account_codex_run_evidence` | `run_id TEXT NOT NULL PRIMARY KEY`, `canonical_path TEXT NOT NULL`, `route_fingerprint TEXT NOT NULL`, `provider TEXT NOT NULL`, `profile_id TEXT`, `credential_kind TEXT NOT NULL`, `identity_hash TEXT`, `credential_revision INTEGER NOT NULL CHECK (credential_revision >= 0)`, `label_at_start TEXT NOT NULL`. Index `idx_provider_account_codex_run_evidence_profile` covers `profile_id`. |

The two canonical paths retain home directory paths. Run evidence stores a credential revision snapshot and an optional identity digest. Session-store migration S0014 owns import key scope, and the R1-A coordination database owns live revisions, reservations, and leases.

## Verification

- Focused Jest run passed 48 tests across 2 suites, with 0 failures and 0 skips. This includes 4 new tests and the existing migration-runner suite that checks version order. Jest warned that `allowJs` is disabled for the existing `jest.setup-home.cjs` file.
- Both TypeScript checks passed with 0 errors, one for `tsconfig.lib.json` and one for `tsconfig.spec.json`.
- Scoped Ptah diagnostics reported 0 errors and 0 warnings.
- ESLint exited successfully on all 3 changed source files. It skipped `@nx/enforce-module-boundaries` because the cached project graph was unavailable.

## Decisions

- **Run evidence key.** Used `run_id TEXT NOT NULL PRIMARY KEY` as in 0058. The plan's `CodexRunEvidence` contract supplies `runId`, and R1-D describes one snapshot per run. A home-based or composite key would require extra lookup data.
- **Optional references.** Used nullable text for `account_ref`, `profile_id`, and `identity_hash`. R1-B permits clearing a pick and models the reference as either ambient or named. The admitted-route and evidence contracts explicitly allow null for profile ID and identity hash. Required text fields use `NOT NULL`.
- **Reference constraints.** Kept picks and run evidence independent of profile foreign keys. R1-B defines a choice that may represent ambient, and R1-D requires history to read from retained evidence after profile removal. Provider and credential-kind values follow the 0058 precedent of validation at the write boundary.
- **Counters and timestamps.** Used required integer timestamps, following 0058. The label revision defaults to zero for initial registration and supports compare-and-swap updates. Both revisions reject negative values, and the credential snapshot requires an explicit supplied value.

These schema choices can be changed in place before release. After release they would require a follow-up migration.

## Outstanding work

B2 implementation is complete. The module-boundary lint rule remains unverified because the project graph was unavailable.

The worktree also contained task-spec edits, architect handoff stubs, and concurrent `libs/shared` provider-account and RPC changes owned by other writers. B2 made no edits to them.
