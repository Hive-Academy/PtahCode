# CHANGES REQUIRED

## Blocker

None.

## Major

1. **Check again can keep using an obsolete binary.** At `apps/ptah-electron/src/di/provider-session-composition.ts:559`, explicit refresh requests fresh detection, but `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:420` returns a cached successful result unless something else marked it stale. After Copilot is removed or moved on PATH, Check again can keep opening the old path and report authentication deferred. Make explicit refresh revalidate installation inside the shared flight. Cover a warmed cache followed by removal or a path change.
2. **Cache invalidation can split a live version probe.** `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:436` and `:540` remove live flights. A CLI scan after invalidation can start another `copilot --version` while the auth refresh still awaits the old child. The Electron slot only coalesces auth refresh callers. Keep physical flights registered through teardown independently of cache generations. Sequence any required post-invalidation probe after the existing flight. Test invalidation while the version child is held.
3. **Windows descendant cleanup can outlive the refresh slot.** `libs/backend/acp-runtime/src/lib/acp-process-transport.ts:357` ends stdin before issuing the kill. If the Windows leader exits first, the branch at `:371` relies on the spawner's orphan sweep. That sweep is scheduled asynchronously at `libs/backend/platform-core/src/utils/windows-orphan-cleanup.ts:39` and is outside the `stopped` join at `acp-process-transport.ts:590`. Another refresh or binding disposal can finish while descendants are still being reaped. Make the spawner's Windows cleanup awaitable for the probe and join it with exit and explicit tree kill. Cover exit before kill dispatch with a delayed orphan sweep.
4. **A failed kill can strand the refresh for the lifetime of the binding.** `libs/backend/acp-runtime/src/lib/acp-process-transport.ts:362` calls the best-effort reaper without its failure callback. If Windows taskkill fails or times out while the leader stays alive, `:590` waits indefinitely for exit. The same issue exists for the version child at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:407`. The ten-second response still resolves, but all retries share that expired response and disposal remains pending. Observe and log termination failures, add a spawner-backed recovery path, and retain ownership of any surviving child until exit is confirmed. Test a failed tree-kill attempt with a live child.

## Minor

None.

## Verified

- Concurrent explicit refreshes share the ordinary detection path and one ACP open/close. The ten-second timer includes detection and is cleared when the response settles. Disposal aborts initialize and joins delayed exit in the Electron fixture. The production exceptions are listed above.
- Idle and next-prompt session usage goes through the lane's typed evidence callback and is retained on `AgentProcessInfo`. The early return at `provider-session-lane-handle.ts:288` keeps it out of structured segments, per-turn totals and billing. The shared contract is optional and host-neutral. Reviewed imports use public library entry points. Nx boundary inspection was manual.
- Verified the four cited live proxy comments and fixtures and the benchmark README's historical-reference note. The release-frozen `electron-builder.yml` has no worktree diff.
- Focused `npx.cmd jest` checks passed 18 Electron composition tests and 443 lane-handle and process-manager tests. `git diff --check` passed. Windows process behavior was reviewed in source. No callable Codex review skill loader was available. Used Ptah for source reads and searches, Git and PowerShell for worktree checks and the report.