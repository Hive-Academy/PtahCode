# Drop a removed worktree root from cached task links

Source: PR #1697 (P5a, TASK_2026_2414_0b2e) review finding 8, deferred there. Program:
TASK_2026_2412_64ac.

## Defect

After a git worktree is removed, the chat inspector keeps sending the removed root for the
task link (`session-task-reader.ts` ~305-312 and ~570-583), and nothing routes
`git:worktreeChanged` to `SessionOrganizationCache` (`session-organization-cache.store.ts`
~118-143).

## Why it was deferred

- Removal is broadcast from at least three host sources (`git-rpc.handlers.ts`,
  `cli-agent-runtime/sdk-callbacks.ts`, `ptah-api-builder.service.ts`) with different payloads
  (`name` vs `path`).
- The cache prefers the loaded `session:list` row, so re-reading `session:getOrganization`
  alone does not move a listed session; the list must reload.
- The reader cannot tell "root no longer registered" from a transient failure, because
  `rpcCall` drops the error code (`UNAUTHORIZED_WORKSPACE`).

## Suggested direction

Handle `git:worktreeChanged` `removed` in the chat layer: invalidate organization entries and
session-list rows whose lead resolution names that root, and add a host-side re-resolve.
Specs at each of the three layers. Full notes: P5a `review-fixes-pr1697.md`.
