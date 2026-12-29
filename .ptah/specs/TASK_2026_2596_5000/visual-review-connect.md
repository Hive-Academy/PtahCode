# Visual check: Connect step and CLI install cards (TASK_2026_2596_5000)

Score 5/10. Blocking 1, Serious 4, Moderate 6, Minor 4. Desktop widths follow the design closely. The narrow column does not.

## How it ran

Fresh development build of this worktree in the real Electron app, driven by Playwright. Each host reply is a fixture: no installer and no sign-in ran.
1. `node scripts/verify.mjs --exec --task visual-connect -- bash -c "npx nx run ptah-electron:build-dev && npx nx run ptah-electron:copy-renderer-dev"` (`NX_DAEMON=false`)
2. `node scripts/verify.mjs --exec --task visual-connect -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts onboarding-connect-check` (2 passed). `PTAH_SHOT_ONLY=<scene,...>` repeats single scenes.

- New temporary file: `apps/ptah-electron-e2e/src/design-preview/onboarding-connect-check.shot.ts` (tsc and eslint: 0 errors, 1 max-lines warning). The coordinator decides if it stays.
- Sizes (audit selection): 1280x800; 464x800 = the "400 px" case (374 px page column between the rails). Extra: 800 (minimum window width, `main-window.ts:52`) and 1100 with both side panels toggled.
- Method: axe; text contrast against the painted pixels (WCAG AA 4.5:1, design-spec section 9); overlap of text boxes; Tab order.
- **Incident:** my first trial run (32 s, 5 scenes) used the default `electronApp` fixture. It isolates `userData` and the main database, but not HOME. That app instance wrote to the user's real Ptah home: `settings.json` and `state/sessions-test.sqlite` have the end time of that run. `settings.json` is valid JSON, but I had no earlier copy, so I cannot say which values changed. I restored nothing. The capture file now uses a temporary HOME, and later runs did not touch either file. The default fixture still has this gap for all other specs.

## Images

Folder `screenshots/connect/`. Name: `<scene>-<dark|light>-<width>.png`; `-full` is the same page in a tall window. dark = ptah-glass, light = ptah-glass-light.

| Scene | State |
| --- | --- |
| `checking`, `ready`, `missing`, `signed-out` | basic states; `missing-*-hover` and `missing-*-tabbed` add hover and focus |
| `ready-several` | Claude Code, Codex and Copilot ready, Antigravity not verified, Kimi signed out |
| `signing-in-terminal`, `signing-in-codex` | waiting for sign-in |
| `installing`, `installing-details` | install runs; log open; `installing-*-live` has the animation on |
| `install-failed`, `install-failed-open`, `stop-failed` | failed; log and manual view open; stop not confirmed |
| `check-error`, `check-error-details`, `unreadable` | check failed; saved connection not readable |
| `switch`, `ready-details` | confirm group; Details open |
| `manual-open`, `manual-open-troubleshooting`, `focus-main-action` | Do it myself open; keyboard focus on Install |
| `window-min`, `window-panels` | 800 px; 800 and 1100 px with panels |
| `cli-missing`, `cli-installing`, `cli-failed`, `cli-stopped`, `cli-installed`, `cli-guide` | cards in Settings, Providers |

## Defects

Paths: R = `libs/frontend/onboarding/src/lib/ready/`, C = `libs/frontend/chat/src/lib/settings/`.

| # | Severity | State, theme, width | Defect | File and small fix |
| --- | --- | --- | --- | --- |
| 1 | Blocking | All states with an action, both themes, 464. Also a real 800 px window with panels open | The state chip is painted over the vendor line and over "Main" ("OpenAI's" under "Needs sign-in"). The name column shrinks to 6-36 px and Details drops alone to a new line. See `missing-dark-464-full`, `window-panels-dark-800` | `R/provider-panel.component.ts:80,88`: `flex-1` has a zero basis, so the row never wraps in time. Give the name block a minimum (for example `flex-[1_1_10rem]`) and put chip, action and Details in one wrapping group, as section 7 says |
| 2 | Serious | Selected row, dark, both widths | Chip text is below 4.5:1: Install failed 3.63 (2.90 at 464), May still be running 3.30 (3.12), Waiting for sign-in 3.83 (3.36), Could not check 3.83 (3.64); Show details 4.04 while installing; Ready 3.95 at 464 | `R/connection-choice.component.ts:81`: `--glass-sel` (12 % white) replaces the dark tile fill. Layer it over the scrim, as `R/setup-strip.component.ts` does for the current step |
| 3 | Serious | `cli-missing`, `cli-failed`, both themes and widths | Up to four gold Install or Retry buttons at once, next to the gold "Add Ptah CLI instance". The design has outline Install buttons; Continue is the only primary | `C/ptah-ai/lanes-add-more-strip.component.ts:186`: add `[primary]="false"` (the default is true, `cli-setup-action.component.ts:335`) |
| 4 | Serious | All, both themes; worst at 464 | The strip and the bar say "Claude (subscription)" or "Codex (subscription)", while the row and the design say "Claude Code". At 464 the longer name cuts off the live state: "Needs i...", "Check i...". No `title` holds the full text | `R/ready-connection-step.page.ts:58,177`: use the option name (`connectionOption(id).name`), and add a `title` to the strip word. Do not change the shared display names |
| 5 | Serious | `installing`, `cli-installing`, light | The progress bar is nearly invisible: moving part 1.37:1 and track 1.0:1 against the card (3:1 needed for the moving part) | `apps/ptah-extension-webview/src/styles.css:3680`: the light track color covers the moving part. Use a darker light track and a transparent bar for `progress:indeterminate` |
| 6 | Moderate | All, both themes | The selected row has no gold edge. In light only the radio shows the selection | `connection-choice.component.ts:83`: the glass tile rule (`styles.css:3429`) wins over `border-primary`. Set the border color inline, like the background |
| 7 | Moderate | First view, both themes | The page heading has focus, and its full-width ring cuts through the subtitle | `R/ready-step-frame.component.ts:61`: `w-fit` plus a small gap, or no ring on programmatic focus |
| 8 | Moderate | Rows with Install | These rows are about 9 px taller with an empty line at the bottom, and Sign in sits higher than its chip | `C/providers/cli-setup/cli-setup-action.component.ts:118`: `empty:hidden` never matches, because the interpolation leaves spaces. Use `[textContent]` |
| 9 | Moderate | 800 and 1100 with panels | Strip labels shrink to "C...", "T." and "Needs ins...". The compact form follows the window width, not the column | `R/setup-strip.component.ts`, `R/ready-step-frame.component.ts`: container queries instead of `max-width` media queries |
| 10 | Moderate | `install-failed-open` | The same log shows twice: "Hide details" above, "Show details" in the manual view | `C/providers/cli-setup/cli-setup-guide.component.ts:150`: hide it when the action shows the log |
| 11 | Moderate | Details, failed, manual | Text actions are 16 px high (Do it myself, Check again, Add a named account, Install guide, Troubleshooting). Design-spec section 4 sets 24 px as the smallest target; the WCAG 2.5.8 spacing exception can apply | `provider-panel.component.ts:277-318`, the guide: `min-h-6 inline-flex items-center` |
| 12 | Minor | All | axe: a `main` inside another `main` (two rules); heading jump from h1 to h3 in the manual view | `ready-step-frame.component.ts:44`: use `div`; manual view heading: h2 on Connect |
| 13 | Minor | `install-failed` | "use a command below", but no command shows until Do it myself is open | Name "Do it myself" in the text |
| 14 | Minor | Manual view of Claude Code | "Windows CMD (prompt has no PS)" shows on Linux, outside the manual box | `provider-panel.component.ts:330`: move it into the Windows method |
| 15 | Minor | `cli-guide` | Close is a lone button at the top left, with no gap to the box below it | `lanes-add-more-strip.component.ts`: a header row with the name and Close at the right |

## Checks that passed

- One primary action in each Connect state. `check-error`, `unreadable`, `installing`, `signing-in` and `checking` have none. The design makes Retry primary for "failed", but `check-error` shows an outline Check again, equal to the state table.
- Focus order: heading action, radio, action, Details, confirm group, next rows, Skip. Each stop has a visible 2 px ring. Focus on Install is clear in both themes.
- No horizontal scroll in the page at any width, and long URLs wrap. The shell itself is cut at the right at 464 px and at 800 px with both panels open; that is shell layout, not this task.
- axe: no critical or serious violation. Light text is 4.8:1 or better.
- Heading, subtitle, chips, action names, "Installing. This can take a few minutes." and "Confirm or cancel your choice." equal the design.
- After a successful install the Codex card becomes a lane with Test, and the count goes from 7 to 6.

## Differences from the prototype (not in the defect list)

- Primary buttons are flat (brown in light) instead of a gold gradient with dark ink. All primary buttons in the app look like this, so the cause is not in this diff.
- State chips and "Main" have no filled pill. The failed row has no red box, and "Do it myself" is a plain link without an icon under "Show details".
- Details facts are three lines instead of one. Links have no icons, and `details` triangles show next to the wrench icon.
- Status text starts under the vendor mark, not under the name. Rows are taller (about 70 px against 54 px).
- CLI cards stack Install, Guide and Details; the prototype has one compact row. The new CLI tools page is a later batch.
- The strip has three steps, by plan (step order wiring is open).

## Not shown

- The cards inside the present CLI tools step: checked only in Settings. It is the same component.
- Cancel in progress ("Stopping"), start refused (`no-installer`), Windows and macOS method order, and reduced transparency: no capture made.
- Movement of the progress bar: computed style says the animation runs; still images cannot prove smooth motion.
- Real window at 400 px: not possible, because the minimum width is 800 px. The 464 px size is an emulated viewport.

Verdict: REVISE
