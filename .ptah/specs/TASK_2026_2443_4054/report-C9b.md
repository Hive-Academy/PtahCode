# C9b · D-78 renderer · TASK_2026_2443_4054 · #1732

## Changes

- `libs/frontend/core/src/lib/services/auth-state.service.ts` and its spec preserve the three Codex display signals on busy or stale replies while publishing the new home. Fresh and absent-home reads replace the evidence. Command admission is unchanged.
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` and its spec share the card's native input mapping, coarse clock and resolveCodexApiCardState. As in C6f, home and key metadata come together from the settings connection, avoiding a mix of separately refreshed AuthStateService.codexHome and codexKey values. The drawer reads codexCommandOutcome from AuthStateService and read errors from ProvidersSettingsStateService. ChatGPT already receives O1 from keyHintFor via siblingKeyHint. The test checks the separate navigation target. Existing labels and masked hint filtering are reused. No new module or template imports, live credentials or provider fallback.

## Coordinator action

In providers-settings.component.ts change private readonly codexCheck to protected readonly codexCheck and add `[codexCheck]="codexCheck()"` on ptah-connection-detail-drawer. The new optional input takes CodexApiCardInput['check']. Without this binding Overview cannot show revision-bound checking or verification. The generic checking flag includes route loading and the persisted route record has no revision. Never infer a check revision from the current home. C6f files were left untouched. Parent notified.

## Focused checks

- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts` — exit 0, 1 suite, 123/123 tests, 0 snapshots. Node warned about ES module loading for the Jest config.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` — exit 0, 1 suite, 49/49 tests, 0 snapshots. Angular TestBed checked rendered Overview content.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx eslint libs/frontend/core/src/lib/services/auth-state.service.ts libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` — exit 0, 0 errors and 1 max-lines warning at auth-state.service.ts:1241 (816 counted lines, limit 700).
- ptah_get_diagnostics on the four paths reported 498 errors including sibling files. Five in existing auth-state.service.spec.ts mock code at lines 224, 582, 1653, 1856 and 1875. None reported on C9b edits.
- No connected browser session. Electron visual review, template compilation after binding and build budget measurement remain with the coordinator. No build, server, Nx, verify, commit or push.
