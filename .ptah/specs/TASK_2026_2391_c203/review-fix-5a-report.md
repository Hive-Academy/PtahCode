# Review fix 5a: memory-trigger re-key hold findings

Scope: `libs/backend/memory-curator/src/lib/triggers/` (the trigger service, the pending re-key
hold, and their specs). This work was done by two subagents in turn: the first made the source
fixes and stopped at its budget, and the second added the spec cases and ran the checks. The
coordinator deleted the duplicate `triggers/capture-owner-revalidation.ts`. The service now
imports `sameCaptureOwner` from `../curator-bot-access` (`curator-bot-access.ts:68`). That
version also compares the partition's kind, root and `ownerBotId`, and it accepts
`after: CaptureOwnerResolution | null`.

## Finding 1 (blocker): stale owner across the transcript read

- New private method `ownerStillCurrent(sessionId: string, cwd: string, stage: string, before: CaptureOwnerResolution): boolean`
  at `memory-trigger.service.ts:1351`. It calls `resolveCaptureOwner` again, which checks the
  hold first. It returns false in three cases: the id is held now, the resolver defers, or
  `!sameCaptureOwner(before, after)`. In the last case it logs `capture deferred` with
  `code: 'OWNER_CHANGED'`.
- Live pass `runCuratePass`: the check sits at the top of the post-read `try`
  (`:1493`). If it fails, the slot is refunded (`:1494`) and the pass returns `deferPass(...)`.
  The `finally` releases the in-flight claim. Nothing is drained or curated.
- Boot callback: the check runs after the transcript read (`:1788`). If it fails, the slot is
  refunded (`:1795`) and the callback returns `'failed'`.
- **Behaviour change:** when the pre-read owner lookup defers (`owner === null`, `:1466`), the
  hourly slot is now refunded too (`:1470`). Before, that slot was spent.

## Finding 2 (major): a typed refusal whose marker failed

- New private method `protectRefusedDestination(from: string, to: string): void` at `:542`.
  `applyRekey` calls it on the typed `MemoryOwnershipError` path (`:526`). It returns early in
  two cases:
  - `to` has a provenance row: the refusal is durable.
  - `from` has no bot provenance: the session is ordinary and stays as it was.

  If either lookup throws, or `from` is a bot and `to` has no row, it logs a warning and calls
  `rekeyHold.holdRefused(to)` (`:561`).
- `pending-rekey-hold.ts`:
  - `Entry.rekey` is now `PendingRekey | null` (`:22`).
  - New `holdRefused(finalId: string): void` (`:57`). It holds the id as refused for the life
    of the process, with no retry. If a pending entry exists, it refuses that entry instead.
  - `runRetry` returns early when `rekey === null` (`:116`).

## Finding 3 (minor): held ids spent hourly slots

- `curateSessionForTaskEnd` checks the hold before `tryAcquire` (`:842`). A held id returns
  `{ kind: 'failed', reason: null, observations: 'kept', transcript: 'read-failed' }`.
- `tryEpisodeCurate` returns `null` for a held id before `tryAcquire` (`:1151`).
- The boot callback already checked the hold before the slot. It is unchanged.

## Finding 4: `setCaptureHoldCheck` wiring

- The constructor calls `this.curator.setCaptureHoldCheck((id) => this.rekeyHold.isHeld(id))`
  (`:299`). The other lane added the curator method (`memory-curator.service.ts:393`).
- `setCaptureHoldCheck: jest.fn()` was added to the curator fakes in these specs:
  - `memory-trigger.service.spec.ts` (5 fakes, by the first subagent)
  - `memory-trigger.{boot-defer,boot-scan-budget,coalesce,integration}.spec.ts` and
    `task-end-hook.integration.spec.ts` (by the coordinator)

## Spec cases

`memory-trigger.service.spec.ts`, new describe `owner change and held ids (review fix 5)`
(`:4271`). `captureBootOptions` was moved up to the enclosing bot-ownership describe so that
both describes can share it.

- Task-end: the transcript read is suspended and a re-key fails in the meantime, so the id is
  held. The pass defers: no drain, no curate, no mark, claim released, slot back to 0.
- Boot callback: the same setup returns `'failed'` and the slot goes back to 0.
- A retry commits the re-key to a bot (after 1 s) before the read resolves. The pass defers and
  `OWNER_CHANGED` is logged. Nothing is drained or curated, and the slot goes back to 0.
- A typed `MEMORY_UNAVAILABLE` refusal where `to` has no row: the id is held, the warning is
  logged, a late capture is not enqueued, and no timer exists.
- A typed refusal where the provenance lookup throws: the id is held.
- A typed refusal where `to` has a provenance row: the id is not held, and a late capture is
  enqueued.
- Task-end for a held id: `tryAcquire` is not called, the slot count stays 0, and there is no
  read and no curate.
- The ordinary path: one curate, one mark, one slot spent, and the resolver called twice
  (once before and once after the read).

`pending-rekey-hold.spec.ts`:

- `holdRefused()` holds the id with no timer.
- `holdRefused()` refuses a pending hold, so its retry never runs and `exhausted` is never
  called.
- A later `hold()` of a refused id schedules nothing.

The first subagent also updated three existing tests that encoded the old rule that the owner
is resolved only once, before the read:

- the task-end order is now resolve, read, resolve;
- the ordinary and bot boot calls now resolve exactly once, after the read.

## Deviations

- The duplicate helper file was replaced by the shared `sameCaptureOwner` (coordinator).
- `memory-trigger.service.ts` gets a `max-lines` **warning** (1694 counted lines against a
  limit of 700; level `warn`). This was already the case before this task: the file has 1798
  raw lines on `main`. Extracting one helper cannot bring it under 700, so I extracted nothing.
  Splitting the file is a separate refactor.
- No source bug was found by the new tests.

## Checks (run from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath .../memory-trigger.service.spec.ts .../pending-rekey-hold.spec.ts`
  → exit 0. Test Suites: 2 passed. Tests: 158 passed (147 before this round + 11 new).
  Log: `.ptah/tmp/fix5a2-jest.log`.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` → exit 0, no
  output.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` → exit 0, no
  output.
- `npx eslint` on the 4 files → exit 0: 0 errors, 1 warning (the `max-lines` warning above).
  Log: `.ptah/tmp/fix5a2-eslint.log`.
- Not run here: the other changed specs (`boot-defer`, `boot-scan-budget`, `coalesce`,
  `integration`, `task-end-hook`). The coordinator reports that they pass.
