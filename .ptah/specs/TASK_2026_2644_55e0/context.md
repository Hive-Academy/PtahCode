# TASK_2026_2644_55e0: task status audit and GitHub issue sync

## Goal
Find the true status of every Ptah task. Propose GitHub issues for the open ones. Dry run first. No GitHub write before the user approves.

## Phases
1. Audit (read-only). Snapshot, script classification, lane verdicts, issue matching, cross-family check.
2. Dry run. A file with the exact proposed GitHub changes and counts. Stop and report.
3. Apply, only after approval. One idempotent script, one write at a time, a log.

## Snapshot (2026-12-28, origin/main 1e609d6c55)
- Files in `.ptah/tmp/audit/` (git-ignored): carriers.json, prs.json, issues.json, pr-touch.json, tasks-evidence.json, other-refs.json, shared/ (digests, slices, briefs), out/ (lane verdicts).
- Scripts in `.ptah/tmp/scripts/`.
- 737 carriers (736 plus this task). 1951 PRs (1872 merged, 43 closed, 36 open). 131 issues (72 open, 59 closed).
- Finding: 36 issues already mention a TASK_2026 id in title or body. The GitHub issue search does not show them. The mapping is therefore not empty.
- 7 task folders exist only in other worktrees or unmerged branches. The release/docs and feat/claude-md-dedup-windows branches carry older spec copies.

## Script classification rules
- done and cancelled carriers: trusted (checked in the sample).
- Merged PR that names the task in title or branch, or that touched the task folder with work files (PRs that touch more than 5 task folders are bulk syncs and are ignored): auto-done.
- Open PR that names the task: in review (real).
- Epic = has children by `parent`. Epic is done only if all children are done.
- All else: unclear, goes to lanes in slices.

## Lane routing note
The router refuses lane pins unless the user names the lane in the latest message ("pin-not-user-named"). First spawn attempt put every lane on codex. Five misrouted lanes were stopped.

## Do not touch
TASK_2026_2642_0d0c (PR #2084), TASK_2026_2643_ff4c (PR #2083 and follow-up), TASK_2026_2506_68e6 (PR #2082, merged): report status only.

## Phase 2 result (dry run, 2026-12-28)
- Files: `dry-run.md` (counts and lists), `dry-run-bodies.md` (public bodies), `dry-run.json` (input for the apply script), `wrong-carriers.json` (proposed carrier statuses).
- Scripts (git-ignored, `.ptah/tmp/scripts/`): `synthesize.py` (verdict merge), `join.py` (task to issue join), `build_dryrun.py` (dry run files).
- True status: done 561, open 97, partly done 47, open epics 7, cancelled 20, obsolete 2, unknown 3, protected 2, this task 1.
- Update after merge of origin/main 65f77be9f5 and a PR list refresh: the live mobile epic (TASK_2026_2617_3e1b and children) is status only, so there are 6 epic issues. Stale open PR table (32 PRs: finish 24, close 1, decide 7) is in `dry-run.md` and `stale-prs.json`.
- Proposed GitHub changes (before that update): 91 task issues and 7 epic issues to create, 10 existing issues to link, 2 to close (#1645, #1774), 2 new labels (`ptah-task`, `epic`). 175 carrier statuses are wrong (proposal only).
- Quality: first-pass sample 8 of 46 wrong (17 percent) led to a repeat of 80 tasks and a third opinion on 5 disagreements. See `dry-run.md`.
- Phase 3 starts only after the user approves.

## Update 3
- Done carriers re-check finished: 60 without PR evidence (all checked) and a sample of 30 with PR evidence. Result in `dry-run.md` (section Confidence of the counts).
- Dashboard data: `.ptah/tmp/audit/dashboard-data.json` (git-ignored), built by `.ptah/tmp/scripts/dashboard.py`.

## Update 4: relevance review and apply (2026-12-29)
- Relevance review of the open tasks: `relevance-review.md` and `relevance-review.json`. No task was found obsolete or replaced; 3 are done. Four tasks first had an unsure result and got a third check: all four stay open.
- GitHub apply (script `.ptah/tmp/scripts/apply_gh.py`, log `.ptah/tmp/audit/apply-log.json`, both git-ignored): 2 labels (`ptah-task`, `epic`), 97 issues created (91 tasks, 6 epics), 9 existing issues linked (13 task markers), #1645 and #1774 closed. Read back: every issue matches the plan.
- The 170 carrier corrections are in this pull request (the epic TASK_2026_2484_b68b stays in progress while its child TASK_2026_2501_7d45 is open). The pull request does not change the 32 stale pull requests.
- Epic issues list only the child tasks that are public.
