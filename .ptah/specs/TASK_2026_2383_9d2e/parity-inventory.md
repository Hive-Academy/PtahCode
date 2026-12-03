# Parity Inventory - TASK_2026_2383_9d2e

Surface rebuilt: Electron Reviews page, run-detail pane —
`libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts` (RD),
helpers `review-stage-lane.ts` (SL) and `review-usage-format.ts` (UF), and the detail-pane parts of
`review-runs-page.component.ts` (RP). All paths below are relative to
`libs/frontend/review-runs-ui/src/lib/components/` unless stated. Specs: RD-spec =
`review-run-detail.component.spec.ts`, FD-spec = `review-failure-display.spec.ts`, SL-spec =
`review-stage-lane.spec.ts`, UF-spec = `review-usage-format.spec.ts`, RP-spec =
`review-runs-page.component.spec.ts`.

| Capability | Where today (file:line) | Backing RPC / API / contract field | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Detail is a labelled region (`aside role=region`, labelled by title) | RD:22 | — | keep | TBD by design | new test needed |
| Escape closes the detail (emits `closed`) | RD:22, RD:162-165 | output `closed` | keep | same component | RD-spec: "labels partial coverage and same-family verification, and closes on Escape" |
| "All runs" back button below 768 px | RD:24 | output `closed` | keep | header | new test needed |
| Title "PR #N title" with visible "PR #N" (design §9; was sr-only "PR"), fallback "review", focusable (`tabindex=-1`) | RD:25 | `ReviewRun.prNumber`, `prTitle` | keep | header | new test needed |
| Subline owner/name · short SHA (10 chars, mono) · Poll/Manual; tooltip "Attempt <id>" | RD:26 | `repo`, `headSha`, `trigger`, `attemptId` | keep | header / summary | new test needed |
| Run status badge with ink colour dot and label | RD:28, RD:119-120 | `ReviewRun.status`; `RUN_STATUS_INK`, `reviewStatusLabel` (`review-runs-list.component.ts`) | keep (may become `ptah-status`) | header | new test needed (`data-testid=review-detail-state`) |
| "Rerun dry run" button, disabled while a rerun runs, tooltip on CodeRabbit | RD:31 | `store.rerun(attemptId, true)` → RPC `review:rerun` | keep | action bar | new test needed |
| "Rerun live" button, disabled while running, without token, or when publication paused | RD:32 | `store.hasToken()`, `store.settings().globalPublicationPaused` | keep | action bar | RD-spec: "asks before starting a live rerun" |
| Live-rerun confirmation dialog (requires permissions) → starts live rerun | RD:94, RD:152 | `ReviewConfirmDialogComponent`; `store.rerun(attemptId, false)` | keep | same | RD-spec: "asks before starting a live rerun" |
| Rerun error alert "Rerun could not be started." | RD:34 | `store.rerunState() === 'error'` | keep | action bar | new test needed |
| Run failure alert "Failed in {stage}: {message} ({code})" | RD:35-37 | `ReviewRun.failure` | keep (restyled as callout with code label) | failure/cause area | FD-spec: "shows the stage, message, and code in run details" |
| "Automatic retries stopped" notice | RD:38 | `ReviewRun.headRetry.automaticRetriesStopped` | keep | failure/cause area | new test needed |
| "Retry after HH:MM" notice (24 h local) | RD:39, RD:99 | `ReviewRun.headRetry.nextEligibleAt` | keep | failure/cause area | new test needed |
| Loading state "Loading run details…" (`role=status`) | RD:40 | input `loadState` | keep | same | new test needed |
| Load error with Retry emitting `retry` | RD:41 | input `loadState`, output `retry` → `store.loadRun` (RP:237) | keep | same | new test needed |
| Coverage section heading + "N of M lenses completed" | RD:43-45, RD:130-134 | `ReviewRun.stages` (lens records) | keep | stats area | RD-spec: "counts lenses from the lens records and shows coverage as notes" |
| "Lens count unavailable" when no lens record or ≥16 stages (cut list) | RD:46, RD:132, RD:13 | `stages.length` vs `STAGE_LIMIT` 16 | keep | stats area | RD-spec: "shows no lens count when the run has no lens record" |
| Lens progress meter (`ptah-meter`, progressbar role) | RD:48 | lens counts | keep (may become ring/donut) | stats area | new test needed |
| Run usage line: tokens · cost, with unknown "—"/"unknown" | RD:49, RD:150-151, UF:16-33 | `ReviewRun.usage` | keep | stats tiles | RD-spec: "shows the run total in the coverage section and each stage and lens usage"; "shows unknown values as a dash, never 0"; "renders an older run without usage: a dash total and no stage usage lines" |
| Partial usage marker "≥", title tooltip and sr sentence (usageFigure template) | RD:20, UF:19-21, UF:29-31 | `tokensPartial`, `costPartial` | keep | stats tiles | RD-spec: "marks a partial cost beside an exact token total, with a title and a screen reader sentence"; UF-spec: "marks only the cost when only the cost is partial", "marks only the tokens when only the tokens are partial" |
| Token grouping (en-US), cost decimals (2 at ≥$1 / zero, 4 below) | UF:13-38 | `ReviewUsageTotal` | keep | `review-usage-format.ts` (unchanged) | UF-spec: "shows an exact total grouped", "uses two decimals at or above $1 and four below", "shows a known zero as $0.00", "shows a known zero as 0 tokens" |
| Unknown never shown as 0 (tokens/cost) | UF:11, UF:17, UF:27 | — | keep | same | UF-spec: "shows unknown, never 0, for missing usage or a null total", "shows unknown, never $0.00, …" |
| Partial-run note "Coverage limited. Unchecked paths are not claimed clean." | RD:50 | `status === 'partial'` | keep | stats / cause area | RD-spec: "labels partial coverage and same-family verification, and closes on Escape" |
| Coverage notes list (mono, break-all) | RD:51-52 | `ReviewRun.coverage` | keep (may collapse into disclosure) | stats area | RD-spec: "counts lenses from the lens records and shows coverage as notes" |
| Stages section; "Stage history unavailable." when none | RD:54-55, RD:125 | `stages` minus lens records | keep | stage grid | new test needed |
| Stage grid responsive columns 1 / 2 (≥768) / 4 (≥1400) | RD:56 | — | move (columns redefined by design for the wider pane) | stage grid | visual review |
| Stage card: ink dot + stage label | RD:58, RD:153-160 | `StageRecord.name/scope/status` | keep | stage card | RD-spec: "labels an earlier lens try in the stage grid without counting it as lens coverage" |
| Stage label mapping incl. "Earlier lens try (scope)" | RD:153-160 | `StageRecord.name`, `scope` | keep | stage card | same as above |
| Stage status label + duration in seconds (rounded) | RD:59, RD:121 | `StageRecord.status`, `durationMs` | keep | stage card | new test needed |
| Stage usage line with "N runs" when runs > 1 | RD:60 | `StageRecord.usage` | keep | stage card | RD-spec: "shows the run total in the coverage section and each stage and lens usage" |
| Stage lane line: lane · model / "lane default" · family (triage, verification only) | RD:61-62, SL:21-24 | `StageRecord.lane/model/family` | keep | stage card | RD-spec: "shows lane, model, triage family and fallback notes on a run recorded after lane pools"; SL-spec: "gives lane, model and, when asked, the family", "gives a null model for the lane default", "gives nothing for older and lane-less records" |
| Family-only line on records before lane pools | RD:63 | `StageRecord.family` | keep | stage card | RD-spec: "renders a run recorded before lane pools with the family only" |
| Nothing added to stages that run no lane | RD:61-64 | — | keep | stage card | RD-spec: "adds nothing to stages that run no lane" |
| Fallback notes (pin / pool sentences, "Ran on X." / "No lane ran.") | RD:64, RD:78, SL:10-35 | `StageRecord.fallback` | keep | stage / lens card | SL-spec: "writes the pin sentence with and without a model", "writes one pool sentence per skipped entry", "says no lane ran when every entry was skipped", "gives no notes for older records" |
| Stage error text (`role=status`) | RD:65 | `StageRecord.error` | keep (rendered as classified cause + text) | stage card | new test needed |
| Lenses section; "Lens records unavailable." | RD:69-81, RD:123 | lens `StageRecord`s | keep | lens grid | RD-spec: "shows no lens count when the run has no lens record" |
| Lens grid columns 1 / 2 (≥1100) | RD:70 | — | move (redefined by design) | lens grid | visual review |
| Lens card: name, status, duration, usage, lane/model | RD:71-76 | lens `StageRecord` | keep | lens card | RD-spec: "shows each lens outcome and sanitized reason" |
| Lens "Family: X · Verifier family: Y" ("Unavailable" fallback) | RD:77, RD:161 | `StageRecord.family`, verification stage family | keep | lens card | new test needed |
| Lens fallback notes and error reason | RD:78-79 | `fallback`, `error` | keep | lens card | RD-spec: "shows each lens outcome and sanitized reason" |
| "Weaker evidence · same-family verification" badge only from findings | RD:82, RD:145 | `ReviewFinding.verification === 'same-family-weaker'` | keep | lens section | RD-spec: "shows the badge when one finding is marked same-family-weaker", "hides the badge when the verifier family equals a lens family but no finding is same-family-weaker", "hides the badge when the run has no findings" |
| Findings section with loading / error + Retry (`retryFindings`) / panel | RD:84-89 | inputs `findings`, `findingsState`; `review:listFindings` | keep | same | RD-spec: "renders the findings loaded for the selected run", "shows findings loading and error states without raw errors", "emits retryFindings from the findings error Retry button"; RP-spec: "loads and renders findings for the run opened from the list", "retries the findings load from the drawer error state" |
| Partial coverage passed to findings panel (0/0 when no lens on a partial run) | RD:88, RD:139-143 | `status`, lens counts | keep | same | RD-spec: "labels partial coverage and same-family verification, and closes on Escape" |
| "Walkthrough preview unavailable." placeholder | RD:90 | — | keep | same | new test needed |
| "Artifact list unavailable." placeholder | RD:91 | — | keep | same | new test needed |
| Focus moves to title on open below 768 px | RD:111-116 | `matchMedia('(max-width: 767.98px)')` | keep | same | new test needed |
| Focus returns to the run row on close | RD:118 | — | keep | same | RD-spec: "returns focus to the run row after the layout update that follows its removal" |
| Detail pane hosted in `ptah-inbox-layout` third column, fluid width; leading 240 px from 1200 px, list 340 px from 768 px | RP:104-113; `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts:9-47` | `[leadingWidth]=240`, `[listWidth]=340` | move (widths/breakpoints changed by design to enlarge detail) | RP / inbox-layout inputs | visual review + new test needed |
| Page width cap `max-w-[1600px]`, padding 4 / 6 (≥768) | RP:51 | — | move (cap may be raised by design) | RP | visual review |
| Detail open state drives single-pane mode below 768 px | RP:112 | `store.selectedRun() !== null` | keep | RP | new test needed |
| Detail inputs/outputs wiring (`run`, `loadState`, `findings`, `findingsState`, `retry`, `retryFindings`, `closed`) | RP:230-241 | `store.selectedRun`, `detailState`, `findings`, `findingsState`, `loadRun`, `reloadFindings`, `closeRun` | keep | RP | RP-spec: "loads and renders findings for the run opened from the list" |
| Empty state when no run selected (`ptah-state-panel state=empty`) | RP:242-244 | — | keep | RP | new test needed |

## Proposed Removals

None.
