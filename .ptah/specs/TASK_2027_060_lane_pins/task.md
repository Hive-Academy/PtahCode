---
id: TASK_2027_060_lane_pins
status: backlog
type: BUGFIX
title: "Lane pins are ignored by ptah_agent_spawn"
depends_on: []
created: "2027-01-02T12:28:45.379868Z"
updated: "2027-01-02T12:28:45.379868Z"
description: >-
  Child sessions cannot pin lanes: ptah_agent_spawn with cli 'codex'/'grok' returns pin-not-user-named
  and routes to at-limit lane instead. Parent pins also ignored. Expected: child inherits parent's
  verified lane choices or never receives at-limit lanes.
estimate: M
labels:
  - lanes
  - routing
  - agent-spawn
  - bug
relates_to: []
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

ptah_agent_spawn ignores explicit pin with pinReason: host returns pin-not-user-named warning and starts wrong CLI; at-limit lanes are never chosen

Full context, plan and discussion live in [./context.md](./context.md).
