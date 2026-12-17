---
id: TASK_2026_2475_1617
title: 'Git status: reconcile overlapping reads and watcher updates per root'
status: in_review
relatesTo: [1602, 1611]
---

# Git status: reconcile overlapping reads and watcher updates per root

Follow-up to issue #1617 (from the Codex review of PR #1611 / issue #1602).

## Scope

1. Moderate: an inactive RPC result can overwrite a newer failure.
2. Moderate: an older failed RPC can clear a newer timeout backoff.
3. Minor: a replaced presentation inherits the active clock
   (`notification.service.ts`).

## Outcome

- Findings 1 and 2 are already resolved on this base by `d130acd367`
  ("order overlapping git status reads per root"): per-root read ownership,
  inactive RPC publication restricted to healthy results and separate
  failure ordering. This task adds regression coverage that pins the
  combined inactive-root case and verifies it fails on the pre-fix service.
- Finding 3 is fixed here: a Git warning whose presentation key changes
  restarts its display clock instead of inheriting the remaining time.
- The host-side observation sequence that the issue's Direction proposes for
  the remaining known limits is out of scope; see `decisions.md`.
