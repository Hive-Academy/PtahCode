# PWA platform rules for the Ptah remote browser client

Sources read 2026-12-28. Sources without a date are undated. Labels: verified (primary source read), inferred, unverified.

Local facts used (read in this worktree):

- `libs/backend/remote-access/src/lib/http/security-headers.ts:5-29`: default `Cache-Control: no-store`; renderer CSP has no `default-src` (no `worker-src`/`manifest-src` limit); hashed files are immutable.
- `static-files.ts:35` maps `.webmanifest`; `:66-71` HTML and assets `no-store`, other unhashed files `no-cache`.
- `route-table.ts:75-117`: `/` is generated HTML; `/__ptah/` serves only `bridge.js` and `overlay.css`; no manifest or worker route.
- `origin-policy.ts:118-138`: loopback (http) and tailnet (https) authorities.
- `bridge.js:53-56`: token in `localStorage`; `:1262-1264` reconnect on `visibilitychange`, `pageshow`, `online`.

## 1. Installability

Short answer: The `*.ts.net` HTTPS origin qualifies on Android Chrome and iOS Safari. `http://127.0.0.1` is a secure context, but it is reachable only from the desktop itself, so it does not help a phone. Chrome needs no service worker for menu install.

Details:

- Chrome criteria (verified, web.dev): HTTPS; `name` or `short_name`; `icons` with 192 px and 512 px; `start_url`; `display` is `fullscreen`, `standalone`, `minimal-ui` or `window-controls-overlay`; `prefer_related_applications` absent or false; one click or tap and 30 s on the page.
- Service worker (verified, Chrome blog): the `fetch()` handler requirement was removed for menu install in Chrome 108 (mobile) and 112 (desktop). The automatic install prompt still required a `fetch` handler at that time. The current prompt rule in 2026 is unverified.
- Secure context (verified, MDN, modified 2026-09-14): `https`, `localhost`, and `127.0.0.0/8` are potentially trustworthy. Chrome installability on loopback http is unverified (web.dev names only HTTPS).
- `*.ts.net` (verified, Tailscale KB, validated 2025-12-10): Tailscale gets a Let's Encrypt certificate. So the name is a normal public-CA HTTPS origin (inferred: it meets the HTTPS rule). The KB warns that the full device name is published in the Certificate Transparency log.
- iOS/iPadOS (verified, WebKit): since iOS 26, every site added to the Home Screen opens as a web app unless the user turns off "Open as Web App"; manifest icons are used (2025-09-15). iOS 16.4 push needed `display: standalone` or `fullscreen` (2023-02-16).
- `apple-touch-icon` versus manifest icon precedence: unverified.
- Maskable icons (verified, web.dev): `purpose: "maskable"`, keep content in the central circle of 40 % radius. Keep separate `any` icons.
- `id` (verified, MDN, modified 2026-12-10): `id` must be same-origin with `start_url`. Without `id`, `start_url` is the identity. Set an explicit `id` so a later `start_url` change does not create a second app.
- `theme_color`, `scope` default: not checked.

Local consequence: each authority is a separate origin. A loopback install, a tailnet install, and a renamed tailnet machine are three separate apps with separate storage and separate pairing.

Sources: https://web.dev/articles/install-criteria; https://developer.chrome.com/blog/update-install-criteria (2023); https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts (2026-09-14); https://tailscale.com/kb/1153/enabling-https (2025-12-10); https://webkit.org/blog/17333/webkit-features-in-safari-26-0/ (2025-09-15); https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ (2023-02-16); https://web.dev/articles/maskable-icon; https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/id (2026-12-10).

## 2. Background, lifecycle, bfcache, sync

Short answer: A service worker cannot hold the WebSocket. Hidden pages get frozen; the client must reconnect on return. Chrome no longer blocks bfcache for an open WebSocket; it closes the socket instead.

Details:

- Page Lifecycle (verified, developer.chrome.com, updated 2026-10-16): states active, passive, hidden, frozen, terminated, discarded. `freeze` and `resume` fire on `document` (Chrome 68+). No event fires on discard; check `document.wasDiscarded` on load. Advice: close WebSockets on `freeze`, reopen on return.
- Android Chrome (verified, blink-dev PSA 2025-08-12): background pages and their workers freeze after 1 minute (was 5), from Chrome 139. Whether installed WebAPKs differ is not stated.
- Desktop Chrome 133+ with Energy Saver: hidden, silent pages can freeze after 5 minutes (verified, 2025-01-20).
- iOS Safari background suspension timing: no primary source found; unverified.
- bfcache (verified, web.dev, updated 2026-10-16): Chrome (as of 149) and Safari do not block bfcache for open WebSockets; other browsers do. The blink-dev PSA "Disconnect WebSockets on BFCache entry" says Chrome closes the socket and fires `close`. `Cache-Control: no-store` on the page has historically excluded it from bfcache; Chrome work to change that is in progress.
- Background Sync: "Limited availability" (MDN, 2024-04-22). Periodic Background Sync: installed app only, browser picks the timing, known networks only (developer.chrome.com). Safari and Firefox support: unverified.

Local consequence: `bridge.js` already reconnects on `pageshow` and `visibilitychange`. Add `freeze`/`resume` handling (inferred). Renderer HTML is `no-store`, so Chrome may skip bfcache; that is acceptable.

Sources: https://developer.chrome.com/docs/web-platform/page-lifecycle-api (2026-10-16); https://groups.google.com/a/chromium.org/g/blink-dev/c/NXZ_aTNzR2w (2025-08-12); https://developer.chrome.com/blog/freezing-on-energy-saver (2025-01-20); https://web.dev/articles/bfcache (2026-10-16); https://groups.google.com/a/chromium.org/g/blink-dev/c/52nlr8z3Png; https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API (2024-04-22); https://developer.chrome.com/docs/capabilities/periodic-background-sync.

## 3. App shell caching and update

Short answer: Keep the current HTTP cache split. If a service worker is added, precache only hashed bundles plus a static offline page, fetch the HTML network-first, and never let it touch `/api/*`, `/ws`, `/pair*`, or `/__ptah/*`.

Details (verified, web.dev service worker lifecycle):

- A new worker waits until no client uses the old one. `skipWaiting()` can mix old page and new worker; "If this might break things, don't use `skipWaiting()`." `clients.claim()` can be troublesome.
- Chrome 68+ ignores HTTP cache headers for the worker script update check (`updateViaCache` changes this). A byte change triggers an update.
- Update UI: listen to `updatefound`, the installing worker `statechange`, and `controllerchange`; then show "Update ready, reload".

Strategy here (inferred):

- Precache hashed bundles per desktop version.
- Fetch the generated renderer HTML from the network. Fall back to a static "Ptah is not reachable" page, not a cached HTML: old HTML with a new host protocol breaks.
- Do not call `skipWaiting()` automatically. The host version comes in `auth:ok`; on mismatch the page reloads.
- Never cache: the worker `fetch` handler returns early (no `respondWith`) for any non-GET request and for `/api/`, `/ws`, `/pair`, `/__ptah/`. The token is only in `localStorage` and in the auth frame and `Authorization` header (`bridge.js:23-26`), so a cache cannot hold it if those routes are skipped. Chat content arrives only over the WebSocket, which a service worker never sees.
- Routes: serve the worker at `/sw.js` (scope `/`) or `/__ptah/sw.js` with `Service-Worker-Allowed: /`; both change the route table. If the CSP gains `default-src`, add `worker-src 'self'` and `manifest-src 'self'`.

Source: https://web.dev/articles/service-worker-lifecycle.

## 4. Badging API

Short answer: Works on desktop Chrome/Edge (installed) and iOS 16.4+ Home Screen apps. On iOS the badge shows only after notification permission. Android Chrome does not support `setAppBadge`; Android shows a dot from unread notifications.

Details (verified):

- Chrome: Windows and macOS from Chrome 81; app must be installed; no permission prompt. Android: not supported; dot only (developer.chrome.com).
- iOS: apps can set the badge before permission, but it appears only after the user allows notifications (WebKit 2023-02-16). Safari 16.4 post: badge permission is granted with notification permission.
- API exists on `WorkerNavigator`, so a service worker can set it (MDN, 2024-07-25).

Sources: https://developer.chrome.com/docs/capabilities/web-apis/badging-api; https://webkit.org/blog/13966/webkit-features-in-safari-16-4/ (2023-03-27); https://developer.mozilla.org/en-US/docs/Web/API/Badging_API (2024-07-25).

## 5. Notifications

### 5a. Local notifications (no push service)

- `new Notification()` throws `TypeError` in nearly all mobile browsers; use `ServiceWorkerRegistration.showNotification()` (verified, MDN, 2026-10-11). So a service worker is required for phone notifications even without push.
- Local notifications need a running page. Android freezes it after 1 minute in the background (section 2) (inferred).
- iOS: notification permission exists only for Home Screen web apps (WebKit 2023-02-16 states this for push; for local notifications it is inferred).

### 5b. Web Push with VAPID

- The browser chooses the push service; developers have no control; payload must be encrypted; VAPID identifies the sender (verified, web.dev).
- Chrome: FCM endpoints at `fcm.googleapis.com` (verified, Chrome blog "Web Push Interoperability Wins", old). Safari/iOS: Apple Push Notification service, endpoints on `*.push.apple.com` (verified, WebKit 2022-06-07 and 2023-02-16). Firefox: Mozilla autopush, `updates.push.services.mozilla.com` (verified, autopush docs).
- What the push service sees (verified, RFC 8291 section 7, RFC 8030 section 8): payload is encrypted end to end. The service sees which application server talks to which user agent, the subscription, the timing and the length (unless padded), and all HTTP headers including `Topic`, `TTL`, `Urgency`.
- iOS rules (verified, WebKit): iOS/iPadOS 16.4+, Home Screen web app only, permission from an explicit user gesture, `userVisibleOnly: true`. Each push must show a notification, or the subscription is revoked. No silent push.
- Local consequence: the desktop app would call Google, Apple or Mozilla, the first third-party path in remote access. Pushes work only while the desktop app runs.

### 5c. Alternatives without a big-vendor push service

- ntfy self-hosted (verified, docs.ntfy.sh): on iOS, instant delivery needs a central server; the self-hosted server forwards a poll request with only the message ID and a SHA-256 of the topic URL to `ntfy.sh`, which uses APNs. Without upstream, iOS delivery "can take hours". The user also needs the ntfy app.
- UnifiedPush (verified, unifiedpush.org): Android and Linux only; no iOS listed.
- Tailscale-only: no Tailscale push feature found; unverified.
- Email: not researched; needs a mail provider.

| Option | Works when app closed: Android | Works when app closed: iOS | Third party sees | Setup cost |
| --- | --- | --- | --- | --- |
| Local only (page or worker while page runs) | No (frozen after ~1 min) | No (unverified timing) | Nothing | Low: service worker + permission |
| Web Push (VAPID) | Yes (FCM) | Yes, Home Screen app, iOS 16.4+ (APNs) | Encrypted payload, timing, size, sender-receiver pairing, headers | Medium: VAPID keys, subscription store, revoke on unpair, outbound HTTPS |
| ntfy self-hosted + upstream | Yes (own app) | Yes via ntfy.sh + APNs | ntfy.sh: message ID, topic hash, timing; APNs: timing | High: extra server, extra app, not in the PWA |
| UnifiedPush | Yes (distributor app) | No | Depends on distributor | High; Android only |
| Email | Yes | Yes | Mail provider sees content | Medium; outside the PWA |

Sources: https://developer.mozilla.org/en-US/docs/Web/API/Notification/Notification (2026-10-11); https://web.dev/articles/push-notifications-how-push-works; https://developer.chrome.com/blog/web-push-interop-wins (2016, old); https://webkit.org/blog/12945/meet-web-push/ (2022-06-07); https://mozilla-services.github.io/autopush-rs/; https://www.rfc-editor.org/rfc/rfc8291.html (2017-11); https://www.rfc-editor.org/rfc/rfc8030.html (2016-12); https://docs.ntfy.sh/config/; https://unifiedpush.org/.

## 6. Web Share Target

Short answer: Android Chrome (WebAPK) and ChromeOS, installed apps only. Not iOS.

Details (verified): Chrome 76+ Android, 89+ desktop; files need `POST`, `multipart/form-data`, `files` with `accept`; a service worker must handle the POST and pass files to the page (developer.chrome.com). web.dev lists only Android with WebAPK and ChromeOS. Sending with `navigator.share()` works on iOS too.

Local consequence: a shared file goes worker → page → `POST /api/upload` (RT-06, token and exact Origin, `route-table.ts:43-48`). The worker must not keep it.

Sources: https://developer.chrome.com/docs/capabilities/web-apis/web-share-target; https://web.dev/learn/pwa/os-integration.

## 7. iOS storage

Short answer: A Home Screen app does not share storage with Safari. So the token that `pair.js` wrote in Safari is not visible in the installed app. The installed app needs its own pairing.

Details:

- WebKit bug 181849 (status NEW, last modified 2022-06-14): a WebKit engineer wrote "The current behavior (on Apple platforms) is by design. Home Screen apps are created as isolated entities without shared state with the browser." Verified as a 2022 statement; current behaviour assumed unchanged (inferred).
- ITP 7-day cap (verified, WebKit 2020-03-24): ITP deletes all script-writable storage (including `localStorage`, IndexedDB, service worker caches) after seven days of Safari use without interaction. Home Screen apps are not exempt by rule, but "have their own counter of days of use", which advances only when the app is used. WebKit does not expect first-party data in them to be deleted.
- Persistence (verified, WebKit 2023-08-10): `navigator.storage.persist()` is supported; WebKit grants it by heuristics "like whether the website is opened as a Home Screen Web App". Persistent storage avoids eviction.

Local consequence: the installed iOS app opens `/pair` inside itself to pair. Call `navigator.storage.persist()` after pairing. The Safari tab and the app count as two devices on the host.

Sources: https://bugs.webkit.org/show_bug.cgi?id=181849 (2022-06-14); https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/ (2020-03-24); https://webkit.org/blog/14403/updates-to-storage-policy/ (2023-08-10).

## 8. Deep links

Short answer: Android yes, for URLs inside `scope`. iOS no.

Details (verified):

- Android: the WebAPK registers an intent filter with `pathPrefix` equal to `scope`, so in-scope links open the app (web.dev WebAPKs, OS integration).
- `launch_handler.client_mode`: `navigate-new`, `navigate-existing`, `focus-existing` (`window.launchQueue`), `auto`; platforms not stated.
- iOS/iPadOS: "It's impossible to capture URLs on PWAs installed on iOS and iPadOS from Safari" (web.dev OS integration).
- `capture_links`: not found in current primary docs; unverified.

Local consequence: a `notificationclick` handler can open the right session on both platforms (inferred). Plain links open the app only on Android.

Sources: https://web.dev/articles/webapks; https://web.dev/learn/pwa/os-integration; https://developer.chrome.com/docs/web-platform/launch-handler.

## What a PWA solves for this client

- Home Screen icon and standalone window.
- Any notifications on iOS (Home Screen apps only); closed-app alerts only with Web Push.
- An offline "Ptah not reachable" page instead of a browser error.
- On Android: in-scope deep links and file share into the app.
- `persist()` storage on iOS, so the token is less likely to be evicted.

## What it does not solve

- The WebSocket still drops when the app is hidden (Android freeze after about 1 minute; iOS unverified). Reconnect and replay stay necessary.
- No background work without Web Push. Background Sync is not cross-platform.
- iOS: no share target, no link capture, separate storage from Safari.
- Each origin (loopback, tailnet name, renamed machine) is a separate app.
- The phone must still run Tailscale to reach the `*.ts.net` name.

## Valid parts of TASK_2026_858_f7b9

Still valid:

- `task-description.md` §9.1: documented install flow per browser and standalone launch. Floor from this report: Android Chrome and iOS/iPadOS 16.4+ Safari Home Screen.
- §9.2: 360 px usable layout.
- §9.4 in a reduced form: offline shell shows "not reachable"; "last known state" applies only if the client stores state (today `ptah.remote.webviewState.v1`, `bridge.js:55`).
- §9.5 and U3 (`task-description.md:211`): push content choice; option 1 "no content" fits the RFC 8291 metadata exposure.
- §9.6: stop pushes on unpair or revoke; `implementation-plan.md:1408-1409` "subscriptions are per token and deleted on revoke".
- §9.7 and U4 option 1 (`task-description.md:212`): the shell comes from the user's own host; now the Electron host.
- R6 (`task-description.md:606`): iOS needs an installed app; vendor push services. Confirmed.

Not valid:

- `implementation-plan.md:1405-1407`: separate `apps/ptah-remote-pwa` app, `WorkerClient`, `MachinesApi`, served by `worker-server.ts`. The remote client reuses the Electron renderer with `bridge.js`.
- `implementation-plan.md:1407`: token in IndexedDB. The current client keeps it in `localStorage` (`bridge.js:53-54`). Both are cleared together under ITP, so a move gives no storage benefit by itself (inferred).
- `implementation-plan.md:1408`: "worker-owned VAPID keys". Here the Electron host would own them.
- U4 option 2 and Cloudflare (Phase 4, `implementation-plan.md:1411-1414`): outside this client, which uses Tailscale Serve only.
- `design-spec.md:204` D7 and `batch-26-report.md:93`: Electron OS notifications; not a browser concern.
- `future-enhancements.md:19-29` (P2 before the mobile PWA): worker defects only.

## Open decisions for the user

1. Notifications: (a) local only, no third party, no closed-app alerts; (b) Web Push through FCM, APNs and autopush, with "no content" payloads (U3 option 1); (c) both, push opt-in per device. Option (b) and (c) add outbound traffic to Google, Apple or Mozilla.
2. Service worker scope: offline page and update prompt only, or also share target and notifications.
3. Which origin gets the manifest: tailnet only, or loopback too (desktop browser install).
4. iOS pairing: accept a second pairing inside the installed app, or design a transfer step (none exists in the platform).
5. Device name exposure: Tailscale HTTPS publishes the device name in CT logs; tell users before they turn on Serve.

## Unknowns

- iOS suspension timing: log `visibilitychange`, `freeze` and WebSocket `close` times on an iPhone.
- WebAPK minting for a tailnet-only origin: the Chromium README says a Chrome server generates the shell APK; its inputs are undocumented. Experiment: install from a `*.ts.net` name and check for a WebAPK or a shortcut.
- Whether iOS 26 needs a manifest `display` value for Web Push.
- Current Chrome install-prompt rule for a `fetch` handler.
