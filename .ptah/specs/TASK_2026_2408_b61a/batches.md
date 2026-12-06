# Batches - TASK_2026_2408_b61a

Total tasks: 16 | Batches: 10 | Complete: 8/10

Root (all paths below are relative to it):
`C:\projects\PtahCode\.claude-worktrees\feat-limit-window-reset-66c94fb17954\`

## Plan validation

Status: PASSED WITH RISKS (no BLOCKER; plan not re-architected)

Assumptions (checked on disk 2026-12-06):

- A1 outcome writer sees the new `info` fields — VERIFIED. Exit handler assigns `tracked.info`
  at `agent-process-manager.service.ts:4369-4381`, then calls `signalLaneCompletion(tracked)` at
  `:4425`; `deliver` builds `completion = { ...info }` (`:4829`) and the notifier passes that `info`
  to `enqueueLaneCompletionOutcome` (`lane-completion-notifier.service.ts:623-633`). Other signal
  sites (`:879,3710,3758`) are non-usage-limit stops: fields absent -> null, as designed.
- A2 KV and in-memory stores keep no own field list — VERIFIED. Both parse through
  `LaneOutcomeRowSchema` (`key-value-lane-outcome.store.ts:4,71`;
  `in-memory-lane-outcome.store.ts:13,41,59,84,112,155`). The plan's conditional edits to those two
  files are DROPPED from every batch.
- A3 `laneWindowDescriptor` reachable from APM — VERIFIED. Exported at
  `limits/lane-limit-classifier.ts:379`; APM already imports from that module at `:198-204` (add the
  name to that import list).
- Migration 0089 free — VERIFIED at decomposition on the worktree, `origin/main` and
  `origin/feat/limit-followups` (head = 0088_memory_owner). Re-checked again in Batch 3 (Task 3.2).
- `apps/ptah-docs` content is not in `content-manifest.json` (0 matches) — no manifest regeneration
  for the docs line.
- Every planned file exists on disk (all MODIFY targets confirmed; 0089 files are the only CREATEs).
- Exit-path spec = `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
  (7799 lines; use `describe('plan limits at spawn and exit')` from `:4902`, and
  `'lane completion signal: API rate limit'` from `:4545`). Warnings spec =
  `libs/backend/lane-routing/src/lib/brief/warnings.spec.ts` (exists).

Cross-project import edges that drive ordering (grep of `src/**`):
cli-agent-runtime -> lane-outcomes; lane-outcomes -> persistence-sqlite;
vscode-lm-tools -> cli-agent-runtime, lane-outcomes, lane-routing; all -> shared.

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Sibling `feat/limit-followups` also edits `agent-limit-evidence.ts` | HIGH | Task 7.0: `git fetch` + check before Batch 7 starts; if merged to main, merge `origin/main` (never rebase) first, then re-apply the three edits |
| Sibling takes migration 0089 | MEDIUM | Task 3.2 re-checks `migrations/index.ts` head on `origin/main` + sibling right before the Batch 3 commit; renumber file, entry and spec `version <= N` filter if taken. Re-check once more before the PR push |
| Shared verdict change (R1/D5) breaks consumer specs in other projects | HIGH | Batch 2 verify adds the consumer specs by path; Batch 10 runs every named consumer spec plus `ptah-electron` typecheck |
| Store spec `migrate: true` fixture fails INSERT without migration 89 | MEDIUM | Task 4.2 adds `applyMigration(db, 89)` to `fixture()` (`sqlite-lane-outcome.store.spec.ts:35-46`) |
| Ledger-sourced reset overriding a fresh confirmed-room probe (PR #1680 class) | HIGH | Task 2.1 D1 regression case; Task 5.1 `stopResetSource` gated on `stopReason === 'usage-limit'` |
| Huge APM file/spec blow executor context | MEDIUM | Batch 5 read set is line ranges only |
| A check reads a dependency mid-edit by a parallel executor | MEDIUM | Wave rule below: no check until every executor in the wave has reported |

Edge cases:

- engine `at-limit` + elapsed engine reset + future parsed reset -> parsed reset wins — Task 2.1 (R3)
- tie between restored-ref stop (no kind) and outcome row (kind) -> kind wins — Task 2.1
- out-of-window survivor row must not set `lastSuccessAt` or counts — Task 2.1
- known reset passed / estimated block elapsed -> `windowKind` stripped — Task 2.1 (D5)
- session-mismatch exit that also matched a limit -> no `stopResetSource` — Task 5.1
- continuation clears the new fields (`:3589-3590`) — Task 5.1
- corrupt/unknown persisted kind or reset -> null, never throws — Task 4.1
- ledger-sourced stop reset -> `limitResetAt` null in outcome row — Task 5.2
- outcome fields survive `compactOutcome()` into `recentOutcomes` — Task 7.1 (Blocking finding)
- reader rejects -> `{ unavailable: true }`, empty read -> real zero — Task 7.1
- `wait-until` never earlier than report `now`; `why` and `wait-until` cite the same lowered time — Task 8.1
- pinned spawn to confirmed-room lane with parsed reset still spawns — Task 8.2

## Execution rules (every batch, every executor)

- Executor: `backend-developer` subagent for code batches. Subagent reason (all code batches):
  `context.md` "CLI Lanes" pins the implementer family to claude/sonnet so both permitted
  cross-family reviewers (antigravity/gemini-4-neon-high, kimi) stay independent of the
  implementer; the other live lane families are at limit (codex) or forbidden for this task
  (codex, grok). Fallback order if a subagent is unavailable: kimi CLI lane as implementer, with
  antigravity/gemini-4-neon-high then the only valid reviewer for that phase.
- Never edit TASK_2026_2402_3d80-owned files: auth-providers quota readers, the plan-limit ledger,
  `plan-usage.service.ts`, `plan-limit.types.ts`, `utils/plan-limits/*`, acp-runtime, agent-sdk,
  usage-analytics, frontend. Also untouched: `lane-limit-classifier.ts`,
  `spawn-route-resolver.ts`, `lane-outcome-reader.service.ts`,
  `key-value-lane-outcome.store.ts`, `in-memory-lane-outcome.store.ts`.
- `PlanWindowKind` is imported type-only from `@ptah-extension/shared`.
- Executors do not run `npm run verify` or `nx`. Allowed focused checks only:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`. Never build/serve/e2e.
- The coordinator runs each batch's Verify (two separate commands), writing output to
  `.ptah/tmp/<batch>.log` and filtering it. Never workspace-wide.
- Wave rule: within a parallel wave, nobody (executor or coordinator) starts a check of any
  project until every executor in that wave has reported its edits done. Do not check a project
  while an executor edits it or one of its dependencies.
- Executors never run git and never edit `batches.md` / `task.md`. Coordinator commits one commit
  per batch, staging only that batch's write set.
- Review family: implementer claude; phase reviewer antigravity/gemini-4-neon-high (pinReason
  required), fallback kimi. Never codex or grok.

## Waves

| Wave | Batches (parallel) | Starts after |
| --- | --- | --- |
| 0 | 1 (coordinator) | now |
| 1 | 2, 3, 9 | Batch 1 committed |
| 2 | 4, 5, 6 | Batches 2 and 3 committed |
| 3 | 7 then 8 (sequential, same project) | Batches 4, 5, 6 committed |
| 4 | 10 | Batches 7, 8, 9 committed and Phase B review accepted |

Phases: A = Batches 2-5 (verdict + persistence + live stamping), review code-logic.
B = Batches 6-8 (consumers), review code-logic. C = Batch 9 (docs), review none.
D = Batch 10 (tests), review none.

## Batch 1: Shared contracts (Component 1) — DONE (commit b23c59e8fc)

- Owner: the coordinating session itself (in progress now). Not assigned to an executor.
- Foundational: every other code batch imports these types; nothing in Waves 1-4 starts until
  this batch is committed.
- Write set: `libs/shared/src/lib/types/agent-process.types.ts`,
  `libs/shared/src/lib/types/lane-outcome.types.ts`
- Contract (plan Component 1): `AgentProcessInfo.stopWindowKind?: PlanWindowKind`,
  `stopResetSource?: LaneStopResetSource`; `LaneStopResetSource = 'error-derived' | 'ledger'`;
  `LaneOutcomeRecord.limitWindowKind?: PlanWindowKind | null`, `limitResetAt?: number | null`
  (both appended to `LaneOutcomeSummary` Pick); `LANE_LIMIT_WINDOW_KINDS` tuple
  `satisfies readonly PlanWindowKind[]` with a two-way exhaustiveness guard.
- Verify: `npm run verify -- --related -p @ptah-extension/shared` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: guard compiles; removing a tuple member fails typecheck.
- Phase: A | Phase review: covered by Phase A review.

### Task 1.1: Add stop fields and LaneStopResetSource — DONE

### Task 1.2: Add outcome fields, Pick members, LANE_LIMIT_WINDOW_KINDS + guard — DONE

## Batch 2: Verdict rule (Component 2) — DONE (commit 1139c6e77f)

- Shape: logic
- Estimated weight (tokens): ~6.5k (2 files, ~23 KB, +10%)
- Actual weight (lane tokens): pending
- Write set: `libs/shared/src/lib/utils/lane-limit-evidence.ts`,
  `libs/shared/src/lib/utils/lane-limit-evidence.spec.ts`
- Read set: `lane-limit-evidence.ts:1-293`; spec helpers `lane-limit-evidence.spec.ts:24-53`,
  `:166-175` ("latest future reset wins"), `:338-342`; Batch 1 types; plan
  `implementation-plan.md:137-202` (Component 2 in full) and D1, D5, D6 (`:27,31,32`).
- Contract excerpts: rules R1-R5 and `currentLaneLimitVerdict` D5 exactly as in plan Component 2;
  `LaneLimitVerdict.windowKind?: PlanWindowKind`; `outcomes` Pick adds
  `'limitWindowKind' | 'limitResetAt'`.
- Verify: `npm run verify -- --related -p @ptah-extension/shared` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: every R1-R5, D1, D5 case named in plan Component 2 has a spec case; spec `:342`
  intentionally rewritten to `block-elapsed`; `:56-78` unchanged; doc/comment at `:78-83`,
  `:104-106` carry the three-way rule.
- Recommended executor: backend-developer subagent (see Execution rules)
- Parallel-safe: yes (shared utils only; disjoint from Batches 3, 9)
- Execution mode: sequential (single executor)
- Fallback order: other family same capability (kimi lane) -> subagent other model
- Subagent reason: see Execution rules
- Review family: different from implementer (antigravity/gemini, fallback kimi)
- Rationale: highest-risk pure logic; isolated in one project so it lands before consumers.
- Tasks: 1 | Depends on: Batch 1
- Phase: A | Phase review: code-logic (Phase A)

### Task 2.1: Provenance-aware override, outcome resets, D5 re-read, docs — DONE

Verify: both commands green (`.ptah/tmp/batch2-related.log`, `.ptah/tmp/batch2-lint-typecheck.log`).
Reviewed by the coordinator against plan Component 2 before commit (R1-R5, D5, D6, D9 tie-break all
confirmed in `lane-limit-evidence.ts`). No deviation from the plan.

- File: `libs/shared/src/lib/utils/lane-limit-evidence.ts` (+ spec)
- Plan reference: implementation-plan.md:137-202
- Pattern to follow: existing `futureReset`/`cutoff` code at `:174-218`
- Validation notes: D1 ledger regression; R3 elapsed-engine-reset and tie-boundary; windowKind
  tie-break; survivors not counted; `lastSuccessAt` from `windowOutcomes`.
- Implementation details: widen `LaneStopSignal` and the outcomes Pick; compute `windowOutcomes`,
  `anyFutureReset`, `parsedFutureReset` each with its `windowKind`; apply R1-R5; rewrite
  `currentLaneLimitVerdict` per D5.

## Batch 3: Migration 0089 (Component 4, SQL part) — DONE (commit 657936c8d8)

Write set widened beyond the original plan: adding version 89 broke two pre-existing specs that
assumed 88 was permanently the last registered migration
(`0088_memory_owner.spec.ts:100-105,141-143`, `migration-runner.spec.ts:732-734`). Both were fixed
by the coordinator (filter to `version <= 88` instead of using the full `MIGRATIONS` array /
`MIGRATIONS.length - 1`), per the executor's own recommendation. No other spec relies on 88 being
the final entry (the rest already read `MIGRATIONS[MIGRATIONS.length - 1]` dynamically).

- Shape: mechanical
- Estimated weight (tokens): ~1.5k
- Actual weight (lane tokens): pending
- Write set: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0089_lane_outcome_limit_reset.ts`,
  CREATE `.../migrations/0089_lane_outcome_limit_reset.spec.ts`,
  MODIFY `.../migrations/index.ts`
- Read set: `0079_lane_outcome_calibration.ts` and `.spec.ts` (pattern), `index.ts:110-118,545-579`
- Contract: `ALTER TABLE lane_outcome_records ADD COLUMN limit_window_kind TEXT;`
  `ALTER TABLE lane_outcome_records ADD COLUMN limit_reset_at INTEGER;` registered as version 89
  after 88.
- Verify: `npm run verify -- --related -p @ptah-extension/persistence-sqlite` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite`
- Acceptance: old row reads back with both columns null; entry follows version 88.
- Recommended executor: backend-developer subagent
- Parallel-safe: yes | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: standalone SQL, no shared import; gates Batch 4's fixture.
- Tasks: 2 | Depends on: Batch 1 (ordering only)
- Phase: A | Phase review: code-logic (Phase A)

### Task 3.1: Create 0089 migration + spec, register in index — DONE

- Pattern to follow: `0079_lane_outcome_calibration.ts/.spec.ts`

### Task 3.2: Re-check migration head before commit — DONE

- Coordinator step (not executor): `git fetch origin`; inspect
  `git ls-tree --name-only origin/main libs/backend/persistence-sqlite/src/lib/migrations/` and the
  same for `origin/feat/limit-followups`. If 0089 is taken, renumber file names, index entry and
  the spec's `version <= N` filter, and update Batch 4 Task 4.2's `applyMigration(db, N)`.
- Result: both heads still `0088_memory_owner`; `0089` confirmed free immediately before commit.
  No renumbering needed.

## Batch 4: Lane-outcomes schema + store (Component 4, store part) — DONE (commit e1b72a8148)

- Shape: contract
- Estimated weight (tokens): ~25k (6 files, ~92 KB; spec files read by range)
- Actual weight (lane tokens): pending
- Write set (all under `libs/backend/lane-outcomes/src/lib/`): `lane-outcome.schema.ts`,
  `lane-outcome.schema.spec.ts`, `store/sqlite-lane-outcome.store.ts`,
  `store/sqlite-lane-outcome.store.spec.ts`, `write/pipeline.test-support.ts`,
  `write/outcome-write-pipeline.spec.ts`
- Read set: `lane-outcome.schema.ts:95-120`; `sqlite-lane-outcome.store.ts:55-84`;
  `sqlite-lane-outcome.store.spec.ts:35-46,119,146,169`; plan `:228-273`.
- Contract: `limitWindowKind: z.enum(LANE_LIMIT_WINDOW_KINDS).nullable().default(null).catch(null)`;
  `limitResetAt: z.number().int().finite().positive().nullable().default(null).catch(null)`;
  column map `['limitWindowKind','limit_window_kind']`, `['limitResetAt','limit_reset_at']`.
- Verify: `npm run verify -- --related -p @ptah-extension/lane-outcomes` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-outcomes`
- Acceptance: pre-0089 row -> nulls; round-trip of both fields; invalid kind -> null; the 3
  `migrate: true` tests pass.
- Recommended executor: backend-developer subagent
- Parallel-safe: yes (only lane-outcomes files) | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: one project, one rollback unit; depends on the committed migration.
- Tasks: 2 | Depends on: Batches 1, 3
- Phase: A | Phase review: code-logic (Phase A)

### Task 4.1: Schema fields + column map — DONE

- Validation notes: corrupt values coerce to null, never throw. No KV / in-memory store edits (A2).

### Task 4.2: Fixtures — DONE

- Depends on: Task 4.1
- Implementation details: add both columns to CREATE TABLE fixtures and null expectations;
  `applyMigration(db, 89)` on the `migrate === true` branch of `fixture()` alongside 54/64/78/79/85.

## Batch 5: APM live stamping + outcome writer (Components 3 + 4-writer) — DONE (commit 2e904769cf)

- Shape: logic
- Estimated weight (tokens): ~23k (line-ranged reads of a 5063-line service and 7799-line spec)
- Actual weight (lane tokens): pending
- Write set (under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`):
  `agent-process-manager.service.ts`, `agent-process-manager.service.spec.ts`,
  `lane-completion-outcome.ts`, `lane-completion-outcome.spec.ts`
- Read set: APM `:198-204`, `:3580-3595`, `:4289-4381`, `:4505-4531`, `:4657-4667`; APM spec
  `:4545-4620` and `:4902-5945` (pattern only); `limits/lane-limit-classifier.ts:118-128,379-396`;
  `limits/lane-limit-classifier.spec.ts` (pinned fixture strings only);
  `lane-completion-outcome.ts:40-141,167`; `lane-failure-class.ts:28-29`; plan `:203-227,243-248`.
- Contract: `stopResetSource` only when `stopReason === 'usage-limit'`: `'error-derived'` if
  `copilotLimit?.resetsAt ?? limit?.resetsAt` defined, else `'ledger'` if `registeredResets`
  supplied it; `stopWindowKind = laneWindowDescriptor(limit.windowKey, limit.modelScope).kind`
  when usage-limit and `windowKey` defined. Writer: fields only when
  `failureClass === 'usage-limit'` and `info.stopReason === 'usage-limit'`;
  `limitResetAt = info.stopResetAt` only if `stopResetSource === 'error-derived'`.
- Verify: `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime`
- Acceptance: APM spec cases (Claude weekly -> weekly/error-derived; Codex try-again -> reset, no
  kind; ledger-only -> `'ledger'`; OpenCode/Grok -> neither); writer cases (parsed -> persisted;
  ledger -> `limitResetAt` null; non-usage-limit -> both null). Debug log, `recordLaneLimits` and
  ledger write unchanged.
- Recommended executor: backend-developer subagent
- Parallel-safe: yes (cli-agent-runtime only) | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: plan groups 3 + writer (writer reads fields 3 sets; same project). Wave rule: its
  checks wait for Batch 4 (cli-agent-runtime imports lane-outcomes).
- Tasks: 2 | Depends on: Batch 1 (and Batch 4 edits finished before its checks)
- Phase: A (last batch) | Phase review: code-logic on Phase A diff

### Task 5.1: Stamp stopWindowKind / stopResetSource; clear on continuation — DONE

- Plan reference: implementation-plan.md:203-227
- Validation notes: session-mismatch gate; Copilot and non-Claude stay without kind (D4, D10).

### Task 5.2: Writer copies parsed reset + kind — DONE

- Depends on: Task 5.1 (field semantics)
- Validation notes: not in `recordLaneUsageOutcome` (`:167`) or subagent rows.

## Batch 6: Router recent-limit fact and warning (Component 5) — DONE (commit ab889a46e9)

- Shape: logic
- Estimated weight (tokens): ~5.6k
- Actual weight (lane tokens): pending
- Write set (under `libs/backend/lane-routing/src/lib/`): `pipeline/recent-limit.ts`,
  `pipeline/recent-limit.spec.ts`, `ranking/candidate.types.ts`, `brief/warnings.ts`,
  `brief/warnings.spec.ts`
- Read set: `recent-limit.ts:1-66`; `candidate.types.ts:41-52`; `warnings.ts:52-62,82`; plan `:274-292`.
- Contract: `RecentUsageLimit.windowKind?: PlanWindowKind`; `recentLimitOf` copies
  `verdict.windowKind`; detail appends `"<kind> window"`; `near-limit` mapping unchanged.
- Verify: `npm run verify -- --related -p @ptah-extension/lane-routing` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing`
- Acceptance: confirmed-room + parsed reset stop -> `recentLimit` with `resetsAt`/`windowKind`,
  lane `near-limit`; ledger reset -> no `recentLimit`; warnings detail text; header comment
  `:7-10` rewritten to the three-way rule.
- Recommended executor: backend-developer subagent
- Parallel-safe: yes | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: depends only on Batch 2's verdict; disjoint project.
- Tasks: 1 | Depends on: Batch 2
- Phase: B | Phase review: code-logic (Phase B)

### Task 6.1: windowKind on recent-usage-limit fact and card — DONE

## Batch 7: Evidence namespace stop mapping (Component 6) — DONE (commit ba4db52610)

- Shape: logic
- Estimated weight (tokens): ~10.5k
- Actual weight (lane tokens): pending
- Write set (under `libs/backend/vscode-lm-tools/src/lib/code-execution/`):
  `namespace-builders/agent-limit-evidence.ts`, `agent-limit-evidence.types.ts` (directly under
  `code-execution/`), `namespace-builders/agent-namespace.limits.spec.ts`
- Read set: `agent-limit-evidence.ts:86-127,207-265`; `agent-limit-evidence.types.ts:12-35`; plan `:293-308`.
- Contract: `laneStops` spreads `stopWindowKind`/`stopResetSource` only when defined;
  `LaneLocalOutcome` gains `limitWindowKind?`, `limitResetAt?`; `compactOutcome()` copies both.
  No other edit in that file (sibling-branch conflict surface).
- Verify: `npm run verify -- --related -p @ptah-extension/vscode-lm-tools` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools`
- Acceptance: the four spec cases in plan Component 6, including the Blocking-finding regression.
- Recommended executor: backend-developer subagent
- Parallel-safe: no (same project as Batch 8) | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: vscode-lm-tools imports cli-agent-runtime, lane-outcomes, lane-routing, so it runs after Wave 2.
- Tasks: 2 | Depends on: Batches 2, 4, 5, 6
- Phase: B | Phase review: code-logic (Phase B)

### Task 7.0: Sibling-branch check — DONE

- Coordinator step: `git fetch origin`; if `feat/limit-followups` is merged into `origin/main`,
  `git merge origin/main` (never rebase) before the executor starts.
- Result: sibling merged as PR #1688 (`750e650445`); merged clean, no manual conflicts, no
  migration added (0089 stays ours).

### Task 7.1: Stop spread + compactOutcome fields — DONE

- `npm run verify -- --related -p @ptah-extension/vscode-lm-tools` surfaced one pre-existing
  failure in `lane-usage.tool.spec.ts` ("U5/U6 grok with a recent usage-limit failure"),
  confirmed unrelated by re-running it with this batch's changes stashed (still fails
  identically). Guessed at the time that it was Batch 8's concern (`whyOf` not yet aligned) —
  **correction, found while implementing Batch 8**: the real cause is
  `formatAgentList`→`formatPlanLimitsSection(limits)` (no `now` arg; defaults to `Date.now()`),
  outside any batch's write set and unrelated to window-kind/reset parsing. See Batch 8's note
  and `status.md` for the full explanation; left unfixed, out of scope. Narrow jest run on just
  `agent-namespace.limits.spec.ts`: 20/20 passed. Lint+typecheck for
  `@ptah-extension/vscode-lm-tools`: 2/2 tasks passed.

## Batch 8: ptah_lane_usage report and pin warning (Component 7) — DONE (commit a35eef08de)

- Shape: logic
- Estimated weight (tokens): ~24k
- Actual weight (lane tokens): pending
- Write set (under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`):
  `tools/lane-usage.report.ts`, `tools/lane-usage.tool.spec.ts`, `agent-limit.state.ts`,
  `spawn-route-resolver.spec.ts`
- Read set: `lane-usage.report.ts:84,103-143,199-204,242-270,429,480-539,610,738-752`;
  `agent-limit.state.ts:211-221,248-250`; `spawn-route-resolver.ts:298-302,336-338` (read only);
  plan `:310-332`.
- Contract: `wait-until:<iso>` grammar unchanged (D7), `resetsAt` clamped to `>= now`; row gains
  `limitWindowKind?`, carried through `verdictCore`; `whyOf` uses the lowered evidence reset;
  stale comment `agent-limit.state.ts:248-250` replaced; stop listing gains `stopWindowKind`.
- Verify: `npm run verify -- --related -p @ptah-extension/vscode-lm-tools` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools`
- Acceptance: the five spec cases in plan Component 7; `spawn-route-resolver.ts` unchanged.
- Recommended executor: backend-developer subagent
- Parallel-safe: no | Execution mode: sequential
- Fallback order: kimi lane -> subagent other model | Subagent reason: see Execution rules
- Review family: different from implementer
- Rationale: depends on Batch 7's evidence fields; same project.
- Tasks: 2 | Depends on: Batch 7
- Phase: B (last batch) | Phase review: code-logic on Phase B diff

### Task 8.1: Report window kind, clamp wait-until, align why — DONE

- `whyOf`'s R3 alignment excludes `rawBlock.kind === 'recent-failure'`: the recent-failure
  block's own `resetsAt` is intentionally `undefined` on an estimated reset (shown via its
  dedicated "retry estimated after..." suffix instead), and lowering it there regressed an
  existing grok test before this guard was added.
- **Correction (parent flagged this; confirmed by running the failing tests against `main`
  itself):** the earlier note here calling the grok/cursor `lane-usage.tool.spec.ts` and
  `agent-limit.formatter.spec.ts` failures "pre-existing, unrelated to this batch" was **wrong**.
  `main` passes the identical call with the identical real wall-clock `now` (verified via a
  throwaway `git worktree add -d main-verify-tmp main`, removed after). The real cause: Batch 2's
  `currentLaneLimitVerdict` D5 re-read (`lane-limit-evidence.ts:435-440`) added a genuinely new
  elapsed-time expiry check on the `resetEstimated` branch
  (`verdict.lastUsageLimitAt + RECENT_FAILURE_BLOCK_MS <= now`) that did not exist on `main`;
  `formatAgentList` has no `now` parameter of its own and always defaults to real `Date.now()`,
  so these 3 tests (which call it with a fixed historical fixture `NOW` elsewhere but not at that
  one call site) now expire for real as wall-clock time passes the fixture date, whereas on
  `main` the expiry check simply didn't exist yet. Fixed in `lane-usage.tool.spec.ts` and
  `agent-limit.formatter.spec.ts` by pinning `jest.spyOn(Date, 'now').mockReturnValue(NOW)`
  around each `formatAgentList(...)` call (restored immediately after); both files now pass in
  full (42/42, 73/73). Still out of scope and still genuinely environmental, confirmed
  unaffected by any file in this task: one `mcp-response-formatter.spec.ts` Jest-worker OOM
  (passes 175/175 with `NODE_OPTIONS=--max-old-space-size=6144`, so it's low free system memory,
  not a code error) and one `code-namespace.nav.spec.ts` Windows `EPERM` creating a symlink
  (requires an OS privilege this sandbox doesn't have).

### Task 8.2: agent-limit.state comment + pin spec — DONE

## Phase B review, round 1 — REVISE, fixed (commit pending)

Lane `070d8061-984d-4267-b43c-ff8e62bbd9c2` (antigravity/gemini-4-neon-high, code-logic-reviewer,
reviewing the combined diff of commits `ab889a46e9`/`ba4db52610`/`a35eef08de`) returned
**VERDICT REVISE**, written to `phase-b-review.md`: 2 Moderate + 2 Minor.
- Moderate 1 — `laneEntry()`'s `limitWindowKind: poolReset?.windowKind ?? evidence?.lane.windowKind`
  (`lane-usage.report.ts:638`) fell through to a *different, worse* pool's `windowKind` whenever
  the earliest-resetting pool's own `windowKind` was `undefined`. Fixed: branch on whether
  `poolReset` itself supplied the reset (`poolReset !== undefined ? poolReset.windowKind : ...`)
  instead of `??`. Added 2 regression tests (both pools at-limit with different resets/kinds;
  earliest pool with no kind of its own, proving no fallthrough).
- Moderate 2 — `whyOf()`'s R3 alignment predicate (`:259-266`) only replaced
  `rawBlock.resetsAt` when it was still in the future but *later* than the parsed reset, missing
  R3's exact predicate (`lane-limit-evidence.ts:306-323`), which also replaces an elapsed
  (`<= now`) or non-finite engine `resetsAt`. Fixed: matched R3's predicate exactly. Added a
  regression test (an engine `at-limit` window whose own `resetsAt` already elapsed but is kept
  active by a future `exhaustion.resetsAt`, paired with an earlier parsed local reset).
- Minor 3 — the new `spawn-route-resolver.spec.ts` pin test mocked `rankForSpawn` directly to
  `'chosen'`, so its title overstated what it checks. Reworded the title/comment to state plainly
  that it verifies the resolver seam only (the R21.1 ranking invariant itself is covered by
  `recent-limit.spec.ts` and the sibling `ranked-lower` case). Also added one more
  `lane-usage.tool.spec.ts` case for the previously-untested estimated-reset-with-windowKind
  branch of `whyOf`'s `recent-failure` exclusion.
- Minor 4 — `LaneBlock`'s JSDoc (`agent-limit.state.ts:138-146`) still described only the old
  unmeasured-engine case; updated to name the three-way R21.1 rule, matching `laneBlock()`'s own
  already-updated comment.

Verify after the fixes: `lane-usage.tool.spec.ts` 45/45, `spawn-route-resolver.spec.ts` 40/40,
full `vscode-lm-tools` `--related` 2476/2505 passed (the only 2 non-passing are the same already
-diagnosed environmental OOM and Windows EPERM, not new); lint+typecheck for
`@ptah-extension/vscode-lm-tools` 2/2 green (`.ptah/tmp/phase-b-fix-related.log`,
`.ptah/tmp/phase-b-fix-lint-typecheck.log`). Round-2 re-review not yet requested.

## Batch 9: Docs (Component 8 + ptah-tools line) — DONE (commit 1799ec5325)

- Shape: docs
- Estimated weight (tokens): ~2k
- Actual weight (lane tokens): pending
- Write set: `.ptah/specs/TASK_2026_2404_442d/task-description.md` (R21.1, `:597-601`),
  `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md` (`:38`, one sentence)
- Read set: those two ranges; plan Component 2 three-way rule (`:198-202`) and D7.
- Verify: review only (no ptah-docs build; manifest not affected).
- Acceptance: R21.1 carries the three-way rule and a pointer to TASK_2026_2408_b61a; ptah-tools
  names the optional `limitWindowKind` without changing the `wait-until:<time>` grammar.
- Recommended executor: technical-content-writer subagent (or the Batch 2 backend-developer)
- Parallel-safe: yes | Execution mode: sequential
- Subagent reason: see Execution rules | Review family: none (docs phase)
- Tasks: 1 | Depends on: Batch 1 (field names only)
- Phase: C | Phase review: none — docs only

### Task 9.1: R21.1 text + ptah-tools sentence — DONE

## Batch 10: Cross-component regression (senior-tester) — DONE (no code changes, audit only)

- Shape: test
- Estimated weight (tokens): ~8k (reads spec names and plan Quality requirements `:359-374`)
- Actual weight (lane tokens): pending
- Write set: only spec files already in Batches 2-8 write sets, and only for gaps found against
  plan "Architecture-level quality requirements" (no production code).
- Verify (coordinator, separately):
  `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/persistence-sqlite,@ptah-extension/lane-outcomes,@ptah-extension/cli-agent-runtime,@ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools`
  then `npm run verify -- -t lint,typecheck -p <same six>,ptah-electron` (shared changed;
  Electron first).
- Acceptance: each functional quality requirement maps to a passing spec case; header reports
  the requested project count; no workspace-wide run.
- Recommended executor: senior-tester subagent
- Parallel-safe: no | Execution mode: sequential
- Subagent reason: see Execution rules | Review family: none (tests only)
- Tasks: 1 | Depends on: Batches 2-9
- Phase: D | Phase review: none — tests only

### Task 10.1: Map quality requirements to specs; fill gaps — DONE

Audited every "Architecture-level quality requirements" item (plan `:359-374`) against existing
spec cases; all 5 functional requirements and the testability requirement are already covered,
no gaps found, so no new spec files were needed:
- R1/R2 (confirmed-room/near-limit + fresh parsed-reset → at-limit/recent-failure):
  `lane-limit-evidence.spec.ts` (R1/R2 cases), `agent-namespace.limits.spec.ts` (finding-7 case
  added in Batch 7), `lane-usage.tool.spec.ts` (finding-7 case added in Batch 8).
- R3/R4 (at-limit engine keeps basis, only resetsAt may be lowered):
  `lane-limit-evidence.spec.ts` (R3/R4 cases), `lane-usage.tool.spec.ts` (review-round-2
  finding-3 case added in Batch 8).
- R5 (unknown engine, evidence-decided): `lane-limit-evidence.spec.ts` (R5 case).
- D1-D10 parsing rules: covered per-provider in the respective parser specs (Batches 1-2),
  D10 Copilot `rate-limit` + exact-boundary left as an accepted gap (Phase A review round 1
  finding 4, explicitly accepted as skippable in round 2).
- Persistence round-trip + backward-compat (missing/null limit fields):
  `lane-outcome.schema.spec.ts` ("decodes missing limit fields as null").
- Router/warning-card window-kind carry: `recent-limit.spec.ts`, `warnings.spec.ts`.
- Wait-until never before `now`, window kind named, pool resets: `lane-usage.tool.spec.ts`
  (4 cases added in Batch 8).
- Pin to a confirmed-room+parsed-reset lane still spawns: `spawn-route-resolver.spec.ts`
  (case added in Batch 8).

Verify command 1 (`--related`, 6 projects), first run: 5 succeeded, 4 cached, 1 failed — the
`formatAgentList`/`formatPlanLimitsSection` clock bug flagged in Batch 7/8's notes. **That "pre-
existing, out-of-scope" call was wrong** (parent flagged it): confirmed by running the identical
call against `main` (passes there, since Batch 2's D5 re-read elapsed-time expiry is new on this
branch). Fixed in the Phase B review round-1 fix commit (`a2964a76e8`, clock-pinned tests) and
then properly in `1f389ecce9` (`fix(vscode-lm-tools): pass now to plan-limits formatter`) per the
parent's decision: `formatAgentList` now takes an optional `now` (default `Date.now()`, so
production callers are unaffected) threaded to `formatLimitStatusLines`/
`formatPlanLimitsSection`/`formatAlternatives`. Re-ran after both fix commits: `--related` for
the same 6 projects is 5/6 succeeded (cache hit on the one already-diagnosed `vscode-lm-tools`
failure, now reduced to only the 2 genuinely environmental cases below — the 3 clock-dependent
tests pass).

Verify command 2 (`lint,typecheck`, 6 projects + `ptah-electron`), re-run after both fix commits:
13/14 succeeded; the 1 failure is still `ptah-electron:typecheck` — a Node OOM ("JavaScript heap
out of memory") during `tsc --noEmit`, not a type error. Confirmed environmental, not a
regression, both before and after the fix commits: (a) this branch has zero commits and zero
diff under `apps/ptah-electron` (`git log`/`git diff --stat main..HEAD -- apps/ptah-electron`
both empty; `mcp-response-formatter.ts` is not imported by `ptah-electron`'s own typecheck
project in a way that changed its error count — 0 errors both times); (b) rerunning the identical
`tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` with
`NODE_OPTIONS=--max-old-space-size=6144` (more heap headroom, no other change) completes with
exit 0 and zero errors, both before and after; (c) `node scripts/verify.mjs --status` showed only
5.0 GB free at the time, matching the "near heap limit" V8 auto-sizing crash signature rather
than a code-size change. Left unfixed (raising Node heap limits workspace-wide is out of scope
for this task); flagged here for whoever owns CI/dev-machine memory headroom for
`ptah-electron`'s typecheck. Also still present, also environmental, also unaffected by the fix
commits: one `mcp-response-formatter.spec.ts` Jest-worker OOM (175/175 pass with
`NODE_OPTIONS=--max-old-space-size=6144`) and one `code-namespace.nav.spec.ts` Windows `EPERM`
creating a symlink.

## Batch verification (applies to every batch)

- Every listed artifact exists on disk and holds real code (no TODO/stub/placeholder).
- Both scoped Verify commands pass; output tailed from `.ptah/tmp/<batch>.log`.
- No per-batch review; the phase code-logic review covers the combined phase diff.
- The edge cases mapped to the batch's tasks are addressed.
