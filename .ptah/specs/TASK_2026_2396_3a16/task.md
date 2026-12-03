---
id: TASK_2026_2396_3a16
status: in_review
type: BUGFIX
title: Remove lookahead regex from MCP tool schemas so antigravity lanes start
description: >-
  The ptah_inspect tool schema uses a regex lookahead that the antigravity CLI rejects, so every antigravity lane fails at start.
depends_on: []
created: 2026-12-03T17:49:29.000Z
updated: 2026-12-03T17:49:29.000Z
---

## Description

The ptah_inspect tool schema uses a regex lookahead that the antigravity CLI rejects, so every antigravity lane fails at start.
