# Implementation plan v2 — PR A: record real lane-run results (R1-d + F3)

v1 was reviewed by an independent codex lane (`plan-review.md`, verdict REVISE, 3 Blocking,
3 Serious, 3 Moderate findings — kept in full, do not delete). This version replaces v1: it
adopts the contract the parent session settled between three peer sessions and this one
(2026-12-19), and fixes every Blocking/Serious/Moderate finding. Ownership conflict is
resolved: this session owns R1-d, F3, then R1-c (user-confirmed, matches the parent's message).

## Final contract (authoritative; supersedes every earlier column list in this file's history)

Source: commit `b988911e0e` on `feat/training-data-pipeline`
(`git show b988911e0e:.ptah/specs/TASK_2026_2544_9f40/learning-set-contract.md` and
`:scripts/learning-set/source-schema.ts`), plus the parent's decision on file paths.

**Parent's decision on the one open conflict:** no JSON path lists in `lane_outcome_records`.
Keep the table's "ids, enums and numbers only" rule. Store `base_commit`, `head_sha`, the
counts (`files_changed`, `lines_changed`), and `unclaimed_share` computed at close-out. Paths
stay derivable from Git via the stored commits while they still exist. The PR description must
say what is lost if the branch is deleted before close-out runs (the per-run file list, kept
only in a transient store, becomes unrecoverable — `unclaimed_share` for that PR then stays
null forever instead of being computed late).

### Migration 0103 columns (all `ALTER TABLE lane_outcome_records ADD COLUMN`, all nullable,
missing-to-null at the write boundary, never a required key — see Blocking #3 fix below)

Per run:
| Column | Type | [drops row if null] |
|---|---|---|
| `host_version` | TEXT `x.y.z` | yes |
| `decision_snapshot_json` | TEXT: `{decided_at, chosen_index, candidates:[{lane, model, effort, context_tokens, machine_capabilities, limit_state, used_pct, hours_to_reset, billing}]}`, extra `score` allowed/ignored | yes |
| `phase_kind_origin` | TEXT `host\|agent` | — |
| `machine_capabilities_json` | TEXT (sorted `MACHINE_CAPABILITIES` enum array) | — |
| `machine_capabilities_origin` | TEXT `host\|agent` | — |
| `planned_tokens` | INTEGER | — |
| `planned_tokens_origin` | TEXT `host\|agent` | drops if neither capabilities nor planned_tokens origin is `host` |
| `user_verified_pin` | INTEGER 0/1 | — |
| `overlapped` | INTEGER 0/1 | — |
| `base_commit` | TEXT | stored, nullable, not required (correction received) |
| `head_sha` | TEXT, 40 hex, worktree HEAD at run start, for replays only | stored, nullable, not required |
| `skills_delivered_json` | TEXT array or null (null=unknown, `[]`=host-confirmed none) | not required |
| `skill_delivery` | TEXT (only `'inline'` exists today) | — |

Per pull request, written identically on every run row of that PR, in one transaction
(decision #4 — if two rows of the same PR ever disagree, the whole PR is dropped by the
exporter, so a half-written transaction must never be observable):
| Column | Type | [drops] |
|---|---|---|
| `pr_key` | TEXT `<owner>/<repo>#<n>` | yes |
| `first_ci_commit` | TEXT | — |
| `first_ci_result` | TEXT `pass\|fail\|cancelled\|unknown` | drops unless `pass` or `fail` |
| `first_ci_started_at` | INTEGER epoch ms | — |
| `first_ci_completed_at` | INTEGER epoch ms | — |
| `first_ci_contradicted_at` | INTEGER epoch ms, null = no contradiction seen | — |
| `unclaimed_share` | REAL 0..1 | yes |
| `files_changed` | INTEGER (PR total) | — |
| `lines_changed` | INTEGER (PR total) | — |
| `rework` | INTEGER 0/1 (true if any implementing run in the PR touched files another run of the same PR already touched) | — |

Existing columns reused as-is: `run_id`, `task_id`, `lane_id`, `phase_kind`, `model`,
`resolved_model`, `decision_model`, `routing_source`, `started_at`, `ended_at`,
`failure_class`, `verdict`, `input_tokens`, `output_tokens`. `route_id`/`phase_id` must be
filled on every routed run (existing columns, a wiring gap, not a new column).

23 new nullable columns total (13 per-run + 10 per-PR; an earlier count in this file said 26
in error — 23 is authoritative), one migration file `0103_lane_outcome_run_facts.ts` + spec,
confirmed free on `origin/main` (last migration there is `0102`; the one open PR touching
backend, #1942, does not touch migrations).

### Open item still owed to the contract owner (send before coding; do not block on the reply)

`ptah-feat-training-data-pipeline-...` asked explicitly for: the definition of "code file"
used in `unclaimed_share`, where the per-run file list lives until close-out, and any field
this plan cannot store. Proposed answers (send these, do not wait idle for a reply):
- **Code file** = a path in the PR's own file list (GitHub's **files API with paging**, not
  `gh pr diff --name-only`, which truncates on a large PR; diff against the PR's base, never a
  merge-base against `main` — a merge commit's merge-base diff is empty) whose extension is in
  this repo's known source-extension set (ts, tsx, js, jsx, mjs, cjs, py, go, cs, java, kt, rs,
  php, rb, cpp, c, h, hpp, scss, css, html, **sh, sql, json, yml, yaml**) and that is not a
  lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) and not under `node_modules/`,
  `dist/`, `build/`, `.nx/`, `coverage/`, or `.ptah/**`. (`sh`/`sql`/`json`/`yml`/`yaml` added
  per the contract owner's point: a parent edit to `package.json`, `project.json`, or a
  workflow file can decide the CI result, so it must count as a code file.) If GitHub's file
  list is cut off or the fetch fails, store `null` for `unclaimed_share` on that PR — never a
  partial share computed from a truncated list.
- **Per-run file list location until close-out:** a **durable** store keyed by `run_id` —
  durable means it survives an app restart, since close-out can run days after the run ends
  (an in-memory-only store was rejected by the contract owner for exactly this reason). Not a
  child table of `lane_outcome_records`, and not JSON on that table's row — see Batch C for the
  concrete mechanism (a small internal, non-exported store or table). It is read once at
  close-out to produce `files_changed`/`lines_changed`/`unclaimed_share`/`rework` on the PR's
  run rows, then may be discarded; it is never part of the recorded contract and never exported.
- Everything in the contract can be stored except the full path lists themselves (by the
  parent's own decision, not a capability gap).

### Contract check received (2026-12-19, commit `f86ee00406`) — further corrections applied

- `pr_key` is written on **every** run row of the pull request, including `review`/`tests`
  phases and subagent runs, not only `implement` runs — the contract owner drops a whole PR if
  a student model took part in *any* phase, so every phase's row must carry the PR identity.
- If a run worked in the PR's worktree but cannot be confidently linked to it, the run set for
  that PR is incomplete: `unclaimed_share` stays `null` for that PR (already Serious #6's rule;
  confirmed correct by the contract owner — a second, unlinked model must not be hidden by a
  share computed from a partial set).
- On an override (a different lane actually executes than the one the decision chose), the
  decision snapshot's `chosen_index` stays the **original** decision's index — never rewritten
  to match the lane that actually ran. The contract owner drops such a row on purpose, so
  silently "fixing" the index would hide exactly the case it wants to catch.
- `rework` (0/1) is accepted as planned, for analysis only — but its column comment must say
  plainly that the definition also fires for an entirely normal sequential batch (a later run
  touching files an earlier run in the same PR already touched is not, by itself, a sign of a
  mistake).
- Known, accepted limit: close-out only ever sees merged pull requests, so abandoned work is
  absent from this data. No design change; the contract owner documents this limit on its side.
- Send the contract owner the commit once Batch D is written, for a check against the real
  rerun case (`ab7061f4a1`) among others.

## Fixes to every review finding (plan-review.md)

**Blocking #1 — first CI result needs real chronology, not the live rollup reader. Revised
again after the contract owner's measured counter-example (2026-12-19, contract now at commit
`f86ee00406`, superseding `b988911e0e` for this point only).** The check-runs endpoint hides
reruns by default: on commit `ab7061f4a1` in this repository, the default listing shows 23
checks/0 failures while `filter=all` shows 34 checks/2 failures — attempt 1 failed at
22:59:00Z, attempt 2 passed at 23:01:37Z. A "walk to the first commit whose checks fully
completed" design would have stored `pass` and silently promoted the wrong attempt. Do not
build it that way. Instead:
- Use the GitHub Actions **workflow runs** API, not check-runs: `actions/runs` filtered to the
  PR's head commit(s), workflow `CI` only, event `pull_request`, take the run with the
  earliest `run_started_at`. A cancelled or never-finished first attempt is stored as
  `cancelled`/`unknown` and nothing ever replaces it — do not fall through to a later commit.
- Fetch `actions/runs/{id}/attempts/1` for that run's result/start/completion time →
  `first_ci_result`/`first_ci_started_at`/`first_ci_completed_at`.
- A **later attempt of that same run** (attempt 2, 3, ...) with a different conclusion sets
  `first_ci_contradicted_at`. A later commit with a different result is never a contradiction —
  only a rerun of the identical commit counts.
- Any other workflow, or a non-`pull_request` event (review bots, scheduled runs), is ignored.
- The write-once SQL guard (`... WHERE first_ci_result IS NULL`) stays, applied only after this
  chronology is resolved, never as a substitute for it.

**Blocking #2 — retain the chosen phase's own nested trace, not the outer roster.**
`RecordedPhase.facts` must keep a sanitized copy of the *nested* `candidates` trace that
`assemble-gate.ts` already attaches to the chosen roster row (dispositions chosen/ranked/
excluded, built from the inventory and scores) — not try to reconstruct candidates from the
outer `roster`, which is phase-level (chosen/unavailable only) and would mix phases or drop
alternatives. Concretely: in `RouteRecordRegistry.store()`, when building `facts` for a
`chosen` entry, also copy `entry.candidates` (sanitized: lane/model/effort/context_tokens/
machine_capabilities/limit_state/used_pct/hours_to_reset/billing/score only, no labels or
reason text) into a new `RouteSpawnFacts.decisionSnapshot` field. Unavailable phases stay
unspawnable, so they never need a trace. `rankForSpawn`'s synthetic pin record and
`spawn-route-resolver.ts`'s reranked/override path must each either carry the original
decision trace forward (preserving the original decision's identity even when a different lane
actually executes) or explicitly mark `decisionSnapshot: null` for a genuinely synthetic pin —
never synthesize a fake one-candidate list from the winner alone. New tests: multi-phase gate,
one unavailable phase, a rerank, a synthetic pin, and an override, each asserting which rows
get a real trace and which correctly get `null`.

**Blocking #3 — the new columns must not become required keys anywhere downstream.**
`LaneCompletionOutcomeInput` (derived from `LaneOutcomeRecord` by omission) would otherwise
force every producer (CLI object builder, subagent builder, fixtures, `store/
store.test-support.ts`, `agent-signals.spec.ts`) to add all 13 new keys at once, and the
key-value store's validators would reject old snapshots/replayed journal rows missing them.
Batch A's Zod schema applies missing-to-null defaults for every new field (same pattern as
`lane-outcome.schema.ts:112-118,129-138` already uses for existing optional fields), and every
producer is updated to omit the new fields rather than being forced to supply them. The
write-edge normalizes absent keys to `null`, so an old caller that knows nothing about the new
columns keeps working unchanged.

**Blocking/Serious — B and C both touch `lane-completion-outcome.ts` (+ its spec).**
These are not run as independent parallel lanes. Batch B (decision snapshot) and Batch C (run
facts: app/host version, base_commit, head_sha, git-diff capture, overlap) are sequenced as one
combined batch against `lane-completion-outcome.ts`, `lane-outcome-recorder.service.ts`, and
`cli-engine/src/lib/lane-outcomes-wiring.ts`, done by one lane, to avoid two lanes editing the
same file. `lane-outcomes-wiring.ts` also needs a genuine per-run-start callback added (it
registers services and starts the pipeline today, but has none), which this combined batch adds.

**Serious #4 — narrow the persisted snapshot shape; do not reuse the routing Zod schema as-is.**
The routing library's existing trace validator requires `displayName`, allows
`parts.overrideLabel`, and the phase itself carries reason/explanation text — reusing it
verbatim would either leak labels or reject a redacted trace. `lane-outcomes` defines its own,
narrower Zod schema (ids/enums/numbers only, matching the `decision_snapshot_json` shape in the
contract table above) and the producer in Batch B is responsible for projecting the richer
routing trace down into that narrow shape before it ever reaches `lane-outcomes`.

**Serious #5 — key the overlap registry by something that exists at run start, not `run_id`.**
`run_id` is only assigned at completion. Batch C's active-worktree registry is keyed by
`worktreePath` and the run's `sessionId`/`agentId` (already available at dispatch start), not
by `runId`. Register before any async Git snapshot work begins, and unregister only after the
final Git snapshot for that run completes — so a run that starts while another is still
registered (and vice versa) is correctly marked `overlapped = true` on both sides, even if one
finishes before the other's own registration call runs.

**Serious #6 — close-out must not guess an incomplete run set.**
Rework, `unclaimed_share`, `files_changed`, and `lines_changed` are computed only once the
close-out step has resolved a `pr_key` for the task and can enumerate every run row that
already carries (or, in the same transaction, is being given) that same `pr_key` — never by
task_id or worktree path alone, since task_id is a nullable folder basename that can cross
repositories and a close-out run is not a lane run. If the run set cannot be established
confidently, every per-PR field stays null for that PR rather than being computed from a
partial set.

**Moderate #7 — Git snapshot identity.** `worktree-change-tracker.ts` (Batch C) pins one base
SHA for both the start and end snapshot (never recompute a HEAD fallback mid-run), uses
NUL-delimited `git status`/`git diff` output, handles renames explicitly, uses root-relative
POSIX paths, tombstones a deleted tracked file distinctly from "absent", and treats a
partial/failed capture as `null` for both the path list and the source marker — never a
best-effort guess. It extends the existing `git-change-set-numstat.reader.ts` (which already
does Git diff + untracked-file plumbing for a *supplied* path list) to also *discover* the
per-run delta, instead of writing an unrelated second implementation. New tests: dirty-at-start,
deletion, rename, untracked files, committed changes, unusual filenames, and reversion
(a file written then reverted to its start content must not appear).

**Moderate #8 — dependency direction.** `lane-outcomes → lane-routing` would close an existing
transitive cycle (`lane-outcomes → agent-sdk → lane-routing` already exists via DI
registration). `lane-outcomes` never imports anything from `lane-routing`, Zod or type-only.
Batch B instead defines the sanitized candidate-trace shape as a plain type in `libs/shared`
(no backend dependency), `lane-routing` produces data matching it, and `lane-outcomes` owns its
own Zod validator for that shared type (Serious #4's fix uses this same shared type).

**Moderate #9 — protect existing rows during enrichment.** The sqlite store's update path
(`sqlite-lane-outcome.store.ts`) gets a per-new-field guard: malformed JSON or an out-of-range
0/1 value degrades that one field to `null` on read, never drops or corrupts the row. The CI
pair (`first_ci_*`) is excluded from any general-purpose patch path other than the one
write-once close-out call, so a later unrelated patch (e.g. a review-verdict attach) cannot
accidentally clear or overwrite it. New tests: a review/classification patch applied after the
CI backfill, a malformed-JSON field, and a legacy row replayed through every store
implementation.

**Minor — verification ownership.** Per CLAUDE.md, lanes run only focused Jest/`tsc --noEmit`/
ESLint on their own changed files; the coordinator (this session) runs `npm run verify` wrapper
commands, never a lane. The in-memory migration spec stays mandatory in every batch that touches
the migration.

## Batches (revised, file-disjoint where claimed, sequenced where not)

| Batch | Scope | Files | Runs in parallel with |
|---|---|---|---|
| A | Migration 0103 + spec; `lane-outcome.types.ts`/`.schema.ts` with missing-to-null defaults; 3 stores + specs; update existing producers to omit new fields | persistence-sqlite migrations, shared types, lane-outcomes schema+stores, producer call sites | first, blocks B/C/D |
| B+C | Decision snapshot retention (shared type + lane-routing registry/store changes) and run-start/run-end facts (app/host version, base_commit, head_sha, git-diff capture via extended `git-change-set-numstat.reader.ts`, overlap registry keyed by sessionId) — one lane, one combined diff | lane-routing registry/service, `lane-completion-outcome.ts`+spec, `lane-outcome-recorder.service.ts`, `lane-outcomes-wiring.ts`, new `worktree-change-tracker.ts`+spec, new `active-worktree-registry.ts`+spec | D |
| D | Close-out: `pr_key` resolution + transactional per-PR write (every phase's row, not only implement), `first-ci-result.collector.ts` (GitHub Actions workflow-runs API, `CI` workflow + `pull_request` event only, earliest `run_started_at`, attempt 1 vs later attempts for contradiction), rework/unclaimed_share/counts from the Batch C durable store (files API with paging, extended code-file extension set, null on a truncated/failed fetch or an incomplete run set), write-once guard | `task-close-out.service.ts`, `task-pr-reconciler.service.ts`, new `first-ci-result.collector.ts`+spec | B+C |

A lands and is verified before B+C and D start (they depend on its columns/types existing). B+C
and D run as two parallel lanes once A is in.

## Review / verify plan

- Each batch: `npm run verify -- --related -p <projects>` then
  `npm run verify -- -t lint,typecheck -p <projects>`, run by this coordinator, never a lane.
- One independent code-logic review of the combined diff before the first push (different
  family from whichever lane wrote the code), covering every finding above explicitly.
- The migration spec is mandatory and is never skipped, per the user's explicit instruction.
