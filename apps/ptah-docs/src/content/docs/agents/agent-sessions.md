---
title: Agent Sessions
description: Let a chat session start child chat sessions in their own git worktrees, steer them, and read their results with the ptah_session_* tools.
---

# Agent Sessions

An agent session is a **child chat session** that one chat session (the parent) starts with the `ptah_session_start` tool. Each child works on a **new git branch in its own worktree**, opens as a tab in your window, and runs unattended. You can open that tab and type in it at any time.

A child session is not a [CLI agent](/agents/cli-agents/). A CLI agent is a vendor process that exits when it is done. A child session is a full Ptah chat session: slash commands work (a task that starts with `/`, such as `/orchestrate TASK_...`, runs as that command) and it goes **idle** in its tab instead of exiting.

You own the outcome. The worktree and the branch remain after a child ends, and nothing is merged, pushed or removed for you.

## The seven tools

The parent's agent calls these. Each child is addressed by the `sessionId` that `ptah_session_start` returns.

| Tool                          | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `ptah_session_start`          | Creates a worktree and branch, opens the child tab, runs the task                    |
| `ptah_session_send`           | Sends the child a message (the main way to steer it)                                 |
| `ptah_session_status`         | Reports the state of one child, or all children of the caller                        |
| `ptah_session_read`           | Returns the tail of a child's transcript                                             |
| `ptah_session_stop`           | Ends a running child or cancels a queued start. Keeps the finished record and tab.   |
| `ptah_session_close`          | Ends a quiet child, removes it from the session list, and closes its tab in one step |
| `ptah_session_clear_finished` | Removes finished (terminal) child sessions of the caller from the session list       |

### `ptah_session_start`

`taskId` and `taskFolder` must agree when both are supplied and require a valid existing `task.md` in the caller’s workspace for fresh starts or in the target checkout for attach.

| Argument       | Required | Description                                                                                                                                                                                                                |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task`         | Yes      | What the child should do. Up to 100 KiB.                                                                                                                                                                                   |
| `branch`       | Yes      | The **new** branch to create (up to 200 characters). An existing branch is refused (`branch-exists`).                                                                                                                      |
| `baseRef`      | No       | The ref to branch from.                                                                                                                                                                                                    |
| `label`        | No       | A short tab label, up to 60 characters.                                                                                                                                                                                    |
| `taskId`       | No       | A task id such as `TASK_2026_584` or `TASK_2026_584_5e7a`.                                                                                                                                                                 |
| `taskFolder`   | No       | A path relative to the worktree, without `..`.                                                                                                                                                                             |
| `deliverables` | No       | Up to 20 paths the child must write. They are checked when the child settles.                                                                                                                                              |
| `model`        | No       | A model for the child: a model ID of the runtime catalog, or `opus` / `sonnet` / `haiku` where the provider maps them. An unknown value is refused (`invalid-model`) with the accepted IDs. Omit it for the default model. |
| `effort`       | No       | Reasoning effort for the child: `low`, `medium`, `high`, `xhigh` or `max`. Any other value is refused (`invalid-effort`). Omit it for the default effort.                                                                  |

If `ptah_session_start` returns `queued`, the child is waiting for memory and has no worktree or tab yet. It holds a concurrency slot. Use `ptah_session_status` to watch it or `ptah_session_stop` to cancel it. A memory wait timeout or provisioning failure is recorded as a terminal outcome and signalled to the parent. If the start call itself times out, the host can still be starting the child. Call `ptah_session_status` first: a `starting` child on your branch is your start, so do not start again.

There is deliberately no permission, path or parent argument. The caller is whichever session made the call, and any extra argument is rejected rather than ignored.

### `ptah_session_send`

| Argument    | Required | Description                                                                                                                                                                                                                                                                            |
| ----------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId` | Yes      | The child.                                                                                                                                                                                                                                                                             |
| `message`   | Yes      | The message. Up to 100 KiB.                                                                                                                                                                                                                                                            |
| `mode`      | No       | `queue` (default): start a turn now if the child is idle, otherwise hold the message until the current turn ends. `steer`: the same as `queue`; a busy child holds the message until the current turn ends. `if-idle`: deliver only if the child is idle, otherwise refused as `busy`. |

`steer` never interrupts the running turn, and it does not join it either: the message starts the next turn. Held messages are delivered in the order you sent them.

The result states what happened, or the refusal reason:

- `started-turn`: the child was idle and the message started a turn.
- `held-until-turn-end`: the message is held and starts a turn after the running one ends.

The call returns as soon as the message is held; it does not wait for the turn to end. Held messages live in memory only. If the app restarts before the turn ends, they are lost and you get no notice. When a Claude chat child hands off, its held messages move to the successor; `ptah_session_status` lists any that the successor did not accept. If the handoff fails, they go back to the child, and a send during that moment is refused as `busy`. A message that is still on its way at the moment of the handoff can land on the child that hands off: it then runs there, or counts as not delivered. If a held message cannot be delivered while the app runs, for example because you stop the child or its session crashes, the host sends the parent session a notice. Messages lost together share one notice with their count and short previews. Lost messages that the parent did not write, such as lane notices, are only logged. There is no notice when the parent is not live, or when the child's record was already cleared before a dropped message was reported.

### `ptah_session_status`

Takes an optional `sessionId` and an optional `includeFinished` boolean. Without `sessionId`, it lists live children (`queued`, `starting`, `working`, `awaiting-permission`, `waiting`, `idle`) in full and finished (terminal) children as counts per outcome kind plus one short line each; pass `includeFinished: true` (or a specific `sessionId`) for full records. Each finished child includes its `outcome` (`completed`, `handed-off`, `stopped`, `interrupted`, `failed`, `timed-out` or `unknown`) along with its end reason in plain words that name who ended it, the machine `cause` when one was recorded, the `endedAt` timestamp, and `successorId` (`succeededBy`) when handed off. `unknown` means the record has no end cause (it was recorded before outcome tracking); the kind is never guessed. The finished counts include every kind. An `idle` child with 0 settled turns is shown as `starting (first turn not started)`. A start that is still in progress is listed as `starting` with its id, branch and start time. Send, status, and read on a handed-off id forward to the successor; `ptah_session_stop` requires `followHandoff: true` to stop the successor.

### `ptah_session_read`

| Argument    | Required | Description                                                          |
| ----------- | -------- | -------------------------------------------------------------------- |
| `sessionId` | Yes      | The child.                                                           |
| `tailKiB`   | No       | How much of the transcript tail to return, 1 to 256 KiB. Default 32. |

If the transcript is longer, the tail is shown and the head says earlier turns are cut. Before the child has a transcript, the result says it is not available.

### `ptah_session_stop`

| Argument        | Required | Description                                                                                                                                    |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId`     | Yes      | The child to stop.                                                                                                                             |
| `followHandoff` | No       | When `true`, follows a handoff chain and stops the latest successor; otherwise a handed-off id is refused (`handed-off`) naming the successor. |

Use `ptah_session_stop` to end a running child or cancel a queued start. Resume a stopped child from its tab before sending more work. To clear the finished record and close its tab, use `ptah_session_close` after the PR merges and task close-out runs. The reply names the session that was stopped (or notes that it had already ended). The child's tab, transcript, worktree and branch remain.

### `ptah_session_close`

| Argument    | Required | Description         |
| ----------- | -------- | ------------------- |
| `sessionId` | Yes      | The child to close. |

Closes a child session in one lifecycle step once its work is done (after its PR is reviewed, merged, and task close-out runs): ends the child if it is quiet, removes it from the parent's child registry, and closes its renderer tab.

Refuses with a structured code (`live-turn`, `queued-messages`, `unsent-input`, `pending-permission`, `pending-handoff`, `held-completion`, `starting`, `still-active`, `unknown-child`, `not-a-child-of-caller`, `unattributed-caller`) when a child has active work, queued messages, unsent input in its tab, a pending permission request, or an in-flight handoff. If an already-finished child's tab cannot close right away because its turn is still finishing, `ptah_session_close` schedules the tab close and retries it when that turn ends.

Transcripts stay in **Previous sessions**. Closing never deletes worktrees or branches.

### `ptah_session_clear_finished`

| Argument     | Required | Description                                                                                               |
| ------------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `sessionIds` | No       | Up to 50 child session ids to clear. Omit to clear every finished (terminal) child session of the caller. |
| `closeTabs`  | No       | Set to `true` to also close the renderer tabs of cleared children when safe. Defaults to `false`.         |

The reply lists the number and ids of finished children removed from the session list. Each skipped id has a reason (`live`, `held-completion`, `unknown-child` or `not-a-child-of-caller`). If a completion is still pending, the reply delivers it. Call again to clear that child.

By default, tabs stay open. With `closeTabs: true`, the reply identifies which tabs closed, which stayed open and why, and which were not open. A tab with unsent input, a live turn, queued messages, background work or a pending permission request stays open. Clearing never affects skipped children's tabs.

Transcripts stay in **Previous sessions**. Clearing never deletes worktrees or branches.

## How a child reports back

- **Completion push.** Each time a child settles a turn, a completion is pushed into the parent session as an `<agent-lane-completed ... cli="ptah-session" ...>` message. Its `verdict` is `delivered` (every declared deliverable exists, is non-empty and was written after the start), `no-deliverable` (some are missing), `unverified` (none were declared) or `failed` (the turn did not finish). Treat it as a pointer to check, not proof the content is right.
- **Reports.** A child can call `ptah_agent_report` to send a progress note, a decision or a blocker. It works from a child session as well as from a CLI agent: the child is identified by the session it runs in, and the parent receives it as an `<agent-report ... cli="ptah-session">` message. If the parent is not live, the report is refused (not queued) and counted on the child's status; the child is told to repeat it in its final message.
- **Held completions.** Children keep running when the parent ends or is closed. A completion that arrives while the parent is not live is held, and the parent receives it at the end of its next `ptah_session_*` result under "Held while this session was not live". After a resume, a parent should call `ptah_session_status` to see what its children did meanwhile.

## Permissions

A child copies the parent's permission level when it starts. A live child follows a later change of the parent's level, unless you set a level in the tab of that child. A child that is not live takes the level of its parent when it resumes. A level you set in the tab of a child always wins. The parent's stored Always Allow rules do not pass to the child.

- **Plan.** The child is read-only. The unattended policy denies writes immediately. The handoff tools stay available because the successor keeps plan. A plan child cannot write `HANDOFF.md`, so it needs an existing absolute `handoffPath`.
- **Ask and auto-edit.** Worktree edits and allowlisted Bash commands can run without approval. For Ptah tools, only a fixed list of reads, reports, lane and task tools can run without approval. A free lane or task tool needs approval when its `workingDirectory`, `taskFolder` or `worktreePath` resolves outside the child's worktree. An omitted `workingDirectory` or `worktreePath` also needs approval, because those tools default to the main checkout, not the child worktree. Lane control tools (`ptah_agent_message`, `ptah_agent_stop`, `ptah_agent_message_control`) take any lane of the workspace, so they wait for approval. A child gives its lane a complete brief at the start, reads the result, and starts a new lane or asks for approval when it must steer. `ptah_agent_message_ack` and the status tools stay free. Other Ptah tools, including `execute_code`, browser, harness and worktree tools, wait for approval in the child's tab. Unanswered requests are denied when the deny window expires.
- **Full autopilot (YOLO).** The child runs without permission prompts.

A lane that a child below YOLO starts gets no more Ptah tools than that child. A Claude lane at auto-edit follows the same free and prompted tool table as the child. Lanes that a YOLO child starts, and lanes that a top-level session starts, do not change. Only a Claude lane enforces the permission level of a child. A child below YOLO cannot start or resume a lane of any other CLI, in any permission level. The start fails with the code `limited-child-lane-refused`. Use a Claude lane, or run the parent session in YOLO. A lane keeps the limit of its child after an app restart. A child session also keeps its own limit after an app restart, and a branch of a limited child keeps it too. If a limited child resumes, its refusal text says that the child session is limited. To lift the limit, change the permission mode in that tab. A session from an older version has no stored limit and keeps your own mode. A limited child stops if Ptah cannot save its limit. A limited child must give `workingDirectory` when it starts a lane. A child session below YOLO and its lanes load only your user settings. They do not load project or local settings: project skills, commands, agents, hooks and MCP servers are not available. The host reads the project `CLAUDE.md` as plain text, up to 20,000 characters, and adds it to the prompt. It gives no permission. They cannot write `.claude`, `.mcp.json`, git settings or the settings files of other providers, and they cannot use a named account route. To change those files, run the parent session in YOLO. Allowlisted project commands, such as `npm run` and `npx nx`, run project code, and that code can write files. The limited level is not a sandbox: a child can write project code and then run it with an allowed command. The child contract says the same.

At ask and auto-edit, the child can still edit files inside its worktree and run allowlisted shell commands without approval. Allowlisted commands such as `npm test`, `npm run` and `npx nx` run code from the project, so the worktree boundary does not limit what that code does. A command with an option that writes to a named file always waits for approval. The worktree is the boundary, so a parent that needs stricter control should start the child at plan.

A child cannot start sessions of its own (depth is limited to 1).

## Settings

Eight settings under `ptah.agentSessions.` control child sessions. The host reads the limits when you start a child and checks `autoClearFinished` during task close-out after the task's PR merges.

| Setting                                     | Default   | Range           | Meaning                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | --------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ptah.agentSessions.maxConcurrent`          | `0`       | 0 to 50         | Live children across the whole host. `0` means no limit. An idle child still counts until it is stopped. A start beyond a positive limit is refused (`cap-reached`). Heavy checks are already bounded by the machine-wide verify lock, so this setting bounds only the number of live sessions.                        |
| `ptah.agentSessions.maxRuntimeMinutes`      | `120`     | 5 to 720        | Wall-clock reminder period per child, in minutes. Advisory only: nothing is paused, interrupted or handed off by the host.                                                                                                                                                                                             |
| `ptah.agentSessions.runtimeWarnLeadMinutes` | `10`      | 1 to 60         | Minutes before the end of each period to send the reminder; always below the period.                                                                                                                                                                                                                                   |
| `ptah.agentSessions.handoffGraceMinutes`    | `15`      | 1 to 120        | No longer used by the runtime reminder. The key is kept for compatibility.                                                                                                                                                                                                                                             |
| `ptah.agentSessions.maxSuccessions`         | `8`       | 0 to 50         | Maximum successors for one child (handoffs the child asks for, and recovery after an unexpected end).                                                                                                                                                                                                                  |
| `ptah.agentSessions.autoClearFinished`      | `false`   | boolean         | Automatically close linked child sessions (via `ptah_session_close`) when task close-out runs for a merged PR, instead of leaving them open. Does not run on result delivery before PR review and merge; busy children or tabs with unsent input are skipped and reported in close-out status until the host restarts. |
| `ptah.agentSessions.permissionDenyWindowMs` | `60000`   | 0 to 600000     | How long a prompt outside the policy waits in the child's tab before it is denied. `0` denies at once.                                                                                                                                                                                                                 |
| `ptah.agentSessions.bashAllowlist`          | see below | list of strings | Bash command prefixes a child may run without asking.                                                                                                                                                                                                                                                                  |

A number outside its range is clamped, and a value of the wrong type falls back to the default. For the allowlist, any entry that is not a string makes the whole list fall back to the default; blank entries are dropped, and an explicit empty list means every Bash command needs approval.

## Runtime reminder and handoff

The runtime setting is advisory. At `maxRuntimeMinutes` minus `runtimeWarnLeadMinutes`, the host sends the child a reminder: finish the current task or milestone, and do not stop mid-task. The host never pauses the child, never denies its tools, never interrupts its turn, and never starts a successor because of the runtime. The reminder repeats once per period while the child keeps working. An idle child with no pending work gets no reminder.

A child hands off only when it decides to: at a milestone boundary, with substantial work left, it writes `HANDOFF.md` and calls `ptah_session_handoff`. The successor keeps the same worktree, branch, and parent, adopts running CLI lanes, and starts a fresh reminder period. A child whose task is complete reports and stays idle; it needs no handoff.

If a child's session ends unexpectedly and does not return in 30 seconds, the host also starts a recovery successor. Unexpected ends include stream exit, provider error, settings re-initialization, and compaction abort. The parent receives one `handed-off` signal with verdict `unverified` and the successor id.

If the successor cannot start or `maxSuccessions` is reached, the child ends `timed-out`. Its running lanes move to the parent; uncommitted work stays in the worktree. A user stop, parent stop, workspace close, or host shutdown ends the child with status `ended` and moves its running lanes to the parent.

Default `bashAllowlist`:

```json
["git status", "git diff", "git log", "git show", "git add", "git commit", "git rev-parse", "git ls-files", "git branch --show-current", "npx nx", "npm test", "npm run", "ls", "pwd"]
```

## Refusals

A refused call is returned to the agent as text with a code, so it can act on it. The start refusals are `unattributed-caller`, `depth-exceeded`, `cap-reached`, `mcp-unavailable`, `chat-runtime-unavailable`, `no-workspace`, `invalid-arguments`, `invalid-effort`, `invalid-model`, `model-catalog-unavailable`, `branch-exists`, `worktree-failed`, `worktree-outside-workspace` and `session-start-failed`. When a start fails after creating something, the result lists the rollback steps it ran.

Child sessions need the chat runtime and the Ptah MCP server. A host without the session spawner returns an error saying so.

## Related

- [Agent Orchestration](/agents/agent-orchestration/)
- [CLI Agents](/agents/cli-agents/)
