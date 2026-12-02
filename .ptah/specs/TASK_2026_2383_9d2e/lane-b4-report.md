# B4 Electron Reviews run detail

## Files

Paths are relative to `libs/frontend/review-runs-ui/src/lib/components/`.

- `review-run-detail.component.ts` composes the pane, owns load and findings states, handles keyboard and focus restoration, and connects rerun confirmation and header actions to the store.
- `detail/review-run-summary.component.ts` renders timestamps, four metric tiles, the coverage note and disclosure.
- `detail/review-run-charts.component.ts` renders the outcome donut and comparable duration meters. This file keeps the combined summary and charts below the per-component size targets.
- `detail/review-stage-card.component.ts` renders shared stage and lens details, including usage, lane and model presentation, fallbacks and causes.
- `detail/review-lane-card.component.ts` supplies lens-specific findings and verifier family to the stage card.
- `review-run-detail.component.spec.ts` retains the existing cases and verifies the named failure callout, a stopped lens and its cause summary, absent and failed status sync, and a model substitution. A fake shared clock drives the time components.
- `lane-b4-report.md` records verification and remaining differences.

## Parity rows

The table follows the approved design and inventory row order. “Detail Jest” means the row has coverage in the updated detail suite. “Source” means inspected in the renderer or page; responsive and visual rows still need a running Electron check.

| Row | Capability | Owner | Evidence |
| --- | --- | --- | --- |
| 1 | Detail is a labelled region (`aside role=region`, labelled by title) | Detail shell | Source |
| 2 | Escape closes the detail (emits `closed`) | Detail shell | Detail Jest + source |
| 3 | "All runs" back button below 768 px | Header | Source |
| 4 | Title "PR #N title" with sr-only "PR", fallback "review", focusable (`tabindex=-1`) | Header | Source. B3 exposes PR in visible title text. |
| 5 | Subline owner/name · short SHA (10 chars, mono) · Poll/Manual; tooltip "Attempt <id>" | Header | Source |
| 6 | Run status badge with ink colour dot and label | Header | Source |
| 7 | "Rerun dry run" button, disabled while a rerun runs, tooltip on CodeRabbit | Header and detail shell | Source |
| 8 | "Rerun live" button, disabled while running, without token, or when publication paused | Header and detail shell | Detail Jest + source |
| 9 | Live-rerun confirmation dialog (requires permissions) → starts live rerun | Detail shell and confirm dialog | Detail Jest + source |
| 10 | Rerun error alert "Rerun could not be started." | Header | Source |
| 11 | Run failure alert "Failed in {stage}: {message} ({code})" | Failure callout | Detail Jest verifies heading, safe message and code. Legacy failure-display fixture fails. |
| 12 | "Automatic retries stopped" notice | Failure callout / detail shell | Source |
| 13 | "Retry after HH:MM" notice (24 h local) | Failure callout / detail shell | Source |
| 14 | Loading state "Loading run details…" (`role=status`) | Detail shell and summary | Source |
| 15 | Load error with Retry emitting `retry` | Detail shell | Source |
| 16 | Coverage section heading + "N of M lenses completed" | Summary | Detail Jest + source |
| 17 | "Lens count unavailable" when no lens record or ≥16 stages (cut list) | Summary and metrics | Detail Jest + source |
| 18 | Lens progress meter (`ptah-meter`, progressbar role) | Summary and ring | Detail Jest + source |
| 19 | Run usage line: tokens · cost, with unknown "—"/"unknown" | Summary and usage formatter | Detail Jest + source |
| 20 | Partial usage marker "≥", title tooltip and sr sentence (usageFigure template) | Summary and usage formatter | Detail Jest + source |
| 21 | Token grouping (en-US), cost decimals (2 at ≥$1 / zero, 4 below) | Summary and usage formatter | Detail Jest + source |
| 22 | Unknown never shown as 0 (tokens/cost) | Summary and usage formatter | Detail Jest + source |
| 23 | Partial-run note "Coverage limited. Unchecked paths are not claimed clean." | Summary | Detail Jest + source |
| 24 | Coverage notes list (mono, break-all) | Summary | Detail Jest + source |
| 25 | Stages section; "Stage history unavailable." when none | Detail shell | Source |
| 26 | Stage grid responsive columns 1 / 2 (≥768) / 4 (≥1400) | Detail shell | Source |
| 27 | Stage card: ink dot + stage label | Stage card | Detail Jest + source |
| 28 | Stage label mapping incl. "Earlier lens try (scope)" | Stage card | Detail Jest + source |
| 29 | Stage status label + duration in seconds (rounded) | Stage card | Detail Jest + source |
| 30 | Stage usage line with "N runs" when runs > 1 | Stage card / lane card | Detail Jest + source |
| 31 | Stage lane line: lane · model / "lane default" · family (triage, verification only) | Stage card | Detail Jest + source |
| 32 | Family-only line on records before lane pools | Stage card | Detail Jest + source |
| 33 | Nothing added to stages that run no lane | Stage card | Detail Jest + source |
| 34 | Fallback notes (pin / pool sentences, "Ran on X." / "No lane ran.") | Stage card / lane card | Detail Jest + source |
| 35 | Stage error text (`role=status`) | Stage card and cause summary | Detail Jest + source |
| 36 | Lenses section; "Lens records unavailable." | Detail shell | Detail Jest + source |
| 37 | Lens grid columns 1 / 2 (≥1100) | Detail shell | Source |
| 38 | Lens card: name, status, duration, usage, lane/model | Lane card / stage card | Detail Jest + source |
| 39 | Lens "Family: X · Verifier family: Y" ("Unavailable" fallback) | Lane card / stage card | Detail Jest + source |
| 40 | Lens fallback notes and error reason | Lane card / stage card | Detail Jest + source |
| 41 | "Weaker evidence · same-family verification" badge only from findings | Detail shell | Detail Jest + source |
| 42 | Findings section with loading / error + Retry (`retryFindings`) / panel | Detail shell and findings panel | Detail Jest + source |
| 43 | Partial coverage passed to findings panel (0/0 when no lens on a partial run) | Detail shell and findings panel | Detail Jest + source |
| 44 | "Walkthrough preview unavailable." placeholder | Detail shell | Source |
| 45 | "Artifact list unavailable." placeholder | Detail shell | Source |
| 46 | Focus moves to title on open below 768 px | Detail shell | Source |
| 47 | Focus returns to the run row on close | Detail shell | Detail Jest + source |
| 48 | Detail pane hosted in `ptah-inbox-layout` third column, fluid width; leading 240 px from 1200 px, list 340 px from 768 px | Page and tier helper (B1) | Source |
| 49 | Page width cap `max-w-[1600px]`, padding 4 / 6 (≥768) | Page and tier helper (B1) | Source |
| 50 | Detail open state drives single-pane mode below 768 px | Page (B1) | Source |
| 51 | Detail inputs/outputs wiring (`run`, `loadState`, `findings`, `findingsState`, `retry`, `retryFindings`, `closed`) | Page and detail shell | Source |
| 52 | Empty state when no run selected (`ptah-state-panel state=empty`) | Page (B1) | Source. Empty panel exists with legacy copy. |

## Test IDs

- Header hosts `review-detail-state` and `review-detail-rerun`.
- Summary hosts `review-detail-coverage`, `review-detail-lens-count`, `review-detail-lens-count-unavailable`, `review-detail-usage`, and `review-detail-coverage-notes`. The count hooks wrap the coverage stat and the usage hook wraps the two usage stats.
- The shell retains `review-detail-stages` and `review-detail-lenses`. Findings and the walkthrough/artifact placeholders keep their existing markup hooks and copy.
- Stage cards host `review-stage-usage`, `review-stage-lane`, `review-stage-family`, and `review-stage-fallback`. Lens cards reuse the stage card for the shared usage, lane and fallback hooks.
- Tile hooks are `review-tile-duration`, `review-tile-tokens`, `review-tile-cost`, and `review-tile-coverage`. Chart hooks are `review-chart-outcomes`, `review-chart-duration`. B3 hooks remain `review-cause-summary`, `review-cause-row-{cause}`, and `review-status-sync`.

## Design and implementation differences

- Verified the actual UI inputs in source. Date rows use `ptahDescriptionItem` projection because the description list's `items` API accepts plain text values. The summary uses the stat's `ptahStatMedia` slot and numeric heading levels. The shared stat's lower-bound glyph joins directly to the value, and its focusable tooltip supplies the partial-usage sentence. Meter `valueText` is shared by visual and accessible output, so duration rows use the full word “seconds.”
- Written status sync stays in the accepted B3 component, immediately above timing. B3 also uses a visible PR prefix and groups retry notices into the failure callout. The shell preserves retry copy on runs with head-retry info and no failure. Its fallback adds no countdown.
- The page owns the empty state (row 52) and is outside the write set. It still says “Select a run to see its findings.” The design calls for “Select a run to see its stats, lanes and failure causes.”
- The lens card counts loaded findings by lens. The detail inputs and stage contract expose no independent per-lens verdict. Existing lens status, sanitized legacy reasons and stage/lens family presentation are represented.
- The existing detail test file exceeds the approximate 150-line component limit because it retains every prior case and adds the required integration cases. New runtime component files are each below 150 lines.
- Inspected the approved prototype screenshot in the failed, dark, 1280 px state. No running Electron instance was available for implementation screenshots within the allowed checks, so responsive layout and rendered Electron fidelity remain unverified. The Electron webview app config provides `PTAH_CLOCK`.
- `ptah_read_symbol` returned transport errors on several source reads. Local reads filled those gaps. No Git writes or workspace-wide checks ran.

## Focused checks

Library TypeScript and ESLint both exited 0 with empty output. TypeScript used `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json`. ESLint was limited to the six changed TypeScript files listed above. The spec project and workspace-wide checks were outside the requested commands.

The separately scoped `review-failure-display.spec.ts` imports no moved maps, so it is unchanged under the write-set restriction. Its detail fixture lacks the clock provider and the findings store stub. Its old concatenated failure assertion also expects the legacy spelling and punctuation. The new detail integration case checks the approved heading, sanitized message and code in the alert.

Focused Jest used the requested config and flags with the detail, failure-display, cause-summary and status-sync specs. The detail, cause-summary and status-sync suites passed. The failure-display detail case fails with NG0201 for `PTAH_CLOCK`.

```text
Jest exit 1
Test Suites: 1 failed, 3 passed, 4 total
Tests:       1 failed, 34 passed, 35 total
Snapshots:   0 total
Time:        20.484 s
```
