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
| 2 Grok missing | **Yes** | A card `Grok #eeee` shows the badge `Usage only` and its reason, with no invented plan meter. The local totals stay hidden here, because no run of this chat binds that reading (see the second review round below). |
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

## Second review round on the merge head (228dab8f8f)

Two Minor findings against the new inspector supplement row.

| # | Finding | Verdict | Action |
| - | ------- | ------- | ------ |
| 1 | Grok session usage is displayed twice | **Not reproducible in this surface** | `providerRow` keeps only `window`, `cooldown`, `evidence` and `status` tiles, so a `local-usage` tile never reaches `cardExtraTiles` in the inspector rail. Pinned by a test that asserts the filtered list is empty with and without a run. |
| 2 | Another chat's Grok token and cost totals | **Valid, fixed** | The Grok reader measures one CLI session, while the plan-usage cache keys the reading by owner. The supplement row showed those totals for an owner that no run of this chat binds. The row now drops `localUsage` and shows the account with its reason only. |

Finding 2 also restored decision 7, which allows real totals only when a run
binding supplies a `cliSessionId`. The implementation had drifted from that
decision, and the earlier test had pinned the drifted behaviour; both are
corrected.

## Third review round on 95425a8eef

Four findings, all consequences of this task's own changes.

| # | Severity | Finding | Action |
| - | -------- | ------- | ------ |
| 1, 2 | Major | A Grok card can show another chat's session totals when two chats share one owner | Fixed. The card now uses only this chat's run subtotal. The previous round fixed the unbound row alone and left the bound path open, so the cached-reading preference is removed outright rather than narrowed again. |
| 3 | Minor | A typed refresh failure removed the stale warning from dense cards | Fixed. The stale tile no longer sets `unavailableReason`, which had moved it into the card notice and dropped the `Stale` value and the refresh-failure time. The typed cause stays on the tile as a `Cause:` detail line, so neither message is lost. |
| 4 | Minor | Snapshot timeouts opted network-only providers into CLI backoff reloads | Fixed. `cli-timeout` is in the store's `BACKOFF_REASONS`, which reloads without a named retry instant. It is now set only for a CLI-backed read (`sessionHandle` or `claudeUsageDir`), so the stored Claude account of regression 3 keeps it and a network read does not. |
