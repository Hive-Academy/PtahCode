# TASK_2026_2483_2391 — Remote access P4 (MINIMAL): single-client safety

Program: TASK_2026_2458_c54c, phase P4. Branch `feat/remote-access-p4-single-client`,
based on `origin/feat/remote-browser-access` (fb119d168e, includes P1+P2, PR #1818).
PR base: `feat/remote-browser-access` (never `main`).

## Classification
- Type: FEATURE. Depth: Partial (requirements fully specified by the parent coordinator;
  the open work is a bounded technical design — race-safe enforcement point and takeover
  mechanism — not scope discovery). Flow: architecture note (this file) -> implement
  (delegated, 2 sequential batches) -> independent code-logic review -> tests -> completion.
- No CLI lanes used for this task: the work is small, tightly coupled across shared
  constants/types, and sequential; built-in subagents (backend-developer, frontend-developer)
  are used instead of lanes. Gate 0.1: lanes not needed, no notice required for a flow that
  does not use them.
- Approval mode: `lane-review`-equivalent — the independent code-logic review subagent acts
  as the cross-side reviewer; no document-review gate was needed since there is no
  design/requirements document in this bounded flow (BUGFIX-shaped batch work under a FEATURE
  task, already scoped by the parent).

## Investigation findings (evidence for the enforcement design)

### 1a. One paired device
- `PairingCodeManager` (`pairing/pairing-code-manager.ts`) holds exactly one `current` code at
  a time; `create()` unconditionally replaces it, `attempt()` consumes it synchronously
  (`this.current = null`) with no `await` in between. Two concurrent HTTP exchanges of the
  *same* code cannot both succeed: JS's single-threaded execution means only the first
  `attempt()` call observes an active code.
- The real race is between the **check** (device count) and the **act** (persisting a new
  device record), because `DeviceStore.createDevice()` persists through an internal
  `StoreQueue` (`atomic-file.ts`) asynchronously. A check done *outside* that queue (e.g. in
  `pairingEndpoint` before calling `createDevice`) can pass twice for two different exchanges
  started before either has persisted.
- Fix: add the device-count check **inside** `DeviceStore.createDevice()`'s `queue.run`
  callback (same place as the existing `epochAtCompare`/`canAdmit` check), using the
  already-public `liveRecordCount()`. This is race-proof because the queue serializes callback
  execution — the second concurrent call sees the first call's persisted device.
- A second, non-atomic check is added at the UX layer (`RemoteAccessService.createPairingCode`)
  so the desktop shows "One device is already paired. Sign out all devices first to pair a new
  one." immediately, before the user even gets a code. This is defense-in-depth, not the race
  boundary.
- `pairingEndpoint` already has an established pattern for store errors
  (`AdmissionClosedError` -> `rejectExchange('admission-closed')`, generic `400 rejected` body,
  stage logged server-side only). The new `DeviceLimitError` follows the same pattern
  (`rejectExchange('device-limit')`), keeping the unauthenticated response generic.

### 1b. One live connection (takeover)
- `RemoteClient.close(code, reason)` -> `detach()` -> `onClosing()` runs **synchronously**
  (`remote-client.ts`), which is wired to `RemoteClientHub.remove()` in `open()`. So closing a
  peer inside `authenticate()` synchronously removes it from `this.live` — no async race window
  between eviction and admitting the newcomer.
- Today `authenticate()` rejects a new connection when the per-device peer count hits
  `WS_LIMITS.maxPerDevice` (closes the *newcomer* with `TOO_MANY`). P4 replaces this: the
  **newest connection wins** — existing peers for the same device are closed with a new code
  `REMOTE_CLOSE.OPENED_ELSEWHERE` (4411) before the newcomer is admitted. `maxPerDevice` is
  removed (superseded; with at most one device ever paired and takeover enforcing at most one
  live peer, a per-device cap is dead policy). `maxAuthenticated` stays as an unrelated
  defense-in-depth cap, checked after eviction.
- `RemoteClient.detach()` already clears `pendingCalls` on close, and `hub.deliver()` /
  `hasLiveClients()` only ever see `this.live`, so once the old peer is evicted inside
  `authenticate()`, no further push or permission-prompt reply can reach it. No extra
  "prompts go to the live client only" plumbing is needed — it falls out of synchronous
  eviction.
- Browser side (`apps/ptah-electron/src/assets/remote-access/bridge.js`, plain JS, no
  bundler — parity with `remote-access.constants.ts`/`ws/frames.ts` enforced by
  `browser/asset-parity.spec.ts`): `onClose()` switches on `REMOTE_CLOSE` codes. Add a
  `REMOTE_CLOSE.OPENED_ELSEWHERE` case that calls `stop('opened-elsewhere')` (same helper
  `DISABLED`/`TOO_MANY` already use) — `stop()` disables all auto-reconnect/backoff and shows
  a static U4 overlay with an action button. Add a matching `STATES['opened-elsewhere']` entry
  with `action: 'retry'` (reuses the existing "Retry" button wiring, which calls `retryNow()`
  i.e. reconnects this tab) — no new action type needed, just copy that makes the Retry button's
  effect ("use Ptah in this tab again") clear.
  - Reload does not loop: a page reload destroys the old JS context entirely (no `onClose`
    handler runs there), so there is nothing to react to; the new context's fresh connection
    may still trigger a server-side takeover of a not-yet-closed stale socket, which the
    (gone) old tab never observes.

### 2. Empty idempotencyKey (apps/ptah-electron/src/remote-access/electron-remote-gateway.ts)
- `namespacedSendMessageParams` only skips namespacing when the field is absent/non-string; an
  empty string (`typeof '' === 'string'`) falls through and becomes `` `${deviceId}:` `` — a
  **non-empty** string that passes the local schema's `{1,128}` regex, even though the local
  (non-remote) path rejects an empty key outright. Fix: treat an empty key the same as "leave
  untouched" (return `{ ok: true, params }` unchanged) so the real schema's regex rejects it,
  exactly as it does for a direct local call.

### Shared/type surface touched by both
- `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`:
  `RemoteAccessCreatePairingCodeResult`'s `reason` union gains `'already-paired'`.
- `libs/backend/remote-access/src/lib/remote-access.constants.ts`: `REMOTE_CLOSE` gains
  `OPENED_ELSEWHERE: 4411`; `WS_LIMITS.maxPerDevice` removed.

## Batches (sequential — batch 2 depends on batch 1's constants/types)
1. **Backend + Electron** (backend-developer): `libs/backend/remote-access/src/lib/**`
   (device-store, pairing-endpoint, remote-access.service, remote-client-hub,
   remote-access.constants + their specs, remote-access-host.integration.spec.ts),
   `libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`,
   `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts` (+ spec).
2. **Renderer + browser asset + docs** (frontend-developer, after batch 1 lands):
   `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.ts`
   (+ spec), `apps/ptah-electron/src/assets/remote-access/bridge.js` (+ its parity/spec
   expectations), `apps/ptah-docs/src/content/docs/workspace/remote-browser-access.md` (new),
   links from `workspace/remote-machines.md` and `chat/autopilot.md`, fix to
   `providers/codex.md:66`.

## Verify plan
- Projects touched: `remote-access` (backend lib), `shared`, `ptah-electron`,
  `chat` (frontend lib), `ptah-docs`.
- Inner loop after each batch: `npm run verify -- --related -p <touched projects>`, then
  `npm run verify -- -t lint,typecheck -p <touched projects>`.
- Template change: the pairing-panel `.ts` changes are TS-only (switch/case text), no
  `.html` template touched by this task, so `typecheck-templates` and the mandatory Electron
  visual check are only run if that turns out to be wrong once the diff is in — recheck before
  declaring done.
- `node scripts/check-home-paths.mjs --all` before push (docs task explicitly forbids personal
  paths/emails).
