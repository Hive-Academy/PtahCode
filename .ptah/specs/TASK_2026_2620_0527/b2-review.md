# B2 logic review — phone shell (`TASK_2026_2620_0527`)

**Verdict: REVISE**

Independent logic review of `git diff feat/mobile-responsive-shell...HEAD`
(commits `55ede3095f` and `307be4f6c1`). Product code was not changed.

Skills: `ui-ux-designer` present; `angular-frontend-patterns` present.
Missing skills: none.

## Scope checked

- Brief: `.ptah/specs/TASK_2026_2620_0527/b2-brief.md`
- Design: `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4, 7, 8
- Compact top bar, More menu, navigation drawer, Git sheet, workspace rows,
  remote Add Folder gate, overflow guard, saved-layout split, desktop
  `expanded` chrome, medium-width floors

Out of B2 (not treated as missing work): session list portal (B3), medium
drawers and medium Git overlay (B4), chat/permission cards (B5).

## Findings

### 1. Compact Git sheet is not a modal — serious

`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:544`
sets `inert` only on `.electron-shell-body`. The compact top bar is a sibling
above that body (`:238-252`). The Git sheet (`:674-739`) is a custom
`role="dialog"` section with Back and Escape, and it does not use
`ptah-native-drawer`.

Effects:

- Design section 8 requires modal semantics, a focus trap, Escape, and focus
  return for drawers and sheets. The sheet has no focus trap.
- Tab can leave the sheet into the still-active top bar (menu, bell, More).
- From the top bar, More can open, and the menu button can open the navigation
  drawer on top of Git. Two overlays can be open at once.
- Escape on the sheet only fires while focus is inside the section
  (`:681`). Focus on the top bar does not close Git.

The chat column stays mounted under the sheet, which matches section 4.4.
The missing trap and inert coverage do not.

### 2. Navigation drawer stays open across compact → medium — serious

`libs/frontend/core/src/lib/layout/navigation-drawer.service.ts:40-46` closes
the drawer only when the viewport grows to `expanded`. The shell mounts
`<ptah-navigation-drawer>` at every width
(`electron-shell.component.ts:742-746`) and shows the compact opener only
while `isCompact()` (`:238`).

If the drawer is open at compact width and the viewport becomes medium
(640–1023 px, height ≥ 500):

- the compact top bar unmounts, so the opener is gone;
- the drawer overlay stays open over the medium desktop-like chrome;
- medium has no B2 menu button (that is B4), so the leftover overlay has no
  matching opener.

Design section 7 rule 3 names the return to `expanded`. B2 still owns
breakpoint transitions while the compact drawer is open. The compact spec
jumps compact ↔ expanded (`electron-shell.compact.spec.ts:144-147, 326-334,
381`) and never enters medium, so this path is untested.

Git does close when leaving compact (`electron-shell.component.ts:872-876`).

### 3. Refused remote workspace switch never shows the required text — serious

B2 brief: a refused switch shows `"This workspace is unavailable remotely."`
and keeps the current workspace.

The host already returns that string
(`apps/ptah-electron/src/remote-access/electron-remote-gateway.ts:257`).
`WorkspaceSidebarComponent` reads an optional `workspaceSwitchError` signal
(`workspace-sidebar.component.ts:317-324`) and the unit spec stubs that
signal (`workspace-sidebar.component.spec.ts:198-209`).
`ElectronLayoutService` has no such signal. On RPC failure it logs and
calls `restoreHostFolder` (`electron-layout.service.ts:1023-1032`). The
drawer then closes immediately on row click
(`navigation-drawer.component.ts:173-175`), so even a later alert would be
hidden.

The current workspace is restored. The required refusal text is not shown
on the live path. The implementation report records this gap and leaves it
for a follow-up outside the write set; the brief still requires the text
in B2.

### 4. Overflow guard dropped later-batch surfaces without a guard run — serious

B1 `KNOWN_OVERFLOW` kept `chat-session` (B5), `tasks`/`reviews`/`machines`
(B7), `apps`/`bots`/`analytics`/`voice` (B8), and `settings` (B9). HEAD
keeps only `settings`
(`apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts:32-34`).

The brief allows removing only entries this batch really fixes. Audit A9
records remaining content overflow of 82–243 px on Tasks, Reviews, Apps,
Bots, Machines, Analytics, and Voice after the shell clip. B2 hid the
phone chrome; it did not reflow those surfaces.

The implementation report says e2e was not run. Commit `307be4f6c1` still
removed those entries. The next guard run will fail hard on any surface
that still overflows, and the ratchet no longer records the later batches.

The same commit also changed a stale-entry failure from `throw` to
`expect.soft` (`remote-overflow.guard.ts:135-141`). That is a guard-policy
change, not a B2 navigation fix.

### 5. Compact Git open does not close the navigation drawer — moderate

`openCompactGit()` (`electron-shell.component.ts:931-939`) sets
`compactGitOpen` and focuses Back. It does not close the navigation drawer.
Finding 1 makes that reachable: with Git open, the top bar can still open
the drawer. Design section 4.4 is one panel at a time.

### 6. Workspace row menu in the drawer is a partial menu — moderate

Compact Remove lives in a row menu (`workspace-sidebar.component.ts:163-208`),
which meets “not hover-only”. The menu does not move focus to the item,
does not use a focus trap, and closes on outside click only when the click
is outside the sidebar host (`:358-363`). Clicks on the drawer switcher or
surface tiles leave the menu open. Escape works only while focus is inside
the menu (`:187`).

### 7. Compact radiogroup has no arrow-key movement — minor

Compact workspace rows use `role="radio"` inside `role="radiogroup"`
(`workspace-sidebar.component.ts:108-134`). Arrow keys do not move the
checked row. Pointer and Tab still work.

### 8. Desktop global-actions cluster gained `pr-0.5` — minor

`electron-shell.component.ts:426` adds `pr-0.5` on the desktop/medium
actions cluster. Design section 6 asks for an unchanged desktop layout.
The padding is small, and it is still a desktop chrome change.

### 9. Drawer `aria-controls` points at the host, not the portaled dialog — minor

The compact menu button sets `aria-controls="ptah-navigation-drawer"`
(`compact-top-bar.component.ts:77`). That id is on `<ptah-native-drawer>`
(`navigation-drawer.component.ts:55`). The dialog panel is portaled by CDK,
so the controlled node is not the open dialog.

## Checked and judged acceptable

- Compact UI does not call `toggleWorkspaceSidebar`, `setEditorPanelVisible`,
  `toggleEditorPanel`, or `setRailCollapsed`. Those remain on the
  non-compact vertical tabs (`electron-shell.component.ts:562`, `:1036`).
- Drawer and Git sheet state are in-memory signals. Compact Git does not
  write `editorPanelVisible`.
- `ptah-app-shell` stays one instance across compact ↔ expanded
  (`electron-shell.component.ts:575`; compact spec).
- Compact hides tab strip, logo, vertical tabs, inline workspace sidebar,
  and the docked Git column. Expanded still renders those.
- Chat `min-w-[400px]`, Git dock `min-w-[300px]`, and the glass `384px`
  rule apply only at `expanded` / `min-width: 1024px`.
- `medium:min-w-0` relaxes the `min-w-[13rem]` floor below expanded.
- Add Folder is gated on `isAvailableRemotely('workspace:addFolder')`.
  Desktop `isAvailableRemotely` is always true.
- Workspace rows are buttons. Compact Remove is in a row menu. Desktop
  Remove also shows on `:focus-within` and `@media (hover: none)`.
- Drawer uses `ptah-native-drawer`, left side, `min(88vw, 360px)`, safe-area
  class, Escape/backdrop/focus return through the existing primitive.
- Surfaces grid is compact-only; no-folder shows Bots and Machines; Machines
  keeps the approvals badge.
- Session list fallback text is `"Open Chat to see sessions"`.
- Compact Git opens from More without `setEditorPanelVisible` /
  `toggleEditorPanel`, and Back closes it.
- Growing to expanded closes the drawer (`restoreFocus: false`) and the Git
  sheet.
- First commit put the announcer and drawer in the glass flex flow; the
  second commit took both hosts out of flow (`class="absolute"`).
- `switchWorkspace` still persists layout chrome keys, but compact UI does
  not change those keys, so a phone workspace switch rewrites the same
  saved desktop chrome values.

## Focused checks

```
node scripts/verify.mjs --exec --task b2-review -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts
```

Exit 0. 5 tests passed.

```
node scripts/verify.mjs --exec --task b2-review -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.spec.ts \
  libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts \
  libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer-surfaces.component.spec.ts \
  libs/frontend/chat/src/lib/components/templates/shell/shell-more-menu.component.spec.ts \
  libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts \
  libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts \
  libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts
```

Exit 0. 7 suites, 38 tests passed.

Not run: `npm run verify`, `nx`, lint, typecheck, build, e2e, overflow guard,
visual screenshots. Passing unit specs do not cover findings 1–4.

## Required before APPROVED

1. Make the compact Git sheet modal: trap focus, inert the rest of the
   shell including the top bar, keep Escape working, return focus on close.
2. Close the navigation drawer when leaving compact, including compact →
   medium, and cover that transition in the shell spec.
3. Surface `"This workspace is unavailable remotely."` on a refused switch
   and keep the current workspace. Keep the drawer open long enough for
   the alert to be seen, or show the same text on the compact shell.
4. Restore `KNOWN_OVERFLOW` entries for surfaces B2 did not reflow, unless
   a guard run proves those surfaces no longer overflow.
