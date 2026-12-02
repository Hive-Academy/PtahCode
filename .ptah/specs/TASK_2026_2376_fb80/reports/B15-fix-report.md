# B15 acceptance fix

Compared the current suite against all 20 tests in the HEAD blob of `libs/backend/remote-machines/src/lib/machines-service.spec.ts`. The baseline file was read directly from the repository object store. All 20 behaviors are represented below. Two pairs of baseline cases share a restored test.

| Old test | Parity row | New test or coverage |
| --- | --- | --- |
| reloads a recovered credential on startup retry of a cached unpaired connection | 37 | Same name. The fixture loads the row before a credential is available, then Retry reloads the legacy credential and reuses the same connection. |
| serializes add and offline removal while deleting local credentials | 26, 34 | Same name. Credential deletion is held open while Add is queued. The final registry contains only the new row. |
| revokes before deleting token, registry and transport | 26, 34 | revokes before deleting the token, registry entry and transport. Checks the order of all four operations. |
| keeps the registry entry if token deletion fails | 26, 34 | disposes the connection and keeps the registry entry when credential deletion fails. Checks the row and credential both survive and no registry write occurs. |
| leaves an unpaired entry if registry writing fails after token deletion | 26, 34 | leaves an unpaired entry if the registry write fails after token deletion. Checks the sanitized service error, deleted secret, disposed transport and next List result. |
| finishes local removal after a five-second revoke timeout | 26, 34 | finishes plain local removal after a five-second worker revoke timeout. Advances the clock to either side of the deadline and checks attempted and confirmed flags, credential deletion, row deletion and disposal. |
| persists the token only after authenticated connect succeeds | 19, 30 | persists only after the verified exchange and reconnects with the committed credential. Checks that neither credential nor identity is written while the exchange is held open and that reconnect uses the committed slot. The old fixture synthesized Connected when setting the token. B13 finalizes inside the verified exchange, and the authenticated reconnect uses that committed credential. |
| creates one connection for concurrent lists | 22, 38 | Same name. Starts the second List while the first credential read is paused and checks both results and a single factory call. |
| disposes a connection when credential deletion fails | 26, 34 | disposes the connection and keeps the registry entry when credential deletion fails. Asserts disposal follows the failed deletion attempt. |
| rejects a grant whose worker identity differs from hello without storing a token | 30 | rejects a grant whose worker ID differs from hello without persisting it. Checks same-exchange revocation, no secret or identity write and no in-memory credential. |
| L9 rejects pairing a connected machine and preserves its live link | 19, 30 | L9 rejects manual and assisted pairing on a connected machine and preserves its link. Asserts no command, exchange, token clearing or disposal. |
| L9 revokes a new worker token if keyring persistence fails | 19, 30, 33 | L9 revokes a new worker token if protected keyring persistence fails. Exercises the protected provider write and verifies compensation, cleared journal and no plaintext fallback. |
| L10 returns local readiness when remote machine.info rejects | 27 | Same name. Checks that the remote RPC was actually invoked and failed while the local driver-lock check was returned. |
| L13 handles rejecting event and state broadcasts | 38 | Same name. Exercises both hooks through the broadcaster, checks both payloads and confirms the service remains usable. |
| keeps listing other machines when one credential read fails or is malformed | 22 | Same name. Covers a rejected read and a malformed value alongside a healthy machine. Checks connection inputs and sanitized logging. |
| accepts a valid alias absent from the SSH suggestion list | 15 | Same name. Gets suggestions, submits a different valid alias and verifies the registry entry. |
| revokes the newly issued token on the pairing connection after worker mismatch | 30 | rejects an exact stored worker mismatch and compensates on the exchange. Retained B15 coverage checks that a stored identity mismatch revokes the issued token on the exchange and skips the credential write. |
| returns an offline summary after a saved pairing has a retryable connection failure | 30, 37 | Same name. Checks the offline summary and retry deadline with a durable credential and worker ID, without revoking the valid issuance. |
| checks pairing preconditions before running the SSH command | 19, 30 | L9 rejects manual and assisted pairing on a connected machine and preserves its link, plus requires explicit scope and uses a single pinned assisted call with a 600 second TTL. Connected and missing-scope checks both precede issuance. |
| rejects a concurrent SSH pairing before it can issue a second code | 19, 30 | rejects a concurrent assisted pair after the first has requested a code. Holds the first operator call open and proves only one code request and one exchange occur. |

## Removal behavior and production fixes

- The tunnel cleanup timeout test remains. Standard removal of a machine with a managed tunnel line now keeps the registry row and cleanup intent if line removal times out. That follows the tunnel-first and recoverable failure rules in [design-spec.md §14.2](../design-spec.md#142-machines-supersedes-32-where-different) and the trust requirement in GA6. A worker self-revoke timeout on plain removal still completes local deletion and reports attempted but unconfirmed revocation, as required by GA17. The two tests exercise different remote operations.
- The initial restored tests found four failures. See `.ptah/tmp/B15-fix-jest-initial.log`. A malformed credential reached connection creation. Transport disposal ran before the local writes on both the success path and the credential deletion failure path. A registry write error escaped without the service error code. The production fix validates credential values before use, restores disposal after the local writes or their failure, and maps a registry write failure to the existing sanitized retryable service error. The separate tunnel cleanup failure path still retains the row and intent.

## Checks

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest for `machines-service.spec.ts` | Pass, 37 tests | `.ptah/tmp/B15-fix-jest.log` |
| Jest for all `machine-connection*.spec.ts` and `machine-enrollment.spec.ts` | Pass, 68 tests across four suites | `.ptah/tmp/B15-fix-regressions.log` |
| Scoped library TypeScript | Pass, exit 0 | `.ptah/tmp/B15-fix-tsc.log` |
| ESLint on the two changed TypeScript files | Pass, no errors and the existing service max-lines warning | `.ptah/tmp/B15-fix-eslint.log` |
| Scoped Ptah diagnostics | Unavailable. The retry exceeded the 1,024 MB compiler limit and left both files unchecked. | `.ptah/tmp/B15-fix-diagnostics.log` |

Token usage unavailable.
