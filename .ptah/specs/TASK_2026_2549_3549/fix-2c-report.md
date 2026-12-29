# Batch 2C review fixes and Gate handoff

All eight findings were confirmed in the supplied worktree and changed. No finding was disputed. References below use the final formatted files unless marked “before”.

## Files changed

- `libs/backend/cli-agent-runtime/src/index.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-gate.ts`
- `apps/ptah-electron/src/di/pi/pi-gate.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts`

There were no changes to the plan beyond the requested contract updates. The requested Prettier runs formatted entire files, including previously unformatted sections. No changes were made to dispatcher, bridge, worker, tools, child-session or composition code.

## Findings and evidence

- **S1 changed.** Before, `agent-process-manager.service.ts:519,553,1101,1165` mixed real paths with raw workspace paths and discarded the recorded resume folder. Preview and the live owner check now pin the record folder. Both namespace and manager use it for omitted resume folders. The starting record and adapter get the canonical card path. See `agent-process-manager.service.ts:561,623,647,1045,1304,1391` and `agent-namespace.builder.ts:800,1134,1265`. Test “pins an omitted folder through a symlink and resumes in an allowed sibling worktree” in `agent-process-manager.service.spec.ts:7708` creates a real temporary symlink and uses the harness's mocked asynchronous realpath for scope validation.
- **S2 changed.** Before, `agent-spawn-environment.service.ts:143` rejected only approval fields, and `agent-namespace.builder.ts:1065` forwarded unapproved choices. The runtime option type and Gate schema agree, including readonly arrays. Preview snapshots the supplied values. Dispatch copies and freezes the options and both lists. Host choices fail with a short field-specific refusal, including explicit false. Undefined dispatcher fields count as absent. See `cli-lane-policy-resolver.ts:212`, `pi-gate.ts:87`, `agent-spawn-environment.service.ts:91,169,194,199,264`, `agent-namespace.builder.ts:658,794,1245`, `agent-process-manager.service.ts:605,619,1333,1397`. Admission, post-memory admission and final launch check all requests. Adapter checks compare explicit model and effort, role name, files, deliverables and task folder. Tier and timeout are manager inputs. Host-selected defaults remain host policy when omitted. Tests “launches with the approved model, role, files and deliverables and rejects drift” in `agent-process-manager.service.spec.ts:7630`, “rejects host choice %s only for Pi” and “exposes the Gate card and call context through the runtime package” in `pi-lane-policy.spec.ts:266,56`.
- **M4 changed.** Before, `pi-gate.ts:150` required a live turn and signal even for a delayed effect. `agent-process-manager.service.ts:3521` retained that same check. The Gate now gives execute a separate lease, bound to the original authority and card. The call switches to it after successful dispatch return, with check as the fallback. See `pi-gate.ts:47,144,263`, `agent-spawn-environment.service.ts:91,126`, `agent-process-manager.service.ts:1099,1103,1162,3928`. A replied start reports failed and lastError. A rejected queued message uses the router’s terminal turn-input-unsupported classification so it preserves the safe reason as lastError. Tests “switches from check to lease during the memory wait” and “checks the lease for a queued start and message after %s” in `agent-process-manager.service.spec.ts:7793,7832`, “checks a delayed lane lease after worker release: %s” and “fails closed without a lease authority and rejects extra lane options” in `pi-gate.spec.ts:78,127`.
- **M1 changed.** Before, only runSdk exited the Pi store. Done handlers and watchdogs were registered later under that store. Watchdogs, memory wait, failure, SDK tracking and message routing now run outside the store, including continuation registration and lane events. See `agent-process-manager.service.ts:1059,1100,1111,1130,1412,2232,3944`. The symlink test at `agent-process-manager.service.spec.ts:7708` also asserts both spawned and exited listeners see no Pi call.
- **M2 changed.** Before, realpathSync at preview and comparison exposed filesystem paths. `agent-spawn-environment.service.ts:78,158,843` gives Pi a fixed PiLaneFolderError, including async scope resolution failures. Test “reports a missing Pi folder without its path” in `agent-process-manager.service.spec.ts:7778`.
- **M3 changed.** Before, the fresh fallback was checked only after preflight. Preview awaits the same resume gate and launch checks it again. A fresh decision says a new spawn is needed. See `agent-process-manager.service.ts:597,1691,1751`. Test “starts, messages and resumes an approved %s lane” in `agent-process-manager.service.spec.ts:7916` exercises preview refusal and a changed launch decision for Codex and Copilot.
- **Minor 1 changed.** Before, AsyncLocalStorage.snapshot captured unrelated stores. `agent-spawn-environment.service.ts:116,126` retains only the original frozen Pi call by ticket identity. Test “restores only the Pi call and checks the lease after dispatch returns” in `agent-spawn-environment.service.spec.ts:167`.
- **Minor 2 changed.** Before, admission could throw before the namespace catch. `agent-namespace.builder.ts:1277,1281` now fails that ticket immediately. Test “fails the starting ticket if the Pi admission context has expired” in `agent-namespace.builder.spec.ts:815`.

## Contracts and integration

The coordinator accepted the signatures below. A follow-up lane owns the bridge changes. Batch 2D owns the Gate state port. The bridge passes the eight `PiLaneOptions` fields at the top level of the asynchronous `previewPiLane` request. The resulting card holds them in a frozen `options` object and supplies the canonical `folder` for launch. The third argument to `execute` is `lease`. The fourth argument to `PiGate` is `laneState`.

`libs/backend/cli-agent-runtime/src/index.ts:7–19` exports AgentSpawnEnvironment, PiLaneFolderError, PiInstruction, PiLaneCall and PiLaneOptions. The existing PiInstruction fields are unchanged. Both PiInstruction and PiInstructionCard add optional options. Lane previews always populate it.

```ts
interface PiLaneOptions {
  readonly model?: string
  readonly modelTier?: 'opus' | 'sonnet' | 'haiku'
  readonly effort?: string
  readonly role?: string
  readonly files?: readonly string[]
  readonly deliverables?: readonly string[]
  readonly taskFolder?: string
  readonly timeout?: number
}
interface PiLaneCall {
  readonly ownerId: string
  readonly chatMode: PiMode
  readonly card?: PiInstruction
  readonly check: () => void
  readonly lease?: () => void
}
AgentSpawnEnvironment.withPiCall<T>(context: PiLaneCall, dispatch: () => T): T
AgentSpawnEnvironment.rejectPiHostChoices(request: object, enriched?: boolean): void
AgentProcessManager.previewPiLane(owner: string, request: PiLaneOptions & {
  action: 'spawn' | 'resume' | 'message'
  targetId?: string
  cli?: CliType
  ptahCliId?: string
  folder?: string
  instruction: string
  permission?: EffectiveLanePolicy['permission']
  network?: EffectiveLanePolicy['network']
}): Promise<PiInstruction>
PiPreparedOperation<T>.execute(check: () => void, signal: AbortSignal, lease?: () => void): Promise<T>
type PiLaneLeaseState = 'valid' | 'stopped' | 'closed' | 'disabled' |
  'mode-changed' | 'capability-changed' | 'revoked'
new PiGate(current: () => PiGateAuthority | undefined, lifetime: AbortSignal,
  approvals: ProviderApprovalSink | undefined,
  laneState?: (approved: Readonly<PiGateAuthority>) => PiLaneLeaseState)
```

**Bridge and pi-tools.** Reject raw model host choices before schema stripping with `AgentSpawnEnvironment.rejectPiHostChoices(args)`. Only trusted manager enrichment may use the second flag. Forward the eight options at preview top level. Await previewLane and previewPiLane before spreading the card. Send the same values and canonical card.folder to dispatch. Preserve the authenticated owner and chat mode. Pass Gate's third execute argument through bridge.call to withPiCall as lease, unchanged. Keep the turn abort and bridge validation on check only. Never take lease or approval from worker input. Gate always supplies the third argument. The optional declaration keeps direct non-lane two-argument callers working.

At final inspection `pi-tools.ts:279,296–303` awaited preview and passed lease through the bridge. The dispatcher drops synthesized routingSource and route on Pi calls (`protocol-dispatcher.ts:1621–1623`). Two issues outside this write set were sent to the coordinator. `native-tool-bridge.ts:462–463` replaces the field-specific refusal with a generic host message. The bridge owner should preserve the fixed field-specific text for the user. `native-tool-bridge.ts:210–247,554` applies a root-only check to the approved card folder. That can still prevent S1 through the bridge for an owned resume in an allowed sibling worktree or a canonical folder under a symlinked workspace. The bridge owner needs to distinguish trusted, manager-validated record folders from raw worker paths while maintaining scope checks.

**Batch 2D.** Supply the fourth argument from trusted chat and original-turn lifecycle records. Compare the frozen session, thread, original turn and policy epoch, including mode and capability. Remember stop, close, disable and policy changes even across changes back. A normally completed turn, later turn or idle worker release alone leaves the lease valid. Worker generation is for identifying the original turn, not a requirement for a live worker. Return revoked for unknown or invalid state. An absent port refuses delayed Gate leases. Keep child tools hidden under decision 28.

## Verification log

Ran these commands serially in the worktree. The final focused Jest runs passed 1,022 tests in seven suites. The two backend Jest configs emitted a Node ES module loading warning and ran successfully.

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` — First run exited 1 with 770 passing and three missing receipt reasons. Fixed the typed continuation refusal. Next run exited 0 with 774 passing. Both runs after adding memory wait coverage exited 0 with 775 passing.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts` — All three runs exited 0 with 152 passing.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` — All three runs exited 0 with 95 passing.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — All three runs exited 0.
- `npx prettier --write libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts apps/ptah-electron/src/di/pi/pi-gate.ts apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` — Exited 0.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts apps/ptah-electron/src/di/pi/pi-gate.ts apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts` — Exited 0 with six warnings. Replaced the memory queue any cast with its narrow optional boolean type.
- `npx prettier --write libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts apps/ptah-electron/src/di/pi/pi-gate.ts apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts libs/backend/cli-agent-runtime/src/index.ts` — Exited 0.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts apps/ptah-electron/src/di/pi/pi-gate.ts apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts libs/backend/cli-agent-runtime/src/index.ts` — Exited 0, zero errors and five warnings. Three large files, one empty function in the existing spawn lock and one preserve-caught-error warning in the non-Pi working directory branch.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — Exited 0.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — First run exited 2 with TS2554 in pi-tools.spec.ts:109,180 and TS2740 in native-tool-bridge.ts:474,487. The optional execute parameter fixed TS2554. Rerun exited 2 with only the two bridge errors. Final run after parallel bridge edits exited 0.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` — First run exited 2 with TS2740 in native-tool-bridge.ts:474,487. Second run exited 2 with the same errors and TS2554 and TS2339 in native-tool-bridge.spec.ts:396,537. Final run after parallel bridge edits exited 0.

Ptah diagnostics on the original ten changed files timed out, then reported the shared diagnostics worker terminated. The direct focused TypeScript commands above provided the compiler evidence. The bridge mismatch was relayed to the coordinator.

## Limits

No end-to-end dispatch with the parallel bridge or 2D lease authority, live provider, real CLI or ACP process, renderer approval view, production worker eviction, cross-platform check or workspace-wide verification. The lease tests use a scripted lifecycle and actual Gate checks separately from the manager’s simulated queues. Failure reasons were checked at the manager status and receipt boundaries. No Git operations or baseline checkout. Non-Pi compatibility evidence comes from the focused suites and branch inspection. There was no separate execution against 52816ec6a2.
