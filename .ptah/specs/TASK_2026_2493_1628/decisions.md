# TASK_2026_2493_1628 - Decisions

| # | Decision | Evidence |
| --- | --- | --- |
| 1 | Fix only `StackSkillTableComponent`; leave `stack-skill-review.component.ts` untouched. | Issue constraint (another branch already touches that file). The table owns the sticky header, so the clearance belongs to it. |
| 2 | Put the clearance on the scrollport as `scroll-padding-block-start`, not as `scroll-margin-block-start` on each focus target. | A standalone Electron probe (`.ptah/tmp/scroll-padding-probe/`, not committed) showed both work for `focus()` and reverse Tab in Chromium, but scroll padding covers every focus target in the table (row checkboxes, expanders, detail-row controls, draft fields) with one rule, matches `design-spec.md:195` ("the scrollport sets scroll-padding-block-start to the header height") and mirrors the selection rail's existing `scroll-padding-block-end` on the same scroller. |
| 3 | Measure the `thead` with a `ResizeObserver` instead of hardcoding `2.25rem`. | The header can wrap at narrow container widths or with zoom; the old bounded-scrollport design used a fixed `2.25rem`, but the page-scroller layout has no guarantee that the header keeps that height. |
| 4 | Add 4 px to the measured height. | `--ptah-focus-ring-offset` (2 px) + `--ptah-focus-ring-width` (2 px), so the focus ring itself is not clipped by the pinned header. |
| 5 | Restore the previous inline `scroll-padding-block-start` on destroy. | Leaving the page must not leak the padding to another onboarding surface; same cleanup contract as the rail's `observeRail`. |
| 6 | Find the scrollport by walking ancestors for `overflow-y: auto|scroll`. | Same walk as `stack-skill-review.component.ts`'s `observeRail`, so both edges agree on the scroller (`ptah-onboarding-shell` in the app). |

## Visual check (Electron, both themes)

The mandatory visual check ran in the real Electron app through a temporary
Playwright-Electron spec in `apps/ptah-electron-e2e/src/specs/` (not committed;
the Choose skills page was reached with mocked wizard RPC replies - saved
analysis -> Use -> Review skills - at 1280x900). Command, under the verify lock:

```bash
node scripts/verify.mjs --exec --task choose-skills-visual -- npx nx run ptah-electron-e2e:e2e -- --grep=choose.skills
```

Result: passed. Recorded metrics from the run:

- `scroll-padding-block-start` on `ptah-onboarding-shell`: `"40px"`.
- Reverse Tab: focus landed on "Details for Domain modules" at top 172 px,
  header bottom 122 px (50 px clear).
- Escape restore: the opener "Details for NestJS" landed at top 128 px,
  header bottom 122 px (6 px clear).
- Theme captures: `.ptah/tmp/choose-skills-visual/anubis.png` and
  `anubis-light.png` (git-ignored).

A pixel before/after pair was not produced: the shell scrolls smoothly, and the
parked "under the header" position settled asynchronously between the two
variants, so the captures came out identical. The before/after behaviour is
therefore reported through the metrics above (and the probe) rather than images.
