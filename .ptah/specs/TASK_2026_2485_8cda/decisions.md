# Decisions — TASK_2026_2485_8cda (Phase A)

## D1 — Task type and depth

- Type BUGFIX, depth Full. Source: orchestration rules (keywords "fix", "issue"; program
  with 3 phases and 5+ files). The latest `Routing:` reminder said scope not settled; the
  user then chose scope "All three, phased" in AskUserQuestion.
- Flow (software pack, BUGFIX): research -> batch -> implement -> review -> tests ->
  completion -> research (modernization scan).

## D2 — Gate 0.1 lanes

- Preference source: no explicit lane preference in memory; memory records "run lanes in
  yolo". CLAUDE.md (current, checked in) says pass `permission: 'yolo'` explicitly; memory
  says omit the field. CLAUDE.md wins as the current instruction.
- Mode: `enabled` (spawnable capable lanes exist). Approval mode: `lane-review`.
- `ptah_agent_list` 2026-12-14T18:55Z: codex installed (weekly 74%, confirmed room),
  antigravity installed (Gemini 12%, unknown), grok installed (no usage source), kimi
  AT LIMIT, claude installed (limits not tracked), llama code ptah-cli (confirmed room).
  copilot, cursor, opencode, pi not installed.

## D3 — Route card 1069cd41-b5ea-41c2-8d90-dc2b102223ba (ranking)

| Phase | Executor | Model / effort | Why | Confidence |
| --- | --- | --- | --- | --- |
| research | claude lane | lane-default opus / high | rotation 58 vs codex 59 | low, n=2 |
| implement | codex lane | gpt-6.2-sol / max | evidence 90 vs 75 | high, n=52 |
| review | antigravity lane | gemini-4-neon-high / xhigh | evidence 59 vs 49, author families excluded | medium, n=4 |
| tests | codex lane | gpt-6.3-astra / low | evidence 62 vs 55 | medium, n=5 |

- Warnings: lane-default-model, cold-evidence, decided-by-rotation, limit-unknown,
  model-proposal-rejected (claude/lane-default at 0.1965), seed-unmatched, usage-unreported.
- `evidence.next` suggested llama code for research. Not taken: llama code has 7/7
  `bad-output` review runs (Phase C investigates). Recorded, not acted on.
- The cards are followed as issued. The user wants the router to choose model and
  effort. Phase B changes the effort policy itself; this phase does not override it.

## D4 — Research accepted (research-report.md, lane ad8acd0c, claude)

Spot-checked against code: `follow-up-queue.service.ts:387-399` (limit-only + isIdle gate),
`message-sender.service.ts:963-1000` (`queueIntent: 'next-turn'`),
`session-stream-pump.service.ts:14-19` (backend holds a next-turn message until the turn ends).
Orchestrator finding: `session-budget-stage.ts:159-166` raises `handoff` after N compactions only
when the effective compact window is known; with `tightenWindowTokens` null it never fires.

Accepted lane decisions (all reversible): D1 keep key `sessionBudget.autoHandoffAtLimit`, it now
means "at the handoff stage", label updated; D2 next-turn delivery only for automatic
advisories; D3 `tightenWindowTokens` default 200000, `A1_DEFAULT_WINDOW` stays null; D4 the
14.0M figure is a stale queue-time snapshot, fix by wording ("reached X (P% of Y)"); D5 in-turn
notice is out of scope (follow-up); D6 lane read local data read-only — acceptable.

User-reserved check: D1 changes default behavior (handoff at 80% instead of 100%). The user asked
for earlier handoff in this conversation ("handoff is not working well ... focus on this"), so
this is user-requested, not a new decision. Cancel and `handoffPercent` keep user control.

Open question 1 (replay + live rows both billable, possible double count) -> Phase C / usage.
Open question 4 (in-turn notice) -> follow-up task after Phase A.

## D5 — B1 accepted with an orchestrator fix

- B1 (codex eafc5943): default 200000, docs updated; lane ran 170 focused tests (pass), tsc pass,
  eslint pass (module-boundaries rule skipped: no project graph in the lane).
- Missed consumer outside the B1 write set: `platform-core/src/file-settings-keys.spec.ts:855,885-892`
  expected the null default, and `file-settings-keys.ts:64-66` documented it. Orchestrator edited
  both (bounded: 1 comment, 3 spec lines). The final code review covers these edits.
- `npm run verify -- --related -p shared,agent-sdk,platform-core`: shared and agent-sdk pass.
  platform-core: 6 failures in `file-settings-manager.spec.ts` and
  `file-settings-manager.cross-process.spec.ts`, reproduced alone; cause `ENOSPC: System limit for
  number of file watchers reached` (max_user_instances 128 on this machine, many live sessions).
  Environmental, not caused by this change; `file-settings-keys.spec.ts` passes. CI is the gate.

## D6 — B3 write-set extension (Gate SR, decided by evidence)

B3 (codex 0f3bc910) reported that `SessionBudgetActionsService.cancelAutoHandoff`
(`session-budget-actions.service.ts:244-251`) treats `withdrawBudgetAdvisory` as a synchronous
boolean; a queued (submitted) advisory needs to await `chat:queued-withdraw` to tell success from
prior admission. Authorized: add that service (+ its action specs only if needed). Limits: held
cancel stays synchronous in effect, Cancel label and visible behaviour unchanged, every caller of
an async change updated and listed, no template/style change. Not user-reserved (same feature,
same project, no removal).

## D7 — Scope additions approved by the user (2026-12-14)

The user approved two new program phases: A2 (in-turn budget accounting and in-turn handoff
notice, backend) and D (coordinator/child-session delegation and per-turn call ceilings).
Research D5 ("in-turn notice out of scope") now moves to A2. Phase A scope is unchanged, so its
PR stays small. Evidence and scope: program TASK_2026_2484_b68b/context.md "Added scope".

## D8 — Visual check (visual-reviewer subagent, Electron, dark + light)

PASS at 1200x738: before (9d7898d424) and after (3f13d3b049), both themes, with info tooltips.
Screenshots under `visual/` (PNGs git-ignored; the JSON and scenario files there are not staged).
Minor: the autoHandoffAtLimit help wraps to 3 lines with an orphan "run." -> shorten the string in
the review fix round. The existing `settings-field-info.shot` fails at both commits (stale assertion
and popover selector); not caused by this task, recorded for a follow-up. Base worktree
`.claude-worktrees/visual-base-2485` kept until the user approves removal.

## D9 — Code-logic review triage (Antigravity, REVISE)

Checked against the code at 3f13d3b049:
- F1 Serious, accepted: automatic delivery paths (follow-up-queue.service.ts:422, :467, :604,
  :661) only settle; no user bubble or prompt boundary, because `submitQueuedFollowUp` writes
  nothing to the tab (message-sender.service.ts:952-959).
- F2 Serious, accepted: `restoreAfterStop` (:832) settles 'withdrawn'; the coordinator releases
  the claim (coordinator :370) and can start a new turn on a session the user stopped. Fix: a
  'stopped' outcome that cancels the automatic handoff for that session.
- F3 Serious, accepted: `withdrawQueuedBudgetAdvisory` (:261-280) settles in `finally` when
  `withdrawnDuringRequest` is set but resolves false, so Cancel does not record the cancel.
- F4 Moderate, accepted (local fix): Cancel during phase 'sending' returns false (:253) and is lost.
- F6 Minor, accepted (local): cancel state set before the claim release.
- F5 Moderate (tab close/rebind/adoption) and F7 Minor (reload leaks the advisory into the
  composer on Stop): recorded as named follow-ups; no lane-config or data loss.

## D10 — Fix rounds closed; final review scope

Revise round 1 (Codex) fixed F1, F3, F4, F6 and the help copy; the re-review found two Stop
paths still re-firing (held advisory on Stop; late `cancelled` reply after `endStop`). Revise
round 2 (Codex) fixed both with regression tests; the final scoped re-review (Antigravity,
gemini-4-neon-high) is APPROVED (`code-logic-rereview-2.md`). The phase review covered the whole
task diff and each fix round was re-reviewed by the same different-family reviewer, so no extra
whole-diff lane was spawned (token economy, user-reported weekly usage pressure). F5 and F7 stay
named follow-ups. Visual recheck after the copy change: PASS in dark and light (2-line hint).

## D11 — PR #1831 automatic review did not run

On head 90472e47fb the PtahCode Review lanes failed with "Review source is dirty": the untracked
`visual/` folder (screenshot scenario and JSON) sat in the task folder. The folder moved to the
ignored `.ptah/tmp/visual-2485/`; the screenshots stay in the PR comment. This commit gives the
review a new, clean head. CodeRabbit skipped the PR on its free-review limit.

## D12 — PR review on 534378da85: fix round

PtahCode PR review (codex, antigravity, claude, codex lenses): 3 Major, 3 Minor, all in
follow-up-queue.service.ts. Major: Cancel lost in phase 'confirming'; Retry after receipt
transport failures can queue a second advisory; tracking keyed to the captured tabId breaks on
adoption, close and /clear (was F5, deferred in D9 as Moderate; the PR review shows a repeating
failing RPC and a lost Cancel, so it is fixed now). Minor: reload leaks the advisory into the
composer (F7) is fixed in the same round. The macOS `git-real-git` job was cancelled at 15 min
(runner timeout; Ubuntu and Windows passed; no git code changed); it reruns on the next push.
User authorized an admin merge once CI is green and the review shows no open Major finding.

## D13 — PR review round 2 on be52463d15

Fixed: automatic advisory ids carry a fixed v4-compatible marker, and classification needs both
the id marker and the text prefix (a user message is never treated as automatic); a reload
re-adopts a backend-held advisory with its Cancel control; owner changes follow backend evidence
only (no surviving-tab guess); a disabled budget withdraws a queued advisory; Retry uses the
original owner tab; docs reference updated; degradation-audit suppression; canvas spec mock.
Orchestrator correction: the restore hook moved to a dependency-free `BudgetAdvisoryRestorerSlot`
so the coordinator again resolves `FollowUpQueueService` lazily (an eager inject broke
`chat.store.question-tab.spec.ts`). The two touched services were reformatted by
`nx format:write`, the same command the pre-commit hook runs.
