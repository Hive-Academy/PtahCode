# Brief B7b: Reviews and Machines on a phone

Task `TASK_2026_2629_3cbb`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

Both pages use the shared `ptah-inbox-layout`, which already shows one pane below 768 px. A parallel change reduces its padding. Do not edit it.

## Write set

- `libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts`, `review-run-detail.component.ts`, `review-runs-list.component.ts`, `detail/review-run-header.component.ts`, `review-page-header.component.ts` and specs
- `libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts`, `machine-list/machine-list.component.ts`, `machines-view/machine-overview.component.ts` and specs

Another lane (B7a) edits `libs/frontend/tasks-ui` in this same worktree. Do not touch or revert its changes.

## Work

1. Reviews in `compact`: tapping a run shows only the detail with a visible "Back to runs" button (today `closeRun()` is bound to `(closed)`, check that it is reachable by touch).
   Back focuses the run row. The page header, filters and list leave room for at least three runs at 390 x 844. Tables scroll inside `[data-guard-scroll-x]` or become stacked rows.
2. The shared `ptah-inbox-layout` now shows ONE pane in `compact` too, so also at 844 x 390 (landscape), not only below 768 px. In that state every detail level needs a visible Back.
   Three places decide by width only: `machines-view.component.ts:383` (`max-width: 767px`), `review-run-detail.component.ts:135` (`max-width: 767.98px`) and `review-pane-tier.ts`.
   Make the focus and Back logic true when the layout shows one pane: below 768 px, or `LayoutBreakpointService.isCompact()`. Check that no Back button is hidden by a `min-[768px]:hidden` class in landscape.
   Machines keeps a visible Back at each level (detail, readiness, session).
3. Remote approval blocks and pairing fingerprints or commands are never cut off: the user approves what they can read.
4. Page padding is 12 px in `compact`.
5. Report other components in both libraries that break at 390 px, with file and line.
6. The foundation branch is merged into this worktree before you start. It already makes the Back buttons in `machine-overview.component.ts` and
   `review-run-header.component.ts` visible in landscape and corrects the Machines focus condition. Keep that work, build on it, and do not add a second condition.
7. `Add machine` in the Machines header is a raw 113 x 32 px button that the shared CSS does not cover. Make it 44 px high in `compact`.
8. Measured with sample data at 390 x 844: the Reviews page header (title, two text lines, status, Pause, Refresh, Review settings on a third row) takes 200 px, also above an open run.
   Make it at most about 110 px in `compact` and keep every action. In an open run the title "PR #503 Redesig..." is cut to one word because the state pill shares its row: give the title the full width and up to three lines.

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

Report path: `.ptah/specs/TASK_2026_2629_3cbb/b7b-report.md`
