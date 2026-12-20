# Architecture review of lane-run scoring PR A

Verdict: REVISE — The proposed CI reader cannot establish the first result and SHA, some dispatches lose their candidate trace, and the batch split leaves required writers and run lifecycle hooks unresolved.

Reviewed all 136 lines of `implementation-plan.md` against this worktree. Citations use unique filenames, with library or directory prefixes where needed. This is a static review of a proposed migration and implementation.

## Blocking

### 1. The first CI result cannot be recovered from the proposed reader

`implementation-plan.md:23-29,49-52,107-116` conflates first observation, earliest commit with a completed check, and first completed rollup. `github-pr-status.reader.ts:25-36,145-194,341` requests no SHA, commit history, attempt or completion time. It reduces the selected branch PR to counts and counts cancellation as failure. A failed commit A followed by green B before merge would look green at close-out. A single completed job can also coexist with pending jobs. The summary cannot recover A or distinguish cancellation as required.

The SQL guard is sound **per existing row** for an atomic result/SHA pair. It preserves the first successful write, including an erroneous or premature `unknown`. It cannot establish chronology, ensure sibling rows agree, or cover rows inserted later. Reconciliation returns early for open and closed-unmerged PRs (`task-pr-reconciler.service.ts:120-157`).

Define the ordering of commits, check sets and reruns. Obtain historical, timestamped check attempts by repository, PR and SHA, or persist terminal observations while the PR is live with explicit coverage limits. Resolve one authoritative pair per PR and apply it to all eligible runs, checking the PR association and updating both fields together. Leave missing history, pending checks and fetch failures null and retryable. Reserve `unknown` for a confirmed inconclusive terminal outcome with a known SHA. Test fail→pass across commits, reruns on one SHA, cancellation, partial checks, concurrent retries and a late insert.

### 2. The roster is a list of phases, and some dispatches lack a trace

`implementation-plan.md:15-20,77-85` is partly correct. Gate commit and reminder publication pass `result.roster` (`route-decide.service.ts:455-463,849-864`). Its rows have status **chosen or unavailable**. The optional nested `row.candidates` carries **chosen, ranked or excluded** dispositions (`route-decide-result.schema.ts:141-159,243,275,371-380`). Assembly builds that trace from the inventory and scores (`pipeline/assemble-gate.ts:401-456,478-496,619,751-760`). The registry skips unavailable phases, projects chosen rows into facts without candidates, and separately keeps context and fallbacks (`route/route-record.registry.ts:175-209,224-227,295-297`). Copying or filtering the outer roster would mix phases or lose alternatives.

Retain one sanitized copy of the chosen phase's nested trace in its facts. Keep unavailable phases unspawnable. `rankForSpawn` stores just `[record]` and synthesizes a trace-less record for pins (`route-decide.service.ts:604-614,622-646`). A different-lane override spreads reranked facts and restores the original route identity and decision metadata (`spawn-route-resolver.ts:725-732`). Explicitly preserve the original decision trace for that identity, keep the actual executor distinct, and construct the matching trace for independent pinned decisions before reduction. Never synthesize a one-candidate list from the winner. Test a multi-phase gate, unavailable phase, rerank, synthetic pin and override.

Sparse route joins have a separate cause. Completion deliberately writes route/phase IDs only for verified pin overrides with routing enabled (`lane-completion-outcome.ts:78-83,123-132`, `lane-completion-outcome.spec.ts:84-89`). Read candidates from trusted route facts independently of that guard. Broadening the existing IDs would make subsequent deliverables classify ordinary decisions as pins (`store/lane-outcome.store.ts:8-14,96-101`). Retaining candidates alone will not repair those joins.

### 3. Batch A would break producers, and B/C share a writer

Required nullable properties still require keys. `LaneCompletionOutcomeInput` derives from `LaneOutcomeRecord` by omission. A's twelve required additions would immediately affect the CLI object, subagent builders and fixtures (`implementation-plan.md:63-75`, `lane-outcome-recorder.service.ts:47-63,110-136,524-535`, `lane-completion-outcome.ts:97-166`, `store/store.test-support.ts:4`, `agent-signals.spec.ts:4`). Nullable-only validators also reject absent keys on old key-value snapshots and replayed journal rows (`key-value-lane-outcome.store.ts:35-39,59-73`, `write/outcome-write-pipeline.ts:628-637`). Use missing-to-null defaults like `lane-outcome.schema.ts:112-118,129-138` and initialize all producers in A or allow optional inputs with a normalized row at the boundary.

B's snapshot and C's run facts both enter **`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:49-65,97-166`** and its spec. `cli-engine/src/lib/lane-outcomes-wiring.ts:10-28` registers services and starts the pipeline. It has no per-run callback. D has separate close-out files but needs a store operation and registration beyond its file list. No direct B/D file collision is inherent.

Give A the shared snapshot type, defaults, store interfaces and adapters. Give B routing and spawn propagation, C tracking and runtime lifecycle, and D PR history and close-out. Assign the completion mapper, its spec and shared DI changes to one integration owner after those interfaces settle, or prewire the mapper in A. Only then schedule the independent parts in parallel.

## Serious

### 4. The privacy claim needs a narrower persisted shape

`lane-outcome.types.ts:6-13,104-114,131` and `lane-outcome.schema.ts:56-72` support identifiers. A Git-derived repository-relative path can identify a file, and an allowlisted ID/enum/number snapshot fits that rule. Arbitrary strings are not automatically safe. The existing strict trace **requires** `displayName`, permits `parts.overrideLabel`, and the phase carries reason and explanation text (`route-decide-result.schema.ts:125-159`, `assemble-gate.ts:751-760`). Reusing that validator verbatim would either retain labels or reject the redacted trace. It also does not supply an executor/model/effort tuple for every alternative.

Define a strict persisted projection, including a nested score allowlist. Validate Git paths as bounded, root-relative identifiers with no absolute paths or traversal. Document this new persisted path use, keep contents, labels and prose out, and avoid logging filenames. Existing held reports explicitly exclude source paths (`lane-outcome.store.ts:24-30`). Project before enqueue because the recorder checks the parse result but queues the original row (`lane-outcome-recorder.service.ts:195-210,233`). Keep these fields out of routing summaries at runtime too. The shared `Pick` is type-only and the reader can return whole rows (`lane-outcome.types.ts:218-252`, `lane-outcome-reader.service.ts:55-59,149-155`).

### 5. Registration order can turn known overlap into false attribution

`implementation-plan.md:94-105` registers after asynchronous Git work using a run ID that only exists at completion (`lane-outcome.types.ts:104-106`, `lane-completion-notifier.service.ts:544,626-640`). If B starts while A is active but registers after A unregisters, both can appear isolated. If A truly finished before B started, there is no overlap. A late detector cannot distinguish these cases by set membership alone.

Reserve a per-attempt token against the canonical worktree root before asynchronous capture or execution, link it to the completion key later, and latch overlap on both attempts until their end snapshots finish. Cover normal and SDK starts (`agent-process-manager.service.ts:807-831,1368-1397,1823-1828`), aborts and cleanup. Preserve synchronous completion enqueue by preparing facts upstream or using a durable, idempotent enrichment step. A process-local map has limited visibility across hosts. Store null when coverage is unknown, false only for observed isolation (`context.md:19-26`). Test delayed registration, reverse completion and a failed spawn.

### 6. Close-out does not guarantee a complete or correctly scoped run set

`implementation-plan.md:26-29,113-119` assumes all siblings are durable. The recorder enqueues, then the pipeline inserts later (`lane-outcome-recorder.service.ts:233`, `outcome-write-pipeline.ts:628-646`). Task ID is a nullable folder basename and workspace is the working directory (`lane-completion-outcome.ts:103-105,137`). Close-out uses repo and task identity and can lack a real worktree (`task-close-out.service.ts:42-52,123-137`). The recent query is capped (`sqlite-lane-outcome.store.ts:105-109`). Task ID alone can cross repositories, and a close-out run ID is not a lane run ID.

Add a repository-scoped task-to-run lookup with verified workspace/session linkage, CLI filtering, late-row reconciliation and idempotent retries. Bind through the actual store selection (`lane-outcomes/src/lib/di/register.ts:35-52`), including key-value and in-memory behavior. Keep CI immutable while allowing rework to be recomputed. A later end time does not prove sequential editing when intervals overlap. Require attributable, ordered changes for positive rework. Preserve null for ambiguous overlap, missing snapshots or incomplete siblings unless conclusive evidence exists. Never convert missing evidence to zero. Test identical task names in two repositories, tied timestamps, late writes and ambiguous file intersections.

## Moderate

### 7. Specify Git snapshot identity and failure behavior

Pin the same start base SHA for both snapshots (`implementation-plan.md:89-93,101-105`). Recomputing a HEAD fallback after a commit could make a clean committed edit disappear. Distinguish a deleted tracked file with a tombstone from an absent dirty entry or failed hash. Use NUL-delimited Git output, consistent rename handling and root-relative paths. Define symlink and mode-only behavior. A partial or failed capture must leave paths and source null. Test dirty-at-start, deletion, rename, untracked files, committed changes, unusual names and reversion. Existing `git-change-set-numstat.reader.ts:54-86` already uses Git diff and untracked-file plumbing for supplied paths, though it does not discover this per-run delta.

### 8. Dependency direction and spawn compatibility

Both `libs/backend/lane-outcomes/project.json:1-32` and `libs/backend/lane-routing/project.json:1-32` have the same extension/feature tags and no implicit dependencies. No direct cross-import was found. **Outcomes → routing** follows an existing transitive path through `lane-outcomes/src/lib/di/start.ts:2-6` → `agent-sdk/src/lib/di/register.ts:20`. **Routing → outcomes** would close that cycle. Routing uses a shared reader port today (`lane-routing/src/lib/di/tokens.ts:37-41`, `lane-outcomes-wiring.ts:14-20`). This conclusion uses source imports, not an executed Nx graph.

The routing barrel exports the trace type and gate schema, while `CandidateTraceSchema` is private (`lane-routing/src/index.ts:176-189`, `route-decide-result.schema.ts:141,176`). A type import cannot provide runtime validation. Prefer the shared sanitized type and an outcomes-owned Zod validator. Keep shared independent of backend code.

An optional readonly `candidates` array is source-compatible on shared `agent-process.types.ts:540-553`. `route-spawn.types.ts:1-8,31-35` imports it. Callers read named properties or forward facts (`route-decide.service.ts:271-272,646-647`, `spawn-route-resolver.ts:437-441`, `agent-namespace.builder.ts:867-874,981-983,1115`). Update exact-object expectations for populated traces (`route-decide.gate.spec.ts:2672-2694`, `route-record.registry.spec.ts:117-133`) and preserve absent-field behavior for legacy fixtures.

### 9. Protect existing rows from malformed enrichment

`sqlite-lane-outcome.store.ts:132-172,338-351` decodes all columns, skips invalid list rows and rewrites mapped columns on updates. Guard JSON parsing per new field, validate 0/1 conversions, and degrade invalid optional evidence to null without losing the run. Keep the CI pair out of unrestricted patches or enforce immutability there too. Test a review/classification patch after backfill, malformed JSON and legacy replay across stores.

## Minor

- **Migration pattern confirmed.** `0085_lane_outcome_route_identity.ts:1-5` and `0089_lane_outcome_limit_reset.ts:1-4` each export static SQL with one unconstrained nullable addition per column. The twelve additions in `implementation-plan.md:38-59` follow that pattern with no CHECK or NOT NULL conflict. `0054_lane_outcome_records.ts:23-41` explains write-edge enum validation. `migrations/index.ts:654-660` ends at 0102. Register 0103 once and recheck numbering after rebase. Mirror `0089_lane_outcome_limit_reset.spec.ts:6-28` including order, type, `notnull: 0`, null defaults and actual legacy-row nulls. No migration was executed.
- **Review and skills confirmed.** Review capture already attaches verdicts. Revise increments rounds and approved/rejected set the final verdict (`lane-outcome-recorder.service.ts:348-393`, `lane-outcome.store.ts:103-105`). No production call to `resolvePhaseDispatch` was found beyond definition/export (`phase-definition-resolver.ts:144`, `lane-routing/src/index.ts:167`, test examples `phase-definition-resolver.spec.ts:84-94`). Keep delivered skills null, distinct from existing loaded skills and a confirmed empty array.
- **Verification ownership.** `implementation-plan.md:129-136` assigns wrapper runs per batch. `CLAUDE.md:61-70` reserves those for the coordinator. Give CLI lanes focused Jest, TypeScript and ESLint checks after edits to each affected project settle. Keep the in-memory migration test mandatory.
