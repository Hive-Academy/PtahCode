# Status — TASK_2026_2479_bef6, Codex API lane (env_key design)

**NEW DESIGN, 2026-12-18 (D35).** Branch `feat/codex-api-lane`. The two-home design is replaced by a `codex-api`
CLI lane that uses a Codex custom provider with `env_key` (spike: `spike-env-key-report.md`). D29-D33 are
superseded. The plan of record is `implementation-plan-v2-env-key.md` (author lane: antigravity; reviewer lane:
codex; one review round, at most one revision). Gate 2 is NOT passed. `batch` and `implement` wait for the
user's go. The sections below are history of the two-home design.

---

## Gate 2 state, 2026-12-18 (v2 plan)

| Step | Result |
| --- | --- |
| Author (antigravity lane) | `implementation-plan-v2-env-key.md` written. |
| Cross-side review (codex lane) | `implementation-plan-v2-review.md`: **REVISE** (3 Blocking, 6 Serious, 2 Moderate, 1 Minor). |
| Revision 1 (same author lane) | Plan revised in place. `implementation-plan-v2-revision-log.md` maps R1-R12 to fixes. Not re-reviewed (cap: one review round, one revision). |
| Gate 2 | **Waits for the user's go.** `batch` and `implement` have not started. |

# Status — TASK_2026_2479_bef6, Codex (API) own account home

**PARKED again, 2026-12-18 (D34).** The user stopped revision 3 and wants to test a different approach
first: keep ONE Codex home and give an API-key lane its key through a Codex custom provider
(`model_providers.<id>.env_key` plus `-c model_provider=<id>`), with no second home. No lane runs.
Nothing is committed. `implementation-plan.md` is revision 2 (the last reviewed version). The file
`implementation-plan-revision-3-log.md` is a skeleton only. D29 to D33 (cap exception and the four
user answers Q1 to Q4) stay recorded. They apply only if the two-home design returns.

Gate 2 is NOT passed. `batch` and `implement` have not started.

---

**RESUMED 2026-12-18** (the user un-parked the task). Worktree `feat-codex-api-own-home-impl-3f4691718e3e`,
branch `feat/codex-api-own-home-impl`, based on `origin/main` at merge `14e35572ed`.

## State at 2026-12-18 (revision rounds 1 and 2 done, cap reached)

| Step | Result |
| --- | --- |
| Anchor re-check (`plan-anchor-recheck.md`) | All cited anchors hold. Five Gate 2 blockers keep their status. New gap: remote-access policy gate. |
| Revision 1 (author antigravity lane, D27) | Written. Review `implementation-plan-review-r1.md`: **REVISE** (5 Blocking, 9 Serious, 3 Moderate, 1 Minor). |
| Revision 2 (same author lane) | Written. Review `implementation-plan-review-r2.md`: **REVISE at the cap** (5 Blocking, 9 Serious, 3 Moderate). |
| Gate 2 | **NOT PASSED.** The revise cap (2 rounds) is spent. The open items go to the user (parent session). |
| `batch`, `implement`, ... | Not started. They wait for the Gate 2 go. |

The `claude` CLI lane is disabled in this app. The user chose gemini, codex and ollama lanes with
subagents (D27). Author family: antigravity. Reviewer family: codex.

Do not commit `subagent-handoff-*.md` files in this folder (D25).

---

## History (written before the resume)

**POSTPONED to the next release, after tonight's release.** The user took this decision through the
parent session on 2026-12-14. The task is parked, not cancelled and not blocked.

## State of the work

All document gates up to Gate 2 are passed. No implementation has started. No source file is
changed. No pull request exists. Nothing is committed to `main`.

| Phase | State |
| --- | --- |
| `plan` + `document-review` | **Gate 1 (requirements) APPROVED** (D22), after three rounds. |
| `research` (Claude-parity comparison) | Delivered. Verdicts: 5 reuse, 4 adapt, 0 new (D15). |
| `design` + `document-review` | **Gate 1.7 (design) APPROVED** (D26), after three rounds. |
| `architecture` | Revision 0 written. `implementation-plan.md` (1051 lines) is in this folder. |
| `architecture` cross-side review | Round 0 complete: **REVISE**. `implementation-plan-review.md` holds 6 Blocking, 7 Serious, 2 Moderate and 1 Minor finding. The reviewer judges Gate 2 blockers A and E as failed, B, C and D as partial. |
| **Gate 2 (go decision)** | **NOT PASSED, and not requested.** The plan needs revision round 1 first. The go decision is deferred to the next release by the user's own decision. |
| `batch`, `implement`, `review`, `tests`, `visual-review`, `completion` | Not started, and not to be started before Gate 2 passes. |

## The state of Gate 2, stated plainly

Gate 2 is not passed. The architecture plan is substantial and its reuse model is sound, but the
cross-side review found six Blocking defects. The coordinating session independently confirmed the
two most important of them in the source, so they are not reviewer noise.

The root cause of four findings is one wrong assumption. The plan reasons about concurrency inside
one Electron main process. The headless host is also a supporting host, and every headless process
shares one activation file with every other headless process. Evidence:
`libs/backend/platform-cli/src/implementations/cli-state-storage.ts:28` loads the file once in the
constructor and never re-reads it, `:78` writes the whole map from that stale copy, `:77` uses one
shared temporary path, and `:69-71` turns a read error into an empty record. An in-process lock
keyed by a `WeakMap`, which the plan proposes, cannot serialize those writers.

## What remains

1. **Revision round 1 of the architecture plan.** Fix the 6 Blocking and 7 Serious findings. The
   concurrency model of section 5 and blockers A, C and E need rework, not an edit.
2. A second cross-side review round, then the Gate 2 go decision from the user.
3. After a go: `batch`, then `implement`, `review`, `tests`, `visual-review` and `completion`.
3. The mandatory Electron visual check for the UI change, in both themes, on an isolated profile.
   It covers the new Codex Accounts view and, per D19 condition 2, the Claude Accounts tab.
4. One independent cross-family review of the whole diff before the first push. It must list every
   changed Claude path (D19 condition 5).
5. Commit, push, open the pull request against `main`, watch CI, answer review threads. No merge.

## How to resume

- Read `HANDOFF.md` in the worktree root first, then `decisions.md` (D1 to D26 are binding),
  `task-description.md`, `design-spec.md` and `implementation-plan.md`.
- The worktree `/home/<user>/projects/PtahCode/.claude-worktrees/feat-codex-api-own-home-605ed41765e1`
  and the branch `feat/codex-api-own-home` stay in place. The user owns their removal.
- Rebase or merge `main` into the branch before the work restarts, because the branch will be
  behind after tonight's release.
- Re-read the five Gate 2 blockers in `implementation-plan.md` against the code at that time. The
  plan cites `file:line` evidence, and a release can move those lines.
- Start the revision round from `implementation-plan-review.md`, finding F1 first. Keep the author
  family `claude` and the reviewer family `codex`, so the review stays cross-side. Run the phase on
  a CLI lane, not a subagent (D24).

## Do not commit

`subagent-handoff-ui-ux-designer-44674b7a.md` and `subagent-handoff-ui-ux-designer-9ba932d0.md` are
host-generated stubs, not deliverables (D25). PNG and JPG files under `.ptah/specs/**` are
git-ignored; the prototype screenshots stay uncommitted.
