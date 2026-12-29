# Batch 2C — Pi delegation

The lane manager now takes Pi authority from a host call context. The model supplies an explicit proposal for a fresh CLI lane. The host previews its supported mode, network and canonical folder. PiGate owns confirmation. Launch validates the immutable card against the adapter options and refuses a changed target or a resume that would become a fresh launch. Messages retain the gate check through queued continuation. Legacy callers still use the existing settings, parent ceiling and auto-edit raise.

## Files changed

- `libs/backend/cli-agent-runtime/src/index.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts`

## Coordinator interfaces

Import `PiLaneCall` and `PiInstruction` from `@ptah-extension/cli-agent-runtime`. `PiLaneCall` is the sole host call context. The Electron spec checks both directions of assignment and the key sets against PiGate’s `PiInstructionCard`. A host-issued spawn ticket retains the original asynchronous context after dispatch returns. Namespace routing and the manager restore that context, and the adapter commit checks the same frozen card and current Gate authority.

- `AgentSpawnEnvironment.withPiCall<T>(context: PiLaneCall, dispatch: () => T): T`. The structural context is `{ ownerId: string, chatMode: PiMode, card?: PiInstruction, check: () => void }`. The card matches `PiInstructionCard`. A missing card permits scoped reads. The host supplies the authenticated session ID and PiGate's revision/turn check. Batch 2A's native bridge uses the parameter type directly. The resolver and context types live in `cli-lane-policy-resolver.ts`. No lane schema carries this authority.
- `AgentProcessManager.previewPiLane(owner, {action, targetId?, cli?, folder?, instruction, permission?, network?}): PiInstruction` covers spawn, resume and message. It uses the live adapter manifest and the owned record for existing targets. The Bridge must pass the same resolved arguments after confirmation. The Pi message path uses the manager's receipt so a durable envelope retry cannot discard the per-call check.
- `SessionSpawnerService.previewPiChild(request: SessionChildStartRequest | SessionChildSendRequest): Promise<PiInstruction>` resolves the host route and caller's permission. The local `PiChildHost` interface extends the shared child host structurally. Its route lookup `piChildRoute(owner, childId?, model?)` returns `{target, network, model?}`. Its `startApprovedChild(input, check)` and `sendApprovedChild(target, message, mode, origin, check)` must invoke the supplied check at the actual provider or delayed-delivery commit. The route identity must identify the resolved provider and model. A missing guarded port refuses the instruction.

## Child sessions under decision 28

Pi child sessions remain refused in this batch. The Bridge hides the child-session tools. For supported CLI and ACP targets it uses `previewPiLane` to prepare the Gate card. A later shared-host integration needs these methods:

| Host method | Required check |
| --- | --- |
| `piChildRoute(owner, childId?, model?)` | Resolve the authenticated owner’s actual provider, model and network. For an existing child, verify its current ID and ownership. Return no route when policy is unknown. |
| `startApprovedChild(input, check)` | Call `check()` immediately before the provider start, including after any queue wait. Revalidate the approved folder, target, instruction, effective permission, network, and parent. A failed check prevents the start. |
| `sendApprovedChild(target, message, mode, origin, check)` | Check at admission and again before actual delivery. Verify the same owned, live child, full message, route, folder, permission and network. Refuse a changed or replaced child. |

## Configured registry lanes

**Outcome: actionable refusal.** A configured agent starts in `PtahCliRegistry.spawnAgent`, outside the permitted files. `listAgents()` identifies a configured entry and its provider. The registry resolves the effective model from the override, selected model, tier and credential, builds the proxy environment, resolves capability policy, and awaits SDK option assembly. The namespace receives the handle only after the SDK start. A check before calling the registry cannot attest these final values. The refusal directs Pi to use a `cli` lane from `ptah_agent_list` without a `ptahCliId`. The manager preview accepts an optional `ptahCliId` so the Bridge can forward the routed ID and present this refusal before prompting. Non-Pi configured spawns still enter the registry.

The existing `checkResumeOwner()` hook at the end of `PtahCliRegistry.spawnAgent` takes no arguments. It cannot compare the effective provider/model or the assembled SDK options captured inside the registry. Checking `effectivePolicy` on the returned handle is too late.

Changes required to enable this route:

1. In `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`, extract the target resolution from `PtahCliRegistry.spawnAgent` into a shared read-only preview/launch path. Bind the configured ID, enabled state, provider ID, effective model, canonical cwd, supported permission/network pair, parent and existing session ID. Detect configuration changes while asynchronous setup is pending. Keep credentials private. Validate prior to proxy setup and again using the actual SDK options at start. Clean up the prepared proxy on refusal.
2. In `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts`, the configured path calls `ClaudeSdkLaneRunner.run`, which invokes `queryFn`. Bind the registry’s final comparison and PiGate check immediately before that call, either through a guarded query function supplied by the registry or a guarded runner port. Refusal must leave the query unstarted.
3. In `libs/backend/vscode-lm-tools/src/lib/code-execution/{namespace-builders/agent-namespace.builder.ts,ptah-api-builder.service.ts}`, extend the local `PtahCliRegistryLike` interfaces for trusted preview and guarded start. In the namespace’s `executeNamespaceSpawn`, preserve the preview through `prepareSdkHandleSpawn`, refuse a fresh fallback on resume, and pass the guarded start to the registry. Attach the verified tuple to the manager receipt at `spawnFromSdkHandle`.
4. Extend `AgentProcessManager.previewPiLane` in `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` to use this registry preview and verify that same receipt for resume and messaging. Have the Bridge display configured ID, provider and resolved model in the card’s target and pass the frozen preview to execution. Keep the current refusal until these checks reach the SDK boundary.

## Integration still required

The shared child-session host is outside this batch's write set. Production Pi child-session starts and sends require the three guarded ports above. The service attaches the approved card to pending and live child records. The startup store's existing schema projects out that extra field on disk. Coordinator work is required to retain and restore the approved policy with the durable receipt. CLI receipts use the existing lane record fields. Pi refuses configured registry targets addressed by `ptahCliId`, whose separate launch path lacks an equivalent guarded adapter contract.

This batch exercised direct adapter and session-host test doubles. Packaged Electron, a live ACP connection, production preview-to-Gate composition, and end-to-end completion signals remain unverified. The native-tool catalog and initial request budget are separate Bridge work.

Pi immediate messages can use a supported steer. An interrupt that would discard a partial turn is refused because the interrupt path has no commit-time guard. Queued delivery revalidates the actual text as well as the target.

## Focused verification

The changed-file `ptah_get_diagnostics` request and its retry each returned nine files unchecked after the 45-second compiler wait. The focused Jest commands below compiled their test inputs.

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` passed (18 tests).
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` exited 0 with no warnings.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` passed (766 tests).
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts` passed (151 tests).
- `npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts libs/backend/cli-agent-runtime/src/index.ts` exited 0 with seven warnings.
- `npx prettier --write apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` exited 0.

The Codex and Copilot ACP manager cases launch an approved read-only lane from a delayed ticket, deliver the approved message as a queued continuation, resume the recorded session with its exact policy, and refuse a fresh fallback. Replacing the adapter during launch preparation prevents either adapter from starting. Separate cases cover a revoked queued ticket and policy drift before queued message delivery. The Electron cases cover the four chat modes, one Gate prompt per instruction, the legacy raise, forged arguments and individual tuple mismatches. All lane and provider operations used test doubles.
