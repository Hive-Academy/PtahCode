# Brief B8b: Analytics and Voice on a phone

Task `TASK_2026_2630_6544`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

## Write set

- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.ts` and `.html`, `usage-breakdown-table.component.ts`, `usage-kpi-strip.component.ts`,
  `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts` and specs
- `libs/frontend/command-center/src/lib/components/command-center-page.component.css`, the page component `.ts`/`.html` only if needed, and its spec

NEVER edit `libs/frontend/dashboard/src/lib/services/analytics-usage.store.ts` or `analytics-usage.store.ledger.spec.ts`. Another session owns them.
Another lane (B8a) edits `mcp-apps-page` and `bots-ui` in this same worktree. Do not touch or revert its changes.

## Work

1. Analytics in `compact`: one column, two KPI tiles per row, charts keep readable labels, tables scroll inside `[data-guard-scroll-x]` or stack. The range and filter controls wrap.
   Plan-limit rows stay calm: one line per limit with label, bar, percent and reset time.
2. Voice in `compact`: the stage has `min-height: 500px` and the band 154 px, so the dock (microphone, stop) starts below the first screen.
   At 390 x 844 the stage, the dock and the rail header must show without scroll. At 844 x 390 the dock must show without scroll. Rail tabs scroll or fit.
   Respect `prefers-reduced-motion`. Do not change voice behavior, consent or animation frame logic.
3. Page padding is 12 px in `compact`.
4. Report other components in both libraries that break at 390 px, with file and line.
5. Bots leftovers from B8a, `compact` only: `libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts:45,61,98` (raw remove, Add skills and Done buttons),
   `tool-id-chip-input.component.ts:29,39,67` (raw chip remove and Add tool) and `bot-delete-dialog.component.ts:73-85` (small raw retention radios) get 44 px targets,
   and a long skill ID truncates with its full name in `title`. These three files and their specs are in your write set.
   The rest of `libs/frontend/bots-ui` and `libs/frontend/mcp-apps-page` holds finished work of lane B8a. Do not change it.

## Measured on main (real phone client)

- Analytics at 390 px: the plan-limits table headers "Other windows", "Used" and "Resets in" print over each other, and the row content is cut off. Fix this first.
- Analytics header: "Back to chat" beside the title leaves the description about 200 px. The menu button already gives navigation, so stack or shorten the header, but keep the action.
- Voice header at 390 px uses four rows, and the theme button wraps to a row of its own. If the header lives outside your write set, report the file and line.

## Read first (already decided, do not redesign)

- `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4.4, 4.5, 4.6, 6, 7 and 8. The user approved it.
- `libs/frontend/core/src/lib/layout/layout-breakpoints.ts` and `layout-breakpoint.service.ts`.

Breakpoints: `compact` is below 640 px, or height below 500 px when narrower than 1024 px. `medium` is 640 to 1023 px.
`expanded` is 1024 px and wider. Tailwind variants `compact:`, `medium:`, `expanded:`, `cq-narrow:`, `cq-wide:` exist.
Use CSS for layout. Use `LayoutBreakpointService` only for behavior (focus, which pane is open, modal semantics).

## Rules

- Layout at 1024 px and wider does not change at all. Do not change `medium` unless this brief says so.
- One element never sets the same property with both `compact:`/`medium:`/`expanded:` and `sm:`/`md:`/`lg:`/`min-[...]`/`max-[...]`.
  The compiled CSS puts the named variants first, so the old variant wins. Replace the old variant, or use `compact:!...`.
- In `compact`, each button, tab, row and icon button is at least 44 x 44 px. A parallel change gives every `ptahButton`,
  `ptahIconButton`, `ptahInput` and `ptahSelect` this size in `compact` through shared CSS. Do NOT add 44 px classes to those.
  Fix only raw `<button>`, `<a>`, role elements and rows, and fixed-height parents that would clip a 44 px control.
- No hover-only action. No content past the right edge at 360 px. Long text wraps or truncates with an accessible full name.
- Below-desktop open/closed state stays in memory. Do not write saved desktop layout from `compact`.
- Back controls: visible label, focus moves into the detail on open and returns to the opening row on Back.
- Preserve every existing capability, input, output, `data-testid` and accessible name. Propose removals, never do them.
- Angular signals, `OnPush`, standalone components, no `any`. Follow the style of the file.
- The repository is public: write no home directory path, account name or email address into any file.
- Electron is the priority host. The phone is a browser client paired with the Electron app.

## Checks (focused only)

Do NOT run `npm run verify`, `nx`, a build, `serve` or e2e. Run each command from the worktree root:

- `node scripts/verify.mjs --exec --task <lane-name> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` (some projects use `jest.config.cjs`)
- `npx tsc --noEmit --project <project>/tsconfig.lib.json`
- `npx eslint <changed files>` and `npx prettier --check <changed files>`

If a check fails for a reason that also exists without your change, say so with proof. Do not hide it.

## Forbidden

`git commit`, `git push`, `git stash`, `git restore`, `git checkout`, `git reset`, `git clean`, branch changes, any `gh` command,
and any edit outside the write set. If another file needs a change, name it in the report with the reason.
If the work is larger than the write set allows, finish what fits and list the rest. Do not widen the scope.

## Report

Create the report file early as a skeleton and fill it in: files changed, what each change does on a phone, specs and exit codes,
decisions (choice, evidence), what you left out and why, and anything the visual check must look at.
Reply with `WROTE: <path>` and one line. Call `ptah_agent_report` once before you finish.

Report path: `.ptah/specs/TASK_2026_2630_6544/b8b-report.md`
