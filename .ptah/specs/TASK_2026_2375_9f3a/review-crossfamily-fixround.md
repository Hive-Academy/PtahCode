# Cross-family fix-round review — commit 425c3ea9cf (Codex)

Review family: Codex (implementer family: Claude). Scope: ONLY commit `425c3ea9cf`
("fix(agent-sdk,vscode-lm-tools): close YOLO plan-exit bypass and empty-question hang"),
parent `40adaab19d`. Not a review of the rest of PR #1601.

Note: the lane ran in `plan` (read-only) permission, so it could not write this file itself;
its verdict and findings below are reproduced verbatim from its chat report.

## Verdict: APPROVE

No blocking or serious findings.

## Findings

- `sdk-permission-handler.ts:894-915` and `:1229-1252` now route a YOLO `ExitPlanMode` to a live
  parent and still preserve the "allow" fallback when there is no live parent.
- `ask-user-question.service.ts:197-225` and `:255-263` bound a delivered empty `questions`
  array to the fixed idle timeout and resolve it with empty answers.
- The live-parent and empty-question tests catch the two old defects.
- Minor (non-blocking) observations:
  - The no-live-parent `ExitPlanMode` test cannot, by itself, distinguish the fixed routing path
    from the old auto-approve shortcut (both produce the same observable "allow").
  - The empty-answers assertion accepts a missing `answers` field, not only an explicit `{}`.
- Both `degradation-audit` suppression comments sit in the tool's documented "zone 2" (inside the
  `catch` block, right after it opens) for an optional adapter's availability — correct
  suppression kind (`optional-capability`) and correct placement.
- The `vscode-lm-tools` snapshot change touches only the three `ptah_agent_spawn` hash entries, no
  other unexplained diff.
- Tests were not executed by this lane (static review only); this task's own
  `npm run verify -- --related/-t lint,typecheck` runs already covered that separately.
