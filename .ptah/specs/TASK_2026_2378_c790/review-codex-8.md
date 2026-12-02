Verdict: changes-needed

Reviewed the working-tree diff under `libs/backend/cli-agent-runtime`, `revise-round-1.md`, and D15–D17. Traced the affected calls into the SDK where required.

## Review-codex-5 findings

1. **Closed — permission routing.** `session-spawner.service.ts:1274`, `:3554`, and `:3915` restore the parent routing ID and branch-qualified child label for first starts and successors. The first-start policy assertion at `session-spawner.service.spec.ts:1755` checks both fields. The policy hunks match `origin/main`.
2. **Closed — pending state outlives a replaced entry.** `session-spawner.service.ts:2744`, `:2751`, and `:2786` preserve or track the exact promise used by the prune at `:2793`. Both fulfillment and rejection clear that promise's mark at `:2810`. The extended regression at `session-spawner.service.spec.ts:2548` releases the gates and checks that later settlements reclaim turn 1.
3. **Not closed — real StopFailure/result correlation remains unverified.** The renamed spec at `session-spawner.service.spec.ts:2271` accurately tests pre-correlated events. D17 explains why synchronous callback entry preserves the ID if the hook request is read first. It leaves open which line the CLI writes first for StopFailure. If the result is transformed first, `libs/backend/agent-sdk/src/lib/message-transform/result-message.transformer.ts:49` emits the result event and `:59` closes its turn. A subsequent same-turn StopFailure runs `openTurn` at `libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts:96`, obtains a fresh ID at `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts:512`, and bypasses the spawner's cross-source match. The parent can receive two completions and the later hook can replace the authoritative cause in status. The minimum next step is to capture hook-request and result order for the supported CLI version on a capped turn that emits StopFailure. A result-only trace does not exercise this case. If the CLI supports result-first delivery, correlate at the query/turn boundary and test both orders through the real transformer and hook handler. Reusing the last closed session ID unconditionally would risk merging a genuine next turn.
4. **Closed for the reported notifier wait.** `lane-completion-notifier.service.ts:1162` awaits lineage and `:1169` then re-reads the cause and rebuilds the envelope before invoking the adapter. The gated-lineage spec checks a single send with corrected text and envelope cause. The adapter introduces a further admission window described below.

## Additional finding

**Moderate — The cause can still go stale before the parent queue accepts it.** `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1169`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:526` and `:587`.

1. StopFailure produces a `provider-error` envelope. The notifier's final lookup still sees `provider-error` and passes the rendered string to the SDK adapter.
2. The stream pump awaits message construction before pushing to the parent queue. If result processing runs during that suspension, the child's same-status refinement records `max-turns`.
3. The pump enqueues the SDK message built from the old string. `session-spawner.service.ts:2992` can correct the returned envelope for bookkeeping, while the queued parent message still carries `provider-error`. The gated notifier test substitutes the adapter and stops at the call boundary.

**Suggested fix.** Resolve and render the completion at the adapter's admission boundary, after asynchronous preparation and immediately before enqueue. Add a regression that gates preparation inside the adapter, refines the cause, and inspects the actual queued message and recorded completion.

## Known open gap

A delivery that never settles retains its entry through the age prune at `session-spawner.service.ts:2793`. Repeated stalled deliveries can accumulate while the runtime is live. The WeakSet fixes retention after promises finish. Bounding stalled deliveries remains a follow-up and requires a timeout or cancellation that also addresses late sends and chained corrections.

## What I did not check

- No Jest, typecheck, or other execution checks were run. The regression tests were reviewed statically.
- No live CLI or parent-tab run was performed. The CLI's StopFailure-before-result ordering and the bundled SDK dispatch implementation described in D17 were not independently verified. `ptah_inspect` could not read the SDK dependency through the worktree's external `node_modules` link.
- This was a re-review of the uncommitted runtime changes and their relevant SDK callers, without repeating the full branch review.
