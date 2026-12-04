# Review fix 3 — TASK_2026_2391_c203 (bots phase 2a)

Addresses two MAJOR findings of `review-logic-codex-rereview.md`:

- **Major A**: the refused-destination marker after a refused bot re-key could revoke an
  association that another host committed between the rollback and the marker.
- **Major B**: when the registrar failed part-way, the bindings it left behind
  (liveness and the session association) could still report bots as live and write
  provenance.

## Fixes (source)

All paths are under `libs/backend/`.

- `memory-contracts/src/lib/memory-owner.ts`: `IBotSessionAssociation` gains the optional
  method `refuseIfAbsent?(sessionId: string, reason: string, role?: BotSessionRole): boolean`.
  The `markUnresolved` doc now says that it revokes an existing association.
- `memory-curator/src/lib/sqlite-bot-session-provenance.ts`:
  - `refuseIfAbsent(sessionId, reason, role: BotSessionRole = 'root'): boolean` runs one
    `INSERT ... VALUES (?, ?, 'refused', NULL, ...) ON CONFLICT(session_id) DO NOTHING` and
    returns `changes > 0`. A blank reason is stored as `unresolved`. A blank id throws
    `PROVENANCE_UNRESOLVED`.
  - `assertAvailable()` runs first in `registerRoot`, `registerChild`, `markUnresolved`
    and `refuseIfAbsent`. In `rekeyInTransaction` it runs after `if (!from) return;`, so a
    session without a provenance row still re-keys as a no-op on an incomplete host.
  - The constructor's liveness type is now the exported
    `ProvenanceLiveness = Pick<MemoryOwnerLiveness, 'isLive' | 'assertAvailable'>`.
- `memory-curator/src/lib/observation-queue.store.ts`: `refuseUnknownDestination` no longer
  checks with `get(to) !== null` before writing a marker. It now calls
  `association.refuseIfAbsent(to, 'rekey-refused:<code>', source.role)`. If the association
  does not implement the method, it logs a warning and returns.
- `memory-curator/src/lib/memory-owner-liveness.ts`: `isLive` returns `false` while
  `gate.registrationComplete` is false, without reading the database.
- `memory-curator/src/lib/testing/memory-ownership.fixture.ts`: `FixtureBotSessionAssociation`
  implements `refuseIfAbsent` with the same statement, using `FIXTURE_NOW` timestamps.

## Specs added (9 tests)

- `sqlite-bot-session-provenance.spec.ts` (5 tests):
  - `refuseIfAbsent` inserts a refused row with the given role and reason and returns true.
    A blank reason is stored as `unresolved`.
  - An active row stays untouched and the call returns false.
  - An alias and its target stay untouched and the call returns false.
  - With the gate incomplete, `registerRoot`, `registerChild`, `markUnresolved`,
    `refuseIfAbsent` and `rekey` of a bot session all throw `MEMORY_UNAVAILABLE`. The row
    count and the existing row do not change, and no transaction is left open.
  - With the gate incomplete, a re-key of an id that has no row is still a no-op.
- `observation-queue.store.spec.ts` (1 test): the race. A spy on `association.get` registers
  `s-to` as an active root for bot A. It does this only on the out-of-transaction read of
  the source, which is the marker step after `ROLLBACK`; the only other `get(from)` call, at
  store line ~951, runs inside the transaction. The re-key still throws
  `PROVENANCE_UNRESOLVED`, and `s-to` stays active.
- `memory-owner-liveness.spec.ts` (2 tests):
  - Over the fixture DB: a live bot reports false once the gate is incomplete.
  - With a stub: `isLive` returns false and never calls the repository while the gate is
    incomplete.
- `di/register.spec.ts` (1 test):
  - Setup: the test applies `migrationSql(84)` for the `bots` table and inserts
    `FIXTURE_BOT_A`. The registrar is then forced to fail at
    `BOTS_TOKENS.RETENTION_PARTICIPANT`.
  - Results: the resolved liveness returns `isLive(bot) === false`. The resolved association's
    `registerRoot` throws `MEMORY_UNAVAILABLE` and writes no `bot_session_provenance` row.

## Verification (worktree root, focused only)

All runs used `--runInBand --coverage=false`.

- `npx tsc --noEmit --project` for `memory-curator/tsconfig.lib.json`,
  `memory-curator/tsconfig.spec.json` and `memory-contracts/tsconfig.lib.json`: all exited 0,
  both before and after the specs were added (`.ptah/tmp/fix3-tsc-1.log`, `fix3-tsc-2.log`).
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runTestsByPath` on
  `sqlite-bot-session-provenance.spec.ts`, `observation-queue.store.spec.ts`,
  `memory-owner-resolver.spec.ts`, `di/register.spec.ts` and `memory-owner-liveness.spec.ts`:
  125/125 before the new specs, 134/134 after (`fix3-jest-1.log`, `fix3-jest-2.log`).
- `npx eslint` on the 5 source files and 4 spec files: 0 errors. The one warning
  (`no-useless-assignment`, `observation-queue.store.spec.ts:113`) was already there and is
  not in code this fix touched (`fix3-eslint.log`).
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runTestsByPath
  memory-ownership-parity.spec.ts`: 12/12 (`fix3-parity.log`).

No source defects were found during verification, so the predecessor's source changes are
unchanged.

## Deviations / decisions

- **Optional `role` parameter.** `refuseIfAbsent` takes a third, optional `role` (default
  `'root'`) beyond the suggested `(sessionId, reason)`. The 0088 table requires `role`, and
  the store passes the source session's role.
- **Optional interface method.** `refuseIfAbsent?` is optional on `IBotSessionAssociation`,
  which keeps the change small: test doubles such as `FakeProvenance` in
  `memory-owner-resolver.spec.ts` compile unchanged. An association without the method
  makes the store log a warning and skip the marker.
- **`isLive` returns false rather than throwing** while the gate is incomplete. Every caller
  already treats false as a refusal. A throw would make `flushBatch` fail the whole batch,
  including ordinary rows, and retry it every 250 ms indefinitely. `isLive` checks only the
  gate; a closed connection still throws from the repository, as before.
- **Gate check placement in `rekeyInTransaction`.** The check runs after the
  unknown-source early return, so ordinary session re-keys keep working on a host whose
  registration is incomplete.
- **Marker errors still propagate.** As in fix 1, there is no try/catch around
  `refuseIfAbsent`.
