| Part | Finding | File and line | Scenario |
|---|---|---|---|
| A1 | no defect found | | |
| A2 | MAJOR | bots-page.component.ts:672–674, bot-conversation.store.ts:299–301 | Send from idle, then press Back after the server enqueues the run but before the reply. Back sees the old idle snapshot and clears the store, invalidating the reply. Let the run start, reselect the same row and disable the bot. The editor loses Talk and Stop while the run continues. |
| A3 | MINOR | bots-page.component.ts:418–427, bot-conversation.store.ts:643–646 | After Back, reselect the running bot and open Delete. Confirm just after the run ends but before the next poll. Deletion succeeds. Status now returns BOT_NOT_FOUND, so the store retains the working snapshot and polls every two seconds until navigation or page destruction. |
| A4 | no defect found | | |
| B | no defect found | | |

B merged cleanly with disjoint paths and identical stats and blob changes to main across all 14 files. No manual resolution or shared API overlap. One migration numbered 0105 plus its spec.

VERDICT: DEFECTS FOUND
