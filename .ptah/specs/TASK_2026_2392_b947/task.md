---
id: TASK_2026_2392_b947
status: in_review
type: FEATURE
title: Run background roles on every main provider
description: >-
  Let Setup, Memory curator, Enhancement and other background model calls run on Codex and
  provider-session providers through their native runtimes, then lift the settings picker
  exclusions.
depends_on: []
created: 2026-12-03T15:54:44.000Z
updated: 2026-12-04T01:40:00.000Z
---

## Description

Background roles (Setup, Memory curator, Enhancement) can run only on providers that serve
Claude SDK internal queries. Codex and every provider-session provider (Kimi, Antigravity,
Copilot, Grok, OpenCode) are refused. This task adds a background execution path through the
native runtimes so each connected main provider can serve these roles.
