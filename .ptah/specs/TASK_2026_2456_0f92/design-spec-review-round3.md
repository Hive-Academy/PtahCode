# Gate 1.7 independent review, round 3 (final)

Reviewer: in-process Claude (cross-side; the revision is by a Codex lane). Review only: no spec, prototype or source file edited, no verify/nx run, nothing staged.
Method: read context.md, design-spec-revision-2.md and design-spec-review-round2.md; read the spec sections they cite (S §§3-7, 10-12, Decisions, Lane-introduced constraints) and the cited prototype ranges (P). Loaded `prototype/index.html` over file:// in headless Chromium (viewport 1280x900, DPR 1) with the Ptah browser tools. Compared with `prototype/dark.png` and `prototype/light.png` (light `?theme=light&select=3` reproduces light.png, 13 nodes, nine-state strip; dark `?count=25` shows 24 rendered of 25 projected plus the "+1 not shown (projected 25, rendered 24)" strip below the stage). Production files were spot-checked, not built.

## 1. Disposition of the round-2 items

Prototype self-check on load, dark and light/reduced: `violations: 0`, `dropped: 0`, identical visible labels 0 in all 8 suites (28 cases) and in the 24-plate look-alike set, clipped title spans 0, widest title+chip 102 of 104 px, widest chip 48.1 of 72 px, longest chip 6 of 10 chars, cache lines all ok (silver and glyph mutated independently produce magenta pixels; lens alpha 0.522 unknown / 0.820 cancelled). 535 layout solves in about 4.8 s here (the spec quotes 2.1 s for 400; same order, indicative only).

| # | Result | Evidence |
|---|---|---|
| 1 Lost admitted IDs | RESOLVED | S §6 item 2/3 (admission = `admit`, then ring solver, then free footprint packer; D7/D12). Self-check lines: 22 children of x0, binary and chain all admitted 24 / placed 24 at both stage sizes (pack x0.8/x0.9/x0.8 at 640x400). Below 640x400 the accounting identity placed + unplaced = admitted holds (22 + 2 = 24 at 480x300). Three NEW adversarial layouts below. |
| 2 Identical titles / chips | RESOLVED | S §7, P191-226 (NFC, `NORM`, `visKey`, bounded chip, global pass). Canonical equivalence, long shared tail, zero-width, chip look-alike all 0 duplicates. Three NEW label pairs below. Homoglyph limit is stated in S §7.1 (Minor 3). |
| 3 Counts | RESOLVED | S line 133 and S line 178 both say 24 including the root (23 delegates) from 25 projected; AC-V1 covers Electron. |
| 4 Focus / compact plates | RESOLVED | P536-545 `handoffIfFocused` reads `document.activeElement` regardless of pin; P590-610 only `isMust` plates try `compact`. Probes: focused unpinned plate removed by count 13 to 3 emitted exactly one `focusWorkListRow` with its ID and moved focus to the stand-in; unrelated focus (a toolbar select) kept focus and emitted nothing; the dense 25-projected 640x400 scene had zero compact ordinary plates. S §5.1 and AC-I2 now name the guard for unrelated focus and the real card. |
| 5 Provider fallback | RESOLVED | S §11 step 0 and AC-P3. Real file check: `tabProvider` at command-center-projection.source.ts:35, child mapping `providerId: tabProvider(tab)` at :106, so the cited :95-119 is accurate; headless-idle limit carried to the PR body. |
| 6 Sprite cache / alpha | RESOLVED | Self-check cache lines (above) and `spriteFor` key shared with `pruneCache` (P503-515). AC-S2 now requires independent silver/glyph mutation and lens-alpha sampling. |
| 7 Pin transfer | RESOLVED | Pinned n2425-0, hovered n9806-1, dispatched pointermove + click on the canvas: pin became null, old `aria-expanded`/`aria-pressed` false, new `aria-pressed` true, `aria-expanded` false. AC-I2 requires the same against the real card in production. |
| 8 Paint costs / order | RESOLVED (kept) | S §9, AC-P1/P2; frame order links, root glow, all halos, all bodies, root, then interaction pass (P729-748). |
| 9 Elapsed arc | RESOLVED (kept) | `snapElapsed` per snapshot, `clipOutBadge` (P518, P661-664), AC-M1. |
| 10 Rounding | RESOLVED | `verifyPlates()` on final DOM transforms: 0 violations in all five plate scenes including 17 nodes at 640x400 (S §6 item 5, AC-L2 names n4758-9 vs n6377-8). |
| 11 Contrast / voice | RESOLVED | Root reserve 196x64 holds (root plate 196x60 listening at 640x400 with 14 nodes). Reduced motion: listening solid vs stopped round dots verified by pixel pattern (`111111…` vs `010010110101…`); thinking, error, speaking and muted each give a distinct static pattern. Voice word in the root `aria-label` independent of fit (P573-589; AC-S1). |
| 12 Motion / RAF | RESOLVED | After `setReduced(true)` with voice listening, `rafId` 0 and two canvas snapshots 700 ms apart were identical. `drawRoot` uses `t` only when not reduced (P712-717), `motion()` uses fixed `RED_U` (P616-620), dash offsets 0 in reduced. |
| 13 Attribution | PARTLY | Table now splits user-requested / project-rule / lane-proposed, but see Moderate 1. |
| 14 Icon scope | RESOLVED | S §11 step 2 and D9 keep the shared mapping (command-state-icon.spec.ts:39-44 verified: `LoaderCircle`, `CircleDashed` asserted). |
| D10 / AC-C1 | RESOLVED | See section 3. |
| N1 overflow intercepts | RESOLVED | `#overflow` is `pointer-events:none` and sits in the status strip below the stage (parent `.wrap`, outside the stage); `#plates` has `pointer-events:none`. |
| N2 scaled artwork | RESOLVED | `protectNeighbours` (P678-695) clips interaction paint; D17; AC-I3 requires DPR 1 and 2, mirrored. |
| N3 voice period | RESOLVED | 1400 ms (0.714 Hz), S §10 and AC-S1 scope it separately from the work-state ceiling. |

### NEW adversarial layouts (through `accounting(list, W, H)`)

| Layout | Stage | Projected / admitted / placed | Method | Violations / dropped |
|---|---|---|---|---|
| 7 owners, 3 owned each | 640x400 | 29 / 24 / 24 | pack x0.8 | 0 / 0 |
| same | 760x380, 1280x610 | 29 / 24 / 24 | pack x1, rings x0.6 | 0 / 0 |
| 23 flat children of the root | 640x400, 1000x330, 560x420 | 24 / 24 / 24 | pack x0.7, x0.9, x0.6 | 0 / 0 |
| 2 owners with 11 owned each | 640x400, 1280x610, 1920x400 | 25 / 24 / 24 | pack x0.9, x1, x1 | 0 / 0 |
| tall mixed 20 | 640x900 | 21 / 21 / 21 | rings x0.6 | 0 / 0 |
| wide mixed | 2560x400 | 21 / 21 / 21 | pack x1 | 0 / 0 |

### NEW adversarial label sets (through `labelDisplays`)

| Set | Result |
|---|---|
| Cyrillic-a vs Latin-a `cc-canvas` | distinct strings, no chip; visually identical (documented limit, Minor 3) |
| Fullwidth `Ｃodex CLI` vs `Codex CLI` | distinct strings, no chip; visually near-identical (Minor 3) |
| Two long Hebrew titles sharing head and tail | `שלו…הראשון של …` vs `שלו…השני של ה…`: distinct, no chip needed |
| 23 identical labels `cc-orchestrator-spawn` whose ids share a tail | 23 distinct hash chips (`c…spawn #0qll7` and so on), 0 duplicates, 0 clipped |
| ZWJ family emoji vs bare sequence | distinct (`👨‍👩‍👧 t…eam` vs `👨👩👧… team`) |

## 2. Findings

### Blocking
None.

### Serious
None.

### Moderate

1. **Attribution of reduced motion and performance cites a source that does not exist.** S "Lane-introduced constraints" row 1 tags "reduced motion and performance (context and revision brief §5)" as `user-requested`; revision-2.md row 13 says "Scope §5 of this revision supplies the reduced-motion and performance goals", but revision-2.md has no section 5 and context.md (the only record of the user request) asks for depth, glow, soft light, gentle motion, more interactivity and two-theme screenshots, not reduced motion or a frame budget. The same table's perf row already says "lane-proposed (inherited perf budget, not user wording)", so the two rows contradict. Fix: re-tag reduced motion as `project-rule` (the existing `reducedMotion` signal and S §10 cite) and performance as `lane-proposed`; delete the "revision brief §5" and "Scope §5" phrases. Documentation edit only; no design change.
2. **Priority plates can be hidden at the smallest supported stage.** Self-check: 25 projected at 640x400 listening hides 3 priority plates, 14 nodes hides 1. S §6 item 6 and D8 allow this (full, then compact 44 px, then hidden with the work-list handoff), and it is no longer forced onto another plate, so it is disclosed, not silent. But those awaiting/failed nodes then have no plate button, and the revision shows no check that the work-list row exists and selects the node. Fix: add to AC-L2 an assertion that every hidden priority node has a work-list row that focuses and selects it, and report the hidden-priority count in AC-V1.

### Minor

3. **Homoglyph and compatibility look-alikes are not detected** (Cyrillic/Latin, fullwidth). Documented in S §7.1 as a known limit; acceptable. Optional: key the comparison on NFKC plus a small confusables map, and chip on a match.
4. **Contrast headroom is thin and sampling-dependent.** I recomputed (own relative-luminance code, WCAG formula) the halo-alone background at ring radii r+6 and r+10, peak scale, boost 1.65, over `#1a1a20` / `#efeae6`: dark run 3.07, need 3.77, err 3.14, done 3.38, idle 5.70; light run 4.68, need 4.52, err 4.84, done 4.58, idle 4.32. All status inks are at least 3:1 composited, matching the spec. Margin in dark run/err is 0.07 to 0.14. In the live reduced-motion scene a single adjacent-pixel sample at the inner edge of the need ring measured 2.76, because the baked sprite is resampled by 1.04 and blurs the edge; against the true neighbouring colour 3 px away it is about 4.3. The 1.4.11 criterion is judged against the adjacent colour, so I do not count this as a failure, but AC-C1 should state the sampling offset as normative and run at DPR 2 as well as 1. Cheap insurance: dark halo cap 0.40 raises the dark run floor.
5. **The compact priority plate is never exercised by a fixture.** All five plate scenes report compact 0. Only the forced 44 px width in AC-S1 covers it. Add one fixture (12 failed delegates, S §6.6 test) to the prototype or AC-L2.
6. S §6 cites `scene-layout.ts:113-116` for the 24-cap; the cap itself is the `> 23` test at :149; :113-116 is the projection split. Cosmetic.

## 3. Contrast and colour-only checks

Recomputed from `TH` (own code): badge glyph on ink fill, dark `#131317` 5.04 run / 6.61 need / 4.92 err / 5.62 done / 7.30 idle; light `#ffffff` 6.47 / 6.22 / 6.53 / 6.09 / 5.64. Silver ring on `base-200`: 5.20 dark, 3.53 light. Gold selection ring: 12.46 / 4.79. Focus ring `base-content` on `base-200`: 13.89 / 14.21. Light ink on plate `base-100`: 6.07 / 5.83 / 6.12 / 5.71 / 5.29 (text 4.5 needed). All match S §3. Halo-only and status rows above agree with the prototype probe (3.07 / 3.82 / 3.14 / 3.38 / 4.21 dark; 4.42 / 4.26 / 4.54 / 4.30 / 4.05 light) to within probe-geometry differences. Silver over halo in light is 3.12 minimum (passes 3:1, thin).

Colour-only: the nine states differ by ring pattern and badge glyph/silhouette (diamond `?` only for awaiting); idle/unknown/cancelled share an ink but differ by ring and glyph (S §4); plates repeat `provider · state` text; voice states have distinct static patterns (measured) and an adjacent word in the accessible name. No state is colour-only.

## 4. Interactivity

- Canvas never intercepted: `elementFromPoint` at every rendered node centre returned `#scene` for 13 nodes and 24 of 25 projected (offscreen none), including the stage point near the overflow readout; additional 5-point probes (centre and 0.8 r in four directions) over four dense scenes (25 at 640x400 listening, 17 at 640x400, 25 at 1280x610, 22-children at 640x400 listening): 430 probes, 0 intercepted. Plate buttons are `pointer-events:auto` but placed clear of every node's interaction extent (`excl`).
- Neighbour selection clears the previous pin and refreshes ARIA (section 1, item 7).
- Focus on plate n2425-0 survived count 13 to 14 (same element active).
- Escape: plate keydown clears pin and selection (P563); document Escape clears when pinned (P806); matches S §5.1 "Escape unpins (existing)". Escape with selection only (no pin) is a no-op at document level, consistent with the existing behaviour cited.

## 5. Reduced motion
`setReduced(true)`: rafId 0, canvas identical across 700 ms, root ring static, elapsed sampled once per snapshot, listening (solid) and stopped (round dots) distinct. No per-frame time use found in the reduced path.

## 6. Today's capabilities vs the spec
Elapsed ring (D3, kept), queued ring (kept as a dotted pattern; today `[3,6]`, a pattern change tagged lane-proposed), awaiting-input marker (diamond badge plus pulse, replaces `drawWaitingHalo` explicitly), completed/failed/cancelled badge (kept, glyphs), voice ring (kept, error pattern distinct), waiting halo (moved to baked halo plus pulse), unknown dimming (0.52, baked), hit test (`max(r+8, 24)` unchanged), plate focus ring (existing outline kept plus canvas double ring). No silent removal found. Lane-proposed items are tagged apart from user-requested ones except Moderate 1.

## 7. Acceptance criteria and implementation outline
AC-L1..AC-I4, AC-P1..P3, AC-V1 are testable as written (counts, thresholds, pixel/DOM assertions, named fixtures). Spot-checked against `libs/frontend/command-center/src/lib`: `CHILD_ORBIT_RADIUS = 70` at scene/scene-layout.ts:59 (used :331-332); plate gap `point.kind === 'root' ? 36 : 24` at :407; `drawWaitingHalo`, `breathingDepthFactor`, `drawVoiceRing` exist in scene/command-scene-status.ts and renderer imports at command-scene-renderer.ts:12-13; `updateHover` at scene/command-scene.component.ts:465-469; overlay `focusWorkListRow` output at command-overlay.component.ts:244 and the pin-guarded handoff at :319-335 exactly as S §5.1 describes; `tabProvider` and the child mapping in command-center-projection.source.ts; `getVoiceHalo` and `SpriteRequest` in scene/sprite-cache.ts; `scene-contrast.spec.ts` exists under apps/ptah-extension-webview/src/app. New files `node-look.ts` and `scene-label.ts` are correctly marked new.

## Decisions
None required beyond those in S (D1-D17), which I checked for evidence and reversibility.

Verdict: APPROVED
