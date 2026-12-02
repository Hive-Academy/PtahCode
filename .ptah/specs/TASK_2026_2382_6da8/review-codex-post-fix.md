# Codex post-fix review

- **Behavior change in `stack-skill-table.component.html:240`.** `ptahIconButton` supplies the square class and defaults to `ghost` and `sm`, matching the old button. The shared host preserves `type="button"`. The template preserves `aria-expanded`, `aria-controls`, the click handler, and the detail row's Escape handler. The required label uses the same expression and trims outer whitespace.
- **Tooltip breaks behavior parity.** The label input creates no nodes by itself. Its host directive adds an inline CDK tooltip overlay on focus-visible or after 250 ms of non-touch hover. The overlay has no focus trap, skips redundant `aria-describedby` when the text matches the accessible name, and handles Escape while open. Preserve the previous tooltip-free behavior while satisfying the class audit, or explicitly accept the new interaction.
- **URL suppression is accurate.** An absent or malformed optional URL resolves to `null` and the UI omits the link. The comment changes no runtime behavior. No other issues found.

Reviewed `3f23e2dcc4` in the requested range and `c0222cdf36` separately, since Git excludes the range's lower bound. Source review only. No browser or CI checks were run.

CHANGES_REQUESTED

## Orchestrator resolution (not re-reviewed by Codex — judgment call, flagged to coordinator for the merge decision)

Confirmed the "tooltip breaks behavior parity" finding is factually correct (`PtahIconButtonDirective`'s `hostDirectives` always attaches `PtahTooltipDirective` bound to `label`), but judged it not a regression to fix: every other icon-only button in the app already uses `PtahIconButtonDirective` with a `label` input and gets the identical hover/focus-visible tooltip (spot-checked `libs/frontend/chat-ui/src/lib/atoms/copy-button.component.ts` and ~120 other usages found via grep). The old `ptahButton` + raw `btn-square` + manual `aria-label` markup on this one button was the outlier lacking the app's standard icon-button tooltip, not the other way around — this fix brings it into line with the established convention rather than introducing a novel interaction. Not reverted; not treated as a blocking finding. The visual check (`visual-review-expander.md`) specifically verifies the tooltip renders sanely (not clipped/overlapping) in this table context.
