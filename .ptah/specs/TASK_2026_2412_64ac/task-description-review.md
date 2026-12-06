# Task Description Review — TASK_2026_2412_64ac

Cross-side logic review of `task-description.md` (phase 0, provider-free task-sources fixes).
Reviewer: code-logic-reviewer lane. Date: 2026-12-06. Method: every load-bearing claim about
current behaviour re-verified at its cited file in this worktree; roadmap/decision coverage mapped
against `research-report.md` (Phased roadmap, U1–U10) and `research-stale-audit.md`.

## Verdict

**REVISE** — one Serious finding: requirement 0a.4 pins board-refresh behaviour that already exists
(bulk-run end and surface mount both refetch the full board today), and the Context's D8 claim
("pushes dropped during a bulk run recover only the open detail") is contradicted by the code.
Plus one Moderate factual error (the "7 non-canonical carriers" count). Everything else — coverage
of roadmap 0a–0f and U1/U2/U3/U7/U9, the P1–P5 split, the UI-host claims, 17 of 20 spot-checked
code claims — verified clean, which keeps this out of the "needs another pass" band; the vacuous
criterion and the wrong defect description are real gaps an architect would build on, which keeps
it out of "sound". Fixes are small and localised.

## Claim checks

| # | Spec claim (section) | Cited location | Verified at | Result |
|---|---|---|---|---|
| 1 | Harvester maps `cancelled` → `failed` and calls `reconcileTaskEvents({succeeded:false})` (0e.6) | `spec-harvester.service.ts:363` | `spec-harvester.service.ts:362-369` — verdict is `failed` when `cancelled && (!merged \|\| workVerdict !== 'succeeded')`, fed to `reconcileTaskEvents` | CONFIRMED (nuance: a cancelled task *with* a merged+succeeded record is not failed; the spec's guard target is correct) |
| 2 | Scanner skips only dot-prefixed dirs (Decisions, archive-tag row) | `task-scanner.service.ts:112-113` | `:112-113` — `knownFolders` = directories not starting with `.` | CONFIRMED (`_archive` would surface as excluded `no_carrier`; dot-dir or in-carrier tag required) |
| 3 | Overlay maps only `in_progress`/`in_review` → `done` (Context; 0d.5) | `task-status-overlay.ts:8-12` | `:8-12` exact; `backlog`/`blocked` never overlaid | CONFIRMED |
| 4 | Sweep candidates = `done`/`cancelled` + parseable `updated` + carrier in HEAD; sweep consumes overlay-effective rows (0d.6, D12) | `task-sweep.service.ts:56-59,110-113` | `:109-115` status+date gate, `:56-59` HEAD gate; `tasks-rpc.handlers.ts:770` passes `index.list(root)` rows (overlay-effective) | CONFIRMED — 0d.6's guard is aimed at the right mechanism |
| 5 | Reconcile scan eligibility: valid frontmatter + `in_progress`/`in_review`/`done` + session link with `worktreePath`+`branch` (Context, D3) | `task-pr-reconcile-scan.ts:93-107` | `:93-107` exact; skip counters `invalid-frontmatter` (`:94`), `ineligible-status` (`:99`), `no-session-link`/`no-branch` (`:105`) | CONFIRMED — all four counter names in 0a.7 exist in code |
| 6 | Existing doctor journal makes a confirmed batch revertible (0c.4) | `task-doctor.service.ts:189-205` | `:196-205` — `DoctorJournalEntry` create/delete/rename with original bytes base64-encoded | CONFIRMED |
| 7 | Doctor reports `status_contradicted_by_artifacts` for backlog+artifact, never repairs (0e.1) | `task-doctor.service.ts:283-301` | `:283-301` exact; header `:279-281` "REPORTED, never repaired" | CONFIRMED |
| 8 | Renderer ignores `folderNames` in `tasks:changed`, refetches whole board (Context, D10; 0a.1) | `tasks-store.service.ts:2622-2642` | `handleMessage` reads only `workspaceRoot` (`:1196`); `refreshActiveFromPush` → full `refreshBoard` (`:2626`); backend *does* send `folderNames` (`tasks-rpc.handlers.ts:1513-1518`); feed parses them (`tasks-changed-feed.service.ts:80-105`) | CONFIRMED end to end |
| 9 | "Pushes dropped during a bulk run recover only the open detail" (Context, D8; basis of 0a.4) | `tasks-store.service.ts:1188-1193` | Drop+`missedPush` at `:1188-1191` confirmed, **but** `runBulk`'s finally awaits `reconcileAfterBulk` (`:2033`) which issues `loadBoard()` — "the ONLY board fetch the whole run issues" (`:2186-2188`, `:2208`) — and the open-detail refresh is the part `missedPush` gates (`:2216-2228`); surface mount also fetches (`tasks-view.component.ts:516-522`) | **WRONG** — the board list *is* refreshed when the bulk run ends and when the surface mounts; only the open detail needed `missedPush` |
| 10 | `claim` accepted by schema but never indexed (0a.5, D11) | `task-index.store.ts:423` | `:423` — `null, // claim — reserved, phase 2` | CONFIRMED |
| 11 | Excluded-folder names lost on restart; only the count persists (0a.6, D11) | `task-index.service.ts:886-894` | `:886-889` comment + `priorMeta` null forces full scan until rows reload | CONFIRMED |
| 12 | Tool call without `worktreePath` writes into the main checkout (Context, D15; 0f.7) | `tasks-namespace.builder.ts:1189-1198` | `ready()` defaults `root = workspaceRoot` when `worktreePath` is undefined (`:922-926`); `update` writes via `context.root` (`:1189-1203`) | CONFIRMED with nuance — the default is the *open workspace root*, "main checkout" only when main is the open folder (see finding 6) |
| 13 | Existing visibility cache TTL is 60 s (0f.4) | `git-task-folder-visibility.service.ts:60` | `:60` — `VISIBILITY_CACHE_TTL_MS = 60_000` | CONFIRMED |
| 14 | UI hosts exist: excluded-folders drawer in maintenance dialog; board filter bar; task card (UI impact table) | `task-maintenance-dialog.component.ts` | Drawer with per-folder typed reasons + `namesUnavailable` state (`:223-311`); sweep-dialog pattern in same dialog (`TaskSweepDialogComponent`, `:237`); `filter/task-filter-bar.component.ts` and `board/task-card.component.ts` both exist | CONFIRMED — "minimal surface" claim is right |
| 15 | Merged set behind the `done` overlay is per-machine SQLite (Context) | `sqlite-task-end.store.ts:279-283` | `:279-283` — `mergedTaskIds` SELECT over `task_close_out_runs` | CONFIRMED |
| 16 | `queueCap` exists for X1.2 | `task-end-hook-config.ts` | key `:21`, default 50 `:46`, clamp 1–1000 (spec test `:157`) | CONFIRMED |
| 17 | `status_inferred` marker exists for 0c.1/0c.2 | `task-frontmatter.ts:68` | schema field `:68`; doctor adoption always writes it (`task-doctor.service.ts:1027-1029`) | CONFIRMED |
| 18 | Doctor reports `dangling_relation` today (0e.5, 0e.8) | `task-doctor.service.ts` | codes `dangling_parent`/`dangling_relation` at `:129`/`:135`, cross-file set `:224-229` | CONFIRMED |
| 19 | "7 carriers are non-canonical … and fail `frontmatterValid`" (Context ¶1; 0c) | audit §1.3 | Direct folder check in this worktree: all 10 §1.3 folders have `task.md`; 9 fail the gate today (8 no-frontmatter: `TASK_2026_1179_d13`, `TASK_2026_STALE_WORKTREE`, `mcp-handshake-fixes`, `TASK_2026_2279_ffb9`, `TASK_2026_904`, `TASK_2026_905`, `TASK_2026_1180_handoff_routing`, `TASK_2026_MCP_AUTH_REJECT`; 1 invalid status: `TASK_2026_893_6b26` `status: completed`); the BOM carrier `TASK_2026_314` **parses** — `parseTaskFile` strips a leading BOM (`task-frontmatter.ts:112-114`, `:246-248`) | **WRONG** — 9 fail the gate, 10 folders exhibit the §1.3 defects; the audit's own §1.3 table lists 10, so "7" matches neither its source nor the code |
| 20 | Registry is git-tracked, 4464 files (Context ¶1) | report [V] 2026-12-06 | `git ls-files .ptah/specs` = **4469** in this worktree today | DRIFTED (approximate; was 4464 at audit time — see finding 7) |

## Findings

1. **Serious — §0a req 4 is already-implemented behaviour, and the Context's D8 claim is wrong.**
   Requirement 0a.4 ("when a push is dropped during a bulk run or while no task surface is mounted,
   the board list … shall be refreshed when the bulk run ends or the surface mounts") cannot fail
   against current code: `runBulk`'s `finally` awaits `reconcileAfterBulk`
   (`tasks-store.service.ts:2033`), which issues a full `loadBoard()` (`:2208`, documented at
   `:2186-2188` as the run's one board fetch), and `TasksViewComponent`'s constructor calls
   `loadBoard()` on mount (`tasks-view.component.ts:516-522`). The Context sentence "pushes dropped
   during a bulk run recover only the open detail (`:1188-1193`, D8)" is contradicted by the same
   code: `missedPush` exists precisely because the open *detail* is the only thing `loadBoard`
   does not cover (`tasks-store.service.ts:1167-1171`, `:2216-2228`). Impact: P1 would claim
   "D8 fixed" with zero change, and the architect designs 0a partly around a non-gap. Fix: correct
   the Context sentence; then either drop 0a.4, re-scope it to the real residual gap (if the author
   can name one — none was found in this pass), or restate it explicitly as a regression guard over
   existing behaviour so the criterion is honest about pinning, not adding.

2. **Moderate — the "7 non-canonical carriers" population is wrong.** Stated in Context ¶1 and
   repeated in the 0c requirement line ("repairs the 7 non-canonical carriers"). The audit's own
   §1.3 table lists 10 folders; direct inspection in this worktree shows all 10 have `task.md`,
   9 fail `frontmatterValid` today (8 no-frontmatter + 1 `status: completed`), and the BOM carrier
   `TASK_2026_314` parses because `parseTaskFile` strips a leading BOM
   (`task-frontmatter.ts:112-114`, `:246-248`) — so the Context's "fail `frontmatterValid`" is also
   wrong for that carrier. Implementation is unaffected (0c.1's defect shapes cover all ten, and the
   doctor discovers the set at runtime), which is why this is Moderate not Serious. Fix: state the
   count as the §1.3 set (10 folders, 9 failing the gate) or make 0c count-agnostic ("every carrier
   the doctor's plan flags as non-canonical").

3. **Minor — 0e.4 "no other field and no body text shall change" conflicts with the writer's
   automatic `updated` stamp.** Every `TaskWriterService.updateMetadata` write splices
   `{ ...patch, updated: new Date().toISOString() }` (`task-writer.service.ts:1323-1326`). If the
   retirement batch goes through that path, `updated` changes on every retired carrier and a
   literal test of 0e.4 fails. Fix: "no other field except `updated`", or specify a journal/splice
   write path that does not stamp.

4. **Minor — the P1–P5 split is sound on dependencies but silent on shared-file contention between
   "parallel" PRs.** P1 (0a.7 reconcile counters, UI table row 1: the excluded-folders drawer) and
   P4 (0e retirement panel, UI table row 2: same dialog) both touch
   `task-maintenance-dialog.component.ts`; P1 (delta refresh) and P5 (sibling rows) both touch
   `tasks-store.service.ts` and board components, yet the note "(P1 and P5 may run in parallel with
   P2)" implies P1∥P5. The declared dependencies themselves check out: P4←P2 (0e.1 needs 0b
   evidence) and P4←P3 (0e.12 needs the X1 mechanism) are the real ones; no P4↔P5 or P2↔P3 hidden
   dependency found; the two `spec-harvester.service.ts` touches (0d.7 in P2, 0e.6 in P4) are
   serialised by P4←P2. Fix: one sentence assigning the maintenance-dialog changes to a single PR
   or stating the expected merge order.

5. **Minor — 0b.1's classification rules are not self-contained.** "Using the audit's
   classification rules (§2.1)" points at an unmerged research document (PR #1691; read from the
   sibling `task-sources-research` worktree, `research-stale-audit.md:74-78`). 0b.8's fixture test
   makes the behaviour verifiable, so this is testable as written, but the implementer needs the
   status-sync/docs vs implementation subject patterns in hand. Fix: copy the patterns into
   `implementation-plan.md` (or an appendix) when the architect writes it.

6. **Minor — Context ¶2 (D15) says "writes into the main checkout"; the code's default is the open
   workspace root.** `ready()` sets `root = workspaceRoot` when `worktreePath` is undefined
   (`tasks-namespace.builder.ts:922-926`). 0f.7's own phrasing ("a session linked to a different
   worktree than the open root") is the correct framing; the Context sentence should match it.

7. **Minor — "git-tracked, 4464 files" drifts.** `git ls-files .ptah/specs` returns 4469 in this
   worktree today. Harmless; mark it approximate or drop the number.

### Coverage and testability notes (checks 1, 2, 5, 6 — no findings)

- **Coverage is complete.** Roadmap 0a→§0a (B5 delta refresh 0a.1–0a.3, missedPush 0a.4, claim
  0a.5, excluded persistence 0a.6, D3 counters 0a.7), 0b→§0b, 0c→§0c, 0d→§0d, 0e→§0e+X1,
  0f→§0f. U1 (overlay default + opt-in batch, 0e.11), U2 (doctor-proposed confirmed batches,
  0e.3), U3 (carrier byte-identical, 0d.3 + non-goals), U7 (`cancelled`+`superseded_by`+guard, no
  new enum, 0e.4/0e.6 + non-goals), U9 (no deletion, 0e.10 + non-goals) all land. Nothing
  out of scope slipped in: no provider work, no `external:` field, no folder deletion, no
  merge-state carrier write-back (0d derives at read time, Decision 1). The one scope addition
  beyond the roadmap text — 0b.4 (D4, configured default branch) — is a defensible part of making
  the git reconcile correct and matches the report's Local consequences row for task-end-hook.
- **Testability is otherwise good.** Concrete, falsifiable criteria include 0b.7 (`git status`
  identical, no close-out run), 0d.2 (deterministic two-clone fixture), 0c.3/0e.3
  (no-confirm-no-change), 0f.4 (TTL-bounded, constant verified at claim 13), X1.1–X1.4. Honestly
  disclosed deferrals, not findings: 0a.2's threshold and 0d.7's harvest question sit in Open
  questions; 0d.5's "unless the architect documents a reason" is a bounded escape hatch.
- **UI impact claims are accurate** (claim 14): all three "existing host" rows verified; the one
  new surface (0c/0e panel) follows the existing sweep-dialog pattern in the same component.
- **Requirements drift sweep (role hunt list):** 0a.1–0a.3 and 0a.5–0a.7 target verified gaps;
  the sibling-case check (0e.5 reuses the existing `dangling_relation` reporting, 0e.8 suppresses
  it for archived targets) is internally consistent; no stated behaviour was found implemented for
  one case and skipped for its sibling in the requirements themselves.

## Lane-introduced constraints

- Read-only scope: no source or spec files were edited; no builds, tests, nx, or git-mutating
  commands were run (lane scope forbids them). All verification is by reading code at the cited
  locations, plus `git ls-files` and direct inspection of the ten §1.3 spec folders.
- Line numbers are from this worktree (`task-staleness-phase0`) on 2026-12-06 and will drift as
  main moves; the research documents were read from the sibling `task-sources-research` worktree
  (PR #1691, unmerged).
- Finding 2's recount (9 failing carriers, 10 defect folders) is a point-in-time folder inspection,
  not a re-run of the audit's full awk extraction over all 450 carriers; folders beyond the §1.3
  set were not re-audited.
- The D8 rebuttal (finding 1) is grounded in the code's own doc comments and call sites, not in a
  runtime reproduction; no renderer was launched.

## Proposed removals

None. The spec proposes no removal of an existing capability. 0e.7 hides *archived* tasks from the
default board view, but the archive tag does not exist yet, so no task visible today changes
visibility; the sweep, doctor, reconciler and harvest behaviours are extended, not removed. Nothing
to escalate to the user.
