# E0 experiments 1, 3 and 5 · TASK_2026_2589_2d61

The plan stays valid only with the changes in "Consequence for the plan".

| Experiment | Verdict | Short reason |
|---|---|---|
| 1 Edit ordering, main agent and normal subagents | **PASS, with a host fence** | Without the fence, an edit can finish silently after the acknowledgment (ack). With the fence, 0 of 80 did. |
| 1 Edit ordering, subagent with its own `permissionMode` | **FAIL** | A subagent pinned to `acceptEdits` ignores Ask. A workaround passed. |
| 1 Exact effort, including `max` | **PASS** | The live change to `max` works. The ack alone is not proof of the tier. |
| 3 Cancellation before the ID | **PASS** | The retained handle stops the CLI. The sibling and the unrelated process stay alive. |
| 3 Background ownership | **FAIL** | A `setsid` child survives Stop. All shell children survive a hard CLI death. |
| 5 Receipts after a process crash | **PASS (simulated journal, real engine)** | At most 1 prompt for each key. No fabricated outcome. |
| 5 Engine after a worker crash | **FAIL** | The orphan CLI continues for about 3 s, or without a limit if a background child runs. It can edit files. |
| 5 Power loss | **NOT PROVEN** | Only a simulated loss of the journal was tested. |

## Versions and method

- Claude Agent SDK 0.3.329, Node v26.15.0, Linux 7.0.0-56. Date 2026-12-23.
- CLI 2.1.329 (bundled with the SDK) and CLI 2.1.355 (installed). All fake-model checks ran on both and gave the same verdicts.
- **Real:** the SDK, the CLI process, hooks, callbacks, files, shell children, signals.
- **Fake model:** a loopback HTTP server on a free port returned scripted tool calls. It also recorded the effort of each request.
- **Live:** the real API with the normal machine login. The CLI found the login itself. The scripts did not open the credentials file.
- **Simulated:** the admission limit, generation fence, journal, receipts and recovery rules. They are test code, not Ptah code.
- The options copy those of `sdk-query-options-builder.ts:2161-2360` that affect these checks. The probes used a direct `spawn`, not the Ptah off-thread spawner. No Ptah product code ran.
- Each query had a new temporary home and work directory outside the repository.

**Live queries used: 12 of 40.** Seven completed and five stalled with no API response for 30–90 s. Four of the stalls occurred while another probe query was live. All seven checks with a completed query passed. The cause of the stalls is unknown.

## Experiment 1 · edit ordering and exact effort

### Main trace, Auto-edit → Ask while edit A is held (live, `claude-haiku-4-5`)

```
hook.pre a (cliMode acceptEdits) → setter.call default → setter.ack (+0.8 ms, files old/old)
→ hook.release a → callback a (files old/old) → hook.post a → hook.pre b (cliMode default) → callback b
```

The CLI evaluates the mode **after** `PreToolUse` returns. Thus, a change acked while the hook is held applies to that same edit.

| ID | Check | Fake model | Live |
|---|---|---|---|
| 1a, 1L1 | Auto-edit → Ask, A held: A and B prompted | PASS | PASS |
| 1b, 1c | Change between edits, and two edits in one message | PASS | – |
| 1d | Ask → Auto-edit, A held: no prompts | PASS | – |
| 1e, 1L2 | Ask → Auto-edit, card of A open: the card stays, B is silent | PASS | PASS |
| 1g | Auto-edit → Plan: A and B reach the callback | PASS | – |
| 1h, 1i | Rejected setter: the promise rejects and the CLI mode does not change | PASS | – |
| 1l, 1n | Running foreground and background subagents follow the change | PASS | – |
| 1o | Subagent definition with `permissionMode: acceptEdits`, parent in Ask | **FAIL** | – |
| 1w | Same subagent, `PreToolUse` answers `permissionDecision: 'ask'` | PASS | – |
| 1f, 1m, 1L3 | Negative control, no setter: the assertion fails as expected | PASS | PASS |

In Plan, the CLI does not deny an edit itself. It asks the callback, and an allow writes the file. The Ptah callback must refuse it.

### The race that needs a fence

An edit that already left `PreToolUse` can finish after the ack without a prompt:

```
hook.release a → setter.call → setter.ack (files old/old) → hook.post a (files new/old), no callback
```

| Sweep, 40 runs for each cell | CLI 2.1.329 | CLI 2.1.355 |
|---|---|---|
| No fence (negative control): silent finish after ack | 29 | 20 |
| Host fence: silent finish after ack | **0** | **0** |

The tested fence does these steps:

1. Hold each new edit at `PreToolUse`.
2. Wait until each released edit reaches its callback or its `PostToolUse` or `PostToolUseFailure` hook.
3. Call the setter and wait for the ack.
4. Release the held edits.

A deny rule refuses an edit before `PreToolUse`, so it does not block the fence (1v). If the drain exceeds its limit, the probe refuses the change. That branch did not run. The fence covered `Edit` only, not `Write`, `NotebookEdit` or subagent edits in flight.

### Exact effort

| Request | `getSettings().applied.effort` | Effort in the HTTP request |
|---|---|---|
| Fresh `low`, `high`, `xhigh`, `max` | same as the request | same as the request |
| Live `medium` → `low`, `xhigh`, `max` | same as the request | same as the request |
| Live `max`, with `maxEffortLevel: high` | `high` | `high` |
| Live `max` on `claude-opus-4-5` | `high` | `high` |
| Live `max` on `claude-haiku-4-5` | `null` | absent |
| Live unknown tier | `medium` (unchanged) | `medium` |
| Negative control: Ptah mapping `max` → `xhigh` | `xhigh` | `xhigh` |

- In **all** live-change rows, the setter resolved successfully. Only `getSettings()` showed the lower tier before the prompt was sent.
- Live, `claude-sonnet-5-6` accepted fresh `max` and `low` → `max`. `getSettings()` showed `max`. The live HTTP request was not inspected.
- The comments at `session-control.service.ts:868,890` are wrong for this SDK: the flag layer has a `max` tier.
- `getSettings()` exists at run time, but `sdk.d.ts` does not declare it on `Query`.

By code reading only: `session-control.service.ts:798` changes the Ptah level before the setter call and does not restore it after a rejection. Then Ptah and the CLI disagree.

## Experiment 3 · cancellation before the ID and background ownership

The SDK published an ID, but the test host withheld it from admission until after Stop. Stop used the Ptah order: `interrupt()`, then abort.

```
question open (host ID null, slot 1/1, second start refused) → interrupt.ack → question signal aborted
→ abort → cli.exit (+35 ms) → no survivors, slot free → late ID "fenced" → next start ran
```

| ID | Situation | Result |
|---|---|---|
| 3a | Abort before any input | PASS |
| 3b, 3L | Unlimited question open (fake and live) | PASS |
| 3d, 3e | Foreground child, `run_in_background` child | PASS |
| 3f | Child that left the session with `setsid` | **FAIL**, child survives |
| 3g | Same child, supervisor kills the recorded process tree | **FAIL**, child is no longer in the tree |
| 3h | Same child, CLI started in its own cgroup scope | PASS, the child was the one member left |
| 3i | CLI killed with `SIGKILL`, background child | **FAIL**, child and its shells survive |
| 3j | Same, supervisor kills the tree recorded before the stop | PASS |
| 3c | Negative control, no stop | PASS, survivor seen, slot held, next start refused |

In every case the sibling query completed and the unrelated process stayed alive. In case 3f, the CLI exits normally. **CLI exit is therefore not proof that the work ended.**

The cgroup test used `systemd-run --user --scope`, so it needs a systemd user session. Windows and macOS were not tested.

## Experiment 5 · crash consistency

The test worker killed itself with `SIGKILL` at each point. A second worker opened the same journal and received the same key again. "Truth" is what the fake model saw.

| Kill point | Truth: prompts | Recovered state | Recovered answer |
|---|---|---|---|
| after reservation | 0 | `not-run` | – |
| after intent, before the SDK call | 0 | `unknown` | – |
| just after the send | 0 | `unknown` | – |
| after the model received the prompt | 1 | `unknown` | – |
| after the submission record | 1 | `unknown`, submitted | – |
| after the answer claim | 1 | `unknown`, submitted | recorded, delivery unknown |
| after the answer reached the model | 1 | `unknown`, submitted | recorded, delivery unknown |
| before settlement | 1 | `unknown`, submitted | recorded, delivery unknown |
| after settlement, before publication | 1 | `completed`, published once at boot | delivered |
| no kill | 1 | `completed`, published once | delivered |

- **5a:** all ten points PASS. The repeated key always returned the receipt.
- **5b:** a torn last record PASS at four points. A torn reservation runs once on the next delivery. This is correct only if the worker never replied before the sync.
- **5L live:** kill after submission, then the same key. The transcripts held one prompt and the state was `unknown`. PASS.

| Negative control | Result |
|---|---|
| 5c Redispatch of an unfinished receipt | More than one prompt seen |
| 5d Outcome guessed from "submitted" | Reported `completed`, truth was not complete |
| 5e Journal without sync, then lost (simulated power loss) | Two prompts seen |
| 5f Intent written after the SDK call | Reported `not-run`, but the prompt ran |

### The engine after the worker dies

The fake model asked for a file write 1 s after the worker received `SIGKILL`.

| ID | Situation | File written | CLI ended |
|---|---|---|---|
| 5g | Auto-edit, no host hook | **yes, FAIL** | after 3.0–3.1 s |
| 5h | Same, with a `run_in_background` child | **yes, FAIL** | not within the 4 s watch, child also alive |
| 5j | Auto-edit, `PreToolUse` host hook registered | no, PASS | after 3.0 s |

- Ptah registers hooks for all tools (`pausedToolGate`), so 5j is closer to the product than 5g. The hook with a background child was not tested.
- At boot, the test worker stopped each orphan that had a synced engine record (process ID and start time).
- If the crash tears that record, the new worker does not know the orphan. This occurred in 5b "after invocation". The probe cleanup had to kill that process.

**Sync cost:** append + sync on ext4 took about 2 ms (p50) and 5–10 ms (p99) for 200 records. `/tmp` is `tmpfs`, so the crash runs show process death only, not disk durability.

## Consequence for the plan

| Batch | Required change |
|---|---|
| **S1** | Add the tested edit fence. Extend it to `Write`, `NotebookEdit` and subagent edits, and test those. Change the session level only after the ack. |
| **S1** | Send `max` as `max`. Read `getSettings().applied` after each start or change, and refuse before input if the tier differs. Add a typed guard for the undeclared method. |
| **S1** | Repeat 1 and 3 on the merged code with the off-thread spawner. |
| **S2** | `PreToolUse` must answer `ask` for edits when the confirmed mode is Ask. This closes the pinned subagent case. Test the Plan, Full Auto and allow-rule effects. |
| **S1, R4** | `EngineHandle.stop()` must not return `ended` from CLI exit alone. It needs an owned process container. Without one, return `unknown` and keep the slot. |
| **R2** | Order: sync reservation, sync intent, start the engine, sync submission, sync the claim before release, sync settlement before publication. Reply to the client only after the reservation sync. |
| **R2, R4** | Choose the container name from the work ID and sync it in the intent record **before** the start. Then recovery can find the orphan. This recovery by name is a proposal and was not tested. |
| **R4, H2** | At boot, stop and prove the end of the old engine before the worker admits work. |
| **C1, H2** | Use the strict tier check and the stop result above when these batches connect the engine. |
| **V1** | Add these cases: fence race, pinned subagent, `setsid` child, CLI `SIGKILL`, worker `SIGKILL` with a background child, torn engine record. |
| **P1, M1** | No contract change from these results. `unknown` must stay a normal, visible state. |
| **Z** | Keep activation blocked until the S1, S2 and R4 repeats pass. |

**Decision needed:** a process container for Linux workers without a systemd user session, and for macOS. The alternative is to accept that a deliberately detached child can survive Stop, and to say so in the UI.

## Repeat

Run from the worktree root. Add `--cli=<path>` to test another CLI and `--only=<regex>` to select cases.

```bash
node .ptah/tmp/2589/edit.mjs
node .ptah/tmp/2589/cancel.mjs
node .ptah/tmp/2589/crash.mjs
# Live, one at a time (about 7 queries in total)
node .ptah/tmp/2589/edit.mjs --live --only='^live'
node .ptah/tmp/2589/cancel.mjs --live --only='^live'
node .ptah/tmp/2589/crash.mjs --live --only='^live$'
```

The scripts exit with code 1 because 1o, 3f, 3g, 3i, 5g and 5h are real failures. A negative control prints PASS when the broken behavior is detected. Logs are in the same folder and are git-ignored.

## Cleanup proof

The scripts signaled only recorded process IDs and members of their own cgroup scope. Each run ended with `alive now 0`. A final process search found no `sleep 600`, probe script or `e0-2589` process, and no `e0-2589` systemd scope. All `/tmp/e0-2589-*` directories were removed. The scripts did not use `~/.ptah`, the installed app or another machine.
