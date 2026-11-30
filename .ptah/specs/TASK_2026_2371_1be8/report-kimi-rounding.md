# TASK_2026_2371_1be8 — pricing and usage rounding

## Result

Rounded the raw plan-limit, context, allowance, and accessible usage figures in the assigned files. The reported `45.540000000000006%` case now renders as `45.54%`, including its tooltip and meter text.

Angular 22.2.7 is used. No shared pipe was added. Existing shared formatters that already rounded their output were retained.

## Display sites changed

| Site | Before | After |
| --- | --- | --- |
| `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts:88` | Raw `window.percent` interpolation, such as `45.540000000000006%` | Angular `DecimalPipe`, `number: '1.0-2'`; visible output `45.54%` |
| `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts:177-179` | Raw percentage in the row description and `aria-valuetext` | `formatNumber(value, 'en-US', '1.0-2')`; accessible output matches the visible value |
| `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:180` | Raw clamped `remainingPercent` concatenation | `formatNumber(..., 'en-US', '1.0-2')`; `45.540000000000006` becomes `45.54% remaining` |
| `libs/frontend/chat-ui/src/lib/molecules/session/session-stats-view.ts:127` | Raw `contextPercent` in the context label | `formatNumber(..., '1.0-2')`; output `45.54%` |
| `libs/frontend/chat-ui/src/lib/molecules/session/session-stats-view.ts:139` | Raw `contextPercent` in context details | `formatNumber(..., '1.0-2')`; output `Usage: 45.54%` |
| `libs/frontend/chat-ui/src/lib/molecules/session/session-usage-format.ts:65-73` | Full binary floating-point precision in accessible cost and token text | `formatNumber`: USD uses `1.2-3` below one dollar and `1.2-2` otherwise; tokens use `1.0-0`. Examples: `17.548` becomes `$17.55`; `1234.56789` becomes `$1,234.57` |
| `libs/frontend/chat-ui/src/lib/molecules/session/session-budget-format.ts:143` | Full precision in expanded SDK budget details | `formatNumber`: USD uses `1.2-2`; token amounts use `1.0-0`. Example: `$17.55 of $30.13` |
| `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-accounting.model.ts:89` | Raw `100 - remainingPercent` concatenation | `formatNumber(..., '1.0-2')`; output `45.54% of allowance used` |
| `libs/frontend/chat/src/lib/components/molecules/agent-card/cli-agent-output.component.ts:128` | Template concatenation with `'$' + stats.costUsd.toFixed(4)` | Angular `CurrencyPipe`, `currency: 'USD': 'symbol': '1.4-4'`; existing four-decimal intent is retained |

## Regression specifications

- `provider-lane-limit-tile.component.spec.ts:45-57`: asserts visible and accessible `45.54%` output and rejects the raw float.
- `plan-limit-tile.component.spec.ts:126-141`: asserts clamped values and `45.54% remaining`.
- `session-stats-view.spec.ts:38-41`: asserts rounded context label and detail text.
- `session-stats-view.spec.ts:104`: asserts rounded accessible cost `$19.99`.
- `session-usage-format.spec.ts:45-53`: asserts rounded USD output, including `17.548 -> $17.55`.
- `session-budget-format.spec.ts:199-203`: asserts rounded expanded cost details.
- `inspector-session-stats.component.spec.ts:95`: asserts the rendered inspector accessible cost `$17.55`.
- Added `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-accounting.model.spec.ts`: asserts rounded allowance, token, and USD output.
- Existing `cli-agent-output.component.spec.ts` assertions cover the `CurrencyPipe` output, including `$0.0025`, `$0.0000`, and `$0.2500`.

## Audited without changes

These sites already apply an intentional rounded format:

- `command-session-stats.component.ts:71-82` uses `formatCost` and `formatTokens`.
- Dashboard usage components use `Intl.NumberFormat`, `formatCostCell`, `formatShare`, and compact token formatters.
- Dashboard plan-limit rings and mini rows intentionally use whole percentages through `Math.round`.
- Chat session-inspector agent rows use `formatCost`, `formatUsageCost`, and whole-percent labels.
- Chat-ui cost badges and compact session costs already use fixed decimal precision.
- Session budget percentages that intentionally use whole percentages retain `Math.floor`.

The excluded lanes-table files and all other command-center files were not touched.

## Checks and actual results

Intermediate chat-ui runs exposed small-USD precision mismatches. Those cases were corrected before the final runs.

### Jest

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tile.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/session-stats-view.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/session-usage-format.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/session-budget-format.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-session-stats.component.spec.ts
```

Final result: **PASS — 6 suites, 145 tests**.

```sh
npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/provider-account-card/plan-accounting.model.spec.ts
```

Result: **PASS — 1 suite, 2 tests**.

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/agent-card/cli-agent-output.component.spec.ts
```

Result: **PASS — 1 suite, 27 tests**.

### TypeScript

```sh
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
```

Result: **PASS — all three commands exited 0 with no diagnostics**.

`ptah_get_diagnostics` was also attempted twice. It remained unavailable after 45 seconds, so the direct scoped `tsc` results above are the type-check evidence.

### ESLint

Ran `npx eslint` on all 14 changed TypeScript and specification files.

Result: **PASS — 0 errors**. Seven warnings were reported on pre-existing lines: two empty test callbacks, one existing non-null assertion in `plan-limit-tiles.ts`, and four existing non-null assertions in `session-stats-view.spec.ts`. The Nx module-boundary rule also reported that no cached ProjectGraph was available.

Logs are in `.ptah/tmp/kimi-rounding-*.log`.

## Not run

No build, serve, development, Electron visual review, or e2e command was run because the lane instructions prohibit them. The changed Angular templates were compiled and rendered by the focused TestBed Jest suites. No commit, push, or pull request was made.
