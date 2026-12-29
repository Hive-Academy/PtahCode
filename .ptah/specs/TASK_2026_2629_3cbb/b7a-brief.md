# Brief B7a: Tasks on a phone

Task `TASK_2026_2629_3cbb`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

## Write set (all in `libs/frontend/tasks-ui/src/lib/components/`)

- `tasks-view.component.ts`, `task-board-header.component.ts`
- `board/task-board.component.ts`, `board/task-column.component.ts`
- `filter/task-filter-bar.component.ts`
- `detail/task-detail.component.ts`
- the specs of these files

## Work

1. Board in `compact`: one column fills the width. Columns form a horizontal snap list (`scroll-snap-type: x mandatory`, column width about 88 % so the next one shows),
   with a visible status name and count per column. The scroller must meet the guard exemption: it lies inside the viewport and has `overflow-x: auto` with `overflow-y: hidden`.
   Vertical scroll works inside each column. Collapsed rails keep working.
2. A task must be movable to another status without drag and drop. Check if a menu or key action exists. If it does, make it reachable by touch. If not, report it, do not invent one.
3. Filter bar in `compact`: search takes a full row. The `min-w-[180px] max-w-[330px]` cap at `task-filter-bar.component.ts:287` goes away there. Filters wrap or sit behind one "Filters" button with an active count.
   Header, view menu, filter bar and the "From disk" row together must leave at least half of a 390 x 844 screen for tasks.
4. Task detail in `compact`: single column, Back at the top, metadata below the content or in a collapsible section. Long IDs and paths wrap.
5. List mode: check `board/task-list.component.ts` (1313 lines, read-only for this lane) and report what breaks at 390 px with file and line.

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

Report path: `.ptah/specs/TASK_2026_2629_3cbb/b7a-report.md`
