# Guarded task RPC admission

The five guarded task read RPCs now use one shared admission helper. It resolves the candidate and layout roots through realpath, admits ordinary workspace descendants by physical containment, and requires live registration for known linked worktrees even when the layout still lists them as open. Registered guarded reads are index-free. The helper checks checkout directory identity across the registration call and rejects admission across an application removal generation change.

## Integration contracts

- Editor consumption can import `admitGuardedTaskRoot` from `./task-root-admission` beside the RPC handlers. Pass the claimed root, the host workspace provider, and the injected `TASK_FOLDER_VISIBILITY_TOKEN` binding. The helper returns `{ root, scope, openRoot, assertCurrent }` or throws `RpcUserError` with `UNAUTHORIZED_WORKSPACE`. Use the canonical `root` to authorize the actual file, run admission after editor detection when possible, and call `assertCurrent()` immediately before file consumption after any preparation. Resolve the file with canonical containment inside the admitted root.
- A resolver RPC caller can use the same helper with `{ requireOpenWorkspace: true }` before scanning an authorized workspace. Pass the canonical admitted root into the resolver and treat denial as an unavailable task root. This covers a workspace whose host-recorded worktree provenance survives the loss of all Git metadata. The task-specs resolver itself still needs its own registration check before local task I/O.
- The registration lane supplies `visibility.verifyTaskRootRegistration(candidate, openRoots)` and classifies removed, unconfirmed, and hygiene worktrees on the denied path. The helper makes one call per guarded operation. Repository coalescing and administrative checkout validation belong to that registration operation.
- `rememberRemovedTaskWorktree(workspace, path)` records external removal and returns the last captured canonical identity or null. A removal notice can use null for broad invalidation. Workspace registration captures aliases while the linked checkout still exists.
- Report and sibling message tools returned `no-parent-recorded` and `parent-missing`. The contracts are recorded here for the parent and parallel lanes.

## Decisions

- Keep the existing optional boolean on the RPC wire. Omitted and false calls retain their current behavior. Guarded calls use registration-only verification, while routed writes keep the existing branch-bearing admission they use to construct response rows. A registration enum does not carry branch metadata. This is reversible independently of the wire contract.
- Store provenance per host workspace provider. The layout, Git RPC, and task admission share the injected provider. Record alias identity on discovery and preserve it through failed workspace close. This avoids a renderer hint or a new persisted setting. The choice is reversible if the host later persists provenance.

## Changed files

- `libs/backend/rpc-handlers/src/lib/handlers/task-root-admission.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/index.ts`
- `apps/ptah-electron/src/activation/boot-heavy-services.ts`
- `apps/ptah-electron/src/menu/application-menu.ts`

## Regressions

- `%s checks registration again before reading a nested worktree` for all five read RPCs, now against the registration-only query.
- `refuses a flagged descendant when current Git registration cannot be verified`
- `admits an ordinary nested task workspace through a canonical junction alias`
- `requires live registration for a worktree that stays open after removal and replacement`
- `admits a case-only variant of an ordinary open folder` on Windows.
- `verifies digest and preview without a sibling inventory in a multi-folder layout`
- `rejects a replaced checkout despite a deferred positive registration (application removal %s)` for external replacement and application removal.

No checks ran. The parent owns focused Jest, TypeScript, and ESLint verification. Editor consumption, resolver integration, and renderer use of canonical identities are separate lane integrations.
