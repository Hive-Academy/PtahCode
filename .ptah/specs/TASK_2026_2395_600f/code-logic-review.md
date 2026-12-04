# Code Logic Review - TASK_2026_2395_600f

Verdict: REVISE (1 blocking, 4 moderate, 2 minor). Review only; no code was run (the coordinator owns the checks).

## Findings

### B1 (blocking) - the user-typed `/session-handoff` slash path still ends the query and kills subagents

- Where: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2098-2118` and `:2152-2165` (slash router, unchanged by this diff). Renderer side `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:868-878` (`isIdle` looks only at the root turn).
- Scenario: the budget banner shows, the skill is installed, the user types `/session-handoff` (the skill description invites this). The main turn is idle but a background subagent, shell task or wakeup is live. The message dispatcher sends it as a slash command. The router ends and recreates the query (per the research report lines 36 and 42), so the subagent and background task die. The new `live-work` refusal never runs, because the query is gone before the tool is called.
- Batch 1 deliberately kept this path "unchanged". Against the product rule it is the same defect, reached by hand.
- Fix: have the slash route consult the same live-work source (`readHandoffSdkWork` / `session:handoffWorkStatus` logic) before teardown. If work is live, refuse the slash with a coded `RpcUserError` that names the running work. Or rewrite the typed `/session-handoff` into the advisory text. At minimum, make the renderer's held-slash `isIdle` also require a `quiet` work state.

### M1 (moderate) - the advisory is never delivered on Codex, provider-native or query-less sessions, and nothing tells the user

- Where: `session-handoff-rpc.handlers.ts` `handoffWorkStatus` (about line 117): `!record?.query || ... || !turn || !subagents` returns `unknown`. `follow-up-queue.service.ts` `hasQuietBudgetWork` treats everything but `quiet` as "wait".
- Scenario: Codex or provider-session runtimes have no `SessionLifecycleManager` record. A Claude session whose query ended (idle close, restart before resume) has none either. The advisory stays in `held` forever. The banner says "queued, runs after this turn" and the manual button stays "Wrap-up requested".
- Inconsistent with the backend: `SessionHandoffService.admissionWork` treats non-Claude runtimes as `[]` (no work) and lets them proceed.
- Fix: for non-Claude runtimes, answer from the runtime (`LiveChatSessionResolver` plus the lane inventory), as the handoff service does. For a session with no live query, a plain next-turn message cannot kill anything, so treat it as quiet. Otherwise keep `unknown` but give a bounded wait and a visible notice.

### M2 (moderate) - indefinite pending with no visible reason, no timeout and an unbounded 2 s RPC poll

- Where: `follow-up-queue.service.ts:~200-215` (`scheduleAdvisoryCheck` reschedules at `ADVISORY_RECHECK_MS` while any advisory exists). `session-budget-actions.service.ts` `requestWrapUp` (the manual enqueue).
- Scenario: a recurring cron, a long `Monitor` or an unavailable state leaves the entry `held`. The tab then polls `session:handoffWorkStatus` every 2 s for as long as the tab lives, with no backoff. The user gets no text saying what is running. The manual wrap-up has no withdraw path: `cancelAutoHandoff` only withdraws the automatic entry.
- Fix: back off the poll (2 s, then 10 s, then 30 s). Return the blocking reason (the busy ids) from the RPC and show it in the banner ("waiting for 2 subagents"). Add Cancel for the manual advisory.

### M3 (moderate) - deferred predecessor retirement is invisible and polls forever

- Where: `session-handoff.service.ts:1453-1475` (`deferRetirement`, 1 s timer, `RETIREMENT_RECHECK_MS` at line 106) and the spawner's `scheduleRetirementRecheck`. `retirementDeferred` is exposed in `status()` (line 321) but no renderer code reads it (a `libs` grep finds only backend files).
- Scenario: the successor is already running and the predecessor stays open, with possibly overlapping edits in the same worktree. The only trace is a log line. If the work is a never-ending wakeup or cron, the loop calls `acknowledgeOnce` (store read plus resolver calls) every second for the life of the process. The timer is `unref`'d, so it does not block exit.
- Fix: surface `retirementDeferred` plus the work ids in the handoff banner. Back off the recheck. Add a hard cap that stops polling and leaves an explicit "predecessor left open" state.

### M4 (moderate) - the pending advisory intent is lost on reload; the manual button has no durable record

- Where: the `budgetAdvisories` map in `follow-up-queue.service.ts` (cleared in `onDestroy`). The coordinator re-fires from tab state after a reload, so the automatic path recovers. The manual advisory does not, and the manual wrap-up mark is renderer memory only.
- Scenario: the user clicks "Wrap up & hand off" while work is running, reloads, and nothing is sent or shown. Low impact (the advisory is advisory), but it is a silent drop.
- Fix: note it in the banner, or accept it and document it.

### m1 (minor) - the `launchedTasks` and `wakeups` sets can go stale between Stop snapshots

- Where: `no-activity-watchdog.ts` PostToolUse branch (`wakeups.add`, `launchedTasks.add`) and the Stop branch. They are cleared only by a Stop that carries `background_tasks` / `session_crons`. The SDK states these are empty arrays when nothing is in flight, so a normal Stop clears them. A query that never reaches a Stop (crash, abort) is covered by `stop()`.
- The residual risk is a fired wakeup that is not followed by a Stop snapshot. It fails safe (a false `busy` or `live-work`), but could make the handoff look refused for no reason.

### m2 (minor) - Batch 1 UI copy

- The banner text "runs after this turn" still contradicts the new wait-for-quiet semantics (the batch report admits this).

## Checked and found correct

- RPC `handoffWorkStatus` validates params with the schema. Every error path in it returns `unknown` or `busy`, and `quiet` requires all of: attached stream, idle phase, non-undefined work and lane reads. A throw from a dependency makes the RPC fail, and `hasQuietBudgetWork` catches that and returns false (a 5 s timeout also defers). It cannot report quiet on a read error.
- Ownership: the RPC requires `record.tabId`, `realSessionId` and `lifecycle.find(sessionId)` to be the same record. The advisory re-checks the tab's `claudeSessionId` at flush, after the RPC and again inside the sender after the async validation, so a replaced tab or session withdraws it.
- Duplicate advisories: one per session id (`enqueueBudgetAdvisory` returns null if present). Backend `require-idle` arbitrates a racing turn. A confirmed `TURN_IN_FLIGHT` keeps the advisory held without sending.
- The advisory is plain text and never starts with `/`, so the automatic and manual-button paths cannot trigger the slash teardown. There is no auto-resend: a failed outcome goes to `failed` with the manual Retry.
- Backend handoff: `admissionWork` runs once before reservation and once after adoption and the ack record is saved. Any `undefined` (unknown) or non-empty result reverts the adoption, discards the starting record and returns the retryable `live-work`. Retirement re-checks work inside `retireCaller`, defers instead of ending, and `endSessionIfTokenMatches` guards against closing a successor-owned query. `forceIdle` is skipped when the query token changed. Adoption rollback on a thrown adoption is present.
- Ack store: `predecessorRuntime` and `predecessorQueryToken` are optional, so older records still parse. With no token the arm falls back to the live record's token.

## Races not fully closed (accepted, not defects)

Work can start between the final admission check and the successor start. The retirement recheck covers it, but the predecessor then stays open alongside the running successor (M3).

## Tests

I did not run tests (rule). Spot-reading suggests the specs add live-work cases (`session-handoff.service.spec.ts` +158 lines, RPC spec +112, queue spec +129). None covers B1 (typed slash with live work), M1 (native runtime) or the poll backoff, so none of those gaps would fail a test.
