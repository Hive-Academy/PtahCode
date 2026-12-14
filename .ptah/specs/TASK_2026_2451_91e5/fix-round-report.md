# TASK_2026_2451_91e5 fix round

## Fixes applied

| Finding | Change | File and line | Status |
| --- | --- | --- | --- |
| Style 1 | Copied the three design comments, escaping backticks in TypeScript. Documented opaque ink over glass and the glass override of `--elev-shadow`. | `provider-lane-limit-tile.component.ts:153–156`, `inspector-task-section.component.ts:1631–1633,1665–1668`, `styles.css:258–259` | done |
| Style 2 | Paired reduced transparency with increased contrast in both existing media queries. Kept their declarations intact. | `provider-lane-limit-tile.component.ts:157`, `inspector-task-section.component.ts:1634` | done |
| Style 3 | Added both strong shadow tokens, used them at all three focus sites and checked the tokens in the spec. | `styles.css:264–265`, `provider-lane-limit-tile.component.ts:147`, `inspector-task-section.component.ts:1628,1669`, `inspector-task-section.component.spec.ts:1891,1897` | done |
| Style 4 | Anchored both narrow shadow assertions to the container and selectors without relying on indentation. | `inspector-task-section.component.spec.ts:1893–1898` | done |
| Style 6 | Moved both block fills immediately after the highlight in each theme block. | `styles.css:253–255,269–271` | done |
| Style 7 | Put `task-block-card` first on both articles. | `inspector-task-section.component.ts:520,632` | done |
| Style 8 | Named revision-2 specificity in the visual review group and both related tests. | `inspector-task-section.component.spec.ts:1847,1878,1884` | done |
| Style 9 | Queried `.plan-limit-block` directly. | `provider-lane-limit-tile.component.spec.ts:129` | done |
| Logic 2 | Required the base resting and focus rules in the source preceding the 380px container. | `inspector-task-section.component.spec.ts:1884–1899` | done |
| Logic 3 | Checked each paired media query for the base and hover selectors and opaque background, including both provider variants. | `provider-lane-limit-tile.component.spec.ts:19–24`, `inspector-task-section.component.spec.ts:1878–1882` | done |
| Logic 5 | Redeclared all four shadows in dark mode and explained why they must resolve ink locally. | `styles.css:275–279` | done |

## Checks

Ran the commands sequentially under the workspace lock with `node scripts/verify.mjs --exec --task fix2451-N -- <command>`. Each numbered log is in `.ptah/tmp/fix2451-N.log`.

| N | Command | Result |
| --- | --- | --- |
| 0 | `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` | Exit 0. No diagnostics. |
| 1 | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Exit 0. No diagnostics. |
| 2 | `npx eslint apps/ptah-extension-webview/src/styles.css libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts` | Exit 0. 0 errors, 2 warnings. ESLint ignored `styles.css` because no configuration matched. The inspector component triggered `max-lines` at 2,259 lines against a limit of 700. |
| 3 | `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts` | Exit 0. 1/1 suite and 6/6 tests passed. |
| 4 | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | Exit 0. 1/1 suite and 78/78 tests passed. Angular emitted NG0956 warnings about tracking collections by identity. |
| 5 | `npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/surface-opacity.spec.ts apps/ptah-extension-webview/src/app/design-tokens.spec.ts` | Exit 0. 2/2 suites and 87/87 tests passed. |

All six commands passed. All 171 tests passed across four suites. No failures.

## Not fixed

- **Style 5** — Kept the approved names `.plan-limit-block` and `.task-block-card`. Searching for `block` finds both.
- **Style 10** — Kept the distinct classes and existing radius and padding utilities as requested.
- **Style 11** — The inspector file already exceeds the line limit. Splitting it remains a separate follow-up.
- **Logic 1** — Rendered Electron measurements remain outside the requested focused checks. The Jest guards check CSS source.
- **Logic 4** — Kept the requested direct selector assertion. Additional mutual-exclusion checks were outside the fix list.
- **Logic 6** — Ran the two requested webview suites. The additional status badge suite was outside the verification list.
