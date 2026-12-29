# Brief: shared 44 px touch targets in `compact`

Task `TASK_2026_2627_60b3`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

Goal: every shared control reaches 44 x 44 px on a phone from one place, as design-spec section 4.6 requires. B7, B8 and B9 build on this.

## Write set

- `libs/frontend/ui/src/lib/button/ptah-button.css` and `button-css.spec.ts`
- `apps/ptah-extension-webview/src/styles.css`: only the block near line 4456 (the `pointer: coarse` compact block) for `[data-ptah-control]` inputs and selects
- `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts` and its spec
- `libs/frontend/ui/src/lib/foundation/list-detail.component.ts` and its spec

## Work

1. In the compact media query (verbatim string from `LAYOUT_BREAKPOINT_QUERIES.compact`), `.btn[data-ptah-button]` gets a 44 px minimum height,
   and `.btn-square` also a 44 px minimum width. Match the specificity technique that the file header explains. The link variant with
   `data-no-padding` stays inline text and is exempt. Text buttons may wrap instead of being cut off.
2. `data-density="compact"` marks dense rows (canvas rail cards, tables, git picker). Decide from the code if they also get 44 px.
   Prefer yes. If a dense row would break, enlarge the hit area without a layout change (for example a pseudo-element) and say where.
   Check that `overflow: hidden` on the base rule does not clip that pseudo-element.
3. `[data-ptah-control='input']` and `[data-ptah-control='select']` get a 44 px minimum height in `compact`.
4. `inbox-layout` and `list-detail`: in `compact`, use less pane padding (12 px) and gap, keep exactly one pane visible, and make the
   built-in Back button of `list-detail` a 44 px target. Widths at 768 px and wider do not change.
5. Components that already set their own compact 44 px (canvas rail, compact top bar, chat cards) must not grow twice. List any that you find.

Tests: `button-css.spec.ts` parses the CSS. Add checks for the compact rule, the exemption and the parity of the query string with core.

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

Report path: `.ptah/specs/TASK_2026_2627_60b3/foundation-report.md`
