# TASK_2026_2495_1503 — Import MCP servers from other CLIs (issue #1503, Phase 1)

## Problem

Since #1500 the `ptah` MCP gateway serves every MCP server to main chat, cron runs
and CLI lanes, and Ptah writes no provider MCP config files. Servers a user set up
in a CLI's own config are therefore not available everywhere: the gateway reads
`~/.claude.json` and enabled Claude plugins, but not Codex's
`~/.codex/config.toml`, agy/Gemini's `~/.gemini/config/mcp_config.json`, Copilot's
`~/.copilot/mcp-config.json` or Cursor's config. It also reads only the default
`~/.claude.json`, not a named account's `$CLAUDE_CONFIG_DIR/.claude.json`.

## Intent

An "Import from your CLIs" section in the Marketplace:

1. **Scan** every installed provider's MCP config (read only). List each server
   with its source file, transport, a duplicate badge when Ptah already serves the
   same URL or the same command and args, and any blocker: a reference to a variable
   (every `${...}` form is a `host-variable` blocker), a secret in the command or
   URL, an unsupported transport or setting, or a server turned off in its CLI.
2. **Import** the ticked servers as Ptah install intents
   (`~/.ptah/mcp-installed.json`), global or workspace scope. Header/env secrets
   go to Ptah's secret store, never to the plain intent file. An import
   is recorded with provenance `imported`. A stdio command, and a server that
   holds a stored secret, stay `pending` and are not served until the user
   approves them in the Installed tab.
3. **Re-scan, not two-way sync**: Re-scan marks servers that are new or changed.
   A changed server cannot be ticked: the user removes the Ptah record first.
   Ptah never writes back into a native CLI config. Imported entries are owned by
   Ptah afterwards (toggle/remove in the Installed tab).

## Scope of this Phase 1 slice

- Config scanners for Claude (default + named config dirs), Codex, agy/Gemini,
  Copilot and Cursor, with source/transport/duplicate/blocker data.
- Intent and secret plumbing: import records `McpIntentStore` intents with
  `provenance: 'imported'`; literal, non-empty header/env values are stored in
  the encrypted secret store and referenced from the intent by
  `ptah-secret:<kind>.<name>`; the gateway resolves those references for intent
  origins only.
- Two RPC methods, `mcpDirectory:scanImportSources` and
  `mcpDirectory:importCliServers`, owned by `McpDirectoryImportRpcHandlers`.
- The Marketplace Import section on the installed MCP servers page.
- Focused specs.

## Out of scope (recorded as follow-ups)

- **Phase 2**: claude.ai account connectors. Their sign-in lives in the claude.ai
  account, which Ptah cannot reuse. A follow-up maps third-party connectors to
  their public MCP endpoint and signs in again through Ptah's OAuth; Anthropic's
  own connectors (Claude Docs) stay Claude-only.
- Enumerating every named Claude account config dir from the provider-account
  store: Phase 1 reads the default `~/.claude.json` plus the dirs the host env
  names (`CLAUDE_CONFIG_DIR`) and any dir a caller passes.
- A new approval prompt: imports use the approval that the Installed tab already
  has for agent-recorded servers.

## Acceptance criteria

- The Marketplace shows an Import section listing servers found in each
  installed CLI's config, with source, transport, duplicate and blocker info.
- Importing records Ptah intents; once approved where approval is needed, the
  gateway serves them in main chat, cron runs
  and every CLI lane (a live check per provider cannot be done here — unit-level
  evidence instead).
- No native CLI config file is written or changed.
- Secrets are stored in Ptah's secret store.
- Re-scan reports only new or changed servers; running Import twice creates no
  duplicates.
- Stdio imports require the explicit user click. They, and servers with a stored
  secret, are not started or served before the user approves them.
