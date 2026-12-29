# B2 re-review — fix round 1 (`TASK_2026_2620_0527`)

**Verdict: APPROVED**

Short re-review of HEAD `564727c404` (`fix(webview,chat,core): make the phone Git sheet modal`) against `b2-review.md` and `b2-fix-brief.md`. Product code was not changed.

Skills: `ui-ux-designer` present; `angular-frontend-patterns` present. Missing skills: none.

The task brief named no `Reviewed-Run` id.

## Scope checked

- HEAD commit `564727c404` (`git show HEAD`)
- Prior findings in `.ptah/specs/TASK_2026_2620_0527/b2-review.md`
- Required fixes and “do not change” list in `.ptah/specs/TASK_2026_2620_0527/b2-fix-brief.md`
- Compact Git sheet trap / inert / Escape / focus return
- Navigation drawer close on leaving `compact`, including compact → medium
- Workspace row menu focus, outside click, and Escape
- Desktop `expanded` chrome, `pr-0.5`, `KNOWN_OVERFLOW`

Out of this round: session list portal (B3), medium drawers (B4), visual Electron screenshots, overflow-guard e2e.

## Earlier findings

| # | Original severity | Status | Evidence |
| --- | --- | --- | --- |
| 1 | serious | **fixed** | Git sheet has `cdkTrapFocus`, `role="dialog"`, `aria-modal="true"`. Compact top bar and `.electron-shell-body` get `inert` while `compactGitOpen()`. Escape closes from inside the sheet and from `document` when focus is outside. Close restores focus to the More button after the next render, so `inert` is already gone. Spec covers trap anchors, inert on/off, Escape, and focus return. |
| 2 | serious | **fixed** | `NavigationDrawerService` closes with `{ restoreFocus: false }` when the breakpoint leaves `compact` (to `medium` or `expanded`). The shell effect also closes the compact Git sheet on that transition and clears the Git opener so focus is not restored to a removed control. Specs cover compact → medium on the service and the shell. |
| 3 | serious | **fixed as briefed** | Brief: do not add the refusal text now; B3 owns it (decision 22). HEAD removes the unused `workspaceSwitchError` hook and its spec. The live path still restores the current workspace. |
| 4 | serious | **accepted / unchanged** | Brief: do not change `KNOWN_OVERFLOW`. HEAD does not touch `remote-overflow.guard.ts`. `KNOWN_OVERFLOW` is still `{ settings: 'B9' }`. |
| 5 | moderate | **fixed** | `openCompactGit()` calls `navDrawer.close({ restoreFocus: false })` when the drawer is open. Spec covers drawer open → More → Git. |
| 6 | moderate | **fixed as briefed** | Opening a compact row menu focuses `[data-testid="workspace-row-remove-menuitem"]`. Document click outside the open menu and its trigger closes it. Escape closes the menu, stops propagation, and returns focus to that row’s trigger. The brief did not require a menu focus trap. |
| 7 | minor | **fixed** | Compact rows no longer use `role="radiogroup"` / `role="radio"`. The active workspace button uses `aria-current="true"` in compact and sidebar modes. |
| 8 | minor | **accepted / unchanged** | Brief: keep `pr-0.5`. Desktop actions cluster still has `pr-0.5` at `electron-shell.component.ts:432`. |
| 9 | minor | **fixed** | `id="ptah-navigation-drawer"` is on the drawer content root inside `ptah-native-drawer`. The compact menu button sets `aria-controls` only while the drawer is open. Spec asserts the id is inside the open panel, not on the host. |

## Focus areas for new behavior bugs

### Focus trap and inert teardown

Verified:

- Trap anchors are created as siblings of `[data-testid="compact-git-sheet"]`. CDK `CdkTrapFocus` destroys the trap and removes those anchors with the `@if` that unmounts the sheet.
- `cdkTrapFocusAutoCapture` stays at the CDK default `false`. Open still moves focus to Back through `afterNextRender`.
- Closing Git sets `compactGitOpen` false, which drops both `inert` bindings (`null` removes the attribute). The compact spec asserts the top bar and body lose `inert`.
- Leaving compact unmounts the sheet and the compact top bar, and the body `inert` expression requires `isCompact()`, so desktop/medium chrome is not left inert.

No teardown leak found in source or in the compact spec.

### Breakpoint transitions

Verified:

- Compact → medium closes the drawer without calling the compact opener’s `focus`.
- Compact → medium also unmounts the Git sheet.
- Compact → expanded still closes both overlays (existing spec).
- `medium` → `expanded` still closes the drawer through the kept `prev !== expanded && next === expanded` clause.

### Row menu focus

Verified by source and by `workspace-sidebar.component.spec.ts`:

- Open moves focus to Remove.
- Click on Add Folder (inside the sidebar, outside menu+trigger) closes the menu.
- Click on `document.body` closes the menu.
- Escape returns focus to the trigger and does not bubble to a parent listener.

Escape on the row menu calls `preventDefault()`. The navigation drawer’s dialog Escape handler ignores an already prevented event, so Escape closes the menu first and leaves the drawer open.

### Desktop unchanged

Verified:

- Compact Git, compact top bar, and compact row menus render only on the compact branch.
- Body `inert` is gated on `isCompact() && compactGitOpen()`.
- Document Escape on the shell returns immediately when the layout is not compact.
- Expanded still shows tab strip, logo, vertical tabs, workspace sidebar, and Git dock (`renders unchanged desktop chrome in expanded`).
- `pr-0.5` remains. Compact UI still does not call desktop layout toggles.

HEAD also contains two extra edits that the fix report marked as concurrent:

- `apps/ptah-extension-webview/src/styles.css`: `@media (hover: none)` now also reveals `.group-hover/output` and `.group-hover/pane` controls. Pointer devices with hover are unchanged.
- `libs/frontend/core/src/lib/layout/layout-breakpoints.ts`: comment-only.

Neither edit changes desktop layout or the B2 overlay contracts.

## New findings

None that require REVISE.

Residual, not introduced as a failed brief item:

- Notification snackbars stay outside the inert regions and use `z-index: 60`, above the Git sheet’s `z-40`. The brief asked to inert the compact top bar and the shell body. Keyboard users stay in the sheet trap. A snackbar can still be reached by pointer while Git is open. That stacking existed before this round.

## Logic answers

1. **Where can failure look like success?** A Git sheet that paints without trap anchors or without `inert` would still look open. The compact spec checks both.
2. **What user action surprises?** Escape while a compact row menu is open closes the menu and keeps the drawer. Escape while a Git `ptah-native-popover` is open preventDefaults, so the sheet document handler leaves Git open.
3. **What input returns a wrong answer?** Compact → medium previously left the drawer open with no opener. HEAD closes it.
4. **What happens when a dependency fails?** Git dock load failure still shows Retry inside the trapped sheet. Drawer/Git state stays in memory.
5. **What requirement is missing?** Finding 3’s refusal text is deferred to B3 by the fix brief. This round removed the unused hook only.

## Style answers

1. **What breaks in six months?** Document Escape on the shell must keep the `defaultPrevented` guard, or nested Git popovers will close the whole sheet.
2. **What might a new maintainer misread?** Breakpoint Git close sets `compactGitOpen` false in an effect instead of calling `closeCompactGit()`. That is intentional: it skips focus restore after the compact opener unmounts.
3. **Maintenance cost:** Trap/inert/focus restore sit in the shell; drawer breakpoint close sits in the root service. Specs cover both.
4. **Local patterns:** Git uses CDK `cdkTrapFocus` plus `inert`, matching the brief. The drawer still uses `ptah-native-drawer`.
5. **Clearer structure:** No extra abstraction is required for this round.

## Focused checks

```
node scripts/verify.mjs --exec --task b2-rereview -- bash -c 'npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts && npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts'
```

Exit 0. Core: 1 suite, 6 tests passed. Chat: 4 suites, 22 tests passed.

Not run: `npm run verify`, `nx`, lint, typecheck, build, e2e, overflow guard, Electron screenshots. Passing unit specs cover the trap/inert, compact → medium, and row-menu paths named in the brief. They do not replace a later visual check.

## Verdict

All nine earlier findings are fixed or left unchanged as `b2-fix-brief.md` requires. The HEAD fixes add no new behavior bug in focus-trap/inert teardown, breakpoint transitions, row-menu focus, or desktop chrome.

**APPROVED**

Blocking findings: 0
