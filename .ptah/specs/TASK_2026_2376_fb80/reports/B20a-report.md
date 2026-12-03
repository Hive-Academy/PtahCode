# B20a · Change profile host-key contract

## Renderer handoff

`observeSecurityHostKey` calls `machines:hostKey.observe` with one strict parameter shape:

```ts
type ObserveParams =
  | { draftId: string; revision: number }
  | { machineId: string; revision: number; proposedProfile?: MachineSecurityProfile };
```

IDs are nonempty strings up to 256 characters and revisions are nonnegative integers. A saved-machine request with `proposedProfile` uses the proposed effective host-key policy, including overrides. Omission uses the saved policy. Draft observations use their current draft profile and reject the `proposedProfile` field.

The result still returns `{ status: 'observed', observationId, fingerprint, host, port }` or `{ status: 'failed', reason: MachineHostKeyFailure }`. The host keeps the observation bound to the machine, revision, SSH alias and effective policy. A new read for that machine retires the prior check, even when it yields the same fingerprint.

`applySecurityProfile` calls `machines:profile.apply` with:

```ts
type ApplyParams = {
  machineId: string;
  revision: number;
  profile: MachineSecurityProfile;
  observationId?: string;
  expectedFingerprint?: string;
};

type ApplyResult =
  | { status: 'applied'; machine: MachineProfileSummary }
  | { status: 'stale' | 'trust-required' | 'fingerprint-mismatch' | 'cleanup-pending' };
```

- For a changed effective host-key policy, send the observation ID from a check with the proposed profile and the same machine revision. Changes that keep the effective host-key policy may omit the observation and retain the saved pin.
- For effective `confirm`, send the observation ID after the operator confirms the displayed fingerprint against a trusted source. For effective `paste`, send the observation ID and the operator's pasted fingerprint. Apply uses the existing strict SSH verification path before saving the pin/profile and publishing a new connection generation.
- `expectedFingerprint` is trimmed and must be in OpenSSH's unpadded `SHA256:` form with 43 base64 characters. The strict schema rejects the field with `INVALID_PARAMS` when the effective policy is outside `paste`, the observation ID is absent, or the fingerprint format is invalid. Omission is valid at the schema boundary. A supplied fresh paste-policy observation with an omitted fingerprint returns `trust-required`.
- A well-formed wrong fingerprint on a fresh observation returns `{ status: 'fingerprint-mismatch' }` and consumes the check. A retired or reused ID, policy mismatch, or wrong machine/revision returns `{ status: 'stale' }`. A changed policy without an observation or another SSH trust blocker returns `{ status: 'trust-required' }`. Pending security cleanup returns `{ status: 'cleanup-pending' }`.
- The renderer must clear the check and any pending response on every editor input change or re-read, including a change back to the old value. Apply needs a current confirmation or matching trimmed paste for the current editor input. Display fresh mismatch separately from staleness. After a host-side mismatch, obtain a fresh observation before retrying. This flow sends proof directly to apply. `machines:hostKey.confirm` continues to use its existing saved/draft target contract.

## Decisions and scope

- Used the effective host-key policy as the observation binding. The existing `SshHostTrust` operation already captures the binding and handles canonical comparison, retirement and one-use verification.
- Required a fresh observation for every effective policy change, including transitions to a weaker policy. A LAN auto-pin alone is insufficient after a change to Remote/VPS confirmation.
- Rejected unsolicited paste proof at the RPC schema boundary. Apply results carry only the status and, on success, the existing public machine summary. No fingerprint is echoed on mismatch. No credential, pairing token, or raw SSH stderr is added to responses or logs.
- Changes are shared by Electron and the remote-machines host. No host registration, frontend, storage format, commit, or push was part of this batch.

## Files and tests

- `libs/shared/src/lib/types/rpc/rpc-machines.types.ts` adds the two optional parameters and the apply mismatch outcome.
- `libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts` passes paste proof and maps trust errors to public outcomes.
- `libs/backend/remote-machines/src/lib/machines-service.ts` resolves the proposed policy for observation and applies the proof through existing trust verification.
- `libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` adds two tests:
  - “accepts a proposed profile only on a saved-machine host-key observation”
  - “accepts canonical paste proof only for a paste policy with an observation”
- `libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts` adds “passes the proposed observation profile and maps paste mismatch to a public outcome”.
- `libs/backend/remote-machines/src/lib/machines-service.spec.ts` adds four tests using the real trust operation with SSH mocked at the command boundary:
  - “requires proposed Remote confirmation after a LAN auto-pin and refreshes connection requirements”
  - “requires a fresh matching paste for a Strict change and retires a mismatch”
  - “rejects a saved-policy observation for a profile apply that changes the policy”
  - “retires a same-key re-read and binds the new observation to its machine revision”

Existing tests and assertions were preserved. The service fixture gained an optional trust instance for the new cases.

## Checks

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts libs/backend/remote-machines/src/lib/machines-service.spec.ts` | 69 passed in 2 suites |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` | 31 passed |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.spec.json` | Passed |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed |
| `npx eslint libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts libs/backend/remote-machines/src/lib/machines-service.ts libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts libs/backend/remote-machines/src/lib/machines-service.spec.ts libs/shared/src/lib/types/rpc/rpc-machines.types.ts libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` | 0 errors, 2 existing max-lines warnings in `machines-service.ts` and `rpc-machines.types.ts` |

Both Jest commands emitted Node's TypeScript config module-load warning and completed successfully.

## Residual verification

GA10's editor-only invalidation and Apply button state need renderer coverage. The host sees submitted profile/revision/observation data and cannot detect an unsent edit that returns to the original value. Service coverage verifies connection requirement replacement and strict verification with mocked SSH. Live SSH, Electron UI, and CLI host integration were outside the focused checks for this batch.
