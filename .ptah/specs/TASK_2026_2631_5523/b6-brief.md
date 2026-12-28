# Brief B6: Chat side strip, details, split and landscape drawer on a phone

Task `TASK_2026_2631_5523`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

## Measured on a real phone client

1. At 390 x 844 the collapsed inspector (`ptah-session-inspector` with `presentation="rail"`, 56 px: Ctx, Tok, Cost, Time) stays beside the chat.
   It takes 15 % of the width, and its controls are 47 x 40 and 38 x 38 px. The approved design says that nothing docks beside the chat on a phone.
2. `injectCanvasInspectorDockState` in `canvas-inspector-dock.component.ts` uses the sheet only when the board is narrower than 400 px.
   At 844 x 390 (landscape) the rail and the docked inspector show again.
3. `canvas-rail-board.component.ts:378` gives each split pane `min-w-[360px]`, so a split on a phone scrolls sideways.
4. The "Orchestrator" lane chip is 32 px high. "Message another peer session" (`peer-session-send.component.ts`) is 26 x 24 px.
5. The navigation drawer at 844 x 390 shows one session card: the header, the surface tiles (two rows) and "New session" take the rest.

## Work, `compact` only

1. The rail and the docked inspector never render beside the chat. The session details open as the existing sheet, full screen, with a visible close button.
   Give the user one clear 44 px control to open it, in the chat focus header (`canvas-focus-header.component.ts`) if a details control is already wired there, else beside it. Name it "Session details".
   Reuse `detailsOpen`, `compactSheet`, `toggleDetails()` and `handOffInspector()`. Do not add a second state.
   Derive `compactSheet` from `LayoutBreakpointService.isCompact()` OR the present width rule, so that a narrow desktop board keeps its behavior.
   A `compact` session never writes the saved dock state (`InspectorOpenStateService`, dock width). A rotate or a window resize keeps an open sheet usable and leaves no `inert` behind.
2. Split: one pane shows and the split control hides in `compact`. The saved split survives: it returns at `medium` and wider. No sideways scroll.
3. Lane chips, the peer session button and other raw controls in the canvas detail area are at least 44 x 44 px.
4. Drawer in landscape: at least three session rows are visible at 844 x 390. Put the surfaces in one scrollable or eight-column row, or let the whole drawer body scroll with the sessions first. Portrait does not change.
5. Report other components in `libs/frontend/canvas` that break at 390 px, with file and line.

## Write set

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`, `canvas-rail-board.component.ts`, `canvas-focus-header.component.ts`, `canvas-focus-area.component.ts`
- `libs/frontend/canvas/src/lib/canvas-detail/*.component.ts`
- `libs/frontend/chat/src/lib/components/molecules/peer-session-send/peer-session-send.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.*` (only for the sheet layout)
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`
- their specs

Do NOT edit: `chat-view.component.*`, `molecules/chat-input/**`, `libs/frontend/chat/src/lib/services/**`, `organisms/message-bubble*`, `organisms/transcript/**`, `molecules/turn/**`. Other sessions change them now.

## Read first (already decided, do not redesign)

- `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4.3, 4.4, 4.6, 6, 7 and 8. The user approved it.
- `libs/frontend/core/src/lib/layout/layout-breakpoints.ts` and `layout-breakpoint.service.ts`.

`compact` = `(max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)`. So 844 x 390 is `compact`.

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

Report path: `.ptah/specs/TASK_2026_2631_5523/b6-report.md`
