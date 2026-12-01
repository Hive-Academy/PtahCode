# Rendered evidence

The renderer itself was not started: CLAUDE.md forbids `build`, `serve`, `dev` and `e2e`
without a user request. The mechanism was instead reproduced in a real Chromium page.

## Probe

`.ptah/tmp/overlay-probe/index.html` (git-ignored) rebuilds the exact DOM and timing of
`@angular/cdk` 22.2.7:

- the structural CSS is copied verbatim from `node_modules/@angular/cdk/overlay-prebuilt.css`;
- the host carries `popover="manual"` and `cdk-overlay-popover` and is promoted with
  `showPopover()`, as `createOverlayRef()` does now that `usePopover` defaults to true;
- the host also carries `cdk-overlay-connected-position-bounding-box` (connected case) or
  `cdk-global-overlay-wrapper` (dialog case);
- `mode: 'cdk-today'` applies the position one animation frame after the DOM insert, which
  is what `afterNextRender` does in a zoneless app when the attach is not inside change
  detection. `mode: 'fixed-sync'` applies it in the same turn as the insert. `mode:
  'fixed-hide'` keeps the pane transparent until the position is applied.

The pane rectangle is read at the start of every animation frame, which is the geometry the
browser is about to paint for that frame. Trigger at (600, 420), size 160 x 32. Viewport
1280 x 800.

## Result

| Case | First painted rectangle | Settled rectangle | First frame misplaced | Offset |
| --- | --- | --- | --- | --- |
| connected, CDK today | (0, 0) | (552, 460) | yes | 552 px left, 460 px up |
| connected, apply in the same turn | (552, 460) | (552, 460) | no | 0 |
| connected, hide until positioned | (552, 460) | (552, 460) | no | 0 |
| dialog, CDK today | (0, 0) | (505, 332) | yes | 505 px left, 332 px up |
| dialog, apply in the same turn | (505, 332) | (505, 332) | no | 0 |
| dialog, hide until positioned | (505, 332) | (505, 332) | no | 0 |

Two frames were painted at (0, 0) before the position arrived. The jump is the full distance
from the viewport top-left corner to the trigger, which matches the reported symptom for
every overlay family.

`evidence-unpositioned-first-frame.png` is a screenshot of that state: the panel sits in the
top-left corner while its trigger is in the middle of the page. It stays local to the worktree,
because `.gitignore:135` excludes `.ptah/specs/**/*.png`.

## Chosen fix, and why

`apply in the same turn` is the fix that ships: the first painted frame is already the
settled one, nothing becomes invisible, and no enter animation is disturbed.

`hide until positioned` was rejected as the primary fix. Setting an inline `opacity` cannot
hide a panel that runs an opacity animation, because animation declarations outrank inline
styles in the cascade, and `.ptah-motion-enter` animates opacity on overlay panels
(`apps/ptah-extension-webview/src/styles.css:961-988`). It would also make the panel
invisible yet focusable for one frame.
