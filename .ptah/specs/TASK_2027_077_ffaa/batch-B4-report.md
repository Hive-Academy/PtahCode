# Batch B4 report: privacy mark and privacy gates

Verdict: the mark, the stamp and the gates in the write set are done and tested. Open items: one
handoff gap in `cli-agent-runtime` for you to assign, and type errors from the `custom-acp` union
change that are outside B4.

Paths below are relative to `libs/backend/`.

## For B3: what to call

**Trigger.** Return `backgroundUse: 'off'` in the open options of a new session.

- Parameter: `ProviderSessionOpenOptions.backgroundUse?: 'off' | 'on'`
- File: `agent-sdk/src/lib/provider-session/provider-session-chat-ports.ts`
- Source: `startOptions.resolve()` in rpc-handlers `provider-session-start-options.ts`. The value
  then passes unchanged through `prepare()` to the adapter. No other call is needed.

Behaviour in `provider-session-chat-adapter.ts`, `open()`:

- New session with `'off'`: the id is marked before the process opens and before the id is
  announced. Without a bound marker the open fails with code `unavailable` and no process starts.
- New session with `'on'` or no value: no mark.
- Resume: the option is ignored. The stored mark decides, and it is loaded into memory.

**Exports of `@ptah-extension/agent-sdk`** (source `agent-sdk/src/lib/privacy/background-use.ts`):

```ts
interface SessionBackgroundUseReader {
  isBackgroundUseOff(sessionId: string): Promise<boolean>; // stored record
  isKnownBackgroundUseOff(sessionId: string): boolean; // ids seen in this process
}
interface SessionBackgroundUseMarker extends SessionBackgroundUseReader {
  markBackgroundUseOff(sessionId: string): Promise<void>; // idempotent, sticky
}
hasBackgroundUseOff(metadata): boolean;
// SessionMetadata.backgroundUse?: 'off'
```

**DI.** `SDK_TOKENS.SESSION_BACKGROUND_USE = Symbol.for('PtahSessionBackgroundUse')`, registered in
agent-sdk `register.ts` as an alias of `SDK_SESSION_METADATA_STORE`. `MEMORY_TOKENS` and
`TASK_END_TOKENS` declare the same symbol under the same name. No line is needed in `apps/*`.
All consumers inject it as optional.

## Gates

Each gate logs at debug level with the session id only.

| Consumer               | File                                                                  | Behaviour for a marked session                                                                                             |
| ---------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Memory                 | `memory-curator/src/lib/triggers/memory-trigger.service.ts`           | No capture, no PreCompact pass, no session-end, idle, boot-scan, backlog or task-end curation. The transcript is not read. |
| Task close-out         | `task-end-hook/src/lib/steps/close-curate.step.ts`                    | Removed from the linked sessions. If none is left: `skipped`, `no-linked-sessions`.                                        |
| Skill harvest          | `skill-synthesis/src/lib/triggers/skill-trigger.service.ts`           | No subagent transcript read, no skill event.                                                                               |
| Carry-over             | `rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`        | Not offered; a request gets `NOT_ELIGIBLE`.                                                                                |
| `ptah_session_read`    | `vscode-lm-tools/.../namespace-builders/session-namespace.builder.ts` | Tool error `ptah_session_read failed: this session is private`, no content.                                                |
| `ptah_session_handoff` | same file                                                             | Tool error `ptah_session_handoff failed: this session is private`. The service is not called.                              |

The last two gates also cover `execute_code`. A single event can pass more than one memory gate and
then log more than one line.

## `sessionEndRegistry.notifyAll` subscribers

| Subscriber                                                           | Verdict                                    |
| -------------------------------------------------------------------- | ------------------------------------------ |
| `MemoryTriggerService`                                               | LEARNS, gated                              |
| `SessionSpawnerService.onSessionEnd`                                 | Does not learn: settles the child          |
| `SessionHandoffService`, `HandoffWatchdogRecovery`                   | Do not learn: clean up handoffs in flight  |
| `HostRoutingCoordinator`                                             | Does not learn: cleans up route records    |
| `ChatSessionService.subscribeToSessionEnd`                           | Does not learn: lane pins, lineage, resume |
| `BotSessionHostAdapter`                                              | Does not learn: settles the bot run        |
| `ContextUsagePort`                                                   | Does not learn: releases usage             |
| Electron `knowledge-composition.ts` (`forgetInjectionsOnSessionEnd`) | Does not learn: cleanup                    |

`session-control.service.ts`, `codex-chat-adapter.ts`, `pi-hooks.ts` and the provider-session
adapter notify; they do not subscribe. The registry comment names `SkillSynthesisService`, which no
longer exists.

## Assumptions checked

- **A3 (the store keeps the field): true.** The spec writes the mark, makes a new store on the same
  storage and reads it back, for state storage and for the record repository.
- **A6 (harvest reads task folders only): partly false.** The spec harvester reads task folders, but
  `SkillTriggerService.onSubagentStop` reads a subagent transcript. It is now gated.
  `TrajectoryExtractor` also reads transcripts; I found no production caller. I did not inspect the
  `lane-outcomes` library (outside the write set).

## Gap to assign: `session-handoff.service.ts`

File: `cli-agent-runtime/src/lib/session-children/session-handoff.service.ts` (not edited, as told).

`handoff()` (line 306, before `guardAndStart`) does not check the mark. The only production caller I
found is `session-namespace.builder.ts`, which is gated. A new direct caller would bypass the gate.
Suggested fix: inject `SDK_TOKENS.SESSION_BACKGROUND_USE` as optional, resolve the SDK id of the
caller, and refuse when it is marked. The refusal needs a new code in the port union.

## Other gaps

1. `SessionSpawnerService.read` (cli-agent-runtime, about line 2687) reads the transcript before the
   namespace drops it. No content leaves, but the service has no check of its own.
2. Child completions and reports that go to a parent session are not gated. I did not check if they
   carry reply text.
3. If the stored record cannot be read, the answer is "not marked" and a warning is logged. Ids
   marked or read earlier in the same process are still recognised.
4. A session created with `'on'` is not marked if the user turns the option off later.
5. I did not verify a fork of a marked session.
6. Legacy blob migration does not list the field. Legacy data cannot hold the mark.
7. Titles come from the renderer. No edit and no spec here.

## Verification

Focused commands through `verify.mjs --exec --light`. Logs: `.ptah/tmp/p1-b4-*.log` (each Jest log
holds only the last run of its project).

| Check                                                                                   | Result                                                           |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Jest, agent-sdk                                                                         | Pass: store (5 spec files), adapter, `register.provider-session` |
| Jest, memory-curator                                                                    | Pass: 4 trigger spec files, 255 tests                            |
| Jest, task-end-hook                                                                     | Pass: 2 files, 99 tests                                          |
| Jest, skill-synthesis                                                                   | Pass: 2 files, 13 tests                                          |
| Jest, vscode-lm-tools                                                                   | Pass: `session-namespace.builder` (20), `session-tools` (137)    |
| Jest, rpc-handlers                                                                      | Pass: 4 carry-over files, 176 tests                              |
| tsc lib and spec: agent-sdk, memory-curator, task-end-hook                              | Pass                                                             |
| tsc lib: skill-synthesis, platform-cli                                                  | Pass                                                             |
| tsc spec: skill-synthesis; lib and spec: vscode-lm-tools, rpc-handlers; lib: cli-engine | **FAIL**, only the three errors below                            |
| ESLint, 27 changed files                                                                | 0 errors, 9 warnings (see note)                                  |
| `tools/di-lint/check-injects.ts`                                                        | Pass                                                             |

The remaining type errors come from the `custom-acp` vendor union, in files that B4 did not touch:

- `cli-agent-runtime/.../provider-session/provider-session-lane-handle.ts(638,9)`
- `rpc-handlers/.../provider-session-host/provider-session-open-request.ts(420,66)`
- `rpc-handlers/.../handlers/provider-rpc.handlers.ts(442,54)`

`vscode-lm-tools` lib passed earlier today, before the first of these errors appeared. Run these
five tsc checks again when the union work is complete.

Notes:

- ESLint had no Nx project graph, so it skipped the module-boundary rule. CI must check it.
- Warnings: seven `max-lines`, one unused `SessionEndCause` import that is also in HEAD, and one
  non-null assertion in the adapter spec.
- No Electron app check ran: no `tsconfig.app.json` tsc and no start of the app.

Specs: new `session-metadata-store.background-use.spec.ts`; new cases in the existing specs of the
adapter, memory trigger, close-curate, skill trigger, carry-over and session namespace. Each gate
has a marked case and an unmarked case.

**Child settlement is not tested end to end.** One spec shows that a marked session still announces
its end once with its id. Another shows that the memory trigger skips it. The real spawner is in
`cli-agent-runtime` (B1), so no spec runs it with a marked session.

## Files changed

- agent-sdk: `index.ts`, `di/register.ts`, `di/tokens.ts`, `privacy/background-use.ts` (new),
  `session-metadata-store.ts` (+ new spec), `provider-session/provider-session-chat-adapter.ts`
  (+ spec), `provider-session/provider-session-chat-ports.ts`
- memory-curator: `di/tokens.ts`, `ports/session-background-use.port.ts` (new),
  `triggers/memory-trigger.service.ts` (+ spec)
- task-end-hook: `index.ts`, `di/tokens.ts`, `di/register.spec.ts`,
  `ports/session-background-use.port.ts` (new), `steps/close-curate.step.ts` (+ spec)
- skill-synthesis: `triggers/skill-trigger.service.ts` (+ integration spec)
- rpc-handlers: `chat/session/chat-carry-over.service.ts` (+ provider-session spec)
- vscode-lm-tools: `mcp-core/session-tool-handlers.ts`,
  `namespace-builders/session-namespace.builder.ts` (+ spec), `ptah-api-builder.service.ts`

Prettier also reformatted existing lines in `close-curate.step.spec.ts`, so its diff is larger than
the change.

## Decisions

| Decision                                                                  | Reason                                                | Reversible |
| ------------------------------------------------------------------------- | ----------------------------------------------------- | ---------- |
| Gate in the namespace builder and API builder (1A)                        | Approved by the coordinator                           | Yes        |
| Keep the session-end notification, gate the learner only (2A)             | Approved; a skip would leave child sessions unsettled | Yes        |
| Refuse to open when the mark cannot be set                                | A session must not run unmarked                       | Yes        |
| A resumed session follows its stored mark                                 | The mark is sticky and set at creation                | Yes        |
| The memory task-end pass returns the existing gate `session-end-disabled` | No new member in a shared union                       | Yes        |
