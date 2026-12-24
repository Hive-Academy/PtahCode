# E0 results: experiment 2 (hook timeouts) and experiment 4 (replay across upgrades)

Lane: gemini position, run by Claude Opus 5.6 (decision 34). Date: 2026-12-23. All times in the traces are milliseconds from the start of the turn.

| Experiment | Verdict |
| --- | --- |
| 2, hook timeout ceiling and hook failure | **PASS**, with one gap: a hook that throws lets the tool run. The Ptah gates catch their own errors today. |
| 4, replay across upgrades | **PASS** for the projection design in the plan. **FAIL** for the item size limit: a baseline record goes above 1 MiB after about 16 normal file reads. |

Live Claude queries used: **7 of 40** (`claude-haiku-4-5`, all in experiment 2).

## Versions

| Item | Version |
| --- | --- |
| Claude Agent SDK, installed | 0.3.329 |
| Claude Code, bundled with the SDK | 2.1.329 |
| Claude Code, installed on this PC | 2.1.355 |
| Released Ptah | tag `electron-v2.1.4`, commit `d9fb6240df` |
| Node | 26.15.0 |

At commit `dd97812fa6` of this branch there was no code difference from the tag in `libs/worker-protocol/src`, `worker-runtime/src`, `worker-host/src`, `machine-connection.ts` and the renderer `session-event-reducer.ts`. The findings about the released code are thus also true for the branch at that commit. Later edits by other lanes are not included.

## What was real and what was simulated

| | Experiment 2 | Experiment 4 |
| --- | --- | --- |
| Real | SDK, both CLI processes, hook transport, allow rule `mcp__ptah__*`, HTTP MCP server named `ptah`, Ptah gate source (`gateway-approval-gate.ts`, `cron-approval-gate.ts`), composed as in `sdk-query-options-builder.ts:1731-1749,1884-1893` | Released worker server, connection, log, writer, fan-out, transcript, `createRemoteSessions`, `WorkerClient`, `MachineConnection`, renderer reducer, loopback WebSocket, SIGKILL |
| Simulated | The model (a scripted loopback endpoint), except in the 7 live queries. The tool is a counter. The user is a timer. | The profile 2 worker (`ProtoLog`, a prototype of the plan), the engine, the renderer store glue (restated from `MachinesStore`), and power loss (the file is cut to its last synced byte) |

## Experiment 2

### Results

Each row has the same result on both CLI versions, unless the row says otherwise.

| Check | Result | Evidence |
| --- | --- | --- |
| Control: allow rule, no hook | Tool runs, `canUseTool` is not asked | `invoked:1, callbacks:0`, also live |
| Ptah gateway and cron gate, no answer (scaled) | **PASS** | `prompt.open` 262, `prompt.settled by signal` 3262, tool result "Nobody answered the approval prompt…", `invoked:0`, also live |
| Same gates, user allows or denies | **PASS** | One prompt. One invocation for allow, zero for deny |
| Same gates, real 60,000 ms choice (CLI timeout stays 3600 s) | **PASS** | Held 60,000 to 60,001 ms, `invoked:0` |
| Prompt throws in the Ptah gate | **PASS** | "The approval prompt for this MCP tool call failed", `invoked:0` |
| A sibling hook returns `allow` | **PASS** | The denial of the gate wins, `invoked:0` |
| Turn is aborted during the hold | **PASS** | Prompt is cancelled, `invoked:0` |
| Host process gets SIGKILL during the hold | **PASS** | `invoked:0`, the CLI process stops after about 2.1 s |
| Own deadline 1000, 250, 100 and 25 ms before the CLI timeout | **PASS** | Denied with the Ptah text each time |
| CLI timeout ends first (hook silent, late, or host event loop blocked) | **PASS, the CLI blocks the call** | "PreToolUse hook did not respond before its timeout (host client may be unreachable). The tool call was not executed", `invoked:0`, also live |
| Values 7200, 86400, 2147483, 2147484 and 4294968 s, denial after 5 s | **PASS** | The denial is used. No early timeout from a 32-bit overflow. This does not prove a hold of that length |
| **Negative control**: hook throws, or returns invalid output, `onFailure` not set | **The tool runs with no approval** | `invoked:1`, throw case also live |
| Same with `onFailure: 'block'` | Blocked | "failed; blocking because onFailure is \"block\"", `invoked:0`, throw case also live |

### Real one-hour holds

Run once, 14:12:34 to 15:14:16 UTC, all cases in parallel, one process for each CLI version. Both versions: 8 of 8 as expected.

| Case | CLI 2.1.329 | CLI 2.1.355 | Tool invocations |
| --- | --- | --- | --- |
| L1 gateway gate, product values | Denied at 3,570,009 ms | Denied at 3,570,028 ms | 0 |
| L2 cron gate, product values | Denied at 3,570,000 ms | Denied at 3,570,023 ms | 0 |
| L3 silent hook, `timeout: 3600` | CLI blocks at 3,600,000 ms | CLI blocks at 3,600,000 ms | 0 |
| L4 `timeout: 7200`, denial after 3700 s | Denial is used | Denial is used | 0 |
| L5 silent hook, no `timeout` value | CLI blocks at 600,000 ms | CLI blocks at 599,999 ms | 0 |
| L6 `canUseTool` held 3700 s, then allow | Tool runs after the answer | Same | 1 |
| L7 `AskUserQuestion` held 3700 s, then answered | The model gets the answer "B" | Same | not applicable |
| L8 **negative control**, hook throws at 3570 s | **Tool runs** | **Tool runs** | 1 |

There is no 3600 s cap in the CLI: a value of 7200 s works for at least 3700 s. A hook without a `timeout` value has a limit of 600 s.

### Findings

1. **The CLI is fail-closed on a hook timeout.** The comment in both gate files says that a timeout lets an allow rule run the call. That is not true for 2.1.329 and 2.1.355. Older CLI versions were not tested, so keep the Ptah deadline and its margin.
2. **The CLI is fail-open when a hook throws.** Ptah does not set `onFailure`. The two gates catch their own errors, so they are safe today. A new error path outside that `catch` would run the tool with no approval.
3. `onFailure: 'block'` closes that gap. The SDK declaration says that the query then fails at startup on a Claude Code that does not support the option. Ptah can launch the CLI of the user, so check its version first.

### Not proven

- CLI versions before 2.1.329.
- Holds longer than 3700 s, and a computer that sleeps during a hold.
- Host event loop blocked with a live model. The scaled probe used the scripted model.
- The 5-minute automatic answer of `AskUserQuestion` in the product (`ask-user-question.service.ts:29`). This probe tested the SDK callback, not that service.

## Experiment 4

### Results

| Check | Result | Evidence |
| --- | --- | --- |
| Released worker and released client, one stream | Reference | 15 records, 1 connection, saved in `frozen-v1.json` |
| Released pair, SIGKILL in a turn | PASS | Replay continues, `worker:turn.interrupted` is added |
| Released log and live cursor 14, SIGKILL, then the profile 2 prototype | **PASS** | Same epoch, `resent:0`, `wrongRecords:0`, same screen |
| Visible and hidden records, live | **PASS** | 40 canonical records, 22 legacy records, 1 connection, 0 replays |
| Attach from each saved cursor 0 to 15, hidden tail | **PASS** | 16 of 16 suffixes are exact, 0 parser errors |
| Hidden records only, across a reconnect | **PASS** | `last 8, target 8`, 0 replays |
| New baseline while records arrive | **PASS** | Same screen |
| 32 random runs: 5742 appends, 155 socket drops, 35 SIGKILL | **PASS** | 0 bad runs. The released pair also has 0 bad runs |
| **Negative control**: hidden records go to the old client | Reconnect loop | 100 closes, `last:1` |
| **Negative control**: hidden records use up legacy numbers | View stops at the gap | `last:1, held:7, recovery:'streaming'` |
| New app sends `{min:1,max:2}` to the released worker | **PASS** | It selects 1 |
| **Negative control**: extra `hello` key, or `{min:2}` | Refused | `INVALID_PARAMS`, `VERSION_MISMATCH` |

The reference screen comes from the log file, read by the parent process, and one pass through the released reducer.

### Defects and limits

1. **Baseline records above 1 MiB break the released client (real).** One record above the limit gave 54 closes and 54 connections in 1.2 s with the retry delays divided by 50. The client never recovers. One record just below the limit arrives.
   Real CLI tools wrote disposable transcripts, and the released history reader converted them:

   | Session | Largest event | Baseline frame |
   | --- | --- | --- |
   | 1 command with 1 MB output | 2,613 bytes | 4,654 bytes |
   | 4 source files read (40 to 70 KB each) | 79,084 bytes | 270,118 bytes |
   | 12 source files read | 79,084 bytes | 795,983 bytes |
   | 24 source files read | 79,084 bytes | **1,509,327 bytes, refused** |

   The largest single event is far below the limit. The sum of the events is the problem. Live MCP results, images in live records and user sessions were not measured.
2. **The released order "publish, then sync within 1 s" can show wrong records (loss simulated).** After the cut, the worker uses the same numbers again in the same epoch. The client keeps old records and drops new ones. It reports that it is up to date. SIGKILL alone does not cause this.
   "Sync before publish" gives the correct screen in the same test. The negative control with the released order fails.
3. **The released client can stop with a gap (real client, simulated store glue).** The user opens a session while the machine is offline, records arrive, and the connection returns. In 3 of 8 runs with the released worker and 5 of 8 with the prototype, the view stopped (`missing:[9,17], held:40, recovery:'streaming'`). A manual Refresh fixed it each time. The projection is not the cause.
   The trace shows the missing record one time only, as `9:detached`. The automatic attach of `MachineConnection` delivers records while the view is still detached, and the view drops them. The view then attaches from 0, but the client does not deliver those records again. The probable place is the cursor check in `event()` (`machine-connection.ts:341`).
   The race depends on timing. A later run gave 4 of 8 and 0 of 8.
4. **Rollback to 2.1.4 depends on the file layout (prototype files, real released worker).**

   | Layout of the canonical log | Result with the released worker |
   | --- | --- |
   | Hidden records in `events/<id>.jsonl` | **The worker does not start**: `TranscriptUnavailableError`. One such file stops all sessions |
   | Separate file, v1 file not updated | It starts, but 15 records are missing, and records of the rollback period are lost after the next upgrade |
   | Separate file, and each visible record also goes to the v1 file | **PASS**: no record lost, and the next upgrade also continues |

### Not proven

- The real profile 2 worker and client. They do not exist yet.
- A real power loss.
- A second, profile 2 view with its own epoch.

## Consequences for the plan

| Batch | Consequence |
| --- | --- |
| P1 | Use `frozen-v1.json` as the input for the v1 fixture. The condition for `Part` in the E0 table is met: a real item is above 1 MiB. Decide between `Part` and a baseline split at event boundaries. The split is simpler, because the largest measured event is 79 KB. |
| R1 | The design holds: keep the v1 epoch, and give each visible record the next legacy number. Sync before publish is necessary. **Change:** do not write hidden records to `events/<id>.jsonl`. Use a separate canonical file and also append each visible record to the v1 file. |
| P2, R3, H2 | Add the bounded assembly or the split baseline. The old client cannot use either one, so H2 must also keep each v1 baseline and snapshot below 1 MiB, or large sessions stay broken for old clients. This needs a decision on what the old client then sees. |
| M1, I2 | M1 must fix the cursor race in `machine-connection.ts` (defect 3), or new chat gets the same stop. I2 adds the "open while offline" test. |
| S2, Q0 | Keep the choices 60,000 and 3,570,000 ms. Both are proven for both hooks. The SDK sets no limit up to 3700 s on ordinary waits and questions, so "no limit" is possible there. Set `timeout` on each hook that waits, because the default is 600 s. Correct the timeout comment in both gate files. Add `onFailure: 'block'` where the CLI supports it. |
| C1 | Repeat the gate checks through the real adapter. |
| V1 | Run the frozen reader with: every cursor, hidden tail, a baseline above 1 MiB, open while offline, and rollback to 2.1.4. |

No result blocks the start of P1.

## Commands to repeat

Run from the worktree root. Scripts and logs are in `.ptah/tmp/2589/`.

```bash
node .ptah/tmp/2589/hooks.mjs                      # scaled, about 30 s, bundled CLI
node .ptah/tmp/2589/hooks.mjs --only=host-stall    # separate, because it blocks the event loop
node .ptah/tmp/2589/hooks.mjs --sixty              # real 60 s choice
node .ptah/tmp/2589/hooks.mjs --live               # 7 live queries
node .ptah/tmp/2589/hooks.mjs --long               # real holds, about 62 minutes
# add --cli="$(realpath ~/.local/bin/claude)" for the installed CLI
node .ptah/tmp/2589/replay.mjs                     # all replay checks, about 30 s
node .ptah/tmp/2589/replay.mjs --size              # item sizes
```

`replay.mjs` prints FAIL for the defects above. That is the expected output. It ends with 17 pass and 8 not-ok: the size limit, the power-loss defect, two rollback layouts, and four lines for the cursor race. The race lines can change between runs.

## Isolation and cleanup

- All processes were started by the scripts, recorded by process ID and start time, and are gone. The last scan at 15:14:17 UTC found no `hooks.mjs`, `replay.mjs` or CLI process of these probes. Each log ends with `alive 0`, and cleanup had to kill none.
- All `/tmp/e0h-2589-*` and `/tmp/e0r-2589-*` directories are removed.
- Each worker had its own temporary home and a loopback port from 20000 to 29999. The probes did not use `~/.ptah`, the installed app, remote-pc or a real session.
- For the live queries, the CLI found the normal login itself. The script did not open or print a credential.
- No product file was changed. Files written: this report, and `hooks.mjs`, `replay.mjs`, `frozen-v1.json` and logs in `.ptah/tmp/2589/`.
