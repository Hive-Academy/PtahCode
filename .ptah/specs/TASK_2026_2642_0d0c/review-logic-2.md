# Bots phase 2b logic re-review

**CHANGES REQUIRED**

Static review of the uncommitted diff and untracked production files on feat/bot-continuation. Locations use project-local filenames. Earlier IDs are line numbers in review-logic.md. A partial repair is marked **not fixed**. No Jest, SDK, multi-process, migration replay or rendered UI checks were run.

## Earlier blockers and majors

| Earlier finding | Status | Evidence |
|---|---|---|
| 7 · Blocker · Native delegation | fixed | bot-host-denied-tools.ts:19–25 includes Task and Agent. bot-run-policy-gate.ts:202–215 denies them before explicit allows. sdk-query-options-builder.ts:2276–2288 adds them to SDK exclusions. |
| 8 · Blocker · Rollover authority and tool-free summary | not fixed | bot-rollover.ts:129–154,177–188 persists both runs. sqlite-bot-run-policy.provider.ts:88–103,189–192 rejects terminal authority and uses the direct link. The summary still permits tools and kickoff can use stale policy. See B1–B2. |
| 9 · Blocker · Revision retirement interrupts the next claim | fixed | bot-run-pump.ts:335–351,376–390 retires before claiming. bot-session-host.adapter.ts:266–286,567–576 tags config-reinit and bot-conversation.service.ts:511–524 consumes expected callbacks before settlement. See M2 for a separate revision comparison issue. |
| 10 · Blocker · Ordinary queued claim accepts stale definition | fixed | sqlite-bot-run-repository.ts:190–214 checks live enabled, archived, deleted and revision in the claim transaction. bot-run-pump.ts:351–390 resolves again on mismatch. Rollover uses a separate insert. |
| 11 · Major · Foreign or unbound stop falsely succeeds | fixed | bot-run-pump.ts:236–277,551–582 checks PID and start time before queue mutation and requires interruption or tab retirement. bot-session-host.adapter.ts:290–321 reports a missing query or failed retirement. |
| 12 · Major · Steer deduplication and durable intent | not fixed | bot-conversation.service.ts:195–203 and bot-run-pump.ts:129–137 fix old retries and same-host identical steers. Lines 181–213 still interrupt, settle and then enqueue without a durable reservation. See M3. |
| 13 · Major · Concurrent if-idle | fixed | sqlite-bot-run-repository.ts:130–147 checks token, active and queued work after exact deduplication in the enqueue transaction. |
| 14 · Major · Silent queue refusal and second-provider submission | fixed | bot-conversation.service.ts:221–229 and bot-run-config.ts:228–277 check busy submissions. bot-run-pump.ts:313–330,361–374 fails the head on resolution refusal. sqlite-bot-run-repository.ts:292–305 and 0105_bot_runs.ts:108–118 support failed unclaimed rows. |
| 15 · Major · Lazy CLI recovery | fixed | cli-engine/src/lib/register-bots-composition.ts:30–50 resolves the shared service. bot-conversation.service.ts:132,167,275,306,336,346,380–398 awaits cached reconciliation. bot-reconcile.ts:66–115 repairs dead owners without dispatching queued input. |
| 16 · Major · Recovery destroys live rollover | fixed | 0105_bot_runs.ts:20–37 and sqlite-bot-run-repository.ts:353–358 persist owner identity. bot-reconcile.ts:87–111 checks liveness and uses the observed token. bot-session-host.adapter.ts:394–427 supplies production probes. |
| 17 · Major · Stop during summary | not fixed | bot-rollover.ts:500–523,547–564,629–638 requests interruption but discards its boolean and releases the token after a bounded wait even if launch is pending. See M1. |
| 18 · Major · Unhandled turn rejection during candidate start | fixed | bot-rollover.ts:211–230,255,452–469 observes start immediately and constructs the turn waiter only after start, using latched completion and abort state. |
| 19 · Major · Rollback after successful commit | fixed | bot-rollover.ts:273–328 finishes the flight at commit and handles queue/refresh failures separately. Only the old session is retired. |
| 20 · Major · Raw rollover error exposed in response and history | fixed | bot-error-sanitization.ts:65–109 maps codes and allowlisted descriptions. bot-rollover.ts:527–552 sanitizes before persistence. bot-conversation.service.ts:469–491 projects turn failures to codes. bots-rpc.handlers.ts:226–240 masks exceptions. No additional public secret leak confirmed. |

## Confirmed defects and fixes

### B1 · Blocker · Summary drops explicit denials and still permits tools

bot-run-config.ts:325–336 clears the deny list and selects ordinary deny mode. bot-run-policy-gate.ts:219–232,275–286 passes safe tools and AskUserQuestion through. permission-tool-classifier.ts:13–26 includes Read and TaskStop. Edit a live bot to deny Read, then roll over. The summary loses that denial and chat-session.service.ts:2653–2665 reuses the query with only model and effort changes. The shared gate gives no denial even though implementation-plan.md:240 requires zero tools.

Persist an explicit summary-only no-tools restriction and enforce it before safe-tool and question exceptions in both hook and callback. Test Read, AskUserQuestion and an explicitly allowed tool on live and resumed queries.

### B2 · Blocker · Kickoff can execute a revoked policy

bot-rollover.ts:73–76,143–154,177–208 resolves once before summary and reuses that revision and config for kickoff. sqlite-bot-run-repository.ts:217–249 checks only deletion on the bot row. Disable the bot or deny Bash during summary and the candidate can still start with the earlier permissions. sqlite-bot-run-policy.provider.ts:105–151 checks archive and existence but accepts that running snapshot.

Apply the normal live revision and eligibility check within both rollover claims. On mismatch abort and keep the old link, or re-resolve before launching. Exercise an edit while the summary promise is pending.

### M1 · Major · A delayed summary can outlive Stop

bot-session-host-summary.ts:152–187 starts its timer before awaiting continueBotSession. Stop while that call is preparing can find no interruptible query. bot-rollover.ts:521–524,629–638 ignores false and bot-rollover-helpers.ts:158–173 treats timeout as completion. The adapter timer also finishes its waiter without awaiting interruption. The coordinator can then clear the token while chat-session.service.ts:2659–2666 can still send the delayed prompt.

Pass cancellation into preparation and check it immediately before send. Require terminal acknowledgement or retire the query before releasing ownership. Test a delayed send and a false interrupt.

### M2 · Major · Failed rollover can hide a revision change from ordinary dispatch

After a live query on N, edit instructions to N+1 and roll over. The summary records N+1 on the old link (bot-rollover.ts:129–154), but the live path only updates model and effort (chat-session.service.ts:2653–2658). If kickoff fails, the old link survives (sqlite-bot-run-repository.ts:423–443). bot-run-queries.ts:47 returns that summary as latest and bot-run-pump.ts:307–310,335–351 skips retirement because N+1 matches. The next message uses the old instructions.

Track the revision actually installed on the live query, or retire the old query before summarizing across revisions. Test failed kickoff followed by a normal message.

### M3 · Major · Steering still has a gap between interruption and durable enqueue

bot-run-pump.ts:181–213,640–658 serializes only in process. A crash after settling the original turn leaves no steering request. Another host can also claim a queued follow-up after settlement and before the steering insert. The priority ordering in bot-run-queries.ts:41 only helps after insertion.

Reserve the client ID and target run transactionally before interrupting. Block competing claims while the intent is pending, then atomically settle and promote on acknowledgement. Resolve failed or abandoned intents during recovery.

### M4 · Major · A competing claim can reject an unobserved background promise

bot-conversation.service.ts:494–505 calls dispatchNext with void after completion. During bot-run-pump.ts:302–317 another host can claim the head or a rollover can begin. sqlite-bot-run-repository.ts:190–192,541–545 throws on either condition. bot-run-pump.ts:509–523 and bot-run-config.ts:410–429 rethrow the mapped error. No rejection handler observes that background dispatch.

Return a benign lost-claim result on expected contention and attach a logging catch to background dispatch. Test by pausing resolution while a second host claims.

### M5 · Major · Overlapping UI actions can permanently disable Send

bot-conversation-panel.component.ts:150–185 allows Stop during a pending follow-up. bot-conversation.store.ts:191–210,236–247 increments the shared action counter on Stop. The earlier send then returns before clearing _sending. Stop only clears _stopping. Send and Steer remain disabled until the panel resets. The same pattern affects rollover at lines 274–286.

Use per-operation tokens and clear each pending flag in a guarded finally. Keep stale responses from overwriting newer conversation data. Test Stop before send resolves in both response orders.

### M6 · Major · Locally initiated rollover has no working Stop control

bot-conversation-panel.component.ts:173–196 starts rollover from idle but enables Stop only from server phase, active run or queued rows. bot-conversation.store.ts:269–286 sets only _rollingOver while awaiting the RPC. Lines 442–461 poll only for a previously observed working or rolling-over phase. On an idle conversation with no queue the control stays disabled throughout summary and kickoff.

Include local rollingOver in canStop and the displayed phase. Start status polling during rollover and clear local pending state on cancellation.

### Minor · executionAvailable is advisory in the backend

bot-application.service.ts:139,230,236–239 returns the flag. register-bots-services.ts:67–74,81–98 permits an explicit false override while still registering the conversation service. bots-rpc.handlers.ts:165–205 checks only whether that service resolves. With working dependencies and the override false, a direct start or message still executes. Missing dependencies do fail closed. This is a configuration inconsistency, with no remote bypass established.

Use one availability predicate for list/get and execution admission. Test explicit false with a resolvable host and repository. Preserve Stop for work already running.

## Other requested checks

- **Migration 0105 is consistent.** migrations/index.ts:134,676–678 imports and registers version 105. 0105_bot_runs.spec.ts:177–214,357,509 covers placement, upgrade, constraints and rollback. release-2.1.5-upgrade.spec.ts:153–155,202,221 expects 103–105 and head 105.
- **Host and ownership checks.** remote-capability-registry.ts:167–172 marks all six methods HOST_ONLY. bot-session-ownership.guard.ts:68–129 checks durable links, association and metadata. Inspected chat-rpc.handlers.ts:360–396,445,587–600,662–702, session-rpc.handlers.ts:1129,2113,2219 and gateway-chat-bridge.ts:473. No additional bypass confirmed in those paths.
- **Runtime refusals.** bot-session-host-resolution.ts:41–95 and bot-run-config.ts:166–179,228–290 reject lane and mismatched main providers on ordinary execution and submission. B2 covers changes during rollover. bot-error-messages.ts:22–28 and bot-conversation-panel.component.html:88–119 show refusal and retry. The earlier historical-name minor is also fixed by 0105_bot_runs.ts:76,136–144 and bot-run-config.ts:345–353.
