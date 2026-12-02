# Ptah remote-worker credential hardening

## Scope

Three Linux Mint workers run as systemd user services on port 41873. Electron is the controller.
The agreed autopilot change allows remote turns to follow persisted auto-approving settings.
Treat a control grant as authority to drive an agent and approve tools under the worker account.
Per-session policy helps prevent accidental approval and limits what a scoped credential can request.
It cannot contain code that has already run with the worker user's OS privileges.

## Current state

Source paths below are repository-relative. The operator guide and historical refusal are cited at main (801b825b94).
The persistence and protocol findings come from the worktree.

### Pairing and protocol

- The operator opens a window with the local admin command. It accepts an optional registered-workspace subset.
  The window snapshots all registered workspaces when no subset is supplied. A new window replaces the old one.
  Sources — libs/backend/worker-host/src/lib/commands/pair.ts:4–12, libs/backend/worker-host/src/lib/commands/admin-handlers.ts:114–124,
  libs/backend/worker-runtime/src/lib/pairing-window.ts:62–94.
- A code is eight Crockford Base32 characters (40 random bits), displayed as XXXX-XXXX. The worker keeps a salted hash in memory.
  The window defaults to 300 seconds (60–900 allowed). Success consumes it. Five failed exchanges close it.
  A connection backs off between failures and closes on its third failure.
  Sources — libs/worker-protocol/src/lib/pairing-code.ts:1–28, libs/backend/worker-runtime/src/lib/pairing-window.ts:78–90,102–140,
  libs/backend/worker-runtime/src/lib/connection.ts:300–318.
- Electron can exchange a manually entered code or use SSH to run the worker pairing command. The current SSH pairing service call passes no workspace subset.
  The wire flow is hello, pair.exchange returning token, tokenId and grant, then auth with that bearer on a connection.
  Reconnect checks the stored worker machine ID before sending the token.
  Sources — libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.ts:399–405,
  libs/backend/remote-machines/src/lib/machines-service.ts:214–253,269–272,302–315,
  libs/backend/remote-machines/src/lib/machine-connection.ts:270–300,356–392,
  libs/worker-protocol/src/lib/methods.ts:99–164, libs/backend/worker-runtime/src/lib/connection.ts:276–375.

### Credential, scope and storage

- The bearer is ptw1.<tokenId>.<secret>. The ID has 60 random bits in 12 Base32 characters. The secret has 256 random bits in 43 base64url characters.
  Worker authentication checks the SHA-256 hex digest of the encoded secret in constant time, and rejects revoked records.
  The record has creation time, last-use time and optional revocation time. It has no expiry, refresh or automatic rotation.
  Sources — libs/backend/worker-runtime/src/lib/token-store.ts:12–20,60–98,187–189,
  main:libs/backend/worker-host/docs/worker.md:49–55.
- The worker writes verifier and grant metadata to ~/.ptah/worker/tokens.json. It rejects group or other access bits on load.
  The worker directory is created with mode 0700. JSON writes use a mode-0600 temporary file and rename.
  Token and workspace writes lock, reload and replace. On Linux the lock is a per-user abstract Unix socket released by the kernel.
  Sources — libs/backend/worker-runtime/src/lib/paths.ts:14–28, token-store.ts:40–49,166–176,
  workspace-registry.ts:105–114, atomic-file.ts:4–19, file-lock.ts:29–39 (same directory).
- Electron main keeps the full bearer under remote-machine:<localMachineId>:token in its platform secret store.
  ElectronSecretStorage writes userData/secrets.json. It writes base64-encoded safeStorage ciphertext when encryption reports available.
  Otherwise it writes a plain: prefix followed by the raw bearer and exposes a storage warning.
  The file writer supplies no explicit restrictive file mode. The machine registry holds the alias and worker identity separately.
  Sources — apps/ptah-electron/src/di/phase-4-handlers.ts:233–245,
  apps/ptah-electron/src/activation/bootstrap.ts:348–353, libs/backend/platform-electron/src/registration.ts:179–184,
  libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:38–65,90–105,128–137,
  libs/backend/remote-machines/src/lib/machine-token-store.ts:3–26, machine-registry.ts:21–35 (same directory).
  **UNCONFIRMED** — effective keyring backend, file permissions and backup coverage on the deployed controller.
- Grant scope is machineId plus workspaceIds. The machine ID is derived from the hostname.
  The worker checks workspace membership directly or resolves a session to its workspace, then invokes the handler.
  The same grant can list, attach, start, continue, stop and answer permissions within its scope. The schema has no action or per-session policy scope.
  Sources — libs/worker-protocol/src/lib/methods.ts:45–50, libs/backend/worker-runtime/src/lib/machine-id.ts:9–10,
  worker-authorizer.ts:17–36, worker-session-index.ts:12–28, worker-methods.ts:45–56,69–91 (same directory).
- The operator can add workspaces to a live grant. Removing a registration filters it out of subsequent RPC calls.
  Workspace IDs derive from canonical paths. Re-registering the same path can make an old grant effective again.
  Sources — libs/backend/worker-host/src/lib/commands/admin-handlers.ts:126–156, serve.ts:314–334 (same directory),
  libs/backend/worker-runtime/src/lib/workspace-registry.ts:51–54,67–81,87–102.

### Transport and admin

- The worker speaks plain HTTP/WebSocket on loopback. Serve binds 127.0.0.1 and the server accepts only loopback literals.
  Its upgrade path checks /rpc and the loopback Host and rejects Origin headers. The default port is 41873.
  Electron opens ws://127.0.0.1:<port>/rpc over an SSH stdio forward to worker loopback. LAN confidentiality and host authentication come from SSH.
  Sources — libs/backend/worker-host/src/lib/commands/serve.ts:336–358, libs/backend/worker-host/src/lib/dispatch.ts:150–168,
  libs/backend/worker-runtime/src/lib/worker-server.ts:26–78, libs/backend/remote-machines/src/lib/machine-connection.ts:93–118,
  libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:10–29, main:libs/backend/worker-host/docs/worker.md:15–28.
- Both SSH entry points use BatchMode and rely on the effective SSH host-key policy. The worker machine ID is an application-level consistency check.
  Sources — libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:13–29, ssh-worker-commands.ts:29–42,
  machine-connection.ts:281–300 (same directory), libs/backend/worker-runtime/src/lib/machine-id.ts:9–10.
  **UNCONFIRMED** — deployed aliases, known_hosts pins, host-key options, account restrictions, port forwarding and firewall settings.
- Serve loads or creates ~/.ptah/worker/admin.key. It holds 32 random bytes in raw form and is created at 0600.
  The reader checks length. The CLI verifies the running endpoint and checks the hello machine ID before sending proof.
  Hello supplies a fresh 32-byte challenge. The client sends a contextual HMAC-SHA256 proof and the worker verifies it in constant time.
  The key stays off the wire. Admin and client roles use the same WebSocket listener.
  Sources — libs/backend/worker-host/src/lib/commands/serve.ts:159–182, status.ts:26–72, admin-client.ts:22–56 (same directory),
  libs/backend/worker-runtime/src/lib/paths.ts:14–22, admin-key.ts:5–43, connection.ts:63–69,285–295,320–375 (same directory),
  main:libs/backend/worker-host/docs/worker.md:57.
- On main, serve refuses persisted auto-approving settings at startup and before a remote turn. The companion change removes those checks.
  The separate flag and environment refusal is still present in the reviewed worktree.
  Sources — main:libs/backend/worker-host/src/lib/commands/serve.ts:174–189,347–360,
  main:libs/backend/worker-runtime/src/lib/pending-permissions.ts:37–46,
  libs/backend/worker-host/src/lib/commands/serve.ts:103–107, libs/backend/worker-host/src/lib/dispatch.ts:150–168,
  .ptah/specs/TASK_2026_2375_45be/context.md:17–24.

### Revocation, recovery and audit

- For loss or theft, use grants list and grants revoke <tokenId> on the running worker, then pair a trusted controller again.
  A connected client can revoke itself. The worker persists revokedAt, rejects future auth and closes all sockets for that ID with 4410.
  The desktop clears rejected credentials and requests re-pairing. Desktop removal tries self-revoke, then deletes local state even if the worker is unreachable.
  Sources — libs/backend/worker-host/src/lib/commands/grants.ts:4–20, admin-handlers.ts:98–105,135–143,
  remote-sessions.ts:584–597 (same directory), libs/backend/worker-runtime/src/lib/token-store.ts:87–116,
  worker-service.ts:115–132 (same directory), libs/backend/remote-machines/src/lib/machine-connection.ts:172–194,
  machines-service.ts:322–377 (same directory).
- Revocation closes connections and subscriptions. That path does not call the driver abort used by session.stop.
  Already admitted auto-approving turns may continue. Commands already run require separate incident recovery.
  Sources — libs/backend/worker-runtime/src/lib/worker-service.ts:119–131, connection.ts:154–174 (same directory),
  libs/backend/worker-host/src/lib/commands/remote-sessions.ts:369–383,561–597.
- Grant summaries show client label, creation, last successful auth and revocation. Auth updates last use at most once per minute.
  Pairing attempts feed in-memory admin status. Session JSONL is written before fan-out.
  Manual permission answers record decision and the caller-supplied client label. The event capture can route auto-resolution events when session context resolves.
  Pending remote requests time out after at most 60 seconds according to the runtime. The main guide still describes indefinite waits.
  Sources — libs/backend/worker-host/src/lib/commands/admin-handlers.ts:20–45,98–105,
  serve.ts:163–169, remote-sessions.ts:316–355,568–581,633–651 (same directory),
  libs/backend/worker-runtime/src/lib/token-store.ts:8–10,150–164, session-event-log.ts:98–110,
  session-log-writer.ts:73–101, event-capture.ts:22–37, pending-permissions.ts:27–55,202–230 (same directory),
  libs/worker-protocol/src/lib/frames.ts:62–64,306–311, main:libs/backend/worker-host/docs/worker.md:63.
  **UNCONFIRMED** — complete coverage of provider auto-approvals, durable auth/pair/admin audit beyond token metadata and session logs, journal retention and log access on the fleet.

## Threat model

- **Stolen client token.** A copied bearer can be replayed where the listener is reachable. A separate SSH boundary can prevent off-host use.
  The impact includes reading transcripts, driving turns and approving actions in granted workspaces. Treat a plaintext backup as a credential copy.
- **Stolen worker disk.** A read-only snapshot exposes grant metadata, logs and the reusable admin key. Random token verifiers resist offline guessing.
  A writable disk or restored snapshot can reintroduce credentials, alter policy or compromise the worker account. Protect SSH host keys and provider state too.
- **LAN eavesdropper.** SSH protects the exchange when the controller authenticates the intended SSH host. A plain proxy or port forward expands exposure.
- **Rogue LAN host.** A machine posing as a worker or a changed alias should fail SSH identity verification before Electron sends a code or bearer.
  A local process on a worker may be able to reach loopback and contend for a pairing window.
- **Leaked pairing code.** A caller with listener reachability can redeem a live code first. Guessing limits do little against disclosure.
  An attacker can also exhaust the attempts and force a new window.
- **Compromised controller.** Malware acting as the user can potentially use the unlocked vault, app and SSH identity.
  If that SSH login can run the operator CLI, revoking a worker grant alone leaves a path to issue another.
- **Insider with yolo.** A permitted operator can intentionally drive tools or approve each request. Shared OS permissions are the outer limit.
  Separate identities and explicit capability grants improve containment and attribution. Strict isolation needs separate OS accounts or sandboxes.

## Ranked gaps

| Rank | Severity | Gap | Evidence above | Consequence |
| --- | --- | --- | --- | --- |
| 1 | Critical | Long-lived bearer replay, with a possible plaintext copy | Credential and storage | A portable copy remains useful until explicit revoke if the worker is reachable. |
| 2 | High | Data and operator access can share one SSH identity | Pairing and admin | A compromised controller with operator SSH access can mint fresh grants. |
| 3 | High | Coarse action scope and revocation stops sockets only | Scope and revocation | A broad grant can approve tools. An already admitted turn can continue after revoke. |
| 4 | High | SSH trust policy depends on alias configuration | Transport | Weak settings or incorrect trust at enrollment can expose codes and credentials. |
| 5 | Medium | Pairing can grant all workspaces and a leaked code wins a race | Pairing and scope | An unintended controller can claim broad access. Wrong guesses can deny enrollment. |
| 6 | Medium | Admin key can be copied from disk and grant IDs can survive restoration | Worker storage and admin | Restored state can undo revocations. A copied key grants admin wherever it still matches and is reachable. |
| 7 | Medium | Attribution depends on mutable labels and transcript coverage | Audit | Incident response may be unable to identify the device, effective policy or actions taken. |

## Proposals

### A. Enforce SSH trust and protect local secrets — Phase 1, M

- Keep the loopback listener. Require strict SSH host-key verification on both forwarding and operator CLI calls.
  Confirm each fingerprint through a trusted channel at enrollment. Use a verified known_hosts entry for each alias.
  A changed pin blocks traffic until verified again. Show host-key and keyring failures distinctly in Machines.
- Require OS-backed secret storage for worker credentials. On Linux, reject an unavailable or basic-text backend.
  Keep this requirement in the machine credential path. Protect its persisted file and directory with restrictive modes and atomic replacement.
  Phase in a restricted SSH forwarding identity limited to the worker loopback port, without shell or agent forwarding.
  Keep operator SSH access separate and opt-in for enrollment and recovery.
- Migration. Seed pins from independently verified entries. Move existing secrets into protected storage once the keyring is ready.
  Revoke and re-pair plaintext credentials after migration because older files or backups may retain them.
  Existing aliases work after verification. Keep manual operator pairing when only the restricted SSH key is present.
- Affected owners. remote-machines, platform-electron, ptah-electron, machines-ui and worker-host operator packaging.

### B. Narrow enrollment, secure administration and handle loss — Phase 1, M

- Make workspace selection explicit, including an explicit choice for all registered workspaces. Use a two-minute default window.
  Keep one-time codes and five failures per window. Add a bounded worker-wide pre-auth attempt budget across reconnects,
  with backoff and an operator cooldown reset. Worker loopback sees SSH connections as local, so avoid per-IP identity assumptions.
  Clear outstanding windows on restart and never log codes. Phase 2 binds assisted pairing to the enrolled device public key.
- Keep grants list and revoke during the first upgrade. In Machines, report remote revocation separately from local removal.
  Keep a pending action visible until the worker confirms it. Provide a local CLI fallback by ID if the controller is lost.
  For a stolen controller, disable its SSH access, revoke its worker grants on each machine and end affected turns.
  For a stolen worker disk or restored backup, block network access until SSH/admin keys and controller grants are replaced or re-enrolled.
- Check ownership, file type and modes on sensitive worker files. Rotate the local admin key through an operator-controlled service restart
  or later migrate the admin channel to a permission-restricted Unix socket. Keep a console recovery path for each systemd user service.
  Use worker disk encryption and restrict backup access. Verify restored state before re-enabling remote connections.
- Migration. Continue accepting existing codes and enrolled clients during the Phase 1 window. Start enforcing explicit scopes for new enrollment.
  Keep the same CLI entry points and JSON shape for old callers until capability negotiation is available.
- Affected owners. worker-runtime, worker-host, worker-protocol, remote-machines and machines-ui.

### C. Use short leases and rotate device-bound refresh credentials — Phase 2, L

- Issue an opaque access token with a random 256-bit secret and a five-minute worker-enforced lifetime.
  Store its verifier and authoritative grant reference on the worker. Keep access tokens only in Electron main memory.
  Bind each refresh family to one worker, one device public key and one grant. Use a per-install device key held by the OS-backed credential store.
  Require a fresh connection challenge signed by that key for refresh and access auth. Bind the proof to the operation, worker and credential ID.
  Keep the verifier and public key on the worker. Reject stale or replayed proofs and secrets from another machine.
- Rotate the refresh secret on each refresh. Start with 30 days idle and 90 days absolute. Show deadlines and notify before re-enrollment is needed.
  Refresh near access expiry while connected and on demand after sleep or restart. Background refresh uses bounded retry with jitter and no offline lease extension.
  A desktop offline beyond the idle limit re-enrolls. A server-side cutoff covers each live connection as well as new auth.
  Keep one expiry wake-up per connection and check deadlines again at dispatch. Drop in-memory leases on worker restart.
  Reconnect and resume subscriptions from their last sequence after refresh. Do not replay session mutations automatically.
- Serialize refresh and revoke per grant in the worker's locked store. Pre-stage the next random refresh secret in the desktop vault before sending a rotation.
  Commit the next verifier and operation ID together. If the response is lost, allow bounded recovery with the staged successor and fresh device proof.
  Reject the old verifier after commit. Concurrent requests have one winner. Distinguish a recoverable interrupted rotation from verified stale-secret reuse.
  Verified reuse outside that recovery path invalidates the family and records an audit event.
- Use per-worker protocol capability negotiation. Upgrade workers first with a dated bearer sunset. Pair Electron once per worker over verified SSH.
  Require operator-authorized enrollment for new device keys. Disable the old bearer in the same commit that activates the new grant.
  Independently revoke unused historical bearers by the cutoff. A rollback to software that bypasses the cutoff requires console recovery and fresh pairing.
- Affected owners. worker-protocol defines schemas and status codes, worker-runtime owns leases and storage, worker-host owns enrollment,
  remote-machines owns renewal and replay cursors, and platform-electron and ptah-electron own protected persistence and key operations.

### D. Enforce action scope, per-session policy and live revocation — Phase 2, L

- Add read, drive, approve and elevated-policy authority to the workspace grant. Enforce them at the existing worker method boundary.
  A read grant can attach but cannot drive a turn or answer permissions. A drive-only grant needs a separate authorized approver.
  Use an immutable registration identity or persistently remove grants on unregister so an old scope cannot return on re-registration.
- The controller selects a policy on session start and explicitly changes it when allowed. Store it with the session and apply it to every remote turn.
  New scoped sessions default to ask. An explicit elevated grant can select yolo or auto-edit within the worker's allowed ceiling.
  Block admission when the engine or provider cannot enforce the effective policy. Keep automatic and manual decisions subject to the same grant checks.
- Associate each admitted turn with its initiating grant ID and policy. Recheck expiry and grant generation before privileged calls and permission decisions.
  On revoke or scope reduction, remove subscriptions, deny affected pending approvals and request abort of affected turns, including automatic ones.
  Report abort refusal as incomplete containment. Commands that already ran may have durable effects. A routine token refresh can preserve an authorized turn.
  If its grant remains valid but the access lease ends, pause further tool authorization until re-authentication or abort where pausing is unavailable.
- Migration. Preserve legacy privileges during the dated transition. Require explicit review of workspaces and elevation at new enrollment.
  Leave existing active turns on their admitted policy until drained or revoked. Keep local GUI policy separate from the remote session decision.
- Affected owners. worker-protocol, worker-runtime, worker-host, engine/provider permission integration and machines-ui.

### E. Add token operations, fleet rotation and audit — Phase 3, L

- Expose local admin commands ptah-worker tokens list, revoke and rotate. List stable grant ID, device fingerprint, scopes, expiry, last use and revocation.
  Rotate schedules a generation change for the verified device over its next connection. Revoke handles suspected compromise and requires a fresh enrollment.
  Keep secret material out of CLI output. Expose rotation and revocation status in Machines, including workers that are offline or need operator action.
- Add a fleet action for planned rotation on all selected workers. The existing device may request rotation of its own healthy family.
  An operator identity remains necessary to rotate a different device or change grants. Each machine commits independently.
  Planned rotation can also replace the device key by proving possession of both keys before switching the binding. After suspected theft, use operator re-enrollment.
  Show confirmed, pending and failed results. Retry by operation ID. An offline action takes effect only once acknowledged by that worker.
- Keep bounded, owner-readable security audit records with retention, initially 30 days. Record enrollment, auth results, refresh reuse, scope and policy changes,
  elevation, rotate and revoke, abort outcomes and tool allow/deny, including auto-approvals and timeout denials.
  Capture at the permission decision boundary and persist sensitive allow decisions before execution. Fail closed on privileged allows if that write fails.
  Record device/grant ID, worker, workspace, session, tool category, policy, decision source, time and correlation ID.
  Exclude credential material, full prompts and command arguments. A local log helps recovery from token theft. A compromised worker account can alter it.
- Migration. Keep grants list/revoke as compatibility aliases through the documented sunset. Give older session logs their existing schema.
  Collect new events from rollout forward and expose coverage and audit-write health in status.
- Affected owners. worker-runtime, worker-host, worker-protocol, engine/provider permission integration, remote-machines and machines-ui.

## Decisions

| Decision | Options considered and evidence | Reversible |
| --- | --- | --- |
| Keep SSH as the fleet transport | Pinned WSS or mTLS would be appropriate if direct network access is required. Existing Electron SSH transport already reaches loopback. Strict pinning and separate identities solve the current transport problem with fewer deployment changes. | Yes. Add a negotiated transport if fleet requirements change. |
| Use opaque worker-owned leases | Signed access tokens still need live scope and revocation checks. The existing worker token store and authorizer fit opaque leases. A separate identity service would add an operational dependency for three machines. | Yes, through a negotiated protocol upgrade. |
| Start with per-device, per-worker grants | One shared fleet credential leaves a fleet-wide replay and revocation problem. The current machine registry and pair flow already manage each worker independently. | Yes. Keep central coordination in Electron and retain local recovery. |

## Rollout and acceptance

### Phase 1 — Protect existing connections and practice recovery

- Upgrade one worker and the desktop first. Verify pins and Mint keyring support, then roll out to the other two workers.
- Accept when verified aliases pair and reconnect after a systemd user service restart. A changed or unknown SSH key fails before protocol traffic.
- Accept when no new worker credential persists through plaintext fallback, and a migrated plaintext token is revoked on the worker.
- Accept when explicit workspace selection, one-time use and attempt limits hold across reconnects.
- Accept when a lost-controller drill lists and revokes its grant, closes sockets, rejects reconnection and confirms whether any turn is still running.
  Verify the routine SSH key can forward to the worker and cannot invoke the operator CLI.

### Phase 2 — Short-lived credentials and scoped session control

- Accept when access expires within five minutes on open and new connections and Electron renews and reattaches after restart or sleep.
- Verify the prior refresh secret, wrong device and wrong worker fail. Crash or drop the reply on either side of commit and verify recovery.
- Exercise concurrent refresh, scope change and revoke. Verify there is no renewed access after revoke and no resurrection after workspace re-registration.
- Accept when read, drive and approve checks hold, policy stays per session, and provider paths that cannot enforce it fail closed.
- Revoke a credential during a yolo turn. Confirm new tool decisions stop, subscriptions close and any failed abort is visible.
- Finish when all three workers are upgraded and legacy bearers fail after the published cutoff.

### Phase 3 — Fleet operations and accountable approvals

- Accept when desktop rotation covers all three workers, displays an offline worker as pending, and reports success only after each worker confirms.
- Accept when the operator can identify the actor and policy for a manual, automatic or timed-out decision without inspecting prompts or tool payloads.
- Exercise an audit-write failure and verify the privileged decision fails closed. Inspect retained records for credentials and check retention.
- Repeat recovery from a lost controller and from a restored worker backup using only the documented operator access.

## Open questions

1. Can each worker have a restricted forwarding SSH key plus a separate operator key or console path?
2. Which controller and workspaces should receive drive, approve or yolo authority by default?
3. Do any controllers stay offline long enough to need a refresh idle window beyond 30 days?
4. Should the audit stay on each worker for 30 days, or be retained longer or copied to a separate trusted host?

## Machine security profiles (user-approved 2026-12-01)

The user approved this section with all recommended defaults. It turns proposals A–E into per-machine
settings chosen in "Add machine" and changeable later in the Machines screen. It supersedes the phase
split above: Step 1 ≈ A + B, Step 2 ≈ C + D, Step 3 ≈ E.

### Reach (current support, no change needed)

Any host SSH can reach works today: LAN, public VPS, NAT/bastion via `ProxyJump`, Tailscale/WireGuard
(`ssh -W 127.0.0.1:41873 -- <alias>`, libs/backend/remote-machines/src/lib/ssh-stdio-transport.ts:13–30).
The worker port is never exposed. A direct TLS transport is out of scope while SSH is the transport.

### Profiles and defaults

| Setting | Trusted LAN | Remote / VPS | Strict |
| --- | --- | --- | --- |
| SSH host key | Pin on first connect, show fingerprint | Pin; user confirms fingerprint | Pin; user pastes expected fingerprint |
| SSH key role | Normal key | Tunnel-only key (`restrict,port-forwarding,permitopen="127.0.0.1:41873"`) | Tunnel-only key + separate admin key |
| Workspace access | Selected folders (or explicit "all") | Selected folders | Selected folders, read-only by default |
| Remote permission ceiling | `yolo` | `auto-edit` | `ask` |
| Token lifetime | No expiry or 90 days | 5-min access, 30-day refresh | 5-min access, 7-day refresh |
| Token storage | OS keyring; warn on plaintext fallback | OS keyring required | OS keyring required |
| Audit log | Off or 30 days | 30 days | 90 days |

- The profile is a preset. Each setting can be overridden per machine.
- Ceiling is enforced by the worker per grant. Each remote session selects its own level up to the
  ceiling; the worker's global autopilot no longer governs remote sessions (replaces the removed refusal).
- Ptah offers to install the tunnel-only key: one connection with the user's full key at setup, which
  generates a per-machine key, appends the restricted `authorized_keys` line, and verifies that the new key
  can forward but cannot open a shell.
- Machines screen shows per machine: profile, host-key state, token expiry, ceiling, audit state, and
  actions Rotate token / Revoke / Change profile; fleet action Rotate all.

### Steps (one task and PR each)

| Step | Scope | Proposals |
| --- | --- | --- |
| 1 | Profile model + Add-machine settings UI, host-key pinning with fingerprint confirm, tunnel-only key install, explicit folder selection, block/warn plaintext token storage, profile stored in machine registry | A, B |
| 2 | Access leases + rotating device-bound refresh, per-grant permission ceiling, per-session level, read/drive/approve scopes, revoke aborts turns | C, D |
| 3 | Rotate/revoke UI and `ptah-worker tokens list\|revoke\|rotate`, Rotate all, audit log with retention | E |
