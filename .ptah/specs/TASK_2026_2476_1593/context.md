# TASK_2026_2476_1593 — Codex child turn never settles the parent

GitHub issue #1593 (upstream Hive-Academy/PtahCode): on Ptah Desktop with the
native Codex app server, an ordinary child session (`ptah_session_start`) finishes
its native turn (`task_complete` in the Codex transcript, artifact written,
`ptah_agent_report` delivered), yet the parent keeps seeing the child as
`starting` with zero settled turns.

## Trace

1. **Native terminal.** The Codex app server sends `turn/completed` for the
   child thread. `CodexContext.onNotification` (`libs/backend/codex-runtime/src/lib/codex-context.ts`)
   admits it, and `CodexEventTranslator.translate` (`codex-event-translator.ts:445`)
   turns it into a `terminal` `CodexRuntimeEvent`.
2. **Chat turn.** `streamCodexChatTurn` (`libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts`)
   maps it through `CodexChatEvents`, yields `message_complete`, and calls its
   local `settleTurn()` → `SessionTurnStateRegistry.settleTurn`. The child's turn
   state therefore flips to `idle`.
3. **Drop point.** Nothing in the Codex path ever calls
   `SdkAdapterEvents.emitTurnEnded`/`emitTurnFailed`. Only the Claude Agent SDK
   Stop/StopFailure hooks do (`libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:115`,
   `stop-failure-hook-handler.ts:99`), and Codex has no such hooks.
   `SessionSpawnerService` subscribes to exactly that bus
   (`session-spawner.service.ts:533`), so `onTurnEnded` never runs for a Codex
   child: `turnsSettled` stays 0 and no completion is pushed or held.
4. **Symptom.** `ptah_session_status` formats an `idle` child with
   `turnsSettled === 0` as `starting (first turn not started)`
   (`libs/backend/vscode-lm-tools/.../session-tool-handlers.ts:144`). The
   broadcaster then clears the turn-state record on stream exit
   (`chat-stream-broadcaster.service.ts:588`), so the phase is `undefined` and
   `SessionSpawnerService.statusOf` also falls back to `starting`
   (`session-spawner.service.ts:3233`).

## Fix

Publish the native turn's terminal on the provider-neutral adapter bus from
`streamCodexChatTurn`'s single settle point: `turnEnded` for completed/interrupted
turns, `turnFailed` for failed ones, carrying the session id, cwd, final
assistant text, terminal reason and the turn's stable revision. `CodexChatAdapter`
wires its injected `SdkAdapterEvents`, and the agent-sdk registration supplies it.
