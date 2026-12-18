# Remote gate confirmation, round 7

Reviewed `git show 05f1040566` on `feat/remote-access-p1-transport`. Both r6 findings are closed. I found no new regression in the changed paths.

## Major — Closed, workspace selection with shared canonical folders

`apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:194–208` requires an existing target, collects canonical matches and prefers an exact registered spelling. Without an exact spelling, only a single match succeeds. `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts:46–59` puts that registered path into the dispatched request.

**Reproduction and result.** Register a folder and its symlink in both orders. Switch to each by its registered name, then try a third unregistered link to the same folder. Both names retained their respective storage paths and the third was refused with `unregistered-switch`. The one-registration alias case still maps to the registered name. These admission assertions passed in `apps/ptah-electron/src/remote-access/remote-workspace-admission.spec.ts:95–124`. The duplicate-registration tests check the returned path. I verified its use by tracing gateway dispatch.

## Minor — Closed, malformed configuration values

Compared `libs/shared/src/lib/types/rpc/rpc-agents.types.ts:728–812` with `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:638–686,740–741`. All 22 previously allowed fields have checks. The other 11 remain excluded. Every submitted entry must have an own validator and pass it, so an unknown, prototype-named or malformed field rejects the whole request.

**Reproduction and result.** Submit `disabledClis` as an object or an array mixing a string and a number. Both are refused before dispatch, preventing the invalid desktop setting that broke routing evidence. An empty array remains valid. The relevant cases passed in `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.spec.ts:270–315`.

The 22 checks cover two string lists, two booleans, eight model strings, six reasoning-effort strings, two shared enums, a positive integer and a lane patch object. The handler still bounds concurrency, validates models and efforts, and checks lane transitions before writes at `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:865–883,948–972,1038–1045`. The strict patch schema at `libs/shared/src/lib/types/cli-lane-defaults.types.ts:30–36` limits nested rows to recognized lanes and permission/network fields while preserving nullable resets.

## Verification

All 367 tests in nine focused Jest suites passed with coverage disabled and in-band execution. The gate and dispatch suites passed 239 tests, Electron admission and dispatch integration passed 23, and configuration, lane defaults and permission handling passed 105. Field coverage was checked against the interface in source. The suites use representative malformed inputs and simulated Windows paths. I did not run native Windows or a live desktop session.

Verdict: PASS
