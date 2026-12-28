| Item | Severity | File:line | Scenario |
|---|---|---|---|
| (a) Attach starting work | — | — | no defect found |
| (b) Superseded attach | MAJOR | bot-conversation.store.ts:188–196 | Select disabled A, switch to B while A’s status is pending, then reselect A. The first A request returns false on its stale open token. Its outer attach checks only bot and root, so it clears the newer A attachment, losing Talk, Stop and polling even if the second status already found active work. |
| (b) Stop during attach | MAJOR | bot-conversation.store.ts:193–196, 249–250 | Status publishes active work before runs or transcript finish. Open Talk and click Stop during that wait. Stop increments mutationSequence, so the older sync returns false and attach clears the store. If Stop fails, its result is discarded and the still-running bot loses Stop and polling. |
| (b) Re-enable during attach | MAJOR | bots-page.component.ts:577–584, 606 and bot-conversation.store.ts:192–196 | Select a disabled idle bot with slow history, enable it and open Talk before attach finishes. Talk treats the loading attachment as already open. Attach then clears the idle conversation. The panel reads the store untracked, so it never retries open and Send remains disabled for the enabled bot. |
| (c) Cleanup during Send | MAJOR | bots-page.component.ts:418–427 | Queue a follow-up during a run and click Edit. If the run ends and a poll returns idle while the message is still awaiting submission checks before enqueue, the effect clears the store despite sending being true. The follow-up can then start, but its reply is ignored and polling has stopped. Disabling the bot in the editor now leaves no Talk or Stop for that run. |
| (d) Same-bot Back | MAJOR | bots-page.component.ts:628–630, 641, 685–687 | Select a disabled bot with active work and press Back before status returns. Back clears the pending attach because no conversation is populated yet. Reselecting the same row returns before attachActiveWork, so Talk and Stop remain unavailable even after the original status resolves. |
| (e) canStop target check | — | — | no defect found |
| (f) Disabled Send, Steer and Rollover | — | — | no defect found |

VERDICT: DEFECTS FOUND
