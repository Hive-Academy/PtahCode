# Machine security profiles — batch execution plan

**Task** `TASK_2026_2376_fb80`  
**Worktree** `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles`  
**Totals** 105 one-file tasks across 30 batches, including conditional verification-only file tasks.  
**Plan validation** Gate 2 APPROVED. Actual producer and consumer contracts support decomposition. B01 is `IN_PROGRESS` and ready. All other batches begin `PENDING`.

## Plan validation

| Finding | Classification | Evidence and disposition |
| --- | --- | --- |
| Workspace producer and consumer | OK | `libs/backend/worker-host/src/lib/commands/workspace.ts:9-27` returns the on-disk bare array with workspaceId, name and path. `libs/backend/worker-host/src/lib/dispatch.ts:35-106` accepts repeated workspace flags and integer seconds. `libs/backend/worker-runtime/src/lib/workspace-registry.ts:62-72` creates canonical IDs. B08/B09 preserve standalone paths/default TTL and validate controller-only input. The authenticated grant list is a separate post-pairing call. |
| Exchange, finalization and revoke | OK | `libs/worker-protocol/src/lib/methods.ts:127-154` and `libs/backend/worker-runtime/src/lib/connection.ts:297-319` provide token, tokenId and grant; hello supplies worker ID. `libs/backend/remote-machines/src/lib/machine-connection.ts:353-411` invokes its callback while the client can still auth and revoke, then closes it. `libs/backend/worker-host/src/lib/commands/remote-sessions.ts:584-598` sends the revoke response before its scheduled close. Existing service writes storage after that callback; B13–B15 move validated finalization and compensation to the live seam and cover unknown results. |
| Legacy registry and boot | OK | `libs/backend/remote-machines/src/lib/machine-registry.ts:21-42` has strict old rows with optional worker ID; `libs/backend/remote-machines/src/lib/machine-token-store.ts:2-25` uses the legacy lookup; `apps/ptah-electron/src/activation/wire-runtime.ts:340-367` already starts list/retry. B02/B14/B15/B18 cover separate corruption, missing ID, genuinely unpaired, delayed Connected, prior credential and downgrade. |
| Registry and handler event order | RISK | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:75-96` registers every shared Machines method; manifest derives the same list and the CLI spec maintains a separate exact exclusion array. B01 establishes schema contracts, B16 activates real calls with dispatch after C07, B17 aligns exact headless and manifest assertions. Schedule that activation as a single coordinator verification window. |
| SSH route and authentication | RISK | `libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:5-29` currently passes the alias and opens loopback; `libs/backend/remote-machines/src/lib/ssh-worker-commands.ts:35-69` uses ignored stdin and the alias. B05/B06/B08/B12 keep original identity for operator actions, split the stdin runner, bind the exact final key, and reject stale or unsupported paths. Tests distinguish unreachable, refusal, stale proof, changed key, incompatible worker, and unavailable operator identity. |
| Routed OpenSSH, package launch and Linux sshd behavior | ASSUMPTION | B05/B11/B12/B19 verify modern/legacy feature detection, conditional Includes, private observations, reporter path handling, supported SSH client behavior, root-owned staging and effective worker sshd isolation. Real package/sshd results stay pending until execution. Treat unsupported route, helper or port as typed outcomes and use the D3 profile behavior. |
| Protected storage | RISK | `libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:9-33` only has the generic operations and optional mode; `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:59-111` can fall back. Electron passes the adapter through `libs/backend/platform-electron/src/registration.ts:179-184`. B03–B07 verify optional adapter compatibility, backend/per-value distinction, fail-closed required writes and explicit preferred fallback. Ambiguous backend identification is unknown. |
| Graceful exit and lost reply | RISK | `apps/ptah-electron/src/activation/shutdown.ts:320-334` calls dispose without waiting for a network operation. B02/B12/B15 journal before mutation and B18/B19 verify restart recovery. A bounded graceful-exit cleanup can be interrupted; keep pending intent for confirmed cleanup. |
| UI state, focus and clipboard | OK | `libs/frontend/machines-ui/src/lib/services/machines-api.ts:21-85`, the Machines feed/store and current inline Remove are viable reuse points. Existing tab selection falls back when its active tab is disabled. B20–B30 test typed UI states, exact outcome labels, focus/single flight, keyboard, truthful copy and normal entry parity. The approved prototype is the layout reference; §14.8 governs behavior. |
| Source and config paths | OK | Checked C01–C20 modify targets and new-file absence using source-tree file searches. CopyCommand has no existing spec. `libs/backend/cli-engine/jest.config.cjs` exists and the required lane command template uses `jest.config.ts`; B17 uses the existing spec tsconfig and coordinator runs runtime assertions. Legacy `tasks.md` is absent. |

**Required edge cases** Unknown or corrupt security version, pin rotation, same-value expected-fingerprint edit, revalidated All gaining or losing entries, wrong worker, lost issued ID, keyring backend switching at write, non-default worker port, absent sudo rights, failed rollback and last-key removal are tracked in the owning batches. The manual pairing fallback still requires a verified forward; it repairs operator identity availability without weakening trust. Pending cleanup blocks pairing; a resolved failure may leave Remote/VPS advisory and Strict blocked.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Define contracts first, activate with real dispatch, then align registry evidence. | A bulk shared-first activation would register methods immediately via the current handler and expose incomplete calls. B01/B16/B17 follow the plan handoff and verified registration loop. Coordinator verifies the registry window after alignment. | Yes during implementation, before release. |
| Sequence same-project writes and checks. | Parallel leaf files may be disjoint but checks load the project under edit. Follow CLAUDE.md:59–79 and dispatch the named safe cross-project pairs only. C20 may run separately from backend work once B01 has started. | Yes, with a queued check and project isolation. |
| Run CLI exact-absence verification at the coordinator window. | The existing runner config is CJS. Use the allowed scoped spec tsconfig in B17 and the related coordinator check instead of changing config or using a lane command outside the requested form. | Yes. |
| Preserve the existing synchronous Electron shutdown call. | Adding a shutdown wait needs another production ownership target. Use the current disposal hook for bounded cleanup and make the durable journal the recovery guarantee for interruption, consistent with D19 and GA15. | Yes. Durable recovery remains required. |
| Stage the fixture under remote-machines and group related UI leaves. | C04 owns fixture files and the Nx target; keeping Docker inputs at its project root avoids shared config. C11 freezes view-model fields before independently owned UI steps, with final assembly after all dependencies. | Yes. |

## Execution and coordinator gates

- Dispatch B01 first. Dependencies below mean previously accepted batches. Pass each batch entry on its own with the generic policy. A serial label forbids concurrent edits/checks in its projects. Named safe pairs still require all dependencies, exclusive file ownership and no active checks in a project the other lane edits. C10 owns Electron composition and package registration. C07 alone owns the MachinesService/MachineConnection call sites; C11 alone owns renderer API/feed/store and parent routing.
- Each lane reports changed files, source/test evidence per task, the scoped command result, residual gaps and actual token usage. If usage cannot be obtained, record `unavailable`. The coordinator verifies on disk, runs the scoped check, and records required review, git evidence and final status. Task states are `PENDING`, `IN_PROGRESS`, `IMPLEMENTED`, `COMPLETE`, `FAILED`. Tests against a project wait for its active writer. Accept the backend and renderer as coherent phases; avoid treating intermediate coordinated wiring as releasable.
- Coordinator runs `npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>` for the changed project groups. Align B16–B18 before related RPC/host checks. Include shared, remote-machines, worker-host, platform-core, platform-electron, platform-cli, rpc-handlers, cli-engine and ptah-electron for relevant backend windows; include machines-ui, ui and the Electron renderer for relevant frontend windows. Check CI dependency validation and DI lint.
- After template batches, the coordinator runs `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. After renderer assembly, verify the Electron entry point at desktop, 760 px and 400 px against prototype lines 321–331 and 668–687, reuse audit, and design §14.8. Check keyboard/focus, approved inline Remove, scope/cleanup outcomes, approvals wrapping, readiness, and continue/stop/detach. Check listed C20 focus consumers on light, dark and glass.
- D21 requires one coordinator run before opening the PR of the opt-in `ssh-security-integration` target in `@ptah-extension/remote-machines`. Record command, result and environment. If it cannot run, explicitly record AC4/AC5/AC10 live checks as **not run** and why. Record AC12/13 live portions separately and whether a real .deb payload listing was available. Default Jest and all implementing lanes stay Docker-free.
- Review the combined shipping backend phase for logic and public API style. Review assembled renderer logic/style and independent Electron visuals once per phase. Choose an independent reviewer from a different family where available. Record the review path, any same-family limitation, and any fix batch before accepting the phase.

## Batches

### B01 — Shared profile model and RPC contracts

- **Status** `COMPLETE`. **Phase** Contracts. **Ownership** C01/C09. **Dependencies** none.
- **Shape and estimate** One CLI lane, M, 5 files across 1 project (`libs/shared`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of TypeScript/Zod public contracts and strict validation. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent public API style review at phase close.
- **Execution mode** Serial for this project/check window.
- **Contract** Preset and explicit override presence feed a single shared resolver. New machine states, revision and non-secret outcomes are schema-owned.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/task-description.md:16-26`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/design-spec.md:353-399`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts:52-73`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts:190-324`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/index.ts:1-80`

**Absolute write set and file tasks**

- **B01.1** `COMPLETE` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/machine-security-profile.ts`. Implement pure preset, override presence, validation and weaker-setting resolution. Use existing shared Zod/runtime patterns. Cover the three defaults including LAN 90-day/30-day alternatives, explicit equal values, field errors and reset. Domain imports stay platform-free. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`.
- **B01.2** `COMPLETE` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/machine-security-profile.spec.ts`. Exercise each default, invalid field, independent override/reset and Custom weakening, including All/read-write. Assert explicit equal values survive preset changes (AC1, AC8, GA8). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`.
- **B01.3** `COMPLETE` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/index.ts`. Export the profile model via the existing shared public entry point. Use established exports without introducing cyclic dependencies. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`.
- **B01.4** `COMPLETE` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts`. Define additive typed schemas and named contracts for draft, revisions, trust, tunnel/cleanup, inventory, pairing selection, storage, profile apply and remove; include independent states and typed non-secret result variants. Prepare shared contracts here and defer adding callable names and strict transition to the RPC activation slice. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`.
- **B01.5** `COMPLETE` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts`. Extend existing round-trip and invalid-input coverage for new contract shapes. Assert malformed profile/draft/selection/revision and unexpected fields reject; provisioning outcomes and pushes hold no credentials. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:46-75`.

**Scoped verification**

`npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/machine-security-profile.spec.ts libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts`

**Observable acceptance and handoff** Preset and schema assertions pass. Freeze contract data fields and compatible transition before handing downstream the shared types.

**Coordinator record** Lane f6550cc5 report reports/B01-report.md. Coordinator check: scoped Jest 41/41 pass; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared` pass. Note: rpc-machines.types.ts 777 lines > 700 warning (later cleanup). Tokens unavailable. SHA: see git log (B01 commit).

### B02 — Versioned security persistence

- **Status** `IN_PROGRESS`. **Phase** Backend. **Ownership** C02. **Dependencies** B01.
- **Shape and estimate** One CLI lane, M, 3 files across 1 project (`libs/backend/remote-machines`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B03 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Legacy registry remains strict; sibling records and pending intents survive lost replies or crashes. Absence of sibling data means legacy.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:65-72`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:108-110`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-219`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-registry.ts:18-125`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-token-store.ts:1-27`

**Absolute write set and file tasks**

- **B02.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-security-store.ts`. Follow MachineRegistry's private atomic replacement pattern for versioned sibling records keyed by machine ID. Persist pin references, credential commit slots and original endpoint/key cleanup intent before mutation. Treat corruption/unknown versions as blocked and preserve source bytes. Reconcile interrupted writes and keep pending orphan intent actionable. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:65-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:108-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-219`.
- **B02.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-security-store.spec.ts`. Test absent record versus unpaired status, atomic failure preserving old bytes, restrictive modes, isolation, unknown versions/corrupt rows and pending/committed journal reconciliation (GA12–GA15). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:65-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:108-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-219`.
- **B02.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-registry.spec.ts`. Add exact gatsby/horus/chappie rows with existing aliases and both present/absent worker IDs. Read rewritten rows with the old strict schema and assert no security fields leak. Use the current atomic-registry tests (AC9, D19). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:65-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:108-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-219`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-security-store.spec.ts libs/backend/remote-machines/src/lib/machine-registry.spec.ts`

**Observable acceptance and handoff** Old registry reader still loads all rows; injected write interruption leaves recoverable sibling state. Hand off version and per-machine journal APIs.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B03 — Protected-storage provider contract

- **Status** `PENDING`. **Phase** Backend. **Ownership** C06. **Dependencies** B01.
- **Shape and estimate** One CLI lane, M, 4 files across 2 projects (`libs/backend/platform-core`, `libs/backend/platform-electron`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B02, B05 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Provider reports current backend separately from stored representation. Required storage cannot downgrade to plaintext between preflight and write.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:70-72`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:7-34`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/testing/contracts/run-secret-storage-contract.ts:1-115`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:22-118`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-electron/src/registration.ts:177-184`

**Absolute write set and file tasks**

- **B03.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/interfaces/secret-storage.interface.ts`. Add optional backend/per-value classification and fail-closed protected-write capability through the existing port. Preserve the existing get/store/delete/onDidChange and optional storageMode behavior. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:70-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B03.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/testing/contracts/run-secret-storage-contract.ts`. Extend the shared contract to exercise both capability implementations and the absent-optional-member path with its generic storage behavior intact. Reuse existing test runner structure and fixture abstractions. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:70-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B03.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-electron/src/implementations/electron-secret-storage.ts`. Extend the existing SafeStorageApi structurally and optionally. Distinguish basic_text, ambiguous backend, plaintext markers and protected entries. A protected write rechecks and never falls through to generic plaintext storage. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:70-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B03.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-electron/src/implementations/electron-secret-storage.spec.ts`. Invoke the existing shared runner for available and fallback fixtures. Inject basic_text/unavailable/unknown, legacy plaintext and backend change at write; assert classifications and no plaintext side effect (AC7). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:70-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.

**Scoped verification**

`npx jest --config libs/backend/platform-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-electron/src/implementations/electron-secret-storage.spec.ts`

**Observable acceptance and handoff** Electron provider and shared contract pass. Publish optional capability and the protected write contract to the Machines storage slice.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B04 — Headless secret-storage parity

- **Status** `PENDING`. **Phase** Backend. **Ownership** C06. **Dependencies** B03.
- **Shape and estimate** One CLI lane, S, 1 files across 1 project (`libs/backend/platform-cli`). Estimated read 1400, write 950, framing 700 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B05 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Optional protected methods may be absent; existing generic methods and encryption behavior remain supported.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-72`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-cli/src/implementations/cli-secret-storage.spec.ts:1-87`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/testing/contracts/run-secret-storage-contract.ts:1-115`

**Absolute write set and file tasks**

- **B04.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-cli/src/implementations/cli-secret-storage.spec.ts`. Keep the current runSecretStorageContract fixture on the new assertions and explicitly cover missing protected-storage optional members if fixture metadata is needed. Keep existing AES-GCM, corruption and restart assertions. If the shared suite already exercises absence with this fixture, retain the existing file without edits and report this as a verification-only task. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-72`.

**Scoped verification**

`npx jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/cli-secret-storage.spec.ts`

**Observable acceptance and handoff** Existing CLI provider passes the updated shared contract with absent optional support. Report fixture changes or verification-only evidence.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B05 — Host trust and packaged candidate reporter

- **Status** `PENDING`. **Phase** Backend. **Ownership** C03/C10. **Dependencies** B01.
- **Shape and estimate** One CLI lane, L, 6 files across 2 projects (`libs/backend/remote-machines`, `apps/ptah-electron`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B03, B04 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Only exact final-host public bytes approved by the active generation can reach strict use. Routed observation never grants trust.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/review-gate2.md:214-221`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-alias.ts:1-70`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:5-29`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/electron-builder.yml:108-131`

**Absolute write set and file tasks**

- **B05.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-host-trust.ts`. Implement canonical, revision-bound one-use proofs and exact staged/managed pinning. Resolve direct versus routed aliases. Keep observation credential-free at the final target, preserve bastion trust, suppress alternative final trust and multiplexing, and delete temp artifacts on every outcome. For a routed client below 7.6 emit typed OpenSSH too old; manual pairing is offered only when a verified forward can still be established, and never bypasses final-host trust (D21). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B05.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-host-trust.spec.ts`. Assert typed below-7.6, 7.6–8.4 fallback, modern reporter and genuine network-error paths. Cover offer/deny, exact key swap, stale proof retirement, same text restoration, route edit, strict args, cancellation, artifact cleanup and public-only pins (AC2/3/13, GA10). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B05.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-alias.ts`. Extend bounded route resolution and maintain concrete alias suggestions and validated typed aliases. Preserve conditional Include and original operator alias semantics. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B05.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-alias.spec.ts`. Add resolved host/port/jump and rejected alias tests while keeping suggestion failure behavior. Exercise path/argument handling without live SSH. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B05.5** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs`. Implement the local Node-mode observation reporter with a private, validated operation mailbox, no trusted host records output and bounded canonical public output. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B05.6** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/electron-builder.yml`. Stage the local candidate reporter outside app.asar for supported desktop hosts through the existing extraResources pattern. Keep Linux worker resource packaging changes in the later package slice. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-host-trust.spec.ts libs/backend/remote-machines/src/lib/ssh-alias.spec.ts`

**Observable acceptance and handoff** Publish the pinned invocation context and distinct typed outcomes. Packaging root/path and Node-mode launch are asserted by the package slice and the live fixture.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B06 — SSH forwarding consumes the pinned context

- **Status** `PENDING`. **Phase** Backend. **Ownership** C03. **Dependencies** B05.
- **Shape and estimate** One CLI lane, M, 2 files across 1 project (`libs/backend/remote-machines`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B10 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Strict pinned -W and operator alias identity are distinct. The forward does not inherit host identity fallbacks.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-67`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:183-186`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:1-77`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts:89-132`

**Absolute write set and file tasks**

- **B06.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts`. Use the validated strict context and isolate the dedicated identity for the final -W path. Preserve existing Duplex, bounded stderr, cleanup and validated port semantics. Seal the production call site in C07; keep test injection viable. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-67`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:183-186`.
- **B06.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-stdio-transport.spec.ts`. Prove exact strict SSH args and exclusive forward identity with agent/fallback disabled, original route retained, valid non-default port behavior and prior close/error lifecycle (AC10, AC12/13). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-67`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:183-186`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-stdio-transport.spec.ts`

**Observable acceptance and handoff** Transport lifecycle and secure argument assertions pass. Handoff the exact typed signature to C07.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B07 — Machine credential policy and safeStorage injection

- **Status** `PENDING`. **Phase** Backend. **Ownership** C06/C10. **Dependencies** B03.
- **Shape and estimate** One CLI lane, M, 3 files across 2 projects (`libs/backend/remote-machines`, `apps/ptah-electron`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Exact legacy slot remains readable under LAN migration, while required reads/writes require confirmed protection.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-74`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-129`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-token-store.ts:1-50`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:7-34`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/platform-electron/src/registration.ts:177-184`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/bootstrap.ts:345-354`

**Absolute write set and file tasks**

- **B07.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-token-store.ts`. Maintain legacy lookup and add preflight, per-entry inspection and pending slot operations through ISecretStorage. Guard reads and writes by effective policy, require explicit acknowledgment for preferred plaintext, and keep rollback of a pending slot separate from the prior credential. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-129`.
- **B07.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-token-store.spec.ts`. Test exact legacy key, staged slot isolation and cleanup, keyring unavailable/basic_text/unknown, protection recheck, guarded read and prior credential preservation. Assert generic optional provider methods remain optional. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-129`.
- **B07.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/bootstrap.ts`. Pass the supported selected-storage-backend capability through the existing safeStorage adapter where available; ambiguous detection is unknown. Keep safeStorage injection and platform-electron registration shape compatible with test adapters. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-129`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-token-store.spec.ts`

**Observable acceptance and handoff** Fail-closed policy, exact legacy namespace and pending slots verified; coordinator covers Electron composition and classified safeStorage behavior.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B08 — Operator CLI inventory and pairing

- **Status** `PENDING`. **Phase** Backend. **Ownership** C05. **Dependencies** B05.
- **Shape and estimate** One CLI lane, M, 2 files across 1 project (`libs/backend/remote-machines`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B10 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Pre-pair list is a bare array; assisted pair is repeated canonical IDs plus 600 seconds, over the original verified operator alias.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-worker-commands.ts:14-169`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/commands/workspace.ts:1-35`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/commands/admin-handlers.ts:88-124`

**Absolute write set and file tasks**

- **B08.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-worker-commands.ts`. Use pinned original alias and its identity for status, pairing and the closed workspace list --json variant. Validate array records and uniqueness, project needed fields, enforce canonical IDs and integer 600-second TTL for pairing, keep bounded spawn and sanitized typed failures. Never substitute the forwarding key. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B08.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-worker-commands.spec.ts`. Lock full argv, repeated workspace flags, omitted/invalid args, duplicate/malformed list output and typed operator identity fallback; preserve legacy timeout/JSON sanitation coverage (AC6/12, GA1/2). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-worker-commands.spec.ts`

**Observable acceptance and handoff** Inventory and pairing argv/shape verified. Hand off inventory type and typed unavailable-operator outcome.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B09 — Worker CLI producer parity

- **Status** `PENDING`. **Phase** Backend. **Ownership** C05. **Dependencies** B08.
- **Shape and estimate** One CLI lane, S, 1 files across 1 project (`libs/backend/worker-host`). Estimated read 1400, write 950, framing 700 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B12, B13 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Standalone worker pairing still takes paths and defaults to 300 seconds; the controller narrows only its own argv.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:27-32`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-69`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/dispatch.ts:30-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/dispatch.ts:154-185`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/commands/workspace.ts:1-35`

**Absolute write set and file tasks**

- **B09.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/dispatch.spec.ts`. Assert existing workspace list --json returns a bare array of workspaceId, name and path without admin method invocation. Assert repeated workspace flags and TTL 600 map to input, standalone path acceptance and default 300 remain existing behavior. Reuse real dispatch fixtures. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:27-32`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-69`.

**Scoped verification**

`npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/dispatch.spec.ts`

**Observable acceptance and handoff** Current worker producer meets the controller contract without narrowing its standalone CLI.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B10 — Privileged helper and fault-injection tests

- **Status** `PENDING`. **Phase** Backend. **Ownership** C04. **Dependencies** B05.
- **Shape and estimate** One CLI lane, L, 4 files across 1 project (`apps/ptah-electron`). Estimated read 5600, write 7600, framing 1400 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Node process boundaries, OpenSSH and deterministic failure tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B06, B08 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** The privileged boundary accepts only its fixed schema and production paths. Failed setup keeps the key inactive and leaves exact cleanup recoverable.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-68`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/decisions.md:21-25`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/worker-host/ptah-worker:16-24`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/jest.config.ts:1-18`

**Absolute write set and file tasks**

- **B10.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/worker-host/ptah-tunnel-key`. Create the tracked executable worker entry. Use fixed production paths, package-owned absolute runtime and minimum environment. Expose install/remove/version only, with no path override or interactive sudo input. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.
- **B10.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/worker-host/tunnel-key-core.cjs`. Implement the approved dedicated-account policy and input envelope in plan lines 97–106. Validate before writes, serialize and atomically publish, validate operator/unrelated policy, and make reload plus restoration observable. Disable key enablement until verified config/reload. Exact removal retains account and drop-in; production cannot reach injected test paths or executors through user input. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.
- **B10.3** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/worker-host/tunnel-key-core.spec.ts`. Use controlled paths/executor in unit tests. Cover every S1/S3 row, including zero mutation on each malformed record or unsafe metadata, collisions/concurrency, Include/Match/account-policy drift, reload/fallback/rollback failures, crash retry, exact removal and absence of production path overrides. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.
- **B10.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/jest.config.ts`. Wire the colocated TypeScript helper spec and CJS implementation using the existing Electron Jest configuration. Keep existing spec discovery and default suite Docker-free. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:68-68`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.

**Scoped verification**

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/worker-host/tunnel-key-core.spec.ts`

**Observable acceptance and handoff** Fixture-only fault injection covers fail-closed mutation and recovery. Handoff mode, fixed entry path, version and canonical request protocol.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B11 — Worker helper package assertions

- **Status** `PENDING`. **Phase** Backend. **Ownership** C10. **Dependencies** B05, B10.
- **Shape and estimate** One CLI lane, M, 2 files across 1 project (`apps/ptah-electron`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B12, B13 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Package trust comes from root-owned .deb resources and an executable 0755 helper. Source/staging proof and built-payload evidence are separate.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:74-74`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-99`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/review-gate2.md:214-218`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/electron-builder.yml:108-131`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/electron-builder.yml:201-230`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/config/worker-host-packaging.spec.ts:70-117`

**Absolute write set and file tasks**

- **B11.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/electron-builder.yml`. Extend the existing Linux staging/resource filter and deb configuration for the helper and package-owned core with required ownership and modes. Preserve existing worker launcher/unit and the previously staged controller reporter. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:74-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-99`.
- **B11.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/config/worker-host-packaging.spec.ts`. D21: inspect actual builder config and staged source/materialized staged files for /opt/Ptah/resources/bin/ptah-tunnel-key, root ownership configuration, 0755 helper mode, secure companion/parent intent and unchanged launcher/fuses. Adjust existing exact resource assertion to include intended files. Verify staged executable mode using the accepted prior batch, using checkout-safe mode checks. Assert the reporter source/destination and role separation. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:74-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-99`.

**Scoped verification**

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/config/worker-host-packaging.spec.ts`

**Observable acceptance and handoff** Source/staging and config evidence passes for root:root and 0755 intent. Handoff residual gap to PR if a real .deb payload listing was unavailable. No package invocation in the lane.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B12 — Controller tunnel provisioning and safe sudo fallback

- **Status** `PENDING`. **Phase** Backend. **Ownership** C04. **Dependencies** B02, B06, B10.
- **Shape and estimate** One CLI lane, L, 2 files across 1 project (`libs/backend/remote-machines`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Node process boundaries, OpenSSH and deterministic failure tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B09, B11 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** One pinned operator setup session invokes fixed noninteractive operations; terminal retry uses canonical public input and requires new real probes.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/decisions.md:21-25`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-worker-commands.ts:35-81`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:5-35`

**Absolute write set and file tasks**

- **B12.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-tunnel-key.ts`. Use a separate pinned stdin-capable operator runner with fixed metadata/version preflight and bounded noninteractive helper calls. Bind staged key and exact cleanup to the journal. Verify all six capabilities with independent sessions and preserve strictly typed outcomes for port, privilege, cleanup and probe failure. D21: derive the exact user-terminal fallback solely from the same validated canonical public request and fixed verb; prove reject-before-render, and re-verify after Done. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.
- **B12.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts`. Assert one alias setup session, public-only stdin, no password solicitation, validated-only install/remove terminal commands, malformed fields unable to enter copy, typed privilege/outdated helper/unsupported port, reliable capability refusal versus transport failure, and rollback using original intent (AC4/5/12, GA12–15). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:67-69`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:209-220`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts`

**Observable acceptance and handoff** Verify typed outcomes, exact identity routing and D21 fallback construction. Handoff durable cleanup and six check state to C07/C14.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B13 — Unified enrollment transaction

- **Status** `PENDING`. **Phase** Backend. **Ownership** C08. **Dependencies** B02, B07, B08.
- **Shape and estimate** One CLI lane, L, 2 files across 1 project (`libs/backend/remote-machines`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Parallel eligible only with B09, B11 after both are ready. C20 may run alongside backend work under the coordinator rule above.
- **Contract** Host stages only after exact worker/grant checks. Same-client revoke and local staged-slot cleanup have independent outcomes.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-service.ts:197-283`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts:353-412`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/worker-protocol/src/lib/methods.ts:127-154`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-runtime/src/lib/connection.ts:297-347`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/src/lib/commands/remote-sessions.ts:584-598`

**Absolute write set and file tasks**

- **B13.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-enrollment.ts`. Build the focused helper before editing service call sites. Preflight before code generation/exchange, require explicit set, revalidate All both before exchange and in live finalization, and compare worker ID plus exact canonical grant. Stage a credential and commit its journal reference only when validated. Compensate local slot and same-client self-revoke independently, preserving a prior credential and exposing actual cleanup with ID only. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B13.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts`. Prove both paths converge, stable-ID-only manual fallback, untouched/overbroad/changed All rejection and requirement changes. Fault at secret write and registry/security commit, revoke success/failure/timeout, local cleanup failures, prior credential preserved and unknown lost-reply outcome (GA1/2/4/5/16/18). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts`

**Observable acceptance and handoff** Strict transaction cases pass. Handoff a finalize-while-client-open interface and typed no-secret outcome to C07 and renderer contracts.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B14 — Connection generation and same-client finalization

- **Status** `PENDING`. **Phase** Backend. **Ownership** C07. **Dependencies** B06, B12, B13.
- **Shape and estimate** One CLI lane, L, 3 files across 1 project (`libs/backend/remote-machines`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Authenticate on the current verified transport before publishing Connected; the exchange client remains open through finalize/revoke.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts:89-132`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts:239-424`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts:462-535`

**Absolute write set and file tasks**

- **B14.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.ts`. Capture verified transport context and connection generation. Reuse the exchange callback before its finally-close for enrollment compensation. Establish missing legacy worker identity only after authenticated hello; gate Connected on current requirements. Preserve retry, backoff, readiness and session reattach behavior, and sanitize failures. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B14.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.integration.spec.ts`. Extend existing worker client fixtures for hello, exchange, validation/revoke, close and reconnect event order. Assert no stale Connected or prior credential replacement on failure. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.
- **B14.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts`. Cover LAN auto-pin becoming explicit confirm, disposal of obsolete transport/late responses, exact-key rotation rejection, migrated missing ID and sessions retaining retry/reattach semantics (AC3/9, GA6/7/11). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-72`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:117-122`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-connection.integration.spec.ts libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts`

**Observable acceptance and handoff** Publish the finalized lifecycle and exchange seam. Type and unit compatibility for existing call sites holds until C07 service wiring.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B15 — Effective service gates and Electron DI

- **Status** `PENDING`. **Phase** Backend. **Ownership** C07/C10. **Dependencies** B02, B07, B08, B12, B13, B14.
- **Shape and estimate** One CLI lane, L, 4 files across 2 projects (`libs/backend/remote-machines`, `apps/ptah-electron`). Estimated read 5700, write 5600, framing 1400 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** One effective gate covers actions and reconnect, with explicit local-only recovery and durable pending cleanup across exits.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:91-110`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-230`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-service.ts:76-179`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-service.ts:185-437`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/di/phase-4-handlers.ts:233-248`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/shutdown.ts:318-340`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/project.json:96-115`

**Absolute write set and file tasks**

- **B15.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-service.ts`. Wire profile, storage, trust and enrollment with serialized drafts/revisions, single effective prerequisite gate and consistent cleanup. Cover Add, Fix, Retry, remove, startup migration and all remote actions, with local-readiness/local-only recovery. Publish requirement change before reconnect, preserve current grant and usable credentials, and keep a durable intent on every exit. Attempt shutdown cleanup on a bounded best-effort basis through existing disposal; persisted intent covers interruption. Keep existing caller signatures type-compatible across the registry handoff while refusing omission of explicit pairing scope before issuance. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:91-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-230`.
- **B15.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-service.spec.ts`. Extend current API/service fixtures with single-flight, stale revision events, action gating, exact identity, Remote advisory versus Strict blocking, cleanup pending and local-only removal. Cover legacy boot/rollback, old credential retention, actual attempted/confirmed revoke flags and cleanup pending after timeout or aborted shutdown. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:91-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-230`.
- **B15.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/index.ts`. Export only the new service composition dependencies needed by Electron through the public barrel. Keep C07 internal helpers private unless a public port is required. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:91-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-230`.
- **B15.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/di/phase-4-handlers.ts`. Register each new injectable or injected factory at the point of first Electron composition using the existing instance-caching factory. Pass controller root and candidate reporter runtime/path, storage and sanitized logger. Keep existing host capability and process boundaries. Use an absolute packaged resources path and a bounded, explicit development path rooted in the worktree; do not search PATH for the reporter. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:91-110`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:213-230`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machines-service.spec.ts`

**Observable acceptance and handoff** Service paths enforce effective policy before side effect; tests distinguish D3 outcomes and verify durable pending cleanup. Handoff complete service operations, revision ordering and disposal behavior.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B16 — Activate shared RPC and Electron handler dispatch

- **Status** `PENDING`. **Phase** Backend. **Ownership** C09. **Dependencies** B01, B15.
- **Shape and estimate** One CLI lane, L, 5 files across 2 projects (`libs/shared`, `libs/backend/remote-machines`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Request parsing precedes dispatch; active method registration and real handler land in the same slice. Pushes and outcomes are non-secret.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts:52-73`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts:198-324`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc.types.ts:4320-4359`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:30-183`

**Absolute write set and file tasks**

- **B16.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.ts`. Register the prepared contract schemas and method names, plus the version/revision fields on validated pushes and typed public results. Keep alias-only add and existing remote session wire methods compatible. At pairing, a missing or invalid explicit selection rejects before any issuer; if parsing tolerates old call shapes during integration, the host still rejects them. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B16.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts`. Exercise registry/schema alignment, one result per method, exact accepted fields, sanitized typed rejects and revision push validation. Keep existing request/push assertions. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B16.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/shared/src/lib/types/rpc.types.ts`. Add each new name to exhaustive RPC_METHOD_ENTRIES with matching schema/type references. Check that no unrelated method or host capability moved. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B16.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts`. Dispatch all active names to the ready C07 operations using the current validated loop. Map typed expected operation outcomes and sanitized generic errors, and keep request/run generation at the host boundary. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B16.5** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts`. Assert exact registered names, validation-before-dispatch, cleanup pending prevents pairing, trust-gated versus local-only remove and no credential exposure in request errors/results/pushes. Preserve session passthrough regression cases. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:69-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts`

**Observable acceptance and handoff** Each active method has a real service dispatch and validates its input. Publish final adapter-facing names, result discriminants and revision semantics.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B17 — Manifest and exact headless exclusions

- **Status** `PENDING`. **Phase** Backend. **Ownership** C09. **Dependencies** B16.
- **Shape and estimate** One CLI lane, M, 4 files across 2 projects (`libs/backend/rpc-handlers`, `libs/backend/cli-engine`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of TypeScript host-profile manifests, schema registries and headless RPC compatibility. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Manifest derives the shared list and headless excludes the entire capability, with exact names checked by its independent baseline.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/decisions.md:20-20`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:598-622`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/cli-engine/src/lib/rpc/expected-absent.ts:18-40`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts:42-79`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/cli-engine/tsconfig.spec.json:1-20`

**Absolute write set and file tasks**

- **B17.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts`. Preserve remoteMachines capability and its derived group membership. Register all active names through the existing shared list; keep functional manifest code if already sufficient. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`.
- **B17.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts`. Assert the exact derived group and capability gate, including Electron-on and headless-off behavior. Compare group contents against the shared registry. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`.
- **B17.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/cli-engine/src/lib/rpc/expected-absent.ts`. Keep the pre-existing remoteMachines exclusion and document or preserve that it covers the entire derived group. Headless gains no new handler. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`.
- **B17.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts`. Update independent EXPECTED_ABSENT_METHOD_NAMES with every new exact name; preserve exhaustive served/absent partition assertions. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:53-55`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:71-74`.

**Scoped verification**

`npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json`

**Observable acceptance and handoff** Typecheck the headless spec/config and hand off to coordinator for real manifest and exact CLI runtime assertions in related verification. Resume Electron surface checks after this registry group is aligned.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B18 — Electron boot, surface and reporter resolution

- **Status** `PENDING`. **Phase** Backend. **Ownership** C10. **Dependencies** B11, B15, B16, B17.
- **Shape and estimate** One CLI lane, M, 3 files across 1 project (`apps/ptah-electron`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of strict TypeScript on Node/Electron boundaries and focused regression tests. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Electron boots through existing list/retry and composition; migration authenticates and establishes identity before Connected.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:73-75`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/wire-runtime.ts:340-374`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/shutdown.ts:318-345`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/di/phase-4-handlers.ts:233-248`

**Absolute write set and file tasks**

- **B18.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/wire-runtime.ts`. Keep the current async Machines list/retry boot trigger and arrange recognition of actionable pending records and legacy migration. Resolve services only after RPC setup and preserve sanitized failures and shared-host boot ordering. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:73-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B18.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/activation/wire-runtime.boot-order.spec.ts`. Assert registration → list → verified retries/authenticated legacy ID → Connected, plus nonblocking failures, pending cleanup preservation and shutdown discipline. Where mocked, assert dispatch order and no unexpected code generation. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:73-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.
- **B18.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/apps/ptah-electron/src/di/rpc-surface.spec.ts`. Assert Electron serves exactly the new manifest methods through the real DI registration. Assert platform dependency registration, packaging reporter path handoff and no added listener at normal boot where the fixture exposes them. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:73-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:88-93`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-128`.

**Scoped verification**

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/wire-runtime.boot-order.spec.ts apps/ptah-electron/src/di/rpc-surface.spec.ts`

**Observable acceptance and handoff** Electron boot and surface pass, with actual candidate launch and paths containing spaces reserved for the fixture. Hand off Electron-first boot evidence.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B19 — Opt-in Docker sshd fixture and pre-PR evidence

- **Status** `PENDING`. **Phase** Backend. **Ownership** C04/C10. **Dependencies** B09, B11, B15, B18.
- **Shape and estimate** One CLI lane, L, 6 files across 2 projects (`libs/backend/remote-machines`, `libs/backend/worker-host`). Estimated read 5200, write 5200, framing 1400 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Node process boundaries, OpenSSH and deterministic failure tests. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent backend logic review at phase close and public API style review for changed interfaces.
- **Execution mode** Serial for this project/check window.
- **Contract** Docker is opt-in. Controlled refusal, actor separation and real worker hello are live evidence. Record skip/unavailable distinctly.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/decisions.md:21-25`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/review-gate2.md:214-221`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/jest.config.ts:1-16`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/project.json:1-20`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/docs/worker.md:40-85`

**Absolute write set and file tasks**

- **B19.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts`. Implement live controlled coverage for direct, overlay-style and routed modern/legacy SSH, changed target key, same verified setup session, six capabilities plus stream-local and identity isolation, pairing/readiness/reconnect, and cleanup/last-key retention. D21 coordinator task: run the opt-in fixture once before opening the PR and record result, or explicitly report AC4/AC5/AC10 live checks as not run plus reason. Check staged reporter resolution and Node-mode invocation with path whitespace, and distinguish direct reachability and real ProxyJump from synthetic fallback outcomes. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.
- **B19.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/test-fixtures/ssh-security/Dockerfile`. Create isolated Linux Docker sshd fixture dependencies and working root. Include a fixture worker and reachable negative forwarding targets via the approved fixture design, with no production key, system mutation or listener. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.
- **B19.3** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/test-fixtures/ssh-security/fixture-entrypoint.sh`. Set up isolated operator/unrelated test users, bastion/target keys, controlled SSH policy, fixture worker and teardown. Test auth-specific negative cases rather than relying on unreachable targets. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.
- **B19.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/project.json`. Add only the opt-in ssh-security-integration target with explicit Docker availability/skip behavior and no dependency from default test. Coordinator owns the live invocation. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.
- **B19.5** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/remote-machines/jest.config.ts`. Exclude Docker spec from default discovery; explicitly select it with the opt-in target. Verify the existing non-Docker suite still discovers its ordinary specs. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.
- **B19.6** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/backend/worker-host/docs/worker.md`. Document the .deb helper, fixed port and own-alias identity, noninteractive sudo/one-time terminal fallback, cleanup and last-key retention. Document the opt-in coordinator fixture entry and how skipped Docker evidence is reported. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:95-114`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-149`.

**Scoped verification**

`npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-host-trust.spec.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts`

**Observable acceptance and handoff** Focused check covers ordinary discovery without starting Docker. Coordinator must separately capture the live result before PR; skipped and not run are distinct from pass.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B20 — Renderer data adapter, feed and view-model freeze

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C11. **Dependencies** B16, B18.
- **Shape and estimate** One CLI lane, L, 6 files across 1 project (`libs/frontend/machines-ui`). Estimated read 4900, write 4700, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** MachinesApi owns RPC traffic; `MachinesFeed` validates wire data and `MachinesStore` owns operation generations and frozen view models.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-api.ts:21-100`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-feed.ts:20-75`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-store.ts:145-232`

**Absolute write set and file tasks**

- **B20.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-api.ts`. Map every new RPC through MachinesApi with typed results and errors. Retain existing session methods and reuse the existing request service. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B20.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-api.spec.ts`. Check exact names/params, selection and draft binding plus existing session/approval parity. Assert no bypass of the API and no credential payload. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B20.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-feed.ts`. Schema-validate security state/revisions alongside existing notifications. Preserve subscription cleanup and existing session processing. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B20.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-feed.spec.ts`. Reject malformed security pushes, keep existing session notification cases and test delivery of typed independent state. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B20.5** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-store.ts`. Own private writable signals and renderer operation/selection bindings. Export frozen inputs/output view models for Add, Fix and editor surfaces from owned files. Model alias/profile/trust/tunnel/workspaces/pairing/summary, partial outcomes, cleanup, four independent machine states and machine-specific storage single flight. Reject obsolete results and keep current grant separate. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.
- **B20.6** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts`. Assert stale revision and machine/draft suppression, single flight, general session parity, rollback on invalidation, already verified tunnel preservation, and switch/recheck focus intent without stale selection (GA12/13/14/19). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-170`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:191-203`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/services/machines-api.spec.ts libs/frontend/machines-ui/src/lib/services/machines-feed.spec.ts libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts`

**Observable acceptance and handoff** Freeze and hand off concrete input names, outputs, generational keys, API boundaries and approved view models before leaf lanes start. Keep old session signals and entry points viable.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B21 — Wizard stepper and Machines list parity

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C11. **Dependencies** B20.
- **Shape and estimate** One CLI lane, M, 5 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Search, selection and keyboard remain usable when a selected row is filtered; stepper reflects current/completed/skipped state.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:29-31`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:312-341`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:668-687`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.ts:125-234`

**Absolute write set and file tasks**

- **B21.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.ts`. Create the Machines-only stepper with existing accessible wizard patterns and prototype 11-rem side rail/wrapped narrow row. Use ordered navigation, aria-current, completed/skipped labels and usable actions. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`.
- **B21.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.spec.ts`. Test active/completed/skipped state, legal navigation and accessible ordered status. Cover reduced-motion behavior where this component owns motion. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`.
- **B21.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.ts`. Reuse list row and search; render profile/weakening metadata per frozen model while preserving state, last-seen and keyboard fallback when selected row is filtered out. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`.
- **B21.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts`. Assert one visible tabindex=0 after search hides selection, working key navigation, retained identity/last-seen/search and narrow handling (GA20). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`.
- **B21.5** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machines-page-header.component.ts`. Reuse existing header/Add action and focus hook, with responsive layout per prototype and accessible labels. Keep the current shell contract for final assembly. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-75`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-184`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts`

**Observable acceptance and handoff** Navigation, list parity and exact tabbable fallback pass. Publish stepper and header inputs/outputs to assembly.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B22 — Shared machine settings editor

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C12. **Dependencies** B20.
- **Shape and estimate** One CLI lane, M, 2 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** One editor serves Add and Change profile; equality never erases explicit overrides and current requirements are distinct from saved future settings.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:76-76`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:32-34`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:44-49`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/design-spec.md:366-383`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/services/machines-store.ts:145-232`

**Absolute write set and file tasks**

- **B22.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.ts`. Create one editor for Add step 2 and Change profile. Reuse radio cards/Recommended, setting-row, ptahSelect, disclosure, form-actions, description-list and alert. Emit Apply/Cancel/Reset, preserve explicit selection, preview required actions and display current-connection, Custom/weakening and later-enforcement labels. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:76-76`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.
- **B22.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.spec.ts`. Verify shared component in both mode contracts, override equal-value preservation, per-field reset/invalid errors, required-action preview, cancel and exact future enforcement copy (AC1/8, GA7/8/9). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:76-76`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.spec.ts`

**Observable acceptance and handoff** Both intended mounts share one editor contract. Report the adapter-neutral input/output model and UI reuse.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B23 — Host key, workspace and summary steps

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C13/C15/C17. **Dependencies** B20.
- **Shape and estimate** One CLI lane, M, 6 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Leaf steps present typed state; stale verification and undiscovered All cannot progress and summary selects only the accepted row.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:35-43`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/design-spec.md:359-399`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:312-341`

**Absolute write set and file tasks**

- **B23.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.ts`. Render endpoint/fingerprint and trust action with existing fields, alerts and CopyCommand. Distinguish stale proof, fresh mismatch and unavailable/old SSH. Disable progression until the active check meets effective policy. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.
- **B23.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.spec.ts`. Test Remote explicit confirm, Strict expected paste, LAN display, stale check retirement on edit/re-read including restoring old text, mismatch and guarded progression (GA10). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.
- **B23.3** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.ts`. Show stable selected IDs, explicit All, refresh/reconfirm and manual canonical-ID fallback. Use existing skeleton, state-panel, labels/checkboxes and form section. Keep loading/empty/unavailable/stale distinct. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.
- **B23.4** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.spec.ts`. Test untouched/empty selection, All with policy and reconfirmation after changes, stable-ID manual fallback, stale/empty rendering and exact set review (AC6, GA2/4). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.
- **B23.5** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.ts`. Render grant, effective settings, fingerprint and advisories via description-list/status, and emit Open in Machines with selected ID. Display actual independent state and saved-for-later terms. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.
- **B23.6** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.spec.ts`. Assert Open with the correct machine ID and distinguish current grant/code window/settings, including Remote advisory and future-enforcement copy. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:77-81`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:137-170`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.spec.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.spec.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.spec.ts`

**Observable acceptance and handoff** Freeze tested presentational contracts for Add/Fix; use store events for commands and validation.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B24 — Readiness and tunnel checklist extraction

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C19. **Dependencies** B20.
- **Shape and estimate** One CLI lane, M, 4 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Checklist reuse retains per-row copy and full readiness reporting; readiness retains aggregation and retry.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/parity-inventory.md:24-29`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:37-49`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.ts:133-187`

**Absolute write set and file tasks**

- **B24.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.ts`. Extract one stable-ID check-row component from readiness with state word, mark/ink, detail and per-check copy action. Keep aggregation and Retry with readiness. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B24.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.spec.ts`. Prove status text is not color-only and every fix copies its own correct command with existing copy semantics. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B24.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.ts`. Delegate per-check rows to the shared Machines component while retaining readiness wiring, full report and on-demand retry. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B24.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.spec.ts`. Preserve current readiness cases, distinct local/remote checks, per-check fix and full report, using the normal readiness entry point (GA20). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.spec.ts libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.spec.ts`

**Observable acceptance and handoff** One checklist preserves readiness behavior and publishes its typed input for tunnel/Fix.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B25 — Truthful copy feedback and safe pairing commands

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C16. **Dependencies** B20.
- **Shape and estimate** One CLI lane, M, 4 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Copy success follows actual result; POSIX command rendering uses validated values and the code window is ten minutes.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:119-122`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/design-spec.md:359-375`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:39-42`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.ts:43-85`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/utils/machine-copy.ts:1-100`

**Absolute write set and file tasks**

- **B25.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.ts`. Keep the CDK Clipboard boundary and timer teardown. Publish truthful success/failure feedback with no early Copied announcement and keep existing keyboard/copy APIs usable. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:119-122`.
- **B25.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.spec.ts`. Cover success and false/rejection timing, clear/DestroyRef, and accessible status. Use existing clipboard service injection. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:119-122`.
- **B25.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/utils/machine-copy.ts`. Build manual pairing commands with fixed arguments, repeated canonical workspace IDs and --ttl 600, safely quoted as POSIX shell arguments. Keep revoke command formatting constrained to the typed issued token ID and never include a bearer. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:119-122`.
- **B25.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/utils/machine-copy.spec.ts`. Test existing formatting, adversarial quoting/validation, explicit subset and TTL seconds, and exact sanitized worker revoke instructions (GA1/3/16). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:119-122`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.spec.ts libs/frontend/machines-ui/src/lib/utils/machine-copy.spec.ts`

**Observable acceptance and handoff** Clipboard and command regressions pass and support both Pairing and Fix.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B26 — Native tab busy interaction

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C16. **Dependencies** B20.
- **Shape and estimate** One CLI lane, S, 2 files across 1 project (`libs/frontend/ui`). Estimated read 1400, write 950, framing 700 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Any busy lock is optional and leaves the active panel selected and keyboard behavior unchanged for existing callers.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:219-220`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:39-40`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts:137-255`

**Absolute write set and file tasks**

- **B26.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts`. Use an optional additive busy lock only if required for C16 after checking existing options. Existing per-tab disabled affects active selection. A lock, if added, keeps the active panel, blocks pointer and keyboard switching, and maintains default behavior when unset. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:219-220`.
- **B26.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.spec.ts`. Exercise any added busy lock with click/arrow/Home/End and unlock while retaining existing selection/keyboard behavior. If an existing composition suffices, verify current spec and report no production edit. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:80-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:219-220`.

**Scoped verification**

`npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.spec.ts`

**Observable acceptance and handoff** Provide a documented existing or additive busy interaction contract with stable current panel and unchanged defaults.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B27 — Tunnel and pairing steps

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C14/C16. **Dependencies** B20, B24, B25, B26.
- **Shape and estimate** One CLI lane, M, 4 files across 1 project (`libs/frontend/machines-ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Tunnel checks and pairing states come from the frozen host-backed model. Busy locks action switching and cleanup blocks enrollment.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:78-80`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-155`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:37-42`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/parity-inventory.md:17-20`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.ts:100-380`

**Absolute write set and file tasks**

- **B27.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.ts`. Present six verification check rows through C19 with existing Retry/spinner/alerts, validated terminal instructions, typed unsupported cases, pending cleanup and Finish later. Use actual rollback result for the advisory/Strict gate. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:78-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-155`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B27.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.spec.ts`. Assert exact six rows, required/advisory/skipped/pending separate, retry focus, password-required instructions and Finish later behavior. Report verified only on matching successful probes. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:78-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-155`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B27.3** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.ts`. Extract manual and SSH pairing with native tabs, existing code cells/paste normalization/keyboard, truthful CopyCommand, explicit storage acknowledgment and typed stage/result outcomes. Disable method/navigation during busy; code window is ten minutes and issued token has no expiry. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:78-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-155`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.
- **B27.4** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts`. Test normalized/incomplete code, stable-ID command, overdue code feedback, unavailable operator fallback, busy keyboard/mouse, rejected overbroad grant, actual revoke and local cleanup outcomes, explicit storage warning and exact issued-ID instructions (GA1/3/5/16/18/20). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:78-80`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:139-155`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:163-169`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.spec.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts`

**Observable acceptance and handoff** Both steps consume the frozen store contract and render only actual outcomes. Hand off to Add/Fix assembly.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B28 — Machine security detail, Fix and Remove

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C18. **Dependencies** B20, B22, B23, B24, B25, B27.
- **Shape and estimate** One CLI lane, L, 4 files across 1 project (`libs/frontend/machines-ui`). Estimated read 4700, write 3800, framing 1200 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Four status dimensions and current grant are independent. Remove uses the inline alertdialog and reports actual cleanup and revoke outcomes.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:105-106`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-169`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:44-49`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:668-694`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts:150-215`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.spec.ts:1-125`

**Absolute write set and file tasks**

- **B28.1** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.ts`. Build the domain security card using surface-card, description-list and status/badges. Show independent trust, tunnel, storage and connectivity plus a separate current grant. Expose Fix/Change profile/keyring actions and exact truthful compensation outcomes. Keep operation/focus bound to originating row. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:105-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-169`.
- **B28.2** `PENDING` CREATE `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts`. Verify requirements forcing revalidation, independent status combinations, single-flight keyring focus after row switch, grant separation, exact revoke help, and deferred enforcement copy. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:105-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-169`.
- **B28.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts`. Reuse shared editor and approved Fix components in the existing detail surface. Keep existing inline role=alertdialog with labelled/described text, Cancel-first and Escape; add local-only Remove, explain retained dedicated-account policy and distinguish attempted/confirmed revocation and local credential existence. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:105-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-169`.
- **B28.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.ts`. Consume additive security state and render distinct advisories/states through current labels/glyphs. Keep readiness, offline/retry/version behavior and avoid an obsolete Connected state. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:82-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:105-106`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:155-169`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.spec.ts`

**Observable acceptance and handoff** Security and status pass. Handoff overview bindings and inline removal outcomes to C11 view integration specs.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B29 — Assemble Add, repair, and Machines entry points

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C11. **Dependencies** B20, B21, B22, B23, B27, B28.
- **Shape and estimate** One CLI lane, L, 4 files across 1 project (`libs/frontend/machines-ui`). Estimated read 5800, write 4900, framing 1400 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. High effort for coupled integration. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Serial for this project/check window.
- **Contract** Wizard and Machines keep normal entry points, focus/return paths, existing approvals and remote session actions.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-187`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:312-346`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/prototype/index.html:668-694`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:29-53`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/parity-inventory.md:12-47`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts:75-210`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/remote-session-list/remote-session-list.component.spec.ts:98-190`

**Absolute write set and file tasks**

- **B29.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.ts`. Replace in place with the approved seven-step pane and tested domain components. Keep alias suggestions and typed fallback, locked repair, skipped satisfied steps, reduced motion, heading focus and guarded navigation. Bind Back/Cancel/alias edits to rollback or tracked cleanup, repair to verified tunnel retention, and Summary to accepted selection. Use one polite announcement region with four-second clear/DestroyRef. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-187`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.
- **B29.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.spec.ts`. Exercise actual wizard wiring, rollback and stale draft guard, busy/Escape, manual/assisted entry/selections, suggestion failure, connected duplicate/disconnected reuse, repair lock and pending cleanup. Move old tests to a leaf only if normal entry behavior is still covered. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-187`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.
- **B29.3** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.ts`. Connect Add/repair/detail, Change profile, Fix and narrower list/detail routing to store. Preserve Add/cancel return, selection/focus, readiness, existing approvals and remote session entry and detach behavior. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-187`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.
- **B29.4** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts`. Test normal Electron renderer entry behavior, inline Remove cancel/focus and local-only recovery, last seen, readiness, list/search, loading/empty/failure, continue/stop/detach, existing approvals and responsive navigation (AC11 and Keep rows 14–29). Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:75-83`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:172-187`, `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:205-207`.

**Scoped verification**

`npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.spec.ts libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts libs/frontend/machines-ui/src/lib/components/remote-session-list/remote-session-list.component.spec.ts`

**Observable acceptance and handoff** Normal entry point and Keep regressions pass. Hand off to coordinator for renderer template checking and Electron desktop/narrow keyboard and screenshot review.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.

### B30 — Light focus contrast token

- **Status** `PENDING`. **Phase** Renderer. **Ownership** C20. **Dependencies** none.
- **Shape and estimate** One CLI lane, M, 2 files across 1 project (`libs/frontend/ui`). Estimated read 2800, write 2100, framing 900 tokens. Actual lane tokens pending acceptance.
- **Required skills** `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect`. Load host-listed skills. The required skills are present in the worktree. The scoped check policy governs this batch, including when a general skill suggests a build.
- **Executor and review** CLI lane capable of Angular 22 standalone components, typed Signals and focused Jest. Standard effort for the scoped write set. Fallback another eligible CLI lane with the same capability, then coordinator escalation with evidence if none is available. Independent renderer logic and visual review at phase close where applicable.
- **Execution mode** Parallel with ready backend batches after B01 starts; serialize with B26 and any other UI project writer or check.
- **Contract** Only the non-glass light focus token changes; manual Electron review verifies adjacent surfaces.
- **Lane brief** Electron first. Keep `platform-cli` and `cli-engine` working. Read the three required skills and the batch read set. Work only on the listed files, retain public entry points and obey project boundaries. Use strict typing, configured formatting and explicit boundary errors. Never pass tokens, codes, raw SSH stderr or private key material in logs or unintended RPC payloads. Keep production behavior and tests real, with no placeholder functions. Run only the one scoped command below from the worktree root, one heavy check at a time. Lanes run focused Jest, `tsc --noEmit` or ESLint only. Coordinator owns `npm run verify`, Nx, CI, live fixture, git and review. Do not run build, serve, e2e or package targets or edit this artifact. If the lane cannot run its check, report the exact reason.

**Absolute read set**

- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-129`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/reuse-audit.md:146-156`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/design-spec.md:394-401`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/tokens/ptah-tokens.css:257-259`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/tokens/ptah-tokens.css:339-360`
- `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/tokens/ptah-tokens.spec.ts:1-125`

**Absolute write set and file tasks**

- **B30.1** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/tokens/ptah-tokens.css`. Apply the approved oklch(48% 0.11 181) to the non-glass anubis-light --ptah-focus-ring-color using token cascade, retaining glass, dark and shared primary styling. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-129`.
- **B30.2** `PENDING` MODIFY `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/libs/frontend/ui/src/lib/tokens/ptah-tokens.spec.ts`. Assert 3:1 or better against base-100/200/300 and preserve shared look checks. Handoff consumers listed in plan line 129 and reuse audit lines 146–156 for rendered contrast checks, including light/dark/glass, actual adjacent colors and keyboard focus. Reference `/home/amun/ptah-extension/.claude-worktrees/machine-security-profiles/.ptah/specs/TASK_2026_2376_fb80/implementation-plan.md:124-129`.

**Scoped verification**

`npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/tokens/ptah-tokens.spec.ts`

**Observable acceptance and handoff** Contrast assertions pass. Coordinator checks listed rendered surfaces and approval/code wrapping in Electron.

**Coordinator record** Scoped result pending. Evidence, review path, accepted SHA and actual tokens pending.
