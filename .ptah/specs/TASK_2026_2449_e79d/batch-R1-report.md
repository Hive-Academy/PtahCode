# Batch R1 — TASK_2026_2449_e79d

All six accepted code-logic fixes are implemented. The corrected pre-fix Jest run failed all six regressions on the original implementation. The requested six-suite run passed all 251 tests.

## Changes and regression evidence

Source and spec paths below are relative to `libs/frontend/canvas/src/lib/canvas-rail/`.

| Finding | Change | Regression test | Before fix |
| --- | --- | --- | --- |
| F1 | `canvas-rail.component.ts:1014` seeds the last-seen reveal revision on the first effect run with the bound request. | `canvas-rail-board.tree.spec.ts:519` — ignores an already consumed reveal on Rail remount and handles the next request | Failed. The stale request opened Finished after remount. |
| F2 | `canvas-rail.component.ts:76` and `:767` use a pure linked projection that keeps surviving rows in place during composition, removes closed rows immediately, and adds new rows to their group. Composition end restores natural placement and order. | `canvas-rail-board.tree.spec.ts:596` — removes a closed row and permits a move while Rename composition keeps the surviving order | Failed. The closed row remained in the rendered tree. |
| F3 | `canvas-rail-board.component.ts:1158` freezes candidates from the confirming Rail and checks the current Rail before every candidate. Remaining candidates are skipped with `workspace changed` when the instance changes. | `canvas-rail-board.tree.spec.ts:375` — skips remaining candidates when the confirming Rail is replaced mid-loop | Failed. The stale Rail allowed more candidates to close. |
| F4 | `canvas-rail-board.component.ts:1051` serializes single and bulk closes. Single-close callers keep their dispatch-time completion contract, while the queue advances after the rendered projection is applied and any deferred focus repair runs. | `canvas-rail-board.tree.spec.ts:400` — queues a user close through the bulk apply and settles both pane selections | Failed. The user close dispatched before the bulk close finished. |
| F5 (pruning) | `canvas-rail.component.ts:933` retains folds only for live tile IDs, so closed IDs disappear from the layout key. Fold choices live in each Rail instance per D5. | `canvas-rail.tree.spec.ts:261` — prunes removed fold ids from the layout while keeping live manual folds | Failed. The fold set retained the removed ID. |
| F7 | `canvas-rail-board.component.ts:396`, `:1163`, and `:1182` hold Rail repair across every bulk child and through the final parent focus. The batch announces once. | `canvas-rail-board.tree.spec.ts:440` — holds focus repair between finished children and focuses the parent once after the bulk close | Failed. An intervening render released the hold and moved focus. |

## Checks

| Check | Exit | Log | Result |
| --- | --- | --- | --- |
| Initial pre-fix Jest run | 1 | `.ptah/tmp/R1-jest-before.log` | Five behavioral failures and an F7 test spy recursion. |
| Corrected pre-fix Jest run | 1 | `.ptah/tmp/R1-jest-before-final.log` | Six behavioral failures, 40 passes. |
| Final focused Jest run | 0 | `.ptah/tmp/R1-jest.log` | Six suites and all 251 tests passed. |
| Canvas library TypeScript | 0 | `.ptah/tmp/R1-tsc-lib.log` | Zero diagnostics. |
| Canvas spec TypeScript | 2 | `.ptah/tmp/R1-tsc-spec.log` | Same 15 existing diagnostics as B8. |
| Full spec diagnostic diff | 0 | `.ptah/tmp/R1-tsc-spec-diff.log` | Empty diff against `.ptah/tmp/B8-tsc-spec.log`. Zero added or removed diagnostics. |
| ESLint on the four R1 source and spec files | 0 | `.ptah/tmp/R1-eslint.log` | Zero errors and 39 file-length or non-null assertion warnings. |

Exact check commands, excluding log redirection.

```sh
npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts
npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.focus.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts
npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json
diff -u .ptah/tmp/B8-tsc-spec.log .ptah/tmp/R1-tsc-spec.log
npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts
```

## Deviations and scope

- The first post-fix Jest run exited 1 while the new tests still had two incorrect message expectations and the recursive F7 spy. The final run replaced that intermediate output in `.ptah/tmp/R1-jest.log`. The corrected tests were verified again against the original sources before the final pass.
- The worktree’s `angular-developer` skill was found through direct Ptah discovery and applied. The lane’s focused Jest, TypeScript, and lint commands took precedence over the skill’s build instruction.
- The existing real-Rail Board fixture provided the real Rename Card for F2. Source edits stayed within the four R1 files named above. Separate worktree changes in `canvas-rail-rename-sessions.ts` and its spec were observed during verification and are outside this batch.
- D5’s per-mount fold defaults, D17’s keyboard ownership, and the accepted dock overlay behavior were preserved. Verification used the headless lane checks. The running Electron app was left alone.
