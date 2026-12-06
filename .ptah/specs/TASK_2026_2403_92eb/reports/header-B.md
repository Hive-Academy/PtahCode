# Batch B report: rail header and tabs (TASK_2026_2403_92eb)

## Files changed (all under libs/frontend/command-center/src/lib/components/)

- MODIFIED `command-rail-header.component.ts`: a new 7.5rem template. It has an identity row (provider mark or monogram, h2, kind chip as an `ptahBadge` outline `xs`) and a tile row. The tile row holds the hero (state word, icon, detail, `role="status"`) and up to three stat badges. New inputs are `metrics` and `pending`. `delegatedCount` and the dash template were removed, along with the fixed `row-*` rows.
- MODIFIED `command-rail-header.component.spec.ts`: rewritten for the new header.
- MODIFIED `command-rail-stats-rows.ts`: added these helpers:
  - `CommandHeaderMetric` and `CommandNodeUsage`
  - `railNodeUsage(binding, node, rootStats, childStats)`
  - `nodeElapsed(node, now)`
  - `headerMetrics(node, usage, now, {running, total})`
  - `railHeaderMetrics(sources)`
- MODIFIED `command-rail-stats-rows.spec.ts`: added tests for every new helper.
- MODIFIED `command-rail-tabs.component.ts`: the selected tab is a 2px underline in `var(--ptah-state-you, oklch(var(--s)))`. Each tab has a lucide icon (Activity, Users, ChartColumn, Sparkle). Counts are `ptahBadge count size="xs"`. New inputs are `waitingCount` (the Live count, tone `warn`) and `workCount` (the Work count). Each badged tab gets an accessible name such as "Live, 1 request waiting for you".
- MODIFIED `command-rail-tabs.component.spec.ts`: added tests for the counts, tones and icons.
- MODIFIED `command-center-page.component.css`: `.rail-header` has `block-size: 7.5rem`.
- MODIFIED `command-center-page.component.html`: binds the header's `[metrics]` and `[pending]` and drops `[delegatedCount]`. Binds the tabs' `[waitingCount]` and `[workCount]`. Binds the dock's `[agents]="runningAgents()"`.
- MODIFIED `command-center-page.component.ts`: `headerMetrics = computed(() => railHeaderMetrics(this))`. Added the `runKeyAction` cases `openTyping` and `requestStatus`.
- MODIFIED `command-center-page.component.spec.ts`: asserts `.rail-header` `block-size: 7.5rem`. The tab-label test now reads the label span, because Work now shows a count.

## Contract with Batch A

- The `agents` binding was **added** (`[agents]="runningAgents()"`), and it was the last edit. Before adding it I confirmed `agents = input<number>(0)` at command-dock.component.ts:197.
- The `runKeyAction` cases were **added**: `'openTyping'` calls `this.dock()?.openTyping()` and `'requestStatus'` calls `void this.requestStatus()`. Before adding them I confirmed that `openTyping()` exists (line 260) and that `DockKeyAction` includes both names (line 347).
- No other dock binding was changed.

## Checks (focused only)

- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0 with no errors.
- `npx eslint` on the 9 changed TS, HTML and spec files: 0 errors and 2 warnings.
  - `max-lines` on the page file: 704 lines against a limit of 700. HEAD was already at exactly 700. This batch adds the `railHeaderMetrics` import name (+1), the computed (+1) and the 2 key-action cases. The rule is `warn`, and lint-staged runs with `--max-warnings=-1`.
  - `explicit-member-accessibility` on `activateDisplaySource`. That warning was already there and is not from this batch.
- Jest (`--runInBand --coverage=false --runTestsByPath`):
  - The header, stats-rows and tabs specs pass: 3 suites, 43 tests.
  - The page spec: 65 passed, 4 failed. All 4 failures come from Batch A's dock redesign, not from header or tab code:
    - "passes the existing output level signal…": `output.outputLevel is not a function` (the voice-output controls input was removed).
    - "routes every dock send … focuses the draft after a failed send": a draft-focus expectation on the old dock markup.
    - "handles the page keyboard map…": Escape while narrating no longer calls `cancelDraft` (the new Esc rules).
    - "new Electron session … provisional root": `ptah-command-dock .session-new` no longer exists (New moved to the button group).

  These assertions are in the page spec, which this batch owns. They test dock behaviour that Batch A changed, so they need updating to Batch A's final DOM and Esc rules. I left them alone so I would not guess that contract. The coordinator, or Batch A once it is final, should update them.
  - On an earlier run, before Batch A had finished, all 63 page tests failed with `NG0303 provider on ptah-command-mic-controls`. That came from the dock work in progress and has since cleared.

## Deviations and decisions

- **Stat badges use header-local tile markup, not `ptah-stat layout="tile"`.** `ptah-stat` tile hard-binds `p-4` (16px on every side) and puts the label above the value. That needs about 76px and does not fit the 64px row. The spec's §7 fallback allows this.
- **The `headerMetrics` signature is `(node, usage, now, agents)`, not `(node, sessionStats, now)`.** Usage comes from `railNodeUsage(...)`, which reads the same sources as the Stats tab: root session, child session, subagent record, lane `usageTotals`. The page calls one line, `railHeaderMetrics(this)`, so its line count stays down.
- **Cost appears only as a tooltip on Tokens.** When tokens are known, the cost goes in the Tokens badge `title` and its group name. The Cost badge appears only when a node reports cost and no tokens (D37). The prototype's "Child done" frame shows a third Cost badge; I followed D37 and the brief instead.
- **Hero accessibility.** The hero is `role="status"`, and its visible text (word, sr-only ", ", detail) is what gets read. It has no `aria-label`, because a live region announces text changes reliably and label changes not reliably. Each stat badge is a `role="group"` named by `accessibleLabel`, and its visible children are `aria-hidden`, so each badge is read once.
- **Tints.** The tint is a `--hero-tint` variable on `.rail-header`: 16% by default, 8% under `:host-context([data-theme-mode='light'])`, the same selector `command-overlay.component.css` uses. Inks are `var(--state-ink-*, oklch(var(--in|wa|su|er|bc)))`, the same tokens as the Tailwind `state-*` colours. The hero detail uses `text-base-content`.
- **Hero words.** Idle, Starting, Working, Needs you, Done, Failed and Stopped are as specified. The store has two more states, so I added Queued and Unknown (idle ink, `CircleDashed`).
- **Hero details:**

  | State | Detail |
  |---|---|
  | Root working | "N agents" |
  | Other running | "In progress" or "Starting up" |
  | Root needs you | "1 question" or "1 approval" (from `pendingInput.kind`) |
  | Other needs you | "Waiting for input" |
  | Done | "Ran Xm Ys" |
  | Failed or stopped | relative time ("2m ago") |
  | No node | "Select a node on the stage" |

  "Exit 1" is not shown, because `CommandWorkNode` has no exit code. Adding one would need new plumbing.
- **Tab counts.** Live counts `page.store.pendingInput() ? 1 : 0` with tone `warn` (the `need` ink in the badge family). Work counts the delegated nodes. Display keeps its existing count. The old glass selected-tab fill and the glass badge-tint override were removed, because the underline style has no selected fill.
- **Child, subagent and lane headings.** The h2 shows the first task line (capped at 160 characters, rendered as text), with the full task in `title`. The root and nodes without a task show the label.

## Out-of-scope observations

- The 4 dock-related page-spec failures listed above.
