# Research Report - TASK_2026_2411_9a3b

Labels: **[V]** verified by reading code or a source this pass; **[R]** relied on an input report (not re-verified); **[I]** inferred.
Date: 2026-12-06. Inputs: `research-internal.md` (INT), `research-external.md` (EXT), `research-stale-audit.md` (AUD). All paths relative to the worktree. No web search was run in this pass; every external API fact is **[R]** from EXT (which says its own search tool fell back to a non-Ptah search).

## Question

- Decision this supports: how to connect GitHub Issues/Projects (then ClickUp, Jira, Plane, Linear) to the task manager without losing the `.ptah/specs/<ID>/task.md` file contract, and how to stop open/stale tasks from accumulating.
- Question: which source-of-truth model, sync/freshness fix, retirement model and adapter layer fit this codebase, in what order?
- Bounds: no implementation design at file level; no provider other than GitHub examined beyond EXT; `gh` was invalid on the audit machine so closed-unmerged PRs are unknown; the renderer UI and the VS Code host were not examined; two more AUD retirement options (A-C seen in full here, D-F read) are used as stated.

## Answer

1. Keep **files canonical for content** and make the tracker canonical only for a **small set of tracker-owned fields** (axis A option 3, per-field ownership). Every row on the board has a folder, but remote issues are materialized lazily and filtered, not eagerly (Axis F). Reason: harvest, digest, the scanner and every skill read `task.md` plus sibling docs directly [V], and the index stores no body [V].
2. Do **phase 0 first, with no provider**: the stale problem is mostly a reconciler coverage gap (INT D3, AUD 4.2), not a sync problem. Extend merge reconciliation to be ID-based, add a retirement path that cannot poison harvest grades, and fix cross-worktree visibility of the overlay. These pay off even if no connector ships.
3. Sync model: **poll into a gitignored effective-field overlay** (Axis E1), not into tracked carriers on main, with a per-link `base` snapshot in a **sidecar store**, plus a small committed `external:` identity block (`provider`, `id`, `url`) written on the task's own branch. A tracked-file sync (E2 sync-branch PRs) is the fallback if the user wants tracker state in git.
4. GitHub first with the user's **`gh` auth** (already used for PR status [V]), REST `since` + ETag for issues and a cheap GraphQL sweep for Projects v2 (board moves do not bump issue `updated_at` [R]).
5. Retirement: proposed by the doctor and confirmed in batch; retired tasks must not record `failed` harvest grades (spec-harvester guard or a `superseded` status); **archive via an in-carrier tag or a dot-dir `.archive/`, never delete without an explicit user decision (U9)**. Mass edits are user-reserved.
6. Important correction to INT: `.ptah/specs` **is git-tracked** (see Corrections). Worktree drift is "branch-local until merged". Carrier write-back is not cheaper, though: `TASK_2026_959_daca` removed it on purpose because it dirtied main, so the overlay stays the mechanism for merged `done`.

## Corrections to the input reports (spot checks)

| # | Claim in input | Check | Result |
|---|---|---|---|
| 1 | INT §3, D12: ".ptah/** is gitignored, so there is no git undo; sibling worktree folders exist only on disk" | `.gitignore:112` ignores `.ptah/**` but `:115-116` re-includes `.ptah/specs/` and `.ptah/specs/**`; `git ls-files .ptah/specs` lists 4464 files; `task-sweep.service.ts:68-73` says "`.ptah/specs` is tracked" and refuses uncommitted folders | **Wrong [V].** Specs are tracked. Only some paths are ignored (`HANDOFF.md`, images, `.harvested.json`, `README.md`, `*.log`: `.gitignore:121-138,237`). Sweep is reversible for committed folders. A worktree's new task is on disk and in that branch only until merge. D1 stays real for in-flight work; D12 severity drops. |
| 2 | INT §5 / AUD 4.1: overlay maps `in_progress`/`in_review` to `done` only | `task-status-overlay.ts:8-12` | **Confirmed [V]**. `backlog`/`blocked` are never overlaid. |
| 3 | AUD 4.3: sweep needs `done`/`cancelled`, parseable `updated`, carrier in HEAD | `task-sweep.service.ts:56-59,110-113` | **Confirmed [V]**. |
| 4 | INT §6: harvest completion is raw carrier `status in {done,cancelled}`, no overlay | `spec-extractor.ts:2-8,435`; `resolve-completion.ts:17-38`; `spec-harvester.service.ts:200,217-222,307-320` | **Wrong (partly) [V, orchestrator-verified].** `extractSpec` sets `spec.completed` from the raw carrier, but the harvester ignores it and calls `resolveCompletion`: complete = close-out-store merged record **OR** raw carrier `done`/`cancelled`. So a merged-PR task whose carrier is still `in_review` **is** harvestable through the close-out service. The raw-carrier contract still holds for `CarrierReader` and for the run worker's `promoteSettled` (see gap-fill (a)). |
| 5 | INT §6: detector "not read in detail" | read this pass | **Filled in**, see gap-fill (a). There are **two** pipelines, not one: transition detector to run worker (curate/index; harvest manual-only) and PR reconciler to close-out service (runs harvest). |

## Gap-fills

### (a) What triggers close-out

`task-end-transition-detector.ts:1-29,433-463,466-483` [V]:

| Fact | Consequence for an external source |
|---|---|
| Trigger input is `taskIndex.onDidChangeIndex` plus `taskIndex.list(root)` rows with `frontmatterValid`; it journals one observation per folder named in the event. It never reads the tracker. | A tracker status change that is **not written into `task.md`** never fires close-out. Writing `status: done` via the existing writer does, because the file watcher then raises an index event. |
| Terminal = `done` or `cancelled` (`sqlite-task-end.store.ts:78-84`). A non-terminal to terminal change in the journal is a `terminal-entry` and creates a run (`:679-750`); same status again is `duplicate`/`no-op`; terminal to non-terminal cancels runs ("status reverted"). | Issue closed on GitHub then synced as `done` creates a **run-worker** run (curate/index only; see pipeline table below), **not** a harvest. A bulk sync that flips many carriers fires one such run per task, bounded by `queueCap`. A reopened issue flips the carrier back and cancels runs. |
| New repository: first commit is a **baseline** with no runs (`sqlite-task-end.store.ts:382-420`, `recordBaseline` `noRunReason:'baseline'`). | Initial import of an existing tracker into a repo that is not yet baselined will not fire. Import into an already-baselined repo **will**. Guard imports: import as the tracker's current status with a "no close-out" marker, or accept runs. |
| Hook-disabled setting still journals, recording `noRunReason: hook-disabled` (header :24). | A setting exists that can suppress runs. Reuse it for bulk operations. [V header; wiring I] |
| `TaskEndRunWorker.promoteSettled` (`task-end-run-worker.ts:272-283`) re-reads the **raw** carrier through `CarrierReader` and reverts a run whose carrier is not terminal. | An overlay-only `done` (merged PR, carrier still `in_review`) that the detector sees can be reverted by the worker; the overlay never reaches the raw carrier. This is the D2 mismatch, but it affects curate/index runs, not harvest. |

**Two pipelines (corrects the single-pipeline model in the first draft) [V, orchestrator-verified against code]:**

| Pipeline | Trigger | What runs | Harvest? |
|---|---|---|---|
| 1. Transition detector to `TaskEndRunWorker` | Index event, carrier non-terminal to terminal (above) | Curate and index steps only; bounded by `queueCap` (`task-end-hook-config.ts`) | **No.** `task-end-run-worker.ts:334-342` skips harvest unconditionally (`manual-only`). |
| 2. PR reconciler to `TaskCloseOutService` | Reconciler finds a merged PR for a linked task (scan: `task-pr-reconcile-scan.ts:93-107`) and records it in the close-out store | Close-out service (`task-close-out.service.ts`) including the harvest/learning step through `SpecHarvesterService`, which resolves completion as merged record OR raw terminal (`resolve-completion.ts:17-38`) | **Yes.** Overlay-only `done` is enough here. |

Consequences for an external source: (1) A tracker-closed task that is synced as `done` reaches pipeline 1 only: it is curated and indexed but **never harvested** unless something calls pipeline 2. (2) Options to harvest it: (i) treat "tracker closed as completed" like a merge in the close-out service (record a close-out entry through a new entry point, e.g. `ptah_task_close_out`-style call from the sync engine); (ii) explicit harvest via `skillSynthesis:harvestSpecs`; (iii) accept no harvest for tracker-only tasks (they have no session link, so little to learn anyway). Recommended: (iii) now, (i) when a connector ships and a task carries a session link. (3) `cancelled` without a merged+succeeded record gets verdict `failed` in the harvester (`spec-harvester.service.ts:363`), which matters for retirement (Axis C).

### (b) Harvest and close-out file contract [V]

| Reader | Needs | Must not break |
|---|---|---|
| `spec-extractor.ts` (`extractSpec` :393-500) | Folder name `^TASK_[A-Za-z0-9_-]+$`; **valid `task.md` frontmatter**, otherwise the folder is skipped (`null`); completion for harvest = close-out-store merged record OR raw `done`/`cancelled` (`resolve-completion.ts:17-38`). | Do not add a source that creates folders without a valid carrier. Do not rename the folder. Do not rewrite `status` to a value outside the enum (e.g. `completed`, see AUD 1.3). |
| same | `batches.md` (fallback `tasks.md`) with per-batch `**Recommended Executor**` and COMPLETE/FAILED tokens | Tracker body import must not clobber `batches.md`. |
| same | `*-review.md`, `test-report*.md`, `judge-round-N.json` (regex at :84); verdict heading/field forms (:100-105,174) | Review artifacts stay Ptah-local. |
| same | `.harvested.json` marker (`HARVEST_MARKER_FILE` :75, gitignored `.gitignore:137`) | A re-synced task must not delete the marker, or it will be re-harvested. The marker is not in git, so it is per-clone. |
| `close-curate.step.ts` | Linked **sessions** via `SessionLinkPort` / `CurationPort` and memory settings; it does not read task files [V header :19-30] | Close-out learning depends on session links, not on the tracker. A tracker-only task with no session link yields no curation. |
| `CarrierReader` (INT §6 [R]) | bounded read of `task.md`, terminal = raw `done`/`cancelled` | Same raw-carrier contract. |

Minimum contract (V): folder `TASK_<year>_<seq>[_<suffix>]` name, `task.md` with valid `status` + `title` (`task-frontmatter.ts:150-240` [R]), closed `DOC_FILES` names, folder name wins over frontmatter `id`.

## Evidence

| Claim | Source | Date | Verified how |
|---|---|---|---|
| Carrier frontmatter fields are fixed; only `status`, `title` essential; no external-ref field exists | `libs/backend/task-specs/src/lib/task-frontmatter.ts:34-69,150-240` via INT §1 | 2026-12-06 | [R] |
| `.ptah/specs` is tracked in git | `.gitignore:112-116`, `git ls-files` = 4464, `task-sweep.service.ts:68` | 2026-12-06 | [V] ran `git ls-files` |
| Overlay maps only in_progress/in_review to done | `libs/backend/task-specs/src/lib/task-status-overlay.ts:8-12` | 2026-12-06 | [V] read |
| Merged set is per-machine SQLite keyed by repo id | `sqlite-task-end.store.ts:279`, `register.ts:54-87` via INT/AUD | 2026-12-06 | [R] |
| Reconciler only sees tasks with a session link holding worktree + branch, and status in_progress/in_review/done | `task-pr-reconcile-scan.ts:91-122` via AUD 4.2, INT D3 | 2026-12-06 | [R] two reports agree |
| Merged only counts when base is `main` | `task-end-hook-composition.ts:573-575` via INT D4 | 2026-12-06 | [R] |
| Reconcile is wired only in Electron | `apps/ptah-electron/src/activation/task-end-hook.activation.ts:100-192` | 2026-12-06 | [R] |
| Sweep candidates = done/cancelled + parseable `updated` + in HEAD | `task-sweep.service.ts:56-59,110-113` | 2026-12-06 | [V] |
| Doctor flags backlog+artifacts but never repairs, never runs by itself | `task-doctor.service.ts:31-39,279-301` via AUD 4.4 | 2026-12-06 | [R] |
| Of 211 in_review/in_progress, 90 cite an implementation commit on main, 25 status-only, 96 none | AUD 2.2 (git log --grep over 3,345 commits) | 2026-12-06 | [R] method read, not re-run |
| Backlog sample n=30: 13 superseded, 9 relevant, 8 unclear; extrapolated ~67 of 155 (CI roughly 40-95) | AUD 3.1 | 2026-12-06 | [R]; extrapolation is [I] |
| 16 of 155 backlog folders already hold completion artifacts | AUD 3.1 | 2026-12-06 | [R] |
| 139 of 450 carriers lack `created`; `updated` bulk-rewritten by November import | AUD 1.2, Unknowns 4 | 2026-12-06 | [R]; cause [I] |
| Detector triggers on index events + list rows; terminal = done/cancelled; creates a run on non-terminal to terminal; baselines a new repo with no runs | `task-end-transition-detector.ts:1-29,433-463`; `sqlite-task-end.store.ts:78-84,382-420,679-750` | 2026-12-06 | [V] read |
| `extractSpec` skips folders without valid carrier; harvester completion = merged record OR raw terminal | `spec-extractor.ts:2-8,393-435`; `resolve-completion.ts:17-38` | 2026-12-06 | [V] read |
| Writer re-reads and whole-file compares before write; an external edit can still land in the gap | `task-writer.service.ts:1341-1372` via INT D6 | 2026-12-06 | [R] |
| Index watcher debounce 300 ms/1000 ms max, per root, no polling; echo suppressed by fingerprint | `task-index.service.ts:121-122,615-629,726-746` via INT §2 | 2026-12-06 | [R] |
| Worktree specs are not merged into the board; sibling listing is names only, 60 s cache | `git-task-folder-visibility.service.ts:60,273-276,429-561` via INT §3 | 2026-12-06 | [R] |
| Two GitHub auth models already coexist: `gh` CLI for PR status, bot token in secret storage for review | INT §7 (`github-pr-status.reader.ts:636-642`, `review-github` adapter) | 2026-12-06 | [R] |
| GitHub: Projects v2 field edits do not bump issue `updated_at`; `ProjectV2.items` has no server-side updated filter; REST ETag 304s are free of primary rate limit; GraphQL has no ETag | EXT §1.2, §1.3 (GitHub docs, undated in EXT) | 2026-12-06 | [R], not re-verified |
| Projects v2 webhooks need an org webhook or GitHub App; personal accounts cannot receive them | EXT §1.3 | 2026-12-06 | [R] |
| Jira cannot set status directly (transitions only), uses ADF in v3, 3 status categories; ClickUp 4 status types, 100 req/min on common plans, raw token header | EXT §2.1, 2.2 | 2026-12-06 | [R] |
| Hidden issue-body marker as remote anchor; label-per-task avoided | EXT §1.5 | 2026-12-06 | [R]; recommendation is [I] |
| Typed GitHub issue dependencies: GA status not confirmed | EXT §1.1 | 2026-12-06 | [R] marked Unknown there |

## Options

### Axis A - Source-of-truth model

Evaluation columns: skills/harvest contract, worktree drift, offline, conflicts.

| Option | Harvest / skills contract | Worktree drift | Offline | Conflicts | Cost | Failure mode |
|---|---|---|---|---|---|---|
| A1 Files canonical, tracker is a mirror (push local to tracker, tracker never writes back) | Perfect; unchanged | Unchanged (still D1) | Full | None (one writer) | S-M | Tracker goes stale as soon as a teammate edits it; mirror used as a status board where humans move cards that Ptah ignores. Fails the "connect and customize" goal. |
| A2 Tracker canonical, files are a projection/cache | Only if every task materialises a full folder; skills write plan docs the tracker cannot hold | Worse: every worktree projects its own copy; the tracker becomes a hub though (can fix D1) | Read-only cache; edits queue | Remote wins; local agent edits lost or flagged | L-XL | Agent-authored docs (`implementation-plan.md`, reviews) have no tracker home [R EXT table: local-only]; breaks `batches.md`/review semantics; Jira ADF round trips lossy [R]. |
| **A3 Per-field ownership**: tracker owns `status`, `assignee`, `title`, `labels`, `description` summary; files own plan docs, batches, reviews, relations beyond the tracker's native model | Keeps the contract: the carrier keeps a valid `status`/`title`; tracker-owned fields are mirrored into the gitignored effective-field overlay (Axis E1), not into tracked carriers on main. Harvest still completes through the close-out store (`resolve-completion.ts:17-38`); raw readers (`CarrierReader`, sweep) see carrier status and are served by the overlay-aware `ptah_task_get` (E1 rule iii) | Tracker acts as the cross-worktree meeting point for the owned fields; docs remain per-branch and travel by git | Reads work offline from files; owned-field edits queue in an outbox | Field-level: disjoint ownership removes most conflicts; shared fields need 3-way merge with a base snapshot [R EXT 4.2] | M-L | A mis-mapped status collapses states (GitHub without Projects maps 5 open states to 1 [R]); mitigated by mapping config + label/Project field. |
| A4 SQLite index canonical, files exported | Breaks `task-index.store.ts:1-19` design (index stores no body, no claim) [R]; harvest reads files directly | Per-machine DB, so worse across clones | Full | Single writer, but git is bypassed | XL | Loses the git-tracked history and review (4464 tracked files [V]); agents editing files directly (INT D6) would diverge from the DB. |

### Axis B - Sync and UI freshness

| Option | Defects addressed (INT §9) | Cost | Failure mode |
|---|---|---|---|
| B1 Overlay-to-carrier write-back on merge (`status: done` into `task.md`, committed on main) | D2 (raw readers vs overlay), D12 (sweep trusts overlay), helps D3 follow-on, makes AUD options A/B effective | S-M, but **a deliberate reversal**: `TASK_2026_959_daca` replaced the `setCarrierStatus` write-back with the overlay precisely because writing tracked carriers dirtied main (`.ptah/specs/TASK_2026_959_daca/root-cause.md:7,25`) [V, orchestrator-verified]. Re-adding it needs a clean-main mechanism (see Axis E), not just code. | Conflicts with the CLAUDE.md "host shows `done` without rewriting the carrier" rule and `task-doctor.service.ts:31-39`; dirties tracked tree on main; concurrent human edit race (D6). |
| B2 Single per-repo index across worktrees, keyed by repo id (as the overlay already is, `register.ts:54-87` [R]) | D1, D7 (sequence collisions), D9 (cross-worktree instantness), D15 (wrong checkout) | L. Needs a merge rule for same-folder copies, and the board needs a worktree facet; `getDetail` assumes a folder path [R INT §6] | Two copies of one task with different content; "which copy wins" has no answer today [V INT]. Needs a per-row `worktree` field and read-only presentation for non-open worktrees. |
| B3 Main-checkout-anchored registry (names + status only, fed by watching `git worktree list` siblings; display-only rows) | D1, D7, D15 at low cost; does not merge content | M. Extends `ITaskFolderVisibility` (names, 60 s cache, concurrency 8 [R]) with a carrier summary read | Stale up to cache TTL; shows rows whose folder is not under the open root, so UI actions (open, edit) must route by `worktreePath`. |
| B4 Event journal / outbox (append-only per repo, with sequence numbers; both UI pushes and tracker sync consume it) | D8 (dropped pushes), D10 (full-board refetch ignoring `folderNames`), D9 for sync; required anyway for tracker writes (offline, rate limits) [R EXT 4.2] | M-L | A second durable store to keep consistent with files; must treat files as truth and rebuild on mismatch. |
| B5 UI-only: use `folderNames` in `tasks:changed` for delta refresh instead of full `tasks:board` (D10); fix `missedPush` for the board (D8) | D8, D10 | S | None significant; does not touch D1. |
| B6 Make `updateMetadata` cross-process safe (atomic rename or lockfile around re-read+write) | D6 | S-M | Atomicity of `IFileSystemProvider.writeFile` was never checked (INT Unknowns) [R]. |

### Axis C - Stale / retirement model

AUD options A-F, plus extensions. AUD populations: 90 merged-not-done, 25 indeterminate, 96 no evidence, ~67 backlog superseded (CI ~40-95) [R].

| Option | Retires | Cost | Failure mode |
|---|---|---|---|
| A ID-based merge reconciliation (git log grep w/ boundary match, or PR search by ID) | The 90 merged-but-not-done; later new ones automatically | M | False positives from cross-references; AUD's status-sync vs implementation split handles most [R]; needs a write policy for the result. `gh` auth failure (AUD) blocks the PR-search variant; git-only variant does not need gh. |
| B Carrier write-back on merge | Makes git truth match board truth; makes sweep work | S-M | Same as B1; reverses 959_daca. Only needed by sweep (`task-sweep.service.ts:110-113`) and `CarrierReader`; the harvester already accepts the overlay (gap-fill (a)). |
| C `superseded` status / `supersededBy` relation | Backlog majority; preserves history | M (enum is closed in shared types `task-spec.types.ts:15-22` [R], plus board UI, sweep, harvest terminal set, store `TERMINAL_TASK_STATUSES`, doctor) | `status: cancelled` + `superseded_by` is **not safe as is**: `spec-extractor.ts:309` and `spec-harvester.service.ts:363` give `cancelled` without a merged+succeeded record the verdict `failed`, and the verdict feeds `reconcileTaskEvents({succeeded})`, so retired tasks with prior skill events would record false failed grades [V]. Required: either a dedicated `superseded` terminal status, or a `spec-harvester` guard excluding `superseded_by`-tagged tasks from verdicts. Revised preference: **guard first** (small, reversible), `superseded` enum later. |
| D Age-based review queue | Prevents accumulation | S | Age fields unreliable (139 lack `created`; `updated` bulk-rewritten) [R]; age is not staleness (9 of 30 old ones still relevant). Use as a queue, never as an auto-retire rule. |
| E Extend sweep to artifact-complete backlog | The 16 done-in-fact backlog folders | S | Delete semantic and **no user decision covers it** (Axis C says "never delete in the first pass"). Reversible via git only for committed folders. **Removed from Phase 0; now user-reserved U9.** |
| F Normalize + adopt (doctor pass: 7 non-canonical carriers, 57 carrier-less folders) | Hygiene; makes the reconciler eligible | S-M | Adoption invents status (`status_inferred`) [R]. |
| G "Reconcile on main" from git evidence, run in CI or at startup, record result in a tracked file | Removes the "merged state is per-machine SQLite only" gap (AUD 4.1) | M | New tracked artifact on main, merge conflicts on it; must be derived deterministically so any clone computes the same result (so it can be generated, not stored). |
| H Archive instead of delete: move retired folders to `.ptah/specs/.archive/<ID>/` (dot-dir) or tag `archived: true` in the carrier | Removes noise from the board; keeps history in git | S-M | **`_archive` is wrong**: `TaskScannerService.scan()`/`scanFolders()` skip only dot-prefixed names (`task-scanner.service.ts:112-113,173-175`), so `_archive` would be reported as an excluded `no_carrier` folder (`:287-289`, `task-folder-residue.ts:15-18`) [V per reviewer]. Use a dot-dir (`.archive/`), which the scanner already ignores, or extend scanner and `knownFolders`. Harvest only reads `TASK_*` (`spec-harvester.service.ts:621`), so archive only after harvest. Moving folders breaks doc/PR links and `relates_to` references (`task-frontmatter.ts:203-209`); the in-carrier tag (`archived: true`) avoids that and is the lower-risk first form. |

### Axis D - Provider adapter layer

D1. Auth for GitHub (INT §7 + EXT §1.4 [R]):

| Option | Fit | Cost | Failure mode |
|---|---|---|---|
| `gh` CLI token reuse (`gh auth token` or spawning `gh api`) | Already used for PR status; no new secret store; scopes follow the user's login | XS-S | `gh` missing/unauthenticated is common: AUD found an invalid keyring token on the audit machine (also INT D14); `gh` may lack `project` scope for Projects v2 (needs `gh auth refresh -s project`) [I]. |
| Fine-grained / classic PAT in `ISecretStorage` | Works anywhere, same storage as the review bot token | S | User must create and rotate it; Projects v2 needs explicit permission. |
| GitHub App / OAuth device flow | Best scopes, enables org webhooks via a relay | L | Desktop has no public endpoint; requires app registration; webhooks need a relay [R EXT 1.3]. |

D2. Delivery: **poll** (REST `since` + `If-None-Match` for issues, authenticated 304s free of primary rate limit; GraphQL sweep for Projects v2 items every N minutes) [R]. Webhooks only as an optional dirty-signal later (relay).

D3. Other providers (EXT [R], none re-verified): ClickUp (`date_updated_gt`, 100 req/min Free/Business, no tombstones), Jira (transitions not status set, ADF, JQL `updated >=`, points-based limit), Plane (60 req/min per EXT 4.2 text), Linear (GraphQL, explicit `trashed`/`archivedAt` tombstones). Each needs: a status-mapping table (`remoteStatus <-> canonical`, semantic group fallback), a field-ID discovery step (Jira custom fields, GitHub Project node IDs), and typed "transition not allowed" errors.

D4. Where link data lives:

| Option | What | Fit |
|---|---|---|
| Frontmatter `external:` block | `provider`, `id`, `url`, optionally `projectItemId`. Identity only. | Survives clone/branch (tracked), visible to agents, readable offline. **Recommended** for identity. Requires adding a nullish field to `TaskFrontmatterSchema` (`task-frontmatter.ts:34-69`) and the writer allowlist; unknown keys currently degrade to warnings [R]. |
| Sidecar file in task folder (`.sync.json`: etag, `base` snapshot, `syncedAt`) | per-task sync state | Keeps `task.md` byte-stable, but is another file in a tracked folder: gitignore it (like `.harvested.json`) so it stays per-clone, which is correct for etags. |
| SQLite (repo-scoped sync store) | outbox, tombstones, ETags, sync cursors | Right for cursors/outbox; wrong for identity (per-machine, not in git; same weakness as merged-set per AUD 4.1). |
| Hidden issue-body marker `<!-- ptah:task-id=... -->` | remote anchor for idempotent create/recover | Use as secondary anchor only [R EXT 1.5]. |

D5. Port plug-in points (INT §8 [R]): a `TaskSource`/`TaskSourceAdapter` port beside `ITaskIndexNotifier` with a `NoOp` default, mirroring the token-beside-interface pattern; the sync engine writes tracker-owned fields to the effective-field overlay/outbox (Axis E1), and calls `TaskWriterService.create/adopt` only to materialize a folder on the task's own worktree/branch (see E1 rule ii) and to write the one-time `external:` identity block. Push-back is driven by overlay/outbox mutations (UI/MCP edits of tracker-owned fields), not by `TaskIndexService` file-watcher events. Do **not** merge external rows at index level (INT §8 option 2: breaks the "every row has a folder" contract). Host wiring follows the reconciler: Electron first (`task-end-hook.activation.ts`), CLI/VS Code unwired by default.

### Axis E - Git lifecycle of tracked, synced files

Problem: pull-sync (A3) writes `status`/`title`/`labels`/`assignee` into tracked `task.md` files. CLAUDE.md says the main checkout carries no task changes, and `TASK_2026_959_daca` removed carrier write-back for that reason (`root-cause.md:7,25`) [V]. Without a policy, sync dirties main, and two worktrees that both pull the same issue produce conflicting commits.

| Option | Which checkout writes | Who commits | Main stays clean? | Cross-worktree conflicts | Failure mode |
|---|---|---|---|---|---|
| E1 Gitignored effective-field overlay / sidecar for tracker-owned fields (carrier untouched; the `TaskStatusOverlay` pattern extended to `title`/`labels`/`assignee`; store per repo id in SQLite or a gitignored `.ptah/sync/` file) | Sync engine writes only the per-machine store; no tracked file changes | Nobody; only identity (`external:` block) is committed, once, at link time on the task's own branch | **Yes** | None for synced fields (per-machine, last-write from the tracker wins); `external:` block is added on one branch only | Raw readers (`CarrierReader`, sweep, harvest via `extractSpec`) see the stale carrier; only the overlay-aware index/board and the harvester's merged path see tracker state. Not portable across clones: each clone polls itself (acceptable, the tracker is the hub). Same weakness as AUD 4.1. |
| E2 Dedicated sync commits on a `ptah/sync` branch with its own PR | A dedicated sync worktree (never main, never a task worktree) | The sync engine (new capability; coordinator rule "only the coordinating agent commits" must be extended) | Yes, until the PR merges; then main carries tracker state in git | Conflicts with in-flight task branches editing the same frontmatter; PR churn per poll | Heavy: a bot PR stream; frontmatter conflicts on every long-lived branch; needs a batching interval and a merge owner. |
| E3 Worktree-only writes (sync writes the task folder in whichever worktree the user has open; commit with the task's own branch) | The active worktree only | The task's coordinator, with the task | Yes (main never written), but tasks not in any worktree never sync | High: N worktrees pull the same issue and diverge; sibling folders are not updated | Drift is back (INT D1); unstarted backlog rows exist only on main and are never refreshed. |

Recommendation (replaces the previous "pull-poll into tracked files" default): **E1 for volatile tracker-owned fields, plus a one-time committed `external:` identity block created on the task's own branch.** Status that must reach the raw carrier (task start/finish by an agent) keeps flowing through the normal task-branch commit, as today; tracker status that Ptah has not acted on stays in the overlay. This reconciles Phase 2 with U3(a): no write-back to main is needed, and the `done` the board shows comes from overlay plus close-out store. E2 stays the fallback if the user wants tracker state visible in git history. This does change A3's mechanism ("status is mirrored into the carrier through the writer") to "mirrored into the overlay; carrier updated by task-branch commits".

E1 operating rules (round 2):

- **(i) Push-back trigger.** Under E1 a UI or MCP (`ptah_task_update`) edit of a tracker-owned field (`status`, `title`, `labels`, `assignee`, description summary) on a linked task is written to the overlay and appends an outbox entry; the sync engine drains the outbox to the tracker. It does not rely on a carrier edit or `TaskIndexService` file-watcher events. Edits of carriers on a task branch (agent sets `in_review`) also enqueue an outbox entry when the file watcher sees an owned-field change on a linked task, so that path still works.
- **(ii) Lazy materialization.** A newly imported issue is an overlay-only row (import list) until work starts. The folder is created on demand by `TaskWriterService` inside the worktree created for that task (CLAUDE.md worktree flow), never in the main checkout; the deterministic ID and `external:` block are committed on that task branch. Tasks that never start never get a folder, which matches Axis F.
- **(iii) Direct readers.** Skills and agents that read `task.md` directly see the carrier status, not the overlay status. `ptah_task_get` / `ptah_task_list` return the effective (overlay-merged) fields; skills must use them for tracker-owned fields and treat the carrier only as the agent-owned status flow. Skill-doc change listed under Local consequences. CLI/VS Code hosts without the overlay see carrier values (stale until the task branch commits), which is accepted.

### Axis F - Customization, scoping and external-ID dedup (briefly)

- **Customization** (context.md asks to "connect and customize"): per-connection config for status mapping (already D3), field mapping (type, priority, estimate to labels or custom fields), sync direction per field (pull-only, push-only, both), and a generic adapter seam (the `TaskSource` port in D5) so a custom REST source can be added without core changes. Not evaluated beyond this: Jira custom-field discovery details are [R] from EXT.
- **Scoping / volume**: do **not** materialize a tracked folder for every remote issue. Pull filters (state, labels, assignee, milestone, project, max N) are part of connection config, and rows outside the filter stay remote-only. Materialize lazily on claim/import/first agent use. This reverses the first draft's "never let a tracker row exist without a folder": the revised rule is "every row on the **board** has a folder"; remote-only candidates are shown in a separate import list (not in the index), which keeps the every-row-has-a-folder contract (INT §8) intact.
- **ID dedup across clones**: `id-allocator.ts:18-44` mints random 4-hex suffixes, so two clones importing issue 123 create two folders. Options: deterministic folder ID from the external ID (e.g. `TASK_GH_<repoSlug>_123`, valid under `^TASK_[A-Za-z0-9_-]+$` at `spec-extractor.ts:400`) or a dedup rule keyed on `external.id` at merge/doctor time. Recommended: deterministic ID for imported tasks (same ID on every clone, so git merges are conflict-free adds) with the generated ID kept for local-origin tasks that are later published. Unverified: whether anything parses the `TASK_<year>_<seq>` shape (registry generator, sequence allocator, sort order) [I]; smallest check: grep consumers of `parseTaskId`-style helpers before adopting.

## Recommendation

| Axis | Recommend | Reason |
|---|---|---|
| A | **A3 per-field ownership**, with files the home of anything an agent or skill reads; tracker owns status/assignee/title/labels plus a description summary | Only model that keeps plan docs, batches and reviews in files (the contract harvest and skills read) while letting the tracker be the human board; tracker-owned fields live in the overlay (E1), and harvest completion comes from the close-out store. A1 fails the goal, A2/A4 break the contract. |
| B | **B5 + B3 now; keep the overlay (no B1 write-back) unless U3 says otherwise; B4 when the first connector ships; B2 deferred** | B5, B3 are small and attack D8/D10/D1/D7/D15. The harvester already accepts overlay-only completion via the close-out service (gap-fill (a)), so B1's main benefit is limited to sweep/`CarrierReader`, and it reverses 959_daca. B3 gives bounded-staleness (60 s TTL), **not** instant cross-worktree sync; instant needs B2 or a watcher on sibling paths (Phase 5). |
| C | **A (git-ID reconcile, git-only variant first) + F + D + C-light (`superseded_by` relation + spec-harvester guard that excludes such tasks from verdicts; status stays `cancelled`) + H (in-carrier archive tag first; `.archive/` dot-dir later)** | Covers each population over 40 tasks with a different rule, as AUD concludes; avoids a new enum value in the first pass. Deletion (Option E) is out of scope pending U9. |
| D | **GitHub via `gh` token reuse with PAT fallback in `ISecretStorage`; poll with ETag; `external:` frontmatter for identity; sidecar `.sync.json` (gitignored) + repo-scoped SQLite for outbox, cursors and the overlay (Axis E1); status-mapping config with semantic-group fallback; filtered lazy import and deterministic imported-task IDs (Axis F)** | Re-uses an auth path that already exists, needs no public endpoint, and keeps main clean. |

## Phased roadmap

| Phase | Scope | Size | Depends on | Drift/stale items |
|---|---|---|---|---|
| 0a | UI/index hygiene: use `folderNames` for delta refresh (B5); board `missedPush`; `claim` index gap and excluded-count persistence (D11); fix reconciler eligibility messaging (D3 counters surfaced on board) | S | none | D8, D10, D11 |
| 0b | **ID-based git reconcile** (read-only report first): list the 90 + 25 + 96 candidates with evidence, no writes | S | none | D3, AUD 4.2 |
| 0c | Doctor pass F (7 non-canonical carriers, 57 adoptions) as a previewed batch | S | 0b optional | AUD 1.3 |
| 0d | `merged-set` portability: derive from git (G) or keep overlay and accept per-machine merged state; write-back (B1) only if U3(b) | M | user decision U3 | D2, D12, AUD 4.1 |
| 0e | Retirement queue (D) + `superseded_by` relation + spec-harvester exclusion guard + archive action (H, tag/dot-dir) with preview; **no deletion** (Option E needs U9). Executes U1/U2 batches only after user confirmation, with the hook disabled or `queueCap` checked (R1) | M | 0b, 0c, U1/U2 | AUD 3, 5 |
| 0f | Worktree visibility B3: carrier-summary rows for sibling worktrees, `worktreePath` routing; D15 default root guard | M | none | D1, D7, D15 |
| 1 | `TaskSource` port + token + NoOp, frontmatter `external:` field, sync store (sidecar + SQLite outbox + effective-field overlay), overlay-aware `ptah_task_get` / board read path (effective status), status-mapping, field-mapping and import-filter config schema (Axis F); no network | M | 0 | foundation |
| 2 | GitHub Issues connector: `gh` auth, pull with `since`+ETag into the E1 overlay (no tracked-file writes on main), filtered import list with lazy materialization on claim in a task worktree and deterministic IDs (Axis F, E1 rule ii), create/close/label push driven by overlay/outbox mutations (E1 rule i), hidden marker, 3-way merge for labels/status, echo suppression; tracker-closed tasks harvested only via an explicit close-out entry for `task-close-out.service.ts` (gap-fill (a)), since the run worker never harvests | L | 1 | - |
| 3 | GitHub Projects v2: field schema cache, Status single-select mapping, GraphQL sweep, draft items | M-L | 2 | - |
| 4 | Provider 2 (Linear or ClickUp: simplest status model; EXT's order is unconfirmed) then Jira (transitions, ADF) and Plane | L each | 2 | - |
| 5 | Optional: per-repo cross-worktree index B2; webhook relay for org users | XL | 0f, 4 | D1, D9 |

## Disagreements

| Topic | INT says | AUD / EXT says | Resolution |
|---|---|---|---|
| Is `.ptah/**` ignored? | Yes, so no git undo, worktree folders only on disk | AUD 5 and sweep code treat `.ptah/specs` as tracked | **Tracked [V]**; INT wrong (Correction 1). |
| Primary problem | INT Decision 3: mostly reconciler coverage gap, not a UI problem | AUD: confirms (90 merged-not-done) but adds 43% backlog superseded, which the reconciler cannot fix (it only looks at in_progress/in_review/done) | Both partly right. Two separate fixes: merge reconcile (A) and backlog retirement (C/D). |
| Canonical store | INT recommends mirror-to-files (files canonical) | EXT header says local files remain the "agent-readable source of truth" but its sync design gives the tracker authority for status, with 3-way merge | Compatible under A3 (per-field). EXT's `baseSnapshot` location (`.ptah/sync-state.sqlite` or JSONL) conflicts with "tracked folder": keep it in a gitignored sidecar or app SQLite. |
| Where `external` goes | INT: frontmatter or the unused `claim` field | EXT: local SQLite/JSON mapping table, marker in the remote | Use frontmatter `external:` for identity (tracked, visible to agents), sidecar for volatile state. `claim` has different semantics ("reserved, phase 2") and should not be reused. |
| Can `done` be written to the carrier? | CLAUDE.md: carriers are not rewritten on merge; overlay shows `done` | AUD 5B said 959_daca "scopes" write-back; code and `root-cause.md:7,25` show 959_daca **removed** it | **AUD wrong [V]**. Overlay stays; harvester accepts it (`resolve-completion.ts:17-38`). Write-back is user-reserved U3. |
| ID gap | INT D4 and AUD both name branch/base `main` constraints | AUD: branch names carry no signal (none of 43 branches has a task ID) | Reconcile by task ID in commit/PR text; the session-link lookup is a minority path. |

## Local consequences

| File / area | Change |
|---|---|
| `libs/shared/src/lib/types/task-spec.types.ts` (enum :15-22), `task-spec.contract.ts` (`DOC_FILES`, `CARRIER_FILE`) | Add `external` and `superseded_by` handling; if a `superseded` status is chosen, update every terminal set (`sqlite-task-end.store.ts:78-81`, `spec-extractor.ts:309,435`, `task-sweep.service.ts:111`, `carrier-reader.ts`, doctor). |
| `libs/backend/task-specs/src/lib/task-frontmatter.ts:34-69` | New nullish `external` object; writer `applyFrontmatterPatch` allowlist; splice must stay byte-preserving. |
| `libs/backend/task-specs/src/lib/task-writer.service.ts` | Not used for polled tracker-owned fields (those go to the overlay, E1). Used only for materialization on claim in a task worktree, the one-time `external:` identity block, and local doc edits; add a cross-process guard (D6); idempotent create by `external.id`. |
| `libs/backend/task-specs/src/lib/task-scanner.service.ts` (`:112-113,173-175,287-290`), `task-folder-residue.ts:15-18` | Archive must be a dot-dir (`.archive/`) or the scanner and `knownFolders` change; otherwise archived folders show as excluded `no_carrier`. Also id-allocator (`id-allocator.ts:18-44`) for deterministic imported IDs. |
| `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts` (`:363`), `spec-extractor.ts:309` | Exclude `superseded_by`-tagged (or `superseded`) tasks from `failed` verdicts so retirement does not call `reconcileTaskEvents({succeeded:false})`. |
| `libs/backend/task-specs/src/lib/task-status-overlay.ts`, `task-end-hook/.../di/register.ts` | Overlay stays (no B1). It is **extended** with tracker-owned effective fields (Axis E1); `register.ts:54-87` merged-set wiring unchanged. If U3(b) is chosen instead, the overlay's fallback for unpushed/non-main merges must be specified first. |
| `libs/backend/task-end-hook` (detector, run worker, close-out service, reconcile scan) | Eligibility widened to unlinked/backlog (D3); `queueCap` and hook-disabled setting respected for bulk edits (R1); base branch not hard-coded to `main` (D4); optional close-out entry for tracker-closed tasks (`task-close-out.service.ts`), since `task-end-run-worker.ts:334-342` never harvests. |
| `libs/backend/task-specs/.../git-task-folder-visibility.service.ts` | Carrier summary of sibling worktrees (B3). |
| `libs/backend/review-github` or a new `task-source-github` lib | New adapter; reuse its HTTP/rate-limit parsing (timeout 15 s, 1 MiB cap, rate-limit classes [R]). Keep out of `review-github` scope (PR review). |
| `apps/ptah-electron/src/activation/task-end-hook.activation.ts` | Activation for sync engine; Electron-first per CLAUDE.md. |
| `apps/ptah-extension-webview` tasks store/UI | Source/connection settings, status-mapping editor, per-task "linked to #123" badge, retirement queue, delta refresh. Template change requires `typecheck-templates`. |
| `.claude/skills/orchestration/references/{task-tracking,checkpoints,fleet,strategies}.md` and skills citing `.ptah/specs` | Add: `external:` is tracker-owned; agents must not edit tracker-owned fields while linked (or must use `ptah_task_update`); the status flow for external completion; read tracker-owned fields (`status`, `title`, `labels`, `assignee`) through `ptah_task_get`/`ptah_task_list` (effective overlay values), not by parsing `task.md`. |
| `CLAUDE.md` | Keep "host shows `done` without rewriting the carrier" (no B1). Add the sync rule (tracker state lives in the overlay, not on main), `superseded_by` and archive. |
| `.gitignore` | Add the sidecar sync file pattern next to `.ptah/specs/**/.harvested.json`. |

## User-reserved decisions

| # | Decision | Options | Recommendation |
|---|---|---|---|
| U1 | Bulk-retire merged-but-not-done carriers (about 90 in AUD) | (a) leave, rely on overlay (harvest already works through the close-out store); (b) preview + write `status: done` in one reviewed PR (tracked-tree edit; touches U3); (c) hide only | (a) or (c) by default; (b) only with U3(b). Check R1 first. |
| U2 | Bulk-retire superseded backlog (about 67, CI ~40-95; 16 artifact-complete are the certain floor) | (a) none; (b) doctor-proposed, human confirms in batches, tag `superseded_by` (+ harvester guard), archive by tag; (c) delete (see U9) | (b); never delete in the first pass. |
| U3 | Change "never rewrite the carrier" (B1), which reverses `TASK_2026_959_daca` | (a) keep rule and the overlay (optionally G, git-derived merged evidence); (b) allow carrier write-back to `done` via a clean-main mechanism; (c) status quo | (a). The harvester already accepts overlay completion; (b) costs a dirty-main mechanism that 959_daca removed on purpose, and Phase 2 sync no longer needs it (Axis E1). |
| U4 | Which tracker is canonical for owned fields | GitHub Issues/Projects only; per-repo choice; none (files only) | Per-connection setting, default none. |
| U5 | Auth and token storage | `gh` reuse; PAT in `ISecretStorage`; GitHub App | `gh` first, PAT fallback; no App until webhooks are wanted. |
| U6 | Publish local tasks to a (possibly public) GitHub repo | never by default; opt-in per task/label; opt-in per repo | Opt-in, default off, with a preview that shows the exact body (bodies may contain internal paths, prompts and secrets in task docs). Import-only mode should work without publishing. |
| U7 | Retirement representation | (a) `superseded_by` relation + `cancelled` + harvester exclusion guard; (b) new `superseded` terminal status | (a) first; `cancelled` alone is rejected because it yields `failed` harvest verdicts (`spec-harvester.service.ts:363`). Revisit (b) after 0e usage. |
| U8 | Remote deletion behavior | cancel local; mark `remote_deleted`; ask | Mark `remote_deleted`, never remove the folder [R EXT safety invariant]. |
| U9 | Delete artifact-complete or superseded backlog folders (former Option E) | never; delete only committed folders after archive; extend sweep | Never in Phase 0; ask separately, with the folder list, after archive has been used. |
| U10 | Tracker-state git lifecycle (Axis E) | E1 overlay (main clean); E2 sync-branch PRs; E3 worktree-only | E1; E2 only if tracker state must live in git history. |

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | A bulk carrier write (retirement, import) flips many tasks non-terminal to terminal. Detector to run worker starts one **curate/index** run per task (no harvest, `task-end-run-worker.ts:334-342`), bounded by `queueCap`; runs beyond the cap are dropped or queued per `task-end-hook-config.ts`. Harvest is not triggered, but memory curation of linked sessions is [V orchestrator]. | Disable `ptah.taskEndHook.enabled` (or the hook) during bulk edits, and check `queueCap`; confirm `autoRemoveMergedWorktreeAndBranch` is false. Test with 3 tasks first. |
| R2 | Sync and agent edits race (D6, no CAS) | B6; sync engine writes only owned fields, into the overlay/outbox (E1), never into tracked carriers on main; `TaskWriterService` is used only on the task branch; 3-way merge. |
| R3 | Tracker status collapse (GitHub open maps five states into one) | Projects v2 Status field or `status:*` labels; otherwise map `open` to backlog and keep Ptah state local. |
| R4 | Rate limits (ClickUp 100/min, Plane 60/min per EXT) | Per-provider budget, ETag, backoff, outbox. |
| R5 | Content leaks to external trackers (U6) | opt-in, preview, redaction of local paths. |
| R6 | Two clones import the same issue under different random IDs (duplicate folders on merge) | Deterministic imported-task IDs or `external.id` dedup in doctor (Axis F). |
| R7 | Tracked-file sync dirties main or conflicts across worktrees | Axis E1 overlay; U10. |

## Unknowns

| Unknown | Why open | Smallest experiment |
|---|---|---|
| Does `TaskIndexService.list` apply the overlay for the detector's input? | Reviewer cites `task-index.service.ts:411-415`; the worker's `promoteSettled` re-reads the raw carrier regardless (gap-fill (a)), so the answer no longer changes the recommendation | Read `task-index.service.ts:411-415` once. |
| How many of the 90 are already `done` in the user's close-out store? | Merged set is per-machine SQLite outside the repo (AUD Unknown 2/5) | Query `task_close_out_runs` on the user's machine with `mergedTaskIds`. |
| Closed-unmerged PRs among the 96 no-evidence | `gh` token invalid on the audit machine | `gh auth login` and rerun `gh pr list --state all --search <ID>` for the 96. |
| Does `gh` token have `project` scope on typical installs? | Not checked | `gh auth status` on a dev machine; try a Projects v2 query. |
| Atomicity of `IFileSystemProvider.writeFile` | INT unread | Read the Electron implementation (temp file + rename?). |
| Typed GitHub issue dependencies GA status | EXT could not confirm | Check the REST docs page and `gh api` on a test repo. |
| Webhook relay need | Only org users get `projects_v2_item` events [R] | Defer until polling latency is measured on a real board. |
| Would harvest or curation treat externally-created tasks (no session link, no `batches.md`) usefully? | `close-curate` depends on session links [V]; harvest of such tasks needs a close-out entry (gap-fill (a)) | Run harvest on a folder with only `task.md` + `context.md`; expect `harvested` with no batch data. |
| Whether anything reads `task.md` unknown keys strictly | Reviewer cites `task-frontmatter.ts:241-532,584` (unknown keys); not re-read here | Add `external:` to a throwaway carrier and run the doctor `plan`. |
| Sweep/stale cross-check: is `status_inferred` honored by the board? | Not read | Read the board status resolution. |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Treat `.ptah/specs` as tracked and correct INT | trust INT / trust code | `.gitignore:112-116`, `git ls-files` 4464, `task-sweep.service.ts:68` | yes |
| Use per-field ownership as the recommended model; tracker fields live in an overlay (E1) | A1-A4; E1-E3 | index has no body; 959_daca removed carrier write-back for dirtying main (`root-cause.md:7,25`) | yes |
| Retire via `superseded_by` relation + harvester exclusion guard before a new status enum | enum; relation + guard; relation + bare `cancelled` | bare `cancelled` yields `failed` verdict (`spec-harvester.service.ts:363`); new status touches 5+ terminal sets | yes |
| Do not investigate provider APIs again; rely on EXT | re-verify; rely | Brief says do not redo work; flagged as [R] | yes |
| Remove deletion (Option E) from Phase 0 | keep; remove; user-reserved | Not covered by U1-U8; sweep deletes recursively (`task-sweep.service.ts:149`) | yes |

## Revision log

Round 1 (reviewer: `research-report-review.md`):

| Finding | Change |
|---|---|
| 1 Blocking | Corrections #4/#5, gap-fill (a) (two-pipeline table, harvest manual-only in run worker `task-end-run-worker.ts:334-342`, reconciler to close-out service runs harvest `resolve-completion.ts:17-38`), A3/B1 rationale, D2 claim, R1 (mitigation: disable hook, `queueCap`) rewritten; externally-closed tasks harvest option listed. Wrong citation `sqlite-task-end.store.ts:436-450` fixed to `:382-420`. |
| 2 Blocking | New Axis E (E1 overlay, E2 sync-branch PRs, E3 worktree-only), recommendation E1, Phase 2 reconciled with U3(a); new U10, R7. Recommendation still holds (A3) but its mechanism changed from "write tracked files" to "overlay". |
| 3 Serious | Option C, Recommendation C, U7, Local consequences: harvester exclusion guard (`spec-harvester.service.ts:363`, `spec-extractor.ts:309`). |
| 4 Serious | Option H now `.archive/` dot-dir or in-carrier tag; `task-scanner.service.ts` and `task-folder-residue.ts` added to Local consequences. |
| 5 Serious | Deletion removed from Phase 0e; Option E marked user-reserved as new U9. |
| 6 Serious | 959_daca framing fixed in B1, Option B, Disagreements, U3, Answer #6, CLAUDE.md consequence. |
| 7 Serious | New Axis F: customization, filtered lazy materialization (revises "never a row without a folder"), deterministic imported IDs; R6. |
| 8 Moderate | Recommendation B aligned with U3; U1/U2 execution placed in Phase 0e. |
| 9 Moderate | B3 stated as bounded staleness (60 s), not instant. |
| 10 Minor | Citation fixed; Unknowns 1, 9 reworded. Not re-verified by me: the reviewer's `task-frontmatter.ts` unknown-key claim. |

Round 2 (reviewer: `research-report-review-r1.md`):

| Finding | Change |
|---|---|
| New 1 Blocking | Corrections rows 1-2 restored (tracked specs; overlay scope). Roadmap Phase 1-2 rows now hold the E1 overlay, Axis F (filter config, lazy materialization, deterministic IDs) and gap-fill (a) close-out-entry text. |
| New 2 Serious | E1 made consistent: Axis A2/A3, D5, Recommendation A, Local consequences `task-writer.service.ts`, R2 rewritten to overlay writes; E1 rules (i) push-back via overlay/outbox, (ii) materialize in the task worktree on start, (iii) `ptah_task_get` for effective fields; skill-doc consequence extended. |
