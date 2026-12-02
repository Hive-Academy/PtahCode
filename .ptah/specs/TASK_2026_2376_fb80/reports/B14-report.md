# B14 — Connection generation and same-client finalization

## Changed files

- `libs/backend/remote-machines/src/lib/machine-connection.ts`
- `libs/backend/remote-machines/src/lib/machine-connection.integration.spec.ts`
- `libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts`

## Batch evidence

| Task | Evidence |
| --- | --- |
| B14.1 | `setRequirements` invalidates the active generation and cancels backoff before preparing a fresh, pinned SSH invocation and forwarding identity. Each attempt owns its client, stream and abort signal. Connected requires current hello, token auth, matching worker and grant identities, migration persistence when needed, and session reattachment. Retired generations cannot publish Connected, dispatch events, update saved cursors or process a rejection against the current credential. Lifecycle errors omit raw transport causes and worker-supplied messages. |
| B14.1 | `exchange(code, validate)` keeps the same client open through validation and self-revocation. A requirements change during finalization invalidates publication immediately and lets the active finalizer compensate before closing. Revocation authenticates with the issued credential. Closing the exchange leaves the previous local credential in place. A reply arriving after the exchange was retired is ignored. |
| B14.2 | The integration suite uses the real worker connection, pairing window and token store over a Duplex. It observes hello → pair.exchange → validation → auth → token.revokeSelf → client close → fresh hello and auth. A requirements edit during validation cannot produce a stale Connected event. The issued token is revoked and the original credential still authenticates with its original workspace grant. |
| B14.3 | Regression cases cover LAN auto-pin rejection under the Remote confirmation policy, explicit confirmation and reconnect, exact-pin lookup after key rotation, transport destruction, stale verification and auth, late exchange replies and session replay from the last confirmed cursor. The migration case proves that auth failure retains the existing token, backoff retries with that token, and successful auth plus identity persistence precede Connected. Existing jitter, protocol mismatch and reattach cases also pass. |

## Verification

| Check | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machine-connection.integration.spec.ts libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts` | Pass. 29 tests across two suites. Node emitted a Jest config module-load warning. Earlier runs caught fixture issues with the revoke handler and exact pin replacement, corrected before the passing run. | `.ptah/tmp/B14-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | `.ptah/tmp/B14-tsc.log` |
| `npx eslint` on the three changed files | Pass | `.ptah/tmp/B14-eslint.log` |
| `ptah_get_diagnostics` on the three changed files | Unavailable. Both calls timed out at 45 seconds and reported all three files unchecked. Scoped TypeScript and Jest passed. | `.ptah/tmp/B14-diagnostics.log`, `.ptah/tmp/B14-diagnostics-final.log` |

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Use a per-attempt object as the generation and resource owner | Shared transport fields with a numeric generation or per-attempt ownership | A superseded close or failure can only close its own stream and client. Identity checks guard both in-flight RPCs and session reattachment. | Internal to MachineConnection. |
| Prepare the pinned transport through the requirements snapshot and retain the exchange callback | Put service policy and persistence inside MachineConnection or supply them at the existing service boundary | The plan assigns effective policy and registry serialization to C07 service wiring. B13 already performs finalization and bounded revocation on the exchange callback. | B15 can adapt the callback implementation within remote-machines. |
| Keep confirmation and committed-pin mismatch offline until correction or explicit retry | Back off on every failure or stop automatic retries for these trust blockers | A more permissive stored approval or replaced committed pin cannot be corrected by waiting. Transient connection failures retain automatic backoff. | The retry classification is local to MachineConnection. |

## Handoff and residual risks

- In B15, pass a `MachineConnectionRequirements` snapshot on creation and call `setRequirements` with a fresh snapshot on every effective change. The call invalidates synchronously. Its promise settles after reconnect or rejection, so avoid awaiting it under any lock the exchange finalizer or migration persistence callback needs. `prepareTransport(signal)` supplies the verified invocation and tunnel identity path each attempt.
- For migrated rows, start `connect()` during boot and supply `persistWorkerIdentity(id, signal)` to publish the verified pin and worker ID through the service's serialized write path. Check revision and cancellation at commit. The connection installs the ID in memory after that callback completes. Keep the credential lookup and existing grant in place.
- Bind B13's `isCurrent` to the service's effective revision and enrollment intent. The retired exchange client remains usable for compensation while finalization finishes. If the connection is retired before receiving an issued grant, B13 can report an unknown outcome. B15 owns application boot, policy integration and durable reconciliation.
- The exact-pin regression exercises the real managed trust store with a test SSH runner. The integration test exercises real worker RPC over a loopback Duplex. Live SSH validation is assigned to the later fixture batch.

Token usage unavailable.
