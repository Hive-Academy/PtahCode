# B20 — Renderer data adapter, feed and view-model freeze

Implemented the six service-file changes in `libs/frontend/machines-ui/src/lib/services`. Loaded `angular-developer`, `angular-frontend-patterns` and `nx-workspace-architect` from the worktree. The renderer behavior follows design spec §§14.1, 14.2 and 14.8.

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B20.1 | `machines-api.ts` | All eleven new methods delegate through the existing request service. Profile-aware Pair, Pair via SSH and Remove use the active shared schemas and typed results. Alias-only Add and existing session, readiness and approval calls retain their entry points. Strict validation rejects unexpected credential fields before dispatch. |
| B20.2 | `machines-api.spec.ts` | Asserts one request-service call per action and the exact method and parameter objects, including draft, machine revision, workspace selection and acknowledgement. Covers manual-code isolation, rejection of extra credential fields, typed transport errors and retained session/approval calls. |
| B20.3 | `machines-feed.ts` | Validates any state notification carrying a security field against `MachinesSecurityStatePayloadSchema`. Retains delivery order, unsubscribe behavior and parsing of legacy state and session event envelopes. |
| B20.4 | `machines-feed.spec.ts` | Covers delivery where host trust, tunnel, storage and connectivity differ, unsubscribe, and rejection of malformed revision, profile, tunnel, protocol and credential-bearing pushes. Existing session cases still run. |
| B20.5 | `machines-store.ts` | Owns private writable signals, flow and revision bindings, draft rollback, pending cleanup, workspace selection, preflight, pairing/removal partial outcomes, and the independent machine states. Current grant uses the worker workspace result. Legacy session APIs remain available. |
| B20.6 | `machines-store.spec.ts` | Covers stale revisions, wrong/edited draft results, GA19 flight sharing and focus on switch/recheck, GA12 pending cleanup, GA13 verified-tunnel preservation, GA14 original-endpoint rollback and failed update blocking an old save, and cancellation during install. Also covers retired confirmation on text edits, manual enrollment binding and existing session/approval parity. |

## Frozen contract for B21–B29

Import the following renderer types from `machines-store.ts`. They are public within the machines UI library. Transport data and domain unions come from `@ptah-extension/shared`. Components call store actions. `MachinesApi` owns all request-service traffic and `MachinesFeed` owns push parsing.

| Signal or accessor | Type | Contract |
| --- | --- | --- |
| `securityFlow` | `Signal<MachineSecurityFlowViewModel \| null>` | Active Add, locked repair, Fix or editor flow. Fields are `kind`, `generation`, `machineId`, `alias`, `aliasLocked`, `draft`, `editor`, `hostKey`, `tunnel`, `workspaces`, `storage`, `pairing`, `summary`, `pending` and `error`. |
| `machineSecurity(machineId)` and `selectedMachineSecurity` | `Signal<MachineSecurityViewModel \| null>` | Saved `machine`, `revision`, `profile` and `effectiveProfile`. Independent `hostTrust` and `fingerprint`, `tunnelKey` and `cleanupOperationId`, `credentialStorage` with `protection` and `keyring`, and `connectivity` with an additional `blocked` value. Also carries `pairing` and `currentGrant`. A null grant means the worker workspace list is unknown. |
| `securityFocusIntent` | `Signal<MachineSecurityFocusIntent \| null>` | One-shot `{ machineId, generation, operationId, target }`. Targets are `storage-result`, `retry-install` and `retry-cleanup`. Call `consumeSecurityFocus(intent)` immediately before moving DOM focus. Switches, invalidation and rechecks retire the previous intent. |
| `pendingTunnelCleanup` | `Signal<ReadonlyMap<string, MachineSecurityCleanupViewModel>>` | Entries keyed by operation ID contain `alias`, `machineId` when known and the typed pending `outcome`. A saved row also exposes the durable cleanup operation ID through `machineSecurity`. |
| Existing signals and accessors | `machines`, `loading`, `error`, `connectedCount`, `machine`, `workspaces`, `sessionsByWorkspace`, `sessionView`, `pendingApprovalsByMachine`, `pendingApprovalRequestsByMachine`, `pendingApprovalCount` | Existing session, readiness, list and approval consumers can keep these bindings. Use `machineSecurity` for security-aware connectivity and grant display. |

**Flow inputs and outputs**

| Surface | View data | Actions |
| --- | --- | --- |
| Add/repair/Fix | `MachineSecurityFlowInput` is `{ kind: 'add' }` or `{ kind: 'repair' \| 'fix' \| 'editor', machineId }`. `draft` carries `draftId`, `revision`, `alias`, `profile` and the host-assigned machine ID when available. | `openSecurityFlow(input)` returns whether it opened. `prepareSecurityDraft(alias, profile)` creates or updates. A disconnected duplicate must be opened as locked repair using the existing row's ID. `saveSecurityDraft()` commits the draft and refreshes machine rows. `closeSecurityFlow()` retires the flow immediately when permitted and returns the original draft's cleanup outcome. The shell owns the prior panel, selection and Add-button focus. |
| Shared settings editor | `MachineSecurityEditorViewModel` has `saved`, `draft`, `effective` (resolved settings, explicit and weaker fields, custom flag), `changed` and `applyResult`. | Add passes the chosen profile to `prepareSecurityDraft`. Change profile uses `setSecurityProfile(profile)` and `applySecurityProfile()`. Maintain overrides through the shared profile resolver and reset helpers. |
| Host key | `hostKey` has `expectedFingerprint`, typed `observation`, typed `confirmation`, `stale` and `editorMatch` (`unchecked`, `match`, `mismatch`). An observation includes host and port. | `setExpectedFingerprint(text)`, `observeSecurityHostKey()` and `confirmSecurityHostKey()` for Add, repair and Fix. Change profile uses `checkEditorFingerprint()` for local paste comparison and `applySecurityProfile()` for host validation. Reread retires approval. |
| Tunnel and cleanup | `tunnel.installed` carries the typed verification or failure and the six probes when supplied. `tunnel.cleanup` carries the typed rollback outcome. `tunnel.skipped` carries the explicit skip. | `installSecurityTunnel(operationId?)`, `skipSecurityTunnel()`, `rollbackSecurityTunnel()` before Back, and `cleanupSecurityTunnel({ target, operationId })` for retry. Draft retry uses the owned operation. Saved-row retry uses the persisted cleanup ID and saved revision. Orphan retry uses the tracked ID with `{ machineId, orphaned: true }`. |
| Workspaces, pairing and summary | `workspaces.inventory` carries the typed inventory. `workspaces.selection` holds the requested grant. `storage` carries the three preflight decisions. `pairing` exposes typed partial outcomes and compensation. `summary` is the paired machine on success. | `loadSecurityInventory()`, `setSecurityWorkspaceSelection(selection)`, `checkSecurityStorage()` and `enroll(method, code?, acknowledgePlaintext?)`. Pairing requires a saved machine revision and the current preflight, so refresh preflight after saving a draft. Code input remains in the component until manual submission. |
| Remove | `MachinesProfileRemoveResult` preserves independent credential existence, revoke attempt, remote revocation, and cleanup where the host reports them. | `removeWithProfile(machineId, mode)` accepts `standard` or `local-only`. Use the typed outcomes for the dialog. |

Store actions returning `MachineSecurityOutcome<T>` use `{ ok: true, value }`, `{ ok: false, error }` or `{ ok: false, refused }` with `stale`, `busy` or `blocked`. Inspect `value.status` or `value.decision` for host-reported domain outcomes. The store binds work to the flow generation and operation, sends the current machine or draft reference where applicable, and rejects obsolete targets and echoed draft revisions. Storage shares the in-flight promise for the same flow generation, target and machine revision. Successful cleanup and persisted cleanup tracking can outlive the flow, while its result and focus remain scoped to the originating flow.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Keep one active security flow. | Add, repair, Fix and Change Profile are exclusive panes in the approved design. Machine-scoped details remain independently readable. Separate flow stores would require a second selection and cleanup lifecycle. | Yes, with a coordinated change to consumer bindings. |
| Apply strict schema validation to pushes with a security field. | The shared revisioned schema defines strict optional fields. The pre-profile parser stays in use for legacy notifications to retain the established session behavior. | Yes, after all senders use one strict schema. |
| Keep current grant sourced from `machines:workspaces`. | The pairing selection and inventory describe desired access. The existing worker workspace response describes the usable grant. Pairing success clears and reloads that response. | Yes, if the host later publishes an authoritative grant summary. |
| Preserve old store pairing signatures while requiring a prepared flow for valid enrollment. | The active host schemas require a machine revision and an explicit workspace selection. Inferring a grant from a machine ID would break the binding. B21–B29 use `enroll`. | Yes, when the old pane is replaced. |

## Checks

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest command | Pass, all 77 tests across three suites. | `.ptah/tmp/B20-jest.log` |
| `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` | Pass, exit 0. | `.ptah/tmp/B20-tsc.log` |
| `npx eslint` on the six changed files | Pass, zero errors and one `max-lines` warning for `machines-store.ts`. | `.ptah/tmp/B20-eslint.log` |
| Ptah diagnostics on the six changed files | Fail, eight ES target diagnostics for BigInt literals in three sibling files. The six requested files had zero diagnostics. The scoped project typecheck passed. | `.ptah/tmp/B20-diagnostics.log` |

## Residual risks

- The current host applies a new profile using an observation request bound to the proposed host-key policy. The machine observation RPC binds the saved policy, and host trust rejects mismatched policy bindings. `profile.apply` also lacks an expected-fingerprint argument for host-side proof when the new policy requires paste. The renderer retires old proof, compares an explicit fingerprint locally and surfaces the typed host outcome. A cross-contract fix for this GA10 transition was reported to the parent session.
- The host owns persistence and rollback after a lost reply. The renderer can refresh durable rows and display returned cleanup outcomes, but does not have a client-issued draft/operation ID to recover a mutation whose reply was lost before any ID was observed.
- The six-file scope contains services. Electron flows and visual checks remain downstream.
- Token usage unavailable.
