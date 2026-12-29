# Brief B9a: Settings on a phone

Task `TASK_2026_2628_bcd7`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

Goal: Settings is the only screen that still overflows at 390 px. In `compact` it becomes two levels: the section list, then one section with Back.

## Write set

- `libs/frontend/ui/src/lib/patterns/settings-layout/settings-layout.component.ts` and its spec
- `libs/frontend/chat/src/lib/settings/settings.component.ts`, `settings.component.html`, `settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/feedback/settings-toast.component.ts` and its spec
- `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`: remove the `settings: 'B9'` entry only

## Work

1. `settings-layout` in navigation mode: today the list becomes a horizontal strip below a 640 px container. In `compact`, replace the strip
   with a full-width vertical list (rows of at least 48 px, icon, label, state mark, badge) and a detail level with a "Back to settings" button and the section title.
   Tabs mode and other users of this component keep their behavior. Find them with `ptah_lsp_references` first.
2. Opening Settings without a target shows the list. Opening it with a target section (deep link, command, "fix this" link) shows that section directly.
   Back returns to the list and focuses the row. The unsaved-changes guard, if one exists, still runs.
3. A resize from `compact` to wider shows list and section side by side again with the same section selected.
4. Find what makes Settings overflow at 390 and 360 px (fixed widths, grids, long paths, tables) inside the write set and fix it.
   List causes in other files in the report, with file and line. Do not edit them.
5. Toast: on a phone it uses the full width minus 16 px gutters, sits above the safe area and does not cover the Back button.
   The rules at `settings-toast.component.ts:56` and `:64` subtract desktop drawer widths. Check that they cannot apply in `compact`, also in landscape (844 x 390).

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

Report path: `.ptah/specs/TASK_2026_2628_bcd7/b9a-report.md`
