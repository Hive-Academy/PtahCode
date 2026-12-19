# Context

Follow-up to TASK_2026_2550_f664. On 2026-12-19, 4 of 13 clef-2 phases fell back to the
ranking with no recorded cause, and no log line gave the time of a successful call.

## Cause

`resolvePhase` hid most causes when only one lane was near the top score. Other paths
returned null for "nothing to ask", a reviewer conflict and a weak weighted choice.

## Change

- A null cause now means one thing: no decision model is in use.
- New causes: `no-question`, `author-conflict`, `ranking-held`.
- A phase dropped to fit the request gives `payload-too-large`. A spent request budget
  gives `question-limit`.
- Each call logs `decision call finished` with model, duration, timeout, question count
  and outcome.
- Structured (non System One) calls do not log a duration yet.

## Question cap: proposal, not implemented

`DECISION_QUESTIONS_PER_CALL` is 2. TASK_2026_2326_5d16 D10 set it for a local CPU model
that read 48 tokens/s, where 10 of 26 calls aborted at 60 s. Its fixture measured an
estimated 244 input tokens for a request with 2 questions, so at most 122 per question.

- Local daemon: keep 2. At 48 tokens/s, 244 tokens need about 5 s.
- Cloud target: raise to 8. That is at most about 980 tokens in one call, which is an
  extrapolation. The existing cost gate and byte limit still apply. One call is simpler
  than a second call, which adds a second wait.
- Today the cut is by stakes, then by the closest scores. Keep that order.
- Decide after the new log gives real cloud latency by question count.

## Live proof

Not run. `decision-report.mjs` in this folder summarizes the log of a build with this fix.
