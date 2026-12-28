| ID | Verdict | Note |
|---|---|---|
| CR-5076076213 | FIXED | bot-rollover.ts:437–452 checks completion before promotion. Cleanup retains ownership on settlement failure at 819–849 and 1047–1067. |
| CR-5076076221 | FIXED | bot-run-pump.ts:325–365 rejects the reservation on read failure. A verified concurrent settlement still permits dispatch. |
| CR-5076076230 | PARTIAL | R8 Major 1 is fixed. Stop and status retry failed writes. SDK preparation can still outlast the last cancellation check. |
| CR-5076076251 | PARTIAL | R8 Major 2 still occurs through the stream broadcaster. Direct teardown uses the right token and awaits it. |
| CR-5076076264 | FIXED | bot-conversation-panel.component.ts:263–289,353–367 resets by identity and guards late Stop restoration. |
| CR-5076076269 | FIXED | bot-conversation-panel.component.ts:312 ignores composing Enter before modifiers. |
| CR-5076076277 | FIXED | bot-conversation-panel.component.ts:337–350 checks revision and generation for both actions. |
| CR-5076076285 | FIXED | bot-conversation.store.ts:152–156,528–544,777–816 invalidates requests and prevents timer restart. Idle polling while open is intentional. |
| CR-5076076295 | PARTIAL | R8 Major 3 now retains IDs across revision and storage errors. Other paths still lose uncertain IDs. R8 Major 4 is fixed at bots-page.component.ts:559–566 and bot-conversation.store.ts:164–177. |
| CR-5076076308 | FIXED | bot-conversation.store.ts:301–308 awaits refresh inside finally protection. R8 Minor 5 is fixed. The spec at bot-conversation.store.spec.ts:1186 waits for each RPC to start. |
| CR-5076076318 | FIXED | R8 Minor 1 is fixed. bot-conversation-store.helpers.ts:148–192 applies late pages to the requested tail. Both response orders have tests. |
| CR-5076076353 | FIXED | bots-page.component.ts:549–555 verifies selection and workspace generation. |
| CR-5076482397 | FIXED | bot-transcript-reader.ts:180–196,399–415 matches exact IDs first and sorts by start time. R8 Major 5 is fixed for confirmed cancellation. Null starts are excluded. |
| CR-5076482417 | FIXED | Scoped lookup and paging precede alignment. R8 Minor 4 is documented at bot-transcript-reader.ts:51–52,500–502. The accepted cap is 100,000 runs per link. |
| CR-5076482428 | FIXED | R8 Minor 2 is fixed. bot-conversation-store.helpers.ts:195–211,224–250 binds pages and compares freshness per returned run across all request types. |
| CR-5076482444 | FIXED | R8 Minor 3 is fixed. bot-transcript-reader.ts:543–557 marks partial reads. rpc-bots-conversation.schemas.ts:188–196 carries the flag. bot-conversation.store.ts:701–722 merges successes and retries incomplete pages. |
| CR-5076482454 | FIXED | bot-conversation.store.ts:744–775,846–855 defers top reads during Load more and replays status changes. |

## Blocker

None found.

## Major

1. **A cancelled resume can still end the replacement query.** chat-session.service.ts:5752–5759,5806–5821 attaches the old stream before checking cancellation at 2816. Let rollover Stop retire record A during the billing await at sdk-agent-adapter.ts:2331. Resume B under the same ID before A returns. chat-stream-broadcaster.service.ts:333–346 now registers A's loop and reads B's token. When A's aborted stream exits, lines 756–762 end B with its own token. The separate teardown at chat-session.service.ts:2864–2875 correctly targets A but cannot prevent this. Check cancellation and ownership before attaching a bot stream. Skip stale attachment and conditionally retire only A. Test the swap with a real broadcaster and let A's loop finish. chat-session.bot.spec.ts:216,843–895 mocks away this teardown.

2. **An unchanged retry can still execute twice.** bot-conversation.store.ts:277–285,316 discards the ID on a competing mutation or as soon as Stop starts. Let the backend accept a message and lose its acknowledgement. Status shows working, so Stop is enabled at bot-conversation-panel.component.ts:183–195. Let Stop fail before interruption. The draft survives. Retrying it now creates a second row while the first can still finish. A later refusal can also erase an earlier uncertain ID. bot-conversation.service.ts:186–215 checks enabled state before looking up the ID. Disable the bot after the accepted turn completes, retry from the still-open panel, then re-enable it. bot-conversation.store.spec.ts:1140–1165 explicitly expects a fresh ID after timeout then BOT_DISABLED. That refusal proves nothing about the first submission. Preserve uncertain IDs through failed Stop, superseded responses and refusals that precede lookup. Retire on confirmed disposition or a changed draft, mode or identity. Test both sequences against one stored row and one host delivery. The test at bot-conversation.store.spec.ts:1514 only mocks RPC results.

3. **Stop can still lose to a query that has yet to launch.** chat-session.service.ts:3142–3153,3205–3226 checks cancellation at adapter entry. The bot cancellation callback never reaches the final dispatch hook. sdk-agent-adapter.ts:1639–1641 enters session-query-executor.service.ts, which awaits policy and options at 1961–1981 and 2054 before invoking the query at 2218–2239. Stop during that wait aborts the signal and waits for the lock. The query still launches with the prompt. The same gap exists at chat-session.service.ts:2837–2843 and session-stream-pump.service.ts:644–678 before enqueue. Compose cancellation into the existing checkBeforeDispatch hooks at query invocation and message enqueue. Clean up a newly resumed record if the final check refuses delivery. Test by holding SDK preparation after adapter entry, stopping, then releasing it. chat-session.bot.spec.ts:728–757 stops before adapter entry.

## Minor

1. **The persistence contract allows an unsafe timestamp clear.** bot-run-repository.ts:153–157 accepts clearStartedAt for every terminal state. sqlite-bot-run-repository.ts:432–446 protects terminal rows, but bot-run-queries.ts:71–72 also clears a running row. The only production caller at bot-run-pump.ts:1010–1039 uses an aborted signal plus a negative host result. bot-session-host.adapter.ts:188–200,268–280 also returns that result on exceptions. I found no normal successful delivery that clears its timestamp. Require explicit non-delivery confirmation and restrict clearing to starting → stopped. Test that a marked-running row keeps its timestamp even if the flag is passed.

2. **A retried Stop loses the stopped run ID.** bot-conversation.service.ts:326–349 settles pending cancellation before calling pump.stop. After both initial writes fail, a successful second Stop sees no active run and returns null at bot-run-pump.ts:408–425. bot-run-pump.spec.ts:1670–1672 tests the pump directly and expects the ID. Let pump.stop perform the retry under its lock. Assert the same result through the service.

3. **A late failure can restart retries after success.** bot-conversation.store.ts:692–721 and bot-conversation-store.helpers.ts:253–296 track freshness for entries but forget successful page bounds. Let a newer complete read finish before an older failure for the same bound. The older response recreates the retry or increments a newer failure's count. Keep the latest completed request number per bound and ignore stale failures. Test both orders. Retries remain bounded.

4. **The SDK swap test changes the record too early.** sdk-agent-adapter.bot.spec.ts:499–519 uses readLastSavedCostState. sdk-agent-adapter.ts:1902–1906,2272–2275 calls that hook during stats preparation, before executeQuery at 2309. Move the swap to the billing await at 2331. Assert that the replacement was installed after query creation and before resume returned.

## Review checks

Static review of the 28-file working diff against HEAD 1a3fb99c41. No Jest run. Searches covered cli-engine, platform-cli, ptah-electron and spec fakes. SQLite is the sole BotRunRepository implementation. The transcript fake supplies findRun at bot-transcript-reader.spec.ts:155. Other partial fakes do not implement settlement. No missing required member found. The signal and incomplete fields are optional. The new catches at bot-run-pump.ts:329,1042 and the changed cleanup catch at bot-rollover.ts:1124 have audit comments on the next line. The accepted steering limits and pending UI approval do not affect this verdict.

VERDICT: CHANGES-REQUIRED
