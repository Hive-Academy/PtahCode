# TASK_2026_2642_0d0c — Bots phase 2b: conversation, run history and delegation

## Program

Program definition: `TASK_2026_2261_63e3` (`task-description.md`, "Phase 2b", lines 166-172).
Earlier phases are merged: phase 1 `TASK_2026_2274_eb79`, phase 2a `TASK_2026_2391_c203`.

| Phase | Task ID | PR | State |
|---|---|---|---|
| 1 — audit, record, manual editor | TASK_2026_2274_eb79 | #1433 | merged |
| 2a — bot-private memory ownership | TASK_2026_2391_c203 | merged | done |
| 2b — conversation, run history, delegation | TASK_2026_2642_0d0c | — | in progress (this task) |
| 3a — schedules and catch-up | — | — | not started |
| 3b — gateway dispatch | — | — | not started |
| 4 — designer output, controlled transition | — | — | not started |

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

| Batch | State |
|---|---|
| B1 shared | done |
| B2 persistence (+F2, F2b fixes) | done |
| B3a/B3b agent-sdk (+F1 fix) | done |
| B4 bots service (+F3 fixes) | done |
| B5 chat host, B6 RPC, B7 hosts (+F4 fixes) | done |
| B8 "Talk to bot" UI (+F5 fixes) | done; design NOT approved (user decision); Electron visual check still to do |
| Independent review (codex logic + style) | round 1 done: CHANGES REQUIRED; fixes F1-F5 applied; re-review of the fix diff still to do |
| Verify, merge origin/main, commit, push, PR, CI | not done |

Migration 0105 check (2026-12-28, local only; `git fetch` failed, GitHub unreachable): `main` ends at
104. `TASK_2026_2604_e0c2` also plans `0105_routing_bypass_direct_work` and is unmerged. Whichever PR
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
