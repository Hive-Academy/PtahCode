# Context

Child session of parent `fe54f7ad-6beb-496d-834b-a3bdf9dfbfa1`. Branch
`fix/overlay-backdrop-popover-shift`, worktree
`D:\projects\PtahCode\.claude-worktrees\fix-overlay-backdrop-popover-shift-7ac4443bd51d`.

Source: `visual-review.md` of TASK_2026_2375_c649 (review of PRs #1589/#1592), Final Verdict
table, findings 1 and 2 (both Minor).

## Gate 0.1 (CLI lanes)

No stored lane preference found. `ptah_agent_list` shows `codex` installed with confirmed
room (Weekly 0%). Lanes: `enabled`. Approval mode: `lane-review` (a spawnable cross-family
lane exists) — a Codex cross-side APPROVED passes gates without a user wait.

`ptah_task_create` timed out twice (`TASK_CREATE_TIMEOUT`, readiness phase). Fell back to the
documented manual path: created `.ptah/specs/TASK_2026_2381_ovly/` by hand (next free id after
`TASK_2026_2380_*`).

## Root causes found

1. **Backdrop mismatch.** `apps/ptah-extension-webview/src/styles.css` defines
   `.cdk-overlay-backdrop.ptah-drawer-backdrop { background-color: rgb(0 0 0 / 60%);
   backdrop-filter: blur(2px); }` but has no equivalent rule for `.ptah-modal-backdrop`
   (`native-modal.component.ts`), so the modal backdrop falls back to the CDK default
   `.cdk-overlay-dark-backdrop` (`rgba(0,0,0,.32)`, no blur) alone. The `:root[data-glass='on']`
   override at line ~3290 already targets both classes via `:is()` and is unaffected.
   Fix: widen the non-glass selector to `:is(.ptah-modal-backdrop, .ptah-drawer-backdrop)`.
2. **Popover shift.** `PtahRichSelectComponent` (`ptah-select`, used for both "Reassign main
   agent" and the Setup "Reassign" popover named in the report) watches the *origin*'s resize
   (`originResize`) to resize/reposition the panel, and scroll via `watchAncestorScroll`, but
   never observes the *panel*'s own content box. `NativePopoverComponent` already does this
   (`ResizeObserver` on `panel`, calling `overlayRef.updatePosition()`). Applied the same pattern
   to `rich-select.component.ts`: a `panelResize` `ResizeObserver` set up once the panel element
   exists (inside the existing `afterNextRender` in `onOverlayAttach`), disconnected in
   `onOverlayDetach` and `ngOnDestroy`. `overlay-first-paint.ts` (first-paint positioning from
   #1592) is untouched.

## Files changed

- `apps/ptah-extension-webview/src/styles.css` — merge modal/drawer non-glass backdrop rule.
- `apps/ptah-extension-webview/src/app/motion-presets.spec.ts` — update the regex that reads
  that rule back out of `styles.css`.
- `libs/frontend/ui/src/lib/form-controls/rich-select/rich-select.component.ts` — panel
  `ResizeObserver`.

## Verification done

- `npm run verify -- --related -p @ptah-extension/ui,ptah-extension-webview` — 2/2 tasks passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/ui,ptah-extension-webview` — 4/4
  tasks passed.
- No Angular template (`.html`) files changed, so `typecheck-templates` was not required.

## Remaining

- Independent code-logic review (Codex lane, cross-family since this session is Claude).
- Electron-only visual check with before/after screenshots.
- Commit, push, open PR, watch CI and CodeRabbit threads.
