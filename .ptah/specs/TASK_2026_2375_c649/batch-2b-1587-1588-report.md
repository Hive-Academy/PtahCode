# Batch 2b — #1587 (text) and #1588

Status: INCOMPLETE. The run stopped at a budget handoff after the investigation. No source file was edited.
Handoff record: `D:\projects\PtahCode\.ptah\subagent-handoffs\toolu_01SqEmZUwQ1WAhqrC4ZnDDAn.md`. It holds the
findings, the file and line plan for #1587, and the open #1588 suspects.

## Changes

None yet.

## Verification

Not run. No source edits were made.

## Decisions

- #1587: tiers stay off for provider-session connections (decisions.md #7). Only the text changes. A planned helper
  `cliLoginName` in `connection-drawer/connection-kind.ts` names "Claude CLI" for Claude, and `${name} CLI` for a
  provider session (for example "Kimi Code CLI").

## Open risks

- #1588: the source of the wrong "connected" entry is not confirmed. The Main agent popover
  (`main-agent-options.ts` `mainAgentProviderOptions`) already requires `configured` and an activatable route status.
  The backend reports `not-installed` for a missing provider-session CLI
  (`effective-route-method.ts:204-221`). The handoff lists the remaining suspects.
