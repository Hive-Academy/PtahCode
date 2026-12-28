| Finding ID | Verdict | Note |
|---|---|---|
| CR-5076076213 | FIXED | bot-rollover.ts:437–452 requires completed before promotion. Failed cleanup retains ownership for retry at 819–849 and 1047–1067. |
| CR-5076076221 | FIXED | bot-run-pump.ts:286–318 rejects on read failure and still dispatches after verified concurrent settlement. |
| CR-5076076230 | PARTIAL | Stop signals preparation outside the lock. A failed cancellation write can strand the run at bot-run-pump.ts:711–715,943–951. |
| CR-5076076251 | PARTIAL | Teardown is awaited. chat-session.service.ts:5700–5708 can capture a replacement token. |
| CR-5076076264 | FIXED | The panel tracks bot and trimmed root independently. Late Stop checks generation and identity. |
| CR-5076076269 | FIXED | Composing Enter returns before any modifier handling. |
| CR-5076076277 | FIXED | Both actions verify draft revision and conversation generation before clearing. |
| CR-5076076285 | FIXED | Destruction invalidates requests and blocks timer recreation. Idle polling while open is intentional. |
| CR-5076076295 | PARTIAL | Timeout retries reuse the ID. bot-conversation.store.ts:58–59,172–181,287–289 can still rotate it for an accepted submission. |
| CR-5076076308 | FIXED | The guarded finally covers status, history and transcript awaits. |
| CR-5076076318 | PARTIAL | Sequential gap recovery works. A concurrent older page can erase the gap cursor at bot-conversation.store.ts:504–513. |
| CR-5076076353 | FIXED | Talk checks the selected ID and workspace generation. Failed selection leaves the current view in place. |
| CR-5076482397 | FIXED | Started runs sort by execution time. Exact IDs retain priority. Sequence still controls paging. See the separate cancellation regression below. |
| CR-5076482417 | PARTIAL | Target lookup reaches sequence 1 with 2,001 runs. bot-transcript-reader.ts:354–364,495–517 still drops targets beyond the per-link cap. |
| CR-5076482428 | PARTIAL | Bounds are correct for each loaded page. bot-conversation.store.ts:682–696 can discard the only response covering its oldest run. |
| CR-5076482444 | PARTIAL | RPC failures back off. bot-transcript-reader.ts:529–548 still reports failed history reads as successful pages. |
| CR-5076482454 | FIXED | Separate request counters protect Load more. A deferred status change triggers a fresh top read. |

## Blocker

None found.

## Major

1. **Stop can leave a permanent starting run.** bot-run-pump.ts:656–663,711–715,943–951. Abort the first start before SDK launch. Let the first stopped write throw. Dispatch drops the preparation. Stop sees an active row and tries to retire an unbound tab at 387–403 and 815–817. bot-session-host.adapter.ts:325–334 returns false because no record exists. Later Stop calls repeat this. Status only repairs running rows at bot-conversation.service.ts:612–619. Keep a confirmed pre-launch cancellation pending by run ID until settlement succeeds. Retry that write under the lock before attempting interruption. Test one failed write, a successful retry and subsequent dispatch.

2. **A cancelled resume can end a newer query.** chat-session.service.ts:5685–5708,5765–5769,2815–2832. The lookup reads the current registry token after resume returns. sdk-agent-adapter.ts:2287–2318 already has the original token and awaits billing metadata before returning. Stop can retire that record and release rollover ownership during the await. A new resume can then register under the same ID. The old call captures the new token and its conditional teardown succeeds against the new query. The SDK also returns existing streams at sdk-agent-adapter.ts:2073–2099. Return the created record token with the resume result. Distinguish reuse from creation. Only clear the matching summary marker and end the owned record. Test a swap before resume resolves. chat-session.bot.spec.ts:812–857 swaps after capture. The immediate teardown mock at 770–772 also passes if the await is removed. Hold teardown pending and assert continuation stays pending.

3. **A retry can execute twice after a revision conflict.** bot-conversation.store.ts:58–59,286–289. bot-conversation.service.ts:258–278 enqueues before dispatch. Two stale claims throw BOT_REVISION_CONFLICT at bot-run-pump.ts:581–588. sqlite-bot-run-repository.ts:314–315 leaves the original queued. The store allocates a fresh ID on retry. Both rows can now execute. Retain the ID for outcomes that can leave an accepted row, including this conflict. Test two rejected claims followed by a retry and assert one row and one host delivery.

4. **Reopening the same Talk view loses deduplication.** bots-page.component.ts:549–560 calls open even for the current bot. bot-conversation.store.ts:172–181,254–261 clears the ID and changes its key. The panel keeps the same draft at bot-conversation-panel.component.ts:266–272. After a lost acknowledgement, clicking Talk again and resending creates a second run. Skip redundant opens or preserve the pending ID for the same identity, mode and unchanged draft. Test this through the row action.

5. **A stopped preparation can take a later run’s reply.** bot-run-queries.ts:65 records started_at at claim. bot-run-pump.ts:943–951 marks a cancelled send stopped even when no prompt reached the existing session. bot-transcript-reader.ts:398–403 includes that row. The fallback at 193–236 reserves scarce matching turns only for failed rows. Retry the same text on that link with no replay IDs. The stopped row consumes the sole answer. Persist a distinction for confirmed non-delivery and exclude those rows from fallback matching. Test both an undelivered stop and an interrupted turn that did reach history.

## Minor

1. **A late Load more can hide a gap.** bot-conversation.store.ts:462–490,504–513,650–660 and bot-conversation-store.helpers.ts:106–120. Cache 30–6. Start an idle top read, then Load more at 6. The top response installs 60–36 and cursor 36. The older response returns 5–1 and null. Its minimum passes the tail check and clears the cursor while 35–31 remain missing. Defer applying the top response or merge the older response into its original tail. Test both response orders. The test at bot-conversation.store.spec.ts:1400 starts the poll second.

2. **Transcript responses can lose or overwrite replies.** bot-conversation.store.ts:682–696,717–728 and bot-conversation-store.helpers.ts:166–169. Delay the transcript for 25–1. Refresh 26–2 first. The global top counter discards run 1 with the older page. Conversely a pending retry bypasses that guard and can overwrite a newer complete reply with partial text. Track freshness per run across top, more and retry. Merge untouched rows and reject stale updates for overlapping rows. Test reversed responses for both cases.

3. **History read failure bypasses retry.** bot-transcript-reader.ts:529–548 logs a failed session and returns partial data. bot-conversation.store.ts:699–725 treats this as success and clears retry state. Unchanged idle polls then skip the reply. Signal incomplete reads and retry the affected bounds while preserving other sessions. bot-transcript-reader.spec.ts:533–536,605–615 expects partial success. Add a transient read failure followed by recovery through the store.

4. **The link scan still excludes old targets.** bot-transcript-reader.ts:344–364,398–408,495–517. With 100,001 started runs on one link, the 1,000 pages of 100 omit sequence 1 from alignment even when findRun selected it. The result is empty. Repeated prompts can also shift against the truncated context. Anchor bounded alignment at the target and preserve enough earlier context to disambiguate repeated prompts. Test a target past the cap with a paged fake. bot-transcript-reader.spec.ts:829–848 puts only three runs on the old link.

5. **The sending test does not prove all refresh stages are covered.** bot-conversation.store.spec.ts:1210–1239 uses two microtask waits per stage without checking which RPC started. A reset before transcript can pass if that request has yet to start. Wait for each mock to signal entry, then assert sending before resolving it.

## Review checks

Static review of the uncommitted diff against 1a3fb99c41. No Jest runs. Port searches covered cli-engine, platform-cli, ptah-electron and spec fakes. The signal fields are optional. SQLite implements findRun and the transcript fake supplies it. No missing required member found. The new catch at bot-run-pump.ts:288 has the required audit comment on the next line. The changed cleanup catch at bot-rollover.ts:1124 also has it. The two documented steering limits are unchanged.

VERDICT: CHANGES-REQUIRED
