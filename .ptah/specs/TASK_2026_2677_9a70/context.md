# Context: Close the MCP approval follow-ups for remote headers and user installs (TASK_2026_2677_9a70)

GitHub issue: #1574. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Gateway result redaction covers the URL, key and stdio values but not filled-in remote header values. Approval variables apply only to intent rows with an approval record, not to user installs. Pre-existing remote intents need the same handling.

## Where in the code

- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-call-result.ts:68-88`
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:722-735`

## Acceptance

1. Filled-in header values never appear in a gateway result.
2. User installs get the same approval variable handling.
3. Specs cover a header echo and a user install.

## Priority

P3, medium value.
