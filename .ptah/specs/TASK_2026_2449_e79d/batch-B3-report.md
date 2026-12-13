# B3 — Tree core (canvas, pure)

Implemented the parent resolver and the two-level tree model. Both focused Jest suites passed all 28 tests, and ESLint passed. The two canvas TypeScript checks reported errors outside B3's write set.

## Changed files

All four source and spec files are in `libs/frontend/canvas/src/lib/canvas-rail`.

- `canvas-rail-parent-resolver.ts` defines the structural input types and resolves ordered parent sources, confirmed handoff successors, cycles and topmost roots.
- `canvas-rail-parent-resolver.spec.ts` covers parent sources, stored-order ties, invalid and missing facts, cycles, handoffs and restart-equivalent fixtures.
- `canvas-rail-tree.ts` builds the grouped structure and provides structural equality, counts, summaries, relationship totals, visible order, sibling bounds and moves, status jumps and removal neighbours.
- `canvas-rail-tree.spec.ts` covers tree structure and identity, grouping and sorting, counts and totals, folds, navigation and moves.

## Acceptance coverage

| Acceptance item | Spec | Test name |
| --- | --- | --- |
| AC-1.1–1.3 | Parent resolver | takes the first matching source from tab id through handoff; flattens descendants to the topmost root while retaining each immediate match source |
| AC-1.4 | Parent resolver | skips a self match and treats null and empty SDK ids as unbound; removes every edge of a 2-cycle and retains an edge entering it; removes every edge of a 3-cycle and retains an edge entering it |
| AC-1.5, AC-8.10 pure case | Tree | includes every tile once and filters visible order by both fold levels |
| AC-1.6, AC-3.1–3.3 | Tree | keeps fixed group order, labels and legacy placement for leaves |
| AC-2.1, AC-2.1a, AC-2.1b | Parent resolver | takes the first matching source from tab id through handoff; uses the first duplicate SDK tile in stored order despite input order and activity; skips a self match and treats null and empty SDK ids as unbound |
| AC-2.3 | Parent resolver | uses organization when restore drops the origin, and skips just a missing parent session id |
| AC-2.5, AC-5.1, AC-5.3 resolver cases | Parent resolver | keeps closed, foreign, untiled and lineage-free parents as orphans until a parent tile appears |
| AC-2.7, AC-5.4 resolver cases | Parent resolver | keeps a direct organization parent ahead of its successor until the direct tile closes; follows a confirmed two-hop chain after both predecessors close, including restored facts; waits for confirmation and keeps a successful retry after failed-tab reuse and restore; keeps the second distinct successor when the highest ranked candidate is the child itself; compares equal-hop handoff matches across sources by stored order; rejects ineligible lineage with repeated tab, cycle back to successor, and missing history |
| AC-3.4, AC-3.5, AC-3.8, AC-12.3 | Tree | places a tree by its highest-ranked member and counts all tiles by their own states |
| AC-4.2, AC-4.5 | Tree | rolls up only child tiles in rank order and counts each child needing attention once |
| AC-4.11, AC-4.13 | Tree | counts duplicate SDK children by identity for totals and by tile for the board summary |
| AC-6.2–6.4 | Tree | sorts by newest member in Recent, ties live activity by stored order and preserves Manual slots |
| AC-6.5 | Tree | jumps through the complete order, finds folded children, and wraps |
| AC-7.4–7.7 | Tree | moves roots and children by swapping only their stored slots and returns the sibling position; reports boundaries in the correct scope and rejects unknown or missing stored siblings |
| AC-9.3 | Tree | picks the next surviving visible row, then previous, then a newly visible row |
| NFR-3.1–3.3 pure cases | Tree | builds 50 tiles with orphans and two handoff chains and compares structure and tile references; changes the shape key when a tile nests without changing the linear order |

## Verification

| Exact command | Log in `.ptah/tmp/` | Exit code | Result |
| --- | --- | ---: | --- |
| `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-parent-resolver.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-tree.spec.ts` | `B3-jest.log` | 0 | 28 tests passed across two suites |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | `B3-tsc-lib.log` | 2 | TS2347 at lines 654–655 of `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts` |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | `B3-tsc-spec.log` | 2 | Two TS2347 diagnostics also present in the lib check, TS2339 on `Element.click` in `canvas-rail-board.component.spec.ts:2491`, four TS2352 mock casts in `libs/frontend/core/src/testing/mock-rpc-service.ts`, and ten TS2737 BigInt target errors across `capability-id-codec.ts`, `attention-identity.ts` and `pairing-code.ts` |
| `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-parent-resolver.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-parent-resolver.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-tree.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-tree.spec.ts` | `B3-eslint.log` | 0 | Passed |

## Deviations and pending verification

The zero-error TypeScript acceptance remains open. Both checks completed and produced no diagnostics in the four B3 files. Fixing the reported files requires changes outside the B3 write set. The worktree includes concurrent changes, so these results describe the worktree at verification time.

Loaded `angular-developer` for this lane. The batch used the prescribed verification commands under the lane's build prohibition.
