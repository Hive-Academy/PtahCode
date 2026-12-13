# Visual review — TASK_2026_2462_5686

Surface: the session inspector rail (`ptah-inspector-limits-lanes`, heading
`PLAN LIMITS`), through the real `ptah-extension-webview` bundle built from this
branch. Isolated Playwright profile, fixed clock, themes `anubis` and
`anubis-light`, widths 280, 360 and 440 px. The user's running application was
not touched.

## Result

`npx playwright test plan-limits-visual --workers=2` → **12 passed**.
Screenshots: `screenshots/session-inspector-restored-<theme>-<width>.png`.

| Regression | Visible in the capture | Evidence |
| ---------- | ---------------------- | -------- |
| 1 Ollama hidden without a CLI | **Yes** | The rail header reads `7 providers`. A card `Ollama Cloud #dddd` shows `Official`, `5 hours 40%` and `Weekly 40%`. The owner has no lane run and no detected CLI; it is present only as a stored cloud credential. |
| 2 Grok missing | **Yes** | A card `Grok #eeee` shows the badge `Usage only` and the line `Usage only · $0.42 · 720 tok`, with no invented plan meter. |
| 3 Second Claude account | **No — see the gap below** | Covered by unit tests only. |

## Gap: regression 3 is not shown in this capture

Both Claude accounts collapse into one `Claude — Multiple accounts` row
whenever a lane run binds the first account to the same CLI family. The fixture
has such a run, so the second account has no card of its own to photograph.
This is the surface's existing grouping rule, not a defect of this task.

The fix for regression 3 is therefore proved by tests, not by a screenshot:

- `plan-limits-snapshot.service.spec.ts` — a stored Claude account gets the
  12 s allowance, and a timed-out read returns `statusReason: 'cli-timeout'`
  instead of a bare `service-unavailable`.
- `provider-limit-card-vm.spec.ts` — the card prints the specific reason and
  `Previous reading <elapsed>` instead of the generic `No reading`.

I tried to force a separate second-account card by moving the docs lane run
later in the fixture. That made the capture fail, because no lane run was then
active and the inspector rail never opened. I reverted that change rather than
reshape the surface to suit the photograph.

## Findings

| # | Severity | Finding | Action |
| - | -------- | ------- | ------ |
| 1 | None | The two restored cards render correctly in both themes at 280, 360 and 440 px. No clipping, no overflow, no contrast loss. | — |
| 2 | Pre-existing | At 280 px the first Claude card overlaps `resets in 26d 0h` with the `No reading` badge, and wraps `reset passed ·` onto its own line. | Not this task. The baseline capture from `main` (5 providers) shows the same overlap. Recorded as a follow-up. |

## Defect found and fixed during this review

The first two capture runs failed, 6 of 12 each time. The cause was in this
task's own fixture commit, not in the product code. A baseline run with
`main`'s fixtures against the same built bundle passed 12 of 12, which located
the fault precisely.

1. Splitting `LIVE_LANE_MESSAGES` to start the docs run later removed the only
   running lane run. The inspector rail opens only while a run is active, so
   `ptah-session-inspector` never rendered.
2. An `isVisible()` guard around the agent-panel close replaced Playwright's
   auto-wait with a race. The guard saw the panel closed, skipped the click,
   and the panel then opened and covered the tile.

Both are reverted. The remaining change adds the three owner snapshots and
their assertions, and one extra capture.
