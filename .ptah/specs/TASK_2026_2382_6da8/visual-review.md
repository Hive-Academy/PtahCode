# Visual Review - TASK_2026_2382_6da8

Page: onboarding "Choose skills for your stack" (`/onboarding/analyze/skills`), Electron only.

## Verdict

**FAIL** (score 5/10).

- 1 visual-breaking finding: in the expanded row, the nested candidate table squeezes the Reason column to about 80 px. One candidate row then grows to about 250 px tall. The approved prototype shows a wide Reason column.
- 0 serious, 4 moderate and 2 minor findings.
- The other checks work: the wide table, the narrow layout, the draft inside the capped scrollport, the keyboard flow and the focus ring in both themes, and the error and empty states.

Why 5 and not higher: the expanded-row detail is a core surface of this redesign, and it does not match the prototype (D1). Why not lower: the main table, the selection, the footer and the keyboard flow work in both themes at both widths.

## Environment

- Build: Electron dev build of the worktree at HEAD `a3c2238e3b` (`build-dev` + `copy-renderer-dev`, exit 0), served from `dist/apps/ptah-electron`. No dev server was used; Electron loads the fresh build directly.
- Capture harness: `.ptah/tmp/vr-skills/` (Playwright `_electron` with the e2e fixtures, an isolated user-data dir and DB, and every RPC faked in main). Run once under the verify lock (`--task vr-skills`). Result: 1 passed in 44.9 s, log `.ptah/tmp/vr-skills.log`.
- Data: the real judged review `/home/amun/ptah-extension/.ptah/analysis/ptah-extension/skill-review.json` (read-only): 21 stack items, 10 covered, 2 to build, 9 with no skill needed, 207 skills found, 11 chosen.
- Themes: `anubis` (dark) and `anubis-light`.
- Viewports: 1280x900 and 400x900. These are an audit selection around the spec's <640 px collapse, not a support contract.
- Screenshots: `visual/` (32 PNGs). Metrics: `visual/metrics.json`.
- After the run, no Electron process from this worktree was left running (checked with `ps aux | grep -i electron`).

## Checks

| # | Check | Dark | Light | Screenshot | Result |
|---|-------|------|-------|-----------|--------|
| 1 | Wide populated judged table | pass | pass | `01-wide-1280-*.png`, `01b-wide-1280-scrolled-*.png` | All 7 columns (Stack item, Verdict, Skill, Source, Installs, Coverage, Details). 21 of 21 rows. Summary counts match the data. Page scrollWidth 1280 = clientWidth, so no horizontal scroll. The table scrollport ends above the sticky footer. |
| 2 | Expanded row: nested candidate table + rejected reasons | FAIL | FAIL | `02-expanded-1280-*.png`, `05b-detail-open-focus-inside-light.png` | The detail shows coverage, AI verdict, stack evidence and the model reason. In the nested candidate table, the Reason column is about 80 px wide and the Skill column takes the free width (D1). No rejected row appears in any screenshot, so the rejected reasons were **not verified**. |
| 3 | ~400 px: name wraps beside checkbox, verdict under item name, no page h-scroll | pass with notes | pass with notes | `03b-narrow-400-rows-*.png`, `03-narrow-400-expanded-*.png`, `03c-narrow-400-rail-*.png` | Visible columns: Stack item, Skill, Details. The long name "Typescript Advanced Types" wraps to 2 lines beside the checkbox (`skillLines: 2`, not clipped). The inline verdict badge sits under the item name. The page does not scroll sideways (scrollWidth 400 = 400). The table scrollport itself scrolls sideways by 8 px (360/352) and shows a scrollbar (D2). The nested candidate table overflows to 470/352 (D3). |
| 4 | Dirty draft inside the capped `.ptah-table-scrollport` | pass with notes | pass with notes | `04-draft-typed-1280-*.png`, `04b-draft-tab-from-body-*.png`, `04c-draft-name-focused-*.png`, `04d-draft-narrow-400-*.png` | The scrollport is capped at 540 px and the draft stays inside it. Typing works. Create and Cancel can be reached at 1280 and 400. The install button turns off with the notice "Finish or cancel the open skill draft before installing". When the name field has focus, `scroll-padding-top: 36px` keeps the input out from under the sticky thead, but the "Skill name" label, the draft heading and Preview sit under it (D4). The editor textarea is 58 px tall, about 3 lines (D5). |
| 5 | Keyboard: Enter opens the expander, Escape returns focus, focus ring visible | pass | pass | `05a-focus-expander-*.png`, `05b-detail-open-focus-inside-*.png`, `05c-after-escape-*.png` | Tab reaches the expander. Enter sets `aria-expanded=true`. Tab moves into the detail ("Select Angular Developer", in-detail=true). Escape closes the detail (`aria-expanded=false`) and returns focus to "Details for Angular 22.2". The ring is a solid 2 px outline with a 2 px offset: dark `rgb(212,175,55)`, light `oklch(0.48 0.12 70)`. The scrollport edge cuts off the right side of the ring (D6). |
| 6 | Empty and error states | pass with notes | pass with notes | `06-error-1280-*.png`, `06b-error-400-*.png`, `07-empty-1280-*.png` | Error: "Could not load skill recommendations." with Try again and Back, and the footer offers "Continue without skills". Empty: "No skills found for this stack." with Search the registry, plus the Find more skills panel. In the empty state the footer reads "11 of 11 selected / Install 11 skills and continue" with no skills listed. This is most likely state carried over from the earlier scenario in the same session; see Not checked. |

## Defects

1. **Reason column collapses in the nested candidate table.** Severity: visual breaking (prototype divergence that breaks the detail hierarchy).
   - Viewports: 1280, dark and light.
   - Screenshots: `02-expanded-1280-dark.png`, `05b-detail-open-focus-inside-light.png`.
   - What renders: Reason is about 80 px wide, below its declared `minWidth: 136`, while Skill spans about 700 px. One candidate row is about 250 px tall, so the 16 rem residual box shows a single candidate.
   - Prototype: `prototype/screenshots/wide-dark.png` gives Reason about 380 px and each row 2 lines.
   - Likely cause: the skill cell button has `class="candidate-skill w-full ..."` (`libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.html:82`) together with `.candidate-skill { max-inline-size: 0 }` (`skill-candidate-table.component.ts:78`), so the auto table layout gives the Skill column the free width. Column widths are declared at `skill-candidate-table.component.ts:35-43`.
2. **The 400 px table scrollport scrolls sideways.** Severity: moderate.
   - Screenshots: `03b-narrow-400-rows-light.png`, `03b-narrow-400-rows-dark.png`.
   - What renders: `.ptah-table-scrollport.ptah-table-reflow` has scrollWidth 360 against clientWidth 352, so a horizontal scrollbar shows under the rows. The page itself does not scroll. Spec §6 asks for no horizontal scroll at 400.
   - Likely files: the column min widths of the stack table (Stack item 120 + Skill + Details) in `stack-skill-review.component.html` and `.css`, or the shared `ptah-table` reflow styles.
3. **The nested candidate table overflows at 400 px.** Severity: moderate.
   - Screenshot: `03-narrow-400-expanded-dark.png`.
   - What renders: `ptah-skill-candidate-table.skills-residual` measures 470/352. The candidate name is cut with an ellipsis ("Typescript Advanced Typ...") while its meta lines wrap below it. Long stack-item names in the main table are also cut ("Claude Agent S...", `03b-narrow-400-rows-light.png`).
   - Likely file: `skill-candidate-table.component.ts` (`.candidate-name` nowrap with ellipsis, column min widths) and `stack-skill-review.component.css:103`.
4. **The draft label hides under the sticky thead when the name field is focused.** Severity: moderate.
   - Viewport: 1280.
   - Screenshots: `04c-draft-name-focused-1280-dark.png` and the light variant.
   - What renders: the input stays visible (top 370, under the 36 px header that ends at 366). The "Skill name" label, the "Skill draft · …" heading and the Preview button sit under the sticky header, so the focused field shows without its label.
   - Likely cause: the scroll-padding on the scrollport (36 px, equal to the thead height) leaves no room for the label. Increase the padding or focus the label's field group.
5. **The draft editor is small inside nested scroll areas.** Severity: moderate.
   - Screenshots: `04-draft-typed-1280-light.png`, `04d-draft-narrow-400-light.png`.
   - What renders: the Skill content textarea is 58 px tall (3 lines) inside the 540 px capped scrollport, inside the scrolling page. In `04-draft-typed` the textarea's bottom edge (399) sits on the scrollport's bottom (398), and Create and Cancel (444-476) are hidden until the scrollport scrolls. The draft is usable, but three nested scroll areas make it awkward to edit.
6. **Minor items.**
   - (a) The scrollport cuts off the right side of the expander's focus ring at 1280 (`05a-focus-expander-light.png`).
   - (b) The "Details for Angular 22.2" tooltip stays visible after Escape and covers the Coverage header (`05c-after-escape-light.png`).

## Prototype fidelity

- Approved prototype: `prototype/index.html` with `prototype/screenshots/`.
- Fidelity: **DEVIATES**.
  - The candidate-table column proportions differ (D1).
  - The header is laid out differently: the prototype puts "← Back" above the title, while the build puts Back inline. The build also shows model chips and a folder card above the page, which the prototype does not show.
  - The footer in the build stacks the "Next…" text above the action row. The prototype puts it on one line below.
  - The badges (Install, Covered, No skill needed, Not needed, Available), the single primary action, the filter chips, the Stack item select and the verdict and coverage notes match the prototype. The light theme uses the theme's teal for the primary action and for checked checkboxes, as the theme defines.
  - The "Not judged" chip and the search-failure banner are not shown because the real data has no such items. This is data, not a deviation.

## Accessibility notes

- The focus ring is visible in both themes. Contrast was estimated from the computed colours: light about 5:1 and dark about 9:1 against the row background. Both pass WCAG 2.2 AA 1.4.11 (3:1). These figures come from the computed values, not from a pixel measurement.
- The expander target is 32x32 px, which passes the 24x24 AA target size.

## Not checked

- Rejected candidate rows and their reasons (check 2). No capture scrolled to them.
- Whether the empty state's "11 of 11 selected" footer is a product defect. The harness changed the mocks inside one session without a reload. It needs a fresh-session empty-state capture to confirm.
- The error toast "Motion setting is unavailable." is a harness artifact: the mocked RPC has no handler for it.
- Hover and pressed states, loading and preparing states, the consent dialog, preview error, and the 600 px width.
- Platforms other than this Linux Electron build.

## Re-run after visual fixes (orchestrator, 2026-12-02 17:07 UTC)

Verdict: **PASS WITH NOTES**. Same Playwright `_electron` capture script, fresh Electron dev
build (`build-dev`, `copy-renderer-dev`, exit 0), real judged data, dark and light. Run-1 captures
moved to `visual/run1/`; run-2 captures in `visual/`.

| Defect | Run 2 result | Evidence |
| --- | --- | --- |
| 1 Reason column collapses | Fixed: Reason wide, candidate rows 1-2 lines, matches prototype proportions | `02-expanded-1280-dark.png` |
| 2 400 px scrollport scrolls sideways | Fixed: doc 400/400, no table scrollbar | `03b-narrow-400-rows-light.png`, `metrics.json` narrow |
| 3 400 px nested table overflow, names cut | Fixed: fits, names wrap, hidden columns shown as meta lines | `03-narrow-400-expanded-dark.png` |
| 4 Draft label under sticky header | Fixed: no inner scrollport; label visible when the name field has focus | `04c-draft-name-focused-1280-light.png` |
| 5 Small draft editor in nested scroll | Fixed: tall textarea, one page scroll | `04c-draft-name-focused-1280-light.png` |
| 6 Focus ring clip / lingering tooltip | Fixed: full focus ring visible on the expander in light theme; no tooltip after Escape | `05a-focus-expander-light.png`, `05c-after-escape-light.png` |

Notes: the only narrow overflow in `metrics.json` is the app shell tab strip (not this page).
The column header now sticks to the page scroll (decision 18).
