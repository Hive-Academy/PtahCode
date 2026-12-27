# B6 follow-ups (not in this pull request)

Fixed in this pull request (review rounds 3 and 4): the compact git sheet now opens only after the git chunk loaded. A request that became stale (Back, surface change, forced navigation, leaving compact mode) is rejected through an epoch counter, so it cannot reopen the sheet or navigate. The refusal test now checks that the shell was asked once.

Review 5 (bf8a9692cc) found two more stale paths (forced shell navigation before the surface effect; leaving details for another lane). Both are fixed in the next commit: every user navigation bumps the epoch, and the inspector passes an `isCurrent` check that the service asks after the chunk loaded.

Open edge cases of the "Review changes" handoff (each needs a cold git chunk, none touches desktop):

1. A delayed import failure cannot return keyboard focus to the opener, because the sheet marks the app inert while it renders. Keep a separate failure target.
2. Add a rendered test for the widening case (phone to desktop width while the chunk loads); the service check covers it, the shell check covers only the epoch.

From the design and the visual check:

3. The shell top bar stays interactive while the details sheet is open (toolbar git can open a second sheet). Needs a shell and canvas coordination (item D of fix round 2).
4. Controls under 44 px inside the session inspector (plan-limit Dials and Bars toggle, limit-cell disclosure, a link button) and the turn-summary rows (chat message components, B5).
