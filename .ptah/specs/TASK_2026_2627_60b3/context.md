# Context - TASK_2026_2627_60b3

Child of `TASK_2026_2617_3e1b`. User request (2026-12-26): run the remaining mobile batches with CLI lanes (Codex, Gemini) and subagents before v2.1.5.

- Scope decided by the user: B4, B6, B7, B8 and B9 are all in v2.1.5. The release session merges the pull requests.
- Design: `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md`, approved at Gate 1.7 on 2026-12-25 (decision 15).
- Flow: Partial. Codex implements from the briefs in this folder, a different model family reviews, one coordinator commits and pushes.

## CLI Lanes

Preference source: user request. Mode: enabled. Approval: the design and plan are approved, code gets an independent review.

## Done (2026-12-29)

Evidence: merged #2051. #2051 (merged) delivers phone-check.md with the overflow guard result, screenshots at 390x844 and other sizes, the defect list, the shared 44 px targets and the corrected epic phase table.
