# Brief B7c: task list mode and task detail header on a phone

Task `TASK_2026_2629_3cbb`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.
B7a (finished, uncommitted in this worktree) did the board, filter bar and detail grid. Its report is `b7a-report.md`. Keep its changes.
Another lane (B7b) will edit `review-runs-ui` and `machines-ui` in this worktree. Do not touch or revert its changes.

## Write set (in `libs/frontend/tasks-ui/src/lib/components/`)

- `board/task-list.component.ts` and its spec
- `detail/task-detail-header.component.ts` and its spec

## Work

1. List mode at 390 px (`task-list.component.ts:269-318`, `:379-540`, `:561-618`): the title gets the width it needs (two lines, then truncate with the full name accessible).
   ID, checkbox, status and actions move to a second line. Show status, type and updated time. Hide other metadata only visually and only if the detail view shows it. Desktop rows do not change.
   The list already has a `compact` input (`:864`) that means dense rows. Do not reuse or rename it for the phone layout. Use the `compact:` CSS variants.
2. The group disclosure (`:185-197`) and the row menu options (`:619-670`) are raw buttons. They get 44 px in `compact`. Keyboard navigation, selection and virtual scroll (if any) keep working:
   check for a fixed row height before you change the row layout.
3. Detail header (`task-detail-header.component.ts:75-95`): in `compact` the visible text of the button reads "Back" (accessible name stays "Back to board").
   The folder ID wraps or truncates with a full-name title. Actions wrap and stay inside 360 px.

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

Report path: `.ptah/specs/TASK_2026_2629_3cbb/b7c-report.md`
