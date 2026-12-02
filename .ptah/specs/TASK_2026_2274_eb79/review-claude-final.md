# Code Logic Review — PR #1433 merge result (`feat/bots-phase-1` → `main`)

## Scope reviewed

Independent second opinion on the merge commit `3a3e72aaeb` (HEAD of
`chore/bots-phase-1-v2-sync`), focused on:

1. The 3 conflict resolutions in `3a3e72aaeb`: migration renumber
   (`0080_bots` → `0084_bots`), `libs/shared/src/index.ts` additive exports,
   `apps/ptah-electron/src/di/phase-4-handlers.ts` additive imports.
2. Persistence/RPC boundaries: `SqliteBotRepository`
   (`libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts`),
   `BotApplicationService`
   (`libs/backend/bots/src/lib/bot-application.service.ts`),
   `BotsRpcHandlers`
   (`libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts`),
   DI wiring (`register-bots-composition.ts` in both Electron and
   `cli-engine`, `register-bot-adapters.ts`, and the manifest-driven RPC
   registration path `register-rpc-surface.ts` / `wire-runtime.ts`).

Read whole files for the repository and application service, not only
changed hunks. Cross-checked `.ptah/specs/TASK_2026_2274_eb79/carry-forward.md`
and `decisions.md` first to avoid re-flagging accepted design decisions
(workspace-root canonicalization via `BotWorkspaceAuthorizationPort`, the
fixed-text + coded RPC error mapping, the `BOT_NOT_FOUND`-after-delete
tombstone behaviour, the phase-1 "no executor yet" retention gap) — those are
confirmed implemented as described and are not repeated here as new
findings.

Did not re-run `npm run verify` / `nx` (workspace-wide checks are
disallowed by this repo's memory-safety rule); evidence below is from
reading the committed merge-commit content directly with `git show
HEAD:<path>`, which is sufficient to prove the defect below without
executing anything.

## Five logic questions

### 1. How does this fail silently?

- `BotApplicationService.restore()` (`libs/backend/bots/src/lib/bot-application.service.ts:306-323`)
  contains a ternary, `enabled: current.archivedAt === null ? current.enabled : false`,
  that is unreachable in its true branch: the method returns early at line 312
  whenever `current.archivedAt === null`, so by line 318 `current.archivedAt`
  is always non-null and the expression always evaluates to `false`. It is not
  a silent *user-facing* failure today (the bot is simply always disabled on
  restore, which matches the "restore then let the user re-enable" intent),
  but it is a latent trap: a future edit to the early-return condition would
  silently change restore's enabled-state behaviour without the ternary ever
  signalling that its "keep enabled" branch is dead.
- `SqliteBotRepository.delete()` nulls `definition_json` and sets `deleted_at`
  but the `UPDATE ... WHERE id = ? AND revision = ?` (no `scope_kind`/
  `workspace_root` predicate) relies entirely on UUID uniqueness for
  correctness; this is safe only because ids are server-generated UUIDs. No
  current failure, but worth a comment at `sqlite-bot-repository.ts:247-260`
  so a future change (e.g. allowing caller-supplied ids) doesn't quietly
  reintroduce a cross-scope delete.

### 2. What user action produces unexpected behaviour?

Not from source changes, but from the committed test state: anyone running
`nx test bots` (or the bots project's Jest config) directly against this
merge commit gets two fully-red spec files, because the `beforeEach` in both
specs calls `open()`, which throws before any test body runs (see Blocking
issue below). This is "user action" in the sense of a developer merely
running the suite that CI runs for this project.

### 3. What input data produces a wrong answer?

- `BotApplicationService.get()` upgrades a found revision via
  `upgradeBotDefinition(raw)` and then checks
  `JSON.stringify(record.scope) !== JSON.stringify(current.scope)` (line 189).
  This is a reasonable identity check, but it compares via `JSON.stringify`
  with no key ordering guarantee between the two scope objects coming from
  different code paths (one from `readStoredBot`, one from
  `upgradeBotDefinition`). Both currently build `{ kind, workspaceRoot }` in
  the same field order, so this does not yet misfire, but it is a fragile
  equality check for an identity/authorization boundary; prefer a structural
  comparison (`kind` + `workspaceRoot` fields) over string equality.
- No other wrong-answer path found: `save()`'s optimistic-concurrency check
  (`current.revision !== expectedRevision` then re-verified by the `UPDATE
  ... WHERE revision = ?` row count) and `decode()`'s cross-check of the
  stored JSON definition against the row's own columns
  (`sqlite-bot-repository.ts:404-416`) both guard against a corrupted or
  concurrently-changed snapshot producing a silently wrong read.

### 4. What happens when a dependency fails?

- Repository failures: `SqliteBotRepository.normalize()` only converts
  `ZodError` and `SQLITE_CONSTRAINT*`/errcode-19 errors into
  `BotRepositoryError('invalid', ...)`; any other native SQLite failure
  (`SQLITE_BUSY`, `SQLITE_IOERR`, disk full, etc.) is rethrown unmodified
  (`sqlite-bot-repository.ts:459-473`). `BotApplicationService.repository()`
  catches this in its final `else` branch and maps it to
  `BotDomainError('PERSISTENCE_UNAVAILABLE', ...)` (`bot-application.service.ts:644-648`),
  and `BotsRpcHandlers.call()`'s outer catch logs and returns a generic
  `Error('Bot request failed.')` for anything that isn't a `BotDomainError`
  (`bots-rpc.handlers.ts:108-123`). So a raw dependency failure is correctly
  prevented from leaking a file path or driver detail to the renderer at
  every layer — this boundary is sound.
- DI/resolution failures: `BotsRpcHandlers.call()` wraps
  `this.resolveApplication()` in its own try/catch and converts any failure to
  `RpcUserError('Bot storage is unavailable.', 'PERSISTENCE_UNAVAILABLE')`
  (`bots-rpc.handlers.ts:58-67`), explicitly to avoid exposing DI token names
  or host paths. Correct.
- Retention participant failure: `delete()` catches a throwing
  `participant.inspect()` and converts it to
  `BotDomainError('BOT_RETENTION_UNAVAILABLE', ...)` (`bot-application.service.ts:331-345`)
  rather than letting the delete proceed on a false "no ownership" default —
  correct fail-closed behaviour.
- Catalog failure (`diagnostics()`): a throwing `catalog.read()` degrades to a
  single `CATALOG_UNAVAILABLE` warning diagnostic rather than failing the
  whole save/create (`bot-application.service.ts:524-538`) — an intentional,
  documented degrade, not a swallow, since the diagnostic is visible to the
  caller.

### 5. What is missing that the requirements never mentioned?

- A re-check of `participant.inspect(current).activeWork` immediately before
  the destructive `repository.delete()` call. The code's own comment
  acknowledges the gap ("Active work could start after inspect; phase 1 has
  no executor yet.", `bot-application.service.ts:358`) so this is a known,
  accepted phase-1 limitation rather than an unreviewed oversight, but it is
  still a real TOCTOU window the requirements don't name an acceptance
  criterion for.
- No explicit test (in this diff) exercising a non-constraint SQLite failure
  (e.g. a thrown `SQLITE_BUSY`) through the full repository → application →
  RPC chain to prove the generic-message fallback path. The code reads as
  correct by inspection (section 4 above), but it is unverified by a test in
  this PR's suite.

## Failure modes

### Bots spec files reference a migration version the committed registry no longer has

- Trigger: running `bot-retention.spec.ts` or `bot-schema-upgrades.spec.ts`
  as committed in the merge commit.
- Symptom: every test in both files throws `Error('Bots migration missing')`
  from the shared `open()` helper's `beforeEach`, i.e. a 100% failure rate for
  both suites, not a partial/flaky failure.
- Evidence:
  - `git show HEAD:libs/backend/bots/src/lib/bot-retention.spec.ts` line 36:
    `const migration = MIGRATIONS.find((entry) => entry.version === 80);`
  - `git show HEAD:libs/backend/bots/src/lib/bot-schema-upgrades.spec.ts`
    line 36: identical `=== 80` check.
  - `git show HEAD:libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
    has no `version: 80` entry at all — the registry goes
    `..., { version: 79, ... }, { version: 81, ... }, { version: 82, ... },
    { version: 83, ... }, { version: 84, name: '0084_bots', sql: sql0084Bots }`.
    The bots migration itself lives at version 84 in the committed state (the
    merge's own renumbering, confirmed correct and gap-free from 81 upward).
  - The `beforeEach` at `bot-retention.spec.ts:145-147` calls `open()`
    unconditionally for every test in the `describe` block; `open()`
    (line 33-37) throws when `migration?.sql` is falsy.
  - This matches *exactly* the risk `decisions.md` (lines 8-22) and
    `carry-forward.md` claim was already fixed ("hardcode `version === 80`
    and were fixed to `84`"), but the fix is **not part of the merge commit**:
    `git diff HEAD -- libs/backend/bots/src/lib/bot-retention.spec.ts
    libs/backend/bots/src/lib/bot-schema-upgrades.spec.ts` shows an
    *uncommitted* working-tree edit changing `=== 80` to `=== 84` in both
    files. As of `3a3e72aaeb`, the PR's own committed tests are broken.
- Current handling: none — the fix exists only as an uncommitted local diff
  in this worktree, not in any commit on the branch that was merged.
- Recommendation: commit the `80` → `84` fix in both spec files (the
  working-tree edit already does the right thing) before this merge is
  treated as reviewed/mergeable. Re-run
  `npx jest --config libs/backend/bots/jest.config.ts --runInBand
  --coverage=false --runTestsByPath libs/backend/bots/src/lib/bot-retention.spec.ts
  libs/backend/bots/src/lib/bot-schema-upgrades.spec.ts` after committing to
  confirm green.

### Migration version gap at 80 (pre-existing, not a defect)

- Trigger: reading `migrations/index.ts`'s version sequence in isolation.
- Symptom: looks like a hole in the "ascending order, no gaps" invariant the
  file's own header comment states.
- Evidence: `origin/main`'s own `migrations/index.ts` already skips 80
  (`79` → `81`; confirmed via `git show origin/main:libs/backend/persistence-sqlite/src/lib/migrations/index.ts`).
  This PR did not introduce the gap — a prior sync vacated 80 for the bots
  migration and main's own history never reused it.
- Current handling: `SqliteMigrationRunner.applyAll()`
  (`migration-runner.ts:88-101`) sorts migrations by `version` and tracks
  applied versions in a `Set`, with no assumption of contiguity — a gap is
  harmless to the runner.
- Recommendation: none required; noted only so the finding above isn't
  conflated with this harmless, pre-existing gap.

## Blocking issues

### Committed bots test suites fail unconditionally on the merge commit

- File: `libs/backend/bots/src/lib/bot-retention.spec.ts:36`,
  `libs/backend/bots/src/lib/bot-schema-upgrades.spec.ts:36`
- Scenario: CI or any local run of the `bots` project's test target against
  commit `3a3e72aaeb` (no further uncommitted changes applied).
- Impact: both files' entire test suites fail at `beforeEach`, i.e. the merge
  result as actually committed does not pass its own tests. This blocks
  treating the PR as green; it is not a hypothetical edge case.
- Fix: commit the `=== 80` → `=== 84` correction in both files (already
  staged as an uncommitted change in this worktree) as part of this branch
  before merge.

## Serious issues

None found beyond the blocking issue above. The repository/RPC/DI boundary
logic (optimistic concurrency, tombstone exclusion, avatar claim/scope
checks, error-code mapping exhaustiveness, manifest-driven RPC registration)
held up under tracing; see Data flow below.

## Moderate and minor issues

- Moderate: `bot-application.service.ts:358` — documented TOCTOU window
  between `participant.inspect()` and `repository.delete()`; acceptable for
  phase 1 (no executor exists yet) but should get an explicit tracking note
  or re-check once an executor lands, since nothing currently re-verifies
  `activeWork` at the point of the destructive call.
- Minor: `bot-application.service.ts:318` — dead conditional in `restore()`
  (`current.archivedAt === null ? current.enabled : false` always evaluates
  to `false` given the early return at line 312). Harmless today; simplify to
  `enabled: false` with a comment, so a future reader doesn't mistake it for
  live branching logic.
- Minor: `bot-application.service.ts:189` — scope identity check via
  `JSON.stringify` equality instead of structural field comparison; works
  today because both producers emit the same key order, but is fragile for
  an authorization-adjacent check.

## Data flow

1. RPC call arrives at `BotsRpcHandlers.call()` → params parsed against
   `BotsRpcSchemas[method].params` (zod) before anything else runs — OK,
   satisfies "validate RPC input" boundary rule.
2. Application resolved lazily via `resolveApplication()`; failure converted
   to a safe `RpcUserError` — OK.
3. `workspace.getWorkspaceFolders()` supplies the *host's* current open
   roots, never a renderer-supplied path, into `app.get/update/archive/...` —
   OK, matches the carry-forward's "never trust a renderer path" requirement.
4. `BotApplicationService.find()` builds a scope set from `{user} +
   authorized(open roots)` and fails closed with `BOT_REVISION_CONFLICT` if
   the same id resolves in more than one scope — OK, no cross-scope
   ambiguity.
5. `authorize()` canonicalizes a workspace root through
   `BotWorkspaceAuthorizationPort` before it ever reaches the repository's
   exact string comparison — OK, addresses the previously-flagged
   case-sensitivity risk.
6. `SqliteBotRepository` wraps every mutating op in `atomic()`
   (`BEGIN IMMEDIATE` / `COMMIT`/`ROLLBACK`), rejects nested transactions, and
   re-verifies the row count on the final `UPDATE` even after an earlier
   `SELECT`-based check — OK, protects against intra-process races; a rollback
   failure is logged but the original error is still thrown, not swallowed —
   OK.
7. Errors cross back up through `normalize()` → `BotDomainError` mapping
   (exhaustive over `BotRepositoryErrorCode`) → `RpcUserError` with a fixed,
   non-leaking message and a coded `error.code` — OK, "errors must not leak"
   and "return coded RPC errors" boundaries both hold.
8. Gap: step 6's destructive `delete()` has no re-check of `activeWork`
   immediately before the `UPDATE`, relying solely on the earlier
   `inspect()` call (see Moderate issue above).

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Migration renumbered 0080→0084, registry ascending, no stray `80`/`0080` refs in non-test code | COMPLETE | None — index.ts, 0084_bots.ts/.spec.ts, sqlite-bot-repository.spec.ts, bots-host-compatibility.spec.ts all reference 84/0084 correctly. |
| No stray hardcoded `version === 80` in bots specs | PARTIAL | `bot-retention.spec.ts` and `bot-schema-upgrades.spec.ts` still say `=== 80` **in the committed merge commit**; the `=== 84` fix exists only as an uncommitted working-tree diff. |
| `libs/shared/src/index.ts` additive export conflict resolved | COMPLETE | Both `rpc-bots.*` and `rpc/machine-security-profile` exports present. |
| `phase-4-handlers.ts` additive import conflict resolved | COMPLETE | Both `registerBotsComposition` and the `node:os`/`node:path` imports/usages present and call sites intact. |
| Transaction/rollback correctness for bots persistence | COMPLETE | `atomic()` correctly isolates and rolls back; no partial-commit path found. |
| Tombstone/soft-delete handling | COMPLETE | `list`/`get` exclude `deleted_at IS NOT NULL`; `delete()` nulls definition content per retention choice. |
| Workspace-root scoping / authorization-bypass resistance | COMPLETE | Canonicalized via `BotWorkspaceAuthorizationPort`; ambiguous cross-scope ids fail closed. |
| RPC error-code mapping completeness | COMPLETE | `BotRepositoryErrorCode` → `BotDomainError` mapping is exhaustive (TS would fail to compile otherwise); `BotDomainError` → `RpcUserError` mapping never leaks raw details. |
| No swallowed errors on bots failure paths | COMPLETE | Every catch observed either rethrows a typed error or degrades to an explicit, visible diagnostic — none discard a failure silently. |

Implicit requirements not addressed: a re-verification of `activeWork`
immediately before the destructive delete (explicitly deferred by the code's
own comment, not silently missed).

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Concurrent update to same bot (optimistic lock) | YES | `expectedRevision` check + re-verified `UPDATE ... WHERE revision = ?` row count | None |
| Delete after a prior delete (double tombstone) | YES | `get()` excludes `deleted_at IS NOT NULL`, so a second delete sees `not-found` | None |
| Bot id ambiguous across open workspace roots | YES | `find()` throws `BOT_REVISION_CONFLICT` on a second match | None |
| Avatar quota exceeded | YES | `stageAvatar()` sums unclaimed bytes and fails with `quota` before insert | Claimed images remain unbounded in total (pre-existing, already in carry-forward as a known phase-1 limit, not re-flagged here) |
| Non-constraint SQLite failure (disk full, busy) | YES (by inspection) | Falls through `normalize()` unchanged, caught by `BotApplicationService.repository()`'s final `else`, mapped to `PERSISTENCE_UNAVAILABLE` | No test in this diff exercises this path end-to-end |
| Bots test suite as actually committed | NO | N/A | `=== 80` hardcode breaks every test in two spec files (Blocking issue above) |
| Active work starting between inspect and delete | NO | Comment acknowledges the gap; no re-check | Accepted phase-1 limitation, not newly introduced |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: the merge commit's own `bots` test suite (`bot-retention.spec.ts`,
  `bot-schema-upgrades.spec.ts`) fails 100% of its tests as committed, because
  the migration-renumber fix for these two files was never actually
  committed to the branch — it exists only as an uncommitted edit in this
  worktree.
- What a robust implementation would add: (1) commit the `80`→`84` fix in
  both spec files; (2) a repository-layer or CI guard (grep check or lint
  rule) that fails fast when a spec hardcodes a migration `version` number
  instead of importing the named constant, so a future renumber can't recreate
  this exact failure silently; (3) an explicit `activeWork` re-check
  immediately before `repository.delete()` once a real work executor exists.

VERDICT: CHANGES_REQUESTED
