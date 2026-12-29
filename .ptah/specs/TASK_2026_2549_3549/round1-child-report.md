# Round 1 child lane

## Outcome

Item 1 implements fresh configured-agent starts from Pi. Item 2 has tested host dispatch and live-route support; the child tools remain gated. Items 3–5 and Electron integration are assigned to the next lane. The additional typed-slash join is implemented.

## Item 1

Paths below are relative to the worktree.

- libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.ts:337 and NativeToolBridge.previewLane expose the configured-agent ID to the spawn tool and forward it to host preview.
- libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:550 resolves the permission, network, canonical folder and configured agent for the card. The card carries the selected ID, display name, provider, credential source and registry update timestamp.
- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:263 checks the relationship between the target and the configured-agent snapshot. agent-spawn-environment.service.ts:102 freezes the snapshot and :137 rejects missing, duplicate and disabled entries.
- libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:1579 pins explicit selection. namespace-builders/agent-namespace.builder.ts:722 and agent-process-manager.service.ts:619 check dispatch/admission against the approved target.
- libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:819 checks the owner, instruction, resolved folder, mode, target ID, options and live registry entry before preparing a launch. It consumes approval once and rechecks it across asynchronous preparation and at SDK query dispatch (:1054).
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts:267 refuses direct runner invocation under Pi authority. The registry uses a checked query function. Existing configured-agent resume and message restrictions remain.
- Tests changed in cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:7913, cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-anthropic-api.spec.ts:196 and vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts:454 (all under libs/backend). Coverage includes duplicate dispatch, changed target/mode/folder/instruction, configuration removal or drift, revocation, preview and argument forwarding.

## Typed-slash join

- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:263 declares the host marker. startSession (:1554) derives it from the raw top-level prompt before enrichment. launchSdkSession (:2284) forwards it only for the Pi profile. A client-supplied marker has no authority.
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts:648 covers explicit slash, plain text with a forged marker, carry-over and a non-Pi profile. At :676 child and handoff starts with slash prompts exercise the existing Pi refusal before dispatch.

## Item 2 host contracts

- libs/shared/src/lib/types/ai-provider.types.ts:180 and :232 define `readonly checkBeforeDispatch?: () => void` on in-process send and launch options. The callback belongs to the host. No RPC field supplies it.
- libs/backend/rpc-handlers/src/lib/chat/session/child-chat-session-host.adapter.ts:145 implements `startApprovedChild(input: ChildChatSessionStartInput, check: () => void): Promise<ChildChatSessionStartOutcome & { readonly accountRefusal?: ProviderAccountPortRefusal }>`. It checks before the tab announcement, then passes the callback separately to startAgentChildSession. chat-session.service.ts:2287 checks just before invoking the adapter.
- libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1285 strips the guard from stored session config. helpers/session-lifecycle/session-query-executor.service.ts:1639 wraps the actual SDK query function, including named-account bootstrap and launch. Its initialization failure handler disposes admission and removes the record. session-stream-pump.service.ts:636 checks sends after preparation, before activation or input enqueue.
- libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts:649 awaits admission on guarded first turns. codex-chat-admission.ts implements stream replay after admission. codex-chat-turn-stream.ts propagates admission failures. codex-chat-adapter-error.ts preserves the adapter-level refusal. libs/backend/codex-runtime/src/lib/codex-context.ts:1228 invokes the final host check after payer admission, before synchronous state changes and the native turn/start request. A refusal leaves the context idle. Ordinary unguarded turns keep their existing admission path.
- CodexChatAdapter.effectiveRoute(sessionId: string) at codex-chat-adapter.ts:253 returns `{ target: string; model: string; network: 'allow' | 'deny'; permission: PermissionLevel } | undefined`. The native context at codex-context.ts:364 reads the next-turn sandbox, model and permission. Restricted network means the host enforces a whole-session block. Network disclosure never grants access.
- ChildChatSessionHostAdapter.piChildRoute(owner: string, childId?: string, model?: string) at child-chat-session-host.adapter.ts:96 checks the live child. Claude SDK uses the registered provider profile, current model and permission. Its network disclosure is allow. Codex uses its live context. The optional provider-session port has signature `effectiveRoute(sessionId: string): { target: string; model?: string; network: 'allow' | 'deny'; permission: PermissionLevel } | undefined`. Conflicting routes, missing values, missing SDK provider identity and closed sessions refuse. No caller-supplied model overrides the record.
- SessionSpawnerService.previewPiChild at libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1849 produces a card. Its send path checks ownership and live route, uses require-idle, and passes checkBeforeDispatch and checked resolveContent. Queue and steer refuse. session-child-start.store.ts and session-child.registry.ts persist the start receipt and instruction digest.
- libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.ts:615 adds `previewChild(turnId: string, name: string, args: Record<string, unknown>, host: { previewPiChild(request: SessionChildStartRequest | SessionChildSendRequest): Promise<PiInstruction> }): Promise<PiInstruction>`. It validates the live caller and tool catalog, binds the caller in the host, projects start task/branch/model, and normalizes send to if-idle. Other start fields refuse until approval binds their effects.

## Remaining integration and refusals

- Fresh child starts refuse for every provider. Before a live child exists, piChildRoute returns undefined. The actual new child provider and model resolve asynchronously in chat-session.service.ts:2210; there is no resolved child launch snapshot in the synchronous preview/commit contract. Split child launch preparation from execution and pin its effective workspace, provider, model, permission and network through the final check. The parent route is never a substitute.
- The provider-session adapter at provider-session-chat-adapter.ts:229 returns a route only with a guarded live prompt. Providers without that capability refuse. The Electron provider implementation and the agreement between its disclosure and actual dispatch were not verified in this lane.
- Electron pi-tools.ts:197/:272 needs the previewChild port beside previewLane and its spawner dependency from composition. pi-gate.ts:100 needs the start/send cards. Show the approved message and “only when the child is idle.” Bind the approval lease to the parent generation and the exact child/operation. Never trust card fields from worker arguments.
- native-tool-bridge.ts:683 currently requires cards only for lane calls. Add child card classification and one-shot approval at dispatch, with the same subset of arguments accepted by preview. The send execution path must supply if-idle even when omitted in tool arguments (session-namespace.builder.ts:184 defaults to queue). Keep other profiles unchanged.
- Keep mcp-caller-policy.ts:247 gated until full bridge, route, approval and restore tests pass. Include same-ID session replacement, actual workspace drift, revoked approvals, busy-child refusal without later delivery, and unsuccessful start cleanup. Stop/close/handoff need their own operation-specific authorization; no blanket tool exposure. No live Electron end-to-end scenario was run.

## Next lane, items 3–5

- Item 3: libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:782 and :1193 deliver lane and child completion text. ProviderSessionChatAdapter.sendMessageToSession uses holdPeer at :638 for a busy parent. Keep host completion separate from approved idle-only child sends. Add a separate criterion-11 spec for idle delivery and busy-then-idle delivery to a Pi parent.
- Item 4: chat-session.service.ts:1869 refuses Pi child launches. Electron pi-connection.ts:232 loads the host consent ledger; pi-connection.spec.ts:545 checks a changed destination. Add a noninteractive host lookup for the exact saved connection and revision and recheck before launch. Missing, replaced or revoked consent must refuse without a dialog.
- Item 5: mcp-caller-policy.ts:122–132 and :227 classify the existing message-control, ack and route tools. nativeToolKind at :260 is a separate allowlist. Verify ownership and caller capability for each tool before classifying it for Pi. No caller rights were added.

## Verification

Focused Jest used each project's jest.config.ts with --runInBand --coverage=false --runTestsByPath.

- Item 1 snapshot: agent-process-manager.service.spec.ts and ptah-cli-registry-anthropic-api.spec.ts passed 479/479. The latter also passed 21/21 on its final focused rerun.
- codex-runtime: codex-context.spec.ts, 72/72.
- agent-sdk: session-query-executor.accounts.spec.ts, session-query-executor.input-channel-failure.spec.ts, codex-chat-adapter.spec.ts and session-stream-pump.service.spec.ts, 332/332.
- cli-agent-runtime: session-spawner.service.spec.ts and session-child-start.store.spec.ts, 213/213.
- vscode-lm-tools: native-tool-bridge.spec.ts, 28/28. The real catalog refusal and isolated future argument projection were tested separately.
- rpc-handlers: child-chat-session-host.adapter.spec.ts and chat-session-provider-profile.spec.ts, 104/104.
- Project-scoped tsc --noEmit --project <project>/tsconfig.spec.json passed for codex-runtime, agent-sdk, vscode-lm-tools, cli-agent-runtime and rpc-handlers. The final Codex adapter refusal-wrapper change also passed the focused agent-sdk Jest compilation and tests.
- ESLint on the 12 files changed for the final dispatch/route/bridge milestone passed with 0 errors and 13 warnings.
