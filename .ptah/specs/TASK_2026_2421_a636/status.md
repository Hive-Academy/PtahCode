# Status — TASK_2026_2421_a636 (2026-12-07 ~18:05 UTC)

Branch `feat/cli-onboarding-guide`, worktree `.claude-worktrees/cli-onboarding-guide`. NOT pushed,
no PR yet. `task.md` status: `in_progress`.

## Done

- B1–B4 + flicker fix committed (bd895ad452 … f93197b201).
- Fix round 1 (code-review.md findings 1–5, visual-review.md defects 1, 2, 7, focus restore)
  committed in the commit that adds this file. Scoped checks on that state, 9 projects
  (shared, core, chat, onboarding, cli-agent-runtime, rpc-handlers, platform-core, cli-engine,
  ptah-electron; `NODE_OPTIONS=--max-old-space-size=6144`, `PTAH_VERIFY_LINT_PARALLEL=1`):
  lint+typecheck 18/18, `--related` tests 19/19, `typecheck-templates -p ptah-extension-webview` 1/1.
- Visual review: BEFORE (main) + AFTER (worktree dev build) screenshots in `screenshots/`;
  verdict ISSUES before fix round 1. First-load "Could not check" fix NOT yet re-captured.

## Open — from code-rereview.md (opencode, VERDICT: REVISE). Must reach the user before any push.

1. [Serious, residual of finding 1] `cli-install-runner.ts` `start()` awaits detection /
   `resolveOnPath('winget')` before `spawn()`; `spawn()` has no quit guard, so a start begun just
   before quit can spawn a detached installer after `terminateAll()`. Fix: `terminating` flag set
   in `terminateAll()`, checked at the top of `spawn()`.
2. [Moderate] `stop()` does not check `run.closed` after the `whenSpawned` await → may signal a
   reused pid. Fix: `if (run.closed) { flush; finish(status); return true; }`.
3. [Moderate] `provider-readiness.derive.ts:164-168` — `readFailed` forces `error` even when a row
   exists; the new mount-time refresh can turn valid cards into "Could not check". Fix: use a
   present row; error only when `!row && (reading || readFailed || settled)`.
4. [Minor] `provider-readiness.store.ts:176-207` `sessionReadSettled` never reset.
5. [Minor] `terminateAll()` leaves `states` at `running` if a will-quit listener prevents quit.

## Deferred follow-ups (decisions.md D15)

visual-review #3 (radio vs saved scope before load), #4 live-region wording, #5 20px copy icons,
#6 three wordings for Antigravity status.

## Next steps

1. Present open items 1–5 to the user (orchestration rule 5), then fix (one round), re-run the
   scoped checks above, re-review the fix commits (non-Claude lane: opencode worked; antigravity
   is not signed in; kimi/grok failed today).
2. Re-capture the Get ready first-load screenshot in Electron (user approved screenshots only —
   never click Install for me / Sign in). Dev build: `build-dev` + `copy-renderer-dev` (rebuild
   needed after these fixes).
3. Push in background (`git push -u origin feat/cli-onboarding-guide` + `gh pr create` against
   main, title < 70 chars, `## Summary` + `## Test plan`), set `task.md` to `in_review`, watch CI.
