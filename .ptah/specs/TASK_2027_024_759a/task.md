---
id: TASK_2027_024_759a
status: in_review
type: BUGFIX
title: Make the Pi worker command stop spec independent of runner speed
depends_on: []
created: '2027-01-01T02:07:35.763Z'
updated: '2027-01-01T03:18:00.748Z'
description: >-
  The spec for stopping a running command after a transport failure waits by
  time. Wait for the observable event instead.
estimate: S
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

The spec for stopping a running command after a transport failure waits by time. Wait for the observable event instead.

Full context, plan and discussion live in [./context.md](./context.md).
