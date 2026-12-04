---
title: Marketplace
description: One place to add connectors, MCP servers, skills, and plugins to PtahCode.
---

The **Marketplace** is the PtahCode screen where you add connectors, MCP servers, skills, and plugins.

## Open the Marketplace

Click the **Marketplace** button in the chat header.

## Pages

The left navigation has two groups.

**Marketplace**

| Page             | What it shows                                                                  |
| ---------------- | ------------------------------------------------------------------------------ |
| Overview         | A summary of what you installed and what needs attention                       |
| Connectors       | A catalog of apps with one status per app. See [Connectors](/marketplace/connectors/) |
| MCP Servers      | The installed MCP servers                                                      |
| Skills & Plugins | The installed skills and plugins                                               |

**Sources**

| Source       | What you can add                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------- |
| MCP Registry | Servers from the official MCP registry. See [MCP Registry](/marketplace/mcp-registry/)            |
| Custom URL   | Any remote MCP server that signs in with OAuth. See [Custom URL](/marketplace/connected-apps/)    |
| Ptah Plugins | The official Ptah plugin packs. See [Plugins](/plugins/)                                          |
| Community    | Community skills from skills.sh                                                                   |
| Marketplaces | Plugin marketplaces published in GitHub repositories (`owner/repo`)                               |

## When an install takes effect

A new MCP server is available in new chat sessions. A session that is already open does not get it.

:::note
The built-in Smithery integration (Smithery search, install and account connections) is retired. When you upgrade, Ptah deletes the stored Smithery API key, per-server Smithery settings, and `~/.ptah/smithery-installed.json` from your device. Connections that the integration created in your Smithery account stay there, so remove them in the Smithery dashboard if you no longer need them. A remote MCP server that you connected with OAuth keeps working and stays in your installed MCP servers, where you can manage or remove it.
:::

## Next steps

- [Connectors](/marketplace/connectors/)
- [MCP Registry](/marketplace/mcp-registry/)
- [Custom URL](/marketplace/connected-apps/)
- [Third-party MCP servers](/mcp-and-skills/third-party-mcp/)
- [Plugins](/plugins/)
