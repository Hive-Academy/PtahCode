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

## Live test, 2026-12-19

Real `clef-2:35b-a3b-cloud` calls on Ollama Cloud through the real `RouteDecideService`,
with TASK_2026_2550_f664, TASK_2026_2546_0a2b, this task and the cloud cap branch merged
locally. The lanes were simulated and the stored capability scores were used. It did not
run in the Electron app. The same 20 routes (58 phases) ran three times, 18 calls each.

| Timeout / cap | Decided by the model | No question | Low confidence | Median / worst call |
| ------------- | -------------------- | ----------- | -------------- | ------------------- |
| 1000 ms / 2   | 1                    | 38          | 19             | 470 / 789 ms        |
| 2500 ms / 2   | 1                    | 38          | 19             | 489 / 940 ms        |
| 2500 ms / 8   | 1                    | 38          | 19             | 471 / 813 ms        |

- The one decision had a confidence of 0.7578. No phase was without a cause.
- No call timed out. One call in a shorter run before this took 972 ms, so 1000 ms leaves
  almost no margin. The app had 11 timeouts on the same day.
- No request had more than 2 questions, so this test says nothing about the cap of 8.
- The options in this test had equal scores and no evidence, and the answers were near
  chance: median lift 0.17, best 0.52, against a threshold of 0.5. The app can send past
  results, lane facts and strength hints, so the effect in the app is not measured.
  See `live-test.md`.

## Review

REVISE, then fixed: a null cause after a spent request budget, a wrong
`payload-too-large` after a new plan, a logger failure that discarded an answer, and
unavailable phases in the report.
