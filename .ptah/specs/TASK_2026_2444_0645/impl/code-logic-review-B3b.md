# Code Logic Review B3b

Verdict: APPROVED
Review family: claude (implementer: codex)
Score: 7/10 (sound; one Moderate gap in a UI-only read path, no defect on a write, admission or filesystem boundary)

Scope: the uncommitted B3b diff in `libs/backend/auth-providers` (service, new service spec, E-5 store edit and its store spec case), read in full against plan C1, C2, R1-B, the B3b batch row, AC-4, AC-23, AC-26, AC-36, G-5 and decisions P-3, D-16, E-5. The Claude call sites in `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:267-313` were traced.

## Defects

### 1. Moderate: a Claude `ambient` last pick always reads as absent

- Location: `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:337-344`.
- Failure scenario: `rememberPick(ws, 'claude', 'main', 'ambient')` is accepted, because the store allows `ambient` for any provider. `readLastPick(ws, 'claude', 'main')` then queries `provider_account_ambient_routes WHERE registered_provider = 'claude'`. That table holds only Codex providers (`registered_provider` is `CodexAccountProvider`), so the query always returns no row and the method returns `null`. The Claude ambient instance is always visible, so D-16 ("a pick that names no visible instance reads as absent") does not apply. The user's remembered Claude default-account pick is silently lost. The R1-B table and `provider:rememberAccountPick` are keyed by any provider, so a renderer that uses one code path for all providers (B13-core) will hit this case.
- Impact: UI pre-selection only (admission never reads the pick), so no wrong account runs. The picker falls back to the marked default.
- Proposed fix: in `readLastPick`, return `'ambient'` for `provider === 'claude'` without the registration query. Alternatively refuse `'claude'` in `rememberPick` if Claude is out of scope for last picks, and record that decision. Add one spec case.

### 2. Minor: any registered ambient row of the provider makes an `ambient` pick visible, including a stale fingerprint

- Location: `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:339-341`.
- Failure scenario: ambient rows are keyed by fingerprint and are never deleted (AC-26). The user starts with `$CODEX_HOME=A` under `codex-api` (row A), then changes to `$CODEX_HOME=B` reported as `openai-codex` (row B). The visible ambient instance is now only under `openai-codex`. Row A still has `registered_provider = 'codex-api'`, so `readLastPick(ws, 'codex-api', ...)` returns `'ambient'` for an instance that the `codex-api` picker does not show. This is the D-16 case that B3b must treat as absent.
- Impact: pre-selection only. The renderer then sends an explicit `ambient` selection that admission refuses or resolves under R1-B.
- Proposed fix: compare against the current ambient fingerprint (resolved by the caller or by the C3 registry), or accept a `currentAmbientFingerprint` argument. Otherwise record the limitation next to D-16.

### 3. Minor: a crash between leaf creation and commit makes the same `requestId` fail permanently

- Location: `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:247,271` with `libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:70-74`.
- Failure scenario: the profile ID is derived from `requestId`, so the leaf path is deterministic. If the host stops after `mkdirSync(leaf)` and before `COMMIT`, the empty leaf stays. A replay finds no row, then `withNewProviderAccountDirectory` sees `EEXIST` and refuses `conflict` with the duplicate-route summary. The request can never succeed. This is the same as the Claude behavior before B3b (not a regression), and it now also applies to Codex.
- Impact: the user retries with a new request ID (a new UI action). No data loss, no adoption of a foreign directory.
- Proposed fix: none required for B3b. A later batch can remove an empty, Ptah-owned leaf with no row before a replay. Record it as a known limitation.

### 4. Minor: `registerAmbient` passes `canonicalPath` without a shape check

- Location: `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:321-323`, store `provider-account.store.ts:484-489`.
- Failure scenario: the store checks only that the path is non-empty. A relative or non-canonical path from a caller is stored and later used by the E-5 `canonical_path = ?` comparison, which then cannot match the canonical path of a new named home. The fingerprint comparison in the same query still protects the alias case, so the D-11 guard stays effective.
- Proposed fix: refuse a non-absolute path or a path with NUL (reuse `isRunWorkingDirectory`-style checks) before the store call.

### Note (out of B3b scope, B3a store)

`assertLabelFree` (`provider-account.store.ts:405-418`) counts the labels of every ambient row of the provider, including stale fingerprints that no picker shows and that the user cannot rename. A stale row labeled "personal" blocks a named account with that label. Also, `createAmbientRoute` does not check `CODEX_AMBIENT_DEFAULT_LABEL` against existing named labels, so a named account that already uses that label and the new ambient row can show the same label. Refer both to the B3a owner. No B3b change is needed.

## Answers

1. **Claude behavior unchanged: yes.** `add(label, requestId?)` always calls `addNamedAccount('claude', ...)` (`service.ts:225-227`). The segment loop is `['provider-accounts', provider]` (`:262`), so the Claude home is exactly `<dirname(dbPath)>/provider-accounts/claude/<profileId>`, with the same 0700 mode and lstat checks as before. Replay uses `store.find(profileId, 'claude')`, which is the old default. `list()` still reclaims abandoned operations for Claude. `setDefault` for Claude keeps the operation `busy` check (`:388-391`) and the single `BEGIN IMMEDIATE` transaction. `summary` keeps the lease count for Claude. The RPC callers (`provider-account-rpc.handlers.ts:272,278,285,292-298,305-310,731`) use the Claude argument shapes and the spec cases at `service.spec.ts:45-104` cover them.
2. **Overload dispatch: no cross-routing for any string value.** `rename` and `remove` dispatch by `args.length` (3 or 2 means Claude). `selection` dispatches by length. `select` checks `typeof args[2] === 'number'`: the Claude form has `expectedRevision` there and the provider form has `profileId: string | null`. `setDefault` checks whether argument 3 is a non-null object (the revisions record) for the Claude form, else the provider form, where a `null` profile ID still goes to the provider path. No path compares a label, profile ID, request ID or workspace key with a provider literal. A malformed provider-form call fails closed: the store `validateProvider` or `providerSchema` refuses `conflict`. The spec uses provider-ID strings as labels, profile IDs and workspace keys for each legacy form.
3. **Codex add: correct.** Each owned parent is created with `mode: 0o700`, `EEXIST` is tolerated, then `lstatSync` refuses a symlink or non-directory with `unsupported-store` (`:261-270`). The leaf goes through `withNewProviderAccountDirectory`, which refuses `EEXIST` and so never adopts a leaf. A replay whose row has another provider is refused by the explicit query (`:257-258`) and also by the global primary key (`0058_provider_accounts.ts:12`). The E-5 check (`store.ts:364-368`) runs inside the same `atomic` transaction as the insert, compares canonical path and fingerprint, and throws inside the `withNewProviderAccountDirectory` callback, so the leaf is removed. The store spec case confirms leaf removal, no profile row and the unchanged ambient row. The E-5 edit adds no public store API and writes no stored data (P-3 holds).
4. **Default vs last pick split: correct.** `writeDefault` writes only `provider_account_selections`. `rememberPick` calls only `store.setLastPick`, which writes only `provider_account_last_picks`. `readLastPick` returns `null` for a removed profile (`removed_at` not null, and the store `remove` also deletes the pick), for a profile of another provider (`find` with the provider returns `undefined`), and for a Codex `ambient` pick with no ambient row of that provider. Defects 1 and 2 are the gaps in the `ambient` case.
5. **renameAmbient: correct.** The blank or unsafe label is refused at `service.ts:326` before the store. A wrong `label_revision`, a missing row or a lost CAS update gives `stale-revision` (`store.ts:521,528`). A label that matches a live named label of the registered provider gives `conflict` with the duplicate-label summary. `registerAmbient` delegates to `createAmbientRoute`, which inserts `CODEX_AMBIENT_DEFAULT_LABEL` and is idempotent per fingerprint.
6. **AC-26: holds.** The ambient instance has no profile row, `remove` refuses `'ambient'` with `conflict` (`service.ts:299`), and no code outside specs deletes from `provider_account_ambient_routes`.
7. **Error mapping: safe.** `addNamedAccount` maps every non-store error (`mkdirSync`, `lstatSync`, SQLite) to `unavailable-storage`. `writeDefault` and `readLastPick` map `SQLITE_BUSY|LOCKED` to `busy`, else `unavailable-storage`. Store calls go through `atomic`, which maps constraint errors to `conflict`. Errors carry codes and fixed summaries only. The new code has no logger call, and no path, key, token or email goes into an error message.

Guards: no automatic rotation, failover or pooling was added. Every new add requires a safe label. Pick and default writes come only from explicit calls.

## Decisions

- Rated Defect 1 Moderate, not Serious: the effect is limited to UI pre-selection, and R1-B states that admission never reads the pick. Reversible: yes.
- Did not block on Defects 2-4: each one is fail-safe and has a guard that still works (admission, fingerprint compare, request-ID retry).

## What I ran

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/accounts/provider-account.service.spec.ts libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts`: 2 suites passed, 128 tests passed, 0 failed (log `.ptah/tmp/b3b-review-jest.log`).
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`: exit 0, no errors.
- No source edits, no git writes, no token or keyring reads.
