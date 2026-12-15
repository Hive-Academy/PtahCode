# implementation-plan.md review

Verdict: APPROVED

Reviewer: orchestrator (Claude, in-process), opposite side of the plan author (Codex CLI lane,
gpt-6.3-astra). Spot-checked against the code: the publisher's per-message usage accumulator
(live-session-stats-publisher.ts), the display-only `observeLive` and confirmed `observe` paths
(session-budget.service.ts), the notice queue `post`/`withdraw`/`clear`
(main-thread-notice-queue.ts) and Phase A's `autoHandoff` gate in the renderer coordinator.

Accepted as written:
- D1 synchronous backend evaluation per usage growth; host events keep the existing throttle.
- D2 stage floor kept separately from amounts; `result` stays authoritative; no promotion of
  provisional amounts.
- D3/D4 one automatic request per session: in-turn notice first; Phase A owns the boundary when
  the notice was dropped, withdrawn or never posted; a delivered notice clears the effective
  `autoHandoff` in the budget returned to the renderer, so no second request.
- D6 per-turn call/token warning deferred to Phase D.

Notes for implementation (not blocking):
1. A delivered notice that the model ignores gets no automatic next-turn request (D3 trade-off).
   Log the route at transition so this is measurable; the manual Handoff action stays available.
2. Keep the notice text at one short sentence pair, as in "Notice and settings".
3. Batches overlap in files; run them sequentially in one lane, with focused checks per batch.
