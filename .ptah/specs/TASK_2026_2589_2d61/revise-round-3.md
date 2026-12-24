# Revise round 3 - TASK_2026_2589_2d61

Input: the user's Gate 1 answers (`decisions.md` rows 10 to 14). "R" is a criterion in `task-description.md`. All code was read in this worktree; nothing was run.

## What changed

| # | Change | Where |
| --- | --- | --- |
| 1 Mode | Same modes as local, Plan Mode and Full Auto included. Starts in this PC's default, changes at once. The worker runs exactly the named mode or refuses the turn. Ceiling, its commands, proofs and tests are gone | R3 rewritten; R2.10, R7.5, R10, D7 to D9, all later sections |
| 2 Security | Stated as the first risk, with a comparison to today | Risks |
| 3 Compatibility | Pairings and 2.1.4 apps keep working with no command. New events never reach a client that did not say it understands them, and its log has no gap | R9.1 to R9.3, R3.13, run D |
| 4 New app, 2.1.4 worker | Read and Stop only, as approved. Mode, model and effort controls are locked, so no choice is ignored | R9.4, R9.5 |
| 5 Time limits | Permission: none, as local. Question: 5 minutes as local, now a setting for both | R5.2, R5.5, D5, D10 |
| 6 Closing | New requirement: stop, background or cancel; remembered choice; setting; quit; idle session; return from the list | R12, R2.6 |
| 7 Stages | See below | Stages |
| 8 Parity | Removals 1 to 3 and 7 approved; 4 to 6 deleted, rows are "keep". Three changes of behaviour listed for Gate 1 | `parity-inventory.md` |
| 9 Questions | All five answered and removed. One open point, no question | Open questions |

Renumbered: R3.1 to R3.21 are now R3.1 to R3.13; R5.1 to R5.9 are now R5.1 to R5.12; R9.1 to R9.6 are now R9.1 to R9.8. R8.8, R11.7, R11.8 and R12 are new.

## Code evidence

| Fact | Evidence |
| --- | --- |
| A local chat starts in this PC's saved level, or Ask when autopilot is off | `config-rpc.handlers.ts:161-173`, `session-query-executor.service.ts:1856-1865`, `autopilot-state.service.ts:148` |
| A local change applies to the live session and becomes the default | `config-rpc.handlers.ts:455-468` |
| Local modes; Full Auto has a warning line and no confirmation | `autopilot-popover.component.ts:272-280`, `:127-131` |
| Local permission request: no limit | `sdk-permission-handler.ts:1376-1378`, `:1400-1405`, `:1464` |
| Local question: 5 minutes, then the recommended answer; a constant | `ask-user-question.service.ts:29`, `:196-226` |
| Remote permission request: denied after 60 seconds. Remote question: same 5 minutes, never shown | `pending-permissions.ts:30`; `wp/frames.ts:58-70` |
| A token holder can already answer its own requests; the check is workspace and session | `remote-sessions.ts:568-583`, `worker-authorizer.ts:17-34` |
| Revoking a token closes its connections | `serve.ts:286-292` |
| At most 4 turns at once, set only by a worker start option | `worker.md:36`, `session-driver.ts:496-497` |
| Local close: asks when busy, then ends the session. Local quit: ends sessions, no question | `tab-manager.service.ts:1530-1566`, `closed-tab-session-ender.service.ts:53-68`, `shutdown.ts:683-698` |

## Stage changes

- Into stage 1: Plan Mode, mode change during a turn, "Always in session", effort, background sessions with the close choice, the question wait setting and the turn limit setting.
- Stage 2 keeps queued messages and steering first, then slash commands and `@` files, then rename, pin, delete and tags. Their absence is visible and loses nothing.
- Stages 3 and 4 are unchanged, in the order the user gave. v2.1.5 does not wait.

## Assumptions to check

1. "The mode a new local chat would start in" means this PC's default, not the level saved on the worker.
2. A mode change in a remote tab also becomes this PC's default, because a local change does. So Full Auto chosen for remote-pc also starts the next local chat in Full Auto.
3. Model and effort start at the worker's own defaults, shown by name, because the two computers can offer different models.
4. Turns from a 2.1.4 app keep the 60 second denial, as "today's behaviour". The new app never has it.
5. The turn limit setting (R2.10) follows from row 12. Without it, waiting background sessions could fill 4 turns with no way to change that in the app.
6. The question wait setting also covers local chats. Its default changes nothing there.
7. The saved ceiling row stays on the Machines tab with the text "Not a limit" instead of its false promise (R3.12).
8. The first close and the first quit ask; nothing is preselected. A crash or system shutdown leaves remote work running.

## What cannot be met fully

- **2.1.4 worker**: it rejects a mode, model or effort (`wp/methods.ts:14-15`, `:326-338`), so chat cannot offer them there. A simple improvement exists: drive it at its saved level with
  the controls locked. It is recorded as an open point, because the user approved read and Stop only.
- **2.1.4 app**: it cannot show questions, whatever the worker does, so they still end after 5 minutes.
- **Quit without a question**: a crash, a shutdown or a lost connection gives no chance to ask or to stop.
- **Limits that stay fixed**: see the table "Limits that stay fixed" in `task-description.md`.
- **Unlimited waits**: a forgotten request holds one turn on the machine until someone answers or stops it. The list, the attention signal and the worker's operator can reach it (R8.8, R12.6, R12.7, R12.13).

## For the coordinator

- `decisions.md` row 11 notes that dropping the ceiling is the orchestrator's reading. This revision follows it.
- Not run: no app, no worker, no test.

## Fixes after review round 3

Review: `task-description-review-round-3.md`. Defaults: `decisions.md` row 16. Where the reviewer named a mechanism, the text states the result only.

| # | Change | Location | Disputed |
| --- | --- | --- | --- |
| 1 | An accepted start can be found, answered and stopped before it has a session ID, or is ended with a record | R8.8, R8.3, Risks | No |
| 2 | "Running", "idle" and "work of this PC" defined. Stop acts only on the work that the dialog named, never on a newer turn or another client's work | R12 definitions, R12.4, R12.5, R12.8, R12.9, R12.11, R12.14 | In part, see below |
| 3 | Unconfirmed mode shown as such; Send waits; changes are ordered; only the user's own confirmed choice writes this PC's default | R3.3, R3.7 to R3.10, R7.5, D9 | No |
| 4 | Removing a machine warns about running work. Revoking ends access, not work. The operator can always end it | R12.12, R12.13, run E | In part, see below |
| 5 | Capacity can be changed by any paired PC, with a notice; its own refusal text. Engine approval deadlines are a setting. Fixed limits are listed with their effect | R2.10, R5.12, "Limits that stay fixed", D12, D13 | No |
| 6 | What a 2.1.4 client receives is defined, with a log without gaps and the test list | R9.3 | No |
| 7 | Version limits override all generic actions. The app that starts a turn sets its waits. Questions from the old screens can be answered in chat | R9 introduction, R9.2, R9.5, R9.7, R10.4, R3.13 | No |
| 8 | No claim that the user accepted the risk. "Any tool" corrected; another client's requests added | Risks | No |
| 9 | Three changes of behaviour listed for Gate 1. Separate settings for close and quit | `parity-inventory.md`, R12.3, R12.8, D4 | No |
| 10 | Question setting during a turn and while offline; first option picked; finished outcomes stay; sibling requests tested | R5.5, R5.6, R5.10 | No |
| 11 | Order of runs; A2 uses a separate 2.1.4 worker | R10.1, Validation "Order" | No |

Disputed parts:

- **Finding 2, Stop on 2.1.4 at close or quit**: not needed. Chat never sends work to a 2.1.4 worker (R9.4), so there is no work of this PC to stop there. The notice that Stop acts on the
  current turn (`wp/methods.ts:339-342`) is in R9.5, for the Stop button.
- **Finding 4, owner Stop "in the app"**: the worker can run without any app window (`docs/worker.md:28`), and after the last pairing is gone no app can reach it. R12.13 therefore gives this to
  the worker's local operator, as `decisions.md` row 16 says.

Found while fixing: tools of connected MCP servers have the same 59.5 minute deadline as scheduled-job changes (`gateway-approval-gate.ts:37-38`). The review named only the latter. R5.12
covers both. Not verified: the longest deadline that the engine's hook accepts. The architect must check it.
