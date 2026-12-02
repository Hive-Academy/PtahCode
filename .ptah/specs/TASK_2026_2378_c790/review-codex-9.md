Verdict: approved

Reviewed round 2 (`21925a9652..7714000248`) and the production changes in `origin/main...7714000248`, with the changed regression coverage, D17 and D18, and the earlier reviews. No Blocking or Serious finding remains.

## Earlier findings

- **Review 7, finding 1 — closed.** First starts and successors pass the live parent routing ID and branch-qualified child label to the permission policy again. The first-start regression checks both fields.
- **Review 7, finding 2 — closed.** The spawner tracks pending delivery by promise identity. Replacing a settled entry during cause refinement keeps the same tracked promise. Both promise outcomes remove its pending mark. The regression releases the gates and then settles additional turns to check reclamation.
- **Review 7, finding 3 — closed for max-turns, API-error ordering accepted as follow-up.** I independently inspected the installed Windows CLI binary and package metadata for v0.3.329. Both `reason:"max_turns"` returns emit the cap attachment and yield through the async Stop reaction pass. That pass iterates the Stop dispatcher with `for await`. The output loop records the attachment before constructing `error_max_turns`, and neither cap exit dispatches StopFailure. The result-first spawner test establishes handling of pre-correlated input. On API-error exits, the StopFailure dispatcher can suspend during hook resolution and the query does not await it. If its request reaches stdout after the result, the result transformer closes the turn, the hook allocates a fresh ID, and the spawner can settle twice. The stdout ordering on that path remains undetermined. Capture it and, if result-first is possible, correlate at the query/turn boundary and test through both SDK emitters. The confirmed cap path does not depend on that ordering.
- **Review 7, finding 4 — closed.** The notifier passes `admitText()` as the initial content and the same closure as the resolver. This refreshes the envelope at the send call after lineage lookup and again at admission.
- **Review 8, additional Moderate finding — closed.** The SDK adapter and lifecycle manager forward the resolver. At `session-stream-pump.service.ts:556`, it runs after asynchronous message construction and the require-idle recheck. There is no await before the push at line 595. `withText` preserves SDK message metadata and attachments. Both the held-peer and follow-up snapshots copy the admitted text. The pump regression gates real message preparation and checks the queue and held-peer copy. The notifier regression checks that the envelope follows the admitted text using a test double for the adapter.
- **Review 4, finding 1 — closed.** Age pruning at `session-spawner.service.ts:2793` preserves a pending delivery or correction. Settled promises can be reclaimed on a subsequent prune.
- **Review 4, finding 2 — closed.** `recordDelivery` calls `correctEnvelopeCause` at `session-spawner.service.ts:2992` for an in-flight same-status refinement. The held envelope test checks the structured cause, rendered text, and nested parent signal.

The shared end-cause union and SDK schema both include `max-turns` and have matching members. Keeping the fingerprint keyed on the original input is safe for this caller. Child settlement uses its own turn and correction keys and supplies neither `clientMessageId` nor `queueIntent`. Existing receipt and lane-delivery callers omit the resolver and keep their current fingerprint and message behavior.

## Non-blocking follow-ups

- **Minor — resolver exceptions can strand a future follow-up receipt.** `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:509` and `:556`. (1) A caller combines a queued follow-up ID and a resolver. (2) The pump records a queued receipt, then the resolver throws outside the preparation error handler. (3) No message is pushed, but an identical retry sees the queued receipt and returns. Mark the receipt failed on resolver failure, or constrain the resolver to non-receipted sends. The current notifier has no receipt, so this does not block.
- **Pending delivery lifetime — accepted as follow-up.** A promise that never finishes keeps its map entry for the runtime's lifetime. Age pruning skips it regardless of age. Repeated stalled deliveries can grow the map and delay corrections chained behind them. A timeout or cancellation needs to account for late enqueue and chained corrections.
- **Live Electron verification — accepted as follow-up.** A capped child turn with a real parent tab would verify the end-to-end correction and its ordering in the transcript.

## What I did not check

I ran no Jest, typecheck, or live CLI or Electron checks. I did not trace the API-error dispatcher through its stdout write, inspect other CLI platform binaries or versions, or measure stalled-delivery retention under load.
