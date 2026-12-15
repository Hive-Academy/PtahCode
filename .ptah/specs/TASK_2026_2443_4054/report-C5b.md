# C5b · TASK_2026_2443_4054 · GitHub #1732

## Resolver contract for C5c and C5d

- `ownerForCodexApiHome(home?: string): QuotaOwnerRef` returns the display owner with key `unknownOwnerKey('codex-api', ownerHome)`.
- `codexApiSpendOwnerKey(home?: string): string` returns exactly `unknownOwnerKey('openai-codex', ownerHome)`. Use this address for both reads and writes, including confirmed external accounts and replacement keys.

Both are synchronous. Neither probes the account, reads an API key or consults cached ChatGPT identity. The shared home derivation preserves the existing default-home aliases and explicit home material. The behavior of `ownerForCodexHome` is unchanged. No ledger migration or duplicate writes.

## Changes

- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.spec.ts`
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`

Codex owner resolution separates API snapshots from ChatGPT accounts and key fingerprints. Both Codex auth change events invalidate usage. The legacy App Server reader clears account state on non-ChatGPT reads. Plan snapshots reject API and unresolved Codex owners before cache lookup or reader dispatch. Tests cover home isolation, aliases, cached identity, replacement keys, sentinel exclusion, auth changes and absence of quota requests. C2a already checks ChatGPT before includeQuota in codex-account-probe.ts, so that file needed no edit.

## Focused checks

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` passed, 3 suites, 232 passed, 2 Windows-only skipped, 0 failed.
- `npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts` passed, 1 suite, 29 passed, 0 failed.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json` exited 0 with no diagnostics.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` exited 0 with no diagnostics.
- `npx eslint libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` exited 0, 0 errors, 3 warnings. Unused catch bindings in codex-account-usage.service.ts line 394 and plan-usage.service.ts line 360, plus max-lines in codex-account-usage.service.ts (707 against 700).
- Ptah TypeScript diagnostics on the five changed files reported 0 errors. Both Jest commands emitted the Node ES module loading warning for jest.config.ts and completed.

## Coordinator notes

The known pre-existing NO_PROXY ordering failure on main, “keeps the lower-case proxy spelling a POSIX shell uses”, did not reproduce here. Proxy behavior and that test were untouched. No open C5b decision. The downstream spend and discovery call sites belong to C5c and C5d. No CLI skill required by the brief.
