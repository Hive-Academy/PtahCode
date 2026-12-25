# Status: TASK_2026_2615_d18f (issue 1787, review canvas scroll speed)

## Cause

Multiple factors combined under software compositing on headless CI runners:

1. `UiDriver.seedStartupConfig()` replaced the `get-startup-config` responder and
   dropped its `gpuCompositing` field, leaving the preload in `hardware` mode on
   no-GPU runners.
2. Even with `data-gpu-compositing="software"` active, `ptah-file-section-header`
   retained `backdrop-blur-sm` (`backdrop-filter: blur(4px)`) and translucent
   `bg-base-200/95` on every sticky header, glass `::after` fallbacks remained
   translucent (`0.96`), and `:root[data-glass='on']::before` kept the fixed
   1600×1000 SVG filter scene active.
3. `ReviewCanvasComponent.trackActiveFile()` linearly scanned all 200 file
   sections via `getBoundingClientRect()` on every scroll `requestAnimationFrame`.
4. `review-canvas-large.spec.ts` embedded the 200-file (~3.4 MB) `diffByPath`
   object literal inside the `git:diffFile` mock arrow body, reallocating it on
   every RPC call during the sweep.

Separately, two E2E specs surfaced on the PR branch:
- `external-marketplace.spec.ts:476` froze Angular change detection when
  unmocked RPC responses lacked array fields in `MarketplaceInventoryStore` /
  `CapabilityTogglesStore`.
- `empty-assistant-envelope.spec.ts:109` raced the transient `animate.leave`
  duplicate node during `handleDuplicateMessageStart` replacement.

## Fix

- `ui-driver.ts` + `startup-config.spec.ts`: keep the app's `gpuCompositing`
  value when seeding startup config.
- `apps/ptah-extension-webview/src/styles.css` + `glass-roles.spec.ts`: under
  `data-gpu-compositing="software" | "disabled"`, disable `backdrop-filter` on
  `ptah-file-section-header` and `[class*='backdrop-blur']`, make glass and
  sticky-header fallbacks opaque, and hide `:root[data-glass='on']::before`.
- `review-canvas.component.ts` + `review-canvas.component.spec.ts`: replace the
  O(N) scroll scan in `trackActiveFile()` with O(log N) binary search reusing
  the matched `DOMRect`.
- `review-canvas-large.spec.ts`: hoist `diffByPath` once onto `globalThis` in
  the main process (cleaning up in `finally`), log GPU status and render mode,
  and keep the `50 fps` / `200 ms` budgets unchanged.
- `marketplace-inventory.store.ts` + `capability-toggles.store.ts` (+ specs):
  add defensive array/object payload guards so partial RPC responses never throw
  during change detection.
- `empty-assistant-envelope.spec.ts`: synchronize on atomic `toHaveText` and
  `turn-action-row` visibility while keeping settled duplicate-bubble assertions.

## CI measurement (`electron-e2e-perf`, `ubuntu-latest` under xvfb)

Full 150 s sweep, 200 files × 50 modified lines (10,000 total), 3,000 px/s,
unchanged `>= 50 fps` and `<= 200 ms` budgets:

| Run | Head | `renderMode` | `idleFps` | `fps` | `maxLongTask` | Result |
| --- | --- | --- | --- | --- | --- | --- |
| `51803145817` (before app/mock fixes) | `12e61ba372` | `software` | `51.6` | `39.19` | `57.0 ms` | FAIL |
| `51858209722` (after fixes) | `1c89aa4abe` | `software` | `59.5` | `56.0` | `72.0 ms` | **PASS** |

## Open

- Issue 1787 requires three consecutive passing nightly runs on `main`.
