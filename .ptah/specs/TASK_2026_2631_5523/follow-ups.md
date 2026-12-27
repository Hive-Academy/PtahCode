# B6 follow-ups (not in this pull request)

From `review-independent-3.md` (race and focus edge cases of the compact "Review changes" handoff; each needs a cold git chunk or overlapping requests, none touches desktop):

1. Back pressed while the git chunk still loads: the stale request can still close details and select a worktree in a newer git session. Check currency before navigation and give the inspector a cancel result.
2. A delayed import failure cannot return keyboard focus to the opener, because the sheet marks the app inert while it renders. Keep a separate failure target.
3. Two overlapping compact requests: when the shared import rejects, neither rollback runs and a failed sheet stays open. Track ownership of the pending opening across requests.
4. Fixed in this PR: forced navigation now clears the stored opener.

From the design and the visual check:

5. The shell top bar stays interactive while the details sheet is open (toolbar git can open a second sheet). Needs a shell and canvas coordination (item D of fix round 2).
6. Controls under 44 px inside the session inspector (plan-limit Dials and Bars toggle, limit-cell disclosure, a link button) and the turn-summary rows (chat message components, B5).
