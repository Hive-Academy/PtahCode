# Batch B3b report: Electron composition and DI wiring

Verdict: items 1 to 4 are done. Type checks, lint and focused tests pass against the final B3a code. Specs use the fake ACP agent; no real agent process was started.

## Files

Under `apps/ptah-electron/src/`:

- CREATED `di/custom-acp-composition.ts` (+ spec): the `CustomAcpAgentsPort` over the store, and the command lookup
- MODIFIED `di/provider-session-composition.ts` (+ spec)
- MODIFIED `di/provider-session-orphan-sweep.ts` (+ spec)
- MODIFIED `di/provider-session-pid-ledger-store.ts` (+ spec)
- MODIFIED `activation/bootstrap.ts` (+ `bootstrap.cursor-key.spec.ts`)

Under `libs/backend/`:

- MODIFIED `settings-core/src/di/tokens.ts`: `SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE`
- MODIFIED `platform-electron/src/settings/electron-settings-registration.ts` (+ spec)

## Item 1: store registration

- `registerElectronSettings` registers the store over the reactive settings store and `PLATFORM_TOKENS.SECRET_STORAGE`. That token is now a precondition of the function; `registration.ts` registers it earlier in the start.
- `loadCustomAcpAgents(container)` runs directly after `loadCustomProviders`. It has its own try/catch, so a failure of one load does not skip the other.
- `expected-resolvable.ts` and `rpc-surface.spec.ts` need no change: neither lists `CUSTOM_PROVIDER_STORE`.
- **Not registered in `platform-cli`.** No DI spec requires it, and the port is optional. `cli-engine` compiles.

## Item 2: composition

- **Port:** `resolveCommand` uses `which` with no process and no shell. An absolute path must exist and be executable. A path relative to the current directory is refused. The port goes to both `createProviderSessionOpenRequests` and `createProviderSessionChatHostPorts`, as `customAcpAgents`.
- **`runtimeFor`:** each call with `customAcp` builds a new runtime with one profile and the secrets of that launch. Without `customAcp` it returns `undefined`. It shares the spawner, logger and command preparer with the built-in runtime.
- **Approvals:** the sink comes with each open request, as for the built-in profiles. A spec opens a session in `yolo` and shows that the permission reaches the sink with the title `Custom agent "Agent A": Run tests`.
- **`load: true`:** this only allows an attempt; the runtime still checks what the agent advertises. Stop always ends a custom agent process, so without it a chat could not be read back.
- **`providerSessions`:** dynamic. It contains `custom-acp` only while one or more entries exist. The value follows the store's change event, so a routing decision does not parse the list again.
- **`authLane`:** it now accepts only the built-in profiles, so a custom agent can never reach `getAdapter`. See the first gap.

## Item 3: orphan sweep

- `PROFILE_BINARIES['custom-acp']` is `undefined`, so its ledger row has no `expectedImage`.
- A custom agent **is** still swept: the ledger store probes the real image and creation time after each spawn, and the sweep matches those.
- `provider-session-contracts` needed no change.

## Decisions

All are reversible.

| Decision | Reason |
| --- | --- |
| No `custom-acp` row in `auth:getAuthStatus` | **Differs from the brief** ("always ready"). One always-ready row would set `hasAnyAuth` and `hasAnyCredential` in the renderer, which changes onboarding. The plan puts per-agent status rows in P2 |
| The composition resolves the store only if it is registered | A failed settings registration then disables only the custom agents |
| The store logs dropped entries with `console.warn` | `platform-electron` and `bootstrap.ts` already do this at that point. The message has no value from the entry except a valid id |

## Verification

Through `scripts/verify.mjs --exec --light`. Logs: `.ptah/tmp/p1-b3b-*.log`.

| Check | Result |
| --- | --- |
| tsc `ptah-electron` app and spec, `cli-engine` lib (after the B3a report) | pass, 0 errors |
| tsc `platform-electron` lib and spec | pass |
| jest composition, container smoke, native chat core (after the B3a report) | 169 passed |
| jest composition, container smoke, rpc-surface (before the B3a report) | 183 passed |
| jest custom-acp-composition, orphan-sweep, pid-ledger-store, bootstrap.cursor-key | 42 passed |
| jest electron-settings-registration | 1 passed |
| eslint, 13 files | 0 errors, 2 `max-lines` warnings (`provider-session-composition.ts`, `bootstrap.ts`) |
| di-lint; degradation audit | OK; 0 unsuppressed sites |

- ESLint skipped the module-boundary rule, because no Nx project graph is cached.
- Not run: tsc for `platform-cli` and `settings-core` on their own, and any check in the running app.

## Gaps

1. **P2 must add the status rows.** Until then the renderer gets no sign that a custom agent is ready.
2. **Orphan sweep, two cases.** If Ptah crashes before the identity probe ends, the agent is not stopped: the row is kept for 3 starts, then dropped and logged. If a start script replaces itself with another program after the probe, the image no longer matches and the sweep leaves the process alone. The second case also applies to the built-in agents.
3. **Deleting an agent does not close its running chat.** The process lives until the chat ends or the next open. The pool has no call to retire one provider's sessions, except for keys.
4. `provider-session-composition.ts` was already over the line limit and grew by about 65 lines.
