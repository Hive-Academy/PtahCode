# TASK_2026_2642_0d0c — Bots phase 2b: conversation, run history and delegation

## Program

Program definition: `TASK_2026_2261_63e3` (`task-description.md`, "Phase 2b", lines 166-172).
Earlier phases are merged: phase 1 `TASK_2026_2274_eb79`, phase 2a `TASK_2026_2391_c203`.

| Phase                                      | Task ID             | PR     | State                   |
| ------------------------------------------ | ------------------- | ------ | ----------------------- |
| 1 — audit, record, manual editor           | TASK_2026_2274_eb79 | #1433  | merged                  |
| 2a — bot-private memory ownership          | TASK_2026_2391_c203 | merged | done                    |
| 2b — conversation, run history, delegation | TASK_2026_2642_0d0c | —      | in progress (this task) |
| 3a — schedules and catch-up                | —                   | —      | not started             |
| 3b — gateway dispatch                      | —                   | —      | not started             |
| 4 — designer output, controlled transition | —                   | —      | not started             |

## Request

Parent session request: "continue the bot continuation work". No earlier task, branch or note
with that name exists. The only open bots work in the program table is phase 2b, so this task
continues the program with phase 2b. Assumption recorded: "bot continuation" means "continue the
Bots program". This was derived from the code and the program table, not confirmed by the user.

## Scope (from the program definition)

Prerequisites: phase 2a (done), decision 4 (approved 2026-11-18: one resumable bot/workspace
conversation, manual rollover, linked successors, prompt at the runtime's reported context
limit), and an approved Electron conversation design (NOT yet approved).

- Top-level start/resume of a bot session.
- Immutable run references with the exact bot revision and resolved configuration.
- Queue, steer and stop.
- Manual rollover with a linked successor session; a failed rollover keeps the old link.
- Run history that survives rename and restart.
- Minimal per-session bot-policy gate (`BotRunPolicyProvider`): a top-level bot session with no
  child-policy entry honors deny rules even at yolo.
- Delegation: a delegated phase returns a result without role files and with no wider memory
  or permissions.
- CLI start/message/status/stop through the same application service.
- Automatic triggers stay unavailable until phase 3.

Projects (to confirm in the plan): `agent-sdk`, `cli-agent-runtime`, `rpc-handlers`, `shared`,
`persistence-sqlite`, `bots`, frontend `chat`, `core` and `bots-ui`, `cli-engine`,
`platform-cli`, `ptah-electron`, `ptah-extension-webview`.

## State of the code at start (main `07e883c2b5`)

- `libs/backend/bots`: record, revisions, import preview, avatar, catalog ports. No run, no
  conversation, no policy provider. The UI test asserts there is no "Run bot / Start bot /
  Talk to bot" control (`bots-page.component.spec.ts:146`).
- No `bot_runs` storage, no `BotRunPolicyProvider`, no bot session link exist.

## Gate that needs the user

The program says: before each UI phase, prepare an Electron design reference and obtain user
design approval. Phase 2b has a UI ("Talk to bot"). Plan: deliver the backend and CLI part first
(no UI), then the UI after the user approves a design reference. See `implementation-plan.md`.

## Decisions (user, 2026-12-28)

1. PR 2 (Electron "Talk to bot" UI) stays on hold until the user gives an approved Electron
   design reference. No PR 2 work starts before that.
2. A bot on a second main provider, or on a lane runtime, is refused with a visible reason in
   PR 1. It is not part of phase 2b.
3. Assumption kept: "bot continuation" means Bots phase 2b.
4. Before the push, check migration number 0105 against the unmerged `TASK_2026_2604_e0c2`.

## Progress (2026-12-28, end of fix waves)

| Batch                                           | State                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| B1 shared                                       | done                                                                  |
| B2 persistence (+F2, F2b fixes)                 | done                                                                  |
| B3a/B3b agent-sdk (+F1 fix)                     | done                                                                  |
| B4 bots service (+F3 fixes)                     | done                                                                  |
| B5 chat host, B6 RPC, B7 hosts (+F4 fixes)      | done                                                                  |
| B8 "Talk to bot" UI (+F5 fixes)                 | done; design NOT approved (user decision); Electron visual check done |
| Independent review (codex logic + style)        | done in several rounds; see the sections below                        |
| Verify, merge origin/main, commit, push, PR, CI | PR open; CI and review bots watched per push                          |

Migration 0105 check (2026-12-28, local only; `git fetch` failed, GitHub unreachable): `main` ends at 104. `TASK_2026_2604_e0c2` also plans `0105_routing_bypass_direct_work` and is unmerged. Whichever PR
merges second renumbers. Recheck before the push.

## Base and check rules (user, 2026-12-28)

- Base check: `git fetch origin` worked at this time. `origin/main` = `07e883c2b5` = worktree base, 0 new
  commits, last migration on `origin/main` still 104, no remote branch has a `0105_*` migration file.
  Open PR #1848 (`fix/bot-workspace-root-casing`) touches bots code: watch for a conflict. Before the
  push: fetch again, merge or rebase onto `origin/main`, rerun the affected checks. No push from a
  stale base.
- Checks: remaining lanes (B6, B7) run only the new and changed specs. The coordinator runs
  `npm run verify -- --related -p <projects>` and, separately, `npm run verify -- -t lint,typecheck -p <projects>`.
  The full gate (lint, test, typecheck, typecheck-spec, build, validate-deps) runs in PR CI, not locally.
- Wider runs already done before this rule (lane-run, focused Jest by path, not `nx`): B3b ran 40 suites /
  1987 tests in agent-sdk. Reported as such.
- User confirmed 2026-12-28: "bot continuation" = Bots phase 2b. Full auto: no stops for questions. PR 2 UI stays on hold (design reference missing); record the open design question in the PR body.

## Decision: PR 2 UI (user, 2026-12-28)

There is no design reference. The user decided to build the "Talk to bot" UI from the existing chat UI
patterns in the Electron renderer (`apps/ptah-extension-webview`) and to mark the design as NOT approved
in the PR body. The hold on PR 2 is lifted. Delivery: the UI is batch B8 on this same branch and PR,
after B5-B7, because PR 1 cannot merge first. The PR body states: "Design not approved; built from
existing chat patterns". The mandatory Electron visual check (both themes) applies to B8.

## Re-review and follow-ups (2026-12-28, successor session)

- Second independent review (codex): `review-logic-2.md`, CHANGES REQUIRED: 2 blockers (B1 summary not
  tool-free, B2 kickoff on a revoked policy), majors M1-M6, one minor. Fix lanes G1 (B1, B2, M1, M2, M4),
  G2 (one availability predicate), G3 (UI M5, M6) fixed them.
- Third and fourth review (`review-logic-3.md`, `review-logic-4.md`): N1-N4 in the rollover failure paths.
  Lane G4 fixed N2, N3, N4 and most of N1.
- Orchestrator decision: M3 (durable steering intent) and the N1 residue are fixed in this PR, not deferred.
  Lane G5: the steering run is reserved durably before the interrupt; an unconfirmed interrupt fails the
  reservation; reconcile dispatches an orphaned reservation; the owner token release is retried by Stop.
  `review-logic-5.md` found two majors (a rejected steer could still run; natural completion during an
  interrupt was settled as steered). Lane G6 fixed both. `review-logic-6.md`: APPROVED.
- Disputed, no change: `review-logic-5.md` Major 3 (successive steers can delay ordinary queued work).
  Steering is an explicit user action with priority over queued follow-ups; the queued work runs when the
  user stops steering.
- Known limit: a steer rejection whose failure write cannot commit stays rejected for the process
  lifetime only. After a restart it looks like a crash after reservation and reconcile dispatches it
  (at-least-once for an uncertain outcome).
- M3 round 2 (`review-logic-12.md`, `review-logic-13.md`, `review-logic-14.md`): the reservation is now a
  persisted `steer_pending` flag on `bot_runs` (migration 0105, edited in place; 0105 exists only on this
  unmerged branch). Every claim path skips a pending steer. `confirmSteer({targetRunId, steerRunId})`
  settles the target as `steered` and releases exactly that reservation in one transaction, also in the
  host-event path. A steering interrupt that the host reports as `stopped` or `interrupted` maps to
  `steered` (an explicit Stop still maps to `stopped`); `aborted_tools` is now `interrupted`. Reconcile
  releases a pending steer when the target owner is dead. A pump releases a stranded pending steer of its
  own terminal target and retries a failed confirmation without a second interrupt.
  Limit: a steer that a host rejected locally (failed rejection write) stays held until the owner process
  of its target dies.
- Accepted edges of `review-logic-13.md` (each reason is in the review): the steer config check that
  overlaps a finished Stop (two overlapping user actions); a peer host that claims older work in the
  microsecond window between a Stop event and the locked cancellation (needs a second live host); a Stop
  response that arrives after the send sync ended (the panel fallback restores an empty composer; no prompt
  is lost); a database of an earlier build of this branch that already ran the first 0105 (no release has it).
- Accepted edges of `review-logic-14.md`: each one needs a failed storage write first, the class of the
  limit above. (1) After a one-shot failure of the reservation release, a retry of the unchanged draft in a
  different mode (steer, then queue) gets a new client message id, so both rows can run; the id is keyed by
  mode on purpose, because a steer that the host rejected must not be replayed as a queued message.
  (2) A status call between a failed confirmation and its retry can record the target as interrupted while
  the steer stays held; a retry recovers it. (3) An interrupted-event confirmation that failed, followed by
  a false interrupt result, can reject a reservation that a later flush would confirm; the caller then
  keeps the draft. The Stop vs delayed-preflight window (row 5) is fixed with a per-conversation stop
  generation.
- Review verdicts after the round-2 fixes: `review-logic-14.md` confirmed that the host-event path now
  settles the target and releases exactly its reservation in one transaction, and listed the storage-failure
  edges above plus the Stop window. It still printed "M3 OPEN" because of those edges. `review-logic-15.md`
  (the stop generation guard): "STOP GUARD OK". No defect that needs a failed write is left open as a normal
  path; the accepted edges are the documented limit.
- Review-bot findings on `87f57d3052` (`review-triage-3.md`, independent triage; PtahCode Review listed six
  findings that it did not verify, CodeRabbit one): P2 (a bot-store fault refused every new ordinary chat;
  major), P3 (a live bot session could get a new model or effort, and an omitted session id could pick a bot
  session), P4 (an unguarded provenance read skipped the rekey bookkeeping), P5 (bot MCP credentials granted
  browser and cron approval) and P6 (a failed permission reset let a live bot turn run) are confirmed and
  fixed with tests. P3 keeps the explicit live permission level by design (plan lines 187-200: the user can
  raise it; hard denials stay). P2 starts with the caller tab id when no live record, metadata or bot
  evidence exists for it; resume, continue, delete and fork still fail closed. A tab closed while it starts
  during the outage is aborted (an abort-only proof). Reviews: `review-logic-16.md` (a minted routing id
  broke the UI paths; removed), `review-logic-17.md` (the abort of a starting tab; fixed).
- Follow-ups (minor, not fixed here): P1 (a listed bot session cannot be opened read-only from the ordinary
  session list; needs an optional history cursor in the shared RPC type and a loader change); CR1 (the
  migration runner continues when the pre-migration backup fails; the runner is unchanged by this PR and
  its spec requires it); the P6 partial-adapter edge (a getter that returns undefined or throws on an
  adapter without a setter); a stale provenance association of a reused historical tab id can be rekeyed at
  resolution when the stores recover between admission and resolution (needs the old id and exact timing);
  the Ptah CLI branch of a degraded start; the misleading startup failure text for a zero-event failure.
- CodeRabbit edges on `cefaa26a23` (all three confirmed, fixed): the rollover kickoff `start` gets a
  flight-owned abort signal; dispatch-time refusals keep the client message id and a retried row that failed
  without a start keeps the draft; a Stop that cancels an acknowledged follow-up during the post-send sync
  keeps the draft.
- Visual check: opt-in shot spec `apps/ptah-electron-e2e/src/design-preview/bots-conversation.shot.ts`
  (real bot CRUD, mocked conversation RPC), 7 states in both Ptah Glass themes. PNGs stay local and
  git-ignored under `.ptah/specs/TASK_2026_2642_0d0c/screens/`.
- The "Talk to bot" design is not approved; it is built from existing chat patterns.

## CodeRabbit findings (round 3 of review)

- `review-triage-2.md`: 21 CodeRabbit findings checked; 17 confirmed, 3 already fixed, 1 disputed
  (a reserved steer keeps no priority once its target ended by itself; FIFO is by design).
- Fixed in four rounds of lanes, each round reviewed by an independent codex lane
  (`review-logic-8.md` to `review-logic-11.md`). Main changes: the kickoff settlement is confirmed
  before a rollover promotes; Stop cancels host preparation through an AbortSignal and a failed
  cancellation write is retried; a cancelled resume ends only the query that it created (token
  match); a pre-launch cancellation clears `started_at` only for a confirmed non-delivery;
  the transcript reader aligns replies by start time, scopes its scan and sets `incomplete`;
  the panel keeps one client message id per draft, identity and mode, and keeps drafts
  per bot.
- Accepted edges (need a user Stop inside an in-flight send plus a resend, or two failures at once):
  after a Stop that cancels a follow-up before its reply arrives, the unchanged draft can be cleared
  on the late acknowledgement (the run is cancelled by the user's own Stop); one link scan limit of
  100,000 runs.
- The last review (`review-logic-11.md`) found one more major (a resend of a cancelled follow-up was
  dropped). It is fixed in the store (a cancelled acknowledged run keeps the draft and retires the
  id; spec added) and covered by the inner-loop checks, not by a fifth independent review.
- Visual check repeated on the final state: 7 states x 2 themes (ptah-glass, ptah-glass-light),
  no overflow, no soft errors (conversation RPCs mocked).

## CodeRabbit findings on 152afda134 (last fix round)

- Fixed, with a test each (the new tests fail without the fix):
  1. Transcript reader (`bot-transcript-reader.ts`): a page above 200 entries is cut at a run boundary
     and `nextCursor` continues at the oldest kept run; one run above the cap returns its newest 200
     entries and `incomplete: true`. The store (`fetchTranscriptBound`) follows `nextCursor` inside the
     bound, one page per run at most, with a strict cursor decrease. 25 runs x 9 messages and
     11 runs x 101 entries load completely.
  2. `continueBotSession` refuses a bot send when the live model or effort cannot be applied
     (`applyBotLiveTurnSettings`, `abandonDrive`, `confirmedNotDelivered: true`). A synchronous setter
     throw is inside the race, so no orphan deadline remains. Ordinary chat stays best effort.
  3. Stop stays available for a disabled bot with active work (same bot and workspace only); the editor
     keeps Talk for a disabled bot while the store holds its active conversation, also after the bot
     is selected again in the roster. Send, Steer and Rollover stay blocked.
- Refuted: the summary-only teardown without a retirement fence cannot happen inside one host
  (`summaryOnlyBotSessions` is set only by the rollover summary cold resume with `noTools`; the summary
  run is always the latest run of the link, so the pump fences before the next claim).
- Accepted edge (`review-logic-18.md`, row 4): a second host process on the same database (CLI or
  extension, Electron has a single-instance lock) can claim a run after a failed kickoff and then fail
  the driver lock; the first host then tears the live summary session down without a fence and the new
  row is settled `interrupted`. Needs a failed kickoff plus a second host in the same window. Follow-up:
  fence the summary-only teardown in the host adapter.
- Accepted edge: selecting another bot clears the conversation of a disabled bot with active work; the
  work continues and the user can enable the bot and press Stop. A status lookup that reopens the
  conversation without `bots:start` is a follow-up.
- Review `review-logic-18.md` (read the abort-only change of the earlier round too: no defect). Its
  preview finding (the opt-in screenshot cannot reach its last scene) is refuted: the scene ran in both
  themes (2 passed). The shot spec now goes through an idle conversation before the refusal scene
  and adds `panel-disabled-active-stop`.
- Visual check (Electron, both themes): disabled bot with an active run shows the notice, an enabled
  Stop and a disabled Steer and Send.

## Parent review of 2396b81141 (Stop reachability)

- Fixed in `libs/frontend/bots-ui`, with a failing test first for each:
  1. `canStop` compares the store target (`convStore.botId()`, `convStore.workspaceRoot()`) with the
     panel bot and root, not `conv.workspaceRoot`: the repository returns the creation spelling of
     the folder on Windows. Test: conversation `D:\Proj\x`, panel `d:\proj\x`.
  2. `back()` keeps the conversation while it has active work (like `openEditorFromTalk`). Test:
     disabled bot with a run, Talk, Back, select the same row, Talk and Stop are reachable.
  3. A held conversation outside the Talk view is dropped when its work ends and the store is not
     busy (page effect), so its polling ends. Test: work ends in the editor view.
- Shared helper `conversationHasActiveWork` (store helpers), used by the page.
- Tried and removed: a read-only `attach` (status without `bots:start`) so that Talk and Stop stay
  reachable for a disabled bot after another bot was selected. `review-logic-19.md` found five races
  (a stale attach clears a newer one; Stop during attach; enable during attach; cleanup during send;
  Back before status). A race-free version needs its own store design, so the edge stays a follow-up:
  after selecting another bot the work continues; the user enables the bot and presses Stop.
- Visual check (Electron, 800 px, both themes): `narrow-back-same-row-talk` and
  `narrow-back-same-row-stop` (Talk after Back and the same row, then an enabled Stop).

## Review of the merged tree (R20, R21)

- R20 (`review-logic-20.md`, `DEFECTS FOUND`): merge of PR 2086 is clean (14 files, disjoint paths,
  one `0105` migration). Two races fixed: (A2, MAJOR) Back during a pending send cleared the
  store and lost the reply: Back keeps the store while `busy()`; (A3, MINOR) a deleted bot kept its
  working snapshot and polled: status `BOT_NOT_FOUND` clears the held conversation and stops polling.
- R21 (`review-logic-21.md`, `DEFECTS FOUND`, all MINOR): the `BOT_NOT_FOUND` clear also wiped the
  error of a failed send. Fixed: the error is kept. Two test gaps closed: the panel must be gone after
  Back during a send; no timer may remain after the deletion.
- Reviewed by R21 only on this diff: the fix itself was not re-reviewed by a second lane.
- Checks: prettier, lint and typecheck (bots-ui), related tests (bots-ui), focused Jest (138 tests).
  Each new test fails without its fix.
- Visual check: not required (no template or style change in this round).

## Review-bot findings on 185b8c1f16

- Confirmed, fixed with a test (fails without the fix): a remote `config:autopilot-toggle` that named a
  bot-owned session could change its live permission level, although every bot RPC is host only.
  A remote caller now gets `BOT_SESSION_OWNED` (or `BOT_POLICY_UNAVAILABLE`) for such a target, before
  the permission transition guard runs. The host owner keeps the explicit live level change.
- CI at that head failed in one place: the reviewed write-site audit counted a third `Map.set` in
  `alignSessionRunsToTurns` (the client message id index, local to the call, never a permission key).
  The reviewed count is 3 and the spec names all three writes.
- (b) fixed: `session:list` leaves bot sessions out (`botId` set or `sessionKind: 'bot'`) before it counts and
  pages, so `total`, `hasMore` and offsets stay correct. The bots page does not use `session:list`: it
  reads bot conversations through the `bots:*` RPCs. A test covers both marker forms and two pages.
- (a) kept fail-closed, no change: a bot-store fault still refuses ordinary-chat RPCs for a stored session
  whose record has no `sessionKind`. No version on main can create a bot session (main has no bot start
  and writes no bot provenance, and the metadata fields `botId` and `sessionKind` do not exist there), so
  every unmarked record that exists at the first run of this version is a pre-bot ordinary session.
  But this branch can still write an unmarked record for a bot transcript: the session importer
  adopts a transcript that has no metadata record (for example after the metadata store was lost) with no
  marker. Relaxing the guard would let such a session resume under a fault without its bot policy.
  Option for a later change: stamp `sessionKind: 'ordinary'` on every unmarked record once, at the first
  healthy start of this version, and mark records that the importer adopts.
