# Remote RPC method audit (Claude)

Scope: every name in `RPC_METHOD_NAMES` (`libs/shared/src/lib/types/rpc.types.ts`,
`RPC_METHOD_ENTRIES`), checked against C1-C5 for a remote (WebSocket) caller.
Gate: `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts`.

## Counts

| Bucket | Count |
| --- | --- |
| Methods in `RPC_METHOD_NAMES` | 544 |
| `remoteAccess:*` (REMOTE_FORBIDDEN, unchanged) | 10 |
| Host-only before this change | 22 |
| Host-only added by this change | 55 |
| Host-only after this change (`REMOTE_HOST_ONLY_METHODS.size`) | 77 |
| Allowed, with a parameter check | 2 (`agent:setConfig`, `agent:permissionResponse`) |
| Allowed | 457 |

`agent:setConfig` now refuses `codexAutoApprove` (existing), `mcpExternalCallerAccess` and
`browserAllowLocalhost` (new, C5), and returns REMOTE_FORBIDDEN even when the value is `false`.
The `settings:set` codexAutoApprove special case was removed because the whole method is now
host-only.

## Methods blocked by this change (HOST_ONLY)

Handler locations are the registration or METHODS-list line. Most handlers live under
`libs/backend/rpc-handlers/src/lib/handlers/` (written below as `h/`).

### C1: host files outside the root policy

| Method | Criterion | Handler | Evidence |
| --- | --- | --- | --- |
| `file:read` | C1 | h/file-rpc.handlers.ts:70 | `fileSystem.readFile(params.path)` with no root check: any absolute path is read |
| `file:exists` | C1 | h/file-rpc.handlers.ts:81 | `fileSystem.exists(params.path)` with no root check: probes any host path |
| `workspace:registerFolder` | C1 | h/workspace-rpc.handlers.ts:274 | `createWorkspace(params.path)` + `addFolder` for any path. `FileLinkRootPolicy` trusts `getWorkspaceFolders()`, so registering `/` or `~` makes `file:viewContent`/`file:saveContent` reach any file |

### C2: host execution, directly or through config the host runs later

| Method | Criterion | Handler | Evidence |
| --- | --- | --- | --- |
| `mcpDirectory:install` | C2 | h/mcp-directory-rpc.handlers.ts:223 (review) | Writes stdio `command`/`args` with provenance `user` (mcp-install.service.ts:265): auto-approved command execution |
| `mcpDirectory:setStdioApproval` | C2 | h/mcp-directory-rpc.handlers.ts:162 | Approves a stdio server: the approval itself |
| `mcpDirectory:makeGlobal` | C2 | h/mcp-directory-rpc.handlers.ts:163 | Copies an MCP server into global config, so every workspace spawns it |
| `agent:installCli` | C2 | h/cli-setup-rpc.handlers.ts:73 | Runs a CLI installer process on the host |
| `ptahCli:create` | C2 | h/ptah-cli-rpc.handlers.ts:77 | Writes a Ptah CLI agent definition the host later launches |
| `ptahCli:update` | C2 | h/ptah-cli-rpc.handlers.ts:78 | Same, for an existing definition |
| `cron:create` | C2 | h/cron-rpc.handlers.ts:91 | Schedules an unattended agent run (`prompt`, line 136) |
| `cron:update` | C2 | h/cron-rpc.handlers.ts:92 | Rewrites a scheduled job's prompt or schedule |
| `cron:toggle` | C2 | h/cron-rpc.handlers.ts:94 | Re-enables a disabled job |
| `cron:runNow` | C2 | h/cron-rpc.handlers.ts:95 | Runs a job now, without an attended turn |
| `plugins:add-marketplace` | C2 | h/plugin-rpc.handlers.ts:661 | Registers any `owner/repo` as a plugin source |
| `plugins:install-external` | C2 | h/plugin-rpc.handlers.ts:711 | Two-call consent: the consent token goes back to the caller, so a remote caller completes its own consent. Installs plugin hooks, skills and agents |
| `plugins:replace-kept-items` | C2 | h/plugin-rpc.handlers.ts:1066 | Applies approval ids and overwrites local items with plugin items |
| `plugins:save-config` | C2 | h/plugin-rpc.handlers.ts:414 | Enables plugins and re-junctions their skills immediately |
| `plugins:resolve-config-home` | C2 | h/plugin-rpc.handlers.ts:1153 | Adopts a folder's saved plugin settings (enables what they list) |
| `skillsSh:install` | C2 | h/skills-sh-rpc.handlers.ts:181 | Installs third-party skills, which may contain scripts |
| `skillsSh:makeGlobal` | C2 | h/skills-sh-rpc.handlers.ts:183 | Promotes a skill to every workspace |
| `harness:apply` | C2 | h/harness-rpc.handlers.ts:210 | Writes agents, skills, MCP and hook config |
| `harness:create-skill` | C2 | h/harness-rpc.handlers.ts:587 | Writes a skill into the harness |
| `harness:repairBlocked` | C2 | h/harness-rpc.handlers.ts:231 | Consent-gated repair. The consent comes from the caller |
| `harness:set-skill-selection` | C2 | h/harness-rpc.handlers.ts:236 | Enables skills |
| `wizard:install-skills-with-consent` | C2 | h/setup-rpc.handlers.ts:328 | Installs registry skills. The consent comes from the caller |
| `wizard:submit-selection` | C2 | h/wizard-generation-rpc.handlers.ts:182 | Generates and writes custom agents and skills |
| `wizard:retry-item` | C2 | h/wizard-generation-rpc.handlers.ts:186 | Regenerates one of those items |
| `capabilities:setEnabled` | C2 | h/capability-rpc.handlers.ts:166 | Enables an MCP server, skill or plugin (including project `.mcp.json` entries the user never enabled) |
| `diagnostics:go-vet-consent-set` | C2 | h/diagnostics-consent-rpc.handlers.ts:7 | Grants the consent that lets the host run `go vet` in the repository |
| `settings:set` | C2, C3, C5 | h/settings-rpc.handlers.ts:245 | The allow-list (`isFileBasedSettingKey`) admits `ptahCliAgents`, `provider.custom.entries`, `provider.<id>.baseUrl`, `browser.recordingDir`, `skillSynthesis.skillsRoot`, `mcp.externalCallerAccess`, `gateway.*.allowed*`, any `app.`/`workspace.` key. A per-key denylist would be fragile |
| `file:open` | C2 | h/file-open-rpc.handlers.ts:44 | Launches the host's external editor process. Same as the existing host-only `editor:openFile` |

### C3: secrets

| Method | Criterion | Handler | Evidence |
| --- | --- | --- | --- |
| `settings:get` | C3 | h/settings-rpc.handlers.ts:206 | Returns any `ptah.<key>` value unfiltered, including the plaintext `provider.cursor.apiKey` and the `gateway.*.tokenCipher` values |
| `llm:setProviderBaseUrl` | C3 | h/llm-rpc-app.handlers.ts:217 | Points a provider that has a stored API key at a new endpoint, so the next request sends that key to the caller's server |

### C5: desktop-only security state

| Method | Criterion | Handler | Evidence |
| --- | --- | --- | --- |
| `agent:e2eSeedPermission` | C5 (test seam) | h/agent-rpc.handlers.ts:1497 | Test-only hook that creates a pending permission request; gated on `PTAH_E2E`. Blocked as defense in depth |
| `skillSynthesis:restoreQuarantinedAgent` | C5, C2 | h/skills-synthesis-rpc.handlers.ts:180 | Lifts a quarantine on a custom agent |
| `gateway:start` | C5 | h/gateway-rpc.handlers.ts:81 | Opens the Telegram/Discord/Slack control channel into agent sessions |
| `gateway:setToken` | C5 | h/gateway-rpc.handlers.ts:83 | Rebinds the gateway to a bot the caller controls |
| `gateway:approveBinding` | C5 | h/gateway-rpc.handlers.ts:85 | Grants an external chat identity control of sessions |
| `gateway:setAllowList` | C5 | h/gateway-rpc.handlers.ts:90 | Widens who may drive the agent |
| `gateway:setDiscordAppId` | C5 | h/gateway-rpc.handlers.ts:92 | Rebinds the Discord application |
| `gateway:registerDiscordCommands` | C5 | h/gateway-rpc.handlers.ts:93 | Publishes commands for that application |
| `gateway:attachSession` | C5 | h/gateway-rpc.handlers.ts:95 | Hands a session to an external chat binding |
| `machines:add` | C5, C2 | remote-machines/src/lib/machines-rpc.handlers.ts:188 | Adds an SSH target the host will connect to |
| `machines:pair` | C5 | machines-rpc.handlers.ts:193 | Pairs a remote machine |
| `machines:pairViaSsh` | C2, C5 | machines-rpc.handlers.ts:198 | Host spawns ssh with the user's keys |
| `machines:remove` | C5 | machines-rpc.handlers.ts:203 | Removes a machine and its credential |
| `machines:draft.create` | C5 | machines-rpc.handlers.ts:304 | Starts an SSH profile draft |
| `machines:draft.update` | C2, C5 | machines-rpc.handlers.ts:310 | Edits the SSH profile (host, user, key path, proxy) |
| `machines:draft.cancel` | C2 | machines-rpc.handlers.ts:317 | Runs tunnel cleanup over ssh |
| `machines:draft.save` | C5 | machines-rpc.handlers.ts:325 | Persists the profile |
| `machines:hostKey.observe` | C2 | machines-rpc.handlers.ts:340 | Host connects out to a caller-chosen target |
| `machines:hostKey.confirm` | C5 | machines-rpc.handlers.ts:350 | Trusts a host key |
| `machines:tunnel.install` | C2 | machines-rpc.handlers.ts:365 | Installs and runs the tunnel on the remote machine |
| `machines:tunnel.cleanup` | C2 | machines-rpc.handlers.ts:411 | Runs cleanup commands over ssh |
| `machines:profile.apply` | C5 | machines-rpc.handlers.ts:440 | Saves an SSH profile against a host-key observation |

Already host-only before this change (22): `settings:export`, `settings:import`,
`quality:export`, `enhancedPrompts:download`, `file:save-dialog`, `workspace:addFolder`,
`file:pick`, `file:pick-images`, `artifacts:openLink`, `db:openBindingFolder`,
`mcpDirectory:connectOAuth`, `auth:codexLogin`, `agent:openCliSignIn`,
`provider:startAccountSignIn`, `editor:openFile`, `editor:openWorkspace`, `editor:openMerge`,
`displayWindow:open`, `displayWindow:close`, `gitWindow:open`, `gitWindow:close`,
`command:execute`.

## C4: permission raises

The guard is `PermissionTransitionGuard` (`serialize`/`check`). It covers `settings:set` for the
permission keys (settings-rpc:305), `settings:import` (:496), `config:model-set` with
`autopilot` (config-rpc:343), `config:autopilot-toggle` (:410) and `agent:setConfig` (agent-rpc:842).
Both `settings:set` and `settings:import` are host-only now, so the guard paths that remain
reachable remotely are `config:autopilot-toggle`, `config:model-set` and `agent:setConfig`. I did
not re-verify that the guard is complete for chat-level permission parameters, such as a
`permissionLevel` passed on `chat:start` or inherited by child sessions
(child-chat-session-host.adapter.ts:127). Check that separately.

## Borderline: allowed, with reasoning

1. **`workspace:switch`** (workspace-rpc:373 → `WorkspaceContextManager.switchWorkspace`,
   vscode-core workspace-context-manager.ts:126). This is a C1 hole: when the path is not
   registered, the method calls `createWorkspace(path)` for any path, which widens the
   file-policy roots just like `registerFolder`. It was not blocked because the remote sidebar
   uses it to switch between workspaces that are already open (`core/.../electron-layout.service.ts`),
   which is core session flow. **Decision needed.** Recommendation: a scoped variant (or a
   handler change) that refuses a path that is not already registered when the caller is
   remote.
2. **`chat:start` / `chat:continue` with an arbitrary workspace path.** The agent's read tools
   may be auto-allowed inside its cwd, so this is the same root question as item 1. Same fix.
3. **`file:saveContent`** (file-edit-rpc:114). Root-policied, edits existing files only, and
   refuses `.git`. It can still edit an existing `.claude/settings.json` hook, `.mcp.json` or
   `.vscode/tasks.json` inside the workspace, which is C2 through config. It is kept as a
   remote editor. P2: refuse the agent-config paths for remote callers.
4. **`file:viewContent` / `file:viewBinary`.** Root-policied (`FileLinkRootPolicy`) and
   allowed. They are only as safe as the roots: see item 1.
5. **`provider:addCustomEntry` / `provider:updateCustomEntry`.** If an update can change
   `baseUrl` while keeping the stored key, it is the same exfiltration as
   `llm:setProviderBaseUrl`. Not verified. P2: require the key again when `baseUrl` changes.
6. **`agent:setConfig` `decisionModel`.** It can carry a custom endpoint. A saved custom key
   may bind to a new endpoint (`DECISION_MODEL_CUSTOM_KEY_NEEDS_ENDPOINT`, rpc-agents.types.ts:455).
   Not verified, so not refused.
7. **`machines:retry`, `machines:inventory`, `machines:storage.preflight`, `machines:sshAliases`.**
   These are read or probe calls to machines that are already paired, using the saved profile.
   They make the host run ssh, but with no new target. Allowed.
8. **`machines:session.*`, `machines:permission.respond`.** Allowed: they are chat rights on a
   paired machine.
9. **`memory:restoreQuarantined`.** Reverses the memory prompt-injection quarantine. It is not
   execution, but it is a safety state. Consider blocking it together with
   `skillSynthesis:restoreQuarantinedAgent`.
10. **`skillSynthesis:applyProposal`, `saveCloneBody`, `revertEnhancement`, `rebaseClone`.**
    These write skill markdown bodies only, not scripts. The agent's tool use stays behind
    approval. Allowed.
11. **`review:setBotToken`, `review:updateSettings`, `review:respondToFinding`, `git:push`.**
    These act outward (GitHub) but are not C1-C5. Allowed.
12. **`db:reset`, `indexing:acknowledgeDisclosure`, `update:*`.** Destructive or consent-like,
    but they are app state, not security state. Allowed.
13. **`mcpDirectory:probeOAuthDiscovery`.** The host fetches a caller-supplied URL (SSRF
    shape). It is not C1-C5. Allowed. P2: restrict it to directory entries.
14. **`plugins:uninstall-external`, `plugins:remove-marketplace`, `skillsSh:uninstall`,
    `mcpDirectory:uninstall`, `cron:delete`, `harness:remove`, `gateway:stop`,
    `gateway:blockBinding`, `gateway:detachSession`.** These only remove or restrict.
    Allowed.
15. **`harness:start-new-project`, `harness:reconcile`.** These enable a bundled plugin or
    re-apply state that already exists. Allowed.
16. **`context:getAllFiles` / `context:getFileSuggestions`.** They take a `workspaceRoot`, but
    `ContextOrchestrationService` fails with `WorkspaceRootMismatchError` when that root
    cannot be served. They return file names only. Allowed.

## Remote UI impact (renderer reused over WebSocket)

None of the blocked methods is on the core chat send, stream, permission or session path.
Calls that now get HOST_ONLY:

| Method | Caller | Effect | P2 |
| --- | --- | --- | --- |
| `settings:get` | chat/.../artifact-message-handler.service.ts | Artifact auto-open falls back to its default (caught) | Remote key allow-list variant |
| `settings:get`, `settings:set` | settings pages (ptah-ai, advanced, providers), git-ui open-in and comparison-bar, skill-synthesis-ui, dashboard thoth-status | Remote settings are read-only or fail | Remote key allow-list variant |
| `file:open` | chat/.../file-link-router.service.ts, review-findings.store.ts | Clicking a file link in remote chat does not open the host editor | Open in the remote viewer (`file:viewContent`) instead |
| `harness:apply` | chat/.../harness-chat-proposal.store.ts | A harness proposal in chat cannot be applied remotely | Keep it desktop-only |
| `gateway:attachSession` | chat/.../send-to-messaging.component.ts | "Send to messaging" fails remotely | Keep it desktop-only |
| `workspace:registerFolder` | core/.../electron-layout.service.ts | Cannot register a new folder remotely | None |
| `llm:setProviderBaseUrl`, `ptahCli:create/update`, `agent:installCli` | core provider and CLI setup services | Provider and CLI setup is desktop-only | None |
| marketplace, onboarding, setup-wizard, cron-scheduler-ui, messaging-gateway-ui, machines-ui | the blocked methods above | These admin surfaces are desktop-only | None |

Not blocked, needs a decision: `workspace:switch` (borderline item 1).
