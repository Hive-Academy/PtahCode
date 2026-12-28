| ID | File:line at 1a3fb99c41 | Status | Severity | Reason |
|---|---|---|---|---|
| CR-5076076205 | bot-conversation.service.ts:402–447 | ALREADY-FIXED | major | Explicit reconcile bypasses the throttle. The shared promise clears on completion, so later calls can probe owners again. |
| CR-5076076213 | bot-rollover.ts:417–444,1102–1120 | CONFIRMED | major | A failed completion write leaves the kickoff active while promotion retires the old link. |
| CR-5076076221 | bot-run-pump.ts:266–291,398–405 | CONFIRMED | major | A failed read after an unconfirmed interrupt skips rejection and leaves an apparently refused message eligible to run. |
| CR-5076076230 | bot-run-pump.ts:152–154,324–351,552–608 | CONFIRMED | major | Stop waits behind host preparation. The host can still launch work after Stop was requested. |
| CR-5076076240 | bot-run-queries.ts:42–46 | DISPUTED | minor | Natural completion deliberately restores FIFO. bot-conversation.service.spec.ts:2074–2097 and sqlite-bot-run-repository.spec.ts:1936–1993 require the older follow-up first. |
| CR-5076076251 | chat-session.service.ts:2660–2705,2738–2763 | CONFIRMED | major | Cancellation after resume skips delivery but leaves the newly registered query live. |
| CR-5076076264 | bot-conversation-panel.component.ts:101,257–280,329–334 | CONFIRMED | major | The reused composer keeps the previous bot’s text. A late Stop can also restore it into another conversation. |
| CR-5076076269 | bot-conversation-panel.component.ts:296–310 | CONFIRMED | minor | Enter during IME composition can submit unfinished text or steer the active turn. |
| CR-5076076277 | bot-conversation-panel.component.ts:156–169,313–326 | CONFIRMED | major | Both success callbacks erase edits made while the request was pending. |
| CR-5076076285 | bot-conversation.store.ts:133,704–735,748–789 | CONFIRMED | major | Destruction clears only the timer. An outstanding poll can restart polling indefinitely, even on idle. |
| CR-5076076295 | bot-conversation.store.ts:246–272,288–300 | CONFIRMED | major | A retry after a lost acknowledgement gets a fresh ID and can execute the same request twice. |
| CR-5076076308 | bot-conversation.store.ts:274–277,303–326 | CONFIRMED | major | Send and Steer become available with the old draft still visible during three awaited refreshes. |
| CR-5076076318 | bot-conversation.store.ts:659–668 | CONFIRMED | minor | A disjoint refresh keeps the old cursor and can leave a permanent hole in history. |
| CR-5076076331 | bot-conversation-store.helpers.ts:13–15,72–88 and bot-conversation.store.ts:704–735 | ALREADY-FIXED | minor | An open idle conversation polls every five seconds, including while work is queued. |
| CR-5076076344 | bots-client.ts:24,126–131 | ALREADY-FIXED | minor | Rollover gets 210 seconds. The host limit is 180 seconds in bot-rollover-helpers.ts:24–25. |
| CR-5076076353 | bots-page.component.ts:549–563 and bots.store.ts:223–237 | CONFIRMED | major | A failed lookup retains the prior selection, which Talk then opens under the wrong bot ID. |
| CR-5076482397 | bot-transcript-reader.ts:178–204,236–238,335–341 | CONFIRMED | major | Matching in enqueue order can omit replies or attach them to the wrong run after steering. |
| CR-5076482417 | bot-transcript-reader.ts:295–312,425–439,451–479 | CONFIRMED | minor | The scan starts at the newest run and stops before older cursors or filters can take effect. |
| CR-5076482428 | bot-conversation.store.ts:197–204,682–701 | CONFIRMED | minor | A new run can shift the transcript page after history loads and strand the oldest visible reply. |
| CR-5076482444 | bot-conversation.store.ts:696–701,766–780 | CONFIRMED | minor | A failed transcript RPC leaves no retry state. Unchanged idle polls skip it. |
| CR-5076482454 | bot-conversation.store.ts:521–548,630–649,766–767 | CONFIRMED | minor | Idle refresh increments the same counter as Load more and discards its pending response. |

### CR-5076076213

In bot-rollover-helpers.ts:335–341, completion only sets a flight flag. sqlite-bot-run-repository.ts:616–647 checks the token and links but never checks the run. An active kickoff blocks dispatch at bot-run-pump.ts:400–402. Status can later mark a running kickoff interrupted, and skips starting runs entirely (bot-conversation.service.ts:607–641).

In bot-rollover.ts, have `rollover` call `settleRun` directly before promotion. Require the returned run to be completed, including on an idempotent result (sqlite-bot-run-repository.ts:432–446). Let errors or a conflicting state reach the existing `failFlight` path.

### CR-5076076221

In bot-run-pump.ts, catch the post-interrupt read failure in `steer`. Call `rejectFailedSteerReservation` before propagating the error. That helper records the pending rejection before attempting persistence (786–814). Keep dispatch for a verified concurrent settlement.

### CR-5076076230

The pre-claim checks at bot-run-pump.ts:436–501 cannot cover later awaits in chat-session.service.ts:2516–2532. In bot-run-pump.ts, let `stop` signal a local preparation started by `dispatchLocked` before waiting for the lock. Pass cancellation through bot-ports.ts and bot-session-host.adapter.ts `start` and `send`. In chat-session.service.ts, check it before SDK launch in `startChecked` and before delivery in `continueBotSession`. Settle cancelled preparation as stopped. Keep interruption for a launch that already won the race.

### CR-5076076251

The last cancellation check before resume is at chat-session.service.ts:5607–5620. The stream attaches at 5672–5682. Earlier teardown can return already ended when no record exists (session-control.service.ts:352–362). Rollover accepts that retirement (bot-rollover.ts:774–775). The failed send path only clears summary bookkeeping (bot-session-host-summary.ts:267–281).

In chat-session.service.ts, retain `justResumed` in `continueBotSession`. On cancellation await teardown of that newly resumed query before returning. Guard against ending a replacement query and clear its summary-only marker. Leave a pre-existing live stream alone.

### CR-5076076264

bots-page.component.ts:286–292 keeps the panel mounted across Talk selections. In bot-conversation-panel.component.ts, track the bot ID and trimmed root independently of the store in the constructor effect. Reset the draft on change, even when the store already opened the new bot. Check the same conversation generation in `onStop` before restoring cancelled prompts. The store can return old Stop data during refresh (bot-conversation.store.ts:389–409).

### CR-5076076269

In bot-conversation-panel.component.ts, return from `onComposerKeydown` when `event.isComposing` is true, before preventing default or handling modifiers.

### CR-5076076277

The textarea stays editable during Send (bot-conversation-panel.component.html:231–240). In bot-conversation-panel.component.ts, increment a draft revision on every edit or replacement. In `onSend` and `onSteer`, clear only if the captured revision and conversation generation still match.

### CR-5076076285

The page provides its own store (bots-page.component.ts:61–64). In the bot-conversation.store.ts constructor, register `clear` on destruction. It invalidates every outstanding token before stopping the timer (574–599).

### CR-5076076295

bot-conversation.service.ts:195–219 deduplicates by conversation and client message ID. In bot-conversation.store.ts `send`, retain the ID after uncertain transport failures. Key it by conversation, mode and draft revision from bot-conversation-panel.component.ts `onSend` and `onSteer`. Retire it on acknowledgement, definitive refusal, edit or identity change.

### CR-5076076308

In bot-conversation.store.ts `send`, move the token-guarded sending reset into a finally covering the whole method, including refreshes. Both panel actions use that flag (bot-conversation-panel.component.ts:164–176).

### CR-5076076318

With 11–1 cached, a refresh returning 40–16 leaves 15–12 missing. In bot-conversation.store.ts `refreshTopRunsInternal`, detect a gap before merging. Keep the new page’s cursor for `loadMoreHistory` until pages reconnect. Preserve the deeper cursor on overlapping refreshes.

### CR-5076076353

In bots-page.component.ts `talkToBot`, require `store.selected()?.id === id` after selection and the workspace check. Remove the summary fallback. On failure preserve the current view and show the selection error there. The panel itself uses only the selected record (333–334).

### CR-5076482397

Claude history starts omit the correlation ID (history-event-factory.ts:66–85). For turns 1, 3, 2 the forward search can consume 2 and then miss 3. In bot-transcript-reader.ts `readTranscript`, sort each session’s started runs by `startedAt` with sequence as a tie-breaker before `alignSessionRunsToTurns`. Keep exact ID matches first and retain sequence order for paging.

### CR-5076482417

Twenty pages of 100 exclude sequence 1 at 2,001 runs (bot-transcript-reader.ts:51 and rpc-bots-conversation.schemas.ts:10). In bot-transcript-reader.ts `loadConversationRunsAndLinks`, start from the requested cursor and preserve continuation at the scan limit. For run and link filters, add conversation-scoped lookups in bot-run-repository.ts and sqlite-bot-run-repository.ts before limiting. Keep session alignment context separate from target selection.

### CR-5076482428

bot-transcript-reader.ts:463–479 selects a fresh page. If 26 arrives after loading 25–1, the transcript covers 26–2. In bot-conversation.store.ts, pass the successful page from `refreshTopRunsInternal` or `loadMoreHistory` to `refreshTranscriptInternal`. Use its highest sequence plus one as the exclusive cursor and its actual length as the limit. Skip empty pages and retain stale-response checks for top requests.

### CR-5076482444

In bot-conversation.store.ts `refreshTranscriptInternal`, remember failed page bounds. Have `pollTick` retry those pages with bounded backoff even when the run signature is unchanged. Clear retries on success, reopen or disposal. For failures swallowed by `readTurnsBySession` in bot-transcript-reader.ts:493–509, surface a read failure so the store can retry.

### CR-5076482454

In bot-conversation.store.ts `pollTick`, defer `refreshTopRunsInternal` while `loadMoreHistory` owns the history request. Replay a deferred status change after loading completes so the associated transcript refresh still runs.

FIX-NEEDED: CR-5076076213, CR-5076076221, CR-5076076230, CR-5076076251, CR-5076076264, CR-5076076269, CR-5076076277, CR-5076076285, CR-5076076295, CR-5076076308, CR-5076076318, CR-5076076353, CR-5076482397, CR-5076482417, CR-5076482428, CR-5076482444, CR-5076482454
