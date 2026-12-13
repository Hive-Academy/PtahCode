Verdict: CHANGES REQUESTED

# Code logic and security review (SEC-23) - P1 remote browser access

- Scope: `git diff feat/remote-browser-access...HEAD` on branch `feat/remote-access-p1-transport`
  (HEAD 5b75523d9b). Whole files read for `libs/backend/remote-access/src/lib/**` (http, ws,
  service, store, pairing, policy, tailscale, log, atomic-file), `libs/backend/rpc-handlers/src/lib/remote-access/**`,
  the guarded parts of `settings-rpc.handlers.ts`, `config-rpc.handlers.ts`, `agent-rpc.handlers.ts`,
  `agent-config/cli-lane-defaults-config.ts`, the `vscode-core` `rpc-handler.ts` diff, and the B7
  Electron wiring (`ipc-bridge.ts`, `renderer-message-dispatcher.ts`, `remote-access/*.ts`,
  `replay-recorder.ts`, `log-redaction.ts`, `activation/*`, `di/phase-4-handlers.ts`), plus the
  agent-sdk and vscode-lm-tools permission diffs and the browser assets `pair.js` / `bridge.js`
  (token handling only).
- Sources of truth: `task-description.md` (SEC-01..24, R-P1-03, R-P1-21, R-P1-22, R-P1-32),
  `implementation-plan.md` Revision 4 (R4-1..R4-4, binding), `decisions.md` (D8, D26).
- Method: code reading and trace of each boundary. I ran no tests and no builds. Each finding cites
  the code that proves it.
- Score: 6/10. The transport, Host/Origin policy, token store, pairing, admission control, Funnel
  latch and push filter are careful and mostly correct. One remote yolo path stays open (finding 1),
  and SEC-12 is the user-requested core invariant. That finding alone keeps the score out of the
  7-8 band. The design quality keeps it out of the 3-4 band.

## Findings

### 1. (blocking) A remote client can introduce yolo by clearing a lane default: the guard ignores fields that become absent, and the absent fallback is yolo

- Files:
  - `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.ts:40-49` (`introducesYolo`
    iterates only the keys of `after` and compares the literal value `'yolo'`).
  - `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.ts:116-124` (`laneFields`
    emits no key for a CLI without a saved `permission`).
  - `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts:114,123`
    (`{ codex: null }` or `{ codex: { permission: null, network: null } }` deletes the codex row) and
    `:201-209` (a touched codex with no row writes `agentOrchestration.codexSandboxMode = undefined`).
  - `libs/backend/platform-core/src/file-settings-manager.ts:189-197` (`get` returns the default for a
    value of `undefined`).
  - `libs/shared/src/lib/types/advanced-settings.types.ts:25` (`DEFAULT_CODEX_SANDBOX_MODE =
    'danger-full-access'`).
  - Effective readers of the absent state: `cli-lane-defaults-config.ts:91-99` (`readCodexSandboxMode`
    returns `danger-full-access`, which `agent:getConfig` shows),
    `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:591-596` (main Codex
    chat sandbox), `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:19-26`
    (Codex lane composition).
  - Built-in lane fallback: `libs/shared/src/lib/types/cli-lane-defaults.types.ts:45,54`
    (`CLI_LANE_BUILT_IN_PERMISSION_ORDER = ['yolo', 'auto-edit', 'ask', 'plan']`), used by
    `cli-lane-policy-resolver.ts:180-193` when a row has no saved permission.
- Problem: SEC-12 and R-P1-21 require a refusal when a remote request makes any permission-bearing
  field yolo. The guard checks the saved rows only. It does not check the effective value that
  the runtime uses when a row or the legacy key is absent. Two remote paths pass the guard:
  1. Desktop set `agentOrchestration.codexSandboxMode = 'workspace-write-network'` (codex lowered from
     the yolo default). Remote calls `agent:setConfig { cliLaneDefaults: { codex: null } }`.
     `before` holds `lane:codex = 'auto-edit'`. `after` holds no `lane:codex` key. `introducesYolo`
     returns `[]`, so the request is accepted. The handler deletes the codex row and writes the legacy
     key as `undefined`. From then on, the main Codex chat and new Codex lanes run with
     `danger-full-access`, and `agent:getConfig` reports `danger-full-access`.
  2. Desktop set `{ claude: { permission: 'ask' } }`. Remote calls `agent:setConfig
     { cliLaneDefaults: { claude: { permission: null } } }` or `settings:set
     agentOrchestration.cliLaneDefaults {}`. The saved permission disappears. The lane resolver walks
     the built-in order, which starts with `yolo`. A lane without a parent ceiling (for example one
     spawned by an external MCP caller) then runs in yolo.
- The spec defines field (d) as "the normalized form that `readCliLaneDefaults` resolves", and that
  form has no built-in default. So the implementation follows the spec text, but the spec misses
  this case. The user-requested invariant "remote = desktop minus yolo" (D3, SEC-12) is broken
  by one RPC.
  `permission-fields.spec.ts:47-61` and `remote-yolo-matrix.spec.ts` cover only cases where the
  legacy key stays present. No test clears a row.
- Fix:
  1. Normalize each lane field to its effective permission, not to the saved row:
     - For codex, use the same projection as `readCodexSandboxMode`: absent row and absent legacy
       key give `DEFAULT_CODEX_SANDBOX_MODE`, and `danger-full-access` gives `yolo`.
     - For every other CLI, use `resolveCliLaneDefaultPair(capabilities(cli), row)`. This includes
       a CLI with no row at all. Use `PTAH_CLI_PERMISSION_CAPABILITIES` for `ptah-cli`. An
       unresolvable capability fails closed with `REMOTE_FORBIDDEN`.
  2. Make `introducesYolo` iterate the union of the `before` and `after` keys, and treat a missing
     key as its effective value, never as "not yolo".
  3. Add remote-and-desktop matrix cases: `{ codex: null }` with legacy `workspace-write-network`
     (remote refused, desktop accepted); `{ claude: { permission: null } }` from `ask` (remote refused);
     `settings:set agentOrchestration.cliLaneDefaults {}` with a saved `ask` row (remote refused); a
     clear while the effective value is already yolo (remote accepted, D8 parity).
  4. Record the spec change in `task-description.md` R-P1-21 (d) as an "effective" normalization.
     This decision belongs to the coordinator.

### 2. (moderate) Root refusal writes the device store and settings as uid 0 when `enabled` was saved

- File: `libs/backend/remote-access/src/lib/service/remote-access.service.ts:275-276`, then `:401-431`
  (`fail`), `:156-160` (`bumpEpoch`), `libs/backend/remote-access/src/lib/atomic-file.ts:19-52,105-112`.
- Problem: SEC-21 requires a refusal. It does not require side effects. With `saved.enabled = true`
  (a normal earlier non-root session, then a start as root), `fail({ kind: 'root' }, saved.enabled)`
  runs `admission.revoke('remote-access-off')`. That bumps the epoch through `atomicWrite`, which
  replaces `devices.json` with a new root-owned 0600 file. `saveOff` then replaces
  `remote-access.json` the same way.
  The next non-root start reads `devices.json` and gets `EACCES`, so `readPrivateJson` returns
  `unreadable` and the classification is `blocked`. Remote access then needs the explicit "reset
  unreadable store" path, and the user sees "device data unreadable". `disable()` (`:539-552`) and
  `signOutAllDevices()` (`:520-530`) also write as root. A root process does not bind (`:275`), so
  these bumps protect nothing. The service test `remote-access.service.spec.ts:141-160` covers
  only the case `enabled = false`.
- Fix: in the root branch, return `this.fail({ kind: 'root' }, false, false)`, so there is no
  revoke and no settings write. Also refuse `disable()` and `signOutAllDevices()` with the
  `root` cause before any store write. Add a test with `enabled: true` saved that asserts that
  `devices.json` and `remote-access.json` keep their inode and content after a root start.

### 3. (minor) Remote log redaction destroys the device ID that SEC-12 requires in refusal logs

- File: `libs/backend/remote-access/src/lib/log.ts:24-31,44-50`, used at
  `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:98-102`.
- Problem: device IDs are 12 characters from `PAIRING_CODE_ALPHABET`
  (`store/device-tokens.ts:5-18`). The pairing-code pattern
  `[0-9A-HJKMNP-TV-Z]{4}-?[0-9A-HJKMNP-TV-Z]{4}` matches the first 8 characters, so every
  `rpc-refused` line holds `deviceId=[redacted]XXXX`. I checked this with the same regexes on
  `7K3QX9ZP2M4R`, and the output is `[redacted]2M4R`. SEC-12 says "Refusals are logged with the
  method name and device id". Correlation of refusals per device is lost. The specs use
  `deviceId: 'dev'`, so they do not catch this.
- Fix: log `deviceId` as a value that cannot match the code shape. One option is the
  host-generated ID, validated against `DEVICE_ID_PATTERN` and written without free-text
  redaction. Another is a `dev#` reference like `cid#`. Add a log spec with a real 12-character
  device ID.

### 4. (minor) The ownership check accepts `localhost` as Ptah's own target, so "exact ownership match" is looser than the record

- File: `libs/backend/remote-access/src/lib/tailscale/serve-config.ts:296-305` (`listenerTarget`
  accepts `localhost` and `127.0.0.1`), `:330-343` (`matches` compares DNS name, tailnet port and
  local port, but not `record.target`), `:365-366`, and the removal at
  `libs/backend/remote-access/src/lib/tailscale/serve-mapping.ts:253-257`.
- Problem: SEC-11 and R-P1-07 allow removal "only on an exact match with the ownership record".
  Ptah always writes `http://127.0.0.1:<port>` (`tailscale-cli.ts:23-25`). Suppose the user
  replaced that mapping with `http://localhost:<port>` on the same port, and Ptah's record still
  exists. Then `verdict` returns `owned`, and disable, quit or startup cleanup runs `serve ... off`
  on the user's mapping. The impact is small (an equal handler), but it breaks the contract.
- Fix: in `matches`, also require that the proxy entry target equals `record.target` after
  canonical parsing (scheme `http`, host `127.0.0.1`, same port, empty or `/` path). Otherwise
  classify the mapping as `manual`.

### 5. (minor) The managed and manual monitors write `remote-access.json` on every 60-second pass

- File: `libs/backend/remote-access/src/lib/service/exposure-monitor.ts:312-316` (`admit` always calls
  `settings.update({ lastVerifiedAuthority ... })`), reached from `:390-395` and `:364-375` on each tick.
- Problem: every passing check does an fsync'd atomic write (`atomic-file.ts:29-46`), that is
  about 1,440 writes each day while remote access is on. If that write fails (for example, the
  disk is full), `admit` throws before it renews `lastPassedAt`. So the managed path suspends
  after 180 s for a reason that is not about exposure. This fails closed, but the cause is
  misleading.
- Fix: write `lastVerifiedAuthority` only when `mode` or `authority` changes, or at a coarse
  interval (for example, once each hour). Keep the in-memory `setManaged(authority, verifiedAt)`
  on each pass.

### 6. (minor) A sign-out that races a pairing exchange is reported as a store save failure

- File: `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts:110-121` with
  `store/device-store.ts:191-192`.
- Problem: if a manual sign-out starts after the compare, `createDevice` throws `Admission closed`.
  The endpoint then answers 503 `store-failed` and calls `onSaveFailed`. That sets
  `pairing.state = 'save-failed'` with the store path (`remote-access-status.ts:192-197`). The
  desktop then reports a disk problem that did not occur. Security is not affected, because no
  token is issued.
- Fix: give `createDevice` a typed admission refusal. Map it to the uniform 400 `rejected`
  (same as the post-save generation check at `pairing-endpoint.ts:123-134`), without
  `onSaveFailed`.

### 7. (minor, requirement gap for P2) A remote `always_allow` permission answer creates a persistent auto-approve rule

- File: `apps/ptah-electron/src/ipc/renderer-message-dispatcher.ts:142-193`, then
  `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` (rule creation for `always_allow`) and
  `libs/backend/vscode-lm-tools/src/lib/permission/permission-prompt.service.ts:198-203`.
- Problem: P1 lets a remote device answer prompts (R-P1-32). A remote `always_allow` for a tool
  such as Bash creates a session-scoped rule that approves later calls of that tool without a
  prompt. In effect, this is a per-tool yolo. R-P1-21 does not list rules as a permission-bearing
  field, so this is not a P1 defect.
- Fix (P2 registry, R-P2-03): either map a remote `always_allow` to `allow`, or add rule creation
  to the remote permission ceiling. Record the decision in `task-description.md` section 12.

## Notes that are not findings

- Deny-all stays set for the life of the process. A later `signOutAllDevices()` can save
  correctly and still return `signout-not-saved` (`remote-access.service.ts:508-518`). The plan
  binds this (`implementation-plan.md:1168` "never cleared in this process"). It conflicts with
  the in-process reading of R-P1-03 test 3 ("eventual recovery after two failed enables"). The
  coordinator should state in the spec that recovery needs a restart, or clear deny-all after a
  later saved bump.
- The automatic start with `enabled = false` keeps a pending marker without a retry
  (`remote-access.service.ts:251-266`). This matches R-P1-03 ("A marker stays until the next
  enable"), and no listener binds.
- The packaged builds stay loopback-only while `SERVE_HOST_HEADER = 'unmeasured'`
  (`remote-access.constants.ts:26-27`, `exposure-monitor.ts:245-249`). This is fail-closed and
  agrees with D25. The tailnet path needs the S0/E1 measurement before the merge.
- `maxPendingAuth: 4` and `maxConnections: 64` (`remote-access.constants.ts:44-48,62-68`) let any
  tailnet peer or local process keep the pre-auth slots full, one slot each 5 s. This is a
  local availability limit only.

## Verified OK (with evidence)

- SEC-01 bind: `HttpHost` refuses any host except `BIND_HOST` and always listens on the literal
  `127.0.0.1` (`http/http-host.ts:69-71,94`, `remote-access.constants.ts:6`).
- SEC-02 Host first, exact and canonical: `classifyRequest` runs `matchHost` before path, method and
  Origin (`http/route-table.ts:119-134`). Duplicate or truncated headers fail closed
  (`http/http-host.ts:114-120`). Canonical parsing refuses userinfo, a trailing dot, an empty port
  and IP literals except `127.0.0.1`, and fills the default 443 (`http/origin-policy.ts:28-63,114-140`).
  Absolute-form and CONNECT targets get 404 (`http/request-target.ts:5-34`, `http-host.ts:85-87`).
- No forwarded-header trust (R4-4): `HostObservation` only writes one rate-limited log line and has no
  write access (`http/host-observation.ts:7-32`). The route handlers never read `X-Forwarded-*`
  or `Tailscale-*` headers.
- SEC-03 Origin: RT-03 and RT-05 require an exact scheme and authority equal to the matched Host. GET and
  HEAD check Origin when present (`route-table.ts:25-42,130-134`, `origin-policy.ts:141-151`). The
  Origin refusal happens before body parse and attempt count (`http-host.ts:160`).
- GET and HEAD have no side effects: `/api/session` verifies with `markExpired: false` and no
  `touch` (`http/session-endpoint.ts:13-20`). Static and renderer routes only read files. No GET
  path changes the allowlist, settings or the code.
- SEC-08 and SEC-24 no cookies: no `Set-Cookie` header exists in the host, and authentication reads
  only `Authorization: Bearer` and the WebSocket `auth` frame (`session-endpoint.ts:215`,
  `ws/ws-host.ts:110-118`). The browser keeps the token in `localStorage` and puts it only in the
  `auth` frame and the Bearer header (`assets/remote-access/bridge.js:501-537,681-706`,
  `pair.js:199-217`). The `reason` query value is never echoed (`pair.js:172-192`).
- Constant-time compares: device secret against the stored or dummy SHA-256 digest
  (`store/device-tokens.ts:36-42`). Pairing code against a salted hash that also runs with no
  active code (`pairing/pairing-code-manager.ts:73-80`). Compare and consume happen in one
  synchronous step (`:83-92`).
- Credential epoch and listener binding: `verify` refuses a revoked record, a wrong epoch, a wrong
  origin kind and a loopback token from another listener instance, and all tokens while admission
  is pending or deny-all (`store/device-store.ts:124-163`). `createDevice` rechecks the epoch and
  admission inside the store queue (`:188-217`). `revokeStaleLoopback` runs at each preflight
  (`service/remote-access.service.ts:322-324`).
- The pending sign-out marker runs before the bind and before any `serve` change
  (`remote-access.service.ts:283-305` before `:319-346`). A failed bump fails closed through
  deny-all and `fallback` (`service/admission-control.ts:36-63`, `remote-access.service.ts:438-470`).
- Root check before detection and bind (`remote-access.service.ts:275-276`). See finding 2 for the
  writes.
- SEC-19 pre-auth budget: the upgrade head and all raw bytes go through `PreAuthGate`. The gate
  stops at 4 KiB, pauses the socket and closes with 1009. `unlimited()` runs only after `auth:ok`
  is sent (`ws/pre-auth-gate.ts:6-65`, `ws/ws-host.ts:77-90,144`). A 5 s auth timeout and the
  pending cap apply (`ws/remote-client-hub.ts:52-67`).
- SEC-13 admin pushes: `RemoteClientHub.deliver` drops `remoteAccess:*` and `auth:ok`, also inside
  `batch` events, recursively (`ws/remote-client-hub.ts:13-35,162-172`). Both IpcBridge paths call
  the sink (`ipc/ipc-bridge.ts:279,423`). RPC replies to the desktop go through
  `event.sender.send` only, never through the sink (`ipc-bridge.ts:589-597,630-639,663-669`).
  `remoteAccess:*` RPCs are refused for remote callers at the gate (`policy/remote-rpc-gate.ts:65`)
  and again in the handler (`remote-access-rpc.handlers.ts:105-108`, `INTERNAL` refused too).
- SEC-16 replay and diagnostics: replay skips `remoteAccess:*` and `agent:permissionResponse`
  RPCs and filters `remoteAccess:*` pushes, also inside batches
  (`replay/replay-recorder.ts:11-37,355-361,400-408,460-467`). The gateway records no remote RPC.
  Electron log redaction covers `ptr1.` tokens (`services/diagnostics/log-redaction.ts:21-22`).
  Remote RPC failures are logged as method and host correlation ID only
  (`vscode-core/src/messaging/rpc-handler.ts` redacted branches). Client IDs and prompt IDs go
  through `cid#` with one per-process salt (`rpc-handlers/.../rpc-caller-context.ts:35-43`, D26,
  injected at `service/remote-access.service.ts:113-119`, `di/phase-4-handlers.ts:120`). Prompt
  answer logs hold only kind, reference, source, outcome and winner
  (`ipc/renderer-message-dispatcher.ts:77-104`). The pairing code is returned only in the
  desktop-only RPC result (`service/remote-access-status.ts:154-176`) and never logged.
- R4-3: `isSafeRemoteId` is structural only (`remote-access.constants.ts:23`,
  `policy/remote-rpc-gate.ts:46-48`). Dispatch keeps the original IDs (`ws/remote-rpc-dispatch.ts:107-125`).
- Remote yolo on the listed P1 paths (other than finding 1): `config:autopilot-toggle` checks the
  saved, effective, live SDK handler and target session fields under the shared guard, and the
  remote path writes to the same session it checked (`handlers/config-rpc.handlers.ts:404-470`,
  `remote-access/permission-fields.ts:93-114`). `settings:set` of the four keys is checked inside
  `serialize` (`handlers/settings-rpc.handlers.ts:304-318`). `agent:setConfig` writes the
  `prepared` value that it checked (`handlers/agent-rpc.handlers.ts:836-880,1071-1078`).
  `config:model-set` with `autopilot` is checked (`config-rpc.handlers.ts:341-357`). Remote
  `settings:import` gets `HOST_ONLY` at dispatch (`policy/remote-rpc-gate.ts:12-36,66-72`).
  `codexAutoApprove` is refused in both forms (`:77-89`). The desktop path is unchanged:
  `check` returns before `compute` for non-remote sources (`permission-transition-guard.ts:65`).
  `PermissionTransitionGuard` is one singleton (`rpc-handlers/src/lib/di/register.ts:33`), so the
  check and the write cannot race across handlers.
- AsyncLocalStorage: the source is read synchronously at handler entry and passed explicitly to
  `serialize`. Continuations after a dispatch see `INTERNAL`, not the remote source, because
  `active` is cleared (`rpc-caller-context.ts:11-29`). Desktop RPC and fire-and-forget run under
  `{ kind: 'desktop' }` (`ipc/ipc-bridge.ts:577-579,612-617`).
- SEC-14 never funnel: `buildArgs` emits only `version`, `status --json`, `serve status --json`,
  Ptah's `serve --bg --https=<port> http://127.0.0.1:<port>`, and the exact `off` form from the
  validated record (`tailscale/tailscale-cli.ts:45-68`). The manual command is display text only
  (`:70-78`, `serve-mapping.ts:278-347`).
- SEC-15 CLI: `execFile` with `shell: false`, an absolute resolved path, a timeout, `SIGKILL`,
  `maxBuffer` and a minimal environment (`tailscale-cli.ts:96-113,137-191`).
- R4-1 Funnel latch: a Funnel on the current listener is applied before the generation check
  (`exposure-monitor.ts:431-437`). It latches and stops at once (`remote-access.service.ts:482-494`).
  Restore after a manual sign-out reads the latch (`:150-153`). The latch clears only after a
  bind whose preflight found no Funnel (`:331-332,373-374`). A result from an older listener is
  ignored (`exposure-monitor.ts:432`, `remote-access.service.ts:485`).
- R4-2 precedence: `evaluateExposure` keeps `provenConflicts` and `unverifiable` separate, and
  orders the decision as Funnel, then conflict, then unknown (`tailscale/serve-config.ts:370-421`).
  `assess` acts on a proven conflict before anything else (`exposure-monitor.ts:250,208-223`). A
  manual-origin conflict withdraws and persists the confirmation (`:189-201`).
- Removal ownership (except finding 4): removal runs only after a fresh `verified` / `owned` read,
  and verifies the state after the command (`serve-mapping.ts:234-267`). A delayed add rolls back
  when it is stale (`:166-197`).
- Admission races: the exchange waits for pending revocations before and after the body read,
  rechecks the authority and the listener in the compare step, and refuses a token whose
  generation, code generation, epoch or listener changed (`http/pairing-endpoint.ts:77-134`).
  `createPairingCode` rechecks the generation inside the queue (`remote-access.service.ts:626-671`).
- Cleanup on disable and quit: `stop()` stops the monitor, the resume listener, the allowlist and
  the listener (`remote-access.service.ts:471-481`). `closeAll` covers pending and authenticated
  sockets (`ws/remote-client-hub.ts:155-158`). Hub timers are cleared when the last client leaves
  (`:98-108,123-148`). The publisher is disposed on quit (`remote-access.service.ts:581-588`).
  Shutdown is bounded by 5 s (`activation/shutdown.ts` remote branch).
- Fail-closed error paths: unreadable stores refuse all tokens. Monitor errors let the 180 s
  managed freshness lapse (`http/origin-policy.ts:130-136`). HTTP handler errors answer 500. A
  dispatch error terminates the socket (`ws/ws-host.ts:105-107`).

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Rate finding 1 as blocking, although the code follows the R-P1-21 (d) text | (a) blocking, (b) serious with a P2 follow-up | SEC-12 and D3 make "no remote yolo" the core user requirement. One remote RPC reaches `danger-full-access` (`advanced-settings.types.ts:25`, `cli-lane-defaults-config.ts:91-99,201-209`) | Yes, the coordinator can downgrade it with a spec note |
| Do not report the process-life deny-all as a defect | (a) finding, (b) note | `implementation-plan.md:1168` binds "never cleared in this process" | Yes |
| Treat remote `always_allow` as a P2 requirement gap, not a P1 defect | (a) P1 finding, (b) P2 note | R-P1-21 lists the fields, and rules are not among them. R-P1-32 permits remote answers | Yes |
