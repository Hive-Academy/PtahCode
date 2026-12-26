# Round 6 · Reply state machine · TASK_2026_2553_03d0

**REVISE · 6/10 · high confidence · 0 blocking, 1 serious, 4 moderate, 1 minor.** Both requested failure orders select the right reply on the first click. The same button can then switch targets. Ordinary terminal cleanup works, but one input bypasses it entirely. Those gaps rule out approval while the working per-attempt accounting keeps this above a rewrite.

L = `command-voice-loop.ts`, Q = `tts-playback-queue.ts`, S = `command-center-voice.service.ts`. Other citations use sibling filenames.

## Findings

1. **Serious — A second click on the same error cancels the right retry and speaks the wrong reply.** Deliver A then B at epoch zero. Fail B then A. Retry selects A, clears the pin and voice error at dispatch, and leaves the error toast intact. Click again before A resolves. The fallback is B. The second `nextGroup('reply:retry')` discards A's retry and submits B. Even after A succeeds, the same button still repeats B. The toast has no timeout for errors and the handler just forwards the click (L:385–392,421–429,533–574,712–714, Q:177–182,231–251, S:524–526, `command-center.store.ts:299–301,402–404`, `command-center-page.component.html:39–47`, `command-center-page.component.ts:699–705`). Consume the matching toast when accepting Retry. Keep plain repeat separate. Assert one dispatch for two clicks on that error.

2. **Moderate — A nonempty reply can yield zero sentences and leak its map entry until exit.** Pass `**[ref]: note**` to an active, unmuted boundary. The leading stars prevent link-definition recognition. Sanitization removes them, returning `[ref]: note` (`spoken-text.ts:35,94–99,223–247,273–280`). L:712–735 saves that text. The chunker's second normalization now recognizes a link definition, drops the whole line and filters the empty chunk (`sentence-chunker.ts:16–26,51–60,63–77`). L:438–447 never calls Q, so no terminal event can delete this ID. Every repetition adds another entry, including a plain retry via L:571–573. Save on first actual submission and handle zero chunks with the spoken fallback. Assert an empty map after the queue drains.

3. **Moderate — Exit retains a replayable reply.** Fail A, accept Retry, then exit before it completes. The error is already null, so restarting through S:445–451 on the same page leaves the Retry toast intact. S:122–127,589–607 reuses the loop. Exit clears the map and pin but leaves `lastReply`, `lastReplyEpoch` and the live epoch unchanged. After reactivation, before another turn, Retry can speak A from the previous session (L:170–178,538–565,686–688,871–880,1543–1583). The exit test only asserts the pin and map (`command-voice-loop.spec.ts:1556–1571`). Clear the repeat text, its epoch and any speech retry action on exit. Exercise restart and click.

4. **Moderate — Prompt failure offers Retry for unrelated reply text.** Let A succeed, then fail synthesis of a pending prompt. The prompt has no reply payload. It still publishes the same Retry action, which selects A, or an older pin if one exists (S:58–62, L:255–274,385–392,450–454,533–543,576–578). Omit the reply action for a prompt failure or bind it to the still-current prompt. Failed and timed-out turn messages already use mapped reply attempts (L:742–769).

5. **Moderate — Confirmed send can start stale playback between invalidations.** Play a retry of A with backend B synthesized and waiting behind it, output unblocked. Confirm a user send. Removing the retry pumps B through `handle.play()` before the second invalidation stops B (L:614–636, Q:177–182,231–251,307–332). Both maps clean up. The stale play call is certain under this ordering, audible output is host-dependent. Raise both thresholds before one discard, as Stop does (Q:197–214). The existing delayed-retry case has no ready B (`command-voice-loop.spec.ts:2155–2188`).

6. **Minor — Late rejected synthesis leaves a sentence ID behind.** Skip, Stop, mute or exit during synthesis. Discard clears the ID, then late rejection adds it to `synthFailedIds`. Q suppresses both callbacks for removed entries, so the ID survives until another reset (L:248–256,295–297,1573–1583, Q:244–250,288–304). This set holds sentence IDs only. Neither the reply map nor the pin is resurrected. Pass the failure stage through Q or clean up on late settlement.

## State trace

**Selection rule R** means the single `failedReply` pin, otherwise the latest nonempty current value of `lastReply`, otherwise nothing. An empty boundary overwrites the previous repeat text. A mismatched reply epoch blocks the selected target without falling through. Only then do inactivity and mute block dispatch (L:533–565). R describes a call even where no button is visible.

**Cleanup D** means L:295–306 deletes the attempt on `ended` or `discarded` only if Q:117–121 finds no active or pending sibling. Bulk discard detaches all matching entries before its first notification (Q:231–251). The pin holds text and reply epoch independently of map membership (L:178–185,267–271).

| State | What removes the map entry | Attempt ID | Retry target |
| --- | --- | --- | --- |
| Arrival / arm | No entry until a speakable boundary. A confirmed user arm triggers D for older retries and replies. Backend arms preserve them (L:591–654). | Fresh global ID per active arm, carried through FIFO. Backend shares the epoch, user advances it. | R still selects the prior target until a boundary. A user bump blocks the old target. |
| Boundary | No deletion on save. No save for superseded, caption-only, muted or aborted turns. Eligible reply, fallback or failure status saves before chunking (§2, L:673–679,696–769). | All chunks share the reserved ID. Finishing the turn clears only the turn's reference (L:433–447,779–788). | Pin wins. Otherwise a speaking boundary sets repeat text before eligibility checks. Status and caption-only leave it alone. Empty reply fallback needs a failure pin to retry. |
| Synthesis | None while outstanding. Entry stays pending even after receiving a blob (Q:277–304). | Same ID, distinct sentence IDs, two requests maximum (Q:61, L:441–445). | R, possibly B while A synthesizes. |
| Queue / pending | None while waiting. Immediate stale or muted rejection emits discard and D (Q:123–135). | Same ID in FIFO, including held or paused entries (Q:137–163,255–263). | R, independent of queue position. |
| Play / normal end | Playing and parking retain text. Finish detaches active before D (Q:307–332,345–353). | Same group ID across restarts. Old handle callbacks fail the identity guard (Q:339–347). | R, even if the audible sentence belongs to another reply. Success leaves the pin alone. |
| Skip / barge-in | D for discarded entries. Skip picks active or head. Barge-in invalidates the captured group (L:501–513,1198–1204, Q:177–191). | Stale through that ID for its key. Later IDs survive. | R unchanged. An eligible skipped target can be dispatched under a new ID. |
| Stop / local cancel | Stop abandons unspoken turns, then D for all queued and active groups (S:457–462, L:515–520,772–777, Q:197–214). | Reservations retired. Maximum present ID per key invalidated together. | R unchanged. No epoch bump, so a prior pin remains eligible. |
| Failure | Synthesis removes one pending entry, reports failure, then D. Playback reports before finish and D (Q:292–300,339–353). | Failed sentence retires. Siblings retain their ID and mapping. | Latest mapped failure pins its whole reply, including fallback, status or retry (L:255–274). |
| Retry | Accepted dispatch invalidates older retries via D. Original reply entries survive (L:421–429,560–574). | Fresh retry ID and key-specific epoch. Saved payload keeps the original reply epoch. | R on click. Pin released immediately, next click falls back until a new failure (§1). Blocked clicks retain the pin. |
| Mute | D for all live entries. Muted arrivals save nothing (L:487–493,730–736,763–765, Q:165–171). | Removed without raising thresholds. Unmute does not restore audio. | R blocked, pin preserved. A muted boundary can still replace unpinned repeat text. |
| Inactive | No separate live inactive state in production. Initially empty, then only exit deactivates. Mic release alone leaves voice active (L:129,875–880,940–960,1543–1547). | Inactive arms allocate nothing and boundaries return (L:595–603,701–706). | R cannot dispatch. A stale epoch still reports replacement first. |
| End / exit | Explicit map clear and pin reset **before** Q.clear and D, synchronously before awaiting release (L:1543–1570, Q:216–220). | Turn IDs retired, stale thresholds forgotten, monotonic counter retained. Late callbacks cannot re-pin. | No dispatch while inactive. Prior repeat text can survive restart (§3). |

## Opposite failure orders

- **B → A.** One sentence each, same epoch. B fails synthesis while A is pending. Pin B, delete B only. A then fails synthesis or playback. Pin A, delete A. First Retry speaks A. B cannot fail playback ahead of an earlier unfinished A in FIFO (Q:277–310).
- **A1 → B → A2.** Start A1 and A2. A1 fails, pins A and frees a slot for B. D sees A2. B fails, pins B and loses its own entry. A2 still finds A, restores its pin and releases the final entry. Retry targets A, B, A respectively at those observation points (L:267–273,301–306, Q:118–120,288–304).

Neither trace leaks or deletes early. L:231–253 returns a promise, so the synchronous enqueue loop submits siblings before synthesis failure callbacks run. Bulk cancellation may delete on the first discard because no removed sibling can report failure afterward. A click between failures creates a distinct attempt. Its own later failure can legitimately replace the pin.

## Five logic questions

Silent failure — no submission or cleanup (§2). Unexpected action — second click or restart (§§1, 3). Wrong input — Markdown that changes meaning on the second pass (§2). Dependency failure — live errors pin before cleanup, prompt and late errors diverge (§§4, 6). Missing contract — when the displayed Retry action expires and how both keys are retired together (§§1, 5).

## Decisions

Use latest reported mapped failure, rather than arrival order, for the single action. The replacement toast and pin move together (L:267–273,385–392). Separate per-reply actions could change that policy. Treat deliberate plain repeat as valid independently of a stale error button (L:173–177).

## Verification

Static-only, read-only review of the full loop and queue at the supplied revision `0c0328b3f0`, with targeted reads of callers, text processing and existing specs. No checks, probes, Git operations or source edits. Runtime timing and audible effects were not measured.
