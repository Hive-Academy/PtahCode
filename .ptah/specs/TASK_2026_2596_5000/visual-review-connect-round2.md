# Visual check, round 2: Connect step and CLI install cards (after VF1)

Score 8/10. Items 1 to 4 and 6 to 15 are fixed. No new Blocking, Serious or Moderate defect. It is not 9 because item 5 is still open (AL2) and some widths and states were not captured.
By images only: `screenshots/connect-after/` against `screenshots/connect/`, plus `.ptah/tmp/onboarding-connect-ptah-glass{,-light}.json`: 55 captures per theme, 0 problems, 0 overlaps, 0 axe findings.
Audit sizes: 1280, 464, 800 (minimum window), 800 and 1100 with panels. Sources: WCAG AA and design-spec (as in round 1).

## Items

Names are `<scene>-<theme>-<width>`. "d/l" means both themes were opened.

| # | Fixed | Images opened | Seen and measured |
| --- | --- | --- | --- |
| 1 | Yes | missing-d/l-464-full, window-panels-dark-800, window-panels-light-800, ready-several-dark-464-full, install-failed-dark-464-full, stop-failed-light-464-full, signing-in-codex-dark-464-full, check-error-light-464-full | The name keeps its width. State on its own line, action and Details on the next. No overlap. 1280, 800 and 1100 stay on one line |
| 2 | Yes | install-failed-dark-464-full, stop-failed-light-464-full, signing-in-codex-dark-464-full, installing-dark-464-full | Lowest listed, dark / light: Install failed 6.5 / 6.9, May still be running 6.5 / 6.9, Waiting for sign-in 7.5 / 5.7, Could not check 7.5 / 5.5, Ready 8.3 / 6.4, Show details 6.0 / 6.8. Before: 2.90 to 4.04 |
| 3 | Yes | cli-missing-dark-464-full, cli-failed-light-1280-full, cli-installed-dark-1280-full, cli-installing-light-464-full | Install and Retry are outline. The only gold button is Add Ptah CLI instance |
| 4 | Yes | missing-d/l-464-full, -1280, ready-several-dark-464-full | Strip, bar and row all say "Claude Code". No cut-off word at 464, 800 or 1100. No word needed two lines |
| 5 | Waits (AL2) | installing-details-light-1280-full, cli-installing-light-464-full | The light bar is still faint |
| 6 | Yes | missing-d/l-464-full, -1280 | Gold edge on the selected row in both themes |
| 7 | Yes | missing-d/l-1280, check-error-light-464-full | The ring fits the heading and does not cut the subtitle |
| 8 | Yes | missing-d/l-1280, missing-dark-464-full | Install rows and the Sign in row have equal height. Sign in aligns with its chip. No empty line |
| 9 | Yes | window-min-dark-800, window-panels-light-1100, window-panels-d/l-800 | Compact strip follows the column. No "C..." labels |
| 10 | Yes | install-failed-open-dark-1280-full, -light-464-full | One log, with "Hide details" |
| 11 | Yes | ready-details-dark-464-full, manual-open-troubleshooting-light-1280-full | Do it myself, Check again, Add a named account, Install guide, Troubleshooting: all 24 px high, both themes |
| 12 | Yes | axe results, all captures | No nested main, no heading jump |
| 13 | Yes | install-failed-dark-464-full, cli-failed-light-1280-full | "choose Do it myself" on Connect, "choose Guide" on the cards |
| 14 | Yes, Linux view | manual-open-troubleshooting-light-1280-full | No loose "Windows CMD" line. The Windows method itself was not captured |
| 15 | Yes | cli-guide-d/l-1280-full and -464-full | Lane name at the left, Close at the right, in one row |

## Effects of the fix that were checked

- Wrapped rows at 464, window-min and window-panels: order is name, state, action, Details, then status, progress and log. A Ready row keeps the chip at the left and Details at the right. No disturbing empty gap.
- Selected row: the fill stays quiet and chips are readable in both themes. The switch confirm group (switch-light-464-full) is intact.

## New or open defects

| Severity | Theme, width | Image | Defect and small fix |
| --- | --- | --- | --- |
| Serious (waits, AL2) | light, all | installing-details-light-1280-full | Item 5: faint progress bar. Owner B16, after PR 1985. Not counted in this verdict |
| Minor (open) | both, all | cli-missing-dark-464-full | The "Details" summary on a CLI card is 16 px high (design-spec: 24 px). The WCAG 2.5.8 spacing exception appears to apply. Add `min-h-6` to the summary |
| Minor | both, all | missing-light-1280 | The heading ring has almost no side space, so the letters nearly touch it. Add `px-1 -mx-1` to the h1 |

## Limits

- Not captured: 320 and 660 px (the 36rem and 23.5rem breakpoints), signing-in and failed states at 800, the Windows method tab, Stopping, `no-installer`, the guide after a failed install on a card. If needed: `ready-several` and `signing-in-terminal` at 660; `manual-open` with the Windows tab at 464.
- Outside this fix, same before and after: the shell is cut at the right at 464 and at 800 with panels; the lane row is cramped at 464 (cli-installed-light-464, where the script lists 2.75:1 for "v2.1.14"; the text looks readable and the value was not re-measured).
- Still images only: no motion, no live keyboard or hover test beyond the captured states.

## Six before-and-after pairs for the pull request comment

Same file name in `screenshots/connect/` and `screenshots/connect-after/`.

1. `missing-dark-464-full` (items 1, 4, 6, 7)
2. `window-panels-dark-800` (items 1, 9)
3. `missing-light-1280` (items 6, 7, 8)
4. `cli-stopped-dark-464-full` (item 3)
5. `install-failed-open-dark-1280-full` (items 2, 10, 13)
6. `cli-guide-dark-1280-full` (items 3, 15)

Verdict: APPROVED
