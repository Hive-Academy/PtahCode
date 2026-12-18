# Implementation Plan - TASK_2026_2466_f5f4 (program TASK_2026_2458_c54c, phase P2)

## Inputs and constraints

- Requirements used: `.ptah/specs/TASK_2026_2466_f5f4/context.md`;
  `.ptah/specs/TASK_2026_2458_c54c/task-description.md` section 6.2 (R-P2-01..06, lines 1107-1174)
  and SEC-02 (lines 1335-1350), D-44 (line 1703); parent `implementation-plan.md` 4.11.1-4.11.5 and
  section 8; parent `decisions.md` D31, D33, D34; `code-review-remote-gate-r5.md:25-29`,
  `code-review-remote-gate-r6.md`; both method audits; `visual-review-p1.md` row 3.
- Corrections applied: the brief says `checkRemoteRpc` special-cases `settings:set` with key
  `agentOrchestration.codexAutoApprove`. Current source has no such branch: `settings:set` is
  host-only as a whole method (`remote-rpc-gate.ts:160`) and `agent:setConfig` uses a field
  allowlist that leaves out `codexAutoApprove` (`:622-718`). The registry keeps both behaviors;
  the result is the same.
- Design handoff used: none (no design phase; the only UI items are the badge glyph, the picker
  state and fallback swaps on existing controls).
- Missing decision-critical input: none. One user-reserved item (context item 7) is escalated in
  "Clarifications Needed" and not designed.
- Decisions: `.ptah/specs/TASK_2026_2466_f5f4/decisions.md` P2-D1..P2-D24 (each with options and
  evidence; P2-D18..D24 answer the Gate 2 review findings 1-6). This plan cites them by ID.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| P1 gate: unknown name first, then admin prefix → `REMOTE_FORBIDDEN`, then host-only list or "not allowed" → `HOST_ONLY`, then `agent:setConfig` field allowlist and `agent:permissionResponse` id check | `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:700-750` | The registry must reproduce each verdict code (R-P2-02); order stays unknown-method first (N-1) |
| Category arrays typed `as const satisfies readonly RpcMethodName[]`; allowlist `REMOTE_ALLOWED_METHOD_LIST` | `remote-rpc-gate.ts:16-232`, `:241-622` | Rename safety already exists; P2 must not weaken it (P2-D1) |
| `REMOTE_AGENT_CONFIG_FIELDS` with value checks; `isRemoteAgentConfig` | `remote-rpc-gate.ts:640-692` | Moves unchanged into a param rule |
| `classifyRemoteRpc(method, params, allowed)` exists as a spec seam | `remote-rpc-gate.ts:718-750` | Keep a seam that takes the policy table |
| Dispatch calls `checkRemoteRpc(method, params)` then `gateway.dispatchRpc` and forwards the response | `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:85-126` | The one seam for param normalization and response redaction |
| Fire-and-forget prompt answers pass `isSafeRemoteId` then `gateway.dispatchFireAndForget(type, frame, source)` | `remote-rpc-dispatch.ts:65-77`, `ports.ts:60-65` | D31 rewrite point for `chat:permission-response` |
| `RpcResponseEnvelope { success, data?, error?, errorCode? }` | `libs/backend/remote-access/src/lib/ports.ts:29-38` | Redaction operates on `data` when `success` |
| `AuthOkFrame { type, v: 1, deviceId, expiresAt, config }` built in ws-host; bridge builds `window.ptahConfig` from `frame.config` | `ws/frames.ts:29-35`, `ws/ws-host.ts:132`, `apps/ptah-electron/src/assets/remote-access/bridge.js:416,432-467` | Snapshot channel (P2-D10) |
| Guard: `serialize(source, method, work)`, `check(tx, compute)`; desktop/internal no-op; compute throw → `REMOTE_FORBIDDEN`; yolo → `REMOTE_YOLO_FORBIDDEN` | `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.ts:25-79` | `evaluate` wraps `check`; fail-closed semantics unchanged |
| Transition functions `savedTransition`, `toggleTransition`, `laneWriteTransition`, `settingTransition`; `permissionSettings` key set | `rpc-handlers/src/lib/remote-access/permission-fields.ts:28-33,81-221` | Become evaluator bodies, unchanged |
| Ad hoc call sites: `config:model-set` (`check` + `savedTransition`), `config:autopilot-toggle` (`toggleTransition`, target reused for the write), `settings:set` (`settingTransition`), `agent:setConfig` (`laneWriteTransition` under `setConfigQueue`), `settings:import` (serialize only) | `config-rpc.handlers.ts:314-357,409-450`; `settings-rpc.handlers.ts:246-320,380,496`; `agent-rpc.handlers.ts:836-882` | The five permission-bearing methods (P2-D13) |
| Lock order 1 `setConfigQueue` → 2 guard → 3 native controls → 4 persistence | parent plan 4.11.4 | Evaluators cannot run at dispatch (P2-D3) |
| Source scope `runWithRpcSource`, `currentRpcSource` | `rpc-handlers/src/lib/remote-access/rpc-caller-context.ts:12-33` | Unchanged |
| `rpc-handlers` barrel exports handler classes and `./lib/remote-access` | `libs/backend/rpc-handlers/src/index.ts:28,49,52,62,64,277` | The Electron sweep spec can construct real handler classes |
| `remote-access` → `rpc-handlers` imports exist | `remote-access-rpc.handlers.ts:3`, `service/remote-access.service.ts:1` | Allowed direction (D26) |
| Remote ceiling precedent `permissionCeiling: z.enum(['yolo','auto-edit','ask'])` | `libs/shared/src/lib/types/rpc/machine-security-profile.ts:14` | `REMOTE_PERMISSION_CEILING = 'auto-edit'` |
| `always_allow` storage: MCP rules persisted and honored for every later call; SDK rules per tab, honored before prompting | `vscode-lm-tools/.../permission-prompt.service.ts:39,77-96,198-200,226-228,282-304`; `agent-sdk/src/lib/sdk-permission-handler.ts:657-662,983-996,1645-1712`; `vscode-core/.../webview-message-handler.service.ts:477` | D31 → map to `allow` (P2-D4) |
| `auth:getEffectiveRoute` leak fix: status only, no hint | `rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:232-236` (commit `4287b84e28`) | Worked example of Pattern A |
| Masked hint shape `•••• xxxx` (bullets + last 4); schema regex `/^•••• .{4}$/u` | `libs/shared/src/lib/types/rpc/rpc-auth.types.ts:287-300`; `effective-route-method.ts` statusSchema | Detection rule R3 |
| `AuthGetAuthStatusResponse.apiKeyHint`, `.nativeApiKeyStatus[*].keyHint`; `AuthApiKeyStatusEntry.keyHint` | `rpc-auth.types.ts:290-292,302-333,755-771` | Redaction targets |
| `RemoteInfo { name, fetchUrl, pushUrl }`; `git:remotes` is in the remote allowlist | `rpc-git.types.ts:911-926`; `remote-rpc-gate.ts` allowlist | Live userinfo leak, fixed in P2 (P2-D5) |
| Agent discovery: project dir appended after admission; `readdir` then `readFile` follow links | `workspace-intelligence/src/autocomplete/agent-discovery.service.ts:200-216,358-366,414-416` | M2 fix sites |
| Command discovery recursion uses `Dirent` types (a link is neither file nor dir) but reads root dirs and `SKILL.md` by path | `command-discovery.service.ts:255-270,446-457,480,553-566` | Same contained read |
| `isPathWithinRoots(candidate, roots)` is lexical only, by design | `libs/backend/platform-core/src/utils/path-containment.ts:29-33,94-104`; exported `platform-core/src/index.ts:255`; lowercases on win32 (`:44-49,64-66,85-86`) | Not used for M2; exact comparison of `remote-workspace-admission.ts:132-154` instead (P2-D22) |
| Renderer remote flag `isRemoteClient` from `ptahConfig` | `libs/frontend/core/src/lib/services/vscode.service.ts:37,199-200`; `bridge.js:437` | Snapshot consumer seam |
| Permission picker lists `yolo` "Full Auto" | `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts:36,90,201,269` | R-P2-04 picker change |
| "Always allow" buttons | `chat-ui/.../permissions/permission-request-card.component.ts:146,430`; `compact-session-callout.component.ts:150`; `chat/src/lib/services/chat-attention-source.service.ts:201` | Hidden for remote |
| Native picker callers | `chat/src/lib/services/composer-attachments.service.ts:85-118,146,180`; `command-center/.../command-rail-display.component.ts:508`; `chat/.../display-window/display-window.component.ts:215`; `core/src/lib/services/electron-layout.service.ts:341` | R-P2-05 swap points |
| Chat params carry host paths `files?: string[]` and inline base64 `images?` | `libs/shared/src/lib/types/rpc/rpc-chat.types.ts:113-115,201-203` | Upload refs rewritten host-side |
| Route table rows RT-01..05, `classifyRequest` checks Host, path, method, Origin | `libs/backend/remote-access/src/lib/http/route-table.ts:4-44,108-136` | New RT-06 follows the row pattern |
| Session endpoint reads `Authorization: Bearer` | `http/session-endpoint.ts:13` | Upload auth reuses this check |
| Workspace admission rewrites params before dispatch | `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts:28-67` | Upload refs rewritten at the same place |
| Turn end push `MESSAGE_TYPES.SESSION_TURN_ENDED = 'session:turnEnded'` | `libs/shared/src/lib/types/messages/message-constants.ts:171`; payload doc `sdk-hook.types.ts:117` | No message id: not an upload retention trigger (P2-D28) |
| Per-message turn terminal `TurnStateEvent.consumedClientMessageId`, set by every provider | `libs/shared/src/lib/types/execution/stream-background.ts:344-350`; `stream-transformer.ts:1219-1235`; `codex-chat-turn-stream.ts:559,579,617`; `provider-session-turn-stream.ts:182` | Upload retention trigger, observed at `ChatStreamBroadcaster` `publish` (`chat-stream-broadcaster.service.ts:237-253`) |
| Artifact frame `sandbox="allow-scripts"` exactly | `chat-ui/.../artifacts/artifact-viewer.component.ts:87,179` | Opaque origin already true (P2-D14) |
| `.ra-glyph` inline-block, `min-width: 0.75rem`, bold, caption size 0.6875rem; Preview badge uses literal `i` | `chat/.../remote-access/remote-access-section.component.css:33-51`; `.html:12`; `ui/src/lib/tokens/ptah-tokens.css:66-68` | Glyph fix |

## Architecture decision

- Chosen approach: one exhaustive typed policy literal in `remote-access` replaces the two lists,
  the prefix rule and the inline param branches. `checkRemoteRpc` keeps its name and its
  unknown-method-first order and returns, for an allowed call, the normalized params and an
  optional response redaction. Per-method permission evaluators live in `rpc-handlers` in one
  typed record and are invoked by the guard (`evaluate`) inside each handler's existing
  transaction. Remote `always_allow` becomes `allow` at the remote entry. A canary sweep of real
  handlers guards response secrets. Containment of resolved links fixes M2 for all callers.
  The renderer gets a capability snapshot in `auth:ok`. A new authenticated upload route replaces
  native pickers and base64 frames.
- Rationale: R-P2-01..03 require one declared policy per method, fail closed, with evaluators for
  permission-bearing methods. Typing the literal against `RpcMethodName` (P2-D1) makes
  completeness a compile error and keeps the rename guarantee. Evaluators must see stored state
  and hold the lock order, so they stay in the handlers' write path (P2-D3, parent DA-03).
- Rejected alternatives: per-policy arrays plus a runtime test; registry in `rpc-handlers`;
  evaluators at dispatch; a production response scanner; remote-only containment with a second
  cache; a new RPC for capabilities. Reasons in decisions P2-D1, D2, D3, D6, D7, D10.
- Assumptions: listed in each component under "Assumption" with the check that resolves it.
- Effect on existing code: deletes `REMOTE_HOST_ONLY_METHODS`, `REMOTE_ALLOWED_METHODS`, the
  category arrays, the prefix branch and the inline param branches from `remote-rpc-gate.ts`;
  replaces four ad hoc `permissionGuard.check(tx, () => ...)` closures with `evaluate` calls;
  adds containment to two discovery services; leaves `RpcSource`, `serialize`, the transition
  functions, workspace admission, the WebSocket protocol version and the Electron desktop path
  unchanged.

## Component specifications

### 1. Remote capability registry

- Purpose: the single declared remote policy of every RPC method.
- Responsibilities: map each `RpcMethodName` to exactly one `RemoteMethodPolicy`; expose
  `remotePolicyOf(method)` with a host-only default; expose the derived type
  `RemoteReachableMethod`; hold `REMOTE_PERMISSION_CEILING`.
- Contract (load-bearing shape):

  ```ts
  export type RemotePolicyName = 'shared' | 'host-only' | 'remote-fallback' | 'desktop-admin';
  export const REMOTE_PERMISSION_CEILING = 'auto-edit' as const satisfies PermissionLevel;
  export type BrowserFallback =
    | 'upload' | 'download' | 'new-tab' | 'known-workspaces';
  export type RemoteMethodPolicy =
    | { readonly policy: 'shared'; readonly params?: RemoteParamRule }
    | { readonly policy: 'remote-fallback'; readonly via: 'browser'; readonly fallback: BrowserFallback }
    | { readonly policy: 'remote-fallback'; readonly via: 'redacted'; readonly redact: RemoteRedaction;
        readonly params?: RemoteParamRule }
    | { readonly policy: 'host-only' }
    | { readonly policy: 'desktop-admin' };
  export const REMOTE_METHOD_POLICIES = { /* one row per method */ }
    as const satisfies Record<RpcMethodName, RemoteMethodPolicy>;
  export type RemoteReachableMethod = {
    [M in RpcMethodName]: (typeof REMOTE_METHOD_POLICIES)[M] extends
      { policy: 'shared' } | { via: 'redacted' } ? M : never }[RpcMethodName];
  export function remotePolicyOf(method: RpcMethodName): RemoteMethodPolicy; // Object.hasOwn, else host-only
  ```

  Rows are grouped by section comments that keep the P1 audit reasons (desktop UI, host files,
  secrets, credentials, executable config, git mutations, destructive, host execution, security
  state, shared, admin). Small constants `SHARED`, `HOST_ONLY`, `DESKTOP_ADMIN` and helpers
  `browser(fallback)`, `redacted(fn)` keep rows on one line.
- Migration content (R-P2-02 parity): every method of today's `REMOTE_ALLOWED_METHOD_LIST` →
  `shared`; `agent:setConfig` → `shared` with the agent-config rule; `agent:permissionResponse` →
  `shared` with the permission-response rule; every `REMOTE_ACCESS_RPC_METHOD_NAMES` member →
  `desktop-admin` (P2-D8); every other method → `host-only`. Documented P2 deltas only:
  `file:pick`, `file:pick-images` → browser `upload`; `file:save-dialog` → browser `download`;
  `artifacts:openLink` → browser `new-tab`; `workspace:addFolder` → browser `known-workspaces`
  (all still refused at the gate, P2-D9); `auth:getAuthStatus`, `auth:getApiKeyStatus`,
  `git:remotes`, `chat:queued-list` → redacted (component 5; the last added by P2-D21).
- Verified contracts and entry points: `RPC_METHOD_NAMES` (`libs/shared/src/lib/types/rpc.types.ts:4471`);
  `REMOTE_ACCESS_RPC_METHOD_NAMES`, `REMOTE_ACCESS_RPC_PREFIX`
  (`libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts:4-5`); `PermissionLevel` (shared).
- Dependencies: `@ptah-extension/shared` only (types and names). No import of `rpc-handlers`
  in this file.
- Integration points: component 2 (gate), component 9 (snapshot), component 6 (sweep spec uses
  `RemoteReachableMethod`).
- Failure behaviour: a name missing from the table at runtime (only possible through a cast)
  resolves to host-only.
- Quality requirements: lookup is O(1) (`Object.hasOwn` on a frozen literal); no runtime cost per
  call beyond today's set lookups.
- Verification seam: `remote-capability-registry.spec.ts`: (1) the key set equals
  `RPC_METHOD_NAMES` (no missing, no extra); (2) `desktop-admin` rows equal
  `REMOTE_ACCESS_RPC_METHOD_NAMES` exactly and every one starts with `REMOTE_ACCESS_RPC_PREFIX`;
  (3) a table with one row removed makes `classifyRemoteRpc` return `HOST_ONLY` for that method
  (fail closed); (4) the P2 delta list above, asserted by name; (5) the permission cross-check of
  component 3 (in batch B4, after B2 exists). Plus `tsc` (missing or extra row = compile error).
- Files: CREATE `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`,
  CREATE `libs/backend/remote-access/src/lib/policy/remote-capability-registry.spec.ts`.

### 2. Remote gate and param rules (`checkRemoteRpc`, the one seam)

- Purpose: decide per remote call: refuse, or allow with normalized params and an optional
  response redaction.
- Responsibilities and order:
  1. `method` not in `RPC_METHOD_NAMES` → `{ allow: false, reason: 'unknown-method' }`.
  2. `policy = remotePolicyOf(method)`.
  3. `desktop-admin` → `REMOTE_FORBIDDEN`, "This action is unavailable remotely."
  4. `host-only`, or `remote-fallback` via `browser` → `HOST_ONLY`, "This action works only on
     the desktop."
  5. A declared `params` rule runs; refusal → `REMOTE_FORBIDDEN` with the rule's error text
     ("This action is unavailable remotely." or "Invalid request."); success may return
     normalized params.
  6. Allow: `{ allow: true, method, params, redact? }`.
- Param rules (`remote-param-rules.ts`):
  - `agentSetConfigRule`: `REMOTE_AGENT_CONFIG_FIELDS` and `isRemoteAgentConfig`, moved verbatim
    from `remote-rpc-gate.ts:629-692` (credential fields, tool/skill opt-ins, `codexAutoApprove`,
    `mcpExternalCallerAccess`, `browserAllowLocalhost`, `mcpPort` stay out; P2-D11).
  - `permissionResponseRule`: params object with `requestId` passing `isSafeRemoteId`, else
    "Invalid request."; then `decision: 'always_allow'` → `'allow'` (P2-D4). Returns the
    normalized params object (a shallow copy, never the caller's object mutated).
  - `normalizeRemotePromptAnswer(type, frame)`: for `MESSAGE_TYPES.SDK_PERMISSION_RESPONSE`, the
    answer object at `frame.response ?? frame.payload` with `decision: 'always_allow'` is
    returned as a copy with `decision: 'allow'`; other types are returned unchanged.
    `AGENT_MONITOR_PERMISSION_RESPONSE` already allows only `allow`/`deny`
    (`remote-rpc-dispatch.ts:29-33`).
- Verified contracts and entry points: `GateVerdict`, `isSafeRemoteId`, `isRemoteFireAndForget`
  (`remote-rpc-gate.ts:693-716`); `SAFE_ID_PATTERN` (`remote-access.constants.ts`); prompt
  schemas (`remote-rpc-dispatch.ts:22-34`).
- Dependencies: component 1; `@ptah-extension/shared` (`CODEX_SANDBOX_MODES`,
  `SUBAGENT_PROMPT_CACHE_TTL_SETTINGS`, `AgentSetConfigParams`, `MESSAGE_TYPES`).
- Integration points: `dispatchRemoteRpc` (component 4) is the only production caller.
  `GateVerdict` allow branch changes to `{ allow: true; method; params: unknown; redact?:
  RemoteRedaction }`. `classifyRemoteRpc(method, params, policies)` stays as the spec seam
  (not exported from the package barrel, as today).
- Failure behaviour: a throwing param rule is treated as a refusal (`REMOTE_FORBIDDEN`), never
  as an allow.
- Quality requirements: no method text for unknown names reaches logs (unchanged).
- Verification seam: rewritten `remote-rpc-gate.spec.ts` keeps every P1 case by behavior: unknown
  name first without echo; every admin method `REMOTE_FORBIDDEN`; every host-only member
  `HOST_ONLY`; the agent-config allowlist cases (`:250-317`); the permission-response id cases
  (`:349-368`); `file:read`, `mcpDirectory:install`, `settings:set` regressions. New: D31
  rewrite for both forms (and that the caller's object is not mutated); the browser-fallback
  methods are `HOST_ONLY`; the redacted methods return `redact`.
- Files: REWRITE `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts`, REWRITE
  `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.spec.ts`, CREATE
  `libs/backend/remote-access/src/lib/policy/remote-param-rules.ts`, CREATE
  `libs/backend/remote-access/src/lib/policy/remote-param-rules.spec.ts`.

### 3. Permission evaluators (R-P2-03)

- Purpose: one declared evaluator per permission-bearing method, invoked by the guard.
- Responsibilities:
  - `PERMISSION_BEARING_METHODS = ['settings:set', 'settings:import', 'config:model-set',
    'config:autopilot-toggle', 'agent:setConfig'] as const satisfies readonly RpcMethodName[]`.
  - `PERMISSION_EVALUATORS: { [M in PermissionBearingMethod]: (input: EvaluatorInput[M]) =>
    { before: PermissionFields; after: PermissionFields } }` with:
    - `settings:set` → `settingTransition(workspace, key, value, capabilities)` (only when
      `permissionSettings.has(key)`; the handler keeps that branch).
    - `settings:import` → throws (refuse any remote source; desktop is a no-op in the guard).
    - `config:model-set` → `savedTransition(workspace, 'autopilot.enabled', autopilot)`.
    - `config:autopilot-toggle` → `toggleTransition(workspace, params, sdkLevel, target,
      sessionLevel)`; the input thunk resolves the target once and the handler reuses it for the
      write, as today (`config-rpc.handlers.ts:422-450`).
    - `agent:setConfig` → if any of `codexAutoApprove`, `mcpExternalCallerAccess` is an own
      property → throw (P2-D11); if `cliLaneDefaults` or `codexSandboxMode` is present →
      `laneWriteTransition(prepared, capabilities)` where `prepared` is the exact
      `nextCliLaneDefaultsWrite(...)` result the write then uses; otherwise an empty transition.
  - `PermissionTransitionGuard.evaluate<M extends PermissionBearingMethod>(tx, method: M,
    input: () => EvaluatorInput[M]): void` runs the private `check(tx, () =>
    PERMISSION_EVALUATORS[method](input()))`. It throws (fail closed for remote) when `method`
    differs from the method the transaction was opened with. `check` becomes private.
  - `REMOTE_PERMISSION_CEILING` semantics: only a transition to `yolo` exceeds `auto-edit`, so
    `introducesYolo` stays the rule (`permission-fields.ts:47-57`).
- Verified contracts and entry points: guard `serialize`/`check`
  (`permission-transition-guard.ts:36-79`); transition functions (`permission-fields.ts:81-221`);
  `nextCliLaneDefaultsWrite`, `normalizeCliLaneDefaults`, `readRawLaneSetting`
  (`handlers/agent-config/cli-lane-defaults-config.ts`, imported at `permission-fields.ts:16-22`).
- Dependencies: within `rpc-handlers` only. Exported from `rpc-handlers/src/lib/remote-access/index.ts`:
  `PERMISSION_BEARING_METHODS`, `PermissionBearingMethod` (types and the constant, not the
  evaluator record).
- Integration points (call-site migration, same lock positions):
  - `config-rpc.handlers.ts:343-357`: `check(tx, () => savedTransition(...))` →
    `evaluate(tx, 'config:model-set', () => ({ workspace, autopilot }))`.
  - `config-rpc.handlers.ts:424-437`: → `evaluate(tx, 'config:autopilot-toggle', () => {...})`
    keeping `checkedTarget` capture.
  - `settings-rpc.handlers.ts:305-320`: → `evaluate(tx, 'settings:set', ...)`.
  - `settings-rpc.handlers.ts:496`: inside `serialize`, call
    `evaluate(tx, 'settings:import', () => ({}))` before the first write.
  - `agent-rpc.handlers.ts:866-882`: → `evaluate(tx, 'agent:setConfig', ...)`, now also entered
    when `codexAutoApprove` or `mcpExternalCallerAccess` is present (P2-D11).
- Failure behaviour: unchanged guard semantics: evaluator or input throw → `REMOTE_FORBIDDEN`;
  yolo introduced → `REMOTE_YOLO_FORBIDDEN`; each handler rethrows `RemotePermissionRefusal`
  before its own error mapping (as today, e.g. `settings-rpc.handlers.ts:283`); nothing is written.
- Completeness tests:
  - `permission-evaluators.spec.ts`: evaluator keys equal `PERMISSION_BEARING_METHODS`; each
    evaluator refuses an unknown or malformed input for a remote transaction.
  - Governing requirement: parent `task-description.md:1129-1132` ("A completeness test fails
    for such a method without an evaluator. An unknown case is refused for remote clients").
    Every census rule below exists to make a write path without an owning evaluator fail the
    test; a path the census cannot classify is a failure, never an exemption (P2-D25).
  - Write-site census (P2-D18 as amended by P2-D25; replaces the file-level census of P2-D16),
    in `permission-write-sites.spec.ts`: parse every non-spec `.ts` file under
    `libs/backend/rpc-handlers/src/lib/**` with the TypeScript compiler API
    (`ts.createSourceFile`, no type checker).
  - Permission stored keys (`PERMISSION_STORED_KEYS`), the real settings keys, never RPC field
    names: `'autopilot.enabled'`, `'autopilot.permissionLevel'`,
    `'agentOrchestration.cliLaneDefaults'`, `'agentOrchestration.codexSandboxMode'`
    (`permission-fields.ts:24-27`), `'agentOrchestration.codexAutoApprove'` (stored through
    `setAgentCfg`, which writes `` `agentOrchestration.${name}` `` at
    `agent-rpc.handlers.ts:1935-1941`) and `'mcp.externalCallerAccess'` (written at
    `agent-rpc.handlers.ts:1122-1126`). The spec asserts each of the six is a member of
    `FILE_BASED_SETTINGS_KEYS` (`platform-core/src/file-settings-keys.ts:101`; entries at
    `:107,108,111,113,114,183`), so a misnamed key such as the RPC field `mcpExternalCallerAccess`
    fails the test instead of silently matching nothing. `FILE_BASED_SETTINGS_KEYS` is exported
    from the `@ptah-extension/platform-core` entry point (`platform-core/src/index.ts:462-465`),
    which `rpc-handlers` already depends on.
  - Collected **write sites** (four kinds):
    1. Literal-key sink: a call whose callee name is `set`, `update` or `setConfiguration` and
       any of whose arguments (position-agnostic, so `setConfiguration(section, key, value)`
       is matched at argument two) is a string literal, a no-substitution template literal, or a
       same-file `const` bound to one, equal to a `PERMISSION_STORED_KEYS` member. Example: the
       existing `this.workspace.setConfiguration('ptah', 'mcp.externalCallerAccess', ...)` at
       `agent-rpc.handlers.ts:1122-1126` is a site keyed
       `agent-rpc.handlers.ts › <enclosing member> › setConfiguration:mcp.externalCallerAccess`.
    2. Dynamic-key sink: a `set`/`update`/`setConfiguration` call whose key argument is not a
       literal (a template literal with substitutions counts as dynamic), e.g. the body of
       `setAgentCfg` (`agent-rpc.handlers.ts:1936-1940`) and both writes of
       `saveCliLaneDefaults` (`cli-lane-defaults-config.ts:229,237`).
    3. Unconditional sink: every `setPermission`, `setPermissionLevel`,
       `setSessionPermissionLevel` or `applyExternalCallerAccess` call regardless of arguments.
       This includes the runtime update `mcp.applyExternalCallerAccess(...)` at
       `agent-rpc.handlers.ts:1132`, which runs only when
       `runtimeContainer.isRegistered(TOKENS.CODE_EXECUTION_MCP)` (`:1127-1131`): it is a
       second sink of the same write, counted separately, so removing the stored write while
       keeping the runtime update (or the reverse) changes a count.
    4. Writer-helper call: a call whose callee identifier or property name is a member of the
       spec's declared `PERMISSION_WRITER_HELPERS` map. Today: `saveCliLaneDefaults` (every
       call is a site; it can write both lane keys) and `setAgentCfg` (a site only when its
       first argument is a literal that, prefixed with `agentOrchestration.`, is a
       `PERMISSION_STORED_KEYS` member, or when that argument is not a literal). Example key:
       `agent-rpc.handlers.ts › <enclosing member> › call:saveCliLaneDefaults`.
    Each site is keyed by `file › enclosing declaration path › sink`, where the declaration path
    is the chain of enclosing class members and named functions plus, when the site is lexically
    inside a `registerMethod('<m>', ...)` callback, `<m>`. No line numbers in keys.
  - The spec holds a reviewed map `siteKey → { count: number; owner: PermissionBearingMethod }
    | { count: number; writerHelper: keyof typeof PERMISSION_WRITER_HELPERS }
    | { count: number; nonRpcCaller: string /* names the caller */ }`. It fails when
    (1) a collected site key is missing from the map (a new writer, a new literal-key write in an
    already mapped file, or a new caller of a writer helper), (2) a key's collected count differs
    from the mapped `count`, (3) a mapped key no longer occurs (stale), (4) an `owner` is not in
    `PERMISSION_BEARING_METHODS`, (5) the enclosing class member or `registerMethod` callback of
    an `owner` site contains no `evaluate(` call whose second argument is that owner's literal
    (narrowed from "the file" in P2-D18, so a second method in the same file cannot borrow the
    owner's evaluate), (6) a `writerHelper` site's enclosing declaration is not the body of that
    declared helper (the helper's internal sinks are the only sites that may cite it), (7) a
    declared `PERMISSION_WRITER_HELPERS` member has zero collected call sites or a call site
    mapped to anything other than an `owner`, another declared helper (transitive helpers) or a
    `nonRpcCaller`, or (8) a `nonRpcCaller` reason is empty or its site is lexically inside a
    `registerMethod` callback. The blanket `reviewedHelper` exemption of P2-D18 is removed: a
    helper's own sinks are mapped once as `writerHelper`, and **each call site** of the helper is
    a separate census site bound to its owner, so a second RPC method that starts calling
    `saveCliLaneDefaults` (call today at `agent-rpc.handlers.ts:1074-1080`; its writes at
    `cli-lane-defaults-config.ts:224-237`) is an unmapped site. Code reached only from a non-RPC
    path (for example `native-session-controls.ts:147-148,250`, `config-runtime-controls.ts:32`)
    is mapped `nonRpcCaller` with the caller named; if such a function is itself called from an
    RPC callback, it must instead be declared in `PERMISSION_WRITER_HELPERS` so its calls are
    collected. The evaluator still runs inside the existing `serialize` transaction; the census
    changes only the completeness proof, not the lock order or transaction boundaries.
    Assumption: the guard call at `agent-rpc.handlers.ts:866-882` and the writes at
    `:1070-1133` are inside the same class member; confirm with the collector's declaration
    path. If they are split across members, map the writing member's sites to the owner only
    when rule (5) holds for the member that calls it, and declare the writing member as a
    writer helper.
  - Negative fixtures (same spec, run the collector on in-memory source text), each must fail
    with the named reason: (a) a copy of the mapped `agent-rpc.handlers.ts` text with a second
    literal-key write `this.workspace.setConfiguration('ptah', 'autopilot.enabled', true)` added
    in a new `registerMethod('agent:other', ...)` callback → "unmapped write site"; (a2) the same
    literal write added inside the already mapped member → count mismatch; (b) a copy with a new
    `registerMethod('agent:other', ...)` callback that calls `saveCliLaneDefaults(...)` →
    "unmapped write site" for `call:saveCliLaneDefaults` (it is not in the known-caller set);
    (c) a new method calling `this.setAgentCfg('codexAutoApprove', true)` → unmapped (resolved
    key `agentOrchestration.codexAutoApprove`); (d) the round-1 fixtures: a second
    `registerMethod('config:other', ...)` calling `configManager.set('autopilot.enabled', ...)`
    in a copy of `config-rpc.handlers.ts` → unmapped; an extra
    `configManager.set('autopilot.permissionLevel', ...)` inside `applyAutopilotToggle` → count
    mismatch; a dynamic-key `configManager.set(key, v)` in a new method → unmapped; (e) a map
    entry whose key list names `mcpExternalCallerAccess` → the stored-key membership assertion
    fails. A positive control asserts the census of the real tree equals the reviewed map.
    Assumption: the map is built in the batch by running the collector once; the batch report
    pastes it with an owner, helper or non-RPC caller per key.
  - Remote cross-check (in `remote-capability-registry.spec.ts`, batch B4, importing
    `PERMISSION_BEARING_METHODS` from `@ptah-extension/rpc-handlers`): the remote-reachable
    members are exactly `['config:model-set', 'config:autopilot-toggle', 'agent:setConfig']`
    and every other member is `host-only`. Making another permission-bearing method reachable
    therefore fails this test until someone updates the list and adds a
    `remote-yolo-matrix.spec.ts` case for it.
- R-P1-21 test survival:

  | Spec | Holds | P2 change |
  | --- | --- | --- |
  | `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.spec.ts` | both keys, legacy `codexSandboxMode`, row/legacy precedence, removed rows, saved/effective/live distinction, unsupported choices | None (transition functions unchanged) |
  | `libs/backend/rpc-handlers/src/lib/handlers/remote-yolo-matrix.spec.ts` | cases 1-9 (both keys, legacy field, mixed patches, saved-level reactivation, live and default toggles, legitimate lowering, desktop parity, D8 prompt case at `:477`), live SDK (`:501`), saved pair (`:489`) | None expected (behavioral through handlers). Assumption: it does not call `guard.check` directly; check `grep -n "\.check(" remote-yolo-matrix.spec.ts`; if it does, switch those lines to `evaluate` |
  | `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.spec.ts` | FIFO after refusal, reentry, fail closed without logging compute error, committed desktop state | UPDATE: `guard.check(tx, compute)` calls become `guard.evaluate(tx, '<method>', () => input)` with inputs that produce the same transitions; assertions unchanged; add the method-mismatch refusal |
  | `libs/backend/rpc-handlers/src/lib/remote-access/permission-lock-order.spec.ts` | lock order | None expected (spies on `serialize`). Assumption: grep for `check` as above |
  | `apps/ptah-electron/src/remote-access/remote-dispatch.integration.spec.ts` | cases 10-11 (`settings:import`, both `codexAutoApprove` forms) through the real remote path (`:202,:226`) | None in assertions; it imports nothing from the deleted lists (its 22-name list is local, `:37-60`) |
  | `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.spec.ts` | gate membership | REWRITE for the registry (component 2) |

- Quality requirements: no new lock; evaluate adds one record lookup.
- Verification seam: the specs above.
- Files: CREATE `libs/backend/rpc-handlers/src/lib/remote-access/permission-evaluators.ts`,
  CREATE `libs/backend/rpc-handlers/src/lib/remote-access/permission-evaluators.spec.ts`,
  CREATE `libs/backend/rpc-handlers/src/lib/remote-access/permission-write-sites.spec.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/remote-access/permission-transition-guard.spec.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/remote-access/index.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`,
  MODIFY `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts`.

### 4. Remote dispatch: normalization and redaction hook

- Purpose: apply the gate's outputs at the one seam.
- Responsibilities: dispatch `gate.params` (not the raw params) to `gateway.dispatchRpc`; when
  the gate returned `redact` and the response has `success: true`, replace `data` with
  `redact(data)`; on a redaction throw, reply `{ success: false, error: 'Request failed' }` and
  log `rpc-redaction-failed` with the method only. Before `gateway.dispatchFireAndForget`, pass
  the frame through `normalizeRemotePromptAnswer`; log `prompt-answer-downgraded` (type and
  prompt id reference only) when it rewrote `always_allow`.
- Verified contracts: `dispatchRemoteRpc` (`remote-rpc-dispatch.ts:51-126`);
  `client.log.event` usage (`:73,:95,:100,:115`).
- Dependencies: components 2 and 5.
- Failure behaviour: never sends unredacted `data` for a redacted method.
- Verification seam: `remote-rpc-dispatch.spec.ts`: normalized params reach the gateway; redacted
  data reaches the client; a throwing redaction yields the generic failure; an `always_allow`
  frame reaches the gateway as `allow`.
- Files: MODIFY `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts`, MODIFY
  `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.spec.ts`.

### 5. Scoped remote variants (item 4)

- Purpose: serve methods whose only remote problem is a well-defined secret field.
- Two named patterns:
  - **Pattern A, strip at source.** The handler stops returning the secret for every caller
    because no caller needs it. Worked example: `auth:getEffectiveRoute` returned
    `nativeApiKeyStatus: key` (with `keyHint`) and now returns
    `key.status === 'saved' ? { status: 'saved' } : { status: key.status }`
    (`effective-route-method.ts:235-236`, commit `4287b84e28`); its spec asserts the hint is gone.
    Use Pattern A when the desktop renderer does not read the field from that method.
  - **Pattern B, remote redaction.** The registry row is `remote-fallback` via `redacted` with a
    pure `RemoteRedaction` (`(data: unknown) => unknown`) that the dispatch seam applies to a
    remote success response (component 4). The handler is unchanged; the desktop keeps the field.
    Use Pattern B when the desktop UI shows the field (key hints in Settings).
  - Plain `shared`: the handler's response goes to the remote client as is.
- P2 subset (P2-D5), all Pattern B:
  - `auth:getAuthStatus`: delete `apiKeyHint`; for each entry of `nativeApiKeyStatus` with
    `status: 'saved'`, delete `keyHint`.
  - `auth:getApiKeyStatus`: delete `keyHint` from each provider entry. Assumption: the result
    lists entries under `providers`; confirm at `rpc-auth.types.ts` after line 771
    (`AuthGetApiKeyStatusResult`).
  - `git:remotes` (safe projection, P2-D19). The source copies each URL verbatim from
    `git remote -v` (`git-info.service.ts:3602-3605,3613-3641`) into `GitRemotesResult {
    remotes: RemoteInfo[] }`, `RemoteInfo { name, fetchUrl, pushUrl }` (`rpc-git.types.ts:911-926`).
    The redaction builds a new object; it never copies the input and strips parts:
    1. `data` must be a plain object whose `remotes` is an array, and each element a plain object
       with string `name`, `fetchUrl`, `pushUrl`; otherwise the redaction throws, so component 4
       replies `{ success: false, error: 'Request failed' }` (fail closed, as the auth methods).
       Extra element fields are dropped (only `name`, `fetchUrl`, `pushUrl` are emitted).
    2. Each URL string `u` (applied identically to `fetchUrl` and `pushUrl`): `''` stays `''`.
       **First, before either branch below**, reject Git's remote-helper form
       `<transport>::<address>` (P2-D26): let `prefix` be `u` up to (not including) the first
       `/` or whitespace character (all of `u` when it has neither); if `prefix` contains `::`,
       the result is `'(hidden)'` and no further step runs. This covers `ext::sh -c '...'`,
       `helper::token=shortvalue`, `persistent-https::https://u:t@h/r.git` and any helper
       argument whatever its length, and it never reaches the scp branch. An IPv6 literal inside
       a `scheme://[...]` authority is not affected (its prefix ends at the first `/`, e.g.
       `https:`).
    3. If `u` contains `://`, it must parse with `new URL(u)` and have protocol `http:`,
       `https:`, `ssh:`, `git:` or `file:`; the output is rebuilt from `protocol`, `//`,
       `hostname`, `:port` (when non-empty) and `pathname` only, so `username`, `password`,
       `search` and `hash` are discarded (`https://u:t@h/r.git?access_token=x#f` →
       `https://h/r.git`). Parse failure or another protocol → `'(hidden)'`.
    4. No `://`: scp-style `[user@]host:path` matched by
       `/^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+:(?!:|\/\/)[^\s?#]*$/` passes through unchanged (it
       has no query or fragment, and the user name is not a secret, P2-D5). The `(?!:|\/\/)`
       lookahead is a second, independent guard: the character after the host colon can never be
       another colon, so the expression itself no longer accepts `ext::cmd` or
       `helper::token=x` even if step 2 were removed. A local path (absolute POSIX, or
       `X:\`/`X:/`) with no `?`, `#`, `@` or `::` passes through unchanged; anything else →
       `'(hidden)'`.
    5. The emitted value is checked once more with `findSecretShapes` (component 6 vocabulary),
       the `?`/`#`/`@`-in-authority test and the step 2 `::`-in-prefix test; any finding →
       `'(hidden)'`.
  - `chat:queued-list` (projection, finding 5 of the Gate 2 review, P2-D21 as corrected by
    P2-D27). It is `shared` today (`remote-rpc-gate.ts:305`) and moves to `remote-fallback`
    via `redacted`. The RPC response `data` is the **object** `ChatQueuedListResult { items:
    QueuedFollowUpSnapshot[]; receipt?: 'queued' | 'delivered' | 'steered' | 'pending' |
    'rejected'; receiptErrorCode?: RpcUserErrorCode; receiptCommitted?: boolean }`
    (`rpc-chat.types.ts:289-297`), never a bare array. The handler returns that object on every
    success path: `{ items: [] }` when no queue service is registered, `items` from
    `followUpQueue.list(...)` for a list call, and `items: []` plus the three receipt fields
    for a receipt lookup (a call with `clientMessageId`), where `receipt` and
    `receiptErrorCode` may be own properties whose value is `undefined`
    (`chat-rpc.handlers.ts:577-586`). Only the internal `list()` returns the bare array
    (`chat-follow-up-queue.service.ts:461-466`, via `heldItems` `:585-586`); the item shape is
    `QueuedFollowUpSnapshot { clientMessageId, content, files?, images? }`
    (`follow-up-queue.types.ts:28-34`) with stored host paths and inline image bytes.
    The redaction validates and **rebuilds the envelope**:
    1. `data` must be a plain object (not an array) with an `items` array; otherwise throw
       (fail closed: the only failure case is a response that is not this envelope).
    2. Each item must be a plain object with string `clientMessageId` and `content`, optional
       `files` (array of strings) and optional `images` (array of plain objects with string
       `data` and `mediaType`); otherwise throw. Each item is rebuilt with `clientMessageId`
       and `content` unchanged; `files` mapped per entry to `ptah-upload:<uuid>` when the last
       two path segments are `uploads/<deviceRef>/` followed by `<uuid>[.<ext>]` (the upload
       store's own naming, component 11), else to `'(host file)'`; `images` mapped to
       `{ mediaType, data: '' }` (no bytes). Extra item keys are dropped.
    3. The receipt fields are not attachment data and pass through with their values
       unchanged: `receipt` when it is one of the five literals, `receiptErrorCode` when it is a
       string, `receiptCommitted` when it is a boolean. An own property whose value is
       `undefined` is accepted and omitted from the output (equal on the wire, since JSON drops
       it). A defined value of the wrong type throws. Extra top-level keys are dropped.
    The renderer's queued-message chip shows a placeholder for an empty `data`.
    Cases in `remote-redactions.spec.ts`, both driven through the real handler
    (`ChatRpcHandlers` `chat:queued-list` with a stub follow-up queue) and then the real
    redaction, each asserting the redaction does not throw and component 4 returns
    `success: true`: (i) populated list: two items, one with a desktop path, one with an
    upload-store path and an image → `items` projected (`'(host file)'`, the ref, `data: ''`),
    no receipt keys; (ii) empty-items receipt lookup: `clientMessageId` sent, the stub reports
    `receipt: 'rejected'`, `receiptErrorCode: 'SESSION_CHANGED'` (the code
    `abandonPending` records, `chat-follow-up-queue.service.ts:244`) →
    `{ items: [], receipt: 'rejected', receiptErrorCode: 'SESSION_CHANGED',
    receiptCommitted: false }` deep-equal to the handler output; (iii) receipt lookup for an
    unknown id (handler emits `receipt: undefined`, `receiptErrorCode: undefined`) →
    `{ items: [], receiptCommitted: false }`, success; (iv) no queue service → `{ items: [] }`,
    success. Plus a direct case with populated `items` and all three receipt fields set (the
    type allows both) → items redacted, receipt fields deep-equal to the input. Fail-closed
    cases: a bare array `data`, a missing `items`, `receipt: 'other'`, `receiptCommitted: 'yes'`
    and an item with a numeric `content` each throw.
    Assumption: locate the chip that renders `images[*].data` with
    `grep -rn "queued" libs/frontend/chat/src/lib --include=*.ts -l` and confirm it builds a
    `data:` URL; add the empty-data placeholder there (B6).
- Redactions are typed against the result type (`RpcMethodResult<'auth:getAuthStatus'>` or the
  named result interface). Every redaction fails closed: a `data` value of the wrong shape makes
  the redaction throw, and component 4 sends the generic failure, never the input.
- Shared secret vocabulary (`secret-shape.ts`): `SECRET_FIELD_NAMES` (case-insensitive exact:
  `keyhint`, `apikeyhint`, `key`, `apikey`, `token`, `accesstoken`, `refreshtoken`, `bottoken`,
  `secret`, `clientsecret`, `password`, `privatekey`), `MASKED_HINT_PATTERN = /•{2,}\s*\S{2,}/u`,
  `DEVICE_TOKEN_PATTERN = /ptr1\./i`, `URL_USERINFO_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i`,
  `KEY_SHAPED_PATTERN` (a 40+ character run of `[A-Za-z0-9_-]` containing an upper-case letter,
  a lower-case letter and a digit, so 40-hex commit SHAs and UUIDs do not match), and
  `findSecretShapes(value): { path: string; rule: string }[]` (deep walk of objects and arrays,
  never returns values). Used by the redactions (field names) and by the sweep (component 6).
- Verified contracts: shapes cited in Codebase evidence; `ptr1.` prefix (parent plan 4.11.1
  comment on `isSafeRemoteId`).
- Dependencies: component 1 rows, component 4 hook.
- Failure behaviour: as component 4.
- Verification seam: `remote-redactions.spec.ts` (each redaction on fixtures with well-formed
  hints, `•••• abcd`, and URLs with and without userinfo; the effective-route lesson: fixtures
  must pass the real schemas). `git:remotes` cases, each asserting neither the secret substring
  nor `?`/`#` survives: query-only credential `https://h/r.git?access_token=shortvalue` →
  `https://h/r.git`; mixed `https://u:p@h:8443/r.git?token=x#y` → `https://h:8443/r.git`;
  malformed `https://[bad/r.git?t=x` → `'(hidden)'`; `weird?token=x` → `'(hidden)'`.
  Remote-helper cases (P2-D26), each run once with the value in `fetchUrl` and once in
  `pushUrl` (the other field holding the control), asserting the field is exactly
  `'(hidden)'` and the output contains neither `shortvalue` nor `::`:
  `helper::token=shortvalue`, `ext::sh -c 'curl https://h/?t=shortvalue'`, `ext::cmd`,
  `persistent-https::https://u:shortvalue@h/r.git`. A white-box case calls the scp expression
  alone on `helper::token=shortvalue` and `ext::cmd` and asserts no match (the lookahead guard
  holds without step 2). Controls: `git@github.com:org/repo.git` unchanged in both fields
  (same input object for fetch and push); `git@host:/srv/r.git` unchanged;
  `https://[::1]:8443/r.git` → `https://[::1]:8443/r.git` (the `::` rule does not fire inside
  an authority); `/srv/git/r.git` unchanged; non-object `data`, `remotes` not an array, and an
  element with a non-string URL each throw. `chat:queued-list` cases: see the projection above
  (P2-D27). `secret-shape.spec.ts` (each rule, no value in findings, SHA and UUID negatives,
  `tokens: { input: 1 }` negative).
- Files: CREATE `libs/backend/remote-access/src/lib/policy/secret-shape.ts` (+ `.spec.ts`),
  CREATE `libs/backend/remote-access/src/lib/policy/remote-redactions.ts` (+ `.spec.ts`),
  MODIFY `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts` (four rows:
  the three above and `chat:queued-list`),
  MODIFY `libs/backend/remote-access/src/index.ts` (export `findSecretShapes`,
  `REMOTE_METHOD_POLICIES`, `RemoteReachableMethod`, `remotePolicyOf`).

### 6. Secret-leak guard test (item 5)

- Purpose: fail the build when any remote-reachable method's real response carries a secret.
- Decision: real handlers with fixture data (P2-D6). It would have caught `auth:getEffectiveRoute`.
- Design:
  - Location: `apps/ptah-electron/src/remote-access/remote-response-secrets.spec.ts` (the app may
    import both `rpc-handlers` handler classes and the `remote-access` registry; the P1 remote
    integration specs already live here).
  - Fixture table `REMOTE_LEAK_FIXTURES: Record<RemoteReachableMethod, LeakFixture>` (exhaustive,
    typed; a newly reachable method fails `tsc` until it has a row) in
    `apps/ptah-electron/src/remote-access/remote-response-secrets.fixtures.ts`:
    `LeakFixture = { drive: (h: SweepHarness) => Promise<RpcResponseEnvelope>; expect: (data:
    unknown) => void; allow?: { rule: string; path: string; reason: string }[] } |
    { noHostSecret: { producers: readonly string[]; reason: string } }`.
  - Success-path contract (P2-D20). A `drive` fixture seeds **every** dependency the handler
    calls, not only the family's secret source, well enough that the call reaches a real success
    response. The sweep asserts, in this order and with separate failure messages: (1) the
    envelope is `success: true` (an error, a rejected promise or `success: false` fails the test
    as "driven call did not succeed"; a clean error is never a pass); (2) `expect(data)` holds:
    the fixture's branch assertion that the response contains the specific branch that would
    carry the secret; (3) only then the leak checks below. Error-path leak tests are separate
    cases with their own names. Worked example `auth:getEffectiveRoute`: it calls
    `auth:getAuthStatus` and `llm:getProviderStatus` internally and fails if either is missing
    (`effective-route-method.ts:130-155`), builds the Gemini row only when the Antigravity row is
    present (`:227-237`), and its schema drops a malformed hint (`:69-80`). Its fixture registers
    both dependency handlers, seeds a Gemini native key whose produced `keyHint` matches the real
    schema `/^•••• .{4}$/u`, asserts in a pre-check that the internal `auth:getAuthStatus` result
    carries that hint (the input really had a valid hint), and `expect` asserts the output
    contains the saved Gemini row (shape as `effective-route-method.spec.ts:90-102`). Only then
    does the absence of the hint count.
  - Pass-through responses. A handler that returns another service's output is not proven safe
    by its own file. Methods whose handler returns a value built elsewhere get a `drive` fixture
    that seeds the producer; `chat:queued-list` (returned by `chat-rpc.handlers.ts:573-586`,
    items built in `session-stream-pump.service.ts:620-626`) is driven with a queued follow-up
    that carries a canary in a stored path and image data, and asserts the redacted projection
    (component 5). A `noHostSecret` row lists `producers`: the handler file and every file that
    constructs the returned object; the tripwire scans each producer. A further tripwire check:
    when the handler body for that method (found from `registerMethod('<m>'`) returns the result
    of a call on an injected member (`return this.<x>.` or `return await this.<x>.`), a row
    whose `producers` holds only the handler file fails with "pass-through needs its producer or
    a drive fixture".
  - `SweepHarness` builds a tsyringe child container (pattern of
    `remote-dispatch.integration.spec.ts:61-105`) with a real `RpcHandler`, registers the real
    handler class for the family under test, and seeds every secret source the family reads with
    canaries: an Anthropic-shaped key, a provider key, a Gemini native key (so the real code path
    produces a `•••• xxxx` hint), a `ptr1.` device token, a bot token, a git remote with
    `https://canary-user:CANARY_TOKEN@example.invalid/r.git`. Calls go through
    `runWithRpcSource({ kind: 'remote', ... })` and `rpc.handleMessage`, then through
    `remotePolicyOf(method)`'s redaction (the same function component 4 applies).
  - Assertions per driven method: the response (success data or error text) contains no canary
    substring, and `findSecretShapes` finds nothing outside the row's `allow` entries.
  - Driven families (minimum): every reachable `auth:*`, `llm:*`, `provider:*`, `webSearch:*`,
    `voice:get*`, `review:get*`/`review:list*`, `ptahCli:list*`, `agent:getConfig`,
    `config:*`, `git:remotes`, `git:info`, `mcpDirectory:*` reads, `plugins:get-config`,
    `gateway:status`, `bots:get`/`bots:list`, `harness:*` reads, `settings:getMotion`.
  - Tripwire: for each `noHostSecret` row the spec reads every file in `producers` and fails if
    one references a secret source: any `SECRET_FIELD_NAMES` member as an identifier or property,
    `maskKeyHint`, or the secret-storage token. Assumption: confirm the exact export name in
    `mask-key-hint.ts` (cited by the codex audit) and the secret-storage token name in
    `libs/backend/platform-core/src/di/tokens.ts` before writing the list.
- Dependencies: components 1, 5; handler classes from `@ptah-extension/rpc-handlers`.
- Failure behaviour: test-only.
- Quality requirements: runs in the `ptah-electron` Jest project; no network, no real CLI
  (adapters stubbed); finishes inside the default Jest timeout per family.
- Verification seam: the spec itself, plus a required pre-fix negative control that runs through
  the same `drive` path, harness and seeding as the real row: a fixture-local handler variant that
  restores the pre-`4287b84e28` behavior (`nativeApiKeyStatus: key`, passing `keyHint` through)
  must pass steps (1) and (2) and then fail step (3) with the hint finding. A control that fails
  at (1) or (2) is itself a test failure, so the control proves the sweep reaches the leaking
  branch. A second control drives a fixture whose dependency is left unseeded and asserts the
  sweep reports "driven call did not succeed", not a pass.
- Files: CREATE `apps/ptah-electron/src/remote-access/remote-response-secrets.spec.ts`, CREATE
  `apps/ptah-electron/src/remote-access/remote-response-secrets.fixtures.ts`. Assumption: the
  app's `tsconfig.app.json` excludes `*.fixtures.ts` from the app compilation or it is harmless
  (esbuild bundles from entry points only); check the include/exclude globs and add the exclude
  if the app typecheck pulls Jest types.

### 7. D34 M2 containment (agent and command discovery)

- Purpose: discovery never returns or reads a project entry whose real target leaves the
  admitted root, for desktop and remote callers.
- Responsibilities:
  - New helper `contained-read.ts` (three uses: agent files, command files, skill files),
    with injectable `ContainmentDeps { platform: NodeJS.Platform; realpath(p): Promise<string> }`
    (default `process.platform` and `fs/promises.realpath`, the shape of `AdmissionDeps` at
    `remote-workspace-admission.ts:29-34`):
    - `resolveProjectRoot(workspaceRoot, deps): Promise<ContainedRoot | null>`: `realpath` of the
      root, made `comparable`; any failure → `null`. `ContainedRoot` is a branded object, so a
      project scan cannot be called with a raw string or `undefined`.
    - `realpathWithin(candidate, root: ContainedRoot, deps): Promise<string | null>`:
      `realpath(candidate)`, then `comparable`, then `isInside(root, real)`; any `realpath`
      failure → `null`.
    - Comparison (P2-D22): exact, separator-bounded, the same rule as workspace admission
      (`remote-workspace-admission.ts:132-154`): `comparable` changes only the separator (`/` →
      `\`) and the drive letter's case on win32 and nothing on other platforms; `isInside` is
      equality or `startsWith(root + sep)` (root already ending in `sep` used as is). It never
      folds the case of a name, so a link under `ws` to the case-distinct sibling `WS` is outside.
      `isPathWithinRoots` (`platform-core/src/utils/path-containment.ts:44-49,64-66,85-86`
      lowercases on win32) is not used here. The two functions are copied, not imported: the
      admission module is in `apps/ptah-electron`, which `workspace-intelligence` cannot import;
      the header comment cites the admission file as the reference.
    - `readContainedText(realPath)`: `fs.open(realPath, O_RDONLY | (O_NOFOLLOW ?? 0))`,
      `handle.stat().isFile()` else throw, `handle.readFile('utf-8')`, close in `finally`.
  - Scope separation. The project and user scans become separate methods, so a missing root can
    never select the unrestricted path: `scanProjectAgentDirectory(dir, root: ContainedRoot)`
    and `scanUserAgentDirectory(dir)` (today's body); the same split for commands
    (`scanProjectCommandDirectory`, `scanUserCommandDirectory`) and `scanWorkspaceSkills(dir,
    root: ContainedRoot)` (project only).
  - `AgentDiscoveryService.discoverAgents` (`agent-discovery.service.ts:200-217`): `root =
    await resolveProjectRoot(workspaceRoot)`. `root === null` → project agents `[]` and one
    `reportScanFailure(workspaceRoot, error)`; the project scan is skipped. The user scan at
    `:215-217` keeps following links (P2-D7) and never receives the project directory.
  - `scanProjectAgentDirectory` (was `:358-366`): `realpathWithin(dir, root)` must succeed (a
    linked `.claude/agents` pointing outside → no project agents, one warn); each `.md` entry
    passes `realpathWithin` and is read with `readContainedText(real)` by `parseAgentFile(filePath,
    real)` (`:414-416`); `filePath` in the result stays the lexical path (UI unchanged).
  - `CommandDiscoveryService.discoverCommands` (`command-discovery.service.ts:248-267`): same
    `resolveProjectRoot`; `null` skips both the project commands and the workspace skills scans.
    Every resolved project file is checked and read through `realpathWithin` +
    `readContainedText`: each command `.md` (`:480`) and each `SKILL.md`. Skill entries are
    accepted when `isDirectory()` or `isSymbolicLink()` (`:561`), so a linked skill directory is
    a valid source today; its `SKILL.md` is kept only when its real path is inside `root`.
    Assumption: a pre-TASK_2026_278 skill junction that points outside the workspace drops out
    of the picker; check with `grep -rn "symlink\|junction" libs/backend/*/src --include=*.ts -l`
    that the reconciler replaces such junctions with real directories, and record the result in
    the batch report.
  - Failure-mode rule: a failed project-root resolution (`realpath` throws: ENOENT, EACCES,
    ELOOP, EPERM or any other) makes every project-scope scan of that call return nothing. It
    never falls through to the user-scope scan path and never scans the lexical root.
  - Cache: unchanged single cache; it now holds contained entries only.
- Verified contracts: exact comparison reference `comparable`/`isInside`
  (`remote-workspace-admission.ts:132-154`) and its case-distinct test
  (`remote-workspace-admission.spec.ts:182-228`); scan sites `agent-discovery.service.ts:212-217,
  358-366,414-416`, `command-discovery.service.ts:259-267,480,558-565`.
- Dependencies: `node:fs/promises`, `node:path` only (no new `platform-core` use).
- Failure behaviour: an uncontained or unreadable entry is skipped and counted in the existing
  scan-failure logging (`reportedScanFailures`, `:368-405`); discovery still returns builtin and
  contained entries.
- Quality requirements: one extra `realpath` per entry; scans are already per call (`:121`).
  Residual risk: a link swapped between `realpath` and `open` in an intermediate directory needs
  write access to the workspace; recorded, not mitigated further.
- Verification seam: `agent-discovery-containment.spec.ts` (temp dirs, `symlinkSync`, skip with a
  logged reason on EPERM as Windows CI may refuse links): the r5 reproduction (linked entry to a
  valid agent outside every root, unique name and marker, cold cache → marker absent); linked
  entry inside the root kept; linked `.claude/agents` dir pointing outside → none; warm cache
  after a cold contained scan still contains no outside entry; user-scope link still followed;
  `realpath` of the root rejected (injected deps, EACCES) → no project entries and the user scan
  still runs with only the home directory. `contained-read.spec.ts` with injected win32 deps over
  a case-sensitive fake disk (as `remote-workspace-admission.spec.ts:182-228`): a file under
  `C:\Work\ws` resolving to `C:\Work\WS\x.md` is outside; `C:\Work\ws2\x.md` is outside;
  `c:/Work/ws/a.md` (drive case, slashes) is inside. Same cases for commands and for a linked
  skill directory whose `SKILL.md` resolves outside (dropped) or inside (kept) in
  `command-discovery-containment.spec.ts`.
- Files: CREATE `libs/backend/workspace-intelligence/src/autocomplete/contained-read.ts` (+
  `.spec.ts`), MODIFY `.../autocomplete/agent-discovery.service.ts`, MODIFY
  `.../autocomplete/command-discovery.service.ts`, CREATE
  `.../autocomplete/agent-discovery-containment.spec.ts`, CREATE
  `.../autocomplete/command-discovery-containment.spec.ts`.

### 8. Preview badge glyph fix

- Purpose: the Preview badge shows a readable "info" glyph in both themes.
- Cause: the literal `i` at caption size (0.6875rem, `ptah-tokens.css:66`) in bold, centered in a
  0.75rem box (`remote-access-section.component.css:33-39`), reads as a single bar because dot
  and stem merge at that size; the effect is strongest on the dark surface.
- Fix (font-independent; the other badge glyphs `●` and `!` stay text):
  - Template `remote-access-section.component.html:12`: replace
    `<span class="ra-glyph" data-ink="info" aria-hidden="true">i</span>` with
    `<span class="ra-glyph ra-glyph-info" data-ink="info" aria-hidden="true"></span>`
    (decorative; the word "Preview" carries the meaning, DS-11).
  - CSS, appended after the `[data-ink='info']` rule:

    ```css
    ptah-remote-access-setting .ra-glyph-info {
      position: relative;
      box-sizing: border-box;
      width: 0.75rem;
      height: 0.75rem;
      border: 1.5px solid currentColor;
      border-radius: 9999px;
      vertical-align: -0.125rem;
    }
    ptah-remote-access-setting .ra-glyph-info::before,
    ptah-remote-access-setting .ra-glyph-info::after {
      content: '';
      position: absolute;
      left: 50%;
      width: 1.5px;
      transform: translateX(-50%);
      border-radius: 1px;
      background: currentColor;
    }
    ptah-remote-access-setting .ra-glyph-info::before { top: 1.5px; height: 1.5px; } /* dot */
    ptah-remote-access-setting .ra-glyph-info::after { top: 4px; height: 3.5px; }   /* stem */
    ```

    The color stays `var(--ptah-state-info)` from the existing `[data-ink='info']` rule.
- Verification seam: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`; the
  section's existing component spec still finds `remote-access-preview-badge`; mandatory Electron
  visual check of Settings → Advanced → Remote access (off and enabled) in light and dark theme,
  under `node scripts/verify.mjs --exec --task p2-badge -- <command>`, before/after images in a PR
  comment (CLAUDE.md "Product focus").
- Files: MODIFY
  `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.css`,
  MODIFY `.../remote-access-section.component.html`.

### 9. Capability snapshot (R-P2-04)

- Purpose: the renderer knows what a remote client cannot do and why.
- Contract (shared, `rpc-remote-access.types.ts`):

  ```ts
  export interface RemoteCapabilitySnapshot {
    readonly v: 1;
    readonly unavailable: readonly { method: RpcMethodName; reason: 'host-only' | 'desktop-admin'
      | 'browser-fallback'; fallback?: 'upload' | 'download' | 'new-tab' | 'known-workspaces' }[];
    readonly permissionCeiling: 'auto-edit';
    readonly alwaysAllow: false;
  }
  ```

- Responsibilities:
  - `buildRemoteCapabilitySnapshot()` in `remote-access` (`policy/remote-capability-snapshot.ts`)
    derives the list from `REMOTE_METHOD_POLICIES` once per process (frozen).
  - `AuthOkFrame` gains `capabilities: RemoteCapabilitySnapshot` (`frames.ts:29-35`); ws-host
    sets it (`ws-host.ts:132`).
  - `bridge.js` validates the field (object, `v === 1`, array of `{ method: string }`, ceiling
    `'auto-edit'`, `alwaysAllow === false`) and copies it into
    `window.ptahConfig.remoteCapabilities`. If the field is missing or invalid, the bridge sets
    `{ incomplete: true, permissionCeiling: 'auto-edit', alwaysAllow: false }` instead (never an
    empty "everything available" list). With `incomplete`, `isAvailableRemotely` returns false
    for the five browser-fallback methods, so the renderer uses the browser paths. The yolo row
    stays disabled and "Always allow" stays hidden. Host-only refusals still come from the host.
  - `VSCodeService` (`vscode.service.ts:37,199-200`): `WebviewConfig.remoteCapabilities?`;
    getters `remoteCapabilities` and `isAvailableRemotely(method)` (desktop: always true).
  - Consumers in P2 (bounded to the chat essential path and the fallback controls):
    `autopilot-popover.component.ts` shows the `yolo` row disabled with the reason "Not
    available from a remote browser" when `isRemoteClient`; `permission-request-card.component.ts`,
    `compact-session-callout.component.ts:150` and `chat-attention-source.service.ts:201` omit
    the "Always allow" action when `alwaysAllow === false`; the R-P2-05 swap points (component
    10) read `fallback`. Other host-only actions outside these views keep P1 behavior: the host
    refuses and the renderer shows the error text ("This action works only on the desktop.").
- Dependencies: shared type; component 1.
- Failure behaviour: see the bridge rule above (fail to the restrictive state).
- Quality requirements: snapshot size is a few KB once per connection; no per-call cost.
- Verification seam: `remote-capability-snapshot.spec.ts` (every non-reachable registry method
  appears once with the right reason); `ws-host.spec.ts` (auth:ok carries it); `bridge.spec.ts`
  (valid, invalid and missing snapshot); popover and permission card specs (remote and desktop).
- Files: MODIFY `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`; CREATE
  `libs/backend/remote-access/src/lib/policy/remote-capability-snapshot.ts` (+ `.spec.ts`);
  MODIFY `libs/backend/remote-access/src/lib/ws/frames.ts`, `.../ws/ws-host.ts`,
  `.../ws/ws-host.spec.ts`; MODIFY `apps/ptah-electron/src/assets/remote-access/bridge.js`,
  `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`; MODIFY
  `libs/frontend/core/src/lib/services/vscode.service.ts`;
  MODIFY `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts`,
  `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts`,
  `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-callout.component.ts`,
  `libs/frontend/chat/src/lib/services/chat-attention-source.service.ts`, and their specs.

### 10. Browser fallbacks (R-P2-05)

- Purpose: common host features work from a browser without host dialogs.
- Frontend or bridge only (registry change is the browser `remote-fallback` row of component 1):
  - External links: `artifacts:openLink` callers (`display-window.component.ts:215`,
    `command-rail-display.component.ts:508`) call `window.open(url, '_blank',
    'noopener,noreferrer')` when `!isAvailableRemotely('artifacts:openLink')`.
  - Save and export: callers of `file:save-dialog` already hold the content; on a remote client
    they create a `Blob`, an object URL and an `a[download]` click, then revoke the URL.
    `settings:export`, `quality:export`, `enhancedPrompts:download` stay host-only (they build
    data on the host and return no content; a data-returning variant is a later change).
    Assumption: find every `file:save-dialog` caller with
    `grep -rn "'file:save-dialog'" libs/frontend` and list them in the batch report.
  - Folder selection: `electron-layout.service.ts:341` (`workspace:addFolder`) shows the list
    from `workspace:listRecent` (shared) and switches with `workspace:switch` (shared, admitted).
  - Clipboard: Clipboard API; no RPC involved. Both remote origins are secure contexts (HTTPS
    tailnet; `http://127.0.0.1` loopback).
  - Voice: browser microphone permission through the existing recorder; `voice:transcribe` is
    shared. Assumption: confirm the recorder uses `getUserMedia` in the renderer, not a host
    capture RPC.
  - Artifacts: already opaque (P2-D14). Add the R-P2-05 test: an artifact script that reads
    `localStorage`/`sessionStorage` and fetches `/api/session` gets a `SecurityError` / no token
    and a refused request (opaque `Origin: null` fails RT-04's origin check, and no bearer
    token is available).
- Needs the upload endpoint (component 11): `file:pick`, `file:pick-images`, and drag-and-drop of
  non-image files. `composer-attachments.service.ts` on a remote client uses a hidden
  `<input type="file" multiple>` (accept `image/*` for images) and drag-and-drop file content,
  uploads each file, and keeps the returned `uploadId`s; it never reads `File.path`.
- Files: listed in components 9, 11 and the batch table.

### 11. Upload endpoint (R-P2-05)

- Purpose: authenticated, bounded file transfer from a remote browser to a host-owned directory.
- Route: RT-06 `POST /api/upload`, row `{ id: 'RT-06', methods: ['POST'], upgrade: false,
  origin: 'required-exact' }` in `ROUTES` and `lookup` (`route-table.ts:4-44,70-106`); target
  `{ kind: 'api', name: 'upload' }`. Host check, method check and exact Origin as every POST row.
- Auth: `Authorization: Bearer <device token>` verified with the same device-store check as RT-04
  (`session-endpoint.ts:13`); the upload is bound to that device id. Missing or invalid → 401,
  nothing read past the headers.
- Request: header `X-Ptah-Upload-Kind: image | file`, optional `X-Ptah-Upload-Ext` (validated
  `[a-z0-9]{1,10}`, P2-D15); body raw bytes. Limits enforced while streaming: image 5 MiB
  (`libs/shared/src/lib/utils/image-media-type.ts:26`), file 25 MiB; per-device quota 10 files
  and 50 MiB over every upload not yet released (writing, pending, claimed or admitted).
  Reservation (P2-D23): before the first body byte is read, the store synchronously reserves
  one slot and `min(Content-Length, kind limit)` bytes (the kind limit when no length is sent);
  over the quota → 429 with nothing read. While streaming, bytes past the reservation grow it
  synchronously or stop the read with 413. Finish: the reservation shrinks to the actual size
  and the upload becomes `pending`. Any failure, abort or revoke releases the reservation and
  removes the partial file. Each upload carries the device's revoke generation taken at
  reservation; the publish step (`writing` → `pending`) is refused when the generation changed,
  so an in-flight write never republishes after a revoke cleanup. Images are sniffed with
  `resolveImageMediaType`; a non-image body for kind `image` → 415.
- Storage: `<userData>/remote-access/uploads/<deviceRef>/` (dir `0o700`, file `0o600`, created
  with `wx`); file name `<uuid>.<ext>` or `<uuid>`. `deviceRef` is a salted hash, not the device
  id. Never a browser path or name.
- Response: `{ uploadId, kind, size, mediaType? }`.
- Consumption: attachment envelopes (P2-D21). A remote call can carry attachments in three
  shapes; each is rewritten by one function `rewriteRemoteAttachments(method, params)` in a new
  `remote-attachment-refs.ts` that `ElectronRemoteGateway.dispatchRpc` calls beside workspace
  admission (`electron-remote-gateway.ts:28-67`), for remote sources only:
  | Method | Ref location | Shape |
  | --- | --- | --- |
  | `chat:start` | `params.options.files`, `params.options.images` (`rpc-chat.types.ts:109-115`) | files `string[]` of `ptah-upload:<uuid>`; images `{ uploadId }[]` |
  | `chat:continue` | top-level `params.files`, `params.images` (`rpc-chat.types.ts:180-203`) | same |
  | `agent:sendMessage` | `turn.images` and the path fields read at `agent-message-rpc.handlers.ts:44-65,122-123` (sent by `lane-delivery.controller.ts:126-134`) | same ref forms. Assumption: confirm the exact path field names at those lines before coding |
  Rules, for each of the three: refs are accepted only at the location of the table row; a
  `files`/`images`/`turn.images` key at any other location of that call (both schemas permit
  extra fields, `chat-rpc.schema.ts:68-81,110-142`) is refused. Each `files` entry must match
  `^ptah-upload:[0-9a-f-]{36}$` and name a `file`-kind upload; each image entry must be exactly
  `{ uploadId }` naming an `image`-kind upload. A raw host path, inline base64 (`data` or any
  extra key), a wrong-kind ref, a non-array, or a duplicate id refuses the whole call with
  `REMOTE_FORBIDDEN` "Invalid request." before dispatch; nothing is claimed. `agent:sendMessage`
  stays `shared` and gets the same treatment (parent O8 covers lane turns), rather than being
  reclassified: lane delivery is the reason a phone user opens a lane. Desktop and display
  sources bypass the function; their raw paths and inline images are unchanged.
- Atomic claim (P2-D23). After validation, one synchronous `store.claimMessage(deviceRef,
  { files, images })` call validates and claims the whole ref set of the message before any
  `await`: every id must exist, belong to this device, be `pending` and of the right kind, and
  the set must have no duplicates and stay within 10 refs and 50 MiB across both arrays (parent
  `task-description.md:1146-1152`); otherwise nothing changes and the call is refused. On
  success every ref moves to `claimed` under one new host `claimId`. Only then are image bytes
  read (images become `InlineImageAttachment`, so no base64 crosses the WebSocket, O8) and file
  refs become host paths. A read failure releases the whole claim and refuses the call. Two
  concurrent dispatches (`ws-host.ts:101-108`) with overlapping refs: the second
  `claimMessage` sees `claimed` and fails; it can never hold part of a set.
- Message-bound retention (P2-D24 as replaced by P2-D28). A claim is bound to its owning
  message and that message's owning turn, recorded at admission, never discovered later by
  polling: `{ claimId, deviceRef, method, tabId, clientMessageId?, sessionId?, phase:
  'admitted' | 'queued' | 'running', runningSince?: number, released: boolean }`. Image files
  are released right after their bytes are read (the dispatched frame holds the bytes, not the
  path). File refs follow the message. Release is idempotent per `claimId`: the first trigger
  frees the files and the quota exactly once; every later trigger for that claim is a no-op.
  - Why not turn-end polling (round 1): the turn-end payload has no message id
    (`sdk-hook.schemas.ts:78-86`, failure `:89-105`); a delivered receipt can be pruned ten
    minutes after it turns terminal (`chat-follow-up-queue.service.ts:55-56,218-225,228-233,
    540-553`), so a missing receipt does not prove withdrawal; and a `chat:continue` reply can
    already carry `settled: true` (`rpc-chat.types.ts:254-255`,
    `chat-session.service.ts:2554-2566`), so no later turn end need occur.
  - Verified per-message terminal signal: the stream event `TurnStateEvent` carries
    `consumedClientMessageId`, "Client prompt consumed by this turn"
    (`libs/shared/src/lib/types/execution/stream-background.ts:344-350`), with a terminal
    `phase` (`isTerminalTurnPhase`, `:283-285`) or `retirementOnly: true`. Every provider sets
    it for a turn that carried a `clientMessageId`: Claude SDK at the result
    (`stream-transformer.ts:861-864,1219-1235`), interrupted and displaced turns
    (`sdk-message-transformer.ts:247-273`), Codex (`codex-chat-turn-stream.ts:559,579,617`) and
    provider sessions (`provider-session-turn-stream.ts:182`). The renderer already retires a
    queued prompt on exactly this field (`turn-state-applier.service.ts:98-104,128-135`). The
    Claude pump emits the queue state `delivered` when it yields the follow-up as a new turn
    (`session-stream-pump.service.ts:301-340`) and holds the next prompt until the previous
    result's terminal event has passed through the consumer (`stream-transformer.ts:867-868`).
  - Host observation seam (new): `ChatStreamBroadcaster.onTurnState(listener: (o: { tabId:
    string; sessionId: string | undefined; event: TurnStateEvent }) => void): () => void`. The
    broadcaster calls each listener inside its per-stream `publish` closure
    (`chat-stream-broadcaster.service.ts:237-253`, reached for every stream event at `:349` and
    the synthetic turn state at `:287`) for each `eventType === 'turn_state'` event, before the
    delivery coordinator's visibility routing, which drops non-terminal and retirement-only
    events of hidden tabs (`chat-stream-delivery-coordinator.service.ts:177-197`). A throwing
    listener is caught and logged and never breaks the stream; the returned function removes
    the listener. Assumption: confirm the Codex-native and provider-session turns publish
    through the same `publish` closure (grep `eventType: 'turn_state'` and `toTurnStateEvent(`
    under `libs/backend/rpc-handlers/src/lib/chat`); any other publisher of `turn_state` calls
    the same listener set.
  - Wiring (new `apps/ptah-electron/src/remote-access/remote-upload-retention.ts`, created by
    the registration in `register-remote-access.ts`, disposed on service stop): subscribes
    (a) `ChatStreamBroadcaster.onTurnState`; (b) the agent adapter's optional
    `onQueuedFollowUpState` (`follow-up-queue.types.ts:53-57`, states `queued | delivered |
    withdrawn | failed | steered`, `:13-26`), feature-checked as the queue service does;
    (c) `SdkAdapterEvents.onTurnFailed`, the bus the failure notifier consumes
    (`session-lifecycle-notifier.ts:53-70,143-159`), payload with `sessionId` and `timestamp`
    (`sdk-hook.schemas.ts:89-105`). It forwards normalized observations to the store; the
    store's state machine is pure and owns every decision. Assumption: confirm the gateway's
    container resolves the broadcaster, `TOKENS.AGENT_ADAPTER` (the adapter the broadcaster
    injects, `chat-stream-broadcaster.service.ts:106`) and `SDK_TOKENS.SDK_ADAPTER_EVENTS`.
  - Admission: after the atomic claim (P2-D23) and before dispatch, the claim is recorded with
    its keys: `chat:start` → `tabId` (no client id exists on `ChatStartParams`), `phase:
    'running'`, `runningSince = now` (a new session has no earlier turn); `chat:continue` →
    `(sessionId, tabId, clientMessageId)`, `phase: 'admitted'`. A remote `chat:continue` that
    carries refs without a `clientMessageId` is refused (unchanged), so every such claim has an
    exact message key. Observation starts at admission, so a terminal that arrives before the
    RPC reply is matched.
  - Release triggers (first one wins):
    - T1 dispatch outcome: a throw, `success: false` or `cancelled` → release.
    - T2 already settled: a `chat:continue` reply with `settled: true`
      (`rpc-chat.types.ts:254-255`) → release at once; the owning turn has already ended.
    - T3 own terminal: a `turn_state` with `consumedClientMessageId` equal to the claim's
      `clientMessageId`, same `sessionId` (or same `tabId` while the claim has no session),
      and a terminal phase or `retirementOnly` → release. This is the primary trigger for a
      `chat:continue`, whether it ran at once, was queued behind turn A and later delivered, or
      completed before the reply. A terminal naming another message (turn A) never releases B.
    - T4 never ran: queue state `withdrawn` or `failed` for `(sessionId, clientMessageId)`
      (including the session-end failure, `chat-follow-up-queue.service.ts:570`) → release.
    - T5 session-bound turn: a claim whose owning turn is the session's current turn rather
      than a turn named by its id — `chat:start` (from admission) and a `chat:continue` whose
      queue state became `steered` (it joined the running turn; `runningSince` = the steer
      observation) — is released by the first non-`retirementOnly` terminal `turn_state` of
      that session (or tab) whose `timestamp` (`stream-background.ts:326-327`) is at or after
      `runningSince`. A steer can only join a running turn and a new session has no earlier
      turn, so this terminal is the owning turn's.
    - T6 failed turn: `onTurnFailed` for the session releases its claims in `phase:
      'running'` whose `runningSince` is strictly before the event `timestamp`. A message B
      that became `running` on its `delivered` observation after turn A failed is therefore
      kept, and released by its own T3 or T6.
  - Phase bookkeeping: a `chat:continue` reply with `queueState: 'queued'` or a `queued`
    observation sets `phase: 'queued'` (a held message keeps its files when turn A ends: A's
    terminal names A, not B); a `delivered` or `steered` observation, or a reply without
    `queueState: 'queued'` and without `settled: true`, sets `phase: 'running'` with
    `runningSince = now` unless already set. Bookkeeping never releases on its own.
  - `agent:sendMessage` file refs: released by T1, else by the backstop below (lanes have no
    follow-up receipt). Assumption: if a lane turn-end signal exists, use it instead; check the
    lane delivery controller's completion path in B6.
  - Backstop only (the 1-hour sweep, one `unref`'d interval per store, cleared on service
    stop): (i) the parent "1 hour unused" rule (`task-description.md:1146-1152`) applies to
    uploads that were never claimed (`pending` for 1 hour → deleted); (ii) a claim older than 1
    hour is released only when every condition holds: it is not `phase: 'queued'`; the last
    `turn_state` the store observed for its session (or tab) has a terminal phase (the store
    records the last phase per session from the same listener); and, for a claim with a
    `clientMessageId`, `ChatFollowUpQueueService.receipt(sessionId, tabId, clientMessageId)`
    (`chat-follow-up-queue.service.ts:408-417`) is neither `'queued'` nor `'pending'`. Session
    inactivity alone never releases a claim, and a held item stays `'queued'` in the receipt map
    because only non-queued states are pruned (`:553`). A backstop release logs
    `upload-claim-backstop` (device reference, phase, age) because it means a terminal signal
    was missed. Assumption: confirm the queue service is a container singleton the gateway can
    resolve and that `receipt` stays public (`:408`).
- Retention (`RemoteUploadStore`, one per service): the message rules above;
  delete a device's directory when its tokens are revoked (revoke-all today; per-device revoke
  arrives in P4 and calls the same method), bumping the device's revoke generation first; wipe
  the uploads root at service start.
- Failure behaviour: a failed write removes the partial file and returns 500 with no detail; the
  log records route, device reference and byte count only (SEC-16).
- Quality requirements: streaming with backpressure; no whole-body buffering above the limit.
- Verification seam: `upload-endpoint.spec.ts` (auth, origin, limits, quota reserved before the
  first byte, two concurrent uploads that together exceed the quota → one 429, sniffing, no
  name in the path, partial cleanup, revoke during an in-flight upload → the file is never
  published and the directory stays deleted); `remote-upload-store.spec.ts` (ownership; atomic
  `claimMessage`: duplicate ids, foreign id, missing id, wrong kind, 11 refs, 50 MiB + 1 across
  both arrays each change nothing; two concurrent claims with overlapping sets → exactly one
  succeeds with its full set; message retention (P2-D28), each asserting the claim is released
  exactly once (quota freed once, files deleted once) and **without a third, unrelated turn
  ending**: (1) order A-end-then-delivery: B replied `queueState: 'queued'`; A's terminal
  `turn_state` (consumed A) → B kept; B `delivered`; B's terminal (consumed B) → released;
  (2) order delivery-before-A-end: B's `delivered` observation arrives before A's terminal
  (consumed A) → A's terminal does not release B; B's terminal releases it; (3) B completes
  as the last event of the session (no later turn, no later turn end) → released at its own
  terminal; (4) completion before reply: B's terminal is observed while the dispatch is still
  pending → released; the later reply (with or without `settled: true`) is a no-op; (5) reply
  `settled: true` with no terminal ever observed → released at the reply; (6) failed turn: B
  `running` then `onTurnFailed` with a later `timestamp` and no consumed terminal → released;
  a failure whose `timestamp` precedes B's `runningSince` → B kept; (7) `withdrawn` and
  `failed` queue states → released; (8) steered: B `steered` into running turn A, A's
  terminal → B released; (9) `chat:start`: a terminal `turn_state` matched by `tabId` before
  the reply binds `sessionId` → released; (10) failed dispatch and `cancelled` → released;
  (11) backstop with fake timers: an unused `pending` upload is deleted after 1 hour; a
  `queued` claim older than 1 hour is kept; a `running` claim whose session's last observed
  phase is non-terminal is kept; a claim whose terminal was missed (last phase terminal,
  receipt not `'queued'`/`'pending'`) is released and logged; revoke; startup wipe);
  `remote-upload-retention.spec.ts` (fake broadcaster, adapter and event bus: each source
  forwards to the store; an adapter without `onQueuedFollowUpState` is tolerated; dispose
  detaches all three subscriptions); `chat-stream-broadcaster.service.spec.ts` (a listener
  sees terminal and `retirementOnly` `turn_state` events of a hidden tab; a throwing listener
  does not break the stream; the disposer removes it);
  `remote-attachment-refs.spec.ts` with the real wire frames (`chat:start` with
  refs under `options`, `chat:continue` with top-level refs, `agent:sendMessage` with
  `turn.images`): refs in the wrong location, a raw path, inline `data`, a wrong-kind ref and a
  `chat:continue` without `clientMessageId` are each refused; desktop-source frames pass
  untouched; gateway spec cases for the wiring; `route-table.spec.ts` RT-06 rows.
- Files: MODIFY `libs/backend/remote-access/src/lib/http/route-table.ts` (+ spec); CREATE
  `libs/backend/remote-access/src/lib/http/upload-endpoint.ts` (+ spec); CREATE
  `libs/backend/remote-access/src/lib/store/remote-upload-store.ts` (+ spec); MODIFY
  `libs/backend/remote-access/src/lib/http/http-host.ts` (dispatch `api/upload`); MODIFY
  `libs/backend/remote-access/src/lib/service/remote-access.service.ts` (store lifecycle);
  MODIFY `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts` (+ spec);
  CREATE `apps/ptah-electron/src/remote-access/remote-attachment-refs.ts` (+ spec);
  CREATE `apps/ptah-electron/src/remote-access/remote-upload-retention.ts` (+ spec); MODIFY
  `apps/ptah-electron/src/remote-access/register-remote-access.ts` (create and dispose the
  retention wiring); MODIFY
  `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` (+ spec,
  `onTurnState` listener set, P2-D28);
  MODIFY `libs/frontend/chat/src/lib/services/composer-attachments.service.ts` (+ spec);
  MODIFY the remote lane composer send path (`lane-delivery.controller.ts`, + spec) so a remote
  client sends `turn.images` as refs; MODIFY the queued-message chip found by the component 5
  assumption (empty-data placeholder, + spec);
  MODIFY `apps/ptah-electron/src/assets/remote-access/bridge.js` (an `upload(file, kind)` helper
  that attaches the bearer token; the token never leaves the bridge) and its spec.
  Assumption: confirm how `http-host.ts` routes `{ kind: 'api' }` targets and how the service
  exposes the device-token check to the session endpoint before wiring RT-06.

### 12. Phone-width chat (R-P2-06)

- Purpose: confirm the chat essential path at 390 px; change code only where a measurement shows
  a defect.
- Approach: no design change is claimed up front. After B5/B6, the coordinator runs the Electron
  visual check with the window at 390 px width (both themes) through the scenarios: open a
  session, read messages, send a prompt, stop a turn, answer a permission prompt and a question.
  Horizontal overflow found on those surfaces (composer, message list, permission card, question
  card) becomes a scoped fix batch limited to those components. Other views are out of scope.
  The cold-load time to the chat view on the second device is recorded manually on the user's
  Tailscale host (no target unless it is a problem, D-35).
- Files: none planned; conditional batch B7.

## Integration architecture

- Data flow (remote RPC): WebSocket frame → `dispatchRemoteRpc` → `checkRemoteRpc` (registry,
  param rules, D31 rewrite) → refusal reply, or → `ElectronRemoteGateway.dispatchRpc` (workspace
  admission, upload ref rewrite) → `runWithRpcSource(remote)` → `RpcHandler` → handler →
  for permission-bearing methods `guard.serialize` → `guard.evaluate` (evaluator record) →
  write → response → redaction (if declared) → client.
- Data flow (prompt answers): frame → `isSafeRemoteId` → `normalizeRemotePromptAnswer` →
  gateway fire-and-forget → existing handlers.
- State or persistence: the registry and snapshot are immutable module data. Upload files are
  owned by `RemoteUploadStore` (host), per device, deleted by the retention rules. No new
  settings keys.
- External boundaries: remote params are validated at the gate (param rules) and again by each
  handler's schema; upload bodies are size-bounded and sniffed; upload refs are ownership-checked;
  discovery paths are realpath-contained.
- Failure and rollback: every gate or evaluator failure refuses the whole call before any write;
  redaction failure returns a generic failure; upload failures remove partial files. The P1
  feature flag and rollback (parent 7.2) are unchanged.
- Observability: existing `client.log.event` names plus `rpc-redaction-failed`,
  `prompt-answer-downgraded`, `upload-accepted`/`upload-refused` (route, device reference, size,
  reason only); the guard's existing warn line names the method and device id.

## Architecture-level quality requirements

- Functional: every `RPC_METHOD_NAMES` entry has exactly one policy (compile time and test);
  every P1 verdict code is unchanged except the named P2 deltas; a remote client can never select
  yolo (R-P1-21 cases pass); a remote `always_allow` never creates a rule; no remote-reachable
  method returns a canary or a secret shape; project discovery never returns an out-of-root link
  target.
- Performance: no added per-call cost beyond one lookup and, for three methods, one shallow
  object walk; discovery adds one `realpath` per entry.
- Security: fail closed at every new decision (unknown policy, throwing rule, throwing evaluator,
  throwing redaction, invalid snapshot, foreign upload ref). Bind 127.0.0.1 only, never
  `tailscale funnel` (unchanged).
- Maintainability: `remote-access` → `rpc-handlers` only; no `vscode-core` import added to a
  host-neutral lib (`workspace-intelligence` uses `platform-core`); no suppression of the module
  boundary rule; the deleted lists leave no shim.
- Testability: registry completeness, permission completeness and census, gate parity, D31
  rewrite, redaction, sweep, containment, snapshot, upload — each has a named spec above.

## Team-leader handoff

- Recommended executors: backend-developer for B1, B2, B3, B4, B6 backend parts (host security
  logic and specs); frontend-developer for B5 renderer parts, the badge fix and the B6 composer
  change; senior-tester may own the B4 sweep spec if the backend batch splits.
- Complexity: HIGH. A security boundary rewrite across five projects, a new HTTP route, and an
  exhaustive real-handler test. Each piece is mechanical, but the parity and fail-closed rules
  must hold everywhere.
- Dependencies and ordering: B1, B2, B3 are independent (different projects, file-disjoint).
  B4 needs B1 (registry file, dispatch hook) and B2 (exported `PERMISSION_BEARING_METHODS`).
  B5 needs B1. B6 needs B1, B4 (`chat:queued-list` redaction row) and B5 (snapshot and bridge). B7 (conditional) follows the visual check.
- Parallel-safe work: B1 ‖ B2 ‖ B3. B4 and B5 touch different files but both touch
  `libs/backend/remote-access` (B4 the registry rows and `index.ts`; B5 `frames.ts`, `ws-host.ts`
  and a new snapshot file); run them sequentially or have B5 leave `index.ts` exports to B4.
  Do not start a check of a project while a lane edits it.
- Files affected:
  - CREATE: `libs/backend/remote-access/src/lib/policy/{remote-capability-registry,remote-param-rules,secret-shape,remote-redactions,remote-capability-snapshot}.ts` and specs;
    `libs/backend/remote-access/src/lib/http/upload-endpoint.ts` (+ spec);
    `libs/backend/remote-access/src/lib/store/remote-upload-store.ts` (+ spec);
    `libs/backend/rpc-handlers/src/lib/remote-access/permission-evaluators.ts` (+ spec),
    `permission-write-sites.spec.ts`;
    `libs/backend/workspace-intelligence/src/autocomplete/contained-read.ts` (+ spec),
    `agent-discovery-containment.spec.ts`, `command-discovery-containment.spec.ts`;
    `apps/ptah-electron/src/remote-access/remote-response-secrets.spec.ts`,
    `remote-response-secrets.fixtures.ts`, `remote-attachment-refs.ts` (+ spec),
    `remote-upload-retention.ts` (+ spec).
  - REWRITE: `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts`, `remote-rpc-gate.spec.ts`.
  - MODIFY: `libs/backend/remote-access/src/index.ts`, `ws/remote-rpc-dispatch.ts` (+ spec),
    `ws/frames.ts`, `ws/ws-host.ts` (+ spec), `http/route-table.ts` (+ spec), `http/http-host.ts`,
    `service/remote-access.service.ts`; `libs/backend/rpc-handlers/src/lib/remote-access/{permission-transition-guard.ts,permission-transition-guard.spec.ts,index.ts}`,
    `libs/backend/rpc-handlers/src/lib/handlers/{config-rpc.handlers.ts,settings-rpc.handlers.ts,agent-rpc.handlers.ts}`;
    `libs/backend/workspace-intelligence/src/autocomplete/{agent-discovery.service.ts,command-discovery.service.ts}`;
    `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`;
    `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts` (+ spec),
    `apps/ptah-electron/src/assets/remote-access/bridge.js`, `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`;
    `libs/frontend/core/src/lib/services/vscode.service.ts`;
    `libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts`,
    `.../permissions/permission-request-card.component.ts`, `.../compact-session/compact-session-callout.component.ts`;
    `libs/frontend/chat/src/lib/services/{chat-attention-source.service.ts,composer-attachments.service.ts}`,
    `libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts`,
    `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts`,
    `libs/frontend/core/src/lib/services/electron-layout.service.ts`,
    `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.{css,html}`;
    `libs/frontend/chat/src/lib/components/molecules/lane-composer/lane-delivery.controller.ts`;
    the queued-message chip component (located in B6);
    `apps/ptah-electron/src/remote-access/register-remote-access.ts`;
    `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` (+ spec);
    plus the specs of each modified component.
- Verification points: every `file:line` above is a contract to re-open before editing; the
  Assumption checks in components 3, 5, 6, 7, 10, 11; no remote-reachable method left without a
  sweep row (tsc); the batch report of B1 pastes the old-versus-new verdict diff over all
  `RPC_METHOD_NAMES` (expected: only the named P2 deltas); B2 pastes the census scan and the
  grep proving no direct `.check(` call remains outside the guard.

## Batches

Rules for every batch brief (repeat verbatim, do not summarize):

- Bind 127.0.0.1 only, never `tailscale funnel`, a remote client can never select yolo.
- Scoped verify only, never workspace-wide, never `build`/`serve`/`dev`/`e2e` unless asked.
- CLI lanes never run `nx`/`verify` and never commit; they run only
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`.

The coordinator's scoped verify after each batch (CLAUDE.md two-level check):
`npm run verify -- --related -p <projects>` then `npm run verify -- -t lint,typecheck -p <projects>`;
after a template change also `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.

| Batch | Depends on | Write-set | Read-set | Scoped verify (coordinator) |
| --- | --- | --- | --- | --- |
| **B1 Registry and gate** (components 1, 2, 4) | none | `remote-access/src/lib/policy/{remote-capability-registry,remote-param-rules}.ts` + specs; `policy/remote-rpc-gate.ts` + spec (REWRITE); `ws/remote-rpc-dispatch.ts` + spec; `remote-access/src/index.ts` | current `remote-rpc-gate.ts` and spec; `rpc.types.ts:4471`; `rpc-remote-access.types.ts`; `remote-rpc-dispatch.ts`; parent plan 4.11.1-4.11.2; decisions P2-D1, D4, D8, D9 | `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` then `npm run verify -- -t lint,typecheck -p @ptah-extension/remote-access,ptah-electron` |
| **B2 Permission evaluators** (component 3) | none | `rpc-handlers/src/lib/remote-access/{permission-evaluators.ts,permission-evaluators.spec.ts,permission-write-sites.spec.ts,permission-transition-guard.ts,permission-transition-guard.spec.ts,index.ts}`; `rpc-handlers/src/lib/handlers/{config-rpc.handlers.ts,settings-rpc.handlers.ts,agent-rpc.handlers.ts}` | `permission-fields.ts` (+ spec); `remote-yolo-matrix.spec.ts`; `permission-lock-order.spec.ts`; `cli-lane-defaults-config.ts` (`:215-237`); `agent-rpc.handlers.ts:866-882,1070-1080,1121-1133,1935-1941`; `platform-core/src/file-settings-keys.ts:101-183` and `platform-core/src/index.ts:462-465`; `chat/codex-host/{native-session-controls,codex-chat-host-ports}.ts`; `handlers/config-runtime-controls.ts`; parent 4.11.3-4.11.4 and `task-description.md:1129-1132`; P2-D3, D11, D13, D16, D18, D25 | `npm run verify -- --related -p @ptah-extension/rpc-handlers` then `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/remote-access,ptah-electron` |
| **B3 M2 containment** (component 7) | none | `workspace-intelligence/src/autocomplete/{contained-read.ts,contained-read.spec.ts,agent-discovery.service.ts,command-discovery.service.ts,agent-discovery-containment.spec.ts,command-discovery-containment.spec.ts}` | `apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:132-154` and its spec `:182-228` (comparison reference, read only); existing autocomplete specs; `code-review-remote-gate-r5.md:25-29`; P2-D7, D22 | `npm run verify -- --related -p @ptah-extension/workspace-intelligence` then `npm run verify -- -t lint,typecheck -p @ptah-extension/workspace-intelligence,@ptah-extension/rpc-handlers` |
| **B4 Scoped variants and secret-leak guard** (components 5, 6; registry cross-check of component 3) | B1, B2 | `remote-access/src/lib/policy/{secret-shape,remote-redactions}.ts` + specs; four rows of `remote-capability-registry.ts` (`auth:getAuthStatus`, `auth:getApiKeyStatus`, `git:remotes`, `chat:queued-list`) and its spec (cross-check); `remote-access/src/index.ts`; `apps/ptah-electron/src/remote-access/remote-response-secrets.{spec,fixtures}.ts` | `effective-route-method.ts` (+ spec, `:69-80,130-155,227-237`, spec `:90-102`); `rpc-auth.types.ts`; `rpc-git.types.ts:911-926`; `git-info.service.ts:3598-3641`; `follow-up-queue.types.ts:28-34`; `rpc-chat.types.ts:280-297`; `chat-rpc.handlers.ts:571-588`; `session-stream-pump.service.ts:620-626`; `chat-follow-up-queue.service.ts:238-245,461-467,585-587`; handler classes of the driven families; `remote-dispatch.integration.spec.ts` harness; `platform-core/src/di/tokens.ts`; P2-D5, D6, D19, D20, D21, D26, D27 | `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` then `npm run verify -- -t lint,typecheck -p @ptah-extension/remote-access,ptah-electron` |
| **B5 Capability snapshot, renderer and badge** (components 8, 9; frontend-only parts of 10) | B1 | `shared/src/lib/types/rpc/rpc-remote-access.types.ts`; `remote-access/src/lib/policy/remote-capability-snapshot.ts` + spec; `remote-access/src/lib/ws/{frames.ts,ws-host.ts,ws-host.spec.ts}`; `apps/ptah-electron/src/assets/remote-access/bridge.js`, `apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`; `frontend/core/src/lib/services/{vscode.service.ts,electron-layout.service.ts}`; `frontend/chat-ui/.../{autopilot-popover,permission-request-card,compact-session-callout}.component.ts`; `frontend/chat/src/lib/services/chat-attention-source.service.ts`; `display-window.component.ts`; `command-rail-display.component.ts`; `file:save-dialog` callers; `artifact-viewer` spec (test only); `remote-access-section.component.{css,html}`; specs of each | `visual-review-p1.md` row 3; `ptah-tokens.css`; `artifact-viewer.component.ts`; P2-D9, D10, D14 | `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/remote-access,ptah-electron,@ptah-extension/core,@ptah-extension/chat-ui,@ptah-extension/chat,@ptah-extension/command-center` then `npm run verify -- -t lint,typecheck -p <same>` then `npm run verify -- -t typecheck-templates -p ptah-extension-webview`; Electron visual check of the badge and the picker, both themes, under `node scripts/verify.mjs --exec` |
| **B6 Upload endpoint and attachment fallback** (component 11; attachment part of 10; renderer chip of the component 5 `chat:queued-list` projection) | B1, B4, B5 | `remote-access/src/lib/http/{route-table.ts,route-table.spec.ts,upload-endpoint.ts,upload-endpoint.spec.ts,http-host.ts}`; `remote-access/src/lib/store/remote-upload-store.ts` + spec; `remote-access/src/lib/service/remote-access.service.ts`; `apps/ptah-electron/src/remote-access/{electron-remote-gateway.ts,remote-attachment-refs.ts,remote-upload-retention.ts}` + specs; `apps/ptah-electron/src/remote-access/register-remote-access.ts`; `rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` + spec (`onTurnState`); `bridge.js` upload helper + `bridge.spec.ts`; `frontend/chat/src/lib/services/composer-attachments.service.ts` + spec; `frontend/chat/src/lib/components/molecules/lane-composer/lane-delivery.controller.ts` + spec; the queued-message chip component + spec | `session-endpoint.ts`; `image-media-type.ts`; `rpc-chat.types.ts:85-90,109-115,162-167,180-203`; `chat-rpc.schema.ts:68-81,110-142`; `agent-message-rpc.handlers.ts:44-65,122-123`; `chat-follow-up-queue.service.ts:55-56,218-233,247-266,408-417,540-583`; `follow-up-queue.types.ts:13-26,53-57`; `sdk-hook.schemas.ts:78-105`; `rpc-chat.types.ts:247-268`; `chat-session.service.ts:2543-2573`; `stream-background.ts:283-350`; `stream-transformer.ts:861-868,1219-1235`; `sdk-message-transformer.ts:247-273`; `session-stream-pump.service.ts:301-340`; `codex-chat-turn-stream.ts:559,579,617`; `provider-session-turn-stream.ts:182`; `chat-stream-broadcaster.service.ts:100-110,237-253,287,349`; `chat-stream-delivery-coordinator.service.ts:177-197`; `session-lifecycle-notifier.ts:53-70,143-159`; `turn-state-applier.service.ts:98-135` (renderer precedent); `ws-host.ts:101-108`; `message-constants.ts:171`; parent `task-description.md:1146-1152`; P2-D15, D21, D23, D24, D28 | `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron,@ptah-extension/chat,@ptah-extension/rpc-handlers` then `npm run verify -- -t lint,typecheck -p <same>` then `npm run verify -- -t typecheck-templates -p ptah-extension-webview` if a template changed; Electron visual check of the composer attach flow, both themes |
| **B7 Phone-width fixes** (component 12, conditional) | visual check after B5/B6 | only the chat essential-path components the 390 px check flags | the check's screenshots | as B5 for the touched projects |

## Clarifications Needed

1. **Refuse the loopback authority class when Tailscale Serve forwarding headers are present
   (context item 7, P2-Q1). Decided by the user on 2026-12-14: option (b) below, "Block proxied
   loopback." See `decisions.md`, "Decided (user), 2026-12-14".** The proposal rejects a
   request whose `Host` is the loopback authority (`127.0.0.1:<port>`) whenever it carries
   Tailscale Serve forwarding headers (`X-Forwarded-For`, `X-Forwarded-Host`,
   `X-Forwarded-Proto`, or `Tailscale-*`), on the theory that a forwarded request should never
   use the loopback trust class. It conflicts with SEC-02 / D-44, which state that admission uses
   an exact canonical `Host` and `Origin` match only and that forwarded headers are never read for
   authorization (`task-description.md:1335-1350,1703`; parent DA-34 allows forwarded headers only
   to withdraw tailnet authorities). Reading those headers in the loopback path would make an
   unauthenticated, client-settable header part of the admission decision for the first time:
   any local process can set or omit `X-Forwarded-*`, so the check cannot add trust, and it can
   be used to deny a legitimate loopback client. Measured fact: `tailscale serve` preserves
   `Host` with its port (`SERVE_HOST_HEADER = 'preserved'`, ports 443 and 47812, task
   `context.md:42-43`), so a Serve-forwarded request already arrives with the tailnet `Host`, not
   the loopback one, and RT-03/RT-05 already refuse a loopback `Host` with a tailnet `Origin`
   (parent test H7). Options for the user: (a) keep SEC-02 / D-44 as is and close the item
   (Recommended: the preserved-Host measurement removes the case the check targets, and the check
   would add a client-controlled input to admission); (b) add the refusal as a withdraw-only rule
   (forwarded headers on a loopback-`Host` request → 403, never an allow), which requires amending
   SEC-02 / D-44 and adding the parent's host-observation tests for the new branch; (c) defer to P4
   with the docs on residual trust (R-P1-34).
