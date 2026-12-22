# Decisions — TASK_2026_2553_03d0

Design revise cap (agent-lanes §6, 2 rounds) was reached at `design-review-3.md` with 4 open
items. Per the cap, no third document-revision round runs. These are resolved here as
implementation-time decisions (evidence: the review findings themselves, plus the task's own
acceptance rules), not reopened as design options, because each is a concrete code fix that does
not change the chosen approach (Option A).

1. **Lost completion (review-3 #1, Blocking).** `recordDelivered` must not fire until the
   notification has reached a durable channel. Fix: the diverted "user-facing notification only"
   signal always writes a normal chat/timeline entry first (durable, same path a text-chat user
   already sees); `recordDelivered` runs only after that write succeeds. Speaking it is a side
   subscription on top of that durable write, not the primary delivery channel. This also closes
   the voice-off fallback: text-chat users see the same entry, unconditionally.

2. **Immediate-send race (review-3 #2, Serious).** Invalidation of the current `'reply'` group
   must run from the single function both the buffered-flush path and the immediate-send path
   call to actually dispatch a user message, not only from the buffer-flush branch. Fix: move the
   invalidate call into that shared send function.

3. **Stop click guard (review-3 #3, Serious).** The broadened idle-visibility condition and the
   click handler's `turnAbortable()` guard must be the same predicate. Fix: factor one combined
   "can stop" function and use it for both render and click.

4. **Idle-burst regression (review-3 #4, Moderate — but this one is load-bearing: it breaks the
   task's own first acceptance test, "three quick messages give one reply," for the case where
   all three happen while otherwise idle).** Round 2's simplification ("buffering only engages
   when a turn is in flight") went too far. Fix: a voice-originated (hands-free) draft that
   finishes while idle still gets a short grace wait, reusing the existing ~600 ms continuation
   window (cause 7), before it flushes — the same window already used to join speech within one
   utterance, now also used to catch an immediately-following separate utterance. Manual (typed,
   explicit send) input is unaffected: it flushes immediately, no grace wait, since it has
   unambiguous, explicit intent.

No AskUserQuestion was sent: none of these four change which option was chosen or what the user
hears in a way that is still open after the review rounds — each is dictated by either the
review's own evidence or the task's stated acceptance rule. Reported to the parent via
`ptah_agent_report` with the recommendation to implement now; proceeding on "otherwise implement"
per the task's own instruction.

**Amendment on decision 4 (implementation):** reusing the existing ~600 ms continuation window
turned out to conflate two different things it would need to serve (joining speech within one
utterance vs. catching an immediately-following separate utterance), so the actual fix instead
adds a new, explicit, separately tunable constant, `DEFAULT_IDLE_JOIN_WINDOW_MS = 900`, per
`fix-notes.md`'s gap (d) section. The intent (a short grace wait before an idle hands-free flush,
manual sends unaffected) is unchanged; only the window's source constant and its value differ
from this entry's original wording.
