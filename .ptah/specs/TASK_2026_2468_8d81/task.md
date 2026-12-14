---
id: TASK_2026_2468_8d81
status: in_review
type: BUGFIX
title: Fix POST /api/pair 400 after a successful code match
depends_on: []
created: "2026-12-14T11:42:46.785Z"
updated: "2026-12-14T11:42:46.785Z"
description: "POST /api/pair answers 400 rejected after the pairing code matches. Identify which post-exchange re-check (or the AdmissionClosedError path) rejects, add a regression test, fix the root cause and prove it with a real loopback pairing including the Tailscale serve Host header case."
estimate: M
labels:
  - remote-access
relates_to:
  - TASK_2026_2466_f5f4
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

POST /api/pair answers 400 rejected after the pairing code matches. Identify which post-exchange re-check (or the AdmissionClosedError path) rejects, add a regression test, fix the root cause and prove it with a real loopback pairing including the Tailscale serve Host header case.

Full context, plan and discussion live in [./context.md](./context.md).
