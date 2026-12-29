## Verdict

**C at `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts:132`** is my first hypothesis if the browser received the 400 and the same exchange caused the panel to show paired. A desktop “sign out all devices” during the asynchronous save invalidates admission immediately while preserving the matched code generation. That allows the rejection callback to publish `consumed`. B can produce the same display before any record exists. This ranking assumes an otherwise idle device queue. There is no evidence that anyone actually signed out, and no ordinary periodic refresh produces this combination. Without a correlated panel event, A becomes the first thing to check.

## Path-by-path trace

Backend references below are relative to `libs/backend/remote-access/src/lib/`. S means `service/remote-access.service.ts`, X means `service/exposure-monitor.ts` (also defines ExposureController), P means `http/pairing-endpoint.ts`, V means `service/remote-access-status.ts`, M means `pairing/pairing-code-manager.ts`, DStore means `store/device-store.ts`, and AC means `service/admission-control.ts`. Electron paths start at `apps/ptah-electron/src/`. Panel, Section and Store refer to `remote-access-pairing-panel.component.ts`, `remote-access-section.component.ts` and `remote-access.store.ts` under `libs/frontend/chat/src/lib/settings/advanced/remote-access/`.

Electron caches one service, connects its logger and renderer notifications, and starts it after window creation (Electron `remote-access/register-remote-access.ts:16-42`, `activation/wire-runtime.ts:401-404,588-592`). S:113-175,700-714 wires the same manager, admission, device store and status callbacks into the HTTP host. The host dispatches directly, outside the service queue (`http/http-host.ts:154-190`, S:80).

### A — Attempt failed

* RT-03 requires POST and exact Origin. Unrecognized Host, proxied loopback or mismatched Origin fail with 403 before comparison (`http/route-table.ts:25-30,73-74,108-158`). The initial admission wait, streamed body and second wait allow other events to run. Both waits share a 5 s deadline. Pending settlement failure, denial or stopped acceptance gives 503. Loss of Host eligibility or change of class or authority at the second check gives 403 (P:72-99, `remote-access.constants.ts:8-19`). There is no yield from that check through comparison, snapshots and enqueue (P:92-122).
* Correct characters can still fail scope. Panel:313-320,425-435,489 selects a scope, defaulting to tailnet when available. S:654-686 refreshes tailnet before issuance. V:154-174 binds a tailnet code to the parsed host and port. Loopback codes accept either allowed loopback name. Managed and manual both map to tailnet. Host case and default ports are normalized (`http/origin-policy.ts:18-25,39-62,114-150`). A valid address for a different scope can reach A. A stale managed authority after 180 s, suppression, suspension or removal generally fails routing or the recheck instead. Host observation only rate-limits a diagnostic (`http/host-observation.ts:13-30`).
* Wrong media or oversized input gets 415 or 413. Invalid UTF-8, JSON, extra fields or schema failure, including a label over 64 characters, supplies an empty attempt. Code input is capped at 32 characters (P:29-57,72-87,101). The page strips separators and reformats before sending, with a busy guard (Electron `assets/remote-access/pair.js:86-95,245-256,289-290`). The manager compares normalized input (M:73-92, `libs/worker-protocol/src/lib/pairing-code.ts:72-103`).
* While reading or settling, another request can consume the code, exhaust five active-code misses, or trigger the global pause. Creation replaces the comparison state and resets the per-code count. Cancellation clears it. See E for all writers. Wall time alone makes a code inactive at its deadline (default 300 s, range 60–900 s). Ten failures within ten minutes pause for ten minutes, yielding 429 even on the triggering miss. Resume clears global failures and pause only (M:40-107, S:694-698, `remote-access.constants.ts:8-19`). A successful comparison clears current synchronously without incrementing version.
* A calls the change callback, which can show active, expired, locked or paused (P:105-107, V:182-190). It cannot itself emit consumed. A later retry after another exchange ended can see a previously consumed panel. A competing miss while the first save is still pending can instead lock the active view and prevent its later end event (V:133,185-188).

### B — Admission closed before creation

P:109-125 captures the epoch and enqueues creation. DStore:196-205 checks readability, then epoch equality and `canAdmit()` at the head of the queue. S:127-129 delegates to AC:30-35. A revoke starting after comparison while earlier work drains sets pending immediately, even though its own disk work queues behind creation. A manual sign-out leaves the manager unchanged, so P:111-113 can end the active view as consumed before minting or saving anything. Other normal revokes cancel the code. A pre-existing revoke would have been gated before comparison. An independent earlier epoch write has no normal live caller here (see F). Unreadability, validation, duplicate ID and ordinary persistence exceptions take the 503 save-failure branch (DStore:171-224, P:123-128).

### C — Admission changed after the guard

While DStore:220-224 awaits persistence, AC:33-47 invalidates the snapshot on **every** revoke by incrementing version and pending synchronously. Pending or denial also defeats currentness. Even a completed revoke cannot restore the old version. The first failed check at P:132 leads to asynchronous per-device cleanup and rejection (P:138-141).

All production revoke routes are below.

* S:525-536 chooses manual for readable-store sign-out, or store-reset for confirmed unreadability. S:545-559 disables immediately when bound or enabled, otherwise checks saved enablement in the service queue. Both disable branches use remote-access-off with disable set.
* S:227-249,283-291 handles trust-metadata-lost or pending-marker before listening. S:401-414 stops on failure and conditionally revokes a healthy store for port-held or remote-access-off. Preflight calls it for startup failures including blocked settings/store, root, Funnel, changed admission, bind and setup errors (S:251-258,275-280,311-317,331-337,360-371,393-398). Most precede listening. A bound preflight exits early. Root sign-out refusal also calls fail without revoke (S:520-524).
* Live Funnel evidence for the same listener latches a stop and invokes fail with revoke (S:482-494). Reports come from refresh, mapping callbacks and manual-origin checks (X:139-158,406-424,427-446,497-511,562-575). The controller's other revoke entry is withdraw (X:202-206). Proven conflicts select foreign-handler or manual-origin-changed (X:208-220). Removal of applied ownership, replacement by a manual handler or changed managed DNS with live tailnet state can withdraw for origin-changed or foreign-handler (X:250-285). A different verified authority with live tailnet state also withdraws (X:303-311). Removing, changing or unconfirming a trusted manual address or confirming a different live address can withdraw for manual-origin-changed (X:526-531).
* These decisions run from startup assessment/activation (S:328-344,373-380), monitor refresh (S:495-505), tailnet code creation (S:661-670) and desktop manual controls (S:620-631, X:486-578). A stable owned mapping simply refreshes eligibility (X:312-337,392-399). Uncertainty alone can withhold eligibility without revoking (X:357-387). No allowlist lookup occurs in P:131-137.

Only the ordinary manual sign-out skips cancellation (AC:41-46). Other revocations typically also satisfy E, suppressing the rejection callback even though C wins.

### D — Denied or listener no longer accepting

Denial already fails C. The captured ID is checked against the original host, whose acceptance also requires listening and no stop in progress (`http/http-host.ts:89-112,185-190`). Replacing the service field does not redirect an in-flight check. S:349-351 closes a newly listening host if its lifecycle became stale. S:471-480 stops monitoring, detaches resume, withdraws authorities and closes the host. Callers are failure (S:406), fallback (440), disable of an existing inactive host (548), disable via AC:42 and S:155, and closeNow (593). A revoke usually wins at C. Shutdown can reach D first, but closeNow also cancels synchronously (S:588-606, Electron `activation/shutdown.ts:788-795,980`). A new listener cannot normally issue a usable code in the stale startup window. A simple allowlist refresh does not stop the server.

### E — Manager generation changed

Only successful creation and explicit cancellation advance version (M:48-72). AC:43-44 via S:144 cancels for disable or trust loss. Fallback cancels for disable, closeNow for restart, replacement for an active code, and desktop cancel for user (S:442,594,641,690-692). V:143-151 always calls manager.cancel even when the view cannot end. After comparison manager.active is empty, so a new request skips eager replacement cancellation but a successful issue still advances version (S:633-686, V:154-174). Desktop RPCs enter at `remote-access-rpc.handlers.ts:46-61`. Panel creation, new code, scope switch, explicit cancellation, active component teardown and late successful issuance after teardown are concrete triggers (Panel:408-444,477-495, Section:609-619). Failures, consumption, elapsed TTL, view expiry and resume do not advance version. E alone can deliver 400 but P:112 skips consumed.

### F — Epoch changed after creation

The only epoch writers are initial load, queued bump and unreadable reset (DStore:82-113,227-243,299-304). S:156-160 dispatches reset, manual-origin withdrawal (X:189-200 runs bump alongside a settings update), or ordinary bump. No independent background writer exists. Device creation preserves the captured epoch, including on state replacement after rename (DStore:174-194,215-224). Single-device revocation, stale loopback cleanup, expiry and touch preserve it too.

A prior epoch change would fail B. A later bump cannot overtake creation. `atomic-file.ts:95-104` returns the work promise and chains the next operation through a separate tail reaction. When creation resolves, that reaction unlocks the next job, but the already registered endpoint continuation runs before that job can commit. The bump itself awaits persistence. Thus F is defensive in this wiring. Even an unexpected revoke-related change would encounter C first.

### G — Response destroyed

The peer or proxy can disconnect, abort, reset or lose the socket during body handling, queue delay or disk I/O. An interrupted body can fail before comparison. The page aborts at 15 s (Electron `assets/remote-access/pair.js:32,266-278`). Host request/header limits are 10 s and keep-alive is 5 s, with no explicit save deadline (`http/http-host.ts:55-62`, `remote-access.constants.ts:66-72`). The explicit stream destroy at host:230-233 is for static files. G at P:136 can run cleanup and publish consumed with unchanged generation. A destroyed response cannot reliably deliver that JSON to the same browser. A subsequent retry could receive A.

## Answers 1-6

### 1. Timers and watchers during creation

Electron uses wall time and native timers (Electron `remote-access/electron-remote-platform.ts:14-24`). The service and device queues are independent. All of the following may run during asynchronous I/O.

| Source | Cadence and effect |
|---|---|
| ExposureMonitor | 60,000 ms, skips overlapping ticks. S:170-175 is the sole checkExposure caller. S:386-389,495-505 and X:62-101 refresh CLI cache, exposure state, allowlist and status revision, with conditional revokes as in C. Managed freshness is 180,000 ms evaluated on lookup, without a timer. |
| Pairing expiry | Same monitor pass before refresh, no separate backend interval. V:121-142 ends an active expired view only. V:66-84 projects expiry and pause on a clone. M:40-46 checks time on access. Renderer countdown expiry is local (Panel:201,221,460-463). |
| StatusPublisher | On change, immediate or one deferred flush within a 250 ms throttle window. Updates timer and last publication time, reads status and sends a push. S:198-217, V:66-94, `service/status-publisher.ts:17-37`. No polling or admission mutation. |
| WebSocket hub and resume | 30 s heartbeat, 10 s pong deadline, dynamic earliest client expiry capped at 2,147,483,647 ms, plus OS resume. Updates peer state, closes clients and reschedules. No device expiry write from this timer (`ws/remote-client-hub.ts:88-154`, S:386-388). |
| Settings and device files | No watcher or periodic reload. S:219-237,531,553-554 memoizes both loads across start, enable, unbound sign-out and disable. Settings writes have a separate queue (`store/remote-access-settings-store.ts:169-198`). Activity's 60 s persistence threshold is event-driven. |

Intervals come from `remote-access.constants.ts:18-21,39,51-52,57-61`. AC:67-79 only schedules a settlement timeout for a waiting caller. The matched request has finished both waits.

### 2. Queue ahead of the guard

DStore:82 owns its FIFO. An idle queue costs a promise turn. Otherwise the guard waits for all earlier jobs, successful or failed, with **no finite application bound**. Writes may include directory creation, file sync, rename and directory sync (`atomic-file.ts:19-51,95-113`). Neither the settlement budget nor the browser abort cancels queued work.

| Job | Production source and overlap |
|---|---|
| createDevice | P:117 from an earlier successful comparison, requiring another issuance for two successful comparisons to overlap. |
| revokeDevice | P:138-140 cleanup after C–G or DStore:184-190 compensation after a failed post-rename save. |
| touch | Prompt answers and RPC calls at `ws/remote-rpc-dispatch.ts:70,94` via `ws/remote-client-hub.ts:109-116`. Eligible activity updates memory and enqueues work even when the 60 s write threshold later skips disk (DStore:264-297). |
| markExpired | Expired WebSocket authentication at `ws/ws-host.ts:115-120` via DStore:163-166,259-263. Session verification explicitly opts out (`http/session-endpoint.ts:15-18`). |
| load and revokeStaleLoopback | S:219-224,319-346 awaits load and new-listener cleanup before listen. Neither normally competes. Cleanup only revokes stale loopback records (DStore:249-258). |
| bumpEpoch and resetUnreadable | Callers in C and F. Normally excluded ahead by pending settlement. A new revoke after comparison queues behind creation while changing admission immediately. |

### 3. Permanent denial

Yes, for the lifetime of this service. AC:15-18,36-65 sets denied on any exception in the revoke try block, including failed epoch persistence, reset or the combined manual withdrawal. It never clears it. Fallback stops the listener, closes clients, cancels pairing, blocks the view and tries to persist a pending sign-out marker (S:438-469). Re-enable fails at S:247. A request still reaching the pre-comparison gate gets 503 store-failed, or may fail routing with 403 after withdrawal. New connections normally find no listener or see a proxy error. An already matched request can race into B or C. Persistent denial does not explain repeated delivered 400s on a healthy listener.

### 4. Manual revocation

**Yes, with a timing correction.** S:535 is the sole manual reason, through Section:396-403 → Store:202-204 → desktop-only `remote-access-rpc.handlers.ts:72-76`. A readable store takes this branch. Manual-origin-changed is distinct. AC:37-47 increments version and suspends without withdrawing or canceling, then S:160 queues the bump. Successful manual-only settlement can restore eligibility (AC:57-61, S:150-152). Failure invokes fallback cancellation.

During creation the sequence is B before the guard or C after the guard, then the generation-gated rejection callback, then eventual epoch commit on successful bump. **C and F do not fire together.** C short-circuits F and the epoch write is still queued. V:129-142,181 emits consumed only if the view is still active. If manual sign-out settles before comparison the request can instead use the new snapshots.

### 5. Logging and panel evidence

**No log event distinguishes A from B–G.** P:105-114,123-141 returns the same rejection and the OR evaluates C, D, E, F, G in order. The host logs method, route ID and status on finish (`http/http-host.ts:154-162`, `log.ts:34-61`). G may never finish. S:161-166 logs a successful sign-out reason independently, without tying it to an exchange.

V:181-204 maps both a same-generation rejected exchange and successful pairing to consumed. Only success sets lastPaired and sends the device-paired notification. Panel:561-583,617-640 maps consumed to paired through either push or status. That display alone proves neither a saved record nor a delivered success.

### 6. Relative likelihood

Conditional ranking for a delivered 400 and an apparently corresponding paired panel, with no measured event frequencies.

| Rank | Path | Evidence |
|---|---|---|
| 1 | C | Manual sign-out during real filesystem waits fits both observations (S:535, DStore:220-224, P:132). Routine Tailscale trust loss would cancel. |
| 2 | B | Same fit before creation, usually needs an existing backlog (DStore:197-200, `atomic-file.ts:95-104`). Heavy peer traffic could reverse the first two. |
| 3 | A | Correct text can fail scope or be replayed after another exchange (M:82-102). Requires separate explanation for consumed (V:181-200). |
| 4 | E | Desktop teardown or reissue is plausible but suppresses consumed (Panel:408-412, S:686-691, P:112). |
| 5 | D | Shutdown generally cancels too, and disable hits C first (S:545-559,588-594). |
| 6 | G | Fits consumed but conflicts with receipt of this response (P:136-141,67-70). |
| 7 | F | No live independent epoch writer can cross the queue boundary (DStore:227-243, `atomic-file.ts:95-104`). |

## Proposed fix

Preserve all admission, scope and cleanup checks and the uniform public rejection. Give a same-generation failed exchange a distinct desktop end reason and show that pairing failed and a fresh code is needed. Reserve the paired display for confirmed creation and successful endpoint completion. Preserve newer code state when generations differ.

Add a bounded internal outcome enum at A, B and the first failing C–G predicate, plus queue delay, save duration and finish versus premature close. Use an ephemeral per-request correlation number. Record no request bodies, credentials, headers or device data. Test manual sign-out with the queue held before the guard and separately with persistence held after it. Verify the different branches, eventual revocation, no paired display and no false rejection on a stable exposure refresh. Include scope mismatch, duplicate submission, cancellation, disconnect and failed persistence. Use those results to target any underlying trigger before changing revocation semantics.

## Open questions

* Did a desktop sign-out overlap the exchange, and was there a corresponding signed-out event with manual reason? Without one, the leading hypothesis weakens substantially.
* Was there exactly one completed RT-03 request, and did a fresh device-paired notification accompany the panel transition? A prior success or disconnected exchange followed by a retry changes the ranking.
* Did the selected scope and actual browser authority agree, and was the device queue busy? Static source cannot establish those runtime facts.
