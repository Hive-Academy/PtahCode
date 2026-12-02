# Implementation Plan - TASK_2026_2383_9d2e

Review run-detail pane redesign plus three optional contract fields: G1 (GitHub status sync),
G2 (models each lane actually ran), G3 (stage stop cause and reset time).

## Inputs and constraints

- Requirements used: `context.md`, `decisions.md` (O1-O14), `task-description.md` (Req 1-7, data
  matrix, D1-D7), `task-description-review.md` (round-1 residue: Req 3.3 wording), `design-spec.md`
  (sections 1-13), `prototype/README.md`, `parity-inventory.md` (52 rows), `status.md`.
- Corrections applied: orchestrator reduced scope (O11-O13): no checkpoint-JSON read for
  triage/verification; shared UI selectors taken from `design-spec.md` section 4 as written (Gate 1.7
  checks them); Req 3.3 residue settled here (Decision AD6).
- Design handoff used: `design-spec.md` sections 4, 5, 10, 13. Component names are used verbatim.
- Missing decision-critical input: none. Skills: `angular-developer` loaded by the predecessor;
  `angular-frontend-patterns` and `nx-workspace-architect` are not in the host catalogue (absent,
  optional; no step depends on them).
- Constraints: Electron first; renderer lives in `libs/frontend/review-runs-ui` and is hosted by
  `apps/ptah-extension-webview`. No DB migration (D7). No pipeline behaviour change. Lanes run only
  focused checks (see handoff).

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| `StageRecordSchema` is `.strict()`; optional fields use `.nullable().optional()` | `libs/backend/review-contracts/src/lib/review-run.schema.ts:60-76` | New stage fields must be declared there and be `.optional()` so old payloads still parse |
| `ReviewRunSchema` is `.strict()`, optional fields pattern | `review-run.schema.ts:79-106` | `statusSync` added as `.nullable().optional()` |
| `ReviewModelIdSchema`; `REVIEW_STAGE_USAGE_RUNS_MAX = 16` | `review-contracts/src/lib/review-lanes.schema.ts:19`; `review-usage.schema.ts:4` | Bounds for `ranModels` |
| RPC schemas reuse `ReviewRunSchema` for both read RPCs | `review-contracts/src/lib/review-rpc.schema.ts:71` (`listRuns.runs`), `:84` (`getRun`) | Contract change reaches both RPCs with no RPC edit |
| RPC handler re-parses with `ReviewRpcSchemas[...].result.parse(await this.query...)` | `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:316-330` | Pass-through: no handler edit; no `apps/ptah-electron` edit |
| Renderer store parses with the same result schema | `libs/frontend/review-runs-ui/src/lib/review-runs.store.ts:164-166, 201-203` | New fields arrive typed in the renderer; no store edit |
| `mapRun` builds every `ReviewRun`, called by `listRuns` and `getRun`; ends in `ReviewRunSchema.parse` | `libs/backend/review-core/src/lib/persistence/review-query.repository.ts:51-97, 122, 129-133` | Single mapping seam for G1-G3; a malformed new field would fail the whole list, so mappers must be total |
| Stage mapping: raw `error_summary` available, then masked to `'Review stage failed'` for non-lens stages | `review-query.repository.ts:67-81` (mask at `:79`) | Classify cause from the raw summary BEFORE masking; only the enum crosses for masked stages |
| Lane runs read per `<stage>#<ordinal>`; `usageOf(lane?.runs)` | `review-query.repository.ts:57, 70-71` | `ranModels` derived from the same `lane.runs` — no new query |
| `readStageLaneRecords(db, attemptId)` module-function pattern taking the db | `review-core/src/lib/persistence/review-stage-lane-record.ts:131-143` | Precedent for a `readReviewStatusSync(db, attemptId)` module |
| Stored lane run has `model` (null when pending/unknown) | `review-core/src/lib/lanes/review-lane-usage.ts:14, 22-24` | `ranModels` = distinct non-null models in stored order |
| `redact` helper in the query repository | `review-query.repository.ts:39-42` | Apply to status-sync error text before it crosses |
| Reset parsing with `now`/cooldown fallback | `review-core/src/lib/lanes/review-lane-selection.ts:26-34` | Extract a pure `parseStopResetIso(reason)` reused by both |
| Lane runner reason construction: `aborted`/`deadline`; precise pass-through `output-missing`, `output-invalid:`, `status-failed:`, `timeout`, `cancelled`; `source-mutated`; else `lane-failed: <lane>; <name>; <message>` | `review-core/src/lib/lanes/review-lane.runner.ts:231-238`; other literals per predecessor: `:159, :165-232` (deadline), `:167` `lane-settings-unavailable` (`review-lane-attempt.ts:27`), `:173` `no-confirmed-room`, `:178` admission reasons (`review-lane-admission.service.ts:19, 34-38`), `:211/:214` `output-missing`, `:224` `output-invalid: <detail>` | Classifier input domain (table in Component 2) |
| Gateway literals: `'Review lane is at its limit'` (spawn), `'Review lane unavailable'`, `'Review lane cancelled'`, poll `'cancelled'`, `'timeout'` (15-min deadline), `'status-failed: missing agent'`, `` `status-failed: ${usage-limit|auth}${' (resets at <ISO>)'}` ``, `'status-failed: usage-limit'` (quota), `'status-failed: no-deliverable'` | `apps/ptah-electron/src/services/review/review-lane-gateway.ts:189, 191, 193, 207, 267, 271-277, 282, 284-287, 291, 302` | Rows of the G3 test table |
| Lens partial summary `'Ran without a limit check; ' + reason`; completed-unknown `'Ran without a limit check'` | `libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:109-111` (predecessor) | Classifier strips the prefix and sets `limitCheckSkipped` |
| Non-lens stages: lane-partial saved as `completed` with no error; error only for `lane-settings-unavailable` or a thrown error | `review-core/src/lib/review-orchestrator.service.ts:376-412` (predecessor) | G3 on triage/verification covers only those cases (Follow-up F1) |
| `sanitizeReviewFailureMessage` replaces tokens, auth headers, key=value secrets, slash paths, injection phrases, whitespace; slices 300 | `review-core/src/lib/review-failure-sanitizer.ts:1-9` | ISO timestamps contain no `/`, so `(resets at 2026-12-02T18:00:00.000Z)` survives (Verified by reading the regexes) |
| Status sync record shape; no error-code column | `review-core/src/lib/persistence/review-repository.interface.ts:33-44`; row zod `sqlite-review.repository.ts:30-37`; table `persistence-sqlite/src/lib/migrations/0074_review_status_sync.ts:3` keyed by `attempt_id` (`sqlite-review.repository.ts:48, 65`) | One row per attempt; `kind` must be derived from `error_summary` (no migration) |
| Coordinator writes `errorSummary`: `'Superseded attempt'` (`syncPending:false`), held block summary, `null` on success, `sanitize(error.message)` on failure | `review-core/src/lib/status/review-status-coordinator.service.ts:128, 137-138, 153-154, 160, 174-175` | Kind classifier keys on these literals |
| Status-port error messages are fixed literals per code | `libs/backend/review-github/src/lib/github-review-status.adapter.ts:37` (`missing-token` "GitHub bot token is unavailable"), `:48` (`authentication` "GitHub bot authentication failed"), `:56` (`rate-limit` "GitHub requests are deferred"), `:58-59` (`permission` "GitHub bot token cannot access commit statuses. …"), `:60` (`http` "GitHub returned HTTP n"), `:67` (`timeout` "GitHub status request timed out"), `:68` (`http` "GitHub status request failed") | Exact-prefix classification is deterministic, not heuristic |
| Dry runs never write status rows | `review-status-coordinator.service.ts:42, 47` | Absent row = `statusSync` omitted (design 5.4 "absent") |
| Renderer files to change | `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts`, `review-runs-page.component.ts`, `review-stage-lane.ts`, `review-usage-format.ts` (unchanged) | Split per design-spec 13 |

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| AD1 | G1 `kind` derived at read time from `error_summary` by exact prefix match on the status-adapter literals; no migration | add `error_code` column (migration) / derive from text / omit kind | messages are fixed per code (`github-review-status.adapter.ts:37-68`); coordinator persists `sanitize(message)` (`:160`) and the sanitizer leaves these literals intact; D7 prefers no migration | yes — a later column can replace the classifier behind the same contract |
| AD2 | Add `superseded` to the G1 kind enum | map to `other` / hide error / new kind | `'Superseded attempt'` is persisted with `syncPending:false` (`coordinator :128`), which design 5.4 would render as "could not be written" — misleading. Renderer shows `tone="info"` "A newer attempt owns the GitHub status." | yes. **Deviation from design-spec 5.4 (4 kinds)**: design positions = 4 kinds; resolution = 5th kind with info presentation; artifact to change = design-spec 5.4 note only |
| AD3 | G3 classifier lives in review-core and runs on the raw `error_summary` inside `mapRun` before masking | renderer regex on `error` / backend classifier | non-lens text is masked at `review-query.repository.ts:79`, so only the backend sees it; legacy rows get causes too (design Q2) | yes |
| AD4 | Triage/verification G3 only where `error_summary` exists today | read checkpoint JSON / change pipeline / error_summary only | orchestrator decision O12; `review-orchestrator.service.ts:376-412` | yes — Follow-up F1 |
| AD5 | Each new field is mapped by a total function: invalid or unparsable input yields `undefined` (field omitted), never a throw | parse strictly / total mappers | `ReviewRunSchema.parse` in `mapRun` (`:86`) throws and `listRuns` maps every row (`:122`): one bad row would blank the run list | yes |
| AD7 | `aborted`, `cancelled`, `Review lane cancelled`, `lane-settings-unavailable`, admission `budget` / `review-capacity` / `operator-reserve` map as in the G3 table (cancel -> `other`; capacity/budget/reserve -> `no-room`) | new enum values / map to existing | design 5.1 enum is closed; these are rare and the `other` row keeps the sanitized text visible for lens stages | yes |
| AD6 | Req 3.3 residue (model wording) | see rule | `ranModels` order = stored run order (`review-stage-lane-record.ts:131-143`) | yes |

AD6 rule (pure function `stageModelNote(stage)` in `review-stage-lane.ts`):

1. `ranModels` absent or empty -> no note.
2. `model` (requested) null, `ranModels` = [Y] -> info note "Lane default ran Y" (Req 3.3; the lane line shows only the requested default, never the ran model; parity rows 31-33 unchanged, the note is additive).
3. `model` null, `ranModels` = [Y, Z, ...] (2+) -> info note "Lane default ran Y, Z" in run order.
4. `model` = X, `ranModels` = [Y] with Y != X -> "Model substituted": "Requested X, ran Y." (design 5.1).
5. `model` = X, `ranModels` contains X and others {Y, ...} -> info note "Also ran Y" (others, run order). Not a substitution.
6. `model` = X, `ranModels` has 2+ entries, none = X -> "Model substituted": "Requested X, ran Y, Z."
7. `model` = X, `ranModels` = [X] -> no note.

## Architecture decision

- Chosen approach: extend `review-contracts` with three optional fields; compute them in review-core's
  `mapRun` through three small pure modules (stop-cause classifier, status-sync reader+classifier,
  ran-models derivation inline); split the renderer detail pane into the design-spec 13 components,
  each driven by pure view-model functions.
- Rationale: one mapping seam (`mapRun`) feeds both RPCs; the handler and store already pass the
  schema through, so no host app changes; masked text never crosses (Req trust boundary).
- Rejected alternatives: (a) renderer-side regex on `stage.error` — cannot see masked non-lens text,
  and spreads backend reason grammar into the UI; (b) migration adding `error_code` — D7, and the
  literals are already deterministic; (c) checkpoint JSON for triage — orchestrator O12.
- Assumptions:
  - A1: `ReviewLaneSpawnError.from(error, …)` keeps the original message, so a spawn refusal arrives in
    the runner as `lane-failed: <lane>; <name>; Review lane is at its limit`. Check: read
    `ReviewLaneSpawnError.from` in `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:33-48`.
    VERIFIED TRUE at Gate 2 (message and name preserved, `:39-40`); no adjustment needed.
  - A2: every stored lane-run `model` passes `ReviewModelIdSchema`. Check: mapper uses `safeParse`
    and drops failures, so the assumption only affects completeness, not correctness.
  - A3: `retry_at` column is epoch ms (as `sqlite-review.repository.ts:36, 70` shows via `iso`/`ms`).
- Effect on existing code: `mapRun` gains three field computations; `reviewLaneStopResetAt` delegates
  to the extracted parser (behaviour unchanged); `review-run-detail.component.ts` is rewritten as a
  thin shell; page gets tier signals and a 1920 cap. Nothing removed (parity: no removals).

## Component specifications

### 1. Review contracts (G1/G2/G3 types)

- Purpose: declare the three optional fields.
- Responsibilities: zod schemas, inferred types, index exports, contract specs.
- Exact definitions (in `review-run.schema.ts`, above `StageRecordSchema`):

```ts
export const ReviewStageStopCauseSchema = z.enum([
  'usage-limit', 'auth', 'timeout', 'deadline', 'no-room',
  'output-missing', 'output-invalid', 'source-mutated', 'lane-failed', 'other',
]);
export type ReviewStageStopCause = z.infer<typeof ReviewStageStopCauseSchema>;

/** Why a stage stopped; absent when nothing was recorded. cause null = completed with a note only. */
export const ReviewStageStopSchema = z.object({
  cause: ReviewStageStopCauseSchema.nullable(),
  resetAt: z.string().datetime().nullable(),
  limitCheckSkipped: z.boolean(),
}).strict();
export type ReviewStageStop = z.infer<typeof ReviewStageStopSchema>;

export const ReviewStatusSyncStateSchema = z.enum(['pending', 'success', 'failure', 'error']);
export const ReviewStatusSyncKindSchema = z.enum(['auth', 'rate-limit', 'timeout', 'superseded', 'other']);
export const ReviewStatusSyncSchema = z.object({
  state: ReviewStatusSyncStateSchema,
  description: z.string().max(500),
  syncedState: ReviewStatusSyncStateSchema.nullable(),
  pending: z.boolean(),
  retryAt: z.string().datetime().nullable(),
  error: z.string().max(300).nullable(),
  kind: ReviewStatusSyncKindSchema.nullable(),
}).strict();
export type ReviewStatusSync = z.infer<typeof ReviewStatusSyncSchema>;
```

  Added to `StageRecordSchema`: `stop: ReviewStageStopSchema.nullable().optional(),`
  `ranModels: z.array(ReviewModelIdSchema).max(REVIEW_STAGE_USAGE_RUNS_MAX).nullable().optional(),`.
  Added to `ReviewRunSchema`: `statusSync: ReviewStatusSyncSchema.nullable().optional(),`.
- Verified contracts: `review-run.schema.ts:60-107`; `review-rpc.schema.ts:71, 84`.
- Dependencies: zod, existing contract modules only (no new imports beyond `REVIEW_STAGE_USAGE_RUNS_MAX`
  if not already imported — check the file's import block).
- Integration points: review-core `mapRun`; renderer via `ReviewRun`/`StageRecord` types.
- Failure behaviour: old payloads without the fields parse (optional); strict objects reject unknown keys.
- Quality: no secrets in the contract; `error` bounded 300 (sanitizer cap).
- Verification seam: `review-contracts.spec.ts` — parse with each field present/absent/null; reject
  unknown cause, unknown kind, extra keys in `stop`/`statusSync`, 17 `ranModels`.
- Files: MODIFY `libs/backend/review-contracts/src/lib/review-run.schema.ts`,
  `libs/backend/review-contracts/src/index.ts` (export new schemas/types if the index lists names
  explicitly), `libs/backend/review-contracts/src/lib/review-contracts.spec.ts`.

### 2. Stop-cause classifier (G3, review-core, pure)

- Purpose: map one raw stage `error_summary` to `ReviewStageStop | undefined`.
- Responsibilities: `classifyReviewStageStop(summary: string | null): ReviewStageStop | undefined`
  and `parseStopResetIso(reason: string): string | null` (regex from `review-lane-selection.ts:27-30`
  minus `now`/cooldown; returns the ISO only when `new Date(x).toISOString() === x`).
  `reviewLaneStopResetAt` is refactored to call `parseStopResetIso` (no behaviour change; existing
  `review-lane-selection.spec.ts` must stay green).
- Algorithm: null -> undefined. Strip a leading `Ran without a limit check` (exact) or
  `Ran without a limit check; ` and set `limitCheckSkipped`. Empty remainder -> `{cause:null, resetAt:null, limitCheckSkipped:true}`.
  Otherwise match the remainder against the table, first match wins.
- Test-case table (spec must cover every row):

| Input (after prefix strip) | Source | cause | resetAt |
| --- | --- | --- | --- |
| `status-failed: usage-limit (resets at 2026-12-02T18:00:00.000Z)` | gateway `:284-287` | usage-limit | ISO |
| `status-failed: usage-limit` | gateway `:287` no reset, `:291` quota | usage-limit | null |
| `status-failed: auth (resets at <ISO>)` / `status-failed: auth` | gateway `:284-287` | auth | ISO / null |
| `status-failed: usage-limit (resets at not-a-date)` | malformed | usage-limit | null |
| `status-failed: no-deliverable` | gateway `:302` | output-missing | null |
| `status-failed: missing agent` | gateway `:282` | lane-failed | null |
| `status-failed: <anything else>` | future gateway text | lane-failed | null |
| `timeout` | gateway `:277` (15-min poll deadline) | timeout | null |
| `cancelled` | gateway `:274` | other | null |
| `aborted` | runner `:159, :232` | other | null |
| `deadline` | runner `:165-232`, admission `:178` | deadline | null |
| `no-confirmed-room` | runner `:173` | no-room | null |
| `budget` / `review-capacity` / `operator-reserve` | admission `review-lane-admission.service.ts:34-38` | no-room | null |
| `lane-settings-unavailable` | `review-lane-attempt.ts:27` | other | null |
| `output-missing` | runner `:211, :214` | output-missing | null |
| `output-invalid: <detail>` | runner `:224` | output-invalid | null |
| `source-mutated` | runner `:236` | source-mutated | null |
| `lane-failed: <lane>; Error; Review lane is at its limit` | gateway `:193` via runner `:238` (A1) | usage-limit | null |
| `lane-failed: <lane>; Error; Review lane unavailable` | gateway `:191` | lane-failed | null |
| `lane-failed: <lane>; Error; Review lane cancelled` | gateway `:189, :207, :267` | other | null |
| `lane-failed: <anything else>` | runner `:238` | lane-failed | null |
| `Ran without a limit check` | lens `:110-111` completed | null (note only, `limitCheckSkipped:true`) | null |
| `Ran without a limit check; status-failed: usage-limit (resets at <ISO>)` | lens `:109` | usage-limit, `limitCheckSkipped:true` | ISO |
| `Review lane failed` / any other text (thrown error, non-lens `:409`) | orchestrator | other | null |

- Dependencies: `ReviewStageStop` type from review-contracts (allowed: review-core already imports it).
- Integration: called by Component 4 per stage row.
- Failure behaviour: total — never throws; unknown text -> `other`.
- Verification seam: `review-stop-cause.spec.ts` (table-driven `it.each`) and existing
  `review-lane-selection.spec.ts`.
- Files: CREATE `libs/backend/review-core/src/lib/lanes/review-stop-cause.ts`,
  `libs/backend/review-core/src/lib/lanes/review-stop-cause.spec.ts`; MODIFY
  `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts`.

### 3. Status-sync reader and kind classifier (G1, review-core)

- Purpose: read the `review_status_sync` row of an attempt and map it to `ReviewStatusSync | undefined`.
- Responsibilities: `readReviewStatusSync(db, attemptId)` (pattern of `readStageLaneRecords`), row zod
  parse (reuse shape of `sqlite-review.repository.ts:30-32` — copy the row schema locally or export
  the existing one; prefer exporting `statusRow` + `mapStatus` from `sqlite-review.repository.ts` to
  avoid a second definition), and pure `classifyStatusSyncKind(summary: string | null): ReviewStatusSyncKind | null`:
  null -> null; `Superseded attempt` -> superseded; prefix `GitHub bot authentication failed`,
  `GitHub bot token is unavailable`, `GitHub bot token cannot access` -> auth; `GitHub requests are deferred`
  -> rate-limit; `GitHub status request timed out` -> timeout; else other.
- Mapping: `{ state, description, syncedState: enum.safeParse(synced_state) or null, pending: sync_pending===1,
  retryAt: iso(retry_at), error: summary === null ? null : redact(summary).slice(0,300), kind }`; whole
  result `ReviewStatusSyncSchema.safeParse` -> undefined on failure (AD5).
- Dependencies: SQLite connection already held by `ReviewQueryRepository` (`:49`); parameterised
  `SELECT … WHERE attempt_id = ?`.
- Failure behaviour: missing row -> undefined (absent state); bad row -> undefined (no throw).
- Verification seam: `review-status-sync-read.spec.ts` for the classifier (every literal above,
  plus `GitHub returned HTTP 500` -> other) and the mapper (pending/written/retrying/failed rows).
- Files: CREATE `libs/backend/review-core/src/lib/persistence/review-status-sync-read.ts`,
  `libs/backend/review-core/src/lib/persistence/review-status-sync-read.spec.ts`; MODIFY (export only)
  `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts` if `mapStatus` is reused.

### 4. Query mapping (review-core `mapRun`)

- Purpose: attach `stop`, `ranModels`, `statusSync` to each mapped run.
- Responsibilities: per stage, `stop = classifyReviewStageStop(stage.error_summary)` computed from the
  raw summary before the `:79` mask (masked stages carry only `cause`/`resetAt`/`limitCheckSkipped`);
  `ranModels` = distinct non-null `lane.runs[].model` in stored order, filtered by
  `ReviewModelIdSchema.safeParse`, capped 16, omitted when empty; `statusSync =
  readReviewStatusSync(db, row.attempt_id)`, spread only when defined (keeps old payload shape).
- Verified entry points: `review-query.repository.ts:51-97`.
- Failure behaviour: AD5; no new throw paths.
- Quality: one extra point query per run (indexed primary key `attempt_id`); list is capped at 100.
- Verification seam: `review-query.repository.spec.ts` — lens stage with usage-limit reset; verification
  stage with `lane-settings-unavailable` keeps `error: 'Review stage failed'` and gets `stop.cause:'other'`
  (raw text absent); two runs with models [A, B, A, null] -> `ranModels [A, B]`; status row present /
  absent; `ReviewRunSchema.parse(result)` round trip (existing pattern `:235, :332`).
- Files: MODIFY `libs/backend/review-core/src/lib/persistence/review-query.repository.ts`,
  `libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts`.

### 5. Renderer pure view-models

- Purpose: all logic out of templates, unit-tested.
- Responsibilities and files:
  - `detail/review-cause-presentation.ts`: cause -> {label, icon, tone, detail} (design 5.1 table);
    `groupCauses(run)` -> rows grouped by (cause, resetAt) in the 5.3 order with lane lists, notes
    (limit check skipped, model notes from AD6); fallback `other` + sanitized `error` when `stop` absent
    (lens only — non-lens `error` is already masked text); raw text shown only for lane-failed /
    output-invalid (160 chars) / other. Status-sync `kind` labels (5.4 plus AD2 superseded copy).
  - `detail/review-failure-labels.ts`: failure code labels and stage labels (design 5.2).
  - `detail/review-run-metrics.ts`: duration, outcome counts, lens count, donut segments, meter rows
    (shared max, unknown handling per design 7).
  - `components/review-pane-tier.ts`: viewport signals `hasLeading`, `listWidth` (design 3.2, DS1).
  - MODIFY `components/review-stage-lane.ts`: add `stageModelNote(stage)` (AD6).
- Failure behaviour: every function total over optional fields (absent -> unknown copy, never throw).
- Verification seam: specs next to each file (`*.spec.ts`), plus `review-stage-lane.spec.ts` cases for
  AD6 rows 1-7.
- Files: CREATE under `libs/frontend/review-runs-ui/src/lib/components/`: `detail/review-cause-presentation.ts`
  (+ `.spec.ts`), `detail/review-failure-labels.ts`, `detail/review-run-metrics.ts` (+ `.spec.ts`),
  `review-pane-tier.ts`; MODIFY `review-stage-lane.ts`, `review-stage-lane.spec.ts`.

### 6. Renderer detail components (thin, OnPush, signal inputs)

- Purpose: render design-spec 3-7 from the view-models.
- Components (names verbatim from design-spec 13): `review-run-header`, `review-failure-callout`,
  `review-cause-summary`, `review-status-sync`, `review-run-summary` (+ `review-run-charts` if it
  exceeds 120 lines), `review-stage-card`, `review-lane-card`; `review-run-detail` rewritten as the
  thin shell (region, Escape, focus, confirm dialog, loading/error/ready switch).
- Contracts: inputs are `ReviewRun`/`StageRecord` or view-model rows; outputs only on header (rerun,
  back) re-emitted by the shell to keep the page's existing bindings (parity 51).
- Status sync: `review-status-sync` renders nothing when `run.statusSync` absent; states per 5.4;
  `superseded` -> `tone="info"` compact.
- Triage/verification: cause chip only from `stop`; no raw text (trust boundary).
- Existing `data-testid`s kept; new ones per design 13.
- Failure behaviour: loading/error/empty per design 6; unknown values render the "—"/unknown copy.
- Quality: accessibility per design 8 (SR text "{label}. {detail}", colour never sole cue,
  `live="assertive"` only on run failure); no per-item timers — `ptah-countdown` only on usage-limit
  rows with a future reset (bounded by the stage count, ≤16, `review-run.schema.ts:102`).
- Verification seam: `review-run-detail.component.spec.ts` (existing RD cases), new specs for
  `review-cause-summary` and `review-status-sync`; `typecheck-templates`.
- Files: CREATE `libs/frontend/review-runs-ui/src/lib/components/detail/{review-run-header,
  review-failure-callout, review-cause-summary, review-status-sync, review-run-summary,
  review-stage-card, review-lane-card}.component.ts` (+ optional `review-run-charts.component.ts`),
  `detail/review-cause-summary.component.spec.ts`, `detail/review-status-sync.component.spec.ts`;
  REWRITE `components/review-run-detail.component.ts`; MODIFY
  `components/review-run-detail.component.spec.ts`, `components/review-failure-display.spec.ts`
  (point at `review-failure-labels.ts` if it tests the moved label maps).

### 7. Page layout

- Purpose: bind tier signals, raise cap 1600 -> 1920, padding 16/24, repo `ptahSelect` in list header when
  the leading pane is hidden (DS1, DS2).
- Verified entry: `review-runs-page.component.ts` (predecessor: `:51, :104-113` hold the layout inputs).
- Failure behaviour: below 768 single-pane `detailOpen` unchanged (parity 50).
- Verification seam: `review-runs-page.component.spec.ts` (tier at 1280/1800 widths, filter select
  emits the same repo filter as the leading pane).
- Files: MODIFY `libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts`,
  `review-runs-page.component.spec.ts`.

## Design dependencies

Taken from `design-spec.md` section 4 as written (not re-verified here; Gate 1.7 checks them), all from
`@ptah-extension/ui`: `ptah-status`, `button[ptahButton]`, `ptah-alert`, `ptah-stat` (+ `[ptahStatMedia]`),
`ptah-ring`, `ptah-donut`, `ptah-meter`, `ptah-surface-card`, `ptah-description-list`, `ptah-relative-time`,
`ptah-timer`, `ptah-countdown`, `span[ptahBadge]`, `ptah-disclosure`, `ptah-state-panel`, `ptah-skeleton`,
`ptah-inbox-layout`, `ptahSelect`; icons from `lucide-angular` (Gauge, KeyRound, TimerOff, Hourglass, Ban,
FileX, FileWarning, ShieldAlert, CircleX, CircleQuestionMark, ShieldOff, Replace). Implementers must open
each component's input list before binding; a mismatch is reported, not worked around.

## Integration architecture

- Data flow: SQLite (`review_attempts`, `review_stages`, lane records, `review_status_sync`) ->
  `ReviewQueryRepository.mapRun` (classify + derive) -> `ReviewRunSchema.parse` -> RPC handler
  `result.parse` (`review-rpc.handlers.ts:316-330`) -> renderer store `result` parse
  (`review-runs.store.ts:164-166`) -> pure view-models -> thin components.
- State or persistence: no new storage; read-only derivation. Renderer state stays in `review-runs.store.ts`.
- External boundaries: trust boundary is `mapRun`. Only sanitized text crosses: lens `error` (already
  sanitized at write), status-sync `error` (sanitized at write `coordinator :160` + `redact`). For masked
  stages only the enum and ISO reset cross — never the raw summary.
- Failure and rollback: mappers total (AD5); renderer treats every new field as optional and falls back
  to existing behaviour.
- Observability: not applicable (read path; no new failure path to log).

## Parity mapping (52 rows -> owning component)

| Rows | Owner |
| --- | --- |
| 1, 2, 9, 14, 15, 42-47, 51 | `review-run-detail` shell (Component 6) |
| 3-8, 10 | `review-run-header` |
| 11, 12, 13 | `review-failure-callout` (+ `review-failure-labels.ts`) |
| 16-24 | `review-run-summary` / `review-run-charts` (+ `review-run-metrics.ts`; `review-usage-format.ts` unchanged) |
| 25-35 | Stages section in shell + `review-stage-card` (helpers `review-stage-lane.ts`; 35 via `review-cause-presentation.ts`) |
| 36-41 | Lenses section in shell + `review-lane-card` |
| 48, 49, 50, 52 | `review-runs-page` + `review-pane-tier.ts` (52: shell empty state) |

No removals.

## Follow-ups (out of scope, named)

- F1: triage/verification lane-partial stops (e.g. usage limit) are saved `completed` with no
  `error_summary` (`review-orchestrator.service.ts:376-412`); their cause lives in the triage checkpoint
  JSON. Surfacing it needs a checkpoint read in `mapRun` or an orchestrator change.
- F2: persisted status-sync `error_code` column would replace AD1's literal classifier.
- F3: DS6 live "now at limit" chip.

## Architecture-level quality requirements

- Functional: every reason literal in the G3 table yields the listed cause; old runs (no new fields) render
  exactly as today's fallbacks; status sync absent on dry runs.
- Performance: one indexed point query per mapped run; no new timers beyond bounded countdowns.
- Security: no raw masked text crosses the RPC; status error redacted; parameterised SQL only.
- Maintainability: review-core depends on review-contracts only (existing direction); renderer depends on
  review-contracts types and `@ptah-extension/ui`; no new project, no new tags; no `vscode-core` imports added.
- Testability: table-driven classifier specs; mapper specs with fixture rows; pure renderer view-model specs;
  existing RD component specs keep their testids.

## Team-leader handoff

- Recommended executors: Components 1-4 backend-developer (contracts + review-core); Components 5-7
  frontend-developer with `angular-developer` skill.
- Complexity: MEDIUM-HIGH — small backend surface, large renderer split.
- Dependencies and ordering: Component 1 before 2-4 compile; renderer group may start in parallel coding
  against the inline types above, but its typecheck needs Component 1 merged in the worktree. Component 2
  before 4; 3 before 4. Component 5 before 6; 7 independent of 6 except the shell's outputs.
- Parallel-safe work (file-disjoint): Group A = Components 1-4 (`libs/backend/review-contracts`,
  `libs/backend/review-core`); Group B = Components 5-7 (`libs/frontend/review-runs-ui`).
- Files affected:
  - CREATE: `libs/backend/review-core/src/lib/lanes/review-stop-cause.ts` (+ spec);
    `libs/backend/review-core/src/lib/persistence/review-status-sync-read.ts` (+ spec);
    `libs/frontend/review-runs-ui/src/lib/components/detail/` — `review-cause-presentation.ts` (+ spec),
    `review-failure-labels.ts`, `review-run-metrics.ts` (+ spec), `review-run-header.component.ts`,
    `review-failure-callout.component.ts`, `review-cause-summary.component.ts` (+ spec),
    `review-status-sync.component.ts` (+ spec), `review-run-summary.component.ts`,
    optional `review-run-charts.component.ts`, `review-stage-card.component.ts`, `review-lane-card.component.ts`;
    `libs/frontend/review-runs-ui/src/lib/components/review-pane-tier.ts`.
  - MODIFY: `libs/backend/review-contracts/src/lib/review-run.schema.ts`, `src/index.ts`,
    `src/lib/review-contracts.spec.ts`; `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts`;
    `libs/backend/review-core/src/lib/persistence/review-query.repository.ts` (+ spec);
    `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts` (export only, if reused);
    `libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.ts` (+ spec),
    `review-runs-page.component.ts` (+ spec), `review-run-detail.component.spec.ts`,
    `review-failure-display.spec.ts`.
  - REWRITE: `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts`.
  - No edits: `apps/ptah-electron`, `apps/ptah-extension-webview`, `libs/backend/rpc-handlers`,
    `review-runs.store.ts`, `review-usage-format.ts`.
- Verification points:
  - Lanes (focused only, no `npm run verify`/`nx`, no git):
    `npx jest --config libs/backend/review-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`;
    `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`;
    `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`;
    `npx tsc --noEmit --project libs/backend/review-contracts/tsconfig.lib.json` (same for review-core,
    review-runs-ui); `npx eslint <changed files>`.
  - Coordinator: `npm run verify -- --related -p @ptah-extension/review-contracts,@ptah-extension/review-core,@ptah-extension/review-runs-ui`;
    `npm run verify -- -t lint,typecheck -p <same>`; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
  - Confirm A1 (spawn error message) before finalising the classifier table; confirm each design
    dependency's inputs; Electron visual review per status.md step 7.
