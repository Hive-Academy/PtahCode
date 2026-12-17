# TASK_2026_2500_a379 — Cost and headroom in lane ranking (Phase C)

Parent: TASK_2026_2484_b68b (read its `context.md` for the evidence). Project: `lane-routing`,
plus the model-listing adapter. Phase B (#1885, effort by model tier) is merged.

## Problems (measured 2026-12-14)

1. The score has no cost or plan-headroom term:
   `prior + learned + exploration + preference + limit` (`ranking/score.ts`).
2. Exploration is weak: cold lanes start at neutral 50, +5 exploration, -5 unknown limit.
   Codex and Claude cells are 74-95 with 30-170 runs. The card offers `evidence.next`, but
   nothing acts on it.
3. Limit inversion: the Antigravity Gemini pool was 12-13% used, but the limit read timed
   out in routing, so it was `unknown` (-5). Codex at 74% with 4 days left was
   `confirmed-room` (0). There is no burn-rate penalty and no last-known-value fallback.
4. System-CLI model listing never marks a `configured` model
   (`lane-model-listing.adapter.ts`, only the Ptah CLI branch does).
5. Ollama ("llama code"): 7 of 7 review runs ended `no-deliverable` / `bad-output`
   (score 29); usage is not reported (0 tokens, 667 requests).

## Constraints

- Keep automatic model and effort choice by the router and the decision model.
- Pins and routing rules keep precedence.
- Deterministic, pure scoring functions. No new dependencies. No `any`.
- Prefer a small change for each problem. A problem that needs live investigation or a
  large design can become a follow-up task; say so with the reason.
