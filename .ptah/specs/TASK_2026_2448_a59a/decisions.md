# Decisions

| # | Decision | Evidence |
|---|----------|----------|
| 1 | Type BUGFIX, depth Partial (user-approved plan; no route_decide call, explicit user plan wins). | request |
| 2 | Single implement batch on one codex lane: all four changes touch the same 3 files + specs. | file overlap |
| 3 | Owned-worktree guard (item 2) applies only to evidence-derived candidates (Bash/Write/Edit/notebook/ptah_git_worktree_add paths), NOT to the resolve-time claim from the session's own workingDirectory. Reason: a successor/handoff session whose cwd is the worktree must still claim it. | recordWorktree is shared by handleResolved (cwd) and captureToolUse |
| 4 | Review round 1 (claude family, code-logic-reviewer): fix S1 (&& / ; / newline chain walk), M1, M2 (redirects, drop find), M3 (--no-pager, -c, env prefix), M5 (normalized owner check via new store method). | review-logic.md |
| 5 | Accept S2 (repair clears a parent whose worktree equals its own child's): spec item 3 asks for it; evidence cannot tell sides. Deferred: M4 (retry/log noise per tool call), M6 (stale peer rows block tool claims), minors (fork_of, grandparents). | plan item 3, review |
| 6 | Re-review (claude family): APPROVE. Fixed M-A (2>&1, 2>/dev/null no longer count as writes). Deferred: M-B (absolute nested cd over-claim, fail-safe), M-C (= M4), minors. | review-logic-2.md |
| 7 | PR review round (PtahCode Review, 2 inline Minor): fixed (a) quote-aware redirect detection (tokenizer records unquoted `>` per segment; quoted `=>`/format strings are text); (b) absolute cd (or bare cd, `~`) resets work tracking so an earlier directory is not claimed for later work. Other review items are the accepted risks M4 (retry per tool call) and M6 (stale peer rows), unchanged. CI `test (shard 4/4)` failure is `mcp-bench` host-launcher.spec.ts guard-mode timing test, outside this change; rerun requested. | PR #1773 review, CI log |
