# B4a fix round 1

Correct every finding of `b4a-review.md` (B1, S1, S2, M1 to M4 and both Minor findings). All are accepted. Read
the review in full: it gives the scenario and the exact correction for each finding. `b4a-brief.md` and
`lane-rules.md` still apply. The code is uncommitted in this worktree. Do not revert other changes.

1. Write the failing test for each finding first and record that it fails before the correction.
2. B1: closing a chat during a turn always stops the agy process, also when an explicit Stop is already in
   progress. An explicit Stop keeps a healthy process. Correct the two tests that expect the fault.
3. S2: build the test input with the real projector, accumulator and tree builder. Use one shared helper for
   both renderers.
4. The degradation audit fails at the `catch` in `interruptAntigravity` that returns `false`. The failure is
   logged and the process is stopped, so add a `// degradation-audit: reported - <reason>` comment as in the
   other files of this library. Check: `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`.
5. If a correction needs a file outside the write set of B4a, make the smallest change and name it.

Report: `b4a-fix-report.md` with one row for each finding (change, test, red and green result), the commands
with exit codes, and open problems.
