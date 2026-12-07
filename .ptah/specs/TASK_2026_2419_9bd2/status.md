# Status report — TASK_2026_2419_9bd2

Written here because `ptah_agent_report` was refused with `unattributed-caller`
(the child-session identity could not be verified), per the CLAUDE.md fallback.

Date: 2026-12-07. Branch `fix/subagent-message-send`, worktree
`.claude-worktrees/fix-subagent-message-send-c18740a547b6`.

## Root cause

`SubagentMessageDispatcher.pushUserMessage`
(`libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:236+`)
awaited the promise returned by `Query.streamInput()`. That promise is **not a
delivery receipt**: when the query `hasBidirectionalNeeds()` — always true for a
Ptah session, which passes `canUseTool`, hooks and SDK MCP servers — the SDK
awaits `waitForRunEnd()` after writing, and the run ends only when the CLI
reports `idle` after a `result`. So it cannot settle while the parent turn is
still running, which is exactly when a user steers a running subagent. The 10 s
`SUBAGENT_SEND_TIMEOUT_MS` bound then fired and the UI showed `SEND_TIMEOUT`
for a send that had already succeeded.

Proof from the local Electron log and session transcript (2026-12-06, contents
kept local): the steer was written to the CLI at 18:53:52.333, relayed by the
coordinator via `SendMessage` at 18:53:57.333, answered at 18:54:00.294 — and
the RPC handler still failed at 18:54:01.513.

Ruled out with evidence: RPC schema rejection, budget-monitor/handoff refusal
(`buildBudgetResumeRefusal` returns null for `running`), `SESSION_NOT_FOUND`,
and "a check that refuses background subagents" (no such check exists).

### Second, latent defect removed by the same fix

The old one-shot generator *completed*, so after `waitForRunEnd()` the SDK ran
`transport.endInput()` -> `processStdin.end()`, after which
`ProcessTransport.write` **silently** drops every later write ("Dropping write
to ended stdin stream") — the whole session would go deaf with no error. There
is no log evidence it has fired yet, but it is a live hazard. The input stream
is now never completed, which removes it unconditionally.

### Secondary finding, deliberately NOT fixed (needs its own task)

The `SubagentStart` hook supplied a UUID (`4cc96338-db39-4f37-babd-5c57703f0843`)
as `toolUseId` for this background subagent, so `SubagentRegistryService` keyed
the record by that UUID while the UI addresses `toolu_018jkFtFLJuQu1ud3uU5B9hR`.
The registry lookup missed, `agentId` was undefined, and the push fell back to
the generic coordinator nudge instead of the proven `SendMessage`-keyed
instruction. Proposed fix: treat a non-`toolu_`-prefixed hook id as absent and
route through the existing `bindStartByAgentId` / `bindTaskResultToHeldStart`
path. It needs its own test matrix, so it was left out of scope.

## Fix status — committed, pushed, PR open

- Commit `80fd7ad773`, PR <https://github.com/Hive-Academy/PtahCode/pull/1700>.
- Changed `subagent-message-dispatcher.ts` (acceptance is now the SDK *reading*
  the message; the input stream is never completed; the
  `SUBAGENT_SEND_TIMEOUT_MS` contract doc corrected) and its spec (+2
  regression tests). Full report in `investigation.md`. Task set to
  `in_review`.
- Focused checks, all green: dispatcher spec 27/27;
  `sdk-message-transformer.replay.spec.ts` 23/23;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk` 2 tasks,
  2 succeeded; `npm run verify -- --related -p @ptah-extension/agent-sdk`
  1 task, 1 succeeded. No workspace-wide checks, build, serve or e2e.
- PR CI was still pending at the time of writing; `gh pr checks 1700 --watch`
  is running in the background (`.ptah/tmp/pr-1700-checks.log`).
- No UI or RPC-schema change was needed. `.claude-worktrees/command-center-rail`
  and PR #1699 were not touched.

## Open questions for the user

1. Should the follow-up task be opened for the UUID-vs-`toolu_` registry key
   (secondary finding)? Until it is fixed, a UI steer of a background subagent
   still arrives as a generic nudge rather than an addressed `SendMessage`.
2. Steer `priority` semantics: a side-channel push currently inherits the
   dispatcher default while the stream pump uses `priority: 'later'`. Should a
   human steer be `'now'`?
3. Nothing in the logs shows the stdin-close hazard firing. Is a loud log line
   for a dropped write worth adding, so a future occurrence is visible rather
   than silent?
