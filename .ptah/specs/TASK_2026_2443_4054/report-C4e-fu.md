## Follow-up D-73

D-73 supersedes the original missing-evidence refusal for stored `openai-codex` sessions. They stay on ChatGPT sign-in when no payer is known, including checkpoints with no mode or an unknown mode. Live admission remains mandatory. A bare `codex` label still requires independent proof. Mixed or conflicting evidence, wrong-runtime bindings and subscription evidence on `codex-api` remain blocked.

### Changes

- `libs/shared/src/lib/providers/native-session-restore.ts` — Narrowed the missing-evidence refusal to the family label.
- `libs/shared/src/lib/providers/native-session-restore.spec.ts` — Added positive sign-in and negative family-only cases.
- `libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — Tested workspace listing, direct reads and cache preload with a conflicting row ahead of a valid legacy session. Only the conflicting id fails.
- `libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts` — Replaced the impossible provider ids `newer` and `older` in the out-of-order response test with `codex-api` and `openai-codex`. The assertion still checks that the newer response wins.

The existing per-session error handling passed the isolation checks. No cache implementation or RPC fixture edits were needed.

### Focused checks

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts` — exit 0 · 328/328 tests, four suites.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — exit 0 · 228/228 tests, two suites after the fixture correction.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-session-restore.spec.ts` — exit 0 · 36/36 tests, one suite.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0.
- `npx eslint libs/shared/src/lib/providers/native-session-restore.ts libs/shared/src/lib/providers/native-session-restore.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts` — exit 0 · zero errors and one existing non-null assertion warning at session-metadata-store.spec.ts:4074.

All five previously failing suites passed. The seven focused suites passed 592/592 tests. Node emitted a module-loading warning for each TypeScript Jest config. All six library and spec TypeScript checks passed. No open behavior questions or outstanding failures.
