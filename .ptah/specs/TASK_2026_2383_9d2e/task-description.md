# Requirements - TASK_2026_2383_9d2e

## Context

The Electron Reviews page (`libs/frontend/review-runs-ui`) shows one review attempt in a run-detail
pane: `ReviewRunDetailComponent` (`libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:15-166`).
Today it renders header, rerun buttons, a one-line failure alert (`:35-37`), retry notices (`:38-39`),
a "Coverage" box with a lens meter and a single usage text line (`:43-53`), a stage grid of small
text cards (`:54-68`), a lens grid (`:69-83`), findings (`:84-89`) and two "unavailable" placeholders
(`:90-91`). Every statistic is plain muted text. The pane sits in the fluid third column of
`ptah-inbox-layout` (repositories 240 px from 1200 px, runs list 340 px from 768 px;
`review-runs-page.component.ts:104-113`, `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts:9-20`),
inside a page capped at `max-w-[1600px]` (`review-runs-page.component.ts:51`).

The user asked to redesign the stats and description area with the shared UI building blocks
(`@ptah-extension/ui` charts, stat cards, status badges, alerts), make the detail pane larger and
responsive, and surface failure causes that are hidden today: lane failures and their class,
usage-limit stops with reset time, quota/model-pool state, timeouts, model fallbacks and
substitutions, GitHub status-sync failures, and per-lane duration and verdict. Only data the backend
already persists or emits may be used; where the renderer cannot see it, the smallest contract field
or RPC is added (`context.md`).

Most of the cause data already reaches the renderer but is shown as a raw string: a lens stage's
`StageRecord.error` carries the lane runner's reason, sanitized, with a `Ran without a limit check; `
prefix when the limit check was unavailable (`lens-stage.runner.ts:109-111`), for example
`status-failed: usage-limit (resets at 2026-12-02T18:00:00.000Z)`, `timeout`, `deadline`,
`no-confirmed-room`, `output-missing`, `output-invalid: …`, `source-mutated`,
`lane-failed: <lane>; <name>; <message>`, `Ran without a limit check`
(`libs/backend/review-core/src/lib/lanes/review-lane.runner.ts:159-239`,
`apps/ptah-electron/src/services/review/review-lane-gateway.ts:275-309`,
`libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:107-111`). Other data is persisted
but not mapped into `ReviewRun`: the GitHub status-sync row (`review_status_sync`, migration
`0074_review_status_sync.ts:3-14`) and the resolved model of each lane run (stored in the
`checkpoint:lane:<stage>` usage document, `review-stage-lane-record.ts:29-35`,
`lanes/review-lane-usage.ts:7-18`) and the error text of non-lens stages, which
`review-query.repository.ts:79` replaces with "Review stage failed".

## Classification

- Type: FEATURE — new visible insights plus a UI redesign; it adds optional contract fields, no behaviour change in the review pipeline.
- Estimate: L — one renderer component rebuilt over five areas, two to three small optional contract fields with backend mapping in `review-core`, specs in three projects, and an Electron visual review across four run states.
- Priority: not defined here.

## Scope

In scope:

- Redesign of the run-detail pane content (header summary, stats, failure/cause area, stage and lens cards) in `libs/frontend/review-runs-ui`, using components from `@ptah-extension/ui`.
- A larger, responsive detail pane on the Reviews page (Electron renderer), including the breakpoints at which the leading and list panes give way.
- Showing each insight in the Data availability matrix below that is marked "renderer-only" from data the renderer already receives.
- The smallest optional, backward-compatible additions to `ReviewRun` / `StageRecord` in `libs/backend/review-contracts` and their mapping in `libs/backend/review-core/src/lib/persistence/review-query.repository.ts` for the rows marked "contract gap".
- Every capability in `parity-inventory.md` is kept or moved.

Out of scope:

- Antigravity gemini vs claude-gpt model-pool state and pool-scoped usage-limit stops — they exist only in unmerged PR #1614; a follow-up after it merges.
- Live (push/streaming) updates of a running attempt — the detail loads by `review:getRun` only (`review-runs.store.ts:323-342`); adding events is a separate feature.
- Joining `lane_outcome_records` to review attempts — review lanes are spawned with `taskKind: 'review'` and no attempt key (`review-lane-gateway.ts:209-211`), and the stage record does not store the agent id, so no join key exists; the same cause data is already in the stage error string.
- Changes to lane selection, retry policy, status-sync behaviour, or failure classification in the pipeline.
- The runs list, repositories pane, settings drawer and findings panel content (only their layout relation to the detail pane is in scope).
- The "Walkthrough preview" and "Artifacts" placeholders — kept as they are; filling them is separate work.
- VS Code host presentation — Electron first (CLAUDE.md).

## Requirements

### 1. Run summary stats

Requirement: operator — sees the attempt's key numbers as distinct stat tiles and charts instead of one text line — can judge the run at a glance.

Acceptance criteria:

1. When a run with `usage` is shown, the system shall show total tokens and cost each in its own `@ptah-extension/ui` stat element, with the same text, "≥" lower-bound marking and screen-reader sentence that `tokensDisplay` / `costDisplay` produce today (`review-usage-format.ts:16-33`).
2. When a run has no `usage` or a null total, the system shall show "—" with the screen-reader text "unknown", never 0.
3. When `startedAt` and `completedAt` are both set, the system shall show the attempt's wall-clock duration; when either is null, it shall show the duration as unknown (or elapsed-so-far for a `running` run), never 0.
4. When the run has lens records and fewer than 16 stages, the system shall show lens coverage as a chart or meter with "N of M lenses completed" as its accessible text; when the count is unavailable it shall say "Lens count unavailable".
5. When the run has lens records, the system shall show the count of lenses per outcome (succeeded, partial/interrupted, failed) in one chart whose segments have a text legend.
6. When `usage.runs > 1` on a stage or lens, the system shall show the run count.

### 2. Failure and cause callouts

Requirement: operator — sees why an attempt or a lane did not finish cleanly, in words, with the time it can run again — can act without reading logs.

Acceptance criteria:

1. When `run.failure` is set, the system shall show an error callout naming the failure stage, the failure code as a human label (one label per value of `ReviewFailureCodeSchema`, `review-run.schema.ts:43`), and the sanitized message.
2. When a lens or stage stopped on a usage limit, the system shall show a "Usage limit" cause on that lane's card and, when a reset time is known, the reset time in local time and a countdown; when no reset time is known it shall say the reset time is unknown.
3. When a lane stopped on auth, timeout, deadline, no lane with room, missing output, invalid output, source mutation, or a generic lane failure, the system shall show a cause label distinct for each of those classes, not the raw reason string.
4. When a lane ran without a limit check, the system shall show that as a warning note on its card.
5. When a stage's cause string matches none of the known classes, the system shall show it as "Other" with the sanitized text, never hide it.
6. When at least one lane of the run has a cause, the system shall show a run-level summary listing each affected lane and its cause class, above the stage grid.
7. When `headRetry.automaticRetriesStopped` is true, or `headRetry.nextEligibleAt` is set, the system shall keep showing the corresponding notice ("Automatic retries stopped" / "Retry after HH:MM").

### 3. Per-lane detail

Requirement: operator — sees for each stage and lens which lane and model ran, how long it took, and its verdict — can compare lanes and spot substitutions.

Acceptance criteria:

1. When a stage or lens card is shown, the system shall show its status as a status badge, its duration (seconds, or unknown when `durationMs` is null), its lane id and model ("lane default" when the model is null), and its usage.
2. When a stage has `fallback` entries, the system shall show one fallback note per entry with source (pin/pool), lane, model and reason, with the same sentences `fallbackNotes` produces today (`review-stage-lane.ts:27-35`).
3. When the stage requested a non-null model and every model its lane runs reported (contract gap G2) differs from it, the system shall show a "Model substituted: requested X, ran Y" note, naming the reported models in run order (comma-separated). When the requested model is null (lane default) and reported models exist, the system shall show "Lane default ran Y" as plain info, not as a substitution. When no reported model is known, it shall show nothing extra.
4. When per-lane durations are available for two or more lenses, the system shall show them in one comparative chart with a text alternative listing each lens and its seconds.
5. When a lens has an earlier try (`lens-attempt`), the system shall show it as an earlier try of that lens, not count it as coverage (current behaviour, `review-run-detail.component.ts:123-134,155`).
6. When a lens is shown, the system shall keep its "Family" and "Verifier family" line, and the "Weaker evidence · same-family verification" badge only when a loaded finding is `same-family-weaker`.

### 4. GitHub status-sync state (contract gap G1)

Requirement: operator — sees whether the GitHub commit status for this attempt was written, is pending a retry, or failed — knows when PR checks on GitHub are stale.

Acceptance criteria:

1. When the attempt has a status-sync row with `sync_pending = 0` and no error, the system shall show the synced state and description.
2. When the row has `sync_pending = 1` and an `error_summary`, the system shall show a warning callout with the sanitized error summary and the retry time from `retry_at`.
3. When the error summary indicates an auth/permission refusal or a rate limit, the system shall label it as such (classification from the persisted summary or a persisted code, decided by the architect) and otherwise label it "Status sync failed".
4. When the attempt has no status-sync row (dry run, older run, not yet written), the system shall show no status-sync element and no error.
5. When the backend reads the row, the value returned to the renderer shall contain no token or secret text (pass through the existing sanitizer/redaction).

### 5. Larger, responsive detail pane

Requirement: operator on the Electron Reviews page — gets more width for the run detail and a layout that reflows — can read charts and cards without truncation.

Acceptance criteria:

1. When the window is 1200 px or wider with a run open, the detail pane shall be wider than today at the same window width (today: window minus 240 px leading minus 340 px list minus gaps, page capped at 1600 px).
2. When the window is between 768 px and 1199 px, the detail pane shall be at least as wide as today.
3. When the window is below 768 px, exactly one pane shall show; opening a run shows the detail with the "All runs" button, and closing returns to the list (current behaviour).
4. When the detail pane is narrower than the width a stat row needs, the stat tiles and stage cards shall wrap to fewer columns with no horizontal scroll inside the pane.
5. Escape closes the detail, focus moves to the title below 768 px, and focus returns to the run row on close (current behaviour, `review-run-detail.component.ts:111-118,162-165`).

### 6. States

Acceptance criteria:

1. When the detail is loading, the system shall show a loading status; when it fails, an error with Retry that emits `retry` (current behaviour).
2. When the run is `queued` or `running`, the stats shall show unknown/in-progress values, not zeros, and no failure callout.
3. When the run is `partial`, the system shall keep the "Coverage limited. Unchecked paths are not claimed clean." note and pass partial coverage to the findings panel.
4. When the run is `failed`, the failure callout from 2.1 shall be the first content after the header and actions.
5. When a run recorded before lane pools or before usage capture is shown, the system shall render without errors, with family-only lines and "—" usage (current behaviour).

### 7. Contract additions (only where the matrix says "contract gap")

Requirement: renderer — receives the gap data as optional, typed fields — can show it without parsing free text it cannot verify.

Acceptance criteria:

1. When a new field is added to `ReviewRunSchema` or `StageRecordSchema`, it shall be `.optional()` (and nullable where absence and unknown differ), so a run persisted before this change still parses.
2. When a renderer with the new schema receives a run without the new fields, `review:getRun` and `review:listRuns` shall still validate; specs cover absence and presence. The reverse direction (an older renderer receiving new fields) is out of scope: the schemas are `.strict()` (`review-run.schema.ts:76,106`) and backend and renderer ship together in one Electron build.
3. When a stage's lane stopped with a known cause, the cause class and reset time (G3) shall be derived in the backend from the stored reason, sharing only the reset extraction of `reviewLaneStopResetAt` (the `status-failed` match, `Date.parse`, ISO round-trip check, `lanes/review-lane-selection.ts:27-30`). `resetAt` shall be `null` when the reason carries no valid reset; the unknown-reset cooldown fallback (`:30-32`) shall never reach the contract field. The classifier shall tolerate the `Ran without a limit check; ` prefix.

## Data availability matrix

Legend for "Already in contract": yes = typed field reaches the renderer; text = only inside a free-text field; no = not in `ReviewRun` / `StageRecord`.

| Insight | Where persisted / emitted today | Already in contract that reaches the renderer? | Gap | Smallest change to close it | Owning project |
| --- | --- | --- | --- | --- | --- |
| Run-level failure + class | `review_attempts.failure_stage/code/message` (migration `0067_review_failure_records.ts:3-5`); classified by `classifyReviewFailure` (`review-core/src/lib/review-failure.ts:16-45`); mapped `review-query.repository.ts:91` | yes — `ReviewRun.failure {stage, code, message}` (`review-contracts/src/lib/review-run.schema.ts:42-44,90`) | Only presentation (code shown raw) | None (renderer-only): label per code | review-runs-ui |
| Lens lane failure + failure class | Lane runner partial `reason` (`review-lane.runner.ts:159-239`) written to `review_stages.error_summary` for `lens:*` rows (`stages/lens-stage.runner.ts:109-111`) | text — `StageRecord.error` for lens / lens-attempt stages (`review-run.schema.ts:67`; `review-query.repository.ts:79`) | Class only in free text; renderer would duplicate backend regexes | G3: optional `StageRecord.stop: { cause: enum, resetAt: datetime \| null } \| null`, derived in `review-query.repository.ts` | review-contracts, review-core |
| Non-lens lane failure (triage, verification) + class | `review_stages.error_summary` for those stages | no — replaced by "Review stage failed" (`review-query.repository.ts:79`) | Cause dropped at mapping | G3 (same field) derived from the stored summary; the raw text stays masked | review-core |
| Usage-limit stop + reset time | Gateway throws `status-failed: usage-limit (resets at <ISO>)` / `status-failed: auth …` / quota (`review-lane-gateway.ts:284-291`) → stage `error_summary`; in-memory cooldown only (`review-lane-attempt.ts:84-91`, not persisted) | text — in lens `StageRecord.error` | Reset time only in text; non-lens stages masked | G3 `resetAt` | review-core, review-contracts |
| Pre-spawn "at limit" (lane skipped) | Selection fallback `reason: 'at-limit'` in `checkpoint:lane:<stage>` (`review-stage-lane-record.ts:25-27`); gateway "Review lane is at its limit" (`review-lane-gateway.ts:193`) | yes — `StageRecord.fallback[].reason` (`review-run.schema.ts:72`; `review-lanes.schema.ts:121-137`) | None | None (renderer-only) | review-runs-ui |
| Quota / model-pool state (Antigravity gemini vs claude-gpt) | Not on main (no `antigravity-pool` code; grep empty) | no | Data does not exist on main | Depends on #1614 — out of scope | — |
| Current lane limit state (live, not per run) | `review:listLanes` → `ReviewLaneListingEntry.limitState` (`review-lanes.schema.ts:93-106`) | yes, separate RPC with a store action (`review-runs.store.ts:424`), but loaded on demand only from `openSettings()` / drawer retry (`review-runs-page.component.ts:263,287-291`), not on page init | Not per attempt; reflects now, not run time | If D5 admits the element: the detail view must trigger `loadLanes()`; display only labelled "now" | review-runs-ui |
| Timeouts | Gateway `timeout` (15 min poll cap, `review-lane-gateway.ts:271-277`), runner `deadline` (`review-lane.runner.ts:165-232`), run `failure.code = 'lane-timeout'` / `'git-timeout'` | text (lens `error`), yes (run `failure.code`) | Same as lens failure class | G3 | review-core |
| Model fallback (pin / pool skipped) | `checkpoint:lane:<stage>.fallback` | yes — `StageRecord.fallback` | None | None (renderer-only) | review-runs-ui |
| Model substitution (requested vs ran) | Requested: `StageRecord.model`. Reported: per-run `model` in the stage usage document `usage.runs[].model` (`review-lane-usage.ts:14`, read by `review-lane-gateway.ts:258`) | requested yes; reported no — `ReviewUsageTotal` has no model (`review-usage.schema.ts:12-25`) | Reported model dropped in aggregation | G2: optional `StageRecord.ranModels: string[]` (distinct non-null run models, max 16) | review-contracts, review-core |
| GitHub status-sync failure (bot auth / rate limit / other) | `review_status_sync` row: `state, description, sync_pending, retry_at, error_summary, synced_state, updated_at` (`0074_review_status_sync.ts:3-14`); written by `ReviewStatusCoordinatorService.publish` (`status/review-status-coordinator.service.ts:126-183`); read by `sqlite-review.repository.ts:48` | no | Not mapped into `ReviewRun`; failure code (`describeFailure`) not persisted, only sanitized text | G1: optional `ReviewRun.statusSync: { state, syncedState, pending, retryAt, error } \| null` read in `review-query.repository.ts` | review-contracts, review-core |
| Per-lane duration | `review_stages.started_at/ended_at` → `StageRecord.durationMs` (`review-query.repository.ts:78`) | yes (`review-run.schema.ts:66`) | None | None (renderer-only) | review-runs-ui |
| Per-lane verdict | `review_stages.state/outcome` → `StageRecord.status` (`review-query.repository.ts:68`) | yes | None | None (renderer-only) | review-runs-ui |
| Per-lane usage / runs | `checkpoint:lane:<stage>.usage` → `StageRecord.usage` | yes (`review-run.schema.ts:74`) | None | None | review-runs-ui |
| Attempt timing (created/started/completed/deadline) | `review_attempts.queued_at/started_at/ended_at/deadline_at` | yes (`review-run.schema.ts:92-95`) — not displayed today | None | None (renderer-only) | review-runs-ui |
| Head retry / backoff | `review_heads.failure_count/next_eligible_at` | yes — `ReviewRun.headRetry` | None | None | review-runs-ui |
| `lane_outcome_records` (verdict, failure_class, budget_stopped) | `lane_outcome_records` (migration `0054_lane_outcome_records.ts`), written by `libs/backend/lane-outcomes` | no | No join key from review stage to lane run | Not proposed (see Out of scope); stage-level data covers the same causes | — |
| Contract fields declared but never filled: `postedCount`, `suppressedCount`, `laneAvailability`, `lastPoll`, `health` | Not mapped anywhere (grep in review-core / electron empty) | declared optional, always absent | Would be invented data if shown | Not used by this task | — |

## Non-functional requirements

- Accessibility: every chart has a text alternative carrying the same numbers; unknown values read "unknown" to screen readers (existing pattern `review-run-detail.component.ts:20`); cause labels are text, not colour alone.
- Compatibility: runs persisted before lane pools, before usage capture, and before this change render without errors; new contract fields are optional.
- Security: status-sync and stop-cause values shown in the renderer pass the existing sanitizer (`sanitizeReviewFailureMessage`) or the query repository redaction (`review-query.repository.ts:39-42`).
- Electron first: the visual review covers empty (no run selected), running, failed and partial runs in the Electron app only.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| --- | --- | --- |
| Operator running PR reviews in Electron | Why a run or lane failed and when it can run again, without logs | A failed / partial run names each cause and reset time on screen |
| Maintainers of review-core / review-contracts | Small, optional contract growth that does not break older rows | Contract specs pass with and without the new fields |
| Lane implementers (codex) and reviewer (kimi) | Checkable criteria and an explicit gap list | Every criterion maps to a spec or a screenshot |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Cause parsing drifts from the reason strings the runner and gateway write | MEDIUM | MEDIUM | Architect places classification beside `reviewLaneStopResetAt` in review-core and adds specs with each literal reason from `review-lane.runner.ts` / `review-lane-gateway.ts`; owner: software-architect |
| Unmasking non-lens stage errors leaks raw text | LOW | HIGH | Expose only the cause class and reset time for non-lens stages, never the text; owner: backend lane, checked by code-logic review |
| Widening the detail pane squeezes the runs list below usable width | MEDIUM | MEDIUM | Visual review at 768, 1024, 1280, 1600+ px in Electron; owner: visual-reviewer |
| Contract `.strict()` schemas reject a field one side does not know | LOW | HIGH | Fields optional; schema specs for absence and presence; owner: backend lane |
| Parity loss during the rewrite | MEDIUM | MEDIUM | Each `parity-inventory.md` row keeps its existing spec or gets a new one; owner: team-leader |

## Decisions

- D1 — Stop causes are classified in the backend (G3), not parsed in the renderer. Options: renderer regex on `StageRecord.error` (zero backend change) vs a backend-derived optional field. Evidence: the reset parser already lives in `review-lane-selection.ts:26-34`; non-lens stage errors are masked before they reach the renderer (`review-query.repository.ts:79`), so a renderer-only parser cannot cover triage/verification. Reversible: yes (optional field).
- D2 — Model pool state (Antigravity gemini vs claude-gpt) is out of scope: no code on main; depends on #1614. Reversible: yes, a follow-up.
- D3 — `lane_outcome_records` is not joined: there is no attempt/stage key on review lane spawns (`review-lane-gateway.ts:209-211`). Reversible: yes.
- D4 — Declared-but-unfilled `ReviewRun` fields (`postedCount`, `suppressedCount`, `laneAvailability`, `lastPoll`, `health`) are not displayed, since showing them would show invented or always-absent data.
- D5 — Live lane `limitState` from `review:listLanes` may be shown only labelled as current state, never as the state at run time; the architect/designer decides whether it appears at all.
- D6 — "Larger" is specified as relative to today's width at the same window size (criterion 5.1/5.2); no pixel target was given, so none is invented.
- D7 — Status-sync failure labelling (4.3) may derive from the persisted `error_summary` or a newly persisted code; the architect picks, since the code is currently in memory only (`review-status-coordinator.service.ts:161`).

## Open questions

- Should status-sync show only on live runs, or also on dry runs where a row may exist? (architect, from `review-status-coordinator.service.ts` call sites.)
- Should the detail pane collapse the repositories pane earlier (for example below 1400 px) to gain width? (ui-ux-designer.)

## Handoff

- Next specialist: software-architect, then ui-ux-designer.
- Why: the three contract gaps (G1 status sync, G2 ran models, G3 stop cause) need a field shape and placement, and the stats layout needs a visual spec before codex lanes implement.

## Appendix: Reusable components (`@ptah-extension/ui`, `libs/frontend/ui/src`)

No other chart library is used in the renderer; charts live in `libs/frontend/ui/src/lib/charts/`.

| Component | Selector | Inputs (main) |
| --- | --- | --- |
| Stat | `ptah-stat` (`charts/stat.component.ts`) | `label`*, `value`*, `unit`, `delta`, `trend`, `tone`, `hint`, `detail`, `size`, `layout`, `accuracy`, `accessibleValue`, `loading`, `error`, `placeholder`, `valueFormat`, `valueTone`, `polarity`, `appearance`, `headingLevel` |
| Stat card | `ptah-stat-card` (`surfaces/stat-card.component.ts`) | `label`*, `value`*, `hint`, `trend`, `direction`, `size` (default/dense), `loading`, `error`, `icon` (Lucide), `tone` |
| Meter | `ptah-meter` (`charts/meter.component.ts`) — used today | `value`*, `max`*, `label`*, `unit`, `tone`, `size`, `showValue`, `hideLabel`, `valueText`, `barRole`, `marker`, `segments`, `unreported` (none/partial/missing), `indeterminate`, `track` |
| Ring | `ptah-ring` (`charts/ring.component.ts`) | `value`*, `max`*, `label`*, `tone`, `size`, `centerText`, `subText`, `valueText`, `thresholds`, `indeterminate` |
| Donut | `ptah-donut` (`charts/donut.component.ts`) | `segments`* (`PtahChartSegment[]`), `label`*, `centerCaption` |
| Stacked bar | `ptah-stacked-bar` (`charts/stacked-bar.component.ts`) | `segments`*, `label`* |
| Sparkline | `ptah-sparkline` (`charts/sparkline.component.ts`) | `values`*, `label`*, `tone`, `area`, `size`, `valueFormat` |
| Instrument band | `ptah-instrument-band` (`patterns/instrument-band/instrument-band.component.ts`) | `segments`, `loading`, `ariaLabel` |
| Alert / callout | `ptah-alert` (`foundation/alert.component.ts`) | `tone`, `title`, `compact`, `headingLevel`, `live` |
| Status badge | `ptah-status` (`badge/status.component.ts`) | `status`*, `label`, `appearance`, `size` |
| Badge | `[ptahBadge]` directive — used today | `appearance`, `size`, `tone` |
| Button | `button[ptahButton]` — used today; `button[ptahIconButton]` | `variant`, … |
| Description list | `ptah-description-list` / `div[ptahDescriptionItem]` (`patterns/description-list/`) | `items`, `divided`, `density`, `emptyText`, `ariaLabel`; item: `term`*, `value`, `mono`, `truncate` |
| Disclosure | `ptah-disclosure` (`patterns/disclosure/`) | `label`*, `description`, `keepAlive`, `size`, `align`, `region` |
| Countdown | `ptah-countdown` (`time/countdown.component.ts`) | `deadline`*, `urgentBelowMs`, `format`, `label`, `layout`, `size` |
| Timer / duration | `ptah-timer` (`time/timer.component.ts`) | `startedAt`*, `endedAt`, `durationMs`, `format`, `label`, `unknownReason`, `description` |
| Relative time | `ptah-relative-time` (`time/relative-time.component.ts`) | `value`* |
| Surface card / tile / section | `ptah-surface-card`, `ptah-surface-tile`, `ptah-surface-section` | card: `variant`, `padding`, `density`, `tone`, `toneBorder`, `spine`, `elevation`, `ariaLabel`; tile: `selected`, `density` |
| Card grid | `[ptahCardGrid]` | layout directive |
| State panel | `ptah-state-panel` — used on the page | `state`, `body`, `actionLabel` |
| Inbox layout | `ptah-inbox-layout` (`surfaces/inbox-layout.component.ts`) — hosts the pane | `listLabel`*, `detailLabel`*, `leadingLabel`, `hasLeading`, `leadingWidth`, `listWidth` (default 320), `detailOpen`; tiers at 768 px and 1200 px |
| Skeleton / spinner | `ptah-skeleton`, `ptah-spinner` | loading states |

`*` = required input.
