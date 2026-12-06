# Task Description Review, Round 1 — TASK_2026_2412_64ac

Re-review of `task-description.md` revision 1 against `task-description-review.md` (REVISE: 1 Serious,
1 Moderate, 5 Minor) and the two user-reported additions (0f-S1, K1). Same method: every new or
changed claim re-verified at its cited file in this worktree on 2026-12-06.

## Verdict

**APPROVED** — all 7 round-0 findings are resolved in the text (not just acknowledged), and the two
new requirements are testable, correct against the code at their cited lines, in scope, and carry a
sound P5/P6 disjointness/sequencing plan with P6 landing before design gate 1.7. No new
Blocking/Serious findings.

## Finding status

| # | Round-0 finding (severity) | Status | Evidence in revised spec |
|---|---|---|---|
| 1 | 0a.4 pins existing bulk-run/mount board refresh; Context D8 claim wrong (Serious) | **Resolved** | Context now states the verified flow — drop + `missedPush` (`:1188-1191`), `reconcileAfterBulk` always awaits full `loadBoard()` (`:2202-2214`), `missedPush` gates only the open detail (`:2216-2228`), mount fetches (spec lines 23-26). 0a.4 withdrawn, number kept, restated as an explicit regression guard on existing bulk-run handling (lines 74-78) — honest pinning, no phantom work. D8 removed from the 0a heading (line 65) and Goal 3 reworded (lines 48-49). Decisions table records the withdrawal with evidence (line 349). Matches code: `tasks-store.service.ts:1188-1191, 2033, 2202-2228`; `tasks-view.component.ts:516-522`. |
| 2 | "7 non-canonical carriers" count wrong (Moderate) | **Resolved** | Context (lines 12-17) now reports the §1.3 set as 10 folders, 9 failing `frontmatterValid` (8 no-frontmatter — including the detail that `TASK_2026_1179_d13` also starts with a BOM, which matches the BOM byte I observed in its `task.md` — and 1 `status: completed`), and the tenth (`TASK_2026_314`) parsing via BOM strip (`task-frontmatter.ts:246-248`). 0c made count-agnostic: "every carrier its plan flags as non-canonical (today the audit §1.3 set: 10 folders, 9 of which fail `frontmatterValid`)" (lines 111-113). Matches my independent recount exactly. |
| 3 | 0e.4 "no other field" vs automatic `updated` stamp (Minor) | **Resolved** | 0e.4 now reads "no other field except the writer's automatic `updated` timestamp (`task-writer.service.ts:1323-1326`), and no body text, shall change" (lines 157-160). Citation correct. |
| 4 | Shared-file contention between "parallel" PRs unstated (Minor) | **Resolved** | New "Order and shared files" list (lines 296-309): P1 and P5 serialised on `tasks-store.service.ts` ("one after the other … not in parallel", lines 305-306); P1 before P4 on `task-maintenance-dialog.component.ts` (lines 307-308); P5/P6 board files listed with a sequencing fallback (lines 301-304); P1∥P2/P3 and P5∥P2/P3 parallelism retained (line 309). Covers every contention pair I named. |
| 5 | 0b.1 classification rules not self-contained (Minor) | **Resolved** | 0b.1 now requires the architect to copy the status-sync/docs vs implementation subject patterns from `research-stale-audit.md` §2.1 into `implementation-plan.md`, with the reason (source not on `main`) (lines 95-96). The revision log (line 375) explains why the patterns are not inlined in the spec itself — acceptable: the requirement now forces the copy at the next artifact. |
| 6 | D15 "main checkout" imprecise (Minor) | **Resolved** | Context (lines 21-23) now says "writes into the open workspace root even when its session is linked to a different worktree" and cites `tasks-namespace.builder.ts:922-926` alongside `:1189-1198`. Matches the code (`ready()` defaults `root = workspaceRoot`, `:922-926`). |
| 7 | "4464 files" drifted (Minor) | **Resolved** | Context line 5: "about 4,470 files on 2026-12-06" — approximate and dated; consistent with my `git ls-files .ptah/specs` = 4469. |

## New requirements check

### 0f-S1 (session inspector resolves worktree tasks; P5)

Claim checks against code — all confirmed:

| Claim (spec lines 200-206) | Verified at | Result |
|---|---|---|
| `withMissingTasks` (`session-organization-rpc.handlers.ts:380-409`) computes `missing` from `taskIndex.list(<session workspaceRoot>)` | `:380-409` — `this.taskIndex.list(workspaceRoot)` (`:387`), `known` = index tasks + excluded folder names (`:388-392`), `missing: !known.has(task.taskId)` (`:407`) | CONFIRMED — a folder existing only in a worktree is not in the main-root index, so it is marked missing |
| Inspector reads pass the link's `workspaceRoot`: `tasks:getDigest` (`session-task-reader.ts:420-423`), `tasks:getArtifact`/`tasks:readFolderMarkdown` (`:287-291`, `:319-333`), `tasks:listFolderEntries` (`:481-486`) | digest params `:419-423`; preview params `:287-291`; `openDocument` root `:319`, read `:332-334`; list params `:480-486` — all send `link.workspaceRoot` | CONFIRMED — no read path resolves a worktree today |
| Session summary carries `worktreePath` and `branch` (`session-organization.types.ts:130-131`) | `:130-131` — `worktreePath: string \| null`, `branch: string \| null` on `SessionOrganizationSummary` | CONFIRMED |
| (Lane-requested) session task links really carry `worktreePath` | `SessionAutoLinkService.recordWorktree` populates it from worktree file-write evidence and `git worktree add` commands (`session-auto-link.service.spec.ts:226-258` asserts `getOrganization(...)?.worktreePath` equals the worktree); `readGitWorktreeInfo` reads branch from the worktree's `HEAD` (`git-worktree-info.ts:56-59`) | CONFIRMED — populated when the session has worked in a worktree; absent otherwise, which criterion 2 explicitly covers |

Criteria 1-7 are testable (criterion 7 names the spec locations: backend handler and/or renderer
reader specs). Correctness spot-checks: criterion 4's "missing only when the folder exists in none
of session worktree / any registered worktree / main checkout" preserves today's exclusion-aware
semantics (`:390-391` — an excluded folder still exists on disk, so it is not missing); criterion
5 matches the merge-then-remove-worktree flow (folder reaches the main checkout via the merge);
criterion 6 mirrors the handler's existing degrade-without-missing behaviour on index read failure
(`:393-401`). Scope: user-reported (decisions.md row 8), same main-root-lookup defect class as
D1/D15, read-only surface (digest/preview/open), so it introduces no new write-path risk; joining
0f/P5 is coherent with Goal 2 (cross-worktree drift).

### K1 (Kanban column widths; P6)

Claim checks against code — all confirmed:

| Claim (spec lines 228-230) | Verified at | Result |
|---|---|---|
| Expanded column fixed at `w-[242px]` / `min-[1100px]:w-[220px]` (`task-column.component.ts:67`) | `:67` exact; template comment `:36-40` documents the fixed-lane design intent | CONFIRMED |
| Collapsed rail `w-[58px]` (`:43`) | `:43` exact (`data-testid="task-column-rail"`) | CONFIRMED |
| Width assertions at `task-column.component.spec.ts:229-230`; rail assertion `:239` | `:229-230` assert both fixed classes; `:239` asserts `w-[58px]` on the rail | CONFIRMED |

Criteria 1-7 are testable: K1.1/K1.2 (share width above the minimum sum, scroll below it) fit the
existing lanes container (`flex … overflow-auto`, `task-board.component.ts:70`) with column-side
class changes; K1.3 needs no card edit — the card root is a block-level `<article>` with no fixed
width (`task-card.component.ts:170-171`), so it fills a widened column automatically, which keeps
P6's "shall not touch `task-card.component.ts`" constraint consistent with K1.3; K1.6 names the
specs to update and the rail assertion to keep green; K1.7 (before/after Electron screenshots,
dark+light, wide+narrow) is verifiable and matches the lane UI-verification rule. K1.2's minimum
width is deferred to designer/implementer but must be stated — same disclosed-deferral pattern as
0a.2, acceptable.

P5/P6 disjointness and ordering: P6's file set (`task-column.component.ts` + spec, plus
`task-board.component.ts` + spec only if the lanes container needs it) is disjoint from P5's
(`session-organization-rpc.handlers.ts`, `session-task-reader.ts`, index/sibling backend,
`task-card.component.ts`, `tasks-store.service.ts`) except the conditional
`task-board.component.ts`, for which the spec states an explicit sequencing rule (P5 starts after
P6 merges if it needs that file, lines 301-304). P6's placement before design gate 1.7 is stated
twice (split table line 294; UI impact note lines 278-279, with the reason: the 0f badge is
designed on the corrected layout). Both hold.

## New findings

None at Blocking or Serious. Scope examined for this round: the full revised spec (revision log
cross-checked line by line against the changes), the four S1 code citations, the two K1 code
citations plus the lanes container and card root, the session-organization `worktreePath`
producer path, and the P5/P6 file/ordering claims. Residual uncertainty: K1.1's "no horizontal
scrollbar" and K1.7's screenshot criteria can only be finally judged on the rendered board (a P6
implementation-time check, not a requirements defect); whether `task-board.component.ts` truly
needs no change for K1.1 is an implementation detail the spec already hedges with its conditional
file list.
