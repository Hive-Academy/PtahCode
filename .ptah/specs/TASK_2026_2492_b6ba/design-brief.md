# Design brief: compact session inspector (Plan limits and Task)

> **Read section 11 first.** Section 11 holds the senior amendments. Where
> section 11 and an earlier section disagree, section 11 wins. It replaces the
> dataset of section 5, the thresholds of section 4.2, and the file names of
> section 9.

Task: TASK_2026_2492_b6ba. Phase: design only. Output of the build step: four static HTML prototypes, one per concept (A, B, C, D). Each prototype shows Plan limits and Task together, in dark and light themes, at 336 px.

## 0. Goal and scope

The main chat page is too heavy. The inspector sidebar carries too much text. The two worst sections are Plan limits and Task. Make both sections much shorter.

Rules for every concept:

- Short rows.
- A small provider icon on every Plan limits row.
- Only the key number inline: a usage percent, or a count.
- All descriptive text moves into tooltips.
- Clean, professional, elegant. No decoration that carries no data.

Out of scope: all other inspector sections, the renderer source code, the expandable detail panels (`ptah-plan-window-detail`, documents disclosure). Prototypes show a closed "detail" affordance only. Tier 3 content is a stub.

Target width: 336 px (default dock width). Also render 300 px (min) and 448 px (wide) to prove nothing breaks. Dock widths: min 300, default 336, large 400, wide 448, max 560.

Project rules `[project-rule]`: use real tokens only. Muted text uses the muted token, never `base-content` at an alpha. The tooltip contract in section 3 copies `tooltip.directive.ts`.

## 1. Current inventory

Verdicts: KEEP = stays inline. TIP = moves to tooltip. DROP = removed from the sidebar. COUNT = folded into a count or a glyph.

### 1.1 Plan limits

Source: `inspector-limits-lanes.component.ts`, `plan-limit-tile.component.ts` (`variant="inspector"`).

| Slot | Data | Verdict |
| --- | --- | --- |
| Section heading "PLAN LIMITS" | static label | KEEP (one line, 12 px caps) |
| "N providers" count | integer | KEEP as a small count beside the heading |
| Refresh notice paragraph | free text, optional | TIP on a small info glyph in the header. A stale or failed refresh also sets a `warning` dot on the glyph (critical, so it stays visible). |
| Provider tile border, fill, 3 px offset shadow | surface decoration | DROP. Rows sit on the section surface. A hairline `--surface-border` divides rows. |
| Provider name | text | KEEP in concept A and C only as the icon `aria-label`. Full name goes in the tooltip. |
| Plan window label (for example "5-hour", "Weekly") | text | TIP. Inline short code only when a provider has more than one window (`5h`, `7d`). |
| State chip with glyph | enum | COUNT. Fold into row colour plus one glyph (check, alert, octagon, dash). |
| Chevron (disclosure) | affordance | KEEP as one 12 px chevron at row end, visible on hover and focus only. The row stays a button. |
| Meter bar | percent 0 to 100 | KEEP in A, C, D. Replace with a ring in B. |
| Percent value | integer percent | KEEP. This is the key number. |
| Reset line | absolute time | TIP |
| Countdown "Resets in ..." | relative time | TIP. Short form (`2h`) is allowed inline only in concept C hover popover. |
| Caption | free text | TIP |
| Source chips | enum list | TIP (one line: "Source: provider API, 2 min ago") |
| Credits tile | label, value, chip, reset, details | KEEP value as a count or amount only (`$12`). Rest TIP. |
| Individual allowance tile | same shape | KEEP value only. Rest TIP. |
| Local usage tile | same shape | KEEP value only. Rest TIP. |
| Detail lines in extra tiles | text | TIP |
| Expandable `ptah-plan-window-detail` | rich detail | KEEP as tier 3 (click). Not redrawn here. |

### 1.2 Task

Source: `inspector-task-section.component.ts`.

| Slot | Data | Verdict |
| --- | --- | --- |
| Status pill (icon + label, tinted) | enum: in_progress, in_review, blocked, done, other | KEEP as icon plus short label (`Run`, `Review`, `Blocked`, `Done`). Label may drop in concept B and D, where the glyph and colour carry it and the tooltip names it. |
| Relative time | text | TIP |
| "· partial" digest note | flag | COUNT. One small dot on the title. TIP names it. |
| Frontmatter-warning icon | flag | KEEP as a 12 px alert glyph (critical). TIP explains. |
| Parent crumb (monospace) | text | TIP |
| Title (2-line clamp) | text | KEEP, 1 line, ellipsis. Full title in TIP. |
| Folder id (monospace) | text | KEEP short form (`2492`) in the TIP. Full id in the TIP. |
| Meta badges row: type, estimate, executor, duplicates, merged evidence | 5 badges | COUNT. Fold into one `+N` count. TIP lists them. |
| Labels strip, "+N" overflow | coloured chips | COUNT. One label count. TIP lists names. |
| Worktree source strip | text | TIP |
| Relations strip: "N deps", "N related" | two counts | KEEP as two tiny counts (icon + number) in concepts A, B. COUNT into one number in C, D. |
| Documents disclosure | list | KEEP as one row with a count. Click opens tier 3. |
| Recheck control | action | KEEP as one 24 px icon button, ghost variant. Only action on the card. |
| Absence states: Missing, Unlocated, Unreadable | pill + headline + detail | KEEP the pill (critical). Headline and detail go to TIP. |

## 2. Information hierarchy and line budget

### Tier 1: read at a glance (always visible, no input)

Plan limits: provider icon, worst-window percent, state colour and glyph.
Task: status, title (one line), blocked or warning flag.

### Tier 2: one hover or focus away

Plan limits: provider name, window name, reset time, countdown, source, caption, other windows.
Task: parent, full id, relative time, badges list, labels, worktree, relations, absence detail.

### Tier 3: one click away

Plan limits: the existing `ptah-plan-window-detail` panel.
Task: documents list, board link, recheck result.

### Line budget (hard limit)

| Item | Budget at 336 px |
| --- | --- |
| Plan limits, one provider | 1 line (A, C, D 28 to 32 px; B one ring cell) |
| Plan limits, one provider with 2 windows | 1 line. Show the worst window. Tooltip shows both. |
| Plan limits header | 1 line, 24 px |
| Task, ready state | 2 lines max (status line, title line), 56 px total in A, D; 1 line in B, C |
| Task, absence state | 1 line |
| Whole Plan limits with 4 providers | at most 4 x row height + header |
| Whole Task section | at most 72 px plus header |

A prototype that exceeds a budget fails review.

## 3. Tooltip policy

Behaviour (copy `tooltip.directive.ts`, `[ptahTooltip]`):

- Opens on `pointerenter` after 250 ms.
- Opens at once on `:focus-visible`.
- Closes on blur, on Escape, and 100 ms after pointer leave.
- Stays open while the pointer is over the host or over the panel (WCAG 1.4.13: dismissible, hoverable, persistent).
- Panel has `role="tooltip"` and an `id`. The host gets `aria-describedby` to that id.
- Exception: when the tooltip text equals the host accessible name, do not set `aria-describedby`.
- Style: `bg-neutral`, `text-neutral-content`, radius `.25rem`, text `.75rem` (hint size), padding `--ptah-space-1` by `--ptah-space-2`.
- Fade: opacity only, `--ptah-duration-fast` with `--ptah-ease-standard`. Respect `prefers-reduced-motion` (no movement, instant).

Content rules:

- Maximum 3 lines at a maximum width of 240 px. About 120 characters.
- Line 1 is bold: the name (for example "Codex, weekly window"). Lines 2 and 3 are plain facts.
- Use label : value pairs, for example `Resets: Thu 14:00 (in 2 d 3 h)`.
- Use no sentences that restate the percent.
- Rich lists (labels, badges) use a maximum of 5 items, then "+N more".
- No interactive content in a tooltip. No links.

Critical-information rule (mandatory):

- Nothing that only hover or focus reveals may be the only copy of critical information.
- Critical: at-limit, unavailable, blocked, frontmatter warning, stale data, absence state.
- Each critical item shows an inline glyph and colour on the row itself.
- Each row has an `aria-label` that contains the full critical text, for example "Codex, 100 percent used, limit reached".
- Touch users get the same text from the tier 3 click target.
- The prototype must show a "tooltips off" test: remove all `[role=tooltip]`, and every critical state must still be readable.

Trigger target size: each trigger is at least 24 x 24 px (WCAG 2.5.8). Rows are full-width triggers.

## 4. Tokens and icons

### 4.1 Tokens

| Element | Token |
| --- | --- |
| Section surface | `base-100` (dark `#131317`) on the inspector background. No inner card. |
| Row hover fill | `--surface-block-fill-hover` |
| Row divider and ring track | `--surface-border` |
| Primary text (title, percent) | `base-content` |
| Muted text (heading, counts, ids) | muted token (`oklch(66.5% ...)` dark, `oklch(48.96% ...)` light). Never `base-content` at an alpha. |
| Spacing | `--ptah-space-1` (4), `-2` (8), `-3` (12), `-4` (16) |
| Section padding | 12 px (`--ptah-space-3`) left and right |
| Radius (pills, bars) | `rounded-badge` (4 px dark, 16 px light). Bars: 2 px fixed. |
| Type | label and hint `.75rem` (12 px); caption `.6875rem` (11 px). Nothing smaller. |
| Numbers | `font-variant-numeric: tabular-nums` |
| Motion | `--ptah-duration-fast` (120 ms), `--ptah-ease-standard` |
| Focus ring | 2 px outline, `primary`, 2 px offset, on `:focus-visible` only |
| Shadow | none inside the sections. Drop `--elev-block-shadow-sm` here. |

### 4.2 State colours

| State | Rule | Colour token | Glyph |
| --- | --- | --- | --- |
| Healthy | usage under 70 percent | `--state-ink-done` | check-circle (12 px) or none in dense rows |
| Warning | 70 to 89 percent | `--state-ink-need` | alert-triangle |
| At-limit | 90 percent or more | `--state-ink-err` | octagon (filled) |
| Unavailable | no reading | `idle` | dashed ring, text `n/a` |
| Not tracked | provider has no limit | muted token | dash, text `--` |

Task status map (copy the production map):

| Status | Token | Glyph |
| --- | --- | --- |
| in_progress | `--state-ink-run` | play-circle |
| in_review | `--state-ink-need` | eye |
| blocked | `--state-ink-err` | octagon |
| done | `--state-ink-done` | check-circle |
| missing, unlocated, unreadable | muted token, err for unreadable | dashed ring, link-off, alert |

Rules:

- Never use colour alone. Every state has a glyph or a text change.
- Text in a state colour uses the `--state-ink-*` token. Fills and bars use the same token at full strength. Bar and ring tracks need 3:1 against the surface (non-text contrast).
- Record the measured pairs in the prototype README: state ink on `base-100`, muted on `base-100`, tooltip text on `neutral`. Check both themes. Target 4.5:1 for text under 18 px, 3:1 for graphics and state glyphs.
- Light theme uses a different ink value per state (for example `need #8f5200`). Never reuse the dark value.
- The `--bcm` token exists because no single alpha passes contrast on all themes. Do not recreate it with alpha.

### 4.3 Provider icons

- Source: `.ptah/specs/TASK_2026_2492_b6ba/prototypes/provider-marks.json` (real path data, `0 0 24 24` grid, one path).
- Slugs: claude `claude`, codex `codex`, antigravity `antigravity-google`, kimi `moonshot`, ollama `ollama`, copilot `github-copilot`, cursor `cursor`, grok `grok`, openai `openai`.
- Inline each mark as `<svg viewBox="0 0 24 24" fill="currentColor"><path d="..."/></svg>`. Do not fetch icons at run time.
- Size: 16 px in rows (A, C, D). 18 px in the ring centre cell of B. Never above 20 px.
- Colour: `currentColor` set to `base-content` at rest. The mark is not state-tinted. State lives in the percent and the bar.
- Hit area: the icon sits in a 24 px box.
- Monogram fallback: a provider with no mark shows its first letter in a 16 px rounded square (`rounded-badge`), 11 px bold caps, `--surface-border` outline, muted token text. Never a generic bot glyph. The prototype must show one fallback (use a made-up provider "Zed").
- Icon never carries meaning alone. Its `aria-label` is the provider name, or the tooltip carries it.

## 5. Shared prototype data

Use the same data in every concept.

Plan limits (header: "Plan limits", count "5"):

| Provider | Windows | Worst % | State |
| --- | --- | --- | --- |
| Claude | 5h 38, 7d 52 | 52 | healthy |
| Codex | 5h 74, 7d 61 | 74 | warning |
| Antigravity | 7d 100 | 100 | at-limit |
| Ollama | local only | `--` | not tracked |
| Zed (fallback monogram) | none | `n/a` | unavailable |

Plus one credits value for Claude (`$12`) shown only as described per concept.

Task states (render as five switchable examples with a segmented control above the section, outside the sidebar frame):

- in_progress: "Compact the session inspector", 2 deps, 3 related, 5 meta items, 2 labels.
- in_review: same task, status changed.
- blocked: same task, blocked, frontmatter warning.
- done: same task, done.
- missing: absence state "Missing", no title.

Add a theme toggle and a width toggle (300, 336, 448) outside the frame. Each prototype is one self-contained `.html` file with inline CSS and JS, no network.

## 6. The four concepts

All concepts: section header row is 24 px, heading 12 px caps in muted token, count in muted token, right-aligned.

### Concept A: Icon and percent pill rows ("Roster")

Idea: one calm list. Icon, name, then a small pill that holds the percent. The pill colour is the state.

Plan limits wireframe (336 px, inner 312 px):

```
PLAN LIMITS                                  5  (i)
+------------------------------------------------+
| [C] Claude                         [ o 52%   ] >|
+------------------------------------------------+
| [X] Codex                          [ ! 74%   ] >|
+------------------------------------------------+
| [A] Antigravity                    [ # 100%  ] >|
+------------------------------------------------+
| [O] Ollama                         [ -- local ] |
+------------------------------------------------+
| [Z] Zed                            [ n/a     ]  |
+------------------------------------------------+
```

- Row height 28 px. Padding 0 12 px. Gap 8 px.
- Columns: icon 16 px, name 12 px regular `base-content` (flex, ellipsis), pill, chevron 12 px.
- Pill: height 20 px, radius `rounded-badge`, padding 0 8 px, 12 px tabular, 600 weight. Outline 1 px in the state ink, fill is the state ink at 12 percent over `base-100`, text in the state ink, glyph 10 px before the number.
- At-limit pill is solid: fill state ink, text `base-100`. This is the one loud element.
- Divider: 1 px `--surface-border`. Hover fill `--surface-block-fill-hover`.
- Tooltip trigger: the whole row. The tooltip names the window, reset, countdown, source.
- Credits: appears in the Claude tooltip only.

Task wireframe:

```
TASK                                       [ cycle ]
+------------------------------------------------+
| (>) Run   Compact the session inspect...   (!)  |
|     2 deps  3 related  +5      Docs 3     [r]   |
+------------------------------------------------+
```

- Two lines, 28 px each (56 px).
- Line 1: status pill (20 px, same pill spec as above, icon plus 11 px label), title 12 px `base-content` one line, optional warning glyph.
- Line 2: muted 11 px counts with 12 px icons: deps, related, `+N` meta count, Docs count, then the recheck icon button (24 px ghost) at the right.
- Absence state: line 1 only. Pill `Missing`, text "No task linked" is TIP-only, so the line shows the pill and a muted dash.
- Tooltips: status pill (relative time, partial note), title (parent, full id, full title), `+5` (badge list), counts (names of deps).

Trade-off: most readable and familiar. It stays the tallest (28 px per provider) and still repeats pills.

### Concept B: Compact ring grid ("Dials")

Idea: one small ring per provider in a grid. A ring answers "how full" faster than text.

Plan limits wireframe:

```
PLAN LIMITS                                  5  (i)
+----------+ +----------+ +----------+
|  (  52 ) | |  (  74 ) | |  ( 100 ) |
|  [C]     | |  [X]     | |  [A]     |
+----------+ +----------+ +----------+
+----------+ +----------+
|  (  -- ) | |  ( n/a ) |
|  [O]     | |  [Z]     |
+----------+ +----------+
```

- Grid: 3 columns, gap 8 px, cell 98 x 52 px at 336 px (`repeat(3, 1fr)`). At 300 px the grid stays 3 columns (cell 88 px). At 448 px use 4 columns.
- Cell: radius 8 px, 1 px `--surface-border`, fill `--surface-block-fill`, hover `--surface-block-fill-hover`. No shadow.
- Ring: 32 px SVG, stroke 3 px, track `--surface-border`, arc in the state ink, starts at 12 o'clock. Percent text 11 px 600 tabular centred in the ring (no `%` sign inside the ring; the tooltip adds it).
- Provider icon: 14 px, right of the ring, vertically centred. Monogram fallback is 14 px.
- At-limit: ring is full, arc in `--state-ink-err`, a 6 px err dot on the cell corner.
- Unavailable: dashed track, text `n/a`. Not tracked: empty track, text `--`.
- Cell height 52 px; two grid rows total 112 px for 5 providers.
- Tooltip trigger: the cell (button). Cell `aria-label`: "Codex, 74 percent used, warning".

Task wireframe:

```
TASK
+------------------------------------------------+
| (>)  Compact the session inspector...   +5 (!) |
+------------------------------------------------+
```

- One line, 36 px. Status is a 20 px circular glyph (state ink, no label). Title 12 px one line. At right: `+N` count, warning glyph.
- Deps and related fold into the `+N` tooltip.
- Absence: dashed circle glyph, text "Missing" 12 px muted (short word stays, it is critical).

Trade-off: the smallest vertical footprint for many providers, and the best "scan the ring" read. Weak when a provider has two windows (only the worst shows), and a percent in a 32 px ring is tight.

### Concept C: Single-line strip with hover popover ("Ticker")

Idea: each section collapses to one 24 px line. The detail lives in a larger hover popover that is richer than a tooltip.

Plan limits wireframe:

```
PLAN LIMITS                                  5  (i)
+------------------------------------------------+
| [C]52  [X]74  [A]100  [O]--  [Z]n/a             |
+------------------------------------------------+
        popover on hover/focus of one chip:
        +--------------------------+
        | Codex       !  74% worst |
        | 5h  ####------ 74%  2h   |
        | 7d  ###------- 61%  2d   |
        | Source: API, 2 min ago   |
        +--------------------------+
```

- Strip height 28 px. Five chips, gap 4 px, wrap to a second line only below 300 px.
- Chip: height 24 px, padding 0 6 px, radius `rounded-badge`. Icon 14 px, then number 12 px tabular 600. State ink colours the number and a 2 px bottom bar (full width of the chip, length by percent).
- At-limit chip: number plus octagon glyph, solid `--state-ink-err` underline.
- Popover (this concept only): 240 px wide, `bg-neutral`, `text-neutral-content`, padding 8 px, 12 px text. It may use up to 4 lines and a mini-bar per window. It follows the same open, close, hover, focus, Escape rules and `role="tooltip"` contract. It holds no interactive content.
- Tier 3: click a chip to open the detail panel (stub).

Task wireframe:

```
TASK
+------------------------------------------------+
| (>) Compact the session inspector...  +5  (!)  |
+------------------------------------------------+
```

- One line, 28 px. Status glyph 14 px, title one line, count `+N` that folds deps, related, badges, labels. Popover shows grouped facts.
- Absence: glyph plus the word "Missing".

Trade-off: the lightest page (about 60 px for both sections). Costs discoverability: everything useful needs hover or focus, so keyboard and touch must work, and the critical-info rule matters most here.

### Concept D: Segmented-bar density mode ("Ledger")

Idea: a tight table with one segmented bar per provider. Segments give a coarse, quick read and align across rows.

Plan limits wireframe:

```
PLAN LIMITS                                  5  (i)
[C] ####------ 52%
[X] #######--- 74%  !
[A] ########## 100% #
[O] ..........  --
[Z] - - - - - -  n/a
```

Exact layout:

- Row height 24 px (dense). Columns: icon 16 px, bar (flex), percent 36 px right-aligned (12 px tabular 600, state ink), glyph slot 12 px.
- Bar: 10 segments, each `flex: 1`, height 6 px, gap 2 px, radius 1 px. Filled count = floor(percent / 10). Filled segments use the state ink, empty use `--surface-border`. A partial segment shows at 50 percent opacity of the ink (only when percent mod 10 is 5 or more).
- Unavailable: all segments dashed (1 px dashed `idle` outline). Not tracked: all segments empty at 40 percent opacity.
- No dividers. Rows are 4 px apart. Total for 5 providers: 5 x 24 + 4 x 4 = 136 px.
- Tooltip trigger: the row. Tooltip names the provider, window, reset, source.

Task wireframe:

```
TASK                                          done
Compact the session inspector...            [r]
[#####-----] steps 5/10   (>) Run   2d  +5  (!)
```

Exact layout:

- Two lines, 24 px each (48 px). Line 1: title (12 px, one line) and recheck button (24 px ghost). Line 2: a 10-segment progress bar (only when checklist count is known; otherwise omit), status glyph plus short label 11 px in state ink, relative age `2d`, `+N` count, warning glyph.
- Progress bar uses `--state-ink-run` while in_progress. It uses the status ink for other states. If no step data exists, show 10 empty dashed segments and hide the label.
- Absence: line 2 shows "Missing" with a dashed glyph. No bar.
- The relative age `2d` is the one extra inline fact here. Its tooltip gives the full time.

Trade-off: best alignment and the strongest "dashboard" feel. A 10-segment bar is coarse (10 percent steps). Needs a column rule so the percent column never jumps (fixed 36 px).

## 7. State matrix every prototype must show

Plan limits (render all five rows from section 5 at once):

| State | Must show |
| --- | --- |
| Healthy (Claude 52) | check glyph or none, done ink |
| Warning (Codex 74) | alert glyph, need ink |
| At-limit (Antigravity 100) | octagon glyph, err ink, solid emphasis |
| Not tracked (Ollama) | `--`, muted |
| Unavailable (Zed) | `n/a`, dashed, monogram "Z" |

Task (switchable): in_progress, in_review, blocked (with frontmatter warning), done, missing. Blocked and missing must read correctly with tooltips removed.

Also show: loading skeleton for each section (2 rows, `--surface-block-fill`, no animation under reduced motion), and a refresh-notice state (header glyph with a warning dot).

## 8. Interaction and accessibility contract

- Each row is a `<button>` (or `role="button"` with `tabindex="0"`). Enter and Space open the tier 3 stub.
- Tab order follows visual order. Arrow keys are optional.
- Focus ring: 2 px `primary` outline. Never remove it.
- Do not use hover as the only way to reveal a control. The row chevron shows on hover and on focus; the click target is always the whole row.
- Status is not a button: the task status pill is a `<span>`, not a control. The recheck icon is the only action in the Task section.
- `prefers-reduced-motion: reduce` disables transitions and the tooltip fade.
- Text can zoom to 200 percent without clipped text. Ellipsis only on titles and names, each with a tooltip copy.
- Use `lang`, one `<h2>` per section label, and `aria-live="polite"` on nothing (no live regions in the prototype).
- Touch: no hover-only content. Tapping a row opens the tier 3 stub, which repeats the tooltip text.

## 9. Prototype deliverables (per concept)

- File: `.ptah/specs/TASK_2026_2492_b6ba/prototypes/concept-<a|b|c|d>.html`. Self-contained. No external fonts or scripts.
- Inline `:root` and `[data-theme]` blocks with the exact token values from the prompt (dark `anubis`, light `anubis-light`).
- A real tooltip implementation in about 40 lines of JS that follows section 3.
- Controls outside the frame: theme toggle, width toggle (300, 336, 448), task-state switch, "tooltips off" checkbox.
- The sidebar frame is a fixed-width box with `--surface-border` on its left edge, the page background `base-200`, and the inspector background `base-100`.
- A short README block in each file's HTML comment: measured contrast pairs, the criterion (WCAG 2.2 AA), and the lane-introduced constraints (write `none` if there are none).

## 10. Acceptance checklist

Fidelity

- [ ] Uses the shared data in section 5. All five provider states and all five task states appear.
- [ ] Row heights, type sizes, and gaps match the concept spec. No extra lines.
- [ ] Line budgets in section 2 hold at 300, 336, and 448 px.
- [ ] Provider icons use the real path data. One monogram fallback is shown. No generic bot glyph.
- [ ] Every item in the inventory has the verdict applied (inline, tooltip, dropped, or counted).

Tokens

- [ ] Only listed tokens and values. No invented hex values or opacity-based muted text.
- [ ] State colours match section 4.2 in both themes. Light theme uses its own inks.
- [ ] Spacing uses the 4, 8, 12, 16 px scale. Type is 12 px and 11 px only (plus tabular numbers).
- [ ] No bordered card, no offset shadow inside the two sections.

Accessibility

- [ ] Tooltip opens on 250 ms hover and instantly on `:focus-visible`. Closes on blur, Escape, and 100 ms after pointer leave. It stays open over the host and the panel.
- [ ] `role="tooltip"`, panel `id`, host `aria-describedby`. No `aria-describedby` when the tooltip equals the accessible name.
- [ ] Tooltip text is 3 lines or fewer and 240 px wide or less (popover in C: 4 lines).
- [ ] With "tooltips off", at-limit, unavailable, blocked, warning, and missing stay readable.
- [ ] Every state has a glyph or text, not colour alone.
- [ ] Contrast measured and recorded for both themes: text 4.5:1, glyphs and bar tracks 3:1.

---

## 11. Senior amendments (authoritative)

These amendments correct or replace earlier sections. The designer flagged
four open calls. Three are resolved against the source code. The rest fixes
the shared dataset and the file names.

### 11.1 Thresholds come from the code, not from a guess

Section 4.2 proposed warning at 70 percent and at-limit at 90 percent. The
repository already decides this, so use the real rule.

- `BAR_WARNING_PERCENT = 75` in
  `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-tile.styles.ts`.
  **Warning starts at 75 percent.**
- At-limit is **not** a percent threshold. `meterTone` in
  `plan-limit-tile.component.ts` reads the window state: `limit-reached`
  gives the error tone, `near-limit` gives the warning tone, `ok` gives the
  healthy tone. `limit-reached` is evidence that the provider refused a
  request. A provider can read 100 percent and still not be at limit, and a
  provider can be at limit below 100 percent.
- Therefore the at-limit state needs its own signal, not a number
  comparison. The row shows the error ink plus the octagon glyph because the
  state says so.
- Healthy is under 75 percent. Warning is 75 percent or more. At-limit is
  the `limit-reached` state.

### 11.2 The dataset is `prototypes/sample-data.json`

Section 5 invented a dataset. Ignore it. `prototypes/sample-data.json` is the
only dataset. It matches the user request (Kimi at its limit) and it keeps
the four prototypes comparable.

Plan limits, six providers in this order:

| Row | Provider | Mark | Inline number | State |
| --- | --- | --- | --- | --- |
| 1 | Claude (session) | `mark-claude` | 41% | healthy |
| 2 | Codex | `mark-codex` | 78% | warning (at or above 75) |
| 3 | Antigravity | `mark-antigravity-google` | 12% | healthy |
| 4 | Kimi | `mark-moonshot` | 100% | at-limit (`limit-reached`, cooldown) |
| 5 | Ollama | `mark-ollama` | — | not tracked (local only) |
| 6 | Zed | monogram `Z` | ? | unavailable (no usage source) |

Row 6 replaces the `copilot` row of `sample-data.json`. Zed has no vendored
mark, so it proves the monogram fallback and the unavailable state in one
row. Keep every other field of the `provider:copilot` record, and change
`label` to `Zed`, `monogram` to `Z`, and `mark` to `null`.

Claude and Codex each have two windows. Show the worse one inline. The
tooltip lists both. That is the section 1.1 verdict and it stands.

### 11.3 The Task section shows five rows, not one

Production renders one linked task. The user asked for "a few tasks in
different states", so the prototypes render all five rows of
`sample-data.json.tasks.rows` stacked, in order: in_progress, in_review,
blocked, done, missing.

- Use the heading `TASKS`.
- Do not add a state switcher. Stacked rows let the user compare density and
  all five states in one screenshot.
- Add this HTML comment above the section: `<!-- Production shows one linked
  task. Five rows here show every state at once. -->`
- The line budget of section 2 applies **per row**, not to the whole
  section.

### 11.4 File names and the build harness

- Section 9 named the files `concept-<a|b|c|d>.html`. The real names are
  `prototypes/v1.html`, `v2.html`, `v3.html` and `v4.html`, where v1 is
  concept A, v2 is B, v3 is C and v4 is D.
- `prototypes/prototype-kit.md` holds the page skeleton, the harness CSS, the
  tooltip script and the accessibility contract. Copy them verbatim. Do not
  write a new tooltip implementation.
- `prototypes/tokens.css` holds the real token values. Copy the whole file
  into the `<style>` block. Do not retype a token value.
- `prototypes/provider-marks.svg.html` holds the real marks as an SVG sprite.
  Paste it into `<body>` and reference a mark with
  `<svg class="mark" aria-hidden="true" focusable="false"><use href="#mark-claude"/></svg>`.

### 11.5 Scope cuts

Drop these from the prototypes. They cost build time and do not help the
choice.

- The width toggle (300, 336, 448). Render 336 px only. Keep the layout
  fluid so a later width change does not break it.
- The loading skeleton state of section 7.
- The task progress bar of concept D ("steps 5/10"). No such data exists in
  the view model. Use the relative age instead.

Keep the theme toggle and keep the "tooltips off" checkbox: both are
review gates.

### 11.6 The focus ring uses `base-content`, not `primary`

Section 4.1 and section 8 specify a 2 px `primary` focus outline. That fails
contrast in the light theme and is corrected here.

Measured against the light surface `base-100`
(`oklch(97.788% 0.004 56.375)`):

| Pair | Ratio | Requirement |
| --- | --- | --- |
| `primary` `oklch(85% 0.138 181.071)` | **1.40:1** | 3:1 (WCAG 1.4.11) — fails |
| `base-content` `oklch(23.574% 0.066 313.189)` | 15.91:1 | passes |
| `base-content-muted` `oklch(48.955188% 0.044796 348.478612)` | 6.03:1 | 4.5:1 — passes |

`anubis-light` takes its primary from the Cupcake palette, a pale teal. It
is a fill colour meant to carry dark text, not a line colour on a cream
surface. Every focus ring therefore uses
`outline: 2px solid var(--base-content)`, which is what the kit's own
harness button already does.

The muted ratio above is a cross-check of the token copy: 6.03:1 matches the
value recorded in `tailwind.config.js` for `--bcm` on `base-100`, so
`tokens.css` is faithful.

### 11.7 What stays as the designer decided

- Drop the bordered tile and the offset shadow inside the two sections. Rows
  sit on the section surface with hairline dividers.
- Show the worst window inline, and list every window in the tooltip.
- Keep the word `Missing` inline. An absence state is critical.
- [ ] Targets at least 24 x 24 px. Visible focus ring on every control.
- [ ] Reduced motion honoured.

Elegance

- [ ] Whitespace is even. Columns align across rows (percent column fixed width).
- [ ] One loud element at most per section (the at-limit state).
- [ ] No more than two font weights (400 and 600).
- [ ] Heading, count, and icon sizes are consistent across both sections.
- [ ] The section is visibly lighter than today: at least 50 percent less height than the current layout for the same data.

## 11. Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Warning at 70, at-limit at 90 percent | 75/95, 80/100, 70/90 | No threshold found in the grounding facts. 70/90 gives earlier warning and keeps the red state rare. | Yes. Change two constants. |
| Drop the provider-tile border and offset shadow in these two sections | keep, drop | Border and shadow cost 8 px per tile and repeat for every provider. | Yes |
| Show worst window only inline | worst, all, first | Budget is one line per provider. The tooltip lists all windows. | Yes |
| Keep the word "Missing" inline in all concepts | tooltip only, inline | It is a critical absence state (section 3). | Yes |
