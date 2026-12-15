# B3b implementation report

## Files changed

- `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts` adds provider-scoped named account management, Codex home allocation, ambient registration and rename, and last-pick visibility checks. Claude uses the existing `<dirname(dbPath)>/provider-accounts/claude/<profileId>` layout. Owned parents and new leaves use mode 0700 on POSIX.
- `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:363` applies E-5. A Codex add checks the new route's canonical path and fingerprint against registered ambient routes inside the insert transaction. The existing helper cleans up the new empty leaf on refusal. The store API is unchanged.
- `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts` adds one E-5 regression case for a duplicate ambient path, conflict summary, leaf cleanup, and absence of a profile row.
- `libs/backend/auth-providers/src/lib/accounts/provider-account.service.spec.ts` exercises the service using real temporary SQLite databases with migrations 58–62 and 95. It covers the Claude path, Codex directory modes, protected parents, replay, alias refusal, no leaf adoption, provider isolation, label validation, default and last-pick writes, last-pick visibility, and ambient registration, CAS rename, and removal refusal.

## Service API

```ts
add(label: string, requestId?: string): ProviderAccountSummary;
addCodexAccount(provider: CodexAccountProvider, label: string, requestId?: string): ProviderAccountSummary;
list(provider?: ProviderAccountProvider): readonly ProviderAccountSummary[];
rename(profileId: string, expectedRevision: number, label: string): ProviderAccountSummary;
rename(provider: ProviderAccountProvider, profileId: string, expectedRevision: number, label: string): ProviderAccountSummary;
remove(profileId: string, expectedRevision: number): void;
remove(provider: ProviderAccountProvider, profileId: string, expectedRevision: number): void;
selection(ws: string, scope: ProviderAccountScope): StoredAccountSelection;
selection(ws: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): StoredAccountSelection;
select(ws: string, scope: ProviderAccountScope, profileId: string | null,
  expectedRevision: number, expectedProfileRevision?: number): StoredAccountSelection;
select(ws: string, provider: ProviderAccountProvider, scope: ProviderAccountScope, profileId: string | null,
  expectedRevision: number, expectedProfileRevision?: number): StoredAccountSelection;
setDefault(ws: string, profileId: string | null, expected: DefaultRevisions,
  expectedProfileRevision?: number): DefaultSelections;
setDefault(ws: string, provider: ProviderAccountProvider, profileId: string | null, expected: DefaultRevisions,
  expectedProfileRevision?: number): DefaultSelections;
rememberPick(ws: string, provider: ProviderAccountProvider, scope: ProviderAccountScope, accountRef: string | null): void;
readLastPick(ws: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): string | null;
registerAmbient(fingerprint: string, canonicalPath: string, provider: CodexAccountProvider): StoredProviderAmbientRoute;
renameAmbient(fingerprint: string, expectedLabelRevision: number, label: string): StoredProviderAmbientRoute;
```

`DefaultRevisions` and `DefaultSelections` are readonly records keyed by account scope. `rememberPick` accepts a named profile ID, the literal `ambient`, or `null`.

## Verification

- Focused Jest passed all 3 suites and 194 tests, with 0 failures. Node emitted the Jest TypeScript config loader warning.
- TypeScript passed the library and spec projects with 0 errors in both.
- Ptah diagnostics passed with 0 errors and 0 warnings on the service and its spec after the ambiguity fix.
- ESLint exited successfully with 0 errors and 2 existing warnings. The service has an unused rollback catch binding at `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:408`. The store exceeds the 700-line limit at `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:833`.

## Decisions

- Kept the existing global request-ID-derived profile ID. Same-provider replays return the live matching row. A prior row with another provider or label, or a removed row, produces `conflict`. Changing ID derivation would break existing Claude replays.
- Applied E-5 at the store insert boundary. The store can compare both route identifiers as part of the same transaction that inserts the named profile. The service propagates the store's safe `conflict` and duplicate-route summary.
- Kept marked defaults in the existing two-scope transaction and delegated remembered picks to the B3a last-pick store methods. Filtered remembered picks on read per D-16. The ambient registration lookup uses the service's existing SQLite dependency because the B3a store lookup is keyed by fingerprint.
- Delegated initial ambient registration to the store, which uses `CODEX_AMBIENT_DEFAULT_LABEL`. Re-registering the same fingerprint is idempotent. The caller confirms the provider with `account/read`, and the registry can use the existing B3a update method when the reported kind changes.

## Fix: add ambiguity

- `add(label, requestId?)` always creates a Claude profile, including labels exactly equal to `openai-codex` and `codex-api`. `addCodexAccount(provider, label, requestId?)` is the explicit Codex entry point. Both use the same allocation and replay logic.
- The named account rename, remove, and selection overloads dispatch by argument count. `select` checks the type of the argument in the legacy revision position, and `setDefault` checks the type of the argument in the legacy revisions-record position. Regression cases exercise each legacy form with strings that match provider IDs.

## Remaining work

- B6a owns new RPC wiring and can call `addCodexAccount` for Codex. The existing Claude add handler continues to call `add`.
