# G6b · TASK_2026_2443_4054 · GitHub #1732

## Changed files

- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
- `libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts`
- `libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.ts`
- `libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts`

The coordinator extended the write set with the cache and its spec under D-40. No required CLI skills were listed in the brief. This batch contains no UI work.

## Behavior

- New Gemini bindings store the exact provider and the shared credential kind beside the strict execution identity. No migration or settings lookup occurs. D-28 keeps totals-only Antigravity rows on CLI sign-in.
- The store projects detail and summary reads for native admission, display and gateway lookup. Chat passes the resolved identity to existingIdentity before target resolution. Generic saves and later thread updates preserve the original binding and evidence. Raw storage arrays stay separate from projected summaries. A CLI creation seed is excluded from the projected view so a second read cannot mistake it for a contradiction against the API id.
- Conflicting sessions refuse resume. The cache retains the typed refusal for that id until a valid refresh or deletion. Other rows load normally. Unrelated startup errors propagate. Carry-over requires an actual Codex runtime for the bounded native transcript.
- Checked session-runtime-identity.ts at line 52, codex-session-settings-record.ts at line 78 and codex-legacy-session-settings.ts at line 42. None convert a thrown lookup into Claude. GatewayTurnPreparation catches a thrown lookup as a failed turn. Missing rows would select Claude, so conflicting rows remain visible to cache initialization.

## Focused checks

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.provider-session.spec.ts` — exit 0, 3 suites passed, 246/246 tests passed.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0, no output.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0, no output.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.provider-session.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.spec.ts` — exit 0, 4 suites passed, 115/115 tests passed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0, no output.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0, no output.
- `npx eslint libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.ts libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts` — exit 0, 0 errors, 2 warnings.

Jest emitted a Node ES module loading warning for each TypeScript config. Both projects completed. The initial agent-sdk run passed 242/244. Two Codex API spend tests still used openai-codex, which G7d excludes from key billing. Updated the API fixtures to codex-api and retained the subscription cases. The next run passed 244/244 and the final run passed 246/246 after two additional tests. ESLint warnings were max-lines at session-metadata-store.ts line 973 and no-non-null-assertion at session-metadata-store.spec.ts line 3945.

The additional Ptah diagnostics call exceeded its 1024 MB memory limit and left all eight files unchecked. The four focused tsc runs above completed with exit 0.

## Open issues and scope

- No outstanding implementation blocker. The previous store had no declared seed or billing-history field. The optional legacy evidence inputs used here are providerSessionSeed and recordedBillingModes. Tests replay constructed saved rows through the repository and state-storage adapters. Totals alone supply no billing evidence. New writes persist only credentialKind alongside the binding.
- Tests cover repeated restoration, refusal of conflicting or malformed evidence, missing credentials via a mocked execution resolver, changed workspace/home, cache isolation and original binding preservation. The host-port suite ran separately. No live Electron process, actual provider credential or external session was used.
- No commit, push, Nx or verification wrapper ran.
