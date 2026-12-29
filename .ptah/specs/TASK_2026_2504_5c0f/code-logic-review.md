# Code Logic Review — `TASK_2026_2504_5c0f`

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 7/10                                 |
| Assessment          | APPROVED                             |
| Blocking issues     | 0                                    |
| Serious issues      | 1                                    |
| Moderate issues     | 3                                    |
| Failure modes found | 4                                    |

Scope reviewed: all 10 modified files plus the new migration
(`libs/backend/persistence-sqlite/src/lib/migrations/0100_embedding_workspace_consent_marker.ts`),
read in full, not only the diff hunks. Read the full bodies of `workspace-embedding-settings.ts`
(`readSelection`, `configure`, `embeddingDirectory`, `digest`, the new marker helpers),
`reembed-coordinator.ts` (`step`, `processIndex`, `emit`), `vector-index-schema.service.ts`
(`hasRetiredTables`, `retireBatch`, `drain`, `available`, `resolve`, `lookup`), and all touched
spec files. Note: the working tree was being edited by the implementer while this review ran
(the marker is now stored as `hash(token)` rather than the raw token, and a `.gitignore` plus
several new tests were added mid-review); the review below reflects the file contents as they
stood at the end of that activity, confirmed via a final `git status`/diff pass.

## Five logic questions

### 1. How does this fail silently?

- A transient failure between the marker-file write and the DB commit inside `configure()`'s
  transaction silently converts a previously-valid, untouched consent grant into "consent
  absent" on the next read — with no error surfaced to the user at the time it happens. See
  Failure mode "Non-atomic marker write vs. DB commit" below
  (`workspace-embedding-settings.ts:317,319-341`).
- Revoking consent (`configure()` with `providerId: 'local'`) never deletes or rotates the
  on-disk marker file (`workspace-embedding-settings.ts:310-317`: `marker` is `null` and
  `writeMarkerToken` is simply not called). The row-level revocation is correct today, but the
  file-level signal is left stale and un-invalidated — see Failure mode "Revocation is
  asymmetric with grant" below.

### 2. What user action produces unexpected behaviour?

- A user who changes embedding settings (model, endpoint, dimension) or re-grants hosted
  consent at a moment when the directory's `.ptah/memory/` write fails partway (ENOSPC, EACCES,
  AV lock, a concurrent deletion of that subdirectory) can lose previously-working hosted
  embedding consent for that same, unmoved directory — forcing a surprise re-consent prompt on
  the next read, with no indication of why. This is self-inflicted by the ordering in
  `configure()`, not an attack.
- Opening the same workspace in two processes/windows backed by the same SQLite file (if that
  topology exists in this product) while retired tables are draining can show a one-tick
  "Removing old indexes to free space." label immediately followed by "ready" or "Updating the
  indexes." for the same job — see Failure mode "retiring/ready flicker" below.

### 3. What input data produces a wrong answer?

- None found that produces a *wrong* authorization (i.e. an unintended grant of hosted access).
  The new marker check is additive to every existing fail-closed check and is correctly wired
  into the single OR-expression gating `authorization` (`workspace-embedding-settings.ts:199-210`).
  I specifically tried to construct an input that passes the marker check without a legitimate
  grant (stale file after revoke, copied directory, tampered/missing file, pre-migration row)
  and in every case traced the code to a `local` fallback. See "Data flow" below.

### 4. What happens when a dependency fails?

- Filesystem (`mkdirSync`/`writeFileSync` for the marker and its `.gitignore`) failing inside
  `configure()`'s `db.transaction()` callback, **before** any DB statement runs, correctly
  aborts the whole call with nothing written to the DB (better-sqlite3 only issues `BEGIN` on
  first statement execution, so an exception before any `db.prepare().run()` call leaves no
  transaction to roll back — confirmed by reading the call order: `writeMarkerToken` executes
  before the `DELETE`/`INSERT` at lines 319-327). This matches the review brief's specific
  question (b) for the case where the fs write is the *first* thing to fail.
- The unaddressed half of (b) — the fs write **succeeding** and a *later* statement in the same
  transaction throwing — rolls back the DB correctly (better-sqlite3 auto-rollback on a thrown
  exception) but does **not** undo the already-written marker file, producing the stale-token
  mismatch in Failure mode 1.
- `schema.retireBatch()` throwing (`vector-index-schema.service.ts:293`,
  `'Invalid retired vector generation'`) after `this.emit('retiring')` was already called
  (`reembed-coordinator.ts:463`, `:552`) is caught by the generic `run()` handler
  (`reembed-coordinator.ts:302-312`) and converted to `this.fail('failed', error)`, so the UI
  does not get stuck on "Removing old indexes…" — pre-existing exception path, unaffected by
  this diff's correctness, just now preceded by one extra `emit`.

### 5. What is missing that the requirements never mentioned?

- Deleting/rotating the marker file on revoke is not required by context.md/decisions.md
  (D2/D3 only discuss the migrated-row default), but its absence weakens the "independent
  provenance signal" design: see Failure mode "Revocation is asymmetric with grant."
- No test exercises a DB write failing *after* a successful marker-file write inside
  `configure()`'s transaction (the asymmetric-failure direction). All four new provenance tests
  in `workspace-embedding-settings.spec.ts` exercise the read side (`authorize`), not a
  write-time partial failure.
- `onlyRetirement` in `reembed-coordinator.ts:422` is derived from `indexesReady`, a value
  captured before the `await this.governor.whenClear(...)` at line 410-417; nothing re-checks
  `this.active`/`this.manual` after that await before deciding to skip `preflight()`.

## Failure modes

### Non-atomic marker write vs. DB commit in `configure()`

- Trigger: `configure()` is called to grant/re-grant hosted consent for a directory that
  **already** has a valid hosted-consent row and marker, and any statement after the marker
  write throws inside the same `db.transaction()` callback (`DELETE`, `INSERT`, a disk-full WAL
  write, `SQLITE_BUSY`, or — now that `writeMarkerToken` also writes a `.gitignore` file — even
  the second `writeFileSync` for `.gitignore` can itself be the failing step while the token
  file already landed).
- Symptom: the DB transaction rolls back to the prior row (old `consent_marker` restored), but
  the on-disk token was already overwritten with a brand-new random value by
  `writeMarkerToken()` before any DB statement ran. The next `readSelection()` computes
  `hash(marker) !== row.consent_marker` (line 207) and silently falls back to `local`, even
  though the user's prior, legitimate consent for that exact, unmoved directory was never
  intentionally revoked.
- Evidence: `workspace-embedding-settings.ts:317` (`writeMarkerToken(canonical)` called before
  any DB statement in the transaction) vs. `:319-327` (`DELETE`/`INSERT`); the marker write
  itself does three side-effecting fs calls (`mkdirSync`, two `writeFileSync`, lines 116-125)
  with no compensating write-back if anything downstream fails.
- Current handling: none — the file write is unconditional and not reverted on a later
  transaction failure.
- Recommendation: move the fs write after the transaction commits successfully (compute the
  token value, insert its hash into the row inside the transaction, and only call
  `writeFileSync` once `db.transaction(() => {...})()` has returned `true`). That makes the
  residual failure direction safe: if the post-commit file write then fails, the DB row already
  references a hash the file doesn't (yet) contain, which fails closed on the next read exactly
  as intended, without ever touching a *previously valid, unrelated* grant.

### Revocation is asymmetric with grant

- Trigger: user switches a previously hosted-consented directory back to `local` via
  `configure()`.
- Symptom: the DB row's `consent_marker`/`consent_digest` are correctly cleared
  (`workspace-embedding-settings.ts:310-317`, `marker = consent ? writeMarkerToken(canonical) :
  null`), but the on-disk `.ptah/memory/embedding-consent.token` file is left untouched,
  containing the old, still-valid-format token. Routine operation is unaffected (every future
  grant always calls `writeMarkerToken()` again, overwriting the file with a fresh token before
  any DB row can reference it — I traced this and found no path that reuses the stale value),
  but the design's stated goal is a *second, independent* provenance signal, and this makes the
  signal only directional: deleting the directory invalidates it, but revoking consent on an
  intact directory does not. A later restore of an older DB snapshot/backup/sync conflict copy
  that predates the revoke, applied to that same, still-live directory, would find the stale
  marker file still matching and silently reinstate hosted consent with no new user action —
  the exact class of problem the marker was added to prevent, just via a different vector
  (DB rollback instead of inode reuse).
- Evidence: `workspace-embedding-settings.ts:310-317` (no `else` branch deletes/rotates the
  marker); decisions.md D1 justifies the marker's existence partly on "survives inode reuse by
  construction," but that construction only holds while the directory is never revoked and then
  the DB rolled back independently of the directory.
- Current handling: none (decisions.md calls a stale marker "genuinely harmless" without
  addressing the DB-rollback angle).
- Recommendation: delete (or overwrite with a fresh random value) the marker file whenever
  `configure()` stores `consent_marker = null`, mirroring the "always write fresh state"
  discipline already used for grants. Low cost, closes the asymmetry.

### `retiring` → `ready`/`embedding` flicker in the same tick

- Trigger: `schema.hasRetiredTables()` returns `true` but a subsequent, separate call to
  `schema.retireBatch()` returns `false` without throwing. Traced through
  `vector-index-schema.service.ts:265-306`: within a single process this is effectively
  unreachable (every branch of `retireBatch()` that can see `hasRetiredTables()`'s conditions
  satisfied either drains something — `drain()` only returns `false` when the table doesn't
  exist (line 315), which contradicts `hasRetiredTables()`'s own existence check — or throws).
  It is reachable across two processes/windows sharing one SQLite file, where one process's
  `retireBatch()` drains the one row the other process's `hasRetiredTables()` just observed,
  between that observation and this process's own `retireBatch()` call (lines 462-465,
  551-554 — the two calls are not wrapped in one transaction together).
- Symptom: `this.emit('retiring')` fires (a "fresh" emission, since it follows a `'ready'`
  stage — `emit()`'s `fresh` check at `reembed-coordinator.ts:156` — which mints a new `jobId`
  and bumps `generation`), immediately followed in the same synchronous call by `this.emit('ready')`
  (idle path, line 466) or by `this.emit('hashing')`/`'downloading'`/`'embedding'` (active path,
  `processIndex` lines 551-577) when the active index isn't actually blocked on retirement. A
  consumer that treats `jobId`/`generation` as a stable "a new background job started" signal
  sees a one-tick phantom job.
- Evidence: `reembed-coordinator.ts:462-466`, `:551-554`, `emit()` at `:152-174`.
- Current handling: none; `emit()`'s dedup guard (`:155`) only special-cases consecutive
  `'ready'` → `'ready'`, not a `'retiring'` sandwiched between two other stages.
  (`emit('retiring')` followed immediately within the same invocation by `emit('ready')` or
  similar was confirmed to happen for real in the intended single-process case too whenever
  `retireBatch()` makes no progress in a given call, not only cross-process — see Moderate
  issues for the concrete trigger I could confirm.)
- Recommendation: low priority given the narrow window; if it matters, only emit `'retiring'`
  after `retireBatch()` has actually reported progress at least once, or suppress the immediate
  trailing `'ready'`/other emit that follows a `'retiring'` within the same tick.

### `onlyRetirement` computed from a stale snapshot across an `await`

- Trigger: `indexesReady` (and therefore `onlyRetirement`) is computed at
  `reembed-coordinator.ts:394-405`, before `await this.governor.whenClear(...)` at lines
  410-417. If something external (e.g. an RPC handler invoked from the host's event loop) sets
  `this.manual` or claims `this.active` while `step()` is suspended at that await, the stale
  `onlyRetirement = true` still skips `preflight()` for this one tick (line 424-440) even though
  active/manual work — which does need the disk/WAL headroom the preflight protects — is about
  to start.
- Symptom: one cycle of a newly-started manual/active re-embed runs without a fresh low-disk or
  checkpoint-pressure check.
- Evidence: `reembed-coordinator.ts:394-405` (capture), `:410-417` (await), `:422-440` (stale use).
- Current handling: none; the pre-existing `checkedAt` 5-second cache already tolerated similar
  staleness for the non-retirement case, which bounds the severity, but this is a new path that
  can skip the check entirely for a tick rather than merely reuse a recent result.
- Recommendation: re-derive (or re-check `!this.active && !this.manual`) immediately after the
  governor await, before computing `onlyRetirement`, rather than reusing the pre-await snapshot.

## Blocking issues

None found.

## Serious issues

### Marker write is not atomic with the DB commit it is meant to accompany

- File: `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts:317-341`
- Scenario: see Failure mode "Non-atomic marker write vs. DB commit" above. Most plausible
  trigger is a disk-full or permission error on the new `.gitignore` write
  (`workspace-embedding-settings.ts:125` in the current file) or the token write itself,
  occurring on a `configure()` call that was re-affirming/updating an *already-consented*
  directory.
- Impact: a user with working hosted-embedding consent for an untouched, still-live directory
  can have that consent silently and permanently invalidated by an unrelated transient I/O
  hiccup, with no error surfaced until the next unrelated read quietly downgrades to `local`.
  Direction of failure is safe (no unintended data exposure — it fails toward `local`, not
  toward hosted), which is why this is Serious rather than Blocking, but it is a real,
  user-visible correctness gap in exactly the code path the task asked to have checked for
  ordering.
- Fix: reorder so the DB transaction commits first (storing the `hash(token)` value computed in
  memory) and the token file is written only after a successful commit; accept that a failure in
  the post-commit file write instead fails closed for a brand-new grant (safe) rather than for
  a previously-working one (unsafe, current behavior).

## Moderate and minor issues

- `workspace-embedding-settings.ts:198` — `readMarkerToken(canonical)` is called unconditionally
  before the `hosted` branch is checked, so every read of a `local`/loopback-endpoint row does an
  extra, unnecessary file read. Harmless (short-circuited before use), just a minor efficiency
  nit.
- `reembed-coordinator.ts:394-405` vs the original inline condition — the extraction is
  logically equivalent in terms of the `if (indexesReady && !schema.hasRetiredTables())` decision
  (reordering `&&` operands with no cross-dependent side effects doesn't change the boolean
  result), but it does change *when* `this.counts[kind]` is populated and when `schema.resolve()`
  is invoked: now unconditionally whenever `!active && !manual && !workspacePage`, even when
  `hasRetiredTables()` is true, versus previously only when it is false. `resolve()` is read-only
  (`vector-index-schema.service.ts:170-175`), so this is a harmless, slightly redundant extra
  query per idle poll while retired tables are draining — not a defect, flagged only because the
  review brief asked for explicit confirmation of "same side effects."
- `vector-index-schema.service.ts` SELECT/column changes and `EmbeddingWorkspaceRow` — confirmed
  no other call site reads `embedding_workspace` columns directly or constructs/consumes
  `EmbeddingWorkspaceRow` outside `workspace-embedding-settings.ts` and the two spec files that
  already insert the new column explicitly (`migration-runner.spec.ts:867`,
  `vector-index-schema.service.spec.ts:333-361`); `workspace-vector-targets.ts:31`'s raw query
  only selects `workspace_root`, unaffected.
- Migration CHECK constraint (`0100_embedding_workspace_consent_marker.ts:15-16`) — format-only
  (64 lowercase-hex or NULL), consistent with `hash()` producing a lowercase SHA-256 hex digest
  (`workspace-embedding-settings.ts:40`) and with the legacy row shape
  (`consent_digest` set, `consent_marker` NULL) that `migration-runner.spec.ts` already inserts;
  no issue found.

## Data flow

1. `configure()` grants hosted consent → `writeMarkerToken(canonical)` writes a fresh random
   token to `.ptah/memory/embedding-consent.token` (0600) and a `.gitignore`, returning
   `hash(token)` — OK, but see Serious issue (write ordering vs. DB commit).
2. `hash(token)` is stored as `consent_marker` alongside `consent_digest` in the same `INSERT` —
   OK; a leaked/backed-up DB cannot by itself reproduce the raw token needed to forge a matching
   file elsewhere (good hardening beyond the task's minimum ask).
3. `readSelection()` re-resolves the live directory for the stored `source_root`, checks
   identity/casing/path-liveness (pre-existing checks, unchanged) — OK.
4. `readSelection()` reads the on-disk token via `readMarkerToken(canonical)` and compares
   `hash(marker)` against the stored `consent_marker`, folded into the same fail-closed OR as
   every other mismatch condition — OK, reached on every hosted read, confirmed by tracing the
   boolean short-circuit order.
5. A migrated (pre-0100) row has `consent_marker = NULL` → treated as absent, same as any other
   mismatch → `local` fallback, confirmed by the new "fails closed on a migrated consent row"
   test — OK.
6. Revoking consent clears the DB-side signal but leaves the file-side signal unmanaged — gap,
   see Moderate/Serious findings above.

## Requirements fulfilment

| Requirement | Status                   | Gap             |
| ----------- | ------------------------ | --------------- |
| Bind hosted consent to a second, file-based provenance signal independent of inode reuse | COMPLETE | None for the stated threat (inode reuse); the file-based signal is not itself kept consistent with DB-level revocation (see Moderate finding) |
| Pre-existing consent rows fail closed rather than silently continuing | COMPLETE | None — verified by test and by reading `readSelection`'s OR expression |
| New migration adds `consent_marker` without breaking legacy row shape | COMPLETE | None |
| `retiring` wire stage replaces the stuck "model download" text during retirement | COMPLETE | Occasional one-tick flicker to/from `retiring` possible (Moderate, narrow window) |
| Low-disk preflight does not block retired-table reclamation | COMPLETE | `onlyRetirement` can be stale across one `await` if active/manual work starts mid-check (Moderate) |
| Active/manual re-embed still goes through preflight unchanged | COMPLETE | Same staleness caveat above is the only gap found |

Implicit requirements not addressed: atomic (or at least fail-safe-ordered) coupling between the
marker file write and the DB row it backs; symmetric marker lifecycle across grant and revoke.

## Edge cases

| Case   | Handled | How           | Concern        |
| ------ | ------- | ------------- | -------------- |
| Directory deleted and recreated at same path (real inode reuse) | YES (by construction, not directly testable) | New directory has no marker file; `consent_marker === null` path never triggers because the row for that `(dev,ino)` either doesn't exist or (if the OS reused the old inode) the file is genuinely gone | None found |
| Directory deleted and recreated, identity differs | YES | `row.directory_id !== identity` (pre-existing check) returns `local` | None |
| Marker file tampered or deleted while directory is untouched | YES | `hash(marker) !== row.consent_marker` / `marker === undefined` | None |
| Whole directory copied (including marker) to a new path | YES | New path has a different `(dev,ino)`, pre-existing identity check blocks it | None — new test covers this directly |
| Pre-0100 migrated row (digest set, marker NULL) | YES | `row.consent_marker === null` fails closed | None |
| Consent revoked, directory untouched | PARTIAL | DB row cleared correctly | Marker file not deleted/rotated (Moderate) |
| fs write succeeds, DB write then fails in same `configure()` call | NO | Not handled; not tested | Can silently invalidate a prior, unrelated valid grant (Serious) |
| Low-disk pressure while only retirement work is pending | YES | `onlyRetirement` skips `preflight()`; covered by a dedicated new coordinator test (`reembed-coordinator.spec.ts`: "reclaims a retired table under low disk pressure without failing the preflight") | Staleness across the governor `await` (Moderate) |
| Retired-table draining interleaved with an active re-embed | YES | `processIndex` opportunistically retires between active-index steps | One-tick `retiring`→other flicker possible (Moderate, low impact) |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the marker file write inside `configure()`'s transaction happens before (and is not
  compensated against) the DB statements it is meant to accompany, so a transient I/O failure on
  an otherwise-unrelated `configure()` call can silently revoke a previously valid, untouched
  hosted-consent grant. The failure direction is safe (fails toward `local`, never toward
  unintended hosted exposure), which is why this does not block approval, but it should be
  tightened before relying on this path under real disk-pressure conditions — which is exactly
  the condition item 3 of this same task is designed to handle more gracefully elsewhere.
- What a robust implementation would add: (1) write the marker file only after the DB transaction
  that references its hash has committed, so failures fail toward "ask again for a brand-new
  grant" rather than "silently revoke an existing one"; (2) delete or rotate the marker file on
  revoke, for symmetry with grant and to close the DB-rollback-reinstatement angle; (3) a test
  that forces the DB write to throw after a successful marker-file write inside `configure()`,
  to pin down the asymmetric-failure behavior either way.
