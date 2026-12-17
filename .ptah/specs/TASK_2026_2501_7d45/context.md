# TASK_2026_2501_7d45 — Lane ranking follow-ups (deferred from Phase C)

Evidence and required changes: `../TASK_2026_2500_a379/plan-review.md` and `implementation-plan.md`.

1. Cost term in the score. No subscription cost data is available today. API-key lanes without a
   limit snapshot are classed `unknown`. Verify outcome cost coverage first.
2. Exploration of cold lanes. The proposed tests-only boost rarely triggers and is not shown to
   the decision model.
3. Antigravity limit read. `agy -p /usage` takes 3-4 s and the routing budget is 2 s, so the read
   is aborted. Consider a detached background refresh.
4. Ollama review runs: 7 of 7 `bad-output`, usage not reported. Reproduce one run first.
