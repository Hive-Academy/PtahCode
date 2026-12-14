---
id: TASK_2026_2357_e61c
status: done
type: RESEARCH
title: Reproduce false "user doesn't want" tool cancellation in hosted sessions
description: >-
  Hosted Claude sessions stop after a tool call is cancelled with the canned text
  "The user doesn't want to take this action right now" although no user declined.
  Reproduce it, find whether Claude Code or the Ptah host causes it, then decide a guard.
estimate: M
labels:
  - agent-sdk
  - reliability
relatesTo:
  - TASK_2026_2355_0c89
updated: '2026-12-14T00:00:00.000Z'
---

# Reproduce false tool cancellation in hosted sessions

Prose lives in `context.md`.
