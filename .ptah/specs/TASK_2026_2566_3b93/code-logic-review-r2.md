# Checkpoint re-review

Verdict: REVISE

Review family: codex; implementer family: claude

Original finding 1 is closed. The original resurrection race in finding 4 is fixed, but the guard also suppresses a needed retry. Findings 2 and 3 can stay deferred.

Paths below are relative to `libs/backend/cli-agent-runtime/src/lib/`.

## 1. Serious — an earlier turn’s cleanup can cancel a live turn’s retry

**Location** — `cli-agents/agent-output-journal.service.ts:170–174,192–205,315–327`, `wiring/agent-events.ts:463–466,809–811,840–854`, `cli-agents/agent-process-manager.service.ts:3706–3713`.

**Trigger** — Turn A writes sequence 1 and starts awaiting `addCliSession`. The lane continues as turn B under the same ID. B emits output and a tick consumes its dirty mark. While B’s storage update is pending, A’s reference succeeds and queues `remove(id, 1)`. The stale check ran before the await. B’s update then rejects.

**Effect** — The chain now ends in A’s removal, so line 317 suppresses B’s retry. Removal can delete sequence 1. Even if it fails or skips deletion, it never saves B’s output. A quiet B stays clean across subsequent ticks after storage recovers. A crash can lose B’s output because running references omit bulk output (`wiring/agent-events.ts:648–661`). On main the failed tick re-marked B.

**Smallest fix** — Track the latest write or discard per lane separately from the serialization chain. Let a newer tick, exit write or discard supersede a retry. Keep sequence-bounded removal on the chain without changing that retry token. Release tokens by identity.

**Regression test** — Store sequence 1, change the output, set `failNext = 1`, mark dirty, start `tick()` and immediately queue `remove(id, 1)` before awaiting either. After both settle, tick again without more output and assert B’s tail is stored. Repeat with `failNext = 2` to fail the delete too.

## Other checks

- **Finding 1** — `cli-agents/agent-output-journal.service.ts:38–39,258–270` retains every valid entry at or inside seven days and starts all stale deletes together. The spec at lines 203–230 protects the oldest valid copy behind 100 newer ones and gates completion on all five deletes starting.
- **Finding 4 and coverage** — Two queued ticks are safe on their own. The second reads current output when it runs and re-marks on failure if still last, even if both fail (journal lines 291–317). A queued exit write has retry disabled (181–185). If that also fails, recovery depends on terminal persistence or an older copy. Discard intentionally ends retries. The journal spec at lines 103–116, 174–183 and 256–272 covers isolated retry, successful sequence protection and failed tick before successful cleanup. It misses overlapping ticks, double failure and the earlier-turn removal above.
- **Findings 2 and 3** — Neither path worsens. Resolution and adoption require nonempty parents (`cli-agents/agent-process-manager.service.ts:3142–3163,3188–3205`), so the new filter still admits their output. Kept adoption marks live output without creating a reference (`wiring/agent-events.ts:332–341,398–403`). Resolution still retries only exited references without a cleanup callback (`wiring/sdk-callbacks.ts:327–354`). Leftovers no longer compete for a count limit.

Focused Jest passed both changed suites, 77 tests. The failing interleaving is a source trace. No tests or runtime files were changed.
