# L11b — Codex thread persistence and chat refusal

## Files

- libs/backend/agent-sdk/src/lib/wiring/codex-thread-identity-store.ts
- libs/backend/agent-sdk/src/lib/session-metadata-store.ts
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts
- libs/backend/agent-sdk/src/lib/wiring/codex-thread-identity-store.spec.ts
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts
- libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts
- .ptah/specs/TASK_2026_2479_bef6/lane-reports/L11b-report.md

## Behavior

- The strict thread schema accepts optional literal `env-key`. Conversion and persistence preserve its presence or absence. Inactivation checks the binding, and subsequent writes cannot switch transport on an existing thread.
- Fresh stores over shared mock storage recover subscription and API identities exactly. Legacy API and contradictory subscription records retain their original values so the adapter can refuse them. A separate test rejects a later attempt to upgrade a legacy binding.
- Chat exposes only the exact fixed provider or legacy login refusal for identity-mismatch without a UI error code. Tests cover resume activation and an unrelated identity mismatch with private details.
- The native fixture passes the installed selection, fake credential handle, admission callback, inherited stdio disable list and env-key identity. The scripted context checks admission at billing and dispatch. Luna still requires two reads and 0.000003 estimated turn and session cost. Assertions also check launch arguments and that the adapter never materializes the handle.

## Focused checks

- agent-sdk Jest passed 229/229 across codex-thread-identity-store and session-metadata-store.
- rpc-handlers Jest passed 78/78 across chat-session.native and codex-chat-native-contract. After L11a changed the guard, the final native-contract rerun passed 23/23 with a nonempty disable list. Total unique tests passed 307.
- Both project tsconfig.spec.json checks passed with zero errors. No concurrent type errors observed.
- ESLint on six files returned zero errors and two max-lines warnings in session-metadata-store.ts and chat-session.service.ts. The module-boundary rule skipped because no cached project graph was available.

## Limits

Ptah diagnostics exceeded its 1024 MB cap, so the focused TypeScript checks supplied type coverage. The dependency graph remained under construction. Restart and billing use doubles. No live app, credentials or production ports were used.
