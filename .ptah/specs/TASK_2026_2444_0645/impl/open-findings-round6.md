# Round 6 of `PtahCode Review` on `8746af5584` — analysis and fixes

The review ran all four lenses and posted three Major and two Minor findings. One Major, D-56, is a
deferral the owner decided on. The other four are fixed in this round.

| Comment | Thread | Severity | Finding | Verdict |
| --- | --- | --- | --- | --- |
| `4909702825` | `PRRT_kwDOPngTds7DrB_m` | Major | Codex lane launch requires a database the default CLI startup leaves closed | fixed |
| `4909702817` | `PRRT_kwDOPngTds7DrB_h` | Major | The import worker keeps committing usage for removed accounts | fixed |
| `4909702807` | `PRRT_kwDOPngTds7DrB_a` | Major | A retired Codex home can be imported under a second account reference | deferred (D-56, owner decision) |
| `4909702830` | `PRRT_kwDOPngTds7DrB_p` | Minor | Ambient discovery bypasses the registered-path check after a home is redirected | fixed |
| `4909702844` | `PRRT_kwDOPngTds7DrB_x` | Minor | CLI import can discover a different Codex home from the lane | fixed |

Thread `PRRT_kwDOPngTds7DqUTA` (comment `4909402473`) of round 5 reports the same defect as
`4909702807`, so the same decision answers it.

## 1. `4909702825` — the CLI lane launch needs a database the default tier leaves closed

**Confirmed.** The chain is complete and no CI job covers it:

1. `codex-lane-runtime-composition.ts:194` resolves `CodexAccountRefService.refForHome` at launch.
2. `CodexAccountRefService.claimForHome` calls `registry.identifyHome`, which reads the account
   records (`codex-home-registry.ts:117`), and `CodexUsageRefResolver.resolve`, which claims the
   legacy ambient scope from `CodexUsageScopeRepository`. Both read the main SQLite database.
3. `provider-account.store.ts:150` reads `this.connection.db`, which throws
   `PERSISTENCE_UNAVAILABLE` while the connection is closed
   (`sqlite-connection.service.ts:381-389`).
4. `with-engine.ts:411` defaults `thothTier` to `'off'`, and only `activateThoth` calls
   `connection.openAndMigrate()` (`thoth-runtime.ts:121`). The default full engine therefore never
   opens that database.

A closed database made `identifyHome` return `degraded`, and `claimForHome` turns `degraded` into
`unavailable-storage`, so the launch failed closed for a valid ambient account as well. CLAUDE.md
requires the provider CLI lanes to keep working.

**Fix: open the database on the first launch, not at boot.** `cli-account-database.ts` holds
`createCliAccountDatabaseOpener`, which resolves the connection only when the host registered one,
returns at once when it is already open, and otherwise awaits `openAndMigrate()`. The lane
composition awaits it before every ownership read. The promise is kept only after a success, so a
failed open is retried by the next launch.

The Electron rule is untouched. This helper never reports ownership: when the open fails, or when
the host registers no connection and the account store is absent, the ownership read that follows
it refuses exactly as before. A plain CLI command still pays nothing, because nothing opens the
database until a Codex lane launches.

## 2. `4909702817` — the import worker keeps committing usage for removed accounts

**Confirmed, in two places.** `ProviderAccountStore.remove` marks `removed_at` and commits. Nothing
told the usage import. The worker holds a snapshot of the roots that the host sends it:

- `usage-import-worker-client.ts:151-163`: `requestRefresh()` re-checks the roots at most every
  10 minutes, and only when something asks for a refresh, which is a usage summary read. A removal
  therefore stayed invisible for up to 10 minutes.
- `usage-import-worker-runtime.ts:181-188`: `setRoots` replaces the snapshot, but a pass already
  running holds the descriptors it listed. A chunk that was awaiting I/O across that replacement
  committed under the old account reference.

The identity check of D-58 cannot see either case: a removal changes no home path, no physical
identity and no sessions path. Only the ownership changes.

**Fix, part 1: the host invalidates the roots.** `ProviderAccountStore.onProfileRemoved` reports
every committed removal, after the transaction. `ProviderAccountService` passes it through, and
`usage-import-start.ts` subscribes after the worker starts and drops the subscription on dispose.
The listener calls the new `UsageImportWorkerClient.invalidateRoots()`, which re-resolves the init
payload at once, outside the 10 minute interval. A check already in flight read the account store
before the removal committed, so one more check is queued after it. A listener that throws is
logged and cannot report the removal as refused.

**Fix, part 2: the worker cannot commit under roots it no longer holds.** The roots snapshot now
carries an `epoch` that rises with every `roots` message. `ReconciliationSources.codexRootsEpoch`
is the optional accessor; the Electron worker composition supplies it. The service reads the epoch
before it lists the roots and stamps every descriptor with it, and `validateRoot` drops a
descriptor whose epoch is no longer current. `validateRoot` runs before and after every `collect`,
so a chunk that crossed a roots replacement commits nothing, and the cycle is marked incomplete so
the next pass lists the home again under its current owner. A host that lists live roots on every
pass, such as the CLI, omits the accessor and keeps its previous behavior.

## 3. `4909702807` and `PRRT_kwDOPngTds7DqUTA` — decision D-56, deferred by the owner

Rounds 5 and 6 report the same defect with the same evidence, so the analysis is confirmed twice.
The cause is one ledger scope per route fingerprint in `CodexUsageRefResolver`: a home that a named
account retires keeps its rows under the profile reference, while new ambient turns of the same
directory take `ambient:<fingerprint>`. A correct fix needs one scope per route fingerprint, a
schema migration of the existing rows, and a product decision about the scope that new ambient
turns of a retired home must take.

**The owner decided on 2026-12-14 that this does not block the merge of pull request 1769.** It
moves to the admission-subsystem follow-up of issue #1733. Both threads carry that reply.

## 4. `4909702830` — ambient discovery bypassed the registered-path check

**Confirmed, and it is a real asymmetry.** Since `da7a575d6e`, `identifyHome` matches the supplied
path against the stored routes as well (`codex-home-registry.ts:117-118`), so a registered home
that became a link to an unclaimed directory still reaches `namedRoute`, which fails it closed.
`distinctUsageRoots` compared only the resolved path and the fingerprint of the ambient route, so
the same redirected home entered discovery as an unclaimed ambient root, and the read-time
fingerprint check accepts it because the descriptor already carries the replacement identity.

**Fix:** the ambient branch of `distinctUsageRoots` also compares `this.ambientResolver.path`, the
configured path, against `profile.canonical_route`. A profile that still claims that path keeps it,
and the named loop below reports partial coverage when its revalidation fails. The regression test
extends "refuses a registered home that became a link to an unclaimed directory" with the discovery
verdict: `{ coverage: 'partial', roots: [] }`.

## 5. `4909702844` — the CLI import could discover a different home from the lane

**Confirmed for one class of value: an absolute path that ends in a space.** The lane uses
`input.env['CODEX_HOME']` verbatim (`codex-lane-runtime-composition.ts:147`), while
`CodexHomeResolver` trimmed it (`codex-home-resolver.ts:27`). `/home/<user>/.codex ` and
`/home/<user>/.codex` are two different directories on POSIX, so CLI reconciliation, which has no
launched-home fallback, read the trimmed directory and reported complete coverage for a lane whose
history it never saw.

**Fix:** `configured()` keeps every character of a value that is already absolute, and still trims
anything else so a blank value reaches the default home instead of naming the working directory.
That rule matches the lane exactly for every value the lane accepts: the lane refuses an empty
value, and refuses any value that is not absolute.

A value of only spaces stays asymmetric on purpose: the resolver falls back to the default home
while the lane refuses it, because `canonical()` rejects a path that is not absolute. That is the
fail-closed side, and no such value names a usable home.

## The cross-family review of this change set, and what it changed

Antigravity `gemini-4-neon` reviewed the whole change set before the push and found three real
defects in it, plus two cases of the same class elsewhere. All of them are now fixed. The report is
`impl/round6-review-antigravity.md`.

1. **`invalidateRoots()` dropped a removal while the worker was starting.** `health` stays
   `'starting'` from the spawn until the worker posts `ready`, and the init payload of that spawn
   can predate the removal. The client now remembers an ownership change and runs the check as soon
   as the worker reports `ready`.
2. **`validateRoot` compared the epoch only before its filesystem read.** The roots can be replaced
   while that read awaits I/O, and the caller commits as soon as the check returns true. The
   comparison now runs on both sides of the read.
3. **A failed roots check after a removal kept the removed owner's roots.** The fallback resent the
   previous roots as partial, and the deduplication key suppressed the message when they were
   already partial, so the worker's epoch never advanced. After an ownership change the Codex roots
   are now dropped, the send is forced so the epoch advances, and the change stays pending until a
   check can confirm the roots again.
4. **The lazy opener cached its own no-op.** A first call before the connection registered, or
   after a later close, kept a resolved promise forever. The opener now reads the registration and
   `isOpen` on every call and remembers only an open in flight, so two launches still share one
   `openAndMigrate`, a late registration opens, and a closed connection opens again.
5. **Nothing closed the connection a lane opened.** With the Thoth tier `'off'`, `disposeThoth`
   never runs, so the handle outlived a `withEngine` run. `closeAccountDatabase` now runs in that
   branch of the teardown.
6. **Same class as finding 1: CLI usage reconciliation read the same ownership without opening the
   database**, so every pass of a host that never launched a Codex lane degraded to partial
   coverage. `createCliReconciliationSources` uses the same opener.
7. **Same class as finding 5: `resolveCodexHome` in `codex-runtime` still trimmed the value.** The
   account probe and `readAccountStatus` read it, so they could read a different home from the
   lane. The rule now lives once, in `configuredCodexHome`, which both `resolveCodexHome` and
   `CodexHomeResolver` use.
8. **Finding 4 was stronger than the lexical path comparison.** The configured path is resolved
   lexically while a stored route is canonicalized, so a link in a parent directory defeated the
   comparison. Discovery now asks where a registered path leads now
   (`CodexHomeRegistry.claimsRoute`), which no link in a parent directory can defeat.

The reviewer also noted two asymmetries this change set keeps on purpose: a relative CODEX_HOME that
ends in a space, and a value of only spaces. Both are refused by the lane, which is the fail-closed
side, and neither names a usable home.

## Verification

- `npm run verify -- --related -p @ptah-extension/cli-engine,@ptah-extension/usage-analytics,@ptah-extension/codex-runtime,ptah-electron`:
  15 tasks, 15 succeeded.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-engine,@ptah-extension/auth-providers,@ptah-extension/usage-analytics,@ptah-extension/codex-runtime,ptah-electron`:
  10 tasks, 10 succeeded.
- Two regression tests were checked against the unfixed code and fail there: the epoch comparison
  after the filesystem read, and the ownership claim of a redirected home in discovery.
- The full `@ptah-extension/auth-providers` test target fails only on the known local-only
  `codex-account-usage.service.spec.ts` proxy-spelling test (1 failed, 3344 passed), and the full
  `ptah-electron` target only on the known `tunnel-key-core.spec.ts` harness test.
- The `checks` gates in CI form, each with its own exit code: check-home-paths self-test and
  `--all`, di-lint self-test and lint, degradation-audit self-test and lint, role-census self-test
  and lint, `validate-skill`, ui-class-audit test and lint, `test:scripts` plus `clean-stale-nx`,
  and `nx affected -t validate-deps`: all exit 0. `nx affected -t build` stays not-run by the
  project rule of D-53, which is not the same as passed; CI runs it.

## Owner follow-up: a launch on a default-options engine (2026-12-14)

The owner asked for one more test of the CLI finding: a Codex lane launch through a default-options
CLI engine composition, and not only through the unit doubles of
`codex-lane-runtime-composition.spec.ts`. `codex-lane-account-database.integration.spec.ts`
composes the registrars the CLI container composes for that path — real `persistence-sqlite`
services against a temporary database, the real session store, the real auth-provider services, and
the real Codex lane factory — and activates no Thoth runtime, which is what the default options do.
Two doubles stay: the Codex home coordinator, whose default opens a database under the real user
home, and the Codex home resolver, which points at the fixture home.

- The account database is closed after composition, the launch opens and migrates it by itself, and
  `usageRefForHome` returns the ambient reference. A second launch of the same home returns the same
  reference.
- Both tests fail against the unfixed code with `ProviderAccountStoreError('unavailable-storage')`,
  the same refusal the reviewer reported.
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false
  --runTestsByPath <both Codex lane specs>`: 15 passed.
- `npm run verify -- -t lint,typecheck -p cli-engine`: 2 tasks, 2 succeeded.

## Round 7 on head `124ad7f232`: two Major findings, both real, both fixed

`PtahCode Review` ran four lenses on the round-6 fixes and reported two Major findings against those
fixes. Both were verified by reading the code before any edit.

1. **The lazy opener honored a state the connection publishes too early** (comment `4910495369`).
   `SqliteConnectionService.openAndMigrate` assigns `this.database = db` before it awaits
   `applyAll`, and `isOpen` reads only that handle, so the state turns true while the schema is
   still incomplete. The opener checked `isOpen` before it awaited the open in flight, and the lane
   factory and the reconciliation sources each held their own attempt, so a second caller could
   query a half-migrated database and refuse a valid lane or report partial coverage. The attempt
   is now shared per connection in a `WeakMap` of `cli-account-database.ts`, awaited before the
   open state is honored, and forgotten once it settles, so a failed open is still retried. An open
   connection with no attempt of this process still counts as ready: the host awaited its
   migrations before it ran a command.

2. **`invalidateRoots` left the old roots in place while it resolved their replacement** (comment
   `4910495378`). The call only started a lookup. Until the new roots message arrived, the worker
   kept the previous snapshot and epoch, so a pass could commit rows and advance a cursor under the
   removed profile. The worker also starts its first pass before it reports `ready`, so an init
   payload read before the removal was scanned as well. Three changes close it: `invalidateRoots`
   revokes the Codex roots first with a forced send, which raises the worker's epoch at once;
   `spawn` withholds the Codex roots while an ownership change is unconfirmed, so Codex discovery
   stays paused from startup; and a `rootsGeneration` counter discards the result of a check the
   removal superseded, because that lookup read the account store before the change committed.

Verification of round 7:

- `cli-account-database.spec.ts` gained two cases (wait for the migrations of an open in flight;
  one open shared by the lane opener and the reconciliation opener). Both fail against the previous
  order of the checks.
- `usage-import-worker-client.spec.ts` gained three cases (revoke before the replacement lookup; a
  superseded check discarded; a worker started without Codex roots) and one case was extended.
  Each of the four fails against the code without the matching change.
- Focused Jest: cli-engine Codex lane and account database specs 20 passed; usage-analytics worker
  client, worker runtime and reconciliation 117 passed; Electron usage-import start and worker
  composition 24 passed.
- `npm run verify -- -t lint,typecheck -p cli-engine,usage-analytics`: 4 tasks, 4 succeeded.
  `npm run verify -- --related -p cli-engine,usage-analytics`: 2 tasks, 2 succeeded.
- Gates: `check-home-paths --all`, `degradation-audit:lint` and `di-lint:lint` all exit 0.

## Round 8 on head `b1824936d4`: three Major findings, all real, all fixed

`PtahCode Review` posted three Major findings, all against
`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts`, all against the
round-7 fix of the import worker. Two of them (`4910890742` and `4910890767`) describe the same
defect from two sides. Each was verified by reading the code, and the worker protocol was read
rather than assumed, before any edit.

1. **A removal during startup left the starting worker with the roots of the previous owner**
   (comments `4910890742` and `4910890767`). The round-7 guard in `spawn` covers only a change that
   is already known when the init payload is built. A removal that arrives after `spawn` posted
   `init` reached `invalidateRoots` and returned at `if (this.health !== 'running' || !child)`,
   because the worker was still `starting`. The worker had already received the old Codex roots and
   starts its own first pass before it reports `ready`, so that pass could commit rows and advance a
   cursor under the removed profile. The `ready` handler then only started a lookup; it did not
   revoke first, so the stale roots stayed installed for the whole lookup as well.
   `usage-import-worker-runtime.ts` settles whether the revoke can be delivered that early: `handle`
   dispatches `roots` to `setRoots` with no state gate, `init` applies its own roots synchronously
   before it awaits `compose`, and the composition reads the roots through a holder callback. A
   `roots` message that arrives while the worker composes is therefore applied, and the first pass
   reads the revoked set. The fix revokes for any live child and keeps only the lookup of the
   replacement on the `ready` handler, so one lookup still runs per change.

2. **A respawn dropped the queued restoration of the Codex roots** (comment `4910890754`). In
   `checkRoots`, `this.rootsOwnerChanged = false` ran before `sendRoots`, and `sendRoots` discards a
   message whose child is no longer `this.process`. A lookup that belonged to a worker that had
   exited therefore cleared the ownership flag without delivering anything, and the `finally` block
   compared against that same exited child, so it dropped the queued re-check as well. The
   replacement worker, started with no Codex root because the change was still unconfirmed, kept the
   empty set until the next ten-minute check. The fix clears the flag only while the child is still
   the live worker, requeues the check when it is not, hands a queued check to the live worker, and
   lets the `ready` handler of the next worker consume a check that is still queued when no worker
   is live.

Two CodeRabbit Minor comments on the round-7 commits were judged after them. Both are real and both
are fixed at the cause:

3. **The roots epoch did not cover a legacy descriptor** (comment `4910425943`,
   `usage-reconciliation.service.ts`). `validateRoot` returned true for a descriptor without a
   `homePath` before it read the epoch. A legacy wire root is a plain string, normalized to the
   ambient reference with no home, so a chunk collected under an obsolete snapshot committed. The
   epoch needs no home to compare against, so it now runs first and the `homePath` exemption stays
   only on the filesystem identity check. A Claude scan root and a descriptor without a
   `canonicalRoot` still return early, unchanged.

4. **A reopened account database outlived a run whose Thoth open failed** (comment `4910425921`,
   `with-engine.ts`). `activateThoth` catches a failed `openAndMigrate`, sets
   `refs.sqliteConnection = null` and still returns a truthy refs object, so `disposeThoth` closed
   nothing. A Codex lane then opens the same container connection by itself, and the teardown ran
   `closeAccountDatabase` only in the branch where no Thoth tier ran at all. The call now runs after
   either branch; its `isOpen` guard makes a close after a successful Thoth close a no-op.

Verification of round 8:

- `usage-import-worker-client.spec.ts` gained two cases: a starting worker revoked at once, and a
  queued check handed to the worker that replaced an exited one. Each fails against the code without
  its own change, proven by patching the change out, running the spec and patching it back.
- `usage-reconciliation.spec.ts` gained a legacy-root epoch case and `with-engine.spec.ts` a
  reopened-connection case. Each fails against its unfixed code, proven the same way.
- `npm run verify -- --related -p usage-analytics,cli-engine`: 2 tasks, 2 succeeded.

### Cross-family review of the round-8 diff

Codex and Claude both wrote code in this diff, Kimi and the Antigravity Claude and GPT pool are at
their limit, and Grok is rate limited, so Antigravity `gemini-4-neon` reviewed it. Its verdict is
`ship`: all four fixes close their window at the cause. It reported two Minor items inside the diff
and two pre-existing ones outside it. The report is
`impl/round8-review-antigravity.md`. Two were acted on:

- **A real gap in the test of the respawn fix.** The first test emits `ready` on the replacement
  before it releases the lookup of the exited worker, so the `ready` handler queues the check
  through the in-flight path and the `finally` hands it to the live worker. Both guards of the fix
  can be reverted and that test still passes. A companion case now settles the lookup of the exited
  worker **before** the replacement reports `ready`. With the handoff to the live worker kept and
  both guards reverted, only the companion case fails, which is the proof that it covers what the
  first case cannot.
- **The same defect class on one more teardown path.** The `SdkInitFailedError` path returns before
  the `try/finally` of `withEngine` and disposes the adapter, the host runtime and the container,
  but it did not close the account database. Resolving the provider tree can reach the Codex lane
  factory, which opens it, so that path now closes it as well.

One Minor item was judged and not changed: `rootsOwnerChanged` is cleared before `sendRoots`
confirms that `post` succeeded. A failed post leaves the worker holding the **revoked** Codex roots,
because `invalidateRoots` revoked before the lookup ran, so the worst case is an empty Codex set,
which imports nothing under a removed owner. `sendRoots` also leaves `sentRootsKey` unchanged after
a failed post, and the next check or the `ready` handler of the replacement restores the confirmed
set. Safety holds; only liveness degrades, and it is bounded.

The two pre-existing items outside the diff were not changed. The in-memory `discoveryKey` that
`stop()` does not restore cannot affect the forked import worker, which exits after `stop()`, and
nothing in this task restarts a reconciliation service in process.
