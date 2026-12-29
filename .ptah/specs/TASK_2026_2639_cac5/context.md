# B4: tablet and narrow window (`medium`, 640-1023 px, height >= 500)

Epic: TASK_2026_2617_3e1b (design-spec.md section 5, 7, 8; implementation-plan.md "B4").
Base: the head of feat/mobile-remote-b6 (PR 2074, not merged yet). B4 needs the B6 compact git
bridge. Open the B4 PR against main after B6 merges (rebase first); until then it is a stacked PR.

Scope (remote tablet and narrow Electron window only):
- Top bar in `medium`: a menu button at the left opens the navigation drawer (no surfaces grid,
  the tab strip shows). The `Workspaces` vertical tab and the inline workspace sidebar do not show
  in `medium`. Session list stays reachable in the drawer.
- Git in `medium`: no docked column and no vertical `Git` tab; a Git button in the top bar opens a
  right-side overlay drawer (`min(90vw, 560px)`) with the same dock content. The open state is a
  memory signal. Never call `setEditorPanelVisible`, `toggleEditorPanel`,
  `toggleWorkspaceSidebar` or `persistLayout` from the `medium` path. Growing to `expanded`
  closes the overlay and shows the saved desktop state unchanged.
- Chat column has no min-width floor in `medium`.
- Desktop at 1024 px and wider: no change.
- Git writes are host-only for a remote client: the dock content already hides or disables them
  (do not add new calls).

## Conflict plan
B6 (PR 2074) changes `electron-shell.component.ts` (compact git sheet, `CompactGitBridge`,
epoch) and `change-set-actions.service.ts`. B4 should add the `medium` branch next to the compact
code and avoid renaming or moving B6 code. Rebase onto main after B6 merges (the parent decides).
