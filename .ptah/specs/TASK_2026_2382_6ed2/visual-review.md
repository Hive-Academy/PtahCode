Verdict: pass

# Visual review - TASK_2026_2382_6ed2 (PR #1611 / issue #1602)

Electron app built from head 18c91cb4d5 (`build-dev` + `copy-renderer-dev`, log `.ptah/tmp/electron-visual.log`), launched with
`--remote-debugging-port` and driven through Playwright over CDP. Window about 829x835 CSS px (the OS window would not grow
past that). Workspaces were registered via the `workspace:registerFolder` RPC (no native dialog), and removed afterwards.

## Scenarios

1. Regression, healthy repos (PASS). Switched visrepoA, visrepoB, testrepo, then A/B/A/B/testrepo (8 switches, 2.5 s each).
   Each switch showed the right branch (feature-visrepoA / feature-visrepoB / main). No Git warning snackbar, no
   "not a Git repository" text, no spinner left over. Screenshots: `screenshots/04-git-dock-testrepo.png`,
   `05-switch-1-visrepoA.png` .. `05-switch-8-testrepo.png`. The "Git status ... in progress" text the DOM watcher caught is the
   workspace-welcome checklist (screen-reader text), not a warning.
2. Timeout (PASS). Temp repo visrepoC with `core.fsmonitor = "sleep 120; echo"` (temp repo config only, no source change) makes
   `git status` hang until the 30 s read limit.
   - One toast "Git status is unavailable (git timed out) visrepoC" with Retry appeared about 30 s after opening it:
     `06-timeout-C-t60.png`, `10-toast.png`, `10-toast-after8s.png`.
   - Switched A, C, B, C, testrepo, C: no new toast on any return (observer saw 0 new warning nodes), no "not a Git
     repository", and the timeout state was restored each time on C.
   - Notifications, Recent notices: the warning stays with Retry (`08-notifications-recent.png`).
   - After removing the fsmonitor hook, Retry cleared the notice, "All clear", branch feature-visrepoC shown (`09-after-retry.png`).
3. Snackbar and dock layout (no defects). The toast is fully inside the window, readable and contained, has a close button, a
   Retry action, a red status bar and a warning icon. It overlaps the "Run setup" link for its lifetime (transient overlay).
   The Git dock at this narrow width is clipped on the right (it is truncated, not broken); this is existing layout, unrelated to the PR.

## Defects

- None blocking. Minor (cosmetic, not caused by the PR): the toast shows the workspace name twice (title chip "visrepoC" and
  the body line "visrepoC"). In Recent notices the name appears as a heading and a chip.
- Minor (observation): the welcome checklist "Git status" row shows a progress bar while the read is timed out rather than a
  failed state. Not part of this PR.

## Not checked

- Contrast ratios and keyboard focus order of the toast (no measurement run).
- Light theme and other themes; only the default dark theme.
- Wider window than about 829 px; Git dock Changes tab at full width.
- Re-animation of the toast when switching back into a still-broken workspace (known follow-up recorded in context.md). In this run
  no new toast appeared on return, but this was observed over about 20 s and 3 returns only.
- The 30 s backoff timing itself (not measured); only the outcome (no repeat toast) was observed.
- Note: the app wrote to the machine's existing dev user data (`--user-data-dir` was not honoured); the three temp workspaces were
  added then removed again via RPC. Temp repos live in %TEMP% (visrepoA/B/C). I did not remove them.
