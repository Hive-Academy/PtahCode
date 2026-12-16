---
id: TASK_2026_2486_1707
status: in_review
type: BUGFIX
title: Exclude .ptah workflow artifacts from review input
depends_on: []
created: 2026-12-16T11:29:12.230Z
updated: 2026-12-16T11:35:00.000Z
description: >-
  Review input drops configured workflow-artifact globs (default .ptah/specs/**
  and .ptah/analysis/**), records the exclusion in coverage notes, and skips the
  lens stages for docs-only pull requests. Fixes GitHub issue #1707.
---

## Description

Fix GitHub issue #1707: task artifacts under `.ptah/` are tracked in git and ship in almost
every PR. The review pipeline read and reasoned over them, and reviews whose diff contains
`.ptah/` paths were Partial in 80 of 93 attempts.

Scope:

1. A configurable exclusion list (default on) removes `.ptah/specs/**` and `.ptah/analysis/**`
   from the diff, the changed-path list and the lens prompt input, and records
   `excluded:workflow-artifacts (N files)` in the run coverage.
2. A PR whose diff is only workflow artifacts is skipped with an explicit
   `skipped: docs-only` status instead of running four lenses.
3. The policy question (must task specs ship inside feature PRs?) and the post-ship
   measurement are recorded in `decisions.md` as deferred.
