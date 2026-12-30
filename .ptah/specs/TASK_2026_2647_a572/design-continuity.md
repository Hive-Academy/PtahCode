# Step A · Remote browser continuity

Keep the current page useful through a short outage. Recover host state after reload. Retry a write only when the host can prove its outcome or join the original operation.

## Delivery order

| PR | Effort | Value and main risk |
| --- | --- | --- |
| A1 | S | Detect a dead open socket. A slow reply can cause a needless takeover. |
| A2 | M | Keep the draft editable. A shortcut can bypass a disabled button. |
| A3a → A3b → A3c | L total | Recover cards first, then drafts and scroll, then stream content. Risks include stale approvals, local disclosure and duplicate text. |
| A4a → A4b | L each | Replay pushes first. Add acknowledged retries separately. Ordering and duplicate side effects carry the highest risk. |

Ship A1 and A2 as the first continuity change set. Keep A1 independently testable. Coordinate shared chat files with the parent before implementation. Measure before and after each PR. Step B has a separate design.

Paths below use `E = apps/ptah-electron/src`, `H = libs/backend/remote-access/src/lib`, and frontend library names relative to `libs/frontend/<name>/src/lib`. Browser assets live in `E/assets/remote-access`.

Keep loopback and tailnet only. Never allow Tailscale Funnel. Keep origin, authority and listener checks. Send the token only in the auth frame and Authorization headers. Keep 30 days absolute and 14 days idle. Keep the host capability snapshot, host-only list, auto-edit ceiling and ban on always-allow. Transport features grant no permissions. Use only textContent and attributes for bridge DOM content.

For each harness case use `apps/ptah-electron-e2e/src/support/remote-client.ts` with an isolated host and a real loopback pairing. Record wake, first reply, auth, usable UI, socket count and close codes. Simulate stream and card pushes through `__ptahE2eRemotePush.send` in the unpackaged test host with the push hook enabled. Label simulations. A push alone cannot create a parked SDK request. Seed matching pending records and stream state with test doubles. Enable `PTAH_E2E=1` and `PTAH_E2E_REMOTE_PUSH=1`. Use no paid calls. These are proposed checks.

## A1 · Probe on wake

The bridge already listens for visibility, pageshow and online. `hasActiveSocket()` skips an OPEN socket even after TCP has failed. Keep the independent host protocol heartbeat at 30 s with a 10 s pong deadline. Browsers need application frames to initiate a check.

```ts
type Ok1 = AuthOkFrame & { features?: string[] } // advertise "ping"
type Probe = { type: 'remote:ping' | 'remote:pong', id: number }
// Each direction uses a strict object and a positive safe integer.
```

1. Route visible `visibilitychange`, `pageshow`, `online`, window `focus` and document `resume` to one handler. Ignore hidden wakes until visible. Coalesce bursts for 250 ms on the leading edge. Allow one outstanding probe and at least 1.25 s between sends. With no socket use existing immediate wake logic once per burst. Leave CONNECTING, pre-auth and CLOSING alone. Honor stops, close codes, the ten-minute limit and its single ten-second wake window.
2. Probe only an authenticated OPEN socket whose current `auth:ok` advertises ping. Old hosts silently drop unknown types. Without the flag keep existing behavior. Old bridges ignore features. In post-auth dispatch check `canDeliver()`, validate before RPC routing and answer through `client.send`. Ignore excess probes above one per second per client. Drop malformed probes. Never invoke `hub.activity`, reset protocol heartbeat or broadcast a pong.
3. Arm a socket-bound timer for `clamp(4 s, 3 × last RTT, 8 s)`, initially 5 s. Any inbound frame on that socket clears the deadline. Consume pongs locally. Only a matching ID updates RTT, even if another frame arrived first. Forget the sample on suspension. With 1.5 s each way a 3 s reply beats even the 4 s floor and sets the next deadline to 8 s. This leaves scheduling margin. A 3 s floor would race that reply.
4. On timeout or send failure check socket identity and OPEN state again. Detach first (`socket = null`), mark offline, settle pending calls as for a drop, close best effort and start outage accounting. Connect immediately at attempt zero. Ignore late events. Do not wait for `/api/session` on this path. Retain normal ambiguous-close checks on subsequent failures. Within 30 s of that fast attempt force further probe failures through the existing jittered 1–30 s backoff. Wakes cannot bypass this cooldown. Keep it across successful auth. Cancel timers on replacement, close or stop.
5. On document `freeze` flush A3 writes, suspend retries, cancel session checks and cancel probes. Detach and close with 1000 to release the host slot. Keep the page cursor. Handle outstanding calls as above. On resume apply elapsed outage limits and wake once. A hidden page alone need not disconnect. Check `document.wasDiscarded` at startup and use A3 cold recovery. Never assume these events fire.
6. Keep one owner. A new tab or explicit Retry can take over. A discarded tab must retain its prior claim in sessionStorage or request manual Retry. Store a random page owner ID in origin storage on intentional takeover. Recheck it before automatic reconnect, including after freeze. Stop displaced pages on ownership change or 4411 until explicit Retry. Never take ownership on focus. With unavailable storage rely on 4411 and require manual Retry after voluntary suspension if ownership is uncertain.

**Files and checks.** Change `bridge.js`, H `ws/{frames,ws-host,remote-client,remote-rpc-dispatch}.ts` and `remote-access.constants.ts`. Extend `E/remote-access/browser/{bridge,asset-parity}.spec.ts` and adjacent host specs. Test fake clocks, burst events, unrelated traffic, stale callbacks, closing precedence, idle expiry, rate limits, freeze and mixed versions. In the harness delay traffic 1.5 s each way after auth. Fire 20 wakes and expect zero reconnects. Blackhole one open socket and expect one immediate replacement at deadline. Open a second tab, resume the first and verify no takeover loop.

## A2 · Keep the page readable

```ts
type Link = 'connecting' | 'checking' | 'live' | 'offline' | 'syncing' | 'stopped'
interface RemoteLink {
  current(): Link
  subscribe(fn: (state: Link) => void): () => void // emit current immediately
}
```

Expose frozen `window.ptahRemoteLink` before modules load. Only the bridge publishes transitions. In core `services/vscode.service.ts` expose a read-only signal. Existing `isConnected` indicates API presence. Leave it alone. Desktop and extension keep current behavior. An old bridge without this source retains modal protection. An old host needs no change.

Move live → checking on probe. Block submissions until traffic returns. Delay “Checking connection” by 500 ms to avoid flicker. Show “Reconnecting · Not live” immediately on loss, including session checks. Use one fixed, non-interactive `role="status"` pill outside ptah-root. Respect safe areas. Announce transitions once. Never announce countdown ticks, set inert, hide the app or move focus during a brief break. Show “Connecting” at cold start. After auth use live in A2 and syncing during A3 recovery.

After **30 continuous seconds** offline show the existing modal with retry progress. This covers several ordinary retries. Keep the original start through probes and backoff. On auth cancel escalation and restore focus only if a modal opened. Terminal states take precedence immediately. Preserve revoked and expired pairing redirects, disabled, opened-elsewhere, protocol error, too many tabs, refusal, oversized message and outage stops. Keep existing one-reload limits.

**Bridge files.** Update `bridge.js` and `overlay.css`. Centralize reconnect display across checkSession, scheduleReconnect, retryNow and wake. Publish loss before failing calls. Keep transport guards. Reject unavailable RPCs immediately and never queue new offline actions. Allow recovery reads during syncing.

**Separate shared renderer patch.** In addition to core, change only action bindings and their final handlers for these paths.

- chat `components/molecules/chat-input/chat-input.component.ts` and chat-ui `molecules/composer-compact-bar.component.ts`. Gate Send, queued send and Stop, including Enter, voice and compact actions. Recheck after async preparation. Keep text entry and selection enabled.
- chat-ui `molecules/{permissions/permission-request-card,question-card,agent-card/agent-card-permission}.component.ts` and notification-center `components/attention-permission-actions.component.ts`. Disable approval, denial including feedback, and answer submission. Keep local choices editable.
- Guard shared responders before optimistic removal in chat-streaming `permission-handler.service.ts` and chat `services/agent-permission-responder.ts`. Require live plus existing capability and request checks. Keep host validation authoritative.

**Checks.** Test 29.9/30 s, terminal precedence, no focus change, late subscription, shortcuts and desktop defaults. In the harness drop the link while typing with simulated cards and a running turn. Verify caret and text survive, no action leaves the browser, the long outage opens one dialog and recovery restores focus.

## A3 · Restore from the host and local state

Keep the last screen in place on reconnect. On reload show the saved route, layout, tab messages and draft on the first authenticated render. Do not wait for session RPCs or clear the transcript while fetching. Keep private content behind authentication. Before auth show only connection status. Mark cached content “Updating · Not live”. Keep actions blocked through essential visible refresh. Add a generation-bound completion callback to RemoteLink for this phase. Register synchronously at module initialization. An older renderer that never registers for recovery keeps A2 behavior. On refresh timeout show “Update failed · Retry” and keep affected controls disabled.

### A3a · Pending cards

```ts
type SessionQuery = { sessionId: SessionId }
type PendingPermissions =
  | { success: true, permissions: PermissionRequest[] }
  | { success: false, permissions: [], error: string }
// chat:pending-questions(SessionQuery) keeps ChatPendingQuestionsResult
// chat:pending-permissions(SessionQuery) returns PendingPermissions inside rpc:response
```

In `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` attach the sanitized outbound PermissionRequest to its pending entry before main-chat dispatch. Exclude CLI routes. Never return raw pendingRequestContext, callbacks or rules. Filter by exact resolved session and current pending membership. Skip elapsed nonzero deadlines. Deletion on answer, timeout, cancellation, delivery failure or disposal ends visibility. Preserve request IDs and original deadlines. Force canAlwaysAllow false for remote results.

Wire the strict session schema and handler beside pending questions in `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.{schema,handlers}.ts`. Update both method tables in `libs/shared/src/lib/types/rpc.types.ts`, `rpc/rpc-chat.types.ts` and host source registry baseline. Add an explicit redacted entry in H `policy/remote-capability-registry.ts`. Test through `checkRemoteRpc`. Advertise `pendingPermissions` in auth features. Expose known feature flags as a read-only list on RemoteLink.

At chat `services/chat-store/chat-lifecycle.service.ts` bootstrap after tab restore, reuse `services/chat-message-handler.service.ts` reconciliation. Repeat on reconnect and real session ID resolution. Query both lists once per unique valid bound session. Merge through existing card parsers and routing by request ID. Capture workspace, generation, binding and a local change counter per list. Discard stale replies and repeat if a push or answer raced the read. Remove missing cards only after successful authoritative reads. Never send a denial just because a snapshot omitted a card. On failure mark affected actions unavailable and offer Retry. Host restart loses parked requests. An old host can still recover questions. Skip unsupported permission reads and mark old permission cards unverified. Old bridges lack feature discovery and use that fallback.

### A3b · Text and reading position

```ts
type LocalTab = {
  v: 1, deviceId: string, workspace: string, tabId: string, savedAt: number,
  text?: string, scroll?: { messageId?: string, offsetPx: number,
                             topPx: number, followEnd: boolean }
}
```

Use dedicated remote localStorage keys scoped by pairing, workspace and chat tab. Avoid rewriting the entire webview state. In chat `services/composer-draft.store.ts` hydrate once before first edit. Track active edits in chat-input, including before a tab switch. Debounce 300 ms and flush on hidden, pagehide and freeze. Save plain text only. Reject image data URLs and token matches. Exclude attachments, upload IDs and card answers. Limit to 16 KiB UTF-8 per draft, 32 records and 512 KiB total serialized. Expire after seven days. Evict expired then oldest records. For oversize or failed writes remove stale copies where possible and show “Draft only on this page”. Never truncate the editor.

Cancel delayed writes on clear. Delete text on successful send or accepted queue only if the submitted revision still matches. Keep newer edits. Delete the record on tab close. In chat `components/organisms/transcript/chat-transcript.component.ts` debounce scroll saves. Restore the first visible message and offset after layout. Fall back to clamped top or follow the end if previously pinned. Reapply after transcript refresh unless the user scrolled.

On confirmed revoke, expiry, unpair or pairing replacement, stop writers first. Clear that pairing’s records, remote tab blobs including legacy keys, webview state and in-memory data. Notify sibling pages by storage events. Check ownership on every flush and resume. If the pairing changes, discard queued pushes and reload the renderer before using new credentials. Preserve a newer token and its data on a late 401/4401. Guard legacy unscoped writes in chat-state `tab-manager.service.ts` and `tab-workspace-partition.service.ts`. Purge legacy remote content before changing pairing. Never clear unrelated origin data.

Update `bridge.js` and `pair.js`. Request `navigator.storage.persist()` after pairing where supported. Treat refusal as normal. Safari can erase all script storage after seven days of Safari use without site interaction (research-pwa.md §7). Missing credentials show “Pair this browser again. Its saved connection is missing.” Distinguish blocked storage. Never promise recovery after eviction.

### A3c · First viewport

```ts
type Viewport = { protocolVersion: 2, focusedTabId?: string,
                  visibleTabIds: string[], resyncTabIds?: string[] }
```

Capture in-flight tab IDs before chat-state `tab-persistence.ts` normalizes status to loaded. Keep live streamingState out of storage. Hold the first remote declaration in chat `services/stream-viewport-controller.service.ts` until bootstrap reconciliation finishes or times out after 5 s. Combine saved hints, current in-flight statuses, changed revisions and uncertain bindings with valid session IDs. Include visible restored tabs for stale transcript refresh. Use `resyncOnReconnect` to cancel the 50 ms timer and send unique UUIDs, up to 128 per call. Include hidden in-flight tabs. Retain pending marks until reveal and successful application.

On v2 wait for `chat:streamSnapshot`. Apply liveSeed and liveSeedBlocks through existing `handleStreamSnapshot` and `chat.store.ts` resync. Host acceptance alone does not refresh text. On rejection or missing visible snapshot after 8 s use `session:load` with reason resync. Guard late results by tab generation and session. Retry failed visible loads with a stale notice. Keep hidden marks through activation. Older bridges can use this renderer path with existing v2 or history.

**Checks.** Unit-test list isolation, CLI exclusion, denial policy, raced resolution, storage limits, send/edit races, purge, anchor loss, first declaration and v1 fallback. In the harness seed simulated pending cards and a partial turn, type and scroll, then discard and reopen. Check stale first paint, one card per ID, correct anchor and one complete stream. Resolve on desktop, reconnect and verify removal. Revoke and inspect storage.

## A4 · Resume across socket replacement

### A4a · Ordered pushes

```ts
type Hello = { type: 'remote:hello', versions: [1, 2] }
type Cursor = { epoch: string, lastSeq: number }
type Auth = { type: 'auth', token: string } & (
  { v?: 1 } | { v: 2, resume?: Cursor })
type Ok2 = Omit<Ok1, 'v'> & { v: 2, epoch: string,
  mode: 'replay' | 'snapshot', through: number }
type Push2 = { type: 'remote:push', seq: number, event: { type: string } }
type End = { type: 'remote:caughtUp', through: number }
```

Offer a small server hello immediately after upgrade. It contains no identity. Old bridges ignore it before auth. A new bridge waits at most 500 ms per socket, then sends exact v1 once. Ignore late offers. This adds latency on old hosts but handles downgrades safely. Never send extensions based on a previous socket. Old strict auth rejects extras with 4401 and can erase the token. Use strict schema branches, bounded token, UUID epoch and nonnegative safe integers. Keep 4096 pre-auth bytes and 5 s timeout. Match the requested reply version. V1 always receives raw pushes.

1. Verify token, confirm device and check deadlines before consulting any cursor. Create an in-memory channel per verified device and workspace generation. Generate a fresh random epoch on creation, restart, scope change or eviction. Start at sequence zero. Bind to the current admission generation. Never use a cursor to select a device.
2. At `RemoteClientHub.deliver` recursively apply filteredPush including desktop-only exclusion to direct messages and batches. Reserve auth, response and transport types. Exclude them at every depth. Apply the same recipient rules to live and retained data. Assign one increasing sequence per eligible outbound envelope per device. Serialize immutable bytes once per channel. Append before send even while disconnected. Keep direct RPC replies, pongs and receipts out. On serialization loss invalidate continuity.
3. Retain 512 envelopes, 2 MiB encoded bytes and 120 s maximum per channel. Trim on append, timer and read. Cap channels at eight including offline devices. This bounds retained push payload to 16 MiB plus 4096 descriptors. Use exact-sized buffers. Evict detached channels first. Oversized pushes still go live under normal limits. Advance sequence and clear the ring to expose the hole. Stop collecting after 120 s detached and invalidate that epoch. A V1 takeover also invalidates the previous channel.
4. Preserve `IpcBridge.sendToRenderer` order through sendDirectMessage and flushStreamQueue. Add `RemotePushSink.hasRecipients()` for live or retained channels. Replace both the hub early return and the no-window stream drain’s live-only test. Keep desktop delivery results and live counts unchanged.
5. After confirmation, hold live delivery until auth completes. In one synchronous turn capture high water H, send Ok2, replay the contiguous suffix `(lastSeq,H]` in order, send End, then open live delivery and release waiting calls. Include pushes produced during confirmation. Check ownership and canDeliver on each send. Abort on replacement, expiry or 4408 backlog. Keep the existing 8 MiB backlog guard.
6. Keep the cursor in page memory only. Advance after ordered renderer dispatch, never on enqueue. Drop duplicates. A gap, interrupted initialization or application error forces snapshot recovery. Do not resume while a prior snapshot is incomplete. While replaying, keep actions disabled and suppress automatic prompt closures. After End refresh pending cards and viewport before enabling actions. A replay cannot recover events the host never produced.
7. Missing, future, expired or foreign cursors and epoch mismatch select snapshot at H. On reload use A3. Otherwise emit `remote:reconnected` once. Reuse session list, child adoption, queues, A3 cards, status, viewport/history, attention and conditional boot readiness. Force visible transcript refresh even for idle tabs. Merge newer pushes with generation and revision checks. Do not replay transient toasts on fallback.

Keep 4411. Fan-out would require independent cursors, per-view routing, more backpressure queues and coordination of competing answers. The host currently shares viewport state. One slow tab must not pin retention.

### A4b · Safe retries

```ts
type Request = { requestId: string, epoch: string, retryOnly: boolean }
type Call2 = RpcCallFrame & { request: Request }
type Answer2 = { type: RemoteFireAndForgetType, request: Request,
                 payload?: unknown, response?: unknown }
type Receipt = { type: 'remote:receipt', requestId: string,
                 result: 'applied' | 'stale' | 'unknown' | 'refused' }
// Keep rpc:response with the current correlationId for calls.
```

- Repeat pure reads such as session:list, session:status and pending lists. Regenerate viewport declarations from current state. Treat all other methods as mutations by default. Never blindly retry Stop, uploads, queue edits or unknown methods.
- Negotiate `retry` on v2. For chat:start, chat:continue and permission or question responses generate one UUID per user intent. Include permission closures and lane answers. Keep the exact request only in memory, up to 16 outstanding and 2 MiB per page. Larger requests retain ordinary failure handling.
- Validate schema, source, policy, workspace and normalized prompt decisions first. Reserve a per-device epoch and UUID entry before asynchronous dispatch or attachment claims. Bind a digest of method and canonical validated input. Refuse mismatches. Join concurrent duplicates. Store the redacted outcome independently of socket correlation maps. Return it with the caller’s correlation ID. For existing fire-and-forget answers propagate actual dispatcher application status through the gateway. Never infer success from a void return.
- Retain completed outcomes for 120 s. Limit each device to 128 entries and 1 MiB including results. Reserve capacity before execution. Refuse new protected writes when full. Pin running entries. Record unknown for oversized results. A retryOnly miss **never executes**. Reject expired epochs. Ignore late completions after channel invalidation. Bound duplicate waiters to one per current connection and ID. Never extend idle life on replay, duplicate lookup or probe.
- Show “Confirming delivery” and prevent repeat submission. Exempt protected calls from immediate failPendingCalls. Retry once after same-epoch auth within 60 s and the original renderer timeout. Stop on cancellation, reload or timeout. On missing receipt, restart or uncertain legacy delivery show “Delivery unknown. Check the conversation before sending again.” Refresh transcript and cards. Preserve draft text until confirmed. Old peers keep current frames and no automatic write retries.

**Files.** Extend A1 transport files, H `ports.ts`, `ws/remote-client-hub.ts`, new `ws/{device-replay,request-ledger}.ts`, `service/remote-access.service.ts` and device-store lifecycle tests. Update E `ipc/{ipc-bridge,renderer-message-dispatcher}.ts`, `remote-access/electron-remote-gateway.ts`, core `services/claude-rpc.service.ts` and A2/A3 handlers.

**Checks.** Unit-test mixed versions, nested filters, no-window draining, all bounds, revoke during auth/replay, device isolation, gaps, concurrent retries, changed inputs and expired entries. In the harness use a fake gateway for chat and a parked prompt. Cut the socket after simulated write acceptance before reply. Inject ordered batches while away. Verify one dispatch, one answer, contiguous replay and no duplicate text. Repeat after retention expiry and verify snapshot and unknown delivery.

## Threats and mitigations

- **Stolen cursor.** Require fresh token verification on every connection. Bind epochs to the verified channel. Never log tokens, cursors or payloads.
- **Memory exhaustion.** Enforce channel, byte, count, age and backlog limits. Bound pending retries separately.
- **Cross-device disclosure.** Keep independent rings and ledgers. Invalidate on workspace, owner scope or policy change. Never use a global replay log.
- **Data after revoke.** In DeviceStore’s committed onRevoked callback, synchronously invalidate channel and ledger in hub.closeDevice before closing sockets, even without live clients. Fence pending confirmations and completions. Purge all on closeAll, trust reset or shutdown. Enforce idle and absolute expiry offline. Apply A3 cleanup on browser notification or next rejection. A disconnected device cannot be wiped remotely.
- **Stale approvals.** Recheck pending IDs and deadlines on the host. Never turn a replayed card into consent.

## Open questions

- Do measured mobile wake times justify changing the 4 s floor or 30 s modal threshold?
- Should shared-device users have an option to keep drafts only in memory?
- What fraction of real stream gaps fit the proposed 2 MiB window?

## Amendments after the security review (`.ptah/tmp/TASK_2026_2647_a572/security-review.md`, local, PASS WITH CHANGES)

These amendments replace the conflicting text above. The coordinator accepted every blocking finding.

1. A4a handshake: no pre-auth `remote:hello`, no v2 auth fields, no 500 ms wait. Auth v1 stays
   strict and unchanged. The host announces `resume` in `auth:ok.features`. After `auth:ok`, the
   bridge sends `{ type: 'remote:resume', epoch, lastSeq }` or `{ type: 'remote:fresh' }`. The
   host holds live pushes for that client until one of these frames arrives or a short timeout
   ends (then it acts as `fresh`). An old host drops the unknown frame type; the bridge sends it
   only when `features` contains `resume`.
2. Replay filter at send time: the ring stores the original envelope. At replay, run
   `filteredPush` and the current redaction again. A filtered event becomes a gap, and a gap
   selects the snapshot. Drop the channel and the ledger on revoke, `markExpired`, idle or
   absolute deadline, `bumpEpoch` and `closeAll`, also with no live socket. Epochs come from
   `crypto.randomUUID()`. Channels key on device and a workspace generation that the host
   increments on each workspace change. `deliver()` must still append to retained offline
   channels (today it returns early when no client is live). Caps apply on append, timer and read.
3. Stale approvals: a retried or replayed permission answer applies only if the host still has
   the request id pending and inside its deadline (`sdk-permission-handler.ts` `handleResponse`).
   A replayed `permission:request` does not enable Allow until the pending list confirms the id.
   Parent rule: a permission answer is never queued and sent later on its own. After a
   reconnect, the card shows the current state and the user answers again.
4. Storage purge: revoke, expiry, unpair and a new pairing delete `ptah.tabs.*` (and legacy
   keys), `ptah.remote.webviewState.v1`, drafts and any other `ptah.*` remote key, not only the
   token. The purge runs on the next 4401 or 401 before cached chat paints. `pair.js` purges the
   previous pairing. Cached transcript shows only after `auth:ok`.
5. Drafts: default to memory plus `sessionStorage` (survives a reload and a discarded tab, not a
   browser close). Persisting to `localStorage` across a browser close is an explicit
   "Keep drafts on this device" choice. Open decision for the user.
6. A1: pong body is only `{ type, id }`, only on an authenticated socket. A test proves that the
   14-day idle limit still expires while probes continue.
7. Fire-and-forget answers must return a real apply status (applied, stale, refused) before any
   automatic retry (A4b). `ports.ts` returns `void` today.

## Amendments after the design review (`.ptah/tmp/TASK_2026_2647_a572/design-review.md`, local, PASS WITH CHANGES)

8. A2 ladder: no full overlay after 30 s. Short break: the pill only. After 30 s offline: an
   in-page banner with "Try now", not modal. The full overlay opens only for terminal states
   or after the ten-minute outage limit. A one-minute freeze never opens the overlay.
9. Send while offline: disabled, with the reason "Not connected, trying again". The draft
   stays. "Queue" (optimistic send) ships only after A4b (request-id ledger).
10. "Not live" plus the age of the last update ("Updated 2 min ago") shows on the chat view,
    the session list, the inbox and the tablet rail in every non-live state.
11. No "While you were away" sheet, and no Allow on such a sheet, before A3a (pending
    permissions list) and A4a (resume). Question choices stay editable offline; only "Send
    answer" is disabled.

## Deferred from A1 (`.ptah/tmp/TASK_2026_2647_a572/a1-code-review.md` finding 3, local)

The page owner id of A1 step 6 (origin-storage claim, recheck before automatic reconnect after a
freeze, discarded-tab claim) is not built in PR1. Today a displaced live tab stops on 4411 and
never reconnects on focus, so no takeover loop starts. A discarded tab reloads and connects as a
new page. The owner id moves to the A4 fan-out decision (several live tabs per device).
