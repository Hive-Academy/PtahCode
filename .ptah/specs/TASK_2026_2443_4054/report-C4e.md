# C4e — TASK_2026_2443_4054 · GitHub #1732

## Outcome

Codex restore projects legacy API billing to `codex-api` before the runtime cache compares persisted and live identities. Subscription stays on `openai-codex`. Missing, incompatible or contradictory evidence blocks restore. Family-only `codex` requires independent evidence. Claude reconciliation remains Claude-only. No settings migration, credential lookup, identity rewrite or fallback.

## Files changed

- `libs/shared/src/lib/providers/native-session-restore.ts` — Directional projection, original seed evidence and credential labels for new sessions.
- `libs/shared/src/lib/providers/native-session-restore.spec.ts` — Projection, refusals, immutable bindings and sentinel isolation.
- `libs/backend/agent-sdk/src/lib/codex-app-server/session-runtime-identity.ts` — Reject unresolved Codex labels before live comparison.
- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts` — Validate session-bound checkpoints, expose projected views, stamp creation evidence and retain raw bindings during updates.
- `libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — Exercise two reopens before first turn, seed and checkpoint restore, cache comparison, legacy lanes, usage updates, refusals and sentinel safety.

## Rebase check 5

`CodexProfileSeed` still lacks billing mode. New sessions persist the non-secret `credentialKind` alongside the execution binding. The usage owner accepts legacy checkpoint billing mode but its serializer omits it. A compatible checkpoint's known mode survives subsequent counter writes. Pricing alone never selects a payer. The mixed pricing fixture now verifies rejection and retention of the last valid totals.

## Focused verification

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — exit 0 · 209/209 passed.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-session-restore.spec.ts` — exit 0 · 35/35 passed.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — exit 0.
- `npx eslint libs/shared/src/lib/providers/native-session-restore.ts libs/shared/src/lib/providers/native-session-restore.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/session-runtime-identity.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts` — exit 0 · 0 errors, 2 warnings.

Both Jest runs emitted Node's module-loading warning for the TypeScript Jest config. ESLint reported the existing non-null assertion in session-metadata-store.spec.ts at 4054 and max-lines in session-metadata-store.ts at 972. All checks ran serially. Test fixtures used sentinels only.

## Coordinator notes

No open C4e decisions. New lane writers must supply the confirmed connection id as planned in F7.3. The family label alone is rejected on creation. This batch covered shared and agent SDK logic only. No live account, Electron UI or workspace-wide checks ran. No CLI skill required by the brief. No commit or push.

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
