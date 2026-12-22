# Context

## Request

1. The plan limits in the session sidebar take too much space. The user asked before for a larger
   chart only. The change `fc65a5e7bd` also scaled the text and the cards.
2. Command Center tooltips and popups open at the window top-left. Some move late, some stay there.
   The earlier fix `89d13dde04` did not solve it.

## Measured cause of the overlay defect

`command-center-overlays.shot.ts` records the rectangle of each visible popup in every animation
frame of the Electron renderer.

- CDK overlays (`ptahTooltip`, `ptah-native-popover`) and the node card: correct from the first frame.
- "Change theme" menu (`popover="auto"`): first frame at 0,0, placed on the next render. Fixed.
- Native `title` tooltips (about 900 in the renderer): the page does not draw them. On Wayland they are
  system popups, and Chromium opens them at the window top-left
  (<https://issues.chromium.org/issues/358041219>). The user runs GNOME on Wayland. The system popup
  itself was not recorded, because the harness cannot read compositor surfaces.

## Decisions

- Type BUGFIX, depth Minimal. The coordinator implements it; an independent reviewer reads the diff.
- `PtahTitleTooltipService` shows each `title` in the page instead of an edit of about 900 bindings.
  It covers all three renderer windows.
- Rejected: `--ozone-platform=x11`. It blurs the app on a fractional scale and changes all windows.
- The dials keep two cards per row. The ring is 56 px (30 px originally, up to 112 px before this task).
  Text has fixed sizes.
- Out of scope: native `select` lists and system context menus are also system popups.

## Added request

3. Remove the box shadow from the task card in the stats sidebar. The border stays.

## Results

- Overlay probe after the fix: each titled control showed an in-page tooltip and no popup moved after
  its first paint. Three runs each missed one tooltip. An event log of a later miss showed the real
  desktop mouse as it crossed the test window. A run that hovered each control six times had no miss.
- Dials, three providers at 540 px: section height 906 to 630 device px (dark) and 783 to 630 (light).
- Not covered: SVG `<title>` in charts. It is still a system tooltip.

## Added request: use the row, not the height

4. A card with more than one model family or tile (Antigravity, Ollama Cloud) takes a full row and lays
   its blocks side by side. Other cards keep two per row. Checked at 300 px and 540 px, both themes.

## Added request: the same providers as Analytics

5. The sidebar listed an unused provider only when it was Ollama Cloud or Grok (hardcoded ids, commit
   `bcf68f5115`). The host already sent every account. Decision: list each configured account that has
   a reading, from the start. An account without a reading (Grok "n/a", a missing key) shows only when
   the session uses it; Analytics still lists it with its reason. The section no longer waits for a
   session id, but the inspector itself still needs the first message.
6. Unused accounts list the windows of every model scope. A credit balance or allowance shows only when
   the account reports no window, to keep the cards short. Review round 4 approved; its three open items
   (false "Limits not tracked", rule comment, retired account that sticks) are fixed.
