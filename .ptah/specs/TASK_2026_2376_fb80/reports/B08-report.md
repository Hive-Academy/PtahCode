# B08 — Operator CLI inventory and pairing

## Changed files and evidence

- **B08.1** `libs/backend/remote-machines/src/lib/ssh-worker-commands.ts` uses the pinned SSH options and original alias for status, pairing and inventory. The SSH argument array disables TTY allocation and leaves identity selection to the user's SSH configuration. The closed inventory verb invokes `workspace list --json`, validates the bare array and unique canonical IDs, and returns projected records. Pairing requires at least one canonical ID, repeats `--workspace` for each ID, and sends `--ttl 600`. The runner retains the 15-second deadline, bounded output capture, schema validation for status and pair, and sanitized typed errors. SSH authentication denial yields `operator-unavailable`.
- **B08.2** `libs/backend/remote-machines/src/lib/ssh-worker-commands.spec.ts` verifies full argv for all three commands, repeated flags, omitted and invalid arguments, list projection, duplicate and malformed records, and typed identity fallback. It retains timeout, late child error, oversized output, invalid JSON, and version-mismatch coverage.

## Verification

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest command with `ssh-worker-commands.spec.ts` | Pass, 32 tests | `.ptah/tmp/B08-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | `.ptah/tmp/B08-tsc.log` |
| `npx eslint` on both changed TS files | Pass | `.ptah/tmp/B08-eslint.log` |
| `ptah_get_diagnostics` on both changed TS files | Unavailable after two 45-second tool waits | `.ptah/tmp/B08-diagnostics.log` |

## Decisions

- The existing alias-only status and pair signatures remain callable during migration and yield `pin-required` before spawn. Allowing an unpinned subprocess would violate D8. The integration can migrate call sites incrementally to the pinned signature. The API transition is reversible through caller changes.
- Authentication-denial diagnostics on OpenSSH exit 255 yield `operator-unavailable`. A generic transport-error fallback would also cover host verification failures, so those retain their existing error path. This mapping is reversible independently of the invocation API.

## Handoff and residual risks

- `runSshWorkerCommand(pinnedInvocation, 'workspace-list')` returns `SshWorkerWorkspace[]` containing `workspaceId`, `name` and `path`. Assisted pairing calls `runSshWorkerCommand(pinnedInvocation, 'pair', { workspaces, ttlSeconds: 600 })`. Callers should use `SshWorkerCommandError.code === 'operator-unavailable'` for the manual pairing path.
- Existing alias-only callers, including `MachinesService.pairViaSsh`, require migration in the integration write set. The coordinator received this handoff. The focused tests verify argv and simulated SSH outcomes. Server-observed identity selection remains for the planned live fixture.
- Token usage unavailable.
