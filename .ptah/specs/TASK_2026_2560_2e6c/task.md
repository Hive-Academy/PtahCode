---
id: TASK_2026_2560_2e6c
status: in_review
type: BUGFIX
title: 'Fix review verdict capture: contract mismatch causes 605 refused reviews'
depends_on: []
created: '2026-12-19T21:44:36.681Z'
updated: '2026-12-19T21:56:11.630Z'
description: >-
  ## Problem


  605 log lines "Review capture refused" (reason "no-target") equal the count of
  review-phase lanes. `review-verdict.parser.ts` requires the deliverable to
  contain `Reviewed-Run: <runId>` and `Verdict: APPROVED|REVISE|REJECTED`, but:

  - `review.md` / `document-review.md` ask only for `WROTE: <path> —
  APPROVED|REVISE` (no `Reviewed-Run` line, no REJECTED).

  - `visual-review.md` uses `APPROVE`/`REJECT` (parser does not match these
  words).

  - Nothing in the lane brief ever supplies the reviewer with the actual run id
  of the lane being reviewed, so even a fixed phase file would have nothing real
  to echo back.

  - Refusals are only warn-logged, not counted anywhere visible.

  - No test fails if a phase file and the parser disagree on format/words.


  ## Scope (one PR)

  1. R1-a: review.md, document-review.md, visual-review.md (both
  `plugins/ptah-core/skills/orchestration/phases/` and
  `.claude/skills/orchestration/phases/`) require `Reviewed-Run: <runId>` +
  `Verdict: APPROVED|REVISE|REJECTED` in the written deliverable and the reply;
  add REJECTED to frontmatter verdict lists; fix visual-review.md's
  APPROVE/REJECT wording.

  2. Reviewer briefs (CLI lane task text via agent-lanes/SKILL.md, and Task()
  prompts via orchestration/SKILL.md + agent-catalog.md invocation template)
  must carry the reviewed lane's real, kept run id (its `ptah_agent_spawn`
  agentId, or the `ptah-run: runId=...` tag) as a given fact — never guessed.
  Missing id -> no Reviewed-Run line -> counted no-target refusal, never a
  fabricated id.

  3. R1-b: count `Review capture refused` by reason, readable outside the warn
  log.

  4. A guard/validator test that fails if a phase file's verdict words or line
  format drift from `review-verdict.parser.ts`.

  5. F5 (`final_review='rejected'` reachable): verify it falls out of R1-a (the
  parser/attachReview/schema chain already accepts 'rejected' end to end) with a
  real test; no skill-synthesis files touched, so no dependency on PR #1948.


  Out of scope: backfill of old runs, automatic skill editing, memory-to-skill
  step, decision prompt, 0.5 confidence threshold.


  ## Proof required

  Unit test with the real output shape, plus one real review lane whose verdict
  is stored (`final_review` non-null, no refusal line).


  Full analysis in session notes; see
  `.claude-worktrees/fix-skills-learning-loop-38024d4960c7/.ptah/specs/TASK_2026_2554_fc6c/phase-1-summary.md`
  (R1 section) for the original cause measurement.
relates_to:
  - TASK_2026_2554_fc6c
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

## Problem

Full context, plan and discussion live in [./context.md](./context.md).
