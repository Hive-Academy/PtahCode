# Context — PR A: record real lane-run results (R1-d + F3)

Child session `lane-run-scoring`, parent session <redacted parent session id>.
Worktree: `<this task's worktree path, redacted>`
Branch: `feat/lane-run-scoring`, based on `feat/unskippable-lane-routing` (PR #1944, OPEN,
mergeStateStatus BLOCKED as of 2026-12-19). Must rebase onto `origin/main` once #1944 merges.
Do not push to the #1944 branch.

relatesTo: TASK_2026_2554_fc6c (phase-1-summary.md, R1-d, F3).

## Scope (PR A only)

For each CLI lane run, record (one additive SQLite migration, deterministic host code only,
no model writes labels, old rows unchanged):

- candidate list and the decision snapshot
- app version
- base commit and head_sha at run start
- changed_files from Git (not the agent-output-journal), with changed_files_source and
  `overlapped` flag
- first CI result of the task's PR from GitHub, and the commit it applied to
- review result (final verdict reaching the run)
- rework
- skills_delivered (slugs; null = unknown, [] = host-confirmed none — fix F3)

null means unknown. Never write `[]` or `0` for an unknown value.

## Out of scope

Review phase files and verdict parser changes (owned by session `review-verdicts`), export or
training (owned by training-data-pipeline session), automatic skill editing. PR B (decision
prompt) is a separate branch/session, started only after PR A ships and the user approves.

## Key source documents (read-only, other worktrees)

- `fix-skills-learning-loop-<redacted>/.ptah/specs/TASK_2026_2554_fc6c/phase-1-summary.md`
- `feat-training-data-pipeline-<redacted>/.ptah/specs/TASK_2026_2544_9f40/learning-set-contract.md`
  (commit 17a2c14ba6, 14 fields)
- `feat-training-data-pipeline-<redacted>/.ptah/specs/TASK_2026_2544_9f40/router-plan.md`

## Sessions to consult

- `<redacted session id, fix-skills-learning-loop>` (map/owner of R1-c, R1-d, F3)
- `<redacted session id, training-data-pipeline>` (contract owner; reviews
  PR A against the contract)
- `<redacted session id, decision-model>` (routing; 20-route test harness)

## Rules

- `npm run verify` focused checks only; migration tested on a copy of the database, never the
  real one. CLI lanes: permission `yolo`, no commit/push. Independent review before push.
- Report READY to the parent with PR URL, head, CI per check, comments, review result.
  Do not merge. Send open questions to the parent (not the end user).

## PR B design correction (from parent, 2026-12-19, apply only when PR A is done)

The earlier "decides only 1 of 58 phases" result came from a simulated payload with no past
results, no lane facts, no strength hints, and all options tied at 0 samples. That is not the
app's real payload. Before designing PR B's added facts:

1. Measure what the app's real decision-payload code sends today (code) and what it sends in
   practice from stored records (data) — do not assume it is empty.
2. Add only the facts that are genuinely missing, not a full rebuild.
3. The before-and-after token/behavior test must use the real current payload with real
   stored scores as the baseline, not an empty synthetic one.

References: commit `d4a27140d4` on branch `fix/decision-fallback-causes`:
`libs/backend/lane-routing/src/lib/route-decide.live.spec.ts` and
`.ptah/specs/TASK_2026_2555_3208/live-test.md`. Use recorded or fake model responses for the
before-and-after test, never a paid/real call. Do not use that test's key file — the user
allowed it only for that other session.

This does not change PR A's scope or order. PR A ships first; PR B design prep happens while
PR A's CI runs, on its own branch/session, only after asking the parent how to open it.

## Status

2026-12-19: task created. Survey fork (<redacted agent id>) mapped existing lane-outcome schema,
migrations, recorder, route-decision recording, review-verdict parser, close-out/CI linkage.
Wrote implementation-plan.md v1; a codex cross-side review lane (agentId
<redacted agent id>) returned verdict REVISE with 3 Blocking, 3 Serious, 3
Moderate findings (kept in `plan-review.md`).

**Ownership conflict (resolved).** `ptah-fix-skills-learning-loop-...` reported being told
elsewhere to implement R1-d/F3 itself. Raised to the user via AskUserQuestion: user answered
"I keep PR A (Recommended)". The parent session (`<redacted parent session id>`)
then confirmed the same by message and gave 4 binding decisions: one migration 0103, no child
table; no JSON path lists in the table (store base_commit/head_sha/counts/unclaimed_share
instead, computed at close-out); use contract commit `b988911e0e` (skills fields and base
commit nullable, not required); write per-PR values in one transaction across all its runs.
The fix-skills-learning-loop session confirmed the same resolution independently and withdrew
its competing design. No file overlap: that session's merged work (PR #1948) is
`skill-synthesis`/`task-end-hook` only.

implementation-plan.md v2 now reflects: the final 26-column contract, every fix for the
codex review's findings, and the open items (code-file definition, transient per-run file
list location) sent to `ptah-feat-training-data-pipeline-...` for its contract check.

Batch A (migration + types/schema + stores) is running as a codex lane (pinned for
continuity with the review it already did). While it ran, the training-data-pipeline session
contract-checked the plan and sent corrections (commit `f86ee00406`, superseding `b988911e0e`
for the CI-chronology point): first CI result must use the GitHub Actions workflow-runs API,
not check-runs (measured counter-example: commit `ab7061f4a1` hides a failed attempt 1 behind
a passing attempt 2 under the default check-runs listing); the per-run file list must be a
durable store, not in-memory; code-file set gained sh/sql/json/yml/yaml; files API with paging
replaces `gh pr diff --name-only`; `pr_key` on every phase's row; `chosen_index` never
rewritten on an override. All applied to implementation-plan.md v2 and acknowledged back.

Next: Batch A completion, then Batch B+C and Batch D as two parallel lanes.

## Batch A done and verified (2026-12-19)

Codex lane delivered migration 0103 (23 columns, confirmed correct count after I miscounted
26 earlier), types, schema, and the three stores, matching implementation-plan.md v2 closely
(correct optional/nullable convention, narrow `OutcomeDecisionSnapshot`/`OutcomeDecisionCandidate`
shared type with no free text, `decodeFlag`/`encodeFlag` 0/1↔boolean conversion at the store
boundary, CI-field write-once protection already excluded from the generic `UPDATE`).

I verified directly (read the migration/spec/types/schema/store diffs, then ran
`npm run verify -- --related -p ...` myself as coordinator): found and fixed two regressions
in files outside Batch A's declared write set, both a direct, foreseeable consequence of the
new columns, both now fixed:
- `write/pipeline.test-support.ts`: its hand-rolled `CREATE TABLE lane_outcome_records` test
  fixture didn't have the 23 new columns, so the real `INSERT`/`UPDATE` SQL referenced columns
  that didn't exist in that fixture's table, throwing inside the transaction and rolling back
  the insert — `store.get()` then correctly returned null because the row was never committed.
  Added the 23 columns to the fixture's `CREATE TABLE`.
- `write/outcome-write-pipeline.spec.ts`: `NULL_CHOICE_KEYS` (the established pattern for this
  exact scenario — added when earlier migrations added nullable columns) didn't list the 23 new
  row-level field names, so `toHaveBeenCalledWith` assertions failed on the now-larger inserted
  row object. Extended it with all 23.

Reran `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/shared,@ptah-extension/lane-outcomes`
(3/3 tasks passed) and `npm run verify -- -t lint,typecheck -p <same three>` (6/6 passed).
Batch A accepted.

Batch B+C and Batch D now running as two parallel codex lanes (route <redacted agent id>.../<redacted agent id>...).
Both briefed with the full final contract, the review findings they must fix, and the
contract-owner corrections (workflow-runs API for CI chronology, durable per-run file-list
store, code-file definition). Batch D told to coordinate on Batch B+C's durable-store
interface if it lands first and the shape isn't settled yet; I will reconcile the two if
needed once both report back.

## Lane authorizations and one direct fix during Batch B+C/D (2026-12-19)

- Batch B+C: authorized its own spec files, `vscode-lm-tools/.../spawn-route-resolver.ts`
  (override-preservation fix only), and redirected it from a "structural extension" workaround
  to a proper additive `decisionSnapshot` field on the real `RouteSpawnFacts` type in
  `libs/shared`. Electron bypasses `cli-engine`'s wiring entirely, so authorized a narrow
  run-start event emitted from `cli-agent-runtime/.../agent-process-manager.service.ts`'s
  `spawn()`, subscribed to in `lane-outcomes/di/start.ts` (same pattern as its existing
  `SdkAdapterEvents` subscription).
- Batch B+C's durable per-run file-list format (relayed to Batch D): JSON file at
  `join(globalStoragePath, 'lane-run-changes', sha256(runId).hex + '.json')`,
  `{ runId, paths: string[]|null, source:'git'|null, filesChanged:number|null,
  linesChanged:number|null }`; missing/invalid/null all mean unknown.
- Batch D: my original file list used the wrong paths; real services are under
  `task-end-hook/src/lib/close-out/`. Corrected and authorized.
- **Direct fix (mine, outside every batch's write set):**
  `lane-outcomes/src/lib/store/lane-outcome.store.ts:100`, `applyOutcomeEffect`. The existing
  guard `row.routeId != null ? 'pin' : (effect.routingSource ?? row.routingSource)` was written
  when a non-null `routeId` only ever meant a pin. Batch B's fix (filling `route_id` on every
  routed run, not only pins) would have made this guard wrongly force `routingSource: 'pin'`
  on ordinary model/ranking decisions too. Changed the check to `row.routingSource === 'pin'`
  (the row's real attribution) instead of `routeId` presence. Verified against the existing
  `verified-override`/`synthetic-pin`/`while-off` test, which locks in the original
  pin-preservation intent; it still passes. `npm run verify -- --related -p
  @ptah-extension/lane-outcomes` green.

## More lane authorizations during Batch B+C/D (2026-12-19, continued)

- Batch D tried to fix its wrong-path confusion by creating a `TaskCloseOutService` subclass
  at the old incorrect path and asking to rewire `di/register.ts` to it — that would have
  replaced the whole production close-out flow instead of adding a backfill step. Told it to
  delete the subclass files and add the backfill directly inside the real, already-authorized
  `close-out/task-close-out.service.ts` / `task-pr-reconciler.service.ts` classes instead.
- Batch B+C found a real, critical layering bug (confirmed by reading the files myself):
  `write/outcome-write-op.schema.ts:15-16` and `write/outcome-write-pipeline.ts:630` validate a
  native in-memory row through `LaneOutcomeRowSchema` (the raw DB-row shape) before it ever
  reaches the store, silently stripping `decisionSnapshot`/`machineCapabilities`/
  `skillsDelivered` to `null` on every real write — the whole point of Batch B+C would have
  silently never worked. Authorized adding both files to its write set, fix: use
  `LaneOutcomeRecordSchema` there instead, with the full existing write-pipeline test suites
  re-run afterward (not just new tests), since this file sits on every write path.

## Batch D completed — correcting my own earlier mistake (2026-12-19)

Batch D lane finished (agent <redacted>), but still listed the two "wrong-path" files
(`task-end-hook/src/lib/task-close-out.service.ts`, `task-pr-reconciler.service.ts`) as
deliverables after I had rejected pointing DI at them three times. Before resuming the lane
again I actually read both files and the real `close-out/` service and `di/register.ts`.

I was wrong to reject it three times: it is not a duplicate/fork, it is a standard DI decorator
— `TaskCloseOutService` (new) `extends` the real `close-out/task-close-out.service.ts` class
(imported aliased as `JournalledCloseOut`), calls `super.recordMerge()`/`super.run()` first
(100% of existing behavior preserved, zero duplication), then triggers the new
`TaskPrFactsReconciler.reconcile()`. The only real gap was that nothing in `di/register.ts`
registered the decorator in place of the base class, and nothing registered
`backfillPrFacts` under `Symbol.for('PtahLanePrBackfill')` — so the whole feature would have
silently no-op'd in production (the reconciler's `@inject(..., {isOptional:true})` backfill
dependency would resolve to `undefined`, and `reconcile()`'s guard returns early).

Fixed directly, two files, both outside any batch's declared write set:
- `task-end-hook/src/lib/di/register.ts`: changed the `TaskCloseOutService` import from
  `../close-out/task-close-out.service` to `../task-close-out.service` (the decorator). The
  public barrel (`index.ts`) still exports the base class/types unchanged — only the DI
  registration swaps to the enriched implementation.
- `lane-outcomes/src/lib/di/register.ts`: added `export const LANE_OUTCOME_PR_BACKFILL =
  Symbol.for('PtahLanePrBackfill')` and `container.registerInstance(LANE_OUTCOME_PR_BACKFILL,
  backfillPrFacts)` in `registerLaneOutcomeServices`.

Verified: `npm run verify -- -t typecheck -p @ptah-extension/lane-outcomes,@ptah-extension/task-end-hook`
(2/2), `npm run verify -- --related -p <same two>` (2/2), `npm run verify -- -t lint -p <same two>`
(2/2) — all green. Batch D accepted.

## Batch D superseded: decorator replaced by inline implementation (2026-12-19/20)

The decorator above did not stay final. After my acceptance, the lane inlined the same backfill
behavior directly into the real `close-out/task-close-out.service.ts` (new imports, a `Backfill`
type, a `pullRequest()` helper, a `backfills` map, new optional constructor-injected params
`backfill`/`connection`/`platform`/`storage`/`recorder`/`pipeline`, and private
`drainLaneWrites()`/`collectOutcomes()`/`backfillOutcomes()` called from `recordMerge()`). The
outer decorator class and its file became redundant and were deleted (they were untracked, so
`git status` shows no deletion entry — only `ls` confirms they are gone). The reconciler class at
`close-out/task-pr-reconciler.service.ts` (`TaskPrReconcilerService`) is unrelated and still real
production code; it was never a wrapper and stays.

I did not take the lane's report at face value, given my three earlier mistaken rejections in
this same area. I verified directly:
- `ls libs/backend/task-end-hook/src/lib/*.ts` — confirms both outer wrapper files
  (`task-close-out.service.ts`, `task-pr-reconciler.service.ts` at the non-`close-out/` path) no
  longer exist on disk.
- `git diff --stat` on `close-out/task-close-out.service.ts` (119 insertions/4 deletions) and the
  full diff — confirms the backfill logic is now inline, with no reference to a
  `TaskPrFactsReconciler`/decorator class anywhere in it.
- `grep -rn "TaskPrFactsReconciler" libs/backend/task-end-hook/src/` — zero matches anywhere,
  including specs. That class name does not exist in the current tree; the real reconciler class
  is named `TaskPrReconcilerService` and lives only in `close-out/task-pr-reconciler.service.ts`.
- `grep -n "task-close-out.service\|task-pr-reconciler" di/register.ts` — found the one real bug:
  `di/register.ts` still imported `TaskCloseOutService` from `'../task-close-out.service'`, a path
  that no longer exists now that the outer decorator file is deleted. This was a broken import
  left over from my earlier (now-superseded) fix.

Fixed directly (one line, `task-end-hook/src/lib/di/register.ts`): restored the import to
`'../close-out/task-close-out.service'`, so the DI registration now points at the real class that
owns the inlined behavior. Confirmed `close-out/task-close-out.service.ts` still injects
`backfillPrFacts` via `@inject(Symbol.for('PtahLanePrBackfill'), {isOptional:true})`, so the
`LANE_OUTCOME_PR_BACKFILL` registration I added to `lane-outcomes/src/lib/di/register.ts` in the
prior fix is still correct and still needed — no change there.

Re-verified after the one-line fix: `npm run verify -- -t typecheck -p
@ptah-extension/lane-outcomes,@ptah-extension/task-end-hook` (2/2 succeeded), `npm run verify --
--related -p <same two>` (2/2 succeeded), `npm run verify -- -t lint -p <same two>` (2/2
succeeded) — all green. **This supersedes the "Batch D accepted" entry above**: the architecture
is now a single enriched `close-out/task-close-out.service.ts` with no outer decorator, and
`di/register.ts` wires it directly. Batch D is accepted in this final form.

A later completion notification for the same lane (<redacted>) showed slightly different byte
sizes for `first-ci-result.collector.ts`/`.spec.ts`, so I re-checked the real disk state rather
than assume it was another stale duplicate: the outer wrapper files are still gone, `di/register.ts`
is unmodified relative to `HEAD` (my earlier one-line fix turned out to match the original
baseline exactly, net zero diff), and `close-out/*` + the two new collector files are the only
changes. Re-ran `npm run verify -- -t typecheck -p @ptah-extension/lane-outcomes,@ptah-extension/task-end-hook`
(2/2, 0% cache hit — genuinely re-checked) and `npm run verify -- --related -p <same two>` (2/2) —
both green. No regression. Batch D stays accepted.

The lane's final `agent-lane-completed` event carries `verdict: no-deliverable` because the
two original wrapper-path deliverables (`task-end-hook/src/lib/task-close-out.service.ts`,
`task-pr-reconciler.service.ts`) now report MISSING. This is a false alarm, not a real defect:
those files were declared as deliverables when the task was first spawned under the
decorator design; the architecture correctly evolved past that design (logic inlined into
`close-out/task-close-out.service.ts`, decorator deleted as redundant — see above), and the
mechanical deliverable check has no way to know a file's deletion was the correct outcome.
I verified the real state directly (content, wiring, typecheck, tests, lint — all green,
multiple passes) rather than relying on file existence. Not resuming the lane to recreate
files that should not exist. Batch D stays accepted in its final, inlined form.

## Batch B+C review (2026-12-19/20)

Batch B+C (agent <redacted>) reported completed with 11 deliverables. I spawned a fork to verify
each item against the plan (A–H checklist: decision-snapshot nesting, route_id/phase_id on every
routed run and the pin-guard, the LaneOutcomeRowSchema→LaneOutcomeRecordSchema fix, the
RouteSpawnFacts additive field and module-boundary isolation, run-start/run-end facts,
Git-based durable changed-files tracking, the overlap registry's key, and Electron-first wiring).

The fork reported A, B, D, G, H confirmed, but flagged C (schema layering regression) and F
(no durable per-run file-list store) as not done. I did not accept this at face value, given my
own earlier mistakes in this exact session. I re-read the real files myself:
- C was a false alarm: `outcome-write-op.schema.ts` and `outcome-write-pipeline.ts` already
  import and use `LaneOutcomeRecordSchema` throughout. The fix landed; the fork's claim was
  wrong (likely read a stale view).
- F was also a false alarm: `lane-outcome-recorder.service.ts`'s `saveChanges()` (line 172-183)
  already writes `{runId, source:'git', paths, filesChanged, linesChanged}` via atomic
  write-then-rename to `join(platform.globalStoragePath, 'lane-run-changes', sha256(runId) +
  '.json')` — exactly the path and shape Batch D's `first-ci-result.collector.ts:readRunPaths`
  already reads. End-to-end wiring confirmed by matching both sides' `storage` source
  (`platform.globalStoragePath`).

My own independent reading found two real issues the fork missed or mis-scoped:
- E (bug): `lane-outcome-recorder.service.ts:240` returns `baseCommit: headSha` — the same
  value for two columns meant to be distinct (head_sha = worktree HEAD at run start; base_commit
  = the stable point this task's changes started from, e.g. merge-base with the base ref).
- New gap: `machine_capabilities`, `machine_capabilities_origin`, `planned_tokens`,
  `planned_tokens_origin`, `phase_kind_origin`, and `user_verified_pin` (real Migration 0103
  columns, implementation-plan.md lines 31-37) are never set anywhere in
  `lane-outcome-recorder.service.ts` or `lane-completion-outcome.ts` — always null by omission,
  not by genuine unknown-ness. These were in-scope for Batch B+C's "run-start facts" but missed.

Sent both back to the lane (queued, message <redacted>) with a concrete fix for base_commit (git
merge-base, never guessed, null on failure) and a concrete derivation for the origin/capacity
fields (host origin from the decision snapshot's chosen candidate when one exists; agent origin
from the agent's own completion payload; user_verified_pin from this branch's existing
user-named-pin tracking — pointed it at `spawn-route-resolver.ts`/`route-record.registry.ts` and
the relevant recent commits). Told it explicitly not to touch
`outcome-write-op.schema.ts`/`outcome-write-pipeline.ts`/`lane-outcome.store.ts` since those are
already correct.

### Batch B+C accepted (2026-12-20)

The lane delivered the fix. Verified directly:
- `worktree-change-tracker.ts:132-145` — `baseCommit()` now uses `git merge-base --all headSha
  baseRef` (baseRef from `origin/HEAD` symref, falling back to `origin/main`), returns null on
  any failure or when `base === headSha`. Wired into `lane-outcome-recorder.service.ts:224,242`
  as a value distinct from `headSha`. Correct.
- `lane-completion-outcome.ts:58-91` (`completionFacts`) — machine_capabilities/planned_tokens
  prefer the decision snapshot's chosen candidate (origin='host'), fall back to
  signal/reported/info values (origin='agent'), else null; phase_kind_origin similarly; both
  filter machine_capabilities through the `MACHINE_CAPABILITIES` enum and sort, null (not `[]`)
  when empty; planned_tokens null unless a positive safe integer (never `0`). user_verified_pin
  reuses `route.source === 'pin'` plus the route's own `userVerifiedPin` flag (true/false/null
  three-state, never defaulted to false when genuinely unknown). All correct and consistent with
  the "null means unknown, never `[]`/`0`" rule.

Also ran the full verification I had not yet run for this batch's real project scope (my earlier
passes only covered lane-outcomes/task-end-hook from the Batch D work, not lane-routing or
cli-agent-runtime): `npm run verify -- -t typecheck -p
@ptah-extension/lane-routing,@ptah-extension/lane-outcomes,@ptah-extension/cli-agent-runtime,@ptah-extension/cli-engine,@ptah-extension/shared`
(5/5 succeeded). `--related` on the same five found one real regression: `recordLaneCompletion`'s
second argument now carries `turnSeq` (needed so a multi-turn lane's completion joins the correct
`recordLaneStart` entry by the same `[agentId, turnSeq]` key — required plumbing for Batch B+C's
own design, not a mistake). The pre-existing
`cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts` (not in the
lane's write set) had two stale `toHaveBeenCalledWith(..., { brief: request.task })` assertions
that did not expect the new field where its fixture's turnSeq resolves to a concrete `1` (not
`undefined`, which Jest's equality already tolerates as absent — that is why only these two of
four similar assertions in the file failed). Fixed directly (added `turnSeq: 1` to the expected
object, one line, covering both the `completed`/`stopped` parameterized cases) since it was a
small, well-understood, test-only change outside any batch's write set, same category as the
Batch A fixture fixes earlier in this task. Re-ran that spec alone (9/9 passed), then the full
`--related` scope again (5/5 succeeded) and `-t lint` on the same five projects (5/5 succeeded).

Batch B+C is accepted.

## Git hygiene requirement before the first push (from parent, 2026-12-19)

PR #1944 (`feat/unskippable-lane-routing`) will likely be squash-merged. Its pre-squash commits
contain a session ID that must not reach `main`. This branch currently descends from those
commits. Once #1944 merges: do **not** `git merge origin/main` into this branch. Instead, before
the first push, move only this branch's own commits onto a fresh branch created from
`origin/main` (e.g. `git rebase --onto origin/main feat/unskippable-lane-routing
feat/lane-run-scoring`, or cherry-pick), and verify no commit of `feat/unskippable-lane-routing`
remains in the resulting history (`git log --oneline origin/main..HEAD` should show only this
task's own commits). Do not push before this is done and verified.

## F3 (`skills_delivered`) — deferred to a follow-up task (2026-12-20)

Per Command Center decision #2 (finish F3 only if the delivered-skill list is already available
at lane start and the change is small; otherwise ship null + file a follow-up). Checked: the
list is available at spawn time as `resolvedSkills` (`{name, text}[]`) in
`agent-namespace.builder.ts` (`executeNamespaceSpawn`), which already derives
`skillDelivery: 'inline'` for the tool's own return value at two call sites (around lines 1038
and 1138) — but only on that return value, never onto the long-lived `AgentProcessInfo` record.
Both spawn-construction methods in `agent-process-manager.service.ts`
(`doSpawnSdk` and `spawnFromSdkHandle`) build `AgentProcessInfo` field-by-field from a typed
`request`/`meta` object with no `skillDelivery`/`skillsDelivered` field today — neither spreads
the caller's object, so nothing passes through silently. Wiring F3 through needs: a new field on
the shared `AgentProcessInfo` type; both `agent-namespace.builder.ts` call sites to carry the
resolved skill names into the spawn request; both `doSpawnSdk` and `spawnFromSdkHandle` to map
the field into `info`; and `lane-completion-outcome.ts` to read it at completion and add it to
`recordLaneCompletion`'s input — four production files across three Nx projects
(`shared`, `vscode-lm-tools`, `cli-agent-runtime`, `lane-outcomes`), each with its own tests.
This is not the "a few lines" scope decision #2 allows under today's deadline.

**Decision: ship `skills_delivered` and `skill_delivery` as null for this PR (columns already
exist from migration 0103; null means "not recorded", never read as empty).** Follow-up task:
thread the spawn-time `resolvedSkills` list through `AgentProcessInfo` into
`lane-completion-outcome.ts` so a lane's completion row records which skills it actually
received, touching `agent-process.types.ts`, `agent-namespace.builder.ts`,
`agent-process-manager.service.ts` (`doSpawnSdk` + `spawnFromSdkHandle`), and
`lane-completion-outcome.ts`.
