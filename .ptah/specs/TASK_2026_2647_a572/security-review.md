# Security review: remote client continuity and PWA

Independent review of `design-continuity.md` and `design-pwa.md` against host and browser code. Fixed constraints stay in force: 30-day absolute and 14-day idle tokens; host-only capability list; loopback plus tailnet only; token only in the auth frame and `Authorization` headers; the service worker never caches chat, tokens or API responses; revoke ends resume state, stored browser data where possible, and notifications.

Knowledge search returned no enabled base.

## Current controls

- Auth is strict v1 (`frames.ts:7-13`). Extra keys fail parse. The host closes 4401 `auth-required` (`ws-host.ts:119-121`). The bridge then deletes the token unless the reason is `auth-timeout` (`bridge.js:45-51`, `:723-736`).
- Before auth the bridge ignores every frame except `auth:ok` with `v === 1` (`bridge.js:546-550`).
- Token mint uses 32 random bytes (`device-tokens.ts:14-24`). Session check and upload send `Authorization: Bearer` (`session-endpoint.ts:13`, `upload-endpoint.ts:142`).
- Idle and absolute limits are 14 and 30 days (`remote-access.constants.ts:45-46`). Only `hub.activity` extends idle life on RPC (`remote-rpc-dispatch.ts:70`, `:94`).
- One live socket per device; takeover closes 4411 (`remote-client-hub.ts:83-89`). Pairing admits one confirmed device (`device-store.ts:140-143`). Hub cap is 8 (`remote-access.constants.ts:56`).
- `filteredPush` drops `auth:ok` and desktop-only types (`remote-client-hub.ts:13-34`, `message-constants.ts:12-18`). `deliver()` returns when no client is live (`remote-client-hub.ts:176-178`).
- Host-only methods fail the remote gate (`remote-rpc-gate.ts:50-61`). Snapshot sets `alwaysAllow: false` (`remote-capability-snapshot.ts:19-24`). Remote `always_allow` becomes `allow` (`remote-param-rules.ts:114-131`).
- Revoke commits, then `onRevoked` closes sockets (`device-store.ts:225-232`). `markExpired` does not call `onRevoked` (`device-store.ts:312-315`).
- Origin policy is loopback HTTP or fresh tailnet HTTPS (`origin-policy.ts:114-139`). Funnel stops admission.
- Copied renderer CSP has `default-src 'none'` and `worker-src 'self' blob:` (`copy-renderer.js:157-165`). No `manifest-src`. Route table has no `/sw.js` (`route-table.ts:75-117`).
- Tabs store full messages under `ptah.tabs.ws.*` (`tab-workspace-partition.service.ts:623-627`). Unpair deletes only the token (`bridge.js:177-183`).

The designs state the fixed constraints. None asks to lengthen token life, open Funnel, move the token, or cache chat in a worker.

## 1. Resume protocol (A4a)

**Stolen or replayed cursor.** Design: A4a cursor. Likelihood medium if stored, low in page memory. Impact high: buffered pushes hold chat and cards. Verdict: OK if the host verifies the token first and binds the channel to that `deviceId`. A cursor never selects a device. Fix: keep the cursor in page memory. A foreign epoch yields snapshot.

**Cursor across devices or workspaces.** Design: channel per device and workspace generation. Likelihood low today, medium if pairing grows. Impact high. Verdict: needs change. The host has no workspace-generation counter; `auth:ok` only copies `workspaceRoot` (`ws-host.ts:135-156`). Fix: increment a generation on workspace change. Mismatch selects snapshot. Never reuse a ring across workspaces.

**Epoch prediction.** Design: fresh random epoch. Likelihood low with 128-bit random. Impact medium. Verdict: needs change. The design names UUID and not the CSPRNG. Fix: `crypto.randomUUID()`. Do not use a counter or device-store `credentialEpoch` (`device-store.ts:110-112`).

**Replay buffer memory (8 devices).** Design: 512 envelopes, 2 MiB, 120 s, 8 channels. Likelihood low under those caps. Impact medium. Verdict: OK if caps run on append, timer and read, including offline channels. Today `deliver()` skips work with no live client, so the new path must count retained channels. Fix: enforce the caps. Evict detached channels first. Keep the 8 MiB backlog guard.

**Replay after revoke or expiry.** Design: invalidate on `onRevoked`. Likelihood medium. Impact high. Verdict: needs change. Offline expiry never hits `onRevoked`. Fix: drop channel and ledger on revoke, `markExpired`, idle or absolute deadline, `bumpEpoch` and `closeAll`, even with no live socket. Later auth fails before replay.

**Replay of pushes the live filter would now block.** Design: same recipient rules for live and retained data. Likelihood low in one process; medium across restart or a wider desktop-only list. Impact high. Verdict: needs change. Filter-at-append is not enough. Fix: store the original envelope. At replay run `filteredPush` and current redaction again. A filtered hole becomes a gap and snapshot.

**Ordering and gaps.** Design: sequence, `caughtUp`, gap to snapshot. Likelihood medium on mobile drops. Impact high for approvals. Verdict: OK if the cursor advances only after ordered dispatch, duplicates drop, and actions stay disabled until `caughtUp` plus pending-card refresh.

**Downgrade between v1 and v2 auth.** Design: pre-auth `remote:hello` and 500 ms wait. Likelihood medium in mixed versions. A slow or lost hello makes a new bridge send v2 fields to an old host. Strict parse fails. Host closes 4401. Bridge deletes the token. Impact high: the device is unpaired. Verdict: needs change.

Safer handshake: keep v1 auth unchanged. After `auth:ok`, put `resume` in `features`. The bridge sends `{ type: 'remote:resume', epoch, lastSeq }`. The host holds live pushes until resume, fresh, or a short timeout.

This is safer because the auth frame stays the current strict object, so an old host cannot close 4401 and erase the token. Resume data moves only after token verify. An old bridge ignores unknown `auth:ok` fields. A new bridge on an old host never waits 500 ms and never sends resume. Today's bridge already ignores pre-auth frames other than `auth:ok`. Hello works only if every new bridge waits, and that wait is the token-delete path.

Hold rule: after confirmation, buffer that client's pushes. Replay or snapshot, then release. Cap the hold below the 5 s auth timeout. A missing resume must not leave the client silent. Prefer no pre-auth frame; hello also fingerprints a v2 host and holds a pending-auth slot (`maxPendingAuth` is 4).

## 2. Safe retries (A4b)

**Ledger abuse.** Design: 128 entries, 1 MiB, 120 s, digest of method and input. Likelihood medium. Impact medium. Verdict: OK if capacity is reserved before execute and a digest mismatch is refused. Fix: bind entries to device and epoch. `retryOnly` miss never executes.

**Duplicate execution.** Design: reserve before dispatch; join duplicates. Likelihood high on mobile drops. Impact high. Verdict: needs change until the host records the real apply result. Fire-and-forget returns `void` today (`ports.ts:46-49`). The design already forbids inferring success from void. Fix: return applied, stale or refused. A duplicate returns the stored receipt and does not dispatch again.

**Retried approval as consent.** Design: A3a pending list; "never turn a replayed card into consent." Likelihood medium. Impact high. Verdict: needs change. `handleResponse` drops an unknown id (`sdk-permission-handler.ts:1710-1718`). Every retry must use that check. A stored `applied` receipt may return. A new apply needs the request still pending and inside its deadline. Replay of `permission:request` must not enable Allow until the pending list confirms the id. Keep `always_allow` downgraded.

**Ledger bounds.** Verdict: OK if oversized results store `unknown` and stay inside 1 MiB. Do not evict a completed entry in a way that lets the same id execute again inside 120 s.

Replay, duplicate lookup and probe must not call `hub.activity`.

## 3. Wake probe (A1)

**Probe flooding.** Design: one probe per second; drop malformed probes. Likelihood medium. Impact low to medium. Verdict: OK if excess probes are ignored, pong goes only through `client.send`, and the 30 s protocol heartbeat is left alone.

**Idle-limit extension.** Design: never call `hub.activity`. Likelihood high if a bug touches `lastSeenAt` (`remote-client.ts:56-67`). Impact high. Verdict: OK if probes never touch idle life. Fix: test that 14-day idle still expires while probes continue. Unauthenticated ping must not pong.

**Pong leak.** Design: `{ type: 'remote:pong', id }`. Likelihood low if the body is only the id. Impact low after auth. Verdict: OK if pong carries only that id on an authenticated socket. Probe only when `auth:ok` lists `ping`. Old hosts drop unknown types (`remote-rpc-dispatch.ts:60-62`).

## 4. Stored data (A3)

**Drafts and scroll on a shared or lost device.** Design: A3b records, 16 KiB, 7-day expiry. Likelihood medium. Impact medium. Verdict: needs change. The design leaves shared-device default as an open question. Fix: default remote drafts to memory, or add an explicit keep-on-this-device choice. If drafts persist, scope keys by pairing, reject token-shaped text, and delete on send, close, revoke and unpair. Scroll offsets may persist.

**Transcript copy in `ptah.tabs.*` (gap 8).** Likelihood high today. Impact high. Verdict: needs change. A3 must delete remote tab blobs, legacy keys, webview state and drafts on revoke, expiry, unpair and pairing replacement. Clearing only new draft keys is not enough. Show cached transcript only after auth.

**Offline revoke.** Likelihood high. Impact high until the next page load that can run script. Verdict: OK under "where possible" if the next 4401 or 401 clears every key above before any transcript paint. Today `onUnauthorized` deletes only the token. If storage is blocked, stay on the pair screen. Keep a newer token if another tab paired (`bridge.js:723-727`).

**Safari ITP.** Safari can delete script storage after seven days without interaction (`research-pwa.md` §7). Likelihood medium in Safari tabs. Impact: availability, and a privacy gain. Verdict: OK. Call `persist()` after pairing. Do not promise recovery. Do not move the token to IndexedDB for this reason.

`pair.js` writes a new token and leaves old tab blobs (`pair.js:209-220`). Purge the previous pairing before the new session paints.

## 5. PWA (design-pwa.md)

Step B waits for the user. These findings apply if B1–B5 proceed.

**Worker scope and fetch rules.** Likelihood medium if the handler uses a denylist. Impact high. Verdict: needs change. The allowlist must be the only rule. Fix: `respondWith` only for GET of hashed bundles and the static offline page. No `respondWith` for HTML, `/api/*`, `/ws`, `/pair*`, `/__ptah/*`, manifest, `sw.js`, or any non-GET. B5 may pass files to the page and must keep no copy.

**Cache poisoning across versions.** Likelihood medium. Impact medium to high. Verdict: OK if cache names include the desktop version, activate deletes other caches, and only same-origin hashed URLs enter the cache. Reject opaque or redirected responses.

**Old worker serving old HTML.** Likelihood high if HTML is cached. Impact high. Verdict: OK if HTML never enters Cache Storage. Fix: network-only for `/` and `/index.html`. Offline fallback is one static page with no token and no chat. No automatic `skipWaiting()`. Keep the one-reload rule for close 4400.

**Manifest, worker routes, CSP.** Likelihood high if only `security-headers.ts` changes. Impact medium. Verdict: needs change. Copied renderer CSP already allows `worker-src 'self' blob:` and has `default-src 'none'`, so the manifest stays blocked until `manifest-src 'self'` is added in `copy-renderer.js`. `renderer-html.ts` rewrites only `connect-src`. Pair CSP must stay closed. Fix: explicit GET routes for `/sw.js` and the manifest; `no-cache` or `no-store` on `sw.js`; add `manifest-src 'self'`; do not register a worker on `/pair`.

**Lock-screen leak.** B3 shows notifications for finished run, question and permission. Attention titles exist today. Likelihood high if B3 copies those titles. Impact high. Verdict: needs change. B4 "Ptah needs you" is the right payload. Fix: fixed title and body, no chat, tool, path or question text. Badge is an integer. Clear badge and notifications on revoke when the page can run.

**Web Push metadata.** FCM, APNs or autopush see timing, size and host-device pairing. Likelihood certain if B4 ships. Impact medium if the payload has no content. Verdict: OK only with user decision 1, opt-in, and a plain notice that names Google or Apple. This outbound path is not Funnel. Fix: VAPID private key stays on the host. Bind subscription to the device token. No token in the payload.

**Subscription cleanup.** Likelihood medium if delete is late. Impact medium. Verdict: OK if the host deletes the subscription in the same persist that sets `revokedAt`, including `bumpEpoch`. After 4401 the page unsubscribes. The host must refuse send after revoke even if the browser is offline.

## 6. Test-only push seam

Threat: a packaged host exposes `__ptahE2eRemotePush.send` and injects pushes into the desktop window and remote hub (`ipc-bridge.ts:322-338`). Likelihood low for packaged builds. Impact high if enabled. Verdict: OK.

Install requires `isPackaged === false`, `PTAH_E2E === '1'` and `PTAH_E2E_REMOTE_PUSH === '1'` (`e2e-remote-push-hook.ts:17-25`). `wireRemoteAccess` passes `app.isPackaged` (`register-remote-access.ts:47`). Specs cover packaged true and bad flags. The hook is main-process `globalThis`; the remote browser cannot call it. A packaged build cannot enable it through env flags. An unpackaged run with both flags can inject pushes; that is the test purpose. `send` has no type allowlist; keep that only behind the three-part gate.

## Fixed constraints

| Constraint | Result |
| --- | --- |
| 30-day / 14-day token life | Hold. Probe and retry must not extend idle. |
| Host-only capability list | Hold. Replay must not add methods. |
| Loopback plus tailnet; never Funnel | Hold. Web Push is outbound, not Funnel. |
| Token only in auth and Authorization | Hold. Post-auth resume keeps this. |
| Worker never caches chat, tokens, API | Hold only with an allowlist fetch handler. |
| Revoke ends resume, data where possible, notifications | Needs expiry hook and full key purge. |

## Blocking findings

1. Replace pre-auth hello and v2 auth fields with post-auth resume. Keep v1 auth strict. Announce `resume` in `auth:ok.features`. Hold live pushes until resume, fresh, or a short timeout. This avoids 4401 and token deletion on an old host.
2. Re-filter every replayed push at send time. Drop channel and ledger on revoke, expiry, idle deadline, `bumpEpoch` and `closeAll`, including with no live socket.
3. Permission retry and replayed cards must re-check host pending membership and deadline. A stale Allow must not apply.
4. Revoke and unpair must delete `ptah.tabs.*` transcripts, webview state and drafts, not only the token. Run that purge on the next 4401 or 401 before cached chat paints. `pair.js` must purge the previous pairing.
5. If Step B ships notifications, B3 must use the same no-content rule as B4.
6. If Step B ships a worker or manifest, add `manifest-src 'self'` to the copied renderer CSP, add explicit routes, and keep the fetch handler as an allowlist that never stores HTML, API, token or chat.

## Non-blocking findings

- Mint resume epochs with a CSPRNG. Key channels by device and workspace generation.
- Keep pong to `{ type, id }` after auth. Prove idle expiry while probes run.
- Default remote drafts to memory, or add a shared-device opt-in.
- An offline revoked phone keeps local data until the next script run. That matches "where possible".
- Safari ITP can delete the token. Keep honest re-pair copy.
- Change `hasLiveClients` so offline rings still collect. Keep the stated memory caps.
- Fire-and-forget receipts must report real apply status before automatic write retry.
- B4 needs opt-in, host-only VAPID private key, and subscription delete on revoke.
- B5 share POST must not cache files. The page uploads with the existing Bearer token.
- Pairing today admits one confirmed device. The 8-channel cap still matches the hub limit.
- The test seam is safe in packaged builds. Keep the unpackaged three-part gate.

## Overall verdict

**PASS WITH CHANGES**

Continuity can proceed after the blocking handshake, replay-filter, expiry, stale-approval and storage-purge changes. The PWA can proceed only after the worker allowlist, manifest CSP, and no-content notification rules. The test push seam is safe in a packaged build. Fixed constraints stay compatible if those changes land before the related code.
