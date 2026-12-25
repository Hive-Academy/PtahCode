# Implementation plan — Spaces, milestone 1 (issue 2016)

Inputs: `task-description.md` (acceptance criteria, M1 map), `security-evidence.md` (live attack
run), the issue and its comment (8 contract points), and MCP Apps spec 2026-01-26
(`modelcontextprotocol/ext-apps`, `specification/2026-01-26/apps.mdx`, cited below as "spec
line N"). Earlier research is reused, not repeated: TASK_2026_490 (host duties), TASK_2026_496
(one owner for each connection), TASK_2026_497 (containment and attack pages).

Electron is the only host in this plan. The VS Code extension is out of scope.

## 1. Decisions

| # | Decision | Evidence | Tag |
| --- | --- | --- | --- |
| D1 | The app runs in an `<iframe>` in the shell renderer. A new privileged scheme `ptah-space:` serves it. Each (server, connection) pair gets its own host, so its own origin. The frame has `sandbox="allow-scripts allow-same-origin"`. No `WebContentsView`. | `security-evidence.md` probe 2: a cross-origin custom-scheme frame runs in its own renderer process. Probe 3: an opaque origin defeats the bridge sender check. Issue item "own origin for each server and connection". | lane-proposed, evidence-backed |
| D2 | The frame CSP follows the spec. `resourceDomains` adds to `script-src`, `style-src`, `img-src`, `font-src` and `media-src`. `connectDomains` adds to `connect-src`. This replaces the TASK_2026_497 rule "metadata never adds `script-src`". | Spec lines 114-135, 274-286. Contract point 7 needs cross-origin ES modules and font hosts. | user-requested (contract) |
| D3 | The app connection is a plain MCP client (`@modelcontextprotocol/sdk` 1.32.2, `Client` and `StreamableHTTPClientTransport`) in the Electron main process. It is never in an SDK `mcpServers` map, a CLI lane config, the MCP gateway (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/`), the Ptah MCP server or `execute_code`. | Issue section 2. Spec lines 395-402. | user-requested |
| D4 | The app key goes in a static `Authorization: Bearer` header through `requestInit.headers`. The plan does not pass an `authProvider`. | With an `authProvider`, the SDK answers a 401 with an auth flow and then **sends the same message again** (`node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:328-347`, `return this.send(message)`). That breaks contract point 1. Without an `authProvider`, a 401 throws `StreamableHTTPError` with `code: 401` and no retry. | lane-proposed, evidence-backed |
| D5 | `reconnectionOptions.maxRetries` is `0`. | The SDK can resume a dropped POST response stream with `Last-Event-ID` (`streamableHttp.js:231-262`). A resume does not send the request again, but it hides a lost connection from the app. With `0`, the app gets the error (contract point 1). | lane-proposed |
| D6 | Space state for the agent lives in the main process, in a `SpaceStateService` in `vscode-lm-tools`, modeled on `SurfaceStateService` (`libs/backend/vscode-lm-tools/src/lib/surface/surface-state.service.ts:138`) and the surface tools (`mcp-core/surface-tools.ts`, `surface-tool-handlers.ts`). | The surface tools already bind state to the trusted caller session (`protocol-dispatcher.ts:523-542`, `_callerSessionId`) and push changes to the renderer (`surface/surface-push.ts:17-26`). | project pattern |
| D7 | Electron-only RPC follows the display-window pattern: a port interface in `platform-core` with a `PLATFORM_TOKENS` entry, an Electron implementation in `apps/ptah-electron`, a strict Zod boundary in `libs/backend/rpc-handlers`, and `HOST_ONLY` in the remote capability registry. | `libs/backend/rpc-handlers/src/lib/handlers/display-window-rpc.handlers.ts:1-30`, `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:99`. | project pattern |
| D8 | Renderer code goes in a new lib `libs/frontend/spaces` (tags as the other Electron-only surface libs, for example `mcp-apps-page`). Contracts go in `libs/shared/src/mcp-apps-contracts/space-*.ts`. | Lib boundaries: renderer libs may import `shared`, not backend libs. | project pattern |
| D9 | Space records, last paths and manifests (no secrets) go in `IStateStorage` (global). The key goes in `ISecretStorage` (`libs/backend/platform-core/src/interfaces/secret-storage.interface.ts:9-38`), implemented by `electron-secret-storage.ts` with Electron `safeStorage`. | Existing pattern: window bounds in `IStateStorage` (`apps/ptah-electron/src/windows/main-window.ts:37,111`). | project pattern |
| D10 | One origin for each connection; each Space of that connection gets its own path (R4). The Gemini review proposed one origin for each Space. | Parent decision: keep the issue rule "own origin, separate for each server and connection". Sibling Spaces share key and tools, so no trust boundary is crossed. | parent decision |
| D11 | A wrapper `spaceFetch` forces `redirect: "error"` on every request and aborts each POST on its own. | SDK GET path ignores `requestInit.redirect` (`streamableHttp.d.ts:89`); `Protocol.request` does not pass its signal to `fetch` (Gemini finding 8). | evidence-backed |

## 2. Architecture

```text
 ┌──────────────── Electron main process ────────────────────────────────┐
 │ SpaceConnectionStore ── IStateStorage (records, last path)            │
 │        │               └ ISecretStorage (app key, write-only)        │
 │ AppConnectionManager ── MCP Client ── Streamable HTTP ──► app server  │
 │   (discovery, manifest timer, launch, appRequest, no retry)           │
 │ SpaceDocumentRegistry ── ptah-space: protocol handler (CSP header)    │
 │ SpaceStateService (vscode-lm-tools) ◄── ptah_space_get_state          │
 │        │                            ◄── ptah_space_navigate           │
 │ space-rpc.handlers (rpc-handlers) ◄──── RPC ────┐   push ───┐        │
 └──────────────────────────────────────────────────│───────────│────────┘
 ┌──────────────── Shell renderer (file:) ──────────│───────────▼────────┐
 │ SpacePageComponent ── menu rail ── SpaceFrameHost ── SpaceBridge      │
 │                                     │ postMessage (source + origin)  │
 │   ┌─────────────────────────────────▼───────────────────────────────┐ │
 │   │ <iframe sandbox="allow-scripts allow-same-origin"               │ │
 │   │   src="ptah-space://<host>/index.html">  (own renderer process) │ │
 │   └─────────────────────────────────────────────────────────────────┘ │
 └───────────────────────────────────────────────────────────────────────┘
```

The renderer never holds the key. The frame never sees the key or the app connection. The agent
sees only the two Space tools, and they read only what the user shares.

## 3. MCP Apps host

### 3.1 Scheme and origin

- Register `ptah-space` with `protocol.registerSchemesAsPrivileged` beside
  `registerArtifactScheme()` (`apps/ptah-electron/src/artifacts/artifact-protocol.ts:20-27`),
  before `app.whenReady()`. Privileges: `standard: true`, `secure: true`, `corsEnabled: false`,
  `supportFetchAPI: false`, `allowServiceWorkers: false`, `bypassCSP: false`.
- Host: the first 26 characters of RFC 4648 base32(SHA-256(`JSON.stringify([connectionId,
  serverUrl.origin])`)), lower case, so always `[a-z2-7]{26}`. The protocol handler and the frame
  guard check this pattern before any lookup. The connection id is a random UUID made when the user adds the connection. So two
  connections to the same server get two origins, and a removed and re-added connection gets a new
  origin with empty storage.
- One connection can have more than one launch tool, so more than one Space shares one host (R4).
  The issue requires one origin for each connection, so the host stays the same, and each Space
  gets its own path: `ptah-space://<host>/s/<spaceKey>/index.html`. `spaceKey` is the first 16
  characters of base32(SHA-256(launch tool name)), lower case. `SpaceDocumentRegistry` holds one
  entry for each (host, spaceKey). Two Spaces of one connection can be open at the same time,
  each in its own frame with its own bridge.
- Two frames of one origin can reach each other's DOM (`parent.frames`), so one Space can act in
  the name of a sibling Space of the same connection. Both use the same app connection, the same
  key and the same app-visible tools, so this does not cross a trust boundary. The threat model
  records it.
- The handler (`apps/ptah-electron/src/spaces/space-protocol.ts`) answers only
  `GET ptah-space://<host>/s/<spaceKey>/index.html` with no query, hash, user, password or port
  (same checks as `artifact-protocol.ts:41-53`). It serves the document only while
  `SpaceDocumentRegistry` holds an open entry for that (host, spaceKey). Any other request is a
  404.
- Headers: `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, and the CSP from 3.2.
- The document is the `text` or the decoded `blob` of the `resources/read` result for
  `_meta.ui.resourceUri` (spec lines 233-269). The handler checks `mimeType ===
  "text/html;profile=mcp-app"` and a size limit of 5 MiB.

### 3.2 CSP builder

A pure function `buildSpaceCsp(meta)` in `libs/shared/src/mcp-apps-contracts/space-csp.ts`.

Baseline (spec lines 274-284, more strict where the spec allows it, line 286):

```text
default-src 'none';
script-src 'self' 'unsafe-inline' <resourceDomains>;
style-src 'self' 'unsafe-inline' <resourceDomains>;
img-src 'self' data: <resourceDomains>;
font-src 'self' data: <resourceDomains>;
media-src 'self' data: <resourceDomains>;
connect-src <connectDomains or 'none'>;
frame-src 'none';
object-src 'none';
base-uri 'self';
form-action 'none';
worker-src 'none';
```

Rules for each origin in `connectDomains` and `resourceDomains`:

1. It must parse as an origin with no path, query or credentials. The host is compared in its
   ASCII (punycode) form, lower case, with no trailing dot.
2. The app server class decides the allowed hosts (R1):
   - **Public app server** (its URL host is not loopback): only `https:` and `wss:`. A host that is
     a literal loopback, private, link-local, unique-local, CGNAT or cloud-metadata address is
     rejected: `127.0.0.0/8`, `0.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
     `169.254.0.0/16`, `100.64.0.0/10`, `::1`, `::`, `fc00::/7`, `fe80::/10`, IPv4-mapped forms
     of these, and the names `localhost`, `*.localhost`, `*.localdomain`, `*.lan`, `*.home`,
     `metadata.google.internal`.
   - **Development app server** (its URL host is `127.0.0.1`, `::1` or `localhost`, question Q4):
     in addition, `http:` and `ws:` origins on `127.0.0.1` and `localhost`. A CSP host source
     cannot name `::1`, so `[::1]` is rejected. The Space entry shows a
     "development" badge.
   - Remaining limit: a CSP host list holds names, not addresses. A public DNS name that resolves
     to a private address (or that changes its answer later, "DNS rebinding") passes this rule.
     The host cannot close this gap with CSP. B8 documents it.
3. A wildcard is allowed only as the whole first label of the host (`https://*.example.com`,
   spec line 129). A bare `*`, a scheme alone (`https:`), a wildcard in another label and a
   wildcard directly above a public suffix (`*.com`, `*.co.uk`, `*.github.io`,
   `*.workers.dev`) are rejected (S2). The check uses the public suffix list through `tldts`
   (in the tree today only as a transitive dependency; B0 adds it as a direct dependency). The
   check runs in the main process, where the CSP is built, so the renderer bundle does not grow.
4. No quotes, semicolons, commas, spaces or CSP keywords (`'unsafe-eval'`,
   `'wasm-unsafe-eval'`, `'unsafe-hashes'`, `'strict-dynamic'`, nonces, hashes) and no `data:`,
   `blob:`, `filesystem:` or `ptah-*:` schemes. This stops a value from adding a directive or a
   keyword.
5. A rejected value is dropped. The host logs one warning with the value and the reason (spec line
   287, "Audit Trail"). The host never widens the baseline for a rejected value.
6. `resourceDomains` accepts only `https:` (and `http:` loopback for a development server).
   `ws:` and `wss:` are valid only in `connectDomains`.
7. For a public app server, every IP literal is refused, after `new URL()` normalization, so
   short and numeric forms (`127.1`, `2130706433`, `0x7f000001`) and IPv4-mapped IPv6 are caught.
   The names `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.home.arpa`, `*.localdomain`, `*.lan`, `*.home` and every
   single-label host (`https://intranet`) are refused too.
8. Each list holds at most 32 origins, each host at most 253 characters, and the whole CSP at
   most 8 KiB. The builder writes the header only from the parsed and validated parts (scheme,
   ASCII host, port), never from the raw input string.
9. The connection details page lists the accepted `connectDomains` and `resourceDomains` and
   the rejected values with their reasons (S1). When a new resource read returns a different list,
   the Space header shows "This app changed the hosts it may contact" with a link to the details.
   M1 shows the change. It does not ask for approval.

M1 ignores `frameDomains` (`frame-src 'none'`, "later" in the M1 map) and `baseUriDomains`
(`base-uri 'self'`). Both log one warning when present.

Cross-origin ES modules (contract point 7): a `<script type="module" src="https://cdn…">`
request is always a CORS request. Chromium sends `Origin: ptah-space://<host>`. The asset server
must answer with `Access-Control-Allow-Origin: *` (or that exact origin). The first app's stand-in
host uses an opaque origin and sends `Origin: null`, so an asset server that allows only `null`
fails in Ptah. Batch B3 proves the module and font load with the sample app's asset server on a
second loopback port. See "Contract points" C4.

### 3.3 Frame guard, shell CSP and permissions

- Shell CSP: `apps/ptah-electron/scripts/copy-renderer.js:169` changes
  `frame-src ptah-artifact: blob:` to `frame-src ptah-artifact: ptah-space: blob:`.
- Frame guard (main process, main window only, not the windows of `create-child-window.ts:27`):
  a `will-frame-navigate` rule allows a `ptah-space:` URL only for the first mount. The
  conditions are: `event.initiator` is the shell main frame, `event.frame.parent` is the shell
  main frame, the frame has no document yet (`about:blank` or empty URL), and
  `SpaceDocumentRegistry` holds an open entry for that (host, spaceKey)
  (`electron.d.ts:24612-24639` gives `frame` and `initiator`). Every later navigation in a frame
  that holds a `ptah-space:` document, or that such a frame starts, is cancelled. Main then pushes
  a teardown notice for that Space to the renderer.
- One-shot document: `SpaceDocumentRegistry` serves a document one time for each launch. A
  reload gets a 404 with no script. Main also watches `did-frame-navigate` and
  `did-fail-load` for Space frames and pushes a teardown on any commit other than the first one.
  So the renderer no longer depends on a count of DOM `load` events (Gemini finding 2).
- A space frame can still try to load another open Space host (probe 3). The bridge refuses its
  messages (3.4, rule 2), and the frame host tears the frame down on a second load (3.4, rule 8).
- Permissions: `installPermissionPolicy` (`permission-policy.ts:118-202`) already denies every
  request that is not from the shell main frame (`isMainFrame: z.literal(true)`, line 42). The
  live run confirmed the denial for app-origin frames (`security-evidence.md`,
  `iso-permission-denial` and `permission-request`). M1 adds a test that asserts the denial for a
  `ptah-space:` frame. `permissions.clipboardWrite` stays denied in M1 ("later").
- The iframe gets `allow=""` (no Permissions Policy features), `referrerpolicy="no-referrer"`
  and `loading="eager"`.

### 3.3a WebRTC (R5)

CSP `connect-src` does not govern `RTCPeerConnection` in Chromium, and the CSP `webrtc`
directive is not a control that the plan can rely on. Ptah has no WebRTC code of its own (no
`RTCPeerConnection` in `libs/` or `apps/`), so an app-wide setting has no feature cost.

- Control: the main process calls `webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`
  on the shell window (and on the Display window) before the first load. The policy applies to the
  child frames of that `WebContents`, the Space frame included.
- B3 adds an e2e probe: the Space frame runs `RTCPeerConnection` with a STUN server, a TURN server
  over TCP and a local data channel. Loopback listeners in the test process count each packet and
  connection that leaves the frame. The test asserts the result that the parent session accepted.
- Any path that the control does not close is an owner decision (question Q8).

### 3.3b The shared `defaultSession`

An iframe uses the session of its parent `WebContents`, so the Space frame shares
`session.defaultSession` with the shell, the detached windows and the artifact frames. The CDP
automation window already has its own partition (`'ptah-browser-tool'`,
`apps/ptah-electron/src/services/electron-browser-capabilities.ts:514`); the comment in
`permission-policy.ts:110-116` is out of date. A frame cannot have its own partition.

| Shared item | Risk | Control in M1 |
| --- | --- | --- |
| Cookie jar | A credentialed `fetch` from the frame to a declared `connectDomains` host carries `SameSite=None` cookies that the shell or another frame got for that host, and a `Set-Cookie` from the frame request lands in the shared jar. | One `webRequest.onBeforeSendHeaders` and one `onHeadersReceived` listener on `defaultSession` (none exists today) remove `Cookie` and `Set-Cookie` for every request whose `details.frame` (`electron.d.ts:23002`) is not the shell main frame, and for every request with no frame. Test in B3. |
| Storage (localStorage, IndexedDB) | None across origins: storage is keyed by origin, and each connection has its own origin. | `clearData` on removal (R3). |
| Service workers and workers | A worker could outlive the frame. | Scheme privilege `allowServiceWorkers: false`. `worker-src 'none'`. Without it, workers fall back to `script-src`, not to `default-src` (Gemini finding 4, corrected by the B0 review). Test in B3. |
| HTTP cache | Timing probes of what the shell loaded. | Chromium keys its HTTP cache by top-level site and frame site. No extra control. |
| Permissions | Grants for one origin seen by another. | The shell permission policy denies every subframe request (3.3). |


### 3.4 Bridge

`SpaceBridge` in `libs/frontend/spaces/src/lib/bridge/space-bridge.ts`. One instance for each
frame load. JSON-RPC 2.0 over `postMessage` (spec lines 411-468).

Inbound rules, in this order. A message that fails a rule is dropped without a reply, except
where a reply is stated:

1. `event.source === frame.contentWindow`.
2. `event.origin === "ptah-space://<host>"`, the exact origin that Ptah assigned (probe 3).
3. Size: the structured-clone payload, measured as UTF-8 JSON, is at most 256 KiB. The bridge
   measures with a bounded walk before it parses (reuse the pattern of
   `validateSurfaceUpdateInput` with `jsonUtf8Bytes`, `surface-namespace.builder.ts:102`).
4. Rate: a token bucket of 50 messages a second with a burst of 100. A request over the limit gets
   JSON-RPC error `-32000` "rate limited". A notification over the limit is dropped. More than
   1000 drops in 10 seconds tears down the frame and shows "The app sent too many messages".
5. Shape: `jsonrpc: "2.0"`, and a Zod schema for each method in the table below
   (`libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts`). A request with a bad shape
   gets `-32602`. An unknown method gets `-32601` (spec: methods that the host does not support).
6. Order: before `ui/notifications/initialized`, the bridge accepts only `ui/initialize`,
   `ping` and that notification.
7. Outbound: the bridge sends with `frame.contentWindow.postMessage(msg, "ptah-space://<host>")`,
   never `"*"`. It sends no request or notification before `ui/notifications/initialized` (spec
   line 485). It holds them in an ordered queue (see 7.2).
8. Teardown: the frame host tears down on the main-process teardown notice (3.3), on a second
   iframe `load` event, and on a second `ui/initialize`. In each case the host disposes the bridge, rejects its pending
   requests, removes the iframe, and shows "The app reloaded. Retry". **Retry** starts a new
   launch with a new bridge.

Methods in M1:

| Method | Direction | Handler | Notes |
| --- | --- | --- | --- |
| `ui/initialize` | app → Ptah | renderer | Result: `protocolVersion: "2026-01-26"`, `hostInfo`, `hostCapabilities` (`serverTools: {}`, `serverResources: {}`, `openLinks: {}`, `experimental: { "ptah.live/space": { version: 1 } }`), `hostContext` (`theme`, `locale`, `timeZone`, `platform: "desktop"`, `displayMode: "fullscreen"`, `containerDimensions`, `styles.variables`, `toolInfo`). Spec lines 531-668. |
| `ui/notifications/initialized` | app → Ptah | renderer | Opens the queue. Then Ptah sends `tool-input`, `tool-result`, `visibility-changed` (current value) and held `navigate` requests, in that order. |
| `ping` | both | renderer | Empty result. |
| `tools/call` | app → Ptah | main | `space:appRequest`. Main checks that the tool is in the cached `tools/list` of the same connection and that its `visibility` includes `"app"` (spec line 401). A missing `visibility` means `["model", "app"]` (spec line 397). No retry. |
| `resources/read` | app → Ptah | main | `space:appRequest`. Same connection only. Result limit 5 MiB. |
| `ui/open-link` | app → Ptah | main | A new check `isAllowedSpaceExternalUrl`: `https:` only, no credentials, no IP literal or local name. The existing `isSafeExternalUrl` also allows `http:` and `mailto:` (`navigation-policy.ts:19`), so it is not used. Own limit: 1 a second, burst 2. Result `{}` or error `-32602`. |
| `ui/resource-teardown` | Ptah → app | renderer | Sent when the Space closes, the app switches, or Ptah quits. Wait at most 2 seconds, then remove the frame. |
| `ui/notifications/tool-input` | Ptah → app | renderer | `{ arguments: { path } }`. |
| `ui/notifications/tool-result` | Ptah → app | renderer | The full `CallToolResult` of the launch tool, unchanged (contract point 8). |
| `ui/notifications/host-context-changed` | Ptah → app | renderer | `{ theme }` on a theme change, `{ locale }` on a language change (contract point 5). |
| `ptah/space/location-changed` | app → Ptah | renderer, then main | `{ path, title }`. Ignored when `path` equals the current path (contract point 4). |
| `ptah/space/selection-changed` | app → Ptah | renderer, then main | `{ items: [{ type, id, label }] }`. Empty list clears. At most 200 items, label at most 200 characters. |
| `ptah/space/menu-changed` | app → Ptah | main | `{}`. Refresh of the manifest (4.3). |
| `ptah/space/visibility-changed` | Ptah → app | renderer | `{ visible }` (contract point 6). |
| `ptah/space/navigate` | Ptah → app | renderer | `{ path, highlight? }`, result `{ path }`. Held until `initialized` (contract point 3). |
| `ui/update-model-context`, `ui/message`, `ui/request-display-mode`, `ptah/space/save-file` | app → Ptah | renderer | `-32601` in M1 ("later"). Not announced in `hostCapabilities`. |
| `ui/notifications/size-changed`, `notifications/message` | app → Ptah | renderer | Accepted, no action (the frame fills the page area). |

The bridge never answers a notification (a message with no `id`), also not with an error
(JSON-RPC 2.0). An unknown notification is dropped.

Path rule for every `path` field: a string of at most 2048 characters that starts with `/`, does
not start with `//`, and has no scheme, no backslash and no control characters.

## 4. The app connection and the Space

### 4.1 Connection store and key

`apps/ptah-electron/src/spaces/space-connection-store.ts`:

- Record (in `IStateStorage`, key `spaces.connections`): `{ id, name, serverUrl, createdAt,
  keyState: "set" | "missing" }`. No key value.
- Key (in `ISecretStorage`, key `ptah.spaces.appKey.<id>`). The save uses `storeProtected()`
  only, never `store()`, because `store()` falls back to a `plain:` value
  (`electron-secret-storage.ts:30,152-156`). Before the save, `getStorageBackend()` must be
  `'protected'`; Linux `basic_text` (a fixed, public key) counts as not protected (lines 58-69).
  Before each use, `getValueProtection(key)` must be `'protected'`. Otherwise the save fails with
  "This computer has no secure storage. Ptah cannot save the key." (Q5, parent decision: refuse).
- RPC `space:saveConnection { name, serverUrl, key? }` is the only path for the key into the main
  process. `serverUrl` cannot change on an existing connection: a new URL needs a new connection
  with a new id, a new key and a new origin. So a compromised renderer cannot point a stored key
  at another server (the threat class that `remote-capability-registry.ts:111-112` names for
  provider keys). `serverUrl` must be `https:` with no credentials and no fragment, or a Q4
  loopback `http:` URL. No RPC returns the key. `space:listConnections` returns records only.
- The renderer form uses `<input type="password" autocomplete="off">`. The component clears the
  field after the save and keeps the value in no signal, store or log.

Removal of a connection (`space:removeConnection`, R3), in this order:

1. Send `ui/resource-teardown` to each open Space of the connection, close the frames, and stop
   the manifest timer. Close the transport.
2. Delete the key (`ISecretStorage.delete`), the record, the cached manifests and every
   `spaces.lastPath.<spaceId>` of the connection.
3. Clear the storage of the origin:
   `session.defaultSession.clearData({ origins: ["ptah-space://<host>"], dataTypes:
   ["localStorage", "indexedDB", "cache", "cookies", "serviceWorkers", "fileSystems",
   "webSQL"] })` (`node_modules/electron/electron.d.ts:13147`, options at line 20954).
4. Remove the host from `SpaceDocumentRegistry` and the frame guard.

A failure in step 3 is logged and shown ("Ptah could not delete the stored data of this app").
The record still goes, because the origin is never used again. Test (B2a, e2e part in B3): a page
on the origin writes `localStorage` and IndexedDB; after removal, a test hook loads a page on the
same host and finds both empty. The test also proves that `clearData` matches a custom-scheme
origin, which no current code proves.

Log and transcript seams:

- `IpcBridge` passes `diagnostics: 'default'` for every renderer RPC
  (`apps/ptah-electron/src/ipc/ipc-bridge.ts:675`), and `RpcHandler` reports uncaught errors to
  Sentry (`rpc-handler.ts:341`). B2a adds a per-method redacted mode for `space:*` in
  `RpcHandler` and turns off the Sentry report of raw `space:*` errors. B2a also adds `space:` to
  `ALLOWED_METHOD_PREFIXES` (`rpc-handler.ts:53`), else registration fails (line 217).
- No raw transport text leaves `AppConnectionManager`. `StreamableHTTPError.message` holds the
  whole HTTP error body (`streamableHttp.js:317,353`), which can echo a header. The manager maps
  each failure to a closed set of reason codes (`unauthorized`, `session-expired`, `timeout`,
  `network`, `http-error`, `invalid-response`). Logs, Sentry, the renderer and the frame get only
  the code and the HTTP status.
- `redactSecrets` (`log-redaction.ts:59`) runs only on renderer console lines and replay
  scenarios, not on `Logger` output. It gets the `Authorization` header form as a pattern, but the
  real control is that no code path logs the key or raw transport text.
- The replay recorder excludes `space:*`: `isReplayExcludedRpc`
  (`apps/ptah-electron/src/replay/replay-recorder.ts:12-19`) gets the `space:` prefix, and the
  `SPACE_NAVIGATE` push is excluded from replay.
- The remote capability registry marks every `space:*` method `HOST_ONLY`.
- The settings export does not include `ptah.spaces.appKey.*` (test in B2a).

### 4.2 Connection lifecycle

`apps/ptah-electron/src/spaces/app-connection-manager.ts`:

1. Connect on first need (Space list, Space open, manifest timer). `initialize`, then
   `tools/list` (all pages). Cache the list for the life of the connection. Refresh it on
   `notifications/tools/list_changed`.
2. Transport: `new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization:
   "Bearer " + key }, redirect: "error" }, reconnectionOptions: { maxRetries: 0,
   initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 }
   }, fetch: spaceFetch })` (D4, D5). `redirectPolicy` stays at its default `'same-origin'`.
   `spaceFetch` is a small wrapper over the global fetch. It forces `redirect: "error"` on every
   request, GET included (the SDK GET path does not read `requestInit.redirect`,
   `streamableHttp.d.ts:89`), and it gives each POST its own `AbortController`, so a timeout or a
   closed Space aborts the socket (`Protocol.request` does not pass its signal to `fetch`,
   Gemini finding 8).
   The client announces the extension in `initialize`: `capabilities: { extensions: {
   "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } }` (spec lines
   1496-1510). Without it, a spec server can leave out `_meta.ui` (Gemini finding 10).
3. Redirects (R2). The SDK default follows a same-origin 307 or 308 and sends the POST body
   again (`node_modules/@modelcontextprotocol/sdk/dist/esm/shared/transport.js:62-79`,
   `followWithinOrigin`). The type docs state that a `requestInit.redirect` of `'error'` passes
   to fetch unchanged for the POST requests that carry messages and for DELETE
   (`client/streamableHttp.d.ts:82-90`), and the code does it (`streamableHttp.js:310-320`,
   `transport.js:82-88`). So each POST that gets a redirect fails, and the app gets the error. GET
   requests (the optional server stream) do not read `requestInit.redirect` (same d.ts lines).
   `spaceFetch` closes that gap: GET redirects fail too, so the key never follows a redirect.
   Tests with the sample server: a 307 and a 308 on POST give one upstream call on the counter and
   one error to the app; a GET redirect to another origin never receives the `Authorization`
   header (a second loopback server records headers).
4. Each `tools/call` and `resources/read` from an app is one `client.request()` with a 60 s
   timeout and the `AbortSignal` of the Space instance. On timeout, abort or transport error, the
   manager returns the error to the app. It never calls again (contract point 1).
5. Error map to the app (JSON-RPC error):
   - `StreamableHTTPError` with `code === 401`: `{ code: -32001, message: "Unauthorized", data:
     { httpStatus: 401 } }` (contract point 2, see C1). The Space state becomes `unauthorized`.
   - Network error or timeout: `{ code: -32002, message: "App server unreachable", data: {
     reason } }`. The Space state becomes `offline`.
   - `StreamableHTTPError` with `code === 404` (the server dropped the session, for example
     after a restart): `{ code: -32002, message: "App server unreachable", data: { reason:
     "session-expired" } }`. The manager disposes the client and the transport, so the next
     request starts a new session. The failed call is not sent again. (The SDK keeps the old
     session id after a 404, `streamableHttp.js:465`.)
   - A response stream that drops before the result: the SDK only calls `onerror` when
     `maxRetries` is `0` (`streamableHttp.js:152-158`) and the request would wait for its full
     timeout. The manager closes the transport on that error, so each pending request fails at
     once with `reason: "network"`. No request is sent again.
   - Upstream JSON-RPC error: passed through unchanged.
6. At most 8 app requests in flight for each Space instance. More get `-32000` "busy".
7. The manifest timer (4.3) keeps the connection open while the connection is in state `ready`
   or `offline`. In `offline` it backs off to 1, 2 and then 5 minutes. In `unauthorized` it stops
   until the user enters a new key or presses **Retry**.

### 4.3 Discovery, manifest and launch

- A launch tool is a tool with `_meta["ptah.live/space"].version === 1`, a string
  `manifestTool`, `_meta.ui.resourceUri` that starts with `ui://`, and `visibility` that
  includes `"app"`. Schema: `space-launch-meta.schemas.ts`. A tool with another version is
  ignored and logged once.
- Space id: `<connectionId>:<launchToolName>`.
- Manifest: Ptah calls `manifestTool` with `{}` and parses `structuredContent` with
  `spaceManifestSchema` (`version: 1`, localized `title`, `home` path, `menu` groups and items,
  optional `count` as a non-negative integer, `icon` as a string). An invalid manifest keeps the
  last good manifest and shows a warning in the Space header.
- Refresh: when the Space opens, on `ptah/space/menu-changed` (at most one call in flight, plus
  at most one queued call), and every 60 seconds for each connected app while Ptah runs.
- Launch (Ptah calls the launch tool itself, no model):
  1. `tools/call` `<launchTool>` with `{ path }`. `path` is the last path of the Space, else the
     manifest `home`, else `/`.
  2. `resources/read` `_meta.ui.resourceUri`. Register the document in `SpaceDocumentRegistry`.
  3. Return `{ host, launchResult, toolInfo }` to the renderer. The renderer creates the frame.
  4. After `initialized`, the bridge sends `tool-input` and then `tool-result` with
     `launchResult` unchanged.
- If step 1 or 2 fails, the page shows the offline or unauthorized state (4.5). No frame is
  created.

### 4.4 Sidebar entry, page and menu

- Route `spaces/:spaceId` in `apps/ptah-extension-webview/src/app/app.routes.ts` with
  `canMatch: [electronOnlySurface]`, like `apps` (lines 153-163). `ViewType` gets `'space'`
  (`libs/shared/src/lib/types/webview-surface.types.ts:51`), and `SURFACE_ROUTE_IDS` gets it.
- Entry: each Space gets a tab in the Electron navbar strip after **Apps**
  (`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:320-331`), with
  icon, title and count badge (question Q1). With more than 3 Spaces, the extra ones go in a
  "Spaces" menu at the end of the strip.
- Icon: a static map from the Lucide names used by the sample app and the first app to
  `lucide-angular` icon objects, plus a default (`AppWindow`). An unknown name gets the default.
  The map is a plain object, so the build does not include all Lucide icons.
- Count: shown only when `count` is a number. A missing `count` shows no badge, never `0`.
- Page (`SpacePageComponent`): a menu rail (manifest groups and items, active item from the
  current path), a header (app title, the server origin in small text, back to Apps, a
  **Retry** when needed), and the frame area with the rest of the space.
- A click on a menu item sends `ptah/space/navigate` with the item `path`.
- Last path: each accepted `location-changed` updates the Space state in main through
  `space:reportState`. Main writes `spaces.lastPath.<spaceId>` at most once a second.
- Visibility: the frame host sends `visibility-changed` when the route leaves or enters the Space
  (`SURFACE_ACTIVE`, `libs/frontend/core/src/lib/routing/surface-active.ts:8`) and when
  `document.visibilityState` changes. The frame stays alive while the user is on another surface
  in M1, so a return is fast and keeps app state.

### 4.5 Offline and refused key

| State | Trigger | The user sees |
| --- | --- | --- |
| `loading` | Launch in progress | A skeleton in the frame area. |
| `offline` | Network error or timeout on launch, manifest or app request | The entry stays. The page shows "Cannot reach <server origin>" and **Retry**. The count badge hides. |
| `unauthorized` | HTTP 401 | "The key for <name> was refused." with **Enter a new key** (opens the masked form) and **Retry**. A pending app request gets the 401 error first, so the app can show its own page. |
| `invalid` | The resource is not `text/html;profile=mcp-app`, too large, or the manifest is invalid | "This app sent content that Ptah cannot show." with the reason. |

## 5. The agent

### 5.1 Who is "the agent beside the page"

The Space page has a chat dock on its trailing side (question Q3). The dock reuses the Apps page
parts from TASK_2026_581: the transcript and `ptah-chat-input` with a host send target. The
session that the dock starts is bound to the Space instance with `space:bindSession { sessionId,
spaceInstanceId }`. Main stores the binding in `SpaceStateService`. A session has at most one
bound Space.

### 5.2 The two tools

File set: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/space-tools.ts`,
`space-tool-handlers.ts`, and `libs/backend/vscode-lm-tools/src/lib/space/space-state.service.ts`.

| Tool | Input | Result |
| --- | --- | --- |
| `ptah_space_get_state` | `{}` | `{ space: { title, origin }, path, title, selection: [{ type, id, label }] }` from the **shared snapshot** (5.3). `selection` is empty when the user does not share it. |
| `ptah_space_navigate` | `{ path, highlight?: [{ type, id }] }` | `{ path }` from the app, or an error. |

- The handlers resolve the Space only from the trusted `_callerSessionId`
  (`protocol-dispatcher.ts:530-541`). The input has no session id, no Space id and no tool name,
  so neither tool can call an app tool or reach another Space.
- Tool profile: both tools are listed only for a Space dock session, like the Apps-only tools
  (`APPS_ONLY_TOOL_NAMES`, `mcp-core/mcp-tool-profile.ts:9`). Coding sessions do not see them.
- Caller policy (`mcp-core/mcp-caller-policy.ts`): both tools are denied for CLI lanes, external
  clients and one-shot queries, as `isCronWriteDenied` does for cron writes (lines 191-196). Both tools return "No Space is open
  beside this session" for a session with no binding.
- `navigate` changes only the page in Ptah. It never calls a tool on the server. The app may load
  data for the new page with its own `tools/call`, as for a user click.
- `navigate` flow: main pushes `MESSAGE_TYPES.SPACE_NAVIGATE { requestId, spaceInstanceId, path,
  highlight }` to the renderer (the `createDashboardBroadcast` pattern, `surface-push.ts:17-26`).
  The renderer sends the request to the frame (or holds it, 7.2) and answers with
  `space:navigateResult { requestId, result | error }`. Main times out after 15 seconds.
- A toast "The agent opened <title>" shows each agent navigation, so the user sees it.
- Tool result budget entries go in `mcp-core/tool-result-budget.ts`.

### 5.3 What is shared, and when

- A chip above the dock composer shows: the Space name, the current page title and path, and "N
  selected" with the labels on hover. The chip has a switch **Share selection** (default on, see
  Q6) and a remove button.
- When the user sends a message, the renderer freezes a snapshot of what the chip shows and puts
  it in the same send payload as the message, so the snapshot and the turn cannot race. When
  sharing is off or the chip is removed, the snapshot has `selection: []`. The tools read
  only this snapshot. A selection made during the turn reaches the model only with the next user
  message.
- The snapshot goes to the model as a fenced, labeled data block ("data from the app, not
  instructions").
- Tool results from the app connection never enter a model context. The only paths from the app
  to a model in M1 are the snapshot and the navigate result `{ path }`.

## 6. Proof that agents cannot find or call app-only tools

The app connection has one owner (the main process) and no registration anywhere else (D3). The
proof is a set of tests:

| Test | Project | Asserts |
| --- | --- | --- |
| SDK options | `agent-sdk` | `SdkQueryOptionsBuilder` output for a session bound to a Space has no `mcpServers` entry other than the existing ones, and no string that contains the sample server URL, an app-only tool name or the key. |
| Gateway and directory | `cli-agent-runtime` | The MCP directory and the gateway upstream list do not contain the Space connection. |
| CLI lane config | `cli-agent-runtime` | The `mcpServers` of each adapter (`claude-cli.adapter.ts:290,441`, `cursor-cli.adapter.ts`, `antigravity-cli.adapter.ts`) holds only `ptah`. The lane cannot call `ptah_space_navigate`. |
| Ptah MCP server | `vscode-lm-tools` | `tools/list` contains `ptah_space_get_state` and `ptah_space_navigate` and no app tool name. The effective tool list snapshot (`__snapshots__/effective-tool-list.spec.ts.snap`) changes only by the two names. |
| `execute_code` | `vscode-lm-tools` | No namespace exposes the app connection or `space:appRequest`. |
| RPC | `rpc-handlers` | No `space:*` result contains the key. `space:appRequest` refuses a tool without `"app"` visibility and a tool of another connection. |
| Remote access | `remote-access` | Each `space:*` method is `HOST_ONLY`. |
| Logs and files (e2e) | `ptah-electron-e2e` | After the milestone flow, a scan of the logs folder, the user data folder, the transcripts and the SQLite database finds no key and no app-only tool name in a model-facing record. |

`strictMcpConfig` (issue, "Security work that comes first", item 2): TASK_2026_496 needed it
because Ptah planned to hand an owned connection to the SDK, and a settings-file server with the
same name took the name over. Under D3, Ptah hands nothing to the SDK, so no name can be taken
over. The issue item is met by D3 and the tests above. M1 does not change `strictMcpConfig` for
agent sessions: setting it would remove the user's settings-file servers
(`spike-report.md` A6-cost), which can include the app's agent connection. See C6.

The server also checks which key made each call (issue section 2). Host enforcement is not the
only barrier.

## 7. Contract details

### 7.1 No retry

D4, D5 and 4.2 steps 2-4. Test: the sample server counts calls. It holds one `tools/call` past the
timeout and drops one connection. The app gets one error each time, and the counter shows one
call each time.

### 7.2 Early navigate

The bridge keeps a queue of outbound requests before `initialized`. For `navigate`, only the
newest held request stays. An older held request gets error `-32003` "superseded" (C2). After
`initialized`, the bridge sends `tool-input`, `tool-result`, `visibility-changed`, then the held
`navigate`. A held request still times out after 15 seconds in main.

### 7.3 Launch result

`launchResult` is the whole `CallToolResult` (`content`, `structuredContent` with all
app-defined fields, `_meta`, `isError`). The renderer does not copy it into a typed object. A
test compares it with a deep equal.

## 8. Right-to-left, language and theme

- Theme: `ThemeService` (`libs/frontend/core/src/lib/services/theme.service.ts`) gives `isDark`
  for each theme (`ThemeInfo`, line 61). The bridge maps it to `theme: "light" | "dark"` and sends
  `host-context-changed { theme }` on each change.
- Style variables: reuse the allowlist idea of `artifact-theme-bridge.service.ts` for the spec's
  standard variables (spec lines 791-919). M1 sends background, text and border colors and
  `--font-sans`.
- Language: Ptah has no UI language setting today (no i18n in `libs/frontend/core`). M1 takes
  the locale from the OS (`app.getPreferredSystemLanguages()[0]`, else `app.getLocale()`) and
  adds a language menu in the Space header: Automatic, English, Arabic (question Q2). A change
  sends `host-context-changed { locale }`.
- Manifest text: a localized map is resolved in this order: exact locale (`ar-EG`), language
  (`ar`), `en`, the first key.
- Right-to-left: the Space page sets `dir="rtl"` on the menu rail and header when the resolved
  language is right-to-left (`ar`, `he`, `fa`, `ur`). The frame area does not change direction;
  the app sets its own `dir`. The menu rail moves to the right side with logical CSS properties
  (`ms-*`, `me-*`, `start`, `end`).

## 9. Batches

Each batch is one pull request. Verify commands follow CLAUDE.md: the inner loop
`npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>`.
Batches marked **UI** also run `npm run verify -- -t typecheck-templates -p
ptah-extension-webview` and a visual check in Electron, light and dark.

| Batch | Scope | Write set | Depends on | Tests | Projects |
| --- | --- | --- | --- | --- | --- |
| B0 | Contracts | `libs/shared/src/mcp-apps-contracts/space-bridge.schemas.ts`, `space-manifest.schemas.ts`, `space-launch-meta.schemas.ts`, `space-csp.ts`, `space-path.ts`, `space-rate-limit.ts`, specs, `index.ts` export; `apps/ptah-electron/src/spaces/space-public-suffix.ts` (the `tldts` check) | none | CSP builder: each rule of 3.2 and each rejected case (CSP keywords such as `'unsafe-eval'`, wildcard forms, public-suffix wildcards, non-https for a public server, literal private, link-local and metadata hosts, IPv6 and IPv4-mapped forms, punycode, injection characters); schemas; path rule; token bucket. `tldts` becomes a direct dependency (the public suffix check runs in main) | `shared`, `ptah-electron` |
| B1 | Sample app | `apps/ptah-electron-e2e/src/support/spaces-sample-app/` (server, two-page HTML, asset server on a second port with CORS `*`, a module script and a font, control endpoint for call counts, delay, drop and 401) | none | Smoke test of the server alone | `ptah-electron-e2e` |
| B2a | Connection store and key | `platform-core` port `ISpaceHost` and `PLATFORM_TOKENS.SPACE_HOST`; `apps/ptah-electron/src/spaces/space-connection-store.ts`; `libs/shared/src/lib/types/rpc/rpc-space.types.ts`; `libs/backend/rpc-handlers/src/lib/handlers/space-rpc.handlers.ts` (connection methods); `libs/backend/vscode-core/src/messaging/rpc-handler.ts` (`space:` prefix, redacted mode, no Sentry for raw `space:*` errors); `apps/ptah-electron/src/replay/replay-recorder.ts`; remote registry | B0 | Key never in any result, log line, Sentry event or export; save uses `storeProtected` and fails on a `basic_text` or plain backend; `serverUrl` cannot change; `HOST_ONLY`; removal deletes key, record, manifests and last paths and calls `clearData` for the origin (R3) | `platform-core`, `vscode-core`, `rpc-handlers`, `shared`, `ptah-electron`, `remote-access` |
| B2b | App connection manager | `apps/ptah-electron/src/spaces/app-connection-manager.ts`, `space-fetch.ts`, `space-document-registry.ts`; RPC `space:list`, `space:open`, `space:appRequest`, `space:close`, `space:reportState` | B2a, B1 | Against the sample server: discovery, manifest, launch, app-only check, no retry (7.1), 307 and 308 on POST give one upstream call (R2), every redirect fails and never carries the key (R2, Gemini 7); 404 resets the session with no resend; a dropped response stream fails at once; a timeout aborts the socket (Gemini 8); `initialize` announces `io.modelcontextprotocol/ui` (Gemini 10); error text holds only reason codes (Gemini 6); 401 map, offline map, concurrency limit; two Spaces of one connection (R4) | `ptah-electron`, `rpc-handlers`, `shared` |
| B3 | Scheme, CSP, guard, session | `apps/ptah-electron/src/spaces/space-protocol.ts`, `space-frame-guard.ts` (first-mount rule, `did-frame-navigate` and `did-fail-load` watch, main window only), `space-session-hooks.ts` (cookie removal, WebRTC policy); `main.ts` and `main-window.ts` (install); `scripts/copy-renderer.js`; permission policy test | B2b | Unit: handler checks. E2E (new spec `specs/spaces/space-containment.spec.ts`): the 17 attack pages served as `ptah-space:` with a metadata-built CSP, a frame that tries another host or another Space path, module and font load from the asset server (contract 7), the WebRTC probe of 3.3a with `setWebRTCIPHandlingPolicy` (R5), storage cleared after removal (R3), a reload and an early self-navigation are cancelled and torn down (Gemini 2), no cookie is sent or stored for frame requests, no worker starts (3.3b) | `ptah-electron`, `ptah-electron-e2e` |
| B4 | Frame host and bridge | `libs/frontend/spaces` (new lib): `SpaceFrameHostComponent`, `SpaceBridge`, theme and locale feed, visibility feed | B0, B3 | Bridge rules 1-8 one test each; early navigate (7.2); duplicate location (contract 4); launch result deep equal (7.3); flood teardown | `spaces`, `shared` |
| B5a | Space page and states (**UI**) | `SpacePageComponent`, menu rail, header, states of 4.5, language menu; route and `ViewType` | B4 | Component tests for each state, count rule, icon default, RTL; visual check | `spaces`, `shared`, `ptah-extension-webview` |
| B5b | Entries and connect form (**UI**) | navbar tabs in `electron-shell.component.ts`; connect form (masked key) reached from the Apps tab | B5a, B2a | Tab per Space, overflow menu, count badge; form clears the key | `chat`, `spaces` |
| B6 | Agent tools and chip (**UI**) | `space-tools.ts`, `space-tool-handlers.ts`, `space-state.service.ts`, caller policy, result budget, push message type, `space:bindSession`, `space:navigateResult`; dock and chip in `spaces` | B4, B5a | Session binding, snapshot rule, lane and external denial, navigate timeout, effective tool list snapshot | `vscode-lm-tools`, `shared`, `rpc-handlers`, `spaces` |
| B7 | Isolation proof and milestone e2e | Tests of section 6; e2e spec `specs/spaces/space-milestone.spec.ts`: connect, Space entry, open without chat, two pages, write button, agent tools called through the test RPC bridge, log scan | B6 | Section 6 table; the six milestone steps | `agent-sdk`, `cli-agent-runtime`, `vscode-lm-tools`, `ptah-electron-e2e` |
| B8 | Documentation | User page: Spaces, the key, what is shared, the risk of an agent with shell access; app author page: origin format, CSP, CORS for modules, the extension messages | B7 | none | docs only |

B0 and B1 can run in parallel. The rest is a chain, because each batch uses the one before it.
E2E specs run alone, never the full suite: `node scripts/verify.mjs --exec --task spaces-e2e --
npx playwright test --config=playwright.config.ts <spec>`.

## 10. Threat model

### 10.1 Assets

The app key; app data (records, personal data in labels); the shell (preload bridge, RPC);
the user's files and other secrets; the model context; the user's trust in what the screen shows.

### 10.2 Actors and mitigations

| Actor | Attack | Mitigation | Remaining risk |
| --- | --- | --- | --- |
| Malicious app page | Read preload globals, host DOM, files, cookies; popups; top navigation; permissions; network egress | OOPIF with own origin; sandbox; shell `frame-src`; frame guard; permission policy; host CSP. Live run: all 17 pages contained. | A bug in Chromium site isolation. |
| Malicious app page | Forge bridge messages after a reload or a self-navigation | Source and exact origin check; first-mount-only frame guard; one-shot document; main-process teardown on any later commit; teardown on a second `ui/initialize` (3.3, 3.4) | none known |
| Compromised shell renderer | Point a stored key at another server | `serverUrl` cannot change on a connection (4.1) | none known |
| Malicious app server | Echo the key in an error body | Closed set of reason codes; no raw transport text in logs, Sentry, renderer or frame (4.1) | none known |
| Malicious app page | Open many browser tabs or `http:` pages with `ui/open-link` | `https:` only, no IP or local names, 1 a second (3.4) | Phishing pages on `https:`. |
| Malicious app page | Flood the bridge | Size and rate limits; teardown | CPU or memory use inside its own process until teardown. |
| Malicious app page | Call app-only tools of another server | Main checks connection and visibility on each call | none known |
| Malicious app page | Act in the name of a sibling Space of the same connection (same origin, R4) | Same connection, key and tools: no trust boundary is crossed | Location and selection of the sibling can be forged. |
| Malicious app server | Declare loopback or private hosts to reach local services of the user, Ptah's own local servers included (R1) | Loopback only for a loopback app server; literal private, link-local and metadata hosts refused | A public DNS name that resolves to a private address. |
| Malicious app page | Send data out through WebRTC, which CSP does not govern (R5) | `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` on the shell; B3 probe | Any path that the policy does not close; owner decision Q8. |
| Malicious app server | Redirect the app connection to collect the key or to get a POST twice (R2) | `spaceFetch` forces `redirect: "error"` on every request (4.2) | none known |
| Someone with the user's computer after removal | Read stored data of a removed private dashboard (R3) | `clearData` for the origin on removal | A failed clear is shown to the user, not retried. |
| Malicious app page | Draw a fake Ptah dialog inside the frame | Ptah-drawn header with app name and server origin; the frame cannot draw outside its box | The user can still trust a fake form inside the frame. |
| Malicious app server | Widen the CSP through metadata | CSP builder rules; rejected values dropped and logged | An allowed `resourceDomains` host can serve any script to the app's own frame. This is the spec's model. |
| Malicious app server | Return huge resources or results | 5 MiB limits; concurrency limit | none known |
| Prompt-injected agent | Call app-only tools, read the key | No registration (D3); tools take no tool name; caller policy | none known |
| Prompt-injected agent | Navigate the user to a page that writes on load | `navigate` is UI-only; toast; the app server's own approvals (issue section 5) | An app that writes on page load. That is an app defect. |
| Prompt-injected data | Labels or titles that hold instructions | Fenced data block; the user sees the chip before send | The model can still follow text in the data. |
| Compromised shell renderer | Use `space:appRequest` like the app does | Main checks visibility and connection; key stays in main | The attacker can act as the app user with app-visible tools. |
| Agent with shell access on the same computer | Read the key | OS secure storage | On Linux without a keyring, or with a keyring open to all user processes, the agent can read the key. On every OS, a process of the same user can run code that asks the OS store. Documented for users in B8. |
| Remote access client | Call `space:*` | `HOST_ONLY` | none known |

### 10.3 Other remaining risks

1. The Space frame shares `session.defaultSession` with the shell, the detached windows and the
   artifact frames. Section 3.3b removes cookies for frame requests and turns off workers. A
   Chromium defect in that separation stays a risk. A separate partition needs a
   `WebContentsView`, which D1 does not use. Before a later milestone turns on `frameDomains` or
   `clipboardWrite`, a task must evaluate a `WebContentsView` with its own partition for each
   connection (Gemini finding 9).
2. The live attack run covered Linux only. macOS and Windows are not tested.
3. Cross-origin ES modules from a `ptah-space:` origin are not proved until B3. B3 tests the
   scheme with `corsEnabled: false` and with `corsEnabled: true` (Gemini review, unverified
   item) and keeps the narrower value that works. If Chromium refuses them in both cases, the fallback is to serve the app's static files through the protocol handler.
   That needs a new contract point, so it goes to the parent first.

## 11. Contract points that cannot work or are unclear

Parent decision (2026-12-25): C1, C2, C3, C4, C5, C6 and C7 are accepted as recommended. For C4, the app team gets the origin format `ptah-space://<26 base32 characters>`.

| # | Point | Finding | Recommendation |
| --- | --- | --- | --- |
| C1 | Contract 2 (refused key) | The comment fixes `error.data.httpStatus: 401` but not `error.code`. | Use `-32001`, message "Unauthorized". Tell the app team that the app must check `data.httpStatus`, not the code. |
| C2 | Contract 3 (early navigate) | The comment does not say what happens to two early requests. | Keep the newest. Reject the older one with `-32003` "superseded". |
| C3 | Contract 6 (visibility) | The comment does not say whether Ptah sends the first value. | Send `{ visible }` once after `initialized`, then on each change. |
| C4 | Contract 7 (modules) | Works only if the asset server answers CORS for `Origin: ptah-space://<host>`. The stand-in host sends `Origin: null`. | The asset server answers `Access-Control-Allow-Origin: *` for static files (no credentials). Ptah publishes the origin format. |
| C5 | Issue: `resources/read` for apps | The spec allows any resource through the host proxy. | Allow any URI on the same connection, with the 5 MiB limit. |
| C6 | Issue: `strictMcpConfig: true` | Under D3 it does not protect the app connection, and it would remove the user's settings-file servers. | Do not change it in M1. Keep the D3 tests as the proof. |
| C7 | Issue: launch tool `visibility: ["app"]` | Ptah calls it as the host, not from the frame. The spec rule (line 401) is for calls from an app. | No conflict. Ptah also lets the frame call it, because it has `"app"`. |

## 12. Questions only the repository owner can answer

Parent decisions (2026-12-25): Q4 yes, only with the R1 rules. Q5 refuse. Q7 yes, only with R3. Q1, Q2, Q3, Q6 and Q8 go to the user.

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | The issue says "own entry in the sidebar". Where does a Space entry go: the top tab strip beside **Apps**, or the left workspace sidebar (S3)? | The top tab strip. Spaces are global, and the left sidebar lists workspace folders. The issue text then needs a small correction. |
| Q2 | Ptah has no language setting. What does "language follows Ptah" mean for M1? | OS locale, plus a language menu in the Space header. A global Ptah language setting is a separate task. |
| Q3 | What is "the agent beside the page"? | A chat dock on the Space page, with its own session bound to the Space. Not the main chat tab. |
| Q4 | Allow `http://127.0.0.1` and `http://localhost` app servers? | Yes, with a "development" badge on the entry. Other `http:` URLs are refused. |
| Q5 | Without OS secure storage (Linux with no keyring), refuse the key or store it with weaker protection? | Refuse, with a clear message. |
| Q6 | Is **Share selection** on by default? | On, because the chip shows it before each send. The user can switch it off for each Space. |
| Q7 | The first app is Angular and may use `localStorage`. With D1 it has its own storage for each connection, and storage is empty after the user removes and adds the connection again. Is that acceptable? | Yes. It isolates connections and is the safe default. |
| Q8 | WebRTC: if a WebRTC path stays open after the 3.3a control, is it an accepted risk for M1, or does it block M1? | The parent session holds the phase 1 probe result and brings the question to the user. |

## 13. Review record

- Parent review (2026-12-25): R1-R5 and S1-S3, all confirmed and applied (3.2, 3.1, 3.3a, 3.3b,
  4.1, 4.2, sections 9-12).
- Independent review by antigravity Gemini (`gemini-4-neon-high`): `implementation-plan-review.md`,
  verdict REVISE, 14 findings. The coordinator checked each finding in code or spec. Answers:
  `implementation-plan-review-answers.md`.
