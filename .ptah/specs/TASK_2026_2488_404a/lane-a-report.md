# Batch A · TASK_2026_2488_404a

## Changes

- `libs/frontend/chat/src/lib/services/change-set/change-set.store.ts`
- `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts`
- `libs/frontend/git-ui/src/lib/services/git-branches.service.ts`
- `libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts`
- `libs/frontend/chat/src/lib/services/change-set/change-set.store.spec.ts`
- `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts`
- `libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts`
- `libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts`
- `libs/frontend/core/src/lib/services/rpc-call.util.ts`
- `libs/frontend/core/src/lib/services/rpc-call.util.spec.ts`

The parent approved extending the existing core tracker and adding the RPC adapter and its spec. The requested angular-developer skill was unavailable. The parent approved the repository's angular-frontend-patterns substitute. I also used ui-ux-designer for the existing inspector surface.

## Decisions

- Extended the root-provided UnavailableGitRootsStore. Both feature libraries already depend on core. Their scope:webview and type:feature tags permit scope:webview and type:core under eslint.config.mjs. No new library edges or barrel exports. Existing mark, release, clear and timed strike behavior remain available. The new pause path can be removed independently of the strike policy.
- RpcClient previously flattened structured errors to a string. It now preserves an optional string errorCode from top-level errorCode or nested errorCode/code without changing error text. Only GIT_ROOT_UNAVAILABLE starts a pause by code. The shared registry has no separate missing code. When no code arrives, the two shared missing and unavailable messages match exactly. GIT_ROOT_PROBE_FAILED retains transient backoff.
- A normalized root shares one warning and one probe schedule. Normal reads check before dispatch, including queued work. A parallel branch pass can already have three requests in flight when the first failure arrives. A scoped git:remotes read checks host registration and existence without scanning changed files or requiring a commit. file:exists alone cannot confirm registration. Delays are 5 s, 15 s, then 60 s after each unsuccessful probe, with a 10 s RPC timeout. One store timer also handles ordinary exclusions. Destruction cancels the timer and late probe results are ignored.
- Probe success or a valid status push clears the exclusion. Consumers subscribe with takeUntilDestroyed and refresh the current matching root. A watcher cause alone or an ordinary full refresh cannot revive a missing root. Switching active sessions resets tracked paused roots, and workspace selection retries the selected root. Removal releases the workspace. A dry run of the UI can be done with the inspector spec.

## Screenshot in Electron

Open a chat tab bound to a disposable linked worktree. Expand the right-hand Session details rail with “Expand session details”. Scroll to GIT below the task section. Keep the session bound to that path and temporarily rename the idle worktree directory outside Ptah. Bring the window back into focus or reopen the inspector to trigger a read. After the first refusal, capture the expanded GIT section. InspectorGitSectionComponent renders a single role="status" paragraph in its inline root-unavailable case, replacing branch, counts and Review changes. It reads “This worktree is no longer available. Ptah will check again.” Restore the original directory name and allow the next probe and debounce to complete.

## Focused verification

| Check | Outcome |
| --- | --- |
| Jest core | 2 suites, 22 passed, 0 failed |
| Jest git-ui | 1 suite, 80 passed, 0 failed |
| Jest chat | 3 suites, 68 passed, 0 failed |
| Total | 6 suites, 170 passed, 0 failed |
| Library TypeScript checks | 3 passed, 0 failed |
| ESLint | Exit 0 for 12 files. Nx skipped enforce-module-boundaries because no cached project graph was available. |
| ptah_get_diagnostics | No diagnostics in the 12 requested files after correcting four fixture typing errors. 500 diagnostics in sibling files remain outside scope. |

The branch suite intentionally logs simulated network failures. The core suite emitted a Jest config module-loading warning and completed successfully.

```sh
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts libs/frontend/core/src/lib/services/rpc-call.util.spec.ts
npx jest --config libs/frontend/git-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/change-set/change-set.store.spec.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/git-ui/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/services/change-set/change-set.store.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts libs/frontend/git-ui/src/lib/services/git-branches.service.ts libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts libs/frontend/chat/src/lib/services/change-set/change-set.store.spec.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/git-ui/src/lib/services/git-branches.service.spec.ts libs/frontend/core/src/lib/services/unavailable-git-roots.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts libs/frontend/core/src/lib/services/rpc-call.util.ts libs/frontend/core/src/lib/services/rpc-call.util.spec.ts
```

## Open risks

- The Angular DOM spec verified the live status and its removal. Electron visual review and live host recovery remain for the coordinator. No build, serve or e2e ran in this lane.
- A root excluded from normal tab resolution may still receive the capped availability probe until it is cleared, released or the renderer is destroyed. A positive host response is required for automatic recovery. Background timer throttling can delay it.
- The manual dependency review covered the relevant tags and imports. Full Nx enforcement remains for CI.
