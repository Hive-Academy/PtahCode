# Visual Review - TASK_2026_2527_e8fa

Verdict: PASS (no breaking or serious findings; 2 moderate, 2 minor)

## Environment
- Electron (build-dev + copy-renderer-dev of ptah-electron, fresh, under verify lock), 1800x1107 window, Settings > Providers.
- Scenario: apps/ptah-electron-e2e/src/design-preview/settings-decision-gemini.shot.ts (new; reuses settings-lanes.fixtures.ts, only overrides agent:getConfig decisionModel; theme via support/axe setTheme). 4 tests passed (ready/no-credential x dark/light).
- Only one viewport (1800 wide) was opened; narrow widths were not reviewed.

## Screenshots (.ptah/specs/TASK_2026_2527_e8fa/screens/, git-ignored)
gemini-decision-{ready,no-credential}-{dark,light}-{row,editor,picker}.png (12 files). Inspected: ready-dark-editor, ready-dark-picker, ready-light-picker, no-credential-dark-row, no-credential-light-editor. The other seven (row/editor for the remaining state and theme combos) were not opened.

## Checks
- Picker: "Gemini Decision" sits between "Ollama Cloud" and "TypeSafe Jev", same row height, font, padding and check-mark treatment as Ollama Cloud in both themes. Selected state is legible in dark and light.
- Editor: help text discloses remote use ("sends routing input off this machine to Google Gemini API"), and the row repeats it ("request text and lane data leave this machine and are sent to Google Gemini API"). No key input is shown; the fixed model appears as a read-only mono field "gemini-decision-2" with help text. Request timeout field and disabled Save are consistent with other kinds.
- Setup: "Set up Google Gemini API" is a native button with visible text label (editor: data-testid decision-gemini-setup; row: decision-setup with aria-label "Set up Google Gemini API"). Present in no-credential row; absent when ready. Not measured: keyboard focus ring and exact contrast ratio (not captured).
- State badges: "ready" and "no credential" render with the same badge style as other rows; the no-credential row adds "Detail: No Gemini API key stored".

## Findings
### Visual breaking / Serious
None.

### Moderate
1. Row state message truncated with an ellipsis: "No Gemini API key is stored. Set up Google ..." and "Google Gemini API is ready to answer routin..." (consumer-row-decision, left column; both themes). The key instruction is cut off, though the setup button below the control carries it. Suggest allowing the message to wrap or exposing it via title/tooltip.
2. In the no-credential row, the "Detail:" line, the remote-data sentence and the setup button stack directly under the trigger with no gap (decision-detail / decision-locality / decision-setup); the button's text link style looks like body text. Spacing is tight but readable.

### Minor
3. Picker listbox overlaps the popover footer hint, so hint text bleeds behind the list bottom ("Unset saves at once...", all themes). Likely pre-existing for every kind, not specific to Gemini.
4. Trigger label truncates to "Google Gemini API · gemini-dec..." (model id cut). Same truncation pattern as the other rows ("Claude (s...").

## Not covered
Narrow widths, keyboard focus-ring capture, side-by-side Ollama Cloud editor screenshot (picker option parity only), measured contrast ratios.
