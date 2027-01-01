# Task Tracking

Task IDs, the `task.md` carrier, the task folder, the generated registry, and continuation. This
file is the one home for task-ID allocation; other skills link here.

---

## Task ID

`TASK_YYYY_NNN_xxxx` — year, a sequence number zero-padded to at least three digits, and four random
lowercase hex characters (`TASK_2026_110_a1b2`). Older folders without the suffix stay valid.

The **folder name is the canonical ID**. An `id:` field in `task.md` that disagrees is a warning;
never rename a folder to "fix" it.

## New task

1. Create the worktree from `main` with `ptah_git_worktree_add`.
2. Create the task folder only with `ptah_task_create { worktreePath }`.
   If it fails, report the failure and stop. Never run `mkdir` or hand-write `task.md`.
   `ptah_session_start` with `taskFolder` or `taskId` and `orchestration.setState`
   refuse missing or invalid `task.md`.
   Never create task files in the main checkout.
3. After task creation, write `context.md` from the template below.

Never derive the ID from `registry.md` — it is generated and can be stale.

If the user names an existing task folder in chat, use it. Skip allocation.

---

## `task.md` — the carrier

A folder without a valid `task.md` is excluded from the board, the registry and spec harvesting.
Only the frontmatter is machine-read; the body is free markdown.

```markdown
---
id: TASK_YYYY_NNN_xxxx
status: in_progress
type: FEATURE
title: Short imperative title
description: >-
  One-line card summary. ALWAYS this block-scalar form.
depends_on: []
created: 2026-07-14T10:00:00.000Z
updated: 2026-07-14T10:00:00.000Z
---

## Description

Task description shown in the card detail.
```

| Field                | Required    | Rule                                                                                                             |
| -------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `status`             | yes         | `backlog` \| `in_progress` \| `in_review` \| `blocked` \| `done` \| `cancelled`. Invalid ⇒ folder excluded       |
| `title`              | yes         | Non-empty. Use a `>-` block scalar when it contains a colon                                                      |
| `id`                 | recommended | Folder name wins on mismatch                                                                                     |
| `type`               | optional    | `FEATURE` \| `BUGFIX` \| `REFACTORING` \| `DOCUMENTATION` \| `RESEARCH` \| `DEVOPS` \| `SAAS_INIT` \| `CREATIVE` |
| `description`        | optional    | **Always a `>-` block scalar**                                                                                   |
| `depends_on`         | optional    | Array of task IDs                                                                                                |
| `executor`           | optional    | Lane hint                                                                                                        |
| `assignee`, `claim`  | reserved    |                                                                                                                  |
| `created`, `updated` | optional    | ISO 8601; `updated` refreshes on status change                                                                   |

**Why the block scalar**: a plain YAML scalar ends at the first colon-space, so a description that
quotes code (`a ? b : c`, `{"field": null}`) makes the whole frontmatter unparseable and the task
disappears from the board. A `>-` block survives colons, braces, quotes and apostrophes unescaped.

**Changing status**: `Edit` exactly the `status:` line. Never rewrite the carrier with `Write`, and
never track status in any other file.

After the task PR opens, set `status: in_review` when the task has one pull request. A task with
a phase table follows [Phase table](#phase-table) instead.
A confirmed reviewed merge sets `status: done`
and starts host close-out in the background. The durable close-out journal records memory curation,
learning, and cleanup outcomes for retry, and when `ptah.agentSessions.autoClearFinished` is
enabled, close-out closes linked child sessions with `ptah_session_close` and reports closed and
skipped sessions in the close-out run status. Close child sessions with `ptah_session_close` after
the PR merges and close-out runs (`ptah_session_stop` ends the child and keeps its finished record and
tab). A PR closed without merging leaves the status unchanged.

## Phase table

A task that plans more than one pull request keeps a phase table in its `context.md`, written at
the planning step. It has one form, because the PR check reads only this form:

```text
| Phase | PR | State | Batches |
|---|---|---|---|
| PR 1 | #12 | merged | 3 |
| PR 2 | - | not started | 5 |
```

Outer pipes, one row per line, four cells in every row, a blank line after the table, and not in a
quote or a list. A row is closed when its State is `merged`, `cancelled` or `dropped`; any other
state is open (use `not started`, `in progress` or `in review`).

The check finds a phase table by its separator row: a line with pipes, then a separator row, with a
column that has the word phase and a column that starts with PR or pull request. Such a table in
another shape, a row with the wrong number of cells, a missing separator below the canonical
header, and text right below the table fail the check. Any table with both columns counts, also a
list of related PRs that has a phase column (give that column another name). A table with no phase
column is not a phase table. The check does not know code fences, so a phase table in a
fence counts: do not put an example phase table in `context.md`; link to this section instead.

The task stays `in_progress` while any row is open, whatever the number of PRs. An installed app
that contains the phase hold reads the phase table in the `context.md` of the open workspace: while
a row is open or the table is unreadable, its reconcile scan holds the task back and
`ptah_task_close_out` refuses it (`open-phases` or `phases-unreadable`). An older installed app
does not hold anything, and the task board does not read the table yet: it still shows a task with
a merged PR as `done`. So the steps below apply in every case:

1. A program task must have no session link when a PR from a linked branch merges. The phase hold
   protects a task only in an app that contains it and only for a table that is in the open
   workspace; an older app, or a table that is missing or not yet there, protects nothing. An
   agent cannot keep the task unlinked: creating it in the session's worktree links it, and so
   does every later edit of a file in its task folder. So the user removes the link in the session
   organization editor after the first edit and before any PR from a linked branch merges. The
   removal holds for that session: the automatic rules do not link it to the task again, but an
   explicit link lifts it, and another session that edits the task folder needs its own removal.
   Agents have no tool that removes a link.
2. Each PR is delivered by its own child task (`parent:` the program task), which is set to
   `in_review` when its PR opens, as for any one-PR task. A child task links to the program
   table and does not copy it: a copy with open rows of other phases would fail the check.
3. A commit subject or PR title cites the child task ID, never the program ID. The board reads a
   cited ID in an implementation subject or PR title as the end of that task, so a program ID there
   shows the program as `done`. An ID in the body is weak evidence and is safe. Program-task edits
   use a `docs(task-specs): ...` subject, which the board reads as status bookkeeping.
4. The session that merges a PR marks its row `merged` in the next change to the program task.
5. After the last phase PR merges, a small bookkeeping docs PR marks the last row `merged` and
   sets the program task to `in_review`. It is not a phase row. After it merges, update local
   `main` (the call reads the status from the open workspace root), then call
   `ptah_task_close_out { taskId, workspaceRoot, branch, prNumber }`. The program task has no
   link, so the call needs the docs PR `branch` as merge evidence; `prNumber` is a cross-check.
   Check the run with `ptah_task_close_out_status { runId }` until it is complete.

## Close-out

Manual entry/retry is `ptah_task_close_out { taskId, workspaceRoot }` for a task with a merged PR
(status `in_progress`, `in_review` or `done`; a task with no session link needs `in_review` or
`done`, and `branch` as merge evidence, `prNumber` as a cross-check); inspect its run with
`ptah_task_close_out_status { runId }`. Skill-trajectory harvest
no longer runs on Stop: it is the close-out learning step, or call `skillSynthesis:harvestSpecs`
explicitly. An agent cleaning up a completed task calls
`ptah_task_cleanup_completed { runId, taskId, workspaceRoot }`, which retries the journaled cleanup
steps and returns `pending-user-approval` when approval is missing. A dirty or unmerged
worktree returns `refused` with the reason; dependency failures return `retryable-failure`.

## `context.md` template

```markdown
# Task Context - TASK_[ID]

## User Request

[Exact user request text]

## Task Type

[FEATURE | BUGFIX | REFACTORING | DOCUMENTATION | RESEARCH | DEVOPS | SAAS_INIT | CREATIVE]

## Complexity

[Simple | Medium | Complex]

## Strategy

[Strategy and depth]

## CLI Lanes

[Gate 0.1 outcome — see lane-assignment.md]

## Conversation Summary

[Key decisions and clarifications]
```

---

## Folder layout

```
.ptah/specs/
  registry.md                      GENERATED — never hand-edit
  TASK_[ID]/
    task.md                        carrier (first)
    context.md                     user intent, strategy, lane roster, approval mode
    decisions.md                   orchestrator — audit log of every agent decision (checkpoints.md § Decision log)
    task-description.md            plan
    research-report.md             research
    parity-inventory.md            plan (`architecture` inventory-only in flows without `plan`; see SKILL.md)
    design-spec.md                 design
    prototype/                     design (README.md, screenshots/) — Gate 1.7
    implementation-plan.md         architecture
    task-description-review.md     document reviews (other execution side than the author);
    design-spec-review.md          each records author, reviewer, revision, rounds, verdict
    implementation-plan-review.md
    batches.md                     batch (former filename tasks.md is still read)
    test-report.md                 tests
    code-style-review.md           review
    code-logic-review.md           review
    visual-review.md               visual-review
    screenshots/                   visual-review evidence
    completion-report.md             completion
    future-enhancements.md         research (after-QA modernization scan)
```

`registry.md` is derived from each folder's `task.md` and carries a `GENERATED — DO NOT HAND-EDIT`
header. If it disagrees with a carrier, the carrier is right; regenerate.

---

## Continuation

Read `task.md` for status and `Glob` the folder. First check the document reviews and user gates the
selected flow requires, in order (1, 1.7, 2), and resume the earliest unfinished one — a review or
approval applies only to the artifact revision it names, and a document-review file never matches
the `review`/`tests`/`visual-review` row. Before the next phase, complete any required inventory and design steps in
[SKILL.md](../SKILL.md#task-folder). Otherwise the furthest row that matches decides:

| Present                                                                                           | Next action                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| missing or invalid `task.md`                                                                      | Stop and report the invalid folder for repair.                                                                                                                                                                                                                                         |
| `task.md` / `context.md` only                                                                     | Follow the strategy in `context.md`: BUGFIX → research if research is planned, otherwise `batch` (decomposition, plan-free); REFACTORING → architecture; other types → their recorded first phase. Complete required inventory/design before implementation planning or decomposition. |
| `task-description.md`                                                                             | Resume `document-review` and Gate 1 for the current revision; continue only after the recorded gate decision (user, or cross-side reviewer in `lane-review` mode)                                                                                                                      |
| `research-report.md` (no later artifact)                                                          | Follow the strategy in `context.md`: BUGFIX → `batch` (decomposition, plan-free); FEATURE → architecture; other types → their recorded next phase. Complete required inventory/design first.                                                                                           |
| `parity-inventory.md` (no later artifact)                                                         | Run any planned research first, then resume required designer → prototype → document review → Gate 1.7, then the next phase recorded in `context.md`; without a design phase, continue the recorded flow (BUGFIX → `batch` (decomposition, plan-free)).                                |
| `design-spec.md` + `prototype/`                                                                   | Resume `document-review` and Gate 1.7 for the current revision; after approval, select the next phase from the task type/strategy recorded in `context.md` (CREATIVE → docs; BUGFIX → batch (decomposition); flows with architecture → architecture)                                   |
| `implementation-plan.md`                                                                          | Resume `document-review` and Gate 2 for the current revision; then `batch` (decomposition)                                                                                                                                                                                             |
| `batches.md`, a batch not COMPLETE                                                                | resume `implement` for the next incomplete batch, then orchestrator acceptance (Mode 2)                                                                                                                                                                                                |
| `batches.md`, every batch COMPLETE                                                                | Run required `review` and `tests` (QA), then `completion`, Gate 3 and the after-QA `research` modernization scan where the flow calls for it                                                                                                                                           |
| QA reports (`test-report.md`, `code-style-review.md`, `code-logic-review.md`, `visual-review.md`) | After the document gates and batch work: continue the chosen `review`, `tests` or `visual-review` phase, or finish                                                                                                                                                                     |
| `completion-report.md` (no future-enhancements.md)                                                | Present Gate 3; run after-QA `research` modernization scan when the selected flow calls for it                                                                                                                                                                                         |
| `future-enhancements.md`                                                                          | Workflow complete after QA modernization research                                                                                                                                                                                                                                      |

## Status vocabularies

Word tokens only, no symbols.

- **Task status** (`task.md`): the six values above.
- **Batch and task status** (`batches.md`, written by batch): `PENDING`, `IN_PROGRESS`,
  `IMPLEMENTED`, `COMPLETE`, `FAILED`. Example heading: `## Batch 1: Backend — COMPLETE`.

Every path given to an agent is absolute.
