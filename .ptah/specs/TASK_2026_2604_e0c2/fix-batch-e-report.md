# Batch E report

## Files
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts` and its spec
- `libs/backend/agent-sdk/src/lib/delegate-first/shell-write-classifier.ts` and its spec
- `.ptah/specs/TASK_2026_2604_e0c2/fix-batch-e-report.md`

## Corrections
- E1: each write has a number. Only the result of the newest write sets or clears `lastWriteFailed`. While it is set, `persistIfChanged` does not return early and writes the full payload. Both warnings stay. There is no timer and no retry loop.
- E2: a new folder longer than 4096 characters sets `cwdUnparsed` and is not stored. `resolveInCwd` charges the budget before each resolve against `ctx.cwd` (`handleCd` and the `linesOfFile` resolve). A path that is already absolute charges only its own length.
- The other uses of `ctx.cwd` in the folder only copy the reference, so they have no square cost.

## Failures seen before the corrections
- E1, rejection and synchronous throw: 2 writes expected, 1 received.
- E1, newer failure after an older success: 3 writes expected, 2 received.
- E2, 4,000-character folder with 5,000 copies: `unparsed` expected, `null` received.
- E2, absolute and relative folder over 4096 characters: `unparsed` expected, `null` received.
- E2, 1 MB of `cd a;`: not finished after 330 s, stopped.
- E2, 1 MB of `cd a;>b;`, and the 100 KB `cd` with 130,000 copies: out of memory with a 2 GB heap.
- Two new tests also pass without the correction, as guards: the older failure after a newer success, and `cd a && cd b && touch c.ts`.

## Times (one run each, Node with a 2 GB heap)
| Input | Before | After |
| --- | --- | --- |
| 128 KB `cd a;` | 5249 ms | 78 ms |
| 128 KB `cd a;>b;` | 2313 ms | 73 ms |
| 12.5 KB `cd`, 16,250 copies | 467 ms | 40 ms |
| 4 KB `cd`, 149,000 copies (1 MB) | 1179 ms | 138 ms |
| 1 MB `cd a;` | over 330 s (Jest) | 190 ms |
| 1 MB `cd a;>b;` | out of memory (Jest) | 209 ms |
| 100 KB `cd`, 130,000 copies (1 MB) | out of memory (Jest) | 139 ms |

## Checks
- Focused Jest, all 5 specs of the delegate-first folder: 5 suites and 224 tests passed.
- `tsc --noEmit` for `tsconfig.lib.json` and `tsconfig.spec.json` of agent-sdk: exit 0.
- ESLint on the 4 changed files: 0 errors, 1 warning (`max-lines` in `shell-write-classifier.ts`, which was over the limit before this batch).

## Open points
- `addJoinedDest` in `shell-write-classifier.ts` has a similar square cost that does not use `ctx.cwd`: `cp a a a ... /<long folder>` joins the long target folder again for each source, without a charge. Before this batch, 50 KB took 654 ms and 100 KB took 2248 ms. Not corrected, because the brief covers `ctx.cwd` only. A charge of `dir.value.length + src.value.length` before the join would limit it.
- A very large command with a long folder and many copies now gives `unparsed` with no writes, because it uses all of the budget. A 4,000-character folder reaches this limit after about 1,000 copies.

## Addition by the coordinator

`addJoinedDest` now charges the length of the folder and the source before each join. New test: a copy of 400,000 sources to a 200 KB folder. Before the correction, the test process ran out of memory (exit 134). After it, `shell-write-classifier.spec.ts` has 66 tests passed.

After the approval in `code-review-batch-e.md`, the coordinator also corrected its Minor finding. `expandTargetPath` now rejects a path longer than 4096 characters before any path function runs. New test: a 1 MB `cd` with repeated `/b/..`, seen to fail first. No reviewer has examined this last change yet.
