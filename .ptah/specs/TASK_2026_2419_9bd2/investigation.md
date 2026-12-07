# Root cause: "send message to a running subagent" fails in the Electron app

Task: TASK_2026_2419_9bd2 · Branch: `fix/subagent-message-send` · Host: Electron desktop app

## Symptom

While a background Claude Agent-tool subagent was running inside a chat session, the user sent it
a message from the Ptah UI (addressed by `toolu_018jkFtFLJuQu1ud3uU5B9hR`) and Ptah showed an error.

## Exact error (from the user's Electron main-process log)

`%APPDATA%\Ptah\logs\Ptah Electron-2026-12-06.log`

```
18:54:01.513 [WARN] RpcHandler: Method "subagent:send-message" returned user error (SEND_TIMEOUT):
              Message not accepted within 10s — the session did not read its input channel
18:54:01.513 [WARN] [RPC] slow handler: {"method":"subagent:send-message","durationMs":10019.6}
18:54:01.517 [WARN] [renderer] console.warning: [AgentMonitorStore] Subagent RPC error:
              subagent:send-message Message not accepted within 10s — ...
```

The same error occurred earlier the same day at `15:58:00.075` (session
`a75ffa9d-fe6e-42ca-b9c0-c56d173a38ad`), `durationMs: 10008.7`. Both are exactly the 10 s bound.

## The path

| Step | File |
| --- | --- |
| Composer / running-agent card | `libs/frontend/chat/src/lib/components/organisms/execution/inline-agent-bubble.component.ts:1153`, `libs/frontend/chat/src/lib/services/session-agents/session-agent-tray.service.ts:90` |
| Renderer store | `libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts:3538` `sendMessageToAgent` → RPC `subagent:send-message` |
| RPC transport | `libs/frontend/core/src/lib/services/claude-rpc.service.ts:428` |
| Backend handler | `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.ts:400` `registerSendMessage` |
| Schema | `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.schema.ts:56` |
| Budget refusal gate | `subagent-rpc.handlers.ts:421-428` → `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.ts:17` |
| Dispatcher | `libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:149` `sendToSubagent` → `:236` `pushUserMessage` |
| SDK | `node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs` `Query.streamInput` / `ProcessTransport.write` |

Ruled out by evidence:

- **Schema / params** — `subagent-rpc.schema.ts:56` only requires three non-empty strings. Not hit
  (the error code would be `INVALID_PARAMS`).
- **Budget-monitor refusal** (`buildBudgetResumeRefusal`) — not hit. The error code would be
  `INVALID_PARAMS`, and for this subagent the monitor's lifecycle was `asked`/`running`
  (`18:45:27.845 admission phase changed from "running" to "asked-handoff"`), for which
  `subagent-resume-advice.ts:40` returns `null`.
- **Missing session binding** (`SESSION_NOT_FOUND`) — not hit; the session was alive and busy
  (permission callbacks and `Accepted subagent turn` entries straddle the failure at
  `18:54:01.302`).
- **A check that refuses background subagents** — no such check exists on this path.
- **"SendMessage is only available to the parent model"** — true as a mechanism, and the dispatcher
  already handles it by nudging the coordinator; not the failure.

## Root cause (D1) — the dispatcher waits on a promise that cannot settle mid-turn

`pushUserMessage` awaited the promise returned by `Query.streamInput()`
(`subagent-message-dispatcher.ts:236-306`, pre-fix), bounded at
`SUBAGENT_SEND_TIMEOUT_MS = 10_000` (`:85`).

That promise is **not a delivery receipt**. In the vendored SDK
(`@anthropic-ai/claude-agent-sdk`, `sdk.mjs`, `Query.streamInput`):

```js
for await (let r of e) { ...; if (this.promptHold === undefined) await this.writeStreamMessage(o); ... }
if ((await Promise.all(n)).includes(false)) return;
if (t > 0 && this.hasBidirectionalNeeds()) { G("...waiting for the run to end"); await this.waitForRunEnd(); }
G("[Query] Calling transport.endInput() to close stdin to CLI process");
this.transport.endInput();
```

- `hasBidirectionalNeeds()` is `sdkMcpServers.size > 0 || hooks || canUseTool !== undefined || ...`.
  Every Ptah session sets `canUseTool` (`SdkPermissionHandler`), hooks and SDK MCP servers, so it is
  **always true**.
- `waitForRunEnd()` resolves only on `endRun()`, abort or cleanup. `endRun()` runs when a `result`
  arrives while the CLI reports session state `idle`, otherwise after the 10-minute
  `runEndCeilingMs` ceiling — and every new write resets it (`writeStreamMessage` sets
  `runEnded = false; resultReceived = false; clearRunEndCeiling()`).

So the promise **cannot settle while the parent turn is still running** — which is precisely the
situation in which a user steers a running subagent. The 10 s bound then reports a failure for a
send that already succeeded.

### The send actually worked

The parent session transcript
`~/.claude/projects/C--projects-PtahCode/fa75ce1e-51ad-4e2f-b85a-fecc87cf53f1.jsonl` shows the
message reaching the CLI **9 seconds before** the error was raised:

```
18:53:52.333  user       "Regarding the running subagent (toolUseId=toolu_018jkFtFLJuQu1ud3uU5B9hR):
                          there are lots of console log errors can u check them as well"
18:53:57.333  assistant  tool_use SendMessage { to: "ab3d3c61cae022dc4", summary: "Add console error audit to review" }
18:53:58.039  user       tool_result {"success":true,"message":"Message queued for delivery..."}
18:54:00.294  assistant  "I added a console-error audit to the visual review's scope. ..."
18:54:01.513  — Ptah reports SEND_TIMEOUT —
```

**The error is spurious.** The write happens before the run-end wait, the coordinator relayed the
message, and the subagent received it. Ptah told the user it had failed.

## Root cause (D2, latent) — the same call can close the CLI's stdin

The old one-shot generator (`async function* single() { yield msg; }`) **completes**, so after
`waitForRunEnd()` resolves, `streamInput` runs `this.transport.endInput()` →
`processStdin.end()`. From then on `ProcessTransport.write` drops input without raising:

```js
if (this.processStdin.writableEnded) { On("[ProcessTransport] Dropping write to ended stdin stream"); return; }
```

The session's real input channel is a *different*, long-lived `streamInput` over the stream pump
(`session-query-executor.service.ts:1971-2024`, `session-stream-pump.service.ts:207`
`createUserMessageStream`), so a dispatcher push closing stdin would silently deafen the whole
session — no exception, no log Ptah records (the SDK's `On(...)` warning is not routed to Ptah's
logger).

Not observed in the logs: there are zero `lost its SDK input channel` / `provider-input-closed`
entries across all of `%APPDATA%\Ptah*\logs`, and the 18:55:46 user message still landed in the
transcript. The reason it has not bitten yet is the run-end condition above: in an active session
the ceiling is cancelled by each new write and `endRun()` is skipped while the CLI state is not
`idle`. It is a live hazard for a session that is pushed to and then goes genuinely idle. The fix
below removes it unconditionally.

## Secondary finding (D3, NOT fixed here) — the registry is keyed by the wrong id

The UI addresses the subagent by its Agent tool_use id, but the registry is keyed by whatever the
`SubagentStart` hook passes as `toolUseId`, which for this background subagent was a **UUID**:

```
18:38:20.116 [SubagentHookHandler] >>> SubagentStart HOOK INVOKED <<<:
             {"toolUseId":"4cc96338-db39-4f37-babd-5c57703f0843","sessionId":"fa75ce1e-...", ...}
18:38:20.117 [SubagentRegistryService.register] Subagent registered:
             {"toolCallId":"4cc96338-db39-4f37-babd-5c57703f0843","agentType":"visual-reviewer",
              "agentId":"ab3d3c61cae022dc4", ...}
18:38:20.117 [SubagentBudgetProbe]: {"eventName":"PostToolUse","toolName":"Agent",
              "toolUseId":"toolu_018jkFtFLJuQu1ud3uU5B9hR"}
```

`subagent-hook-handler.ts:286-295` registers under that id verbatim, so
`registry.get('toolu_018jkFtFLJuQu1ud3uU5B9hR')` in `sendToSubagent` (`:170`) missed, `agentId` was
`undefined`, and the dispatcher fell back to the **generic nudge** branch (`:185`) instead of the
proven `SendMessage`-keyed instruction (`:184`). That is visible in the transcript text above
("Regarding the running subagent (toolUseId=...)"). It worked only because the coordinator model
inferred the target itself.

This is the `toolUseId` vs `agentId` mismatch from the brief, confirmed. It degrades addressing
quality (and would equally affect `subagent:stop` and background listing for such a subagent), but
it is not what produced the error.

**Proposed fix (separate task):** in `handleSubagentStart`, treat a `toolUseId` that is not an
Anthropic tool_use id (no `toolu_` prefix) as absent and route it through the existing
`bindStartByAgentId` / `bindTaskResultToHeldStart` path
(`message-transform/task-result-agent-binding.ts`), which binds the held start to the real
`toolu_*` id from the Task tool result's `agentId:` line. It needs its own test matrix (foreground
vs background spawn, and the case where a background Agent tool result carries no `agentId:` line),
so it is deliberately out of scope here.

## The fix

`libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts` — `pushUserMessage` only.

1. **Acknowledge on read, not on run end.** The input generator yields the message and then
   `accept()`s. The SDK's `for await` returns for a next message only *after* it has written the
   current one to the CLI's stdin, so resuming past the `yield` is the one available acceptance
   signal. The push resolves on `Promise.race([accepted, push, timeout])`, so a `streamInput`
   rejection still surfaces as `SESSION_ENDED` and a transport that never reads still produces
   `SEND_TIMEOUT`.
2. **Never complete the input stream.** After `accept()` the generator parks forever, so
   `streamInput` can never reach `transport.endInput()`. The session's long-lived `streamInput`
   over the stream pump keeps sole ownership of stdin's lifetime. The parked chain becomes
   unreachable once the session drops its query.
3. Corrected the `SUBAGENT_SEND_TIMEOUT_MS` doc comment, which asserted the wrong SDK contract
   ("`streamInput` resolves only when the CLI reads the message off its input channel").

Both `sendToSubagent` (user steer) and `pushParentMessage` (the budget monitor's handoff delivery,
`compaction/subagent-handoff-delivery.ts`) go through `pushUserMessage`, so both are fixed. The
handoff path's "a SEND_TIMEOUT has unknown acceptance, so it is not retried" note
(`subagent-handoff-delivery.ts:18-21`) remains correct and now almost never triggers.

## Tests

`libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts`, new describe
`sendToSubagent — input-stream contract`:

- `resolves once the SDK reads the message, without waiting for the run to end` — the fake reads
  the message, comes back for the next one, and never settles (the real SDK's shape). The push must
  resolve. This is the regression test for the reported bug.
- `never completes the input stream, so the SDK cannot end the CLI stdin` — drives the generator by
  hand and asserts the second `next()` never settles, pinning D2 shut.

Existing coverage kept its meaning: `SEND_TIMEOUT` when nothing reads the stream, `SESSION_ENDED`
on rejection, no leaked timer, no wedged per-session push chain, and steer/handoff call ordering.

### Verification

```
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts
→ Test Suites: 1 passed · Tests: 27 passed            (.ptah/tmp/dispatcher-test.log)

npm run verify -- --related -p @ptah-extension/agent-sdk    (.ptah/tmp/verify-related.log)
npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk
                                                            (.ptah/tmp/verify-lint-typecheck.log)
```

## Open questions for the user

1. **D3 follow-up** — should the registry-keying fix (background subagents registered under a UUID
   instead of their `toolu_*` Task tool_use id) be its own task now? It silently downgrades steer
   addressing to the generic nudge and likely affects `subagent:stop` for the same subagents.
2. **Priority of a steer** — `sendToSubagent` sends with `priority` unset (default), while
   `pushParentMessage` sends `priority: 'later'`. The SDK accepts `'now' | 'next' | 'later'`. The
   default appears to steer the running turn, which is what the UI wants; worth confirming against
   the CLI if steers ever appear to be applied late.
3. No UI change was made: the renderer surfaces whatever the RPC returns
   (`agent-monitor.store.ts:3560`). With the backend fixed there is nothing to render.
