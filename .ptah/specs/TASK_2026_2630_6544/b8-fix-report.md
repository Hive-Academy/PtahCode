# B8 fix round report

## Findings addressed

1. `libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts:47`, `tool-id-chip-input.component.ts:36,39`: restored explicit spaces in unavailable, unresolved, and overlap chip text. Existing selection assertions pass unchanged.
2. `libs/frontend/command-center/src/lib/scene/command-scene.component.ts:93,97,103,108,239`: scene host fills its stage, the 320 px minimum is removed only in compact, and a zero-height scene has no nodes and no visible canvas or overlay. `command-scene.component.spec.ts:401` checks desktop host display plus 210 px and 64 px resize/viewport behavior. The existing solver places no sphere at 210 px because its 66 px scene rect is too small; no invalid radius is produced.
3. `libs/frontend/command-center/src/lib/components/command-center-page.component.css:330,359`: the compact header wraps status onto a full-width row while title and actions remain together.
4. `libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts:257`: inline Update key input has 44 px compact height and 16 px text.
5. `libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts:585,623`: drag and key end paths restore their gesture-start stored width when compact begins before release, blur, or destroy; no split preference is committed.
6. `libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts:402,545`: asserts both compact pane `display: none` selectors and separately tests drag release, key release, key blur, drag destroy, and key destroy after entering compact.
7. `libs/frontend/command-center/src/lib/components/command-center-start.component.ts:141`: recent sessions use one column in compact, including short landscape.
8. `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.ts:27`: worktree toggle has a 44 px compact minimum height.

## Focused checks

All commands ran from the worktree root. Final results:

- `node scripts/verify.mjs --exec --task b8-fix -- npx jest --config libs/frontend/bots-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/bots-ui/src/lib/bot-selection-controls.spec.ts` — exit 0, 11 tests.
- `node scripts/verify.mjs --exec --task b8-fix -- npx jest --config libs/frontend/mcp-apps-page/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.spec.ts libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.spec.ts` — exit 0, 44 tests.
- `node scripts/verify.mjs --exec --task b8-fix -- npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-start.component.spec.ts --silent` — exit 0, 113 tests.
- `node scripts/verify.mjs --exec --task b8-fix -- npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.spec.ts` — exit 0, 18 tests.
- `npx tsc --noEmit --project libs/frontend/bots-ui/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/frontend/mcp-apps-page/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json` — exit 0.
- `npx eslint libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts libs/frontend/bots-ui/src/lib/tool-id-chip-input.component.ts libs/frontend/command-center/src/lib/scene/command-scene.component.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-start.component.ts libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.ts` — exit 0. ESLint warned that its Nx module-boundary rule skipped because no cached ProjectGraph was available.

## Limits and visual review

No running Electron/phone client was available for a rendered check, and this lane was forbidden to start a build or server. Inspect the Voice scene at 390×844 and 844×390, including a role status banner, plus the Apps resize transition. Existing coordinator and shared touch-target edits were preserved.
