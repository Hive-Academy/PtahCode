# Fix round A report: background-use mark

Verdict: all six items are done and tested. Two limits need your decision (see "Open points").

Paths are relative to `libs/backend/`.

## Items

| #     | Item                                                                                                 | State | Where                                                                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 i   | Explicit `on`/`off` stored for a custom session; absent counts as off                                | Done  | `agent-sdk/src/lib/session-metadata-store.ts` (field, `_saveInternal`, `persistMetadata`, `declareCustomSession`:3023); `agent-sdk/src/lib/privacy/background-use.ts` (`hasBackgroundUseOff`) |
| 1 ii  | A failed read answers `true` for a known custom session, else `false` and a warning                  | Done  | `session-metadata-store.ts`:3030                                                                                                                                                              |
| 1 iii | A resume with an unreadable or missing mark closes the synchronous gates and tries to store the mark | Done  | `agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts`:643, 680                                                                                                                |
| 1 iv  | A resume of a custom session without a marker is refused (`unavailable`)                             | Done  | same file, :643                                                                                                                                                                               |
| 2     | The mark follows the switch on resume, on reuse and before every turn; `on` never clears it          | Done  | same file, :643, :663, called at :423 and :811; comment in `provider-session-chat-ports.ts`                                                                                                   |
| 3     | `ptah_session_start` is refused for a marked caller                                                  | Done  | `vscode-lm-tools/src/lib/code-execution/namespace-builders/session-namespace.builder.ts`:164                                                                                                  |
| 4     | Peer relay always has a `peer` origin; the sender check falls back to `providerId`                   | Done  | `agent-sdk/src/lib/peer-sessions/peer-session-messenger.service.ts`                                                                                                                           |
| 5     | PreCompact and `curate()` await the stored mark                                                      | Done  | `memory-curator/src/lib/memory-curator.service.ts`:396, :1020                                                                                                                                 |
| 6     | A marked session in the pass returns `gated`, not `failed`                                           | Done  | `memory-curator/src/lib/triggers/memory-trigger.service.ts`:1629, :1027                                                                                                                       |

`task-end-hook`: only the port comment changed. `skill-synthesis`: no edit; its gate reads the same
store and gets the new answer. `hasBackgroundUseOff` is also used by the carry-over service, so that
gate now fails closed for a custom record without the field.

## Behaviour to know

- **Reuse.** The options of an open session are from its first open, so they cannot show a changed
  switch. For an unmarked custom session the adapter calls `prepare({}, id)` again before each turn
  and on a reuse without a prompt. If `prepare` fails, the turn fails. Marked sessions and other
  providers have no extra work.
- **`on` in the open options.** rpc-handlers sends no field for `on`. Options without the field are
  read as `on`, as the port comment says. A new custom session with no open options is marked.
- **Transient read failure on resume.** If the read fails and the following write succeeds, a session
  that was `on` becomes `off` for good. This is the chosen fail-closed design.
- **`curate()`** checks the mark when the pass runs, before any model call, not when the call is
  queued. So coalescing stays synchronous and the newest mark decides. A refusal is `stalled`.
- **Peer relay.** The relay turn now shows as a peer message in the sending session, not as the
  user's message.
- **PreCompact in `memory-trigger.service.ts`.** No edit: it only gives the synchronous hold check.
  The awaited check is in the curator.

## Open points

1. **A failed read after a restart, for a custom session that was not resumed.** The process does not
   know that it is custom, so the answer is `false` with a warning. A boot scan or a task close-out
   in that state can read the transcript if its own read works. This follows from decision (ii).
2. **Other tools that take a brief from a private caller.** `ptah_agent_spawn` and
   `ptah_cron_create` are outside `session-namespace.builder.ts` and I did not change them or check
   what they store. `ptah_session_send` to an existing child is also not gated.
3. **Id shape.** An Anthropic provider whose id looks like `acp-<x>` and whose session record has no
   `backgroundUse` counts as marked. Fix round B must keep such ids impossible (logic review m2).
4. **Switch turned off, chat not used again.** A session is marked only on its next resume, reuse or
   turn. Until then a session created with `on` stays readable for background work.

## Decisions

| Decision                                                                                       | Options                                             | Reason                                                                                        | Reversible |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------- |
| New marker method `declareCustomSession(id, 'on'?)`                                            | Method on the marker, or a field in `identity.save` | `identity.save` is in rpc-handlers, outside the write set                                     | Yes        |
| Check the switch before every turn                                                             | Only in `resumeSession`, or every turn              | An open chat sends through `sendMessageToSession`, so `resumeSession` alone misses most turns | Yes        |
| A failed mark write on resume is logged; the resume continues only if the mark holds in memory | Log, or refuse                                      | Your decision (iii); later writes of the record carry the mark                                | Yes        |

## Verification

All runs used `verify.mjs --exec --light`. Logs: `.ptah/tmp/p1-fixA-*.log`.

| Check                                                                                        | Result                           |
| -------------------------------------------------------------------------------------------- | -------------------------------- |
| Jest agent-sdk, 4 files (store mark, adapter, peer messenger, store)                         | 509 passed                       |
| Jest agent-sdk, provider-session store and register specs                                    | 42 passed                        |
| Jest memory-curator, 4 files                                                                 | 468 passed                       |
| Jest vscode-lm-tools: namespace builder / session tools                                      | 21 / 137 passed                  |
| Jest task-end-hook `close-curate` / skill-synthesis trigger                                  | 92 / 5 passed                    |
| Jest rpc-handlers carry-over (4 files) / cli-agent-runtime handoff, unchanged consumers      | 176 / 108 passed                 |
| tsc lib and spec: agent-sdk, memory-curator, task-end-hook, vscode-lm-tools, skill-synthesis | Pass                             |
| tsc lib: platform-cli, cli-engine, cli-agent-runtime, rpc-handlers                           | Pass                             |
| ESLint, 16 changed files                                                                     | 0 errors, 6 `max-lines` warnings |
| `di-lint`, `degradation-audit` (run directly, without the lock)                              | Pass                             |

Rounds B and C edited other projects during these runs, so the rpc-handlers results are for the tree
at that time. Not run: the full test targets and the Electron app checks.
