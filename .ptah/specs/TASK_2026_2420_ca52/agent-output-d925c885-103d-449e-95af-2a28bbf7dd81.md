# Task-specs round-two backend handoff

- `git-task-folder-visibility.service.ts` implements `verifyTaskRootRegistration(candidate, openRoots)`. It uses realpath identity, Git panel and task inventory provenance, live Git common directories, and registration-only listings shared by repository and removal epoch. It checks the linked Git administrative record and filesystem identity after listing. Ordinary open folders and contained ordinary paths take the workspace admission path.
- `task-folder-visibility.port.ts` exposes registration verification and marks reused inventory. `task-link-resolver.ts` checks the own workspace before reading its index, confirms sibling positives, publishes canonical root spellings, and reuses a fresh inventory on the first pass. Known stale roots return an unresolved lookup.
- `git-task-folder-visibility.service.spec.ts` and `task-link-resolver.spec.ts` cover registration and resolver behavior.

## Decisions

- The existing inventory and a separate registration query were the available designs. The inventory reads sibling specs after Git lists the worktrees, so the registration query verifies only checkout and Git metadata. This is an internal, reversible separation.
- A blanket forced inventory refresh and reuse of a fresh result were the available S1 approaches. The visibility service now marks cache hits, so the resolver can skip a redundant full scan while retaining the existing refresh path for cached results. The RPC request and response shapes are unchanged.
- The existing resolution `root` carries the canonical spelling in the Git-backed path. The resolver retains the supplied path when the visibility implementation omits registration verification. The RPC lane owns layout and removal notice identities.

## Regression tests

- `uses one checkout identity for a junction alias and the real path`
- `matches case-only Windows spellings of a registered checkout`
- `admits an ordinary descendant and rejects a recreated nested worktree still open in the layout`
- `uses Git panel provenance for a worktree the task inventory never saw`
- `rejects a replacement when Git emitted the old registration`
- `shares overlapping registration scans across open folders and fences the removal epoch`
- `does not read local task IDs from a removed workspace listed as main`
- `reuses a fresh inventory for every link on the page`
- `publishes a canonical sibling root only while registration can be confirmed`

## Parent verification

No checks were run, per assignment. The session:list S1 fixture omits `fromCache` and now takes one full inventory scan. The existing session-organization mutation fixture at `session-organization-rpc.handlers.spec.ts:695` expects two scans for an explicitly cached answer. Its fake should set `fromCache: true` for that first response, or the assertion should expect a single scan for a fresh fixture.

At the RPC boundary, include the core removal epoch in any admission assertion used after async preparation. The visibility result fences its own async work through return. The RPC handler owns the interval through first task I/O or editor launch.
