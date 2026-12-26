# B4a fix round 1 report

All nine findings and the degradation audit site are corrected. Each new or changed test ran before the
correction ("red") and after it ("green"), except where the table says otherwise.

| Finding | Change | Test | Red | Green |
| --- | --- | --- | --- | --- |
| B1 | `onAbort` starts the shared cancel and then `stopAfterGrace`, so the process always stops. This also applies when an explicit Stop is in progress. An explicit Stop alone keeps a healthy process | `B4a abort cancels once ... only an abort stops the healthy process`; `B4a close during an explicit Stop still stops the process` (answered, not answered); `B4a rolls back a synchronous dispatch throw ... legacy abort`. The two tests that expected the fault are corrected | `close()` or the exit never came: 4 timeouts | pass |
| S1 | `trimTurn` keeps the first start of each root while rows of that root remain, and always the start of the newest root. An old, empty root start is removed with the normal `count` and `chars` accounting. A late row of a removed root is not stored | `keeps the start of the root after a steer past the row / character budget`; `keeps an old root start while its late tool rows remain, then drops both` (pool spec); `shows a live delta after a replay only if the replay kept the start of its root` (renderer) | Only `t:assistant` had a start: 3 failures. The renderer test did not fail: it shows why the start is necessary | pass |
| S2 | One helper, `showsPendingStatsOnLastRootOnly`, reads `messageEventIds`. Both renderers use it | The split-usage test in each renderer spec, with input from the real projector, accumulator and tree builder (`testing/steered-turn.ts`) | Both roots showed 37,000 tokens: 2 failures | pass |
| M1 | Stop after the active reply settled does not set `turnCancelledByPtah` and does not abort approvals. It waits for the settlement | `B4a Stop during the grace joins settlement and keeps the completed turn` | No `usage` event | pass |
| M2 | After an exit, the runtime waits for the end of stdout (at most 1 s; the transport itself ends it after 500 ms). A failure then names the exit. A rejected key gives `auth-required` | `B4a process exit during a steered turn` (reply in the pipe, exit code, key rejection); the exit and close test now asserts the message | Reply lost; "The agent connection ended."; `process-exited` for the key | pass |
| M3 | The bubble also goes to the owner tab and to the background tabs of the session, with the same exclusion and deduplication | `adds the steer bubble to its owner after the workspace changed` | No bubble in the background tabs | pass |
| M4 | Tests for B1, S1, S2 and M1 as above, and for a steer with a pending approval. `b4a-report.md` is corrected | `B4a refuses a steer while an approval is pending and accepts it afterwards` | Passed at once: only the test was missing | pass |
| N1 | `AcpSteerNotSentError` marks guard refusals and a throw of `conn.prompt`. Only these, and the checks before the dispatch, get `preSend` | `B4a does not mark a failure after the dispatch as pre-send` | `preSend` was `true` | pass |
| N2 | `toolOwners` keeps the owner message ID. `toolStarts` holds only tools with a presentation or a task flag, as before B4a | `B4a keeps ignoring a late presentation of a tool that started without one` | An updated `tool_start` was sent | pass |
| Audit | `// degradation-audit: reported` comment at the `catch` in `interruptAntigravity`. The logged text is now also redacted | `check-degradation.ts` | Failure taken from the brief, not run again | 0 unsuppressed sites |

## Files outside the B4a write set

- `libs/frontend/chat/src/lib/services/steered-turn-stats.ts` (new): the shared helper.
- `libs/frontend/chat/src/lib/testing/steered-turn.ts` (new): test support only, not in the library build. It
  imports the backend projector across the scope tags, with the same marked exception as
  `remote-log-restart.integration.spec.ts` in `machines-ui`.
- `libs/frontend/chat/project.json`: the `test` inputs name the projector sources, so that the Nx cache sees a
  change there. `machines-ui` does the same.

`provider-session-pool.ts` is not changed.

## Checks

Logs are in `.ptah/tmp/b4afix-*.log`. Jest: `npx jest --config <project>/jest.config.ts --runInBand
--coverage=false --runTestsByPath <specs>`, under `node scripts/verify.mjs --exec --task <name> --`.

| Check | Exit | Result |
| --- | --- | --- |
| `acp-runtime`: provider-session-runtime, session-runtime, session-runtime-hardening specs | 0 | 238 passed |
| `rpc-handlers`: provider-session-pool spec | 0 | 100 passed |
| `provider-session-contracts`: flat-stream and cli-segment projector specs | 0 | 42 passed |
| `agent-sdk`: provider-session-chat-adapter spec | 0 | 195 passed |
| `worker-protocol`: chat-profile spec | 0 | 29 passed |
| `chat`: presentation store, follow-up queue, history replayer, transcript, message handler specs | 0 | 325 passed |
| `tsc --noEmit`, lib and spec: `acp-runtime`, `rpc-handlers`, `provider-session-contracts` | 0 | no errors |
| `tsc --noEmit`, `chat` lib | 0 | no errors |
| `tsc --noEmit`, `chat` spec | 2 | 391 errors, the same number as before B4a |
| `eslint` on all changed TypeScript files | 0 | 0 errors, 56 warnings |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | 0 | 0 unsuppressed sites |

## Decisions

- After a steer, a tool result for a root whose start was removed is not stored. Its tool card was removed before,
  and the gap notice shows the loss.
- The projector test "B4a rotates only the root ..." now starts its tool with a presentation. It depended on the
  behavior that N2 removes.

## Open problems and limits

- If a chat closes and agy does not answer the cancel, the event hub can end before the `terminal` event. The hub
  ends at the process exit. The view is closed at that time.
- If agy never answers an older prompt, Stop during the grace takes up to 5 s, and the process then stops.
- Not run: the `chat-streaming` spec type check (no file of that project changed in this round), a live agy, and
  the rendered Electron UI. The coordinator must run the visual check for the split totals.
