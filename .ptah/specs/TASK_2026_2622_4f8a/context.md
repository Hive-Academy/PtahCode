# Context

User request: fix all Antigravity main-chat faults found in the investigation, with Gemini and Codex
lanes, and find why slash commands do not sync. Type BUGFIX, depth Full.

## Measured facts (agy 1.6.4, Ptah 2.1.4, logs 2026-12-22 to 2026-12-26)

Raw ACP captures: `~/.cache/ptah-research/out/*.ndjson` (`turn`, `after`, `load`, `resume`, `compact`,
`postcompact`). T3 Code source for comparison: `~/.cache/ptah-research/t3code` (reference data only).
Do not copy captures into the repository as they are: they hold home paths. Write sanitized fixtures.

1. agy keeps `session/prompt` open while its background commands and subagents run. One turn lasted
   14,436 s. All 14 `chat:resume` HISTORY_FAILED replies and all 24 "follow-up refused: tab is not
   bound to the session" refusals on agy sessions occurred during an open turn. Causes:
   `ProviderSessionPool.acquireForHistory` throws `busy` when a turn runs, and
   `ChatFollowUpQueueService.assertTabOwnsSession` refuses a second tab.
2. `acquireForHistory` returns only the original `session/load` replay for a live load-opened entry, so
   turns sent after the load are missing (read from code, not reproduced).
3. agy sends `usage_update {used, size, _meta.antigravity.turnUsage{inputTokens, outputTokens,
   cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens}}` after every model call. The
   counters are cumulative for the turn. `inputTokens` excludes `cachedReadTokens`; `outputTokens`
   includes `thoughtTokens`. `PromptResponse.usage` holds the same final values.
   Ptah reads only `_meta.usage`, and the chat turn stream ignores `sessionUsage` events, so
   `contextWindow` was 0 in 47 of 47 recorded turns and there is no live progress.
4. `message_complete.tokenUsage` omits cached tokens. A reloaded session returns `stats: null`.
5. `/compact` is an advertised agy command. It sends no compaction update. `used` was 23,504 on the
   compacting turn and 12,955 on the next turn. Automatic compaction was not observed.
6. agy sends reasoning in blocks 3 to 5 s apart and can be silent 8 to 18 s before a reply.
7. Main-process event-loop lag above 500 ms: 1,544 warnings in two days, 78.5 % inside slow
   `analytics:spendSummary` windows that cover 3.8 % of active time. Correlation, not profiled.
8. `autocomplete:commands` returns `[]` for every `provider-session` provider, although agy sends
   `available_commands_update` (goal, compact, schedule, plan, skills, usage, ...). Only lanes read
   it. `/compact` is refused with PROVIDER_SESSION_COMPACT_UNSUPPORTED. Not fixed on main e4ca3afa7b.

## CLI Lanes

Mode: enabled (user: "with gemini and codex please"). Approval: lane-review.
codex: confirmed room, weekly 0 %. antigravity Gemini: weekly 32 %. antigravity Claude/GPT: AT LIMIT.
