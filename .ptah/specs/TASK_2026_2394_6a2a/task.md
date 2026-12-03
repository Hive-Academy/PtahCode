---
id: TASK_2026_2394_6a2a
status: in_progress
type: BUGFIX
title: Stop false user-denial tool cancellations from halting agents
description: >-
  A tool call cancelled by the host returns the user-denial text with no user denial, and the
  agent stops and waits. Find the host path that produces it and make the agent continue.
depends_on: []
created: 2026-12-03T17:39:32.000Z
updated: 2026-12-03T17:39:32.000Z
---

## Description

Tool calls return "The user doesn't want to take this action right now. STOP..." with no user
denial, often right after a background task notification. Sessions then sit idle.
