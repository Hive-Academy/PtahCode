# Step B design: installable PWA for the remote client

Status: proposal. Step B waits for the user's choice (sent through the parent session).
Sources: `research-pwa.md` (cited platform rules), `.ptah/tmp/TASK_2026_2647_a572/state-audit.md` (local), `context.md`.

## 1. What a PWA solves and what it does not solve

A PWA solves these problems:

- A Home Screen icon and a standalone window without the browser bar.
- Notifications on iOS. iOS gives notification permission only to Home Screen web apps (iOS 16.4+).
- A calm "Ptah is not reachable" page instead of a browser error page when the desktop is off.
- On Android: file and text share into Ptah, and in-scope links that open the app.
- More stable storage on iOS. `navigator.storage.persist()` is granted more often to Home Screen apps, and a Home Screen app has its own ITP day counter.

A PWA does not solve these problems:

- A service worker does not keep a WebSocket alive in the background. Android Chrome 139+ freezes a hidden page and its workers after 1 minute. iOS timing is not documented. Step A (wake probe, resume, restore) stays necessary for an installed app too.
- No background work without Web Push. Background Sync is not available on all platforms.
- iOS: no share target, no link capture, and storage separate from Safari. The installed iOS app must pair again. The host then shows two devices (Safari and the app).
- Each origin is a separate app (loopback, tailnet name, a renamed machine).
- The phone must still run Tailscale to reach the `*.ts.net` name.

## 2. Scope of the proposal (B1 to B4, smallest first)

| Part | Content | Effort | Needs a user decision |
|---|---|---|---|
| B1 Manifest and icons | `manifest.webmanifest` served by the host (`id`, `start_url: /`, `scope: /`, `display: standalone`, theme colors, 192/512 and maskable icons, `apple-touch-icon`). Tailnet origin only by default. | S | Origin choice (decision 3) |
| B2 App-shell service worker | Precache hashed bundles per desktop version plus one static offline page. HTML network-first with fallback to the offline page, never to an old HTML. "Update ready" prompt; no automatic `skipWaiting()`. | M | No |
| B3 Badge and local notifications | `setAppBadge(n)` with the "needs you" count from the attention snapshot. `showNotification` from the page while it runs (finished run, question, permission request). No push service. | S | Permission prompt wording |
| B4 Web Push (optional) | VAPID keys on the host, subscription per device token, "no content" payload ("Ptah needs you"), deleted on revoke. | L | Yes: third-party push service (decision 1) |
| B5 Share target (Android) | `share_target` POST handled by the worker, files passed to the page, then `POST /api/upload`. The worker keeps no copy. | M | No |

## 3. Service worker rules (security)

- The worker `fetch` handler calls `respondWith` only for GET requests to hashed bundle paths and the offline page. It returns early for every other request, including `/api/*`, `/ws`, `/pair*`, `/__ptah/*`, the renderer HTML, and every non-GET request.
- The worker never caches chat content, tokens or API responses. Chat content comes only over the WebSocket, which a worker never sees. The token is only in `localStorage`, the auth frame and the `Authorization` header.
- Cache names include the desktop version. On `activate`, the worker deletes every cache with another version.
- Serve the worker at `/sw.js` with scope `/`, `Cache-Control: no-cache`, and add `worker-src 'self'; manifest-src 'self'` to the CSP. This changes `route-table.ts` and `security-headers.ts`.
- Revoke and unpair: the bridge already deletes the token on a 4401 close. Add: clear `ptah.*` keys in `localStorage`, clear the caches, unregister the worker, close shown notifications (`getNotifications()` then `close()`), and clear the badge. The host deletes the push subscription of the device (B4) in the same revoke transaction.

## 4. Update behavior when the desktop version changes

1. The host serves a new `sw.js` (the version string changes the bytes).
2. The browser installs the new worker. It waits while the old page is open.
3. The bridge compares the host version in `auth:ok` with its own build version. On a mismatch, it shows a small "Ptah was updated. Reload" prompt. A protocol mismatch (close 4400) keeps today's "reload once" rule.
4. On reload, the new worker activates and deletes the old caches.

## 5. Notification options (decision 1 for the user)

| Option | App closed: Android | App closed: iOS | Third party sees | Cost |
|---|---|---|---|---|
| (a) Local only | No (page frozen after about 1 min) | No | Nothing | Low |
| (b) Web Push, "no content" payload | Yes (Google FCM) | Yes, Home Screen app, iOS 16.4+ (Apple APNs) | Encrypted payload, timing, size, which host talks to which device | Medium |
| (c) Local by default, Web Push opt-in per device | As (b) when opted in | As (b) when opted in | As (b) for opted-in devices only | Medium |

Recommendation: (c). It keeps today's "no third party" property for every device that does not opt in. The opt-in screen must say in plain words that Google or Apple then sees when Ptah notifies this device.

## 6. What remains valid from TASK_2026_858_f7b9

From `research-pwa.md`, section "Valid parts of TASK_2026_858_f7b9":

- Still valid: install flow per browser (§9.1), 360 px usable layout (§9.2), offline shell in a reduced form (§9.4), push content choice with "no content" as option 1 (§9.5, U3), stop pushes on unpair or revoke (§9.6), shell served by the user's own host (§9.7, U4 option 1), and risk R6 (iOS needs an installed app and vendor push services).
- Not valid: the worker-service and fleet architecture, the transports (SSH, Cloudflare Tunnel), and the event log design of the worker services. The remote client talks to the Electron host only. The resume protocol of step A replaces the earlier replay design.

## 7. Open decisions for the user

1. Notifications: (a) local only, (b) Web Push, or (c) local plus Web Push opt-in per device.
2. Service worker scope: offline page and update prompt only, or also share target (Android) and notifications.
3. Manifest origin: tailnet only, or loopback too (desktop browser install).
4. iOS: accept a second pairing inside the installed app. No platform transfer exists.
5. Tell users before they turn on Serve that Tailscale HTTPS publishes the machine name in Certificate Transparency logs.

## Amendments after the security review (`.ptah/tmp/TASK_2026_2647_a572/security-review.md`, local)

- B3 local notifications use the same "no content" rule as B4: the text is "Ptah needs you" or
  "A run finished", with no session title, prompt, file path or tool name on a lock screen.
- The fetch handler is an allowlist only: `respondWith` only for GET of same-origin hashed
  bundles and the static offline page. Opaque or redirected responses never enter the cache.
- Add `manifest-src 'self'` and `worker-src 'self'` to the copied renderer CSP
  (`renderer-html.ts`) and explicit routes for `manifest.webmanifest` and `sw.js`.
- B4: opt-in per device, VAPID private key on the host only, subscription deleted in the revoke
  transaction.
