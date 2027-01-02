# Batch B3a report: rpc-handlers host side of custom ACP agents

Verdict: all 8 items are done. Type checks, lint and focused tests pass, and the 3 type errors that
B1 left in `rpc-handlers` are gone. Nothing was run against a real agent process.

## Files

Under `libs/backend/rpc-handlers/src/`:

- CREATED `lib/chat/provider-session-host/custom-acp-agents-port.ts`: the port and its types
- CREATED `lib/chat/provider-session-host/custom-acp-open.ts`: entry lookup, launch checks, base env
- MODIFIED `lib/chat/provider-session-host/provider-session-pool.ts` (+ spec)
- MODIFIED `lib/chat/provider-session-host/provider-session-open-request.ts` (+ spec)
- MODIFIED `lib/chat/provider-session-host/provider-session-start-options.ts` (+ spec)
- MODIFIED `lib/chat/provider-session-host/provider-session-chat-host-ports.ts` (+ spec)
- MODIFIED `lib/chat/session/chat-carry-over.service.ts` (+ `chat-carry-over.provider-session.spec.ts`)
- MODIFIED `lib/handlers/provider-rpc.handlers.ts`: the `custom-acp` skip
- MODIFIED `index.ts`: type exports only. Not in the write set by name; B3b needs them.

Under `libs/backend/agent-sdk/src/lib/provider-session/`:

- MODIFIED `provider-session-error-mapping.ts`. Prettier also rewrapped two statements in it.
- CREATED `provider-session-error-mapping.spec.ts`

## Contract for B3b

Exported from `@ptah-extension/rpc-handlers`:

```ts
interface CustomAcpLaunch { entry: CustomAcpAgentEntry; secretEnv: Readonly<Record<string, string>> }
interface CustomAcpOpen { launch: CustomAcpLaunch; binaryPath: string }
interface CustomAcpAgentsPort {
  get(id: string): CustomAcpAgentEntry | undefined;   // agent id, not provider id
  list(): readonly CustomAcpAgentEntry[];
  getSecretEnv(id: string): Promise<Record<string, string>>;
  secretEnvState(id: string): Record<string, 'set' | 'missing'>;
  resolveCommand(command: string): Promise<string | undefined>;
}

// ProviderSessionPoolDeps
runtimeFor: (
  profile: ProviderSessionProfileId,
  keyRevision?: number,
  providerId?: string,
  customAcp?: CustomAcpLaunch,
) => ProviderSessionPoolRuntime | undefined;

// Optional dependency, same name in both places
ProviderSessionOpenRequestDeps.customAcpAgents?: CustomAcpAgentsPort
ProviderSessionChatHostPortsDeps.customAcpAgents?: Pick<CustomAcpAgentsPort, 'get'>
```

- `runtimeFor` must build a new runtime for each call that has `customAcp`, and return `undefined`
  for `custom-acp` without it.
- Pass the port to **both** deps. Without it in the host ports, sessions stay private and get no
  Ptah tools, whatever the entry says.
- I read B3b's current `provider-session-composition.ts`. It already matches all three points.

## Behaviour

- **Order of an open:** the pool reuses a live process first and then reads nothing. Otherwise it
  calls the new `request.resolveCustomAcp()`, then `runtimeFor`, then closes the old process, then
  builds and spawns. A refused launch thus keeps the live process and spawns nothing.
- **Refusals:** unknown entry, absent port, missing program, missing secret or storage failure all
  give `unavailable` / `acquire`. The message is fixed and the original error is dropped, so no
  secret can leak through it. It also does not tell the user which of these cases occurred.
- **Edit or delete during an open:** the open is refused (`assertCurrent`).
- **Text from Ptah:** the open never has `instructions` or the Ptah MCP hint, even with Ptah tools on.
- **History reads** use the entry's `ptahTools`, because they can have no open options.
- **Model:** `seed.model`, the same source as the other profiles. The value `default` is dropped.
- **Privacy:** `backgroundUse: 'off'` goes from `resolve()` through `prepare()` to
  `ProviderSessionOpenOptions`. A host-ports spec covers it. An unknown entry also gives `'off'`.
- **Carry-over:** `evaluate()` refuses an `acp-<id>` target before the old chat is read. The check
  hides the offer and the click answers `NOT_ELIGIBLE`.

## Decisions

All are reversible.

| Decision | Reason |
| --- | --- |
| The pool caches no custom runtime; it asks `runtimeFor` at each open | Secrets can change, and the profile holds them |
| A live process is reused only for the same provider id | One agent never gets another agent's process |
| `openOptionsKey` also hashes `id`, `name`, `command`, `args`, `env`, `secretEnvNames`, `ptahTools` | An edited agent restarts on the next send. Icon and `backgroundUse` do not restart it |
| `ptahMcp` also needs Ptah's server to be on in the workspace capability policy | **Differs from the brief**, which names only `ptahTools === 'on'`. The user can turn the server off for a workspace |
| `mcpToolProfile` is passed on when Ptah tools are on | **Addition to the brief.** Without it, an `apps` chat would get the full coding tools |
| No harness sync for custom agents | They get no Ptah skills or instructions |

### Base environment allow-list

`customAcpBaseEnv` filters `deps.baseEnv()`. Names are compared without case.

- All systems: `PATH HOME USER LOGNAME SHELL LANG LANGUAGE LC_* TZ TERM TMPDIR TMP TEMP
  XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR`
- Windows: `SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PATHEXT OS USERNAME USERPROFILE HOMEDRIVE HOMEPATH
  APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86)`

The spec plants `ANTHROPIC_API_KEY`, `PTAH_MCP_TOKEN`, `PTAH_HOME`, `GITHUB_TOKEN`, `HTTPS_PROXY` and
`NODE_OPTIONS`, and none of them passes.

## Verification

Through `scripts/verify.mjs --exec` (light, except the audit). Logs: `.ptah/tmp/p1-b3a-*.log`.

| Check | Result |
| --- | --- |
| tsc rpc-handlers lib and spec, agent-sdk lib and spec, cli-engine lib | pass, 0 errors |
| jest pool, open-request, start-options, host-ports | 201 passed |
| jest pool fake-acp, history-port, carry-over provider-session, permission-write-sites | 95 passed |
| jest provider-rpc handlers, carry-over service | 155 passed |
| jest agent-sdk error-mapping | 5 passed |
| eslint, 16 files | 0 errors, 2 `max-lines` warnings (`provider-session-pool.ts`, `provider-rpc.handlers.ts`) |
| degradation audit | 0 unsuppressed sites |

- After a last small edit to `custom-acp-open.ts` and `provider-session-open-request.ts`, I ran again
  only the lib tsc, eslint on those two files, and the open-request and pool specs (138 passed).
- ESLint skipped the module-boundary rule (no cached project graph).
- Not run: tsc for `apps/ptah-electron` and `platform-cli`. B3b was editing the app.

## Gaps

1. **A changed secret value does not restart a live process.** It applies at the next open, because the
   port has no secret revision.
2. **Proxy, CA, `DISPLAY` and D-Bus variables are not inherited.** An agent behind a proxy, or one that
   signs in through the desktop keyring, needs them in its own entry.
3. **Ptah can still add text to a prompt in `chat-session.service.ts`** (outside the write set, not
   changed): a phase launch appends its phase and skill text, and a follow-up can get a note about
   interrupted subagents. I did not test either with a custom agent.
4. `provider-session-pool.ts` was already over the line limit and grew by about 45 lines.
