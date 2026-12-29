# TASK_2026_2488_404a · A and C review fixes

All six findings fixed. No disputes. Paths below are relative to the service directories listed in the check commands.

| Finding | Implementation | Regression tests |
| --- | --- | --- |
| F1 fixed | session-git-stats.store.ts:200 and git-branches.service.ts:262 preserve shared pauses across navigation. The existing request guards suppress reads. | session-git-stats.store.spec.ts:163 “preserves the pause when switching active tabs sharing a worktree”, :185 “preserves the pause when leaving and returning to a tab”, git-branches.service.spec.ts:148 “stops reads and logs once for a removed root across repeated refreshes” now switches back and checks the RPC count. |
| F2 fixed | session-git-stats.store.ts:302 requires a repository with available status before clearing a pause. | session-git-stats.store.spec.ts:209 “ignores a non-repository push until a valid status resumes the root” |
| F3 fixed | session-git-stats.store.ts:406–419 ignores late success while paused and invalidates cached info on failure, including when a sibling already paused the root. | session-git-stats.store.spec.ts:228 “invalidates cached info when another reader pauses the root first” checks the unavailable flag, freshInfoFor and a single warning. |
| F4 fixed | git-branches.service.ts:198 requires an active listener and matching root. | git-branches.service.spec.ts:288 “ignores recovery after stopListening and for unrelated roots”, :326 “pauses an unregistered root until the shared probe succeeds” now arms the listener. |
| F5 fixed | unavailable-git-roots.store.ts:59,67 rejects blank paths before normalization. git-branches.service.ts:729 skips pause for an empty root. | unavailable-git-roots.store.spec.ts:21 “rejects blank paths without probing or aliasing the filesystem root”, git-branches.service.spec.ts:311 “skips the pause request without a workspace root” |
| F6 fixed | Test-only changes at rpc-call.util.spec.ts:311, renderer-frame-monitor.service.spec.ts:83 and artifact.store.spec.ts:156. | “preserves a top-level errorCode alongside a string error”, “removes the visibilitychange listener on destroy”, “rejects extra keys on a public MCP reply even for a known artifact” |

## Decisions

- Reused markFailed instead of discarding last-known counts. The existing retry behavior retains counts flagged unavailable and clears latest. The shared pause suppresses redundant warnings. A separate display policy could change this independently.
- Kept artifact.store.ts:102–105 unchanged. Its picked and extended schema inherits strictness from libs/shared/src/mcp-apps-contracts/artifact.schemas.ts:54. A cached valid reply resolves, then the same reply with an extra key fails. An additional strictness override would be redundant.

## Focused verification

- `npx jest --config libs/frontend/git-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts` — 82 passed.
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts libs/frontend/core/src/lib/services/rpc-call.util.spec.ts libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts` — 32 passed.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts` — 37 passed.
- `npx tsc --noEmit --project libs/frontend/git-ui/tsconfig.lib.json` — passed.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — passed.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — passed.
- `npx eslint libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/git-ui/src/lib/services/git-branches.service.ts libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts libs/frontend/core/src/lib/services/rpc-call.util.spec.ts libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts` — exit 0. The @nx/enforce-module-boundaries rule skipped because the project graph was uncached.
- ptah_get_diagnostics on all nine changed files returned no requested-file diagnostics. It reported 491 sibling errors, including TS2352 in resize-handle.component.spec.ts:6. The wider diagnostics remain unresolved.
- ptah_get_dependents returned incomplete graph coverage for the three production files. No imports or public signatures changed.
- The optional angular-frontend-patterns skill was unavailable. No skill loader was listed for ui-ux-designer. No rendered surface was changed or visually verified.
