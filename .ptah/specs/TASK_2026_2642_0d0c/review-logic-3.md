# CHANGES REQUIRED

| Finding | Status | Evidence in the uncommitted tree |
|---|---|---|
| B1 · Tool-free summary | Fixed | bot-run-config.ts:326–338 sets noTools. rpc-bots-conversation.schemas.ts:52–63 and bot-run-row-codecs.ts:142,204 preserve it. bot-run-policy-gate.ts:220–232,272–295,307–330 denies before safe reads, questions and explicit allows in both paths. sdk-query-options-builder.ts:2059–2076,2213,2241–2247,2606 installs the gate and removes built-ins on new queries. bot-session-host-summary.ts:41–50,217–219 and chat-session.service.ts:2685–2697 fail closed on invalid policy or a failed live permission change. See N4 for reuse after failure. |
| B2 · Revoked rollover policy | Fixed | bot-rollover.ts:149–160,189–221 resolves again and rejects changed revisions. sqlite-bot-run-repository.ts:223–257 checks token, deletion, archive, enabled state and revision inside each rollover claim before inserting. |
| M1 · Summary cancellation and termination | Not fixed | bot-session-host.adapter.ts:320–334,358–383 signals cancellation and chat-session.service.ts:2619–2638,2712–2719 checks before send. bot-rollover.ts:558–574 attempts retirement on false interrupt. The adapter timeout can still count as acknowledgement, and failed cleanup loses its owner tracking. See N1–N2. |
| M2 · Cross-revision summary | Fixed | bot-rollover.ts:129–150 awaits retirement before writing the new revision. bot-session-host.adapter.ts:267–289 uses config-reinit and propagates failure. bot-rollover.spec.ts:721–755 checks ordering under kickoff failure. |
| M3 · Durable steering | Accepted follow-up | bot-run-pump.ts:182–214 still interrupts and settles before enqueue. The crash and competing-host gap matches review-logic-2.md. No wider regression confirmed. |
| M4 · Background contention | Fixed | sqlite-bot-run-repository.ts:192–196 and bot-run-pump.ts:524–530 return lost-claim. bot-run-pump.ts:352–395 retries a stale revision once and exits on contention. bot-conversation.service.ts:494–511 observes dispatch rejection and schedules completed work. Lines 119–120 and bot-rollover.ts:331–337,620–626 resume dispatch after ordinary rollover cleanup. No lost-claim spin or independent permanent stall confirmed. |
| Minor · Execution availability | Fixed | register-bots-services.ts:43–58,92 wires the predicate used by bot-application.service.ts:153,244,251. bots-rpc.handlers.ts:50–51,193–205,224–249 checks start, message and rollover, returns PROVIDER_SESSION_UNAVAILABLE on false and leaves Stop available. |
| M5 · Overlapping UI actions | Fixed | bot-conversation.store.ts:232–268,308–336,383–414 uses separate operation counters and guarded finally blocks. Mutation checks reject stale data after clearing the appropriate pending flag. |
| M6 · Local rollover Stop | Not fixed | bot-conversation-panel.component.ts:131–146,179–188 and bot-conversation.store.ts:389–403,619–631 display the local phase, enable Stop and poll. Stop can still report idle and suppress the eventual rollover result while the backend proceeds. See N3. |
| Fake SQLite trigger splitting | Safe for current migrations | fake-sqlite-database.ts:389–422 retains the header through a line ending in BEGIN and consumes body semicolons through standalone END;. This covers 0105_bot_runs.ts:136–144 and the existing same-line headers, including 0104_knowledge_store.ts:183–189. The change is confined to the test fake. |

## New findings

### N1 · Major · Failed retirement leaves a live owner with no cleanup path

When interruption fails and ending the session throws, bot-rollover.ts:557–574,582–588,597–626 skips settlement, token release and queue dispatch, yet calls finishFlight. Lines 672–682 remove the flight and resolve Stop's waiter. Even if a later terminal event settles the run, bot-conversation.service.ts:487–514 never clears the token. A second Stop skips coordinator cancellation at lines 289–295. bot-reconcile.ts:87–100 skips a live owner, and bot-run-config.ts:388–392 continues to report rolling-over. The test at bot-rollover.spec.ts:706–718 checks retention only.

Keep a token-scoped cleanup record until a matching terminal event or successful retirement. Let Stop retry failed cleanup and report failure while termination remains unconfirmed. On confirmation settle the run, fail the rollover with the matching token, and resume or cancel queued work according to Stop intent. Test a transient end failure followed by late settlement and by a second Stop.

### N2 · Major · The adapter timer can substitute for terminal acknowledgement

After a successful interrupt request, bot-rollover.ts:565–572 waits for the summary promise. bot-rollover-helpers.ts:169–184 accepts any resolution or rejection. With a sent summary and no terminal event, the adapter's own timer at bot-session-host-summary.ts:167–201 can interrupt again, skip retirement on true, and call finish with SEND_TIMEOUT. It also calls finish after catching a failed retirement. Lines 284–290 resolve the summary with that failure. This can win the coordinator's second wait and permit token release at bot-rollover.ts:597–603 without a terminal event or confirmed retirement. The never-resolving stub at bot-rollover.spec.ts:690–700 omits the adapter timer.

Give the coordinator one timeout and one cleanup operation. Track actual terminal acknowledgement separately from summary result delivery. Require confirmed retirement when acknowledgement is absent. Exercise both timers with interrupt returning true and no terminal event.

### N3 · Major · Stop can miss preparation or launch kickoff after cancellation

During initial resolution at bot-rollover.ts:73–76 the coordinator has no flight until lines 119–126. Delay provider lookup at bot-session-host-resolution.ts:115–119 and press Stop. bot-conversation.service.ts:289–295 skips cancellation and bot-run-pump.ts:240–245 returns idle. bot-conversation.store.ts:310–311,352–358,407–412 clears local rollover, stops idle polling and discards the later RPC result. The backend can then begin rollover.

During the second resolution, bot-rollover.ts:177–193 checks abort only before awaiting. Stop or timeout during that await sets abortReason, but lines 200–244 still create, claim and start the candidate before raceAbort checks at lines 264,510–513. cancel waits for completion at lines 376–381 even if resolution stalls.

Register cancellable preparation by bot and authorized workspace before provider resolution. Race resolution against cancellation, recheck before acquiring the token and before creating the candidate, and preserve UI tracking until cancellation is acknowledged. Test Stop with each resolution held pending and assert no later launch.

### N4 · Major · A failed rollover can leave ordinary turns without built-in tools

Start with an inactive old session or force retirement by changing revision. The summary resumes through chat-session.service.ts:2639–2665,5521–5526,5593–5598 with the summary policy. sdk-query-options-builder.ts:2241–2247,2606 builds that query with an empty tools array. If kickoff fails after a successful summary, bot-rollover.ts:265–282,557–575,616–626 keeps the old query and only ends a bound candidate. bot-run-queries.ts:47 returns the summary as latest. With the same revision, bot-run-pump.ts:308–310,336–350 skips retirement. The live continuation at chat-session.service.ts:2680–2725 changes model, effort and permission level without rebuilding the tool list.

Retire a query created with summary-only options before returning the preserved link to normal dispatch, or detect the transition from noTools to ordinary policy and rebuild before sending. Test an inactive old session, successful summary, failed kickoff and ordinary same-revision message. Assert that the ordinary query gets its configured built-ins.

## Scope

Static review of Ptah git status and diff statistics, the prior report, and tracked and untracked source and specs. References use project-local filenames. No tests or rendered UI checks were run. Only this report was written.
