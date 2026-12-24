# VF1: fixes of the visual check (Connect and CLI install cards)

R = `libs/frontend/onboarding/src/lib/ready/`, C = `libs/frontend/chat/src/lib/settings/`. Item 5 is not touched (AL2). Nothing was rendered: "visual" rows need the second check.

| # | File:line | Change | Proof |
| --- | --- | --- | --- |
| 1 | `R/provider-panel.component.ts:63-83,109,129` | The row is a size container. Name block has a 10rem basis. Row up to 36rem: state, action and Details go under the name. Row up to 23.5rem: the state has its own line, action and Details share the next one | visual; order: "keeps the state, the action and Details as separate items after the name" |
| 2 | `R/connection-choice.component.ts:81,255`; `R/provider-panel.component.ts:131` | Selected fill is `--glass-sel` over `--glass-scrim-text` (design section 4). The chip has its own `--glass-scrim-text` fill | visual; numbers below |
| 3 | `C/ptah-ai/lanes-add-more-strip.component.ts:189` | `[primary]="false"` on the cards only | "shows no primary install action on the cards, before or after a failure" |
| 4 | `R/ready-connection-step.page.ts:59,119,183`; `R/setup-strip.component.ts:109,216` | Strip and bar use the option name. The word has a `title`; in the compact strip the current word wraps to two lines, so the state is not cut off | "names the chosen connection in the strip and the bar as its row does", "gives the full word in a title..." |
| 6 | `R/connection-choice.component.ts:83` | Gold edge set inline, `oklch(var(--p))` | visual (jsdom drops `var()` colors, so no unit test) |
| 7 | `R/ready-step-frame.component.ts:75` | Heading is `w-fit`, 2px ring at offset 1px, 4px gap to the subtitle. Still `h1[tabindex="-1"]`, so the shell focuses it | visual |
| 8 | `C/providers/cli-setup/cli-setup-action.component.ts:122,279` | Status uses `[textContent]`, so `empty:hidden` matches. Sign in has `self-start` only in the full guide | "leaves the status line empty...", "aligns Sign in with its row..." |
| 9 | `R/setup-strip.component.ts:201`; `R/ready-step-frame.component.ts:41,46` | Container queries. Strip is compact at 42rem of its own width (a 720px column less padding). Pane padding and action bar follow the column (720 and 560) | visual |
| 10 | `C/providers/cli-setup/cli-setup-guide.component.ts:180,297` | New input `besideAction`: no second log for running, failed and timeout runs, which the action shows. Set on Connect and, if install is not refused, on the cards | "shows the installer log once..."; one log each in the provider-panel and strip specs |
| 11 | `R/provider-panel.component.ts:219,303-336`; guide `:123,151,163,182,250,261` | 24px minimum height. `summary` uses a 24px line, which keeps its triangle | visual |
| 12 | `R/ready-step-frame.component.ts:58`; guide `:64,289` | `main` is now `div`. New input `headingLevel` (2 or 3, default 3) | "renders no main landmark...", "takes its heading level from the host..." |
| 13 | action `:339,472-508,722-727`; strip `:184,190` | Text names the control: "choose Do it myself", on the cards "choose Guide". The full guide keeps "use a command below", where the commands do show | "names the control that opens the manual commands after a failure" |
| 14 | guide `:121,321`; removed from the provider panel | Second command of a method shows inside that method (Windows CMD under Windows) | "shows the Windows CMD command only in the Windows method" |
| 15 | strip `:228-234` | Header row with the lane name and Close at the right, 8px gaps | "heads the open guide with the lane name and Close..." |

Heading levels: Connect h1 > h2. Cards (Settings and CLI tools) h2 Lanes > h3 Add more > h3 guide. The Settings wizard uses the full guide, which has no heading.
Users of the action: Connect (primary by role, unchanged), cards (now secondary), full guide (`legacy`, ignores `primary`).

## Item 2: layers and contrast

Calculated, not rendered. The brightest pane color (83,83,80) comes from the top band of the selected row in the dark `missing`, `ready` and `install-failed` captures, with the old 12% tint removed. Light uses the two extremes, pane black and white.

| Theme | Layers, bottom to top | Row | Under the chip |
| --- | --- | --- | --- |
| dark | pane, `--b1` 62%, `--bc` 12%, chip `--b1` 62% | (69,70,72) | (41,42,46) |
| light | pane, `--b1` 60%, `--b1` 94%, chip `--b1` 60% | (241,237,247) to (247,243,253) | (245,241,251) to (247,243,253) |

| Chip ink | Dark: before, row fill only, with chip fill | Light, lowest with chip fill |
| --- | --- | --- |
| Install failed (err) | 2.75, 4.5, 6.86 | 6.76 |
| Needs sign-in, Not verified, Could not check (need) | 3.19, 5.21, 7.95 | 5.57 |
| Ready (done) | 3.46, 5.66, 8.63 | 6.50 |
| Other states (text ink) | 5.13, 8.38, 12.78 | 15.07 |

The row fill alone leaves Install failed at the limit, so the chip fill is needed. With a much brighter pane (170 gray) the lowest chip is still 5.85. Links on the dark row, checked with gold `#e4b94a`: 5.07.

## Checks (each through `scripts/verify.mjs --exec`)

- jest onboarding, 5 specs: 73 passed. jest chat, 3 specs plus `cli-orchestration-matrix`: 89 passed.
- `ngc --noEmit` for both libs: exit 0. eslint on the 16 files (8 sources and their specs): 0 errors, 7 warnings (non-null assertions in older strip tests).
- The new tests were not run against the old code.

## Deviations and small choices

- Item 1: section 7 wraps at a 560px column. The row wraps at about 660px, because Check again and Waiting for sign-in do not fit beside a 10rem name below that.
- Item 1: no wrapper around state, action and Details. The action also renders the status, progress and log, which must stay full width under the row.
- Item 2: the prototype chip fill is 9% of its ink, which lightens the chip and lowers contrast. The scrim token is used instead.
- Item 4: the two-line word is not in the design; it is the smallest change that keeps the state visible at 320px.
- Item 13: `spawn-failed`, `no-installer` and `unavailable` had the same wrong "below", so they changed too: "To install it yourself, choose ...".

## Open points for the second check

- Breakpoints 36rem and 23.5rem come from widths measured in the captures. Check Could not check, May still be running and Waiting for sign-in at 320, 464, 660 and 800px.
- The readiness banner on other steps still says "Claude (subscription)"; it is outside this write set.
- Nine changed files were not Prettier-clean before this batch, so I did not reformat them. A commit hook that runs Prettier will add format-only lines.
