# Round 5b delta · TASK_2026_2553_03d0

## Summary

**REVISE · 6/10 · high confidence** — 0 blocking, 1 serious, 2 moderate, 1 minor. Three runtime failure modes. Skip, Stop and late-result handling work, and both original two-reply sequences pass. Retry can still speak unrelated text, which rules out approval. Scope is round 5 §§1–2 only. L denotes `command-voice-loop.ts`, Q denotes `tts-playback-queue.ts`, and L.spec/Q.spec denote their respective specs.

## Findings and five logic questions

**Serious — 1. How does this fail silently?** A seventh reply evicts a live attempt. Hold A’s synthesis, deliver backend B through G, then fail A. Each boundary saves text before queue admission. The six-entry FIFO drops A even though the two-request limit bounds only concurrent synthesis (L:107,312–321,683–695, Q:117–128,271–297). The lookup misses, the toast still offers Retry, and the fallback synthesizes G. An in-memory probe recorded **A B C D E F G G** (L:255–267,515–520). Keep the retry payload with the live group through its last sentence’s completion or discard. A missing payload must never authorize replay of unrelated text.

**Moderate — 2. Which user action loses the pin?** Fail A, play B, mute, invoke Retry, unmute and retry. The first call clears the error and pin before the muted enqueue returns early. The probe recorded **A B B** (L:415,464–469,532–544). Guard inactive and muted calls before consuming the pin. This is a loop-level reproduction. UI reachability was outside scope.

**Moderate — 3. Which input breaks Retry?** When spoken text is empty, L:683–695 saves an empty string but synthesizes the fallback sentence. On failure, Retry finds the empty pin and exits at L:520. The probe observed no second request. Save the actual enqueued text. The failed/timed-out status path also enqueues under `reply` without saving a payload (L:707–716). Give such failures their own payload or omit the Retry action.

**4. What happens on another failure?** A second mapped failure replaces both the pin and the single error toast (L:261–267,362–368). Successful boundaries leave the pin alone. A superseded pin remains blocked even on repeated clicks (L:515–530). A valid retry releases it at dispatch and can re-pin on failure (L:536–544). Exit clears playback but retains the pin and cached text (L:1493–1527). No private literals, paths, session IDs, logging or persistence were added. Clear retained payloads on teardown.

**5. What is unspecified?** See Decisions. The tests also leave a gap in proving re-pinning.

## Data flow and requirements

- **Skip complete.** One loop-wide counter advances once per arm or new group. FIFO turns carry that ID unchanged to all sentences. All three thresholds use N−1, so gaps for other keys or abandoned turns are harmless (L:398–422,574–634,644–649,729–737). Q:179–184,301–312 removes the playing entry from pending before playback. Skip selects active first. A different, later head survives and should play.
- **Stop and late results complete.** Q:191–207 raises every key’s maximum before one discard. Q:225–245 marks entries removed before pumping. Late resolutions and failures cannot revive them (Q:282–298). **Retry partial** for the cases above.

## Regression checks

| Test | What reverting the fix exposes |
| --- | --- |
| L.spec:1228 | Epoch cancellation drops B and poisons C. |
| L.spec:1257 | Old Stop invalidates B first, pumping ready C before D. Probe counted three plays instead of two. |
| L.spec:1277 | Delayed A failure with B ready would replay B. |
| L.spec:1329 | Successful C after failed A would redirect Retry to C. |
| L.spec:1362 | **Minor** — removing retry-key handling still yields A/A/A via fallback. Make B the last reply before retrying A, then assert A/B/A/A and a subsequent plain repeat of B. |
| Q.spec:453 | Late X creates no handle and same-epoch Y plays. Epoch cancellation rejects Y. Removing only the blob guard still passes because X already left pending. |

## Decisions

Treat the latest reported failure as owning the single Retry action. Keeping the first would mismatch the replacement toast. This is reversible if failures get separate actions (L:264,367–368).

## Verification and verdict

**REVISE.** Focused Jest passed 129/129 across both suites. Project spec TypeScript failed on the known L.spec:857 spy and unrelated scene, regex and BigInt errors. Scoped diagnostics found no other error in the four files. Probes used the transpiled loop and queue in memory with stubbed dependencies and single-sentence inputs. No source edits.
