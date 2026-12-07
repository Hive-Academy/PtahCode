---
id: TASK_2026_2419_9bd2
status: in_review
type: BUGFIX
title: Fix spurious SEND_TIMEOUT when steering a running subagent
depends_on: []
created: '2026-12-06T19:12:06.563Z'
updated: '2026-12-07T11:33:38.439Z'
description: >-
  subagent:send-message awaited Query.streamInput, which waits for the run to
  end, so a delivered steer was reported as SEND_TIMEOUT
estimate: S
labels:
  - agent-sdk
  - subagent
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

subagent:send-message awaited Query.streamInput, which waits for the run to end, so a delivered steer was reported as SEND_TIMEOUT

Full context, plan and discussion live in [./context.md](./context.md).
