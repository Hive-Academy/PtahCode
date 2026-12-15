# Code Logic Review — B4a (CodexHomeRegistry, admission port) + D-17 (readLastPick, registerAmbient)

Verdict: REVISE
Review family: claude (implementer: codex; part B coordinator)
Score: 6/10. The logic is correct: no fallback to ambient, the named identity check is strict, and every revision comes from the reader. The score is not 7: three Moderate gaps change the contract that B4b, B6a and B7a consume, and these gaps are less expensive to close now. The score is not 5: no defect is Blocking or Serious, and each AC-24 and AC-40 guard holds.

## Scope examined

- Part A (uncommitted): `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts` (196 lines) and its spec (189 lines), `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts`, and the diffs of `tokens.ts` and `index.ts`. I read all of these files completely.
- Part B: `git show d44914fd9d -- provider-account.service.ts`, specifically `readLastPick` (`provider-account.service.ts:341-353`) and `registerAmbient` (`:325-328`).
- Dependencies I read to trace behavior: `provider-account-route.ts` (all), `codex-home-resolver.ts`, `provider-account.store.ts` (`find`, `list`, `insert`, ambient routes and last picks).
- Contract: plan C2, C3, R1-A, R1-B, Contracts (lines 863-917), the B4a row; AC-24, AC-40, task-description line 75; decision D-17.

## Defects

### D1 — Moderate — An unregistered ambient home appears under openai-codex in the list, but its last pick reads as absent

- Location: `codex-home-registry.ts:162-168` (`ambientMetadata` returns `openai-codex` when no row exists) and `provider-account.service.ts:347-349` (`readLastPick` requires `getAmbientRoute(fp)?.registered_provider === provider`).
- Failure scenario: A user has `~/.codex`, but Ptah has not run `account/read` on it, so no ambient row exists. `registry.list('openai-codex')` returns the ambient instance. The user picks it, and `rememberPick(ws, 'openai-codex', scope, 'ambient')` stores the pick. Then `readLastPick(ws, 'openai-codex', scope, currentFp)` returns `null`, so the picker loses a pick for an instance that it shows. This is the D-16 rule failing the other way ("a visible instance's pick reads as absent").
- Proposed fix: Use one visibility rule in both places. Recommended: in `readLastPick`, treat a missing row the same way the registry does, `(this.store.getAmbientRoute(fp)?.registered_provider ?? 'openai-codex') === provider`. Alternative: make the registry list an unregistered ambient home only under a "not yet checked" marker (see D2). Add a cross-test that uses the same fixture for both.

### D2 — Moderate — `CodexBoundHome` cannot tell a default provider from a registered provider, and `checkKind` refuses a valid unregistered API-key ambient home

- Location: `codex-home-registry.ts:20-27` (no registration field), `:49-50`, and `:99-104`.
- Failure scenario: `$CODEX_HOME` holds an API-key login, and no ambient row exists yet. `resolve({kind:'ambient'})` returns `provider: 'openai-codex'`, which is the unconfirmed default. R1-B says that the first `account/read` with `apiKey` must register the home as `codex-api` (D-9 c). If B7a calls `checkKind(home, 'apiKey')` after that read, the result is `wrong-provider` ("requires a ChatGPT account"), and the home can never register as `codex-api`. A `codex-api` admission that sends an ambient selection also sees a provider mismatch before any read. The consumer has no field to tell the default value apart from a persisted registration, so B7a must call the store again or guess.
- Proposed fix: Add `readonly registered: boolean` (or `providerSource: 'registered' | 'default'`) to `CodexBoundHome`, which is a small extension of the Contracts type. Make `checkKind` skip, or return a "register as X" result, for an unregistered ambient home. Do registration (`registerAmbient`) in the caller after `account/read`, as R1-B states. Add a spec case: unregistered ambient + `apiKey`.

### D3 — Moderate — A broken ambient path stops discovery and named resolution that do not depend on it

- Location: `codex-home-registry.ts:152-160` (`statSync(..., {throwIfNoEntry:false})` still throws on `EACCES`/`ENOTDIR`, and `resolveProviderAccountRoute` throws `unsupported-store` when the path is not a directory). The callers are `list()` at `:62` and `assertUniqueNamedHome` at `:142`.
- Failure scenario: `$CODEX_HOME` (or `~/.codex`) is a regular file, or a path segment cannot be read. `list()` then throws `unsupported-store`, so no named account appears in the picker. `resolve(named)` also throws `unsupported-store` with the named label ("could not be checked"), so a valid named account cannot launch. A path that is not a directory cannot alias a named home, so the refusal protects nothing. The spec covers only a missing ambient path (`spec:157`).
- Proposed fix: In `list()`, omit the ambient entry for an ambient path that is not a directory, the same as for a missing path. In `assertUniqueNamedHome`, treat a non-directory ambient path as "no alias". Keep the refusal for `EACCES`, because a possible alias cannot be ruled out there, but record this choice. Add spec cases for an ambient file and for an unreadable ambient path.

### D4 — Minor — `list()` returns named homes that `resolve()` will always refuse

- Location: `codex-home-registry.ts:69-83`. `list()` does not call `assertUniqueNamedHome`, but `resolve` does at `:55`.
- Failure scenario: A named home that aliases the current ambient home or another profile, which E-5 and insert checks can miss (for example, after `$CODEX_HOME` changes), appears in `list()` as a separate selectable instance. Each launch from it fails with `conflict`. `distinctRoots` hides it, but a picker built from `list()` does not. The implementer report calls this deliberate (AC-22 dedup vs AC-24 refusal), but no field tells the UI that this entry is a duplicate.
- Proposed fix: Mark the alias entries (for example, `aliasOf: routeFingerprint | null`), or document in the registry header that pickers must build from `distinctRoots()` or must show the duplicate-route summary.

### D5 — Minor — `readLastPick` shows a named pick whose home the registry omits

- Location: `provider-account.service.ts:351-352` checks only that the row is live. `codex-home-registry.ts:74-80` omits named homes with `route-changed`.
- Failure scenario: The directory of a named Codex home is deleted or replaced, but the row is still live. The picker (from `registry.list`) does not show the home, but `readLastPick` returns its profile ID. The pre-selection then names an instance that does not appear, which is the D-16 rule failing the first way.
- Proposed fix: In B6a, intersect the pick with the IDs from `registry.list(provider)`. Or let `readLastPick` take the visible set (or a predicate) from its caller. At the service level, record the limitation in D-17.

### D6 — Minor — A missing ambient directory refuses ambient resolution, and I could not confirm whether today's behavior is different

- Location: `codex-home-registry.ts:45-48` and `:155`.
- Failure scenario: A new user who never ran the Codex CLI has no `~/.codex`. `resolve({kind:'ambient'})` throws `unsupported-store` ("The home for \"Default\" is unavailable."). That occurs before a sign-in on the ambient home can take a reservation, because the coordinator key needs a fingerprint. Today, `CodexHomeResolver` returns the path even if it does not exist (`codex-home-resolver.ts:25`). I did not confirm whether the CLI creates a missing `CODEX_HOME` when Ptah sets it explicitly (`codex-account-usage.service.ts:710`). If the CLI creates it, this is an AC-40/FR-15 regression for new users.
- Proposed fix: Decide this in B7a/B6b. Recommended: create the default `~/.codex` only, not a missing override, with mode 0700 before the ambient sign-in reservation. Or show a clear "sign in first" message. Add a test for each choice.

### D7 — Minor — Input edge cases in D-17

- `provider-account.service.ts:348-349`: A malformed `currentAmbientFingerprint` (for example `''`) makes `getAmbientRoute` throw from `validateFingerprint` instead of returning `null`. Proposed fix: return `null` for a fingerprint that does not pass validation.
- `provider-account.service.ts:325-328`: `registerAmbient` checks only that the path is absolute and has no NUL. It does not check that `canonicalPath` is canonical or that it belongs to `routeFingerprint`. A caller that sends the symlink path stores a non-canonical `canonical_path`. The insert alias check also compares the fingerprint, so this is safe today, but the stored path is not reliable. Proposed fix: resolve the path with `resolveProviderAccountRoute(canonicalPath)` and refuse `conflict` when `fingerprint` or `canonicalPath` is different.

## Answers

1. **Port types vs Contracts.** They match field by field: `readonly` on every field of the request, route and evidence types; `usageRef: string` is declared; `codexHome` has a backend-only doc comment; `profileId: string | null`; the method signatures and Promise types are the same, including the non-readonly preview result, as in the plan. One deviation is correct: `CodexHomeRef` is defined in the port and re-exported from the registry (`codex-home-registry.ts:18`). The plan puts it in the registry, but the port needs it for `expectedAdmission`, and the tokens package must not import `auth-providers`. Cycle risk: none. The port imports only `@ptah-extension/shared` types and a sibling port. `CODEX_ACCOUNT_ADMISSION = Symbol.for('CodexAccountAdmission')` is the only use of that key in `libs/`. `SDK_CODEX_HOME_REGISTRY` is added. The token is exported both alone and in `AUTH_PROVIDERS_TOKENS`, and this does not cause a problem. Note: `CodexHomeRegistry` is a class with an added `checkKind`. This is in C3, but not in the Contracts interface.
2. **resolve(named).** Removed → `missing-profile` with the label. Absent, but live under another provider (Claude included) → `wrong-provider` with that label. Absent everywhere → `missing-profile` with a generic label. Directory replaced, symlinked leaf, symlinked ancestor (realpath differs from the stored canonical path), or a different identity → `route-changed` (`:125-139`; the stored path is canonical, `provider-account.store.ts:375`). Alias of the current ambient home, of a registered ambient row, or of another profile by fingerprint or canonical path → `conflict` (`:141-150`). No code path falls back to ambient. Gap: D3, where a broken ambient path blocks a valid named home.
3. **resolve(ambient).** Today's semantics are kept. The path comes from `CodexHomeResolver`, so a truthy override is accepted, and `realpathSync` follows a symlink with no leaf check. The spec at `:123` proves AC-40 and that the result follows a changed target. Label and provider come from the row of the CURRENT fingerprint only, so a stale row is not used. The `openai-codex` default is safe for display, but not for admission as it is now: see D2 (no registered flag, and `checkKind` refuses a valid API-key home) and D1 (inconsistent with `readLastPick`). The registry never writes a registration, which agrees with R1-B.
4. **Revision.** Yes. `bind` (`:174`) and `currentEpoch` (`:95-97`) both go through `readRevision` (`:178-186`). A missing reader, `undefined`, a negative value, a value that is not a safe integer, or a throw → `unavailable-storage` with the label. No value is invented. Note: every `list()` entry needs a revision, so a coordinator failure stops the whole listing. This agrees with the Contracts type, but the UI must handle it.
5. **list/distinctRoots.** Deduplication is by `routeFingerprint`, which is sha256 of (dev, ino, birthtimeNs). Two live distinct directories cannot have the same value. On filesystems where `birthtimeNs` is 0, a directory that is deleted and re-created with the same inode keeps its fingerprint, but that is one home at a time, so `distinctRoots` merges nothing in error. Ambient is first, so it wins an alias. The surviving entry then carries the ambient provider, which is possibly the unregistered default (D2). Alias leakage: `list()` shows aliases that `resolve` refuses (D4). Paths never appear in messages. `canonicalPath` is present on `CodexBoundHome`, which is backend-only.
6. **D-17.** Claude `ambient` → always visible (closes D1 of B3b). Codex `ambient` → visible only with the current fingerprint registered to the same provider (closes D2). A stale fingerprint or the other Codex provider → `null`, which is correct. Defects remain: an unregistered ambient home that the registry shows reads as absent (D1 here). A named pick whose home the registry omits reads as present (D5). A malformed fingerprint throws (D7). Existing callers: `readLastPick` has no production caller yet (the only match, `lane-rotation-setting.component.ts`, is a different method). The optional fingerprint therefore breaks nothing. B6a must pass the registry's ambient fingerprint. `registerAmbient` closes D4 of B3b for relative and NUL paths (see D7 for the canonical check).

## Guards checked

- No automatic rotation, no pooling, and no fallback from a named home to ambient: confirmed (`resolve` has two separate branches, and the named branch never calls `ambientMetadata`).
- Messages name the label, never the path: confirmed for every `ProviderAccountStoreError` in the registry. `readStore` replaces the store messages.
- The registry does not read `auth.json`, token files or keyrings, and does not start a process: confirmed. The only filesystem calls are `statSync`, `lstatSync` and `realpathSync` through route helpers.

## What I ran

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath .../codex-home-registry.spec.ts .../provider-account.service.spec.ts` → 2 suites passed, 39 tests passed, exit 0 (log `.ptah/tmp/b4a-review-jest.log`).
- `npx tsc --noEmit --project` for `auth-providers/tsconfig.lib.json`, `auth-providers/tsconfig.spec.json` and `auth-providers-tokens/tsconfig.lib.json` → exit 0 with 0 errors for each.
- I did not run `npm run verify`, `nx` or ESLint. I did not edit source files or do git writes.

## Decisions

- Verdict REVISE, not APPROVED. Options: APPROVED with follow-ups, or REVISE. Evidence: D1 and D2 change the shape of `CodexBoundHome` and the visibility rule that B4b, B6a and B7a will build on. The fixes are small now and would cost more after those batches start. This decision can be reversed: the coordinator can accept D1-D3 as follow-ups in decisions.md.
