Verdict: APPROVE

| Severity | File:line | Evidence | Fix |
| --- | --- | --- | --- |
| — | — | No open findings at `e5c2eb7cac`. | — |

## Prior findings

| Finding | Resolution | Verification |
| --- | --- | --- |
| Major, pre-flight budget across revisions and resets | Resolved | `host-routing.coordinator.ts:411,670–680` uses the tab's outstanding set at admission. Each chain remains tracked across revision changes and configuration resets until its own cleanup. The parameterized test holds the first request open while a newer request settles or routing toggles off and on. It asserts budget 0 in both cases and budget 1 for a different approval after the first request settles. |
| Major, T2 could seed its own containment root | Resolved | `host-routing.coordinator.ts:305–313` snapshots the session root and reports `root-unknown` before registering work when the root is absent. The fixture gives both workspaces valid plan and carrier files, asserts zero gate calls before the cwd is learned and again in the separate known-root mismatch case, and observes the corresponding diagnostic in each case. |
| Minor, T2 rejected a canonical root alias | Resolved | `host-routing.coordinator.ts:365–380` resolves the carrier under the session's root after checking canonical equality. The fixture supplies a real junction as the mutation root and waits for one gate publication. The alias refers to the same plan as the prior rejected transition, so publication also shows that the rejection did not reserve the plan. |

## Regression checks

- **Outstanding map lifetime.** The map is independent of tab state, so resets and tab eviction leave genuinely outstanding work visible to a later admission for that tab ID. Fulfillment, rejection and stale results all reach cleanup. Each cleanup removes its own promise, and the last one deletes the tab entry. The set remains shared by overlapping requests until it empties.
- **Promise identity and rejection.** Both settlement callbacks close over the final chained promise, which is also stored in `state.inFlight` and the outstanding set. Native promise callbacks run after assignment. Thus an old completion cannot clear a newer `inFlight`. Request rejection is handled by the second `.then` callback, and settlement catches work failures. The `.finally` callback performs synchronous collection cleanup and creates no detached promise. A throw from the settlement error logger could still escape, as it could in the previous chain.
- **T3 with an initially unknown root.** A PostToolUse event for a known session can still establish its cwd from the SDK hook's host-provided cwd before the shared root guard runs. The existing T3 test starts without a turn-ended cwd and exercises plan-missing, rejection of a different workspace, and successful attribution of a qualifying subagent write to its parent session.

Reviewed `git show e5c2eb7cac -- libs`, the current coordinator and its fixtures, and both resolution reports. The focused coordinator Jest suite passed all 68 tests with `NODE_OPTIONS=--max-old-space-size=4096`. No source files were edited.
