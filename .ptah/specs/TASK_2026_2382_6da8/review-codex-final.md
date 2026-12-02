# Onboarding skills release review

Reviewed `origin/main...HEAD` on `chore/onboarding-prs-v2-sync` at `d757cd4696`, covering PRs #1618 and #1624. The three-dot comparison isolates the branch changes from the mainline merge. I used `context.md`, `decisions.md`, the prior code reviews, and the design and visual follow-up as the baseline. The merge changed none of the files in the feature diff relative to its first parent. The relevant shared focus-token update leaves the review host’s local focus color override in place.

## Critical

None.

## Serious

1. **The renderer deadlines are shorter than a valid backend run, and an install can keep writing after the UI offers retry.** `libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts:1-2` sets 5 minutes for preview and 15 minutes for install. All four renderer call sites pass the correct option in milliseconds. The schemas permit up to 200 skills (`libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.ts:43-60`), and each CLI invocation has a 120-second budget (`libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli.ts:57,227-240`). With the solo warm-up and four workers, 11 selections can take four waves, up to 8 minutes of CLI time, and 200 can take 51 waves, up to 102 minutes. The sequential install can spend 22 minutes on staging alone for 11 skills or 400 minutes for 200, before hashing, writes and propagation. For a reproduction, let all 11 CLI invocations succeed after 90 seconds each. Preview takes about 6 minutes and install takes about 16.5 minutes. The new budgets cover the recorded 113–117-second run at comparable speeds.

   `libs/frontend/core/src/lib/services/claude-rpc.service.ts:174-187` drops timed-out replies locally. Analyze clears the install run ID and returns to review on transport failure (`libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts:1269-1311`). Team Builder clears its run ID before reporting failure (`libs/frontend/onboarding/src/lib/proposal/team-builder-run.coordinator.ts:854-880`). A retry creates a new ID while the original run may still write or propagate the same workspace. The backend only rejects duplicate IDs and has no per-workspace guard at that entry point (`libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1557-1587,1618-1620,1690-1734`). Define a shared operation budget with a backend terminal outcome that the renderer can receive, or track progress and terminal state by run ID. Keep install sequential and retain or reconcile the active run before accepting a retry.

## Moderate

1. **Analyze announces a load failure during a normal first load.** `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts:897-928` sets loading, sets `loadError` true when there is no prior result, clears the error text, and awaits the review. It binds both flags into the review at lines 382–395. The new `stackMessage` checks `loadError()` before its loading branch and synthesizes an error when `error()` is null (`libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts:383-400`). While that request is pending, the table renders an alert and a Try again button in place of the approved loading skeleton (`stack-skill-review.component.html:169-195`, `stack-skill-table.component.html:60-82`). Distinguish an in-flight first load from a completed failure. Cover the actual host bindings with a deferred first-review response, then assert the transition to either populated rows or recovery.

2. **After a preview failure, the workers keep starting queued skills and can bury the actual error behind the renderer timeout.** `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1399-1429` stores failures by index, but workers continue claiming indices until the entire queue is exhausted. A malformed second skill can fail immediately while later network-bound stages fill the entire deadline. The old sequential loop stopped at the first failure. The prior review noted the queue behavior and assumed the 5-minute deadline covered it. Preserve the decided input-order error and await in-flight cleanup, then skip unclaimed work after a worker observes a failure. All earlier indices have already been claimed by that point. Validate skill identifiers before staging when possible, and add a test with more items than the four worker slots. Preview has no backend cancellation path. Leaving the page discards its result locally, and an overlapping retry can start a second worker pool.

## Minor

1. **The page-sticky header has no top clearance for keyboard focus.** The main table sticks its header at block-start when the wrapper can use page scrolling (`libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.ts:106-116`). The review updates only the page scroller's block-end padding for the selection rail (`stack-skill-review.component.ts:615-637`). In wide mode a reverse tab or Escape focus restore can target a control under the sticky header, since it can already be inside the page viewport. The design requires focus clearance at both edges (`design-spec.md:195`). Give table focus targets clearance for the sticky header or keep the header in flow when that clearance cannot be guaranteed. Verify reverse Tab and Escape with the header pinned in Electron.

## Checked behavior and verification

- The preview warms the cache with the first skill alone, deduplicates in first-occurrence order, and uses indexed results with at most four workers inside each request. Staging errors clean up their temporary directories, including failed CLI stages and exceptions while listing files or hashing. In the normal reply path, the renderer rejects incomplete previews and keeps the selection available for retry.
- Install is sequential within each request. Explicit cancellation stops the next iteration, while the active install can complete its write and enter the partial result. Team Builder retains its late-result reconciliation for explicit Stop. Consent verification is still against the staged content before writing. The deadline finding concerns transport failure and retry.
- The compact tables preserve selection keys across the main row, nested candidates and the rail, and retain inline draft and build detail. The main table and nested candidates have no capped vertical scrollport. The shared wrapper change adds a class without changing the overflow fallback condition. The page-sticky header selector targets the outer table only and returns the header to flow on horizontal overflow or during an inline draft, consistent with decision 18 and the visual follow-up. The documented duplicate unjudged IDs remain deferred under decision 16.
- Focused Jest passed 222 tests across 10 suites. The backend install suite passed 24 tests, eight onboarding suites passed 189, and the shared table reflow suite passed 9. Backend tests mock CLI staging. I inspected the approved in-workspace prototype screenshot and read the Electron visual follow-up for decision 18. I did not run a fresh Electron session or exercise live network timing. No Nx, build, serve, dev or e2e commands were run.

CHANGES_REQUESTED

## Orchestrator follow-up (round 1 fixes)

- Serious #1 (timeout scaling + concurrent-install race): fixed. `skill-consent-rpc-timeouts.ts` now scales `skillPreviewRpcTimeoutMs(count)` / `skillInstallRpcTimeoutMs(count)` with the actual skill count, mirroring the backend's 120s-per-skill CLI budget and 4-way preview pool, at all 4 renderer call sites. `setup-rpc.handlers.ts` adds an `activeInstallWorkspaces` guard so a renderer retry under a new run ID cannot race a still-running install for the same workspace.
- Moderate #1 (false load-error during first load): fixed. `stack-skill-review.component.ts`'s `stackMessage` now checks `loading()` before `loadError()`, so the optimistic `loadError` the host sets before a first load resolves no longer pre-empts the loading skeleton. New test added.
- Moderate #2 (pool keeps claiming after a failure): fixed. The preview pool in `setup-rpc.handlers.ts` now stops claiming queued skills once any has failed. New test with more skills than the 4-worker pool added.
- Minor #1 (sticky header focus clearance): deferred to GitHub follow-up issue [#1628](https://github.com/Hive-Academy/PtahCode/issues/1628), not fixed in this PR.

See `.ptah/specs/TASK_2026_2382_6da8/decisions.md` (decisions 22-23) for full detail.


## Round 2 re-review

Reviewed the uncommitted source and test changes against `HEAD`, limited to the round-one fixes.

### Critical

None.

### Serious

1. **The scaled deadlines cover CLI time, but the install RPC can still time out during a valid run.** All four call sites size the deadline from the submitted count. With one skill, both deadlines are 150 seconds. At the 200-skill schema limit, preview gets 102 minutes 30 seconds for one solo stage and 50 pooled waves. Sequential install gets 400 minutes 30 seconds. Neither value exceeds the renderer timer's supported range, and short selections get shorter deadlines than the round-one constants. The 30-second allowance applies once per request, while install awaits source-root work and harness propagation for every successful skill, then awaits a final propagation after persisting selection. Preview also lists and hashes files and removes staging directories inside each worker slot. For example, 11 installs with 119 seconds of CLI time and four seconds of other work per skill take 1,353 seconds before the final propagation, past the 1,350-second deadline. The same-key guard rejects an overlapping retry, but the UI still loses the terminal result and offers retry. Give the full operation a backend-enforced budget with a terminal result the renderer can receive, or keep the run ID available for status reconciliation on transport timeout. See `libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts:9`, `libs/backend/rpc-handlers/src/lib/handlers/skills-sh-rpc.handlers.ts:445`, and `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1739`.

### Moderate

1. **The guard compares raw path strings that can identify the same workspace.** The explicit-path branch returns the registered folder's original spelling. The omitted-path branch uses the active root, which Electron can store after `path.resolve` while retaining the original spelling in its folder list. For example, register a folder with a trailing separator, activate its resolved path, and submit overlapping explicit-root and omitted-root installs under different IDs. The requests can acquire different keys and target the same directory. Use a common workspace identity for both branches, consistent with `sameWorkspaceRoot`, and test equivalent spellings across both request forms. For identical keys, the check and reservation are synchronous, a rejected retry registers no state, and `finally` releases both entries after success, cancellation, or a thrown failure. See `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1559`, `libs/backend/rpc-handlers/src/lib/utils/workspace-authorization.ts:25`, and `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:175`.

### Minor

No new findings. The round-one sticky-header focus issue remains deferred to #1628 as recorded above.

### Resolved behavior and verification

- The rowless initial Analyze load now displays loading while the optimistic `loadError` is true. A refresh with a retained judge or detected items bypasses the skeleton, so a genuine error still takes precedence. For a rowless refresh, the loading branch can take precedence while the request is pending, and Analyze clears loading in `finally`, so a completed refresh failure remains visible. The new component test covers the pending first load. The refresh transition was checked through the source, without a new browser run.
- Preview claims indices synchronously in ascending order and stops issuing claims when a worker records a rejection. Every lower index has already been claimed at that point. The handler waits for active workers to settle and then reads the indexed results in input order. The new seven-skill test covers one solo stage, four pooled stages, and two entries that must stay queued. The existing multiple-failure test checks that the lower-index rejection wins and staging directories are removed.
- Focused Jest passed 199 tests across five suites, including 26 backend tests and 173 onboarding tests. Backend staging was mocked. No Nx, build, serve, dev, or e2e commands were run.

CHANGES_REQUESTED

## Orchestrator follow-up (round 2 fixes — final revise round)

- Serious #1 (per-skill overhead not covered by the flat buffer): fixed. `skill-consent-rpc-timeouts.ts` adds a `PER_SKILL_OVERHEAD_MS` (15s) term multiplied by the skill/wave count, before the one-time `FIXED_OVERHEAD_MS` (30s). The cited 11-skill case (119s CLI + 4s other work/skill = 1353s) now has a 1515s deadline (~162s margin).
- Moderate #1 (raw-string workspace key): fixed. `activeInstallWorkspaces` is now keyed through `normalizeWorkspaceRoot` (`@ptah-extension/platform-core`'s canonical workspace-identity helper, already used the same way elsewhere in the repo), so the explicit-path and omitted-path branches resolve to the same key regardless of spelling (trailing separator, resolved vs registered form). New test covers differing spellings across both request forms.
- Updated test literals for the new timeout formula (1 skill: 165_000ms; 2 skills install: 300_000ms). Backend spec: 27/27 passed. Frontend specs: 173/173 passed.

Per task instructions (fix Critical/Serious/Moderate with at most 2 revise rounds; defer Minor), this is the 2nd and final revise round. See `.ptah/specs/TASK_2026_2382_6da8/decisions.md` (decisions 26-28) for full detail.


## Round 3 re-review (final)

Reviewed the final uncommitted revisions against the two round-two findings.

### Critical, Serious, and Moderate

No remaining release-blocking findings.

- **Timeout scaling.** Each preview wave gets 120 seconds for CLI work plus 15 seconds for non-CLI work, with a single 30-second allowance for the whole request. Eleven skills take one solo wave and three pooled waves, giving preview 570 seconds. Install applies the same 135-second allowance to every sequential skill, so eleven skills get 1,515 seconds. The round-two example uses 1,353 seconds before final propagation, leaving 162 seconds for that step and any additional overhead. One skill gets 165 seconds, two sequential installs get 300 seconds, and the 200-skill limits are 6,915 seconds for preview and 27,030 seconds for install. The budgets cover the reported scenario. The non-CLI allowances are estimates, and sufficiently slow filesystem or propagation work can still exhaust them. See `libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts:8`.
- **Workspace identity and cleanup.** The handler imports `normalizeWorkspaceRoot` from `@ptah-extension/platform-core`, computes one key after resolving the workspace, and uses it for `has`, `add`, and `delete` in `finally`. The installer still receives the resolved workspace path. In the regression test, explicit lookup returns the registered spelling with a trailing separator, while omitted lookup returns the plain active root. The old guard would reserve two distinct raw strings while the first install is paused, so the expected rejection would fail. The normalizer resolves both paths and strips trailing separators, and the test confirms the first install can finish after the second is rejected. See `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1594`, `libs/backend/platform-core/src/utils/normalize-workspace-root.ts:33`, and `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts:335`.

### Minor

No new findings. Sticky-header focus clearance remains deferred to #1628.

### Verification

Focused Jest passed all 200 tests across five suites, including 27 backend tests and 173 onboarding tests. Backend staging was mocked. Timeout headroom was checked by calculation. No Nx, build, serve, dev, or e2e commands ran.

APPROVED
