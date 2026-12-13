# Visual review

Captured from the real Electron renderer bundle through the `plan-limits` harness, at 280, 360
and 440 px in `anubis` and `anubis-light`. 60 files before, 60 after. The 10 pairs used in the
pull request are in `screenshots/pr/`; the full sets are not committed.

The whole harness suite passed on the redesigned bundle: 511 passed, 22 skipped.

## Did it answer the four reported problems?

### 1. Cards of different providers are not alike — FIXED

In the baseline, the "Unknown owner" usage-only card had no bars, no metric and a different body
grid, so it did not read as the same object as the Claude and Codex cards beside it. After the
change, all four cards in the Analytics capture have the same four zones at the same offsets:
provider mark and name, a large number with a caption and a state badge, the body, then a footer
with the source and the observation age. A usage-only card fills the metric slot with what it
actually has ("No usage recorded") instead of leaving a hole.

The rail was worse, because a provider with no card view model rendered a hand-written grid.
That branch is gone, so the rail has one card structure.

### 2. Distracting typography — FIXED, and verified by measurement

Six type sizes became three. The amber pace text is gone. I checked this on the pixels rather
than by eye, because my first read of the capture was wrong: I thought colored body text was
still present, and it was subpixel antialiasing next to the red badges.

| Capture | Ink pixels on the pace line | Strongly warm pixels |
|---|---|---|
| Before | 339 | 262 (77 %) |
| After | 582 | 0 (0 %) |

The remaining red and amber are badges, which carry an icon and a word, so color never carries
meaning alone.

### 3. No provider identity, weak hierarchy — FIXED

The provider marks were already present and are kept. The hierarchy is new: one number at 24 px
is the only element above 14 px on a card, so the eye lands on the worst window first, then on
the rows. At the 360 px rail the header now fits "Claude (subscription)" in full, where the
baseline truncated it to "Claude (subscri…" because the state badge was in the header.

### 4. The rail plan cards need a container — ALREADY DONE, kept

The block-shadow containers of PR #1789 are untouched and now wrap the single card structure.

## Findings

| # | Finding | Action |
|---|---|---|
| F1 | `success` bar fill against the dark track measures 2.85:1, under the 3:1 non-text floor. Pre-existing and unchanged by this task. | Recorded in `contrast-measurements.md`; follow-up task recommended. Not changed here, because `--ptah-meter-track` is global. |
| F2 | The API-key card prints today's spend twice, as the metric and as its "Today" row. | Accepted. The metric is the headline and the row sits in a three-period series where dropping one row would be worse. |
| F3 | The usage-only metric slot renders a long dash next to "No usage recorded", which at a glance resembles a rule. | Accepted for now. It keeps the zone aligned with sibling cards and never invents a figure. |
| F4 | Antigravity's card is taller than its neighbours now that pools stack at equal width. | Expected, and the stated cost of decision D7. Footers are bottom-anchored, so the grid stays even. |

## Light theme

Both themes were reviewed. The light capture keeps the warn and error bars distinct, and every
measured bar pair in light clears 3:1.

---

# Second pass — review of the rebuilt captures

Captures: `screenshots/after/` (60 PNGs, 3 widths × 2 themes × 10 scenarios), taken from the
rebuilt renderer by the `plan-limits` harness scenario. The harness run passed, 511 passed and
22 skipped, the same counts as before the change.

## The five points of the user's review

| # | Point | Verdict | Evidence |
|---|---|---|---|
| 1 | One line per row: label, bar, percent, short reset | met | `dashboard-card-owners-anubis-440`: every row is one line; the status column reads "resets in 3h". The pace, the share left and the exact instant are in the row tooltip, the Details line and the meter's accessible name. |
| 2 | Only "At limit" as a row badge; fold the unread windows | met | The same card shows one "At limit" badge per at-limit row and one muted line, "2 windows with no reading", whose tooltip names both windows. |
| 3 | More vertical rhythm, thicker bars, aligned columns | met | The bar is 8 px on a card (6 px at the rail). The percent and status columns are fixed, so they line up across sibling cards. |
| 4 | The API-key card must not state today's spend twice | met | "Today" is promoted into the metric; the body lists "7 days" and "30 days" only. |
| 5 | The rail follows the same rules, more compact | met | `session-limits-all-tiles-anubis-280`: the same four columns, a 3.5rem label, a short "3h" status and an icon-only "At limit" badge. |

## Measured

Analytics panel, `dashboard-card-owners-anubis-440`, identical data before and after:

| Measure | Before | After | Change |
|---|---|---|---|
| Panel height | 1358 px | 1186 px | −172 px (−12.7%) |
| Three-window Claude card | 499 px | 307 px | −192 px (−38.5%) |
| Two-window Codex card | 249 px | 213 px | −36 px (−14.5%) |
| Row bar height | 6 px | 8 px | +2 px |

The one-window card grows by 12 px: it has fewer rows to save on, and it carries the metric zone
and the footer rule the first pass introduced.

## Width behaviour

Four fixed columns need a card wide enough for them. The card is the inline-size container, so
the row reads the card's own content width:

| Card content width | Column set | Status text | Bar track |
|---|---|---|---|
| over 20rem (Analytics at 440 px) | 6rem / 1fr / 3rem / 5.25rem | "resets in 3h" | about 90 px |
| 20rem or less (Analytics at 360 px) | 4.5rem / 1fr / 2.75rem / 4rem | "3h" | about 56 px |
| dense (rail at 280 px) | 3.5rem / 1fr / 2.5rem / 2.75rem | "3h" | about 50 px |

Without the compact set the wide columns leave a 10 px bar at 360 px, which the first rebuild
showed. The word "resets" is the only text the compact set drops, and the tooltip, the Details
line and the accessible name keep it.

## Not changed, and why

- The gap tokens stay at `--ptah-space-3` on a card and `--ptah-space-2` at the rail. One token
  still covers every gap of the card, which is what keeps the rows of sibling cards on one pitch.
  The white space per row doubles because the row is half as tall, not because the gap grew.
- The `success` fill against the dark meter track stays at 2.85:1, below SC 1.4.11. It is
  unchanged from `main` and global to every meter in the product; the follow-up recorded in the
  contrast measurements still stands.

## Third capture round, after the review fixes

The renderer was rebuilt and the `plan-limits` scenario captured again (511 passed, 22 skipped).
All 60 captures are pixel-identical to the previous round: the review fixes change behaviour that
the fixtures do not render differently (the trigger moves between two cells of the same row, the
folded tooltip text, the metric scope on a card whose pools are all active, and a caption that the
rail fixture already fills). The rail bar stays about 50 px wide, which confirms the
`:not(.plan-limit-row--dense)` guard on the compact container rule.

## Fourth capture round, after the third review round

The renderer was rebuilt and the scenario captured again (511 passed, 22 skipped). All 60
captures are again pixel-identical to the previous round. The three fixes of that round change an
accessible name, the text of a details entry, and the choice of the metric row on a card whose
pool in use is exhausted with no reading. No harness fixture renders that last case, so the
captures cannot differ.
