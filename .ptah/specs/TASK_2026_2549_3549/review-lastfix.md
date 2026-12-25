# Review of the last fixes of round 1

Verdict: NEEDS_REVISION. 0 blockers, 2 majors, 3 minors. Score 7/10. The host code (gate, mode, resume, RPC) is correct as read. Both majors are in the approval card.
Base: `/tmp/pi-review-r2` and `FIXES.diff`. Method: reading only. No Jest, build, app or model run.
Card = `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts`. Pi files are in `apps/ptah-electron/src/di/pi/`.

## Majors

### 1. The card still hides the values that decide a lane, a child option or a Ptah tool call (M2 is only partly fixed)
- Code: Card `:207`, `:211` replace each nested object with a count of 1. The host nests the important values: `pi-tools.ts:319` sends `{ tool, arguments }` for each ordinary Ptah tool, and `agent-process-manager.service.ts` (`previewPiLane`, return value) puts model, tier, effort, role, files and timeout in `options`, and the configured agent and its model in `configuredAgent`.
- Path A: ask mode, Pi calls `ptah_git_worktree_remove`. The list shows `Chat mode: ask`, `Tool: ptah_git_worktree_remove` and "1 more value not shown". The worktree path is hidden. The same holds for `ptah_agent_stop`, `ptah_task_update`, `ptah_web_search` and `ptah_run_check`.
- Path B: Pi starts a lane with a costly model. The card shows no model at all, only "1 more value not shown". With no model given, nothing says "agent default". For a `ptahCliId` lane the title is also cut at 50 characters, which can cut the credential source.
- The count is misleading: one nested object with six fields counts as "1 more value".
- Why the test passes: the lane case in the card spec has `model` and `provider` at the top level. The host never sends these for a lane.
- Effect: decision 30 says that model, effort, role, files, deliverables, task folder and timeout are "shown on the approval card".
- Smallest fix: flatten one level of plain objects (`options`, `configuredAgent`, `arguments`) into rows, and count only deeper values, one per field. In `approvalInput` (`pi-gate.ts:156`) set `model` to "agent default" for a lane spawn without a model. Use the real host shapes in the spec.

### 2. A Pi shell card shows 40 characters and hides folder, timeout and rights without a sign
- Code: Card `:475` returns no list when the input has a known shape. The Pi bash card has `command`, so it matches (`pi-operations.ts:752`). Card `:686` cuts the command at 40 characters, and the tooltip uses the same cut text.
- Path: Pi asks for a long command that ends in `&& rm -rf build`. The card shows the first 40 characters and "...". `cwd`, `timeout`, `chatMode` and "Runs with your user rights and can read your files and open local ports." never appear, and no count says so. The tool row can show the command, but the fallback card (`unmatchedPermissionsForTab`, for example an inactive canvas tile) has no tool row.
- Smallest fix: delete the `isKnownInputShape` line. `isPiInput` already limits the list to Pi, so Claude and Codex cards do not change. Add a Pi bash case to the spec.

## Minors

1. `pi-prompt.ts:164-167`: skills that do not fit are dropped without a sign. `skippedSkills` is returned, but `pi-composition.ts:597-603` reads only the role and rules flags. If all are dropped, the text about `ptah_skill_read` also goes. Rules and role are not lost silently: both leave a marker and a log line. Fix: log the number of skipped skills.
2. Not proven: an 8,192 window with 4,096 output can open and then refuse the first message. The builder now allows 2,538 tokens, but `estimatePiCapacity` (`pi-inference.ts:148`) admits only about 8,960 bytes there. My estimate for a full small prompt is about 9,000 bytes. A 32,768 window is far from this limit. Fix: also trim while `estimatePiCapacity` reports a shortfall.
3. Card `:184` skips `null` without a count. A Pi write to a new file has `revision: null`, so the card does not say that the file is new. Fix: show "none" or count it.

## Answers to the brief

1. Security: no defect found. Each non-read kind keeps the mode signal, revision, mode and capability checks at commit (`pi-gate.ts:235-254`, `:337`). The old bridge refuses non-read tools after a change, also for ask to plan to ask, because the controller identity differs (`pi-composition.ts:322`). Waiting lanes and child starts fail with `mode-changed`. A running shell command is aborted. A fetch checks the policy before DNS and again before each request, also for redirects (`pi-fetch.ts`, `fetchPage`). Only an open response can finish. Stop still aborts reads and questions through `op.signal`, and closing the chat aborts the session signal.
2. M1: fixed. The flag exists only for Pi (`typedSlash`), so other providers do not change. A closed chat goes through `open`, which this change does not touch.
3. B1: fixed for 32,768 windows by the numbers of the earlier review and the new spec, except for minors 1 and 2.
4. RPC: no defect found. One owner and one registration, on the same container and after the binding step. The desktop check comes first. Without the port the answer is "unavailable". The capability is off by default, so CLI and worker hosts exclude the method. The manifest now has an owner for it, so the check at a dev start passes. The packaged start does not run that check, and the host profile supplies the handler.
5. Card: only Pi input gets the list, because the host always adds `chatMode`. Values are bound as text and hidden characters are marked. Completeness fails, see majors 1 and 2.

Not checked: the running app, both themes, the card on screen, a real model, and the test results in the lane reports.
