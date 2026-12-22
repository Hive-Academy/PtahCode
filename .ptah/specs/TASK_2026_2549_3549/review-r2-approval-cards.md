Verdict — Changes needed

## High — A live agent tile can still hide an approval

`libs/frontend/chat-streaming/src/lib/permission-handler.service.ts:255`

The new filter checks only `isTaskTool`. The tree builder also recognizes dispatch
names and streamed input containing `"subagent_type"` or `"subagentType"`
(`libs/frontend/chat-execution-tree/src/lib/builders/tool-node.fn.ts:54-68`).
For example, a Claude MCP tool with a custom name can stream a `subagent_type`
argument with the flag false. While approval is pending there is no result,
so the builder creates a placeholder agent. The tile searches only child tools,
but the filter counts the parent as an inline tool and suppresses its fallback.
The user has no card in chat to answer. This also affects a provider sending
`Agent` without the optional flag. Pi itself sets the flag.

Use the same node classification for both live approval lookups and rendering.
Invalidate the active lookup cache at lines 355-363 when classification changes
under the same tool ID. Test a streamed input that changes a tool to a placeholder
and verify one parent fallback and no extra card for its ordinary child.

## Low — The timeout test misses duplicate decisions and removals

`libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-approval-presentation.spec.ts:120-143`

Two identical declines or two identical removal broadcasts would still pass the
argument and last-call checks. Assert one response and one auto-resolution for
the wire ID after the late answer. Also advance past the deadline after an early
answer or cancellation and assert no timeout broadcast.

## Checks

- Read all five files in the diff from `7d1897fede` to `HEAD`. Traced Pi parent
  and child IDs, Claude and Codex starts, live and finalized trees, active and
  inactive panes, tool cards, agent tiles, bubbles and the chat fallback.
- Traced host timers, the approval sink, answer, abort, session disposal and
  renderer cleanup. The first terminal path takes the pending entry before
  replying. I found no double decision in the implementation.
- Checked that the fake values enter the MCP fixtures and failure paths and
  that assertions reject them in exposed data and warnings.
- Ran the three changed Jest specs individually. 110 tests passed. One existing
  renderer cleanup test was skipped. Renderer review was source-only.

## Second round

Final verdict — Approve. Both findings are closed. No remaining findings.

- Reviewed the six files in `git diff c7a1e9353d -- libs apps`. The tree and
  permission handler now share dispatch detection. The cache tracks inline
  IDs, so streamed input can move the parent to fallback and keep the child inline.
- Timeout tests count decisions and broadcasts after a late answer, an early
  answer and cancellation. The watcher tests retry writes every 400 ms, allow
  the 50 ms debounce to finish, require a callback and clear the retry timer.
- Focused Jest runs for permissions, tree builders, approval presentation and
  Pi composition passed 182 tests with one existing skip. I did not run macOS CI
  or a rendered Electron session.

## Third round: Windows rewind

Verdict — Approve. No new correctness findings in the two-file diff.

- The target gets one close attempt on success, early return or error, even if
  close throws. The probe and temporary file have separate cleanup. Only the
  synchronous close now intervenes before rename or unlink. The existing gap
  between validation and mutation remains. Neither operation is conditional.
- Checked restore, replace, append and copy. No further Windows failure stood
  out for writable regular files. The temporary file supports fchmod and fsync.
  The open flags and consistent short-path spelling look compatible. Numeric
  file IDs can lose precision, but equal IDs still compare equal.
- All 8 checkpoint tests passed on Linux. The new test checks both operations
  for open targets. Windows CI still needs to confirm the diagnosis and fix.
  See [libuv on Windows](https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c)
  and [Node path handling](https://github.com/nodejs/node/blob/v22.x/lib/fs.js).

## Coordinator response

- The live agent tile finding is fixed: the tree and the approval lookup share
  `isAgentDispatchStart`. The timeout tests count decisions and removals.
- Window test with a fake server and a fake key: plan approval, sub-agent cards,
  an expired card, rewind and fork passed in both themes. The leak check passed.
- That test also showed a wrong text for a Pi chat without a saved model. It now
  asks the user to check the selected Pi model. Codex asked for this careful
  wording, because a consent storage failure can also make Pi unavailable.
