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
