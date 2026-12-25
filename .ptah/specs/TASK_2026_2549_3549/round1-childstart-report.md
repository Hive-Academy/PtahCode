# Pi child start

**Finding.** An unpinned Pi child can fail host model selection before its approval card. The disposable profile sets the model in `provider.ptah-pi.selection` (`apps/ptah-electron-e2e/src/specs/chat/pi-live.spec.ts:178`). The separate `ModelSettings.selectedModel` reads `provider.<authKey>.selectedModel` (`libs/backend/settings-core/src/repositories/model-settings.ts:31`). The live log reaches optional model routing (`.ptah/tmp/pi-live/modes.app.log:14673`). That puts the call past caller eligibility, workspace and argument validation. An empty model catalog allows routing to return an unpinned model (`libs/backend/cli-agent-runtime/src/lib/session-children/child-setting-resolution.ts:122`).

For this configuration, `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:1901` selects the generic fallback `default` during child preview. The Pi profile passes the requested model through (`libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts:129`), and `chat-session.service.ts:1878` refuses the mismatch with the saved Pi consent model. This is a model-selection defect. Rejecting a route that differs from the consent is correct. The old live log discarded the exception, so it cannot establish retrospectively which exception fired on that specific call.

**Write-set request.** The coordinator should own `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` and its sibling `chat-session-provider-profile.spec.ts` for the host fix. Use the current saved Pi consent model as the default during both preview and child launch (`chat-session.service.ts:1901` and `:2249`), preserve explicit model pins, and keep the consent revision, provider and dispatch checks. The existing Pi host fixture at `chat-session-provider-profile.spec.ts:770` always returns the consent model, masking the fallback. Coordinator notified via the lane report tool.

**Changes in this lane.**

- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2001` preserves eligibility and resolution codes. Lines 2044 and 2057 log one fixed warning per start refusal, with specific codes for consent/model mismatch and missing consent. Unknown host errors use a fixed preparation-failure code.
- `apps/ptah-electron/src/di/pi/pi-tools.ts:42` and line 299 give failed starts their own refusal. Native bridge failures retain their public messages. Existing-child operations retain their ownership/idle guidance.
- `apps/ptah-electron/src/di/pi/pi-child.spec.ts:273` exercises the gate, native bridge and real spawner against three injected host preparation failures. It checks the refusal, diagnostic payload, absence of an approval request and absence of provisioning. This test covers error handling at the host boundary. It does not instantiate the RPC model resolver.

## Focused checks

- Passed, 25/25 tests. `node scripts/verify.mjs --exec --task childstart-jest -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-child.spec.ts`
- Passed. `node scripts/verify.mjs --exec --task childstart-tsc -- npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json`
- Passed with two warnings in the spawner service (file length and an existing non-null assertion). `node scripts/verify.mjs --exec --task childstart-eslint -- npx eslint apps/ptah-electron/src/di/pi/pi-tools.ts apps/ptah-electron/src/di/pi/pi-child.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- Passed, 221/221 tests. Jest emitted a config-loader warning and a fake-timer warning from the existing fixture. `node scripts/verify.mjs --exec --task childstart-runtime-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts`
