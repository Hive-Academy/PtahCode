# B19 live Docker SSH verification

The final locked run passed all eight live cases on Docker Desktop. The fixture changes address a Docker Desktop Unix-socket limitation and an OpenSSH diagnostic mismatch.

## Environment

The run used Docker Desktop for Linux, context `desktop-linux`, daemon 29.6.1 and CLI 29.10.1. The VM had 4 CPUs and 3,971,674,112 bytes of RAM. The Linux 7.0.0-44-generic x86-64 host ran Node 24.15.0 and OpenSSH 9.6p1. The fixture used OpenSSH 9.2p1 Debian-2+deb12u10 and the archived OpenSSH 8.4p1 Debian-5+deb11u7.

## Root causes and changes

**Fixture and environment.** The original worker relay connected from the target container to a host Unix socket through a bind mount. In a separate probe with a listening host socket, `stat` in the container reported `socket`, but `connect(2)` returned `Connection refused (errno 111)`. The 1-pass, 7-fail baseline reproduced in `.ptah/tmp/B19-docker-live-02.log`. The pinned operator command in AC3 completed before the key rotation. The SSH exit 255 messages `Host key verification failed.` and `Permission denied (publickey).` in that run came from expected rejection paths, including changed-key rejection and credential-free routed observation. The shared `verification-failed` error also wraps assertions and connection failures that happen after strict SSH acceptance.

The test now uses one host OpenSSH reverse forward over `docker exec -i` to bridge TCP from the target loopback ports 41873 and 41875 to the real worker proxy on host loopback. The bootstrap checks the disposable target host key and uses the fixture operator key. The network stays internal and Docker publishes no ports. The first run with the working TCP relay reached all five AC10 passes and AC3. AC4 then hit a second cross-VM Unix socket in its stream-local probe. The stream-local SSH listener and its caller now run inside the same client container.

**Fixture expectation.** OpenSSH 9.2 reports the denied stream-local channel as `channel 1: open failed: connect failed: open failed`. The test previously waited for `open failed: administratively prohibited`, which the same fixture reports for denied TCP forwarding. The manual reproduction in `.ptah/tmp/B19-stream-local-probe.log` recorded the operator marker, dedicated-key authentication, zero bytes from the dedicated-key probe, and the exact stream-local refusal. The test checks this refusal and independently checks `allowstreamlocalforwarding no` in the dedicated account’s effective sshd configuration. AC5’s intermediate retained-key assertion saw two keys because AC4 exited before removing its key.

**Product.** The live investigation led to fixture changes. Product implementation files and shared contracts received no changes.

| File and line | Change |
| --- | --- |
| `libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts:49` | Identify the SSH invocations executed in the client containers. |
| `libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts:276`, `:336` | Bind the worker proxy to host loopback and add the pinned reverse TCP relay. Preserve the AC5 upgrade gate. |
| `libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts:475`, `:555`, `:633` | Mount the target public-key files, start the relay after obtaining the target host key, and terminate it during teardown. |
| `libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts:787`, `:840`, `:860` | Keep the local Unix socket and probe in the modern client container. Check the observed SSH refusal and the effective sshd policy. |
| `libs/backend/remote-machines/test-fixtures/ssh-security/fixture-entrypoint.sh:46` | Remove the socket bridge. Retain the two alternate TCP destinations and the Unix destination used in the forwarding policy checks. |
| `libs/backend/worker-host/docs/worker.md:134`, `:136` | Document the host OpenSSH tools and the need for a home-directory `TMPDIR` on Docker Desktop. |
| `libs/backend/remote-machines/test-fixtures/ssh-security/Dockerfile:2` | Preserve the coordinator’s Debian 11 archive sources for the OpenSSH 8.4 stage. |
| `libs/backend/remote-machines/test-fixtures/ssh-security/fixture-entrypoint.sh:9` | Preserve the coordinator’s reuse of Debian’s existing `operator` group. |

The coordinator also reproduced Docker Desktop’s `bind source path does not exist` error with `/tmp`. All runs below used `TMPDIR="$HOME/.cache/ptah-b19-tmp"`.

## Locked run history

| Log under `.ptah/tmp/` | Result |
| --- | --- |
| `B19-docker-live-01.log` | Jest type checking stopped before any case ran. Two temporary logger parameters triggered TS7006. |
| `B19-docker-live-02.log` | 1 passed, 7 failed. Reproduced the baseline using the filtered test-only SSH trace. |
| `B19-docker-live-03.log` | Setup failed in all 8 cases. OpenSSH already prepends `exec` to the proxy command, so the bootstrap failed with `/bin/sh: 1: exec: exec: not found`. |
| `B19-docker-live-04.log` | 6 passed, 2 failed. The TCP relay restored all AC10 cases. AC4 failed with `verification-failed` at the stream-local phase. AC5’s retained-key count expected 1 and received 2. |
| `B19-docker-live-05.log` | 6 passed, 2 failed. Both ends of the stream-local probe ran inside the client container. The refusal diagnostic expectation still failed, and the retained-key count again expected 1 and received 2. |
| `B19-docker-live-06.log` | 8 passed, 0 failed, 0 skipped. Jest ran for 65.301 s. The lock released with exit code 0. Temporary SSH logging was removed before this run. |

## Live case results

| Criterion | Case | Result |
| --- | --- | --- |
| AC3 | Rotated target key | Pass. Strict command and forward paths rejected the changed key before user authentication and preserved the old pin. |
| AC4 | Dedicated-key setup and restrictions | Pass. One pinned operator session installed the key. sshd re-executed with the same PID and start time. The real worker forward and all six capability checks passed. The operator reached the Unix destination, and the authenticated dedicated key was refused. |
| AC5 | Sudo fallback, journal and rollback | Pass. Verified the exact fallback commands, retained intent across reconstruction, rolled back the failed worker hello, removed the tagged key and retained the account and sshd policy after final removal. |
| AC10 | Direct IPv4, OpenSSH 9.2 | Pass. Paired, reconnected twice and listed workspaces through the worker forward. |
| AC10 | Overlay-style Docker DNS, OpenSSH 9.2 | Pass. Paired, reconnected twice and listed workspaces through the worker forward. |
| AC10 / AC13 | ProxyJump, OpenSSH 9.2 | Pass. The reporter observed the final host key in Node mode with whitespace in its paths. The pinned route paired and reconnected through the bastion. |
| AC10 / AC13 | ProxyJump, OpenSSH 8.4 | Pass. The legacy credential-free `accept-new` observation produced the final-host pin. The subsequent strict route paired and reconnected. |
| AC10 | Non-default worker port | Pass. The operator alias forwarded port 41875. Dedicated hardening returned `unsupported-tunnel-port`. |
| AC12 | Identity checks in AC4 | Pass. The operator alias worked with multiple configured keys. Each key was refused on the other account. The unrelated account still authenticated, and the ordinary accounts’ effective sshd policy stayed the same. |
| AC13 | Strict pins in AC3 and AC10 | Pass. The final host used its verified pin, the bastion used its own known_hosts, and the committed per-route directory contained only `known_hosts`. |

## Final suite command

```sh
TMPDIR="$HOME/.cache/ptah-b19-tmp" node scripts/verify.mjs --exec --task B19-docker-live -- npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --testPathIgnorePatterns=/node_modules/ --runTestsByPath libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts > .ptah/tmp/B19-docker-live-06.log 2>&1
```

ESLint exited 0 for the changed TypeScript spec. It emitted four ignored-file warnings for the Dockerfile, shell script and two Markdown files. See `.ptah/tmp/B19-live-eslint.log`.

Docker teardown left no B19 containers, networks or tagged images after the suite and the manual probes. The worktree changes are uncommitted.

## Residual risks

- The relay uses Docker exec stdio and loopback TCP on either daemon. Live verification used Docker Desktop. The native Docker context returned `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`.
- The overlay-style case uses Docker DNS. The test stages the worker helper and reporter source, runs the real worker protocol, and uses a Node-mode launcher stand-in for Electron. Production package installation, the Electron executable and an external overlay provider are outside this run.
- The legacy image depends on archived Debian 11 repositories. The stream-local refusal assertion reflects the output of the fixture’s OpenSSH 9.2 client.
