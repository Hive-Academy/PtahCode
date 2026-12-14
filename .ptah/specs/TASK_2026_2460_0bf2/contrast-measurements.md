# Bar contrast: measured, not calculated (answers decision C4 and spec section 7)

The design spec flagged, by hand calculation, that the `error` bar fill against the dark meter
track is about 2.4:1, under the 3:1 floor of WCAG 2.2 SC 1.4.11. Decision C4 required a
measurement before any token change.

## Method

The values below are sampled from the rendered Electron renderer bundle, not computed from the
token sources. The `plan-limits` harness captured `dashboard-card-owners` at 440 px in both
themes. Each bar row was sampled across the bar, and the two dominant colors of the row were
taken as the fill and the track. The contrast ratio is the WCAG 2.2 relative-luminance formula.

Sampling the rendered pixels resolves what the token sources cannot state on their own: the
track is `color-mix(in oklch, oklch(var(--bc)) 16%, transparent)`, so its real color depends on
the surface it sits on.

## Results

| Theme | Row | Fill | Track or surface | Ratio | Floor | Verdict |
|---|---|---|---|---|---|---|
| Dark | 5 hours, 94 %, warn | `rgb(249,115,22)` | `rgb(70,70,73)` | 3.36 | 3.0 | pass |
| Dark | Weekly, 40 %, success | `rgb(22,163,74)` | `rgb(70,70,73)` | **2.85** | 3.0 | **fail** |
| Dark | Weekly Opus, 100 %, error | `rgb(239,68,68)` | `rgb(25,25,31)` card | 4.65 | 3.0 | pass |
| Light | 5 hours, 94 %, warn | `rgb(189,70,0)` | `rgb(227,223,221)` | 3.93 | 3.0 | pass |
| Light | Weekly, 40 %, success | `rgb(19,113,58)` | `rgb(227,223,221)` | 4.60 | 3.0 | pass |
| Light | Weekly Opus, 100 %, error | `rgb(180,35,42)` | `rgb(240,236,232)` | 5.56 | 3.0 | pass |

## Two findings

**1. The hand-calculated concern was wrong.** The `error` fill does not meet a track, because a
reached limit always fills the bar completely. It therefore sits against the card surface, at
4.65:1 in dark and 5.56:1 in light. The mitigation the spec described is what actually happens.
No token change is needed for `error`.

**2. The real sub-3:1 pair is `success` against the dark track, at 2.85:1.** This is a genuine
non-text contrast failure, and it is **not** caused by this task. The same two colors measure
2.85:1 in the baseline capture taken before any change:

| Capture | Fill | Track | Ratio |
|---|---|---|---|
| `screenshots/before/dashboard-card-owners-anubis-440.png` | `rgb(22,163,74)` | `rgb(70,70,73)` | 2.85 |
| `screenshots/after/dashboard-card-owners-anubis-440.png` | `rgb(22,163,74)` | `rgb(70,70,73)` | 2.85 |

## Decision: report it, do not change the token here

`--ptah-meter-track` and the success ink are global tokens. `ptah-meter` is used across the
whole product, so changing either one affects every meter, not only plan limits, and the other
surfaces are not measured in this task.

The correct remedy is also counter-intuitive and needs its own analysis. Raising the dark track
alpha, which decision C4 named as the candidate fix, would move the track **toward** the green
fill and make this pair worse. The track would have to become darker instead, which costs
contrast between the track and the card surface. That trade-off deserves a measurement pass of
its own.

Recommended follow-up task: measure `--ptah-meter-track` against every meter tone and every
surface in both themes, then choose a track value that clears 3:1 for all tones without losing
the track-to-surface boundary.

Risk accepted meanwhile: it is unchanged from `main`, it affects the lowest-severity state
(usage well under the limit), and the percent is also printed as text beside every bar, so no
information depends on the fill alone.
