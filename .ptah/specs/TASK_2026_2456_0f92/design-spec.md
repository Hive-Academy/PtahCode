# Design spec: atmospheric Command Center nodes (TASK_2026_2456_0f92)

Host: Electron renderer (`apps/ptah-extension-webview`), themes `anubis` (dark) and `anubis-light`.
Prototype: `prototype/index.html` (open with file://), screenshots `prototype/dark.png`, `prototype/light.png`. Revision 1 maps all review findings in `design-spec-revision-1.md`. The prototype prints a self-check (`violations: 0`) for the supported fixtures at load. See `design-spec-revision-2.md` for the second review and rerun.
Design system: the existing Ptah tokens (daisyUI `anubis` / `anubis-light` in `apps/ptah-extension-webview/tailwind.config.js`, `--state-ink-*`, `--ptah-gold*`, `SCENE_PALETTES`, `CHILD_SILVER_INK`). No new colour is invented except the derived values marked `derived` below.

## 1. Concept: "lit glass on a dark bench"

Every delegate is a glass cabochon lit by one key light at the top-left (the direction the current sprite already uses: `center - 0.34r, center - 0.4r`). Its inner lens holds the provider mark. The node's work state is the colour of the light that lives inside and around the glass:

- Dark theme: energy is **emission**. A soft halo of the state ink spills onto the stage.
- Light theme: energy is **elevation**. The same energy lifts the sphere: a larger, softer contact shadow plus a faint ink wash. No glow on a light stage.

The root stays a solid gold-edged metal coin lit by the same key light. Spend the boldness in one place: the halo/bounce-light of the state ink. Everything else (rings, badges, plates) stays quiet and diagrammatic.

## 2. Layers per node (back to front)

| # | Layer | Built | Per-frame cost |
|---|---|---|---|
| 1 | Ambient halo / contact shadow | cached halo sprite, key `(theme, ink, radius, dpr)` | one `drawImage` with alpha and scale (additive `lighter` in dark, `source-over` in light) |
| 2 | Body: radial gradient (lit/mid/dark from `SCENE_PALETTES`), fresnel rim light, bounce light of the state ink at the lower-right terminator, rim stroke, specular ellipse | baked in body sprite | in the single body `drawImage` |
| 3 | Lens: recessed disc (`0.59r`), inner top shadow, inner ink glow, provider icon / monogram | baked | same blit |
| 4 | Status ring (`r+6`): the static pattern (see section 4) | baked | same blit |
| 5 | Child ownership ring (`r+13`, silver, dashed when persisted/unknown) | baked | same blit |
| 6 | Status badge at -45 degrees (centre `r+8`, circle radius 8, awaiting = diamond), glyph colour per theme | baked | same blit |
| 7 | Dynamic status arcs: starting 1 arc (orbit, `r+6`); running 2 arcs (orbit `r+6` plus the existing elapsed ring `r+10`). Clipped away from the badge disc (radius 11 around `(r+8)` at -45 degrees) so an arc never overwrites the badge glyph | not cached | status arcs: 1 (starting) or 2 (running) |
| 8 | Interaction rings (hover, selected, pinned, focus-visible), only for the nodes concerned; drawn in a third pass above all bodies (z-order hover < selected < focus) | not cached | counted separately from status arcs (section 9) |

Per-node frame budget: 0 gradient creations, 2 `drawImage`, status arcs at most 2 (the per-node arc budget is 2 *status* arcs; hover/selected/pinned/focus rings, owner orbits, backdrop, pulses, voice ring and the root glow are counted separately, see section 9), no `shadowBlur`, no `filter`. Running keeps its elapsed ring for parity (Decision D3).

## 3. Colour values

Stage surfaces: dark `base-200 #1a1a20` (plate `base-100 #131317`), light `base-200 #efeae6` (plate `base-100 #faf7f5`). Inks come from `--state-ink-*` at runtime (`resolveInks`), fallbacks in `FALLBACK_INKS`.

| Role | Dark | Light |
|---|---|---|
| run | `#3b82f6` | `#2a56c6` |
| need | `#f97316` | `#8f5200` |
| err | `#ef4444` | `#b4232a` |
| done | `#16a34a` | `#13713a` |
| idle | `#9ca3af` | `#6b6570` |
| child silver (`CHILD_SILVER_INK`) | `#898ba5` | `#777a91` |
| selection / root ring gold (existing in renderer) | `#f5d97d` (root ring `#f7deaa`) | `#8f5b13` |
| focus ring | `base-content #e8e6e1` over a 4px `base-100` underlay | `base-content #291334` over `base-100` underlay |
| badge glyph (derived) | `#131317` | `#ffffff` |
| light shadow colour (derived from base-content) | n/a | `rgba(41,19,52, a)` |
| root gold field (existing `drawRootGlow`) | `rgba(238,178,77,0.3)` | `rgba(211,140,42,0.22)` |

### Contrast measured (WCAG 2.x relative luminance, culori `wcagContrast`)

Criterion: UI components and graphical objects at least 3:1 against the adjacent stage; text at least 4.5:1 (WCAG 2.2 AA, 1.4.11 and 1.4.3). The project states 3:1 for the state inks in `scene-contrast.spec.ts`.

| Pair | Dark | Light |
|---|---|---|
| run / need / err / done / idle ink on stage `base-200` | 4.71 / 6.18 / 4.60 / 5.25 / 6.82 | 5.42 / 5.21 / 5.47 / 5.09 / 4.73 |
| same inks on plate `base-100` (state text, need 4.5) | 5.04 / 6.61 / 4.92 / 5.62 / 7.30 | 6.07 / 5.83 / 6.12 / 5.71 / 5.29 |
| child silver ring on `base-200` | 5.20 | 3.53 |
| gold selection ring on `base-200` | 12.46 | 4.79 |
| focus ring (`base-content`) on `base-200` | 13.89 | 14.21 |
| badge glyph on ink fill (3:1 for icons) | `#131317` on run/need/err/done/idle: 5.04 / 6.61 / 4.92 / 5.62 / 7.30 | `#ffffff`: 6.47 / 6.22 / 6.53 / 6.09 / 5.64 |
| plate text `base-content` / muted `--bcm` on `base-100` | 14.86 / 6.05 | 15.92 / 6.04 |
| idle ring at alpha 0.8 on `base-200` (dark solid idle ring) | 4.85 | n/a (light uses alpha 1: 4.73) |
| Halo only, lower radius, peak hover + selection (run / need / err / done / idle) | 3.47 / 4.34 / 3.50 / 3.79 / 5.94 | 4.78 / 4.63 / 4.87 / 4.59 / 4.36 |
| Status ring on halo + bare body, angular minimum by ink in the same order | 3.07 / 3.82 / 3.14 / 3.38 / 4.21 | 4.42 / 4.26 / 4.54 / 4.30 / 4.05 |
| Silver ownership ring over those five backgrounds | 4.02 / 3.90 / 4.17 / 3.98 / 4.64 | 3.14 / 3.12 / 3.18 / 3.21 / 3.26 |
| Running elapsed stroke on halo + bare body | 3.48 | 4.63 |
| state text on the real plate (95% opacity over the brightest canvas pixel) | err 4.69, other inks above 4.69 | idle 4.74, other inks above 4.74 |
| muted `--bcm` text/chip on the 95% plate over a worst-case pixel | 5.38 | 5.41 |

`prototype/index.html` → `contrastProbe(theme)` supplies these composited rows. Use additive boost `1 + 0.40 × hoverMix + 0.25 × selected` (maximum 1.65). Multiply by motion and state alpha. Cap dark at 0.45 with `lighter` (D10). In light use `source-over` (D16). The offset shadow at (0, +0.34r) runs from 0.5r to 1.7r with alpha stops 0.18, 0.06, 0 at fractions 0, 0.5, 1. The centred ink wash fades from 0.12 to 0 over 0.7r–1.7r with layer alpha 0.55. Bake contact shadow from 0.06 to 0 over 0.2r–1.25r at (+0.06r, +0.42r). Both shadows use RGB (41,19,52).

AC-C1 uses Chromium, DPR 1, r=29 on base-200, peak motion and both boosts. Sample halo alone at x=c, y=round(c+35×motionScale×1.04). Then composite the sprite without strokes or badge. Every 3° outside ±22° of the badge, sample both sides at scaled radius ± (half nominal stroke width + 0.75 px), rounding coordinates. Compare effective ink (dark idle 80%, otherwise opaque) with each pixel. Linearise sRGB channels in [0,1] with c/12.92 through 0.04045 and ((c+0.055)/1.055)^2.4 above it. Luminance uses 0.2126/0.7152/0.0722 and ratio (high+0.05)/(low+0.05). Report minima across all nine states per ink before rounding to two decimals.

Rules that follow: rings, badges and glyphs never draw below the alpha in this table (`idle` ring: dark 0.8, light 1; silver ring: alpha 1 because silver at 0.8 drops to 3.79 dark and 2.63 light). Dimming (`unknown` 0.52, `cancelled` 0.82) applies to the **finished disc, contact shadow and lens together**; the ring and badge stay at full alpha. White glyph on dark ink fills passes only for run (3.68), err (3.76) and done (3.30) and fails for need (2.80) and idle (2.54); dark `#131317` glyph on light ink fills gives run 2.86, need 2.98, err 2.84 (fail) but done 3.05 and idle 3.28 (pass). One glyph colour per theme is chosen so that all five inks pass: `#131317` on dark, `#ffffff` on light (5.64 to 6.53). The 28% track under starting/running arcs is **decorative**: the full-ink arc, the badge and the plate text carry the information, so the track is exempt from 1.4.11 (recorded, not measured). Minimum text contrast by role: base-content 14.86 / 15.92, muted 6.05 / 6.04, state ink text 4.92 dark (err) and 5.29 light (idle) on the solid plate; the figure "plate text at least 6.04:1" applies to base-content and muted text only.

## 4. State table (c): `CommandWorkState` to look

Halo colour token = `SceneInks` key. Glow = halo alpha at rest (dark) / lift (shadow+wash) alpha (light). Motion periods use the shared rAF clock (`time` passed to `draw`); each node adds a fixed phase offset `hash(node id) % 1000 / 1000` so a crowd does not pulse in lockstep.

| State | Halo token | Glow dark / lift light | Motion | Static ring (baked) | Badge (non-colour cue) | Body alpha | Reduced-motion fallback |
|---|---|---|---|---|---|---|---|
| idle | `idle` | 0.10 / 0.18 | none | solid, 1.5px | none | 1 | identical (no motion) |
| unknown | `idle` | 0 / 0.10 | none | dashed `[2,5]`, 2px | hollow-looking grey circle with `?` | 0.52 | identical |
| queued | `idle` | 0.08 / 0.14 | none | dotted round caps `[0.1,6.5]`, 2.5px | circle with three dots | 1 | identical |
| starting | `run` | 0.38 / 0.26 | orbit: 60 degree arc, 0.67 turn/s | faint track 28% | circle with 4-point spark | 1 | arc frozen at -90 degrees |
| running | `run` | 0.50 / 0.30 | breathe: halo 60 to 100% over 2.4s (+ body scale 1.00 to 1.04) and orbit: 129 degree arc, 0.15 turn/s (existing `RUNNING_RING_RAD_PER_MS`) | faint track | circle with play triangle | 1 | halo fixed at 80% of rest, arc frozen at -90 degrees, no scale; the elapsed ring is sampled once per snapshot change (not per frame) |
| awaiting input | `need` | 0.55 / 0.28 | pulse: halo alpha 55 to 100% and scale 1.00 to 1.06 over 1.6s (existing `WAITING_PERIOD_MS`) | full, 2.5px | **diamond** badge with `?` (the only non-circular badge) | 1 | halo fixed at 85% |
| completed | `done` | 0.28 / 0.22 | none (steady afterglow) | full, 2.5px | circle with check | 1 | identical |
| failed | `err` | 0.45 / 0.26 | flicker: halo 74 to 100%, one bounded waveform `0.85 sin(1.3 s) + 0.15 sin(4.1 s)` (a sum, not a product: spectrum 0.77 Hz and 0.24 Hz only), never a flash | segmented `[17,5]`, 2.5px | circle with X | 1 | halo fixed at 90% |
| cancelled | `idle` | 0 / 0.12 | none | long dashes `[10,7]`, 2px | circle with slash | 0.82 | identical |

Colour is never the only signal: ring pattern, badge glyph/silhouette and (for motion states) the motion differ; the nine (ring, badge) pairs are unique. `idle`, `unknown` and `cancelled` share the idle ink and are separated by pattern and glyph only. The plate keeps `provider · state` text, and its state icon must be the same glyph as the canvas badge (single mapping, section 11 step 2; the plate mapping is scoped there, see D9).

Work-state motion safety: no spectral component above 0.77 Hz (all waveforms are single sines or sums of sines, never products), no full-intensity on/off flashing (WCAG 2.3.1 holds). The `calm` factor of the existing `breathingDepthFactor(runningCount)` (full to 8 running, linear to zero at 16) scales the depth of **every** animated motion (breathe, pulse, flicker) uniformly. Pulse scale is normalised to start at 1.00 (`1 + 0.06 * calm * u`, `u` in 0..1). Per-node phase offsets apply to halo motion and to the orbit arc angle, so orbits are not synchronised. When breathing, halo, body, status arcs and the badge clip all use one scale `sc` (radii multiplied by `sc`) so tracks stay aligned at peak.

## 5. Interaction states

Hit testing is unchanged: `CommandSceneRenderer.hitTest` (radius `max(r+8, 24)`) plus the DOM plates. No new element is added over the canvas; the overlay stays `pointer-events-none` except the plates.

| State | Canvas feedback | DOM feedback |
|---|---|---|
| hover (canvas hit or plate pointer-enter, existing `hoveredId`) | eased `hoverMix` 0 to 1 in 70 ms time-constant: halo alpha x1.4 and scale x1.06, body scale x1.04, thin ring `r+16` in idle ink 1.5px (counted as an interaction ring). Pointer cursor on the canvas. | plate keeps current hover |
| focus-visible (plate gets keyboard focus, `:focus-visible` only) | double ring centred `r+20.5`: 3px `base-100` underlay + 2px `base-content` (13.9:1 / 14.2:1). Root: `r+34`. | the plate keeps its existing 2px outline |
| selected (`selectedId`, `aria-pressed`) | dashed gold ring `r+17` `[2,6]`, four cardinal ticks `r+13` to `r+20`, halo x1.25; dash offset drifts 0.004 rad/ms | existing plate ring |
| pinned (card pinned open) | same as selected but the ring is solid (non-colour, non-motion cue) | existing `aria-expanded` |
| dimmed unknown | body 0.52 alpha, no halo, dashed ring at full alpha, hover adds the interaction stroke (never hides the node) | plate unchanged |

Interaction extents (reach beyond the node centre): delegate `r+22` (selection tick tip `r+20`, focus underlay outer edge `r+22`), root `r+36`. The footprint alone bounds resting art. At r=29, peak ownership reach is (29+13.5)×1.06×1.04 = 46.852 px. At 96 px separation, a 51 px focus underlay would overlap it by 1.852 px. Before each interaction pass save the context and clip out each adjacent delegate’s art with separate even-odd masks. Use half-pixel rounded radius and peak motion scale times (1 + 0.04 × hoverMix). Protect a disc of scaled radius r+13.5 for children or r+10.75 for agents, plus the badge disc of scaled radius 11 at scaled offset r+8 along −45°. Add 2 px to each mask radius for sampling. Skip masks beyond interaction reach and restore afterwards. This leaves layout, hit testing and body blits unchanged. Ring radii (delegate): hover thin ring `r+16`; selected dashed ring `r+17` and four ticks `r+13` to `r+20`; focus double ring centred `r+20.5` (3px `base-100` underlay + 2px `base-content`), so a focused and selected node shows both (the dashed ring is not hidden). Root: hover `r+31`, selected `r+26`, focus centred `r+34` (4px underlay, outer edge `r+36`). Hit radius `max(r+8, 24)` is unchanged and sits inside the footprint at every scale (minimum-radius node `r=14.5`: 24 px hit radius, footprint `r+14 = 28.5`).

### 5.1 Interaction wiring (one `pinnedId` contract)

Owners today: `CommandSceneComponent.updateHover` (command-scene.component.ts:465-469) owns canvas hover and emits `hoveredNodeId`; `CommandOverlayComponent` owns plate hover (`labelHoverId`), pin (`_pinnedNodeId`, `pin(id)`) and exposes `pinnedNodeId` as a read-only signal (command-overlay.component.ts:81-99, 247-248, 398-412); the parent template (command-center-page.component.html:96-125) currently binds only scene -> overlay (`hoveredNodeId`).

- Overlay gains outputs `plateHover` (`string | null`, on plate `pointerenter` / `pointerleave`) and `plateFocus` (`string | null`, on plate `focus` only when `matches(':focus-visible')`, `null` on `blur`). The pin action stays the plate click / Enter / Space `pin(id)`; the overlay's `pinnedNodeId` signal is the **single source** of `pinnedId`.
- Scene gains inputs `plateHoverId`, `focusedId`, `pinnedId` with setters mirroring `setHoveredId`. The renderer's effective hover is `canvasHover ?? plateHover` (canvas hover stays independent and keeps feeding the overlay card through `hoveredNodeId`; plate hover must **not** loop into `hoveredNodeId`).
- Parent template wiring (two local signals `plateHoverId`, `plateFocusId` in `command-center-page.component.ts`; `command-center-page.controller.ts` is untouched): `(plateHover)="plateHoverId.set($event)"`, `(plateFocus)="plateFocusId.set($event)"` on `ptah-command-overlay`; `[plateHoverId]="plateHoverId()" [focusedId]="plateFocusId()" [pinnedId]="overlay.pinnedNodeId()"` on `ptah-command-scene`.
- Reconcile buttons by node ID. Immediately before hiding, removing or replacing a button, read its actual focused ID from document.activeElement independently of the focus-visible ring and pin. Keep focus on a surviving button. For a replaced visible button restore focus to its successor. If hidden or removed emit focusWorkListRow(id) once, including for an unpinned plate. Guard deferred restoration against unrelated focus changes. Extend command-overlay.component.ts:319–335 outside the pin guard. Clear stale hover, focus, pin and selection on departure.
- Route canvas selection through the parent to the overlay before committing selection. If the selected ID differs from the pin, clear the pin and close the card. Refresh aria-expanded and aria-pressed in the same update. Preserve a same-ID pin.
- Pinned = solid gold ring, selected = dashed. Escape unpins (existing). Neighbour clicks: the overlay's pointer-active bridge and card elements stay as today; the scene still hit-tests the canvas only. Tests (AC-I2): Tab to a plate sets `focusedId`, Enter pins and `pinnedId` reaches the scene, Escape clears both, pointer transfer plate -> card keeps the pin, a click on a neighbouring canvas node selects it and unpins, relayout with the pinned id gone clears it, hidden focused plate triggers the work-list handoff.
- The prototype uses the same contract: plate click / Enter pins (`pinnedId`, toggles), no global pin switch.

## 6. Layout rule (a): nodes never overlap

Problem in code today (`scene-layout.ts`): separation uses `radius + other.radius + 12`, but a delegate's visible body reaches `r+13` (silver ownership ring) and its interaction rings further; owned nodes sit on a fixed `CHILD_ORBIT_RADIUS = 70` around an owner (two `r=29` bodies: ring-to-ring overlap 14px); the five-pass relaxation has no guarantee and the final packer uses `+4`.

Definitions (new exported constants/functions in `scene-layout.ts`):

- `NODE_PAD = 14` (silver ring `r+13` plus 1px stroke), `ROOT_PAD = 28` (voice ring `r+16..20`, dashed voice ring `r+24`), `GAP = 10`.
- `footprintOf(p) = p.radius + (root ? ROOT_PAD : NODE_PAD)`; `interactionExtentOf(p) = p.radius + (root ? 36 : 22)` (section 5).
- `haloRadiusOf(p) = 1.9 * p.radius` (the halo is visibly gone by `1.5r`).
- `minDistance(a, b) = max(footprintOf(a) + footprintOf(b) + GAP, 0.75 * (haloRadiusOf(a) + haloRadiusOf(b)))`. For delegates the footprint term dominates (`r=29`: 96px).
- Owned (grand-child) nodes: radius `24` (was 29, lane-proposed). Orbit ring `k` radius `R_k = footprint(owner) + footprint(owned) + GAP + k * (2 * footprint(owned) + GAP)`; capacity `floor(pi / asin((F_owned + 5) / R_k))`, max 4 rings.
- Counts (spec-wide vocabulary): **projected** = nodes in the projection; **rendered** = what `layoutScene` keeps (today at most 24: 23 non-root plus the root, scene-layout.ts:149, 174); **running** = rendered nodes in `running`. No cap change is proposed. An **overflow indicator** (`+N not shown`, with projected and rendered counts) is shown whenever projected > rendered; the existing overflow chip data (`overflowCompleted`, `overflowOther`) already carries it. Put the readout in a status strip below the stage with pointer-events:none.

Changes by function in `scene-layout.ts`:

1. `layoutScene`, relaxation loop: replace `radius + other.radius + 12` and `rootRadius + 44` with `minDistance`; up to 40 passes with early exit; owners are separated with their cluster outer radius added.
2. **Admission, then placement (replaces the whole-cluster grid).** `admit(list, selectedId, cap=24)` ports `scene-layout.ts:117-152` 1:1: rank selected 0, failed/awaiting 1, other 2, completed 3, stable by index; a node needs its ancestors up to the root; orphans and cycles are skipped; a node whose `needed` ids would exceed 23 non-root nodes is skipped. **Overflow means exactly what `admit` excludes and nothing else.** The solver never discards an admitted id: for each factor in `[1, .9, .8, .7, .6, .5]` (floor radius 12) it runs the ring solver, then the **free footprint packer**, and accepts the first result whose **rounded** positions have zero violations. Rings validate every descendant (recursive queue, as scene-layout.ts:315-364); a factor with any violation is rejected, never scored.
   **Free footprint packer (`packLayout`).** No subtree is enclosed in a disc. Top-level subtrees are placed by (subtree size desc, best state rank, id), each followed by its descendants breadth first. Tops anchor on the existing ring anchors; a descendant anchors on its owner and prefers the outward direction. A node goes to the nearest point of a 3 px lattice (expanding shells, first feasible) that is **feasible**: inside the bounds by `footprint`, `minDistance` from every placed node, and `excl(node) = max(footprint + 4, interactionExtent + 2)` from the root-plate reserve rectangle (item 5). Tethers of packed nodes are straight owner links (no `orbitRadius`; the renderer draws an orbit only when one is present). **Round-then-validate once:** the ring result is rounded in `roundPlaced`, the packer works on integers, and the rounded rectangle is the one validated, stored and painted (the `-0.5 px` tolerance of the pair test remains).
3. **Supported range**: every scene rect of at least 640x400. There **every admitted id is placed** (`placed ids == admitted ids`, `dropped: 0`) with `violations: 0`. Below 640x400 the packer may skip a node it cannot place (with its descendants); the layout reports those ids as `unplaced` in the overflow indicator, the identity `placed + unplaced == admitted` must hold, and a colliding layout is never returned (prototype: 22 children at 480x300 place 22 and report 2). Prototype self-check (the page's `selfCheck()`, seed 20261212), each at 1280x610 and 640x400: 25 projected, 17 nodes, seven owned siblings plus six peers, a nested owner, the reviewer's two failing trees (root + x0..x22; x0 with 22 children; binary parent `floor((i-1)/2)`) and a 23-node chain: `placed == admitted`, `dropped 0`, `violations 0` (22 children at 640x400: pack x0.8; binary: pack x0.9; 25 projected at 640x400: pack x0.8). Random battery: 200 trees of 3..24 rendered nodes in 5 shapes (star, chain, binary, random parent, recent-biased) at both sizes = 400 solves, plus 120 solves of 25..40 projected nodes with a random selected node (admission accounting exact; the selected node is admitted iff its depth is at most 23): `dropped: 0`, `violations: 0`. Solve time (headless Chromium, 400 solves): p50 1 ms, worst 75 ms, total 2.1 s. Production budget: worst case at most 100 ms, once per projection or resize, never per frame.
4. `SceneTether` gains `orbitRadius`; the renderer draws one dashed owner orbit per distinct `(owner, orbitRadius)` and `CHILD_ORBIT_RADIUS` is removed.
5. Plate placement: each candidate rect is tested against **every** node (own included) at `max(footprint + 4, interactionExtent + 2)` (delegate `r+24`, root `r+38`; was `r+8` for the own sphere with the self-exclusion skipped, scene-layout.ts:407-409, 460-469), plus the 12px plate-to-plate margin. **Round-then-validate:** candidate x,y are rounded first and width/height are `ceil(getBoundingClientRect())`; the rectangle tested against `used` and the nodes is the one stored and used for the transform. The forced root fallback (scene-layout.ts:482-495) is replaced by a **root-plate reserve**: `rootReserve` is a `196 x 64` rectangle (plate `max-w` 196; the voice word wraps to a second meta line) at `cy + rootRadius + 38` below the root (above it when the scene is too short), and every node keeps `excl(node)` from it in both packer and `violations`, so the root plate always has a slot in the supported range. Measured (`plates` lines of the self-check): with listening voice the root plate is shown at 640x400 for 14 nodes (196x60), 17 nodes (196x44), 25 projected and the 22-children tree, and at 1280x610, always inside the 196x64 slot; `verifyPlates()` re-reads the final DOM transforms and finds 0 plate-plate, plate-bounds and plate-node violations in all five scenes.

6. Plate budget (replaces "hard cap of 12"): **priority plates are exempt from any cap** (root, selected, pinned, awaiting input, failed; today's `must` set) and keep their focusable pin trigger. The cap of 12 applies to ordinary plates only (was 5 on dense graphs), order: running/starting, other (newest first), completed last. A priority plate that has no collision-free full-size slot degrades to a **compact 44px icon plate** (state icon only, full name in `aria-label` and the card), and if that also has no slot it is hidden and the extended handoff in §5.1 applies; it is never forced on top of another plate. Ordinary plates try full size only and hide if it fails. Tests: with a root and 12 failed delegates every priority plate is attempted; focus handoff for a hidden focused plate, pinned and unpinned.

Prototype evidence: the self-check block (24 rendered of 25 projected, 17, seven siblings, nested owner, the two review trees, chain, 520 random solves: all `violations 0`, `dropped 0`). The "40 nodes" slider stress is available only with the **Synthetic snapshot** switch and is not part of the product range.
## 7. Label rule (b): readable and unambiguous

Rule: the visible plate text (title text plus chip, joined with one space) of two nodes is **never identical**, compared after NFC normalisation and **case-sensitively** (the plate shows case, so `codex cli` and `Codex CLI` are different visible strings; decision D13). Implemented in `scene/scene-label.ts` as pure functions with an injected `measure(text, mono)` (the overlay passes a canvas `measureText` with the plate title font, 12px semibold; the chip uses 10px mono).

1. **Normalise first.** Display text = `label.normalize('NFC')` with control, zero-width space, bidi and word-joiner characters removed, whitespace runs collapsed to one space, trimmed; an empty result is `Untitled`. The same string is compared and painted, so `Caf\u00e9` and `Cafe\u0301` are identical and get chips. Ids are NFC-normalised too. The comparison key additionally ignores ZWJ/ZWNJ (kept in the text for emoji, ignored for comparison: an extra chip is the safe error). Known limit: homoglyphs across scripts (Latin `a` vs Cyrillic `a`) are not detected; the id chip is the only mitigation and a node pair of that kind needs the same text to get it.
2. **One budget for title and chip.** `TITLE_BUDGET = 144 (max-w-36) - 18 (state icon) - 18 (provider mark) - 4 (slack) = 104 px`. The chip is reserved first (`tagWidth = measure(chip, mono) + 8 padding + 4 gap`), the title is re-fitted into `104 - tagWidth`. **Chip bound:** at most 10 characters and 72 px; real maximum `#` + 5 id characters + `.99` = 9 characters = 66.2 px (`tagWidth('#abcdef.99') = 72.21` measured in the prototype, which is why id tails stop at 5 and the real maximum is 66.2 px). Typical chip `#1872` = 42.1 px, leaving 61.9 px for the title.
3. **Fit.** If `measure(label) <= budget` keep it. Otherwise split into graphemes (`Intl.Segmenter`), keep a tail of the last delimited segment plus one (6 to 9 graphemes) and as many head graphemes as fit, joined with `U+2026`; shrink the tail only if no head fits. **Title shrink rule (last resort):** `U+2026` plus the last grapheme, then `U+2026` alone, so `measure(title) + tagWidth(chip) <= 104` holds for every display (asserted).
4. **Group, then window.** Group by final visible text: truncated labels by their kept head, others by full text (case-sensitive, NFC). For a group of different labels keep 3 head graphemes, an ellipsis and the run starting one grapheme before the first difference (`abcdefghij-red-12345` -> `abc…-red-12345`). If the windows are not all unique and fit, go to 5.
5. **Chip.** Group members other than the root get `#` plus the shortest unique tail of the lowercase alphanumeric id (4, then 5 characters) when it differs from every other member's tail; otherwise (long shared tails such as `a` + 25 `x`, or normalised-identical ids such as `same-id` / `same_id`) a **hash chip**: `#` + 5 base-36 characters of the FNV-1a hash of the NFC id. Equal chips get an ordinal `.2` to `.99` in sorted-id order, never by position. The root never takes a chip.
6. **Final global pass (up to 6 rounds).** The visible string of every plate (title + chip) must be unique across all plates, not only within a group. A duplicate with no chip gets a hash chip, a duplicate chip is bumped by ordinal, the title is re-fitted, and the pass repeats. This also covers a node literally labelled `Codex CLI #1234` against a tagged `Codex CLI` (`#1234`), and a delegate labelled `Ptah` against the root.
7. **Test cases** (AC-T1/T2/T3; all printed with measured widths in the prototype self-check): `abcdefghij-red-12345` vs `abcdefghij-blue-12345`; ids `child:one-ab12` vs `child:two-ab12` (same label); `WWWWWWWWW123456A` vs `WWWWWWWWW123456B`; `same-id` / `same_id`; **canonical equivalence** `Caf\u00e9` vs `Cafe\u0301` (ids a, b) plus `Cafe`; **long shared id tail** `Codex CLI` with ids `a`/`b`/`c` each followed by 25 `x`; **whitespace and zero-width** `Codex CLI`, `Codex  CLI`, `Codex` + ZWSP + ` CLI`, `Codex` + NBSP + `CLI`; **literal chip look-alike** (`Codex CLI` ids `lit-1234`, `lit-5678` and a node labelled `Codex CLI #1234`); empty labels (`''`, spaces, ZWSP -> three `Untitled`); case-only pair (stays untagged, visibly different); `Ptah` delegates against the root; a 24-plate list of look-alike labels. Prototype result: 8 suites, 28 cases, **identical visible labels 0**, clipped title spans 0, widest title + chip 102 px (budget 104), widest chip 48.1 px (cap 72), longest chip 6 characters (cap 10); 24 look-alike plates: identical visible labels 0.
8. **Full name preserved.** `plateAriaLabel` keeps the normalised `node.label` untruncated and appends the chip (`Codex CLI (#1872), Codex CLI, awaiting input`); the detail card keeps its wrapping title (command-node-detail.component.ts:38-42), which must not truncate. "Short labels unchanged" holds only for labels that need no chip: a chip refits the title (`C…ex CLI`), and the card and aria name carry the full text.
9. **Safety net, honestly.** The nested CSS `truncate` spans (command-overlay.component.ts:104-128) stay as a no-op net; AC-T3 renders the test cases in a real browser (prototype: plate markup with `max-width:104px` and `truncate` on the title) and asserts `scrollWidth <= clientWidth` on the title span and on the title row, so the chip can never overflow the plate.
10. Where: `command-overlay.component.ts` computes `labelDisplays(projection().nodes, measure)` once per projection (`computed`); the template uses `display.text` and `display.tag`.

## 8. Root vs child consistency

Same light model (top-left key light, specular, fresnel rim), same layered recipe, same halo structure and cache. Differences are deliberate and recognisable:

| Aspect | Root | Delegate |
|---|---|---|
| Body | solid metal (`stone` palette), groove ring at `0.86r`, engraved logo (fallback `P`) | tinted glass (`silver`/provider palette) with a recessed lens and provider icon |
| Edge | gold ring `r+8` (existing), voice ring `r+16` (existing; the orange dashed ring is the `speaking` voice state) | status ring `r+6`, silver ownership ring `r+13` for child sessions |
| Light | gold field `drawRootGlow` (existing, kept: the single per-frame gradient) | state halo / light-theme lift |
| Badge | none (voice ring carries state) | status badge |
| Motion | voice-driven only (existing ripples and voice ring) | per state table |

Nothing about the root's silhouette changes; only the shared rim light, specular strength and light-theme contact shadow are aligned with the delegates.

## 9. Render-cost budget, cache, DPR

Budget for 25 projected and 24 nodes including the root (23 delegates) rendered on a laptop is 60 fps and at most 4 ms per frame. Measure in Electron under AC-V1.

Per-frame allowed calls, counted separately (the meter in the prototype prints each counter):

| Counter | Allowed |
|---|---|
| status arcs (warm calls) | per node: starting 1, running 2, other states 0; scene total at most 2 x running + 1 x starting |
| interaction rings (hover, selected, pinned, focus) | only nodes concerned: at most about 8 strokes in total |
| owner orbits | one stroke per **distinct** `(owner, orbitRadius)` |
| backdrop, pulses, voice ring, ripples | as today (backdrop one `drawImage`; voice ring one arc plus the non-idle `r+24` ring) |
| gradients | 1 radial gradient per paint (`drawRootGlow`, command-scene-decoration.ts:55-84); counters reset after snapshot preparation, not per node |
| per node | 2 `drawImage` (halo, body), no `createRadialGradient`/`createLinearGradient`, no `shadowBlur`, no `filter` |
| badge clip | 1 `save/clip/restore` per node with a dynamic arc |

Draw order (two-pass kept, root glow where the existing code draws it): backdrop, links and owner orbits, root glow, **halo pass** (all halos, one composite mode), **body pass** (bodies plus status arcs), root body and voice rings, interaction pass. Benchmarks report **full paints** and **cache misses** separately; the FPS meter samples a frame every 500 ms (command-scene-renderer.ts:663-670), so AC-V1 reads it over at least 10 s.

Sprite cache (`sprite-cache.ts`):

- **Body key** = work-node kind (`root` / `agent` / `child`), the persisted predicate (`kind child`, no `tabId`, state `unknown`: dashed silver ring and `CS` mark, command-scene-renderer.ts:553-601, versus a live unknown child with `CC`), `state`, **resolved ink values** (hex of the state ink and of silver, badge glyph colour), palette, brand slug / monogram, **logo readiness**, theme, size, DPR. Halo key = `(theme, ink hex, radius, dpr)`. Include lens fill, icon ink and base-100. Use the same bodyKey function for direct bake lookup, node requests and pruning.
- **Signature before identity**: `SpriteCache.get` today returns on object identity (`previous?.node === node ...`) before the signature is built (sprite-cache.ts:103-143). Change both lookup paths: build the signature (kind, persisted, state, inks, logo, palette, size, dpr) first; take the identity shortcut only when the stored signature equals it; the `signature.includes('logo:...')` partial match is removed. Same-object ink change must return new art (prototype self-check line `cache:`).
- **Pruning**: `prune()` also drops halo entries no live node uses at the current sizes and DPR (sprite-cache.ts:69-85 only prunes bodies).
- Bake the contact shadow, disc, lens and mark into an intermediate canvas at full strength. Composite once into the sprite at 0.52 for unknown, 0.82 for cancelled, otherwise 1. Reset alpha to 1 before ownership, status and badge paint. Remove whole-sprite dimming at command-scene-renderer.ts:553–562.
- Sprite canvas stays `ceil(2r * 2.2 * dpr)` square; DPR clamp `[1, 2]`; memory at DPR 2, 25 nodes about 6.5 MB bodies plus about 0.3 MB halos. Theme change clears everything.
- Dark halo alpha cap 0.45 (D10). Use §3 for boost and composited minima.
- One animation clock: only the rAF timestamp; per-node phase from the id hash. Static frame: with reduced motion on, nothing schedules a frame after the last paint; `elapsed` is sampled **once per snapshot change** (not per frame), so two paints with a recent `startedAt` are identical; the prototype meter switches to "static frame (last paint)" on that final paint. The OS preference is followed live (`matchMedia` change listener).
- Perf stress (AC-P2, AC-V1) uses **synthetic renderer snapshots** of 25 and 40 delegates (the Synthetic snapshot switch in the prototype); the Electron gate runs the current 24-rendered cap with a 25-projected fixture. No cap change is proposed.
## 10. Accessibility

- Canvas stays `aria-hidden`; every plate stays a `<button>` with `aria-label` (full name and chip, provider, state), `aria-pressed`, `aria-expanded`/`aria-controls` as today. Keyboard focus and Enter/Space/Escape are unchanged; priority plates are never removed by a cap (section 6.6).
- Visible focus: canvas double ring plus the existing plate outline (focus is shown in two places).
- Contrast: criterion in section 3. Qualified minima: graphical objects 3:1 (composited ring worst case 3.07 dark / 4.05 light for status, 3.90 dark / 3.12 light for silver), state-ink text 4.5:1 (4.92 dark err, 5.29 light idle; 4.69 / 4.74 on the 95% plate worst case), base-content and muted text at least 6.04:1 on the solid plate (5.38 on the 95% plate worst case). The decorative 28% track is exempt (section 3). Test: extend `apps/ptah-extension-webview/src/app/scene-contrast.spec.ts`.
- **Voice rings** (root): patterns and adjacent text so no pair differs by colour alone: listening solid (done ink), thinking rotating 129 degree arc (run), speaking `[17,7]` (need), muted `[6,8]` (idle), stopped round dots [1,7] (idle), error `[17,3,3,3]` dash-dot (err; was `[17,7]`, shared with speaking), plus the existing dotted `r+24` ring for any non-idle voice. Append every active voice word to the root aria-label independently of fit. Show it on the full state line and hide the visible word only on compact. Freeze all voice movement in reduced mode, retaining pattern differences. The prototype simulates level with 2 + 2 sin(2πt/1400) px for listening and speaking, t in ms (0.714 Hz). Live audio level is input, outside the work-state waveform ceiling. The prototype exercises all seven voice modes.
- `prefers-reduced-motion` (existing `reducedMotion` signal): halo/ring/selection animation and hover easing off; depth, glow, badges and patterns stay.
- Colour is never the only state signal (section 4). Targets: the hit radius stays `max(r+8, 24)`, 48px minimum; plates keep `min-h-11 min-w-11` (compact plate 44px).
- No new live region; state changes are announced as today.

## 11. Implementation outline (batches)

0. **Projection provider fallback** (`components/command-center-projection.source.ts`, spec): in the child mapping (:95-119) use `tabProvider(tab) ?? summary.providerId` for tab children whose tab has no provider and `ChatSessionSummary.providerId` for persisted / tab-less children (map today drops it); a known tab provider wins. Regression cases: absent tab; absent tab provider; known tab provider taking precedence; both absent (stays unknown). Documented limit, not fixed: a headless child with no tab, no registry entry and no `livePhase` shows idle until the host outcome follow-up (state in the PR body).
1. `scene/node-look.ts` (new) + spec: `STATE_LOOK: Record<CommandWorkState, NodeLook>`, `nodePhase(id)`, `motionOf(look, time, phase, reducedMotion, calm)` (single waveforms, section 4), badge glyph paths. Exhaustiveness by the `Record` type.
2. `components/command-state-icon.ts`: add a **plate** mapping for the badge glyph set (check, X, slash, `?`, dots, play, spark) as a separate export used by the overlay plate; the shared mapping consumed by `command-node-detail` (running/starting `LoaderCircle`, queued `CircleDashed`, asserted in `command-state-icon.spec.ts:39-44`) is **not** changed, so no consumer or test of the work list / detail card regresses (D9).
3. `scene/sprite-cache.ts`: `SpriteRequest` gains `inks`; signature and both lookup paths per section 9; `getHalo`; halo pruning; per-theme values; keep `getVoiceHalo`.
4. `scene/command-scene.component.ts`: pass `inks` and halo sprites in the snapshot; inputs `plateHoverId`, `focusedId`, `pinnedId` with setters; clear stale ids on relayout (section 5.1).
5. `scene/command-scene-renderer.ts`: halo pass + body pass + interaction pass; `hoverMix` easing; interaction rings per section 5; stop drawing the static ring, ownership ring and whole-sprite 0.52 alpha (baked); `tether.orbitRadius` with one orbit per distinct owner/radius; badge-region clip for arcs; common breathing scale; `elapsed` snapshot under reduced motion.
6. `scene/command-scene-status.ts`: shrink to dynamic arcs; delete `drawWaitingHalo`, the static ring and glyph strokes; keep `breathingDepthFactor`, `drawVoiceRing` (stopped round dots [1,7], error pattern `[17,3,3,3]`).
7. `scene/scene-layout.ts`: section 6 items 1 to 6; remove `CHILD_ORBIT_RADIUS` and the forced root plate fallback.
8. `scene/scene-label.ts` (new): `fitMiddle`, `diffWindow`, `labelDisplays` (section 7).
9. `components/command-overlay.component.ts` / `.css` and `command-center-page.component.{ts,html}`: displays, chip, compact plate, outputs `plateHover` / `plateFocus`, parent wiring (section 5.1).
10. Specs: `node-look.spec.ts`, `scene-label.spec.ts`, updates to `scene-layout.spec.ts`, `command-scene-renderer.spec.ts`, `sprite-cache.spec.ts`, `command-scene-status.spec.ts`, `command-overlay.component.spec.ts`, `command-center-projection.source.spec.ts`, `command-state-icon.spec.ts`, `apps/ptah-extension-webview/src/app/scene-contrast.spec.ts` (new pairs from section 3).
11. Electron before/after screenshots, dark and light (coordinator).

## 12. Acceptance criteria (testable)

- AC-L1 (jest, `admit` + `layoutScene`, scene rects 1280x610 and 640x400 and one rect below 640x400): for each fixture assert (a) `admit` returns exactly the ids given by the `scene-layout.ts:117-152` rule (rank selected 0, failed/awaiting 1, other 2, completed 3; ancestors required; cap 24), (b) **placed ids equal admitted ids** (`dropped 0`; overflow is only the 24-rendered cap), (c) every pair `distance >= minDistance - 0.5` for all placed nodes including descendants, footprints inside the rect, `excl(node)` from the root-plate reserve, on the rounded stored rectangle. Fixtures: 1, 8, 13, 17 and 25 projected nodes, 7 owned siblings plus 6 peers, a nested owner, a 23-node chain, **root + x0..x22 with x0 owning x1..x22, and the binary tree with parent `floor((i-1)/2)`** (the two trees that lost 13 and 20 nodes), and a **seeded random battery**: 200 trees (3..24 rendered nodes; star, chain, binary, random parent, recent-biased parent; random states) at each of 640x400 and 1280x610, plus 60 trees of 25..40 projected nodes per size with a random selected id (selected admitted iff depth <= 23). Below 640x400 assert `placed + unplaced == admitted` and a violation-free layout. Prototype result: `dropped: 0`, `violations: 0` (script: `selfCheck()` of the prototype).
- AC-L2: no two `labelRect`s overlap (12px margin); no `labelRect` intersects any node (own included) at `max(footprint + 4, interactionExtent + 2)`; ordinary plates at most 12; priority plates (root, selected, pinned, awaiting, failed) are **not** capped and each either has a full slot, a compact slot or `labelRect === null` with the work-list handoff; no forced overlapping fallback (root included). Assert zero compact ordinary plates. At 17 nodes on 640×400 check final DOM rectangles including n4758-9 against n6377-8 after rounding.
- AC-T1: the label suites of section 7 item 7 (original eight, canonical equivalence, long shared id tail, whitespace and zero-width, literal chip look-alike, empty labels, case-only, root look-alike, 24 look-alike plates) produce pairwise distinct visible strings (title + ' ' + chip, NFC, case-sensitive; count of identical visible labels = 0); `measure(title) + tagWidth(chip) <= 104`; every chip has at most 10 characters and `tagWidth <= 72`; labels that need no chip are unchanged; grapheme-safe (emoji and combining marks never split).
- AC-T2: chips and titles are stable when the projection is reordered (sorted-id order, hash of the NFC id); unique labels get none; `plateAriaLabel` contains the full normalised label and the chip.
- AC-T3 (browser, production plate markup with the real icon, provider mark and `max-w-36` row): for every case of AC-T1 the title span and the title row satisfy `scrollWidth <= clientWidth` at plate widths from 1280 and 640 scenes; a chip never overflows the plate. The prototype asserts this on plate markup with `max-width:104px` and `truncate` (0 clipped of 28 cases); the production check is still required because the prototype has no real icon or mark.
- AC-S1: `STATE_LOOK` entry for each of the nine states; (ring, badge) pairs pairwise distinct; every animated state has a reduced-motion value; no work-state waveform has a component above 0.77 Hz. In reduced mode assert listening uses a solid circle and stopped uses [1,7] round dots with identical geometry at t=0 and t=700 ms for each state. In both full and forced 44 px compact layouts assert the root accessible name ends with the active voice word.
- AC-S2: sprite cache returns different canvases for a same-object change of ink, state, kind or persisted predicate; live vs persisted unknown differ (`CC` vs `CS`, solid vs dashed); logo readiness and DPR change the key; repeated requests hit; theme change rebuilds; `prune` frees bodies **and** unused halos across sizes and DPR. Mutate silver and glyph independently to #ff00ff on one persisted child. Assert new canvases with magenta pixels, then prune and assert the obsolete key is absent. Sample lens alpha at (c,c−0.45r×DPR) within ±0.02 of 0.52 unknown and 0.82 cancelled. Assert full-alpha ring and badge paint commands.
- AC-P1 (counting mock context, 25 completed nodes, voice idle): `createRadialGradient` at most 1, `createLinearGradient` 0, no non-zero `shadowBlur`, no `filter`, status arcs 0.
- AC-P2: 25 running nodes (synthetic snapshot): status arcs at most 2 per node, `drawImage` at most 2 per node plus backdrop; owner orbits one per distinct owner/radius; full paints and cache misses reported separately.
- AC-M1: with `reducedMotion: true`, two draws at different timestamps with a recent `startedAt` issue identical call sequences (elapsed sampled at snapshot change); no frame scheduled after the paint; arcs do not intersect the badge disc; peak breathing keeps halo, body and arc radii aligned.
- AC-C1 (`scene-contrast.spec.ts`): section 3 pairs clear 3:1 (rings incl. composited worst case, badge glyphs, gold, focus) and 4.5:1 (state ink text on plate), both themes. Repeat §3 at boost 1.65. Assert every unrounded angular sample ≥3 for status, silver and elapsed. Check all nine states. The §3 table records the reference run.
- AC-I1: hover, selected and pinned produce different draw sequences; focus ring drawn only when `focusedId` is set; no new pointer-capturing DOM element over the canvas.
- AC-I2: Run §5.1 with the real card. Pin A, cross the bridge to the card, verify A remains pinned, then hover and click B on canvas. Assert card A closes, pin is null, A expanded and pressed are false, B selected and pressed is true and B expanded is false. Focus a surviving plate and change count 13→14. Assert the same element stays active. Hide or remove a focused plate, with and without a pin. Assert one focusWorkListRow with its ID and focus on the matching row or work-list fallback. Repeat with unrelated focus and assert zero emissions and unchanged focus.
- AC-I3: Align two r=29 children horizontally 96 px apart. Hover the awaiting child at peak and keyboard-focus its neighbour. Compare before/after focus pixels throughout the ownership stroke. Require zero changes and visible focus on the unobstructed side. Repeat mirrored and at DPR 1 and 2. Count neighbour masks separately from status arcs.
- AC-I4: With 25 projected at 860×430 and overflow visible, assert elementFromPoint at each rendered centre and stage (643.43,402), translated to viewport coordinates, returns the canvas. Dispatch pointermove and click at each centre and assert selection of that ID.
- AC-P3: projection source fallback regression cases of batch 0.
- AC-V1 (manual, Electron): 24 rendered (25 projected) holds 60 fps and at most 4 ms over 10 s; dark and light screenshots show no overlapping bodies or plates.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| D1 State badge at -45 degrees instead of right-middle check/cross | keep right-middle; upper-right | upper-right is the conventional badge slot and keeps the lower area free for plates | yes |
| D2 Measured title budget with chip reserved (replaces the 16-char count) | count budget; measured width | the review showed counts cannot guarantee fit; `measureText` is pure-testable with an injected measurer | yes |
| D3 Keep the running elapsed ring (second status arc) | drop; bake in steps; keep | dropping removes an existing capability; per-node arc budget is 2 status arcs | yes |
| D4 Light theme uses lift not glow | glow; lift | glow on a cream stage reads as stain | yes |
| D5 Disambiguator: differing window first, then id-suffix chip extended per node | ordinal; id tail | ordinals shift; extension guarantees uniqueness | yes |
| D6 Prototype uses monograms for provider icons | embed brand SVGs | brand art is bundled app code | n/a |
| D7 (revised round 2) Layout falls back to a free footprint packer, never a colliding score and never a discarded admitted id | least-bad factor; grid; raise cap | review blocking 1; packer preserves admitted IDs (D12) | yes |
| D8 Priority plates exempt from the cap; compact plate degrade; no forced overlap | hard cap 12; exempt | keyboard access (review 4); decision from coordinator | yes |
| D9 Plate icon mapping is a separate export; shared mapping untouched | change shared; scope | `command-state-icon.spec.ts:39-44` and `command-node-detail` consume it | yes |
| D10 Dark halo alpha capped at 0.45 | cap or keyline | §3 measured 3.47 for the run halo and 3.07 minimum beside status strokes | yes |
| D11 No cap change (24 rendered); overflow indicator shown | raise cap; keep | coordinator decision, scene-layout.ts:149 | yes |
| D12 Packer replaces the whole-cluster grid; overflow is admission only | keep grid plus leaf drop; packer | the grid lost 13 and 20 nodes on the review trees and the `|| true` loop dropped regardless of ownership; the packer places every admitted id in 520 random solves | yes |
| D13 Label comparison is NFC and case-sensitive | case-insensitive; case-sensitive | the plate shows case, so strings that differ only by case are visibly different and need no chip (tested: `codex cli` vs `Codex CLI` stay untagged) | yes |
| D14 Chip: 4..5 id tail characters, else a 5-character hash, ordinal `.2`..`.99`; cap 10 characters and 72 px | longer tails; ordinals only; hash | tails of `a`+25`x` ids produced 27-character chips (189 px); `tagWidth('#abcdef.99') = 72.21 > 72` so tails stop at 5 | yes |
| D15 Root-plate reserve rectangle (196x64) kept free by the layout | forced fallback; reserve; no guarantee | review item 11: root plate had width zero at 640x400 with 14 nodes; reserve keeps it shown in five measured scenes | yes |
| D16 Reduce light shadow and wash as in §3 | lower alphas or opaque keyline | Original halo-only run measured 2.81. New angular minimum including silver is 3.12 without another stroke | yes |
| D17 Clip interaction paint around adjacent scaled art | clip or increase spacing | AC-I3 protects the 1.852 px overlap without changing admission | yes |

## Lane-introduced constraints

| Rule | Tag |
|---|---|
| Atmospheric depth, glow, soft light, motion per state, more interaction, both themes (`context.md`) | user-requested |
| Reduced motion (inherited project rules, existing `reducedMotion` signal, §10) | project-rule |
| Prevent overlaps, disambiguate labels and fall back to ChatSessionSummary.providerId | user-requested |
| Exact hover, keyboard focus, selection and pin feedback, recognisable coin treatment, full-name and chip policy for accessible names and card | lane-proposed |
| Preserve state inks and graphical contrast (scene-contrast.spec.ts), keyboard buttons and pin parity (command-overlay.component.ts:81–99,398–412), shared icons (command-state-icon.spec.ts:39–44), focused checks (CLAUDE.md) | project-rule |
| 60 fps / 4 ms gate; arc, gradient, `drawImage` counts; sprite cache architecture; one shared clock | lane-proposed (inherited perf budget, not user wording) |
| Layout constants (`NODE_PAD` 14, `ROOT_PAD` 28, `GAP` 10, halo 1.9r, 40 passes, shrink schedule, 72 angles, owned radius 24, 4 rings, individual footprint packer) | lane-proposed |
| Interaction ring radii and extents (`r+22`, root `r+36`), z-order, selection ticks, pinned = solid ring | lane-proposed |
| Plate cap 12 for ordinary plates, priority order, compact plate degrade | lane-proposed |
| Label algorithm (measured fit, differing window, id-suffix chip, ordinal fallback) | lane-proposed |
| Badge position, silhouettes, glyph set, per-theme glyph colour | lane-proposed |
| `unknown` body alpha 0.52, `cancelled` 0.82; dark halo cap 0.45 | lane-proposed |
| Motion constants (periods, depths, phase offsets, 0.77 Hz ceiling, calm applied to all motions) | lane-proposed |
| D16 light lift, D17 masks, overflow strip, stopped dots, voice error pattern `[17,3,3,3]`; root plate shows the voice word | lane-proposed |
| Outputs `plateHover`/`plateFocus`, scene inputs `plateHoverId`/`focusedId`/`pinnedId`, parent signals | lane-proposed |
| Plate icon mapping separate export | lane-proposed |
| Dropped from the per-frame path: static ring, check/cross strokes, silver ring, whole-sprite 0.52 alpha (baked, no capability removed) | lane-proposed |

No row in this table authorises removing a capability; removals listed are rendering-path moves with parity.

## Tools used for the prototype

Screenshots `prototype/dark.png` and `prototype/light.png` were taken with `ptah_browser_navigate` and `ptah_browser_screenshot` (headless Chromium, 1280x900). Performance numbers are headless Chromium and indicative; the Electron FPS meter is the gate (AC-V1).
