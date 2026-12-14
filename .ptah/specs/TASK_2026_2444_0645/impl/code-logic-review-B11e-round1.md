# Code logic review: B11e, revise round 1

Verdict: APPROVED
Review family: claude (implementer: codex + coordinator)
Score: 9/10

Scope: only the D1 and D2 fixes and the defects that they can cause. Paths below are in
`libs/backend/persistence-sqlite/src/lib/session-store/`. The score is not 10 because no test
runs the D-21 account row rule yet (B11h owns that spec).

## Defects

### D1 (later revision could move a turn to a named account): closed

- Fix: `session-stats-repository.ts:378-383` inserts the account row only when
  `prior.revision === null`.
- (a) A first write with a named reference stores the row. No turn row exists, so
  `MAX(revision)` is `NULL` (`:282-285`). The insert at `:379-382` uses the same connection and
  transaction as the turn rows (`writeEventRows`, `:262`).
- (b) A multi-model first write stores exactly one row. `prior` is read once for each event,
  before all writes (`:282-285`). `accountRef` also comes from all rows of the event
  (`:278`), so a reference on only a later model row is used. The model loop (`:343-377`) does
  not read `prior` again. The single insert comes after the loop. A second event with the same
  key in one batch sees a non-null revision and adds no account row.
- (c) A stale or duplicate revision returns at `:289-295`, before each write. An accepted later
  revision, or an accepted replacement at the same revision, has a non-null `prior.revision`.
  It adds no account row. This is the only insert into the table in this file.
- D-21 (`decisions.md:42`) and the B11h case list (`impl/B11e-report.md`, "Repository cases for
  B11h") agree with the code.

### D2 (`accountRef` not validated): closed

- `provider-turn-queries.ts:19` defines `z.string().min(1).max(128)`. `:203` parses the value
  before `store.ready()` at `:205`. Both query arms bind the parsed value (`:227`).
- `provider-turn-queries.spec.ts:40-47` covers `''` and 129 characters, and asserts that
  `ready` is not called. The suite passes.

## New defects

None.

## Note for later batches (not a B11e defect)

- N1. D-21 makes the first write decisive. A writer that sends a first write without
  `accountRef`, and adds it on a replacement, gets `'ambient'` for good. One writer replaces
  rows in this way: the `sdk-owner` `aborted-before-result` placeholder
  (`libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts:893-903`). The
  plan does not give this writer an `accountRef` (implementation-plan.md:734-757), so no planned
  path fails. The native Codex checkpoint writer uses a new event key for each revision
  (`libs/backend/agent-sdk/src/lib/session-metadata-store.ts:427-429`). B11b and B11f must send
  the reference on the first write of each key.

## What I ran

| Check | Result |
| --- | --- |
| Jest (`--runTestsByPath`): `provider-turn-queries`, `session-stats-repository`, `session-store-migrations`, `usage-cursor-repository` specs | 4 suites, 145 tests passed, 0 failed (log: `.ptah/tmp/b11e-r1-jest.log`) |
| `tsc --noEmit`, `persistence-sqlite/tsconfig.lib.json` | exit 0 |
| `tsc --noEmit`, `persistence-sqlite/tsconfig.spec.json` | exit 0 |
| `eslint` on `session-stats-repository.ts`, `provider-turn-queries.ts`, `provider-turn-queries.spec.ts` | exit 0 |

Not run: no test of the account row write (D1 is verified by code reading only).

## Decisions

- N1 is a note, not a defect. Options: defect or note. Evidence: D-21 is settled, and the plan
  gives no `accountRef` to the placeholder writer. Reversible: yes.
