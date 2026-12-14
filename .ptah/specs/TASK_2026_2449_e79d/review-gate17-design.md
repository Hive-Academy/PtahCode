# Gate 1.7 independent design review for TASK_2026_2449_e79d

## Verdict

REVISE

The status grouping and fixed card geometry are viable. Resolve the tree ownership and focus contract before implementation. The prototype also hides sessions in the forced 56 px rail. I reviewed the documents, renderer source, installed axe rules and all 18 supplied Electron captures. This was a static review. I did not launch an app, run axe, execute tests or change the design.

## Findings

1. **Blocking — The status heading fails the tree ownership check.** `design-spec.md:102–126,229`, `prototype/index.html:150,246,260`, NFR-1.1/9. Axe follows the group and encounters an exposed heading. Use the sibling disclosure and named tree structure below in the spec, prototype and README. Keep the two session levels.

2. **Serious — The keyboard contract gives Tab two destinations.** `design-spec.md:85–98,113–114,194–196`, AC-8.7, R4, parity 27/39–44. Tab enters row actions in §6 and exits on the next press in AC-8.7. The mock always sets the kebab to −1, lets its click select the session and has no Escape path (`index.html:223,295–318`). The real `.rc-select` already ignores pointer events (`compact-rail-card.component.ts:144–150`). Replace the hidden focusable button in tree mode with the row as the activation target. Adopt the explicit navigation and action modes below. Preserve the resolved parent name for nested children as an accessible description. Level 2 alone cannot tell someone jumping straight to a child whose session it is. Keep permission, branch, task and off-board child count information from `selectName` (490–493), with current state conveyed by `aria-current`.

3. **Serious — The 56 px rail loses pointer access to hidden children.** `design-spec.md:140–144,235`, `index.html:226–227,244–260`, parity 51–52. Twelve tiles yield ten dots in both captures. The ring gives no route to the other two. There is no chevron, chips disappear, and automatic collapse disables widening (`canvas-rail.component.ts:174–194`, `canvas-rail-board.component.ts:919`). The mock also filters navigation by invisible group controls. In 56 px mode show every session once in flattened tree order, ignoring saved group and parent folds for rendering and Up/Down. Retain the 32 × 56 button, 24 px actions cell, per-session attention, names and tooltips. Restore folds on widening, revealing a newly selected child. Use the existing compact footer icons. Both captures show overflowing full labels.

4. **Serious — Handoff precedence contradicts AC-2.7.** `design-spec.md:52–54,77,241` says the old tile becomes a leaf even if present. `task-description.md:135–155` gives the resolved on-board parent priority. Keep children there while it is present. Only when absent, follow renderer predecessor links to the newest on-board successor, else show an orphan. Apply that rule on close too. Document both tiles present, a two-hop chain, restart and cycle rejection. Retain D9’s renderer-only boundary.

5. **Serious — The relation slot competes with a dense callout and can hide the count.** `design-spec.md:46–51,61,247–249`, `index.html:97,210–219`, AC-4.2/3/10. Dense metadata exists only with `!callout() && hasMeta()`. A callout occupies the same 22 px track (`compact-rail-card.component.ts:242–249,309–388`). The mock always supplies plain meta. Its total is only in the tooltip and accessible name, and the 60% ellipsis can lose whole states. Reserve a nonshrinking visible total using the existing `⑂ N` pattern. Keep the ranked summary or orphan hint on line two even without meta. With a dense callout, reserve action widths first and truncate the message and relation text independently. Specify a compact count-and-state fallback and expose the full text on focus and hover. Demonstrate a 352 px case with mixed states and permission actions, in both expand states. Preserve off-board-only counts, and distinguish the on-board roll-up from any additional off-board children.

6. **Serious — A new selected orphan misses AA in light mode.** `design-spec.md:63,169–181`, `index.html:87,99,214,218`. The muted hint and glyph inherit the same 3.85:1 pair on the active fill that §10 dismisses as existing metadata. Use `base-content` for the active relation and glyph (9.13:1 light), and for active small metadata to meet NFR-2.3. Add a selected orphan in both themes. Use the renderer’s actual theme names before calling `runAxe` because the helper’s default theme switch selects `anubis` / `anubis-light` (`apps/ptah-electron-e2e/src/support/axe.ts:47–52,141–166`).

7. **Serious — Reusing the current FLIP key alone splits a moving tree.** `design-spec.md:115–117,150–159,251`, `canvas-rail-flip.ts:68–90,128–139,167–178`. Only the largest individual displacement gets carried frames. Other cards take a delayed path. The prototype instead translates individual cards over 220 ms, leaving chevrons, guides and headers behind (`index.html:241,264–271`). Key a carried block by root ID. Apply one delta and timeline to its wrapper including the gutter and guides, suppressing descendant transforms during that move. Keep separate card measurements for sibling moves and geometry. Preserve displaced headers, omit hidden rectangles, and distinguish newly inserted rows from newly revealed rows. Reduced motion must reveal instantly and fade only actual insertions for 120 ms. Include an expanded moving tree in the simulation.

8. **Moderate — Reconcile the accepted threshold with the contract.** `design-spec.md:146–148,234,240`, AC-11.4, parity 51. Record the 640–719 behavior change in the requirements and inventory before coding. Correct the pane label, cover the md inspector and label the forced-open 640 comparison as a counterfactual. See D-A6 below.

9. **Moderate — Group collapse can leave cards visible but unreachable.** `index.html:55–62,72,205,243–263,287–299`. The author rule `.list { display:flex }` overrides ordinary HTML hidden styling. Only the child list gets an explicit override. Apply `.list[hidden], .children[hidden] { display:none }`, retain mounted rows, and restore focus to the toggled header after rendering. Mirror the session count and group attention badge. Count each child once across needs, error and matched needs-you requests, including a running child with a request. Announce actual key and jump reveals once. The current jump silently removes fold flags.

10. **Moderate — The captures omit the changed rows in three named states.** `prototype/README.md:33–40`. Recapture the orphan, group move and close results in Electron with the relevant rows scrolled into view or in dense mode. Show the destination header with the moved family, and both surviving orphans with their parent hints. Keep the supplied before images. Include the real horizontal chip scroller from `canvas-rail.component.ts:194` so the last status remains reachable.

11. **Moderate — The handoff omits the performance and focus invariants.** `design-spec.md:243–253`, AC-7.7/8, AC-10.4–6, NFR-3. Assign the pure indexed O(n) relationship build, stable identity on unchanged shape, 50-tile unit case and 20-tile/9-running zero-shift check to architecture and verification. The mock’s per-root filter and `indexOf` comparator (`index.html:184–198`) are unsuitable as production guidance. Specify sibling-relative move announcements, retained focus and scrolling after move, nesting and folding. Preserve layout equality for state-only updates.

12. **Minor — Some values lack the cited source.** `design-spec.md:39–45,60,137`, `index.html:69,74–77`. Use the cited kebab’s 10% hover mix (`canvas-rail-card.component.ts:283`) or name 8% as a new choice. Mark the 12 px step and 60% cap as design choices. Derive the elbow from the actual title center, including border, density and workflow offset. End the last guide at that elbow even when attention increases the outer row height. Treat 8 px scrollbar allowance as an estimate. The relative title-space gain with equal gutters is still 80 − 40 = 40 px.

### Requirements and parity audit

| Requirement | Design answer and remaining work |
|---|---|
| FA-1 | §§3, 7 give two levels, aligned leaves and one row per tile. Keep AC-1.3–5 flattening, cycle and uniqueness rules in the resolver. |
| FA-2 including AC-2.7 | §§3, 12 delegate lookup and restart to architecture. Correct precedence per finding 4. Retain the ordered tab, SDK and organization fallbacks and reactive adoption. |
| FA-3 | §§3, 5, 11–12 and prototype lines 160–198 preserve rank, idle fallback, group order, session counts and individual badges. Findings 7 and 9 cover movement and folded groups. |
| FA-4 | §§3–5, 11 define disclosure, roll-up, reveal and snackbar behavior. Add D5 explicitly to the handoff. Start expanded, store choices per rail and root tab ID in memory, reset on restart. The sample’s folded auth family is a fixture. Findings 3, 5 and 9 apply. |
| FA-5 | §§3–5, 11 keep the orphan glyph, shortened hint and name. Use AC-5.2’s cross-workspace title, session list name, then “agent session”. Re-nest on resolution. Findings 4 and 6 apply. |
| FA-6 | §§5, 12 and prototype lines 184–198,319–324 cover Recent, Manual and jumps. Keep stored tie order and search all sessions in displayed order, including folded descendants. Reveal the destination tree’s actual group, which may differ from the child’s own status. |
| FA-7 | §§5–6, 11–12 retain manual sibling swaps, edge refusal and flat storage. Keep unrelated slots and Recent refusal. Finding 11 covers focus and announcements. |
| FA-8 | §§6–8 cover arrows, Home/End, activation and Escape. Findings 1–3 apply. Preserve input, menu, dialog, tablist, popover and horizontal-scroll exclusions in `canvas-rail-keyboard.ts:50–105`. |
| FA-9 | §§5, 7, 12 separate selection from disclosure and keep cancel, last-child and next-then-previous close repair. Use the prior visible order for repair, then the empty-board fallback. Findings 2 and 4 apply. |
| FA-10 | §§7, 9, 12 preserve geometry and address R7. Findings 7 and 11 apply. |
| FA-11 | §§8, 12 and handoff cover 384/368/352/56, literal classes and `railWidthPx`, unchanged persistence and no resizer. Findings 8 and 12 apply. |
| FA-12 | §§11–12 retain session counters, density, large-list hint, empty states and footer. Fix prototype clipping per findings 3 and 10. |
| NFR-1 | §§6–7, 10–11 are incomplete until findings 1–3 and 9 are resolved. Electron axe remains required. |
| NFR-2 | §§4, 10 and supplied captures cover both solid mock themes. Finding 6 applies. Verify glass and final renderer states separately. |
| NFR-3 | §9 and row 54 cover only part of the performance contract. See finding 11. |
| NFR-4 | Electron and parity specs are named. Renderer checks and CI belong to implementation. No runtime pass is inferred here. |

**Parity.** §12 assigns every ID from 1 through 62 exactly once. Rows 1–12 map to grouping and chrome, 13–22 to ordering, 23–36 to cards and actions, 37–44 to focus, 45–47 to motion, 48–52 to width and dots, 53–58 to geometry and surrounding controls, and 59–62 to pane and persistence. Accept row 24’s indent in-tree and “↳” plus hint for orphans. Row 25 keeps the old pill where all children are off-board. The “None” removal claim depends on preserving count information, named relationships, actions and every dot as specified above. No drag or resizer exists to migrate.

**AC-4.10 passes at the specification level.** The base heights remain 128 and 56 px. The tracks total 118 px (26 + 16 + 54 + 22) and 46 px (24 + 22), plus 8 px padding and 2 px border. Reuse track two. Preserve existing workflow and attention extras on the outer host, never measure the subtree as a card (`compact-rail-card.component.ts:47,116–123,487–489`, `canvas-rail-card.component.ts:78–88`, `canvas-rail-geometry.ts:6–8`).

**Tokens and contrast.** The mock’s hex values are local copies of the two renderer themes (`apps/ptah-extension-webview/tailwind.config.js:316–339,361–384`). New chrome consumes variables. I found no independent literal color for it. Keep production references token-based. Recomputing sRGB luminance on solid `base-100` gives dark/light ratios of 15.71/15.39 for content, 13.07/6.49 for muted, 9.77/5.69 for need, and 1.94/1.58 for the 22% strong border (`src/styles.css:252`). The light active mix at `compact-rail-card.component.ts:64–68` confirms finding 6. Solid measurements cannot guarantee contrast on a translucent scene.

Accept the full-width guide as decorative under [WCAG 2.2 SC 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). The 12 px step, aligned root edges, disclosure and roll-up remain visible without it. ARIA alone would not supply a visual cue. At 56 px the indent vanishes. Add a 4 px child dot offset within the same hit area or use a ≥3:1 guide, for example the muted content token.

## ARIA form ruling

**Reject D-A1. Use D7 with an explicit rail-wide navigation controller.** A generic [ARIA 1.2 group](https://www.w3.org/TR/wai-aria-1.2/#group) can contain a button. The [tree ownership table](https://www.w3.org/TR/wai-aria-1.2/#tree) lists treeitems and groups containing treeitems. The [APG tree pattern](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/) models navigable nodes as treeitems and a parent’s child collection as a group. It provides no separate header-button node within that navigation model.

The decisive check here is [axe-core 4.13.0 required children](https://github.com/dequelabs/axe-core/blob/v4.13.0/lib/checks/aria/aria-required-children-evaluate.js) (`package-lock.json:17338–17340`, installed `axe.js:13619–13622,27718–27807`). Its traversal expands allowed groups and checks the exposed roles underneath. The proposed `h2` contributes a disallowed heading. Removing just the heading exposes a disallowed button. `aria-allowed-role` checks role suitability for the HTML element separately (`axe.js:28157–28177`). A native heading/button does not itself misuse a role. This is a source-based prediction, not an axe run.

Use this structure for each nonempty status, with unique IDs and the existing count and attention markup inside its disclosure.

```html
<section data-rail-group="running">
  <h2><button type="button" data-rail-group-toggle="running"
      aria-controls="running-tree" aria-expanded="true">
    <span id="running-label">Running</span> 2
  </button></h2>
  <ul id="running-tree" role="tree" aria-labelledby="running-label">
    <li role="treeitem" aria-label="Build, Done, 1 child session, 1 running"
        aria-level="1" aria-posinset="1" aria-setsize="1"
        aria-expanded="true" tabindex="0">
      <div data-rail-card data-tab-id="a">…</div>
      <ul role="group" data-rail-children>
        <li role="treeitem" aria-label="Compile, Running"
            aria-level="2" aria-posinset="1" aria-setsize="1" tabindex="-1">
          <div data-rail-card data-tab-id="b">…</div>
        </li>
      </ul>
    </li>
  </ul>
</section>
```

- Keep the outer rail collection neutral. Hide the controlled tree on status collapse and the child group on parent collapse. Omit `aria-expanded` on leaves. Use `aria-current` only for the active session. Keep the status key on the section and the heading as a direct child for R7. Adapt the existing `li[ptah-canvas-rail-card]` selector and its fixed-height `role="listitem"` host to the inner row wrapper (`canvas-rail-card.component.ts:55–89`). Avoid nested list items without a list.
- Give exactly one visible session `tabindex="0"` across all sections. Keep disclosures independently tabbable. Allow Down on an open disclosure to enter that tree’s first session and transfer the stop. Up/Down cross visible group boundaries, Home/End span the rail. Document this as the product’s cross-tree extension to APG. Left/Right operate within a family. If all groups close, hold focus on a disclosure until rows return.
- Define AC-8.7’s exit as leaving session navigation for the next external control, which can be a status disclosure. For normal navigation keep inner controls at −1. Advertise F2 with a short accessible instruction to enter row actions, then allow Tab among those actions and Escape back to the row. Keep ordinary pointer access, menu keys and focus restoration. Align R4 and §6 with that rule. Handle activation only on the originating row, so nested events cannot also select the parent. Never hide a focusable control with `aria-hidden`.
- Making statuses level-1 treeitems would also solve ownership, but moves sessions to 2/3, changes Left/Right and adds header stops to row traversal. That conflicts with AC-1.3, FA-8 and NFR-1.2.

## D-A6 ruling

**Accept 720 px as a deliberate change to AC-11.4 and parity 51.** Q2 delegates this to design. Keeping 640 sacrifices another 80 px at the narrowest expanded width. Moving the cutoff by the same 80 restores the old minimum budget. The 640–719 range now forces dots and disables manual expansion, so finding 3 matters.

| Board and mode | Left rail | Space after left rail | Chat budget with compact inspector |
|---|---:|---:|---:|
| sm 640 today | 272 | 368 | 312 |
| sm 640 wider, forced open for comparison | 352 | 288 | 232 |
| sm 640 under D-A6 | 56 | 584 | 528 |
| sm 720 under D-A6 | 352 | 368 | 312 |
| md 1120 today | 288 | 832 | 776 |
| md 1120 wider | 368 | 752 | 696 |
| md 1200 wider | 368 | 832 | 776 |

These are width budgets before gaps and padding. The focused compact inspector occupies 56 px. At md 1200 a default 336 px open dock would leave 496 px versus 576 today. The existing 560 px guard therefore switches to overlay. With that dock width it can sit beside chat again at 1264 (368 + 336 + 560). This md effect comes from widening and is independent of the sm cutoff. Check 719/720, 1119/1120, 1200 and 1264. Keep the positive-width guard, sm dock-open rule with split exception, user collapse preference and unpersisted automatic override. No persisted pixel width.

Evidence comes from `canvas-board-mode.ts:6–12,22–42`, `canvas-rail-board.component.ts:71,414–440`, `canvas-inspector-dock.component.ts:17,68,87–91,287–314` and `inspector-dock-width.ts:21,31`.

## Screenshots checked

All files below are in `prototype/screenshots/`. Each pair was opened directly.

| Dark | Light | Observation |
|---|---|---|
| before-dark.png | before-light.png | Live glass rail, one Finished card and open inspector. |
| proto-expanded-dark.png | proto-expanded-light.png | Parent focus frame, separate current child, visible step and elbows. |
| proto-collapsed-attention-dark.png | proto-collapsed-attention-light.png | Waiting family below the fold as disclosed. |
| proto-dense-dark.png | proto-dense-light.png | Done root in Running, two running and two done, orphan hint and Waiting mark ●1. |
| proto-orphan-dark.png | proto-orphan-light.png | 368 px rail. The named orphan is outside the visible area. |
| proto-rail56-dark.png | proto-rail56-light.png | Smaller child dots and ring, ten dots, overflowing footer labels. |
| proto-board640-dark.png | proto-board640-light.png | Both read 287 px. The prototype’s 1 px dashed stage border consumes the remaining pixel (`index.html:31,42`). No inspector is modeled. |
| proto-group-move-dark.png | proto-group-move-light.png | Running count rises to nine in the header and the announcement changes. The moving family is offscreen. |
| proto-close-parent-dark.png | proto-close-parent-light.png | Running group count reaches seven. Neither newly orphaned row is visible. |

## Decisions

| Decision | Options considered | Evidence | Reversible |
|---|---|---|---|
| Use external disclosures and one named tree per status | D-A1, status treeitems, D7 | Axe traversal, explicit levels 1/2, existing header focus repair | Yes, before implementation |
| Separate keyboard navigation and row actions | Ordinary Tab through actions, explicit F2 entry | AC-8.6/7, R4, menu and permission parity | Yes |
| Show all dots while narrow | Preserve folds, flatten temporarily | Forced collapse and parity 52 | Yes, retain choices in memory |
| Accept 720 after contract update | 640 or 720 | Same 312 px compact-inspector chat budget at first expanded width | Yes, one threshold and its boundary specs |
| Accept decorative guide in expanded rail | Raise contrast everywhere, retain redundant guide | Visible step and disclosure in both themes, SC 1.4.11 | Yes |
