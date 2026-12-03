# Backend implementation — `TASK_2026_2391_c203`, batch B2 remainder, part 1 (repository)

Continues handoff `toolu_01Vd4BFXNHyNFp2X8gY2GyYt.md`, items 4 and 5. Items 1-3 (migration 0088, registry,
`bot-repository.ts` port) were already done by the predecessor and were not redone. Items 6-7 (migration
specs) belong to another developer and were not touched.

## Files

- MODIFIED `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts`
  - `SqliteBotRepository implements BotRepository, BotLivenessReader`; imports `BotLivenessReader` and
    `BotDeleteHook` as type-only from `./bot-repository`.
  - `findLiveById(id)`: validates with `BotIdSchema`, then
    `SELECT * FROM bots WHERE id = ? AND deleted_at IS NULL`. It has no scope filter and returns
    archived bots. Unknown or tombstoned ids return null.
  - `delete(id, scope, expectedRevision, retention, inTransaction = [])`: inside `atomic()`, after the
    not-found and CAS/deleted_at check, runs `for (const hook of inTransaction) hook(id, retention)`
    before the history/avatar purge and the tombstone UPDATE.
- MODIFIED `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.spec.ts`: 7 new cases.

## Acceptance points (plan §1.3, handoff item 5)

| Point | Test |
| --- | --- |
| findLiveById finds bots in any scope (workspace bot, no scope passed) | `findLiveById > finds a bot in any scope, including archived ones` |
| findLiveById returns archived bots | same test (`archivedAt: 2000` update) |
| findLiveById ignores tombstones, returns null for unknown ids, rejects an invalid id | `returns null for a tombstoned or unknown bot ...` |
| Hooks run in order inside the transaction (`raw.isTransaction === true`) and get `(id, retention)`; their writes commit | `runs each hook in order inside the transaction ...` |
| Hooks do not run when the CAS check fails | `does not run hooks when the revision check fails` |
| Hook throw: the error propagates unchanged; tombstone, revision purge, avatar purge and an earlier hook's INSERT all roll back; connection stays usable | `rolls back the tombstone, purges and hook writes when a hook throws` |
| Hooks succeed and then the tombstone fails (`reject_delete` trigger): the hook's INSERT rolls back; error is `BotRepositoryError('invalid')` | `rolls back hook writes when the tombstone write fails after the hooks succeed` |
| Default / empty hooks: behaviour unchanged | `deletes as before when no hooks are passed` plus all 18 existing cases still pass |

## Verification

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.spec.ts`
  (log `.ptah/tmp/b2p1.log`): exit 0, `Tests: 25 passed, 25 total` (18 existing + 7 new). The only
  other output is the existing ts-jest `allowJs` warning for `jest.setup-home.cjs`.
- `npx tsc --noEmit -p libs/backend/persistence-sqlite/tsconfig.lib.json` (log
  `.ptah/tmp/b2p1-tsc.log`; the tsconfig exists): exit 0, no output.
- As instructed, `npm run verify` and nx were not run. Lint and the package-wide test target were
  not run either; they are left to the coordinator's inner loop.

## Deviations

- None in this part. Hook errors that are not SQLite constraint errors pass through
  `normalize()` unchanged. A hook that triggers a SQLite constraint or `RAISE(ABORT)` is reported as
  `BotRepositoryError('invalid')`, the same as every other statement in the transaction.
- `implements BotLivenessReader` adds the method only on the class, so no typed `BotRepository` fake
  needs changes. I found no typed fake that broke: the lib tsc run is clean. I did not type-check
  fakes outside this lib.

## Decisions

- In `findLiveById`, an invalid id throws `BotRepositoryError('invalid')` through `parse()` and does
  not return null. Options: throw, or return null. Evidence: `get()` and `delete()` validate ids the
  same way. Reversible.

## Out-of-scope observations

- None.
