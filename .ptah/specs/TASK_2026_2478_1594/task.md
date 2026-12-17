---
id: TASK_2026_2478_1594
status: in_review
type: BUGFIX
title: Make the MCP gateway output-schema mismatch diagnostic actionable
description: >-
  A connector tool that advertises an output schema but returns text content
  without structuredContent fails through the Ptah gateway with an opaque
  -32600. Name the failing upstream tool and tell the user what the connector
  must do, without relaxing schema validation or exposing result content.
depends_on: []
created: 2026-12-16T00:00:00.000Z
updated: '2026-12-16T00:00:00.000Z'
---

## Description

GitHub issue #1594: `zernio__accounts_list({})` failed with

```
zernio error: MCP error -32600: Tool accounts_list has an output schema but did not return structured content
```

The upstream connector advertised an `outputSchema` for `accounts_list` and answered with text
content only. The MCP SDK client inside the gateway refuses that result; the gateway then reports
the SDK's message verbatim. The message does not name the exposed tool, does not say what the
connector must do, and does not distinguish a connector contract breach from a Ptah forwarding
loss.

## Acceptance criteria

- A synthetic MCP fixture advertises an object output schema and returns text content without
  `structuredContent`; a spec pins the SDK's -32600 refusal at the upstream boundary.
- A spec pins that a `structuredContent` the upstream did send is forwarded unchanged.
- The gateway's tool error names the exposed tool (`zernio__accounts_list`) and the upstream tool
  (`accounts_list`), says the connector must return matching `structuredContent` (or drop the
  schema), and states that Ptah keeps output-schema validation.
- The diagnostic never repeats the tool's result content.
- The upstream server is not marked failed for this protocol-level tool error.

## Out of scope

- Authenticating to Zernio or calling real services.
- Changing the SDK's schema validation.
- The Zernio connector's own contract.
