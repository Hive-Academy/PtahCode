# Batches

| Batch | Outcome                                                        | Executor        | Depends on                     | State                                     |
| ----- | -------------------------------------------------------------- | --------------- | ------------------------------ | ----------------------------------------- |
| B1    | Load and continue a session during a running turn              | codex           | -                              | COMMITTED                                 |
| B1b   | A failed history load does not block a send                    | codex           | B1                             | COMMITTED                                 |
| B2    | Live usage, context window, reload totals, compaction marker   | codex           | -                              | COMMITTED                                 |
| B3    | Remove main-process stalls from analytics:spendSummary         | gemini          | -                              | COMMITTED                                 |
| D4    | Design for long turns and slash commands                       | gemini          | -                              | B5 APPROVED (round 2); B4 not approved    |
| B5a   | Slash command contracts, templates, menu                       | gemini          | commit of B1-B3                | COMMITTED (PR #2050)                      |
| B5b   | Slash command runtime, dispatch, /compact                      | codex           | commit of B1-B3, B5a contracts | COMMITTED (PR #2050)                      |
| B4a   | Steer inside a running turn                                    | codex           | B5                             | COMMITTED (branch feat/antigravity-steer) |
| B4b-1 | Background state and stuck notice: runtime, turn state, reload | gemini (router) | B5, shared contracts           | COMMITTED (PR #2052)                      |
| B4b-2 | Background state and stuck notice: renderer                    | gemini          | B5, shared contracts           | COMMITTED (PR #2052)                      |

Write sets of parallel lanes are disjoint. A lane reports a needed file outside its set.

## Follow-ups (minor, from the lifecycle review of PR #2049, not fixed)

- `usage-summary.service.ts:178`: the in-flight key has no ledger token. A refetch after a ledger write can join a computation that started before the write. That caller keeps old numbers until the next change.
- `provider-session-pool.ts:354`: after a failed `load` and a `resume`, a history read of the idle chat closes the process and tries `load` again. If `load` fails again, the turns after the resume are not shown.
- `usage-summary.service.ts:773`: a partial summary is not cached. On a slow host with a large ledger each call reads the ledger again. A partial result could be kept for a short time.
- `provider-session-turn-stream.ts` `endedWithoutTerminal`: if the user closes a chat and agy does not answer the cancel, the turn is recorded as `failed`, not `interrupted` (R2 of `b4a-review-2.md`). Not a regression.
- A steered turn shows "Worked" without a duration on the part before the steered message.
- Codex can update itself while Ptah runs. Ptah keeps the old path, and then no lane of any vendor starts ("Codex executable does not match the selected executable").

## Merge notes for #2047 (provider switch), from the release session

Done on 2026-12-26 in the merges into #2052 and #2056. Each point has a test.

- #2052: conflict in `chat-stream-broadcaster.service.ts`. `publish` must respect `isDetached()`, also for `clearOutstandingAntigravityTiles` and `pushTurnState`. Add a test.
- #2056: conflict in `follow-up-queue.service.ts` at the end of the held slash command. Keep the new `else if (outcome?.keepDraft)` branch and our format of `this.fail(...)`.
- #2056: #2047 adds `!this.sender.isMovingToNewChat?.(tab.id)` to the "can send" check of the follow-up queue. The steer path must use the same check. Add a test: a steer during a move is refused or stays queued.

## Follow-ups from the independent review of #2050 (30034df6b8)

The review approved the pull request. None of these points blocks the release.

1. `contained-command-templates.ts:246-275`: the menu ignores `failedScopes`, so it can list a command that dispatch refuses.
2. `autocomplete-rpc.handlers.ts:270-281`: a session worktree outside every open folder gives `UNAUTHORIZED_WORKSPACE` in the menu. It is not verified that Ptah creates such worktrees.
3. `command-discovery.facade.ts:114-119`: after a provider switch, the old tab lists the commands of the old provider.
4. `acp-provider-session-runtime.ts:351-353`: the `catch` drops the read error without a log entry.
5. `contained-command-templates.ts:183-186`: the ledgers for each session are never removed.
6. `chat-input.component.ts:742,795`: the `typeof` guards exist only for test mocks.

## Follow-up from the independent review of the #2052 merge (cd0b79a66b)

The review approved the merge. This point is low and does not block the release.

- `chat-stream-broadcaster.service.ts:712-718` and `828-842`: a detached loop with the tab ID as key can still end when the new chat registers under the same key. The old session then gets no `chat:sessionEnded`, and its turn-state record stays.

## Follow-ups from the independent review of #2056 (40c1e48059 and 66d9de4542)

The review approved both parts. None of these points blocks the release.

1. `acp-session-runtime.ts:2930` and `2951-2973`: if agy exits and the user clicks Stop before stdout ends (at most about 500 ms), `cancelPrompt` returns false. The adapter then closes the session as broken, and the last part of the reply is lost. This is not worse than before. Solution: in `work()`, if `target.closed`, wait for `settled` and send no cancel. The present test does not check the return value of `interrupt()`.
2. `follow-up-queue.service.ts:1211-1212`: the "Could not send it now" note stays after the move to a new chat ends.

## Follow-up from the bot review of #2050

- `composer-input.controller.ts` (`handleCommandScopeChanged`): `clearCache()` of one composer clears the shared command list during the fetch of another composer. The menu is then empty or late until it opens again. The list is shared by design, so this needs a design change.
- `contained-command-templates.ts` (`list`): a list after a failed scan replaces the ledger, so dispatch no longer compares a command that an earlier menu showed. The new menu does not show that command.

## Follow-ups from the independent review of the last #2050 commit

The review approved the commit. Neither point blocks the release.

1. `contained-command-templates.spec.ts:270-271`: two cases also pass without the change. Assert the value that `read()` returns.
2. `composer-input.controller.spec.ts:448`: the scope-change test does not check `isLoadingSuggestions()`.

## Follow-ups from the bot review of #2056 (66d9de4542)

The major finding (an old stream loop cleared the turn state of an overlapping turn) is corrected in #2052 with a regression test. These minor points do not block the release.

1. `acp-session-update-mapper.ts` (`trackTool`): `isTaskTool` stays false when the task data arrives in a later `tool_call_update`.
2. `turn-disclosure-row.component.ts:78`: a screen reader does not announce the stall notice, because it is `aria-hidden` in the status region. The change needs a visual check.
3. `remote-transcript.ts` (`remoteTranscriptRows`): the remote view does not show the text of a steered message.

## Follow-ups from the independent review of the overlap correction in #2052 (63f9b16140)

The review approved the commit. None of these points blocks the release. Points 2 and 3 existed before the commit.

1. `chat-stream-broadcaster.service.spec.ts`: no test covers the `!isDetached()` rule, three overlapping turns, or an overlap with a closed session.
2. `chat-stream-broadcaster.service.ts` (teardown): the loop of a queued turn that is rejected at admission sees no `generating` event. It can force idle and clear the state of the next queued turn if that turn starts at the same time.
3. `chat-stream-broadcaster.service.ts` (`detachTab`): it does not find an old loop that a newer loop replaced in `streamingSessionIds`. A provider change during the overlap can let a late event reach the tab.

## Follow-ups from the independent review of the hidden-tab correction in #2052 (0d93c05099)

The review approved the commit. All three points existed before it. None blocks the release.

1. `tab-manager.service.ts` (`applyHiddenTurnStateStatus`): a turn that ends in a hidden tab does not mark the session idle in `SessionLivenessRegistry`. The status dot in the sidebar can stay active until the tab shows again.
2. `chat-message-handler.service.ts` (`handleChatChunk`): a queued `generating` event can run after the hidden terminal state. The tiles then come back until the tab shows again.
3. `chat-message-handler.service.ts` (`handleChatChunk`): the `statusOnly` branch returns before the surface check, so the tiles of a hidden surface stay.

## Live Electron check of the merged #2056 build (code at 524ffc05dc)

Steer and close passed in the first run. Stop failed there at its first message and passed alone in a second run of the same build.

- Cause: the message left before the Ptah MCP server ran (`mcpServerRunning: false`), and `provider-session-start-options.ts` then refuses the start. This rule is already in `main`.
- Follow-up: a message in the first seconds after the app starts shows "The provider is not connected". The chat start should wait for the server for a short time, or show a better message.

## Bot review of #2052 at 47024c01c5

- Major finding 2 (a turn that fails before its first event cleared the next turn) is corrected in #2052 with two regression tests.
- Major finding 1 stays a follow-up. In `acp-session-update-mapper.ts` (`trackTool`), `isTaskTool` stays false when the task data comes in a later `tool_call_update`. The runtime uses the value only in `isBackgroundTool`, which also needs `kind === 'execute'` and a command field. A task tool with these fields gets a background tile by mistake. This changes no turn, process or prompt. Correction: classify again while the value is false, and send the value with `toolUpdated`.
- Minor finding 5 stays a follow-up (point 2 of the #2050 review). The menu handler refuses a session worktree outside the open folders. The worktree rule of `file-link-root-policy.ts` needs the Git worktree list, which this handler does not have.
- Follow-up from the independent review of cc108c1666 (approved, low): if a tab starts a new chat while the old stream loop under the tab id still runs, the old loop treats the new loop as newer. It then does not clear the turn state of the old session or send its `chat:sessionEnded`. Not verified that a reset can reach this, because `resetTabToFresh` aborts the old stream first.

## Bot review of #2050 at bd6d289d56, and the review of the corrections

- Major finding 1 (a typed Antigravity command kept a lowered inherited level) is corrected in #2050 (aabe66d451) with a test. Minor finding 3 (Windows root case in the live command lookup) is corrected (3509b5828a).
- Major finding 2 stays a follow-up: the command scan of a typed command is not linked to `session.abort`. The turn checks `session.closing` after the scan, so no turn starts after a close.
- Review follow-up, serious, existed before: `publishTurn` in `provider-session-chat-adapter.ts` does not refresh the inherited level. A queued message or a peer turn can run at the old level if the saved level was lowered during a running turn.
- Review follow-up, moderate: Stop cannot end admission while the refresh waits for an unanswered `session/set_mode`. `prepareCommand` races its own mode call against Stop, and the refresh does not.
- Review follow-up, minor: `sameConnection` in `provider-session-pool.ts` still compares roots exactly, so on Windows a different letter case reopens the process. No test covers Stop or a refused level during the refresh.
