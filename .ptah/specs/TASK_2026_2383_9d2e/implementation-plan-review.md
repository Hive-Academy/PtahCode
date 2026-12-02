# Implementation Plan Review — TASK_2026_2383_9d2e

## Metadata

- Artifact under review: `implementation-plan.md` (revision 0)
- Author: claude subagent (in-process software-architect)
- Reviewer: kimi (CLI lane)
- Review: Gate 2, round 0; revise rounds so far: 0
- Date: 2026-12-02
- Sources read: `context.md`, `decisions.md` (O1–O17), `task-description.md` (Req 1–7, matrix, D1–D7), `design-spec.md` (§5, §13 handoff), `design-spec-review.md` (F1/F2 + O16 disposition), `parity-inventory.md` (52 rows), `implementation-plan.md` (full), plus the source files cited below. No builds, tests or git commands run; read-only except this file.

## Trace table

| Requirement | Plan component(s) | Verdict |
| --- | --- | --- |
| R1 Run summary stats (1.1–1.6) | C5 `review-run-metrics.ts` (duration, outcome counts, lens count, donut, meter rows); C6 `review-run-summary`/`review-run-charts`; `review-usage-format.ts` unchanged (parity 19–22); run count via stage/lens cards (parity 30) | Traced |
| R2 Failure and cause callouts (2.1–2.7) | C5 `review-cause-presentation.ts` + `review-failure-labels.ts`; C6 `review-failure-callout` (failure + retry notices, parity 11–13), `review-cause-summary` (run-level list, parity-mapped); G3 `resetAt` feeds countdown/unknown copy | Traced |
| R3 Per-lane detail (3.1–3.6) | C5 `stageModelNote` (AD6), C6 `review-stage-card`/`review-lane-card`; earlier-try and family/verifier rows kept (parity 36–41, 28) | Traced, but AD6 rule 2 contradicts Req 3.3 — Finding 1 |
| R4 GitHub status-sync (4.1–4.5, G1) | C1 `ReviewStatusSyncSchema`; C3 reader + kind classifier; C4 `mapRun` attach; C5 kind labels; C6 `review-status-sync` (absent → nothing) | Traced |
| R5 Larger responsive pane (5.1–5.5) | C7 page layout (cap 1600→1920, padding, tier signals) + C5 `review-pane-tier.ts`; <768 single-pane and focus/Escape stay in shell (parity 46–47, 50) | Traced |
| R6 States (6.1–6.5) | C6 shell loading/error/ready switch; unknown-copy rule ("—"/unknown, never 0); partial note in `review-run-summary`; old-run fallbacks via AD5 total mappers | Traced |
| R7 Contract additions (7.1–7.3, G1–G3) | C1 optional `.nullable().optional()` fields on `.strict()` schemas; C2 classifier shares only the reset extraction, cooldown excluded, prefix-tolerant; specs for absence/presence | Traced |

## Citation checks

| # | Claim (plan location) | file:line | Correct? |
| --- | --- | --- | --- |
| 1 | `StageRecordSchema` `.strict()`, optional fields `.nullable().optional()` (evidence row 1) | libs/backend/review-contracts/src/lib/review-run.schema.ts:60-76 | Yes |
| 2 | `ReviewRunSchema` `.strict()` (evidence row 2) | review-run.schema.ts:79-106 | Yes |
| 3 | RPC schemas reuse `ReviewRunSchema` for both read RPCs (evidence row 4) | libs/backend/review-contracts/src/lib/review-rpc.schema.ts:71 (`listRuns.runs`), :84 (`getRun` result `ReviewRunSchema.nullable()`) | Yes |
| 4 | `mapRun` single mapping seam, ends in `ReviewRunSchema.parse`; called by listRuns/getRun (evidence row 6) | libs/backend/review-core/src/lib/persistence/review-query.repository.ts:51-97 (parse :86), :122, :129-133 | Yes |
| 5 | Non-lens mask `'Review stage failed'` at :79; classify before masking | review-query.repository.ts:79 (`lens === null ? 'Review stage failed' : stage.error_summary`) | Yes |
| 6 | `redact` helper | review-query.repository.ts:39-42 | Yes |
| 7 | `readStageLaneRecords(db, attemptId)` module pattern; runs in stored order (AD6 evidence) | libs/backend/review-core/src/lib/persistence/review-stage-lane-record.ts:131-143 (ORDER BY stage, ordinal :134; `countedRuns` preserves stored order :70-74) | Yes |
| 8 | Reset parser with now/cooldown fallback; extract `parseStopResetIso` minus cooldown | libs/backend/review-core/src/lib/lanes/review-lane-selection.ts:26-34 (regex :27-28, ISO round-trip :30, cooldown fallback :31, 24 h cap :33) | Yes — plan correctly keeps the cooldown fallback out of the contract field (Req 7.3) |
| 9 | Status row zod; `retry_at` epoch ms (A3) | libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:30-32 (row schema), :36 (`iso`), :70 (`ms` on write) | Yes |
| 10 | Status-sync record shape, no error-code column; one row per attempt, PK lookup | libs/backend/review-core/src/lib/persistence/review-repository.interface.ts:33-44; libs/backend/persistence-sqlite/src/lib/migrations/0074_review_status_sync.ts:3-4 (`attempt_id` PRIMARY KEY) | Yes |
| 11 | Stored lane run `model` nullable; `REVIEW_STAGE_USAGE_RUNS_MAX = 16`; `ReviewModelIdSchema` | libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:14, :22-24; libs/backend/review-contracts/src/lib/review-usage.schema.ts:4; libs/backend/review-contracts/src/lib/review-lanes.schema.ts:19 | Yes |
| 12 | Sanitizer leaves `(resets at <ISO>)` intact (ISO has no `/`) | libs/backend/review-core/src/lib/review-failure-sanitizer.ts:1-9 (path regex :6 needs `/` or `\`; slice 300 :8) | Yes — verified against each regex |
| 13 | Status-port literals: `missing-token`/`authentication`/`rate-limit`/`permission`/`http`/`timeout` | libs/backend/review-github/src/lib/github-review-status.adapter.ts:37, :48, :56, :58-59, :60, :67, :68 | Yes — all seven literals verbatim; classifier prefixes match exactly |
| 14 | Coordinator persists `'Superseded attempt'` (syncPending false), held block summary, null on success, `sanitize(error.message)` on failure; dry runs never write | libs/backend/review-core/src/lib/status/review-status-coordinator.service.ts:128, :137-138, :153-154, :160, :174-175; :42, :47 | Yes |
| 15 | Gateway literals `Review lane cancelled`/`unavailable`/`is at its limit`/`cancelled`/`timeout`/`status-failed: …` | apps/ptah-electron/src/services/review/review-lane-gateway.ts:189, :191, :193, :207, :267, :271-277 (15-min deadline), :282, :284-287, :291, :302 | Yes — every cited literal verified; `:307-308` dynamic `status-failed:` tail is covered by the plan's generic row |
| 16 | Runner reason construction: precise pass-through, `source-mutated`, `lane-failed: <lane>; <name>; <message>`; `aborted`/`deadline`/`no-confirmed-room`/`output-missing`/`output-invalid:` | libs/backend/review-core/src/lib/lanes/review-lane.runner.ts:231-238, :159, :165, :173, :211, :214, :224 | Yes |
| 17 | `lane-settings-unavailable` literal; in-memory cooldown only | libs/backend/review-core/src/lib/lanes/review-lane-attempt.ts:27, :84-91 | Yes |
| 18 | Admission reasons `deadline`/`budget`/`review-capacity`/`operator-reserve` | libs/backend/review-core/src/lib/lanes/review-lane-admission.service.ts:19, :34-38 | Yes |
| 19 | Lens prefix `'Ran without a limit check; '` / `'Ran without a limit check'` | libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:109-111 | Substance yes; plan's evidence row gives the path as `src/lib/lanes/lens-stage.runner.ts` — wrong directory (actual: `src/lib/stages/`). Finding 2 |
| 20 | Non-lens lane-partial saved completed without error; error only for `lane-settings-unavailable` (retry callback) or thrown error | libs/backend/review-core/src/lib/review-orchestrator.service.ts:376-412 (:395-398 retry path, :405 completed, :409 thrown), :52-54 (triage/verification retry callbacks) | Yes |
| 21 | RPC handler re-parses with result schema — pass-through, no handler edit | libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:316-330 | Yes |
| 22 | Renderer store parses with the same result schema — no store edit | libs/frontend/review-runs-ui/src/lib/review-runs.store.ts:163-167, :200-204 | Yes |
| 23 | A1: `ReviewLaneSpawnError.from` keeps original message (and name) | libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:37-43 (`super(error.message …)`, `this.name = error.name`) | Yes — assumption TRUE. Plan's pointer says to check it under `apps/ptah-electron/src/services/review/`; the class lives in review-core (imported by the gateway). Finding 4 |
| 24 | Contracts index re-exports; plan's conditional "MODIFY index.ts if names listed explicitly" | libs/backend/review-contracts/src/index.ts:1-8 (`export *` throughout) | Yes — condition resolves to no edit needed; harmless |
| 25 | Verify-command targets exist (jest configs, tsconfig.lib.json ×3; spec files named in C1–C7) | libs/backend/review-contracts, libs/backend/review-core, libs/frontend/review-runs-ui (all present) | Yes |

Requested spot-checks: (2) G3 table vs literal sources — every gateway/runner/admission/attempt/lens/orchestrator literal enumerated in rows 15–20 has a table row; malformed reset → `resetAt: null`; the `:31` cooldown fallback is structurally excluded (`parseStopResetIso` has no `now`); prefix strip + `limitCheckSkipped` correct, with a test row for the prefixed usage-limit case. (3) kind-classifier literals — all five prefixes plus `'Superseded attempt'` exist verbatim (rows 13–14); `GitHub returned HTTP 500` → other is spec'd. (4) masked stages — C4 classifies from the raw summary before the `:79` mask and only the enum/`resetAt`/`limitCheckSkipped` cross; C6 bars raw text on triage/verification cards; the masked `error` constant is all a renderer fallback could show. Holds. (5) A1 — row 23. (6) `superseded` kind — see Parity/Findings note below.

## Parity

All 52 inventory rows are mapped, no removals, and the grouping matches the inventory's semantics: shell 1, 2, 9, 14, 15, 42–47, 51 (12 rows); header 3–8, 10 (7); failure callout 11–13 (3); run summary 16–24 (9); stages 25–35 (11); lenses 36–41 (6); page 48–50, 52 (4). Total 52/52. Spot-checks: row 11–13 notices → `review-failure-callout` (design 13 agrees); row 35 stage error text → `review-cause-presentation.ts` with raw text only for lane-failed/output-invalid/other; rows 48–49 (inbox-layout hosting, 1600 cap) → C7; row 52 empty state → page. The plan's "no edits" list (rpc-handlers, store, `review-usage-format.ts`, apps) is consistent with the pass-through citations (rows 3, 21, 22, 24).

The added `superseded` kind vs design-spec 5.4 (check 6): acceptable. `'Superseded attempt'` is persisted with `syncPending: false` (coordinator :128), so design 5.4's four-state table would render it as the error state "GitHub status could not be written" — misleading, since nothing failed. AD2 documents the deviation, gives the presentation (`tone="info"` compact, "A newer attempt owns the GitHub status."), and names the artifact to change (design-spec 5.4 note); decisions.md O17 records it. The design-spec note must actually land (batch brief or orchestrator edit) — tracked as part of Finding 5's housekeeping, not a blocker.

## Proposed constraints

New constraints the plan introduces (not existing project rules): AD1 read-time kind classification from persisted literals (no migration, D7); AD2 fifth kind `superseded`; AD3 backend classification before the mask; AD4 triage/verification G3 only where `error_summary` exists (O12); AD5 total mappers (grounded: `mapRun` parse at :86 + list mapping at :122 would blank the list on one bad row); AD6 model-note wording; AD7 rare-reason mappings into the closed 5.1 enum; `ReviewStatusSyncSchema.description` max 500 (chosen bound, consistent with sibling `ReviewPollResultSchema.error` max 500 — coordinator descriptions are short fixed strings, so no realistic row is dropped); the "≤10" countdown bound (Finding 5); 1920 cap / 1800 px leading threshold / padding 16/24 (from the user-approved design, O15). Lane verify commands are focused (per-project jest `--runInBand --coverage=false --runTestsByPath`, `tsc --noEmit -p tsconfig.lib.json`, eslint on changed files); `npm run verify` is coordinator-only. No numbered batches; Groups A (backend) and B (renderer) are file-disjoint with stated ordering (1→2-4, 2→4, 3→4, 5→6, 7 parallel to 6; B's typecheck needs C1 in the worktree).

## Findings

1. **Medium — AD6 rule 2 contradicts approved Req 3.3 (single reported model, lane default).** implementation-plan.md:65 ("`model` null, `ranModels` = [Y] -> no note") vs task-description.md:101 ("When the requested model is null (lane default) and reported models exist, the system shall show 'Lane default ran Y' as plain info"). O13 (decisions.md:18) settled only the several-models case ("Lane default ran Y, Z") and the mixed case; it did not rescind the single-model note. The rule's rationale ("lane line already shows the lane default") does not hold: the lane line shows the *requested* default, never the ran model Y, which is exactly what Req 3.3 surfaces. Impact: the most common lane-default run hides the actually-ran model the approved requirement mandates; parity rows 31–33 are "keep" rows and an added info note does not break them. Fix: rule 2 → show "Lane default ran Y" (info), or escalate a Req 3.3 wording change to the orchestrator before implementation.
2. **Low — wrong directory in the lens-runner citation.** implementation-plan.md:41 cites `review-core/src/lib/lanes/lens-stage.runner.ts:109-111`; the file is `libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:109-111`. Line numbers and the prefix literals are correct. Impact: implementer lookup friction only.
3. **Low — `Review lane unavailable` mapped to `no-room` misdescribes the cause.** implementation-plan.md:180 maps `lane-failed: <lane>; Error; Review lane unavailable` (gateway :191, lane id not listed at spawn) to `no-room`, whose approved copy is "Every lane was at its limit when this stage started." (design-spec.md:158). AD7's enum-mapping rationale covers cancel→other and budget/capacity/reserve→no-room but not this row. Impact: rare path (lane delisted mid-attempt) shows wrong detail copy; mapping to `lane-failed` (sanitized message shown) would be more accurate. Acceptable to keep if the orchestrator ratifies the copy mismatch.
4. **Low — A1 verification pointer names the wrong location.** implementation-plan.md:85-87 says to read `ReviewLaneSpawnError.from` in `apps/ptah-electron/src/services/review/`; the class is defined in `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:33-48` (the gateway imports it). The assumption itself is verified TRUE (message and name preserved, :39-40), so the classifier table's `lane-failed: <lane>; Error; Review lane is at its limit` row stands. Impact: none on substance; correct the pointer in the batch brief.
5. **Nit — invented "≤10" countdown bound.** implementation-plan.md:273 bounds usage-limit countdowns "by cause groups, ≤10"; the real bound is the stage count (≤16, `ReviewRunSchema.stages` max 16, review-run.schema.ts:102). Cosmetic; the no-per-item-timer rule itself is sound.

Non-findings checked and cleared: cooldown fallback cannot reach `resetAt` (row 8); kind classifier cannot silently fall to "other" for the persisted literals (rows 13–14); masked stages cannot leak raw text (check 4 above); `superseded` kind is a documented, ratified deviation (Parity section); all 52 parity rows mapped; handoff groups file-disjoint with lane-form verify commands and no numbered batches; no other invented constraints beyond Finding 5.

## Verdict

The plan is well grounded — 25 citation checks pass, requirements 1–7 trace, the G3/status-sync classifiers key on verbatim source literals, and the handoff is lane-ready. One approved acceptance criterion (Req 3.3, single-model lane-default case) is silently narrowed by AD6 rule 2 and must be restored or escalated before implementation; the remaining findings are low-severity corrections that can ride the same revision.

Verdict: REVISE

## Round 1

Recheck of the orchestrator's revision, revise rounds = 1. Scope: only the changed passages (grepped for "Lane default ran Y", "stages/lens-stage.runner", "Review lane unavailable", "review-lane-usage.ts", "≤16"), plus a consistency sweep of AD6/AD7 and the G3 table row order. Round-0 content above is unchanged.

| Finding | Status | Evidence |
| --- | --- | --- |
| F1 (Medium) — AD6 rule 2 dropped Req 3.3 single-model note | Resolved | implementation-plan.md:65 now reads "`model` (requested) null, `ranModels` = [Y] -> info note \"Lane default ran Y\" (Req 3.3 …)", matching task-description.md:101. Consistent with rule 3 (2+ models → "Lane default ran Y, Z", :66) and O13; rules 1, 4–7 unchanged; no stale "no note" for the single-model case anywhere (grep: "no note" remains only at rules 1 and 7, both correct). |
| F2 (Low) — lens-runner citation path | Resolved | implementation-plan.md:41 now cites `libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:109-111` — correct directory and lines; no `lanes/lens-stage` occurrence remains. |
| F3 (Low) — `Review lane unavailable` → `no-room` | Resolved | implementation-plan.md:180 now maps `lane-failed: <lane>; Error; Review lane unavailable` to `lane-failed`, whose design 5.1 detail shows the sanitized message ("Review lane unavailable") — accurate for a lane-not-listed refusal (gateway :191). |
| F4 (Low) — A1 pointer location | Resolved | implementation-plan.md:86-87 now points to `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:33-48` and is marked "VERIFIED TRUE at Gate 2 (message and name preserved, `:39-40`)" — matches the source. |
| F5 (Nit) — invented "≤10" countdown bound | Resolved | implementation-plan.md:273 now reads "bounded by the stage count, ≤16, `review-run.schema.ts:102`" — the real bound (`stages` max 16). |

New-contradiction checks on the revised passages:

- G3 first-match-wins order holds: the specific `lane-failed:` suffix rows (:179 at-limit → usage-limit, :180 unavailable → lane-failed, :181 cancelled → other) still precede the generic `lane-failed: <anything else>` (:182). Row :180 is now behaviourally identical to :182 but documents the gateway :191 source explicitly — redundant, not contradictory.
- AD7 (implementation-plan.md:59) is unchanged and stays consistent: it enumerates cancel → `other` and budget/capacity/reserve → `no-room` and defers to the G3 table ("map as in the G3 table"); it never named `Review lane unavailable`, so the F3 remap does not conflict with it. The remaining `no-room` rows (:173 `no-confirmed-room`, :174 admission reasons) are untouched and correct.
- AD6 rule 2's new note is the same info-note kind as rules 3 and 5, which design 5.3's "then notes" ordering already accommodates; the fix introduces no new design deviation. The rationale text now correctly states the lane line shows only the requested default.
- No other passage references the old rule-2 behaviour, the old path, the old mapping, or the old bound.

New findings: none.

Verdict: APPROVED
