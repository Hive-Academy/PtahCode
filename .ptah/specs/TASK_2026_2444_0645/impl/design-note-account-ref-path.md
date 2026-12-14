# Design note: one Codex account-reference resolution path (revision 4, final)

Scope: finish the account-scoped Codex usage wiring of TASK_2026_2444_0645 and remove the cause of
the seven open review threads on PR #1769 (head `0abc3b2dd0`).

Review history: revision 1 drew 1 Blocking and 4 Serious from the cross-family Codex lane
(`design-note-review-codex.md`); revision 2 drew 1 Blocking, 2 Serious and 1 Minor
(`design-note-review-codex-round2.md`); revision 3 drew 1 Blocking and 1 Serious
(`design-note-review-codex-round3.md`). Revision 4 is final; the gate closed there (decision D-33).

Revision 3's main change was a **simplification**: the durable ledger authority of revision 2 was
removed, because it drew a Blocking finding of its own and was not needed to fix any of the seven
threads. Round 3 then showed that the simplification alone left threads 4 and 5 partly open, so
revision 4 corrects rules 3, 4 and 5 of section 2.2 and adds section 2.9.

Changed parts are marked **[R3]** or **[R4]** by the revision that introduced them.

**Scope boundary (user decision D-30).** The Codex account-admission subsystem does not exist:
`CodexAccountAdmissionPort` is only an interface plus a DI token, with no implementation and no
caller. Batches B7a, B7b, B7c, B7d, B8a and B8b are a named follow-up task on issue #1733. The
reviewer confirmed that deferring it introduces no usage defect, because chat already falls back to
the selected home (`codex-chat-host-ports.ts:656-668`, `codex-runtime-composition.ts:917`).

## 1. Problem

A Codex home becomes a ledger account reference through five different code paths.

| # | Caller | Path today | Result |
| --- | --- | --- | --- |
| 1 | Electron chat host, Electron lane `usageRefForHome` | `resolveElectronCodexUsageRef` -> `codexUsageRoots()` lookup, throws when absent | fails closed too often (thread 5) |
| 2 | Electron importer | `codexUsageRoots()` + `resolveRef()` per root | loses coverage facts (threads 6, 7) |
| 3 | `cli-engine` importer | `selectedCodexUsageRoots()` returns plain strings | every root becomes `'ambient'` (B12) |
| 4 | `cli-engine` lane host | `CodexLaneProfileResolver` has no `usageRefForHome` | lane turns stay in the legacy scope (thread 4) |
| 5 | Chat execution | `workspace-provider-profile-resolver.ts:328` uses the ambient `CodexHomeResolver` | same ambient rule as 1 |

Paths 1 and 2 read the registry's discovery list. Paths 3, 4 and 5 read the launch-side home. The two
sides apply different ambient-home rules, so one home can get two references, or none. That single
split is the cause of threads 4, 5, 6 and 7.

`CodexHomeRegistry.distinctUsageRoots(onDegraded)` also hides the difference between two cases:

- the home is not a registered named home (authoritative absence), and
- a named-profile read failed (degraded).

The callback is one-shot (`warnedUsageDegradation`), so the second case is reported at most once per
process and never reaches the data flow.

## 2. Decision

### 2.0 Why there is no new durable authority **[R3]**

Revision 2 proposed a write-once `account_ref` per route fingerprint in `codex_import_key_scope`
(migration S0015) as the single authority for every host. The round-2 review accepted that it closes
the fresh-claim race and the transient-failure split, but found a Blocking defect of its own: the
column would be added nullable, and a **named** home never writes a claim row today, because
`codex-usage-ref.resolver.ts:27-38` returns the profile ID before it touches the ledger. On upgrade,
a fingerprint with named history therefore has no binding, so a storeless host that selects the same
physical directory as its own ambient route could bind it to an ambient scope for good, while the
historical turns keep the profile ID. The turn-account table holds no fingerprint
(`session-store-migrations.ts:288-300`), so that association cannot be reconstructed, and a legacy
string root still maps unconditionally to bare `ambient`
(`usage-import-worker-protocol.ts:38-42`).

Patching that needs a backfill, an eager binding pass for every registered named home, and an
explicit rule for bare-ambient eligibility in a storeless host. That is a second subsystem, with a
migration, to solve a split that:

- is **not** one of the seven review threads,
- exists in the shipped code already and is not made worse by this PR, and
- needs two hosts, one of them without a provider account store, pointed at one physical home.

The durable authority is therefore dropped. No migration, no backfill, no change to the meaning of a
stored reference. `CodexUsageRefResolver` keeps its current contract: named -> `profileId`,
ambient -> the legacy claim (`ambient`) or `ambient:<fingerprint>`.

The original Blocking defect of revision 1 — a transient `stat` failure sending a registered named
home to the ambient scope — is fixed where it belongs, in the verdict (section 2.2 rule 2), which the
round-2 review confirmed closes it.

### 2.9 Ownership must be established, never guessed **[R4, answers round-3 Blocking]**

Round 3 showed that deleting section 2.0 was not sufficient on its own. With the reference contract
unchanged, a storeless CLI host would still write an ambient reference for a home that Electron
imports under its profile ID, and replay suppression needs equality
(`session-stats-repository.ts:441-455`). That is exactly thread 4. Worse, the review showed revision 3
would **widen** the pre-existing split: a named home could end up with historical CLI `ambient` turns,
Electron profile-ID imports, and then a **third** reference `ambient:<fingerprint>` on the next
storeless CLI run.

The fix needs no migration. Ownership is read authoritatively or the operation refuses:

- In the normal `cli-engine` configuration the provider account store **is** registered
  (`cli-engine/container.ts:740` -> `auth-providers/src/lib/di/register.ts:336-346`), so
  `identifyHome` reads it and answers `named` for a registered home. The CLI then agrees with
  Electron by construction, and thread 4 is closed.
- When ownership cannot be established — no store, or a failed store read — `identifyHome` returns
  `degraded` (rule 5). `refForHome` refuses with `unavailable-storage`, so no ambiguous claim is ever
  written, and `usageRoots()` returns no roots with `coverage: 'partial'`, so the omission is
  reported instead of hidden.

Consequence to state plainly: a Codex lane in a host whose account store is unavailable now refuses
to launch instead of running with guessed attribution. That is the same fail-closed rule the rest of
this design uses, it matches what Electron already does today
(`codex-runtime-composition.ts:842-852` throws), and it replaces silent mis-attribution in the CLI,
which had no hook at all (`codex-lane-runtime-composition.ts:191-198`).

With rule 5 fail-closed, no third reference can appear and the pre-existing split is not widened.

### 2.1 One resolution service

```ts
// libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts
@injectable()
export class CodexAccountRefService {
  /** Launch side: Electron lane, CLI lane host, chat execution. */
  refForHome(canonicalHome: string): Promise<string>;
  /** Import side: Electron and cli-engine root listing. Returns IMPORT DESCRIPTORS. */
  usageRoots(): Promise<CodexRootListing>;
}
```

### 2.2 Registry verdict

```ts
export type CodexHomeIdentity =
  | { kind: 'named'; profileId: string; routeFingerprint: string; canonicalPath: string }
  | { kind: 'ambient'; routeFingerprint: string; canonicalPath: string }
  | { kind: 'degraded' };

export interface CodexUsageRoot {   // registry home, internal
  canonicalPath: string; routeFingerprint: string; profileId: string | null; registered: boolean;
}

identifyHome(canonicalHome: string): CodexHomeIdentity;                           // new
distinctUsageRoots(): { roots: readonly CodexUsageRoot[]; coverage: Coverage };   // callback removed
```

`identifyHome` requires **authoritative absence** before it may answer `ambient`:

1. Compare `realpathSync.native(canonicalHome)` with each stored profile's `canonical_route` **and**
   with its `route_fingerprint`, *before* any revalidation. A match on either means the home is a
   registered named home.
2. A matched profile whose `namedRoute` revalidation throws, for any reason, returns `degraded`.
   A transient `stat` or `lstat` failure never becomes `ambient`. A directory replaced at a
   registered path is refused even when its fingerprint differs.
3. **[R4]** `ambient` is returned when every stored profile was read successfully and none matched.
   The route fingerprint comes from `resolveProviderAccountRoute(canonicalHome)`, that is from the
   **passed home itself**, not from the registry's own ambient route. A missing or unreadable OS
   default home must **not** veto a valid selected home. The `namedAlias` rule is applied first, so
   an ambient path that equals a registered named route answers `named`, not `ambient`.
4. Any store read failure, or an unreadable candidate, returns `degraded`. A missing registry ambient
   route alone does not, by rule 3.
5. **[R4]** A host that cannot establish ownership at all — no provider account store, or a store
   read that failed — returns `degraded`. It must **not** fall back to `ambient`. See section 2.9.

The one-shot `warnedUsageDegradation` field is deleted: `coverage` and `kind: 'degraded'` carry the
fact to the caller that can act on it, on every call.

### 2.3 `refForHome` rules

1. `named` -> `refs.resolve({ routeFingerprint, profileId, legacyEligible: false })`.
2. `ambient` -> `refs.resolve({ routeFingerprint, profileId: null, legacyEligible: true })`.
3. `degraded` -> throw `ProviderAccountStoreError('unavailable-storage')`.
4. A ledger error keeps today's behavior: `ProviderAccountStoreError('unavailable-storage')`.

Rule 2 is the fix for thread 5: a home the launch layer selected but discovery did not list still
resolves, so a signed-in default Codex lane launches. Rule 3 keeps the guarantee that matters: the
service never guesses when the registry could not read its own records.

Rules 1 and 2 give the Electron lane, the CLI lane host and chat the same answer for one home. That is
the fix for thread 4: `cli-engine` gains `usageRefForHome: (home) => refForHome(home)`, so a lane turn
and an Electron import of the same rollout carry equal `accountRef` values and replay suppression
matches. `resolveElectronCodexUsageRef` becomes a thin call to `refForHome` and loses its own lookup.

**Discoverability [R4].** A successful launch does not make a home importable. The lane's **selected
physical home** is therefore the ambient candidate for both launch and discovery: after named
ownership has been checked authoritatively, a selected home that no profile claims resolves through
rule 3 and the host adds that canonical home to its own root listing. Live turns and imports of one
home then stay in one scope. This is what makes thread 5's case work: `codex-lane-composition.ts:134-139`
can select a valid signed-in home through `USERPROFILE` while `codex-home-resolver.ts:23-25` reports a
missing OS default, and that missing default no longer vetoes the launch.

**The one reader that interprets the value.** `sources/codex.source.ts:89` picks its default home for
model lookup with `root.accountRef === 'ambient'`. The round-2 review confirmed the exact sentinel
`ambient` carries three special behaviors: it omits the account side row
(`session-stats-repository.ts:395-408`), selects legacy event keys
(`codex-rollout-usage.reader.ts:125`) and is that default model lookup. Every other value takes the
same scoped path, queries compare equality only (`provider-turn-queries.ts:214,244,273,282`), the
summary keys by the full value (`usage-summary.service.ts:224,410-413,430,551-569`), and no renderer
reads it. Because revision 3 keeps the reference contract unchanged, the `'ambient'` sentinel keeps
its meaning and those three behaviors are correct as they stand. The default model-lookup pick is
still made robust: it prefers the root whose `canonicalPath` equals the host's own ambient home and
falls back to the `'ambient'` match, so a host whose legacy owner is another home still has a default.

### 2.4 Sessions containment, strict and per use

One shared helper is the only producer of a sessions root:

```ts
// auth-providers/.../codex/codex-sessions-root.ts
export function codexSessionsRootFor(canonicalHome: string): string;  // throws on escape
```

It resolves `realpathSync.native(join(canonicalHome, 'sessions'))` and requires a **strict
descendant** of the canonical home: equality is refused, and the comparison uses a trailing path
separator so a sibling prefix cannot pass.

- Both readers re-resolve the sessions entry on **each use**, not once per descriptor:
  `codex.source.ts` (listing, model lookup and file reads) and `usage-reconciliation.service.ts`
  (pending and fresh scans). A retarget between uses is refused.
- File containment inside the sessions root is kept on top of this check.
- Model lookup is included; it previously called `roots()` with no skip channel at all.
- Canonicalizing an explicit ambient `CODEX_HOME` override stays valid.

### 2.5 Root record and revalidation

```ts
export interface CodexImportRoot {
  root: string;
  accountRef: string;
  routeFingerprint: string;
  /** Canonical home that owns `root`. Absent on a legacy payload. */
  homePath?: string;
}
```

No physical identity travels on the wire.

- `providerRouteFingerprint` lives in `auth-providers-tokens`, which `usage-analytics` already
  imports (`sources/claude-ledger.source.ts:3`, `usage-pricing.service.ts:2`), so no new library edge
  appears and `shared` keeps no `node:crypto`. Same SHA-256 input, same hex output, persisted
  identity shape untouched. **Done in F1.**
- Before any scan of a cached root, the worker recomputes the fingerprint from a **fresh stat** of
  `homePath` and compares it with `routeFingerprint`. The check runs on every scan, in both the
  pending and the fresh branch of `usage-reconciliation.service.ts`, and before a commit, so a stale
  descriptor can neither read nor commit. A mismatch drops the root and marks the pass partial.
- A root without `homePath` (legacy payload or plain string) is not revalidated, exactly as today.
  The strict worker record schema must gain `homePath`, and `codex.source.ts` must widen its narrower
  parse, or the field is stripped.

### 2.6 Coverage through the whole import, not only init **[R3]**

```ts
// auth-providers-tokens (neutral contract, see 2.7)
export type CodexImportCoverage = 'complete' | 'partial';
export interface CodexRootListing {
  roots: readonly CodexImportRoot[];
  coverage: CodexImportCoverage;
}
```

`listCodexRoots(onSkipped?)` becomes `listCodexRoots(): Promise<CodexRootListing>`. Init alone is not
enough, so coverage travels through the whole import:

- `coverage` travels on `init` **and** on every `roots` update. It joins the client's `rootsKey`, so a
  coverage change is sent even when the array is unchanged, and it is preserved through the protocol,
  the worker runtime and the Electron worker composition. A payload without the field defaults to
  `'complete'`, so an old host is unchanged.
- **A failed refresh reports partial.** `usage-import-worker-client.ts:307-322` only logs the
  exception and keeps the prior roots. That branch now also marks the provider `'partial'` until a
  refresh succeeds.
- Truncation past `MAX_IMPORT_ROOTS` and a dropped root both set `'partial'`, for Claude and for
  Codex independently.
- **No new persistent status.** The durable states stay `importing`, `caught-up`, `missing` and
  `error`; the review confirmed an `importing` patch with omitted timestamps keeps both previous
  timestamps (`usage-import-status.ts:11,31-47`, `usage-cursor-repository.ts:55-63,184-197`), and
  that an explicit null would clear them, so the patch omits them. A partial cycle stays `importing`,
  does **not** advance the provider watermark, keeps the previous complete watermark, and is never
  reported `missing`. `caught-up` is restored only after a cycle with `coverage: 'complete'`.
- **Partial survives a bounded pass and outranks a stale complete.** Incomplete coverage is carried
  through the saved continuation state (`usage-reconciliation.service.ts:455-483,492-497`), and it
  **overrides** the complete branch at `usage-summary-status.ts:70-78` until a fully covered cycle
  finishes, even when the live listing has recovered. Without that, an earlier complete cycle with a
  previous caught-up timestamp and zero malformed rows still renders complete, which is exactly
  thread 7.
- Claude and Codex sit before the current status loops
  (`usage-reconciliation.service.ts:63-65,201,591,616,715-725`), so their coverage is tracked
  explicitly and separately from the index of the extra import collectors.

### 2.7 Contract ownership and dependency direction **[R3]**

The round-2 review found a real contradiction in revision 2: `usageRoots()` was typed to return
registry homes while the text promised import descriptors, and F3's conversion would have needed
F4's analytics types, reversing the existing analytics-to-auth edge
(`usage-pricing.service.ts:2`). Fixed by placing the neutral contract earliest:

- `CodexImportRoot`, `CodexImportCoverage` and `CodexRootListing` are declared in
  **`auth-providers-tokens`** (batch F1) and consumed by `auth-providers`, `usage-analytics`, both
  hosts and the worker. `usage-analytics/src/lib/usage-reconciliation.types.ts` re-exports them so
  the public import contract keeps one owner and no file declares a second copy.
- `CodexUsageRoot` (registry home) stays internal to `auth-providers`. `usageRoots()` converts
  registry homes to import descriptors; nothing else converts.
- `CodexAccountRefService` injects the registry **token**
  (`AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY`), not the class, because the factory at
  `providers/register-providers.ts:121-162` passes `undefined` for the store unless both the store
  and the SQLite connection are registered.
- Both `cli-engine` callbacks resolve the service **lazily, per call**: the SQLite connection can
  arrive later or fail non-fatally, so an early resolution would cache a storeless registry for the
  life of the process.

### 2.8 One ledger snapshot for every suppression input

A row limit on replay alone cannot work, because a later checkpoint can change an existing row's
billability in place (`session-stats-repository.ts:417-455`). One new repository method returns, for
the whole requested range and the same workspace, accounts, threads and billable-row definition:

- workspace usage groups (the totals),
- checkpoint membership, `hasWorkspaceCodexRun(..., false)`,
- `codexLaneWindows`,
- the timestamp multiplicities of `codexReplayCounts`.

`store.ready()` is awaited **once, outside**; the reads then run synchronously inside an explicit
deferred `BEGIN` / `COMMIT`, with rollback on failure, because
`persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts:13-15` exposes only `exec` and
`prepare` and a better-sqlite3 transaction callback must contain no `await`. The reusable synchronous
query bodies come from `provider-turn-queries.ts` and `workspace-usage-queries.ts`.

The hourly-slice path must not break the snapshot: a transaction per slice is not one summary state,
so the snapshot covers the whole range in one pass. Pricing and file reads stay outside the
transaction, and the deadline and partial-result behavior are preserved. The proving test writes on
both sides of aggregation, including an existing replay row made non-billable by a later live write.

## 3. Resulting single path

```
selected or discovered home
        |
        v
CodexHomeRegistry.identifyHome / distinctUsageRoots   (one verdict + coverage; degraded fails closed)
        |
        v
CodexUsageRefResolver.resolve                          (unchanged contract: profileId | ambient | ambient:<fp>)
        |
   +----+---------------------+---------------------+
   |                          |                     |
refForHome                 refForHome            usageRoots
   |                          |                     |
chat execution            lane hosts             importers
(usageRefForHome)         (Electron + cli-engine) (Electron phase-2-libraries,
   |                          |                   cli-engine container = B12)
   |                          |                     |
live turn accountRef    lane turn accountRef   imported turn accountRef
   +--------------------------+---------------------+
                              |
                     one ledger scope per home
                              |
          usage summary match (accountRef) + ONE ledger snapshot
```

## 4. Batches **[R3]**

File-disjoint. One CLI lane each. F2 of revision 2 (the migration) is gone with section 2.0.

| Batch | Write set | Threads |
| --- | --- | --- |
| F1 **(done)** | `auth-providers-tokens/src/lib/provider-route-fingerprint.ts`, `auth-providers-tokens/src/index.ts`, `auth-providers/src/lib/accounts/provider-account-route.ts`, `auth-providers/src/lib/accounts/provider-account-route.spec.ts`, `auth-providers/src/lib/accounts/provider-route-fingerprint.spec.ts` | prepares 3 |
| F1b | `auth-providers-tokens/src/lib/codex-import-root.ts`, `auth-providers-tokens/src/index.ts` | 2.7 neutral contract, must land before F2 and F3 |
| F2 | `auth-providers/.../codex/codex-home-registry.ts(+spec)`, `.../codex/codex-account-ref.service.ts(+spec)`, `.../codex/codex-sessions-root.ts(+spec)`, `auth-providers/src/lib/providers/register-providers.ts`, `auth-providers/src/index.ts` | 2, 5, 6 |
| F3 | `usage-analytics/src/lib/usage-reconciliation.types.ts`, `.../import-worker/usage-import-worker-protocol.ts(+spec)`, `.../import-worker/usage-import-worker-client.ts(+spec)`, `.../import-worker/usage-import-worker-runtime.ts(+spec)`, `.../collectors/import-collector-ids.ts`, `.../usage-source-gating.ts`, `.../usage-summary-status.ts` | 7 |
| F4 | `usage-analytics/src/lib/sources/codex.source.ts(+spec)`, `.../usage-reconciliation.service.ts`, `.../usage-reconciliation.spec.ts` | 2, 3, and the `codex.source.ts:89` default pick |
| F5 | `apps/ptah-electron/src/di/codex-usage-roots.ts(+spec)`, `.../di/codex-runtime-composition.ts`, `.../di/codex-lane-composition.ts(+spec)`, `.../di/phase-2-libraries.ts`, `.../activation/usage-import-start.ts(+spec)`, `.../usage-import/usage-import-worker-composition.ts(+spec)` | 5, 7 |
| F6 | `cli-engine/src/lib/codex-lane-runtime-composition.ts(+spec)`, `cli-engine/src/lib/container.ts`, `cli-engine/src/lib/surface-composition.spec.ts` | 4, B12 |
| F7 | `usage-analytics/src/lib/usage-summary.service.ts(+spec)`, `persistence-sqlite/.../session-stats-repository.ts(+spec)`, `persistence-sqlite/.../session-store/provider-turn-queries.ts`, `persistence-sqlite/.../session-store/workspace-usage-queries.ts` | 1 |

Order: `F1 -> F1b -> F2 -> F3 -> (F4 ‖ F5 ‖ F6) -> F7`.

- F1b lands the neutral contract before any consumer, so F2 and F3 never import across a reversed
  edge.
- F3 changes the listing contract, and F4, F5, F6 and F7 consume it, so they follow F3. Their write
  sets do not collide; this is a transition order, not a write conflict.
- `usage-summary.service.ts` and its spec belong to F7 alone. `usage-summary-status.ts` belongs to
  F3 alone. `usage-analytics-sql.ts` is in `persistence-sqlite`, not `usage-analytics`, and is only
  read, not written.

## 5. Behavior kept

- Fail closed on a degraded registry read or a ledger error. No guessed reference, ever.
- The stored reference contract is unchanged, so the `'ambient'` sentinel keeps its three existing
  special behaviors and no migration or backfill is needed.
- Historical usage is never re-attributed.
- No account label and no home path in any log, error message or committed file.
- A plain string root and a record without `homePath` stay valid, so an older host keeps importing.
- `shared` stays free of `node:crypto`, so the webview bundle is unchanged.
