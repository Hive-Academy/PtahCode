---
id: TASK_2026_2663_ad29
status: backlog
type: BUGFIX
title: Deny git write commands to unattended lanes even with a broad allowlist entry
depends_on: []
created: "2026-12-29T14:23:48.912Z"
updated: "2026-12-29T14:23:48.912Z"
description: "A broad Bash allowlist entry such as bare git still lets an unattended Claude lane run git commit or git push; lanes must never commit or push (issue #1768)."
estimate: M
labels:
  - cli-agent-runtime
  - P1
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

A broad Bash allowlist entry such as bare git still lets an unattended Claude lane run git commit or git push; lanes must never commit or push (issue #1768).

Full context, plan and discussion live in [./context.md](./context.md).
