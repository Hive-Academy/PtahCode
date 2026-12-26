# Context

The user wants to change the provider inside a chat and continue, for every main-chat provider. Today
this works between Claude and Codex (ChatGPT sign-in) only. Target release: v2.1.5. The user approved
this scope on 2026-12-26 and named T3 Code as a reference.

## Cause (origin/main e4ca3afa7b)

- `chat-carry-over.service.ts` `evaluate()` accepts a Claude source or an `openai-codex` native source only.
- `session-history-router.ts` `readCarryOverTranscript()` throws for a provider session.
- `newSessionReady()` returns false for a `provider-session` target. For every `codex-app-server` target it asks
  `codexAuth.isAuthenticated()`, also for `codex-api`, which uses an API key.
- The renderer offers the switch only after a refused send (`AUTH_REQUIRED` or `PROVIDER_MISMATCH`) or on `/compact`.
- The new chat gets at most 48,000 characters. Older text is dropped with one line and cannot be read later.

## T3 Code (docs/user/portable-handoffs.md)

It sends a bounded history selection with no AI summary, keeps the original request first, and lets the agent
read omitted messages on demand. We take the last two ideas.

# Plan

The new chat starts in the same tab, as today. The history of the old session is never changed. Its live process ends after the new
chat started, because two live sessions of one tab are ambiguous.

## Contract

- `chat:carry-over-check` gains optional `sourceOnly`, and `chat:carry-over` gains optional `visibleTurns` (the prose
  the tab shows, bounded by `CARRY_OVER_VISIBLE_TURNS_LIMITS`). The check result stays
  `{ eligible, providerId?, providerName? }`.
- `ChatCarryOverResult` success gains `historyComplete: boolean`: false when the saved copy does not hold the
  whole old chat.

## Backend

1. Sources: every Claude-runtime session (the proxy-era `openai-codex` Claude session stays refused), every
   `codex-app-server` session, and every `provider-session` session.
2. Router: project `ProviderSessionHistoryPort.read()` events to `CarryOverTranscript` (prose and tool names only,
   the same rule as the Codex projector).
3. Targets: allow `provider-session`; check `codex-api` by its own credential. Fail closed.
4. Saved copy: write the redacted transcript to `<folder>/.ptah/carry-over/<old session id>.md`, with a
   `.gitignore` that holds `*` in that directory. The prompt names the file. A failed write never blocks the switch.
5. Prompt: keep the first user request when it does not fit in the newest turns; add host facts (folder, git branch,
   changed files, linked task) when available.

## Renderer

1. A banner in the style of `session-budget-banner`: "Continue with <provider>". It shows when the chat's stored
   provider differs from the active provider and the check says eligible. The click uses the existing `/compact`
   launch path (`tryCompact`), so tab binding and recovery stay the same.
2. After a usage-limit failure, the banner offers the connected providers. A choice changes the workspace provider
   through the existing path, then starts the same launch.
3. When `historyComplete` is false, say that older messages stay in the old chat only.

## Out of scope

Automatic switches without a click. One shared history for all providers.
