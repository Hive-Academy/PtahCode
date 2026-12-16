---
title: External MCP Callers
description: How the built-in MCP server of PtahCode identifies its callers, and what each caller can do.
---

The [built-in MCP server](/mcp-and-skills/built-in-mcp-server/) checks every request. Each caller must present a token, and each token has one access level. A request without a token is refused. This page tells you which callers get a token, and what a token permits.

:::caution[A token is now mandatory]
An earlier version of PtahCode accepted a request without a token and gave it read-only access. That grace period is over. A request without a token gets HTTP 401 and reaches no tool.
:::

## PtahCode no longer writes MCP config files

PtahCode used to write its server entry, with a token, into the config file of Claude Code, Cursor, Codex, and Antigravity. It does not write those files any more. An agent gets its token directly from PtahCode when PtahCode starts it.

Two results follow:

- A tool that PtahCode starts needs no configuration from you. It receives its token in the configuration that PtahCode gives it at start.
- A tool that PtahCode does not start has no way to get a token. It cannot call the built-in MCP server.

A token that an older version of PtahCode wrote into a config file still works. PtahCode keeps a hash of each such token on disk, and the **External MCP callers** setting still applies to it. PtahCode mints no new token of this kind.

## Access levels

| Level | What the caller can call |
| ----- | ------------------------ |
| Read-only | Only the read tools, for example `ptah_workspace_analyze`, `ptah_search_files`, and `ptah_memory_search` |
| Lane report | The read tools, and the tools that a lane uses to report: `ptah_agent_report`, `ptah_agent_message_status`, and `ptah_agent_message_ack` |
| Privileged | All tools, including `execute_code` |

The read tools only read. A tool that writes a file, starts a lane, controls the browser, changes a task, or sends a request to the internet is not a read tool. For example, `ptah_json_validate` repairs the file it is given and writes it back, so it needs privileged access. `ptah_web_search`, `ptah_harness_search_skills`, and `ptah_harness_search_mcp_registry` each send an outbound request, so they need privileged access too.

When a caller calls a tool that its level does not permit, the server refuses the call.

## Who gets which level

- **Chat sessions and Command Center child sessions** get a privileged token for the session. PtahCode issues a new token on each turn.
- **CLI lanes that PtahCode starts** get their own privileged token for the lane. This includes Antigravity and Grok lanes, which carry the token over the Agent Client Protocol. Two limits apply to that token, and the first one reached ends it. An idle window of 4 hours: each authenticated request restarts the window, and a connection or a catalog request counts, not only a tool call. A maximum lifetime of 24 hours after PtahCode issued the token: a lane that still works at that deadline gets HTTP 401 on its next request. PtahCode also revokes the token when the lane stops.
- **A `pi` lane** gets no token.
- **A token from an older config file** gets the level that **External MCP callers** sets.

## Set the access of tokens from an older config file

1. Open **Settings → Advanced → MCP & Browser**.
2. In **External MCP callers**, select a value.

| Value | Effect |
| ----- | ------ |
| **Read-only (recommended)** | Default. Such a caller can call only read tools |
| **Full access** | Such a caller can also call privileged tools, including `execute_code`. It cannot cross workspaces |

The setting key is `mcp.externalCallerAccess`, with the values `read-only` and `full`. A value that is not valid reads as `read-only`.

:::note
**Full access** applies only to a token from a config file with workspace scope. A token from a config file in your home folder always stays read-only. The setting has no effect on the sessions and lanes that PtahCode starts, because they are privileged already.
:::

## Request checks

The server also refuses a request when:

- The request has no token, or a token that is unknown, expired, or revoked.
- The `Host` header is not `localhost`, `127.0.0.1`, or `[::1]` with the port of the server.
- The request has an `Origin` header.
- The `Content-Type` is not `application/json`.
- The token is valid but names a different session, lane, or workspace than the URL.

A token in the query string is ignored. Send it in an `Authorization: Bearer <token>` header, or as an `/auth/<token>` prefix in the URL path.

## Related

- [Built-in MCP server](/mcp-and-skills/built-in-mcp-server/)
- [Ptah tools](/mcp-and-skills/ptah-tools/)
- [Third-party MCP servers](/mcp-and-skills/third-party-mcp/)
