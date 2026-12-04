# Code Logic Review — TASK_2026_2355_5e2b

**CHANGES REQUIRED · 4/10.** Queue and UI wiring work in focused tests, but the checkout failures that motivated the task can still strand worktrees and prevent later starts.

## Blocker

1. **An incomplete checkout can block new branches indefinitely.** `libs/backend/cli-agent-runtime/src/lib/session-children/child-worktree.provisioner.ts:319` returns reconciliation on a Git timeout if the immediate completeness probe fails. The nonzero-exit rollback also refuses any `index.lock` at :453, including the stale lock in the incident. The unresolved intent then blocks unrelated managed adds in `libs/backend/vscode-core/src/utils/worktree-mutation.ts:219`, and managed remove refuses that same path at `worktree-node-modules.ts:281`. Persist checkout process identity and establish that Git and its writers exited before clearing an owned stale lock, unlocking, and removing the worktree and branch. Provide a lease-protected reconciliation operation with a clear outcome for confirmed absence, completion, incompleteness and unknown liveness. Test timeout with late exit and restart between intent write and spawn.

## Major

2. **A child retry cannot recover even a completed checkout.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:747` keeps the unresolved start pending. The same parent and branch retry takes :450 → :781, returning the old refusal before the provisioner's completion probe at `child-worktree.provisioner.ts:145`. Restart rehydrates the same state at :2712 in the spawner, and :1783 refuses to clear it. Reconcile the old attempt under the lease, reuse its ID for verified completion, or terminalize it and release the deduplication claim when a stopped attempt has been cleaned up. Preserve the safety refusal while Git liveness is uncertain.
3. **Task creation now fails on a slow optional fetch even with usable local data.** `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:319` reads the existing tracking ref only after the fetch returns. At :493, the create path rethrows the fetch timeout, so an offline or slow remote with a valid cached ref prevents any claim. Preserve the prior degraded path using the existing ref when the optional fetch budget expires and time remains. Keep the overall pre-claim deadline and typed failures for required inputs. Cover both a cold cache with an existing tracking ref and a genuinely exhausted deadline.
4. **Task-create timing has only host-side correlation.** `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:987` generates a fallback ID at the host and applies provisional 10 s / 15 s budgets. `mcp-core/protocol-dispatcher.ts:3258` forwards the request and reply without a client send/timeout trace. A disconnected caller that omitted the ID cannot identify its possible late claim. Propagate a client-known operation ID, correlate send/deadline/disconnect with the host phases, and establish the actual client deadline before choosing the host reply reserve.
5. **A stale lease ticket can survive PID reuse.** `libs/backend/vscode-core/src/utils/worktree-mutation.ts:71` parses the ticket timestamp but :79 only checks whether its PID exists. A crashed host's PID reused by an unrelated process leaves a ticket that blocks other hosts. Validate process identity using start time or a heartbeat and provide bounded stale-owner recovery. Fence any surviving checkout before granting a conflicting mutation. Test PID reuse and a live slow holder.

## Minor

6. **Concurrent skill-backed retries can create duplicate startup records.** `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:540` deduplicates before the async skill read at :634, then :650 inserts unconditionally. Two identical starts can both enter admission. The Git lease serializes their adds, but the second can appear as a separate failed session with a branch conflict. Recheck and claim the parent/workspace/branch key atomically before insertion, and join the winner.

## Five logic questions

1. Silent failure — the retry reports a refusal after the original Git checkout succeeds (2).
2. Unexpected action — simultaneous retries with a file-backed skill produce duplicate rows (6).
3. Wrong answer — an existing PID is treated as proof that the original lease owner is alive (5).
4. Dependency timeout — Git can leave a repository-wide unresolved intent, and a slow remote can prevent creation with an available local ref (1, 3).
5. Missing case — the caller can disconnect before learning the host-generated ID needed to reconcile a late claim (4).

## Scope and verification

- Compared the base `97be5a4b1` diff and untracked inventory with the task ownership list. No reserved auto-lane-routing hunks. The additive `rpc.types.ts` overlap is covered by the coordinator decision.
- The Windows junction uses nonrecursive leaf removal. The named child, Git-tool, admin and cleanup paths use the link guard. Review scratch creates no link by design. The rule is documented in CLAUDE.md.
- Typed startup snapshot, push and cancel contracts align across shared, handler and renderer. Status retains accepted failures. Admission polls free memory once per second while waiting, with FIFO and a timeout. Inspected changed imports for deep cross-library access and Node/Electron imports in the renderer. Batch lint lacked an Nx graph.
- Independent scoped diagnostics reported zero errors for the CLI cleanup adapter. Focused `tsc --noEmit` passed for platform-cli and cli-engine. The platform-cli cleanup Jest suite passed 9/9. Batch reports provide additional startup, RPC, renderer and task-create coverage. Slow-HDD recovery, Electron visuals and cross-host restart remain unverified.
- Ptah file search returned zero hits. Native `rg` found the reports and read the external role file. Skill loading was unavailable.
