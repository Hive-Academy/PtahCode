---
id: TASK_2026_2397_c4d1
status: in_review
type: BUGFIX
title: ptah_task_create with worktreePath always times out in readiness
description: >-
  Every ptah_task_create call with a worktreePath ends with TASK_CREATE_TIMEOUT (phase readiness) after exactly 10 s, so agents allocate task folders by hand.
depends_on: []
created: 2026-12-03T18:30:00.000Z
updated: 2026-12-03T18:30:00.000Z
---

## Description

Every `ptah_task_create` call with a `worktreePath` ends with `TASK_CREATE_TIMEOUT`
(phase `readiness`, outcome `no-claim`) after exactly 10 s. The app log of 2026-12-03 has
7 readiness phases and all 7 timed out (`durationMs` 10000-10001). Three live sessions
reported the same failure. Agents then create the task folder by hand.

## Evidence

- `%APPDATA%/Ptah/logs/Ptah Electron-2026-12-03.log`: `[tasks] task create phase` lines,
  `"phase":"readiness","event":"end",...,"outcome":"timeout"`.
- The readiness step is `ready()` in
  `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  (about lines 827-953). Inside the 10 s deadline it runs `realpath`, a queued
  `git worktree list --porcelain -z`, and `await index.ensureStarted(root)` for the worktree
  root. The comment there says a cold index is not a reason to refuse a write, but the
  deadline race makes it one.
- During the wait the log shows `[task-specs] watcher echoes suppressed` twice a second and
  `Task PR reconcile` work.

## Acceptance

- `ptah_task_create` with the path of a registered worktree returns a task within the
  response budget on a repository with about 2400 task folders and several worktrees.
- A slow or cold task index never fails a create.
- The timeout result, if it still happens, names the step that was slow.
