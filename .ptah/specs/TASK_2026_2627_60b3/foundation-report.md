# Foundation report

## Files changed

- `libs/frontend/ui/src/lib/button/ptah-button.css`: In the core `compact` media query, directive buttons, including dense buttons, have a 44 px minimum height and width. Square buttons have an explicit 44 px width. Text can wrap and grow vertically. No-padding link buttons retain inline text size.
- `libs/frontend/ui/src/lib/button/button-css.spec.ts`: Parses the stylesheet with PostCSS and checks the compact selector, core query parity, dense and square sizes, wrapping, and link exemption.
- `apps/ptah-extension-webview/src/styles.css`: In the existing coarse-pointer compact block, directive inputs and selects have a 44 px minimum height. `!important` is needed because their shared family CSS uses ID-weighted size selectors.
- `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts` and `.spec.ts`: Compact panes use 12 px padding and gap. A compact media override keeps exactly one pane visible even when a short viewport is wider than 768 px. The existing 768 px layout remains for normal-height medium and desktop viewports.
- `libs/frontend/ui/src/lib/foundation/list-detail.component.ts` and `.spec.ts`: Compact panes use 12 px padding, a 12 px gap, and a tight Back wrapper. The built-in Back button inherits the shared 44 px `ptahButton` rule. A compact override keeps the inactive pane hidden on short, wide screens; existing focus return remains intact.

## Checks

| Check | Exit | Evidence |
| --- | ---: | --- |
| Focused UI Jest, three specs | 0 | 3 suites and 21 tests passed. |
| Focused button CSS Jest after parity-test adjustment | 0 | 1 suite and 10 tests passed. |
| `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json` | 0 | No output. |
| `npx eslint` on five changed TypeScript files | 0 | No output. |
| `ptah_get_diagnostics` on five changed TypeScript files | Informational | No errors in requested files; 15 diagnostics in unchanged sibling files. |
| `npx prettier --check` on seven changed source/spec files | 1 | All seven were reported. The identical check on the seven untouched checkout versions also exits 1 and reports all seven, proving the repository baseline is unformatted. A full `--write` caused thousands of unrelated formatting lines, so the diff was kept scoped. |

## Decisions

- **Dense buttons receive 44 px.** The brief prefers this, and canvas rail cards, table actions, and picker controls use the shared directive. Actual button boxes grow; no pseudo-element is used because the base button has `overflow: hidden`, which would clip one. This may increase row height on phones and is reversible in one CSS rule.
- **Compact media overrides width-only pane rules.** The core compact query includes short viewports up to 1023.98 px wide. Existing `min-[768px]:block` and container split rules could otherwise show both panes. The override applies only in compact and is reversible.
- **Leave existing local 44 px targets alone.** Canvas rail card and rail controls already use compact 44 px classes. Chat question-card rows and autopilot controls also set compact 44 px locally. Those raw controls are outside the shared directive selector; directive controls already at 44 px remain at 44 px.

## Left out

- No renderer build, Electron screenshot, or e2e run in this lane; the brief forbids builds and assigns visual capture to the coordinating session. No files outside the write set were edited by this lane. Required skill names `angular-developer` and `tailwind-css-patterns` were not exposed by this host's skill catalog.
- The 15 sibling-file diagnostics were not changed in this write set. Other task-folder edits visible in the worktree were already present from concurrent work and were not touched here.

## Visual check

- At 360 px, inspect normal, dense, square, and long-label directive buttons in both themes; check wrapping and nearby row height, especially canvas rail cards, table actions, and git pickers.
- Confirm no-padding link buttons still read as inline text; inputs and selects are at least 44 px tall on coarse-pointer phones.
- Check inbox and list-detail at 390 x 844 and a short, wide compact viewport such as 900 x 450: one pane visible, 12 px spacing, no horizontal overflow, and the Back button focus/target behavior. Compare 768 px normal-height and desktop layouts for unchanged pane sizing.
