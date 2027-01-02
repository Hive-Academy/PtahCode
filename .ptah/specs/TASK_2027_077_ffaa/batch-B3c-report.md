# Batch B3c report: cli-agent-runtime fixes and privacy gate

Verdict: items 1 to 3 are done and their focused checks pass. Item 4 needed no edit.

## Changes

Paths are relative to `libs/backend/cli-agent-runtime/src/lib/`.

1. **Type error fix**, `cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts`.
   `custom-acp` now gives `buildTaskPrompt` no CLI; each built-in profile still passes its own
   vendor. No spec was added: the existing handle spec covers the built-in profiles.
2. **Handoff gate**, `session-children/session-handoff.service.ts` and `session-handoff.port.ts`.
   - A caller marked background-use-off is refused with the new code `session-private` and the text
     `this session is private`.
   - The caller can be named by its tab id, so the gate checks the caller id, the tab id and the
     real session id of the live record.
   - The gate is inside `guardAndStart`, after the live caller is found, because the real id is not
     known earlier. It is before the child branch, so a marked child cannot start a successor either.
   - If the reader throws, no session starts (`session-start-failed`).
3. **Read gate**, `session-children/session-spawner.service.ts`. For a marked child, `read` does not
   read the transcript. It returns `available: false` with the text `this session is private`.

Specs changed: `session-children/session-handoff.service.spec.ts` (marked caller, marked child,
reader failure, unmarked caller, no reader) and `session-children/session-spawner.service.spec.ts`
(marked and unmarked child; the existing read specs run without a reader).

## New result code and its consumers

`SessionHandoffRefusalCode` has the new member `session-private`. The MCP handler
`session-tool-handlers.ts` prints any refusal as `refused (<code>): <detail>`, so no mapping was
needed and `vscode-lm-tools` is not edited.

## Lane outcomes (item 4): no edit

`libs/backend/lane-outcomes` does not read chat transcripts. `LaneOutcomeRecorder.recordSubagentEnded`
does receive the last message of a subagent in an event. It parses the message for written files and
review verdicts. Its code comment says that the text is not logged or stored. It also writes a run
row that holds the parent session id. This is not gated.

## Verification

Run through `verify.mjs --exec --light`. Logs: `.ptah/tmp/p1-b3c-*.log`.

| Check                                                              | Result                        |
| ------------------------------------------------------------------ | ----------------------------- |
| Jest `cli-agent-runtime`: handoff, handoff-ack, spawner, lane handle | 4 suites, 544 tests passed    |
| Jest `vscode-lm-tools`: `session-tools.spec.ts`                    | 137 tests passed              |
| tsc `cli-agent-runtime`, lib and spec                              | pass                          |
| tsc `vscode-lm-tools`, `platform-cli`, `cli-engine` (lib)          | pass                          |
| ESLint, 6 changed files                                            | 0 errors, 11 warnings         |

The first `cli-engine` run failed on `customAcpOf` in rpc-handlers `provider-session-pool.ts`, a B3a
file. A later run passed with no change from me. The warnings shown in the output (file length,
non-null assertions, one unused variable) are not on lines that I added. `apps/ptah-electron` was not
checked.

## Decisions

| Decision                                                   | Reason                                                                                                    | Reversible |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| Use `SDK_TOKENS.SESSION_BACKGROUND_USE` from agent-sdk     | This library and both service files already import agent-sdk; ESLint passes. No local token is needed      | Yes        |
| `read` returns `available: false`, not a refusal code      | The refusal type is shared with `send` and `close`; a new member broke their types                        | Yes        |

## Open points

- `buildTaskPrompt` throws if a lane has a role and no CLI. A custom ACP lane with a role would fail
  there. Define role text for custom agents before they can run as lanes.
