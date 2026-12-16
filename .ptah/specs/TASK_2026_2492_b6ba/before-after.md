# Before and after — the old sidebar against the new one

Made 2026-12-16 on the user's instruction, because no such comparison
existed. The user had not approved the rendered result, and reported that the
new design looks worse than the old one.

## What was compared

| Side | Source | Commit |
| --- | --- | --- |
| Before | `origin/main` | `678d8d6f6b` |
| After | `feat/chat-stats-sidebar-compact` | `8cb5928964` |

Both sides come from the same Playwright scenario,
`apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts`, in
Electron, at the 360 CSS-pixel dock width, in five owner states and both
themes. Only the renderer differs, so every visual difference belongs to the
change.

The "before" side was captured fresh from a detached worktree of
`origin/main` at `.claude-worktrees/mainshot-2492`, with `node_modules`
linked to the primary checkout. Each step ran under the verify lock. The
scenario reported `5 passed` on each side.

- Page builder: `before-after.mjs` in this folder.
- Page: `.ptah/tmp/before-after-2492.html`, self-contained, inline WebP.
- Published as a Ptah artifact on 2026-12-16.
- Old captures: `$TMPDIR/ptah-mainshots-2492/old-rail-dense-<state>-<theme>.png`.
- New captures: `.ptah/specs/TASK_2026_2482_d8c6/screenshots/after-rail-dense-*`.

## A correction to the handoff

The handoff of 2026-12-16 states that the `before-rail-*` and `after-rail-*`
captures are both the new design, taken before and after the usage fix. That
is wrong.

Measured byte difference against the fresh `origin/main` capture:

| Pair | Difference |
| --- | --- |
| `old-*` against `before-*` | 0.09 percent |
| `old-*` against `after-*` | about 10 percent |

So `before-rail-*` already held the old design. Two independent captures of
`origin/main` agree, which makes the comparison stronger, but the record was
wrong and the pair was never put in front of the user.

## The TASK section, now covered

The handoff recorded that no design-preview scenario renders a linked task, so
the compact task row had no capture. That gap is closed:
`apps/ptah-electron-e2e/src/design-preview/inspector-task-row.shot.ts` stubs
the two reads the section makes (`session:getOrganization` for the task link,
`tasks:getDigest` for the folder digest) and captures the section by its own
selector. It uses nothing the new components added, so it runs on
`origin/main` as well. One test passed on each side.

Measured height of the TASK section, same fixture, 360-pixel dock:

| Side | Height |
| --- | --- |
| Before, origin/main | 406 pixels |
| After, this branch | 89 pixels |

The old section is a card: a status pill, the title, the folder name, a type
chip, two label chips, a progress line, a four-cell count grid (decisions,
pending, questions, entries) and a documents control. The new section is one
row: the title, the status in words and the age. Everything else moves behind
the disclosure, which opens the same card.

## What the pair shows

The density claim holds. In the `at-limit` light state the PLAN LIMITS
section falls from two provider cards of about 290 pixels to one strip of
about 55 pixels, and the GIT section becomes visible without scrolling.

The quality complaint also holds. Reading the same pair:

1. **The percent has no sign.** A chip reads `5h 72`, not `5h 72%`. The number
   carries no unit, so the reading is ambiguous.
2. **The at-limit chip reads `5h = 100`.** The equals sign is cryptic.
3. **The provider name truncates** at 360 pixels: `Claude (subscr…`.
4. **The `No source n/a` chip is heavy** for a provider that has no reading.
   It draws more attention than the readings next to it.
5. **The source line is gone.** The old card carried `Official · Updated just
   now`; the strip carries no freshness line in the closed state.

The old card was calmer and easier to read. The new strip is far shorter and
harder to read. That is the trade the user must judge.

## What the page does not show

- The TASK section: no design-preview scenario renders a linked task.
- The opened state: the scenario captures the closed strip, never the ledger.
- A height saving in the capture outline: the dock fills the rail, so both
  sides measure 360 by about 690 pixels. The saving is inside the dock.
