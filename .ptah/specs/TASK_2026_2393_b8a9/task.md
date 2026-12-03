---
id: TASK_2026_2393_b8a9
status: in_progress
type: BUGFIX
title: Make agent budget and runtime caps advisory only
description: >-
  Budget, lifetime and runtime caps must only advise a handoff at a milestone. They must never
  deny tools or pause an agent, and must not fire after about 25 requests.
depends_on: []
created: 2026-12-03T16:51:05.000Z
updated: 2026-12-03T16:51:05.000Z
---

## Description

Budget, lifetime and runtime caps for subagents, child sessions and CLI lanes become advisory:
they ask for a handoff at the next task or milestone boundary and never deny tools or pause work.
