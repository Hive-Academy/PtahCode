# B19 verification report

**Default tests passed. Live Docker checks were not run.** The coordinator acquired its lock and invoked the opt-in target's Jest command once. Jest loaded the suite and skipped all eight cases because its Docker context could not reach the daemon.

## Changed files

| File | Change |
| --- | --- |
| `libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts` | Eight opt-in cases using the real host trust, provisioner, SSH transport, worker protocol server and pairing code path. |
| `libs/backend/remote-machines/test-fixtures/ssh-security/Dockerfile` | Debian Bookworm sshd and Node image, Debian Bullseye OpenSSH 8.4 client stage, root-owned 0755 helper files and a Node-mode runtime stand-in. |
| `libs/backend/remote-machines/test-fixtures/ssh-security/fixture-entrypoint.sh` | Disposable SSH accounts and host keys, password-policy control, target loopback listeners and relay, default sshd config path and PID file. |
| `libs/backend/remote-machines/project.json` | Independent `ssh-security-integration` target. |
| `libs/backend/remote-machines/jest.config.ts` | Default Jest discovery excludes the Docker spec. The opt-in command explicitly selects it. |
| `libs/backend/worker-host/docs/worker.md` | Packaged helper, identity and port behavior, terminal fallback, cleanup retention and coordinator verification command. |

## Live acceptance checks

The result for every row is **not run**. The daemon error below prevented container startup and the assertions did not execute.

| Criterion | Check | Result |
| --- | --- | --- |
| AC3 | Rotate the target key and require strict rejection on command and forward paths before an SSH user-auth packet, key offer or command. Keep the old pin. | Not run |
| AC4 | Staged helper files are root-owned 0755. Pinned operator SSH session checks metadata and helper protocol version and calls `sudo -n` for install. Listener PID and start time stay the same and its stack address changes after re-exec. | Not run |
| AC4 | Dedicated key forwards to `127.0.0.1:41873` and completes the real worker hello. | Not run |
| AC4 | Authenticated dedicated-key shell, command, SFTP subsystem and remote-listener requests are refused. | Not run |
| AC4 | Both alternate TCP destinations respond inside the target. The dedicated key is refused access to each. | Not run |
| AC4 / AC12 | An operator forward reaches the fixture Unix socket and the authenticated dedicated key is refused. The ordinary accounts' effective settings stay the same. Operator and dedicated keys are rejected across each other's account boundaries, and the unrelated account still authenticates. | Not run |
| AC5 | Real `sudo -n` password-required response produces the exact install and remove fallback text. The journal survives provisioner reconstruction and clears after confirmed removal. | Not run |
| AC5 | Failure after installation rolls back the new key while retaining the existing key. After removal of the final key, the account and drop-in remain. | Not run |
| AC10 | Direct IP and overlay-name aliases reach the worker, pair and reconnect using the issued token. | Not run |
| AC10 / AC13 | Modern OpenSSH routes through an authenticated bastion. The staged reporter runs in Node mode with whitespace in its paths. Observation is credential-free for the final target, and the temporary probe directory is cleaned up. | Not run |
| AC10 / AC13 | Real OpenSSH 8.4 uses the legacy `accept-new` observation through ProxyJump, then strict pinning for pairing and reconnect. | Not run |
| AC10 | The alias can forward a non-default worker port, and hardening returns `unsupported-tunnel-port`. | Not run |

## Commands and results

| Check | Result | Evidence |
| --- | --- | --- |
| Default Jest discovery | Pass. Found 14 ordinary specs and excluded the Docker spec. | `.ptah/tmp/B19-default-discovery.log` |
| Explicit opt-in discovery | Pass. Selected only the Docker spec. | `.ptah/tmp/B19-opt-in-discovery.log` |
| Batch-scoped non-Docker Jest | Pass. Two suites and 49 tests passed. | `.ptah/tmp/B19-default-jest.log` |
| Coordinator Docker Jest | Suite skipped. Eight skipped, zero passed or failed. The command exited 0 and released the lock. | `.ptah/tmp/B19-docker.log` |
| ESLint on changed implementation files | Pass for configured file types. ESLint reports ignored-file warnings for Dockerfile, shell and Markdown. | `.ptah/tmp/B19-eslint.log` |
| POSIX shell syntax check | Pass. `sh -n` exited 0 on the fixture entrypoint. | `.ptah/tmp/B19-shell.log` |
| Ptah TypeScript diagnostics | Not run to completion. The compiler check exceeded its 1024 MB tool limit. Jest loaded the opt-in TypeScript spec successfully. | `ptah_get_diagnostics` |

```sh
npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-host-trust.spec.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts
node scripts/verify.mjs --exec --task B19-docker -- npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --testPathIgnorePatterns=/node_modules/ --runTestsByPath libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts
```

Environment was Linux 7.0.0-44-generic x86_64, Node v24.15.0, host OpenSSH 9.6p1 and Docker CLI 29.10.1 (build c48360f). The active context was `desktop-linux`. Docker returned:

```text
failed to connect to the docker API at unix:///home/amun/.docker/desktop/docker.sock; check if the path is correct and if the daemon is running: dial unix /home/amun/.docker/desktop/docker.sock: connect: no such file or directory
```

A separate version probe against the system socket returned:

```text
permission denied while trying to connect to the docker API at unix:///var/run/docker.sock
```

No fixture network, containers or images were created. Both Jest invocations emitted Node's ESM-loading warning for the TypeScript Jest config and completed.

## Decisions

- The opt-in command overrides Jest's ignore patterns only for the explicit test path. Using the existing config keeps its transform and resolver settings. A second config would duplicate those settings. This is reversible within the target command.
- The fixture target relays its loopback worker ports to the real test worker through a temporary Unix socket. That uses the existing worker protocol without building or packaging a worker or publishing any ports. The relay is confined to the fixture.
- The legacy case uses a separate OpenSSH 8.4 image so the branch can be exercised with the actual client. It can be removed independently from the modern image.

## Residual risks

- Docker build, daemon startup, Unix-socket bind propagation, host-key rotation and live SSH and worker behavior remain unverified. The case requires a local Linux Docker daemon with Unix-socket bind support and the ability to pull the Debian bases and install their packages.
- The fixture stages the helper and reporter source with their runtime layout. It does not inspect an installed production `.deb` or run the Electron executable. The terminal fallback test uses a fixture-root invocation of the same packaged helper to represent operator-granted privilege after verifying the real `sudo -n` failure and the exact command text.
- The overlay case uses Docker DNS. It does not depend on a live overlay network provider.

Token usage unavailable.
