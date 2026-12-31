# Context: Pass approved MCP servers to scheduled jobs (TASK_2026_2667_5e54)

GitHub issue: #1685. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

A scheduled run passes only the `ptah` server plus connectors. An MCP server installed through Ptah and approved for the Claude target never reaches the run, and strict MCP isolation drops the workspace `.mcp.json`. Jobs that depend on such a server fail silently.

## Where in the code

- `libs/backend/cron-scheduler/src/lib/job-runner.ts:677-681`
- libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:873-876 (strict MCP isolation)

## Acceptance

1. A scheduled job run receives every approved Ptah-installed MCP server for its target.
2. The behaviour for the workspace `.mcp.json` is decided and documented.
3. The launch log lists the servers that the run received.
4. A live scheduled run reaches a tool of an installed server.

## Priority

P2, high value.
