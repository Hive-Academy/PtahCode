# B05 — Host trust and packaged candidate reporter

Implemented all six file tasks. The focused Jest and TypeScript checks passed. ESLint exited successfully with one file-length warning.

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B05.1 | `libs/backend/remote-machines/src/lib/ssh-host-trust.ts` | Resolves the final endpoint and route, observes a canonical public key, and binds its fingerprint and exact bytes to the active host-owned scope, revision, alias, effective host-key policy, and route. Consumes approval once and hands the caller a strict context backed by a single-entry staged file. Publishes the public pin atomically after strict verification. Explicit replacement keeps the existing pin through a rejected connection. |
| B05.2 | `libs/backend/remote-machines/src/lib/ssh-host-trust.spec.ts` | Exercises direct observation, typed OpenSSH too old, 7.6 and 8.4 isolated fallback, modern Node reporter, genuine and misleading network errors, policy strength, mismatch, same-key reread, edit/cancel, route change, strict staged key swap, replacement, public-only records, and temporary cleanup. |
| B05.3 | `libs/backend/remote-machines/src/lib/ssh-alias.ts` | Uses bounded OpenSSH config resolution with the original alias and normal Host, Match, and Include handling. Returns validated final host, port, user, and ProxyJump chain. Keeps the existing alias validation and concrete suggestions. |
| B05.4 | `libs/backend/remote-machines/src/lib/ssh-alias.spec.ts` | Covers direct and chained routes, bracketed IPv4 and IPv6 jumps, original-alias argv, malformed routes and aliases, and missing or unreadable suggestion config. |
| B05.5 | `apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs` | Executes as a Node script and accepts the validated private mailbox handle and OpenSSH hostname lookup tokens. Writes at most one canonical public candidate with exclusive creation. The Jest subprocess test exercises the reporter and verifies empty stdout. |
| B05.6 | `apps/ptah-electron/electron-builder.yml` | Stages `ssh-host-key-candidate.cjs` through global `extraResources` so the packaged script resolves under Electron's `process.resourcesPath`. Verified by reading the resource mapping. |

## Integration handoff

- Instantiate one `SshHostTrust` per private controller root. Supply the app runtime executable and absolute candidate script. Scope by draft or machine and call `retire(scope)` on edits, cancellation, and disposal.
- `observe` returns the observation ID, resolved endpoint, and fingerprint. `confirm` accepts `auto-pin`, explicit `confirm`, or `paste` with the expected fingerprint. Changed committed bytes require explicit replacement. `useApproved` consumes the proof, passes an abort signal and a `PinnedSshInvocation` to the strict connection callback, and returns the durable pin metadata after success.
- `PinnedSshInvocation.args` holds the local SSH options. Append the operation's options, `--`, and `route.alias`. The staged context is valid for the verification callback. Use `pinned(alias, policy, pin, signal)` thereafter to re-resolve and obtain the managed context.
- `SshHostTrustError.reason` distinguishes `openssh-too-old`, `unsupported-probe`, `ssh-unreachable`, `invalid-route`, stale or mismatched proofs, changed pins, and storage or verification failures. The later RPC slice owns mapping to shared results. An unsupported observation supplies no strict context. Manual pairing still requires a separately verified forward.

## Decisions

- The controller uses one managed known_hosts file with references derived from the effective route and public-key digest. A stable route-only reference would also identify the same endpoint. Including the digest prevents a previously issued context from matching a later replacement. This on-disk choice would require migration to change after release.
- A modern network failure can produce arbitrary stderr, so fallback on a reported unsupported option requires an independent, offline parse failure. Version-based choice alone handles stock clients. The additional check handles clients reporting a modern version whose parser lacks the option. This detection can be revised without changing pin data. [OpenSSH client options](https://man.openbsd.org/ssh_config) · [OpenSSH reporter execution](https://raw.githubusercontent.com/openssh/openssh-portable/V_8_5_P1/sshconnect.c)

## Verification

| Check | Result | Evidence |
| --- | --- | --- |
| B05 scoped Jest command | Pass | 24 tests in 2 suites. Jest emitted a module-loading warning for its TypeScript config and exited 0. `.ptah/tmp/B05-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | Exit 0. `.ptah/tmp/B05-tsc.log` |
| `npx eslint` on the four changed TypeScript files | Pass with warning | Exit 0, zero errors. One `max-lines` warning in `ssh-host-trust.ts` (730 counted lines, limit 700). `.ptah/tmp/B05-eslint.log` |
| Electron resource mapping | Pass by inspection | Global resource points from the existing dist project layout to the new CJS file and stages it beside `app.asar`. |
| Ptah diagnostics | Unavailable | Two file-scoped attempts timed out. The authorized project-scoped TypeScript command passed independently. |

## Residual verification and risks

- Live direct and ProxyJump SSH, real key changes, conditional Include behavior, and packaged Electron Node mode on supported desktops remain for the later package and live fixture slices. The alias and host-key tests use a controlled SSH runner. The reporter itself runs as a subprocess.
- Controller composition owns the lifecycle of the generation and persistence of returned pin metadata. An interruption between known_hosts publication and metadata persistence causes reconnect to fail closed until repaired. POSIX ownership and mode checks cover controller files. Windows relies on the private account storage ACL and needs the packaged-host fixture.
- Route validation supports direct endpoints and bounded ProxyJump specs. Custom ProxyCommand routes and paths containing OpenSSH expansion characters that cannot be safely represented across the supported versions fail closed.

Token usage: unavailable.
