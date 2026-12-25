# Chat2 round 1

Electron paths below are relative to apps/ptah-electron/src/di/pi.

## 1a. Unsupported effort

- pi-runtime.ts:928,945 advertises setEffort false and ignores settings with unchanged revision. libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:186 adds an optional capability for compatibility.
- pi-runtime.spec.ts:217 covers requested, cleared and unknown effort with no dispatch. Focused Jest in band, coverage off, 105 passed.

## 2. Images

- pi-capabilities.ts:5 snapshots the pinned catalog. pi-images.ts:4,20 validates canonical base64, MIME signatures, four files, 384 KiB each and 512 KiB total per input. pi-images.spec.ts compares with the pinned package. Local and unknown models refuse images.
- pi-runtime.ts:930,1030 and pi-isolation.ts:371 use the existing host attachment payload. pi-protocol.ts:177 and pi-worker.ts:434,701 carry data on prompt and steer without opening paths.
- pi-history.ts:171,707 stores the SDK user entry once, restores images and projects text. pi-inference.ts:46,125 checks user images before send and reserves 4096 tokens per image instead of counting base64. Header signature checks do not decode pixels.
- Focused Jest history, inference and images specs passed 60 tests. Worker suite initially had six stale catalog expectations. pi-worker.spec.ts:458 now mirrors production chat tool registration. Added SDK relay and pi-runtime.spec.ts:167 dispatch tests.

## 1b. Echo protection

- pi-consent.ts:124 checks individual fields, block and stream across frames, including thinking, signature and redacted data. pi-consent.spec.ts:515 covers split, mixed and benign streams.
- Focused Jest consent, runtime and worker passed 171 tests.

## Review fixes

- provider-session-session-controls.ts:195 under libs/backend/agent-sdk/src/lib/provider-session checks profile before acquire, retains the admitted compact turn ID, forwards early Stop and clears all interrupt state. The progress notice closes immediately. Stop and failure issue result notices. A compaction_complete resets the transcript in the renderer, so only success sends one. The shared event type has no failure state.
- provider-session.types.ts:264, pi-runtime.ts:555,782,1025 and pi-isolation.ts:460 require completed inference and stored summary, and forward observed usage once through provider-session-turn-stream.ts:463 with provider-session-chat-adapter.ts:120.
- pi-command.ts:17 preserves path-like text. pi-composition.ts:517-529 rechecks enabled plugin name and directory on each read. provider-session-chat-adapter.ts:341 holds busy typed commands by client message ID. provider-session-follow-up-queue.ts:164 prevents steering an unexpanded command. Missing ID gives a busy error.
- pi-restored-stats.ts:30 removes conflicting attribution within a turn. Focused Jest adapter spec 76 passed. Runtime, command, composition and restored stats specs 168 passed after correcting two fixture assumptions.
- Question recovery needs the renderer join below. Existing service tests cover the host lookup. No renderer edit or live reload.

## Joins

- Reload recovery (review minor 7) reaches libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts:406, SdkPermissionHandler.listPendingQuestions at sdk-permission-handler.ts:1783 and listPendingBySession. No frontend caller of chat:pending-questions found. At session rebind in libs/frontend/chat-routing/src/lib/stream-router.service.ts:834 request chat:pending-questions with { sessionId }, then for each returned question call PermissionHandlerService.handleQuestionRequest(request) (libs/frontend/chat-streaming/src/lib/permission-handler.service.ts:734 deduplicates by ID) before refreshing targets. Test reload, duplicate delivery and answered cards in that lane.

## 1b. Thinking

- pi-capabilities.ts:5,29,51 now holds the catalog for both images and reasoning. Budget models reserve 1024 output tokens and require at least 2048. Adaptive models clamp unsupported extra-high effort.
- pi-runtime.ts:254,945,985 snapshots effort per turn in pi-isolation.ts. pi-composition.ts:670, pi-connection.ts:753, pi-consent.ts and pi-inference.ts apply it after worker body validation on every inference. Signed thinking survives a tool continuation. Usage uses provider output tokens including thinking.
- pi-history.ts:384,699,1283 journals the level on turn begin and restores it on attach. provider-session-chat-session.ts applies the initial Pi setting. Tests in runtime, worker, inference, history and adapter specs. Focused worker, history, runtime and composition rerun passed 219 tests. Adapter passed 76.

## 3. Web Fetch

- pi-fetch.ts:12,31,48,76,99,121 defines an ordinary host operation. Only after approval it resolves and checks all addresses, pins one per request, uses fresh direct connections, checks five redirects, enforces ten seconds and 1 MiB, rejects compressed or non-text content and labels bounded untrusted output. HTML uses the installed parse5 via lazy import.
- pi-fetch.spec.ts focused Jest 20 passed after fixing synchronous cancellation during lookup. DNS and transports mocked. Actual ESM parser run via Node. No external traffic, proxy integration or rendered card test.

## Joins for Web Fetch

- pi-tools.ts:18 add `import { piFetchOperation, piFetchTool } from './pi-fetch';`
- pi-tools.ts:177 use `entries: chatTools ? [...entries, piQuestionTool, piTodoTool, piFetchTool] : entries,`
- pi-tools.ts:219 add `if (name === piFetchTool.name && names.has(name)) return piFetchOperation;`
- With registration update pi-worker.spec.ts:461 expected chat names to include WebFetch.


- libs/backend/vscode-lm-tools/src/index.ts:106 exports classifyHost. pi-fetch.ts:7 imports the public barrel. pi-fetch.spec.ts:7 substitutes only the actual private-network module for the barrel and fails on Chrome imports.

## 4. Model choice

- libs/backend/rpc-handlers/src/lib/handlers/config-provider-session-models.ts:66 and spec use the sole Pi settings row or an empty list. Failure reporting and the other providers retain their existing behavior.
- pi-connection.ts:501-536 resolves a saved model and limits only for the same source and connection on next acquire or resume. Another source applies to new chats. Active sends retain the old grant and binding. Settings-fix permission, invalidation and compatibility behavior retained. pi-connection.spec.ts:466 covers rollback.
- libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:234 and spec keep the owner on same-native Pi replacement and reject a busy change. pi-composition.ts:776-779 drops stale composer choice only on Pi resume.
- pi-composition.ts:50,97,577-580,608-628,691 validates the new prompt, output reserve and active history. pi-history.ts:377,672,887,1189,1248 checks previous identity and revision, uses the latest compacted context and counts images. The model revision is committed after worker startup. pi-connection.ts:679-706 restores metadata on a journal error. A process crash between the two file writes is untested.
- If the conservative history estimate fails the turn is refused with a sentence. The next attempt reopens the prior model. Settings changes or a host restart clear the refusal cache. pi-composition.spec.ts:1123 tests warm switch, resume and refusal.
- provider-session-chat-adapter.ts:263,495 uses the active route. provider-session-usage-ledger.ts:166,336 and pi-restored-stats.ts:42 expose the current model in stats, preserving per-model usage. Specs cover the active model, switching after a larger turn, and restoring after a switch.
- Renderer join for the live header if the original selection sticks. In libs/frontend/chat-state/src/lib/tab-manager.service.ts:2902, installSessionStats(tabId, snapshot, budget, context) should apply sessionModel from accepted Pi snapshot.model. At libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts:157 prefer that Pi model over the stale stickyModel. Restore already consumes stats.model in session-loader.service.ts:1598. No rendered verification or frontend edits.

## Focused checks

- All Jest checks used npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath with only the listed specs.
- libs/backend/agent-sdk provider-session-chat-adapter and provider-session-usage-ledger passed 172 tests.
- libs/backend/rpc-handlers config-provider-session-models, provider-session-open-request and provider-session-pool passed 84 tests.
- apps/ptah-electron pi-fetch alone passed 20 tests with the public import. No real network, browser, paid inference, app start or UI tests.
- npx eslint on 39 changed files finished with 0 errors and 10 warnings (six max-lines and four test non-null assertions).
- npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json passed. The same command with tsconfig.spec.json reported only pi-lane-policy.spec.ts:62 TS2322 (PiInstruction and PiInstructionCard shape check, child lane).

- Final apps/ptah-electron run passed 358 tests in 11 suites (pi-composition, history, connection, restored-stats, inference, images, fetch, consent, command, runtime, worker). The earlier child lease failure cleared. Total across final focused suites is 614 passing tests.
- pi-connection.ts, pi-consent.ts and pi-composition.ts are free for the coordinator.
