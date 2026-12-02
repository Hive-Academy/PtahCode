# Redesign code re-review (fix round)

## Verdict

**APPROVED**. No new Blocking or Serious findings. Read from the uncommitted diff only. No tests were run.

## Review family

- Reviewer: claude
- Implementer: codex

## Finding closure

| # | Status | Evidence |
| --- | --- | --- |
| 1 | Closed | `stack-coverage.ts:639-680`: doc comment states the rule. The count now also covers `installOutcomes` (loop at ~673). `stack-coverage.spec.ts` restores both "matched + rejection" fixtures (~828, ~900) and adds a second pool candidate for the manual-search case. The expected values stay at the new rule's numbers (for example the pinned case ends at 0, because item A still lists the shared candidate as a rejection). Visible rows are asserted explicitly. The old scenario is exercised, with expectations updated to the documented rule. |
| 2 | Closed | `skill-review-summary.component.ts:~115`: a null judge shows "Showing registry order."; `method === 'none'` shows "AI review is unavailable. Showing registry order (N not judged)." Both branches are specced (`analyze-skills.page.spec.ts` ~2266, `skill-review-summary.component.spec.ts` ~104). |
| 4 | Closed | `skill-review-summary.component.ts:63` is now `skill-review-summary`, asserted in the spec. |
| 5 | Closed | `stack-skill-table.adapters.ts:252-267`: Install outcomes missing from `row.candidates` fall back to `candidatesById` (passed from `store.candidateById()` at `stack-skill-review.component.ts:366`). Skipped only when the pool lacks the candidate. Spec at `stack-skill-table.adapters.spec.ts:159-196`. |
| 7 | Closed | `skill-review-summary.component.ts:~105`: "To build" and "No skill needed" are shown only when `judge()` is set. Specced in `analyze-skills.page.spec.ts` ~2274. |
| 8 | Closed | `stack-skill-row-detail.component.html:181` is now `h3`. The focus spec is updated. |
| 9 | Closed | `skill-candidate-table.component.spec.ts:91,104` cover distinct checkbox and description ids across two tables, and the installed-reinstall hint. |

## Regression check on shared exports

- `computeHiddenPoolCandidateCount`: its only non-spec caller is `stack-skill.store.ts:464`. The row type was widened with `installOutcomes`, and `JudgeItemRowView` already provides it, so there is no type break. The only behavior change is counting install-outcome pool candidates as reachable, which is consistent with the detail rows.
- `stack-skill.store.ts` change is a comment only.
- `toJudgedRowViews` gained a required positional parameter (`candidatesById`) before the optional `selectionKeys`. Its only callers are `stack-skill-review.component.ts:362` (updated) and the adapter spec (updated). No other callers exist.
- No assertion was weakened in this round. The restored fixtures are stronger than the previous round's `no-match` ones. Value changes follow the documented rule.

## New findings

None Blocking or Serious. Residual note (Minor): the adapter fallback keys on the install outcome's candidateId. If the pool map is keyed by a non-canonical id, a canonical-id lookup could miss. The spec covers a matching key. This is low risk.
