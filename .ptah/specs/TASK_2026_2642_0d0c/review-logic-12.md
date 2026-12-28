| Question at cefaa26a23 | Answer | Evidence |
|---|---|---|
| 1. Can a steer be lost or overtaken? | The original insert gap is closed. SQLite deduplicates and stores the prompt and target before interrupt. Either acknowledgement path can settle the target as `steered`. That same commit gives the reservation priority. A misclassified tool abort still lets ordinary work win. | bot-run-pump.ts:219–225,290–319,368–377 · sqlite-bot-run-repository.ts:170–181,209–237,1020–1029 · bot-conversation.service.ts:564–593 · bot-run-queries.ts:42–46 |
| 2. What does recovery resolve? | A failed interrupt with the target still active fails the reservation. A dead owner leaves the target `interrupted`. The queued steer wins on next start, message or retry. Reconcile alone sends nothing. A crash after claim but before send leaves a visible interrupted run without replay, as designed. | bot-run-pump.ts:241–256,325–365,678–709,747–755 · bot-reconcile.ts:67–86 · bot-conversation.service.ts:158–164,224–232,289–295 · implementation-plan.md:232–234 |
| 3. Double dispatch or claim while active? | No for the same reservation. An immediate transaction checks active work and changes only a queued row to starting. A second settlement cannot overwrite a terminal state. Stop aborts preparation separately. Only a stopped transition from starting can clear the timestamp. | sqlite-bot-run-repository.ts:284–296,326–340,432–449,1025–1029 · bot-run-queries.ts:64–72 · bot-run-pump.ts:396–405,531–539,1026–1042,1054–1065 |
| 4. Restart only? | No. An uncertain result after restart is acceptable. The caller gets `PERSISTENCE_UNAVAILABLE` and disk cannot distinguish an abandoned reservation. A different live pump can send it even before restart. That is a Major. | context.md:122–124 · bot-run-pump.ts:67–77,345–352,960–996 |
| 5. Would tests catch a regression? | Yes for the original gap and individual guards. Neither live-host case below is covered. All 62 tests in the three requested suites passed. Regression sensitivity is inferred from assertions. No source was changed. | bot-run-pump.spec.ts:922–951,1029–1063,1266–1299 · bot-conversation.service.spec.ts:1822–1840,2204–2222 · sqlite-bot-run-repository.spec.ts:1981–2022 |

## Findings

### Blocker

None.

### Major 1 — A tool abort can give the older follow-up priority

Queue an ordinary follow-up. Steer while a tool runs. Let the SDK return `aborted_tools` while the interrupt is pending. This result and timing are supported (sdk-message-transformer.spec.ts:56–62, session-control.service.spec.ts:682–702).

The registry publishes the terminal state synchronously before the transformer adds the stop cause (result-message.transformer.ts:56–63, session-turn-state.registry.ts:494–510,757–761, sdk-message-transformer.ts:483–488). The host consumes that revision once (bot-session-host.adapter.ts:617–638,685–698). Without a cause, `aborted_tools` falls through to `completed`. With the adapter's `user-stop` cause it becomes `stopped` (bot-session-host.adapter.ts:364–369, bot-session-host-helpers.ts:179–192).

Only `interrupted` becomes `steered` during steering (bot-conversation.service.ts:564–592). The later successful interrupt cannot replace that terminal row (bot-run-pump.ts:368–377, sqlite-bot-run-repository.ts:433–436). Either host now claims the older row first (bot-run-queries.ts:42–46). This needs no crash.

Classify `aborted_tools` like `aborted_streaming`. Distinguish a steering acknowledgement from explicit Stop when the adapter reports `stopped`. Test both event sources before the interrupt resolves. Preserve FIFO for genuine completion and failure.

### Major 2 — A live peer can send a locally rejected steer

Host A gets an unconfirmed interrupt. SQLite contention exhausts all three rejection attempts. Only A remembers the rejection (bot-run-pump.ts:41,345–352,960–996). Storage recovers. The original turn fails. A settles it but only pumps automatically on completion (bot-conversation.service.ts:588–605). A stays alive.

Open the conversation on host B. Its pending set is empty. With no other work it claims and sends the still-queued prompt (bot-conversation.service.ts:158–164, bot-run-pump.ts:531–547,809–826,747–755). A later rejection sees a conflict and drops the ID (sqlite-bot-run-repository.ts:463–466, bot-run-pump.ts:975–982). This exceeds the restart exception. No crash or tight race is needed.

Persist a pending flag and owner with the initial reservation. Exclude pending rows from both claim paths, including explicit IDs (sqlite-bot-run-repository.ts:934–946). Release on confirmed settlement or natural finish, fail on refusal, and recover unresolved rows after owner death. Test two pumps sharing SQLite with A alive.

### Minor

None.

## Regression tests

Names below identify the assertions that would fail if each guard were removed. The crash tests seed the reservation themselves. Only the first test directly checks insertion timing.

| Test | What it catches |
|---|---|
| bot-run-pump.spec.ts:884 — M3: reserves steering run durably before interrupt and fails reservation on interrupt failure without leaving an orphan queued row | Late insert or orphan after refusal. |
| :954 — M3: recovers reserved steer after crash before interrupt via reconcile, dispatches once ahead of ordinary follow-ups, and deduplicates retry | Lost priority, repeated send or interrupt. |
| :1066 — M3: dispatches reserved steer as an ordinary follow-up when target run ended completed | Wrong priority after natural completion. |
| :1131 — Major 1: retries one-shot failQueuedRun failure immediately and commits steer rejection | Missing immediate retry. |
| :1206 — Major 1: keeps steer reservation ineligible when immediate failQueuedRun retries fail, commits on dispatchNext, and blocks duplicate retry | Lost local rejection or failed retry. |
| :1306 — Major 1: skips pending-rejection steer and dispatches later eligible work even if failQueuedRun keeps failing | Local dispatch of rejected work or stalled queue. |
| :1386 — CR-5076076221: rejects steer reservation when post-interrupt read throws | Read error leaves a queued steer. |
| bot-conversation.service.spec.ts:1759 — M3: crash after steering reservation recovers on duplicate clientMessageId retry via service.message without double-enqueue or double-interrupt | Retry returns a stranded row or repeats work. |
| :1947 — Major 1: service.message does not dispatch a failed steer after failQueuedRun write failure, commits rejection on completion, and handles duplicate retry | Completion bypasses rejection in the same pump. |
| :2103 — Major 2: preserves natural failed outcome during deferred interrupt and runs older follow-up first, while recording steered when interrupted arrives | Wrong settlement for synthetic `interrupted`. Lines 2204–2211 bypass the real classifier. |
| sqlite-bot-run-repository.spec.ts:298 — claimNext performs CAS, refuses double-claim or active run, and prioritizes steering runs | Duplicate claim or lost priority after steering. |
| :1934 — orders reserved steering run ahead of earlier ordinary follow-ups before settle and after interrupted/steered, and as FIFO when target ended normally | Active claim, lost recovery priority or wrong FIFO. |

VERDICT: M3 OPEN
