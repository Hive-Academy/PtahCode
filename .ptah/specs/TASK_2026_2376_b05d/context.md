# TASK_2026_2376_b05d — first-frame misplacement of all CDK overlays

Branch: `fix/cdk-overlay-first-frame-position`
Worktree: `D:\projects\PtahCode\.claude-worktrees\fix-cdk-overlay-first-frame-position-b3241f51f493`
Type: BUGFIX. Depth: Partial (plan-free flow: diagnose -> implement -> review -> verify -> completion).
Relates to: TASK_2026_2375_c649 (branch `fix/provider-settings-overlay-glass`, open pull request).

## Reported symptom

Every surface that opens through the Angular CDK (popover, dropdown, select, menu,
tooltip, modal, drawer) paints at a wrong place for the first frame, then moves to the
correct place a few milliseconds later. The user suspects a conflict between the CDK and
Tailwind or DaisyUI.

## Environment

| Item | Value | Evidence |
| --- | --- | --- |
| `@angular/core`, `@angular/cdk` | 22.2.7 | `package.json` |
| `tailwindcss` | 3.4.18 (v3: no native cascade layers) | `package.json` |
| `daisyui` | 4.12.24 | `package.json` |
| `@floating-ui/dom` | 1.7.4 (second positioning system, still in use) | `package.json` |
| Change detection | zoneless in all three renderer windows | `app.config.ts:184`, `display-window.config.ts:63`, `git-window.config.ts:73` |

## Root cause 1 (proven from the CDK source): the CDK never applies a position in `attach()`

`node_modules/@angular/cdk/fesm2022/_overlay-module-chunk.mjs`:

- `OverlayRef.attach()` (line 750-799) attaches the portal (755), calls
  `positionStrategy.attach(this)` (756), then **defers the first position apply**:
  `this._afterNextRenderRef = afterNextRender(() => { if (this.hasAttached()) this.updatePosition(); })`
  (lines 766-773). Nothing in `attach()` calls `apply()` synchronously.
- `FlexibleConnectedPositionStrategy.attach()` (1116-1133) writes **no** position. It only
  adds the bounding-box class and sets `_isInitialRender = true`.
- `GlobalPositionStrategy.attach()` (1872-1887) writes **no** alignment. It only adds the
  wrapper class.
- `createOverlayRef()` (2051-2091) creates the host and pane and appends the host to the
  overlay container at **create** time (2086).

So between the DOM insert and the first `apply()` the overlay is in the document, visible,
and unpositioned:

- Connected overlays: the host (bounding box) keeps `.cdk-overlay-popover`'s
  `position: fixed; top: 0; left: 0; width: 100%; height: 100%`, and the pane
  (`position: absolute`, no offsets) sits at the **viewport top-left** instead of at its
  trigger.
- Global overlays (CDK `Dialog`: modal, drawer): `.cdk-global-overlay-wrapper` is
  `display: flex; position: absolute` over the full viewport with the default
  `justify-content: flex-start; align-items: stretch`, so the dialog paints **top-left and
  stretched** instead of centered.

Whether the browser paints that state depends on when `attach()` runs:

- Imperative attach outside change detection (`PtahTooltipDirective.show()` runs from a
  `setTimeout`, `tooltip.directive.ts:51`, and from `focus`, line 60, then calls
  `overlay.create(...)` and `ref.attach(...)`, lines 87-93): the `afterNextRender` hook needs
  a tick. Zoneless Angular schedules that tick with a `requestAnimationFrame`/timeout race,
  so the current frame paints the unpositioned overlay and the next frame moves it.
- Declarative attach during change detection (`cdkConnectedOverlay`, CDK `Dialog`): the hook
  normally flushes in the same tick, but the panel is still measured and placed only after
  the portal content has rendered, so any later size change (fonts, async content,
  `ResizeObserver` reposition) moves it again.

`usePopover` now defaults to **true** (lines 2062-2069) and the app sets no
`OVERLAY_DEFAULT_CONFIG`, so every overlay host is a `[popover="manual"]` element in the top
layer with `.cdk-overlay-popover` (2076-2079).

## Why the floating-ui surfaces do not flash (the contrast that proves the cause)

`FloatingUIService.position()` is async (`await computePosition`,
`floating-ui.service.ts:225`) and writes `left`, `top` **and `visibility: visible`** together
(`applyPosition`, lines 280-287). Their layers therefore start hidden
(`native-dropdown.component.ts:94`, `native-autocomplete.component.ts:101`
`style="visibility: hidden;"`) and are revealed only once positioned. The CDK path has no
equivalent guard. Same async gap, opposite outcome.

## CDK attach surface (all in the shared layer `libs/frontend/ui`)

| Site | Mechanism |
| --- | --- |
| `button/tooltip.directive.ts:87` | imperative `overlay.create()` + `attach()`, `usePopover: true` |
| `native/popover/native-popover.component.ts:48` | `cdkConnectedOverlay` |
| `overlays/popover/popover.component.ts:64` | `cdkConnectedOverlay` |
| `overlays/dropdown/dropdown.component.ts:56` | `cdkConnectedOverlay` |
| `form-controls/rich-select/rich-select.template.ts:51` | `cdkConnectedOverlay` |
| `native/modal/native-modal.component.ts` | CDK `Dialog` (global strategy) |
| `native/drawer/native-drawer.component.ts` | CDK `Dialog` (global strategy) |

No dependency-injection seam covers all of them: `CdkConnectedOverlay` (line 2306) and
`Dialog` (`dialog.mjs:476`) call the free function `createOverlayRef(injector, config)`, not
the `Overlay` service, so providing an `Overlay` subclass would catch the tooltip only.
`OverlayContainer` **is** injected by `createOverlayRef` (line 2053) and is a usable single
seam.

## Answer to the Tailwind and DaisyUI suspicion: no structural conflict

`css-conflict-audit.md` (independent codex lane, 123 tool calls) audited the full cascade and
reports **no active structural positioning conflict**:

- Tailwind Preflight does not beat any CDK host placement, and the renderer's own universal
  reset `* { margin: 0; padding: 0; box-sizing: border-box }`
  (`apps/ptah-extension-webview/src/styles.css:751-755`) even neutralizes the user-agent
  `[popover] { margin: auto }` that `.cdk-overlay-popover` leaves unreset.
- No repository, Tailwind or DaisyUI selector matches a CDK host or pane with `transform`,
  `translate`, `scale`, `contain`, `will-change`, `filter`, `perspective`, `zoom` or a
  position transition. The one wildcard rule that could have matched is explicitly narrowed:
  `[class*='popover']:not(.popover-trigger):not(.cdk-overlay-popover)` (`styles.css:2628`).
- DaisyUI `.modal-box` really does leave `scale(0.9)` plus a 200 ms transform transition when
  no `.modal-open` or `[open]` ancestor matches, which it never can inside a CDK pane
  (`daisyui/dist/full.css:3659-3680`). The existing reset already wins
  (`native-modal.component.ts:133-138`), so the hazard is latent, not active.
- `.dropdown-content` never appears inside a CDK pane: the CDK wrappers use `.dropdown-panel`
  and `.popover-panel`.

So the first-frame misplacement is the CDK timing defect above, not a cascade conflict.

## Separate movers the audit did find (not the reported defect)

- The drawer panel runs its own `ptah-drawer-slide-in-right` / `-left` keyframes from
  `translateX(+/-100%)` to `0` over 180 ms (`native-drawer.component.ts:79-101`). It keeps
  moving after the CDK has placed the pane. That entrance is intentional, but it stacks on top
  of the unpositioned first frame.
- `animate.enter="ptah-motion-enter"` sits on INNER sections of several drawers, not on any
  CDK shell or pane, and moves that content by 18 px or 32 px (`styles.css:959-1027`).
- No CDK shell or pane carries `animate.enter` or `.ptah-motion-enter`, and no keyframe
  animates `top`, `left`, `inset` or `margin` on one.

## Open items

- Rendered proof: `.ptah/tmp/overlay-probe/index.html` and `evidence.md`.
- Implementation: not started. The user stopped the implementation subagent; nothing was
  restarted.
