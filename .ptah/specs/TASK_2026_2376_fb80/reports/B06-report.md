# B06 — SSH forwarding consumes the pinned context

## Changed files and evidence

- B06.1 — `libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts` now accepts the B05 pinned invocation and a dedicated identity path. The SSH argv retains the resolved host, SSH port, user, jump chain and strict managed host-key options. It forwards only to `127.0.0.1:<worker port>`. The private config excludes the synthetic destination from the operator SSH config and includes the operator config for jump aliases. The final hop uses one explicit IdentityFile, disables the agent and PKCS#11, filters certificate and security-key algorithms, and uses public-key authentication only. The config is removed on child close or synchronous spawn failure. Duplex flow, port validation and bounded stderr capture remain in place.
- B06.2 — `libs/backend/remote-machines/src/lib/ssh-stdio-transport.spec.ts` asserts exact argv and config contents for a pinned two-hop route, distinct non-default SSH and worker ports, dedicated identity isolation, config lifetime and cleanup, invalid worker ports, transitional caller compatibility and existing Duplex close/error behavior.

## C07 handoff

```ts
createSshStdioTransport(
  invocation: PinnedSshInvocation,
  identityFile: string,
  port?: number,
  spawnChild?: typeof spawn,
): Duplex
```

Pass the validated B05 invocation and the absolute path to the dedicated key. The worker port defaults to 41873. The alias overload is transitional and still serves current callers until C07 seals production wiring. C07 owns migration and removal of that overload.

## Decisions

- Retained the alias overload until C07. Requiring the pinned signature immediately would break the existing production call within a file outside B06's write set. The batch assigns call-site sealing to C07, where removing the overload is a localized change.
- Used a private per-child config and an explicit IdentityFile option. A bare identity option alongside the normal user config would accumulate additional keys. OpenSSH also prechecks an `-i` path, while a configured IdentityFile keeps default identities suppressed even when the dedicated key is missing. The isolation is local to the transport and can be revised independently. [OpenSSH client source](https://github.com/openssh/openssh-portable/blob/master/ssh.c) · [OpenSSH configuration manual](https://man.openbsd.org/ssh_config)
- Restricted the routed config pathname to characters OpenSSH can safely pass through its implicit ProxyJump command, which interpolates the config path without quoting. The check fails before spawn if a routed temporary directory path contains spaces or other unsupported characters. Direct routes can use such paths. [OpenSSH client source](https://github.com/openssh/openssh-portable/blob/master/ssh.c)

## Checks

| Check | Result | Evidence |
| --- | --- | --- |
| Batch Jest command | Pass | One suite and 10 tests passed. Node emitted a Jest config module-loading warning. `.ptah/tmp/B06-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | Exit 0. `.ptah/tmp/B06-tsc.log` |
| `npx eslint <two changed TypeScript files>` | Pass | Exit 0. `.ptah/tmp/B06-eslint.log` |
| Scoped Ptah diagnostics | Unavailable | The service timed out after 45 seconds. The requested project TypeScript check passed separately. |

## Residual risks

- C07 must switch every production forward to the pinned overload. The existing alias path retains its prior SSH behavior until that migration.
- Mocked processes verify the exact arguments, private config and cleanup. Effective OpenSSH configuration and live direct and ProxyJump authentication remain coordinator fixture checks.
- Routed SSH depends on a shell-safe temporary config pathname. The generated config includes the user's SSH config for jump aliases. Bastion settings that rely solely on system ssh_config require live verification because OpenSSH skips that file under `-F`.

Token usage: unavailable.
