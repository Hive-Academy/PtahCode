# B3a implementation report

## Files changed

- `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts` scopes named profiles, label checks, selections, and last picks by provider. It adds ambient route persistence and clears references to a removed profile in the tombstone transaction.
- `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts` applies migration 0095 and covers provider isolation, ambient registration and rename, last-pick cleanup, and the P-4 legacy row guard. Existing Claude test cases and SDK-session link fixtures were preserved.
- `libs/backend/auth-providers/src/lib/accounts/usage-profile-roots.adapter.ts` and its spec explicitly request Claude profiles for both usage projections.

## Store API

`ProviderAccountProvider` is the type of each named-account `provider` parameter. For the signatures marked optional, omitting the parameter selects Claude.

```ts
list(provider?: ProviderAccountProvider): readonly StoredProviderAccount[];
add(profileId: string, label: string, directory: string): StoredProviderAccount;
add(provider: ProviderAccountProvider, profileId: string, label: string, directory: string): StoredProviderAccount;
get(profileId: string, provider?: ProviderAccountProvider): StoredProviderAccount;
find(profileId: string, provider?: ProviderAccountProvider): StoredProviderAccount | undefined;
identityRef(profileId: string, provider?: ProviderAccountProvider): string | null;
rename(profileId: string, expectedRevision: number, label: string, provider?: ProviderAccountProvider): StoredProviderAccount;
remove(profileId: string, expectedRevision: number, provider?: ProviderAccountProvider): void;
selection(workspaceRoot: string, scope: ProviderAccountScope): StoredAccountSelection;
selection(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): StoredAccountSelection;
select(workspaceRoot: string, scope: ProviderAccountScope, profileId: string | null,
  expectedRevision: number, expectedProfileRevision?: number, provider?: ProviderAccountProvider): StoredAccountSelection;

getAmbientRoute(routeFingerprint: string): StoredProviderAmbientRoute | undefined;
createAmbientRoute(routeFingerprint: string, canonicalPath: string,
  registeredProvider: CodexAccountProvider): StoredProviderAmbientRoute;
updateAmbientRegisteredProvider(routeFingerprint: string,
  registeredProvider: CodexAccountProvider): StoredProviderAmbientRoute;
renameAmbientRoute(routeFingerprint: string, expectedLabelRevision: number, label: string): StoredProviderAmbientRoute;
getLastPick(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): string | null;
setLastPick(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope, accountRef: string | null): void;
```

`createAmbientRoute` returns the existing row on repeat. The caller supplies the provider confirmed by a successful `account/read`. `updateAmbientRegisteredProvider` requires an existing fingerprint and preserves the label revision. Rename reports `stale-revision` when no row matches the fingerprint and expected revision, and `conflict` for an invalid label. Last picks accept a live profile ID of the given provider, the literal `ambient`, or `null`. Reads return `null` when no pick exists.

## Verification

- Jest passed 108 tests across 2 suites, with 0 failures. Node emitted a Jest TypeScript configuration loader warning and Jest completed.
- `ptah_get_diagnostics` returned 0 errors and 0 warnings for the four changed source and spec files.
- `tsc --noEmit` passed for both `tsconfig.lib.json` and `tsconfig.spec.json` with 0 errors.
- ESLint exited successfully for all four files with 0 errors and 1 warning. The store has 744 counted lines against the 700-line `max-lines` threshold at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:849`.
- No standalone `provider-account.service.spec.ts` exists in this worktree. The passing store suite exercises the real Claude service for add, selection, set default, rename, removal, and request replay.

## Decisions

- Preserved the three-argument `add` and two-argument `selection` as Claude overloads. The explicit overloads match the plan, and the optional provider on other existing methods preserves the service call sites. B3b can adopt explicit providers one call at a time.
- Applied normalized label uniqueness to live named accounts of each provider. Claude continues to reserve its fixed ambient label. Codex ambient labels live on their fingerprint records and use their own revisions. Kept the existing global physical route uniqueness because migration 0058 enforces it.
- Used a scoped delete for last picks and a scoped revision bump for selections in the same transaction as removal. Validating a named pick in its write transaction prevents a concurrent removal from leaving a remembered tombstone.
- Applied P-3 and P-4 directly. Migration 0095 adds tables, and the store filters profiles by the exact provider. The test reads the raw `codex` row back after migration and confirms its contents are intact.

## Remaining work

- The out-of-set fixture at `libs/backend/auth-providers/src/lib/accounts/provider-account-actions.service.spec.ts:25` must include migration 0095 before the removal exercised at line 900. The store requires the last-picks table for removal. This fixture was outside the write set and its suite was outside the permitted test set.
- Later batches wire successful `account/read` and the remember-pick RPC. B3b owns Codex home directory creation with mode 0700. The store still uses the existing directory helper.


## Fix round 1

- D1. Named add and rename compare normalized labels against ambient routes registered to the same provider at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:401`. Ambient rename checks live named labels under its current registration in the same transaction as the revision check and write at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:509`. Both use the duplicate-label conflict summary. Tests at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:123` and `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:140` are “refuses named Codex labels that match an ambient label of the same provider” and “refuses an ambient rename that matches a live named label of its registered provider”. The first test also confirms that a registration update records the change even when it creates a label collision.
- D2. The three-argument add rejects provider literals before creating a directory at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:348`. Test “refuses a provider literal as the profile ID in the three-argument add” at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:153`.
- D3. Ambient creation uses the existing named-route collision check inside its transaction at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:480`. The shared query at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:375` checks canonical path and fingerprint across live and tombstoned profiles. Test “refuses to create an ambient route that shares a path or fingerprint with a named profile” at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:162`.
- D4. The accepted limitation remains. An ambient last pick is UI state and is accepted before its provider registration is confirmed.
- D5. Extended “preserves Claude reads and leaves a raw legacy codex profile untouched across migration 0095” at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:240`. The test now checks the default Claude lookup and the Codex API list, adds an OpenAI Codex profile with the legacy row’s label, and removes the Claude profile before comparing the raw legacy row with its original contents.

- Jest passed 178 tests across 3 suites with 0 failures, including the Claude actions service with the coordinator’s E-4 fixture update. Node emitted the Jest configuration loader warning and Jest completed.
- The spec TypeScript check passed with 0 errors. Scoped Ptah diagnostics returned 0 errors and 0 warnings.
- ESLint exited successfully with 0 errors and 1 `max-lines` warning at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:833`. The store has 768 counted lines against the 700-line threshold.

