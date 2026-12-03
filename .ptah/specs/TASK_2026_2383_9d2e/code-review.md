# Code Review — TASK_2026_2383_9d2e (review panel insights)

Independent code-logic review of the uncommitted diff on `feat/review-panel-insights`
(`.ptah/specs/TASK_2026_2383_9d2e/review-diff.patch`, 1927 lines), read against the real
worktree files. READ-ONLY: no source was edited.

## Verdict: APPROVE

| Metric | Value |
| --- | --- |
| Overall score | 8/10 (sound band 7-8: faithful to the approved design, all focused checks green; held back by three requirement-letter↔design conflicts and one a11y duplication) |
| Blocking | 0 |
| Serious | 0 |
| Minor | 6 |
| Nit | 5 |

## Scope examined

- Contract: `review-run.schema.ts` (3 new optional fields), `review-contracts.spec.ts`.
- Backend: `review-stop-cause.ts` (+spec), `review-lane-selection.ts` refactor,
  `review-status-sync-read.ts` (+spec), `review-query.repository.ts` `mapRun` (+spec),
  `sqlite-review.repository.ts` export.
- Renderer: rewritten `review-run-detail.component.ts`, 11 new files under
  `components/detail/`, `review-pane-tier.ts`, `review-stage-lane.ts`,
  `review-runs-page.component.ts`, and the four touched spec files.
- Cross-checked against: `task-description.md` (Req 1-7), `implementation-plan.md`
  (AD1-AD7), `design-spec.md` (§3-§9, §13), `parity-inventory.md` (52 rows),
  `decisions.md` (O1-O30).

## Checks run (lane-permitted only)

| Check | Result |
| --- | --- |
| `npx tsc --noEmit --project libs/backend/review-contracts/tsconfig.lib.json` | clean |
| `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` | clean |
| `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` | clean |
| `npx tsc --noEmit` spec tsconfigs (all three projects) | clean except the 7 known pre-existing TS2737 BigInt errors in `libs/shared` (accepted, not reported) |
| `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <8 changed/new specs>` | 67 tests pass (metrics, cause-presentation, stage-lane, cause-summary, status-sync, run-detail, failure-display, page) |
| `npx eslint <all changed files>` | 0 errors; 28 `explicit-member-accessibility` warnings, same level as pre-existing code in the project |

SQLite-backed suites were not run locally (better-sqlite3 Electron ABI — accepted
limitation O21); the query-repository spec was verified by reading and is type-clean.

## Findings

| ID | Severity | File:line | Problem | Evidence | Concrete fix |
| --- | --- | --- | --- | --- | --- |
| CL-1 | Minor | `libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.ts:71-92` | Req 2.4 ("show that as a warning note **on its card**") is not met: `stop.limitCheckSkipped` has no rendering branch on the stage/lens card. A lens that ran without a limit check shows nothing on its card — not even when it also failed (the cause chip covers only `stop.cause`). The note exists only aggregated in the run-level cause summary. | `view()` computes `model`, `cause`, `reason` but never reads `limitCheckSkipped`; the note is built only in `review-cause-presentation.ts:43-47`. Design 5.1/5.3 (user-approved, O15) places the note in the summary, so this is a requirement-letter↔approved-design conflict; the card of an unchecked lane is silent. | Either render the ShieldOff "Ran without a limit check" chip on the card when `stage.stop?.limitCheckSkipped`, or amend Req 2.4 to name the cause-summary location. Team-leader call. |
| CL-2 | Minor | `libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.ts:89` + template `:61-63` | Req 2.2 asks for the reset time **and a countdown** with the usage-limit cause on the lane's card. The card chip detail is the plain string `usageResetDetail(...)` ("Resets 18:00"); the countdown exists only in the cause-summary row (`review-cause-summary.component.ts:22,41`). Design 5.1's own detail line is "Resets 18:00 (in 1h 12m)" — the card drops the "(in …)" part. | `detail: stop === 'usage-limit' ? usageResetDetail(stage.stop?.resetAt, Date.now()) : presentation.detail` — no `ptah-countdown` is imported by the card. | Append a `ptah-countdown` (future resets only, same guard as `futureReset`) to the card's usage-limit cause line, or confirm the summary-level countdown satisfies 2.2 and amend the wording. |
| CL-3 | Minor | `libs/frontend/review-runs-ui/src/lib/components/detail/review-status-sync.component.ts` (template) + `review-cause-presentation.ts:84` | Req 4.2: the retrying callout shall show "the sanitized error summary and the retry time". The alert body renders only the kind label, retry time and the stale-PR note; `sync.error` (already sanitized at write, re-redacted and capped at 300 in `review-status-sync-read.ts:13-15`) is never displayed in any state. | `statusSyncPresentation` returns `{state,label,tone,title}` with no error text; template renders `{{ vm.presentation.label }}` only. Design 5.4's retrying row (title + kind label + retry time) sanctions the omission — another requirement-letter↔design conflict. | Show `sync.error` in the retrying/failed alert body (it is bounded and redacted), or amend Req 4.2 to the label-only presentation. |
| CL-4 | Minor (a11y) | `libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.ts:20-23` and `:27` | Duplicated screen-reader announcement: each cause row (and note row) renders the visible badge label, lanes and detail text, then an `sr-only` span repeating "{label}. {detail}". A screen reader announces the label and detail twice per row. Design 5.1's "SR text = {label}. {detail}" intends that string to *be* the accessible text, not an addition to it. | `<span class="ptah-badge-text">{{ row.presentation.label }}</span>` … `<p class="text-base-content">{{ row.detail }}…` … `<span class="sr-only">{{ row.presentation.label }}. {{ row.detail }}</span>` — none of the visible parts is `aria-hidden`. | Drop the `sr-only` span (the visible text already reads label + detail), or `aria-hidden="true"` the visible badge/detail and keep the span. |
| CL-5 | Minor | `libs/frontend/review-runs-ui/src/lib/components/detail/review-failure-callout.component.ts:14` | A countdown is rendered for a **past** `nextEligibleAt`: `formatDuration` clamps negatives to "0s" (`libs/frontend/ui/src/lib/time/format-duration.ts:23`), so an already-eligible retry reads "Retry after 14:00 (in 0s)". The cause summary guards future-only (`review-cause-summary.component.ts:41`); the callout does not. A past `nextEligibleAt` is the common case once the backoff expires. | `@else if (item.retryAt) { <p>Retry after {{ item.retryTime }} (<ptah-countdown [deadline]="item.retryAt" …/>)</p> }`. Aside: the no-failure retry notice (`review-run-detail.component.ts:43`) has no countdown at all — inconsistent with design §9, though identical to old behaviour. | Render the countdown only when `Date.parse(retryAt) > Date.now()`; consider the same guard (or a shared retry-notice component) for the shell notice. |
| CL-6 | Minor | `libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.ts:91` rendered at `:64` | The card's raw reason line prints the full sanitized `stage.error` (up to 300 chars). Design 5.1 copy rules cap raw text at "sanitized, 160 chars, `title` for the rest" — implemented in the cause summary (`review-cause-presentation.ts:58`) but not on the card, so the same error renders at two lengths in one pane. | `reason: exposeReason && showReason ? stage.error : …` with no slice/title. | Apply the same `{ text: error.slice(0,160), title }` treatment to `vm.reason`. |
| CL-7 | Nit | `review-cause-summary.component.ts:15`; `review-cause-presentation.ts:73-76` | Heading/badge edge cases: a summary containing only notes (e.g. a succeeded run with one limit-check skip) still heads "Why lanes stopped"; non-lens-only causes yield the badge "0 of 0 lenses". Also `causeLensCount` counts a cut stage list (≥16 records) that `lensCount` refuses as unavailable (`review-run-metrics.ts:31-35`) — the two lens counts can disagree on capped runs. | `causeLensCount` has no STAGE_LIMIT guard and no zero-total suppression. | Hide the count badge when `total === 0`; consider the same ≥16 guard as `lensCount`. |
| CL-8 | Nit | `review-status-sync.component.ts` (written branch) | The "written" state renders as its own row above the summary, not as the quiet meta-row item of design 3.1 block 6 / 5.4, and appends the raw `syncedState` enum ("success") as bare text after the description. | Template: `<p>GitHub status: <ptah-status …/> {{ vm.description }} {{ vm.syncedState }}</p>` inside `div.mt-4`. | Move the written fact into the description-list meta row (or accept the placement and update the design note); drop or badge the raw enum. |
| CL-9 | Nit | `libs/backend/review-core/src/lib/persistence/review-status-sync-read.ts:12-14` | The token/Bearer/key=value redaction regexes are a copy of `review-query.repository.ts:41-44` (`redact`). Verified identical today, but a security-relevant pattern now lives in two places and can drift. The plan (component 3) said to apply the existing `redact`. | Side-by-side read of both files. | Export one shared helper (e.g. from `publication-text.ts` or the query repository) and use it in both. |
| CL-10 | Nit | `review-lane-card.component.ts:11-13,18` | Undesigned addition: a "{n} findings" line per lens card, absent from design 3.1 block 12 and §9 copy. It renders only when loaded findings match the lens scope, so it is harmless, but it is UI no artifact asked for. | `findingCount` computed + `@if (findingCount(); as count)` block. | Confirm with the designer/team-leader; otherwise drop the line. |
| CL-11 | Nit | `review-run-header.component.ts:14` | Parity-inventory row 4 wording drift: the title's sr-only "PR " prefix is now visible text "PR #N". Design §9 sanctions the visible copy ("PR #{n} {title|review}"), so behaviour is fine; the inventory row ("with sr-only 'PR'") is stale. | Old: `<span class="sr-only">PR </span>#{{…}}`; new: `PR #{{ run().prNumber }} …` visible. | Update the parity row wording; no code change. |

## Five logic questions

### 1. How does this fail silently?

- `readReviewStatusSync` swallows every failure — missing table, malformed row, invalid
  `retry_at` (`new Date(x).toISOString()` RangeError), contract-oversized description —
  into `undefined` (`review-status-sync-read.ts:24-26` try/catch). The run then renders
  exactly as if no row existed: a corrupt row hides the very failure this feature exists
  to surface. Accepted by AD5 (a bad row must not blank the run list), but it is the
  design's silent-degradation point; there is no log on the read path.
- `classifyReviewStageStop` maps any unrecognised reason to `other`
  (`review-stop-cause.ts:29`). A future gateway/runner literal silently degrades to
  "Other" instead of a precise class; for masked non-lens stages the operator then sees
  only "Other" with no text (by design). Table-driven spec pins today's literals.
- `ranModels` drops stored models that fail `ReviewModelIdSchema.safeParse`
  (`review-query.repository.ts:75`): an out-of-pattern model id vanishes from the
  substitution note, potentially hiding a substitution (assumption A2 accepted this).
- An unreadable lane-record JSON is skipped wholesale (`review-stage-lane-record.ts:137-138`)
  → no lane line, no `ranModels`, no usage for that stage. Pre-existing, unchanged.

### 2. What user action produces unexpected behaviour?

- Resizing across 1800 px moves the repository filter between the list-header select and
  the leading pane; selection is preserved through `store.repoFilter` (proven by the new
  page spec). No action produces data loss.
- Escape, focus-to-title below 768 px, focus return on close, live-rerun confirm, and the
  disabled states of both rerun buttons behave as before (specs green). The confirm dialog
  sits outside the `aside` in both old and new markup, so the Escape handler scope is
  unchanged.
- Toggling the coverage-notes disclosure persists across run switches while the note count
  stays on the same side of 4 (model input only re-sets when the bound value changes).
  Standard `model()` behaviour; cosmetic.

### 3. What input data produces a wrong answer rather than an error?

- `status-failed: usage-limit (resets at <non-round-trip date>)` → `resetAt: null` →
  "Reset time unknown" although a reset was stated. The gateway writes `toISOString()`
  form, so only hand-edited/foreign rows hit this; Req 7.3 mandates the round-trip check.
- A lane failure whose message happens to contain "Review lane is at its limit"
  classifies as `usage-limit` (`review-stop-cause.ts:27`). Heuristic, plan-sanctioned;
  A1 (spawn wrapper preserves the message, `review-lane-usage.ts:39-40`) verified true.
- Donut buckets `skipped`/`superseded` lenses as "Partial or interrupted"
  (`review-run-metrics.ts:44-45`) — the design's closed 4-outcome enum forces this;
  a superseded lens reads as partial.
- Two lenses stopped on the same lane id produce one lane entry in the grouped row
  (dedupe by lane id, `review-cause-presentation.ts:56`) while the badge counts both
  lenses — cosmetic mismatch, not a wrong number.
- `attemptDuration` with `end < start` (clock skew) returns unknown instead of a negative
  duration (`review-run-metrics.ts:20`) — correct.

### 4. What happens when a dependency fails?

- Status-sync table absent/unreadable, row invalid, or value over contract bounds →
  `statusSync` omitted, run still parses (try/catch + `safeParse`, AD5). Verified against
  `review-status-sync-read.spec.ts` cases by reading; the spec passes type-check.
- Lane usage document invalid/overflowed → one synthetic unknown partial run
  (`review-stage-lane-record.ts:67-74`); `ranModels` empty → field omitted; stage total
  reads partial. Old payloads without `stop`/`ranModels`/`statusSync` parse (contract
  spec, absence/presence/null cases) and render through the legacy fallbacks.
- RPC handler and renderer store re-parse results with the same schema
  (`review-rpc.schema.ts:71,84`), so the new optional fields pass through with no handler
  or store edit; an older renderer is out of scope by design (strict schemas, one build).
- `PTAH_CLOCK` is required by timer/countdown/relative-time; the app provides it and all
  three spec files now stub it. The only other consumer (`app.routes.spec.ts`) does not
  render the components. No unstubbed render path found.

### 5. What is missing that the requirements never mentioned?

- Auth stops carry `resetAt` through G3 but no presentation shows it (design 5.1 gives
  auth a fixed sentence). The data crosses the boundary unused.
- The `failed` status-sync presentation (`pending=false` + error, kind ≠ superseded) is
  unreachable with today's writer — every error path persists `syncPending: true`
  (`review-status-coordinator.service.ts:174`); only the superseded row writes
  `pending=false` with an error summary, and it short-circuits on `kind` first
  (`review-cause-presentation.ts:82`). Defensive dead state, correctly implemented.
- No live refresh: stops and status-sync appear only on `review:getRun` reload (declared
  out of scope).

## Trust-boundary and parity verification (no findings)

- Masked non-lens stages: `stop` is classified from the raw `error_summary` before the
  mask (`review-query.repository.ts:74` vs `:83`); only the enum, ISO reset and boolean
  cross. The card's fallback branch (`review-stage-card.component.ts:91`) can only emit
  the masked string 'Review stage failed', and only when `stop` is absent — unreachable
  from the new backend. Cause-summary details are gated on `isLensRecord`
  (`review-cause-presentation.ts:57`). Verified: no raw masked text reaches the renderer.
- Lens error text is sanitized at write (`lens-stage.runner.ts:109-111,118`); the
  sanitizer's path regex cannot mangle the ISO reset (no `/` in it), so G3 reset
  extraction works on stored text. Status-sync error is sanitized at write
  (`review-status-coordinator.service.ts:160`), re-redacted and capped at 300 on read.
- `reviewLaneStopResetAt` refactor is semantics-identical (missing/invalid/past reset →
  cooldown; valid future → reset); the cooldown never reaches the contract field
  (`parseStopResetIso` has no `now`).
- Wrong-lens detection: current lens = `name 'lenses'` + scope, earlier try =
  `lens-attempt`, consistently in `mapRun` (`:77-78`), metrics, cause presentation and
  cards; earlier tries never count as coverage (spec-covered).
- Parity: all 52 inventory rows traced to the new components — region/Escape/focus,
  back button, rerun buttons + confirm + error, failure callout with stage/label/code,
  retry notices (both failure and no-failure paths), loading/error states, lens count
  incl. the ≥16 "unavailable" rule, usage figures with ≥/sr-only/unknown-never-0,
  partial note + coverage notes disclosure, stage/lens cards (label mapping, seconds,
  usage + "N runs", lane line, family-only, fallback sentences), weaker-evidence badge
  from findings only, findings states, placeholders, testids. The `track $index` change
  also removes a latent duplicate-key crash the old `name:scope` track had with two
  earlier tries of one lens. No parity loss found; CL-11 records one stale wording.
- Timers/countdowns: countdowns exist only on future usage-limit rows (≤16 stages),
  one retry countdown, one duration timer (clock held only while running), four
  relative-times; `injectPtahClock` releases on cleanup; the tier helper removes its
  resize listener on destroy. No leak found.

## Decisions

- The task brief names the deliverable `code-review.md` with verdict APPROVE/REVISE and a
  findings table; the role default (`code-logic-review.md`, APPROVED/NEEDS_REVISION) is
  overridden by the spawner's explicit contract, which the exit check enforces. Reversible: yes.
- CL-1/CL-2/CL-3 are scored Minor, not Serious: in each case the approved design
  (user-approved at O15, refined at O23/O26) deliberately places the element where the
  implementation puts it, and the information is present in the pane. They are recorded so
  the team-leader can reconcile the stale requirement sentences (or order the card-level
  additions). Reversible: yes.
- Not reported per the brief: SQLite-backed specs unrunnable locally (O21); the 7
  pre-existing TS2737 BigInt errors in `libs/shared`.
- Pre-existing noise observed but not counted: `review-failure-display.spec.ts` logs
  `TypeError: this.runs.selectedAttemptId is not a function` from a findings-store effect —
  the stub predates this diff (unchanged on main) and the suite passes.

## Residual uncertainty

- Visual/geometry claims (Req 5.1/5.2 widths, glass-scene contrast, ring/meter rendering)
  are verified only as code matching design 3.2/§4 inputs; the Electron visual review owns
  the rendered check.
- The backend classifier and reader specs were type-checked and read line-by-line but not
  executed here (lane permits only the review-runs-ui jest config); O22/O24 record the
  coordinator's green runs of those suites.
- `main` has since merged #1614, which overlaps `review-lane-selection.ts` (O28); this
  review covers the diff against the branch base, not the upcoming rebase.
