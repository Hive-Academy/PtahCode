# G8d · TASK_2026_2443_4054 · #1732

## Changes

All source paths are under `libs/frontend/chat/src/lib/settings/providers/connection-drawer/`.

- Moved `antigravity-api-key-block.component.ts` to `gemini-api-key-block.component.ts` and renamed the component to `GeminiApiKeyBlockComponent`. The existing native `antigravity` secret slot stays in place. Save and Enter share a trimmed, nonblank busy guard. Failed writes use fixed alerts, keep the draft or prior stored state, and restore focus. Replace starts empty. Cancel and success clear the draft and reveal state. Successful mutations refresh connections. The removal prompt explains that Gemini API stops and Antigravity keeps its CLI sign-in.
- Moved `antigravity-api-key-block.component.spec.ts` to `gemini-api-key-block.component.spec.ts`. Added sentinel coverage for failed and duplicate writes, masked hints, safe feedback and logs, focus, retry, replacement and removal.
- Updated `credentials-tab.component.ts` and `credentials-tab.component.spec.ts`. Only the exact `gemini-api` id mounts the Gemini editor. Antigravity retains CLI status and Check again, with the G8c pointer unless the drawer already shows the sibling alert. Gemini includes the registry help link and a return link to Antigravity.

## Focused checks

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts` — exit 0, 2 suites passed, 53 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — exit 2, 395 TypeScript errors. None name the G8d files. The first is TS2352 in `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts(7,10)`. The count matches G8a and G8b. I did not compare individual diagnostics against a clean checkout.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts` — exit 0, 0 warnings, 0 errors on the final run after removing two non-null assertions.

## Integration and open issues

- D-47 leaves Codex routing unchanged for C6d. No Codex changes were made or reverted.
- G8e/G8f must bind `(openSiblingRequested)` to open the emitted id on Credentials (`gemini-api` or `antigravity-cli`) without changing assignments. Bind `[showingSiblingHint]` while the drawer displays the sibling alert. The coordinator recorded both in the follow-up briefs.
- The coordinator owns Angular template type checking and Electron visual review. I ran no live credential or host checks. No commits or pushes.
