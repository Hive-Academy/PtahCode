---
id: TASK_2026_2428_322d
status: in_progress
type: REFACTORING
title: Redesign provider auth env scoping without global process.env writes
depends_on: []
created: '2026-12-07T20:20:12.041Z'
updated: '2026-12-07T20:23:00.838Z'
description: >-
  Issue #1715: provider auth/routing env leaks via global process.env; redesign
  into immutable per-session/per-lane resolved env
estimate: L
labels:
  - auth
  - provider
  - env
  - security
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

Issue #1715: provider auth/routing env leaks via global process.env; redesign into immutable per-session/per-lane resolved env

Full context, plan and discussion live in [./context.md](./context.md).
