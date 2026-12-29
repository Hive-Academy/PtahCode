# Brief B8a: Apps and Bots on a phone

Task `TASK_2026_2630_6544`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

## Write set

- `libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts`, `apps-surface-panel.component.ts`, `space-connections-panel.component.ts` and specs
- `libs/frontend/bots-ui/src/lib/bots-page.component.ts`, `bot-editor.component.ts`, `bot-list-row.component.ts` and specs

## Work

1. Apps: below `APPS_STACK_BELOW_WIDTH` the conversation and the app surface stack. In `compact`, show one pane at a time: the conversation, or the app at full height,
   with a visible control to switch and a Back. `appsSplitWidth` is not read or written in `compact`. The composer stays visible with the keyboard open (390 x 470).
   Do not reload or destroy the app frame when the user switches panes: an MCP App keeps state. Prove it in a spec (same element instance).
   Do not change any sandbox, permission or Space isolation code.
2. Bots: `ptah-list-detail` already gives one pane with Back. Fix what is around it in `compact`: filters wrap at full width, the save bar stays reachable and does not cover fields,
   form grids become one column. The unsaved-changes guard still runs on Back.
3. Page padding is 12 px in `compact`.
4. Report other components in both libraries that break at 390 px, with file and line.

## Measured on main (real phone client)

- Apps at 390 x 844 with no messages: the composer sits near the top (y about 220) and an empty app pane fills the rest. With one pane, the composer stays at the bottom.
- Apps "Send" is 47 x 24 px. Check if it uses `ptahButton`: if so, the shared change fixes it.
- Apps at 844 x 390 (compact, landscape) still shows two columns. Decide by `compact`, not by the 606 px container only.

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

Report path: `.ptah/specs/TASK_2026_2630_6544/b8a-report.md`
