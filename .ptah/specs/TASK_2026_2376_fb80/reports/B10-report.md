# B10 — Privileged helper and fault-injection tests

B10.1–B10.4 implemented. The focused Jest suite passed all 81 tests. ESLint exited successfully. The package and live sshd checks remain with the downstream batches.

## Changed files and task evidence

| Task | File | Evidence |
| --- | --- | --- |
| B10.1 | `apps/ptah-electron/worker-host/ptah-tunnel-key` | Source mode 0755. The launcher uses `env -i`, a fixed working directory, and the packaged absolute Electron Node-mode runtime and companion paths. The suite verifies launcher mode, paths, environment handling and shell syntax. |
| B10.2 | `apps/ptah-electron/worker-host/tunnel-key-core.cjs` | The core validates the bounded canonical request, serializes provisioning with a root-owned directory lock, checks account and file metadata, and validates sshd Include ordering, effective policy and listener reload before publishing keys. Atomic publication and rollback are exercised by injected failures. Exact removal retains the account and drop-in. |
| B10.3 | `apps/ptah-electron/worker-host/tunnel-key-core.spec.ts` | The Linux fixture covers the S1 malformed envelope and key cases, collisions, metadata checks, concurrency and atomic writes. S3 coverage includes missing and shadowed Include/Match layouts, auth and access-policy drift, unaffected operator and unrelated users, both service names, PID fallback, ambiguous reload and failed restoration. The fixture also resumes from persisted state with a managed drop-in and no key, and tests exact idempotent removal. |
| B10.4 | `apps/ptah-electron/jest.config.ts` | Adds CJS module resolution and bypasses source transformation for the helper core. Test discovery remains Docker-free. |

The launcher follows the existing packaged Node-mode runtime path in [ptah-worker](../../../../apps/ptah-electron/worker-host/ptah-worker). Verification followed the batch command and the lane guidance in [CLAUDE.md](../../../../CLAUDE.md).

## Verification

| Check | Result | Evidence |
| --- | --- | --- |
| `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/worker-host/tunnel-key-core.spec.ts` | PASS | 81/81 tests in one suite. `.ptah/tmp/B10-jest.log` |
| `npx eslint apps/ptah-electron/jest.config.ts apps/ptah-electron/worker-host/ptah-tunnel-key apps/ptah-electron/worker-host/tunnel-key-core.cjs apps/ptah-electron/worker-host/tunnel-key-core.spec.ts` | PASS | Exit 0, zero errors. ESLint has no configuration for the extensionless shell entry. The Jest suite checks it with `/bin/sh -n`. `.ptah/tmp/B10-eslint.log` |
| Prettier on the two core files and Jest config | PASS | Formatter completed. `.ptah/tmp/B10-prettier.log` |
| Scoped `ptah_get_diagnostics` | UNAVAILABLE | The TypeScript compiler check exceeded Ptah's 1024 MB limit after the retry. Ptah does not recognize the extensionless launcher. |
| Package artifact and real sshd capability probes | NOT RUN | B10 ran fixture-only. AC4, AC5 and AC10 live evidence and actual .deb ownership remain pending downstream. |

## Handoff

- B11 stages the 0755 launcher at `/opt/Ptah/resources/bin/ptah-tunnel-key` and the private companion at `/opt/Ptah/resources/bin/tunnel-key-core.cjs` in the root-owned package tree. The launcher runs `/opt/Ptah/ptah-desktop` in Node mode.
- The helper exposes `--version` with stdout `1\n` and two silent-on-success mutation verbs, `install` and `remove`. Invoke mutation verbs through the pinned alias identity with `sudo -n`. Stdin is UTF-8 `JSON.stringify({ operationId, tag, publicKey }) + '\n'` in that field order, at most 1024 bytes. Both identifiers allow `[A-Za-z0-9_-]{1,64}`. `publicKey` is the bare canonical `ssh-ed25519 <blob>` record.
- The helper returns a nonzero exit with a fixed reason on failure. `rollback-failed` means exact reconciliation remains pending. The caller owns cleanup journal and live capability probes.

## Security notes and residual risks

- The root-owned drop-in restricts `ptah-tunnel` to local TCP forwarding to `127.0.0.1:41873`, sets `MaxSessions 0` and disables alternate authentication and certificate sources. The generated key line independently restricts the allowed destination. Protected config and key files use same-directory replacement and fsync. Key and .ssh ownership permits sshd to read the restrictive files under the dedicated account UID. [OpenSSH server configuration](https://man.openbsd.org/sshd_config) · [OpenSSH server and key file format](https://man.openbsd.org/sshd.8)
- The fixture models reload completion using a stable listener PID and start time, a changed Linux process stack address after re-exec, and an observed listening socket. Live compatibility depends on the target exposing this evidence. Unavailable evidence and unsupported layouts fail closed. The dedicated account is expected to use the fixed home and group, a locked password and PAM. The PID fallback uses the standard PID file and default sshd config. Host-dependent access patterns and earlier conditional or nested Includes are conservatively rejected.
- A failed setup can retain an inactive dedicated account or empty directory. If an I/O fault prevents restoring a just-published key, the helper preserves the restrictive sshd policy and returns `rollback-failed`; the caller must reconcile the exact line. A crash can leave a hidden staging file or directory outside the managed Include pattern. Current live daemon behavior still requires the downstream fixture.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Lock the existing root-owned home parent using an inherited file descriptor. | A dedicated lock file would add a managed path and creation step. The directory lock gives process-exit cleanup and avoids writes before input and metadata checks. The contention test runs real Linux flock on the fixture directory and verifies the core retains the lock. | Yes |
| Confirm listener re-exec for service and PID reloads. | Command exit and service status alone can precede asynchronous SIGHUP handling. OpenSSH re-executes on HUP, so the helper requires evidence from the same listener and its socket. [OpenSSH SIGHUP behavior](https://man.openbsd.org/sshd.8) | Yes |

Token usage: unavailable.
