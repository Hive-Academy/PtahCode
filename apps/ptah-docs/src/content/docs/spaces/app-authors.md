---
title: Spaces for App Authors
description: Reference for building MCP Apps that run as Spaces in PtahCode — origin format, CSP, CORS, transport contract, manifests, and bridge messages.
---

This guide documents the host contract for MCP Apps running as **Spaces** in the PtahCode desktop app (MCP Apps specification `2026-01-26` plus the `ptah.live/space` extension v1).

## Origin and document URL

PtahCode serves each Space document over a custom privileged scheme, `ptah-space:`, inside a cross-origin `<iframe sandbox="allow-scripts allow-same-origin" allow="" referrerpolicy="no-referrer">`:

```text
Origin:       ptah-space://<host>
Document URL: ptah-space://<host>/s/<spaceKey>/index.html
```

- **`<host>`** — 26 lower-case RFC 4648 base32 characters (`[a-z2-7]{26}`), computed as the first 26 characters of `base32(SHA-256(JSON.stringify([connectionId, serverOrigin])))`.
- **`<spaceKey>`** — 16 lower-case base32 characters (`[a-z2-7]{16}`), computed as the first 16 characters of `base32(SHA-256(launchToolName))`.
- **One origin per connection** — each added connection receives a random UUID `connectionId`. Two connections to the same server get separate origins, and removing and re-adding a connection creates a new origin with empty storage. Multiple launch tools on the same connection share the connection's origin under distinct `/s/<spaceKey>/index.html` paths.
- **One-shot document serving** — the protocol handler answers only `GET` for the exact document URL (no query string, hash, port, or credentials), serves the document once per launch with `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff`, and returns `404` on any reload or other path.
- **Navigation and reload guard** — only the initial mount is allowed. Any in-frame navigation, reload, second `load` event, or second `ui/initialize` tears down the frame and prompts the user to **Retry**.
- **Document format and size** — `resources/read` must return `mimeType: "text/html;profile=mcp-app"` (UTF-8 `text` or valid base64 `blob`) at or below **5 MiB** (`5,242,880` bytes).

## Content Security Policy (CSP)

PtahCode builds the document's `Content-Security-Policy` header from parsed and normalized entries in the launch resource's `_meta.ui.csp` (`connectDomains` and `resourceDomains`):

```http
default-src 'none';
script-src 'self' 'unsafe-inline' <resourceDomains>;
style-src 'self' 'unsafe-inline' <resourceDomains>;
img-src 'self' data: <resourceDomains>;
font-src 'self' data: <resourceDomains>;
media-src 'self' data: <resourceDomains>;
connect-src <connectDomains or 'none'>;
frame-src 'none';
object-src 'none';
worker-src 'none';
base-uri 'self';
form-action 'none'
```

### Allowed and rejected origins

| Rule                      | Public app server                                                                                                                                                                                                                                                       | Local development server (`http://127.0.0.1`, `http://localhost`, `http://[::1]`)                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `resourceDomains` schemes | `https:` only                                                                                                                                                                                                                                                           | `https:`, plus `http:` on `127.0.0.1` or `localhost`                                                         |
| `connectDomains` schemes  | `https:`, `wss:`                                                                                                                                                                                                                                                        | `https:`, `wss:`, plus `http:` / `ws:` on `127.0.0.1` or `localhost`                                         |
| IP literals               | All IP literals rejected (IPv4, IPv6, numeric/short forms, IPv4-mapped IPv6, loopback, private, link-local, CGNAT, metadata)                                                                                                                                            | `127.0.0.1` allowed (no wildcard); `[::1]` is rejected because browsers drop bracketed IPv6 CSP host sources |
| Local / private names     | `localhost`, `*.localhost`, `local`, `*.local`, `internal`, `*.internal`, `*.localdomain`, `*.lan`, `*.home`, `home.arpa`, `*.home.arpa`, and single-label hosts rejected                                                                                               | `localhost` allowed (no wildcard); other local names rejected                                                |
| Wildcards                 | First label only (`https://*.example.com`). Bare `*`, scheme-only (`https:`), mid-label wildcards, and wildcards directly above a public suffix (`*.com`, `*.co.uk`, `*.github.io`, `*.workers.dev`) rejected                                                           | Same rules; wildcards are not allowed on loopback hosts                                                      |
| Injection and keywords    | Rejected: CSP keywords (`'unsafe-eval'`, `'wasm-unsafe-eval'`, `'unsafe-hashes'`, `'strict-dynamic'`, nonces, hashes), `data:` / `blob:` / `filesystem:` / `ptah-*:` schemes, paths/queries/credentials, and `"`, `'`, `;`, `,`, `%`, whitespace, or control characters | Same                                                                                                         |
| Limits                    | Up to **32 origins** per list, **253 characters** per host, **8 KiB** total CSP header                                                                                                                                                                                  | Same                                                                                                         |

Additional host enforcement:

- **Dropped entries** — invalid entries are dropped without widening the baseline and logged as warnings (`[Spaces] CSP <list> dropped "<value>": <reason>`).
- **Ignored lists** — `frameDomains` and `baseUriDomains` are ignored (`frame-src 'none'`, `base-uri 'self'`).
- **Host-change disclosure** — if a later launch returns a different accepted set of `connectDomains` or `resourceDomains`, PtahCode displays `"This app changed the hosts it may contact"` in the Space header.
- **No workers** — `worker-src 'none'` blocks web workers and `allowServiceWorkers: false` blocks service workers.
- **Cookies stripped** — PtahCode strips `Cookie` request headers and `Set-Cookie` response headers on all subframe requests.
- **WebRTC policy** — PtahCode sets `disable_non_proxied_udp` on the host window.
- **DNS resolution limit** — CSP validates hostnames, not resolved IP addresses, so DNS rebinding is not prevented by CSP alone.

## CORS for static modules and fonts

Cross-origin `<script type="module">` and font requests from a Space frame are CORS requests carrying:

```http
Origin: ptah-space://<26 base32 characters>
```

Your static asset server must answer with:

```http
Access-Control-Allow-Origin: *
```

Do not require credentials on static asset requests, and do not restrict CORS to `Origin: null` (which only matches opaque-origin sandboxes and fails under `ptah-space:`). Remember to include the asset server origin in `_meta.ui.csp.resourceDomains`.

## Transport and no-retry contract

PtahCode connects to the app server from the Electron main process using MCP **Streamable HTTP**:

- **Authentication** — sends a static `Authorization: Bearer <key>` header when a key is configured. PtahCode does not pass an `authProvider` and never replays a request after a `401`.
- **Extension capability** — announced during `initialize`:

```json
{
  "capabilities": {
    "extensions": {
      "io.modelcontextprotocol/ui": {
        "mimeTypes": ["text/html;profile=mcp-app"]
      }
    }
  }
}
```

- **Redirects refused** — `redirect: "error"` is enforced on every `GET` and `POST` request. Any `3xx` response fails immediately without following redirects or forwarding `Authorization`.
- **No automatic retries** — `maxRetries` is `0`. Timeouts, dropped connections, premature SSE stream EOFs, `401`, and `404` responses are never retried automatically; the app receives the error directly so write operations are never duplicated.
- **Timeouts and limits**:
  - **60 s** timeout per `tools/call` or `resources/read` request (aborts the underlying HTTP POST socket).
  - **Max 8 in-flight** app requests per Space instance; additional requests fail with `{ "code": -32000, "message": "busy" }`.
  - **5 MiB** maximum size for `resources/read` responses.
- **Tool visibility** — `tools/call` from a Space frame is permitted only for tools in that connection's `tools/list` whose `_meta.ui.visibility` includes `"app"`. Omitting `visibility` defaults to `["model", "app"]`; a malformed `visibility` array blocks all callers. Send `notifications/tools/list_changed` when the server's tool list changes.

### Error mapping to the app

| Condition                                     | JSON-RPC error returned to the app                                                                                                            | Host behavior                                                                                                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP `401` (refused key)                      | `{ "code": -32001, "message": "Unauthorized", "data": { "httpStatus": 401 } }`                                                                | Transitions the Space to the unauthorized state; stops manifest polling until the key is updated or the user clicks **Retry**. **Check `error.data?.httpStatus === 401`** rather than relying only on `error.code`. |
| HTTP `404` (session lost)                     | `{ "code": -32002, "message": "App server unreachable", "data": { "reason": "session-expired" } }`                                            | Disposes the old transport so the next request starts a new MCP session; does not resend the failed request.                                                                                                        |
| Network error, dropped SSE stream, or timeout | `{ "code": -32002, "message": "App server unreachable", "data": { "reason": "network" \| "timeout" \| "http-error" \| "invalid-response" } }` | Transitions the Space to offline (or invalid for `invalid-response`); does not retry.                                                                                                                               |
| Concurrency limit exceeded (> 8 in flight)    | `{ "code": -32000, "message": "busy" }`                                                                                                       | Rejects immediately without calling the server.                                                                                                                                                                     |
| Upstream MCP JSON-RPC error                   | Passed through with original `code`, `message`, and `data` (sanitized against echoed auth headers/keys/URLs)                                  | Leaves connection state unchanged.                                                                                                                                                                                  |

Note on `-32002`: `tools/call` and `resources/read` return `-32002` with `message: "App server unreachable"` and a `data.reason` field, whereas `ui/message` and `ptah/space/submit-prompt` return `-32002` with `message: "Chat unavailable"` (no `data.reason`) when the Space cannot accept a composer draft. Distinguish the two by the method called and `error.message` (or `error.data?.reason`).

## Launch tool metadata

PtahCode discovers a Space from any tool in `tools/list` that declares:

- `_meta["ptah.live/space"].version === 1`
- `_meta["ptah.live/space"].manifestTool` — valid MCP tool name (`/^[A-Za-z0-9_.-]+$/`, 1–128 characters)
- `_meta.ui.resourceUri` — string starting with `ui://` (max 2048 characters)
- `_meta.ui.visibility` — includes `"app"` (or omitted)

Tools with a different numeric `ptah.live/space` version are ignored and logged once.

```json
{
  "name": "open_inventory",
  "title": "Inventory",
  "description": "Launch the Inventory Space",
  "inputSchema": {
    "type": "object",
    "properties": {
      "path": { "type": "string" }
    }
  },
  "_meta": {
    "ptah.live/space": {
      "version": 1,
      "manifestTool": "get_inventory_manifest"
    },
    "ui": {
      "resourceUri": "ui://inventory/app.html",
      "visibility": ["app"]
    }
  }
}
```

When the user opens a Space, PtahCode calls the launch tool itself (without a model) with `{ "path": "<path>" }` (using the Space's last saved path, else the manifest `home`, else `/`), reads `_meta.ui.resourceUri`, and delivers the unchanged `CallToolResult` to the frame after initialization.

## Manifest schema

PtahCode calls `manifestTool` with `{}` and validates `structuredContent`:

```json
{
  "version": 1,
  "title": {
    "en": "Inventory",
    "ar": "المخزون"
  },
  "home": "/overview",
  "menu": [
    {
      "id": "main",
      "label": { "en": "Workspace", "ar": "مساحة العمل" },
      "items": [
        {
          "id": "overview",
          "path": "/overview",
          "label": { "en": "Overview", "ar": "نظرة عامة" },
          "icon": "layout-dashboard"
        },
        {
          "id": "inbox",
          "path": "/alerts",
          "label": { "en": "Alerts", "ar": "التنبيهات" },
          "icon": "inbox",
          "count": 4
        }
      ]
    }
  ]
}
```

### Schema rules

- **`version`** — must be `1`.
- **Localized text maps** (`title`, group `label`, item `label`) — 1–20 BCP 47 locale keys (such as `en`, `ar`, `ar-EG`), each mapping to a non-empty trimmed string up to 200 characters. Resolution order (case-insensitive): exact locale (`ar-EG`) → language (`ar`) → `en` → first key.
- **Paths** (`home`, item `path`, and all bridge `path` fields) — up to 2048 characters, starting with `/`, never starting with `//`, with no backslash (`\`) and no control characters. Paths are app routes, not URLs.
- **`menu`** — up to 20 groups and 100 total items across all groups. Group and item `id` values are 1–100 characters.
- **`count`** (optional) — integer from `0` to `1,000,000,000`. Omit `count` when unknown; PtahCode never displays `0` for an omitted count.
- **Refresh schedule** — PtahCode refreshes the manifest on discovery/open, on `ptah/space/menu-changed` (coalesced to at most one in flight plus one queued), and every **60 seconds** while connected (backing off to 1, 2, and 5 minutes while offline). If a refresh returns an invalid manifest, PtahCode keeps the last valid manifest and shows a status notice.

### Supported Lucide icons

Set `icon` to one of the following Lucide icon names. Unknown or omitted names fall back to `AppWindow` (`app-window`):

| Icon names         |               |             |            |
| ------------------ | ------------- | ----------- | ---------- |
| `app-window`       | `bar-chart-3` | `file-text` | `folder`   |
| `globe`            | `home`        | `inbox`     | `layers`   |
| `layout-dashboard` | `list`        | `package`   | `settings` |
| `sparkles`         | `terminal`    | `users`     | `wrench`   |

## Bridge and extension messages

Communication between the Space iframe and PtahCode uses JSON-RPC 2.0 over `window.postMessage`, pinned to the exact `ptah-space://<host>` origin (never `"*"`).

### Bridge rules and limits

- **Max payload size** — **256 KiB** (UTF-8 JSON).
- **Rate limit** — **50 messages/second**, burst **100** across the frame bridge. Requests over the limit receive `{ "code": -32000, "message": "rate limited" }`; notifications over the limit are dropped. More than **1000 dropped messages in 10 seconds** tears down the frame. In addition, `ui/message` and `ptah/space/submit-prompt` share a dedicated **1 request/second**, burst **3** limit (`{ "code": -32000, "message": "rate limited" }`, not counted toward flood teardown).
- **Initialization order** — before `ui/notifications/initialized`, PtahCode accepts only `ui/initialize`, `ping`, and `ui/notifications/initialized`; all other requests (including `ui/message` and `ptah/space/submit-prompt`) and notifications are dropped without a reply. Sending `ui/initialize` a second time tears down the frame.
- **Startup delivery order** — immediately after `ui/notifications/initialized`, PtahCode sends:
  1. `ui/notifications/tool-input` (`{ "arguments": { "path": "<launchPath>" } }`)
  2. `ui/notifications/tool-result` (the full launch `CallToolResult`, unchanged)
  3. `ptah/space/visibility-changed` (`{ "visible": true | false }`)
  4. `ui/notifications/host-context-changed` (if theme, locale, style variables, or `chatOpen` changed since `ui/initialize`)
  5. The latest held `ptah/space/navigate` request, if one arrived before initialization (older held requests are rejected with `-32003` `"superseded"`).

### `ui/initialize` response

PtahCode replies to `ui/initialize` with:

- `protocolVersion`: `"2026-01-26"`
- `hostInfo`: `{ "name": "Ptah", "version": "<version>" }`
- `hostCapabilities`: `{ "serverTools": {}, "serverResources": {}, "openLinks": {}, "experimental": { "ptah.live/space": { "version": 1, "prompt": true } } }` (`openLinks` is included only when supported by the host; on the current desktop Space RPC port `supportsOpenLink` is `false`, so `openLinks` is omitted and `ui/open-link` returns `-32601` `"Method not supported"`)
- `hostContext`: `{ theme, locale, chatOpen, timeZone, platform: "desktop", displayMode: "fullscreen", containerDimensions?, styles: { variables }, toolInfo }`

Requests for unsupported capabilities (`ui/update-model-context`, `ui/request-display-mode`, `ptah/space/save-file`) receive JSON-RPC `-32601` (`Method not found` / `Method not supported`).

### Method reference

| Method                                                   | Direction  | Params / Result                                                                          | Notes                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/initialize`                                          | App → Ptah | Request → host capabilities & context                                                    | Must be sent once per frame load.                                                                                                                                                                                                                                         |
| `ui/notifications/initialized`                           | App → Ptah | Notification `{}`                                                                        | Unblocks host notifications and held navigation.                                                                                                                                                                                                                          |
| `ping`                                                   | Both       | Request `{}` → `{}`                                                                      | Connectivity check.                                                                                                                                                                                                                                                       |
| `tools/call`                                             | App → Ptah | `{ name, arguments? }` → `CallToolResult`                                                | App-visible tools on the same connection only; no retry.                                                                                                                                                                                                                  |
| `resources/read`                                         | App → Ptah | `{ uri }` → `ReadResourceResult`                                                         | Same connection only; 5 MiB limit; no retry.                                                                                                                                                                                                                              |
| `ui/open-link`                                           | App → Ptah | Request `{ url }` → `{}`                                                                 | Opens an external link when `hostCapabilities.openLinks` is present (rate-limit constant: 1/s, burst 2). The current desktop host port does not provide an external-link opener (`supportsOpenLink = false`) and returns `-32601` `"Method not supported"`.               |
| `ui/notifications/tool-input`                            | Ptah → App | Notification `{ arguments: { path } }`                                                   | Sent after `initialized`.                                                                                                                                                                                                                                                 |
| `ui/notifications/tool-result`                           | Ptah → App | Notification `CallToolResult`                                                            | Full launch result (`content`, `structuredContent`, `_meta`, `isError`) unchanged.                                                                                                                                                                                        |
| `ui/notifications/host-context-changed`                  | Ptah → App | Notification `{ theme?, locale?, chatOpen?, styles?: { variables } }`                    | Sent when theme, style variables, Space language, or chat drawer state (`chatOpen`) changes.                                                                                                                                                                              |
| `ui/resource-teardown`                                   | Ptah → App | Request `{}` → `{}`                                                                      | Sent on Space close, retry, or connection removal. **2-second** deadline before frame removal.                                                                                                                                                                            |
| `ui/message`                                             | App → Ptah | Request `{ role: "user", content: TextBlock \| ContentBlock[] }` → `{ delivered: true }` | Appends text to the Space chat composer after a blank line; never sends to a model. Joins text blocks with `\n` (other blocks ignored; max 20 blocks). Prompt 1–4000 chars, not only whitespace; rate limit 1/s, burst 3 (`-32000`). See [Prompt drafts](#prompt-drafts). |
| `ptah/space/submit-prompt`                               | App → Ptah | Request `{ prompt, path?, items?: [{ type, id, label }] }` → `{ delivered: true }`       | Appends text to the Space chat composer after a blank line; never sends to a model. Prompt 1–4000 chars (not only whitespace); optional `path` and up to 50 `items` for the next turn only; rate limit 1/s, burst 3 (`-32000`). See [Prompt drafts](#prompt-drafts).      |
| `ptah/space/location-changed`                            | App → Ptah | Notification `{ path, title }`                                                           | Updates active menu item, Space chat chip, and saved last path (throttled to 1/s). Ignored if `path` equals the current path. `title` max 200 chars.                                                                                                                      |
| `ptah/space/selection-changed`                           | App → Ptah | Notification `{ items: [{ type, id, label }] }`                                          | Updates Space chat selection chip. Empty `items` clears selection. Max 200 items; `type` max 100 chars; `id` and `label` max 200 chars.                                                                                                                                   |
| `ptah/space/menu-changed`                                | App → Ptah | Notification `{}`                                                                        | Triggers an immediate manifest refresh.                                                                                                                                                                                                                                   |
| `ptah/space/visibility-changed`                          | Ptah → App | Notification `{ visible: boolean }`                                                      | Sent once after `initialized`, then on route switch or `document.visibilityState` changes.                                                                                                                                                                                |
| `ptah/space/navigate`                                    | Ptah → App | Request `{ path, highlight?: [{ type, id }] }` → `{ path }`                              | Sent on menu-rail clicks or agent `ptah_space_navigate` calls. 15 s timeout; held until `initialized` (older held requests rejected with `-32003`).                                                                                                                       |
| `ui/notifications/size-changed`, `notifications/message` | App → Ptah | Notification                                                                             | Accepted as no-ops (the frame always fills the Space viewport).                                                                                                                                                                                                           |

### Prompt drafts

- **Append-only composer behavior** — the host opens the Space chat dock if hidden and appends the app's text to the user's composer after a blank line. It never replaces what the user typed, never focuses the composer, and never sends to a model; the user sees a status line instead.
- **Draft length cap** — the composer holds at most **8000 characters** in total (a long message already being sent does not count). If the new text does not fit, that text is ignored and the user sees a "message is full" status line. The chat still opens, any `items` or `path` still apply, and `{ "delivered": true }` is still returned. `{ "delivered": true }` means the host accepted the request, not that the text fit or was sent.
- **Per-turn `items` and `path`** — new `items` replace waiting items, `items: []` clears waiting items, and omitting `items` keeps them. A new `path` replaces any waiting `path`, and omitting `path` keeps it. A waiting item with the same `type` and `id` as an item in the app's selection (`ptah/space/selection-changed`) replaces that selection item. Turning off **Share selection** or removing the context chip leaves `items` and `path` out of the next message while sharing is off; they come back if the user turns sharing on again. Waiting `items` and `path` are cleared when the next message is sent, when the user removes them with the chip in the chat, on a new launch, and (`path` only) when the app reports a different location with `ptah/space/location-changed`.
- **Rate limit** — `ui/message` and `ptah/space/submit-prompt` share a **1 request/second**, burst **3** limit; requests beyond it receive `{ "code": -32000, "message": "rate limited" }` without counting as bridge flood drops.
- **Availability and initialization** — requests sent before `ui/notifications/initialized` get no reply. After initialization, a request from a Space that is not the visible tab (or is closing or has no live instance) receives `{ "code": -32002, "message": "Chat unavailable" }`.

## Theme, style variables, locale, and RTL

- **Theme** — `hostContext.theme` is `"light"` or `"dark"`. Switching PtahCode's theme sends `ui/notifications/host-context-changed` with the updated `theme` and `styles.variables`.
- **Style variables** — PtahCode supplies the following CSS tokens in `hostContext.styles.variables` (using `oklch(...)` color values where available):
  - `--color-background-primary`, `--color-background-secondary`, `--color-background-tertiary`
  - `--color-text-primary`, `--color-text-secondary`
  - `--color-border-primary`, `--color-border-secondary`
  - `--font-sans`
- **Locale and RTL** — `hostContext.locale` starts from the desktop host/browser locale (**Auto**) and updates via `ui/notifications/host-context-changed` whenever the user switches the Space header's **Language** menu (**Auto**, **English (en)**, **Arabic (ar)**). For RTL languages (`ar`, `fa`, `he`, `ur`), PtahCode sets `dir="rtl"` on the Space header and menu rail while keeping the iframe wrapper `dir="ltr"` so your app controls its own document direction from `locale`.

## Related

- [Spaces user guide](/spaces/) — connecting apps, key storage, and Space chat sharing
- [Apps](/mcp-and-skills/apps/) — agent-built interactive apps in the Apps tab
