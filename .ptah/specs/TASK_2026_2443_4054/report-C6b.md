# C6b · TASK_2026_2443_4054 · GitHub #1732

Implemented C1–C18 and O1. The coordinator extended the five-file write set to include the card and its spec in message 22b46dd6-c598-4965-ac0b-20a88479b434. No commits or pushes. No live credentials, login or mutations.

## Changed files

- `libs/frontend/core/src/lib/services/providers-settings.types.ts` — Replaced derived signInMode with optional CodexHomeSnapshot.
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` — Joined both ids to auth.codexHome. Only the API connection maps the codex slot. runtimeInstalled uses home.installed. A busy or stale snapshot can temporarily withhold native status without disabling the card.
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` — Covered four ids, slot combinations, runtime, transition, consent, and sentinel exclusion from the read model and console.
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts` — Added resolveCodexApiCardState, shared native presentation, actions and the selected ChatGPT sibling hint.
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts` — Added full field fixtures, blocked overlays, revision and hint guards, and credentialLabels(id) tests against CONNECTION_DISPLAY_NAMES.
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts` — Added exhaustive copy cases and two output<void>() intents. No new component imports.
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts` — Tested rendering and accessible copy for all new states, button labels, test ids and isolated emissions.

## C6f handoff

- Bind `activateKeyRequested` (btn-activate-key) to activation of the saved key. Refresh the home before presenting A for ChatGPT, F for another API account or H for signed out. Never start a login on unknown or busy evidence. C7 Retry also requires fresh evidence. C10 Retry is a home read.
- Bind `saveKeyRequested` (btn-save-key) to open Credentials for an active API account with no Ptah key. This intent does not import a key or grant consent E. Both outputs carry void. The settings component remains untouched.
- Supply `CodexApiCardInput` with codexHome from the connection, hostSupported from !nativeUnavailable, keyStatus from unreadable/saved/missing or unavailable on read failure, masked keyHint, isDriver, usedByCount and now. Pass the codex-api connection as sibling for O1. O1 needs confirmed selection and an installed, idle ChatGPT home.
- Supply `check: {revision, checking, lastCheck}` only for this route. Capture revision from the check response snapshot. D-77 does not persist the snapshot in the recorded lastCheck. Do not stamp a previous check with a new revision. Missing or stale proof cannot produce C5. A marked key without verification shows Not checked with Check connection. For a failed activation, supply the latest matching command (activation and codexHome). Clear stale command evidence on a later success. Storage errors are distinct from slot failures.
- Supply confirmedAt as an ISO timestamp for the current E consent when known. Without a timestamp the card says “Confirmed” because the snapshot contains no time. No masked hint for C12/C17. Storage alone never establishes activation.
- The coordinator assigned host snapshot publication to C3d. The renderer fails closed without a snapshot. Parent wiring, focus handling, Electron visual review and build budget verification remain downstream. No running browser session was available and the lane prohibits starting a build or server. Angular TestBed covered rendered DOM and accessible labels.

## Focused checks

Final runs, sequentially, from the worktree root. Only results in the write set are reported for the spec type-checks.

| Check | Result |
| --- | --- |
| Core Jest | Exit 0, 159/159, one suite |
| Chat Jest | Exit 0, 196/196, state 123 and component 73 |
| Core and chat library tsc | Both exit 0. The interim card exhaustiveness errors and a parallel sign-in declaration issue cleared on rerun. |
| Core and chat spec tsc | Both exit 2, zero diagnostics in C6b files. Scoped Ptah compiler diagnostics also found no errors in the requested files. |
| ESLint | Exit 0, zero errors, max-lines warnings in provider-connection-card.state.ts (844) and providers-settings-state.service.ts (1230), limit 700 |

```bash
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/core/src/lib/services/providers-settings.types.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts
```

The requested angular-developer skill was missing from the workspace. Used angular-frontend-patterns and ui-ux-designer with the approved design. No Nx, verify, build, serve or workspace-wide checks.
