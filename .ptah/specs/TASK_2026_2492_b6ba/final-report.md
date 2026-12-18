# Final report — compact chat stats sidebar, four prototypes

> **DECIDED, 2026-12-15, by the user: "C closed + D opened".** The Ticker
> (V3) is the compact default state of the section. When the section opens,
> it becomes the Ledger (V4). Concepts A and B are not carried forward. The
> implementation plan for this choice is in `implementation-plan.md`. The
> rest of this report is the evidence behind the decision and stays as it
> was written.

TASK_2026_2492_b6ba. Design phase. No renderer file was changed and no pull
request was opened. Every path below is relative to
`.ptah/specs/TASK_2026_2492_b6ba/`.

Open a prototype by double-clicking the HTML file. Each one carries a dark
theme toggle and a "Tooltips off" toggle, and every tooltip opens on hover
and on keyboard focus.

---

## The four prototypes

| Concept | File | Screenshots |
| --- | --- | --- |
| A, "Roster": one row per provider, icon and percent pill | `prototypes/v1.html` | `shots/v1-light.png`, `shots/v1-dark.png` |
| B, "Dials": a ring grid, one ring per window | `prototypes/v2.1.html` | `shots/v2.1-{light,dark}.png`, `shots/v2.1-{light,dark}-open.png` |
| C, "Ticker": a chip strip, one chip per window | `prototypes/v3.html` | `shots/v3-{light,dark}.png`, `shots/v3-{light,dark}-open.png` |
| D, "Ledger": a table with one aligned bar per window | `prototypes/v4.html` | `shots/v4-{light,dark}.png`, `shots/v4-{light,dark}-open.png` |

`prototypes/v2.html` is the first version of concept B, the one you reviewed.
It is kept for comparison. Every file named `vN.intern.html` is the intern's
untouched original, kept for the training record.

**V1 renders the older dataset**, which had one window per provider and no
model families. You did not ask for it to be rebuilt, and rebuilding it would
destroy the comparison with the version you reviewed. V2.1, V3 and V4 all
render the real model: ten windows across six providers, with two Antigravity
model families and the Kimi case in which one window is at its limit while
another reads zero percent.

## What each concept costs, measured

Rendered height in CSS pixels at the sidebar width, from `measure.mjs`:

| Concept | Plan limits | Tasks | Total | Plan limits, every panel open | Keyboard stops |
| --- | --- | --- | --- | --- | --- |
| A "Roster" (old data, 6 windows) | 196 | 309 | 505 | 196 | 13 |
| B "Dials" (10 windows) | 366 | 185 | 551 | 1088 | 18 |
| C "Ticker" (10 windows) | **178** | 185 | **363** | 388 | 18 |
| D "Ledger" (10 windows) | 444 | 245 | 689 | 855 | 24 |

Only B, C and D carry the same data, so only those three columns compare
directly. C shows the same ten windows in less than half the height of B.

## One line per concept, with its trade-off

- **A "Roster"** — the smallest row set: one line per provider with a single
  percent pill. It reads instantly, but it can show one number per provider,
  so the ten-window model forces it to become a ten-row list and it loses the
  thing that made it compact.
- **B "Dials"** — a ring per window, grouped in a three-column grid, with
  family rows and a detail panel. It is the most attractive at a glance and it
  is the direction you chose, but a 30 px ring is an expensive way to carry a
  two-digit number: it costs twice the height of C for the same data, and an
  open panel pushes the section to 1088 px.
- **C "Ticker"** — every window as a small chip on a wrapping strip, with the
  family name inline. By far the most compact, and it still shows every
  window, but the chips wrap, so the percentages do not line up and comparing
  two providers takes a moment of searching.
- **D "Ledger"** — one row per window in five fixed columns, with a segmented
  bar. The easiest to compare, because every bar starts and ends on the same
  x and the percent column never moves. It is also the tallest, and the one
  that most looks like a table rather than a status panel.

## Recommendation

**Take C "Ticker" as the default state, and D "Ledger" as what the section
becomes when it is opened.**

The reason is your own complaint. The sidebar is too heavy, and C is the only
concept that shows the full data model in less height than the current
section uses for a quarter of it: 178 px for ten windows. It already handles
the two hard cases, families and a provider whose windows disagree.

D answers the one thing C is weak at. When you need to compare providers, its
aligned columns are better than any other concept here, and the two can be
the same section in two states: the strip while you work, the table when you
open it.

If you prefer to stay with the direction you already chose, B "Dials" is
finished and correct. Judge it against the number above: it costs 188 px more
than C for the same information, and its open state is the tallest of the
four.

A is the only one I would not carry forward, because its strength disappears
as soon as a provider owns more than one window.

## What is still open

- The concept you choose. Implementation is a later phase.
- V1 still renders the older dataset, as explained above.
- The prototypes are static HTML. They use the real token values and the real
  provider marks, but no renderer code was touched.

## Intern performance

The intern is a heavily quantized local model (`unsloth/Qwen4-35B-A3B-GGUF`)
that ran as a Ptah CLI lane. Full detail is in `intern-ledger.md`; the
training pairs are in `training-pairs.jsonl`.

| Attempt | Variant | Calls | Malformed | Delivered |
| --- | --- | --- | --- | --- |
| 1, 1b | V1 | 15, 20 | 1, 0 | after one fix round |
| 2, 2b | V2 | 36, 50 | 2, 1 | after one fix round |
| 3, 3b | V3 | 53, 9 | 3, 0 | no, the senior built V3 |
| 4 | V2.1 | 26 | 1 | **yes, first round** |
| 5 | V4 | 23 | 1 | **yes, first round** |

**What it does well.** It copies facts out of a dataset without drift. Every
tooltip, percentage, reset time and state in V2.1 and V4 matches
`sample-data.v2.json` exactly. It took the Kimi trap correctly in both
concepts, showed one gauge for the account that owns one window instead of
padding it, and in V4 it produced the cleanest markup of the run: every row
names provider, family, window, number and state in words.

**Where I had to correct it.** Nine corrections across the two delivered
prototypes. Only four were the intern's: a `div` inside a `button`,
accessible names that hid the percentages, six unnamed icon buttons, and two
data faults in V4 (generic window keys for Antigravity, and a no-source row
labelled "All windows"). The other five came from my own briefs or from CSS
defaults, and three of those showed only in the screenshots.

**Scores**, on fidelity, code quality, judgment and tool use:

| Attempt | Fidelity | Code quality | Judgment | Tool use |
| --- | --- | --- | --- | --- |
| 4, V2.1 | 5 | 3 | 4 | 4 |
| 5, V4 | 4 | 4 | 4 | 5 |

**The finding that matters.** The variable that decides success is the write
set, not the model. Three rounds of "build the whole page" produced nothing
usable in 104 tool calls. Two rounds of "write these two or three part files
inside a finished page" produced complete prototypes on the first try, in 26
and 23 calls. Two further rules were measured and both worked: absolute paths
removed four of the five path faults in one round, and an accessibility
contract stated in the brief removed all three accessibility corrections.
