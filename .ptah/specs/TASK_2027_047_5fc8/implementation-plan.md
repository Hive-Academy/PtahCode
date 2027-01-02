# Implementation Plan - TASK_2027_047_5fc8

This is a program plan. Each phase is one child task and one pull request. The
phase table lives in [context.md](./context.md). Each child task's architect
refines its own phase from this plan, and must re-open every citation before
relying on it.

**Evidence labels** (every claim carries one):

- **V**: opened and read while writing this plan, at base `9b5725ae6d`.
- **R**: reported at that line by a read-only survey of the tree made during
  this plan. Re-open it before building on it.
- **A**: an assumption. The check that resolves it is given with it.

## Inputs and constraints

- **Requirements used:**
  - GitHub issue #2287 with its two comments (`gh issue view 2287`)
  - GitHub issue #2016 with its contract-additions comment
  - the user decisions U1-U3 in `context.md`
  - `CLAUDE.md`
- **Corrections applied:** none. There was no earlier plan.
- **Design handoff used:** none. P2, P7 and P8 change UI; each needs a short
  design note in its child task (see "Visual surfaces").
- **Decisions:** D1-D4 were answered by the user on 2 Jan 2027 (see
  "Decisions answered by the user" at the end of this plan and `context.md`).
  No decision-critical input is missing.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Admitted ACP chat profiles are a fixed tuple `antigravity, copilot, kimi`. Each has a `PROFILE_TABLE` row: profile, `load` and MCP prefix or name. | V `apps/ptah-electron/src/di/provider-session-composition.ts:131-179` | A custom agent needs a dynamic entry, not another tuple member. |
| One ACP runtime serves all profiles. `request.profile` selects the `AcpVendorProfile` whose `vendor` matches. | V `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:80-81,139-147` | Many custom agents cannot share one `vendor` in that lookup. Build one runtime per custom agent, or key the lookup by provider id. |
| The pool resolves a runtime by `(profile, keyRevision)` only. | V `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:196-200`; V composition `:800-806` | `runtimeFor` must also receive `providerId`. This contract change is in P1. |
| The binary comes from `cliDetection.getDetection(profile)`. The open request sets `baseEnv`, `instructions`, `mcp` and `consumer: 'chat'`. | V `provider-session-open-request.ts:419-476` | A custom agent resolves its command from its own entry, not from CLI detection. |
| The profile contract has `buildSpawn(options)` for argv and env, `buildMcpServers`, `instructionsMeta`, `strictAdvertisedControls` and `vendor: CliType`. | V `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts:218-355` | A generic profile is a factory `createCustomAcpProfile(entry)` that returns an `AcpVendorProfile`, with `strictAdvertisedControls: true`. |
| Chat permission requests go to the approval sink. In live `yolo`, a request that has a `kind` other than `switch_mode` is auto-allowed through `decideAcpPermission(..., {autoApprove: true})`. | V `acp-session-runtime.ts:1006-1079`; V `acp-permission-policy.ts:83-124` | Always-ask means the custom profile skips the `yolo` short-cut. P1 adds a profile flag `alwaysAsk`. |
| The chat runtime sets `autoApprove: false` and routes to `request.approvals`. | V `acp-provider-session-runtime.ts:156-163` | A lane (no approval sink) with always-ask would refuse every request, which is why D3 exists. |
| ACP client capabilities are fixed to `fs` read and write false and `terminal: false`. | V `acp-session-runtime.ts:2190-2196` | The agent already gets no workspace files or terminal through ACP. Only MCP attachments remain to gate. |
| The instructions sent to a provider session are memory at session start, recall for the prompt, `PROVIDER_SESSION_PTAH_IDENTITY`, hints, system prompt, output style and enhanced prompts. | V `provider-session-start-options.ts:132-169` | Prompt isolation is a `resolve()` branch like `context.builtInPi` (V `:180-197`) that returns no instructions, `ptahMcp: false` and `userMcp: []`. |
| Owed instructions are put in front of the first `session/prompt` as a text block. | V `acp-session-runtime.ts:2757-2768` | With no instructions, nothing is put in front. A spec asserts the first prompt equals the user content. |
| Session end fires `sessionEndRegistry.notifyAll` for every provider-session profile except `pi`. | V `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:142-150` | This is one privacy gate site. |
| Other places that read a conversation in the background: carry-over, task-end curation, session read and handoff tools, boot scan. | R `chat-carry-over.service.ts:530-560`, R `memory-trigger.service.ts:904-1010,1888`, R `task-end-hook/src/lib/steps/close-curate.step.ts:271-390`, R `session-tool-handlers.ts:853-858` | "Background use off" needs a per-session mark that each consumer checks. |
| Session metadata is one JSON object under the state key `ptah.sessionMetadata`. It has an optional `providerId`. | V `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:794-830,1028` | The privacy mark is an optional metadata field. It needs no SQLite migration. |
| Custom Anthropic providers are a precedent: a settings key `provider.custom.entries` holding non-secret JSON, and `CustomProviderStore` in settings-core, which publishes to a shared cache. | V `libs/backend/settings-core/src/repositories/custom-provider-store.ts:1-57`; V `libs/backend/platform-core/src/file-settings-keys.ts:327-330,543-544`; V `libs/shared/src/lib/providers/provider-registry.ts:320-460` | Custom ACP agents use the same shape: a new settings key and a store in settings-core. The id pattern is `CUSTOM_PROVIDER_ID_PATTERN` (V `:345`). |
| Custom provider RPCs use the existing `provider:` prefix. | V `libs/shared/src/lib/types/rpc/rpc-providers.types.ts:278-289`; V `provider-rpc.handlers.ts:148-152` | The new agent RPCs go under `provider:`, with no allowlist change. |
| Provider-session provider ids are a closed tuple. The renderer offers a provider only when `auth:getAuthStatus` reports its profile row. | V `provider-registry.ts:302-313`; V `provider-session-provider-entries.ts:14-17`; V `libs/frontend/core/src/lib/services/auth-state.service.ts:229,365-370` | Custom agents need dynamic provider entries and per-agent status rows. This is a contract change in P1 and P2. |
| Spaces store a protected secret through `ISecretStorage.storeProtected`, and refuse when the backend is not `protected`. | R `apps/ptah-electron/src/spaces/space-connection-store.ts:46-48,291-307`; R `libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:13-24` | The pattern for secret env values (P1) and the agent key (P5). |
| Space state keys are `spaces.manifest.<id>`, `spaces.allowedHosts.<id>` and `spaces.lastPath.<id>`. Removing a connection deletes the whole `spaces.*` prefix. | R `space-connection-store.ts:31-44,240-289` | New per-Space keys (agent, chat, width) are cleaned up with no extra code. |
| `ISpaceHost` is an Electron-only port with no method that returns a key. | V `libs/backend/platform-core/src/interfaces/space-host.interface.ts:20-61` | New host calls (save-file, agent connection) are added here. |
| A Space turn requires a desktop source, `surfaceMode`, the `apps` tool profile and no `ptahCliId`. | V `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts:341-365` | P3 allows a custom-agent provider; P4 removes the desktop-only refusal. |
| At dispatch, `spaceSnapshotAtDispatch` binds the session alias and shares the snapshot for the tools. | V `chat-session.service.ts:2045-2066` | A custom agent gets the snapshot as prompt content instead, because it has no Ptah MCP. |
| Every `space:*` method is `HOST_ONLY`. | V `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:273-283` (policy kinds at `:34-54`); V `remote-rpc-gate.spec.ts:112-121` | P4 changes these rows. |
| The Space document URL is `ptah-space://<host>/s/<key>/index.html`, an Electron custom scheme. | V `libs/shared/src/mcp-apps-contracts/space-path.ts:19,86-92`; V `apps/ptah-electron/src/spaces/space-protocol.ts:2,25,79-80` | A remote browser cannot load it. P4 needs a document route on the remote HTTP host (D2). |
| The frame gets `sandbox="allow-scripts allow-same-origin"` and `allow=""`. | V `libs/frontend/spaces/src/lib/components/space-frame-host.component.ts:160-167` | Sandbox attributes for a remote frame (P4) and clipboard (P9). |
| Bridge request whitelist: `ui/initialize`, `ping`, `tools/call`, `resources/read`, `ui/open-link`. Extension object `{'ptah.live/space': {version: 1}}`. | R `space-bridge.schemas.ts:18-20,107-113,258-270`; R `libs/frontend/spaces/src/lib/bridge/space-bridge.ts:250-347` | P6 and P9 add requests here. P6 adds `prompt: true` and `chatOpen`. |
| `supportsOpenLink = false`, and `openLink()` answers -32601. | R `libs/frontend/spaces/src/lib/bridge/rpc-space-host-port.ts:31,93-101` | P9. |
| The dock is 380 lines, with `turns` and `streaming` signals and `chat:start` or `chat:continue` calls with `spaceTurn`. It aborts on destroy and scrolls to the end on every render. | R `space-chat-dock.component.ts:161-166,262-289,292-359` | P7 replaces it with the shared chat view. |
| The main chat composer sends through `chatStore.sendOrQueueMessage`, which has no `spaceTurn`. The host tokens `SESSION_CONTEXT`, `SESSION_START_GUARD` and others exist. | R `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:2159-2165`; R `libs/frontend/chat/src/lib/tokens/session-context.token.ts:10-96`; R `session-embed.component.ts:64-80` | P7 adds one injectable turn-context token, instead of copying the composer. |
| The Space menu has 16 Lucide names and falls back to `AppWindow`. A duplicate map exists for the nav tabs. | R `libs/frontend/spaces/src/lib/components/space-menu-icons.ts:21-44`; R `libs/frontend/chat/src/lib/components/templates/space-tab-icons.ts` | P8 builds one shared icon map. |
| The renderer hides Spaces for remote clients in the shell tabs, the Apps page connection manager and the route guard. | V `electron-shell.component.ts:1121`; V `apps-page.component.ts:402`; R `apps/ptah-extension-webview/src/app/app.routes.ts:169-176` | P4 renderer changes. |
| The latest SQLite migration is `0108_bot_run_attachments.ts`. No Space table exists. | R `libs/backend/persistence-sqlite/src/lib/migrations` | No phase needs a migration (see "Data changes"). |

## Architecture decision

- **Chosen approach:**
  - A custom ACP agent is a user-defined provider entry. It follows the
    custom-provider precedent: non-secret metadata in settings, secrets in
    protected storage.
  - One new provider-session profile id, `custom-acp`, serves every such agent.
    Each agent gets its own provider id `acp-<agentId>` and its own runtime,
    built from a generic `AcpVendorProfile` factory.
  - Privacy is a property of the session. It is stamped at session creation from
    the agent's switch, and every background consumer checks it, so a later
    toggle or a deleted agent never exposes an earlier conversation.
  - Spaces bind to an agent by a per-Space state key.
  - The agent connection of P5 is a host-side proxy exposed through Ptah's own MCP
    server to that Space's session only. This matches how `ptah_space_*` are
    scoped today.
- **Rationale:**
  - It reuses the two proven patterns: the custom provider store, and the Space
    tool scoping in the protocol dispatcher (R `protocol-dispatcher.ts:722-731,1085-1094`).
  - It keeps `acp-runtime` vendor-neutral, as its header demands (V
    `acp-vendor-profile.ts:1-9`).
  - It puts every key behind a host port that never returns it (V
    `space-host.interface.ts:20-25`).
- **Rejected alternatives:**
  1. **One profile id per custom agent, added to `ProviderSessionProfileId`.**
     That type is a closed `as const` tuple in shared (V
     `provider-session-profile.types.ts:8-25`), so this is impossible for
     user-defined ids.
  2. **Give the agent connection's URL and key to the agent session as a user MCP
     server with a header.** The key would sit in the agent's MCP config, where an
     agent with a shell can read it. It also conflicts with "never shown to a
     model" (D4).
  3. **Extend the Space dock copy.** The issue rejects this explicitly (#2287
     section 3).
  4. **Make "background use off" a live lookup of the agent setting.** A later
     toggle would expose past chats, and a deleted agent would leave its sessions
     unclassified.
- **Assumptions:**
  - **A1.** `CliType` can take a `custom-acp` member, or `AcpVendorProfile.vendor`
    can be widened, without breaking lane code. Check: `tsc` on
    `libs/shared/tsconfig.lib.json` and `libs/backend/cli-agent-runtime/tsconfig.lib.json`
    after the change; grep exhaustive `switch (cli)` sites in `cli-agent-runtime`.
  - **A2.** Settings keys `provider.acp-<id>.selectedModel` route to the file
    store. Check the `PROVIDER_SCOPED_*` patterns in `file-settings-keys.ts`
    (named at V `provider-registry.ts:336-343`).
  - **A3.** The `SessionMetadata` parser keeps an unknown optional field. Check the
    parse path near `session-metadata-store.ts:1028`.
  - **A4.** The MCP protocol dispatcher can relay `notifications/progress` and
    cancellation for a proxied tool call, with a per-call timeout above 120 s.
    Check `http-mcp-server.service.ts` and `protocol-dispatcher.ts` for progress
    tokens and timeouts.
  - **A5.** Remote WS clients receive `space:navigate` pushes with
    `event.source === null`. Check `rpc-space-host-port.ts:142-172` against the
    remote renderer transport.
  - **A6.** Skill synthesis reads only task spec folders, not transcripts. Check
    `libs/backend/skill-synthesis` harvest inputs.
- **Effect on existing code:**
  - The built-in profiles are untouched.
  - The pool's `runtimeFor` signature grows a `providerId`.
  - The Space dock is deleted in P7.
  - The remote `HOST_ONLY` rows for Spaces become shared rows in P4.

## Component specifications

Each phase is a component set. The files listed are the expected write set.
A child architect may narrow it.

### P1. Custom ACP agent runtime, always-ask, prompt isolation, privacy gates

Backend only. No UI, no RPC.

- **Purpose:** run a user-defined ACP agent as a main-chat provider. Nothing is
  sent to it except the user's content, every permission goes to the user, and
  no background consumer reads its conversations.
- **Responsibilities:**
  1. **Entry schema**, in shared, next to the custom provider schemas:
     - `CustomAcpAgentEntry`: `{ id, name, icon?, command, args: string[], env: Record<string,string>, secretEnvNames: string[], backgroundUse: 'off' | 'on' (default 'off'), ptahTools: 'off' | 'on' (default 'off'), createdAt? }`.
     - `id` matches `CUSTOM_PROVIDER_ID_PATTERN`, and the provider id is `acp-<id>`.
     - `command` is an absolute path or a bare name resolved with `which`. It is
       never run through a shell.
     - `args` is an argv array with bounded length.
     - Env names are checked against a denylist (`PATH`, `NODE_OPTIONS`,
       `LD_PRELOAD`, `DYLD_*`, `ELECTRON_*`). Secret values never appear in the
       entry.
  2. **`CustomAcpAgentStore`** in `settings-core`:
     - It reads and writes the settings key `provider.customAcp.entries`. This is
       a settings-schema change.
     - It follows `CustomProviderStore`: a non-throwing load, and malformed
       entries are preserved.
     - It publishes the agents to a shared registry cache, so
       `getAnthropicProvider('acp-<id>')` and the provider-session lookups resolve.
  3. **Secret env values** use `ISecretStorage.storeProtected` under
     `ptah.acpAgents.env.<id>.<NAME>`. The store refuses when the backend is not
     `protected`, as the Space store does.
  4. **`createCustomAcpProfile(entry)`** in `libs/backend/acp-runtime/src/lib/profiles/custom-acp-profile.ts`:
     - `vendor: 'custom-acp'`, `displayName: entry.name`, `strictAdvertisedControls: true`.
     - No `authMethod`, no `modeFor` and no `sessionConfig` beyond the advertised
       model.
     - `buildSpawn` returns `entry.args`, plus env from `entry.env` and the
       launch-time secrets.
     - `buildMcpServers` returns `[]` unless `ptahTools === 'on'`, and then only
       the advertised transports (the copilot precedent, R
       `copilot-acp-profile.ts:12-17`).
     - No `instructionsMeta`.
     - `cancelBehavior` is `await-reply` only when the agent advertises it (A).
       Otherwise it is `kill`.
  5. **Always-ask:**
     - A new optional profile flag `alwaysAsk: true`. When it is set,
       `answerPermission` skips the `livePermission === 'yolo'` short-cut (V
       `acp-session-runtime.ts:1040-1069`).
     - With no approval sink, it always answers `reject_once`, or cancelled (V
       `acp-permission-policy.ts:126-141`).
     - The approval card says it comes from the named custom agent.
  6. **Prompt isolation:**
     - `provider-session-start-options.ts` `resolve()` gets a `customAcp` branch,
       modelled on `builtInPi` (V `:180-197`). It returns `{ ptahMcp: ptahTools === 'on', userMcp: [], instructions: undefined }`.
     - It calls neither `buildSessionStartBlock` nor `buildBlock`.
     - The open request never adds `providerSessionPtahMcpHint` when `ptahMcp` is
       off (V `provider-session-open-request.ts:349-367`).
     - Carry-over into a custom agent session is refused, so no transcript of
       another model is put in front of it (R `chat-carry-over.service.ts`).
  7. **Runtime wiring:**
     - The composition builds one `createAcpProviderSessionRuntime({ profiles: [createCustomAcpProfile(entry)] })`
       per entry, rebuilt when the store changes.
     - `ProviderSessionPool.runtimeFor(profile, keyRevision, providerId)` returns
       the runtime for `acp-<id>`.
     - The open request builds `binaryPath` from the entry, not from
       `cliDetection`.
     - `hostCapabilities.providerSessions` includes `custom-acp` when one or more
       entries exist.
  8. **Privacy mark:**
     - At session creation, a custom-agent session with `backgroundUse: 'off'`
       writes `SessionMetadata.backgroundUse = 'off'`.
     - The mark is sticky. It is never cleared by a later toggle.
     - A shared predicate `isBackgroundUseOff(sessionId)` in agent-sdk reads it.
  9. **Privacy gates.** Each of these checks the predicate and skips:
     - `sessionEndRegistry.notifyAll` (V `provider-session-chat-adapter.ts:142-150`)
     - `curateSessionForTaskEnd` and the close-curate linked-session list (R)
     - the memory boot scan and backlog recovery (R `memory-trigger.service.ts:1888,2236`)
     - carry-over *from* the session (R `chat-carry-over.service.ts:530-560`)
     - `ptah_session_read` and the handoff tools when the target is marked (R
       `session-tool-handlers.ts:853-858`, `session-handoff.service.ts`)
     - skill-synthesis and lane-outcome harvest, if A6 shows that they read
       transcripts

     Titles stay renderer-derived from the first message, with no model call (R
     `tab-manager.service.ts:2596-2602`), so no gate is needed there. A spec pins
     that behaviour.
- **Verified contracts and entry points:**
  - V `acp-vendor-profile.ts:218-355`
  - V `acp-provider-session-runtime.ts:120-199`
  - V `provider-session-pool.ts:196-200`
  - V `provider-session-open-request.ts:382-478`
  - V `provider-session-start-options.ts:132-231`
  - V `provider-session-composition.ts:131-199,664-857`
  - V `custom-provider-store.ts:1-120`
  - V `session-metadata-store.ts:794-830`
- **Dependencies:**
  - `acp-runtime` depends on `provider-session-contracts` and shared, with no new
    edge.
  - `settings-core` depends on shared, as the custom provider store does.
  - Privacy gate sites depend on the agent-sdk predicate. `memory-curator` and
    `task-end-hook` must take it through an injected port, not a new agent-sdk
    import. Check their `project.json` tags against `eslint.config.mjs` first.
- **Integration points:** the main chat provider picker shows the agent after P2,
  through `auth:getAuthStatus` rows. The status row type becomes keyed by provider
  id for `custom-acp` (V `auth-state.service.ts:229,365-370`).
- **Failure behaviour:**
  - A missing binary, or a secret that is not protected, gives
    `ProviderSessionChatAdapterError('unavailable', 'acquire')` before any spawn.
  - A malformed entry is dropped from the cache, with a logged warning and no
    values.
  - An agent that omits an announced capability gets no call for it
    (`strictAdvertisedControls`).
- **Quality requirements:**
  - Secret env values are never in logs, settings, renderer payloads or `info`
    events.
  - The spawn uses an argv array, with no shell.
- **Verification seam:**
  - acp-runtime specs with `fake-acp-agent.ts` (R `__fixtures__`) cover:
    - the first `session/prompt` equals the user content exactly
    - `mcpServers: []` when tools are off
    - a `yolo` permission still reaches the approval sink
    - with no approval sink, the answer is `reject_once`
  - A `provider-session-start-options` spec: no memory calls for `custom-acp`.
  - One spec per privacy gate: a marked session is skipped.
  - A composition spec: `runtimeFor` by provider id.
  - Scoped verify for the changed projects, and `ptah-electron`.
- **Files:**
  - CREATE `libs/shared/src/lib/providers/custom-acp-agent.ts`
  - CREATE `libs/backend/settings-core/src/repositories/custom-acp-agent-store.ts` and its spec
  - CREATE `libs/backend/acp-runtime/src/lib/profiles/custom-acp-profile.ts` and its spec
  - MODIFY:
    - `libs/shared/src/lib/types/provider-session-profile.types.ts`
    - `libs/shared/src/lib/types/agent-process.types.ts` (A1)
    - `libs/shared/src/lib/providers/provider-registry.ts`
    - `libs/backend/platform-core/src/file-settings-keys.ts`
    - `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
    - `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
    - `libs/backend/acp-runtime/src/index.ts`
    - `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`
    - `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts`
    - `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts`
    - `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
    - `libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
    - `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts`
    - `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts`
    - `libs/backend/task-end-hook/src/lib/steps/close-curate.step.ts`
    - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tool-handlers.ts`
    - `apps/ptah-electron/src/di/provider-session-composition.ts`
    - `libs/backend/cli-engine/src/lib/container.ts`, only if the new store must be
      registered for the benchmark. Keep it building either way.

### P2. Custom ACP agent settings entry and RPC

- **Purpose:** the user adds, edits, tests and removes a custom agent. The agent
  then appears in the chat provider picker.
- **Responsibilities:**
  - **RPCs**, all under the existing `provider:` prefix, precedent V
    `rpc-providers.types.ts:278-289`:
    - `provider:listAcpAgents` returns entries with `secretEnvNames` and, per name,
      a `state: 'set' | 'missing'`. It never returns values.
    - `provider:saveAcpAgent` takes `{ entry, secretEnv?: Record<name, value> }`.
      Secret values travel only inbound. They are cleared from the form before the
      await, as the Space key form does (R `space-connections-panel.component.ts:315-395`).
    - `provider:removeAcpAgent` deletes the entry and its secrets. Existing sessions
      keep their privacy mark.
    - `provider:testAcpAgent` spawns the agent, runs `initialize` only, and returns
      the announced capabilities. It never sends a prompt.
  - **Remote policy:** `provider:listAcpAgents` is `SHARED` (it carries no values, so
    a paired device can see and pick an agent). `saveAcpAgent`, `removeAcpAgent` and
    `testAcpAgent` are `HOST_ONLY`: D1 covers Space connections, not commands that
    the desktop runs (assumption A-C1 in `context.md`).
  - **UI:**
    - A "Custom agent (ACP)" form in Providers settings. Fields: name, icon (the
      Lucide name list from P8, or the current 16 until then), command, arguments
      (one per row), environment rows with a "secret" switch, "Background use"
      (default off, with the copy from U1), "Ptah tools" (default off), and the
      permission note "Always asks".
    - Electron-only; hidden for `isRemoteClient`.
- **Verified contracts:**
  - V `provider-rpc.handlers.ts:144-155,968-1280` (the custom entry handler
    pattern)
  - V `remote-capability-registry.ts:34-54`
  - V `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
    (2241 lines)
- **Dependencies:** P1 contracts.
- **Failure behaviour:**
  - `RpcUserError` when storage is not protected, the id is a duplicate, an env
    name is denied, or the command is not found.
  - A test timeout of 15 s kills the child.
- **Quality:** the form is keyboard-operable, and secret fields are masked. No
  secret value is ever rendered back.
- **Verification seam:**
  - A handler spec: a secret is never in the result.
  - `rpc-allowlist.spec.ts` and `apps/ptah-electron/src/di/rpc-surface.spec.ts`
    pass.
  - A remote registry spec: list is `shared`, the other three rows are `host-only`.
  - A component spec.
  - Electron capture of the settings form in both themes.
- **Files:**
  - MODIFY `libs/shared/src/lib/types/rpc/rpc-providers.types.ts`, `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts` and `provider-rpc.schema.ts`, `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`, `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`, `libs/frontend/core/src/lib/services/auth-state.service.ts`
  - CREATE `libs/frontend/chat/src/lib/settings/providers/custom-acp-agent-form.component.ts` and its spec
  - MODIFY `providers-settings.component.ts`, to mount the form

**Carried over from P1 (findings of its batches), P2 must also do:**
- Renderer prompt isolation: DONE in P1 for the text Ptah adds to the user's
  message (voice, preamble, status, `ultracode:`). Still open for P2: whole messages
  that Ptah writes itself (the automatic budget hand-off message, the "resume agents"
  and "ask about conflict" buttons, the sub-agent follow-up wrapper), the default
  "What is in this image?" text, and a new chat in a background workspace. Turn off
  the automatic hand-off for custom agents; decide whether the button actions count
  as the user's content.
- Auth status: add one `auth:getAuthStatus` row per custom agent, keyed by provider
  id. P1 deliberately adds no "always signed in" `custom-acp` row.
- Deleting an agent does not close its running chat, because the session pool has no
  close-by-provider call. Add one, or refuse delete while a chat runs.
- MERGE BLOCKER for P2 (security re-review S2): the "user text only" rule is enforced
  only in the renderer (`message-sender.service.ts` `sendsUserTextOnly`) and fails open
  when the tab's provider is unknown (background workspace, tab with no stored provider
  id). Send the user's text and Ptah's additions as separate fields and let the host
  drop the additions for an isolated provider, or make the renderer read the stored
  session provider.
- The form copy must say: a secret value is removed from errors, notices, stderr and
  logs, not from the agent's own replies. The environment is trusted like the command
  (`HOME` and `NODE_EXTRA_CA_CERTS` stay allowed; loader variables are denied).
- After a restart, if the session store cannot be read, a custom session that was not
  opened in this process reads as unmarked (residual of the fail-closed design). Consider
  a durable deny-list of custom session ids.
- A restored tab with no stored `providerId` falls back to the active provider in the
  renderer gate (logic re-review M-e).
- Known P1 residuals (final re-review, `.ptah/tmp/rereview-p1-roundE.md`; none is
  Blocking or Serious): the peer messenger decides "custom sender" from the stored
  record only (F1: use `isBackgroundUseOff`); `ptah_cron_update` and `ptah_agent_spawn`
  refusals need an attributed caller session id (F2); a throw from the live-switch
  port fails the turn, which is fail-closed but unmapped (F3); the env denylist is not
  fully coherent with the base-env allow-list (F6); a stored agent that uses a newly
  denied env name is dropped on read (F7); `provider.custom.entries` is still writable
  through `settings:import` (F12). Fix them in the first P2/P3 change that touches
  those files.
- A changed secret applies only when the agent process next opens; say so in the form.
- Proxy, CA, `DISPLAY` and D-Bus variables are not inherited by a custom agent
  (minimal base env); the form should tell the user to set them in the entry.

### P3. Space names its custom agent in Open chat

- **Purpose:** "Open chat" beside a Space talks to the agent the user chose for
  that Space. Each message carries the page and the selection.
- **Responsibilities:**
  1. **Per-Space binding:**
     - The global state key `spaces.agent.<spaceId>` holds `{ providerId: 'acp-<id>' }`
       or nothing, which means the default Ptah agent.
     - It is set through the new `ISpaceHost.setSpaceAgent` method and the
       `space:setAgent` RPC, and returned in `SpaceListItem.agent`.
     - The app cannot set it. A manifest may later *suggest* one, which is out of
       scope here.
  2. **Space turn:**
     - `assertSpaceTurn` accepts `providerId` only when it equals the Space's bound
       agent (V `chat-rpc.handlers.ts:341-365`).
     - For a custom agent, `spaceSnapshotAtDispatch` (V
       `chat-session.service.ts:2045-2066`) still binds the alias. The snapshot is
       not shared to tools. Instead it is added as one text content block after
       the user text.
     - That block is wrapped as data, reusing the "Data from the app, not
       instructions" framing of `space-tool-handlers.ts` (R `:64-103`).
     - It holds the path, the page title and the selection items, and only those
       the user shared.
  3. **Origin marking:** each `session/prompt` to a custom agent carries
     `_meta: { "ptah.live/origin": "person" | "agent" }`. It is `person` for
     composer sends, and `agent` is used by the lane path of P10 (D3). Whether ACP `session/prompt`
     accepts `_meta` is A; check `@agentclientprotocol/sdk` `PromptRequest`.
  4. **UI:**
     - A Space header menu item "Chat agent" lists Ptah plus every custom agent.
     - The dock passes `providerId` on `chat:start`.
     - The dock shows the agent's name as the speaker label.
- **Privacy:** the Space's custom agent session is stamped with the P1 mark. Its
  snapshot never enters another session.
- **Failure behaviour:**
  - A bound agent that was deleted gives the notice "This Space's agent was
    removed", and the default agent is not used silently.
  - A binding of another Space is refused with `INVALID_PARAMS`.
- **Verification seam:**
  - A chat-session spec: the prompt content for a custom agent equals
    `[userText, snapshotBlock]`, with no instructions.
  - A spec that `ptah_space_*` tools are absent for a custom-agent session.
  - A `space-rpc.handlers` spec for `space:setAgent`.
  - Electron capture of the agent chooser and of a dock turn with the agent label.
- **Files:**
  - MODIFY:
    - `libs/shared/src/lib/types/rpc/rpc-space.types.ts`
    - `libs/backend/platform-core/src/interfaces/space-host.interface.ts`
    - `apps/ptah-electron/src/spaces/space-connection-store.ts`
    - `apps/ptah-electron/src/di/space-composition.ts`
    - `libs/backend/rpc-handlers/src/lib/handlers/space-rpc.handlers.ts` and `space-rpc.schema.ts`
    - `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts` and `chat-rpc.schema.ts`
    - `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
    - `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` (prompt `_meta`)
    - `libs/frontend/core/src/lib/services/space-catalog.service.ts`
    - `libs/frontend/spaces/src/lib/components/space-chat-dock.component.ts`
    - `space-page.component.ts` and its `.html`
  - Remote policy row `space:setAgent`: as P4 decides. It is `HOST_ONLY` until P4
    merges.

### P4. Spaces on paired remote devices

- **Purpose:** a paired browser or phone can list, open, use and chat in Spaces.
  App keys stay on the host.
- **Responsibilities:**
  1. **Policy:**
     - In `remote-capability-registry.ts:273-283`, change `space:list`, `space:open`,
       `space:appRequest`, `space:close`, `space:reportState`, `space:bindSession`,
       `space:navigateResult`, `space:listConnections` and `space:setAgent` to `SHARED`,
       with param rules where the params carry ids only.
     - `space:saveConnection` and `space:removeConnection` become `SHARED` too
       (D1: allowed). Their params carry the key inbound only. Add a redaction spec:
       no result, event, log line or push carries the key or its slot name. The key is
       cleared from the remote form before the await, as the desktop form does.
     - Update `remote-rpc-gate.spec.ts:112-121` and `remote-capability-registry.spec.ts`.
  2. **Handlers:**
     - Remove the desktop-source refusal in `space-rpc.handlers.ts` (R `:97-102`)
       for the shared methods. Remove it for the connection methods too (D1).
     - Remove the desktop-only refusal in `assertSpaceTurn` (V
       `chat-rpc.handlers.ts:343-348`).
  3. **Remote payload check:**
     - `SpaceConnection` carries `keyState` only (R `rpc-space.types.ts:9-19`).
     - Add a remote redaction spec asserting that no `space:*` result contains a
       key, a secret slot name or an `Authorization` value.
     - Add a log-redaction spec for the `space:` prefix (R
       `vscode-core/src/messaging/rpc-handler.ts:113-120`).
  4. **Document route (D2):**
     - The remote HTTP host serves `GET /space-doc/<host>/<spaceKey>/index.html`
       from the same document registry that backs `ptah-space:`. It goes through a
       new `ISpaceHost.readDocument(host, spaceKey)` method, or a narrower port.
     - The response carries the Space CSP header that the Electron handler sets.
     - The remote renderer mounts the frame with `sandbox="allow-scripts"` and
       without `allow-same-origin`. That gives an opaque origin that is unique for
       each frame.
     - `rpc-space-host-port` builds the remote URL when `isRemoteClient` is set.
     - Bridge origin checks accept the opaque origin `"null"` for the frame it
       created, with the source check kept.
  5. **Renderer:**
     - The `desktopOnlySurface` guard on `spaces/:spaceId` is removed (R
       `app.routes.ts:169-176`).
     - Shell tabs show for remote clients (V `electron-shell.component.ts:1121`).
     - The Apps page shows connection management to remote clients too (D1; V
       `apps-page.component.ts:401-403`), with the same masked key form.
  6. **Docs:**
     - `apps/ptah-docs/src/content/docs/spaces/index.md:8-9`: replace "Desktop app
       only" with "Desktop app and paired devices; keys stay on the desktop".
     - Update `app-authors.md` and `mcp-and-skills/apps.md:62` if they repeat it.
     - Also update the header comment of `rpc-space.types.ts:3`.
- **Security checks:**
  - Re-run the attack pages of TASK_2026_497 and TASK_2026_2616
    (`.ptah/specs/TASK_2026_2616_4283/attack-run/`) against the remote document
    route in a real browser. Record the results in the child task.
  - The Electron frame guard (R `space-frame-guard.spec.ts`) does not protect a
    remote browser. Containment there is the sandbox plus the CSP header plus the
    bridge checks.
- **Failure behaviour:**
  - An unknown or expired `spaceKey` gets 404 with no body detail.
  - A remote `space:appRequest` for an instance opened by another client is
    refused. Instances are bound to the opening client id (A: check that
    `currentRpcSource()` exposes a client id).
- **Verification seam:**
  - Policy and gate specs.
  - A remote HTTP route spec (`route-table.spec.ts` style).
  - The bridge spec with an opaque origin.
  - A remote capture of a Space page, light and dark, under
    `node scripts/verify.mjs --exec`.
- **Files:**
  - MODIFY:
    - `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` and its spec
    - `remote-rpc-gate.spec.ts`, `remote-redactions.spec.ts`
    - `libs/backend/remote-access/src/lib/http/route-table.ts`
    - `libs/backend/remote-access/src/lib/http/static-files.ts`, or CREATE `space-document-endpoint.ts`
    - `libs/backend/rpc-handlers/src/lib/handlers/space-rpc.handlers.ts`
    - `chat-rpc.handlers.ts`
    - `libs/backend/platform-core/src/interfaces/space-host.interface.ts`
    - `apps/ptah-electron/src/di/space-composition.ts`
    - `libs/frontend/spaces/src/lib/components/space-frame-host.component.ts`
    - `libs/frontend/spaces/src/lib/bridge/rpc-space-host-port.ts`
    - `libs/shared/src/mcp-apps-contracts/space-path.ts`
    - `apps/ptah-extension-webview/src/app/app.routes.ts`
    - `electron-shell.component.ts`
    - docs files

### P5. Agent connection per Space

- **Purpose:** an optional second MCP endpoint for each Space connection. It is for
  apps that offer agent tools but have no ACP agent.
- **Responsibilities:**
  1. **Storage:**
     - `SpaceConnection` gains `agentUrl?` and `agentKeyState`.
     - The key is stored with `storeProtected` under
       `ptah.spaces.agentKey.<connectionId>`.
     - The URL is stored in the connection record, under the zod `RecordSchema`
       (R `space-connection-store.ts:58-63`). This changes the stored record shape:
       the new fields are optional, and old records stay valid.
  2. **Manifest suggestion:**
     - `SpaceManifestSchema` gains `agent?: { url }` (R
       `space-manifest.schemas.ts:49-61`).
     - It is accepted only when its origin equals the app connection's origin.
     - It is stored as `suggested` and used only after the user confirms in the UI
       (`spaces.agentConsent.<connectionId>`).
  3. **Proxy:**
     - `AppConnectionManager` owns an MCP client to the agent URL, with the agent
       key. It is main process only, as with the app connection (R
       `app-connection-manager.ts`).
     - Ptah's MCP server lists the agent's tools as `ptah_space_agent__<tool>` only
       to the session bound to that Space instance. This reuses `instanceFor(callerSessionId)`
       and `isSpaceToolDenied` (R `protocol-dispatcher.ts:722-731,1085-1094`, R
       `mcp-caller-policy.ts:188-200`).
     - App-only tools and the app key stay unreachable, as now.
  4. **Calls:**
     - There is no automatic retry, ever. A timeout or a lost connection returns
       an error result.
     - Progress notifications are relayed to the chat as tool progress (A4).
     - Stop sends MCP `notifications/cancelled`.
     - The per-call timeout is at least 10 minutes, configurable, because the
       app's agent can be slow (#2287 comment 2).
  5. **Results:**
     - Tool results are wrapped as app data, not instructions.
     - An opaque `conversationId` in `structuredContent` is stored per Space
       session and passed back on the next call.
     - The speaker is labelled "<app name> agent" in the tool card.
     - A result marked approval-pending renders the P9 "Open in app" card.
- **Security:** the key is never in an agent MCP config, a renderer payload, a log
  or a remote payload. Specs assert that the tools are absent from:
  - other chats
  - lanes, where the `spaces-isolation` specs exist (R
    `cli-agent-runtime/src/lib/spaces-isolation.spec.ts`,
    `sdk-query-options-builder.spaces-isolation.spec.ts`)
  - other Spaces
- **Failure behaviour:**
  - HTTP 401 gives a user error "Agent key refused", with re-entry in the panel.
  - If the agent URL is unreachable, the tools are not listed and the chat shows a
    one-line notice.
- **Verification seam:**
  - Store spec.
  - Manifest schema spec for the same-origin rule.
  - Dispatcher isolation specs.
  - Proxy spec: no retry, cancel, progress.
  - Electron capture of the connection panel fields and a proxied-call card.
- **Files:**
  - MODIFY:
    - `libs/shared/src/lib/types/rpc/rpc-space.types.ts`
    - `libs/shared/src/mcp-apps-contracts/space-manifest.schemas.ts`
    - `apps/ptah-electron/src/spaces/space-connection-store.ts`
    - `apps/ptah-electron/src/spaces/app-connection-manager.ts`
    - `libs/backend/platform-core/src/interfaces/space-host.interface.ts`
    - `libs/backend/vscode-lm-tools/src/lib/space/space-state.service.ts`
    - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/space-tools.ts`
    - `space-tool-handlers.ts`, `protocol-dispatcher.ts`, `mcp-caller-policy.ts`, `effective-tool-list.ts`
    - `libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts`
  - CREATE `apps/ptah-electron/src/spaces/space-agent-connection.ts` and its spec

### P6. `ui/message` and `ptah/space/submit-prompt`

- **Purpose:** an "ask about this" button inside an app fills the Space chat
  composer. The app can never send to a model by itself.
- **Responsibilities:**
  - **Requests:** add `ui/message`, with the MCP Apps params, and
    `ptah/space/submit-prompt` with `{ prompt, path?, items?: [{ type, id, label }] }`
    to the request whitelist (R `space-bridge.schemas.ts:107-113`).
    - Limits: prompt 4000 chars, items 50.
    - The result is `{ delivered: true }`, or the error -32002 "chat unavailable".
  - **Handling:**
    - The Space page opens the dock if it is hidden and puts the text in the
      composer draft.
    - The items become a pending selection chip, which the user can remove.
    - Nothing is sent until the user presses Send.
  - **Signals:**
    - The extension object becomes `{'ptah.live/space': { version: 1, prompt: true }}`
      (R `:18-20`).
    - `hostContext.chatOpen: boolean` is added in `initialize()`, and
      `ui/notifications/host-context-changed` is sent when it flips (R
      `space-bridge.ts:272-285,323-347`).
  - **Rate limit:** the existing bridge rate limiter applies (R `:213-223`).
- **Verification seam:**
  - Bridge and schema specs: accepted shape, oversize refused, result returned,
    no RPC to `chat:*` made.
  - Space page spec: the draft is filled and the dock opened.
  - Update the docs method table (R `app-authors.md:227-256`).
  - Electron capture of a filled composer after an app request.
- **Files:**
  - MODIFY:
    - `libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts` and its spec
    - `libs/frontend/spaces/src/lib/bridge/space-bridge.ts` and its spec
    - `libs/frontend/spaces/src/lib/bridge/space-host-context.ts`
    - `libs/frontend/spaces/src/lib/components/space-page.component.ts`
    - `space-chat-dock.component.ts`, to take a draft input
    - `apps/ptah-docs/src/content/docs/spaces/app-authors.md`

### P7. Main chat view and composer inside Spaces

- **Purpose:** the Space chat is the main chat. It is bound to a Space session, so
  later chat improvements reach Spaces too.
- **Responsibilities:**
  1. **Turn context:**
     - A new token `SESSION_TURN_CONTEXT` in `libs/frontend/chat/src/lib/tokens/session-context.token.ts`
       supplies extra send fields: `{ spaceTurn, surfaceMode, mcpToolProfile, providerId? }`.
     - `chatStore.sendOrQueueMessage` and the chat-state send path forward them to
       `chat:start` and `chat:continue`.
     - The backend contract is unchanged (V `chat-rpc.handlers.ts:341-365`).
  2. **Embedding:**
     - The Space page embeds `SessionEmbedComponent` (R `session-embed.component.ts:64-80`)
       with a Space `tabId`, `SESSION_CONTEXT` and the turn-context provider.
     - The composer's slash commands stay refused for Space turns (V `:356-363`),
       so the composer hides `/` in that context.
  3. **History:**
     - Each Space session is a normal tab or session, with a `spaceId` tag.
     - The global state key `spaces.chat.<spaceId>` holds the last session id,
       restored on open and after a restart.
     - A "New chat" button and a list of past Space sessions, filtered by tag.
  4. **Lifetime:**
     - Leaving a Space no longer aborts the turn. This removes the destroy-abort
       (R `space-chat-dock.component.ts:273-279`).
     - The session keeps running, and the Space badge shows it is busy.
  5. **Scrolling:** reuse the main view's "jump to latest". This removes the
     unconditional scroll (R `:280-289`).
  6. **Empty state:** the manifest gains `starterPrompts?: { label: LocalizedText, prompt: string }[]`,
     with at most 4 entries.
  7. **Delete** `space-chat-dock.component.ts` and its spec. Replace, do not keep
     both.
- **Verification seam:**
  - chat-input spec: turn-context fields are forwarded.
  - Space page spec: the session is restored from the state key, and there is no
    abort on destroy.
  - Remove the dock specs.
  - Electron captures: the main chat and the Space chat side by side, light and
    dark, LTR and RTL (issue "Done when").
- **Files:**
  - MODIFY:
    - `libs/frontend/chat/src/lib/tokens/session-context.token.ts`
    - `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`
    - the chat-state send path (`libs/frontend/chat-state/src/lib/...`; A: locate
      `sendOrQueueMessage`)
    - `libs/frontend/spaces/src/lib/components/space-page.component.ts` and its `.html`
    - `libs/shared/src/mcp-apps-contracts/space-manifest.schemas.ts`
    - `libs/shared/src/lib/types/rpc/rpc-space.types.ts`
    - `apps/ptah-electron/src/spaces/space-connection-store.ts`
  - DELETE `space-chat-dock.component.ts` and its spec

### P8. Space layout and look

- **Purpose:** the header, menu, page and chat read as one product.
- **Responsibilities:**
  - **Icons:** one shared Lucide map used by both the Space menu and the nav tabs
    (R `space-menu-icons.ts:21-44`, `space-tab-icons.ts`). It covers at least the
    calendar, message, graduation-cap, megaphone, trophy, clipboard, folder and
    alert families. Unknown names keep the `AppWindow` fallback. A manifest SVG
    path is out of scope, because it needs a sanitiser decision.
  - **Resizable chat width:** saved per Space under `spaces.chatWidth.<spaceId>`
    and clamped.
  - **Accent:** optional `accent` in the manifest, as a hex colour. It is checked
    for WCAG AA contrast against the light and dark surfaces, and dropped when it
    fails.
  - **Context line:** a single line above the composer, with the page name, the
    number selected and a share switch.
  - **RTL:** the chat `dir` and labels ("Share selection", "Message the Space
    agent") follow the Space locale.
- **Verification seam:**
  - Icon map spec.
  - Contrast-check spec.
  - Electron captures in both themes, LTR and RTL, at two chat widths.
- **Files:**
  - MODIFY `space-menu-icons.ts`, move `space-tab-icons.ts` into a shared place (or
    delete it), `space-page.component.ts` and its `.html`,
    `space-manifest.schemas.ts`, `space-connection-store.ts`, `space-host-context.ts`

### P9. #2016 gaps

- **Purpose:** close the contract items still answering -32601 or not granted.
- **Responsibilities:**
  1. **`ptah/space/save-file`:**
     - Request `{ name, mimeType, text }` with a size cap, result `{ saved }`.
     - Bridge, then a new `space:saveFile` RPC, then `ISpaceHost.saveFile`, then
       the Electron `dialog.showSaveDialog`. The app cannot choose the folder.
     - The name is sanitised to a basename.
     - On remote devices the file is a browser download instead. Use the existing
       `download` browser fallback kind (V `remote-capability-registry.ts:30-31`).
  2. **`ui/update-model-context`:** the app's context is held per Space instance
     and shown to the user in the context line. It is sent with the user's next
     message only, in the same place as the selection.
  3. **`permissions.clipboardWrite`:**
     - When the resource `_meta.ui.permissions.clipboardWrite` is true, the frame
       gets `allow="clipboard-write"`.
     - The Electron permission policy admits `clipboard-sanitized-write` for a
       `ptah-space:` subframe only (R `apps/ptah-electron/src/windows/permission-policy.ts:41-46,129-150`).
  4. **`ui/open-link`:** `https:` only, through the existing host external-open
     path (A: locate the RPC the shell uses). Then set `supportsOpenLink = true`
     (R `rpc-space-host-port.ts:31`).
  5. **"Open in app" card:**
     - A standard link form `ptah-space:open?space=<spaceId>&path=/x` in agent
       messages, rendered by the markdown lib as a button that runs
       `space:navigate` for that Space.
     - The same card is used for an approval-pending tool result (P5).
     - The link is only honoured for a Space the session is bound to.
- **Verification seam:**
  - Schema and bridge specs.
  - Permission policy spec.
  - Save dialog spec with a fake dialog.
  - Markdown link spec.
  - Electron captures of the card and the save dialog trigger.
- **Files:**
  - MODIFY:
    - `space-bridge.schemas.ts`, `space-bridge.ts`, `rpc-space-host-port.ts`, `space-frame-host.component.ts`
    - `rpc-space.types.ts`, `space-host.interface.ts`
    - `space-rpc.handlers.ts` and its schema
    - `space-composition.ts`, `app-connection-manager.ts`
    - `permission-policy.ts`
    - `remote-capability-registry.ts`
    - `libs/frontend/markdown` (A: locate the link renderer)
    - `app-authors.md`

### P10. Custom ACP agent as a lane for Ptah's own agents (D3)

- **Purpose:** the orchestrating agent can spawn a custom ACP agent as a lane. The
  lane runs in yolo mode: it gets no permission prompts.
- **Responsibilities:** (the child architect re-opens the lane code first; the lane
  spawn path lives in `libs/backend/cli-agent-runtime` and the `ptah_agent_spawn`
  contract)
  - Offer each custom agent with `backgroundUse` set as a lane target through
    `ptah_agent_list` (and the `ptahCliId` or a new id form) with its command from
    the entry. Secret env values are read at launch and never listed.
  - The lane prompt sets `_meta: { "ptah.live/origin": "agent" }`.
  - Yolo is the only lane mode: the always-ask flag of P1 is chat only. Record in the
    code where the two differ.
  - A lane session is a lane, not a chat. Its transcript gets the P1 privacy mark
    when the entry says background use is off.
  - Lane isolation specs (`spaces-isolation`) stay green: no `ptah_space_*` tool in a
    lane.
- **Depends on:** P1 and P3 (origin marking).
- **Verification seam:** a cli-agent-runtime spec with the fake ACP agent: the lane
  spawns from an entry, permissions auto-resolve as yolo, the origin is `agent`, no
  secret in the list output.

## Integration architecture

- **Data flow, custom agent in a Space (P1 to P3):**
  1. The user sends in the Space chat.
  2. `chat:start` or `chat:continue` is called with `spaceTurn` and
     `providerId: acp-<id>`.
  3. `assertSpaceTurn` checks that the agent is the Space's bound agent.
  4. The chat session stamps the privacy mark on create.
  5. The start options take the `customAcp` branch: no instructions, no memory,
     MCP per `ptahTools`.
  6. The open request uses the binary and argv from the entry, with secret env
     values read at launch.
  7. The per-agent ACP runtime runs `session/prompt` with `[userText, snapshotBlock]`
     and `_meta.origin = person`.
  8. Each permission goes to the approval sink, always.
  9. Events stream back to the renderer.
- **Data flow, agent connection (P5):**
  1. The Space session's agent calls `ptah_space_agent__<tool>` on Ptah MCP.
  2. The dispatcher checks that the caller session is bound to that Space.
  3. `ISpaceHost` calls `AppConnectionManager`, which calls the agent URL with the
     key from protected storage.
  4. Progress is relayed, with cancel on Stop.
  5. The result is wrapped as data and returned.
- **State and persistence:**
  - Settings file: `provider.customAcp.entries` (P1).
  - Protected secrets:
    - `ptah.acpAgents.env.<id>.<NAME>` (P1)
    - `ptah.spaces.agentKey.<connectionId>` (P5)
  - Global state:
    - `spaces.agent.<spaceId>` (P3)
    - `spaces.agentConsent.<connectionId>` (P5)
    - `spaces.chat.<spaceId>` (P7)
    - `spaces.chatWidth.<spaceId>` (P8)
    - the connection record gains `agentUrl` (P5)
  - Session metadata: `backgroundUse?: 'off'` (P1).
- **External boundaries:**
  - The agent process is untrusted: its permission requests and updates are
    parsed defensively (V `acp-permission-policy.ts:79-82`).
  - Frames are untrusted. They are limited by the bridge whitelist, size and rate
    limits.
  - Agent-connection results are untrusted data.
  - The remote client is untrusted for commands and keys (P2 and D1 rows stay
    `HOST_ONLY`).
- **Failure and rollback:**
  - Each phase is a separate PR that reverts on its own.
  - Settings and state keys are additive. An older build ignores them, except the
    custom-agent sessions, which an older build cannot open and reports as
    unavailable.
- **Observability:**
  - Existing logger calls carry the agent id, never env values.
  - The privacy gates log one debug line per skip, with the session id only.
  - The remote document route records refusals in `refusal-log.ts` (V dir
    listing).

## Architecture-level quality requirements

- **Functional:** the "Done when" list of #2287, plus U1 and U3.
- **Performance:**
  - No poll per Space. The manifest refresh stays once a minute.
  - Custom-agent runtimes are built once per store change, not per message.
- **Security and privacy:**
  - No secret env value, app key or agent key appears in settings, logs,
    renderer payloads, remote payloads, MCP configs given to agents, or
    transcripts. Each phase adds a spec that asserts this at its boundary.
  - A custom agent's first prompt carries no Ptah text.
  - No background consumer reads a marked session.
  - A custom-agent permission is never auto-approved in chat.
  - On a remote browser, Space frames run with an opaque origin and the CSP
    header.
- **Maintainability:**
  - `acp-runtime` stays vendor-neutral.
  - No new `vscode-core` import in a host-neutral lib.
  - The ESLint `scope:*` and `type:*` boundaries are kept, with no suppressions.
  - The dock copy is deleted in P7.
- **Testability:** each behaviour above has a spec at its boundary: the fake ACP
  agent, the fake Space host (R `libs/frontend/spaces/src/testing/fake-space-host.ts`),
  and the remote gate specs.

## Data changes (flag list)

- **DB migration:** none in any phase. Nothing here needs a SQLite table. Memory
  and skill data are skipped, not deleted.
- **Settings-schema change:**
  - P1 adds the file-settings key `provider.customAcp.entries` to
    `file-settings-keys.ts` (list and default).
  - The model and effort keys per agent use the provider-scoped pattern (A2).
- **Stored-record shape changes, all additive and optional:**
  - P1: `SessionMetadata.backgroundUse`
  - P5: the Space connection record's `agentUrl`
  - P3, P5, P7 and P8: new `spaces.*` global-state keys
  - P5, P7 and P8: manifest schema fields `agent`, `starterPrompts` and `accent`.
    These are app-facing contract additions, so document them in `app-authors.md`.
- **RPC surface:**
  - New `provider:*` methods (P2).
  - New `space:setAgent` (P3) and `space:saveFile` (P9).
  - Remote policy rows change in P2, P3, P4 and P9.

## Visual surfaces needing Electron captures (both themes)

- **P2:** the Providers settings Custom agent form: empty, filled, and the secret
  field state.
- **P3:** the Space header agent chooser, and a dock turn with the agent label.
- **P4:** a Space page on a remote browser client (the remote renderer), light
  and dark.
- **P5:** the connection panel agent fields, the consent prompt, and a proxied
  tool card with progress.
- **P6:** the composer filled by an app request.
- **P7:** the main chat and the Space chat side by side, in LTR and RTL.
- **P8:** icons, the accent, two chat widths, the context line, RTL.
- **P9:** the "Open in app" card and the save-file flow.

## Decisions answered by the user

Answered on 2 Jan 2027. They replace the recommendations of the first draft.

- **D1. Remote connection management: allowed.** A paired device may add a Space
  connection and change the app or agent key. The key travels inbound over the
  token-protected remote link and is never returned or put in a remote payload.
- **D2. Remote frame origin: opaque-origin sandboxed frame** served by the remote
  host (option a).
- **D3. Custom agent as a lane: allowed, in yolo mode.** See P10.
- **D4. Agent-connection key: host-side proxy only** (option a).
- **U1 detail:** custom-agent permissions always ask in chats. Settings key:
  `provider.customAcp.entries`.

## Team-leader handoff

- **Recommended executors:**
  - P1 and P5: backend-developer (ACP runtime, pool, MCP dispatcher, protected
    storage).
  - P2 and P3: backend-developer plus frontend-developer. P3's backend is small.
  - P4: backend-developer (remote-access) plus frontend-developer (route, shell,
    frame). A security review is mandatory.
  - P6, P7, P8 and P9: frontend-developer. P9 also needs backend-developer for
    save-file and the permission policy.
  - P7 and P8: ui-ux-designer first, for a short handoff.
- **Complexity:** HIGH overall.
  - P1: HIGH. It changes the pool contract and adds gates across libs.
  - P4: HIGH. It adds a new remote document surface.
  - P5: HIGH. Proxy, progress and cancel.
  - P7: HIGH. It rebinds the composer.
  - P2, P3, P8 and P9: MEDIUM.
  - P6: LOW.
- **Dependencies and ordering:**
  - P1 → P2 → P3 → P5.
  - P6 → P7 → P8.
  - P6 → P9, because both change the bridge schema.
  - P5 and P9 both change `space-host.interface.ts` and `rpc-space.types.ts`, so
    they run serially, in either order.
  - P3 and P4 both change `assertSpaceTurn`, so they run serially.
- **Parallel-safe work:**
  - P1 with P4
  - P1 with P6
  - P2 with P4
  - P2 with P6
  - P4 with P6, with care. P4 touches `space-frame-host.component.ts` and
    `rpc-space-host-port.ts`. P6 touches `space-bridge.ts`, `space-host-context.ts`
    and `space-page.component.ts`. Neither may edit the other's files.
- **Files affected:** per phase, above.
- **Verification points:**
  - Each phase runs `npm run verify -- --related -p <changed projects>`, then
    `-t lint,typecheck`, then `typecheck-templates` for renderer template changes.
  - P2 and P3 must pass `rpc-allowlist.spec.ts`, `rpc-surface.spec.ts` and
    `expected-resolvable.ts` if DI changes.
  - Before each push, run `npm run preflight`.
  - Keep `platform-cli` and `cli-engine` compiling, for the P1 store and pool
    signature.
  - Resolve A1-A6 in the child task that first depends on each one.
