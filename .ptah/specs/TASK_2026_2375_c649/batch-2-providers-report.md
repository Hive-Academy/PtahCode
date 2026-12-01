# Batch 2 — Provider settings (#1586, #1587, #1588)

Status: INCOMPLETE. The run stopped at a budget handoff after the investigation. No source file was edited.
Handoff record: `D:\projects\PtahCode\.ptah\subagent-handoffs\toolu_013UyqPCrtSZcRAGmqWXruzQ.md`. It has the full findings and the remaining steps.

## Root causes

- #1587: `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts:24-26`
  `tiersApply` returns false for every `authMode === 'cli'` connection. Kimi Code is `kimi-cli`, a provider-session
  entry, so it gets `authMode: 'cli'` (`libs/frontend/core/src/lib/services/providers-settings-state.service.ts:618-620`).
  The note at L47 always names Claude. Not yet confirmed: whether Ptah can set a Kimi model at all.
  `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts:211` says Kimi runs on its own `kimi login` default.
- #1586: `provider-consumer-rows.ts:73-82` excludes every provider-session id (this includes `kimi-cli`) from the
  background roles, because the backend refuses SDK-internal queries for them. The picker
  `provider-model-picker.component.ts:535-575` drops excluded options and does not show them disabled.
  The stored `kimi-code` is the retired Anthropic-compatible id
  (`libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts:55-57`). The backend therefore reports
  `provider-unknown` (`libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:709-725`), and the UI shows
  "no longer offered" with no successor hint.
- #1588: `providers-settings.component.ts:870-884` always includes `copilot-cli` in `connections()` through the
  `showSetupCard` predicate, whatever its install state.

## Changes

None yet.

## Backend findings

- Curator/Setup cannot run on `kimi-cli`. Provider sessions run only as a native ACP runtime, and SDK-internal queries refuse them.
- Kimi tier mapping is not yet confirmed. See the handoff.

## Verification

Not run. No source edits were made.

## Decisions

None yet.

## Open risks

- All three fixes are still to be done.
