# Requirements - TASK_2026_2385_27d7

## Context

Ptah has the parts of a learning loop, but the loop has never produced output. A merged task PR
should start a close-out run. The run curates memory, harvests the task folder (the `learning`
step) and evaluates cleanup. The harvest should write skill and agent grades. Lane outcome rows
should feed lane-routing scores. Live data from the user's Electron build
(`C:\Users\<user>\.ptah\state\ptah.sqlite`, 2026-12-02) shows nothing reaching the end:
`skill_task_grades` has 0 rows ever, no `skill_invocation_events` row is reconciled, every
`learning` step of the 15 close-out runs failed with `no-carrier` (each at the 5-attempt cap),
and no close-out run was created after 2026-12-01 17:38, although PRs #1600 and #1607 merged
later. A manual Harvest (`skillSynthesis:harvestSpecs`,
`libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:1189`) reported
`scanned 461, harvested 146, pending 315`. It also logged 60 `invalid or missing terminal
verdict` warnings. The button showed the user nothing that proved the loop worked, and the
Electron skills scorecard shows no grades.

The user asked for the full loop (decisions.md D2). The four known breaks get fixed. Each
harvested task also writes curated memories (review findings, lessons, decisions). Per-lane
review verdicts feed lane-routing scores. The close-out store is the source of "done", and
`task.md` is never rewritten (D3, matching CLAUDE.md).

### Verified causes (plan-phase investigation, read-only)

1. **Carrier status (confirmed).** `extractSpec` sets `completed` only for carrier status
   `done|cancelled` (`libs/backend/skill-synthesis/src/lib/spec-extractor.ts:309-310`).
   `harvestTask` returns `not-completed` otherwise (`spec-harvester.service.ts:235`), and
   `taskVerdict` returns null for anything but done/cancelled (`spec-extractor.ts:176-189`).
   Merged tasks keep `in_review`, so they stay "pending" for good.
2. **Learning timing (confirmed, refined).** The `learning` step harvests
   `request.mainRoot/.ptah/specs/<taskId>`
   (`libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:166-179`). At merge
   time, local `main` usually does not have the folder yet, so the result is `no-carrier`. The
   step is retried automatically, but only up to 5 attempts (`task-close-out.service.ts:242`).
   The code confirms the main-root read, the 5-attempt cap and scan eligibility after failure.
   The evidence does not timestamp the folder's arrival in local `main` against each attempt,
   so "all 5 attempts ran before the folder arrived" is the likely, not the proven, sequence.
   A failed `learning` step also keeps the run "incomplete", so every later scan
   reconciles it again (`apps/ptah-electron/src/activation/task-end-hook.activation.ts:108-113`).
   That feeds break 3.
3. **Identity conflict (candidate causes).** `getOrCreateCloseOut` throws when a stored row with
   the same (repo, task, PR) key differs in prUrl, mainRoot, worktreePath or branch
   (`libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:162-182`). Rows of
   different repositories have different keys and never conflict with each other. The PR
   status port (`apps/ptah-electron/src/di/task-end-hook-composition.ts:448-470`) returns a PR
   only when its `headRefName` equals the requested branch and its URL is non-empty, and
   reports `merged` only for base `main`. That narrows, but does not rule out, URL or branch
   drift: the requested branch itself comes from the scan's choice of worktree. Supported
   candidates are: (a) **mainRoot spelling** — every stored row has
   `main_root = 'c:\projects\PtahCode'` (lower-case drive), while the workspace folder reaches
   the scan as `C:\projects\PtahCode` (116 log lines) and is passed unnormalized as
   `mainRoot: root` (`task-end-hook.activation.ts:125`); (b) **session-derived worktree** —
   the scan takes worktreePath (and so the branch) from the first linked session's organization
   row and otherwise from the stored run (`task-end-hook.activation.ts:114-118`), so a task
   linked to sessions in two worktrees (TASK_2026_2336, 2375 in live data) can resolve
   differently from pass to pass; (c) a workspace folder that is itself a worktree (ten
   worktree roots appear in `session_organization`). The recorded evidence does not tie the
   first conflicting row of each pass to the tasks behind PRs #1600 and #1607; criterion 1.8
   makes that diagnosis observable. **Aggravating (confirmed):** the scan loop has no per-task
   error isolation (`task-end-hook.activation.ts:99-133`). The first conflict aborts the whole
   pass for that root ("Task PR reconcile failed", 174 log hits today), so tasks later in the
   listing are not reconciled in that pass.
4. **Attribution yields nothing (confirmed, wider than stated).** Live data shows that even a
   task with a done verdict would get almost no grades:
   - Role attribution reads lane rows only with `executor_kind = 'subagent'`
     (`skill-task-grade.store.ts:241`). CLI (379) and ptah-cli (36) rows never become role
     subjects. Phase attribution accepts every executor kind (`:250-262`), but no CLI or
     ptah-cli row has `phase_kind` (0 of 415).
   - Every attribution query keeps only rows whose `workspace_root` normalizes to the main
     root (`:234, :242, :260`). 364 of 379 CLI rows, all 36 ptah-cli rows and 121 of 184
     subagent rows were recorded with a `.claude-worktrees\...` root, so they are dropped.
   - Agent and role subjects require a `skill_registry` row of kind `agent` (`:223-226,
     :239-240`). The live registry has 0 agent rows (13 skill, 5 command), so all 160
     `subagent` invocation events and all role lane rows are excluded.
   - No `tool-use` (Skill tool) invocation event exists in the live DB (subagent 160,
     slash-command 15). The trigger records one on `PostToolUse` of `Skill` only when skill
     invocation telemetry is enabled, the payload has a session id and a slug can be extracted
     (`libs/backend/skill-synthesis/src/lib/triggers/skill-trigger.service.ts:94-106`). Skill
     subjects therefore never get a grade. CLI lane completion always records
     `skillsLoaded: null`
     (`libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:191-205`).
   - The scorecard reads the aggregates for the requested slugs in the current workspace
     (`libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:1111-1129`,
     `libs/backend/skill-synthesis/src/lib/skill-scorecard.service.ts:53-84`), so grades
     written under another root or slug never show there.
5. **Review verdict parsing (confirmed).** A review file whose text does not match the
   verdict line or section patterns (`spec-extractor.ts:141-147`) gets the diagnostic
   `invalid or missing terminal verdict` (`:337`). That file then gives no grade.
   `terminalVerdict` maps `revise` and `needs_revision` to `fail` (`:105`).
6. **Router learns nothing (cause found, budget owner not isolated).** At Gate 0.1 the model
   listing and the matrix load both run inside one routing deadline
   (`libs/backend/lane-routing/src/lib/pipeline/gather.ts:663-697`). The production log
   confirms that deadline fired ("capability matrix load timed out", 14:26:48). On a timeout,
   the fallback itself emits both `matrix-invalid: capability-matrix.json (timeout)` and
   `outcomes-unavailable` and a neutral score (`gather.ts:715-729`), so every lane scores the
   neutral 50. The evidence does not show which of the two operations used up the budget, nor
   whether the outcome reader also failed. Outside a timeout, local derivation uses outcome
   rows (`libs/backend/lane-routing/src/lib/matrix/local-derivation.ts`). Only 2 of 599 rows
   carry a `final_review`, so review verdicts barely reach the scores.
7. **Memory feed (gap confirmed).** The close-out `memory` step curates linked *sessions*
   through `MemoryTriggerService.curateSessionForTaskEnd`
   (`apps/ptah-electron/src/di/task-end-hook-composition.ts:225-241`). No path turns a task's
   review artifacts into memories.

## Classification

- Type: FEATURE. The fixes repair a shipped loop, but the user chose the "Full loop" scope,
  which adds two feeds that do not exist today (task-level memories, review verdicts into
  routing).
- Estimate: XL. The work spans 6 libraries (task-end-hook, skill-synthesis, lane-outcomes,
  lane-routing, memory-curator, rpc-handlers), the Electron composition and activation, one
  renderer surface and a backfill over existing data. The user expects 2-3 PRs.
- Priority: not defined here. The repository defines no priority scale.

## Scope

In scope:

- Close-out trigger reliability: per-task isolation of the reconcile scan, a stable close-out
  identity across passes, observable conflict diagnostics, and a learning step that succeeds
  once the merged folder is available.
- Done source: a task counts as completed for harvest when the close-out store holds a
  record for this repository with its PR merged. Legacy `done`/`cancelled` carriers keep
  today's handling when no such record exists. Completion, task verdict (grading) and
  invocation-event reconciliation are separate outcomes with their own conditions (section 3).
  The carrier is never rewritten.
- Harvest correctness: review-verdict parsing for the review files the workflow actually
  writes. Attribution across the task's worktree roots of the same repository. Agent subjects
  that do not depend on a registry row of kind `agent`.
- CLI-lane attribution: CLI and ptah-cli lane runs of a task get role grades, and phase grades
  where phase data exists (absorbs TASK_2026_720_6f98 item 2). Declared CLI skills are in
  scope only as far as they feed the skills scorecard (5.4).
- REVISE handling where needed: a REVISE verdict must not count as a terminal fail of the
  task. This absorbs TASK_2026_720_6f98 item 3 only as far as requirement 4.5 needs it.
- Memory feed: curated task-level memories from review findings, lessons and decisions.
- Router feed: per-lane review verdicts from harvested tasks reach lane-routing scores, and
  the Gate 0.1 matrix load stops collapsing to the neutral prior when only the listing is slow.
- Observability: the Harvest result, the close-out status and the Electron skills scorecard
  show what each feed wrote.
- Backfill: merged tasks with `in_review` carriers get a repository-scoped close-out record
  and are graded once.

Out of scope:

- TASK_2026_720_6f98 item 1 (lane reports, escalations, user corrections, AskUserQuestion
  answers into scoring). That is a separate signal source and stays in TASK_2026_720.
- TASK_2026_720_6f98 item 4 (frozen `skill_session_verdicts` and vestigial registry
  fields). Removal needs user approval and does not affect this loop.
- TASK_2026_661_6b5f Use/Lift research. This task does not add data solely for it; any CLI
  skill data it gains comes from 5.4, which exists for the scorecard.
- Rewriting `task.md` to `done` on merge. The user rejected it (D3).
- Worktree and branch removal behaviour of close-out (`worktree` and `branch` steps). The
  opt-in rule is unchanged; 2.6 only orders it after learning has read a sole carrier copy.
- VS Code host parity. Electron comes first (CLAUDE.md). The VS Code host must still compile
  and must not regress.
- Recovering task folders already deleted from `main` (commit `61a5189282` "chore: delete
  finished tasks"). They are counted as unrecoverable (see 8.3). Reading git history is a
  possible follow-up.

## Requirements

### 1. Close-out trigger reliability

Requirement: the Electron host starts exactly one close-out run per merged task PR and keeps
it running to completion, whatever form the workspace path takes and whichever session or
worktree links the task.

Acceptance criteria:

1. When a task's PR is merged and the workspace folder path differs from the stored run only
   in drive-letter case, separator style or trailing separator, the system shall reuse the
   existing close-out run and shall not log `close-out identity conflict`.
2. When the same merged task is reconciled from the main checkout and from a worktree folder
   that is open as a workspace folder, the system shall resolve both to the same close-out run
   with the main checkout's root as `mainRoot`.
3. When a merged task's linked sessions point to more than one worktree, the system shall keep
   the identity recorded first for that (task, PR). The scan shall not alternate between
   identities.
4. When reconciling one task throws for any reason, the system shall log that task's id and
   the failure class once, and shall continue with the remaining tasks of the same pass.
5. When PRs #1600 and #1607 (or any merged task PR whose task folder has a valid carrier and a
   trustworthy PR association, 1.7) are scanned after the fix, the system shall create a
   close-out run for each within one scan pass.
6. When two repositories hold the same task id or PR number, the system shall keep one
   independent close-out run per repository and shall report no conflict. When a genuine
   disagreement remains within one repository key (the same repository, task and PR with a
   different stored identity that normalization does not reconcile), the system shall record
   it as a visible run or step state with a reason. A stack trace on every scan is not
   acceptable. The log shall carry at most one warning per task per app session.
7. When a task in `in_review` has no linked session (the `no-session-link` skip,
   `task-end-hook.activation.ts:114-131`), the automatic scan and the existing PR poll shall
   still cover it when task-specific evidence supports exactly one PR for that task. Finding
   the task folder in a worktree and a PR that passes the existing merge check (head branch
   equal, URL present, base `main`) is not enough on its own: a branch can inherit the folder
   from its base, and the PR status port receives no task id
   (`task-end-hook-composition.ts:448-470`, `task-pr-reconciler.service.ts:74-87`). The evidence
   shall tie the PR to this task (one candidate is that the PR's own changes add or modify
   that task's folder). The architect chooses the mechanism. Cases:
   a. When the only candidate is an unrelated merged PR whose worktree inherited the task
      folder, the system shall create no close-out store record and start no close-out run,
      and shall count the task under `no-pr-association`.
   b. When more than one candidate PR is supported for the task (ambiguous), the system shall
      do the same as in (a).
   c. When exactly one PR is supported by task-specific evidence, close-out shall start
      without a manual action.
   The manual `ptah_task_close_out` tool shall still work. Skips shall be counted in the scan
   summary instead of one info line per task per pass.
8. When an identity conflict is detected in the scan or the PR poll, the diagnostic shall name
   the task id, the PR number and which identity fields differ (prUrl, mainRoot, worktreePath,
   branch) with stored and incoming values, so the cause of a given conflict can be read from
   one log line or the run state.

### 2. Learning step readiness and retry

Requirement: the close-out `learning` step harvests the task once its merged folder is
readable, even when local `main` has not caught up at merge time, and never learns from
unmerged content.

Acceptance criteria:

1. When the task folder is not in local `main` at merge time but a copy exists in the task
   worktree recorded on the run, the system shall use that copy only when its learning-relevant
   artifacts match the merged artifact (the task folder as merged by the PR). The same match
   applies to any copy the step selects, including a readable but stale local `main`
   checkout. Grades shall be keyed to the main workspace.
2. When no readable task folder exists anywhere, or the only readable copy is stale or locally
   modified relative to the merged artifact, the system shall record the step with a waiting
   state or reason (for example `awaiting-carrier`, `awaiting-merged-carrier`), not `failed`,
   and shall write no learning outputs from that copy. The step shall not use up the 5-attempt
   cap within one hour.
3. When the merged folder later becomes readable (after a fetch and merge to local `main`, or a
   matching worktree copy), the next scan, PR poll or startup shall run the step again and
   shall finish it with `ok`.
4. When a run's `learning` step already failed with `no-carrier` at the attempt cap (the 15
   live runs), the system shall make that step eligible again without a manual action, once.
5. When the harvest dependency (skill-synthesis service) is not registered, the step shall
   record `dependency-failed`. Close-out shall still go on to the cleanup steps.
6. When the carrier exists but is malformed (unparseable frontmatter), the step shall record a
   reason distinct from `no-carrier` (for example `invalid-carrier`) and shall retry when the
   carrier changes.
7. When the opt-in worktree removal is enabled and the task worktree is the only location that
   holds the merged carrier, the system shall not remove that worktree until the `learning`
   step has reached a terminal state (`ok`, or a terminal reason after its bounded wait). The
   same applies when the merge is detected after startup by the existing PR poll
   (`task-pr-reconciler.service.ts:59-72,124-151`). With the opt-in off, cleanup is unchanged.

### 3. Completion, grading and reconciliation

Requirement: the harvester reads "done" from the close-out store (D3), keeps legacy carrier
handling, and writes grades and reconciliations only when the evidence they need exists.

Acceptance criteria (completion):

1. When the close-out store holds a record for this repository whose PR is merged, the
   harvester (close-out step, Harvest button and backfill) shall treat the task as completed,
   whatever the carrier status (`in_review`, `in_progress`, `done`, `cancelled`). When the
   carrier says `cancelled`, the result shall note `carrier-cancelled-but-merged`.
2. When no merged store record exists and the carrier says `done` or `cancelled`, the current
   behaviour stays: completed, and `cancelled` keeps the `failed` task verdict.
3. When neither the carrier nor a merged store record marks the task finished (including a
   store record whose PR is open or closed-unmerged), the task shall stay pending and nothing
   shall be written for it.
4. When the close-out store cannot be read (for example SQLite unavailable), the harvester
   shall fall back to carrier status alone. The result shall say that the store was
   unavailable.
5. When any harvest path runs, the system shall leave every `task.md` byte-identical. The
   harvest marker `.harvested.json` stays as it is today.

Acceptance criteria (grading, for a completed task without a `cancelled`-only verdict):

6. When the task has no work review file, the system shall write no task-verdict grade and
   shall report `no-verdict`. A legacy `done` carrier without a merged store record keeps
   today's verdict rule.
7. When the only work review verdicts are REVISE, the system shall write no terminal grade and
   shall report `revise-only`.
8. When a later valid approval follows a REVISE in the same review chronology, the task verdict
   shall be pass (4.5).
9. When the latest verdicts of different work reviews disagree, the system shall not write a
   pass. A valid final rejection among the latest verdicts makes the task verdict fail. When
   the equal-latest verdicts include an approval and a REVISE but no valid final rejection,
   the task verdict shall stay unresolved and shall be reported as `conflicting-verdicts`.

Acceptance criteria (reconciliation):

10. When a completed task has a task verdict, its invocation events from linked sessions shall
    be reconciled with it, including events recorded under a worktree root of the same
    repository (the reconciliation root filter in
    `libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.ts:196-219` today
    keeps only the main root).
11. When a completed task has no task verdict (6, 7, or the unresolved case of 9), its
    invocation events shall stay
    unreconciled and shall be counted under that reason, so a later verdict can reconcile them.

### 4. Harvest correctness (review verdicts and attribution)

Requirement: a completed task produces grades from the review artifacts and lane runs it
actually has.

Acceptance criteria:

1. When the parser is given fixtures that represent each verdict form the workflow writes —
   at least a markdown verdict line, a markdown verdict section and a JSON verdict field, each
   for approve, reject and REVISE — it shall extract the verdict and classify REVISE as
   non-terminal and approve/reject as terminal. Fixtures shall also cover: a missing verdict, a
   malformed verdict value, a review whose task id names another task (ignored with a
   diagnostic), and a planning-document review (for example `task-description-review.md`),
   which shall not count as a work-review verdict. The architect derives the forms from the
   60 local files that drew warnings. The warning count on the local corpus is reported but is
   not the pass condition.
2. When a review file has no verdict or a malformed one, the system shall keep the existing
   single bounded diagnostic without file content (`spec-extractor.spec.ts:379-386`). The
   diagnostics shall appear once in the Harvest result summary with a count, not as one
   warning per file per run, and the file shall count as a diagnostic, never as a parsed
   verdict.
3. When lane rows or invocation events of a task were recorded with a worktree root of the
   same repository, the system shall attribute them to the task's main workspace. Rows from a
   different repository shall stay excluded.
4. When a subagent role (for example `backend-developer`) ran for the task, the system shall
   produce a role grade even if `skill_registry` holds no `agent` row for it, and that grade
   shall show in the skills scorecard (8.6). Only real subagent or lane roles become subjects.
   Free text does not.
5. When the latest work review of a task says REVISE and a later review passes, the task
   verdict shall come from the later review. REVISE alone shall not be stored as a terminal
   task `fail`. Whether REVISE is kept as a distinct grade value is the architect's call
   (TASK_2026_720 item 3).
6. When the Skill tool is used in a session linked to the task, with skill invocation
   telemetry enabled and a session id and slug present, the system shall record a skill
   invocation event and shall grade that skill. When telemetry is opted out, or the session id
   or slug is missing, no event is recorded and the Harvest summary shall count the skip by
   reason. Today no `tool-use` event exists in live data: the architect confirms why before the
   requirement is closed.
7. When the same task is harvested twice with unchanged artifacts and attributions, the
   second run shall write no new grade rows and shall report `already-harvested`.

### 5. CLI-lane attribution

Requirement: CLI and ptah-cli lanes of a task are graded like subagents (absorbs
TASK_2026_720 item 2), and the grades reach the skills scorecard.

Acceptance criteria:

1. When a CLI or ptah-cli lane outcome row has the task's id, a role and a verdict source
   (its `final_review` or a review matched under 5.3), the harvest shall write a role grade
   with `executor_kind` `cli` or `ptah-cli` for that role.
2. When such a row has no `phase_kind` today, the system shall derive or record the phase for
   new rows (for example from the lane's `taskKind`), so phase grades cover new CLI lanes. The
   derivation rule is the architect's call. Historical CLI and ptah-cli rows without
   `phase_kind` shall still get role grades under 5.1. Their phase grades shall be skipped and
   counted with the reason `no-phase`.
3. When the lane's own review verdict (`final_review`) is missing, the grade shall come from
   the task review artifacts that name that lane's run, session or batch. Without a match, no
   grade is written for that lane (no guessing). This stricter match applies to the new CLI
   and ptah-cli evidence path only. The existing subagent batch and review fallbacks
   (`spec-harvester.service.ts:312-336`) keep today's behaviour.
4. When a CLI lane is launched with skills declared, the outcome row shall record them as
   declared skills, distinct from observed use. A declared skill shall produce a skill grade
   only when the run also has a role grade under 5.1, and the scorecard shall label that
   grade as declared evidence. Rows without declared skills (all historical CLI rows today)
   shall be skipped for skill grades and counted with the reason `no-skill-evidence`.

### 6. Memory feed from harvested tasks

Requirement: each harvested task contributes curated, searchable memories of its review
findings, lessons and decisions. Session curation stays as it is.

Acceptance criteria:

1. When a task is harvested with review findings, the system shall write curated memories
   scoped to the task's main workspace. Each memory names the task id and its source file,
   and the set is searchable with `ptah_memory_search`. Examples: a defect class found in
   review, a decision recorded in `decisions.md`, a lesson from a failed batch.
2. When the same task is harvested again with unchanged artifacts, the system shall write no
   new or duplicate memories.
3. When the artifacts change, the system shall update or replace that task's memories rather
   than add a second copy.
4. When a review or decision artifact contains secrets or tokens (as the existing memory
   pipeline defines them), the memory text shall not contain them.
5. When the memory engine is unavailable or curation fails or stalls, the harvest shall still
   write grades and shall report the memory feed as `skipped`, `failed` or `stalled` with a
   reason. The feed shall stay eligible for retry under 8.7. The close-out run shall not block
   or fail its other steps.
6. When a task has no review findings, lessons or decisions, the system shall write no
   memory for it and shall report zero.

### 7. Router feed from harvested review verdicts

Requirement: lane-routing scores reflect how each lane's work fared in review, and Gate 0.1
uses the local outcome history instead of the neutral prior.

Acceptance criteria:

1. Given a controlled Electron routing or capability-matrix fixture with seeded outcome rows
   for several lane/model/task-kind cells, when one harvested task holds one valid review
   verdict that matches exactly one lane run (by run, session or batch), the review figures
   used for scoring (review count and review-pass rate) shall change for that run's
   lane/model/task-kind cell by exactly that one verdict, and no other cell shall change.
2. When the same harvest runs twice, or the verdict is already represented by the run's
   `final_review`, the router-visible review evidence shall not change a second time.
3. When `ptah_route_decide` runs at Gate 0.1 with an eligible outcome row seeded for a
   candidate and only the lane catalog listing is slow, the seeded outcome shall contribute to
   that candidate's score within the route deadline (`sampleCount` above 0), and the result
   shall not contain `outcomes-unavailable` or `matrix-invalid: capability-matrix.json
   (timeout)`.
4. When the matrix load itself stalls past its deadline, or the outcome reader is unavailable,
   the system shall keep today's safe fallback (neutral score with a reason). The slow-listing
   case (3), a stalled matrix load and an unavailable reader shall each produce a distinct
   reason, so that "timed out" is not reported as "outcomes unavailable".
5. When usage-limit, auth or timeout failures are present, the PR #954 rule still holds:
   they do not lower a lane's score. Harvested review verdicts for a run stopped by the user
   (`user-stop`) shall stay excluded from review rates, as they are today
   (`local-derivation.ts:45-57,202-229`).
6. When a later valid verdict supersedes an earlier one for the same run, the router-visible
   evidence shall reflect only the latest verdict, counted once.
7. When a review is from another repository, matches no lane run, or matches more than one
   run (ambiguous), it shall have no effect on any router figure, and the harvest result shall
   count it by reason.

### 8. Observability and backfill

Requirement: the user can see, in the Electron app, that the loop ran and what each feed
wrote. Already-merged tasks are processed once.

Acceptance criteria:

1. When the user presses Harvest, the result shown in the Electron UI shall report at least:
   tasks scanned, completed (with how many came from the close-out store), grades written
   (by subject kind and executor kind), events reconciled, memories written, router
   evidence written, pending (valid tasks not yet completed), invalid or skipped folders
   (kept separate from pending, as `skippedFolders` is today), and the count of review files
   without a verdict. When the RPC rejects
   (`skills-synthesis-rpc.handlers.ts:1185-1196`), the UI shall show the failure with its
   message. When only some feeds succeed, the UI shall show each feed's status and reason.
   When a replay finds nothing new, the UI shall say so and show the already-harvested count.
2. When close-out finishes, `ptah_task_close_out_status` and the task's close-out view shall
   show the `learning` step result with the same per-feed counts or a reason.
3. When the backfill runs (on the first startup after the update, or from Harvest), every
   task folder present in local `main` whose PR a lookup shows as merged shall first get a
   close-out store record for this repository (created, or reused when one exists, even when
   no close-out run exists), and only then be harvested once. A PR lookup alone shall not
   qualify a task, and merge discovery is subject to the task-specific association rule of
   1.7. The following lookup rules apply only to tasks still seeking merge discovery (no
   merged store record for this repository): an open or closed-unmerged PR shall leave the
   task pending; a failed lookup shall leave the task pending with the reason
   `pr-lookup-failed` and shall be retried by a later backfill or scan. A fresh lookup shall
   never override a stored completion decision: when a readable merged record for this
   repository exists and the merged folder is verified (2.1), and a fresh PR lookup fails or
   returns another state, the task shall stay completed and its eligible feeds shall run.
   The legacy carrier cases of 3.2 and 3.4 (carrier `done`/`cancelled` without a merged
   record, and carrier-only fallback when the store is unreadable) shall still make the
   task completed, including when the user presses Harvest. A record or PR with the same
   task id or PR number in another repository shall not qualify the task. Known merged store records of this repository
   whose task folder is missing from `main` shall be counted as `unrecoverable` in the result.
   They are not an error. Deleted folders with no store record are not counted.
4. When the backfill runs again, it shall write nothing new (idempotent, see 4.7, 6.2, 7.2).
5. When a feed writes zero rows for a completed task, the result shall name the reason in a
   fixed vocabulary. Examples: `no-attributions`, `no-verdict`, `revise-only`,
   `conflicting-verdicts`, `no-pr-association`, `pr-lookup-failed`,
   `worktree-root-mismatch`, `no-phase`, `no-skill-evidence`, `memory-unavailable`.
6. Given a completed-task fixture in the main workspace with valid skill and role evidence
   for a subagent run, a CLI run and a ptah-cli run, including a real role with no
   `skill_registry` entry, when the task is harvested, the Electron skills scorecard for the
   main workspace shall show the supported grades for each of those subjects and executor
   kinds. Evidence skipped under 5.2, 5.4 or 4.6 shall not appear as a grade.
7. When a memory or router feed write fails or does not resolve within a bound, the feed shall
   be recorded as `failed` or `stalled`, later close-out steps shall proceed, and the feed shall
   stay eligible for a bounded number of retries on the same unchanged inputs (it shall not be
   skipped by the unchanged-input rule of 4.7). Outputs already written shall survive restart
   and shall not be duplicated when close-out, Harvest and backfill overlap. When a task has
   an existing `.harvested.json` marker or an already-complete legacy `learning` step but no
   memory or router outputs, the feeds shall still run once for it. When the retry bound is
   reached, the feed status shall say so.

## Non-functional requirements

- Idempotency: grades, reconciled events, memories and router evidence are keyed so that a
  repeated close-out, Harvest or backfill writes nothing new for unchanged inputs (4.7, 6.2,
  7.2, 8.4). A failed or stalled feed is the exception: it stays retryable (8.7).
- Non-blocking: no feed failure or stall stops the close-out run's later steps, and the
  reconcile scan never stops on one task's error (1.4, 6.5, 8.7). Harvest stays background
  work: it does not hold the chat UI or the app quit.
- Data safety: `task.md` is never written by any harvest or close-out path (3.5). No learning
  output is written from unmerged content (2.1, 2.2). The live DB migrations are additive.
  Close-out does not remove worktrees or branches without the existing opt-in.
- Compatibility: Electron is the priority host and the target of every visual check. The VS
  Code host and the `platform-cli` / `cli-engine` libraries must still compile and pass their
  existing tests.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| --- | --- | --- |
| The user (Ptah owner) | To see the loop work after a merge and after Harvest | Non-zero grades, memories and router samples, shown in the Harvest result, the close-out status and the skills scorecard |
| Orchestrators and the lane router | Routing that uses real outcome and review history | `ptah_route_decide` shows sampleCount above 0 and no false `outcomes-unavailable` |
| Skills scorecard | Grades for skills, subagents and CLI lanes | Scorecard rows for recent tasks, including `cli` and `ptah-cli` executor kinds (8.6) |
| Future sessions (memory search) | Lessons and review findings from past tasks | `ptah_memory_search` returns task-tagged findings |
| TASK_2026_661 research | Grades that exist, and declared CLI skills where 5.4 records them | Use/Lift can be computed over CLI and subagent rows |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Changing identity matching merges runs that are really distinct, or masks a real conflict | MEDIUM | HIGH | Architect defines normalization and canonical-root rules with tests that use the live identity variants (case, worktree root, two-worktree task, two repositories) |
| Backfill writes many memories and grades in one burst and slows the app | MEDIUM | MEDIUM | Architect sets a bounded batch size and background priority; tests lead verifies on a copy of the live DB |
| Loosening the agent-registry gate grades free-text slugs | MEDIUM | MEDIUM | Requirement 4.4 limits subjects to real roles; code-logic review checks the allow-list |
| Review verdicts counted twice in routing (lane `final_review` plus harvested review) | MEDIUM | MEDIUM | Architect picks one channel per verdict and a dedupe key; a test covers it (7.2) |
| Duplicate memories from session curation and task curation | MEDIUM | LOW | Architect defines the dedupe key and the task-memory subject; a test covers it (6.2) |
| Worktree-root attribution pulls rows from another repository that shares a path prefix | LOW | HIGH | Match by repository identity (git common dir / repoId), not by path prefix; code-logic review checks it |
| Learning reads a stale or locally edited worktree copy | MEDIUM | MEDIUM | Provenance match against the merged artifact (2.1, 2.2); a test covers a modified copy |

## Open questions

- Should Harvest also recover folders that were deleted from `main` from git history? This
  task counts them as `unrecoverable` (8.3). Recovering them needs the user's scope decision.
  Owner: user. It does not block design.
- Should REVISE stay a separate grade value in the scorecard (TASK_2026_720 item 3 in full),
  or is "not a terminal fail" (4.5) enough here? Owner: user. It does not block design: the
  architect can choose the minimum.

## Proposed removals (needs user approval)

- None.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Break 3 has candidate causes (mainRoot spelling, session-derived worktree, worktree-as-workspace), confirmed aggravation by missing per-task isolation; 1.8 makes each conflict's cause observable | prUrl or branch drift; mainRoot or worktreePath drift | PR status port `task-end-hook-composition.ts:448-470` narrows but does not exclude branch drift; stored `c:\` vs logged `C:\`; scan loop `task-end-hook.activation.ts:99-133`; no row-to-PR correlation in evidence | Yes |
| Break 4 widened to worktree-root filtering, the empty agent registry and the missing Skill tool events | CLI executor filter only; all four gates | Live counts: 364/379 CLI rows in worktree roots, 0 agent registry rows, 0 `tool-use` events, 0 CLI `phase_kind` | Yes |
| The Gate 0.1 `outcomes-unavailable` reason is emitted by the timeout fallback; which operation used the budget, and whether the reader also failed, stays open, so 7.3/7.4 require distinct reasons | Reader failure; listing timeout; matrix-load timeout | `gather.ts:663-697` (one deadline for both), `:715-729` (fallback emits both reasons); log 14:26:48 | Yes |
| Absorb TASK_2026_720 item 2, and item 3 only as far as 4.5 needs | Absorb all; absorb none | context.md; the 720 carrier | Yes |
| A merged store record wins over any carrier status; legacy `done`/`cancelled` apply only without one | Carrier wins; store wins | D3 (store is the source of done); merged PR is delivered work; `spec-extractor.ts:176-189` legacy rule kept | Yes |
| Latest verdicts that disagree never yield a pass; any valid final rejection makes the task fail | Majority; latest file wins; any rejection fails | A pass grade over an open rejection would mislead routing and the scorecard | Yes |
| No-session-link tasks are covered automatically only when task-specific evidence supports exactly one PR; otherwise no record, no run, counted `no-pr-association`, plus the manual tool | Manual only; automatic on branch merge check; automatic on unique task-specific evidence | User chose the Full loop (D2). The merge check (`task-end-hook-composition.ts:448-470`) is not task-specific: the port gets no task id, and the reconciler stores the supplied task id with the returned PR (`task-pr-reconciler.service.ts:74-87`) | Yes |
| 5.4 kept only as scorecard input, with declared evidence labelled apart from observed use | Drop 5.4; keep for TASK_2026_661 | 0 `tool-use` events and `skillsLoaded: null` for all CLI rows (`lane-outcome-recorder.service.ts:191-205`) leave CLI skills without any scorecard evidence otherwise | Yes |

## Handoff

- Next specialist: software-architect.
- Why: the causes are known and the evidence is local. The open question is the shape: the
  canonical identity across roots, where "done" is read from the close-out store, merged-
  artifact provenance, attribution across worktrees, feed retry state, and the dedupe keys
  for memories and router evidence across 6 libraries.
- Carry into the plan: the eligibility order of section 3 and 8.3 (a merged store record of
  this repository wins and is never overridden by a fresh lookup; without one, legacy
  `done`/`cancelled` carriers and the carrier-only fallback when the store is unreadable
  still complete the task, from every entry point including Harvest), and the task-specific
  unique PR association of 1.7 before any new store record is created.

## Revision log

Round 1 (review `task-description-review.md`, verdict REVISE):

- Blocking 1 (scorecard as acceptance surface): added 8.6 fixture (subagent, CLI, ptah-cli,
  unregistered role); 4.4, 5.1, 5.4 tied to the scorecard; cause 4 cites the scorecard path.
- Blocking 2 (completion vs grading vs reconciliation): section 3 split into three criterion
  groups (3.1-3.11) with store-over-carrier precedence, legacy handling, no review, REVISE-only,
  conflicting verdicts, approval after REVISE, worktree-root reconciliation; Scope updated.
- Blocking 3 (backfill behind store record): 8.3 rewritten (record before harvest, open,
  closed-unmerged, lookup failure and retry, cross-repository, countable `unrecoverable`).
- Blocking 4 (recovery and stalled feeds): added 8.7; 6.5 and the non-functional
  idempotency/non-blocking lines amended.
- Blocking 5 (merged-artifact provenance): 2.1-2.3 amended, 2.6 (malformed carrier) and 2.7
  (opt-in cleanup ordering, poll-detected merges) added; data-safety line amended.
- Blocking 6 (router effect and absence): 7.1-7.4 rewritten around a controlled fixture; 7.6
  (superseding verdict) and 7.7 (cross-repo, unmatched, ambiguous) added.
- Serious, identity diagnosis: cause 3 recited (`task-end-hook-composition.ts:448-470`,
  `sqlite-task-end.store.ts:162-182`), softened to candidate causes; 1.6 amended, 1.8 added;
  Decisions row 1 revised.
- Serious, timing and timeout evidence: causes 2 and 6 qualified; Decisions row 3 revised;
  7.3/7.4 keep the slow-listing case distinct.
- Serious, review parsing: 4.1 replaced by fixture-based criteria, 4.2 amended; 5.3 scoped to
  the new CLI evidence path.
- Serious, manual Harvest failure: 8.1 amended (RPC rejection, partial success, unchanged
  replay, skipped vs pending).
- Serious, scope additions: 5.4 restricted to scorecard input; 5.2 covers historical CLI rows
  (`no-phase`); 1.7 states automatic no-link coverage; Scope, Out of scope and Decisions rows
  7-8 updated.
- Minor, break 4 citation and telemetry: cause 4 cites `lane-outcome-recorder.service.ts:191-205`
  and `skill-trigger.service.ts:94-106`; 4.6 qualified.
- Minor, user-stop exclusion: 7.5 amended.
- Disputed: none.

Round 2 (review `task-description-review-2.md`, verdict REVISE):

- Blocking 1 (fresh lookup vs stored completion): 8.3 scopes the pending and
  `pr-lookup-failed` rules to tasks still seeking merge discovery, adds the case "merged
  record + verified folder + failing lookup stays completed and feeds run", and keeps the
  3.2/3.4 legacy cases for Harvest; Handoff updated.
- Blocking 2 (wrong-PR association): 1.7 requires task-specific evidence of a unique
  task-to-PR association, with cases (a) inherited folder, (b) ambiguous, (c) unique; 8.3
  refers to it; Decisions row 7 revised; 8.5 vocabulary extended.
- Non-blocking, provenance of any copy: 2.1 extends the merged-artifact match to a stale local
  `main`.
- Non-blocking, equal-latest APPROVED + REVISE: 3.9 adds unresolved `conflicting-verdicts`;
  3.11 keeps those events retryable; 8.5 vocabulary extended.
- Non-blocking, legacy eligibility into the plan: Handoff gains a carry-forward bullet.
- Disputed: none.
