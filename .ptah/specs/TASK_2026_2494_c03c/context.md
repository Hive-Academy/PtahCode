# Context: Harden OpenAI proxy tool-call streaming and Ptah CLI lane liveness

## Source

Child-session task, parent session `7c2e1fe1-df61-4eef-ab2a-002a6ee71cb4`, branch
`fix/custom-provider-tool-call-hardening`, worktree
`.claude-worktrees/fix-custom-provider-tool-call-hardening-e39ed1e0b8fa`.

Trigger: lane "unsloth intern" (`pc-1f6b20e0-1340-4f12-82d2-70ae22b2b3cc`), custom OpenAI-compatible
provider (Unsloth Studio `llama-server`, `127.0.0.1:8888`, lane `openai`). The model emitted one
malformed `Bash` tool call. SDK log:
`InputValidationError: Bash was called with input that could not be parsed as JSON.`
After that, lane `7782e29d-d544-45b4-97cb-495e009af782` stayed `running` for about 20 minutes with
no new output, and queued messages were never dispatched (`everDispatched: false`). Research:
`/tmp/ptah-unsloth-research/tool-call-training-research.md` section 2, item 3.

## Root cause (both parts)

### Part A — why the SDK ever saw broken JSON

`libs/backend/auth-providers/src/lib/translation/response-translator.ts`
`OpenAIResponseTranslator.handleToolCallDelta` (171-233 before this fix) forwards every raw
`function.arguments` chunk straight through as an Anthropic `input_json_delta` the moment the tool
name is known. It never checks that the accumulated string parses as JSON, and
`flushToolCallBuffers` (238-272) never re-emits buffered argument chunks that arrived before the
name was known — those bytes sit in `buffer.arguments` but are never written to the SSE stream. A
truncated or garbled upstream tool call (expected on a 1-bit-quantized local model per the research
doc) therefore reaches the Agent SDK as an `input_json_delta` stream that does not concatenate to
valid JSON.

### Part B — why that turned into a 20-minute hang instead of a clean error

The Agent SDK logs `InputValidationError` when it tries to invoke the `Bash` tool with that
unparseable input. That failure happens inside the SDK's own tool-dispatch logic, a layer below the
`SDKMessage` stream Ptah's code consumes (`sdkQuery` in
`libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts:371+`). The SDK does not
emit a compensating `result` message for it and does not reject the async iterator — the iterator's
`next()` promise is simply never settled again.

`libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.ts`,
`PtahCliStreamLoop.run()` (`for await (const msg of sdkQuery)`, around line 407) has no inactivity
or stall guard around that iteration. Once the SDK's iterator stops producing, `run()`'s own
returned `Promise<number>` never settles either.

`claude-sdk-lane-runner.ts:692` does
`streamLoop.run(sdkQuery).then(finish, (error) => { ...; finish(1); })`, and `finish` (670-690) is
the ONLY place that resolves every in-flight turn's deferred promise
(`onTurnComplete` at 394-403 also only calls `turn.resolve(exitCode)` through the same `inFlight`
bookkeeping). Because `run()`'s promise never settles, `finish` never runs, no in-flight turn ever
resolves, and `PtahCliRegistry` keeps the lane at `running` with its message queue blocked behind
that unresolved turn — forever. This matches the observed symptom exactly: stuck `running` status,
`everDispatched: false` for every queued message.

A secondary, separate gap: `translation-proxy-base.ts` `handleStreamingResponse`'s
`proxyRes.on('error', ...)` handler (around 1715-1720 before this fix) calls `res.end()` directly
without calling `translator.finalize()` first, so an upstream error mid-stream never sends
`message_delta`/`message_stop` to the SDK — another way the SDK-side stream consumer can be left
waiting on a close that never properly happens.

## Fix design

1. **`response-translator.ts`** — buffer each tool call's arguments per OpenAI `index` until it
   ends (a different index starts, `finish_reason` arrives, or the stream ends), then validate:
   - Try `JSON.parse` on the raw accumulated string.
   - On failure, try a deterministic repair (strip ` ```json ... ``` ` / ` ``` ... ``` ` fences,
     drop trailing commas before `}`/`]`, close unterminated strings and unbalanced
     `{`/`[` at the end only) and reparse. Never invent or fill in fields.
   - On success: emit `content_block_start` (`tool_use`) + one `input_json_delta` carrying
     `JSON.stringify(parsed)` + `content_block_stop`, all at once (no partial/live streaming of
     unvalidated bytes).
   - On failure (still unparseable), or when `finish_reason === 'length'` while a tool call is
     still unfinalized: do not emit any `tool_use` block for that call. Emit a text content block
     instead, stating the parse error and asking the model to retry with valid JSON. Each tool
     call is judged independently; one failing call does not discard another call that already
     parsed cleanly in the same turn.
   - Stop-reason selection changes from "a tool delta was seen" to "a `tool_use` block was actually
     emitted", so a turn whose only tool call failed to parse ends with `end_turn`, not `tool_use`.
   - Text streaming (`handleTextDelta`) is untouched — still streamed live, no buffering added.
2. **`translation-proxy-base.ts`** — `handleStreamingResponse`'s `proxyRes.on('error', ...)` now
   calls `translator.finalize()`, writes any returned events, then `res.end()`, so an upstream
   error mid-stream still produces a clean `message_delta` + `message_stop`.
3. **`ptah-cli-stream-loop.service.ts`** — `PtahCliStreamLoop.run()` now drives the iterator
   manually and races each `next()` against a stall timeout (new `stallTimeoutMs` config field,
   default 5 minutes, overridable for tests). On a stall, it stops iterating, emits a clear error
   segment, and returns exit code 1 — `run()`'s promise therefore always settles, so the existing
   `streamLoop.run(sdkQuery).then(finish, ...)` wiring in `claude-sdk-lane-runner.ts` resolves every
   in-flight turn and frees the lane. No other CLI adapter uses `PtahCliStreamLoop`, so this is
   scoped to Ptah CLI lanes only; no other CLI's timeouts change.

## Required tests (new/updated spec files under `ptah-cli` helpers and `auth-providers` translation)

- Valid streamed tool call (unchanged behavior, single clean `tool_use` block).
- Arguments split across many chunks.
- Argument chunks that arrive before the name is known (must not be dropped).
- Truncated JSON that the deterministic repair fixes.
- JSON that cannot be repaired — must produce a text block, `end_turn`, and a clean
  `message_stop`, no hang.
- `finish_reason: "length"` mid-call — treated as a failure even if the accumulated text would
  happen to parse.
- Parallel tool calls across several indexes, including one that fails while another succeeds.
- Upstream error mid-stream — must still emit `message_delta` + `message_stop` before the response
  ends.
- `PtahCliStreamLoop`: a stalled `sdkQuery` iterator ends the turn with an error segment and exit
  code 1 within the configured `stallTimeoutMs`, instead of hanging.

## Verify plan

- `npm run verify -- --related -p auth-providers,cli-agent-runtime` after edits.
- `npm run verify -- -t lint,typecheck -p auth-providers,cli-agent-runtime`.
- Independent code-logic review on the diff before commit.
- Inner-loop only locally; full gate is PR CI.
