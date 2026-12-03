# Batches — TASK_2026_2357_e61c

User decision (2026-11-29): diagnostics + guard (auto-continue once, visible notice).
Repro result: not reproduced in 9 standalone SDK runs (`repro-report.md`) -> cause likely in the hosted setup.

## Batch D1 — abort diagnostics + false-cancellation guard
Status: PENDING
Write set: `libs/backend/agent-sdk/**` only (sources + specs). Write a design note first: `design-note.md` in this folder.

1. Diagnostics: one structured log at every host `query.interrupt()` / `abortController.abort()` call site in
   `helpers/session-lifecycle/session-control.service.ts` (145, 248, 304, 429, 455, 582, 595, 609),
   `session-query-executor.service.ts` (895, 951, 1051, 1347, 1606, 1637, 1903, 1928),
   `session-registry.service.ts` (596, 840, 970): session id, a fixed origin label per site, time.
   Keep a per-session ring of the last few abort/interrupt records so the guard can check them.
2. Detection: a tool_result with `is_error: true` whose text starts with
   "The user doesn't want to take this action right now" is a false cancellation when Ptah's permission handler
   recorded no deny for that tool_use_id and no host interrupt/abort was recorded for the session in that turn.
   Log a warn with session, tool id, tool name, turn trigger.
3. Guard: when that turn ends and no user input arrived after the cancellation, send ONE continuation into the same
   session through the existing host message path (the path peer/parent deliveries use), text that says the runtime
   cancelled the tool without a user decision and asks the model to retry the step and continue. At most once per
   turn and a small cap per session per hour. The message is visible in the chat, so it is the notice.
   A real user denial, a host interrupt or a stop must never trigger it.
Tests: false cancellation -> one continuation; real Ptah deny -> none; host interrupt -> none; user message after -> none;
cap respected; diagnostics record per site.
