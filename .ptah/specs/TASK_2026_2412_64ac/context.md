# TASK_2026_2412_64ac — Context

## Origin

Phase 0 of the task-sources roadmap from research task TASK_2026_2411_9a3b (PR #1691, not yet merged).
The research files are not on `main` yet. Read them from the research worktree:

- Report: `C:\projects\PtahCode\.claude-worktrees\task-sources-research\.ptah\specs\TASK_2026_2411_9a3b\research-report.md`
  (Answer, Corrections, Gap-fills, Axes A–F, Recommendation, Phased roadmap, Local consequences, U1–U10, Risks)
- Inputs: `research-internal.md` (drift defects D1–D15), `research-stale-audit.md`, same folder.

## User request

The user asked to evaluate the task manager for external sources (GitHub first; ClickUp, Jira, Plane later)
without losing the local Markdown task files that skills and harvest read, to fix UI/worktree sync
drift, and to retire outdated tasks. On 2026-12-06 the user accepted **all** report recommendations
("lets go with all your recommendations").

## Accepted decisions (user, 2026-12-06)

| # | Decision |
|---|---|
| U1 | Merged-but-not-done tasks: rely on the overlay plus git-ID reconcile; no mass carrier edit |
| U2 | Superseded backlog: doctor-proposed batches confirmed by a human; `superseded_by` + harvester guard; archive by tag; no delete |
| U3 | Keep "never rewrite the carrier" (TASK_2026_959_daca); add git-derived merged evidence (option G) so merged state is not per-machine |
| U4 | Tracker ownership per connection, default none (phase 1+) |
| U5 | Auth: `gh` first, PAT fallback in ISecretStorage, no GitHub App (phase 2) |
| U6 | Publishing local tasks: opt-in, default off, with body preview (phase 2) |
| U7 | Retirement representation: `superseded_by` relation + status `cancelled` + spec-harvester exclusion guard (no new enum value yet) |
| U8 | Remote deletion: mark `remote_deleted`, never remove folder (phase 2) |
| U9 | No folder deletion in phase 0 |
| U10 | Tracker state lives in a gitignored effective-field overlay (E1), main stays clean (phase 1+) |

## Scope of THIS task (roadmap phase 0, provider-free)

| Sub | Scope (from report roadmap) |
|---|---|
| 0a | UI/index hygiene: `folderNames` delta refresh (B5), board `missedPush`, `claim` index gap, excluded-count persistence (D11), reconciler eligibility counters surfaced (D3) |
| 0b | ID-based git reconcile: detect merged work by task ID in main's commit history; read-only report first |
| 0c | Doctor pass for non-canonical carriers (7) and adoptions, previewed batch |
| 0d | Git-derived merged evidence (G) so merged `done` is portable across machines/worktrees; carrier untouched |
| 0e | Retirement queue: doctor proposes, user confirms; `superseded_by` relation; spec-harvester exclusion guard; archive by in-carrier tag; no deletion; bulk safety (hook/queueCap, risk R1) |
| 0f | Sibling-worktree visibility on the board (B3) with `worktreePath` routing; D15 default-root guard |

Out of scope: TaskSource port, any provider connector, `external:` frontmatter, overlay for tracker
fields (phases 1–4).

## Program table (task-sources roadmap)

| Phase | Task ID | PR | State |
|---|---|---|---|
| Research | TASK_2026_2411_9a3b | #1691 | merged / done |
| 0 provider-free fixes (program docs) | TASK_2026_2412_64ac | #1698 | merged / done |
| 0 / P5a S1 sidebar task folder fix | TASK_2026_2414_0b2e | #1697 | merged / done |
| 0 / P5a hotfix: degradation-audit marker | – | #1705 | merged / done |
| 0 / P6 Kanban width + card redesign | TASK_2026_2413_6a32 | #1692 | merged / done |
| 0 / P1 index + UI hygiene | TASK_2026_2416_66fe | #1702 | merged / done |
| 0 / P2 git merged evidence (backend) | TASK_2026_2417_5971 | #1703 | merged / done |
| 0 / P2.B4 renderer half (merged (git) badge) | – | #1725 | merged / done |
| 0 / P3 doctor batch + hygiene (B1–B3) | TASK_2026_2418_e311 | #1704 | merged / done |
| 0 / P3.B4 doctor dialog | – | #1725 | merged / done |
| 0 / P5a follow-up: removed worktree cache | TASK_2026_2420_ca52 | #1752 | merged |
| 0 / P5a follow-up: nested hygiene worktree admitted as `scope: 'open'` (#1698 review) | TASK_2026_2432_0585 | #1741 | merged (refused on write and read paths) |
| 0 / P3 follow-up: doctor lists only `TASK_*` folders (#1698 review) | TASK_2026_2433_642b | #1743 | merged (folded into P4.B2) |
| Side: path containment treats `\` per host OS (#1703 review) | TASK_2026_2424_9350 | – | done (672af21338 on main) |
| 0 / P5b sibling worktrees, routed writes, D15 guard | TASK_2026_2432_0585 | #1741 | merged |
| 0 / P5b follow-up: sibling board staleness, multi-root refresh | TASK_2026_2434_eb52 | #1750 | merged |
| 0 / P4 retirement queue | TASK_2026_2433_642b | #1743 | merged |
| 0 / P4 follow-up: retirement edge cases (r2-5, r2-7, r4) | TASK_2026_2436_9ec6 | #1751 | merged |
| 0 follow-up: narrow hygiene deferral + reason code (2436 r4 F1, F2) | TASK_2026_2440_1cb2 | – | backlog |
| 0 follow-up: startup worktree provenance + owners prune (2420 r3 F-2) | TASK_2026_2441_189e | – | backlog |
| 0 follow-up: admission vs `resolveGuardedTaskFile` w/o visibility (2420 r3 F-3) | TASK_2026_2442_0ff3 | – | backlog |
| 1 TaskSource port + overlay store | – | – | not started |
| 2 GitHub Issues | – | – | not started |
| 3 GitHub Projects v2 | – | – | not started |
| 4 Other providers | – | – | not started |

## Phase 0 wrap-up state (2026-12-12)

- Final reviews: `TASK_2026_2436_9ec6/code-logic-review-r4.md` and
  `TASK_2026_2420_ca52/code-logic-review-r3.md`, both APPROVED WITH FOLLOW-UPS (listed in
  draft PR #1753). All findings are Minor or Moderate and do not block.
- Follow-ups filed (verified on main at 9dd5f545e1), all in backlog with `relates_to` this task:
  - TASK_2026_2440_1cb2: 2436 r4 F1 + F2. A predecessor that does not apply defers every
    applied row, and each deferred row reuses `changed-since-preview`
    (`task-hygiene-batch.service.ts:652-664`).
  - TASK_2026_2441_189e: 2420 r3 F-2. Startup restore does not seed worktree provenance
    (`workspace-restore.ts:76-89`), and `owners` in `worktree-registration.ts:8` is never pruned.
  - TASK_2026_2442_0ff3: 2420 r3 F-3. `task-root-admission.ts:70-71` falls back to
    `ordinary`, while `file-link-root-policy.ts:295-296` rejects with `root-not-open`.
- Dropped: 2420 r3 F-1 (no spec for a pinned inspector that survives 65 lookups). Main already
  has it: `session-task-reader.spec.ts:1021-1043` mounts the reader, which pins its entry
  (`session-task-reader.ts:549`), runs 65 other lookups and asserts the same entry and a ready
  preview. The spec landed in 53f96252f4 (#1752). Not filed: 2436 r4 F3 and 2420 r3 F-4
  (reviewers asked for no action).
- Done: Electron visual check of #1750 (sibling board staleness, multi-root refresh), PASS
  WITH MINOR FINDINGS. Report:
  [`TASK_2026_2447_d531/visual-review.md`](../TASK_2026_2447_d531/visual-review.md). One
  Moderate design note (D1: "also in N worktrees" on almost every card) and Minor text items;
  no issue filed.
- Retirement pass: optional, not run.

## CLI Lanes

- Preference source: no stored preference → default. Mode: enabled. Approval: lane-review.
- ptah_agent_list (2026-12-06 ~15:05 UTC): kimi — confirmed room (5h 56%); antigravity Gemini — unknown
  (weekly 4%); opencode — no usage source; Anubis Code (ptah-cli, anthropic-api) — limits not tracked;
  codex AT LIMIT (resets 2026-12-10 10:34 UTC); antigravity Claude/GPT AT LIMIT (resets 2026-12-07
  14:49 UTC); grok AT LIMIT (402 balance exhausted, reset unknown); claude cli disabled; copilot,
  cursor, pi not installed.
- Route f8f8dfae-dc14-41f5-91c3-112892255714: plan → subagent (opus); plan-review → kimi lane;
  architecture → subagent (opus); arch-review → antigravity gemini-4-neon-high; batch → subagent.
