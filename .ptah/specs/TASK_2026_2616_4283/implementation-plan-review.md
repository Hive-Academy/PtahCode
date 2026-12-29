Reviewed-Run: none (the plan was written by the coordinator session in-process, no run id was kept)
Verdict: REVISE

## Findings

### Focus Point 1 — Origin isolation

#### 1. Two Spaces on one connection collide on `<host>`, sharing origin and clobbering `SpaceDocumentRegistry`
- **Severity:** Blocking
- **Plan section:** 3.1 (lines 59–66), 4.2 (line 234), 4.3 (lines 243, 253), 4.4 (line 281)
- **Evidence:**
  - `implementation-plan.md:59-60` derives `<host>` from `base32(SHA-256(connectionId + "\n" + serverUrl.origin))` (first 26 chars, lowercase) — `launchToolName` is omitted.
  - `implementation-plan.md:65-66` keys `SpaceDocumentRegistry` by `host` ("serves the document only while `SpaceDocumentRegistry` holds an open entry for that host").
  - `implementation-plan.md:243` defines `Space id: <connectionId>:<launchToolName>` and line 234 ("when the last Space of the connection closes") explicitly supports multiple Spaces per connection; line 281 keeps Space frames alive while switching surfaces.
  - `issue-2016.md:27` requires: "Serve each app from its own origin, separate for each server and connection."
- **Why it is a defect:** If one MCP app connection exposes two Spaces (two launch tools with different `_meta.ui.resourceUri` and `_meta.ui.csp`), both Spaces compute the exact same `<host>` and `ptah-space://<host>` origin:
  1. Opening Space B overwrites Space A's HTML and CSP in `SpaceDocumentRegistry[host]`; closing Space A deletes `host` while Space B is still open.
  2. Both Spaces share `localStorage`, `IndexedDB`, `sessionStorage`, `BroadcastChannel`, and identical `event.origin` on the bridge. If Space A reloads, it receives Space B's HTML and CSP inside Space A's iframe.
  3. The base32 alphabet is also unspecified (RFC 4648 vs Crockford), leaving the host regex ambiguous.
- **Concrete fix:**
  1. Derive `<host>` from `RFC 4648 base32(SHA-256(JSON.stringify([connectionId, launchToolName, serverUrl.origin]))).slice(0, 26).toLowerCase()` (130 bits, strictly `[a-z2-7]{26}`, no delimiter ambiguity).
  2. Enforce at most one live instance per `spaceId`, validate `<host>` against `/^[a-z2-7]{26}$/` in both `space-protocol.ts` and `isAllowedSpaceFrameUrl`, and key `SpaceDocumentRegistry` by that per-Space `<host>` (plus a one-shot launch ticket; see Finding 2).

---

### Focus Point 2 — Bridge sender check and second-load teardown

#### 2. Second-load teardown is racy and bypassed by pre-`load` navigation and same-origin reload; frame guard does not bind a frame to its assigned host
- **Severity:** Blocking
- **Plan section:** 3.3 (lines 120–125), 3.4 rules 1–2, 6, 8 (lines 142–161)
- **Evidence:**
  - `security-evidence.md:143` (Probe 3, requirement 3): "The frame guard allows an app frame to load only its own assigned origin."
  - `implementation-plan.md:120-125` ignores that requirement: `isAllowedSpaceFrameUrl(url)` allows any child frame to navigate to *any* open `ptah-space://<host>/index.html`, relying on `event.origin` (rule 2) and a renderer-side second-`load` listener (rule 8, lines 158–161) for teardown.
  - `node_modules/electron/electron.d.ts:24612-24640` (`WebContentsWillFrameNavigateEventParams`) provides both `frame: WebFrameMain | null` and `initiator?: WebFrameMain | null` on `will-frame-navigate`.
  - `apps/ptah-electron/src/windows/create-child-window.ts:27` also calls `installNavigationGuard(window)` (`apps/ptah-electron/src/windows/window-guards.ts:80-89`) for detached Display/Git windows.
- **Why it is a defect:**
  1. **Pre-`load` message race on same-origin reload:** If the app executes `location.reload()` or `location.href = location.href`, `isAllowedSpaceFrameUrl` allows it because `SpaceDocumentRegistry` still holds `<host>`. The replacement document's inline `<script>` runs and posts messages **before** the iframe's second `load` event fires (and can delay `load` arbitrarily with a hanging subresource on an allowed `resourceDomains` host). Those messages pass both `event.source === frame.contentWindow` and `event.origin === "ptah-space://<host>"` against the old, already-initialized `SpaceBridge`. Rule 6 does not even forbid a second `ui/initialize` after `initialized`.
  2. **First-`load` bypass (teardown never fires):** If an inline `<script>` in the initial document navigates immediately (to another open `ptah-space://<otherHost>/index.html`, or to a CSP-blocked external URL producing `chrome-error://chromewebdata/` as in `security-evidence.md:89-99`), the first load is aborted before firing `load`. The replacement or error document fires the **first** (and only) `load` event; rule 8's "second `load`" check never fires, leaving a foreign Space or Chromium error page mounted with no teardown or Retry UI.
  3. **Child window exposure:** Adding `isAllowedSpaceFrameUrl` globally in `window-guards.ts:80-89` also lets detached Display/Git windows frame open Spaces.
- **Concrete fix:**
  1. Enforce initial-mount-only navigation in the main window's `will-frame-navigate` handler (not in `createChildWindow`): allow `ptah-space://<host>/index.html` **only** when `event.initiator === mainWindow.webContents.mainFrame`, `event.frame?.parent === mainWindow.webContents.mainFrame`, and `event.frame.url` is `""` or `"about:blank"`. Cancel *every* subsequent navigation initiated by or targeting an already-loaded `ptah-space:` frame (same-host, cross-host, or external) and push a main-to-renderer teardown notice for that host.
  2. Make `SpaceDocumentRegistry` **one-shot per launch**: consume/invalidate the serve flag after the first `200 OK` GET so a reload/re-fetch returns `404` until a fresh `space:open`.
  3. Listen to main-process `did-fail-load` and `did-frame-navigate` for Space frames (pushing teardown on any error page or unexpected commit) instead of relying on DOM `load` counts, and in `SpaceBridge` reject any second `ui/initialize` once handled and tear down immediately.

---

### Focus Point 3 — Limits on `resourceDomains` / `connectDomains` and CSP

#### 3. CSP domain rules permit SSRF/LAN/loopback access, multi-label public-suffix wildcards, `ws:`/`wss:` in `resourceDomains`, unsafe IDN wildcards, and unbounded lists
- **Severity:** Blocking
- **Plan section:** 3.2 (lines 73–105), 12 (Q4, line 488)
- **Evidence:**
  - `implementation-plan.md:94-105` allows: (1) any origin parsing with no path/query/credentials; (2) `https:` or `wss:` unconditionally, plus `http:`/`ws:` for `127.0.0.1` and `localhost`; (3) first-label wildcards (`https://*.example.com`), rejecting only `*`, `https:`, or `*.com`; (4) no quotes/semicolons/commas/spaces/CSP keywords.
- **Why it is a defect:**
  1. **Unconditional loopback access for remote apps:** Rule 2 permits any remote `https://` MCP server to declare `http://127.0.0.1:<port>` or `ws://localhost:<port>` in `connectDomains` / `resourceDomains`. Combined with no entry-count cap, a malicious remote app can reach or port-scan local Ptah servers, dev servers, or databases on loopback.
  2. **Private, link-local, cloud-metadata, and IPv6/alias hosts allowed over `https:`/`wss:`:** Rules 1–4 do not block `https://169.254.169.254`, `https://127.0.0.1`, `https://[::1]`, `https://0.0.0.0`, `https://10.0.0.0/8`, `https://172.16.0.0/12`, `https://192.168.0.0/16`, `https://[fe80::1]`, `https://[fc00::1]`, `https://[::ffff:127.0.0.1]`, `https://sub.localhost` (RFC 6761 resolves `*.localhost` to loopback in Chromium), `https://*.local`, or shorthand/numeric IPv4 forms (`https://2130706433`, `https://0x7f000001`, `https://127.1`, which `new URL()` normalizes to `127.0.0.1`).
  3. **Scheme/wildcard/IDN/size gaps:**
     - `ws:`/`wss:` are accepted in `resourceDomains` (`script-src`, `style-src`, `img-src`, `font-src`, `media-src`) where only `https:` (or scoped dev `http:`) belongs.
     - Rejecting only 1-label suffixes (`*.com`) still allows multi-label public-suffix wildcards (`https://*.co.uk`, `https://*.github.io`, `https://*.cloudfront.net`), IP-literal wildcards (`https://*.127.0.0.1`), and `.localhost` wildcards (`https://*.a.localhost`).
     - `new URL('https://*.bücher.example')` does not reliably punycode wildcarded IDNs and can leave non-ASCII bytes that fail HTTP header serialization or CSP matching; raw input strings must not be interpolated into the header.
     - No limit on domain list length or total CSP header bytes (a malicious server can supply thousands of entries).
- **Concrete fix:**
  1. Validate `resourceDomains` (`https:` only; `http:` loopback ONLY when the Space's own `serverUrl` is a Q4 dev loopback server) separately from `connectDomains` (`https:`/`wss:`; `http:`/`ws:` loopback ONLY in Q4 dev loopback mode, requiring an explicit numeric port or default port, never `:*`).
  2. Parse strictly and serialize only from canonical parsed components: reject any raw string with path (anything beyond optional trailing empty path), `?`, `#`, `user:pass@`, control chars (`[\x00-\x1f\x7f]`), or non-printable chars. For wildcards, strip leading `*.`, parse `https://<suffix>` with `new URL()` to force ASCII punycode and canonical IPv4/IPv6 normalization, and verify the emitted host matches `/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/` (no raw UTF-8, no IP literals).
  3. Block all IP literals (all IPv4 and IPv6 addresses, including private RFC1918, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0`, `::1`, `fc00::/7`, `fe80::/10`, `::ffff:*`) and local suffixes (`localhost`, `*.localhost`, `*.local`, `*.internal`) except explicit Q4 loopback (`127.0.0.1` / `localhost` / `[::1]` only when the Space connection itself is dev loopback).
  4. For wildcards, reject any suffix that is a public suffix (via Public Suffix List check, e.g., eTLD+1 required), any IP literal, or any `.localhost`/`.local` suffix.
  5. Cap each list (e.g., at most 32 domains per list, max 253 chars per hostname, max 8 KiB total CSP header). Record DNS rebinding to private IPs as a remaining risk in section 10.2/10.3.

#### 4. Baseline CSP adds `worker-src 'self' blob:;`, loosening the MCP Apps spec baseline
- **Severity:** Moderate
- **Plan section:** 3.2 (lines 77–92)
- **Evidence:**
  - `mcp-apps-spec-2026-01-26.mdx:277-286` and `1733-1744` set `default-src 'none'` without `worker-src` (blocking workers by default) and state: "No Loosening: Host MAY further restrict but MUST NOT allow undeclared domains."
  - `implementation-plan.md:77` claims "more strict where the spec allows it" while line 88 adds `worker-src 'self' blob:;`. Neither `issue-2016.md` nor the 8 contract points require Web Workers.
- **Why it is a defect:** Permits untrusted app HTML to spawn `blob:` Web Workers (enabling background CPU/memory abuse and harder-to-contain execution) without a spec or product requirement, contradicting the plan's own claim.
- **Concrete fix:** Set `worker-src 'none';` (or omit `worker-src` so `default-src 'none'` governs).

---

### Focus Point 4 — Key handling

#### 5. Key persistence checks `safeStorage.isEncryptionAvailable()` instead of `ISecretStorage.storeProtected()`, allowing Linux `basic_text` (`v10` / hardcoded `"peanuts"`) or plaintext fallback
- **Severity:** Blocking
- **Plan section:** 4.1 (lines 195–197), 12 (Q5, line 489)
- **Evidence:**
  - `implementation-plan.md:195-197`: "Key (in `ISecretStorage`, key `ptah.spaces.appKey.<id>`). `electron-secret-storage.ts` uses `safeStorage`. When `safeStorage.isEncryptionAvailable()` is false, the save fails..."
  - `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:33-43, 58-98, 147-190`: `store()` falls back to `plain:<value>` when encryption is unavailable (lines 152–156), and on Linux without libsecret/kwallet, `safeStorage.isEncryptionAvailable()` can return `true` while using `basic_text` (`v10`, Chrome's public fixed key). That file ALREADY implements `getStorageBackend()`, `getValueProtection()`, and `storeProtected()` (defined in `libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:13-21` and wired in `apps/ptah-electron/src/activation/bootstrap.ts:367-375`).
- **Why it is a defect:** Checking only `isEncryptionAvailable()` and calling `store()` violates Q5 and `issue-2016.md:39` on Linux hosts without a keyring, silently storing the app key under a publicly known encryption key (`v10`) or in plaintext.
- **Concrete fix:** Mandate `secretStorage.storeProtected(key, value)` (never `store()`), require `secretStorage.getStorageBackend?.() === 'protected'` before saving, and check `secretStorage.getValueProtection?.(key) === 'protected'` before reading/using any stored key.

#### 6. `space:*` RPC diagnostics are NOT redacted in `IpcBridge`/`RpcHandler`, `Logger` never calls `redactSecrets`, `StreamableHTTPError` echoes raw HTTP bodies, and live replay exclusion targets the wrong file
- **Severity:** Blocking
- **Plan section:** 4.1 (lines 203–212), 4.2 (lines 227–232), 4.5 (line 291), 9 (B2a, line 420)
- **Evidence:**
  - `apps/ptah-electron/src/ipc/ipc-bridge.ts:672-676`: hardcodes `{ source, diagnostics: 'default' }` for every local renderer RPC; `libs/backend/vscode-core/src/messaging/rpc-handler.ts:250-350` has no per-method `diagnostics: 'redacted'` setting. On an uncaught error, `rpc-handler.ts:337-349` logs the full `Error` to `Logger`, sends it to **Sentry** (`this.reportToSentry`), and returns `errorObj.message` to the renderer.
  - `libs/backend/vscode-core/src/logging/logger.ts:19-38` and `libs/backend/platform-electron/src/implementations/electron-output-channel.ts:33-44` NEVER call `redactSecrets()`. `redactSecrets()` (`apps/ptah-electron/src/services/diagnostics/log-redaction.ts:59`) is only used by `ProcessLifecycleRecorder` for renderer console lines (`apps/ptah-electron/src/services/diagnostics/process-lifecycle-recorder.ts:78`) and `scenario-sanitizer.ts`.
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:317, 353`: `StreamableHTTPError.message` embeds the entire raw HTTP error body (`Error POSTing to endpoint: ${... ?? text}`).
  - `apps/ptah-electron/src/replay/replay-recorder.ts:12-19` (`isReplayExcludedRpc`) — not `scenario-sanitizer.ts` — prevents live recording of `space:saveConnection` (with the key) to disk.
- **Why it is a defect:**
  1. If an app server, proxy, or error page echoes request headers or the bare key token in a 4xx/5xx body, `StreamableHTTPError.message` captures it. Logging it, letting `RpcHandler` report it to Sentry, or copying it into `data.reason` (4.2 line 230) or the `invalid` UI message (4.5 line 291) leaks the app key to disk logs, Sentry, the renderer, and the Space iframe — violating `issue-2016.md:39`.
  2. Adding `ptah.spaces.appKey.` to `log-redaction.ts` only matches the storage key identifier, not an arbitrary echoed token string, and does not run on `Logger` output at all.
  3. Leaving `space:*` out of `isReplayExcludedRpc()` in `replay-recorder.ts:12-19` allows replay recording to capture `space:saveConnection`'s `key` parameter.
- **Concrete fix:**
  1. Never log, send to Sentry, or return raw `StreamableHTTPError.message`, upstream HTTP bodies, or raw `fetch` error text. Map all transport errors in `AppConnectionManager` to a closed set of static reason codes (`unauthorized`, `timeout`, `network`, `http-error`, `invalid-response`).
  2. Add per-method redacted diagnostics support in `RpcHandler` (or pass `diagnostics: 'redacted'` from `IpcBridge` for `space:*`) and suppress Sentry reporting of raw `space:*` error objects.
  3. Add `method.startsWith('space:')` to `isReplayExcludedRpc()` in `apps/ptah-electron/src/replay/replay-recorder.ts:12-19` (and mark `MESSAGE_TYPES.SPACE_NAVIGATE` desktop-only for `filterReplayPush`), and add `replay-recorder.ts` to B2a's write set.

#### 7. Key retargeting via `space:saveConnection` and same-origin path redirects forwarding `Authorization: Bearer`
- **Severity:** Serious
- **Plan section:** 4.1 (line 198), 4.2 (lines 221–223), 10.2 (line 455)
- **Evidence:**
  - `implementation-plan.md:198`: `space:saveConnection { name, serverUrl, key? }` makes `key` optional and does not restrict changing `serverUrl` on an existing connection. `implementation-plan.md:455` explicitly includes "Compromised shell renderer" in the threat model and asserts "key stays in main."
  - `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:111-112` explicitly models this threat class for LLM providers ("Secrets: redirecting a stored key to a new endpoint").
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/shared/transport.js:40-68` (`followWithinOrigin`) and `client/streamableHttp.js:97-102, 300-310`: SDK 1.32.2 blocks cross-origin redirects by default (`redirectPolicy: 'same-origin'`), **but** follows up to 5 same-origin `307`/`308` POST redirects (and `http://host` → `https://host` on default ports) and same-origin GET SSE redirects to *any path* on that origin with `Authorization: Bearer <key>` attached.
- **Why it is a defect:**
  1. If `space:saveConnection` allows updating `serverUrl` without clearing the stored key, a compromised shell renderer can retarget an existing connection to an attacker endpoint and exfiltrate the stored app key from the main process.
  2. On a shared/multi-tenant reverse proxy origin (`https://proxy.example/app-a` returning `307 Location: /other-tenant`), `followWithinOrigin` forwards `Authorization: Bearer <key>` to another path on the same origin (and replays the POST body; see Finding 8).
  3. `serverUrl` validation rules (rejecting embedded `user:pass@`, fragments, and non-`https:` outside Q4 loopback) are not specified in 4.1.
- **Concrete fix:**
  1. Make `serverUrl` immutable on an existing connection (changing the URL requires creating a new connection or explicitly deletes the stored secret and rotates `connectionId`). Validate `serverUrl` strictly (`https:`, or Q4 `http://127.0.0.1[:port]` / `http://localhost[:port]`, no credentials, no hash).
  2. Pass a custom `fetch` wrapper to `StreamableHTTPClientTransport` that forces `redirect: 'error'` on **all** requests (covering both `send()` and `_startOrAuthSse()`, since `streamableHttp.js:97` does not spread `this._requestInit` into GET SSE `init`), refusing all redirects outright.

---

### Focus Point 5 — Single delivery of `tools/call`

#### 8. HTTP 404 session expiry wedges the connection, dropped SSE POST streams hang for 60 s under `maxRetries: 0`, per-request `AbortSignal` does not abort `fetch()`, and `307`/`308` redirects replay POSTs
- **Severity:** Serious
- **Plan section:** D4–D5 (lines 18–19), 4.2 (lines 218–235), 4.5 (lines 284–292), 7.1 (lines 371–375)
- **Evidence:**
  - `issue-2016.md:148` (Contract point 1): "Ptah must not retry `tools/call` from an app after a timeout or a lost connection."
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/shared/transport.js:55-68`: `followWithinOrigin` automatically re-sends POST requests up to 5 times on same-origin `307`/`308` redirects.
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:353, 464`: on HTTP 404 (MCP Streamable HTTP expired session after server restart), `send()` throws `StreamableHTTPError(404)` (no retry) **without clearing `this._sessionId`**; `this._sessionId` is only cleared by `terminateSession()`.
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:146-168, 224-262, 389` and `shared/protocol.js:280-299`: when a server answers `tools/call` with `Content-Type: text/event-stream` and the stream disconnects before delivering the JSON-RPC result, `_handleSseStream` calls `_scheduleReconnection`, which with `maxRetries: 0` only invokes `this.onerror(...)` and **never calls `this.close()` / `this.onclose()`**. Because `Protocol._onerror` does not reject `_responseHandlers` (only `_onclose` does), `client.request()` hangs for the full 60 s timeout instead of failing promptly.
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/shared/protocol.js:750` and `client/streamableHttp.js:308`: `Protocol.request()` does not forward `options.signal` to `transport.send()`, and `streamableHttp.js:308` passes only the transport-wide `this._abortController?.signal` to `fetch()`.
- **Why it is a defect:**
  1. Same-origin `307`/`308` redirects silently send `tools/call` multiple times.
  2. When an app server restarts and returns HTTP 404 for the stale `mcp-session-id`, Plan 4.2 neither maps 404 nor resets the transport, leaving the Space permanently broken until idle close; conversely, any naive reconnect-and-retry helper would silently double-deliver `tools/call`.
  3. On SSE-streaming MCP servers, a dropped TCP connection during `tools/call` hangs for 60 s instead of returning an error to the app (and then fires `notifications/cancelled`).
  4. A timed-out or Space-closed `tools/call` leaves its underlying HTTP `fetch()` socket open until the server closes it or the entire transport closes.
- **Concrete fix:**
  1. Force `redirect: 'error'` in the custom `fetch` wrapper (Finding 7) so every POST is transmitted at most once.
  2. On `StreamableHTTPError(404)`: return the error to the app **without retrying** the failed `tools/call`, and dispose/reset the `Client` + `StreamableHTTPClientTransport` so the *next* user/app request cleanly runs `initialize` with a new session ID.
  3. Detect SSE POST stream termination/error (via `transport.onerror` or wrapping the response body stream in the custom `fetch` wrapper) so an aborted SSE response rejects the pending request immediately instead of hanging 60 s; test both JSON and SSE response drops in B1/B2b.
  4. Bind a per-request `AbortController` inside the custom `fetch` wrapper (aborted on per-request 60 s timeout or Space-instance abort) so cancelled/timed-out requests actually abort the underlying HTTP socket.

---

### Focus Point 6 — The shared `session.defaultSession`

#### 9. `session.defaultSession` leaks cookies/cache across Spaces and the shell, orphans deleted Space storage on disk, and misstates the CDP automation window's partition
- **Severity:** Serious
- **Plan section:** D1 (line 15), 3.1 (lines 60–62), 10.3 item 1 (lines 461–463)
- **Evidence:**
  - `implementation-plan.md:461-463` states the frame shares `session.defaultSession` with "the shell and the CDP automation window (TASK_2026_519)." In fact, `apps/ptah-electron/src/services/electron-browser-capabilities.ts:504-519` ALREADY isolates the CDP automation window in `partition: 'ptah-browser-tool'` (the comment in `apps/ptah-electron/src/windows/permission-policy.ts:110-115` is stale).
  - Meanwhile, the main window (`apps/ptah-electron/src/windows/main-window.ts:56-62`, whose CSP at `apps/ptah-electron/scripts/copy-renderer.js:161` allows `img-src 'self' https: data: blob:`), detached child windows (`apps/ptah-electron/src/windows/create-child-window.ts:19-25`), `ptah-artifact:` frames, and all `ptah-space:` frames all share `session.defaultSession`.
  - `implementation-plan.md:60-62` claims "a removed and re-added connection gets a new origin with empty storage," but no deletion path clears `ptah-space://<oldHost>` storage or cookies.
- **Why it is a defect:**
  1. Cookies set by `connectDomains`/`resourceDomains` persist in `session.defaultSession` across Spaces (all hosted under the same `file:` top-level frame), survive connection removal/re-add, and are sent on shell `https:` image loads (`copy-renderer.js:161`).
  2. Shared HTTP cache permits cross-Space and Space-to-shell cache probing.
  3. Deleting a connection orphans the old `ptah-space://<oldHost>` `localStorage`/`IndexedDB` on disk in `userData` indefinitely, retaining sensitive dashboard records.
  4. D1 dismissed `WebContentsView` purely on process isolation (`security-evidence.md:154`) without weighing per-Space `session.fromPartition(...)` isolation, which becomes critical once `frameDomains` (nested `https:` frames able to register service workers and use ambient cookies) lands after M1.
- **Concrete fix:**
  1. Correct 10.3 item 1: remove the inaccurate CDP automation window claim (`ptah-browser-tool` is already isolated) and accurately state the shared boundary (shell, detached child windows, artifacts, and all Spaces).
  2. If retaining `<iframe>` for M1 (D1):
     - Install `session.defaultSession.webRequest` hooks (`onBeforeSendHeaders` / `onHeadersReceived`) that strip `Cookie` and `Set-Cookie` on requests initiated by `ptah-space:` frames (verify first that the M1 app does not rely on browser cookies for `connectDomains`; MCP auth uses the main-process Bearer key).
     - On connection deletion, call `session.defaultSession.clearStorageData({ origin: 'ptah-space://<host>' })` for every Space `<host>` belonging to that connection so sensitive data is wiped from `userData`.
  3. Record per-Space `WebContentsView` with `partition: 'persist:ptah-space-<id>'` as a prerequisite evaluation before M2 enables `frameDomains` or `permissions.clipboardWrite`.

---

### Additional Findings (Spec compliance, contract points, batches, threat model)

#### 10. Missing MCP Apps client capability negotiation (`io.modelcontextprotocol/ui`)
- **Severity:** Serious
- **Plan section:** D3 (line 17), 4.2 (lines 218–223)
- **Evidence:**
  - `mcp-apps-spec-2026-01-26.mdx:53, 1496-1554`: "As an extension, MCP Apps is optional and must be explicitly negotiated... Clients advertise MCP Apps support in the initialize request using the extension identifier `io.modelcontextprotocol/ui`" with `{ mimeTypes: ["text/html;profile=mcp-app"] }`. Servers using `@modelcontextprotocol/ext-apps/server`'s `getUiCapability(clientCapabilities)` omit UI tool metadata if absent.
  - `node_modules/@modelcontextprotocol/sdk/dist/esm/types.js:457` already supports `extensions` on `ClientCapabilitiesSchema`.
  - `implementation-plan.md:218-223` does not pass `capabilities.extensions['io.modelcontextprotocol/ui']` when initializing `Client`.
- **Why it is a defect:** Spec-compliant MCP Apps servers will degrade to text-only tools without `_meta.ui`, breaking Space discovery completely.
- **Concrete fix:** Pass `capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }` to `new Client(...)` in `AppConnectionManager` and assert it in B2b tests.

#### 11. `ui/open-link` cites `isSafeExternalUrl`, which permits `http:` and `mailto:` instead of `https:` only — and lacks a per-method throttle
- **Severity:** Serious
- **Plan section:** 3.4 (lines 147–149, 172)
- **Evidence:**
  - `issue-2016.md:26`: "`ui/open-link` opens `https:` links in the system browser."
  - `implementation-plan.md:172`: "`https:` only, through the existing safe check (`window-guards.ts:52-56`, `isSafeExternalUrl`)."
  - `apps/ptah-electron/src/windows/navigation-policy.ts:19, 67-70`: `EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:'])`.
- **Why it is a defect:** Reusing `isSafeExternalUrl` silently allows `http:` (including `http://127.0.0.1:<port>` opened in the user's real browser with all their cookies) and `mailto:`. Moreover, the bridge's 50 msg/sec (burst 100) limit allows a malicious Space to burst-spawn up to 100 system browser tabs via `shell.openExternal`.
- **Concrete fix:** Write a dedicated `isAllowedSpaceExternalUrl(url)` check requiring `parsed.protocol === 'https:'` with no credentials (and blocking loopback/private IPs), and apply a tight per-method rate limit (e.g., max 1/sec, burst 2) or user confirmation for `ui/open-link`.

#### 12. Missing `'space:'` in `ALLOWED_METHOD_PREFIXES` (`rpc-handler.ts`) and B2a write set
- **Severity:** Moderate
- **Plan section:** 9 (batch B2a, line 420)
- **Evidence:** `libs/backend/vscode-core/src/messaging/rpc-handler.ts:53-112, 216-222` rejects `registerMethod()` for any prefix not in `ALLOWED_METHOD_PREFIXES`. `'space:'` is absent, and `vscode-core` is not in B2a's write set or projects list.
- **Why it is a defect:** `space-rpc.handlers.ts` will throw `Invalid method name` at boot/test time.
- **Concrete fix:** Add `libs/backend/vscode-core/src/messaging/rpc-handler.ts` (adding `'space:'` plus Finding 6's redaction support) to B2a's write set and `vscode-core` to B2a's projects.

#### 13. Protocol and lifecycle inconsistencies: JSON-RPC notifications, `size-changed`, `visibility` default, manifest timer vs idle close, and agent tool profile
- **Severity:** Moderate
- **Plan section:** 3.4 (lines 150–182), 4.2 step 6 (line 234), 4.3 (lines 240, 248–249), 5.2 (lines 316–319), 6 (line 353)
- **Evidence:**
  - `implementation-plan.md:152, 182` specifies returning `-32601` for unknown methods including `notifications/message` (a notification with no `id`), and omits `ui/notifications/size-changed` which the MCP Apps SDK sends automatically on resize (`mcp-apps-spec-2026-01-26.mdx:733`).
  - `mcp-apps-spec-2026-01-26.mdx:328` specifies that omitted `_meta.ui.visibility` defaults to `["model", "app"]`; Plan 3.4 line 170 does not specify how omitted `visibility` is handled.
  - `implementation-plan.md:249` refreshes manifests "every 60 seconds for each connected app while Ptah runs", contradicting `implementation-plan.md:234` ("Close the transport when the last Space of the connection closes and no manifest timer needs it for 5 minutes") and hammering servers in `unauthorized` (401) state.
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-tool-profile.ts:9-13` and `effective-tool-list.ts:137-139` gate Apps-only tools via `APPS_ONLY_TOOL_NAMES`; Plan 5.2 & 6 do not state whether `ptah_space_*` belong there or why `ptah_space_get_state` (`read` class) remains callable by `lane-report`/`read-only` callers.
- **Why it is a defect:** Replying with `-32601` to notifications violates JSON-RPC 2.0; omitting `size-changed` risks noisy drops/errors with standard SDK apps; undefined omitted-`visibility` handling risks breaking spec-compliant servers; the 60 s timer makes idle-close unreachable and spams 401 endpoints; unlisted profile gating pollutes coding sessions' tool lists.
- **Concrete fix:**
  1. Never send JSON-RPC error replies to notifications (messages without `id`); accept and no-op `ui/notifications/size-changed` (and send updated `containerDimensions` in `host-context-changed` on container resize).
  2. Document explicitly that omitted `_meta.ui.visibility` defaults to `["model", "app"]` per spec line 328 (while explicit `["model"]` or `[]` is denied).
  3. Pause the 60 s manifest timer when the connection is `unauthorized` and define when background polling stops so 4.2 step 6 is reachable.
  4. Specify `APPS_ONLY_TOOL_NAMES` (or Space-dock profile) membership for `ptah_space_get_state` / `ptah_space_navigate` and deny CLI lanes and external clients on *both* tools.

#### 14. `space:bindSession` snapshot sequencing and stale-selection clearing
- **Severity:** Minor
- **Plan section:** 5.3 (lines 331–341)
- **Evidence:** `implementation-plan.md:334-337` sends the frozen chip snapshot via `space:bindSession` when the user sends a message; `issue-2016.md:108` requires sending selection labels only with the user's next message after showing what is shared.
- **Why it is a defect:** If `space:bindSession` races with the send-message RPC, `ptah_space_get_state` can read a stale selection from the previous turn even after the user turned **Share selection** off or dismissed the chip.
- **Concrete fix:** Require awaiting `space:bindSession` before dispatching the chat turn (or include the frozen snapshot atomically in the send payload) and explicitly clear `selection: []` in `SpaceStateService` whenever sharing is off or dismissed.

---

## Checked and no defect found

1. **Shell (`file:`) vs Space (`ptah-space:`) origin separation:** Shell runs on `file:` (`apps/ptah-electron/src/windows/permission-policy.ts:6`, `main-window.ts:71`); `ptah-space:` is registered as `standard: true, secure: true`. They cannot share an origin.
2. **Hash bit-strength for distinct inputs:** 26 base32 chars = 130 bits of SHA-256 (~2^65 birthday bound), within the 63-char DNS label limit; random UUID `connectionId` separates distinct connections to the same `serverUrl.origin` and re-added connections (subject to Findings 1 and 9).
3. **Permission policy denies `ptah-space:` frames:** Verified in `apps/ptah-electron/src/windows/permission-policy.ts:41-65, 132-162` — `allows()` requires `isMainFrame: true`, `contents === shellContents`, and `isRendererDocument(...)` matching the shell's `file:` document, so all permission requests/checks from `ptah-space:` subframes fail closed.
4. **Cross-origin redirect protection in `@modelcontextprotocol/sdk` 1.32.2:** Verified in `node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:30, 98-102, 310` and `shared/transport.js:40-89` — default `redirectPolicy` is `'same-origin'` using `redirect: 'manual'` and `isWithinOrigin()`, so cross-origin redirects are not followed and do not leak `Authorization` cross-origin (same-origin path redirects remain covered in Finding 7).
5. **No 401/403 retry without `authProvider` (D4):** Verified in `streamableHttp.js:318, 340, 353` — with no `authProvider`, 401 and 403 throw `StreamableHTTPError` immediately with zero retries.
6. **`CallToolResult` passthrough of `structuredContent` (Contract point 8):** Verified in `node_modules/@modelcontextprotocol/sdk/dist/esm/types.js:100-106, 1289-1318` — `ResultSchema` is `z.looseObject` and `structuredContent` is `z.record(z.string(), z.unknown()).optional()`, preserving app-defined fields unchanged.
7. **Service workers on `ptah-space:`:** `allowServiceWorkers: false` in `protocol.registerSchemesAsPrivileged` (`node_modules/electron/electron.d.ts:23497`) blocks service worker registration on `ptah-space:` origins.
8. **Detached child window RPC isolation:** `DISPLAY_WINDOW_ALLOWED_METHODS` (`apps/ptah-electron/src/ipc/ipc-bridge.ts:156-165`) is an explicit allowlist, preventing detached Display/Git windows from invoking `space:*` RPCs.
9. **Fixed issue-2016 names and versions:** `ptah.live/space` v1, `text/html;profile=mcp-app`, `protocolVersion: "2026-01-26"`, all extension message names, and `error.data.httpStatus: 401` match `issue-2016.md` without unauthorized changes.
10. **Unverified (runtime-only):** Whether Electron 44 / Chromium allows `<script type="module" src="https://...">` CORS fetches from a custom scheme registered with `corsEnabled: false` (`implementation-plan.md:57` vs `109-114`, `465-467`). Marked **unverified** (read-only review; no build or E2E run). B3 should test `corsEnabled: false` vs `true` explicitly with the cross-port module/font asset server.

## Decisions

- **Q4 (loopback `http:`/`ws:`):** Only permit `http:`/`ws:` for `127.0.0.1`, `localhost`, or `[::1]` in `resourceDomains`/`connectDomains` when the Space's own `serverUrl` is itself a development loopback origin — never for remote `https:` Spaces (Finding 3).
- **Q5 (missing OS secure storage):** Enforce `ISecretStorage.storeProtected()` + `getStorageBackend() === 'protected'` + `getValueProtection() === 'protected'`, refusing both plaintext and Linux `basic_text` (`v10`) backends (Finding 5).
- **Redirects and single delivery (D4/D5/Contract 1):** Reject all HTTP redirects (`redirect: 'error'` via custom `fetch`), treat HTTP 404 session expiry as return-error + reset-for-next-call without retry, and wire SSE disconnect + per-request `AbortController` cancellation (Findings 7 and 8).
- **C1–C7:** C1 (`-32001` with `data.httpStatus: 401`), C2 (supersede older early `navigate` with `-32003`), C3 (send initial `visibility-changed` after `initialized`), C4 (CORS `*` for static modules), C5 (`resources/read` 5 MiB limit), C6 (keep `strictMcpConfig` unchanged under D3), and C7 (host calls launch tool) are sound and require no changes beyond the findings above.
