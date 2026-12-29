# Child2 stage A

## 1. Guarded child starts and first review
- chat-session.service.ts and child-chat-session-host.adapter.ts share child settings preparation and check each dispatch against the child route. Preview does not create a checkout, tab or process. ACP refuses guarded starts.
- session-spawner.service.ts compares the approved instruction and releases the reservation on failure. F1 at line 1546 rolls back the created checkout on receipt failure. session-spawner.service.spec.ts exercises this and real stream and Codex sends.
- session-query-executor.service.ts, codex-chat-adapter.ts and codex-context.ts propagate actual turn values through the dispatch guard.
- F2 in cli-lane-policy-resolver.ts, agent-spawn-environment.service.ts, agent-process-manager.service.ts and ptah-cli-registry.ts binds the configured model and tier. Unknown resolution shows "agent default". Stage B now renders these fields.
- F3 known limit. The shared Claude API connection has no readable non-secret key revision. A replacement under the same identity is undetectable. No key was read or hashed.
- F4 accepted. Claude SDK send checks at queue insertion and cannot recheck later SDK consumption.
- F5 codex-chat-adapter.spec.ts:799 checks native admission forwarding and lease cleanup. The real pump and adapter tests cover refusal state and retry in session-spawner.service.spec.ts:1893.

## 2. Completion signals
- New agent-sdk/src/lib/pi-parent-completion.spec.ts:94 drives the shared ProviderSessionChatAdapter for both peer origins. Existing provider-session-chat-adapter.ts:609-655 queues host completions while busy and rejects approved idle-only sends. No production change needed.
- Focused Jest passed both cases and all 117 lane-completion-notifier.service.spec.ts tests.

## 3. Caller policy
- mcp-caller-policy.ts:271 and effective-tool-list.ts:311 expose route decisions and sender-owned cancellation to privileged Pi chats. Retry could dispatch another paid instruction without fresh approval, so the Pi schema rejects it. A chat cannot acknowledge for a lane (agent-message-control-actor.ts:32).
- native-tool-bridge.spec.ts:93 exercises host identity, forged arguments, lane-only ack and lost capability. AgentMessageCoordinator.owned at line 921 enforces sender ownership. Focused bridge and caller policy tests passed 42/42 and coordinator tests passed 58/58.

## 4. Non-interactive Pi child consent
- chat-session.service.ts:1859,1897,1949 verifies saved consent before launch and skips account admission for Pi. The host card binds source, connection, model and key, endpoint and consent revisions. session-spawner.service.ts:1912 rejects a changed binding.
- Chat review minor 5 fixed at chat-session.service.ts:2329. Pi's zero-argument callback uses resolveLiveSessionId and effectiveRoute from the provider adapter, rejecting absent or different routes and rechecking saved consent against the live session. Claude and Codex provide additional payload checks separately.
- chat-session-provider-profile.spec.ts:715 covers absent, revoked, changed and saved consent, missing and changed routes and ordinary parents. Focused suite passed 81/81.

## Stage A joins (completed in Stage B)
- The Electron consent lookup and preview, approval and idle-only delivery joins are complete. See Stage B items 1 and 5.

## Final verification
- Ptah TypeScript diagnostics for all 21 changed TypeScript files returned clean after two timeouts. `npx eslint` on the same files exited 0 with 0 errors and 16 warnings (file length, unused binding, empty function, non-null assertions and caught error causes).
- Focused checks ran sequentially with `npx jest --config libs/backend/<project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. All 19 suites and 1,623 tests passed. The spawner fixture emitted a Jest fake timer warning.
- cli-agent-runtime 873 passed in session-spawner.service.spec.ts, ptah-cli-registry-anthropic-api.spec.ts, agent-process-manager.service.spec.ts, lane-completion-notifier.service.spec.ts, agent-message-coordinator.service.spec.ts.
- rpc-handlers 346 passed in child-chat-session-host.adapter.spec.ts, chat-session-provider-profile.spec.ts, chat-session-agent-child.spec.ts, chat-session.account-binding.spec.ts, chat-session.host-routing.spec.ts, chat-session.native.spec.ts, chat-session.provider-session.spec.ts.
- agent-sdk 289 passed in codex-chat-adapter.spec.ts, session-query-executor.accounts.spec.ts, session-query-executor.input-channel-failure.spec.ts, pi-parent-completion.spec.ts.
- codex-runtime 73 passed in codex-context.spec.ts.
- vscode-lm-tools 42 passed in native-tool-bridge.spec.ts, mcp-caller-policy.spec.ts.
- Changes under libs/backend, including tests
- rpc-handlers/src/lib/chat/session/chat-session.service.ts
- rpc-handlers/src/lib/chat/session/child-chat-session-host.adapter.ts
- rpc-handlers/src/lib/chat/session/child-chat-session-host.adapter.spec.ts
- rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts
- cli-agent-runtime/src/lib/session-children/session-spawner.service.ts
- cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts
- agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts
- agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts
- agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts
- codex-runtime/src/lib/codex-context.ts
- codex-runtime/src/lib/codex-context.spec.ts
- cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts
- cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-anthropic-api.spec.ts
- cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts
- cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts
- cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts
- cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts
- agent-sdk/src/lib/pi-parent-completion.spec.ts
- vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts
- vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.ts
- vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts

## Open limits
- No live model, credential, app, build or Electron integration checks. All fixtures are local fakes. F3 and F4 limits remain as described above.
- No matching backend CLI skill was available. angular-frontend-patterns was absent and no UI was in scope.

## Stage B
1. pi-tools.ts:201,278 and pi-composition.ts:391,989 connect the host preview and normalize missing send mode to if-idle. pi-gate.ts:154 displays resolved child details and idle-only delivery, keeps the consent stamp private and checks authority on commit. Configured lane previews include the model and tier. pi-tools.spec.ts and pi-gate.spec.ts passed 81/81 before exposure.
2. native-tool-bridge.ts:373,643,716 and spec use the same strict child arguments before preview and dispatch. A per-bridge WeakMap binds the frozen host card to turn, mode, tool and normalized arguments. Even a mismatched dispatch spends the card. Focused bridge Jest passed 29/29 before exposure.
3. mcp-caller-policy.ts:247 and effective-tool-list.ts:311 expose child start, send, status, read, stop and close. Only task, branch and optional model pass for start. No handoff or bulk controls. pi-tools.ts:275 and pi-gate.ts:134 prompt separately for stop and close in ask and auto-edit. cli-lane-policy-resolver.ts:223 and session-spawner.service.ts:1899,2211,2497,2911 bind control and send to the owned registry entry. A replacement invalidates approval. Pi lookups do not follow handoff. Focused Jest passed bridge and policy 42/42, tools and gate 81/81, spawner 217/217. The first catalog check caught task linking classified as ordinary. An explicit session allowlist fixed it.
4. pi-child.spec.ts:176,224,271 uses the real resolver, gate, bridge, protocol dispatcher, session namespace, spawner and registry. vscode-lm-tools/src/index.ts:31 exports the existing namespace builder and caller lookup. The fixture uses a fake native provider, temporary folders in place of Git checkouts, and stand-ins for host infrastructure including tab closure. No real app, provider, model or Git operation ran.
- Cases cover approved and denied sends and starts, replay, worker authority fields, stale instruction, folder, permission, model, same-ID replacement, parent stop, close and generation change, busy refusal without later delivery, foreign visibility and control, and independent stop and close prompts. A failed final check leaves no live child, UI descriptor, pending start, checkout or held slot. The host retains its terminal failed-start history for diagnostics.
- I removed my extra generation check from pi-composition.ts:376 after the coordinator clarified the delayed lease rule. The gate still checks the live generation, turn and request before the effect. A delayed authorized operation survives idle release and reopen of the same chat.
- pi-prompt.spec.ts measured 1,688 OpenAI and 1,750 Anthropic tokens on the complete small-profile first POST against the 2,500 limit. All six child tools are deferred and add zero direct schemas. This uses the project token estimator with local fixtures.
- Focused checks for points 1–4 passed 184 Electron tests, 53 vscode-lm-tools tests and 217 cli-agent-runtime spawner tests.
5. The coordinator released the connection files and requested completion in this turn.
- cli-agent-runtime/src/lib/di/tokens.ts:3 and src/index.ts:74 export the typed lookup and a host-only symbol. chat-session.service.ts:732,2352 injects the lookup and marks Pi child starts for saved consent only. pi-composition.ts:464,761,1036 registers the callback and keeps that restriction on the window owner across idle release.
- pi-connection.ts:597,615 checks the selected or live grant, source, workspace for live chats, model and revisions. A child cannot create or join a consent prompt. pi-connection.spec.ts:299, pi-composition.spec.ts:468 and chat-session-provider-profile.spec.ts:732 cover the launch marker, absent consent, pending rotation, no secret reads, no dialog, and successful reuse.
- pi-tools.ts:178,220 registers WebFetch as a deferred chat tool in both profiles via pi-fetch.ts:16,121. pi-worker.spec.ts:461 checks the catalog. pi-child.spec.ts:346 checks URL and mode on the ask and auto-edit cards, denial in plan and no dispatch on decline. pi-gate.ts:29 uses ordinary operation policy. First POST counts stayed unchanged.
- pi-gate.ts:86 includes optional host-only consent and generation in the instruction contract, fixing pi-lane-policy.spec.ts:62. The fixture uses separate spending for child starts and sends. Chat2 model changes, history fitting and refusal cache remain unchanged. pi-child.spec.ts:368,399,441 checks a changed model on the card, at final delivery and at launch. The send guard reads the current adapter route again at dispatch in session-spawner.service.ts:2143,2217,2315.
- No outstanding joins. The shared Claude key revision and SDK queue limitations in F3 and F4 still apply.

### Stage B final verification
- Jest ran sequentially with the project configs, --runInBand --coverage=false --runTestsByPath. The first full run caught three WebFetch fixture expectations. I corrected the plan capability and the expected chat mode, then added a late send model-change case. The final apps/ptah-electron/src/di/pi/*.spec.ts run passed all 19 suites and 560 tests. The rpc-handlers chat-session-provider-profile.spec.ts run passed 81/81.
- npx tsc --noEmit --project for apps/ptah-electron/tsconfig.app.json and apps/ptah-electron/tsconfig.spec.json both exited 0 with zero errors.
- npx eslint on all 23 Stage B files exited 0 with zero errors and six warnings. Five max-lines warnings affect pi-composition, pi-connection, session-spawner, chat-session and native-tool-bridge. The existing non-null assertion is in session-spawner.service.ts:4545.
- No live app, model, external fetch, credential or real checkout was exercised. No UI work or new CLI skill was required.
