# P2 — Backfill invalid task carriers

Program: TASK_2026_2512_e30c (task carrier hardening). P1 (TASK_2026_2513_69a0, PR #1911) added the gate.
P2 repairs the old task folders so every folder under `.ptah/specs/` has a valid `task.md`.

## Acceptance

`node .ptah/tmp/census.mjs` (uses the real `parseTaskFile`, same as `scripts/check-task-carrier-pr-gate.mjs`)
reports `"failing": 0` for all folders. A folder passes when `parseTaskFile` returns a task and
`frontmatterValid` is true (no validation issues, so no dangling links).

## Rules for the backfill (do not invent history)

- Derive facts only from the files in the folder, `git log -- <folder>` and merged PRs (`gh pr view`
  is allowed read-only; `git log --grep`). Never guess a PR number or a date.
- `status`: one of backlog, in_progress, in_review, blocked, done, cancelled.
  Use `done` only with proof (a merge commit or PR merged, or the folder text says merged/complete and git
  history shows the work on main). Use `in_review` only when the text says a PR is open or in review and no
  merge is found. When evidence is absent or unclear use `backlog` and record that in the ledger.
- `type`: one of FEATURE, BUGFIX, REFACTORING, DOCUMENTATION, RESEARCH, DEVOPS, SAAS_INIT, CREATIVE.
  Pick it from the folder text or branch name. If unclear, omit nothing: use the closest and note it in the ledger.
- `title`: take it from the first heading, brief, or context of the folder. Short, imperative or descriptive.
- `created` / `updated`: ISO timestamps in quotes, from `git log --follow --format=%aI` first and last commit that touches
  the folder (use `git log --format=%aI -- <folder>`). If the folder has no commit, omit both.
- `description`: one line, from the folder text. Quote it in YAML double quotes.
- `id`: must equal the folder name exactly. `depends_on: []` unless the files state a dependency on an existing folder.
- Never write a link (`relates_to`, `depends_on`, `parent`, `duplicates`) to a folder that does not exist.
- Do not edit or delete any other file in a task folder. Exception: a repair of an existing prose file keeps its
  body text unchanged below the new frontmatter.

## Carrier format (copy it exactly)

```
---
id: <folder name>
status: backlog
type: BUGFIX
title: <title>
depends_on: []
created: "2026-11-18T10:00:00.000Z"
updated: "2026-11-18T10:00:00.000Z"
description: "<one line>"
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

<same one-line description>

Full context, plan and discussion live in [./context.md](./context.md).
```

Keep the last line only when `context.md` exists in that folder. Otherwise write: `Task artifacts live in this folder.`
Quote YAML strings that contain a colon, quote or hash. See `.ptah/specs/TASK_2026_2523_d983/task.md` as a real example.

## Ledger

Each lane writes `.ptah/specs/TASK_2026_2523_d983/ledger-<lane>.md`: a table with columns
`folder | action | status | evidence`. `evidence` names the commit, PR, or file line that supports the status, or
`none (conservative default)`.

## Result

- Census before: 621 folders, 109 failing (60 missing task.md, 11 no frontmatter, 1 invalid status,
  36 dangling links, 1 invalid type). The epic census counted 111 on an older snapshot.
- Census after: 0 failing (`node .ptah/tmp/census.mjs`, same `parseTaskFile` as the PR gate).
- 60 carriers created (L1, L2), 13 repaired in place (L3), 36 dangling links removed (L4).
  Ledgers: `ledger-L1.md` to `ledger-L4.md` in this folder.
- `TASK_2026_2279_ffb9/TASK.md` was renamed to `task.md` (a case-insensitive file system cannot hold both).
- Status evidence rule: `done` only with a merged PR; unclear folders are `backlog`.
