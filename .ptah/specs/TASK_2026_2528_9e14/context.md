# Context — TASK_2026_2528_9e14

Program: TASK_2026_2517_aee2 (router "second brain"). Stacked on TASK_2026_2527_e8fa (PR #1928,
branch `feat/gemini-decision-endpoint`). Branch `feat/gemini-decision-scoring`.

## User decision (2026-12-18)

The user approved scoring ideas 1, 2 and 5 from
`.ptah/specs/TASK_2026_2527_e8fa/research-gemini-decision.md` (Part 2):

1. Normalized confidence + full `probabilities` as proposal confidence; gate refinement on the
   normalized value. Fixes `CONFIDENCE_THRESHOLD = 0.5` on raw confidence, which never fires at N=2.
2. `noul` questions for failure classification, after the deterministic checks; `choice` stays the
   fallback.
5. Task type + depth classification in the same decision request as the lane phases (one round trip);
   low confidence falls back to the skill table (`PREFLIGHT_ANSWER_SOURCES`).

Ideas 3, 4, 6, 7, 8 are out of scope.

## Phases

| Phase | Executor | State |
| --- | --- | --- |
| Implement 1+2+5 | codex lane | done (e966eec229) |
| Review | antigravity lane (gemini-4-neon-high) | CHANGES REQUESTED, 10 findings |
| Fix round | codex lane (resumed) | done (07f9b1736e), all 10 fixed |
| Inner loop | coordinator | pass |
| PR | coordinator | #1929 open; CI pending |
