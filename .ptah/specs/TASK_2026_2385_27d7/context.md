# TASK_2026_2385_27d7 — Make the harvest learning loop feed skills, memory and the router

## User request (2026-12-02)

"We spent ages getting this to work and I never saw it work once. I just ran a harvest and
nothing happens." Then: "start an orchestration workflow to get this working as promised. It
should be feeding our skills, and memories and decision router with information we extract
from those harvested runs."

User decisions (AskUserQuestion, 2026-12-02):

- Scope: **Full loop** — fix all four breaks below, then have each harvested task also write
  curated memories (review findings, lessons) and feed per-lane review verdicts into
  lane-routing scores. One FEATURE task, likely 2-3 PRs.
- Done source: **Read the close-out store.** The harvester treats a task as done when its
  close-out run shows the PR merged. `task.md` is never rewritten (keeps the CLAUDE.md rule).

## Evidence gathered before the task (read-only investigation, 2026-12-02)

Live data: `C:\Users\<user>\.ptah\state\ptah.sqlite` (production Electron build);
log `%APPDATA%\Ptah\logs\Ptah Electron-2026-12-02.log`.

- Manual harvest at 14:14:59Z (`skillSynthesis:harvestSpecs`,
  `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:1189`):
  `scanned 461, harvested 146, reconciled 0, pending 315, skippedFolders 51`, plus 60 warnings
  `invalid or missing terminal verdict` on review files (e.g. `code-logic-review.md`,
  `batchN-review.md`).
- DB counts: `skill_task_grades` = **0 ever**; `skill_invocation_events` = 175 (102 with
  task_id), **none reconciled**; `lane_outcome_records` = 599 (cli 379, ptah-cli 36,
  subagent 184; with task_id: cli 240, ptah-cli 31, subagent 6).
- `task_close_out_runs` = 15, newest 2026-12-01 17:38. Steps across all 15 runs:
  `memory` ok 13 / skipped(all-sessions-gated) 2; **`learning` failed `no-carrier` 15/15**;
  `worktree` refused pending-user-approval; `branch` refused worktree-removal-pending.
- Log: `Task PR reconcile failed — Error: close-out identity conflict` 84x today, ~1300 stack
  traces since 11-26. No close-out run created since 12-01 although PRs #1600 and #1607 merged.
- Route decide at Gate 0.1 reported `outcomes-unavailable`, `matrix file unreadable`,
  `matrix-invalid: capability-matrix.json (timeout)` — every lane scored neutral prior 50 with
  sampleCount 0. The router currently learns nothing from 599 outcome rows.

## The four breaks

1. **Carrier status.** `extractSpec` sets `completed` only for `task.md` status
   `done|cancelled` (`libs/backend/skill-synthesis/src/lib/spec-extractor.ts:309`), and
   `taskVerdict` returns null for anything but done/cancelled (`spec-extractor.ts:176`). The
   close-out flow records done in its own store and never rewrites the carrier, so every
   recent task stays `in_review` (checked 2375, 2358, 2336) and is "pending" forever.
2. **Learning step timing / no retry.** `TaskCloseOutService.execute` learning step calls
   `harvest.harvestTask(request.mainRoot, request.taskId)`
   (`libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:166`). At merge
   time the task folder exists only in the worktree / on origin, not in local main →
   `no-carrier`, recorded as failed, never retried. (Those folders are in main now.)
   Also `libs/backend/task-end-hook/src/lib/steps/harvest.step.ts:103` uses `run.seenRoot`.
3. **Identity conflict.** `SqliteTaskEndStore.getOrCreateCloseOut`
   (`libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:162-193`) throws
   `close-out identity conflict` when the stored row's prUrl / mainRoot / worktreePath / branch
   differs from the current input. Called from `TaskPrReconcilerService.reconcile`
   (`libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts:77-80`) before
   `closeOut.run`. Which field differs and for which task is not yet known.
4. **CLI lanes never graded.** `SkillTaskGradeStore.findAttributions` takes only
   `executor_kind = 'subagent'` (`libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts:173`).
   Already listed as item 2 of TASK_2026_720_6f98 (backlog). `skillsLoaded` is filled only for
   subagent rows (`libs/backend/lane-outcomes/src/lib/lane-outcome-reader.service.ts:171`;
   `lane-outcome-recorder.service.ts:130,177` store null for CLI rows).

## New behaviour requested (Full loop)

- **Memory feed:** from a harvested task, write curated memories (review findings, lessons,
  decisions) — today the close-out `memory` step curates *sessions*
  (`MemoryTriggerService.curateSessionForTaskEnd`, wired in
  `apps/ptah-electron/src/di/task-end-hook-composition.ts:225`), not the task's review artifacts.
- **Router feed:** per-lane review verdicts from harvested tasks feed lane-routing scores
  (`libs/backend/lane-routing`, e.g. `src/lib/matrix/local-derivation.ts`; outcomes in
  `libs/backend/lane-outcomes`). Also explain/fix why Gate 0.1 reports `outcomes-unavailable`.

## Key files

- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts` (harvest, harvestTask, writeGrades)
- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts`, `skill-task-grade.store.ts`,
  `skill-invocation-event.store.ts`
- `libs/backend/task-end-hook/src/lib/close-out/*`, `persistence/sqlite-task-end.store.ts`,
  `steps/harvest.step.ts`, `ports/harvest.port.ts`
- `apps/ptah-electron/src/di/task-end-hook-composition.ts`
- `libs/backend/lane-outcomes`, `libs/backend/lane-routing`, memory curator libs

## Related tasks

- TASK_2026_720_6f98 (backlog) — closes the scoring loop; item 2 = CLI-lane attribution,
  item 3 = keep REVISE instead of mapping to fail. This task absorbs item 2; item 3 may be
  absorbed if the plan needs it.
- TASK_2026_661_6b5f (backlog) — Use/Lift metric research; blocked in practice by zero grades.

## Orchestration

- Type FEATURE, depth Full, pack software.
- Gate 0.1: no stored lane preference → lanes `enabled`; approval mode `lane-review`.
  `ptah_agent_list` (2026-12-02): installed codex (confirmed room, weekly 6%), antigravity
  (Claude/GPT weekly 100% — Gemini only), opencode, grok, kimi; claude CLI disabled;
  ptah-cli "Anubis Code - CC" available. Not installed: copilot, cursor, pi.
- routeId `b5757cfa-14c3-4869-bfb8-1da25ccda703`. Roster and deviations: see decisions.md.
- Worktree `.claude-worktrees/harvest-learning-loop`, branch `feat/harvest-learning-loop`.

## Scope narrowed (2026-12-02, decision D8)

After Gate 2 escalation the user chose option 1: this task delivers **PR 1 only** — close-out
reliability (§1 except 1.7), learning step (§2), completion/grading/reconciliation (§3), harvest
correctness (§4), CLI-lane attribution (§5.1-5.3) and the task-detail close-out view (§8.2).
Follow-ups:

- TASK_2026_2386_774c — memory + router feeds (plan PR 2; review items 3, 4).
- TASK_2026_2387_2ffa — no-session association, backfill, declared skills, Harvest UI
  (plan PR 3; review item 2).

One extra revise round is authorised for PR 1 items 1, 5, 6 of `implementation-plan-review-3.md`.

## Phase table

| Phase | Executor | Deliverable | State |
| --- | --- | --- | --- |
| plan | subagent project-manager (Claude) | task-description.md | accepted (8 areas, 46 criteria) |
| plan-review | codex lanes (3 reviews) | task-description-review{,-2,-3}.md | Gate 1 APPROVED after 2 revise rounds (cross-side, lane-review mode) |
| architecture | subagent software-architect (Claude), 4 runs | implementation-plan.md, review-corpus-survey.md | written; revised twice |
| arch-review | codex lanes (3 reviews) | implementation-plan-review{,-2,-3}.md | Gate 2 REVISE at the revise cap (2026-12-02): 6 items PARTIAL, no PR ready to batch. ESCALATED TO USER. PR 1 blocked by items 1, 5, 6; PR 2 by 3, 4; PR 3 by 2. User chose option 1 (D8). Extra PR 1 round → implementation-plan-review-4.md: REVISE, item 6 RESOLVED, items 1 and 5 PARTIAL, 3 new (legacy-marker promotion, open-detail refresh, PR 1 integration labelling); each stated as a concrete minimal change. ESCALATED TO USER again. |
| arch PR 1a | architect rounds 3-5 + codex review-4/-5 | implementation-plan.md | D8 narrowed to PR 1; D9 split 1a/1b; review-5 confirmed review-4 applied; 3 PR 1a blockers applied (D10) — proceeding to batch |
| batch | opencode lane c08b2581 (team-leader role, route b5757cfa/batch) | batches.md (PR 1a only, 14 batches) | DECOMPOSITION COMPLETE, 0 blockers (41 min, 370 tool calls) |
| implement | codex lanes (backend-developer role) | code + batch-N-report.md | wave 1 (B1, B7, B8) on codex after opencode limit |

## Lane limits (this run)

- **opencode** (family opencode): usage limit confirmed 2026-12-02 17:04 UTC — lane output
  "Free usage limit reached. Connect a provider or subscribe to OpenCode Go…". All three wave-1
  lanes (B1 d378cd36, B7 22dd328f, B8 ada67b46) exited 1 within ~40 s; no files changed.
  Reset: unknown → skip opencode for the rest of this run.
- Fallback (agent-lanes §5, other family same capability): implementation → **codex**
  (confirmed room, weekly 11%). Code-logic review stays **grok** (different family from codex).
| review | grok lane | code-logic-review.md | pending |
| tests | opencode lane | test report | pending |
