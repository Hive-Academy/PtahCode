# Round 3 review fixes for TASK_2026_2434_eb52

## R3-1 · Three-spelling conflicts

- **Fix.** Compute compatibility across each folded bucket before grouping. A spelling with two mutually incompatible matches stays separate. Git listing order still picks the carrier within each group.
- **Files.** `libs/backend/task-specs/src/lib/sibling-task-reader.ts` and `libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts`.
- **Test.** Run the same three-spelling fixture in forward and reverse Git listing order. Both runs expect the same three groups and verify the carrier changes with Git order.
- **Checks.** Task-specs Jest, task-specs TypeScript and ESLint below.

## R3-2 · Cached hygiene registration

- **Fix.** Retry a hygiene match with the coalesced Git-only registration lookup, bypassing the registration cache. Once the registration is eligible, check the refreshed worktree listing before broadcasting.
- **Files.** `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`, `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`, `libs/backend/task-specs/src/lib/task-folder-visibility.port.ts`, `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts` and `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts`.
- **Tests.** An indexed write notifies the receiving board after the target switches from cached hygiene to a normal branch. The existing indexed-write tests wait for the fresh registration check and verify that a current hygiene branch receives no notification. The visibility test verifies that two forced lookups share one Git invocation, see the changed branch and skip specs reads.
- **Checks.** Task-specs Jest, RPC Jest, both TypeScript checks and ESLint below.

## Focused verification

Checks in progress.
