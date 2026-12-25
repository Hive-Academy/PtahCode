# Batch E: findings of the pull request review

Read first: fix-common.md (same folder). Everything else is committed. No other writer is active.

Write set
- libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts and its spec
- libs/backend/agent-sdk/src/lib/delegate-first/shell-write-classifier.ts and its spec
- .ptah/specs/TASK_2026_2604_e0c2/fix-batch-e-report.md

## E1. A failed write of the session roles is tried again
`persistIfChanged` updates the `persisted` map before `storage.update` succeeds. After a failure, the early return for an unchanged entry stops each retry for up to one day, so a child session can lose its role after a restart.
Keep the map as the current state for lookups. Remember that the last write failed (rejection and synchronous throw). While that is so, `persistIfChanged` does not return early; the next call writes the full payload again. A success clears it. Take care of overlapping writes: an older write that fails after a newer write succeeded must not cause wrong state, and an older success must not hide a newer failure. No timer and no retry loop. Keep the warnings.

## E2. Repeated `cd` uses the work budget
`handleCd` grows `ctx.cwd` and resolves the whole string each time, which costs square time without a charge: `cd a;` repeated to 128 KB takes 5 s.
- When the new folder is longer than 4096 characters, set `cwdUnparsed` and do not store it.
- Charge the length of the resolved string to `ctx.budget` for each path resolve against `ctx.cwd` in this file (`handleCd`, and the `linesOfFile` resolve). Stop when the budget is exhausted, as the neighboring code does.
- Look for the same square cost at other uses of `ctx.cwd` in the delegate-first folder. Correct it in the write set, or report it if it is in another file.
Normal commands keep their results.

## Tests
- E1: a rejected write, then an unchanged event for the same session: a second write. The same for a synchronous throw. After a success: no more writes. One overlap case.
- E2: add 1 MB of `cd a;`, 1 MB of `cd a;>b;`, and one long absolute `cd` followed by many copy commands to the group "finishes $name in linear time". A normal `cd a && cd b && touch c.ts` still gives the correct target folder.
- See each new test fail before its correction.

Report: files, the failures that you saw first, measured times before and after, exact check results (focused specs, tsc lib and spec for agent-sdk, eslint), open points.
