# Context — audit the Ptah skills learning loop

## Request

The user built the skills loop, reviewed the code and the evaluations, and confirmed that
data is sent and that learning, memories and other artifacts are extracted. He is not sure
the result is worth the effort. He wants to use this loop as the data source for a local
model later.

Phase 1 is an audit only. No product code changes. No paid model calls. The database is
opened read-only.

## Deliverable

`loop-map.md` in this folder holds the full map, the claim check, the honest answer, the
fix set and the controlled-test design.

## Method

- Read-only open of `~/.ptah/state/ptah.sqlite` (production profile) through
  `.ptah/tmp/q.mjs`, a 12-line `better-sqlite3` helper with `readonly: true`.
- `~/.config/Ptah/logs/Ptah Electron-*.log` for harvest outcome lines.
- Code reading in `libs/backend/skill-synthesis`, `libs/backend/lane-outcomes`,
  `libs/backend/task-end-hook` and `libs/backend/vscode-lm-tools`.
- `docs/development/memory-skills-evaluation.md` as the record of what was verified before.

## Headline result

Three specific breaks, not a design error:

1. `extractSkillSlug` reads a field the `Skill` tool never sends, so the use of an
   authored skill is never recorded (0 rows with `source='tool-use'`).
2. `skill_registry` holds no row with `kind='agent'`, so `findAttributions` discards all
   289 subagent events at its first filter.
3. Nothing records which skills a lane received, so a with-skill and without-skill
   comparison is impossible after the fact.

Two capabilities were retired on purpose before the current data window: automatic
enhancement (2026-10-19) and the candidate and promotion pipeline (migration `0057`).

The close-out `learning` step reported `ok` 46 times out of 46 while producing 12 grades
in total. That false green hid every break above.

## Overlap, not touched

- `TASK_2026_2544_9f40` (training session, worktree `feat-training-data-pipeline-…`) owns
  `router-plan.md` and the lane outcome recording change. Fix F3 lands in that area.
- `ptah-ptahcode-decision-model` owns the routing files. No fix in this task touches them.

## Status

Phase 1 map written; independent review requested. Phase 2 (the fixes, in small pull
requests) waits for the user's decision.
