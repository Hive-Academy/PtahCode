| Review-logic-9 item | Verdict | Note |
|---|---|---|
| Major 1 · CR-5076076251 | FIXED | chat-session.service.ts:5915–5940 checks before attachment. chat-stream-broadcaster.service.ts:336–355 rejects a stale token before registration. Teardown targets the created record. |
| Major 2 · CR-5076076295 | PARTIAL | bot-conversation.store.ts:263–313 retains one ID by identity, mode and draft revision or text. Failed Stop and pre-lookup refusals preserve uncertainty. Refresh and unrelated Stop outcomes still lose IDs. |
| Major 3 · CR-5076076230 | PARTIAL | Bot cancellation reaches query invocation and enqueue. chat-session.service.ts:2882–2901 retires a newly resumed record on cancellation. The new checks also affect non-bot sessions. |
| Minor 1 | FIXED | bot-run-pump.ts:1024–1061 requires confirmed non-delivery. sqlite-bot-run-repository.ts:439–449 and bot-run-queries.ts:71–72 restrict clearing to starting → stopped. |
| Minor 2 | FIXED | bot-conversation.service.ts:339–345 delegates the retry to bot-run-pump.ts:427–449. The service test at bot-conversation.service.spec.ts:2307 checks the ID. |
| Minor 3 | FIXED | bot-conversation-store.helpers.ts:297–315,345–374 ignores failures older than a covering success or a newer failure for the same bound. |
| Minor 4 | FIXED | sdk-agent-adapter.bot.spec.ts:490–567 swaps during billing and asserts query creation, swap and return order. |

## Blocker

None found.

## Major

1. **Opening a parent’s history can cancel its recovery.** chat-session.service.ts:4936–4944,4831 passes the offline parent preflight as `parentDeliveryCancelled`. Start recovery after clean EOF. Open the same session’s history while the SDK awaits billing. Lines 4139,5343–5345 set `watch.userArrived`. Preflight now returns user-active at 4903–4905. Lines 5915–5937 end the newly created parent query before attachment. An earlier history open during SDK preparation can also veto launch at 5780–5790. This bypasses the same-session exception at 4967–4980. Gate both new checks on bot identity. Keep the original parent check at 5841. Exercise the real resume method in chat-session-parent-delivery-activation.spec.ts:486–515. Its harness replaces that method at 189–194,232, so the test passes through this regression.

2. **Stop during refresh can leave an accepted draft ready to execute twice.** bot-conversation.store.ts:328–330 retires the ID and publishes the working conversation before awaiting refresh. Click Stop while status, runs or transcript is pending. bot-conversation-panel.component.ts:183–195 allows this. Stop advances the mutation counter at bot-conversation.store.ts:345. Even if Stop fails before interrupting, lines 624–645 return false. The panel keeps the draft at bot-conversation-panel.component.ts:343–349. Enter now sends a fresh ID while the first turn can still finish. Separate message acceptance from refresh freshness. Return success for the acknowledged draft in the same open conversation even if Stop supersedes refresh. Test with a deferred status read and a failed Stop.

3. **Stopping another run discards an uncertain ID.** bot-conversation.store.ts:394–399 clears the pending key for any stopped or cancelled run once sending ends. Let A lose its acknowledgement and finish. Let a queued follow-up B start. Stop B and retry the unchanged A draft. The store creates a new ID at line 270, so the lookup at bot-conversation.service.ts:212–236 misses A. The Stop result proves only B’s disposition. Keep the key until a matching disposition is known. If needed, return the affected client IDs from Stop. Test that A still has one row and one host delivery. bot-conversation.store.spec.ts:1987–2133 mocks all message results.

## Minor

1. **Ordinary Claude starts and resumes perform an extra token lookup.** sdk-agent-adapter.ts:1762,2452 tags every new stream. chat-session.service.ts:3354–3363,5917–5922 reads the token even for non-bots. chat-stream-broadcaster.service.ts:341–346 still reads it once and now skips mismatches for those streams too. The normal attachment path therefore reads twice instead of once. Emit ownership metadata only for explicit bot calls and guard the service reads. Assert one lookup and unchanged attachment for ordinary chat.

2. **The resume hook test can pass with the hook removed.** chat-session.bot.spec.ts:1141–1161 invokes an optional callback and returns an empty stream. Without the callback, the later cancellation check at chat-session.service.ts:5915 still produces the expected failure and no send. Assert the callback throws before a query launch spy runs. session-query-executor.bot.spec.ts:242–296 supplies its own hook directly. It verifies the existing executor guard independently of the new wiring.

## Checks

Reviewed the working diff against HEAD `1a3fb99c41`. The executor and stream pump have no production diff. Their existing guards run at session-query-executor.service.ts:1727–1748 and session-stream-pump.service.ts:668–731. I found no additional bot query leak, double teardown, stuck starting run or unsafe timestamp clear in the reviewed paths.

Focused Jest passed 234 tests in 11 suites. These covered the SDK, bot chat, parent recovery, broadcaster, host adapter, pump, conversation service, SQLite, store and panel. The new race findings come from tracing the code.

VERDICT: CHANGES-REQUIRED
