# B13 — Unified enrollment transaction

## Changed files

- `libs/backend/remote-machines/src/lib/machine-enrollment.ts`
- `libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts`

## Batch evidence

| Task | Evidence |
| --- | --- |
| B13.1 | `enroll` holds a per-machine single-flight guard. It parses the explicit selection with the shared schema, checks effective workspace scope, blocks pending cleanup, and preflights storage before assisted code generation and again before exchange. Assisted invokes the pinned runner with the selected canonical IDs and a 600-second TTL. Manual consumes an operator code and works without discovery for canonical selected IDs. All refreshes against the pinned inventory before exchange and again on the live exchange client. |
| B13.1 | `finalize` compares the grant worker ID with hello and the stored identity when present. It compares the returned workspace IDs as an exact set and rejects duplicates. Once validated, it journals a fresh slot, stages the secret under the effective policy, saves registry identity, and publishes the slot using `commitCredential`. Failed finalization runs local cleanup and five-second same-client self-revocation independently. It preserves the prior credential and reports the issued ID with `revoked` or `cleanup-failed`. A lost reply before finalization reports `unknown`. Outcomes and journal metadata contain no bearer or pairing code. |
| B13.2 | 34 tests pass. Cases cover both paths, single flight, exact scope and worker identity, invalid and untouched selection, operator fallback, All additions and removals before and during exchange, effective storage and revision changes, secret and registry/security commit failures, retained prior slots, local deletion failure, revoke success/failure/timeout and lost replies. Tests use real temporary registry and security stores with injected write faults, an in-memory secret provider and a live-callback test double. |

## Verification

| Check | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts` | Pass, 34 tests. Node printed a Jest config module-load warning. The initial run caught a missing required `proxyJump` fixture property, corrected before the passing run. | `.ptah/tmp/B13-jest.log`, `.ptah/tmp/B13-jest-initial.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | `.ptah/tmp/B13-tsc.log` |
| `npx eslint libs/backend/remote-machines/src/lib/machine-enrollment.ts libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts` | Pass | `.ptah/tmp/B13-eslint.log` |
| `ptah_get_diagnostics` on both changed files | Unavailable. Both calls timed out after 45 seconds without diagnostic coverage. The scoped TypeScript command passed. | `.ptah/tmp/B13-diagnostics.log` |

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Finalize through the existing exchange callback | Finalize on the exchange client or reconnect after issuance | `MachineConnection.exchange` already provides the live result and a same-client auth/revoke closure. Finalizing there lets every failure compensate before the connection closes. | The internal callback can evolve in B14/B15. |
| Publish the security journal pointer after registry metadata | Publish the slot first or prepare registry identity before publication | `MachineSecurityStore.commitCredential` atomically promotes a matching pending slot. Publishing it last preserves the prior credential across either write failure. The registry boundary returns an undo callback for a later failure. | The service can change how it persists identity behind the same boundary. |

## Handoff and residual risks

- C07 should retain one `MachineEnrollment` per service, establish the machine and security rows first, and bind `isCurrent` to the draft, endpoints, effective requirements revision and confirmed All inventory ID. Supply the pinned operator invocation when available and use the existing `connection.exchange(code, finalize)` seam. Serialize registry and security changes through the service, and return a rollback from `writeWorkerIdentity` for the same machine row.
- Use the committed `slotId` to load the credential internally after success. A failed local cleanup leaves an owned pending entry for reconciliation. Registry and journal writes each replace their own file atomically. An interruption between the writes relies on the pending journal and C07 boot reconciliation.
- B16/C16 can map the internal outcome to renderer contracts. Preserve unknown exchange outcomes and the independent local cleanup result. On `cleanup-failed`, present the issued ID in the operator command `ptah-worker grants revoke <tokenId>`. C16 owns quoting and copy feedback for the manual command and should use repeated canonical workspace flags with the same 600-second TTL.
- Service wiring, renderer mapping and live SSH validation are covered by later batches.

Token usage unavailable.
