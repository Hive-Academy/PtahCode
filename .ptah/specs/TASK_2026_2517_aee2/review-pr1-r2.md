VERDICT: APPROVED

| # | Status | Location | Verification |
| --- | --- | --- | --- |
| 1 | RESOLVED | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:2150-2153,3631,4535,4688-4694` | `turnAdapterStdoutTail` is populated solely from `sdkHandle.onOutput` (isolated from `warnMcp` at `:2189`), drops clipped leading lines cleanly, and is cleared on both continuation (`:3631`) and exit (`:4535`). |
| 2 | RESOLVED | `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.ts:644-656,745-748,795-843`; `agent-process-manager.service.ts:4502-4516` | `PtahCliStreamLoop` emits `PROVIDER_CONNECTION_REFUSED_SEGMENT` when SDK error evidence accompanies an exact transport-error match (unaffected by `[Completed: ...]`), while `AgentProcessManager` requires `toolCalls === 0` and matches only `turnErrors` for `ptah-cli` or full trimmed `text` segments for other CLIs. |
| 3 | RESOLVED | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:84,278-288` | Non-Grok CLIs now strip only lines matching `GROK_WEEKLY_LIMIT_LINES` via `String.prototype.replace` before running their own matchers, preserving real quota errors in the same 16 KB buffer. |
| 4 | RESOLVED | `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts:638-643` | `effortCheckOf` returns `'lane-takes-no-effort'` for `antigravity` suffix models with an empty `ptah-fallback` effort list, so `optionOf` sets `effortSent: false` and `spawnDoOf` omits `effort`. |
| 5 | RESOLVED | `libs/backend/lane-routing/src/lib/ranking/score.ts:524-533` | `usableModels` filters out Antigravity suffix models whose encoded effort conflicts with `effortFor(model.id, choice)` whenever `choice.effortFixed` is true and `input.fixedModel` is unset, covering both legacy and choice-evidence scoring modes. |
| 6 | RESOLVED | `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts:62-71` | `impliedSuffixEffort` now requires `separator > 0` (rejecting bare `"-high"`) and includes `'max'` alongside `low`/`medium`/`high`/`xhigh`. |
| 7 | RESOLVED | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:82-83` | `GROK_WEEKLY_LIMIT_ERROR` allows commas and hyphens in the bounded reset group (`[\w., \t-]{1,40}`), matching multi-unit durations while keeping unparseable resets `undefined`. |

## Specific Checks
- **Stream-loop `reportTurnSuccess`, ordinary errors, and 429 handling (`ptah-cli-stream-loop.service.ts:795-843`):** Confirmed correct. Skipping `reportTurnSuccess()` when `connectionRefused` is true prevents recording a false S2 plan-limit success on an `ECONNREFUSED` turn (matching `agent-process-manager.service.ts:4805`). `msg.is_error && isApiRateLimitResult(msg)` remains the first branch so 429 handling is unchanged, ordinary `is_error` success results remain silent without calling `reportTurnSuccess()`, and `isErrorResult` still exits `1` while preserving non-transport errors (e.g., HTTP 401) alongside the transport marker.
- **Adapter-only stdout tail on continuation (`agent-process-manager.service.ts:3630-3631,4535`):** Confirmed `tracked.turnAdapterStdoutTail` and `tracked.infrastructureMatched` are both cleared in `continueConversation` before `sdkHandle.continue(...)` (`:3682-3683`), and `turnAdapterStdoutTail` is also cleared at settlement (`:4535`).
- **Prose false positives:** None introduced. `PROVIDER_CONNECTION_REFUSED_ERROR` is un-`/m` whole-string anchored; `PtahCliStreamLoop` requires both a full-message match and SDK error evidence (`msg.error` or `msg.is_error === true`), and `AgentProcessManager` checks full trimmed turn `text` segments only for non-`ptah-cli` CLIs with `toolCalls === 0` and `!tracked.segmentsTruncated`.

## New Issues
None.
