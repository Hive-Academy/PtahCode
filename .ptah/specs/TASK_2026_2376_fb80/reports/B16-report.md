# B16 — Activate shared RPC and Electron handler dispatch

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B16.1 | `libs/shared/src/lib/types/rpc/rpc-machines.types.ts` | Activates strict profile-aware inputs, the typed result unions and revisioned state. Alias-only Add and the session wire contracts remain compatible. Pairing requires a machine revision and an explicit nonempty, unique set of canonical workspace IDs. |
| B16.2 | `libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` | Checks global method order, schema alignment, allowed request fields, secret-field rejection, public pairing and removal results, and state push version and revision validation. |
| B16.3 | `libs/shared/src/lib/types/rpc.types.ts` | Adds the 11 names to the exhaustive entries in shared registry order. The existing entries retain their order and the remote machine capability remains the owner. |
| B16.4 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts` | Validates every request before dispatch. Projects the host's observation, six provisioner checks, cleanup and enrollment compensation into public results. On confirmed revocation failure it exposes the public token ID only. Unclassified failures return fixed error text and log a fixed message. |
| B16.5 | `libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts` | Runs a real registered callback for all 28 names with exact request/result fixtures. Checks missing and invalid selection, cleanup-gated pairing, failed revocation after a stale enrollment, trust-gated and local-only removal, private-field omission, and exact session passthrough arguments. |

## D25 service additions

| File | Evidence |
| --- | --- |
| `libs/backend/remote-machines/src/lib/machines-service.ts` | Validates live machine revision or current draft ownership and exact cleanup operation inside the serialized mutation. Rejects live, stale and foreign targets from the orphaned cleanup branch. Preflights the current draft profile and reads credential protection metadata through the provider. Publishes validated public security state while guarding async reads by revision and publication order. Exposes typed gate and removal failures, including the actual pending cleanup result. Keeps the revision increasing when a failed removal retires and recreates the runtime. |
| `libs/backend/remote-machines/src/lib/machines-service.spec.ts` | Preserves all 37 baseline behaviors and adds six cases for live and draft cleanup binding, retained orphan cleanup, effective draft storage policy, validated security pushes, and typed gate/removal failures with revision rollover. |

## Adapter handoff

New names in registry order.

- `machines:draft.create`
- `machines:draft.update`
- `machines:draft.cancel`
- `machines:draft.save`
- `machines:hostKey.observe`
- `machines:hostKey.confirm`
- `machines:tunnel.install`
- `machines:tunnel.cleanup`
- `machines:inventory`
- `machines:storage.preflight`
- `machines:profile.apply`

- Draft create and update return a draft with its current revision. Draft save returns `saved`, `stale` or `cleanup-pending`. Draft cancel and tunnel cleanup return `not-needed`, `removed` or `pending` with the actual operation ID and a host-generated terminal fallback when applicable.
- Host-key observe returns `observed` or `failed`. Confirm returns `verified`, `pending-first-connect` or `failed`. Failures use closed reason values. Tunnel install returns `verified` with the operation ID and six probe results, or `failed` with a reason and cleanup outcome. Supply the existing operation ID to confirm after the manual terminal step.
- Inventory returns `available`, `unavailable` or `stale` with the draft reference. Preflight returns `allowed`, `acknowledgement-required` or `blocked` under `decision` with keyring availability and stored credential protection. Profile apply returns `applied`, `stale`, `trust-required` or `cleanup-pending`.
- Pairing returns `paired`, `rejected-grant`, `inventory-changed`, `commit-failed`, `exchange-unknown`, `stale`, or a typed pre-issuance rejection (`trust-required`, `cleanup-pending`, `storage-blocked`, `tunnel-required`, `code-rejected`, `operator-unavailable`, `worker-unreachable`, `incompatible-worker`, `acknowledgement-required`, `busy`, `invalid-selection`). Compensation is carried when available, including on a stale post-issuance result. The public `tokenId` is present only for confirmed revocation failure.
- Remove takes `standard` or `local-only` with the current machine revision. Outcomes are `removed`, `cleanup-pending`, `stale`, `trust-required` or `local-delete-failed`. Successful removal reports credential existence, attempted and confirmed revocation, and tunnel cleanup independently. A lost revocation reply is `unknown`.
- Use `machine.security.revision` for saved-machine actions and the draft revision for draft actions. The host allocates draft, inventory, observation and new tunnel-operation IDs. State pushes carry the security revision and validate protocol ranges where versions are present. Provider values `protected`, `plaintext`, `unknown` and `missing` map to `keyring`, `plaintext`, `unknown` and `none`. A retained tunnel cleanup exposes its operation ID. After explicit local-only removal, use `{ machineId, orphaned: true }` and the exact retained operation ID to retry cleanup.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Register domain actions as `machines:<domain>.<action>` and keep inventory as a single resource name. | Existing session methods already group actions with dots. The shared declarations and dispatcher use the same names, provided to the B17 coordinator. | Yes, through a coordinated shared and renderer contract update. |
| Require the prepared pairing selection and revision at the boundary. | The batch permits temporarily accepting legacy shapes if still rejected by the host. Strict parsing closes that route before service dispatch. | Yes, through coordinated schema and handler changes that preserve the issuer gate. |
| Use the retained journal entry to bind orphan cleanup. | A removed row has no live revision. The orphan target requires proof of row absence and an exact durable operation under the machine ID before attempting pinned cleanup. | Yes, with an alternative durable ownership contract. |
| Report the six actual tunnel checks. | D24 and the design require six live probes. Stream-local policy is checked separately by the helper. No additional probe result is synthesized. | Yes, if the provisioner is extended with another real check. |

## Verification

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest command for `machines-rpc.handlers.spec.ts` | Pass, 16 tests | `.ptah/tmp/B16-handlers-jest.log` |
| Focused Jest for `machines-service.spec.ts` | Pass, 43 tests | `.ptah/tmp/B16-service-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | `.ptah/tmp/B16-remote-tsc.log` |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Pass | `.ptah/tmp/B16-shared-tsc.log` |
| `npx eslint` for all seven changed TypeScript files | Pass, zero errors and five warnings | `.ptah/tmp/B16-eslint.log` |
| Scoped Ptah diagnostics | Unavailable, the compiler exceeded its 1,024 MB limit and left seven files unchecked. Both scoped native typechecks passed. | `.ptah/tmp/B16-diagnostics.log` |

Loaded the worktree copies of `angular-developer`, `angular-frontend-patterns` and `nx-workspace-architect`. The batch's focused verification rules governed checks.

## Residual risks

- B17 owns host-profile and headless exact-name verification. Renderer callers still need the profile-aware request and result adapter.
- The shared Jest specification was edited and linted. The scoped Jest commands exercised the same active schema table through the handler and service. The standalone shared Jest command was outside this lane's authorized checks.
- Jest emitted its config module-loading warning and executed both suites. ESLint reported three file-size warnings and two pre-existing unused imports in `rpc.types.ts`.
- Live OpenSSH, the packaged Electron path and real platform credential protection were outside this lane's scoped checks.
- Token usage unavailable.
