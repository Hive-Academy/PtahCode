# Command Center new-session canvas investigation

## Status

The Electron NG0103 root cause remains unresolved. The zoneless Jest fixture passed on the existing production code. I made no production change because the fixture did not reproduce the reported loop.

## Findings

- The New session button calls the coordinator at `libs/frontend/command-center/src/lib/components/command-center-page.component.html:67`. The coordinator creates and switches to a fresh chat tab and sets the marked tab with a null SDK session ID at `libs/frontend/command-center/src/lib/model/session-coordinator.ts:247`. The controller supplies a provisional root for that state at `libs/frontend/command-center/src/lib/components/command-center-page.controller.ts:114`.
- The page measures overlay labels after render. It gates measurement by projection identity at `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:521`, and the scene compares the label elements and measurements before writing its signal at `libs/frontend/command-center/src/lib/scene/command-scene.component.ts:321`. The tested mount settled through this path.
- The Live rail instantiated the real chat embed in the passing fixture. The chat session loader applies the Command Center system prompt on an activated load at `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts:1095`. Creating a fresh tab does not invoke that load.
- The renderer global error handler registration at `apps/ptah-extension-webview/src/app/app.config.ts:196` gives no source location for the signal or view that keeps scheduling refreshes.

## Changed files

- `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` exercises New session and Start new with zoneless Angular and the Electron flag. It uses the real coordinator, tab manager, Live transcript and scene renderer, with Canvas 2D and sprites mocked. Both actions settle and deliver the correct provisional root to the renderer. This is a coverage test for the mount path. Electron animation painting and the reported long-frame sequence remain unverified.

## Checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts` passed. Four suites, 160 tests.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` passed with exit code 0.
- `npx eslint libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` exited 0. ESLint skipped `@nx/enforce-module-boundaries` because there was no cached project graph.

## Limitations

Both assigned Angular skills were available as workspace files. The lane had no Ptah diagnostics, browser, skill-loader, or parent messaging tools. I used PowerShell and `rg` for source inspection. This lane's prohibition on Git prevented the requested history review. No runnable Electron artifact for this worktree was available for visual verification under the no-build, no-serve, no-e2e restriction.
