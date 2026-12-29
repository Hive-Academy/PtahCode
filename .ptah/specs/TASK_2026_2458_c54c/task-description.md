# Task Description - TASK_2026_2458_c54c

Remote browser access to the Ptah Electron app over Tailscale (program, phases P1-P4).

| Item | Value |
| --- | --- |
| Type | FEATURE, Full depth, program (epic) with 4 phase PRs |
| Revision | 3. Gate 1 round 2 returned REVISE (`task-description-review.md`, 9 findings and 2 minor notes). See "Revision 3 changes" at the end. "Revision 2 changes" records round 1 |
| Host | Electron desktop app (`apps/ptah-electron`) and its renderer (`apps/ptah-extension-webview`) |
| Integration branch | `feat/remote-browser-access` (from `origin/main` cbebb27f31) |
| Delivery rule | Each phase PR targets `feat/remote-browser-access`. The orchestrator merges a phase PR only after green CI and a clean review. Only the user merges the integration PR into `main` (`context.md` "Merge", R-PG-01 to R-PG-03) |
| This phase | P1, branch `feat/remote-access-p1-transport`, worktree `.claude-worktrees/remote-access-p1` |
| Fixed inputs | `context.md` (user decisions table), `decisions.md` (D1-D13. D8 answers the revision 1 clarification. D11 sets the integration branch sync rule) |
| Research input | `research-report.md` (same folder). Items it leaves open are marked "architecture confirms" |

Tag legend for every requirement:

- `user-requested`: from the user decisions in `context.md` / `decisions.md`.
- `project-rule (<source>)`: from a repository rule, with the source.
- `lane-proposed`: proposed by this requirements phase. The reason is in `## Decisions`.

---

## 1. Problem statement

Ptah runs only as a desktop window today. The user wants to use the same Ptah from
another device (phone, tablet, second laptop) through a normal web browser, over their
private Tailscale network (tailnet), without a public exposure.

No browser host exists. The renderer reaches the Electron main process only through the
preload bridge (`apps/ptah-electron/src/preload.ts:20-71`):

- `window.vscode.postMessage` -> `ipcRenderer.send('rpc')`, `getState` / `setState` ->
  `get-state` / `set-state`.
- `window.ptahConfig` (startup config from `get-startup-config`), `window.ptahClipboard`,
  `window.ptahDiag`.
- Host pushes arrive as synthetic `message` events with an empty origin (`to-renderer`).

The main process trusts only the main window's top frame and the detached Display
window (`IpcBridge.senderRole`, `apps/ptah-electron/src/ipc/ipc-bridge.ts:484-527`).
Pushes go to one window (`IpcBridge.sendToRenderer`, `ipc-bridge.ts:267-295`). Some RPCs
open native UI on the desktop (for example `file:pick`, `file:save-dialog`,
`settings:import`).

A browser client therefore needs four things: a transport that carries the same message
envelope, an authentication model (pairing and device tokens), a policy for host-only
features, and correct event delivery to more than one client. An unprotected port would
give any device on the network full control of agents that can run tools on the desktop.

## 2. Goals

- G1. A paired browser on the user's tailnet can use Ptah with the same rights as the
  desktop window: chat, sessions, agents, and tool approvals. (`user-requested`)
- G2. The feature is an opt-in mode inside the Electron app, default off. (`user-requested`)
- G3. Ptah exposes the host only through `tailscale serve` (HTTPS, tailnet only). The
  server binds 127.0.0.1 only. (`user-requested`)
- G4. Pairing uses a short-lived code shown on the desktop. The browser trades it for a
  revocable device token with an expiry. The desktop can revoke devices at any time.
  (`user-requested`)
- G5. A remote client can never select the yolo (Full Auto) permission level.
  (`user-requested`)
- G6. Delivery in four phase PRs into `feat/remote-browser-access` under the merge rule in
  section 6.0. P1 alone is usable on the tailnet. (`user-requested`)
- G7. The desktop experience does not change when remote access is off, and does not
  degrade when it is on. (`lane-proposed`)

## 3. Non-goals

- NG1. Public internet exposure: no `tailscale funnel`, no port forwarding, no third-party
  tunnels (ngrok, cloudflared), no relay service. (`user-requested`)
- NG2. Binding to `0.0.0.0`, `::`, `::1`, a LAN address, or any interface other than
  `127.0.0.1`. (`user-requested`)
- NG3. A browser host for the VS Code extension or for the CLI. (`user-requested`,
  `project-rule (CLAUDE.md "Product focus: Electron first")`)
- NG4. A mobile-native app, an installable PWA, or push notifications. (`user-requested`)
- NG5. Multi-user accounts, roles, or reduced-permission device profiles. A remote device
  has desktop rights minus yolo selection. (`user-requested`)
- NG6. A headless Ptah server. The Electron app must run on the host machine.
  (`lane-proposed`)
- NG7. Automation of Tailscale install, login, `tailscale up`, `tailscale set`, ACLs, or
  admin-console settings. Ptah only reads status and manages its own `serve` mapping.
  (`lane-proposed`)
- NG8. Support for other VPNs or for user-built reverse proxies. (`lane-proposed`)
- NG9. Offline use of the browser client. (`lane-proposed`)
- NG10. A port settings UI, mandatory static compression, and a mobile cold-load target in
  P1. P4 owns port settings. P2 owns phone performance observations (D-35).
  (`lane-proposed`)

## 4. Personas

| ID | Persona | Need |
| --- | --- | --- |
| PA | Desktop owner: a solo developer who runs Ptah on a workstation | Turn remote access on and off, pair and revoke devices, see what is connected |
| PB | Remote user: the same person on a phone, tablet, or laptop on the tailnet | Read and continue sessions, send prompts, answer tool approvals away from the desk |

Threat actors (used by the security requirements):

| ID | Actor | Expected result |
| --- | --- | --- |
| T1 | Another device or user on the same tailnet (shared tailnet) | Reaches the port, but cannot pass pairing or token checks |
| T2 | A malicious web page in any browser of the user (DNS rebinding, CSRF, cross-site WebSocket hijack) | Blocked by Host and Origin checks. The browser sends no ambient Ptah credential, because Ptah sets no cookie (SEC-08) |
| T3 | The public internet | No route: loopback bind, tailnet-only serve, never funnel, Funnel detection stops the host (SEC-14) |
| T4 | A person with a lost or stolen paired device | Desktop signs out the device. Idle and absolute expiry, enforced on live sockets, limit the window |
| T5 | A local unprivileged process of another OS user on the host | Can reach 127.0.0.1, but needs a token. Cannot read the owner-only token store. If it binds the local port while Ptah does not listen, loopback-paired devices are already revoked (R-P1-34) |
| T6 | Another HTTPS service on the same tailnet DNS name on another port, or on another loopback port | Gets no Ptah credential: Ptah sets no cookie, and origin storage includes the port (SEC-24) |
| T6a | A foreign handler on Ptah's exact credential origin (same scheme, host, and port), for example a foreign path or a replaced root mapping on Ptah's tailnet port | Shares Ptah's origin storage and can read the token. The exclusive-origin check detects it and the credential epoch bump invalidates every token (R-P1-34). A residual window and the trust in whoever controls the node's `serve` configuration remain (R-P1-34, D-10) |

A process of the same OS user on the host is out of the threat model. It can already read
all Ptah data. The same applies to a person who can change the node's `serve`
configuration (the Tailscale operator or an administrator of the host): Ptah trusts that
person (R-P1-34).

## 5. Main user flows

### F1. Enable remote access (desktop, PA)

1. PA opens Settings > Advanced > "Remote access (preview)" (P1) or Settings >
   "Remote access" (P4) and turns the switch on.
2. Ptah runs the preflight (R-P1-28): root check, device store check, Tailscale state,
   and the live `serve` status. The preflight finishes before the listener binds.
3. Ptah starts the loopback host on `127.0.0.1:<localPort>`. The status shows "Running on
   this computer only".
4. If Tailscale is `ready` and the tailnet port is free, Ptah applies its own `serve`
   mapping, verifies it in the live status, and only then shows "Available on your
   tailnet" with `https://<machine>.<tailnet>.ts.net:<tailnetPort>/`.
5. Variants: CLI absent, daemon stopped, logged out, machine approval needed, permission
   denied (Linux operator or OS elevation), HTTPS certificates off in the tailnet, CLI too
   old, mapping conflict, Funnel found, port in use. Each variant shows a state message,
   and where possible the exact manual command and the tailnet address field (R-P1-06,
   R-P1-08, R-P1-29).

### F2. Pair a browser (PA + PB)

1. PA selects "Pair a device". The desktop shows a code `XXXX-XXXX`, a countdown
   (default 5 minutes), and the tailnet URL.
2. PB opens the tailnet URL. The bridge finds no stored token and opens `/pair`.
3. PB types the code (and optionally a device name) and submits.
4. The host checks the code and returns a device token in the response body. The page
   saves the token in the browser storage of this exact origin and opens the app.
5. The desktop (only) shows "New device paired: <name>" and the connected device count.

### F3. Use chat from a phone (PB)

1. PB opens the tailnet URL. The bridge reads the stored token and authenticates the
   WebSocket with it. The app loads after the host accepts the token.
2. PB opens a session, sends a prompt, and sees the reply stream.
3. A tool permission prompt appears on the phone and on the desktop. PB approves it. If
   both devices answer, the first answer to reach the host is the only effective one.
4. The agent continues. The desktop shows the same session state.

### F4. Revoke (PA)

- P1: PA selects "Sign out all devices". P1 has no per-device revoke, so this action signs
  out every device. All tokens become invalid and all live remote sockets close. Each
  browser shows the pairing page. A device that is offline at that time is refused at its
  next connection.
- P4: PA revokes one device from the paired-device list.
- Automatic (P1): when the tailnet address stops being exclusive to Ptah, Ptah signs out
  all devices by itself and tells PA why (R-P1-34).

### F5. Disable or quit (PA)

1. PA turns the switch off, or quits Ptah.
2. Ptah closes all remote sockets, stops the listener, and removes its own `serve`
   mapping after it verifies that the live mapping is unchanged.
3. Disable also signs out all devices, because Ptah no longer holds the tailnet port
   (R-P1-34, D-06). After a normal quit, device tokens stay valid, and the next start
   checks the origin again before it accepts them.

### F6. Reconnect (PB)

- P1: after a network drop, the browser reconnects with backoff. A close code from the
  R-P1-11 table decides the action directly. Only after an ambiguous failure does the
  browser ask the host whether the token is still valid (R-P1-24). After the first successful
  reconnect it reloads the app to get fresh state.
- P3: the browser reconnects and resyncs in place, with no page reload.

### F7. Expired or revoked token (PB)

The host refuses the request with 401 and a reason, or closes the socket with a specific
close code and reason. The bridge deletes the stored token and shows the pairing page with
a short reason ("Session expired" or "Signed out from the desktop").

---

## 6. Requirements per phase

### 6.0 Program delivery rules

**R-PG-01 Phase PRs target the integration branch.** (`user-requested`, `context.md` "Merge")

- Given a phase PR (P1, P2, P3, or P4), then its base branch is `feat/remote-browser-access`.

**R-PG-02 The orchestrator merges a phase PR only after green CI and a clean review.** (`user-requested`)

- Given a phase PR, when CI is green and the review is clean (including the security
  review of SEC-23), then the orchestrator may merge it into `feat/remote-browser-access`.
- Given failed, pending, or unavailable CI, or open review findings, then the
  orchestrator does not merge.

**R-PG-03 Only the user merges the integration PR into `main`.** (`user-requested`, `project-rule (CLAUDE.md "Git: complete the task through PR checks and review")`)

- Given the final `feat/remote-browser-access` -> `main` PR, then no agent merges it.

**R-PG-04 Integration branch sync uses a sync PR.** (`user-requested`, `decisions.md` D4 and D11)

- Given `origin/main` moved since the last sync, when the orchestrator syncs between
  phases, then it opens a sync PR that brings `origin/main` into
  `feat/remote-browser-access` (base `feat/remote-browser-access`).
- Given a sync PR, then the orchestrator merges it only after green CI and a clean review,
  the same rule as R-PG-02. Failed, pending, or unavailable CI, or open review findings,
  block the merge.
- Then no agent pushes directly to `feat/remote-browser-access`, and no sync merges
  anything into `main`. R-PG-03 stays: only the user merges the integration PR into
  `main`.

### 6.1 P1 - Transport, WebSocket host, pairing and device tokens

P1 exit criteria (definition of "usable on the tailnet"). P1 is usable only when the PR
test plan holds recorded second-device evidence over the HTTPS tailnet URL (WSS through
`tailscale serve`) for each step:

1. Pair the second device.
2. Open a session and send a prompt.
3. See the streamed reply on the second device.
4. Approve one tool permission prompt and deny another one from the second device.
5. See the desktop converge: the same messages and the same decisions show in the desktop
   window.
6. Sign out all devices: the second device shows the pairing page. Pair it again.
7. Disable: `tailscale serve status --json` no longer shows Ptah's mapping. Enable again:
   the token from step 6 is refused, and the second device shows the pairing page
   (R-P1-34).

The evidence holds the date, the device and browser, the Tailscale version, and the
matching `[remote-access]` host log lines (SEC-16 applies). Desktop screenshots are taken
in Electron only. Missing evidence makes P1 "unverified on the tailnet". The orchestrator
then asks the user to run the checklist before the P1 phase PR merges (R-P1-27, D-31).
The desktop window keeps working the same way during all of this.

#### Lifecycle and configuration

**R-P1-01 Remote access is off by default.** (`user-requested`)

- Given a new install or a profile with no remote access setting, when Ptah starts, then
  no HTTP or WebSocket listener for remote access is open on any port, and Ptah runs no
  `tailscale` command.
- Given remote access is off and no ownership record exists (R-P1-07), when Ptah starts,
  then Ptah runs no `tailscale` command.
- Given remote access is off and an ownership record exists from a crash, when Ptah
  starts, then Ptah runs only the off-state cleanup of R-P1-07 and no other `tailscale`
  command.
- Given remote access is off, when a client connects to the local port, then the
  connection is refused at the TCP level (no listener).

**R-P1-02 The desktop turns remote access on and off.** (`user-requested`)

- Given remote access is off, when PA turns the switch on, then Ptah runs the preflight
  (R-P1-28), and, if it passes, the host listens on `127.0.0.1:<localPort>` within 2
  seconds of the preflight end.
- Then the status shows "Running on this computer only" until the `serve` mapping is
  verified, and "Available on your tailnet" only after the verification (R-P1-07).
- Given remote access is on with connected devices, when PA turns the switch off, then
  every remote socket closes with the "disabled" close code, the listener closes, the
  active pairing code is discarded, Ptah bumps the credential epoch, which signs out all
  devices (R-P1-34), and Ptah runs the verified removal of its own mapping (R-P1-07).
  Before PA confirms the switch off, the desktop says "Turning off remote access signs
  out all paired devices".
- Given the switch changes, when the change completes, then the desktop status reflects
  the new state without a window reload.

**R-P1-03 The enabled state persists across restarts.** (`lane-proposed`, D-07)

- Given PA turned remote access on and quit Ptah, when Ptah starts again, then Ptah runs
  the preflight and starts the host and the mapping without user action.
- Given a pending sign-out marker (R-P1-30), when PA enables remote access or Ptah starts
  with remote access on, then Ptah runs the pending sign-out (an epoch bump, R-P1-34) as
  preflight step 1 (R-P1-28). This happens before the bind, before any `serve` change, and
  before the desktop shows a URL.
- Then Ptah clears the marker only after the device store saved the sign-out. A marker
  that is not cleared (also when only the marker clear failed) makes the next enable or
  start run the sign-out again. A repeated sign-out is harmless.
- Given the pending sign-out save fails again, then the listener does not bind, Ptah runs
  no `serve` change, the switch returns to off, the marker and the in-memory deny-all
  stay, and the desktop shows "Sign-out was not saved".
- Given a marker exists, then no code path binds the listener or applies a mapping. The
  check does not depend on how Ptah started or on the saved `enabled` value.
- Given PA turned remote access off, when Ptah starts again, then R-P1-01 applies. A
  marker stays until the next enable.
- Tests (fake store that fails on demand. Each recovery ends with an old token over HTTP
  (RT-04) that gets 401 `revoked` and over WSS (RT-05) that gets 4401 `revoked`):
  1. Failed sign-out save, restart with remote access off: no listener, marker kept.
     Then manual enable: sign-out first, marker cleared, then bind.
  2. Repeated save failure on enable: no bind, no `serve` call, switch off, marker kept.
  3. Eventual recovery after two failed enables: sign-out saved, marker cleared, bind.
  4. Marker clear fails after a saved sign-out: the next enable runs the sign-out again
     and then binds.
  5. Automatic start with remote access on and a marker: sign-out before bind.

**R-P1-04 The local and tailnet ports are fixed defaults and fail safely.** (`lane-proposed`, D-21)

- Given P1, then one constants module defines four ports: a local port and a tailnet port
  for packaged instances, and a different pair for dev instances (`isDevInstance`). Each
  value is in the range 1024-65535. The local ports differ from the remote-worker port
  41873 (`libs/backend/worker-runtime/src/lib/worker-server.ts:33`) and from the Ptah MCP
  HTTP default port 51820 (`research-report.md` section 4). The tailnet ports are not 443.
  Architecture picks the values.
- Given P1, then no UI or setting changes these ports. P4 adds port settings (R-P4-06).
- Given the local port is in use, when PA turns remote access on, then the host does not
  start, the desktop shows "Port <n> is in use", the switch returns to off, and Ptah does
  not try another interface or a random port.
- Given the local port is in use at a start or enable, and an ownership record or a live
  Ptah mapping exists, then Ptah also bumps the credential epoch (R-P1-34), because the
  other process was reachable at Ptah's tailnet origin. The verified removal of R-P1-07
  then runs.
- Given the tailnet port holds a foreign mapping, then R-P1-28 applies (loopback only,
  conflict message).

**R-P1-05 The remote access configuration is desktop-only.** (`lane-proposed`, D-17, D-22)

- Given the remote access settings (enabled, ownership record, confirmed tailnet origin
  and its exclusive-use confirmation, pending sign-out marker, token store location), and
  the credential epoch in the device store (R-P1-34), then they are not file-based setting
  keys, so `settings:set` and `settings:import` cannot change them
  (`isFileBasedSettingKey` is the single owner of writable keys,
  `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.schema.ts:8-12`).
- Given a remote client, when it calls any remote access admin RPC (enable, disable,
  create pairing code, resume pairing, sign out all devices, confirm tailnet address,
  confirm exclusive use, confirm a manual mapping for removal, read status details), then
  the host refuses it with error code `remote-forbidden`, and the
  desktop state does not change.
- Then no HTTP route administers remote access (R-P1-09).

#### Tailscale integration

**R-P1-06 Ptah detects the Tailscale CLI and classifies its state.** (`user-requested`)

- Given macOS, Windows, or Linux, when Ptah checks Tailscale, then it looks for the CLI on
  `PATH` and in the standard install locations of that OS, and runs only the read commands
  of SEC-15 with a 5-second timeout each.
- Then the result is one of: `not-installed`, `not-running` (daemon failure or backend
  `Stopped`), `logged-out` (backend `NeedsLogin`), `needs-machine-auth` (backend
  `NeedsMachineAuth`), `permission-denied` (Linux: user is not the Tailscale operator.
  Windows or macOS: the CLI needs elevation. Also: `tailscale serve status --json` fails
  with a permission error), `https-disabled` (tailnet HTTPS certificates off or admin
  consent needed), `version-too-old`, `unknown` (timeout or malformed output), `ready`.
  Backend states come from `tailscale status --json`. They do not prove `serve`
  permission or route ownership (`research-report.md` section 8), so `ready` also needs a
  successful `serve status --json` read.
- Given the CLI is older than 1.52 (the release that changed the `tailscale serve`
  syntax, `research-report.md` section 8), then the state is `version-too-old`.
  Architecture confirms the exact minimum.
- Given state `permission-denied`, then Ptah never runs `sudo`, an elevated shell, or
  `tailscale set --operator` itself. It shows the command for the user to run.
- Given `tailscale status --json` is readable, then Ptah reads the machine DNS name from
  `Self.DNSName` (trailing dot removed, lowercase) for the tailnet origin (SEC-02).

**R-P1-28 Preflight runs before the host serves data.** (`lane-proposed`, D-28)

- Given PA enables remote access, or Ptah starts with remote access on, then Ptah runs
  these steps in order and binds the listener only after step 3:
  1. Root check (SEC-21), device store read check (R-P1-30), and pending sign-out marker
     (R-P1-03). A marker runs the sign-out here. The steps after it run only when that
     sign-out is saved.
  2. Tailscale classification (R-P1-06).
  3. If `serve status --json` is readable: inspect every handler. A Funnel on Ptah's
     tailnet port, or on any handler whose target is the local port, blocks the start
     (state `blocked`, SEC-14). A foreign handler, a foreign path, or a TCP forwarder on
     Ptah's tailnet port is a conflict (loopback only) and a loss of trust that bumps the
     credential epoch (R-P1-34). A handler that exactly equals Ptah's ownership record is
     reused after the exclusivity check of R-P1-34. A foreign tailnet-only handler that
     targets the local port is a manual mapping (R-P1-29), not owned by Ptah. A changed
     credential origin (new `Self.DNSName` or tailnet port) bumps the epoch (R-P1-34).
  4. Bind `127.0.0.1:<localPort>`.
  5. Apply and verify Ptah's mapping (R-P1-07), and pass the exclusivity check of
     R-P1-34, before the managed origin enters the allowlist.
- Then the status is one of: `stopped`, `checking`, `local-only` (listening, tailnet not
  verified), `tailnet-available` (mapping verified), `exposure-unresolved`, `blocked`
  (Funnel, root, or unreadable store). The desktop text separates "Running on this
  computer only" from "Available on your tailnet".
- Given a timeout, malformed JSON, or a permission error in step 3, then Ptah applies and
  removes nothing, the state is `local-only`, and the desktop shows the manual steps.
- Given remote access is on, then Ptah repeats step 3 every 60 seconds (NFR-04). A new
  Funnel stops the listener at once (all sockets close with "disabled"). A changed or
  replaced Ptah mapping sets `exposure-unresolved` and bumps the credential epoch. A new
  foreign path handler or TCP forwarder on Ptah's tailnet port bumps the epoch, closes
  all remote sockets, and stops the tailnet path (R-P1-34, SEC-24).

**R-P1-07 Ptah owns, applies, and removes only its own `serve` mapping.** (`user-requested`, D-08, D-28)

- Given step 5 of R-P1-28 and a free tailnet port, then Ptah first saves an ownership
  record (tailnet port, path `/`, target `http://127.0.0.1:<localPort>`, CLI path, state
  `applying`, generation). Then it runs one HTTPS `serve` add for that port, without a
  shell, and reads `serve status --json` again.
- Then Ptah sets the record to `applied` and the status to `tailnet-available` only when
  the live port has exactly one handler, at `/`, with that target, and no Funnel.
- Given any removal (disable, quit, or crash cleanup), then Ptah reads `serve status
  --json` first and compares the live handler with the record. Only on an exact match
  does it run the `off` command with the original flags (`research-report.md` section 8,
  S2). Then it reads the status again, and clears the record only when the port has no
  handler.
- Given a mismatch (replaced or changed mapping) or an unknown status (timeout, malformed
  status, CLI error, or permission error), then Ptah does not run `off`, keeps the
  record, leaves every foreign route unchanged, and shows "Unresolved exposure: tailnet
  port <n> may still forward to this computer". The desktop then shows inspection and
  reconciliation steps only: the `tailscale serve status` command and a short guide to
  compare the handler on port <n> with the target `http://127.0.0.1:<localPort>`. It
  shows no `off` command and no copy action for one. On disable, the loopback listener
  stops in all cases.
- Given a removal offer, then Ptah or the desktop offers removal only in two cases:
  1. A Ptah mapping that a fresh status read shows unchanged against the ownership
     record. Ptah runs the `off` command itself.
  2. A manual mapping (R-P1-08, R-P1-29) after a recheck of its target. The recheck is a
     fresh status read by Ptah that shows one handler, at `/` of port <n>, with target
     `http://127.0.0.1:<localPort>`. When Ptah cannot read the status, PA runs the shown
     inspection command and confirms on the desktop that port <n> forwards only to that
     target. Only then does the desktop show the `off` command with a copy action. Ptah
     never runs `off` for a manual mapping.
- Then the desktop text and the log separate two results: "Removal failed" (Ptah ran
  `off`, and the command failed or the verify read still shows a handler) and "Removal
  skipped" (Ptah did not run `off`, with the reason "mapping changed" or "status
  unknown").
- Given an apply result that arrives after a disable or a newer enable (generation
  changed), then Ptah treats it as stale: it runs the verified removal for that mapping
  and does not show "Available on your tailnet".
- Given a normal quit, then the `will-quit` chain waits at most 5 seconds for the verified
  removal, then quits and keeps the record for the next start.
- Given Ptah starts with remote access off and a record exists (off-state cleanup), then
  Ptah runs only `tailscale version`, `tailscale serve status --json`, and, on an exact
  match, the `off` command and one verify read. Without a match, it keeps the record and
  shows the unresolved exposure on the desktop.
- Given any code path, then Ptah never runs `tailscale funnel` (SEC-14).
- Tests: crash recovery with a record in `applying` and in `applied` (remote access off:
  removed after match. On: reused after verify), a replaced mapping (no `off`,
  `exposure-unresolved`), an existing Funnel (start blocked), a late apply result after
  disable (verified removal, no "Available"), timeout and malformed status (no change),
  foreign routes on other ports and paths unchanged, and zero CLI calls when off with no
  record.
- Tests for removal offers: a replaced mapping and a failed status read each give no
  `off` call in the fake CLI log and no `off` command or copy action in the desktop view
  model. A manual mapping with a matching recheck (Ptah read, and PA confirmation without
  a readable status) shows the copy action. A manual mapping with a changed target shows
  none. A failed `off` call shows "Removal failed". A skipped call shows "Removal
  skipped".

**R-P1-08 Without a usable CLI, Ptah shows the manual steps.** (`user-requested`)

- Given state `not-installed`, `not-running`, `logged-out`, `needs-machine-auth`,
  `version-too-old`, `permission-denied`, `https-disabled`, or `unknown`, when remote
  access is on, then the loopback host still runs (state `local-only`), and the desktop
  shows in order:
  1. The reason and the fix step. For `not-installed` and `version-too-old`: "Install or
     update Tailscale to 1.52 or later" with the Tailscale download link, before any
     command that needs the new syntax.
  2. The exact `tailscale serve` command for Ptah's tailnet port and local port, with a
     copy button. The matching `off` command appears only after the recheck of R-P1-07.
  3. The tailnet address field with its exclusive-use confirmation (R-P1-29).
- Given the user runs the manual command, then Ptah does not record, claim, or remove
  that mapping. The desktop text says "To remove the mapping you added, check it first",
  with the recheck of R-P1-07.

**R-P1-29 Manual setup uses a desktop-confirmed tailnet origin.** (`lane-proposed`, D-29)

- Given state is not `ready`, then the desktop shows a "Tailnet address" field that takes
  the full origin `https://<dns-name>:<port>`. Ptah fills it with the expected value when
  `tailscale status --json` is readable (R-P1-06), and PA confirms it.
- Then Ptah accepts only `https`, a lowercase DNS name with at least two labels (letters,
  digits, hyphens), and a port in 1-65535. It refuses IP literals, paths, queries,
  user info, a trailing dot, and fragments. Ptah stores the origin in the canonical form
  of SEC-02: for port 443 the stored and shown origin omits the port
  (`https://<dns-name>`).
- Given PA confirms the address, then the desktop also asks for an explicit exclusive-use
  confirmation: "Port <port> on <dns-name> serves only Ptah. I will not serve other
  content there while devices are paired." Without that confirmation, the manual origin
  does not enter the allowlist, and Ptah creates no pairing code for it (R-P1-34).
- Given no confirmed origin and no `ready` state, then the Host and Origin allowlists hold
  only the loopback values (SEC-02, SEC-03). A tailnet request gets 403 and counts no
  pairing attempt. The desktop shows "Enter the tailnet address to allow remote browsers".
- Given PA changes or clears the confirmed origin, or withdraws the exclusive-use
  confirmation, then Ptah bumps the credential epoch (R-P1-34).
- Given a confirmed origin, then the desktop shows that tailnet URL as the URL to open on
  the other device, and labels the loopback URL "This computer only".
- Then the allowlist changes only by desktop confirmation or by a CLI status read. The
  host never learns an allowed Host or Origin from a request.
- Tests: CLI absent (no CLI call other than detection), confirm an origin and its
  exclusive use, then pair through a request with that Host and Origin (accepted), an
  origin without the exclusive-use confirmation (403, no code), a tailnet Host before
  confirmation (403, attempt counters unchanged), a port 443 origin with the port omitted
  in `Host` and `Origin` (accepted, SEC-02), the removal recheck of R-P1-07, and Ptah
  never runs `off` for a manual mapping.

**R-P1-34 Each credential origin stays exclusive to Ptah while credentials exist.** (`lane-proposed`, D-41, D-42)

- Terms:
  - A credential origin is an exact origin (scheme, host, and port, canonical per SEC-02)
    at which the host accepts pairing or device tokens: the managed tailnet origin
    `https://<Self.DNSName>:<tailnetPort>`, the confirmed manual origin (R-P1-29), and the
    loopback origins (D-16).
  - The device store holds a credential epoch (an integer). Each device record holds the
    epoch at its pairing. The host accepts a token only when the record epoch equals the
    current epoch (SEC-07).
  - A credential origin is exclusive when only Ptah's listener can answer requests there.
- Managed check: the managed origin is exclusive only when a fresh `serve status --json`
  read shows, for the exact `<dns-name>:<tailnetPort>`, one handler, at `/`, with target
  `http://127.0.0.1:<localPort>`, no other path handler, no TCP forwarder on that port,
  and no Funnel. Architecture maps these rules to the status JSON fields.
- Given Ptah-managed mode, then Ptah runs the managed check in the preflight of each enable
  and each start (R-P1-28), right before it creates a pairing code (R-P1-15), and every
  60 seconds while remote access is on. The managed origin is in the allowlist only after
  a passed check, and only while the last passed check is at most 180 seconds old. After
  that, new requests and upgrades at that origin get 403 until a check passes. An unknown
  result alone does not bump the epoch.
- Given manual mode, then the manual origin is in the allowlist only with the exclusive-use
  confirmation of R-P1-29. When the CLI can read the status, the managed check also runs
  for the manual origin, and a failed check is a loss of trust.
- Given a loss of trust, then Ptah bumps the epoch. These events are a loss of trust:
  1. A check finds a foreign handler, a foreign path, a TCP forwarder, or a changed Ptah
     handler at a tailnet credential origin: at a start, before pairing, or live.
  2. A credential origin changes or leaves the allowlist: a new `Self.DNSName`, a new
     tailnet port (R-P4-06, or a changed port constant after an update), or PA changes or
     clears the manual origin or withdraws its confirmation (R-P1-29).
  3. Remote access turns off: PA disables it (R-P1-02), or Ptah sets it off by itself
     (R-P1-04, R-P1-30). After that, Ptah no longer holds the tailnet port and cannot
     keep the origin exclusive (D-06). A normal quit is not a loss of trust, because the
     enabled state stays on and the next start runs the managed check (D-07).
  4. The local port is held by another process at a start or enable while an ownership
     record or a live Ptah mapping exists (R-P1-04).
  5. A pending sign-out marker runs (R-P1-03).
- Given an epoch bump, then it runs in the serialized store queue (R-P1-30) and is a
  sign-out of all devices: every remote socket that is still open closes with 4401
  `revoked` within 1 second, and every older token is refused, also after a restart and
  also for offline devices. On a disable, R-P1-02 closes the sockets with 4410 first.
  The active pairing code is discarded, except after a manual "Sign out all devices"
  (R-P1-19). The host serves the affected origin again, and creates a pairing code for
  it, only after the bump is saved. A failed save uses the fallback of R-P1-30. The desktop shows "Devices were signed out: <reason>"
  (foreign handler on port <n>, tailnet address changed, remote access turned off, or
  port <n> in use by another program).
- Given a device paired through a loopback origin, then the host revokes it when the
  listener stops, because another local program can bind the port while Ptah does not
  listen (T5, D-42).
- Residual trust (documented in R-P4-04 and D-10):
  1. Whoever controls the node's `serve` configuration (the Tailscale operator or an
     administrator of the host) controls the tailnet origin. Ptah trusts that person.
  2. A handler that is added and removed while Ptah does not run, or while every status
     read fails, is not detected.
  3. Between a live change and the next check (at most 60 seconds plus the check time), a
     token that the foreign handler read can be replayed.
  4. Script injection in the renderer can read the token (K7).
- Tests (fake CLI, fake timers, fake store). Each case ends with an old token over HTTP
  (RT-04) that gets 401 `revoked` and over WSS (RT-05) that gets 4401 `revoked`:
  1. Foreign path at startup: a foreign `/x` handler on Ptah's tailnet port at an
     automatic start. The epoch bump is saved before the bind, and the state is
     `local-only` with the conflict.
  2. Live replacement: Ptah's root handler is replaced while a socket is open. At the next
     check, the bump is saved and the socket closes with 4401 `revoked`.
  3. Reassignment after disable: disable (bump), a foreign mapping takes the port, the
     foreign mapping is removed, then enable. The preflight passes, and the old token is
     refused.
  4. Recovery: after cases 1 and 2, the conflict is removed and the next check passes. A
     new pairing works, and the old token stays refused.
  5. Manual origin: change or clear of a confirmed origin bumps the epoch.
  6. A new `Self.DNSName` between two starts bumps the epoch.
  7. Local port held by another process at a start with an ownership record: bump.
  8. A failed or unknown check right before pairing: no code.
  9. A last passed check older than 180 seconds: a new upgrade at the managed origin gets
     403. An open socket stays open.
  10. A loopback-paired device is refused after the listener stops and starts again.
  11. Bump save failure: the fallback of R-P1-30 and the marker rules of R-P1-03 apply.

#### Browser host

**R-P1-09 One route table defines every HTTP route.** (`lane-proposed`, D-26)

| Route | Method | Path | Device token | Host check | Origin rule | Refusal |
| --- | --- | --- | --- | --- | --- | --- |
| RT-01 | GET, HEAD | `/`, renderer static files (`<appDir>/renderer/**`), the bridge script | Not required. The files hold no secrets and no user data | Required | If present, must match | 403 (Host or Origin), 404 (no file) |
| RT-02 | GET, HEAD | `/pair` and its static files | Not required | Required | If present, must match | 403, 404 |
| RT-03 | POST | `/api/pair` | Not required. The body holds the pairing code | Required | Required, exact canonical match, origin authority equal to the canonical `Host` (SEC-02) | 403 before body parse and before any attempt count. 415 if not `application/json`. 413 over 4 KiB |
| RT-04 | GET | `/api/session` (token check) | Required, only as `Authorization: Bearer` | Required | If present, must match | 401 with `{ "reason": "expired" \| "revoked" \| "invalid" }` |
| RT-05 | GET with Upgrade | `/ws` | Required in the first frame (`auth`) within 5 seconds | Required | Required, exact canonical match, origin authority equal to the canonical `Host` (SEC-02) | 403 on upgrade (Host or Origin). After upgrade: close 4401 with a reason |
| RT-06 | A method that the row of a known path does not list, including OPTIONS | A known path: `/api/pair`, `/api/session`, `/ws`, `/pair`, or an existing static file | - | Required | - | 405, no CORS headers |
| RT-07 | any, including OPTIONS | An unknown path: not an API path and not an existing static file | - | Required | - | 404 |

- Given any request, then the host applies the rules in this order: (1) the Host check
  (403), (2) the path lookup: an unknown path gets 404 for every method (RT-07), (3) the
  method check for a known path: a method that its row does not list gets 405 (RT-06),
  (4) the Origin rule of the row (403), (5) the other checks of the row. Examples: `POST`
  to a missing path gets 404, `GET /api/pair` gets 405, `POST /` gets 405, and `OPTIONS`
  on a missing path gets 404.
- Given any route or upgrade with a `Host` that is not in the allowlist, then the host
  answers 403 before any other work.
- Given RT-03 or RT-05 with a missing, `null`, foreign, or mismatched `Origin`, then the
  host answers 403, and the pairing attempt counters do not change.
- Given GET or HEAD on any route, then no state changes. No HTTP route administers remote
  access.
- Given any response, then it has no `Set-Cookie` header. The host ignores `Cookie`
  headers and URL query values for authentication.
- Given RT-01 `GET /`, then every caller gets the same renderer HTML (R-P1-33). The server
  never redirects by authentication state. The bridge decides: no stored token -> `/pair`.
  Token refused -> delete it -> `/pair?reason=<reason>`.
- Given RT-01, then the host serves the renderer build that the Electron window loads
  (`<appDir>/renderer/index.html`, `apps/ptah-electron/src/windows/child-window-registry.ts:82`),
  mounted at `/` so the relative asset paths that `copy-renderer.js` writes (base `./`)
  resolve (`research-report.md` section 6). SEC-17 and SEC-18 apply.
- Tests: an initial-visit integration test runs `GET /` -> `GET /pair` -> `POST
  /api/pair` (valid Origin and code) -> WSS upgrade with Origin -> `auth` frame ->
  `auth:ok` with the startup config -> first `rpc:call` -> `rpc:response`. A sweep over
  all routes and methods asserts the refusal column and the order above, including `POST`
  to a missing path (404) and `GET` on the POST-only path `/api/pair` (405), and no
  `Set-Cookie` or `Access-Control-Allow-*` header in any response.

**R-P1-33 The browser content policy is compatible with the renderer.** (`lane-proposed`, D-30)

- Given the renderer HTML on RT-01, then the meta policy that `copy-renderer.js:157-171`
  writes stays the only resource policy. It allows `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' https: data: blob:`, `font-src 'self' data:`, `media-src 'self' blob:`,
  `worker-src 'self' blob:`, and `connect-src 'self'`.
- Then the HTTP header policy for that HTML adds only `frame-ancestors 'none'`,
  `object-src 'none'`, and `base-uri 'self'`. It never adds `default-src` or another
  resource directive, because the browser enforces each policy separately and a header
  cannot relax a meta policy (MDN, "multiple content security policies").
- Given an engine in which `connect-src 'self'` does not allow the same-origin `wss:` URL,
  then the host serves a browser variant of the meta policy with the explicit
  `wss://<origin>` added. The Electron file stays unchanged.
- Given the pairing page on RT-02, then its header policy is complete: `default-src
  'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self';
  form-action 'none'; frame-ancestors 'none'; base-uri 'none'`.
- Given production headers, then a functional check on Chromium, Firefox, and WebKit
  (iOS Safari on the second device) shows: bootstrap, styled chat, one lazy chunk, and the
  WSS connection, with zero CSP violations in the console. An engine without a check is
  reported as unverified for that engine.
- Then Electron loading (`loadFile`) and the `copy-renderer.js` output do not change, or
  a change is checked in Electron.

**R-P1-10 A browser bridge gives the renderer the preload API shape.** (`lane-proposed`, D-01, D-02)

- Given the renderer loads in a browser, when Angular bootstraps, then these globals
  already exist: `window.vscode` (`postMessage`, `getState`, `setState`),
  `window.ptahConfig`, and `window.ptahClipboard`.
- Then `window.ptahConfig.isElectron` is `true` (208 `isElectron` reads in 76 non-test
  files under `libs/frontend` choose the Electron paths), and a new field marks the
  client as remote (name chosen by architecture, for example `isRemoteClient: true`).
  `panelId` differs from `electron-main`.
- Then `window.ptahConfig` and the first `getState` result are available synchronously
  when Angular bootstraps (a WebSocket cannot answer synchronously,
  `research-report.md` section 9). The bridge loads the Angular bundle only after the
  host accepts the token and sends the config, or architecture picks an equal method.
- Then the bridge is the only code that reads or deletes the stored device token. The
  pairing page is the only code that writes it.
- Then host pushes reach the renderer as `message` events with an empty origin, the same
  as `preload.ts:69-71`, so the boot shell filter still works.
- Then `ptahClipboard` uses the browser Clipboard API. `ptahDiag` is not defined.
- Then the Electron preload file and the VS Code webview path do not change.

**R-P1-11 The WebSocket carries the existing RPC envelope.** (`lane-proposed`)

- Given a new socket, then its first frame must be `{ type: 'auth', token }` within 5
  seconds. Any other first frame, or no frame, closes the socket with 4401 (reason
  `auth-required` or `auth-timeout`). The host answers a valid token with `{ type:
  'auth:ok', deviceId, expiresAt, config }`.
- Given an authenticated socket, when the browser sends
  `{ type: 'rpc:call', payload: { method, params, correlationId } }`, then the host
  dispatches it through the same `RpcHandler.handleMessage` path as the IPC bridge and
  answers `{ type: 'rpc:response', correlationId, success, data, error, errorCode }` on
  that socket only.
- Given a remote fire-and-forget message, then the host accepts only:
  `SDK_PERMISSION_RESPONSE`, `SDK_PERMISSION_CLOSE`, `ASK_USER_QUESTION_RESPONSE`, and
  `AGENT_MONITOR_PERMISSION_RESPONSE`, with the same schema checks as
  `ipc-bridge.ts:688-860` (permission 695-801, question 803-830, agent monitor 832-860).
  Any other type is refused and logged without its payload. This includes the setup
  wizard messages that reload the desktop window and `setup-wizard:open-agents-folder`,
  which is a message type, not an RPC
  (`libs/shared/src/lib/types/messages/message-constants.ts:243`).
- Given a frame that is not valid JSON or has no usable shape, then the host closes that
  socket with 4400.
- Close codes (one constants module, NFR-10. Architecture may renumber). A close with a
  code from this table has precedence: the bridge runs the row action, also when the
  close arrives before `auth:ok`, and does not call `GET /api/session` first (R-P1-24):

| Code | Meaning | Bridge action (R-P1-24) |
| --- | --- | --- |
| 4400 | Protocol error | Reload once, then show an error overlay |
| 4401 | Unauthorized. Reason `expired`, `revoked`, `invalid`, `auth-required`, `auth-timeout` | Delete the token (except for `auth-timeout`), show `/pair?reason=<reason>` |
| 4408 | Slow client (backlog over the limit) | Reconnect with backoff |
| 4410 | Remote access disabled, Funnel found, or app quit | Show "Remote access is off on the desktop" with Retry. No automatic retry |
| 4429 | Too many connections | Show "Too many open Ptah tabs for this device" with Retry |
| 1009 | Message too big | Show "Message too large", reload once |

**R-P1-12 Chat pushes reach every remote socket.** (`lane-proposed`, D-12)

- Given one or more authenticated remote sockets, when the host pushes a message through
  `IpcBridge.sendToRenderer`, then each remote socket receives it in the same order as the
  desktop window, including batched stream events. Desktop-only pushes (R-P1-31) are the
  exception.
- Then desktop delivery, its return value, and its batching behavior do not change.
- Then P1 mirrors only pushes that pass through `IpcBridge.sendToRenderer`. Direct
  `webContents.send` calls (for example `workspace-restore.ts:172,187`,
  `application-menu.ts:197,283`, child-window pushes) are listed by architecture and
  either routed through the bridge in P1 or left to P3 with a reason
  (`research-report.md` section 1).
- Given a send to a remote socket whose queued bytes (`bufferedAmount`, without the
  current message) are over 8 MiB, then the host closes that socket with 4408 instead of
  the send. A single large message on an empty queue is always sent. The desktop window
  is not blocked.
- Tests: a 20 MiB reply to an idle socket arrives. Continuous pushes to a socket that does
  not read close it at the limit. `sendToRenderer` returns at once in both cases.

**R-P1-31 Remote access data goes only to the desktop window.** (`lane-proposed`, D-32)

- Given pushes about remote access (status, Tailscale state, pairing code and countdown,
  "New device paired" toast, device counts, pairing pause, exposure warnings), then the
  host sends them through a desktop-only path. The remote mirror never forwards them,
  also not inside a `batch` envelope.
- Given a remote client, then no RPC or push gives it the remote access status, device
  labels or counts, the pairing code, or the tailnet configuration.
- Given a remote client opens Settings > Advanced, then it shows only the static text
  "Manage remote access on the desktop", with no state, labels, or counts.
- Tests: with the desktop window and two remote sockets, a chat push reaches both sockets.
  Admin pushes, sent alone and inside a batch, reach the desktop and neither socket.

**R-P1-13 Remote webview state stays separate from desktop state.** (`lane-proposed`)

- Given a remote client, when the renderer calls `getState` / `setState`, then the bridge
  reads and writes browser storage for that origin, synchronously, under keys separate
  from the token key. The state data never holds the token.
- Then no remote action writes the desktop's webview state (`set-state`,
  `ipc-bridge.ts:933`).

**R-P1-14 The remote client gets its startup config only after authentication.** (`lane-proposed`)

- Given a valid token, when the bridge authenticates, then the host sends the startup
  config (workspace root and name, platform, initial view) in the `auth:ok` frame, before
  Angular bootstraps. The `auth:ok` frame is the single P1 contract for the startup
  config. P1 has no HTTP route for it (R-P1-09).
- Then the frame holds no tokens, keys, or file contents. Static files (RT-01) hold no
  config.
- Tests: the initial-visit test of R-P1-09 asserts the config in `auth:ok`. The route
  sweep asserts that no other route returns it.

#### Pairing and device tokens

**R-P1-15 The desktop creates a short-lived pairing code.** (`user-requested`)

- Given remote access is on, when PA selects "Pair a device", then the desktop shows a
  code in the `XXXX-XXXX` Crockford base32 format of
  `libs/worker-protocol/src/lib/pairing-code.ts` (40 random bits), a countdown, the
  tailnet URL (or the loopback URL plus the manual steps), and a cancel action. The code
  goes only through the desktop-only path (R-P1-31).
- Given the panel shows a tailnet URL, then Ptah creates the code only after the
  exclusivity check of R-P1-34 passed for that origin (a fresh managed check, or the
  manual exclusive-use confirmation). Otherwise the desktop shows the conflict and no
  code.
- Then the code lifetime is 300 seconds by default (allowed range 60-900 seconds), only
  one code is active at a time, and a new code replaces the old code.
- Given the countdown reaches zero, PA cancels, remote access turns off, or Ptah restarts,
  then the code is invalid at once. Codes exist in memory only.

**R-P1-16 The browser pairing page trades a code for a device token.** (`user-requested`, D-14)

- Given a browser with no stored token, when it opens the tailnet URL, then the bridge
  opens `/pair` with a code field and an optional device name field. The page works at a
  360 px viewport width. A `reason` query value shows "Session expired", "Signed out from
  the desktop", or "This device is not paired".
- Given a correct, unexpired code, when PB submits, then the page sends `POST /api/pair`
  (RT-03) with JSON `{ code, label? }`. The host answers 200 with `{ token, deviceId,
  expiresAt }` and `Cache-Control: no-store` (after R-P1-30). The page saves the token in
  the origin storage and navigates to `/`.
- Given a wrong, expired, or used code, when PB submits, then the page shows one generic
  message ("Code not accepted. Ask for a new code on the desktop.") and the response does
  not tell which check failed.
- Given the pairing pause (SEC-06), then the page shows "Pairing is paused. Try again
  later." and the desktop shows the pause with "Resume pairing".
- Given the browser blocks site storage, then the page shows "This browser blocks site
  storage. Allow it for this address to pair." and does not submit the code.

**R-P1-17 Device records hold metadata only.** (`user-requested`)

- Given a successful pairing, then the host stores: device id, label (typed name, or a
  label derived from the user agent), created time, last-seen time, absolute expiry,
  revoked time, the token hash, the credential epoch at pairing (R-P1-34), and the
  pairing origin kind (`tailnet` or `loopback`). It never stores the raw token (SEC-07).
- Then the device count and labels are readable only from the desktop window (R-P1-31).

**R-P1-18 Every request and socket is authenticated, and live sockets obey expiry.** (`user-requested`, D-27)

- Given RT-04 or RT-05, then the host checks `Host` and `Origin` per the route table, then
  the token, before any other work. The host accepts the token only from the `auth` frame
  or the `Authorization: Bearer` header.
- Activity: each authenticated client `rpc:call` and each accepted fire-and-forget message
  counts as use of the device. WebSocket ping and pong, the `auth` frame, and `/api/session`
  checks do not count. Idle time is per device, not per socket.
- Given a token past its absolute expiry (30 days after pairing) or its idle expiry (14
  days after the last activity), then the host refuses it with reason `expired` and marks
  the record expired.
- Given a live socket, then the host keeps its deadline = the earlier of the absolute
  expiry and the last device activity plus the idle lifetime. Within 1 second after the
  deadline, the host stops dispatch of messages from that socket, drops pending replies
  and pushes for it, and closes it with 4401 reason `expired`. A message that arrives
  after the deadline is not dispatched, even if the close is not complete. A host
  operation that already started (for example an agent turn) continues on the host. Only
  delivery to that socket stops.
- Given the desktop wakes from sleep, then the host evaluates all deadlines at once.
- Given a valid token, then the host keeps last-seen exact in memory and saves it at most
  once per minute per device.
- Tests (fake timers): expiry during a stream (events stop, socket closes with `expired`,
  a later `rpc:call` is not dispatched), idle expiry with only ping and pong traffic,
  activity on a second socket of the same device that extends the idle deadline, and
  absolute expiry that activity does not extend.

**R-P1-19 The desktop can sign out all devices.** (`user-requested`, D-05)

- Given one or more paired devices, when PA selects "Sign out all devices" and confirms,
  then the host bumps the credential epoch and marks every record revoked (R-P1-34),
  every remote socket closes with 4401 reason `revoked` within 1 second, and later
  requests with those tokens get 401 `revoked`.
- Then the desktop reports success only after the revocation is saved (R-P1-30).
- Given a device that is offline during the sign-out, when it reconnects, then its `auth`
  frame is refused with 4401 `revoked`, and the bridge deletes the token and shows the
  pairing page.
- Given Ptah restarts after a saved sign-out, then the old tokens stay refused.
- Given this action, then an active pairing code that no exchange consumed stays valid, so
  PA can pair again at once.

**R-P1-30 Pairing and the device store handle concurrency and storage failures.** (`lane-proposed`, D-33)

- Given the device store, then one serialized queue runs every store change: device
  create, sign-out (revoke all), epoch bump (R-P1-34), loopback device revoke, expiry
  mark, last-seen save, and store reset. Writes are atomic (temporary file, flush,
  rename).
- Given a pairing exchange, then the host runs: Host, Origin, type, and size checks ->
  pause check -> code compare and, in the same synchronous step, consume the code or
  count the failure (no `await` between them) -> token generation -> saved device record
  -> generation check -> response with the token. The host never returns a token before
  the record is saved.
- Given two concurrent submissions of the same correct code, then exactly one gets a
  token and the other gets the generic failure. Given N concurrent wrong submissions,
  then the failure counters grow by exactly N. After the fifth failure, the code is
  invalid, also for a correct submission queued after it.
- Given the record save fails, then the host answers 503 "Pairing failed. Ask for a new
  code.", returns no token, keeps the code consumed, and the desktop shows "Pairing
  failed: the device store cannot be written".
- Given a disable or a cancel after the code compare and before the response, then the
  host returns no token. If the record was saved, the queue marks it revoked.
- Given a sign-out during an exchange, then the sign-out runs after that exchange's save
  in the queue and revokes the new device too.
- Given an exchange, then its record keeps the epoch that the host read at the code
  compare. Given an epoch bump after the code compare and before the response, then the
  host returns no token, and the new record is invalid because its epoch is older.
- Given new codes, then the global failure counter (SEC-06) does not reset. Given the
  pause, then all exchanges are refused, also with a correct code, until the pause ends or
  PA selects "Resume pairing" on the desktop.
- Given an unreadable or corrupt store, then the host refuses every token (reason
  `invalid`), keeps the file unchanged, blocks pairing, and the desktop shows "Paired
  device data cannot be read" with the path. "Sign out all devices" replaces the store
  with an empty one after confirmation.
- Given the sign-out save fails (a manual sign-out or any epoch bump), then the host
  keeps an in-memory deny-all for the process life, closes all sockets, turns remote
  access off, and saves `enabled: false` with a pending sign-out marker in the remote
  access settings store (a different store). The desktop shows "Sign-out was not saved".
  At every enable and every automatic start, R-P1-03 runs the pending sign-out before the
  bind and clears the marker only after a saved sign-out. If both saves fail, the desktop
  shows a blocking error that names the store path and says that devices can work again
  after a restart.
- Tests: concurrent correct and wrong submissions, cancel and disable during an exchange,
  sign-out during an exchange, an epoch bump during an exchange (no token, record
  invalid), rotating codes across the global limit, unwritable store during pairing and
  during sign-out, corrupt store at start, and restart after a saved and after a failed
  sign-out (the marker cases of R-P1-03).

**R-P1-20 The desktop sees remote activity.** (`lane-proposed`)

- Given remote access is on, then the desktop shows the number of connected remote
  sockets and paired devices, and updates within 2 seconds of a change (desktop-only
  path, R-P1-31).
- Given a successful pairing, then the desktop shows a toast "New device paired: <label>".

#### Remote policy (interim, before the P2 registry)

**R-P1-21 A remote client cannot select yolo.** (`user-requested`, D-03, D-04, D-24)

- Permission-bearing fields: (a) the stored saved level `autopilot.permissionLevel`, (b)
  the effective saved default (`autopilot.enabled` true -> the stored level, false ->
  `ask`, `libs/backend/platform-core/src/file-settings-keys.ts:106-107`), (c) the live
  level of each session, and (d) each CLI lane default permission in the normalized form
  that `readCliLaneDefaults` resolves. In that form the legacy
  `agentOrchestration.codexSandboxMode` value `danger-full-access` resolves to `yolo`
  (`libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts:28-35,43-52`).
- Rule: given a remote request that can change any of these fields, then the host
  computes the normalized value of each field before and after the request, with the
  normalizers that the handler uses, before any write. If any field is `yolo` after and
  was not `yolo` before, the host refuses the whole request with `remote-yolo-forbidden`
  and writes nothing (no partial apply of a mixed patch).
- Then a field that the desktop already set to `yolo` and that stays `yolo` is not a
  selection. A remote prompt into a session that the desktop set to yolo is allowed
  (`decisions.md` D8). Lowering a level is accepted.
- Entry points that P1 covers:
  - `config:autopilot-toggle`
    (`libs/shared/src/lib/types/rpc/rpc-config.types.ts:52-65`). Scope: the saved default
    and the resolved live session (explicit id, `null` = no session, omitted = the most
    recently active session).
  - `settings:set` with key `autopilot.enabled`, `autopilot.permissionLevel`,
    `agentOrchestration.codexSandboxMode`, or `agentOrchestration.cliLaneDefaults`. All
    four are registered keys (`file-settings-keys.ts:106-107,112-113`) and are not in
    `SETTINGS_SET_DENIED_KEYS` (`settings-rpc.handlers.ts:86-89`).
  - `agent:setConfig` with `codexSandboxMode`, `cliLaneDefaults`, or both
    (`libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:914-936`),
    normalized as `validateCliLaneDefaultsPatch` does: legacy value first, then the patch
    (`cli-lane-defaults-config.ts:89-109`).
  - `settings:import` never reaches its handler from a remote client. R-P1-22 refuses it
    at dispatch with `host-only`, before any dialog or file read. No second error code.
- Interim rule for `agentOrchestration.codexAutoApprove` (`user-requested` goal G5,
  `lane-proposed` rule, D-43). The key is registered and defaults to `true`
  (`libs/backend/platform-core/src/file-settings-keys.ts:110,366`). `agent:getConfig`
  reads it and the settings migration copies it (`agent-rpc.handlers.ts:445,1888`). The
  `agent:setConfig` field is a deprecated no-op
  (`libs/shared/src/lib/types/rpc/rpc-agents.types.ts:753-754`). No evidence proves a
  yolo effect or its absence. Until architecture proves the key harmless, or adds it to
  the normalized check above, the host refuses every remote request that writes it or
  asks to set it: `settings:set` with this key, and `agent:setConfig` with a
  `codexAutoApprove` field (refused too, so the rule does not depend on the current
  no-op). The refusal uses `remote-forbidden`, covers the whole request, and writes
  nothing. The
  desktop keeps its current behavior. The open item is listed in section 12.
- Then the check and the write cannot race to a remote-introduced yolo. For example, the
  check runs inside the handler's serialized write path (`cli-lane-defaults-config.ts:111`).
  Architecture records the method.
- Tests (each case as a remote client and as the desktop, which keeps working as before):
  1. Toggle to yolo for a session at `ask`, for the saved default, and with an omitted
     session id: refused.
  2. `settings:set autopilot.permissionLevel yolo`, with autopilot on and off: refused.
  3. Saved-level reactivation: stored level `yolo` with autopilot off, then remote
     `settings:set autopilot.enabled true`: refused.
  4. `agent:setConfig codexSandboxMode danger-full-access`: refused.
     `workspace-write-network` from `danger-full-access`: accepted (lowering).
  5. `agent:setConfig cliLaneDefaults` with `permission: 'yolo'` for `codex` and for
     another CLI: refused.
  6. Mixed patch: a lowering legacy value plus a yolo lane default: refused, and neither
     key changes.
  7. `settings:set` of `agentOrchestration.codexSandboxMode` (`danger-full-access`) and of
     `agentOrchestration.cliLaneDefaults` (an object with a yolo row): refused.
  8. Desktop-set yolo stays: remote patch `{ codex: { network: 'deny' } }` on a yolo codex
     row: accepted, and the permission stays `yolo`.
  9. Remote prompt into a session that the desktop set to yolo: accepted (D8), tested
     apart from configuration changes.
  10. Remote `settings:import`: `host-only`, and spies show no dialog and no file read.
  11. Remote `settings:set agentOrchestration.codexAutoApprove` with `false` and with
      `true`: refused with `remote-forbidden`, and the stored value does not change.
      Remote `agent:setConfig` with `codexAutoApprove` plus `codexReasoningEffort`:
      refused whole, and the effort does not change. The desktop makes the same direct
      settings write and the same `agent:setConfig` call as before, with the same
      result.

**R-P1-22 Host-only RPCs with native effects are refused for remote clients.** (`lane-proposed`, D-13, D-25)

- Given a remote client, when it calls an RPC that opens a native dialog or window,
  opens the host's OS browser or file manager, or reloads, restarts, or quits the
  desktop app, then the remote dispatch gate refuses it with error code `host-only`
  before the handler runs, and the renderer shows the error. Methods with a verified
  native effect (`research-report.md` section 3, a lower bound):
  - Dialogs: `settings:export`, `settings:import` (its handler opens a dialog and then
    reads the file, `settings-rpc.handlers.ts:315-337`), `quality:export`,
    `enhancedPrompts:download`, `file:save-dialog`, `workspace:addFolder`, `file:pick`,
    and `file:pick-images` (both call `IFileDialog.openFiles`,
    `file-rpc.handlers.ts:157-160,202-205`).
  - OS shell: `artifacts:openLink`, `db:openBindingFolder`, the MCP directory external
    navigation.
  - Windows: `displayWindow:open`, `displayWindow:close`, `gitWindow:open`,
    `gitWindow:close`.
  - App lifecycle: `command:execute` (reload window, relaunch, quit).
- Then `setup-wizard:open-agents-folder` is handled by the fire-and-forget allowlist
  (R-P1-11), because it is a message type, not an RPC.
- Given the desktop window, then all of these methods work as before.
- Then P2 replaces this list with the capability registry (R-P2-01) and deletes it.

**R-P1-23 The existing IPC trust model does not change.** (`project-rule (CLAUDE.md "Electron first")`, `lane-proposed`)

- Given the IPC sender policy (`isTrustedIpcSender`, `ipc-bridge.ts:497-507`), then remote
  clients do not pass through it and never get the `main` role. Desktop-only IPC channels
  (`diag:cpu-profile`, clipboard handlers, `get-startup-config`) stay unreachable from a
  remote client.

**R-P1-32 A prompt answered on two clients has one effective decision.** (`lane-proposed`, D-31)

- Given one pending permission prompt or question, when the desktop and a remote client
  answer it at about the same time, then the host applies exactly one answer (the first
  to reach the main process) and ignores the later one with no second effect on the agent.
- Then the host log records, for each answer, only its source (desktop or device id) and
  the prompt ID, plus the winning source. It records no answer content: no decision
  text, no `reason`, no `modifiedInput`, and no question answer map, also not for the
  losing answer (SEC-16).
- Then the client whose answer lost shows the final state at the latest after a reload.
  Live closing on all clients is P3 (R-P3-05).
- Tests:
  1. Permission prompts: concurrent `allow` (remote) and `deny` (desktop) on the same id,
     for each permission path in `ipc-bridge.ts:695-801` and 832-860 (Codex ports,
     provider-session ports, permission prompt service, SDK handler, agent monitor):
     exactly one decision reaches the agent.
  2. Questions: two different valid answer maps for one question ID (the schema takes a
     string answer map, `ipc-bridge.ts:66-69,803-818`), for example `{ q1: 'A' }` from
     the desktop and `{ q1: 'B' }` from a remote client: exactly one map reaches the
     handler.
  3. Logs: the permission case sends a recognizable dummy `reason` and `modifiedInput`,
     and the question case sends recognizable dummy free text in both maps. The captured
     logs hold the source, the prompt ID, and the winner, and none of the dummy values,
     also not the values of the losing answer.

#### Connection behavior

**R-P1-24 The bridge reconnects, then reloads.** (`lane-proposed`, D-11, D-27)

- Close handling has a fixed precedence:
  1. A close with a code from the R-P1-11 table: the bridge runs that row action, also
     before `auth:ok`, and calls no session check. 4401, 4410, and 4429 never start an
     automatic retry. 4408 reconnects with backoff.
  2. Only an ambiguous failure starts the session check: a close with 1001, 1005, or
     1006, an upgrade that fails with no close code, or a close before `auth:ok` without
     a code from the table.
- Given a reconnect (4408 or an ambiguous failure), then the bridge shows a
  "Reconnecting" overlay.
- Given an ambiguous failure, then the bridge first calls `GET /api/session` (RT-04) with
  the bearer token:
  - 200: reconnect with exponential backoff (1 second start, 30 seconds maximum, with
    jitter). A 200 does not prove that the upgrade can pass: RT-04 accepts a request
    without `Origin`, and RT-05 does not. After 5 consecutive failed upgrades with a 200
    check, the bridge stops automatic retries and shows "Cannot open the live connection
    to Ptah" with Retry.
  - 401: act as for close 4401 with the returned reason.
  - 403: show "This address is not allowed by the desktop". No automatic retry.
  - Network error, 502, 503, or 504: retry with the same backoff.
- Given 10 minutes without a successful reconnect, then the bridge stops automatic
  retries and shows "Cannot reach Ptah on the desktop" with Retry.
- Given the first successful reconnect, then the bridge reloads the page (P1 only).
- Given RPCs in flight when the socket closes, then each one fails at once with a
  transport error, so no UI waits forever.
- Given close codes 4401, 4410, or 4429, then the bridge acts per the table in R-P1-11
  and does not retry automatically.
- Tests: offline revoke then reconnect (pairing page, token deleted), a pre-auth 4429
  with a valid token (no session check, no retry, overlay shown), an upgrade refused for
  a missing `Origin` (session check 200, then retries stop after 5 failed upgrades), an
  upgrade refused for a Host that is not allowed (session check 403, the 403 text, no
  retry), and a stopped listener (backoff, then the stop after 10 minutes).

**R-P1-25 The host limits connections and detects dead peers.** (`lane-proposed`)

- Given the limits (8 authenticated remote sockets in total, 4 per device, 4 sockets
  waiting for authentication), when a new socket goes over a limit, then the host closes
  it with 4429. The bridge does not retry it (R-P1-24).
- Then each socket is a separate client, also when one device has several sockets. P3
  gives each one its own client stream (R-P3-04).
- Given an open socket, then the host sends a ping every 30 seconds and terminates the
  socket when no pong arrives within 10 seconds.
- Tests: the limit boundary for each value (the last allowed socket opens, the next one
  closes with 4429).

#### P1 desktop and browser UI

**R-P1-26 Smallest P1 UI.** (`lane-proposed`, D-15. Design phase required, see section 9)

- Given Settings > Advanced (`libs/frontend/chat/src/lib/settings/settings.component.ts:187`),
  then a "Remote access (preview)" section shows: the on/off switch, the status line
  ("Running on this computer only" or "Available on your tailnet", Tailscale state,
  URL with copy), the manual steps and the tailnet address field with its exclusive-use
  confirmation when needed, warnings for unresolved exposure and Funnel with inspection
  steps, the removal recheck of R-P1-07, "Pair a device" with the code panel, "Resume
  pairing" during a pause, the connected and paired device counts, "Sign out all
  devices", the "Devices were signed out: <reason>" notice (R-P1-34), and the sign-out
  warning before the switch turns off (R-P1-02).
- Given a remote client opens Settings > Advanced, then it shows only the static text
  of R-P1-31.
- Given the browser, then the pairing page and the connection overlay exist as described
  in R-P1-16 and R-P1-24 (reconnecting, expired, revoked, not paired, disabled, address
  not allowed, too many tabs, cannot reach the desktop).

#### P1 verification

**R-P1-27 Focused tests and recorded evidence prove the security behavior.** (`project-rule (CLAUDE.md "STRICT: Verification commands")`, `project-rule (CLAUDE.md:77 "Run visual reviews and screenshots in Electron only")`, `lane-proposed`)

- Unit tests cover: loopback-only bind (`127.0.0.1`, `::1` refused), the route table
  sweep (R-P1-09), Host and Origin checks, pairing code lifetime and attempt limits,
  concurrency and storage failures (R-P1-30), token hash and timing-safe compare, live
  expiry (R-P1-18), revocation and its persistence (R-P1-19), the yolo matrix (R-P1-21),
  host-only refusal (R-P1-22), remote admin refusal (R-P1-05), desktop-only delivery
  (R-P1-31), one effective decision (R-P1-32), the fire-and-forget allowlist (R-P1-11),
  message limits (SEC-19), backlog rule (R-P1-12), the Tailscale argument builder (never
  `funnel`, no shell), preflight and mapping ownership (R-P1-28, R-P1-07), removal
  offers (R-P1-07), manual origin (R-P1-29), exclusive origin and credential epoch
  (R-P1-34), pending sign-out marker (R-P1-03), canonical Host and Origin with forwarded
  headers ignored (SEC-02, SEC-03), the `codexAutoApprove` refusal (R-P1-21 case 11),
  close precedence and bounded retries (R-P1-24), one effective answer with log content
  checks (R-P1-32), and redaction with dummy secrets (SEC-16).
- An integration test starts the host on a random loopback port and drives it with real
  HTTP and `ws` clients: the initial visit of R-P1-09, a push, sign-out, and the close
  codes.
- The second-service and same-origin tests of SEC-24 run automated at the host level
  (fake CLI) and manually on the tailnet.
- The second-device checklist of the P1 exit criteria is recorded in the PR test plan.
  Without it, P1 is reported "unverified on the tailnet". WebSocket support through
  `serve` is inferred from source only (`research-report.md` section 8).
- The CSP functional checks of R-P1-33 are recorded per engine.
- Visual review runs in Electron only: the desktop section in the Electron app, and the
  pairing page and overlay in an Electron window that loads the loopback URL (architecture
  provides the method). Browser checks on Chromium, Firefox, and WebKit are functional
  checks, not visual review.
- Lanes run only focused `npx jest`, `npx tsc --noEmit`, and `npx eslint` commands. The
  coordinator runs the inner loop. Pull-request CI is the full gate. No local build,
  serve, e2e, or package targets.

### 6.2 P2 - Host-only RPC capability registry and browser fallbacks

**R-P2-01 Every RPC method has a declared remote policy.** (`user-requested`)
Policies: `shared` (allowed), `host-only` (refused for remote), `remote-fallback`
(remote uses a browser alternative), `desktop-admin` (desktop window only). A method with
no policy is refused for remote clients (fail closed).

- Given the RPC method registry (534 entries in `libs/shared/src/lib/types/rpc.types.ts`,
  host gating in `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:619-645`,
  `research-report.md` section 3), when the test suite runs, then a completeness test
  fails if any registered method has no remote policy.

**R-P2-02 The registry replaces the P1 interim lists.** (`lane-proposed`)

- Given P2 merges, then the P1 host-only list (R-P1-22) and the ad hoc admin checks are
  deleted, and the registry enforces the same results in the remote dispatch path.

**R-P2-03 A permission evaluator holds the yolo ceiling.** (`user-requested`)
The yolo refusal (R-P1-21) moves into the registry as a remote permission ceiling of
`auto-edit`, in the same spirit as `permissionCeiling` in
`libs/shared/src/lib/types/rpc/machine-security-profile.ts:14`.

- Given a method whose params or written keys can change a permission-bearing field, then
  it declares a permission evaluator that applies the normalized transition rule of
  R-P1-21. A completeness test fails for such a method without an evaluator. An unknown
  case is refused for remote clients.
- Then all R-P1-21 test cases stay: both keys, the legacy field, mixed patches, saved-level
  reactivation, live and default toggles, legitimate lowering, desktop parity, and the
  separate D8 prompt case.

**R-P2-04 The renderer knows its capabilities.** (`lane-proposed`)

- Given a remote client, then the renderer reads a capability snapshot and disables or
  hides host-only actions with a short reason ("Available on the desktop only").
- Given a remote client, then the permission level picker shows "Full Auto (YOLO)" as
  disabled with the reason "Not available from a remote browser".

**R-P2-05 Browser fallbacks exist for common host features.** (`lane-proposed`)

- File and image attachment uses a browser file input and an authenticated upload instead
  of `file:pick` / `file:pick-images`. Limits: images 5 MiB each
  (`libs/shared/src/lib/utils/image-media-type.ts:26`), other files 25 MiB each, at most
  10 files and 50 MiB per message (proposed, architecture confirms). The host writes
  uploads to a per-device directory with owner-only permissions, never uses a browser
  path or file name as a host path, and deletes uploads after the message completes,
  after 1 hour unused, on device revoke, and at app start.
- Clipboard uses the browser Clipboard API.
- Artifacts: active artifact content runs in an opaque origin (a sandboxed frame without
  `allow-same-origin`, or a separate origin). It can never read the device token or call
  host routes with the device's authority. An artifact URL capability, if used, is
  per-artifact, read-only, single-use, valid at most 60 seconds, and is not the device
  token. Test: artifact script that tries to read the token and call `/api/session` fails.
- External links open in a new browser tab, not in the host's OS browser.
- Save and export flows use a browser download instead of `file:save-dialog`.
- Folder selection uses the list of known workspaces instead of a native folder dialog.
- Drag-and-drop of files sends file content (upload), not browser paths, because browser
  paths are not host paths (`workspace-rpc.handlers.ts:274`, `research-report.md`
  section 9).
- Voice input uses the browser's own microphone permission. It works only on the HTTPS
  tailnet URL (a secure context).

**R-P2-06 The chat essential path works at phone width.** (`lane-proposed`)

- Given a 390 px wide viewport, then PB can open a session, read messages, send a prompt,
  stop a turn, and answer permission prompts and questions without horizontal scrolling.
  A full mobile redesign of other views is out of scope.
- Then P2 records the cold-load time to the chat view on the second device. P2 sets a
  target only if the observed time is a problem (D-35).

### 6.3 P3 - Multi-client event fan-out and resync after reconnect

**R-P3-01 Clients are first-class.** (`user-requested`)
The host keeps a client registry: the desktop window and each remote socket, each with
a client id, a device id, and one client stream (R-P3-04). Two tabs of one device are
two clients with two streams.

**R-P3-02 Broadcast and targeted delivery.** (`user-requested`)

- Given a push that belongs to all clients, then every client receives it (desktop-only
  pushes of R-P1-31 stay desktop-only).
- Given a push that belongs to one client (a reply, or a UI event caused by that client),
  then only that client's stream receives it. A targeted event never reaches another
  client, also not another tab of the same device, in live delivery or in replay.
- Given pushes that assume one renderer (window reload after the setup wizard, menu
  navigation, boot progress), then they go to the desktop window only.

**R-P3-03 Backpressure protects the host.** (`lane-proposed`)

- Given a slow remote client, then its queue is bounded, host memory does not grow
  without limit, and the desktop window is never delayed. The client is resynced or
  closed.

**R-P3-04 Resync after reconnect without reload.** (`user-requested`)

- Given each client, then the host creates a client stream with a stream id (at least
  128 random bits, not derived from the device id or the token) and binds it to the
  authenticated device id (the stream owner). Each stream has its own sequence numbers.
  The replay buffer of a stream holds only the events for that stream (broadcast plus
  targeted to it). The cursor holds the host epoch (new at each host start, not the
  credential epoch of R-P1-34), the stream id, and the sequence number. The browser
  keeps the stream id per tab (for example in memory or
  `sessionStorage`), never in storage that other tabs share.
- Given a reconnect with a cursor, then the host resumes that stream only when all of
  these are true: the host epoch matches, the stream exists within the replay window,
  its owner equals the authenticated device, and no other live socket holds the stream.
  Then the host replays the missed events of that stream in order and attaches the new
  socket to it.
- Given any other case (unknown or expired stream, another owner, a stream that another
  live socket holds, or a missing or malformed stream id), then the host refuses the
  replay, creates a new stream, and sends an authorized snapshot: only data that the
  authenticated device may read, with no targeted events of any other stream.
- Given a gap larger than the replay window (architecture sets the event, byte, and time
  bounds), or a host restart (new epoch), then the host sends a state snapshot, and the
  client rebuilds without a page reload.
- Given live events during a replay, then the host holds them and sends them after the
  replay in sequence order, with no gap and no duplicate.
- Then the P1 reload-after-reconnect behavior (R-P1-24) is removed.
- Tests: no missing, duplicate, or foreign targeted events for: reconnect within the
  window, gap beyond the window, host restart, live events during replay, a cursor of
  another device, two tabs of one device with equal sequence numbers and different
  targeted events (each tab gets only its own), swapped cursors between two live tabs of
  one device (no resume, a snapshot for each tab, no foreign targeted event), and
  concurrent live targeted events for one tab while the other tab reconnects (they reach
  only their own tab).

**R-P3-05 Prompts stay consistent across clients.** (`lane-proposed`)

- Given a permission prompt or question shown on several clients, when one client answers,
  then the single effective decision of R-P1-32 applies, the prompt closes live on all
  other clients, and later answers for the same id are ignored without error.
- Then the other clients show which device (or the desktop) answered.

**R-P3-06 Concurrent input is safe.** (`lane-proposed`)

- Given two clients that send prompts to the same session, then the host handles them in
  the same order and queue rules as for one client, and both clients show the same
  result.

**R-P3-07 Active workspace and panel identity do not overwrite other clients.** (`lane-proposed`)

- Given a remote client that switches the active workspace or tab, then the desktop
  window and other clients keep their own view, or the shared behavior is explicit and
  shown in the UI (`workspace-rpc.handlers.ts:374-446`, `research-report.md` section 9).
- Then P1 documents the interim behavior: the active workspace is host-global, so a
  remote switch also switches the desktop.

### 6.4 P4 - Remote access settings page and user docs

**R-P4-01 A "Remote access" settings tab.** (`user-requested`)
A new Settings tab shows: the switch and status, the tailnet URL with copy (and a QR code,
SHOULD), the pairing panel, the paired-device list (label, paired, last seen, expires,
live connections), "Revoke" per device with confirm, "Revoke all", and advanced options
(R-P4-06).

- Given PA revokes one device, then only that device's sockets close (within 1 second)
  with 4401 `revoked`, and other devices stay connected.
- Then later `/api/session` calls and WSS `auth` frames with the revoked token are refused,
  also after an app restart, while another device keeps working (test).

**R-P4-02 The P1 section moves, not duplicates.** (`lane-proposed`)

- Given P4 merges, then the P1 "Remote access (preview)" section in Advanced is deleted,
  and Advanced links to the new tab.

**R-P4-03 Each Tailscale state has a fix path.** (`lane-proposed`)

- Given each state from R-P1-06 and R-P1-28 and each conflict from R-P1-04 / R-P1-07, then
  the tab shows a reason, the next step, and a docs link.

**R-P4-04 User docs in `apps/ptah-docs`.** (`user-requested`)

- A new page (proposed: `apps/ptah-docs/src/content/docs/workspace/remote-browser-access.md`)
  covers: requirements (Tailscale, MagicDNS, HTTPS certificates), enable, pair, use from a
  phone, revoke, disable, security model (loopback, tailnet only, no funnel, codes and
  tokens are passwords, no yolo selection remotely), limits (host-only features), manual
  setup, and troubleshooting.
- The security model part states the residual trust of R-P1-34: the device token is a
  replayable bearer in the browser storage of the Ptah origin. The tailnet port must
  serve only Ptah while devices are paired. Whoever controls the node's `serve`
  configuration controls that origin. A disable or a detected foreign handler signs out
  all devices. Script injection risk is K7.
- Links are added from `workspace/remote-machines.md`, `chat/autopilot.md` (no yolo
  selection remotely), and the troubleshooting index.

**R-P4-05 Device activity is visible.** (`lane-proposed`, SHOULD)

- Given device events (paired, connected, disconnected, revoked, expired, refused yolo),
  then the tab shows the most recent events with time and device label.

**R-P4-06 Lifetime and port settings have bounds.** (`lane-proposed`, D-21, D-38)

- Given the advanced options, then: absolute lifetime 1-90 days (default 30), idle
  lifetime 1-30 days (default 14, at most the absolute lifetime), pairing code lifetime
  60-900 seconds (default 300). Values outside the bounds are refused.
- Given a shorter lifetime, then it applies to existing devices at once: the host
  evaluates live deadlines again, and sockets past the new deadline close with `expired`.
  Given a longer lifetime, then it applies only to devices paired after the change.
- Given port settings, then local and tailnet ports are in 1024-65535 and differ from
  each other. The local port differs from 41873 and 51820. The tailnet port is not 443.
  A change while enabled runs the verified removal of the old mapping (R-P1-07), restarts
  the host, applies the new mapping, and updates the Host and Origin allowlists.
- Given a tailnet port change, then Ptah bumps the credential epoch (R-P1-34), because
  the old origin is no longer held by Ptah. Before PA saves the change, the tab says
  "Changing the tailnet port signs out all paired devices".

---

## 7. Security requirements

All SEC items apply from P1 unless the item names a later phase.

- **SEC-01 Loopback bind only.** The listener binds the literal `127.0.0.1`. Code refuses
  every other host value at start, including `::1`. This differs from
  `worker-server.ts:30-33`, which also allows `::1`. A test asserts the bound address.
  (`user-requested`)
- **SEC-02 Host header allowlist (DNS rebinding).** On every route and upgrade, the host
  accepts a request only when the canonical `Host` authority exactly equals one allowed
  authority: `127.0.0.1:<localPort>`, `localhost:<localPort>`, or the tailnet authority
  `<dns-name>:<port>` of an allowed credential origin (R-P1-34). The tailnet authority
  comes only from `tailscale status --json` (with Ptah's tailnet port) or from the
  desktop-confirmed origin (R-P1-29). It is never learned from a request. Any other value
  gets 403 before authentication. (`lane-proposed`)
  - No forwarded-header trust in P1: the host never reads `Forwarded`,
    `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-For`, or `Tailscale-*` headers
    for the Host or Origin check.
  - User decision 2026-12-14 (P2-Q1): forwarded and identity headers may be read to
    REFUSE the loopback class; they still never grant or select an authority. A request
    whose `Host` resolves to the loopback authority is refused when it also carries
    `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, or any
    `Tailscale-User-*` header. See D-44 and `TASK_2026_2466_f5f4` `decisions.md`.
  - Canonical comparison: the host name is lowercased. Userinfo, a trailing dot, an empty
    or non-numeric port, and an IP literal other than `127.0.0.1` are refused. An absent
    port takes the scheme default (443 for `https`, 80 for `http`). The `Host` header has
    no scheme, so it takes the scheme of the allowed entry it is compared with. Two
    authorities match only when the host name and the port are equal in canonical form.
    Example: a manual origin `https://ptah.example.ts.net` (port 443, which the browser
    omits) matches `Host: ptah.example.ts.net`, `Host: ptah.example.ts.net:443`, and
    `Origin: https://ptah.example.ts.net`.
  - Architecture confirms by test which `Host` value `tailscale serve` forwards. If
    `serve` rewrites `Host` to the backend authority, then P1 does not offer the tailnet
    path: the state stays `local-only` with the reason "Tailnet path unavailable:
    Tailscale changes the Host header", and the requirement returns to requirements review
    until a trusted external-authority check is specified. An `Origin` match never
    replaces the Host check.
  - Tests: preserved tailnet `Host` with tailnet `Origin` (accepted), rewritten `Host`
    (`127.0.0.1:<localPort>`) with tailnet `Origin` on RT-03 and RT-05 (403), loopback
    `Host` with `X-Forwarded-Host` set to the tailnet authority (403), direct loopback
    `Host` and `Origin` (accepted), foreign `Origin` (403), and a manual port 443 origin
    with the port omitted and with `:443` in `Host` (accepted).
- **SEC-03 Origin check (CSRF and cross-site WebSocket hijack).** RT-03 (pairing POST) and
  RT-05 (upgrade) require an `Origin` whose canonical form exactly equals an allowed
  origin (`https://<dns-name>:<port>`, or `https://<dns-name>` for port 443,
  `http://127.0.0.1:<localPort>`, `http://localhost:<localPort>`) and whose canonical
  authority equals the canonical `Host` (SEC-02). A missing, `null`, foreign, or
  mismatched `Origin` gets 403 before any body parse, attempt count, or token check. On
  GET and HEAD routes, an `Origin`, if present, must match. (`lane-proposed`)
- **SEC-04 No CORS.** The host never sends `Access-Control-Allow-*` headers. It answers
  OPTIONS on a known path with 405 and on an unknown path with 404 (RT-06, RT-07).
  (`lane-proposed`)
- **SEC-05 Pairing code.** 40 bits from a CSPRNG, `XXXX-XXXX` format, default lifetime 300
  seconds (60-900), single use, one active code, memory only. The host keeps only a salted
  hash and compares with a timing-safe compare that also runs when no code is active
  (prior art: `libs/backend/worker-runtime/src/lib/pairing-window.ts:102-114`). Compare
  and consume happen in one synchronous step (R-P1-30). Codes are passwords: the desktop
  shows them only on PA's request, only in the desktop window. (`user-requested`)
- **SEC-06 Pairing rate limits.** A code is invalid after 5 failed attempts. Across all
  codes, 10 failed attempts within 10 minutes pause pairing for 10 minutes. New codes do
  not reset this counter. The pause refuses correct codes too. The desktop shows the pause
  and can resume pairing. Requests refused by Host or Origin checks do not count. The
  exchange body is at most 4 KiB. Failure replies are uniform. Per-IP limits are not
  used, because all traffic arrives from loopback through `tailscale serve`.
  (`user-requested`, `lane-proposed` for the numbers)
- **SEC-07 Device token at rest.** The token secret has at least 256 bits from a CSPRNG and
  a public id prefix (prior art: `ptw1.<id>.<secret>` in
  `libs/backend/worker-runtime/src/lib/token-store.ts:60-99`). The host stores only a
  SHA-256 hash of the secret, in a store readable only by the owner (mode 0600 on POSIX,
  per-user profile on Windows) or in encrypted storage. Writes are atomic and serialized.
  An unreadable or corrupt store fails closed (R-P1-30). Comparison is timing-safe and
  runs against a dummy hash for an unknown id. A token authenticates only when its record
  is not revoked, not expired, and holds the current credential epoch (R-P1-34). No RPC
  returns token hashes. (`user-requested`)
- **SEC-08 Device token in the browser (origin-scoped storage of a replayable bearer).**
  The browser keeps the token only in the storage of the exact Ptah origin (scheme, host,
  and port). Only the pairing page (write) and the bridge (read, delete) access it. It
  travels only in the pairing response body, the WebSocket `auth` frame, and the
  `Authorization: Bearer` header of same-origin requests. It never appears in a URL, a
  cookie, a WebSocket subprotocol, a log, or the renderer's `getState` / `setState` data.
  The host never sets a cookie and ignores cookies and query values for authentication.
  The token is not bound to its issuer or to the device: any party that reads it can
  replay it until expiry, sign-out, or an epoch bump. The exclusive-origin rule (R-P1-34)
  limits who can read it. The residual trust of R-P1-34 and K7 remain. (`lane-proposed`,
  D-10)
- **SEC-09 Expiry.** Absolute expiry 30 days after pairing. Idle expiry 14 days after the
  last device activity (R-P1-18 defines activity, ping and pong do not count). The host
  enforces both deadlines on live sockets within 1 second. Expired tokens fail
  authentication and their records are marked expired. (`user-requested`, `lane-proposed`
  for the numbers)
- **SEC-10 Revocation is immediate and durable.** A sign-out (P1: all devices) closes live
  sockets within 1 second with 4401 `revoked`, stops dispatch from them, drops replies
  still in flight for them, and makes later requests fail with 401 `revoked`. Success is
  reported only after the revocation is saved. The revocation holds after a restart and
  for devices that were offline. A failed save fails closed (R-P1-30). A pending sign-out
  marker blocks every enable and automatic start until the sign-out is saved, and Ptah
  clears the marker only after that save (R-P1-03). (`user-requested`)
- **SEC-11 Disable and quit.** Disable and normal quit close all sockets, stop the
  listener, discard the pairing code, and run the verified removal of Ptah's own `serve`
  mapping. Disable also bumps the credential epoch, which signs out all devices
  (R-P1-34). A normal quit keeps device tokens, and the next start checks the origin
  before it accepts them. Startup cleans up a mapping left by a crash only on an exact
  match with the ownership record. Stale CLI results never leave a mapping in place
  silently (R-P1-07). (`user-requested`, `lane-proposed` for the epoch bump)
- **SEC-12 No yolo selection from a remote client.** Enforced on the host, never only in
  the UI, on the normalized transition of every permission-bearing field, for all entry
  points (R-P1-21, then R-P2-03). A whole request is refused, with no partial write.
  Until architecture proves `agentOrchestration.codexAutoApprove` harmless, every remote
  write of that key is refused with `remote-forbidden` (R-P1-21, section 12). Refusals
  are logged with the method name and device id only. (`user-requested`)
- **SEC-13 Remote clients cannot administer or observe remote access.** Enable, disable,
  pairing codes, pause and resume, device lists, revoke, tailnet address, ports, and
  token lifetimes are desktop-only (R-P1-05). Their pushes use the desktop-only path
  (R-P1-31). No HTTP route administers remote access. A remote client can never create a
  pairing code, so a stolen token cannot add devices. (`lane-proposed`)
- **SEC-14 Never funnel.** No code path builds a `tailscale funnel` command, including
  `funnel ... off`. A unit test asserts that the argument builder never emits `funnel`.
  If the live `serve` status shows Funnel on Ptah's tailnet port, or on any handler that
  targets the local port, Ptah does not start the listener, or stops it at once, and
  shows a warning with the manual command for the user. (`user-requested`)
- **SEC-15 Safe CLI calls.** Ptah runs the Tailscale CLI with an argument array (no shell),
  a resolved absolute path, a timeout, and an output size limit, and parses JSON output
  defensively. The allowed commands are exactly: `tailscale version`, `tailscale status
  --json`, `tailscale serve status --json`, Ptah's own `serve` add for its tailnet port
  and local target, and the exact `off` form of that add. (`lane-proposed`)
- **SEC-16 No secrets in logs.** Logs, diagnostics, replay recordings
  (`apps/ptah-electron/src/replay/replay-recorder.ts`), CLI error text, and error replies
  never contain pairing codes, tokens, token hashes, `Authorization` values, `auth` frame
  content, `Cookie` or `Set-Cookie` values, or `Sec-WebSocket-Key`. Remote RPC logs hold
  the method name and device id, not params. Prompt answer logs hold only the source,
  the prompt ID, and the winner, never the decision text, `reason`, `modifiedInput`, or
  a question answer map, also not for a losing answer (R-P1-32). Tests feed recognizable
  dummy secrets through a failed pairing, a malformed request, a malformed `auth` frame,
  a fake CLI that echoes its arguments in an error, a diagnostics export, a replay
  recording, and two concurrent prompt answers, and assert that the dummy values appear
  in none of them. (`user-requested`)
- **SEC-17 HTTP security headers.** HTML responses carry the content policies of R-P1-33.
  Every response sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and
  `Referrer-Policy: no-referrer`. HTML, API, and pairing responses set `Cache-Control:
  no-store`. Hashed static assets may use private caching. (`lane-proposed`)
- **SEC-18 Static file safety.** The host serves only files inside the renderer directory
  and the pairing page directory, after path normalization, with the methods of the route
  table. It refuses traversal and symlinks that leave the directory. (`lane-proposed`)
- **SEC-19 Input limits.** Before authentication, the host accepts at most 4 KiB from a
  socket, all frames together, and closes it with 1009 when the limit is exceeded,
  without buffering more. After authentication, one inbound message (all fragments
  together, `ws` `maxPayload`) is at most 32 MiB, enough for several 5 MiB images in base64
  (`libs/shared/src/lib/utils/image-media-type.ts:26`). Architecture confirms the value
  against the largest legal chat payload. Over-limit messages close with 1009. Malformed
  frames close with 4400. Tests: a message at the limit passes, the limit plus one byte
  closes, a fragmented message over the limit closes, and a message with several
  attachments under the limit passes. (`lane-proposed`)
- **SEC-20 Behavior without Tailscale.** Without a usable CLI, the host stays on loopback
  only, Ptah shows the manual steps, and Ptah never widens the bind or opens another
  route. Tailnet requests are accepted only after the desktop confirms the tailnet origin
  (R-P1-29). (`user-requested`)
- **SEC-21 Refuse to run as root.** On macOS and Linux, Ptah refuses to enable remote
  access when the process runs as uid 0, and says why. (`lane-proposed`, t3code parity)
- **SEC-22 Tailnet identity headers are not trusted for authentication.**
  `Tailscale-User-*` headers can be forged by a direct loopback client, so they never
  replace or skip the token check. They may be shown for information only (follow-up).
  (`lane-proposed`)
- **SEC-23 Security review before merge.** Each phase PR that changes the remote host,
  authentication, or remote policy gets a security review (the `review-security` skill
  or an equivalent reviewer) in addition to the normal code reviews. (`lane-proposed`)
- **SEC-24 Credential isolation and exclusive origin.** A service on another origin (another
  port or another host name) cannot read the Ptah token: Ptah sets no cookie (cookies are
  not isolated by port, RFC 6265 section 8.5), and origin storage includes the port. A
  handler on Ptah's exact origin shares that storage. So each credential origin must stay
  exclusive to Ptah while credentials exist (R-P1-34). Ptah verifies exclusivity in
  managed mode, needs the exclusive-use confirmation in manual mode, blocks known
  conflicts, and bumps the credential epoch on a loss of trust before the origin serves
  Ptah again. The residual trust of R-P1-34 (the person who controls the node's `serve`
  configuration, undetected changes while Ptah cannot check, the check interval, and K7)
  remains and is documented. Tests:
  - (a) Automated: no response on any route has `Set-Cookie`, and a valid token in a
    `Cookie` header or a URL query does not authenticate.
  - (b) Automated with a fake CLI: the R-P1-34 cases foreign path at startup, live
    replacement, reassignment after disable, and recovery, each with the old token
    refused over HTTP and WSS.
  - (c) Manual on the tailnet: a second `serve` mapping on another port forwards to a
    small echo service. The paired browser visits it. The recorded request headers hold
    no Ptah credential, and a script on that page reads its own origin storage and finds
    no Ptah token.
  - (d) Manual on the tailnet: while the second device is connected, the tester adds a
    foreign path handler on Ptah's tailnet port. Within 60 seconds plus the check time,
    the socket closes and the desktop shows "Devices were signed out". After the tester
    removes the handler, the old token is refused and a new pairing works.
  (`lane-proposed`, D-10, D-41)

## 8. Non-functional requirements

- **NFR-01 Latency.** On loopback, the remote path adds at most 50 ms to the p95 RPC round
  trip compared to IPC. Measurement: 20 warm-up calls, then 200 sequential calls of one
  cheap read RPC (architecture picks, for example `config:autopilot-get`) over the remote
  path, against the same calls over desktop IPC in the same app run. Pass when remote p95
  minus IPC p95 is at most 50 ms. Each phase PR that changes the transport records the
  result in its test plan. It is not a CI gate. Stream events keep the existing batching
  (`STREAM_FLUSH_INTERVAL_MS = 16`, `ipc-bridge.ts:76`). Static compression is optional
  in P1. (`lane-proposed`)
- **NFR-02 Payload sizes.** WebSocket per-message compression is off in P1 (D-19). The host
  logs a warning (type only, no content) for an outbound message over 4 MiB. Existing
  pagination (for example `chat:history-page`) is used as is. Inbound limits are in
  SEC-19, the outbound backlog rule is in R-P1-12. (`lane-proposed`)
- **NFR-03 Desktop impact.** When remote access is off: no listener, no remote access
  timers, no Tailscale processes (except the off-state cleanup of R-P1-07). When on with
  no clients: only the 60-second Tailscale status timer runs. Per-socket timers exist only
  while sockets exist. A fake-timer unit test asserts the timer set. The desktop window
  never waits for a remote client. (`lane-proposed`)
- **NFR-04 Reliability.** The host survives client crashes, half-open sockets (heartbeat),
  desktop sleep and wake (deadline check on wake), and Tailscale restarts. While enabled,
  Ptah repeats the `serve` status check every 60 seconds (R-P1-28). Crash recovery follows
  R-P1-07. The bridge reconnects per R-P1-24. (`lane-proposed`)
- **NFR-05 Observability.** Structured logs with a `[remote-access]` prefix for: enable,
  disable, preflight result, Tailscale state changes, mapping apply, verify, and removal,
  unresolved exposure, pairing success and failure counts, pairing pause, device connect
  and disconnect, sign-out, expiry, and refusals (method and device id only). A
  desktop-only status RPC feeds the UI. SEC-16 applies to all of them. (`lane-proposed`)
- **NFR-06 Electron first.** All host code runs in the Electron main process
  (`apps/ptah-electron`, or a backend lib that only Electron wires). The VS Code extension,
  the CLI, provider CLI lanes, and the `platform-cli` and `cli-engine` libraries do not
  change behavior. Scoped checks run for the affected Electron and renderer projects.
  (`project-rule (CLAUDE.md "Product focus: Electron first")`)
- **NFR-07 Memory-safe verification.** Inner loop: `npm run verify -- --related -p <projects>`
  and `npm run verify -- -t lint,typecheck -p <projects>`. After a template change:
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. Lanes run only
  focused `npx jest --runInBand --coverage=false --runTestsByPath`, `npx tsc --noEmit`, and
  `npx eslint`. No local build, serve, dev, e2e, or package targets. Pull-request CI is
  the full gate. (`project-rule (CLAUDE.md "STRICT: Verification commands")`)
- **NFR-08 Cross-platform.** macOS, Windows, and Linux desktop hosts. CLI detection and
  file permissions follow each OS. (`lane-proposed`)
- **NFR-09 Accessibility.** New surfaces (desktop section, pairing page, overlay) support
  keyboard use, visible focus, labels, and WCAG AA contrast. The pairing page works at
  360 px width and at 200% zoom. (`lane-proposed`)
- **NFR-10 Maintainability.** One message envelope for IPC and WebSocket, validated with a
  schema at the WebSocket boundary. Security constants (lifetimes, limits, ports, close
  codes) live in one module. Replace, do not accumulate: interim P1 code that a later
  phase supersedes is deleted in that phase. (`lane-proposed`, role rule "Replace, do not
  accumulate")

## 9. UI surfaces and design phases

| # | Surface | Owner phase | New or changed | Design phase | Notes |
| --- | --- | --- | --- | --- | --- |
| U1 | Desktop "Remote access (preview)" section in Settings > Advanced: switch with the sign-out warning, two-level status, URL, manual steps, tailnet address field with exclusive-use confirmation, exposure and Funnel warnings with inspection steps, removal recheck, "Devices were signed out" notice, device counts, "Resume pairing", "Sign out all devices" | P1 | New section | Yes (P1 design-spec, prototype, Gate 1.7) | Uses existing `ptah-ui` controls. Replaced by U8 in P4. Visual review in Electron |
| U2 | Desktop pairing code panel (code, countdown, URL, cancel) | P1 | New | Yes (same P1 design-spec as U1) | Inline in U1, not a modal, to keep P1 small |
| U3 | Browser pairing page `/pair` | P1 | New standalone page (no Angular) | Yes (same P1 design-spec, mobile first) | Loads without authentication. Saves the token in origin storage (SEC-08). States: form, generic failure, paused, storage blocked, reason banner. Visual review in an Electron window on the loopback URL. Browser checks are functional |
| U4 | Browser connection overlay (reconnecting, expired, revoked, not paired, disabled, address not allowed, too many tabs, cannot reach) | P1 | New | Yes (same P1 design-spec) | Rendered by the bridge, over the app. Same review rule as U3 |
| U5 | Desktop "New device paired" toast | P1 | Reuse of an existing toast | No | Text only. Desktop-only path |
| U6 | Renderer capability affordances: disabled host-only actions, disabled yolo option, upload and download fallbacks | P2 | Changes to existing controls | Yes (light P2 design-spec) | One pattern for "desktop only" reasons |
| U7 | Chat essential path at phone width | P2 | Redesign of existing layout at narrow widths | Yes (P2 design-spec, prototype, Gate 1.7) | Chat only. Other views out of scope |
| U8 | "Remote access" settings tab with device list, per-device revoke, lifetime and port options | P4 | New page | Yes (P4 design-spec, prototype, Gate 1.7) | Deletes U1 and U2 |
| U9 | Multi-client indicators (prompt answered on another device, connected devices) | P3 | New small indicators | Yes, light (can extend the P2 design-spec) | Text and icon only |
| U10 | Docs pages in `apps/ptah-docs` | P4 | New content | No (content phase, `technical-content-writer`) | Screenshots from Electron |

Smallest P1 UI: U1 to U4 in one design-spec and one prototype, with one Gate 1.7. U1 is
a section in an existing tab, not a new tab, so P1 does not pre-build the P4 page.

## 10. Out of scope and follow-ups

- QR code for URL (P4 SHOULD) and a QR code that carries a pairing code (follow-up, needs
  its own security review).
- A non-extractable WebCrypto device key with a challenge signature instead of a bearer
  token (D-10 option c). It removes the replay value of a token that a foreign handler
  on the origin (R-P1-34) or an injected script (K7) reads.
- A trusted external-authority check, if architecture finds that `serve` rewrites `Host`
  (SEC-02). Until then, the tailnet path is unavailable in that case.
- Display of Tailscale identity (`Tailscale-User-Login`) per device (follow-up, SEC-22).
- Read-only devices, per-device scopes, or a lower permission ceiling per device.
- Passkey or WebAuthn second factor for pairing.
- Push notifications, PWA install, background sync.
- Browser access to remote-machine workers through the desktop.
- Headscale-specific support (may work, not tested).
- A headless `ptah serve` mode without the Electron window.
- Export of the device activity log.
- A dedicated tailnet hostname for Ptah (needs a separate node or `tsnet`, D-10 option d).

## 11. Risks

| # | Risk | Impact | Mitigation |
| --- | --- | --- | --- |
| K1 | Single-window assumptions in `IpcBridge` and the main process (`getMainWindow` accessors, direct `webContents.send`, `event.sender`, window reload, menu events), mapped in `research-report.md` section 1 | Remote clients miss events, or trigger desktop-only side effects | P1 mirrors bridge pushes, lists direct sends (R-P1-12), limits fire-and-forget types, and keeps admin pushes desktop-only (R-P1-31). P3 adds client registry and targeting |
| K2 | Indirect yolo paths are missed, for example the legacy `codexSandboxMode` value | Security goal broken | Normalized transition rule and test matrix (R-P1-21). P2 evaluator completeness test (R-P2-03) |
| K3 | Host-only RPCs open native UI on an unattended desktop | Hung remote UI, surprise dialogs | P1 refusal list at dispatch (R-P1-22). P2 registry and fallbacks |
| K4 | `tailscale serve` is node-wide. Ptah could overwrite user mappings, or a user command could overwrite Ptah's | Broken user setup, or silent loss of access | Dedicated port, ownership record, exact compare before every removal (R-P1-07) |
| K5 | Mapping left after a crash, then another local process binds the local port | That process is exposed on the tailnet at Ptah's origin and can read stored tokens | Off-state cleanup at start (R-P1-07). Preflight before bind (R-P1-28). A port in use with a record or a live Ptah mapping bumps the credential epoch (R-P1-04, R-P1-34). A process that came and went is not detected (residual trust, R-P1-34). Architecture evaluates a foreground child `serve` process whose life ends with Ptah |
| K6 | Linux operator permission, HTTPS certificates off, old CLI syntax | Enable fails | Explicit states, install guidance, and manual steps (R-P1-06, R-P1-08, R-P1-29) |
| K7 | XSS in rendered agent output can read the token from origin storage | The token is a replayable bearer: use as that device until sign-out, epoch bump, or expiry | Strict `script-src 'self'` (R-P1-33), existing sanitization, sign-out, live expiry. Non-extractable key is a follow-up. Residual risk accepted in D-10 and documented (R-P4-04) |
| K8 | Safari can delete script-written storage of a site after 7 days of browser use without a visit | The device must pair again | Fails safe. The P4 docs say so |
| K9 | Renderer is not built for phone widths | Poor phone experience in P1 | P1 accepts desktop layout. P2 U7 fixes the chat path |
| K10 | Shared tailnet: other members reach the port | Brute force of pairing, or a pairing pause as a nuisance | Rate limits, short code lifetime, "Resume pairing" on the desktop, docs recommend Tailscale ACLs |
| K11 | Program drift: four PRs into an integration branch while `main` moves | Merge conflicts, stale base | Sync PR from `origin/main` into the integration branch between phases, merged only after green CI and a clean review, no direct pushes (R-PG-04, `decisions.md` D11) |
| K12 | Desktop sleeps or Ptah quits | Remote client cannot connect | Documented limit (P4 docs). Overlay "Cannot reach Ptah on the desktop" |
| K13 | `tailscale serve` (and `serve status`) can need elevation (Linux without operator, Windows Administrator, some macOS variants), per `research-report.md` section 8. No OS matrix was tested | Ptah cannot read or apply the mapping on some hosts | `permission-denied` state with the exact command (R-P1-06, R-P1-08). Ptah never elevates itself |
| K14 | WebSocket upgrade through `serve` is inferred from Tailscale source, not tested | P1 transport fails on the tailnet path | Second-device evidence is a P1 exit criterion. Spike it in the first P1 batch |
| K15 | Existing code paths keep authority outside explicit permission selection (running yolo sessions, saved configuration, child launches) | Desktop-level effects from a remote client | User decision D8 accepts remote prompts in desktop-set yolo sessions. P2 registry fails closed |
| K16 | A foreign handler on Ptah's exact origin (a foreign path, a replaced root handler, a TCP forwarder, or a reassigned port or DNS name) shares Ptah's origin storage | It can read and replay the token | Exclusive-origin rule: managed check at each start, before pairing, and every 60 seconds, manual exclusive-use confirmation, and a credential epoch bump on each loss of trust, also on disable (R-P1-34, SEC-24). Residual: the check interval, changes while Ptah cannot check, and trust in whoever controls the node's `serve` configuration (documented, R-P4-04) |
| K17 | Race between the yolo check and the handler write | A remote request writes yolo after a desktop change | Check inside the serialized write path (R-P1-21) |
| K18 | Disable and every loss of trust sign out all devices | More pairing work for PB after a disable | The desktop warns before the switch turns off (R-P1-02). Quit and restart keep tokens (D-06, D-07) |
| K19 | `agentOrchestration.codexAutoApprove` has an unproven effect | A remote write could change agent autonomy | Remote writes refused until architecture closes the item (R-P1-21, section 12) |

## 12. Dependencies

- Delivery: phase PRs target `feat/remote-browser-access`. The orchestrator merges a phase
  PR only after green CI and a clean review. Between phases, `origin/main` enters the
  integration branch only through a sync PR under the same rule, with no direct pushes.
  Only the user merges the integration PR into `main` (R-PG-01 to R-PG-04).
- Tailscale on the host: CLI installed and logged in, MagicDNS and HTTPS certificates on in
  the tailnet, operator permission on Linux. Minimum CLI version 1.52 (`serve` syntax
  change, `research-report.md` section 8). Architecture confirms the exact version.
- `ws` is already a root dependency (`package.json:149`). HTTP uses `node:http`. No new
  server framework is needed.
- Prior art to reuse or extract (architecture decides, with Nx module boundaries):
  `libs/worker-protocol/src/lib/pairing-code.ts` (code format and lifetimes),
  `libs/backend/worker-runtime/src/lib/pairing-window.ts` and `token-store.ts` (pairing
  window, hashed tokens, owner-only file), `worker-server.ts` (Host check). `worker-runtime`
  is tagged `scope:extension`, `type:feature`. Its Origin rule rejects every `Origin`
  header (`worker-server.ts:44-52`) and its bind allows `::1`, so it cannot serve browsers
  as is. SEC-01 and SEC-03 define the browser rules.
- Permission normalizers: `readCliLaneDefaults` and `validateCliLaneDefaultsPatch`
  (`cli-lane-defaults-config.ts`) for R-P1-21.
- Open safety item `agentOrchestration.codexAutoApprove`
  (`libs/backend/platform-core/src/file-settings-keys.ts:110,366`, reads at
  `agent-rpc.handlers.ts:445,1888`, deprecated `agent:setConfig` field at
  `rpc-agents.types.ts:753-754`). Until architecture proves the key harmless, or adds it
  to the normalized check of R-P1-21, every remote write of it is refused with
  `remote-forbidden` (R-P1-21 case 11, SEC-12). Closing the item needs evidence of every
  reader of the key, and a test.
- Electron integration points: `IpcBridge` (`apps/ptah-electron/src/ipc/ipc-bridge.ts`) for
  dispatch and push mirroring, the renderer build at `<appDir>/renderer/`, the `will-quit`
  chain (`apps/ptah-electron/src/activation/boot-coordinator.ts`) for cleanup, and the
  Electron safe-storage vault
  (`apps/ptah-electron/src/services/platform/electron-safe-storage-vault.ts`) if the store
  is encrypted.
- `research-report.md` (same folder): sections 1, 3, 4, 5, 6, 8, and 9. Open items that
  architecture must close: the `Host` value that `serve` forwards (SEC-02. A rewrite
  makes the tailnet path unavailable in P1), the `serve status --json` fields for the
  exclusivity check (R-P1-34), the `codexAutoApprove` item above, the exact minimum CLI
  version (R-P1-06), the `serve status` permission per OS (K13), the full host-only
  method list per packaged profile (R-P1-22), the largest legal chat payload (SEC-19),
  and WSS through `serve` (K14).
- Phase order: P1 first. P2 and P3 both depend on P1 and both change the remote dispatch
  path, so they run in sequence (P2, then P3). P4 depends on P1 (device RPCs) and uses P3
  connection data.

---

## Decisions

| ID | Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D-01 | Reuse the existing renderer build in the browser, with a bridge script that gives it the preload API shape | (a) bridge + same renderer, (b) separate web app | `preload.ts:3-17` says the renderer needs only the `window.vscode` shape. One renderer means one UI to maintain | Yes |
| D-02 | Remote client reports `isElectron: true` plus a new remote flag | (a) `isElectron: true` + remote flag, (b) new host type | 208 `isElectron` reads in 76 non-test files under `libs/frontend` choose the Electron paths (`research-report.md` section 2) | Yes |
| D-03 | P1 enforces the yolo refusal on the host. The UI hint comes in P2 | (a) host in P1, UI in P2, (b) both in P1 | Host enforcement is the security control. P2 owns renderer capability awareness | Yes |
| D-04 | "Cannot select yolo" blocks selection only. A remote client may send prompts to a session that the desktop set to yolo | (a) block selection only, (b) also block remote prompts in yolo sessions, (c) downgrade remote turns | Confirmed by the user (`decisions.md` D8). The review kept it (`task-description-review.md` "Decisions") | Yes |
| D-05 | P1 revocation is "Sign out all devices", which signs out every device. Per-device revoke comes with the P4 device list | (a) revoke-all in P1, (b) device list in P1 | Meets "desktop can revoke any device at any time" from P1. The review accepted the staging | Yes |
| D-06 | Revision 3: disable signs out all devices (credential epoch bump). A normal quit keeps device tokens, and the next start checks the origin first | (a) keep tokens on disable (revision 2), (b) sign out on disable, (c) sign out on disable and on quit | After a disable, Ptah no longer holds the tailnet port, so it cannot keep the origin exclusive (R-P1-34). Gate 1 round 2 finding 1 asks to cover reassignment after disable. (c) breaks D-07: a restart would need a person at the desk to pair again | Yes |
| D-07 | The enabled state persists across restarts | (a) persist, (b) reset to off on each start | Remote use needs Ptah to come back after a restart without a person at the desk. Default stays off | Yes |
| D-08 | Ptah uses a dedicated tailnet HTTPS port (not 443) and never overwrites a mapping it did not create | (a) dedicated port, (b) port 443 root, (c) path mapping on 443 | `serve` config is node-wide, background mappings outlive the process, and `off` has no ownership check (`research-report.md` section 8). A dedicated port does not isolate credentials. The exclusive-origin rule does (R-P1-34, SEC-24) | Yes |
| D-09 | Pairing code: worker-protocol format, 300 s default (60-900), 5 attempts. Token: absolute 30 days, idle 14 days | Other lifetimes | Reuses `pairing-code.ts:24-28`. t3code uses idle re-pair | Yes |
| D-10 | Origin-scoped storage of a replayable bearer: the device token lives in the storage of the exact Ptah origin and travels only in the `auth` frame or `Authorization: Bearer`. No cookie. The token is not bound to its issuer: any party that reads it can replay it until expiry, sign-out, or an epoch bump. Residual trust: whoever controls the origin (the node's `serve` configuration, R-P1-34) and script injection (K7) | (a) host-only cookie, (b) origin storage + explicit header or frame, (c) non-extractable WebCrypto key with challenge, (d) dedicated hostname | Cookies are not isolated by port (RFC 6265 section 8.5), so (a) leaks to other services on the same DNS name, including foreign mappings that R-P1-07 keeps. Origin storage includes the port, but a handler on the same origin shares it, so R-P1-34 keeps each credential origin exclusive. Static renderer files hold no secrets, so they need no auth. (c) removes the replay value but adds P1 work (follow-up). The Gate 1 round 2 review requests no cryptographic redesign. (d) needs a separate node | Yes |
| D-11 | P1 reconnect = retry with backoff, then reload the page. P3 adds in-place resync | (a) reload, (b) resync in P1 | Reload rebuilds state through the existing pull paths and is correct without P3 work | Yes |
| D-12 | P1 mirrors every chat push to every remote socket, except desktop-only pushes | (a) broadcast mirror with a desktop-only path, (b) targeted delivery in P1 | Prior art: `ChildWindowRegistry.mirrorPush` (`ipc-bridge.ts:268`). Targeting is P3 by user scope. Review finding 9 | Yes |
| D-13 | P1 has an interim host-only refusal list. P2 replaces it with a fail-closed registry | (a) interim list, (b) no checks until P2 | Without it, P1 remote clicks open native dialogs on the desktop | Yes |
| D-14 | The pairing page is a standalone static page, not an Angular route | (a) static page, (b) Angular route | It loads before authentication and needs a strict policy of its own (R-P1-33) | Yes |
| D-15 | P1 desktop UI is a section in Settings > Advanced. P4 moves it to its own tab and deletes the section | (a) section in Advanced, (b) new tab in P1, (c) app menu dialog | Smallest new surface. The P4 page is user-scoped to P4 | Yes |
| D-16 | Loopback origins (`127.0.0.1`, `localhost`) are allowed, with the same token checks | (a) allow, (b) tailnet origin only | Needed for local tests and the Electron visual review window. Host and Origin checks still block rebinding | Yes |
| D-17 | Remote access administration is desktop-only | (a) desktop-only, (b) remote too | A stolen token must not be able to add devices or change exposure | Yes |
| D-18 | Refuse to enable as root on POSIX | (a) refuse, (b) allow | t3code refuses root. Cheap defense | Yes |
| D-19 | WebSocket per-message compression off in P1 | (a) off, (b) on | Avoids compression side channels on mixed secret data and extra CPU | Yes |
| D-20 | `Tailscale-User-*` headers are not used for authentication | (a) not trusted, (b) trusted | A direct loopback client can forge them | Yes |
| D-21 | Fixed default ports (packaged and dev pairs) with no port UI in P1. P4 adds bounded port settings | (a) fixed in P1, settings in P4, (b) configurable in P1, (c) random each start | A stable port keeps the mapping and the manual command stable. Review finding 12 defers the port UI | Yes |
| D-22 | Remote access settings are not file-based keys | (a) separate store, (b) file-based keys | `settings:set` writes any file-based key (`settings-rpc.schema.ts:8-12`) | Yes |
| D-23 | P2 runs before P3 | (a) P2 then P3, (b) parallel | Both change the remote dispatch path | Yes |
| D-24 | The yolo check compares normalized before and after values of all permission-bearing fields and refuses a transition to yolo, for the whole request | (a) normalized transition, (b) raw value match on known params, (c) refuse any request that leaves yolo anywhere | (b) misses `danger-full-access` (`cli-lane-defaults-config.ts:33`) and reactivation. (c) blocks normal remote work when the desktop chose yolo, against D8 | Yes |
| D-25 | `settings:import` is refused for remote at dispatch with `host-only`, before the handler | (a) one dispatch refusal, (b) refusal inside the handler | The handler opens a dialog and reads a file first (`settings-rpc.handlers.ts:315-337`). One code removes the revision 1 conflict | Yes |
| D-26 | One route table. Static renderer and pairing files need no token. Pairing POST and upgrade need a matching Origin. No server redirect by auth state. Revision 3: fixed rule order Host (403), path (404), method (405), Origin (403). The startup config travels only in `auth:ok` | (a) one table, static open, (b) auth on static files | Static files hold no secrets (D-10). Review finding 2. Gate 1 round 2 minor notes on RT-06/RT-07 overlap and on R-P1-14 | Yes |
| D-27 | Activity = client RPC calls and accepted fire-and-forget messages. Deadlines apply to live sockets. Unclear closes trigger a same-origin session check | (a) live enforcement, (b) upgrade-time checks only | Browsers hide handshake details (WHATWG WebSockets "feedback from the protocol"). Review finding 4 | Yes |
| D-28 | Preflight before bind. Ownership record before apply. Exact compare before every removal. Off-state cleanup only with a record | (a) verified flow, (b) apply and remove without compare | `off` has no ownership check (`research-report.md` section 8). Review finding 5 | Yes |
| D-29 | Manual setup uses a desktop-confirmed tailnet origin, never learned from requests, plus an explicit exclusive-use confirmation | (a) desktop confirmation, (b) trust first request, (c) loopback only without CLI | (b) breaks the Host check. (c) makes manual setup useless. Review finding 6. Without a readable status, Ptah cannot verify exclusivity, so PA confirms it (Gate 1 round 2 finding 1) | Yes |
| D-30 | The build meta policy stays the resource policy. The renderer header adds only non-resource directives. The pairing page has a full header policy | (a) two layers, (b) one strict header | A header cannot relax a meta policy and would block inline styles and blob workers (`copy-renderer.js:157-171`). Review finding 7 | Yes |
| D-31 | P1 exit needs recorded second-device evidence. P1 applies one effective decision for concurrent answers | (a) evidence required, (b) unrun check allowed | Review finding 8 | Yes |
| D-32 | Remote access pushes go through a desktop-only path. The remote settings view is a static hint | (a) desktop-only, (b) mirror all | Pairing codes and device data must not reach a remote client. Review finding 9 | Yes |
| D-33 | One serialized store queue, atomic writes, fail closed, pending sign-out marker in a second store. Revision 3: the marker runs at every enable and every automatic start before the bind, and is cleared only after a saved sign-out | (a) serialized and fail closed, (b) best effort | Review finding 10. Gate 1 round 2 finding 2: a restart with remote access off followed by a manual enable skipped the marker | Yes |
| D-34 | Inbound limits: 4 KiB before auth, 32 MiB per message after auth. Outbound backlog limit counts queued bytes only | (a) these values, (b) one frame limit | Image limit 5 MiB (`image-media-type.ts:26`). Review finding 11 | Yes |
| D-35 | Defer port UI (P4), mandatory compression (not required), and mobile cold-load target (P2 observation) | (a) defer, (b) keep in P1 | Review finding 12 | Yes |
| D-36 | Merge rule copied into R-PG-01 to R-PG-04. Integration branch sync uses a sync PR with green CI and a clean review, and no direct pushes | (a) copy, (b) refer only | `context.md` "Merge", `decisions.md` D4 and D11. Review finding 14, Gate 1 round 2 finding 9 | No (user decision and coordinator decision D11) |
| D-37 | Visual review in Electron only. Browser checks are functional | (a) Electron only, (b) browser screenshots | `CLAUDE.md:77` | No (project rule) |
| D-38 | P4 lifetime edits: shorter applies to existing devices, longer only to new devices | (a) this rule, (b) all edits apply to all | A longer lifetime must not silently extend existing tokens. Review finding 13 | Yes |
| D-39 | P2 artifacts run in an opaque origin | (a) opaque origin, (b) same origin | With origin storage, same-origin artifact script could read the token. Review finding 13 | Yes |
| D-40 | P3 uses per-client streams with a random stream id bound to the authenticated device, cursors with host epoch, stream id, and sequence, resume only for an unheld stream of the same owner, a snapshot otherwise, and a replay-to-live hold | (a) per-client streams with stream ids, (b) one global sequence, (c) per-device streams | A global stream would replay foreign targeted events (review finding 13). (c) mixes the targeted events of two tabs of one device (Gate 1 round 2 finding 8) | Yes |
| D-41 | Each credential origin stays exclusive to Ptah while credentials exist. A credential epoch in the device store invalidates every older token on a loss of trust | (a) exclusive origin and epoch bump, (b) stop the tailnet path only (revision 2), (c) cryptographic device binding | (b) leaves valid tokens that a foreign handler read (Gate 1 round 2 finding 1). (c) is not requested (review "Decisions") and is a follow-up. One epoch write invalidates every record at once and survives a restart | Yes |
| D-42 | Loopback-paired devices are revoked when the listener stops | (a) revoke at listener stop, (b) keep them | Another local program can bind the loopback port while Ptah does not listen (T5). Loopback pairing serves only local tests and the Electron review window (D-16) | Yes |
| D-43 | Remote writes of `agentOrchestration.codexAutoApprove` are refused with `remote-forbidden` until architecture proves the key harmless | (a) refuse, (b) allow until proven harmful | The key is registered with default `true` (`file-settings-keys.ts:110,366`), and no evidence shows its effect. Gate 1 round 2 finding 4 | Yes |
| D-44 | Exact canonical Host and Origin match only. No forwarded-header trust in P1. A Host rewrite by `serve` makes the tailnet path unavailable. User decision 2026-12-14 (P2-Q1): forwarded/identity headers may be read to REFUSE the loopback class; they still never grant or select an authority | (a) exact match, (b) Origin carries the tailnet check if Host is rewritten (revision 2) | (b) conflicts with the equal-authority rule of SEC-03 and RT-03/05 (Gate 1 round 2 finding 3). Browsers omit port 443 in `Origin` and `Host`, so the comparison fills the scheme default | Yes |
| D-45 | Table close codes take precedence over the session check. The session check runs only for ambiguous failures. Five failed upgrades with a 200 check stop the retries | (a) precedence and a bound, (b) probe after every close without `auth:ok` (revision 2) | (b) retried a pre-auth 4429 against a full host, and a 200 check cannot prove that an upgrade passes (Gate 1 round 2 finding 6) | Yes |
| D-46 | On a mismatch or an unknown status, the desktop shows inspection steps only. Removal is offered only for a verified unchanged Ptah mapping or a rechecked manual mapping | (a) inspection first, (b) show the manual `off` command (revision 2) | `off` identifies a route with no ownership check (`research-report.md` section 8, line 529). Gate 1 round 2 finding 5 | Yes |
| D-47 | Prompt answer logs hold source, prompt ID, and winner only. The question race test uses two different valid answer maps | (a) metadata only, (b) log both answers | The question schema takes a string answer map (`ipc-bridge.ts:66-69`). Answers can hold free text. Gate 1 round 2 finding 7 | Yes |

## Clarifications Needed

None open.

- Revision 1 clarification 1 (remote prompts in a desktop-set yolo session) is answered by
  the user (`decisions.md` D8) and is closed.
- Revision 2 clarification 1 (integration branch sync) is answered by `decisions.md` D11
  and is closed. R-PG-04 holds the rule.

---

## Revision 2 changes

| Finding | Resolution | Changed IDs |
| --- | --- | --- |
| 1 (blocking) | Normalized before and after check of all permission-bearing fields, including the legacy `codexSandboxMode`, both setting keys, and reactivation. Whole request refused. One code for `settings:import` (`host-only`, at dispatch). D8 kept | R-P1-21, R-P1-22, R-P2-03, SEC-12, D-04, D-24, D-25, K2, K17 |
| 2 (blocking) | One route table with method, path, auth, Host, and Origin rules. Pairing POST needs Origin, not a token. Initial-visit test | R-P1-09, R-P1-16, R-P1-18, SEC-02, SEC-03, SEC-04, SEC-18, D-26 |
| 3 (blocking) | Origin-bound token instead of a cookie. Static files need no auth. Second-service test | SEC-08, SEC-24, R-P1-09, R-P1-10, R-P1-13, R-P1-14, R-P1-16, T2, T6, U3, K7, K8, K16, D-10 |
| 4 | Activity definition, live deadline enforcement, session check after unclear closes, persistence tests | R-P1-18, R-P1-19, R-P1-24, SEC-09, SEC-10, D-27 |
| 5 | Preflight before bind, ownership record, exact compare before removal, narrow off-state cleanup, stale results, two-level status | R-P1-01, R-P1-02, R-P1-03, R-P1-06, R-P1-07, R-P1-28, SEC-11, SEC-14, SEC-15, NFR-04, D-28 |
| 6 | Desktop-confirmed tailnet origin, install and update guidance, manual removal without ownership | R-P1-06, R-P1-08, R-P1-29, SEC-02, SEC-20, D-29 |
| 7 | Two-layer policy compatible with `copy-renderer.js`, per-engine functional checks | R-P1-33, SEC-17, D-30 |
| 8 | Second-device evidence in the exit criteria. One effective decision in P1 | 6.1 exit criteria, R-P1-27, R-P1-32, R-P3-05, K14, D-31 |
| 9 | Desktop-only path for admin pushes, static remote hint, batch test, dummy secret redaction tests | R-P1-12, R-P1-15, R-P1-17, R-P1-20, R-P1-26, R-P1-31, SEC-13, SEC-16, D-12, D-32 |
| 10 | Serialized store queue, atomic single use, save before token, durable sign-out, fail closed, sign-out during exchange | R-P1-15, R-P1-16, R-P1-19, R-P1-30, SEC-05, SEC-06, SEC-07, D-33 |
| 11 | Port range, connection limits, aggregate message limit with tests, backlog rule, `::1` refused, corrected line ranges, file pickers confirmed, `setup-wizard:open-agents-folder` as a message type | R-P1-04, R-P1-11, R-P1-12, R-P1-22, R-P1-25, SEC-01, SEC-19, NFR-02, D-34 |
| 12 | Deferrals accepted. Measured latency profile. Timer-set test. Visual review in Electron only, browser checks functional | NG10, R-P1-04, R-P1-27, R-P2-06, NFR-01, NFR-03, D-21, D-35, D-37 |
| 13 | Upload limits and cleanup, opaque-origin artifacts, per-client replay streams, revoke after restart, lifetime bounds and edit rule | R-P2-05, R-P3-02, R-P3-04, R-P4-01, R-P4-06, D-38, D-39, D-40 |
| 14 | Merge rule copied into the program requirements. Integration sync marked as a proposal | Metadata, G6, R-PG-01 to R-PG-04, K11, section 12, D-36, Clarifications |

No finding was rejected. Two findings were adapted:

- Finding 2 asks for HTML redirects and 401s for expired and revoked cookies. Under D-10
  no cookie exists, so the server never redirects by auth state. RT-04 returns 401 with a
  reason, RT-05 closes with 4401 and a reason, and the bridge opens `/pair?reason=<reason>`.
- Finding 5 asks for "explicit permission for read-only Serve status". This revision
  lists `tailscale serve status --json` explicitly in the SEC-15 allowlist, and treats a
  permission error from it as `permission-denied`, so `ready` needs a successful read
  (R-P1-06, `research-report.md` section 8, line 527).

---

## Revision 3 changes

Gate 1 round 2 (`task-description-review.md`) returned REVISE with 9 findings and 2 minor
notes. This is the final revise round. Every finding is resolved as the review asks. No
finding is rejected.

| Finding | Resolution | Changed IDs |
| --- | --- | --- |
| 1 (blocking) | New exclusive-origin rule for the lifetime of stored credentials. Managed mode verifies exclusivity of the exact `https` host and port at each enable and start, before each pairing code, and every 60 seconds, with a 180-second freshness limit. Manual mode needs an explicit desktop exclusive-use confirmation. Known conflicts block the tailnet path. Each loss of trust (foreign handler or path, TCP forwarder, live replacement, changed DNS name or port, cleared manual origin, disable, local port held by another process, pending marker) bumps a credential epoch that invalidates every older device record before the origin serves Ptah again. Tests cover a foreign path at startup, a live replacement, reassignment after disable, and an old token refused after recovery over HTTP and WSS. D-10 now says "origin-scoped storage of a replayable bearer" and states the residual trust in whoever controls the origin, the check interval, undetected changes, and K7. The bearer design stays (no cryptographic redesign) | T5, T6, T6a, section 4 note, F4, F5, P1 exit criteria step 7, R-P1-02, R-P1-04, R-P1-05, R-P1-15, R-P1-17, R-P1-19, R-P1-26, R-P1-27, R-P1-28, R-P1-29, R-P1-30, R-P1-34 (new), R-P4-04, R-P4-06, SEC-02, SEC-07, SEC-08, SEC-11, SEC-24, U1, K5, K7, K16, K18, section 10, section 12, D-06, D-08, D-10, D-29, D-41, D-42 |
| 2 | The pending sign-out marker runs at every enable and every automatic start, as preflight step 1, before the bind and any `serve` change, whatever the saved `enabled` value. Ptah clears the marker only after a saved sign-out. Tests: restart with remote access off then manual enable, repeated save failure, eventual recovery, failed marker clear, and automatic start, each with old HTTP and socket credentials refused | R-P1-03, R-P1-28, R-P1-30, SEC-10, R-P1-27, D-33 |
| 3 | Exact canonical Host and Origin match only. No forwarded-header trust in P1. If `serve` rewrites `Host`, the tailnet path is unavailable (`local-only` with a reason) until a trusted external-authority check is specified. Canonical comparison defined: lowercase host name, default port filled (443 for `https`, which browsers omit). Tests: preserved and rewritten `Host`, forwarded header, direct loopback, foreign `Origin`, manual port 443 with the port omitted and explicit | SEC-02, SEC-03, RT-03, RT-05, R-P1-29, R-P1-27, section 10, section 12, D-44 |
| 4 | Interim rule: remote writes of `agentOrchestration.codexAutoApprove` (`file-settings-keys.ts:110,366`) are refused with `remote-forbidden` until architecture proves the key harmless or adds it to the normalized check. Test case 11 covers a direct settings write and desktop parity. Added to section 12 as an open safety item | R-P1-21, SEC-12, section 12, K19, R-P1-27, D-43 |
| 5 | On a mismatch or an unknown status, the desktop shows inspection and reconciliation steps only, with no `off` command and no copy action. Removal is offered only for a Ptah mapping verified unchanged by a fresh read, or a manual mapping after a recheck of its target. "Removal failed" and "Removal skipped" are separate. Tests check both the fake CLI calls and the desktop copy actions | R-P1-07, R-P1-08, R-P1-29, R-P1-05, R-P1-26, U1, D-46 |
| 6 | Close codes from the R-P1-11 table take precedence, also before `auth:ok`. The session check runs only for ambiguous failures. A 200 check gives at most 5 failed upgrades before the retries stop. Tests: pre-auth 4429 with no retry, and an upgrade refused for a missing `Origin` with a 200 check and bounded retries | R-P1-11, R-P1-24, R-P1-25, F6, D-45 |
| 7 | Question race test uses two different valid answer maps for one question ID. Permission prompts use allow and deny. Logs hold source, prompt ID, and winner only. A test checks that no free text, `reason`, or `modifiedInput` appears in logs, also for the losing answer | R-P1-32, SEC-16, R-P1-27, D-47 |
| 8 | Resumption binds to a distinct client stream (random stream id, owner = authenticated device, held by at most one live socket). The cursor holds host epoch, stream id, and sequence. Otherwise an authorized snapshot. Tests: two same-device tabs with equal sequence numbers, swapped cursors, concurrent live events | R-P3-01, R-P3-02, R-P3-04, R-P1-25, D-40 |
| 9 | D11 applied: between phases, `origin/main` enters `feat/remote-browser-access` only through a sync PR with green CI and a clean review. No direct pushes. The open question is removed. R-PG-03 (user-only final merge) stays | R-PG-04, K11, section 12, D-36, Clarifications Needed, metadata |
| Minor 1 | Fixed rule order: Host (403), path (404 for an unknown path, every method), method (405 for a known path), Origin (403). The sweep includes `POST` to a missing path and `GET` on the POST-only `/api/pair` | RT-06, RT-07, R-P1-09, SEC-04, D-26 |
| Minor 2 | The `auth:ok` frame is the single P1 contract for the startup config. The optional `GET` is removed, and the tests assert it | R-P1-14, D-26 |

Points where this revision adds to or interprets the review text:

- Finding 1: disable now signs out all devices (D-06 changed), because after a disable
  Ptah no longer holds the tailnet port. A normal quit keeps device tokens, so D-07
  (restart without a person at the desk) still holds. The gap while Ptah does not run is
  documented residual trust.
- Finding 1: two additions close gaps in the same rule. Loopback-paired devices are
  revoked when the listener stops (D-42, T5). The managed origin leaves the allowlist
  when the last passed check is older than 180 seconds, without an epoch bump.
- Finding 4: `agent:setConfig` with a `codexAutoApprove` field is refused too, although
  the field is a deprecated no-op (`rpc-agents.types.ts:753-754`), so the rule does not
  depend on that no-op.
- Finding 5: when Ptah cannot read the status, PA does the recheck with the shown
  inspection command and confirms it on the desktop.
- Finding 6: the retry bound is 5 failed upgrades after a 200 check. The 10-minute stop
  stays as the outer bound.
