# Standalone Claude Agent SDK cancellation repro

**Conclusion — not reproduced.** All nine runs outside Ptah received a native
background-task completion notification and executed the subsequent Bash call
successfully. The notification alone was insufficient to trigger the failure
in this setup. The hosted transcript establishes that Claude Code produced the
cancellation result. The source of the hosted abort remains undetermined.
These runs covered the notification path. Resume was outside this matrix.

## Launch and steps

- Windows, Node v26.13.1, Claude Agent SDK 0.3.329. The SDK package version
  matched both the worktree and main checkout installations.
- The SDK spawn hook recorded
  `C:\Users\<user>\.local\bin\claude.exe`, version 2.1.332. Git Bash was
  set explicitly to `C:\Program Files\Git\bin\bash.exe`.
- Ptah passes streaming input and an explicit executable override, defaults
  to permission mode `default`, and uses user/project/local settings on
  its standard route. Source references are
  `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1082,1148`
  and `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1370,1801–1805,1915–1918,1974–1977,2086–2088`.
- From the repository root, run
  `node .ptah/specs/TASK_2026_2357_e61c/repro/repro.mjs A 1`.
  Repeat with B and C and run numbers 2 and 3. The script appends records
  tagged by run number. It uses the task's `repro/cwd`, model
  `claude-haiku-5-5`, `maxTurns: 5`, a Bash-only tool list, strict MCP
  configuration, and a wall-clock abort timer set to 175 seconds after the
  executable version check. All observed runs finished well within 3 minutes.
- The prompt requests background Bash `sleep 8 && echo done`, ends the
  initial turn, then requires Bash `echo after` upon the native completion
  notification. A and B keep the AsyncIterable open after its first message.
  C passes a string. A and C allowlist Bash. B returns allow from
  `canUseTool`. B3 additionally sets a per-query `ask: ['Bash']` rule to
  exercise the callback. The final script retains that rule for B.
- Runs 1 and 2 used an abort for cleanup after the successful follow-up
  result, producing a harness-level “Operation aborted” exception after
  completion. Run 3 closed the iterator after the result and added debug logs.

## Results

Timings are local SDK receipt deltas in milliseconds, in run order. Each
follow-up returned `is_error: false` with content `after`.

| Variant | Runs | Cancelled | Callback | Notification → tool use | Tool use → result |
|---|---:|---:|---|---|---|
| A, streaming | 3 | 0 | Unconfigured | 1292 / 1229 / 1276 | 297 / 291 / 373 |
| B, streaming with callback | 3 | 0 | B1 and B2 skipped. B3 ran for both tools with live signals. | 1294 / 1222 / 1269 | 289 / 304 / 341 |
| C, string prompt | 3 | 0 | Unconfigured | 1234 / 1254 / 1276 | 283 / 303 / 361 |

## Evidence

- `repro/out-A.jsonl` lines 37/49/53, 108/120/124, and 178/188/192
  show notification, follow-up tool use, and matching successful result.
- `repro/out-B.jsonl` lines 44/55/59, 111/122/126, and 181/192/197
  show the same sequence. B3 emitted two timestamped `canUseTool` records
  with `aborted: false`, including one for the follow-up tool ID.
- `repro/out-C.jsonl` lines 38/49/53, 106/117/121, and 174/185/189
  show the same sequence for a string prompt.
- Native transcript copies were blocked. Claude Code reported `EPERM` creating
  the project directory under `%USERPROFILE%\.claude\projects`
  (`repro/debug-B-3.log:137,166`). The standalone SDK message captures are
  available for all nine runs.
- The earlier hosted trace shows native notification at transcript lines
  528–533, then Bash use and a matching cancelled result at 534–535, 20 ms
  apart. The hosted permission log had no callback entry for that tool ID.
  Source: `D:\projects\PtahCode\.ptah\tmp\phantom-denial-research.md`.

## Next step

On the next hosted occurrence, correlate the session and tool ID with each
`query.interrupt()` call in
`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts`
and query-abort paths in its sibling `session-query-executor.service.ts`.
Capture caller origin and abort timing alongside the native notification
queue event. If the host trace shows a live query with no interrupt, collect
native abort-phase diagnostics and replay the hosted case's background
transition after the original Bash timeout.
