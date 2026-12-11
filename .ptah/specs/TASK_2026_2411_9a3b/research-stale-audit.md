# Stale task-registry audit — `.ptah/specs` on main

**Date:** 2026-12-06 · **Worktree:** `task-sources-research` (branch `docs/task-sources-research`, tracking main) · **Auditor:** researcher-expert lane

**Question this report serves:** the user says most planned tasks are outdated — later fixes retired them by design but they remain open. Which registry entries are stale, why did the existing machinery let them stay stale, and what retirement rules would fix it? This report supports the decision "which retirement rule(s) to adopt"; it does not pick one.

**Labels:** `[verified]` = computed directly from carriers/git/code in this worktree, command stated. `[inferred]` = judgment from the stated evidence.

---

## 0. Registry shape (baseline correction)

`[verified]` — `ls .ptah/specs | wc -l` → **510 entries**: **507 directories + 3 files** (`README.md`, `registry.md`, `mcp-subagent-smoke-test.md`).

- **450 directories have a `task.md` carrier** and are the auditable registry.
- **57 directories have no carrier** (legacy plain-markdown folders, e.g. `TASK_2026_SUBAGENT_STOP_HANDOFF`, `mcp-handshake-fixes`, `microsoft-store`). The baseline "509 folders" counts these; every per-status number below is over the 450 carriers unless said otherwise.
- 7 carriers are **non-canonical** `[verified]` (found by parser fallbacks, listed in §1.3): BOM-prefixed frontmatter, markdown-style `**Status:**`, `status: in-review` (hyphen), `status: completed`, and one with no status at all. These fail the reconciler's `frontmatterValid` gate (§4.2).

Extraction method: awk parse of YAML frontmatter for all 450 `task.md` files, with fallbacks for folded titles (`title: >-`), BOM, and markdown-bold status lines; 98 carriers missing both `created` and `updated` were dated by `git log -1 --format=%cs main -- .ptah/specs/<id>` (all 98 resolved).

---

## 1. Status distribution and age

### 1.1 Status distribution `[verified]`

Command: `awk -F'\t' '{print $4}' tasks.tsv | sort | uniq -c` over the extracted carrier table.

| Status (raw carrier value) | Count |
|---|---|
| in_review | 197 |
| backlog | 155 |
| done | 67 |
| cancelled | 15 |
| in_progress | 13 |
| in-review (non-canonical hyphen) | 1 |
| completed (non-canonical) | 1 |
| (no status field) | 1 |
| **Total carriers** | **450** |

Open work (backlog + in_progress + in_review + non-canonical review variants) = **367 carriers (81.6%)**. Baseline counts in the task brief (154/12/191/67/15) differ slightly because they predate the non-canonical-carrier recovery above.

### 1.2 Age buckets per status `[verified]`

Reference date 2026-12-06. Effective date = `updated`, else `created`, else git last-commit date of the folder (source used: updated 350, git 98, created 2). Buckets: `<14d` = ≥ 2026-11-22; `14–60d` = 2026-10-07…2026-11-21; `>60d` = < 2026-10-07. Command: awk bucket comparison on the ISO date prefix.

| Status | <14d | 14–60d | >60d | Total |
|---|---|---|---|---|
| backlog | 15 | 140 | 0 | 155 |
| in_progress | 5 | 8 | 0 | 13 |
| in_review (+1 `in-review`) | 102 | 96 | 0 | 198 |
| done (+1 `completed`) | 0 | 10 | 58 | 68 |
| cancelled | 0 | 12 | 3 | 15 |
| no status | 0 | 1 | 0 | 1 |

**The `>60d` row for open tasks is an artifact, not a signal** `[verified]`: 139 of 450 carriers have no `created` at all, and effective dates cluster massively in 2026-11 (337 of 450; `awk` month histogram), consistent with the mid-November bulk import that created the YAML carriers (`git log` shows `chore: track .ptah/specs in git history`, eb10c5cb81). Real task age is better approximated by the `TASK_2026_NNN` sequence: the oldest open carriers are `TASK_2026_155`…`TASK_2026_391` (September-era numbering) sitting in backlog. **Any age-based retirement rule must not trust `updated`** — see §5 option D.

### 1.3 Non-canonical carriers found `[verified]`

| Folder | Defect |
|---|---|
| TASK_2026_314 | BOM before frontmatter `---` |
| TASK_2026_1179_d13, TASK_2026_STALE_WORKTREE, mcp-handshake-fixes | plain markdown, `**Status:**` lines, no frontmatter |
| TASK_2026_2279_ffb9, TASK_2026_904, TASK_2026_905, TASK_2026_1180_handoff_routing | status only as `**Status**:`/`- status:`/`## Status` body lines |
| TASK_2026_MCP_AUTH_REJECT | bare `status: in-review` line, no frontmatter |
| TASK_2026_893_6b26 | `status: completed` (not in the status enum) |

---

## 2. Are `in_review` / `in_progress` tasks actually merged?

Population: **211 carriers** (198 in_review/in-review + 13 in_progress) `[verified]`.

### 2.1 Method

- `gh` is **not usable**: `gh auth status` → "The token in keyring is invalid" for the only account. The planned `gh pr list` batch could not run; **closed-unmerged PRs are undetectable in this environment** (§Unknowns).
- Instead, one full-history dump: `git log main --date=short --format="@@@%h|%ad|%s%n%b" -i --grep="TASK_"` → **3,345 commits** (of 13,345 on main) reference some task ID. Each of the 211 IDs was matched case-insensitively with a right-boundary check (so `TASK_2026_1161` does not match `TASK_2026_1161_9efb`).
- Each matching commit was classified **status-sync/docs** (subject matches `^(docs|chore)\(task-specs\)`, `^docs: (add|record|set)`, or "set/mark … in review" patterns — i.e., the commit only moves the carrier or records reviews) vs **implementation** (anything else: feat/fix/perf/refactor/test, batch trailers).
- Branch cross-check: `git branch -a --merged main` / `--no-merged main` → 43 local/remote branches, **none contains a task ID** — branch-name matching carries no signal in this repo (PRs merge from `feat/…`/`fix/…` branches and are deleted).

### 2.2 Result `[verified]`

| Verdict | in_review | in_progress | Total | Share |
|---|---|---|---|---|
| **Merged-but-not-done** (≥1 implementation commit on main cites the ID) | 85 | 5 | **90** | 42.7% |
| **Indeterminate** (only status-sync/docs commits cite the ID) | 24 | 1 | **25** | 11.8% |
| **No evidence on main** (no commit cites the ID) | 89 | 7 | **96** | 45.5% |
| Closed-unmerged | — | — | undetectable | — |

Commands: matching awk over `/tmp/taskcommits.txt`; per-task classification deduped by commit hash.

Interpretation `[inferred]`:

- The 90 "merged-but-not-done" are the user's complaint made concrete: their work demonstrably reached main (spot-checked: TASK_2026_1172_fd37 ← `641f0c8f24 fix(cli-agent-runtime,vscode-lm-tools)`; TASK_2026_1177_9109 ← `990abc0099 feat(chat,core)`; TASK_2026_2405_c2fb ← `688867a99e fix(vscode-lm-tools)`), yet the carrier still says `in_review`/`in_progress`. On this machine the board may already show some as `done` via the overlay (§4.1) — but the carrier in git, which every other clone and tool reads, is stale.
- "No evidence" is **not** proof of unmerged work: squash-merged PRs that never mention the ID, and PRs titled without the ID, are invisible to this method. Without `gh`, the split between "genuinely unmerged" and "merged invisibly" inside the 96 cannot be resolved here.
- The 25 "indeterminate" had their carrier status moved on main (e.g. `docs(task-specs): set TASK_2026_2378_1d37 to in_review`) but no implementation commit cites them — consistent with work that merged under a differently-titled PR, or with review-only progress.

---

## 3. Backlog staleness — 30-task sample

Population: 155 backlog carriers. Sample `[verified]`: sorted by effective date ascending, took the **oldest 10**, then **every 7th** of the remainder, **capped at n = 30** per the brief (the step yields 21 spread rows; the last was dropped). Per task: keyword search of `git log main -i --grep=…`, title overlap against all later-created carriers, folder artifact scan, and targeted code checks where those were inconclusive.

### 3.1 Verdicts `[inferred]` from `[verified]` evidence (full table in Appendix)

| Verdict | Count | Share of n=30 |
|---|---|---|
| Superseded / done-in-fact (cite later task, merged PR, or code state) | 13 | 43% |
| Still relevant (problem verifiably persists, or too new to judge) | 9 | 30% |
| Unclear (evidence insufficient either way) | 8 | 27% |

**Extrapolation** `[inferred]`: 43% of 155 ≈ **~67 backlog tasks are likely retired-in-fact**. With n=30 the 95% confidence interval is wide (roughly ±18pp → ~40–95 tasks); treat this as "a large minority, plausibly a third to a half", not a point estimate.

Independent floor `[verified]`: **16 of 155 backlog folders (10.3%) already hold completion artifacts** (`*-review.md` / `*-report.md`, the doctor's own completion patterns, `libs/shared/src/lib/types/task-spec.contract.ts:222-227`) — e.g. TASK_2026_619_af7f holds 30 batch executor reports, TASK_2026_667_af48 holds `pr724-review.md`. Command: `ls` per backlog folder filtered by the contract regexes. This overlaps the sample (667, 704, 2306, 1010, 276 — five of the 30) and is the subset a doctor run would already flag.

Notable sample findings:

- **TASK_2026_1192_df7a** (backlog, "Fix MCP handshake race and Antigravity adapter issues") is **done on main**: PR #1287 merged (`cd56bc502f`), and a duplicate carrier-less folder `mcp-handshake-fixes` records the same PR. The registry holds the same work twice, both stale.
- **TASK_2026_704_8918** carries its own retirement instruction in `context.md:48` ("If NG0956 no longer appears, cancel as obsolete") — NG0956 no longer appears in chat/canvas sources, and `312b54f368 fix(canvas): track the lane block by key to stop NG0956` merged. Nobody ran the cancellation.
- **TASK_2026_284** (pi harness target): `pi-cli.adapter.ts:262` now exists in cli-agent-runtime — implemented, carrier never moved.
- Still-relevant examples with teeth: **TASK_2026_481_7b0f** (sync SQLite on the Electron main thread) — `slow-statement-timing.ts:4` documents the condition as still present; **TASK_2026_246** — five >30 kB "god files" still in `libs/backend/agent-generation/src/lib/services/`; **TASK_2026_281** — `harness-rpc.handlers.ts` is still 1,315 lines.

---

## 4. Why the existing machinery leaves tasks stale

### 4.1 The overlay shows `done` without rewriting the carrier — by design

`libs/backend/task-specs/src/lib/task-status-overlay.ts:8-12`: `effectiveTaskStatus()` maps `in_progress`/`in_review` → `done` when the host's merged-set contains the ID. The merged-set is `mergedTaskIds(repoId)` over the `task_close_out_runs` SQLite table (`libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:279-283`), applied at board-read time in `task-index.service.ts:411-414` and wired in `libs/backend/task-end-hook/src/lib/di/register.ts:54-84`.

Consequences `[inferred]`: (a) the carrier in git — the only copy other clones, CLI lanes, and audits see — stays `in_review` forever; (b) the overlay is **per-machine, per-repoId**: a fresh checkout or a second machine has an empty merged-set and shows all 90 merged tasks as open; (c) nothing ever reconciles the carrier itself (TASK_2026_959_daca, in_review, "Task close-out done status without main checkout dirt", exists precisely because writing `done` back dirties the tracked `.ptah/specs` tree).

### 4.2 The PR reconciler only sees tasks with a live session link

`libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts:91-122`: eligible = valid frontmatter **and** status ∈ {in_progress, in_review, done} **and** a session link carrying `worktreePath` + `branch` (`:93-106` — skips are counted as `invalid-frontmatter`, `no-session-link`, `no-branch`). The PR lookup is by **branch name** (`task-pr-reconciler.service.ts:135-155` via `prStatus(mainRoot, branch)`), then a merged PR records a close-out (`:86-102`).

Coverage gaps `[verified from code]`: tasks whose work happened outside a linked Ptah session — manual PRs, CLI lanes, anything predating session-linking, links lost with deleted worktrees — are skipped at `:104-106` and never enter the overlay. The 96 no-evidence + 25 indeterminate tasks of §2.2 are exactly the population this gap produces. Backlog is excluded at `:98` (correctly — no PR to find), which means **no mechanism at all looks at backlog**.

### 4.3 The sweep only deletes finished work

`libs/backend/task-specs/src/lib/task-sweep.service.ts:109-115`: candidates must be `done`/`cancelled` **and** have a parseable `updated` **and** be committed in HEAD (`:55-73`). It never marks anything done, never touches backlog/in_review, and its age input is the unreliable `updated` field (§1.2). It is a cleanup of the already-clean.

### 4.4 The doctor sees the contradiction but is forbidden to act

`libs/backend/task-specs/src/lib/task-doctor.service.ts:283-301`: `status_contradicted_by_artifacts` fires only for `backlog` + a completion artifact — the 16 folders of §3.1 — and is **reported, never repaired** (header `:31-39` and `:279-281`: rewriting a carrier the user did not ask about is "the clobbering this task set exists to stop"). It also never runs by itself (`:9-12`). So the one detector that would catch done-in-fact backlog requires a human to run it and a human to act on every warning. The 57 carrier-less folders are its adoption cases, also unapplied.

### 4.5 Summary of the staleness engine `[inferred]`

1. Merges that bypass a linked session never reach the overlay (§4.2) → 90+ carriers stuck at in_review.
2. The overlay that does fire is display-only and machine-local (§4.1) → git truth stays stale everywhere else.
3. Backlog has no retirement path at all (§4.2–4.4) → the ~43% superseded share accumulates unchecked.
4. Carrier-format drift (§1.3) excludes the oldest tasks from even the reconciler's frontmatter gate (`task-pr-reconcile-scan.ts:93-95`).
5. Date fields were bulk-rewritten by the November import (§1.2) → age-based policies misjudge everything.

---

## 5. Retirement-rule options (not a decision)

| # | Rule | What it fixes | Trade-offs |
|---|---|---|---|
| A | **ID-based merge reconciliation**: extend the reconciler with a lookup by task ID (merged-PR search / `git log --grep` with boundary matching, as in §2.1), not only by session-linked branch | The 90 merged-but-not-done carriers; works for unlinked/manual PRs | GitHub API cost and rate limits; false positives from cross-reference mentions (needs the "status-sync vs implementation" commit split); still needs a write policy for the result |
| B | **Carrier write-back on merge**: when the overlay learns a merge, also write `status: done` into `task.md` | Git truth matches board truth for every clone and tool; makes the sweep (§4.3) effective | Directly against the anti-clobber design (`task-doctor.service.ts:31-39`); dirties the tracked `.ptah/specs` tree on main — TASK_2026_959_daca (in_review) is already scoped to exactly this problem; write conflicts with concurrent user edits |
| C | **`superseded` terminal status (or `relatesTo: superseded-by` relation)**: doctor proposes it when a later task/merged commit cites the older one; human confirms in batch | Backlog retirement (the 43%); preserves history instead of deleting; the registry already has `relatesTo`/`duplicates` fields to hang it on | Schema/enum change across shared types, board UI, and the sweep; auto-detection of supersession is fuzzy (my §3 needed per-task judgment for 8 of 30) |
| D | **Age-based backlog review queue**: board/doctor surfaces backlog older than N days for confirm-retire, using `TASK_2026_NNN` sequence or git folder dates — **not** `updated` (§1.2) | Prevents accumulation going forward; cheap | 139/450 carriers lack `created`; non-numbered legacy IDs need the git fallback; age ≠ staleness (9 of my 30 "old" tasks are still relevant) |
| E | **Extend the sweep** to artifact-complete backlog (the doctor's contradiction set) after preview, keeping the committed-carrier gate (`task-sweep.service.ts:66-73`) | The 16 done-in-fact backlog folders, reversibly | Deletion is still deletion — preview UX must carry the evidence; does not scale to the no-artifact superseded majority |
| F | **Normalize + adopt**: one doctor pass to fix the 7 non-canonical carriers (§1.3) and adopt the 57 carrier-less folders | Reconciler eligibility (`frontmatterValid`), registry completeness | Journal-backed and reversible (`task-doctor.service.ts:189-205`), but adoption invents status from artifacts — the doctor's own `status_inferred` caveat applies |

Combinations are plausible (F first as hygiene, A+B for the in_review backlog, C+D for backlog); the evidence in §2–§3 supports at least one rule from each row that touches a population >40 tasks.

---

## Appendix — sampled backlog tasks (n = 30)

Verdicts: **S** = superseded/done-in-fact · **R** = still relevant · **U** = unclear. Evidence is the strongest single citation; all git hashes are on main.

| # | ID | Status | Title (trimmed) | Verdict | Evidence |
|---|---|---|---|---|---|
| 1 | TASK_2026_886_cae4 | backlog | Task-end hook: dispose worktree, background curation | S | task-end-hook close-out exists (`task-close-out.service.ts`, intro commit `172d73043b`); remaining work tracked in TASK_2026_959_daca (in_review) |
| 2 | TASK_2026_155 | backlog | /goal workflow with Stop-hook evaluator | R | no `/goal`/goal-mode implementation in git log or titles |
| 3 | TASK_2026_246 | backlog | Split agent-generation god files | R | 5 files >30 kB persist in `agent-generation/src/lib/services/` |
| 4 | TASK_2026_266 | backlog | Memory graph + vector explorer | S | PR #1435 `fba2b55e17` feat/thoth-memory-graph; TASK_2026_2273_b41e (in_review) implements it |
| 5 | TASK_2026_269 | backlog | registry.md from the task-index watcher | S | watcher regenerates registry (`task-index.service.ts:10,128`; RegistryGeneratorService in DI) |
| 6 | TASK_2026_274 | backlog | Merge subprocess probes into spawnAndCapture | S | no probe/spawn code left in platform-core; unified `IProcessSpawner` at `platform-core/src/interfaces/process-spawner.interface.ts:154` |
| 7 | TASK_2026_275 | backlog | Extract store from external-marketplaces.component | R | component still 1,093 lines, no dedicated store |
| 8 | TASK_2026_276 | backlog | Ship ptah-python plugin | R | no `plugins/ptah-python`; only planning commit `f1d8f2c2e1` |
| 9 | TASK_2026_279 | backlog | Provenance marker on harness copies | U | no marker found; harness-sync provenance hits are integrity, not copy-markers |
| 10 | TASK_2026_281 | backlog | Harness preflight gaps + split handlers | R | `harness-rpc.handlers.ts` still 1,315 lines |
| 11 | TASK_2026_284 | backlog | pi harness target; opencode skills | S | `cli-adapters/pi-cli.adapter.ts:262` exists |
| 12 | TASK_2026_338 | backlog | Stop CodeExecutionMCP on shutdown, serialize start/stop | U | engine has caller-cancellation only (`code-execution.engine.ts:65-74`); sibling items fixed via TASK_2026_318/332 (done) |
| 13 | TASK_2026_391 | backlog | Curator reads unparseable final message as empty | R | no final-message parse guard in memory-curator extraction path |
| 14 | TASK_2026_428_8f87 | backlog | One shared focus trap for daisyUI modals | R | only per-dialog traps (marketplace ×2, drawer); no shared modal trap |
| 15 | TASK_2026_456_b421 | backlog | Stabilize three load-sensitive specs | U | one spec saw hardening (`9ec626df3e`), no explicit parallel-run fix |
| 16 | TASK_2026_481_7b0f | backlog | Move sync SQLite reads off Electron main thread | R | `slow-statement-timing.ts:4` documents the condition as current |
| 17 | TASK_2026_513_a7c2 | backlog | Reconcile session stats with message footers | S (med.) | TASK_2026_533_b7e1 (done) same defect family; `e61bf22aaf` stats-source fix |
| 18 | TASK_2026_550_9a28 | backlog | Speed up / stabilize Electron e2e | U | e2e commits exist; the named suite not confirmed addressed |
| 19 | TASK_2026_566_9a50 | backlog | Decide tier-2 merge candidates (D4) | R | no tier-2 logic in lane-routing sources |
| 20 | TASK_2026_581_2af1 | backlog | Apps page chat: live transcript + composer | U | sibling TASK_2026_585_3704 (backlog) covers QA evidence; implementation state unconfirmed |
| 21 | TASK_2026_603_b573 | backlog | Failed settings write lands with next save | S | `fcc4a1df29` feat(platform-electron,platform-cli): atomic batch settings writes |
| 22 | TASK_2026_618_c8f4 | backlog | Robust linked-worktree re-listing test | U | only lint-exemption commit `3320697082` touches the spec |
| 23 | TASK_2026_636_0add | backlog | Memory quality, measured | S | PR #601 `79fdc0c533` fix/memory-quality-source |
| 24 | TASK_2026_645_6aaa | backlog | Record M-final memory on canvas Rail board | U | created by `5815b4a9aa` as follow-up; no completion artifacts |
| 25 | TASK_2026_667_af48 | backlog | Ack when a child session fails to start | S | PR #724 merged `d9933c0006`; folder holds `pr724-review.md` + fix-round report |
| 26 | TASK_2026_704_8918 | backlog | Fix NG0956 in chat view | S | own context.md:48 says cancel if gone; no NG0956 in sources; `312b54f368` |
| 27 | TASK_2026_922_d4ad | backlog | Settings field shell in Search and Voice | S | PR #1056 `a63bb52c49`; audit commit `30df3f1a2c` |
| 28 | TASK_2026_1010_ab69 | backlog | Timers adoption batches (family T, step 5) | U | `pr1-review.md` artifact; timer-adoption PRs are other batches (#1150 = 3b) |
| 29 | TASK_2026_1192_df7a | backlog | Fix MCP handshake race + Antigravity | S | PR #1287 merged `cd56bc502f`; duplicate folder `mcp-handshake-fixes` |
| 30 | TASK_2026_2306_a1d6 | backlog | Single source for ptah tool substitution guidance | S | PR #1475 merged `467a1ddb62` refactor/tool-guidance-single-source |

Sample method `[verified]`: `sort` backlog by effective date; `head -10` + `awk NR%7==1` on the rest, capped at 30 rows (the 31st spread row, TASK_2026_2386_774c "Feed harvested tasks into memory and lane-routing scores", created 2026-12-02 and still relevant, was dropped by the cap). Titles trimmed to ~75 chars; full titles in the carriers.

---

## Decisions

1. **Analyzed the 450 carrier folders, not the 510 directory entries.** Options: count everything vs carriers only. Evidence: 57 folders have no `task.md` and 3 entries are files; every status-based rule needs a carrier. Reversible: the 57 are reported separately (§0) and covered by option F.
2. **Dated 98 date-less carriers by git last-commit instead of excluding them.** Options: exclude (loses 22% of the registry, biased toward done/cancelled) vs git-date proxy. Evidence: `git log -1 --format=%cs` per folder. Reversible: §1.2 states the source split (updated 350 / git 98 / created 2).
3. **Replaced the unreachable `gh pr list` with a single full-history `git log --grep` dump matched locally.** Options: skip part 2 vs git-only classification. Evidence: `gh auth status` fails (invalid keyring token); 3,345 task-referencing commits on main give strong coverage. Reversible: rerun the gh batch after `gh auth login` to close the closed-unmerged gap.
4. **Sampled 30 backlog tasks (oldest 10 + every 7th, capped at 30).** The step-7 spread over 145 remainder yields 21 rows; the cap dropped the last one (noted in the appendix) to match the brief exactly. Reversible: the dropped row is named with its verdict.
5. **Classified "merged" by implementation-commit evidence, not by any mention.** Options: any-mention (overcounts: status-sync commits like `docs(task-specs): set X to in_review` would mark 25 more as merged) vs implementation-only. Evidence: §2.1 commit split. Reversible: the indeterminate 25 are reported separately.

## Unknowns

1. **Closed-unmerged PRs** — undetectable without `gh` (token invalid) or the GitHub API; the 96 no-evidence tasks split unknown between "genuinely unmerged" and "merged invisibly" (squash merges without the ID).
2. **Whether the production overlay already shows the 90 as done on the user's machine** — the merged-set lives in a per-machine SQLite (`sqlite-task-end.store.ts:279`), not in the repo; this worktree cannot read it.
3. **8 of 30 sampled backlog tasks are "unclear"** (§3.1) — resolving them needs either the GitHub API or running the affected test suites, both out of scope (read-only, no test runs).
4. **Why 139 carriers lack `created`** — presumably the November import; the import tooling was not located in this pass, so the bulk-rewrite explanation for `updated` clustering is inferred from the date histogram + import commits, not from the importer's code.
5. **The close-out store's actual contents** (which task IDs it holds) — would directly confirm how many of the 90 the overlay already covers; stored outside the repo.
