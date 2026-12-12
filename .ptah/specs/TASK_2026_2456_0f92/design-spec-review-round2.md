# Gate 1.7 independent review, round 2

**REVISE.** The six named geometry fixtures pass. Two additional supported trees lose nodes. The label rule still admits visually identical titles. The overflow indicator intercepts a node hit, and the light shadow invalidates the claimed contrast floor.

I checked the first review and revision map against context.md, design-spec.md (S), prototype/index.html (P), prototype/README.md and both PNGs. The captures show 13 nodes, nine states and the light selected example. I used headless Chromium 159 at DPR 1 on the local prototype, including direct calls to its functions. Application references below are under libs/frontend/command-center/src/lib. No Electron, application build, Nx or verification wrapper. The production DOM and performance gate remain implementation checks.

## Disposition of the original 14 findings

| # | Result | Evidence and remaining action |
|---|---|---|
| 1 | PARTLY | **Blocking.** S125–131,219 and P290–299,663–665. The named collisions are fixed. The fallback still discards supported IDs and counts only surviving geometry. See the solver results. |
| 2 | PARTLY | **Blocking.** S139–148,221–223 and P155–197. The original pairs pass. Canonically equivalent names and unbounded chips still defeat the guarantee. See the label results. |
| 3 | RESOLVED | S125,191,219,227,233 and P441–449,600 separate projected, rendered and running counts, with synthetic stress and a reachable 24-total Electron fixture. S166 should say 24 nodes including root to match S125 and scene-layout.ts:148–153. |
| 4 | PARTLY | **Serious.** S133–134,220 and P484–505 exempt priority controls and remove the forced collision. The cited command-overlay.component.ts:319–335 exits immediately without a pin. S107–111 specifies a test but no unpinned handoff. Track actual focused plate ID before hiding or rebuilding it, emit focusWorkListRow for that ID even without a pin, and guard against stealing unrelated focus. P452 rebuilds every button and P436 only checks placed nodes. P493 also tries compact for ordinary plates contrary to S134. Restrict compact to priority plates. |
| 5 | RESOLVED | S204,232 covers both maps in command-center-projection.source.ts:95–119, tab precedence, all four cases and the headless idle limitation. |
| 6 | PARTLY | **Serious.** S184–187,225 fixes the production lookup plan and P417–423 distinguishes CS/CC. Changing TH.dark.silver to #ff00ff on the same persisted child returned the identical canvas. P422 writes a signature that P334–335 never consults. Include silver and glyph in the actual key and pruning key at P428. P340–376 resets alpha before the lens. The unknown sprite centre was 225/255 opaque, far above 0.52. Composite the finished disc and lens once at the target alpha before painting full-strength rings and badge. |
| 7 | PARTLY | **Serious.** S107–112,208,213 gives a viable parent path (#overlay exists at command-center-page.component.html:111). P630–631 selects without unpinning. Pinning n2425-0 then dispatching a canvas click with hover n9806-1 left the former pinned and latter selected. Clear the previous pin on neighbour selection and refresh aria-expanded. Retain the real-card test since README:13 omits the card. |
| 8 | RESOLVED | S166–180,226–227 and P569–595 separate status, interaction and owner costs and draw all halos before bodies. The existing glow call is command-scene-renderer.ts:445–457 after tether strokes and inside the loop that starts drawing orbits at 458–465. S180 explicitly orders it after orbits. |
| 9 | RESOLVED | S26,79,190,228 and P435,530–544 sample elapsed per snapshot, keep the five-minute fraction, scale arc radii with the body and exclude the badge with an even-odd clip. |
| 10 | PARTLY | **Moderate.** S101,133,220 and P488–500 include self and interaction reach. P500 rounds only after checking. At 17 nodes on 640×400 the rendered n4758-9 plate was 0.257 px inside n6377-8's required clearance. Round first, validate and store the same rectangle used for painting. |
| 11 | PARTLY | **Serious.** S63–67,196–197 and P558–567 correct the solid text roles, decorative-track treatment and error pattern. Composited light contrast fails below. Listening and stopped still share a solid ring in reduced mode. At 640×400 with 14 nodes and listening, the root button had width zero. P40 also hides the voice word in compact mode and P476 omits it from aria-label. Give stopped a distinct static pattern and expose voice text independently of plate fit. S133's empty used list cannot guarantee a slot among other nodes. |
| 12 | RESOLVED | S79–87,190 and P513–524,538,593–600,645–647 address phase, calm, pulse scale, the sum waveform, OS changes and the final meter. Reduced mode settled at rafId 0. Separate scope issue for the new voice simulation below. |
| 13 | PARTLY | **Moderate.** S255–269 tags the algorithms, budgets and constants. Context:6–21 supports interactivity and the two-theme screenshot workflow. It does not prescribe the precise four feedback states, recognisable coin, accessible-name/card policy or reduced motion as user instructions. Split those from S255–257 and cite inherited accessibility/parity rules or mark proposals. Keep the safeguards. |
| 14 | RESOLVED | S85,206,214,247 scopes a separate plate export, preserves the tested shared mapping and identifies the contrast test and correct implementation step. |

## Solver evidence

For P658–665 I ran renderedOf then solve, compared the returned IDs to the admitted set and independently checked the inset bounds and every pair with the 0.5 px tolerance. At these radii the footprint term dominates. The 25-node inputs exclude completed n10877-23 at the normal cap. The three new 640×400 trees have root plus x0 through x22, x0 attached to root and all others attached as shown. No cap exclusion applies to them.

| Projected and stage | Method × factor | Placed / expected | Pair / bounds violations | Missing after admission |
|---|---|---:|---:|---|
| 25, 1280×610 | rings 1 | 24/24 | 0/0 | none |
| 25, 640×400 | grid .5 | 24/24 | 0/0 | none |
| 17, 1280×610 | rings 1 | 17/17 | 0/0 | none |
| 17, 640×400 | grid .5 | 17/17 | 0/0 | none |
| Seven owned siblings plus six peers, 640×400 | grid .7 | 15/15 | 0/0 | none |
| Nested owner, 640×400 | rings .6 | 7/7 | 0/0 | none |
| New, 22 children of x0 | grid .5 | 11/24 | 0/0 | x10–x22 |
| New, chain parent x(i−1) | rings .6 | 24/24 | 0/0 | none |
| New, binary parent x floor((i−1)/2) | grid .5 | 4/24 | 0/0 | x3–x22 |

**Fix for 1.** P266–285 encloses each subtree in one disc. At the floor, 22 children require a disc radius of 31/sin(π/22) + 26 ≈ 244 px, exceeding the 194 px available vertically. Add a fallback that packs individual footprints with explicit owner links when a cluster disc cannot fit. Assert exact ID sets in selfCheck before accepting zero violations. Limit dropping to the agreed out-of-range cases. P294's “|| true” always passes, so it deletes the last entry regardless of ownership or priority. Choose a lowest-priority actual leaf. P299 also needs the priority and ancestor selection of scene-layout.ts:117–152 for reordered projections.

## Label evidence

I called P177 with each pair in both orders. All ID-to-output mappings stayed stable. Widths include the chip and gap against the prototype's 104 px remainder.

| Input | Visible results | Widths in px |
|---|---|---|
| abcdefghij-red-12345 / abcdefghij-blue-12345 | abc…-red-12345 / abc…-blue-12345 | 93.22 / 99.55 |
| Codex CLI, child:one-ab12 / child:two-ab12 | C…ex CLI #eab12 / C…ex CLI #oab12 | 102.03 each |
| WWWWWWWWW123456A / WWWWWWWWW123456B | WWW…6A / WWW…6B | 59.62 / 59.40 |
| Revision control, Codex CLI, same-id / same_id | Codex CLI #meid / C…x CLI #meid.2 | 100.77 / 101.20 |
| New, Café / Cafe plus U+0301, IDs a/b | both render Café, neither tagged | 26.63 each |
| New, Codex CLI, IDs a and b each followed by 25 x characters | …I plus a 27-character chip each | 189.48 each |

**Fix for 2.** Normalize to NFC before comparison, including window uniqueness. Bound the chip by measured width and switch to a short deterministic unique ordinal when suffix growth leaves insufficient space. P164 must respect the remaining budget. Check final rendered text and chip together. P38,455 lacks the production title constraint and title icons, so the diagnostic table alone cannot establish AC-T3. Qualify “short labels unchanged” in S221 to allow the documented chip refit.

## D10 and AC-C1

I drew P392–399's halo over S33's stage in Chromium with r=29, centre (100,100), peak motion scale, full hover and selection. P524 uses additive boosts totalling 1.65, while S63 says 1.75. Dark uses lighter capped at 0.45, light uses source-over. I sampled the lower vertical radius at x=100 and y=round(100+35×motionScale×1.04) before body paint. For each channel c in 0..1 I used c/12.92 through 0.04045 and ((c+0.055)/1.055)^2.4 otherwise, then luminance weights 0.2126/0.7152/0.0722 and (higher+0.05)/(lower+0.05).

| Ink, y | Dark background RGB and ratio | S63 | Light background RGB and ratio | S63 |
|---|---|---:|---|---:|
| Run, 138 | 37,50,78 → 3.47 | 3.47 | 176,168,180 → 2.81 | 3.62 |
| Need, 139 | 72,48,37 → 4.34 | 4.37 | 185,173,175 → 2.86 | 3.59 |
| Error, 136 | 71,39,45 → 3.50 | 3.52 | 188,173,179 → 3.04 | 3.81 |

The dark cap works at these samples. Minor rounding differences do not establish a failure. The offset light shadow is strongest below the node. After adding P342–344's baked contact shadow via the body sprite, the adjacent light pixels two rows farther out were RGB (169,161,173), (176,164,168), (179,153,160). Even full ink against these gives only 2.59, 2.58 and 2.48 respectively. Reduce or mask both shadows near the ring or add an opaque contrasting underlay. Test angular samples on both sides at peak scale and align the boost formula. S67's white glyph range also starts at 5.64 for idle per S60.

## Additional revision defects

- **Serious — overflow intercepts clicks.** S91,125,230 and P42,79–83,446–449. At 25 projected on 860×430, n9258-22 is centred at (643.43,382.36), radius 21.6. At stage (643.43,402), 19.64 px away within the 29.6 px hit radius, elementFromPoint returned #overflow with pointer-events auto. Put the readout outside the stage or reserve its rectangle and set pointer-events:none. Assert canvas hit delivery at this point.
- **Moderate — the revised interaction bound excludes scaled artwork.** S101,120–121 and P379–385,535–536. At r=29 a hovered awaiting child at pulse peak reaches (29+13+0.5)×1.06×1.04 = 46.85 px at the ownership stroke. The footprint is 43. At 96 px separation a neighbour's 51 px focus underlay can cover 1.85 px of that stroke. Keep ownership geometry unscaled or validate peak content reach against adjacent interaction extents. Test two horizontally aligned children with hover and keyboard focus on different nodes.
- **Moderate — voice simulation exceeds the stated motion ceiling.** S87,224 and P565. The new listening/speaking level uses sin(t/180) with t in milliseconds, or 0.884 Hz. Limit AC-S1 to the work-state waveforms if voice input is outside its scope, or lengthen the simulated period to at least 1.30 s. This discrepancy alone does not establish a flash hazard.

Verdict: REVISE
