# B15 — Effective service gates and Electron DI

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B15.1 | `libs/backend/remote-machines/src/lib/machines-service.ts` | One effective-policy gate resolves the current managed pin and applies storage, tunnel and cleanup requirements. Worker actions and remote readiness also check the loaded credential. The service owns draft revisions, All inventory binding, profile updates, recovery, single-flight enrollment, removal and boot migration. |
| B15.2 | `libs/backend/remote-machines/src/lib/machines-service.spec.ts` | Uses typed SSH overloads and real temporary registry and security files. Covers pinned argv contract at the service boundary, manual fallback, explicit selection, storage acknowledgment, stale generations, exact worker identity, isolated rollback, staged and verified tunnel keys, strict versus advisory gating, offline and local-only removal, cleanup timeout and failed shutdown cleanup. |
| B15.3 | `libs/backend/remote-machines/src/index.ts` | Adds the security store, host trust and tunnel provisioner to the public barrel for Electron composition. Enrollment and service-internal helpers stay internal. |
| B15.4 | `apps/ptah-electron/src/di/phase-4-handlers.ts` | Electron caches the service and all three new dependencies. Composition supplies the existing platform credential provider, controller directories, Electron executable, absolute packaged reporter path, fixed worktree-relative development reporter path and sanitized service logging. |

## Required migrations

1. **Pinned operator calls.** `sshStatus` uses the pinned status overload and discovery uses pinned `workspace-list`. Assisted pairing delegates to B13, which opens one pinned pairing window using the explicit workspace IDs and 600-second TTL. An unavailable operator returns the internal `operator-unavailable` outcome for the manual route. The service also checks the IDs against the confirmed inventory before passing All to B13 for live refresh.
2. **Journaled enrollment.** The service keeps one `MachineEnrollment`. B13 preflights before issuance and exchange, journals a fresh slot before staging, validates the live worker and exact grant, and commits only the slot reference after the serialized registry write. It cleans the pending slot and compensates on the same exchange client on failure. The rollback test injects a commit failure and confirms that the exact legacy credential survives.
3. **Typed runner mocks.** The service fixture implements both SSH overloads, with typed inventory and operator paths. The two D23 casts are gone.
4. **Requirements and migration.** New connections receive a requirements snapshot. Applying effective changes aborts the old revision and calls `setRequirements` before reconnect, outside the reconnect wait. B13 checks the captured revision, active draft and inventory at issuance and commit. Boot starts credentialed legacy rows using `remote-machine:<id>:token`. A legacy row with a saved worker ID also checks it through a bearer-free hello. The authentication persistence callback publishes the pin and worker identity through the serialized path. No replacement credential is required. Fixtures cover gatsby, horus and chappie with and without stored identity.

## Acceptance and handoff

- **GA6** Connection preparation, status, discovery, enrollment, worker actions and remote readiness share the gate. Install and cleanup use prerequisite-specific recovery with trusted SSH. A verified staged key permits discovery only for its owning draft. Remote removal requires trust before touching the target. Explicit local-only removal bypasses target operations. Local readiness remains available when remote readiness fails.
- **GA12 and GA13** Pending cleanup blocks enrollment. Re-pair preserves the committed verified tunnel key. Accepting a draft promotes only its verified staged key.
- **GA15** Cancel, alias edit, normal removal failure, local-only removal and disposal retain unresolved cleanup. The existing synchronous disposal entry point starts a five-second best-effort cleanup window for registered rows. Startup reconciles metadata while retaining pending intents. Local-only orphan intents remain recoverable by their original operation.
- **GA17** Removal returns separate `credentialExisted`, `revokeAttempted` and `revokedOnWorker` fields. Service tests cover confirmation, failure, offline removal and explicit local-only removal.
- **RPC handoff** The legacy signatures remain callable. Pairing requires explicit selection before issuance. The service exposes the current revision via `securitySettings` and exposes enrollment failure details via `MachineServiceError.enrollment`. B16 owns RPC registration and projection of those outcomes and the tunnel cleanup results.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Forward with the user's configured alias identity in advisory and legacy mode through the existing stream lifecycle, adding the managed pin to its SSH argv. | B14's dedicated-key overload requires an identity path. Existing alias-only records and Remote advisory mode need the normal alias identity while still enforcing the exact managed pin. Dedicated forwarding keeps the existing isolated identity path. | Yes. A later transport change can provide a native pinned-alias overload. |
| Use a pinned bearer-free hello to verify interactive host approval and to precheck an existing legacy worker ID. | An operator status command requires remote command admission. The worker hello can verify the host through the forwarding identity when the operator command is unavailable. B14 still owns authenticated identity persistence. | Yes. A future connection hook could perform the stored-ID precheck in the authenticating transport. |
| Retain unresolved local-only cleanup records and skip their remote replay during disposal. | The explicit local-only choice leaves the remote line, while GA15 requires its intent to survive. The existing security journal identifies the original cleanup. | Yes. An explicit cleanup request can resolve the retained intent. |

## Verification

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest for `machines-service.spec.ts` | Pass, 21 tests | `.ptah/tmp/B15-jest.log` |
| Jest for all three `machine-connection*.spec.ts` files and `machine-enrollment.spec.ts` | Pass, 68 tests across four suites | `.ptah/tmp/B15-regressions.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass, exit 0 | `.ptah/tmp/B15-tsc.log` |
| `npx eslint` on the four changed files | Pass, one max-lines warning and no errors | `.ptah/tmp/B15-eslint.log` |
| Scoped Ptah diagnostics | Unavailable. Its compiler exceeded the 1,024 MB memory limit and left all four files unchecked. The scoped native library typecheck passed. | `.ptah/tmp/B15-diagnostics.log` |

## Residual risks

- The suite uses controlled SSH and connection boundaries. Packaged reporter launch, a live SSH host, and real keyring behavior require the later coordinator and fixture checks.
- The existing Electron shutdown hook is synchronous. It can interrupt best-effort cleanup, and a provisioner subprocess already in progress uses its own deadline. The pending entry stays durable until confirmed cleanup.
- A successful re-pair preserves the legacy credential for rollback. The security journal has one committed slot pointer, so a prior staged slot from an earlier successful enrollment can remain at the provider until credential reconciliation.
- The current write set places service lifecycle logic in one file and triggers the configured max-lines warning.
- Token usage unavailable.
