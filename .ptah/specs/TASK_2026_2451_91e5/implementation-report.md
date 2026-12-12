# TASK_2026_2451_91e5 implementation report

## Files changed

Line numbers refer to the edited files. The three production files and two explicitly requested test files account for the entire tracked diff.

| File | Lines | Change |
| --- | --- | --- |
| `apps/ptah-extension-webview/src/styles.css` | 256–261, 268–270 | Added six defaults and three dark overrides after the raised shadows. |
| `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts` | 27, 129–158 | Added the dense wrapper class and replaced the fallback styles with rules shared by both paths. |
| `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts` | 520, 632 | Replaced the two article class strings. |
| Same TASK component | 570, 1027, 1089, 1302, 1324 | Removed only the fill utility from four panels across five strings. |
| Same TASK component | 1617–1634, 1661–1662 | Added inline card styles and both narrow shadow rules. |
| `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts` | 27, 121 | Checked the fallback root and dense card parent classes. |
| `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | 1878–1887 | Added three assertions against the inline CSS. |

## Spec conformance

| Prescription | Implementation | Result |
| --- | --- | --- |
| Default and dark token placement | Appended to `:root, [data-theme]` and `[data-theme-mode='dark']` respectively. | match |
| `--elev-block-ink` | OKLCH mix of bc into b1 at 50% default and 55% dark. | match |
| `--elev-block-ink-strong` | Shared opaque 70% bc into b1. | match |
| `--elev-block-shadow` | `4px 4px 0 0 var(--elev-block-ink)` | match |
| `--elev-block-shadow-sm` | `3px 3px 0 0 var(--elev-block-ink)` | match |
| `--surface-block-fill` | OKLCH bc mixed with transparent at 3.5% default and 2% dark. | match |
| `--surface-block-fill-hover` | Same mix at 7% default and 3.5% dark. | match |
| Frame the dense provider and its extras once | Added `plan-limit-block` to the existing grid div. Kept dense mode and all children. | match |
| Use the same frame on fallback | Kept `provider-card` on the original div. Both use the inset card radius, space-2 padding, block fill, token-width solid ink border and small shadow. Removed the old inset ring. | match |
| Restyle both TASK articles | Applied `flex min-w-0 flex-col gap-2 rounded-box p-2.5 text-base-content task-block-card` to absence and task. | match |
| Inline TASK rule after section spacing | Kept the styles marker. Added block fill, token-width solid ink border and standard shadow. | match |
| Hover and transitions on both components | Hover changes only the fill. Background color, border color and shadow use the fast duration and standard easing. | match |
| Keyboard focus | `:has(:focus-visible)` uses strong border and shadow ink. Provider offset is 3px and wide TASK offset is 4px. No extra outline or clipping. | match |
| TASK at or below 380px | Existing container query uses the small shadow and repeats the focused selector at 3px with strong ink. Stats rules unchanged. | match |
| Reduced motion | Both components disable transitions under `prefers-reduced-motion: reduce`. | match |
| Increased contrast | Both use `--surface-2` for normal and explicit hover selectors under `prefers-contrast: more`. | match |
| Absence context | Removed only `bg-surface-1`. | match |
| Digest metrics | Removed only `bg-surface-1`. | match |
| Digest error | Removed only `bg-surface-1`. | match |
| Both worktree details | Removed only `bg-surface-1` on each. Preserved focus rules. | match |
| Drawer, preview and menu | Preserved the preview fill at 1514 and all drawer and menu styles. | match |
| Preserve structure and shared surfaces | No DOM structure, attributes other than class, text, behavior, section spacing, shared UI or stats tile changes. | match |
| Conditional glass remediation | No failing Electron measurement supplied. No glass override added. | match |
| Provider tests | One class assertion per render path. | match |
| TASK tests | Standard shadow, small shadow inside the query and 3px strong focus shadow inside that same query. | match |

## Checks

All six requested commands finished successfully on the final code. The five Jest suites passed 154 tests with zero snapshots. Runs were serial. Logs are under `.ptah/tmp/`.

- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json`

  Exit 0, no diagnostics. See `2451-tsc-chat-ui.log`.

- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`

  Exit 0, no diagnostics. See `2451-tsc-chat.log`.

- `npx eslint apps/ptah-extension-webview/src/styles.css libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts`

  Exit 1 on the initial run. After the test regex correction, exit 0 with 0 errors and 2 warnings. See `2451-eslint.log` and `2451-eslint-final.log`.

- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`

  Exit 0, 2/2 suites and 20/20 tests passed in 3.211 s. See `2451-jest-chat-ui.log`.

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts`

  Exit 0, 2/2 suites and 112/112 tests passed in 10.263 s. After the test regex correction, exit 0 again with 2/2 suites and 112/112 tests passed in 6.258 s. See `2451-jest-chat.log` and `2451-jest-chat-final.log`.

- `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts`

  Exit 0, 1/1 suite and 22/22 tests passed in 3.816 s. The dashboard suite was unchanged. See `2451-jest-dashboard.log`.

The initial ESLint failure came from four consecutive spaces in the narrow query test. Replacing those spaces with the equivalent regex quantifier fixed it. The two warnings and the skipped module boundary rule remained on the successful run.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries

/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-task-cards-bd33e616dd4d/apps/ptah-extension-webview/src/styles.css
  0:0  warning  File ignored because no matching configuration was supplied

/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-task-cards-bd33e616dd4d/libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts
  1880:32  error  Spaces are hard to count. Use {4}  no-regex-spaces

/home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-task-cards-bd33e616dd4d/libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts
  760:1  warning  File has too many lines (2252). Maximum allowed is 700  max-lines

✖ 3 problems (1 error, 2 warnings)
  1 error and 0 warnings potentially fixable with the `--fix` option.
```

No requested command was omitted. I did not run Nx, verification wrappers, npm test, a separate Angular template check, build, serve, dev, e2e, package, CI or any wider gate. I did not start or stop Electron or perform a rendered visual review.

## Deviations and risks

- The brief names exactly three files and separately requires two test edits, logs and this report. I applied the limit to production code and made the explicit test and documentation additions.
- The brief summarizes two TASK assertions. Revision 2 requires three, including narrow focus. I followed the final table. The optional article assertion was omitted.
- All four skills were available. The focused check list superseded the angular-developer skill’s general build instruction.
- ESLint had no matching configuration for the CSS file, skipped module boundaries without a cached project graph and warned about the existing oversized TASK component. The focused tests do not establish pixel parity.
- Electron visual review remains open for the four presentations, including dense content at 300px, and glass contrast over temple, aurora and ember in both glass themes. The spec’s solid Anubis measurements do not establish contrast for other themes.
