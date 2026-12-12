# B1 shared helpers

Implemented distinct API-key and CLI connection IDs, catalogue and quota mapping, and symmetric reconciliation for persisted identities. Legacy auth spellings remain readable in the background matrix. Session runtime comparison, pricing, usage aliases and stored data are unchanged.

Both constants live in the dependency-free helper module to avoid a registry → CLI entry → registry cycle. The registry re-exports ANTHROPIC_DIRECT_PROVIDER_ID. The existing root wildcard export of the providers barrel exposes the new helpers.

## Files changed

- libs/shared/src/lib/providers/index.ts
- libs/shared/src/lib/providers/provider-registry.ts
- libs/shared/src/lib/providers/provider-session-registry.spec.ts
- libs/shared/src/lib/providers/claude-connection-ids.ts
- libs/shared/src/lib/providers/claude-connection-ids.spec.ts
- libs/shared/src/lib/providers/background-role-matrix.ts
- libs/shared/src/lib/providers/background-admission.ts
- libs/shared/src/lib/providers/cli-setup-catalog.ts
- libs/shared/src/lib/providers/entries/claude-cli-provider-entry.ts
- libs/shared/src/lib/types/ai-provider.types.ts

## Focused checks

- Jest passed 6 suites, 67 tests, 0 failures. Covered claude-connection-ids, provider-session-registry, background-role-matrix, anthropic-api-lane-entry, background-admission and cli-setup-catalog. Node emitted an ES module warning loading the Jest config. See .ptah/tmp/B1-jest.log.
- TypeScript shared tsconfig.lib.json passed 1 project, 0 errors. See .ptah/tmp/B1-lib.log (empty on success).
- ESLint passed on 10 files, 0 errors. The Nx module-boundary rule skipped all 10 files because no cached project graph was available. See .ptah/tmp/B1-eslint.log.

## Open issues

No known functional issues. The direct command allowlist only named tsconfig.lib.json, so the additional standalone tsconfig.spec.json check in the brief was omitted. No matching TypeScript helper skill was listed.

## Needs from others

No code changes required for B1. Coordinator verification should cover spec type checking and Nx module boundaries.
