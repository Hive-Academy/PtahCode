# Context: Fix session 200-turn stop

## Problem
A child session made 200+ tool calls in one turn and stopped with "max turns" in its tab.
`ptah_session_status` kept reporting it as "working" with 0 settled turns. The parent got
no completion signal.

## Routing (Gate 0.1 / pre-flight)
- `ptah_route_decide` pre-flight: taskType BUGFIX (0.71), depth Partial (0.54, model fallback).
- No stored lane preference (`ptah_memory_search` returned no hits). `ptah_agent_list` shows
  `codex` installed with confirmed room (Weekly 12%) — a different model family from this
  Claude session. No-preference default: lanes `enabled`. Approval mode: `lane-review`
  (a spawnable, different-family lane exists).

## Confirmed root causes (two forked research passes, file:line evidence)

### 1. Turn-cap bug (why the cutoff happens at all)
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2696-2703`
  `calculateMaxTurns`: returns `Math.floor(maxTokens / 1000)` when `sessionConfig.maxTokens`
  is set, else a hardcoded `200`. Tokens and turns are conflated.
- Single caller: `sdk-query-options-builder.ts:1922`, inside the one query-options builder
  used for every chat session (interactive and child alike — no separate child code path).
  Read again (not reused) at `session-query-executor.service.ts:1849`.
- Every other `maxTurns` caller already passes an explicit value and does not call
  `calculateMaxTurns` — unaffected by any fix here: `commit-message-generator.service.ts:194`,
  `sdk-internal-query.curator-llm.ts:585,660` (`CURATOR_MAX_TURNS`), `internal-query.service.ts:134`,
  `structured-decision.adapter.ts:137`, `ptah-cli-registry.ts:673`,
  `claude-sdk-lane-options.ts:89`, `sdk-query-runner.service.ts:447,757`,
  `claude-idle-usage-probe.service.ts:135`.
- No existing turn-cap setting: `AISessionConfig` (`libs/shared/src/lib/types/ai-provider.types.ts:~204`)
  has `maxTokens` but no `maxTurns` field.
- "One turn" = one API round trip, confirmed at `sdk-internal-query.curator-llm.ts:192-212`.

### 2. Why the parent never settles the child's turn (the actual delivery bug)
- The child's own tab turn-state already settles correctly: `ResultMessageTransformer.transform()`
  (`libs/backend/agent-sdk/src/lib/message-transform/result-message.transformer.ts:19-37`) calls
  `turnState.settleTurn(sessionId, narrowTerminalReason(sdkMessage))` for every `result` message,
  any subtype, including `error_max_turns`. This is a separate pipeline from the one the parent
  and `ptah_session_status` read.
- The parent/registry pipeline settles only through `SdkAdapterEvents` `turnEnded` / `turnFailed`,
  consumed in `session-spawner.service.ts` (`onTurnEnded` registered line 428, handler ~2025 calls
  `settle(..., 'completed')`; `onTurnFailed` registered line 429, handler ~2053 calls
  `settle(..., 'failed')`; `settle()` itself at line 2560).
- `emitTurnEnded` has exactly one emitter, `stop-hook-handler.ts:105`; `emitTurnFailed` has exactly
  one emitter, `stop-failure-hook-handler.ts:93`. Both are Claude Code `Stop` / `StopFailure` SDK
  hook callbacks.
- SDK types confirm these hooks cannot carry a max-turns cutoff: `SDKResultError.subtype`
  (`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:6256-6258`) includes `error_max_turns`
  but is a result-stream-only field. `StopFailureHookInput.error`
  (`sdk.d.ts:10490-10495`, type `SDKAssistantMessageError` at `:3992`) has no `max_turns` member.
  An SDK-internal `error_max_turns` abort ends the query's result stream without ever firing
  `Stop` or `StopFailure` — so `turnEnded`/`turnFailed` never fire, `settle()` never runs,
  `SessionChildTerminalStatus` (`session-child.registry.ts:297,609`) is never written, and the
  child shows "working" forever. `ptah_session_status` reads that same unwritten registry record.
- `SessionEndCause` has no `max-turns` value anywhere: `ai-provider.types.ts:10-29`,
  `session-child-outcome.ts:26-60` (`CAUSE_WORDS`/`kindOf()`).

### Sibling branch overlap (`fix/child-questions-lane-permission`)
Touches `session-child-contract.ts` only in `renderSessionChildContract`'s text array (~37-44)
and `session-spawner.service.ts` only inside `policyFor()` (~1182-1190, ~3201-3217, ~3554-3570).
Our fix area in `session-spawner.service.ts` (~428-429, 2025-2080, 2401, 2508, 2560, 3658) is a
disjoint region of the same file — no hunk overlap, rebase with care if it merges first.

See `decisions.md` for the fix decisions.
