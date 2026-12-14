# Phase B Visual Review — TASK_2026_2466_f5f4

Scope: mandatory Electron visual check for the 3 renderer surfaces Phase B touched, before PR
assembly. Review-only; no source files under `libs/` or `apps/ptah-electron(-webview)` were
edited. Branch `feat/remote-access-p2-phase-b`, worktree
`.claude-worktrees/feat-remote-access-p2-capabilities-939c5ef6d097`.

## Summary

| Metric            | Value                                           |
| ------------------ | ------------------------------------------------ |
| Overall score      | 9/10                                              |
| Assessment         | APPROVED (desktop no-regression check)            |
| Visual breaking    | 0                                                  |
| Serious            | 0                                                  |
| Moderate           | 0                                                  |
| Viewports tested   | 1 (fixed 1600x1000 Electron content size, the harness's standard capture size) |
| Screenshots taken  | 4                                                  |
| Components tested  | 2 (remote-access Preview badge, chat autopilot approval popover) |

## Environment

- Build verified: `node scripts/verify.mjs --exec --task phaseb-visual-build -- npx nx
  run-many -t build-dev copy-renderer-dev -p ptah-electron --parallel=1`. Both targets reported
  `2 tasks: 2 succeeded`, 0 cache hits (fresh build of the working tree), 45.5s run duration.
  Log: `.ptah/tmp/visual/build.log`.
- Serving: the real built Electron app, launched through Playwright's `_electron` via the
  existing `launchPtah`/`docs-fixtures` harness (`apps/ptah-electron-e2e/src/docs-screenshots/_harness/docs-fixtures.ts`),
  against an isolated throwaway sample repo, profile and SQLite DB. No stale bundle: the
  harness launches the exact `dist/apps/ptah-electron` output the build step just produced.
- Driver: a throwaway spec
  (`apps/ptah-electron-e2e/src/visual-parity/phaseb-visual-throwaway.spec.ts`, deleted after the
  run — working tree is clean, confirmed with `git status --porcelain`) run under the lock:
  `node scripts/verify.mjs --exec --task phaseb-visual-run -- npx playwright test
  src/visual-parity/phaseb-visual-throwaway.spec.ts --config apps/ptah-electron-e2e/visual-parity.config.ts`.
  1 passed in 9.0s. Log: `.ptah/tmp/visual/run.log`.
- Theme switching: inline `page.evaluate` setting `data-theme` (`anubis` / `anubis-light`) and
  `data-theme-mode` on `<html>`, removing `data-glass`/`data-glass-mode` — the same pattern the
  repository's own `apps/ptah-electron-e2e/src/visual-parity/wave1.spec.ts` uses for both-theme
  captures, and consistent with what `apps/ptah-electron-e2e/src/support/axe.ts`'s `setTheme`
  documents as the attribute pair `ThemeService` writes.
- Viewports covered: the Electron content size the harness fixes captures to, 1600x1000
  (`apps/ptah-electron-e2e/src/docs-screenshots/_harness/shooter.ts` `WINDOW_SIZE`). This is an
  audit selection (one fixed desktop size that the existing screenshot harnesses in this repo
  all use), not a documented multi-viewport support matrix — the repository's visual-check
  convention for Electron is a single desktop window size; Electron is not a responsive web
  surface with a documented breakpoint set the way the renderer's own CSS has media queries for
  narrow panels.

## What was and was not checked (read this before the verdict)

The task brief for this review explicitly scoped out building a remote-client simulation:
`isRemoteClient` is set only by the real browser-access WebSocket bridge
(`apps/ptah-electron/src/assets/remote-access/bridge.js`) when an actual paired phone/browser
connects, and there is no e2e harness flag to fake that from the desktop Electron app. This
review therefore:

- DOES show: the Batch 4 badge glyph exactly as it renders for every desktop user (100% of
  current traffic until a remote client exists), and the Batch 15/16-touched autopilot popover
  rendering on desktop, where every new remote-only conditional added in Phase B evaluates to
  its `else` branch (`isRemoteClient === false`), i.e. the code paths that were NOT changed.
- Does NOT show: the "Full Auto disabled + reason text" state, the "Always allow hidden" state,
  or the "open links via `window.open`" state — the actual new remote-only branches. Those are
  verified by passing rendered-DOM component tests (Angular TestBed +
  `fixture.nativeElement` assertions on the exact `disabled` attribute and text content), not by
  a screenshot here. No claim is made about how those states look; none was screenshotted.

## Findings by severity

### Visual breaking

None found.

### Serious

None found.

### Moderate and minor

None found.

## Prototype fidelity

- Approved prototype: None present in `.ptah/specs/TASK_2026_2466_f5f4/prototype/` (directory
  does not exist in this task folder).
- Fidelity assessment: NOT APPLICABLE (no prototype was produced for this task).
- Before/after comparison (no prototype): Batch 4's badge-glyph change was already merged on
  this branch (commit `f1eb070895`) and the component's own spec
  (`remote-access-section.component.spec.ts`) already covers the markup; this review's badge
  shots (`remote-access-preview-badge-dark.png`, `remote-access-preview-badge-light.png`) serve
  as the first live-render confirmation that the ring+dot+stem glyph the CSS describes
  (`remote-access-section.component.css:52-72`, `.ra-glyph-info` with `::before`/`::after`
  pseudo-elements for the dot and stem) actually paints as a ring with a separated dot and stem
  in the built app, not as the single merged bar the batch's own notes say the old bold-text "i"
  character produced in dark theme. Both screenshots show a small circular glyph with the dot
  and stem visibly distinct from the ring — not a solid bar — in both themes. No pre-change
  "before" screenshot was available to diff against (the change predates this review session and
  no base-commit capture was supplied), so this is a direct inspection of the current render
  against the CSS's documented intent, not a pixel diff against a captured prior state.
  For the autopilot popover (Batch 15/16), no behavioral change exists on desktop (the new
  logic is gated on `isRemoteClient`, which is always false here), so a before/after diff would
  show no difference by construction; this review instead confirms the popover still renders
  exactly as the existing `chat.shot.ts` `'approval modes'` docs-screenshot test expects it to
  (same selectors reused: `composer-approval-chip`, `getByRole('dialog', { name: 'Approval mode
  settings' })`), with "Full Auto" selected and enabled, no stray "Not available" text, and the
  warning banner and "Enable Autopilot" button intact.

## Viewport results

| Screen | Elements checked | Status | Screenshot |
| --- | --- | --- | --- |
| Settings → Advanced → Remote access, dark | `[data-testid="remote-access-preview-badge"]` | Pass | `remote-access-preview-badge-dark.png` |
| Settings → Advanced → Remote access, light | `[data-testid="remote-access-preview-badge"]` | Pass | `remote-access-preview-badge-light.png` |
| Chat composer autopilot popover, dark | `role=dialog[name="Approval mode settings"]` | Pass | `chat-autopilot-popover-dark.png` |
| Chat composer autopilot popover, light | `role=dialog[name="Approval mode settings"]` | Pass | `chat-autopilot-popover-light.png` |

Only one window size was opened (1600x1000); no narrower or wider Electron window size was
tested, since Electron's main window does not reflow against breakpoints the way the renderer's
embedded panels do and the task scoped this check to confirming no regression in the two touched
surfaces, not a full responsive sweep.

## Component and interaction results

| Component | States tested | Status | Screenshot |
| --- | --- | --- | --- |
| `ra-glyph-info` (Preview badge icon) | Default (static icon, no interactive states) | Pass — renders a ring with a separated dot and stem in both themes (76x21px badge crop; PNG dims confirmed: `remote-access-preview-badge-{dark,light}.png` both 76x21) | both badge PNGs |
| Autopilot approval popover | Open, "Full Auto" selected (default state) | Pass — radio selected/filled, label and description text present, warning banner present, "Enable Autopilot" button present, in both themes | both popover PNGs |

Not tested (out of scope per the task brief, see "What was and was not checked" above):
hover/focus/active states on the popover's rows and button, the remote-disabled "Full Auto" row
state, the "Always allow" omission state, and the compact-callout `window.open` behavior.

## Design system compliance

No token or component deviation observed. The badge uses the existing `ptahBadge` directive
with `tone="neutral"`, matching every other badge in the settings surfaces. The popover's radio
rows, warning-tone text, and primary button read identically in dark and light to the pattern
already captured in `apps/ptah-docs/public/screenshots` by `chat.shot.ts`'s own `'approval
modes'` test (not re-diffed pixel-for-pixel against that asset here, but the same selectors
resolve to the same visual structure).

## Accessibility audit

Out of scope for this focused regression check — no new accessible-name, contrast or
target-size claim is made here. The `aria-hidden="true"` attribute on the badge glyph was
confirmed present in source (`remote-access-section.component.html:11-13`), so the glyph itself
carries no accessible-name burden; the badge's accessible name is the visible "Preview" text
alone, unchanged by Batch 4's glyph-only redraw.

## Visual performance

Not assessed. This review captured static post-render states only triggered by button clicks;
no animation, loading-state or layout-shift evidence was gathered, and none is claimed.

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH for what was checked (both desktop-rendered surfaces, both themes, confirmed
  by direct pixel inspection of 4 screenshots); explicitly NOT assessed for the remote-only
  states, which this review could not reach and did not attempt to fake, per the task's own
  scoping decision.
- Key concern: none — the Batch 4 glyph renders as the intended ring+dot+stem (not a merged bar)
  in both themes, and the Batch 15/16 desktop no-op paths show zero visual regression. The only
  residual uncertainty is the remote-client-only UI states, which are out of this review's reach
  by design and are covered instead by the cited component tests.
