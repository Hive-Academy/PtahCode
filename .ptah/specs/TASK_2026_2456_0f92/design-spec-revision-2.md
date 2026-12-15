# Revision 2 · Command Center atmospheric nodes

Ready for independent Gate 1.7 review. S refers to [the specification](design-spec.md) and P to [the prototype](prototype/index.html). [Part 1](design-spec-revision-2-part1.md) supplies the layout and label changes. Part 2 reran those checks without changing the solver or label rule. All measurements below come from the local file in headless Chromium, via Ptah browser evaluation at DPR 1. Application checks remain in S §12.

## Review dispositions

| Finding | Disposition and evidence |
|---|---|
| 1 · Lost admitted IDs | Fixed in part 1, S §6, AC-L1, P247–376 and P859 onward. Admission preserves priority and ancestry. Individual packing replaces cluster drops. See rerun below. |
| 2 · Identical titles and oversized chips | Fixed in part 1, S §7, AC-T1–T3, P191 onward. NFC, measured chip bounds, refit and global uniqueness. AC-T3 requires real production icons and row widths. |
| 3 · Counts | Review accepted. S §§6,9 now explicitly count 24 nodes including the root (23 delegates) from 25 projected. P520–532 separates admission from placement. AC-V1 covers Electron. |
| 4 · Focus and compact plates | Fixed S §§5.1,6.6, AC-L2/I2, P536–610. Reuse buttons by ID. Read actual focus before removal or hiding independently of pin. Only priority plates try compact. Browser probes below. |
| 5 · Provider fallback | Review accepted. S §11 step 0 and §12 projection test cover both maps, tab precedence and absent providers. Preserve the documented headless idle limitation in the PR. |
| 6 · Sprite cache and alpha | Fixed S §9, AC-S2, P411–475,503–515 and selfCheck. Body lookup and pruning share the key. Composite finished disc and lens once before painting rings and badge. See pixel probes below. |
| 7 · Pin transfer | Fixed S §5.1, AC-I2, P573–581,782–783. Selection clears a different pin and refreshes ARIA. Test the actual card bridge in production per AC-I2. |
| 8 · Paint costs and order | Review accepted. S §9, AC-P1/P2 and P735–742 separate halo, body, interaction and orbit costs. Glow follows links and orbits. AC-I3 counts neighbour clips separately. |
| 9 · Elapsed arc | Review accepted. S §§4,9, AC-M1 and P518,661–675 sample once per snapshot in reduced motion, retain the five-minute fraction and clip scaled arcs around badges. |
| 10 · Rounding | Fixed in part 1, S §6.5, AC-L2, P590–610,841 onward. Rounded transforms are checked against actual DOM bounds. All five plate fixtures returned zero final-transform violations, including 17 nodes at 640×400. |
| 11 · Contrast and voice | Root reserve fixed in part 1. S §§3,10, AC-C1/S1, P407,573–581,625–660,710–719 fix compositing, static patterns and accessible voice text. See probes below. |
| 12 · Motion and RAF | Review accepted. S §§4,9, AC-M1 and P613–624,732–750 retain calm, phase, static elapsed and final paint. Browser evaluation after setReduced(true) settled at rafId 0. |
| 13 · Attribution | Fixed S Lane-introduced constraints. Scope §5 of this revision supplies the reduced-motion and performance goals. Exact feedback, coin and naming/card policies are proposals. Existing contrast, keyboard and shared icon parity have project citations. |
| 14 · Icon scope | Review accepted. S §11 steps 2 and 10, D9 preserve the shared export and name the plate mapping and contrast test. |
| D10 / AC-C1 | Fixed S §3, D10/D16, P407,625–660. Retain dark cap 0.45. Lower light lift and contact shadow. See table. |
| N1 · Overflow intercepts hits | Fixed S §6, AC-I4, P46,87,529–532. A non-interactive status strip sits outside the stage. All centre clicks delivered. |
| N2 · Scaled artwork | Fixed S §5, D17, AC-I3, P678–705. Clip interaction paint around scaled neighbouring artwork. Production mirrored and DPR 2 checks remain in AC-I3. |
| N3 · Voice period | Fixed S §10, AC-S1, P717. Simulation uses 1400 ms. Browser arithmetic gives 1000/1400 = 0.714 Hz. Live audio input is separate from work-state motion. |

## Layout and label rerun

P selfCheck() returned `violations: 0` and `dropped: 0` on first load and after edits in both themes. Its 535 solves include 14 named size combinations, 400 seeded trees, 120 selected overflow cases and one below-range accounting check. At 640×400 the 22-child, binary and chain trees each placed 24/24 at pack factors 0.8, 0.9 and 0.8 respectively. At 1280×610 all three packed at 1. At 480×300 the explicit accounting was 22 placed + 2 reported = 24.

The same script found zero duplicates and zero clipped spans across 28 cases, including canonical equivalence and long tails. Widest title plus chip measured 102 of 104 px. Widest chip measured 48.1 of 72 px and longest was 6 of 10 characters. The separate 24-plate look-alike set had zero duplicates. Listening at 14 nodes and 640×400 gave a 196×60 root plate inside the 196×64 reserve.

## Contrast evidence

P contrastProbe(theme) before tuning reproduced the review’s lower vertical sample. Reproduce with LS halo/mid/contact/wash = 1/0.35/0.26/0.35 and clear cache.map and cache.halos. The shipped settings are 0.18/0.06/0.06/0.12. S §3 gives the exact sampling and linearisation. P selfCheck() fails on any unrounded result below 3. The angular rows take the minimum across states sharing each ink.

| Probe at 1 + 0.40 + 0.25 = 1.65 | Run | Need | Error | Done | Idle |
|---|---:|---:|---:|---:|---:|
| Original light halo | 2.81 | 2.86 | 3.04 | 3.14 | 3.20 |
| Dark halo unchanged | 3.47 | 4.34 | 3.50 | 3.79 | 5.94 |
| Revised light halo | 4.78 | 4.63 | 4.87 | 4.59 | 4.36 |
| Dark status | 3.07 | 3.82 | 3.14 | 3.38 | 4.21 |
| Light status | 4.42 | 4.26 | 4.54 | 4.30 | 4.05 |
| Dark ownership | 4.02 | 3.90 | 4.17 | 3.98 | 4.64 |
| Light ownership | 3.14 | 3.12 | 3.18 | 3.21 | 3.26 |

The same probe returned elapsed 3.48 dark and 4.63 light. Mapping wcag(hexRgb(ink),hexRgb(theme.glyph)) over TH.light.ink returned 6.47, 6.22, 6.53, 6.09 and 5.64.

## Browser probes

- P selfCheck() mutated silver and glyph separately to #ff00ff on the same persisted child. Each returned new art with magenta pixels. Logo readiness changed the canvas. Lens alpha measured 0.522 unknown and 0.820 cancelled. A live spriteFor → silver mutation → spriteFor → pruneCache sequence kept the replacement and removed the original.
- Focus n2425-0 and call setCount(14) from 13. The active element remained the identical button. Pin it, set canvasHover to n9806-1 and click the scene. The pin became null, old expanded false and new selected/pressed true.
- Listen for focusWorkListRow. Removing focused unpinned n5829-9 by reducing count to 3 and hiding focused unpinned n2425-0 by switching 13 at 1280×610 to 25 at 640×400 each emitted its own ID once and focused the work-list stand-in. Pinned removal of n2591-10 also emitted once. A focused count control retained focus across relayout. The dense fixture had zero compact ordinary plates.
- P withScene(buildNodes(25),860,430,...) with overflow visible returned #scene from elementFromPoint at stage (643.43,402) and all 24 centres. Dispatching pointermove and click selected the expected ID at every centre.
- For AC-I3, browser arithmetic gave 42.5×1.06×1.04 = 46.852 and 46.852+51−96 = 1.852 px. With children centred at (80,80) and (176,80), hover mix 1 on awaiting A and focus on B, interactionPass on transparent canvas returned alpha 0 at x=125–127, y=80 and 255 at x=226, y=80.
- Instrumenting drawRoot under reduced motion recorded solid listening and [1,7] round stopped. Forced compact width measured 44 px and both aria-labels retained the corresponding word.
- Both refreshed 1280×900 file:// captures show 13 nodes and the nine-state gallery. The light capture selects index 3. Visual inspection caught diagnostics widening the canvas grid. P20–30 and P47 now constrain it. Browser measurement confirmed equal stage and canvas widths of 1265 CSS px with the scrollbar gutter.

## Decisions

D16 and D17 in S document alternatives, evidence and reversibility. The prototype keeps the existing Ptah anubis and anubis-light design system. No application files, build or Electron run were part of this revision.
