# Task-description review — TASK_2026_2383_9d2e

- Author: claude subagent (in-process)
- Reviewer: kimi (CLI lane)
- Reviewed revision: 0
- Revise rounds: 0
- Artifact under review: `task-description.md` (revision 0), with `parity-inventory.md`
- Method: Gate 1 round 0 document review. Requirement trace from `context.md`; 45 citation spot-checks against source (read-only; no builds or tests run, per lane rules); parity completeness checked by a full read of `review-run-detail.component.ts` (all 166 lines) against all 52 parity rows; acceptance criteria checked for testability and internal consistency.
- Score: 5/10. Citation and parity accuracy are exemplary (every one of 45 spot-checked citations landed), but two acceptance criteria are defective as written — one can put a fabricated reset time on screen (Serious), one contradicts the `.strict()` schema behaviour it itself cites (Moderate). That is the 5–6 "real gaps" band, not 7–8: a sound document does not carry an AC its own evidence refutes. Not 3–4: the defects are narrow rewordings and the underlying data was confirmed present.

## Requirement-to-section trace (context.md → task-description.md)

| User requirement (context.md) | Where it lands | Trace |
| --- | --- | --- |
| Redesign stats/description with shared UI building blocks (charts, stat cards, icons, badges, callouts) | Scope bullet 1; Req §1 (stat tiles/charts), §2 (callouts), §3 (badges/notes); Appendix component table | COMPLETE |
| Larger, responsive panel | Scope bullet 2; Req §5 AC 5.1–5.5 | COMPLETE |
| Lane failures + failure class | Req 2.1, 2.3, 2.5, 2.6; matrix rows "Run-level failure", "Lens lane failure", "Non-lens lane failure"; G3 | COMPLETE |
| Usage-limit stops + reset time | Req 2.2; matrix row "Usage-limit stop + reset time"; G3 `resetAt` | COMPLETE, but see Finding 1 |
| Quota/model-pool state (Antigravity gemini vs claude-gpt) | Out of scope bullet 1; Decision D2; matrix row "Quota / model-pool state"; partial cover via "Current lane limit state" row + D5 | DEFERRED — justified (see below) |
| Timeouts | Req 2.3; matrix row "Timeouts" | COMPLETE |
| Model fallbacks / substitutions | Req 3.2, 3.3; matrix rows "Model fallback", "Model substitution"; G2 | COMPLETE, see Finding 4 |
| GitHub status-sync failures (bot auth / timeout) | Req §4 (G1); matrix row "GitHub status-sync failure" | COMPLETE (timeout falls into 4.3's "Status sync failed" otherwise-branch — acceptable) |
| Per-lane duration and verdict | Req 3.1, 3.4; matrix rows "Per-lane duration", "Per-lane verdict" | COMPLETE |
| Use only persisted/emitted data; smallest contract field where missing | Req §7 (G1/G2/G3 only); matrix "Gap"/"Smallest change" columns; D1 | COMPLETE |
| Visual review in Electron: empty / running / failed / partial | NFR "Electron first"; parity row 65 (empty state); Req §6 states | COMPLETE |
| Workflow/delivery pins (codex lanes, kimi review, commit scopes, PR + screenshots, CI, no merge) | Process instructions, not product requirements; correctly absent from the requirements body | N/A |

No user requirement is untraced. Nothing in the request was silently dropped; the one deferral (Antigravity pool state) is explicit and evidence-backed.

## Citation checks

45 spot-checks; the load-bearing ones below. "Correct" means the cited file:line contains the claimed construct.

| Claim in artifact | file:line | Correct? |
| --- | --- | --- |
| Non-lens stage errors masked to "Review stage failed"; lens rows keep `error_summary` | `libs/backend/review-core/src/lib/persistence/review-query.repository.ts:79` | YES |
| `durationMs` from `started_at/ended_at` | `review-query.repository.ts:78` | YES |
| `StageRecord.status` from `state/outcome` | `review-query.repository.ts:68` | YES |
| `ReviewRun.failure` mapping | `review-query.repository.ts:91` | YES |
| Query-repository redaction patterns | `review-query.repository.ts:39-42` | YES |
| Stage query `LIMIT 16` (basis of "≥16 stages = cut list") | `review-query.repository.ts:59` | YES |
| `ReviewFailureCodeSchema` (17 codes), `failure` field | `libs/backend/review-contracts/src/lib/review-run.schema.ts:42-44, 90` | YES |
| `StageRecord.durationMs/error/fallback/usage`; run timing fields | `review-run.schema.ts:66, 67, 72, 74, 92-95` | YES |
| Both schemas `.strict()` | `review-run.schema.ts:76, 106` | YES |
| `postedCount/suppressedCount/laneAvailability/lastPoll/health` declared optional, never mapped | `review-run.schema.ts:97-101`; absent from `mapRun` (review-query.repository.ts:86-96) | YES |
| Lane reason strings (`deadline`, `no-confirmed-room`, `output-missing`, `output-invalid:`, `source-mutated`, `lane-failed: …`, `timeout`, `status-failed:` passthrough) | `libs/backend/review-core/src/lib/lanes/review-lane.runner.ts:159-239` | YES |
| "Ran without a limit check" prefix written to lens `error_summary` | `libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:107-111` | YES |
| Gateway `status-failed: usage-limit/auth (resets at <ISO>)`, quota | `apps/ptah-electron/src/services/review/review-lane-gateway.ts:284-291` | YES |
| 15-minute poll cap → `timeout` | `review-lane-gateway.ts:271-277` | YES |
| "Review lane is at its limit" | `review-lane-gateway.ts:193` | YES |
| Spawn uses `taskKind: 'review'`, no attempt key | `review-lane-gateway.ts:209-212` | YES |
| Reported model read per run | `review-lane-gateway.ts:258` | YES |
| `reviewLaneStopResetAt` reset parsing | `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts:26-34` | YES |
| Usage-limit cooldown in-memory only | `libs/backend/review-core/src/lib/lanes/review-lane-attempt.ts:84-91` (`observedStops` Map, per attempt) | YES |
| Lane record + usage document shape (`checkpoint:lane:<stage>`) | `libs/backend/review-core/src/lib/persistence/review-stage-lane-record.ts:25-35` | YES |
| Per-run `model` field | `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:14` | YES |
| `ReviewUsageTotal` has no `model` | `libs/backend/review-contracts/src/lib/review-usage.schema.ts:12-25` | YES |
| `review_attempts.failure_stage/code/message` columns | `libs/backend/persistence-sqlite/src/lib/migrations/0067_review_failure_records.ts:3-5` | YES |
| `review_status_sync` columns (`state, description, sync_pending, retry_at, error_summary, synced_state, updated_at`) | `libs/backend/persistence-sqlite/src/lib/migrations/0074_review_status_sync.ts:3-14` | YES |
| `lane_outcome_records` has `verdict`, `failure_class`, `budget_stopped`; written by `libs/backend/lane-outcomes` | `0054_lane_outcome_records.ts:50-52`; lib exists | YES |
| `ReviewLaneListingEntry.limitState` | `review-lanes.schema.ts:93-106` (`:101`) | YES |
| Fallback reasons incl. `at-limit` | `review-lanes.schema.ts:121-137` | YES |
| `publish` writes sanitized `errorSummary`; `describeFailure` code kept in memory only | `libs/backend/review-core/src/lib/status/review-status-coordinator.service.ts:126-183, 160-161, 174-175` | YES |
| Status-sync row read by attempt id | `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:48` | YES |
| `classifyReviewFailure` | `libs/backend/review-core/src/lib/review-failure.ts:16-45` | YES |
| `review:getRun` result = `ReviewRunSchema.nullable()`; `review:listLanes` exists | `libs/backend/review-contracts/src/lib/review-rpc.schema.ts:84, 100` | YES |
| Detail loads by `review:getRun` only (no push) | `libs/frontend/review-runs-ui/src/lib/review-runs.store.ts:323-342` | YES |
| Page cap `max-w-[1600px]`; inbox widths 240/340; tiers 768/1200 | `review-runs-page.component.ts:51, 104-113`; `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts:8-20, 38, 47` | YES |
| `tokensDisplay`/`costDisplay` text, "≥" marking, sr sentences; unknown never 0 | `libs/frontend/review-runs-ui/src/lib/components/review-usage-format.ts:11-38` | YES |
| `laneLine` / `fallbackNotes` sentences | `libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.ts:21-35` | YES |
| `RUN_STATUS_INK` / `reviewStatusLabel` | `review-runs-list.component.ts:11, 23` | YES |
| All 33 component citations in `parity-inventory.md` (RD:13–165) | `review-run-detail.component.ts` full read | YES |
| All 5 spec files exist; every cited test name found verbatim | `review-run-detail.component.spec.ts`, `review-failure-display.spec.ts:23`, `review-stage-lane.spec.ts`, `review-usage-format.spec.ts`, `review-runs-page.component.spec.ts:205, 231` | YES |
| Appendix components exist (`ptah-stat`, `ptah-stat-card`, `ptah-meter`, `ptah-ring`, `ptah-donut`, `ptah-stacked-bar`, `ptah-sparkline`, `ptah-instrument-band`, `ptah-alert`, `ptah-status`, `ptah-description-list`, `ptah-disclosure`, `ptah-countdown`, `ptah-timer`, `ptah-relative-time`, surface cards, `ptah-state-panel`, skeleton/spinner, `[ptahCardGrid]`) | `libs/frontend/ui/src/lib/{charts,surfaces,foundation,badge,patterns,time}/` | YES |
| No `antigravity-pool` code on main | repo-wide grep (only the two `.ptah` docs match) | YES |
| "limitState already loaded by the store" | `review-runs.store.ts:424` — RPC exists, but `loadLanes()` runs only from `openSettings()` (`review-runs-page.component.ts:287-291`) and drawer retry (`:263`); `ngOnInit` (`:292-295`) never loads lanes | PARTIAL — Finding 3 |

## Scope exclusions — justified by the code?

- **Antigravity pool state (PR #1614)** — JUSTIFIED. Repo-wide grep finds no `antigravity-pool` code outside `.ptah` docs; the data does not exist on main, so no contract field could surface it. context.md itself flags PR #1614 as unmerged reference-only. D2 records the deferral as reversible.
- **`lane_outcome_records` join** — JUSTIFIED. Review lane spawns pass `taskKind: 'review'` with no attempt key (`review-lane-gateway.ts:209-212`), and the stage lane record stores lane/model/fallback/runs with no agent id (`review-stage-lane-record.ts:25-35, 50-56`), so no join key to `lane_outcome_records.run_id` exists. The same causes are reachable via the stage `error_summary` path the doc does propose (G3).
- **Live updates, pipeline behaviour changes, VS Code host** — consistent with context.md's Electron-first instruction and the "smallest change" constraint.

## Invented constraints

None found. Every numeric or behavioural constraint traces to code: "fewer than 16 stages" (query `LIMIT 16` + `STAGE_LIMIT`, `review-run-detail.component.ts:13`), `ranModels` max 16 (`REVIEW_STAGE_USAGE_RUNS_MAX`, `review-usage.schema.ts:4`), width criteria relative to today's measured layout (D6 explicitly declines to invent a pixel target), appendix components all exist. The two Open questions correctly route undecided points to architect/designer instead of guessing.

## Missing items

None at requirement level. Two notes, not findings: (a) the open question "should status-sync show on dry runs?" is already answered by the code — every writer guards `attempt.dryRun` (`review-status-coordinator.service.ts:42, 47, 52, 58`), so a dry run never has a row and AC 4.4's "no element, no error" covers it; (b) a corrupt `review_status_sync` row would throw inside `getRun`'s parse, but that matches today's behaviour for any corrupt stage row, so G1 introduces no new fragility.

## Parity deltas

None. A full read of `review-run-detail.component.ts` (all 166 lines) against the 52 parity rows found every rendered element, output, focus behaviour, helper and page-level wiring represented, including the easy-to-miss ones: the `usageFigure` template's title/sr duality (row 33), `partialCoverage()` 0/0 on a lens-less partial run (row 56), `role="status"` on stage/lens error text (rows 48, 53), the `else if` precedence of "Automatic retries stopped" over "Retry after" (rows 25-26), and the confirm dialog's `requirePermissions` (row 22). "Proposed Removals: None" is consistent with the code.

## Acceptance-criteria testability

All criteria are testable as written except the two defective ones (Findings 1-2). The rest reference observable text, existing testids, or measurable layout relations; the parity inventory names a spec or "new test needed" per row.

## Five logic questions (applied to the document)

1. **How does this fail silently?** Finding 1: G3 built on `reviewLaneStopResetAt` fabricates a reset time (now + 1 h) when none was persisted (`review-lane-selection.ts:30-32`), and AC 2.2's "reset time is unknown" branch becomes unreachable — a wrong value presented as fact, with a countdown. Finding 3: a "current limit state" element implemented on the assumption lanes are already loaded renders empty for anyone who never opened the settings drawer.
2. **What user action produces unexpected behaviour?** Opening the settings drawer is today the only path that loads lane listings (`review-runs-page.component.ts:287-291`); the doc's "already loaded" wording hides that dependency.
3. **What input data produces a wrong answer?** A lens error of the form `Ran without a limit check; status-failed: usage-limit (resets at …)` (`lens-stage.runner.ts:109-110`): a G3 classifier matching raw runner strings without tolerating the prefix misclassifies it (Finding 5). A usage-limit stop without a reset suffix (`review-lane-gateway.ts:285-286`) hits Finding 1.
4. **What happens when a dependency fails?** Load failure keeps the existing error + Retry (parity row 28). A `getRun` parse failure on a corrupt status-sync row fails the whole detail load — same as existing stage-row behaviour, acceptable.
5. **What is missing that the requirements never mentioned?** Nothing material. The user's "(bot auth / timeout)" example for status sync is covered by 4.3's otherwise-label; live updates and VS Code host are explicitly out.

## Findings

### 1. SERIOUS — AC 7.3's "same reset parsing" conflicts with AC 2.2's "unknown reset"

- Where: `task-description.md` Req 7.3 (`:147`) vs Req 2.2 (`:85`); G3 field shape at `:156`.
- Evidence: `reviewLaneStopResetAt` (`review-lane-selection.ts:26-34`) is a cooldown calculator, not a reset extractor: when the reason has no parseable future reset it returns `now + UNKNOWN_RESET_COOLDOWN_MS` (`:30-32`). The gateway emits `status-failed: usage-limit` / `status-failed: auth` with no `(resets at …)` suffix whenever `stopResetAt` is absent (`review-lane-gateway.ts:285-287`), so the unknown-reset input is common.
- Impact: an implementer who reuses the cited function wholesale — exactly what AC 7.3 instructs — populates G3's `resetAt` with a fabricated time; the UI then shows a reset time and countdown AC 2.2 forbids ("when no reset time is known it shall say the reset time is unknown"). Wrong user-facing data on a likely path.
- Fix: reword 7.3 to share only the extraction (the `status-failed` regex, `Date.parse`, ISO round-trip check at `review-lane-selection.ts:27-30`) and state that `resetAt` is `null` when the reason carries no valid reset; the cooldown fallback must not reach the contract field.

### 2. MODERATE — AC 7.2's older-renderer direction is unsatisfiable under `.strict()`

- Where: `task-description.md` Req 7.2 (`:146`).
- Evidence: `ReviewRunSchema` and `StageRecordSchema` are `.strict()` (`review-run.schema.ts:76, 106`); `review:getRun` validates with `ReviewRunSchema.nullable()` (`review-rpc.schema.ts:84`). A strict schema rejects payloads carrying unknown keys, so "an older renderer receives a run with the new fields … shall still validate" cannot pass. The same sentence cites `.strict()` and "both sides ship together", contradicting its own first clause.
- Impact: a spec written to the criterion fails by construction; an implementer must either silently drop the clause or weaken the schema. Only the absence direction (newer renderer, older payload) is testable.
- Fix: reword to require validation for absence only, and record the ship-together assumption as the reason the presence direction is out of scope.

### 3. MINOR — "already loaded by the store" overstates live `limitState` availability

- Where: `task-description.md` matrix row "Current lane limit state" (`:161`), citing `review-runs.store.ts:424`.
- Evidence: `loadLanes()` is invoked only from `openSettings()` (`review-runs-page.component.ts:287-291`) and the drawer's retry (`:263`); `ngOnInit` (`:292-295`) loads runs and settings only. The RPC and store action exist, but nothing loads the listing while a run detail is on screen.
- Impact: "Smallest change: None" understates the work — displaying `limitState` in the detail pane needs a new load trigger; an implementer trusting the matrix ships an always-empty element. D5 (whether it appears at all) already sits with the architect, which bounds the damage.
- Fix: note that the listing loads on demand today and the detail view must trigger `loadLanes()` if D5 admits the element.

### 4. MINOR — AC 3.3 unspecified for null requested model and multiple reported models

- Where: `task-description.md` Req 3.3 (`:100`); G2 shape (`:164`).
- Evidence: `StageRecord.model` is `null` for lane-default runs (`review-query.repository.ts:76`; `review-lane-selection.ts:52` — "null sends no model"), the common case; G2's `ranModels` is a list ("distinct non-null run models") while the note text is singular ("requested X, ran Y").
- Impact: two implementers can legitimately diverge: does default→reported count as "substituted", and which of several reported models is named? The criterion is untestable until decided.
- Fix: one sentence: substitution is shown only when the stage requested a non-null model and every reported model differs (or name the latest), with the default case explicitly excluded or included.

### 5. MINOR — "verbatim" mischaracterises the lens error string

- Where: `task-description.md` Context (`:23-28`).
- Evidence: lens `error_summary` is sanitized and conditionally prefixed with `Ran without a limit check; ` (`lens-stage.runner.ts:109-111`); the runner sanitizes precise reasons before returning them (`review-lane.runner.ts:235-238`). The doc's own example list includes the prefix, so the matrix is unaffected — only the word "verbatim" is wrong.
- Impact: a G3 classifier written against raw runner strings misclassifies prefixed lens rows (see logic question 3). Risk-table row 1 (parse drift) partially covers this.
- Fix: replace "verbatim" with "sanitized, with a `Ran without a limit check; ` prefix when the limit check was unavailable".

## Decisions (reviewer)

- Deliverable format: the lane task's Gate-1 structure was used instead of the role's default `code-logic-review.md` template. Options: role template vs lane-specified record. Evidence: the lane instruction names this file, this section list and the `Verdict:` line for a document review. Reversible: yes.
- Citation tolerance: line citations within ±1 line of the named construct counted as correct (e.g. `review-lane-gateway.ts:209-211` for a call spanning 209-212). Evidence: the constructs were found at or adjacent to every citation. Reversible: n/a.
- Finding 3 classed as a wording defect, not a matrix "available vs gap" error: the RPC and store action do exist as cited; only the load timing is misstated. Reversible: yes.
- Verdict REVISE rather than approve-with-comments: options were APPROVED vs REVISE. Evidence: Findings 1-2 are defects in acceptance criteria that implementation will hit (one fabricates a user-facing value, one is unsatisfiable as written); both are one-paragraph rewords. Reversible: yes — round 1 re-review after revision.

## Verdict

Two acceptance criteria need rewording before implementation (Findings 1-2); the rest of the document — trace, matrix, parity, exclusions — verified clean against source.

Verdict: REVISE

## Round 1

- Reviewed revision: 1 (orchestrator revise for the 5 round-0 findings)
- Revise rounds: 1
- Method: re-read the full revised `task-description.md`; checked each changed passage against the source it cites and against the rest of the document for new contradictions. No builds or tests run, per lane rules.

### Finding disposition

| # | Round-0 severity | Status | Evidence |
| --- | --- | --- | --- |
| 1 — reset extraction vs cooldown | SERIOUS | RESOLVED | Req 7.3 (`task-description.md:148`) now shares only the extraction — the `status-failed` match, `Date.parse`, ISO round-trip check, cited as `review-lane-selection.ts:27-30`, which is exactly where those live (`review-lane-selection.ts:27-30`) — and states `resetAt` is `null` with no valid reset and that the cooldown fallback (`:30-32`, the `UNKNOWN_RESET_COOLDOWN_MS` return) never reaches the contract field. Consistent with AC 2.2 (`:86`, unknown reset → "unknown"). The fabricated-reset path is closed. |
| 2 — `.strict()` vs AC 7.2 | MODERATE | RESOLVED | Req 7.2 (`:147`) now requires validation only for the absence direction, covers presence by spec, and explicitly scopes out the older-renderer direction with the correct reason (`.strict()` at `review-run.schema.ts:76,106`, ship-together Electron build). Internally consistent; matches Risks row 4 (`:197`). |
| 3 — "already loaded" limitState | MINOR | RESOLVED | Matrix row (`:162`) now says the RPC/store action exists (`review-runs.store.ts:424`) "but loaded on demand only from `openSettings()` / drawer retry (`review-runs-page.component.ts:263,287-291`), not on page init", and the smallest-change cell requires the detail view to trigger `loadLanes()` if D5 admits the element. Citations verified: `:263` (retryLanes), `:287-291` (openSettings), `ngOnInit` at `:292-295` loads neither. |
| 4 — substitution unspecified | MINOR | RESOLVED | Req 3.3 (`:101`) now defines all three cases: non-null requested + every reported model differs → "Model substituted: requested X, ran Y" naming reported models in run order, comma-separated; null requested (lane default) + reported models exist → "Lane default ran Y" as info, not substitution; no reported model → nothing extra. Consistent with G2's `ranModels` (distinct non-null models, `:165`) and with `StageRecord.model` nullability (`review-query.repository.ts:76`). Testable. |
| 5 — "verbatim" | MINOR | RESOLVED | Context paragraph (`:23-25`) now reads "carries the lane runner's reason, sanitized, with a `Ran without a limit check; ` prefix when the limit check was unavailable (`lens-stage.runner.ts:109-111`)" — exactly what the code writes. Req 7.3's classifier-tolerates-prefix clause (`:148`) aligns the G3 requirement with the same reality. |

### New-contradiction sweep of the changed passages

- Req 7.3's prefix tolerance covers both written forms — prefixed partial (`lens-stage.runner.ts:109-110`) and standalone completed (`:111`) — and matches AC 2.4's warning note. No conflict.
- Req 7.3 vs D1 (`:202`): D1's "reset parser already lives in `review-lane-selection.ts:26-34`" remains true; 7.3 refines which part is shared. No conflict.
- Req 3.3 is additive to the parity inventory (row 44's lane line is unchanged behaviour); no parity row contradicts it.
- Req 3.3's "every reported model differs" leaves the mixed case (requested X, reported {X, Y}) showing nothing — a determinate fall-through, conservative but unambiguous as written.
- Non-blocking observation (not a finding): in "Lane default ran Y" the `Y` has no local antecedent for multiple reported models; the parallel sentence's "reported models in run order (comma-separated)" supplies the natural reading, and G2's list shape forces the same conclusion. An implementer reading both sentences together cannot reasonably diverge.
- Residual uncertainty unchanged from round 0: feasibility of G1/G2/G3 mapping was judged from source reads only; no schema or mapping code exists yet to execute.

### Round 1 score

8/10 — sound (7-8 band). All five round-0 defects are verifiably fixed with accurate citations, and the trace/matrix/parity base remains clean. Not 9-10: the multi-model `Y` in 3.3 and the implicit mixed-model fall-through are clarity residues an architect still has to restate. Not 5-6: no defective or contradictory acceptance criterion remains.

Verdict: APPROVED
