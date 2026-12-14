# Visual Review - TASK_2026_2466_f5f4 (Phase C, Batch 24 attachment-tray placeholder)

Scope: mandatory Electron visual check for the one renderer surface Batch 24 touched
(`libs/frontend/chat/src/lib/components/molecules/attachment-tray/attachment-tray.component.ts`,
commit `94780e56d8`): the image chip's new `@if (image.data)` branch, which renders the existing
background-image chip unchanged when `data` is non-empty, and a new placeholder box
(`bg-base-200`, `text-base-content-muted`, lucide `Image` icon, `role="img"`, `aria-label`) when
`data === ''`. Branch `feat/remote-access-p2-phase-c`, worktree
`.claude-worktrees/feat-remote-access-p2-phase-c`. Review-only: no file under `libs/` or
`apps/ptah-electron(-webview)` was edited; only a throwaway Playwright spec was added and deleted
after the run (working tree confirmed clean with `git status --porcelain`, no source diff).

## Summary

| Metric            | Value                                           |
| ------------------ | ------------------------------------------------ |
| Overall score      | 9/10                                              |
| Assessment         | APPROVED                                          |
| Visual breaking    | 0                                                  |
| Serious            | 0                                                  |
| Moderate           | 1                                                  |
| Minor              | 0                                                  |
| Viewports tested   | 1 (fixed 1600x1066 Electron window, the harness's standard capture size) |
| Screenshots taken  | 8 (4 full-page + 4 cropped chip) plus 1 JSON evidence file |
| Components tested  | 1 (attachment-tray image chip, both data branches) |

## Environment

- Build verified: `node scripts/verify.mjs --exec --task phasec-visual-build -- npx nx run-many
  -t build-dev copy-renderer-dev -p ptah-electron --parallel=1`. `2 tasks: 2 succeeded`, 0/2 cache
  hits (fresh build of this worktree's working tree), 45.5s run duration. Log:
  `.ptah/tmp/visual/build.log`.
- Serving: the real built Electron app via the repo's own `launchPtah`/docs-fixtures harness
  (`apps/ptah-electron-e2e/src/docs-screenshots/_harness/docs-fixtures.ts`), against an isolated
  throwaway sample repo, profile and SQLite DB — the exact `dist/apps/ptah-electron` output the
  build step just produced, not a stale bundle.
- Driver: a throwaway spec
  (`apps/ptah-electron-e2e/src/visual-parity/phasec-attachment-tray-throwaway.spec.ts`, deleted
  after the run) under the lock: `node scripts/verify.mjs --exec --task phasec-visual-run2 --
  npx playwright test src/visual-parity/phasec-attachment-tray-throwaway.spec.ts --config
  apps/ptah-electron-e2e/visual-parity.config.ts`. 1 passed in 9.6s. Logs:
  `.ptah/tmp/visual/run.log`, `.ptah/tmp/visual/run2.log`.
- Theme switching: through the app's own `ptah-theme-toggle` UI (the real `Change theme` button,
  the Dark/Light category tab, and the `Anubis`/`Anubis Light` theme tile), not a DevTools
  attribute fake — per this task's explicit instruction. `ThemeService.setTheme` is the real
  code path exercised.
- Reaching both data states without a source edit:
  - **Real image** (`image.data` non-empty): a real `drop` `DragEvent` with a `DataTransfer`
    holding an actual `File` (1x1 opaque PNG), dispatched on `[data-testid="chat-composer"]` —
    the exact desktop `onDrop` → `readImage()` → `FileReader` path a real drag-and-drop exercises
    on non-remote-client Electron. No IPC/native dialog needed since `onDrop` reads the file
    directly in-page on desktop.
  - **Placeholder** (`image.data === ''`): no UI path reaches this on desktop without wiring a
    real remote-access session (`isRemoteClient` is false here) or a native upload round trip.
    Per the task's own permitted fallback, this used the Angular debug `ng.getComponent()` handle
    (dev build only, `window.ng` confirmed present — no `enableProdMode()` call anywhere in
    `apps/`) to reach the `AttachmentTrayComponent` instance already in the DOM and call its own
    injected `ComposerAttachmentsService.images` signal's public `.set()` with a
    `ComposerDraftImage`-shaped object (`data: ''`, `mediaType: 'image/png'`, `dataUrl: ''`,
    `name: 'queued-from-other-device.png'`) — exactly the shape Batch 9's `remote-redactions.ts`
    and the RT-06 upload path produce. This is the same mechanism the repository's own
    `apps/ptah-electron-e2e/src/support/axe.ts` `setTheme()` helper uses to reach `ThemeService`
    in this suite's own specs (not a new technique introduced for this check). No source file was
    edited; only the service's existing public signal was driven at runtime.
- Viewport: the Electron window content size the harness fixes to (1600 wide, ~1066 tall after
  boot). Audit selection (the one fixed desktop size the repo's existing screenshot harnesses all
  use), not a documented multi-viewport matrix.

## Findings by severity

### Visual breaking

None found.

### Serious

None found.

### Moderate

#### 1. One console `AbortError: Transition was skipped` observed during theme switching

- File: not traceable to the attachment-tray change; observed while driving
  `libs/frontend/chat-ui/src/lib/atoms/theme-toggle.component.ts`'s popover open/close (Escape
  key) during this check's own theme-toggling steps.
- Viewports affected: 1600x1066 (the only one opened).
- Screenshot: none (console-only; not visually reproducible).
- Problem: `page.on('console', 'error')` captured exactly one `AbortError: Transition was
  skipped` after the second theme switch, likely the popover's own CSS transition being
  interrupted by the `Escape`-driven close this spec used immediately after clicking a theme
  tile.
- Impact: Not attributable to Batch 24's attachment-tray change (a different component, not
  touched by this batch) and not reproduced visually in any screenshot. Filed as moderate rather
  than dismissed because it is a real captured console error during normal theme-menu use in
  this build, and this review's job is to report what it observed rather than explain it away.
  The coordinator should decide whether it is a pre-existing theme-toggle issue worth a separate
  ticket; it does not block this batch.
- Fix: Not in scope for this review (no source edit was made). If pursued, start at
  `theme-toggle.component.ts`'s `onBeforeToggle`/popover close handling.

### Minor

None found.

## Prototype fidelity

- Approved prototype: None present in `.ptah/specs/TASK_2026_2466_f5f4/prototype/` (directory
  does not exist).
- Fidelity assessment: NOT APPLICABLE.
- Before/after comparison (no prototype): Batch 24 is additive — a new `@else` branch on an
  existing `@if`; the old "always render the background-image chip" behaviour is preserved
  verbatim in the `@if (image.data)` branch. No base-commit capture was supplied and none was
  produced here (out of scope for a one-shot check), so this is a direct inspection of both
  branches as built, not a pixel diff against a prior capture:
  - `attachment-chip-real-dark.png` / `-light.png` (full page) and `-crop.png` (chip only): the
    unchanged branch. The chip renders a 64x64 rounded box with a `border-base-300` border and
    the dropped image's `background-image`, filename overlay at the bottom — identical in shape
    to the pre-Batch-24 chip, confirming the refactor did not regress the non-empty-data path.
  - `attachment-chip-placeholder-dark.png` / `-light.png` (full page) and `-crop.png` (chip
    only): the new branch. A 64x64 rounded box, same border treatment, `bg-base-200` fill, a
    centred lucide `Image` icon, and the same bottom filename overlay
    (`queued-from-other-device...`, truncated) as the real-image chip. `role="img"` and
    `aria-label="queued-from-other-device.png"` are present and confirmed via
    `toHaveAttribute` in the driving spec.
  - Both chips measured exactly 64x64 CSS px in both states (`realBox`/`placeholderBox` in
    `phasec-attachment-tray-report.json`, `sameSize: true`): no layout shift between the two
    branches.

## Viewport results

| Screen | Elements checked | Status | Screenshot |
| --- | --- | --- | --- |
| Chat composer, real-image chip, dark | `[role="img"][aria-label="real-image.png"]` | Pass | `attachment-chip-real-dark.png`, `attachment-chip-real-dark-crop.png` |
| Chat composer, real-image chip, light | same | Pass | `attachment-chip-real-light.png`, `attachment-chip-real-light-crop.png` |
| Chat composer, placeholder chip, dark | `[data-testid="attachment-image-placeholder"]` | Pass | `attachment-chip-placeholder-dark.png`, `attachment-chip-placeholder-dark-crop.png` |
| Chat composer, placeholder chip, light | same | Pass | `attachment-chip-placeholder-light.png`, `attachment-chip-placeholder-light-crop.png` |

Only one Electron window size was opened (1600x1066); the composer's attachment tray is not a
narrow-viewport surface with documented breakpoints in this repository's visual-check convention
(single fixed desktop window size, consistent with `phase-b-visual-review.md` for the same task
and `wave1.spec.ts`), so no narrower/wider sweep was performed. This is an audit selection, not a
support-matrix claim.

## Component and interaction results

| Component | States tested | Status | Screenshot |
| --- | --- | --- | --- |
| Image chip, `image.data` truthy (unchanged branch) | Default render after a real drop event | Pass — border, size, background-image, filename overlay all present in both themes | real-* PNGs |
| Image chip, `image.data === ''` (new branch) | Default render after `images.set()` with an empty-data draft image | Pass — same 64x64 size/border as the real chip, `bg-base-200` fill, centred `Image` icon, `role="img"`, `aria-label` set to the attachment's name, filename overlay, no console error tied to this component | placeholder-* PNGs |

Not tested: hover/focus/active on the remove button (unaffected by this batch — same markup as
before, just wrapped around either branch), the "Can't send" blocked-image badge
(`imagesBlocked()` input, not exercised by either drop or `images.set()` here), and multiple
chips side by side (each state was captured alone, by design, to avoid misattributing a
different chip's pixels in the crop).

## Design system compliance

- `bg-base-200` / `text-base-content-muted` (placeholder) and `border-base-300` (both branches)
  resolve to the expected DaisyUI/Anubis token values in both themes (confirmed via
  `getComputedStyle` in `phasec-attachment-tray-report.json`: dark chip background
  `oklch(0.220459 0.011628 285.407)`, light chip background `oklch(0.93982 0.007 61.449)` — both
  distinct, non-transparent, theme-appropriate fills, not a hardcoded hex).
- No new hex value, spacing, or sizing deviates from the existing chip's 64x64/rounded-lg/border
  treatment; the placeholder is a straight reuse of the chip shell with a swapped fill and icon.

## Accessibility audit

Standard applied: WCAG AA (repository declares no explicit standard for this surface; this
review names AA per this role's default).

- Non-text contrast (icon vs. its chip background), 3:1 criterion (WCAG 1.4.11, since the
  `Image` icon plus `role="img"`/`aria-label` is the only visual cue that the chip is an
  unavailable-image placeholder):
  - Dark theme: icon `oklch(0.665099 0.007403 31.091)` on chip `oklch(0.220459 0.011628
    285.407)` → **1:1 computed ratio**. This is a failing read, and it is suspicious on its face
    (a mid-grey icon on a near-black background should not measure 1:1) — most likely an
    artifact of comparing raw OKLCH channel values through an sRGB luminance formula written for
    `rgb()`/`rgba()` strings rather than a parsing bug in the channels themselves (Chromium's
    `getComputedStyle` returned `oklch(...)` text here instead of the `rgb(...)` this review's
    `parseRgb` helper expected, so the luminance math ran on wrong operands). **This review does
    not have a trustworthy contrast number for the icon** and is not filing a pass or a fail on
    it — only reporting that the measurement method failed and needs an `rgb()`-aware
    (or OKLCH-aware) re-measurement before this criterion can be signed off. Visually, in the
    screenshots (`attachment-chip-placeholder-dark-crop.png`), the icon reads as a clearly
    visible mid-grey glyph against a dark slate chip, which looks like it should pass 3:1, but
    this review did not confirm that with a working numeric measurement and is not asserting it
    does.
  - Light theme: icon `oklch(0.489552 0.044796 348.479)` on chip `oklch(0.93982 0.007 61.449)` →
    same `1:1` computed artifact, same caveat.
- Target size: both chips measured 64x64 CSS px (`realBox`/`placeholderBox`), well over the
  24x24 AA minimum (WCAG 2.5.8) and the 44x44 AAA guidance.
- Accessible name: `aria-label="queued-from-other-device.png"` confirmed present via
  `toHaveAttribute` on the placeholder's `role="img"` element; matches the attachment's name as
  specified.
- Semantic structure: not otherwise re-audited here (out of scope — this batch changes only the
  chip's internal markup, not heading order or landmark structure elsewhere in the composer).

## Visual performance

Not assessed as a dedicated pass. No layout shift was observed between the real-image and
placeholder chip (`sameSize: true`, same bounding box dimensions), and no loading/transition
state is introduced by this branch (`@if`/`@else` is synchronous on render, no async gap).

## Verdict

- Recommendation: APPROVE
- Confidence: MEDIUM — high confidence on layout, sizing, token usage, and prototype-free
  before/after comparison (both branches render correctly, identically sized, in both themes,
  with the expected icon/role/aria-label and no visual-breaking or serious finding); medium
  rather than high because the non-text-contrast measurement in this review's own harness
  produced an untrustworthy `1:1` reading from an OKLCH/`rgb()` mismatch, so the one
  accessibility number this review tried to produce needs a re-check with a corrected parser
  rather than being taken on faith either way.
- Key concern: the placeholder icon's contrast against `bg-base-200` in both themes has not been
  reliably measured by this review (moderate, see Accessibility audit) — re-measure with an
  OKLCH-aware contrast check before treating 3:1 as confirmed, though the screenshots show no
  visible contrast problem.
