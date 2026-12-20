# Round 7 attack recheck — TASK_2026_2553_03d0

**Overall verdict: CLOSE** · APPROVED · 8/10 · High confidence

No Serious or Blocking finding. One Moderate and two Minor follow-ups are optional. The three changes protect live failures, the current Retry target and newer notifications under the queue's callback ordering. Audible repetition and a timing-dependent leftover record keep this below exemplary. Neither prevents recovery of the latest failure.

Reviewed `1c117cc205..6b0b256967`. References below use L for `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts`, S for its sibling `command-voice-loop.spec.ts` and Q for `tts-playback-queue.ts` at the upper commit.

## Four verdicts and data flow

### 1. Can the missing-record guard hide a current failure? No.

- An armed turn reserves an ID. A speaking boundary, fallback or failed/timed-out status submits the reply. A retry submits the saved text under a fresh ID. Each nonempty submission inserts its active or retrying record after synchronous enqueue (L:370–381,479–496,624–632,681,765–770,803–824,835–849). No speech means no pending failure. Prompts bypass the guard (L:272–275,298–302).
- The insertion order is safe. Even an immediate RPC rejection passes through async synthesis and the queue's await. A new entry needs the resulting blob before playback can fail (L:242–258, Q:124–135,300–315,319–348). Synthesis removes the failed entry but calls failure before terminal state. Playback calls failure before finish (Q:306–311,351–370). Thus even the last sentence finds its record. A surviving sibling keeps it through other terminal events.
- A1 can fail, Retry can replace A, and original A2 can still fail while physically queued. L:379–381 removed the old ID and L:280 correctly ignores A2. The replacement's own failures still have their new ID (S:1370–1399,1874–1924). Discarded synthesis and detached audio callbacks are filtered by removal and active identity (Q:243–263,306,352). Exit clears the map and queue synchronously.

### 2. Can supersession evict needed work? No for live work or the current target. Conditional for future fallback.

L:281–295 uses an inline sweep. The fresh sequence number outranks every previous failure. Only another failed, drained record at the same reply epoch qualifies. L:331–338 calls `isSupersededFailure` (L:641–652) only after drain and requires an actual higher rank at the same epoch. Q:119–122 covers active playback and all pending entries, including synthesizing, ready and parked sentences (Q:267–274). Fail A1, fail B, then fail A2. A survives while A2 is pending and retakes Retry on A2's failure (S:1581–1680).

Retry compares the stored reply epoch, preserved even when the retry queue key has its own epoch. It selects the highest failure rank at the live epoch unless any retry there is in flight (L:592–606,624–631). A different epoch cannot evict the only candidate through either sweep. A user send deliberately invalidates the previous epoch (L:702–728). An older drained failure *could* have become selectable after a newer retry succeeded under the old loop. The sweep intentionally retires that fallback. Timing still matters for an undrained older failure below.

### 3. Can cleanup erase a different, newer live toast? No within these methods.

The toast carries an action without an attempt ID (L:422–432). Ownership follows synchronous ordering. If B fails before a click on A's old notification, B already owns both the action and selection. The click retries B. There is no await between selection and clearing, and the clear precedes invalidation and submission (L:592–625). If B fails during A's retry, B posts a fresh action. A second click returns at L:596–606 without clearing it. A's successful terminal callback leaves B's toast intact (L:331–346). Muted clicks also return before cleanup.

A user arm invalidates both old groups and sweeps before publishing the new turn. Backend arms skip cleanup (L:702–755). Exit deactivates the loop, clears all records, the action and the queue before its first await (L:1625–1654). No delayed cleanup runs against a restarted session. This conclusion covers the loop's store operations, not rendered click timing.

### 4. Was reverting blanket sibling silencing correct? Yes. Does Retry replay only the failed sentence? No.

The exact queue diff was empty. The continuation test already required the second sentence's caption and one play at `0c0328b3f0`, S:1708–1719, and still does at S:1966–1977. S:1674–1680 independently requires resynthesis of both sentences. I would preserve continuation when the user takes no action. The prior reviewer had a real point about what happens **after** the click. The continuation test does not specify that interaction.

## Optional findings and repros

1. **Moderate — Retry can repeat an audible tail.** L:617–632, `retrySpeech`, Q:300–316, `resolveEntry`. Fail A1 with empty audio, keep A2 pending, click Retry, then let all remaining synthesis and playback succeed. The first retry uses a separate key and original A2 stays ahead of the replay. The listener hears **A2 → A1 → A2**. This is whole-reply recovery with potentially confusing repetition, consistent with the two existing tests. Clarify the action as “Replay full reply” and test this combined sequence. If avoiding pending duplicates is desired, retire only the replaced attempt's remaining audio on acceptance. Already heard audio can still repeat.
2. **Minor — An older failure can survive without its own action.** L:331–338, `onPlaybackState`, L:641–652, `isSupersededFailure`, L:624–632, `retrySpeech`. Fail A1, keep A2 pending, fail B at the same epoch and retry B before A2 ends. B is now retrying. End A2 successfully, then finish B's retry. A has no newer *failed* peer when it drains, so it remains selectable by a direct handler call with no toast. End A2 before clicking instead and A is deleted. This does not reproduce unbounded growth from successive drained failures or a visible stale button. If permanent retirement is intended, remember the latest failure rank for the epoch through successful retry and test both orders.
3. **Minor — The double-click test lost its alternative candidate.** S:1716–1779, L:288–295, `onSpeechFailure`. Single-sentence B drains before A fails, so A's failure deletes B despite the comments at S:1750–1751,1768–1771. Skipping retrying records instead of vetoing selection would also pass. Fail B while A's retry is pending, assert B's action survives the blocked click, then verify B can be retried once A finishes.

## Five logic questions

1. **Silent failure** — No current failure is swallowed. A click during another retry can return silently with the new action preserved (L:596–606).
2. **Unexpected action** — Clicking Retry replays the entire saved reply (L:625–632).
3. **Triggering input** — Two sentences with mixed results expose repetition. An overlapping backend failure exposes the drain-order difference above.
4. **Dependency failure** — Timeout rejection, unsuccessful synthesis, invalid base64 and empty audio enter the synthesis failure path. Audio factory throws, play rejection and audio errors enter playback failure (L:242–258, Q:300–316,331–359).
5. **Missing requirement** — Specify whether accepting replay should cancel pending original siblings and whether an older failure may become eligible again after success.

## Decisions

I treated Retry as a single latest-failure action, with no promised history, based on L:583–606 and S:1926–1946. I retained the established continuation behavior over unconditional silence because S:1966–1977 explicitly asserts it. Both interpretations are reversible with an explicit change to the interaction contract and its tests.

## Verification

The exact two-commit diff touched the loop, its spec and two review documents. `git diff 1c117cc205..6b0b256967 -- libs/frontend/command-center/src/lib/voice/tts-playback-queue.ts` returned no output. The permitted focused Jest run for `command-voice-loop.spec.ts` passed **118/118**. The additional interleavings above are source traces. No scratch tests, rendered UI checks or source edits were made.
