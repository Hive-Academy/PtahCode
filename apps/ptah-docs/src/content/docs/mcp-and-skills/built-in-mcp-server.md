---
title: Built-in MCP Server
description: The local MCP server of the PtahCode desktop app, its port, and its access rules.
---

The PtahCode desktop app runs a local MCP server. The server gives the `ptah_*` tools and `execute_code` to the agents that PtahCode starts.

<video controls preload="metadata" playsinline style="width:100%;border-radius:0.5rem;border:1px solid var(--sl-color-gray-5);margin:1rem 0;">
  <source src="/assets/videos/ptah-mcp-server.mp4" type="video/mp4" />
</video>

## What it does

- Serves the `ptah_*` tool catalog. See [Ptah tools](/mcp-and-skills/ptah-tools/).
- Runs `execute_code`, which gives an agent the `ptah` API in one call.
- Gives its address and a token to each session and CLI lane that PtahCode starts, in the configuration that PtahCode passes at start. PtahCode writes no MCP config file for this.

## Port

The server listens on `localhost` over HTTP.

| Behavior      | Details                                                                     |
| ------------- | --------------------------------------------------------------------------- |
| Default port  | `51820`                                                                     |
| Fallback      | If the port is not available, PtahCode tries the next two ports             |
| Change it     | **Settings → Advanced → MCP & Browser → MCP port** (range 1024–65535)       |
| Apply         | A new port applies after the MCP server restarts                            |

## Tool namespaces

In **Settings → Advanced → MCP & Browser**, you can turn tool groups on or off:

- **Browser Automation**
- **CLI Agents**
- **Git Worktree**
- **IDE / LSP**
- **JSON Validation**

## Callers and access

Every caller must send a token. A request without a token is refused with HTTP 401. PtahCode gives a token to each session and CLI lane that it starts, and those callers are privileged. A tool that PtahCode does not start cannot get a token.

An older version of PtahCode wrote its server entry, with a token, into the config file of Claude Code, Cursor, Codex, and Antigravity. PtahCode writes no such file any more. A token from one of those files still works. The setting **External MCP callers** (`mcp.externalCallerAccess`) sets what such a token can do:

| Value                      | Effect                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| Read-only (recommended)    | Default. A caller with such a token can call only read tools                                 |
| Full access                | A token from a workspace config file can also call privileged tools, including `execute_code`. A token from a config file in your home folder stays read-only. Callers cannot cross workspaces |

## Next steps

- [External MCP callers](/mcp-and-skills/external-callers/)
- [Ptah tools](/mcp-and-skills/ptah-tools/)
- [Third-party MCP servers](/mcp-and-skills/third-party-mcp/)
