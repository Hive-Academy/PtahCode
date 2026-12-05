# TASK_2026_2407_9e83 — phantom tool cancellation recovery

## Problem

In Ptah-hosted Claude Agent SDK sessions the Claude Code CLI sometimes rejects tool calls with
"The user doesn't want to take this action right now. STOP ..." without consulting Ptah (no
`canUseTool`, no hook, no host interrupt logged). `FalseCancellationGuard` classifies it as
`ambiguous` and queues an automatic continuation. In incident B (2026-12-05 19:21Z, session
`a24e7473…`) the continuation was yielded and the CLI exited by itself ~1.3 s later
(`stream-exit`), so the continuation was lost until the user typed.

Root cause inside the CLI: unknown. This task does not claim to fix it.

## Changes

1. Recovery
   - `false-cancellation-guard.ts`: `yielded()` records an undelivered continuation; root assistant
     output, any result, human input and user-stop / send-now / human-steer / host-shutdown clear
     it. `takeUndeliveredContinuation()` hands it over once.
   - `session-control.service.ts` `endRecord`: for cause `stream-exit` only, take it, log
     "Stream exited before the automatic continuation was answered", and pass
     `pendingContinuation { tabId, text }` in the session-end payload.
   - `chat-session.service.ts`: the session-end subscriber schedules
     `recoverCancelledContinuation` (after the teardown, `setTimeout(0)`), which reuses the
     watchdog recovery runner: activation gate, user-intent and stop checks, `require-idle`
     admission, peer origin "Ptah automatic continuation". Cap 3 per session per hour.
2. Instrumentation
   - `Permission callback disposition` log: `callback` (`can-use-tool` / `pre-tool-use`) and
     `elapsedMs`.
   - `Cancellation result classified` log: `trigger`; for ambiguous / host-attributed also
     `callbacks` (per cancelled tool id: reached a Ptah callback?, receivedAgoMs, elapsedMs or
     replied:false), `msSinceLastCallback`, `cliStderrTail` (last 20 lines, 400 chars each,
     credentials redacted). Not for named accounts.
   - Opt-in Claude Code debug log: set `PTAH_CLAUDE_CLI_DEBUG_DIR`; each non-named query gets
     `debugFile = <dir>/claude-cli-<tab>-<ms>.log` (logged at start).
   - Not added: a per-callback event-loop lag probe. Main-loop freezes are already recorded in
     `ptah-hang.log` by the main-loop watchdog.

## Verification

- `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers`: pass.
- Focused jest: 4 agent-sdk specs (202 tests) and `chat-session-watchdog-recovery.spec.ts`
  (25 tests): pass.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers`:
  pass (0 errors; warnings pre-existing).

## Out of scope / noted

- Session `a24e7473` ran its SDK query with cwd = main checkout, not the active worktree.
- Main-process freezes (sync SQLite, `ptah_grep` fallback, `git:watchRoots`, `Atomics.wait`).
