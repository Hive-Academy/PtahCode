# TASK_2026_2647_a572 — Remote client continuity and PWA

Child session of the remote access program coordinator. Worktree
`.claude-worktrees/feat-remote-client-continuity-925c52cf50fe`, branch `feat/remote-client-continuity`.
Related: TASK_2026_2458_c54c (remote browser access program), TASK_2026_858_f7b9 (earlier PWA
plan), TASK_2026_2617_3e1b (mobile epic).

## User request

Make the remote browser client (phone or other computer over Tailscale) more live and
interactive, with fewer reconnects and no state reset after the browser is closed and opened.
Question from the user: does a PWA help?

## Phase plan

1. Measure with a real paired client, write the state table, design step A (continuity) and step
   B (PWA), rank UX ideas, publish a mock-up, threat review, independent design and security
   reviews (other model family). Report to the parent.
2. Build step A in small PRs (wake and network listeners, indicator, state restore first, then
   the resume protocol). Measure before and after each PR. Step B and UX ideas wait for the user.

## Code facts confirmed on origin/main 65f77be9f5

- Browser: `apps/ptah-electron/src/assets/remote-access/bridge.js` (1274 lines).
- Host: `libs/backend/remote-access/src/lib/ws/remote-client-hub.ts`, `ws/remote-client.ts`,
  `ws/ws-host.ts`, `remote-access.constants.ts` (`WS_LIMITS`), `http/security-headers.ts`.
- Correction to the parent brief: `bridge.js` already listens to `visibilitychange`, `pageshow`
  and `online` (`start()`, lines 1262-1264), all to `reconnectNow()`.
- But `reconnectNow()` returns at once when `hasActiveSocket()` is true (readyState 0, 1 or 2).
  After a freeze, a dead socket can still report OPEN, so a wake does nothing until TCP or the
  host ping closes it. There is no liveness probe from the browser side.
- Each drop shows the full modal overlay (`showOverlay('reconnecting')`), sets `inert` and
  `aria-hidden` on `ptah-root`, and moves focus. Backoff 1 s → 30 s with jitter, 10 min outage
  limit, then a "cannot reach" state with one wake window of 10 s.
- `onClose` fails every pending call with "Remote connection lost" (`failPendingCalls`).
- After `auth:ok` on a reconnect, the bridge pushes `remote:reconnected`. The renderer re-pulls
  in `chat-message-handler.service.ts` and `chat-attention-host-message-handler.service.ts`.
- Host hub: `deliver()` sends each push only to live clients. No buffer, no sequence number, no
  cursor. A client that is away misses every push.
- Host hub: one live connection per device. A new one closes the old one with 4411
  `opened-elsewhere`, and the old tab stops with a modal state.
- Host heartbeat: `WS_LIMITS.pingIntervalMs` and `pongTimeoutMs` (to confirm values).
- `window.vscode.getState/setState` keeps the webview state in localStorage key
  `ptah.remote.webviewState.v1`. Token in `ptah.remote.deviceToken.v1`.

## Measurement harness

`apps/ptah-electron-e2e/src/support/remote-client.ts`: `seedWorkspace`, `launchIsolated`
(temp HOME, XDG, userData, DB), `pairRemoteClient` (loopback scope only, refuses tailnet).
Needs `npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron`.

## Orchestrator decisions (2026-12-28)

- The cause "dead socket that still reports OPEN" replaces the brief's "no wake listeners".
- Measure the stream, question and permission cases with simulated pushes, not code reasoning.
  No paid model calls. Seam: `apps/ptah-electron/src/remote-access/e2e-remote-push-hook.ts`
  (`globalThis.__ptahE2eRemotePush.send`, only unpackaged + `PTAH_E2E=1` +
  `PTAH_E2E_REMOTE_PUSH=1`), into `IpcBridge.sendToRenderer`. The report must say what was
  simulated.
- Step A, first PR: on wake or network return, probe the socket with a short ping and a short
  timeout; reconnect at once when there is no answer. Prove no reconnect storm with several
  tabs or a weak network. Replace the full overlay for short breaks: page stays readable, draft
  stays editable, actions that cannot be delivered are blocked.

## Parent decisions (overlap check, 2026-12-28)

- A1: no overlap. Start it after the security review verdict and its findings are handled. The
  mock-up choice is not needed for A1.
- A2: only `chat-input.component.ts/.css/.spec.ts` overlaps (local branch
  `fix/mobile-chat-followup`, not pushed). Build the other A2 parts first, do the chat-input
  binding last, after the parent says the follow-up merged. Do not contact that session.
- A2 rule: a blocked action says why ("Not connected, trying again") and keeps the typed text.
  A permission answer is never queued and sent later on its own. After a reconnect, show the
  current state of the request and let the user answer again.
- Step B waits for the user. Send the parent the mock-up title and at most 3 choices.

## Draft for PR A1 (wake probe + calm indicator), to confirm in the design

- Browsers cannot send WebSocket protocol pings. Add an application frame
  `{ type: 'remote:ping', id }` after auth. The host answers at once with
  `{ type: 'remote:pong', id }` through `client.send` (not `hub.deliver`), with no
  `hub.activity` touch (a probe is not user activity; idle limit stays 14 days). Host rate
  limit: ignore more than one ping per second per client. Today unknown post-auth types are
  dropped with `logDrop` (`remote-rpc-dispatch.ts:60-62`), so an old host ignores the probe
  and the bridge must treat "no pong from an old host" carefully (host version gate: put
  `features: ['ping']` into `auth:ok`, probe only when the host announces it).
- Bridge: one probe in flight, wake events debounced (`visibilitychange`, `pageshow`,
  `online`, `focus`), any inbound frame during the window counts as alive, timeout
  `max(3 s, 3 × last RTT)` capped at 8 s. No pong: drop the socket locally (set `socket = null`
  first so its late close is ignored), then connect at once with attempt 0. A second
  probe-triggered reconnect within 30 s uses the normal backoff (storm guard).
- Calm indicator: short breaks show a small non-modal status pill (`role="status"`), no
  `inert`, no focus move. The full overlay stays for terminal states and for an outage longer
  than a threshold (for example 30 s), or after N failed attempts.
- Block undeliverable actions: the bridge already fails RPCs at once when offline. Better: the
  bridge pushes a connection state to the renderer so the send button and card actions disable.
  This touches chat-ui files that the mobile session may own: ask the parent first.

## Routing (route 6258a618)

pwa-research and state-audit: Claude subagents. design: codex lane. mockup: ui-ux-designer
subagent. design-review, security-review, code-review: grok (other family). Implementation:
antigravity lane, codex fallback.

## Display slice (parent requirement 2026-12-29): HTML reports and Markdown in a remote browser

Root cause (code, reproduction pending in `.ptah/tmp/TASK_2026_2647_a572/display-repro/repro.md` (local)): the bridge sets
`isElectron: true`, so the renderer takes the detached Display window path
(`DisplayDockState.requestWindow` → `displayWindow:open`, HOST_ONLY) and shows
"Could not open the Display window." The artifact viewer loads only `ptah-artifact://`, which
exists only in Electron. `artifacts:list` returns `[]` for a session that is not live
(`SessionLifecycleManager.find`), so earlier reports disappear after a restart.

Chosen approach:
1. Panel: a remote client uses the in-page display panel (the path that VS Code uses,
   `!desktop`), never `displayWindow:*`. Phone width: a full-width sheet with a clear Close.
   The host window never opens or changes because of a remote click.
2. HTML isolation: a short-lived single-use ticket. blob: and srcdoc frames inherit the remote
   page CSP (`script-src 'self'`), so artifact scripts cannot run there; this rules them out.
   The viewer asks over the authenticated socket for a ticket (bound to device id, artifact id,
   current revision; 256-bit random; 60 s; one GET). The frame loads
   `/__ptah/artifact/<ticket>` with `sandbox="allow-scripts"`. The response sends
   ARTIFACT_CSP plus `sandbox allow-scripts`, nosniff, no-store, `Referrer-Policy: no-referrer`,
   so a direct navigation is also an opaque origin with no network. Revoke drops all tickets of
   the device, and the GET re-checks the device. The remote renderer CSP adds a path-limited
   `frame-src <origin>/__ptah/artifact/`. The ticket path is never logged.
3. Markdown: keep `file:viewContent` (already SHARED, workspace roots + realpath + 2 MiB + text
   only). Add a remote-only rule: refuse secret files (`.env*`, keys, credentials, `.ptah`,
   `.git`, `.ssh` and the CREDENTIAL_DENY_LIST shapes) and allow only text and Markdown types.
   "Only files named in the session": proposed as a host check of the session transcript;
   trade-off reported to the parent. Remote Markdown images: only same-workspace images through
   `file:viewBinary`; no images from other hosts.
4. Earlier artifacts: `artifacts:list` falls back to the store records by session id within
   the open workspace folders when the session is not live (helps Electron too).
5. Error copy: "This report is no longer on the computer", "The computer is not connected",
   "This file is not available from this device".
Delivery: the contract allows one branch, so PRs are sequential: PR1 = A1, PR2 = display slice.
