# Retention redesign addendum - TASK_2026_2466 (Phase C)

Scope: the release rules of `RemoteUploadStore`. This document covers design only and changes no code. It responds to
`.ptah/tmp/phase-c-code-logic-review.md` findings 1, 2, 3 and 5. Findings 4 and 6 to 9 are out of scope. Line
numbers refer to branch `feat/remote-access-p2-phase-c` as read on 2026-12-14.

Abbreviations: store = `libs/backend/remote-access/src/lib/store/remote-upload-store.ts`;
refs = `apps/ptah-electron/src/remote-access/remote-attachment-refs.ts`;
gateway = `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts`;
css = `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`;
pump = `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`;
coord = `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.ts`;
envstore = `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/envelope/agent-message-envelope.store.ts`.

## 1. Verification of the findings

### Finding 1: a previous session can release a new start's files. VERIFIED.

- `admit` binds `chat:start` with `tabId` only, `phase: 'running'`, `runningSince: now`, `sessionBound: true`
  (store:416-423). Refs call `admit` (refs:175) **before** the image reads (refs:190-192), so the claim can be
  released while the images are still being read.
- `css:1426-1429`: the ordinary start returns `{ success: true }` with no `sessionId`. `observeDispatch`
  (store:457-458) never learns a session for it.
- `owns` (store:769-776) falls back to the tab when the binding has no session. `sessionTurnEnd`
  (store:483-489) checks only phase, `runningSince` and timestamp. A terminal `turn_state` from session A on tab
  T, with `timestamp >= runningSince`, therefore releases start B's whole claim.
- No per-turn identifier exists on `turn_state` today. `TurnStateEvent` (`libs/shared/src/lib/types/execution/stream-background.ts:344-350`)
  has `consumedClientMessageId?` and `retirementOnly?` and nothing else. `messageId` is
  `turn-state-${sessionId}` (line 342), which is per session, not per turn. `FlatStreamEvent.id`
  (`stream.ts:63`) is per event.
- A chat:start has **no client message id at all**:
  - `ChatStartParamsSchema` (`chat-rpc.schema.ts:68-81`, passthrough) and `ChatStartParams`
    (`rpc-chat.types.ts:95-159`) have no such field.
  - The initial prompt is pushed as `rec.messageQueue.push({ message: sdkUserMessage })`
    (`session-query-executor.service.ts:1723`) with no `clientMessageId`.
  - `initialPrompt` (`session-lifecycle-manager.ts:212-216`) has no slot for one.

### Finding 2: T6 can delete a held continuation before delivery. VERIFIED.

- A plain `chat:continue` (no `queueIntent`, no `admission`) is valid (`chat-rpc.schema.ts:110-163`).
- `pump:sendMessage` pushes it onto `session.messageQueue` (pump:664). It emits `queued` (pump:672-677) and
  `delivered` (pump:335-340) **only when `followUp` is set**, that is, only for `queueIntent`. While a turn is in
  flight the message is held (pump:233, 684-686).
- The handler replies `{ success, sessionId, enqueued: true }` with no `queueState` (css:2568-2573). The gateway
  maps that to `replied` with no queue state (gateway:53-61). `observeDispatch` then calls `markRunning`
  (store:461), which stamps `runningSince`.
- `observeTurnFailed` (store:524-534) releases every claim on the session that is `running` with
  `runningSince < failure.timestamp`. That includes the held message.
- After a failed turn the pump keeps draining `messageQueue` (pump:232-233). The held message is then yielded
  with a dead path. Files of 5 KB or more are sent as **path references** for the model to read on demand
  (`attachment-processor.service.ts:194-209`). The file must therefore stay readable until the consuming turn
  is terminal, not only until the message is yielded.
- **Correction to the brief's premise:** no separate "SDK queue message ID" is exposed:
  - Each held `QueuedUserTurn` has an internal `message.uuid` (`sdk-message-factory.ts:141`). It is used only
    inside the lifecycle (`currentTurnUserMessageUuid`, pump:334) and never reaches an RPC reply or a stream
    event.
  - The existing handle that already flows end to end is `QueuedUserTurn.clientMessageId` (pump:643). The pump
    records it as `currentTurnClientMessageId` (pump:333). At the turn's result,
    `takeResultClientMessageId` returns it (`session-lifecycle-manager.ts:554-594`), and `stream-transformer.ts:1219-1234`
    puts it on the terminal `turn_state` as `consumedClientMessageId`.
  - Interrupted and displaced turns send it as retirement events (`stream-transformer.ts:672-685, 1250-1263`).
  - Codex and provider-session streams emit the same field (`codex-chat-turn-stream.ts:559,579,617`,
    `provider-session-turn-stream.ts:182`).
  - Refs already require `clientMessageId` on a file-bearing continue (refs:108-115).
- So the "queue message ID" to bind to is `(sessionId, clientMessageId)`. T3 (store:480-482) is already the
  right consumer-terminal rule. Only T6 and the fallback to `markRunning` are unsound.

### Finding 3: the one-hour sweep breaks deferred lane delivery. VERIFIED, with one correction.

- `admit` for `agent:sendMessage` stores only `{ method, phase: 'running', runningSince }` (store:435-442).
  `abandoned` returns `true` for it at once: it has no session or tab, and `clientMessageId === undefined`
  (store:692, 702). `sweep` releases it once `claimBackstopMs` (1 h, store:29) has passed (store:563-571).
- coord:261 mints `envelopeId = randomUUID()`. coord:280-298 persists the envelope with the request's `turn`,
  which includes `files` (coord:878-885). At the limit it stores `state: 'blocked-retryable'` with
  `nextRetryAt = resetAt + delay` (`lane-delivery-limit.gate.ts:40-58`) and schedules it (coord:307-311).
- **Correction:** the real reply **does** carry the identifier the store needs. `agent:sendMessage` returns the
  coordinator's `AgentMessageOutcome` unchanged (`agent-message-rpc.handlers.ts:122`).
  `unsupportedFor` (coord:812-817) and `duplicate` (coord:804-810) include `messageId: envelope.id` and
  `receipt`, and `duplicate` adds `deduplicated: true`. The gateway simply does not read these fields
  (gateway:43-62). The "synthetic queued reply" the review mentions is a test fixture, not the production shape.
- The envelope ID is stable across retries. `retry` reopens the same id (coord:381 `attachments.keep(messageId)`).
  Terminal states are `settled`, `cancelled`, `failed` and `expired` (envstore:38). `emit` (envstore:603-617)
  calls a **single** `terminalListener` (envstore:114, 144-146). The image side store occupies that listener
  (`register-agent-messaging.ts:62-73`).
- Note: `failed` and `expired` envelopes that still have a body stay user-retryable (coord:120) and undelivered
  work (envstore:39-41). They are **not** time-pruned. Only settled, cancelled and body-less records expire, 7 days
  after they become terminal (envstore:29, 539-559). The image precedent holds a failed envelope's images for
  30 minutes (`agent-message-attachment.store.ts:20, 94-102`).

### Finding 5: completed requests can pin quota indefinitely. VERIFIED.

- **/clear:**
  - css:1346-1356 broadcasts `CHAT_COMPLETE` and returns `{ success: true }` with no `settled` and no stream.
    css:1357-1360 (unrecognised native command) does the same.
  - The binding stays `running` with a tab only. `abandoned` needs a terminal `lastPhase` for that tab
    (store:692-700). A fresh tab never gets one, so the claim is never collected.
  - It is released only by accident, by T5, when a later turn ends on the same tab.
- **Deduplicated follow-up:**
  - css:2162-2174 returns `{ success, sessionId, queueState }` from `acceptedRetry`. That function compares
    **only the prompt** (`chat-follow-up-queue.service.ts:336-343`) inside a 10-minute receipt window (line 55),
    so the fresh upload is never dispatched.
  - The gateway sees `queueState: 'admitted'` and marks the claim running. If the original was already consumed,
    no further terminal arrives. `sweep` deletes the session's `lastPhase` once no claim references it
    (store:573-574), so `abandoned` returns `false` forever (store:700).
- Lane analogue, not named in the review but the same defect:
  - coord:303-305 releases only the envelope's images on `put.deduplicated`.
  - The new remote claim is bound blindly and is released after an hour only through the bug in Finding 3.

## 2. Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| D1. Give a remote `chat:start` a client message id. The gateway mints a UUID v4 when the caller sent none. The id is threaded into the initial queued prompt. | (a) host-minted id (chosen); (b) require the remote client to send one; (c) bind by tab and time (rejected: Finding 1) | The lifecycle already reports `clientMessageId` at result and at retirement for every queued turn (pump:333, `stream-transformer.ts:862-864, 1219-1234`). A start fails to report one only because the push at `session-query-executor.service.ts:1723` omits it. The renderer ignores an unknown id (`queued-prompt-record.service.ts:36-42`, no-op remove). (a) needs no change to the client protocol. | Yes |
| D2. Remove T6 (`observeTurnFailed` by time). A turn failure becomes a trigger to ask whether the consumer is still live (section 4). | remove plus probe (chosen); keep T6 with a held-state guard (rejected: a plain continue has no observable held state, pump:672) | Finding 2 | Yes |
| D3. Remove T5 (`sessionTurnEnd` by tab or session plus time), the `lastPhase` map and the receipt lookup in `abandoned`. | | They exist only to infer an identity that D1 and D4 now supply. | Yes |
| D4. Bind `agent:sendMessage` to `AgentMessageOutcome.messageId`. Release it from envelope terminal events, not by time. | | coord:804-817, envstore:603-617 | Yes |
| D5. Split quota from deletion **only** for user-retryable `failed` or `expired` lane envelopes. Chat claims keep quota until the consumer is terminal. | Free quota when a chat message is delivered (rejected: the per-device quota is the only disk bound; the review notes there is no aggregate budget, review §3) | `agent-message-attachment.store.ts:94-102` holds failed images under a separate bound. | Yes |
| D6. Refuse a second **live** file-bearing claim on the same `(sessionId, clientMessageId)` unless the call has `queueIntent`. A `queueIntent` repeat is released by the handler's explicit dedup reply. | | Two queued turns that share an id would both be released by the first `consumedClientMessageId` (store:480-482). Only the `queueIntent` path deduplicates on the server (css:2162-2174). | Yes |

**Open for the spawner (recommendation first):** how long to keep a file for a user-retryable `failed` or
`expired` lane envelope. Such an envelope never expires on its own (envstore:552-553).
- (A) **Recommended.** Free the quota at once. Keep the file in a per-device "retained" pool capped at
  `deviceBytes`, evicting the oldest first, for at most 7 days (the envelope store's `RETENTION_MS`). This
  mirrors the image precedent. A Retry after eviction fails like `attachments-unavailable`.
- (B) Keep the file and its quota until the envelope is cancelled, settled or pruned. A device can fill its quota
  with failed messages.
- (C) The same as (A) with the image precedent's 30-minute bound. Too short for the brief's "generous" rule.

Under every option, a `blocked-retryable`, `not-started`, `dispatching`, `started` or `outcome-unknown`
envelope is non-terminal (envstore:38). It is **never** collected.

## 3. Consumer-binding table

| Admission | Concrete identifier to bind | Where it comes from | Consumer-terminal event (claim may release) |
| --- | --- | --- | --- |
| `chat:start` | `(tabId, startClientMessageId)`. The session is learned from the terminal event, never used as a key. | **New (D1).** In `admissionOf` (refs:106-107), take `params.clientMessageId` if it is a valid UUID, else mint `randomUUID()`. Write it into the dispatched params. Thread it: `ChatStartParams` → css `launchSdkSession` (css:1389-1417) → `startChatSession` config (`sdk-agent-adapter.ts:1182, 1282`) → `initialPrompt.clientMessageId` (`session-lifecycle-manager.ts:212`) → `messageQueue.push({ message, clientMessageId })` (`session-query-executor.service.ts:1723`). Every other runtime's start path must forward it too (codex `codex-chat-turn-stream.ts:559`, provider-session `provider-session-turn-stream.ts:182`, ptah-cli). | `turn_state` with `consumedClientMessageId === id`, terminal **or** `retirementOnly` (existing T3 logic, store:480-482). A start that never queues a turn releases through T1 (failure) or T2 (`settled`; see the /clear rule). |
| `chat:continue` (immediate, or `queueIntent` queued/admitted) | `(sessionId, clientMessageId)`. The pair is already required (refs:108-115). | Existing: `ClaimAdmission` (store:126-131). The pump carries it on `QueuedUserTurn.clientMessageId` (pump:643). | The same T3 event. A `queueIntent` repeat also gets `QueuedFollowUpStateChange` `withdrawn` or `failed` (T4, store:494-521, unchanged). |
| `chat:continue` held behind a running turn (plain send; the reply is `enqueued: true`) | The same `(sessionId, clientMessageId)`. **No** separate SDK queue id is exposed (§1, Finding 2); `message.uuid` stays internal. | The same as the row above. The binding phase becomes `held` (new), **not** `running`, when the reply has `enqueued: true` and no `queueState: 'admitted'` (gateway `dispatchOutcome` must read `enqueued`, css:2571). | Only T3. A turn failure never releases it by time. It triggers the liveness probe (§4), which keeps the claim while the id sits in `messageQueue`. |
| `agent:sendMessage` | `envelopeId` = `AgentMessageOutcome.messageId` | Existing: coord:261 mints it and coord:806 / 814 return it. The gateway's `dispatchOutcome` must read `messageId`, `deduplicated` and `receipt.state` for this method and pass `{ kind: 'lane', envelopeId, deduplicated }`. A reply **without** `messageId` stored nothing (coord:255-258, 874-876 `turnRefused`), so the claim is released at once (T2 equivalent). | Envelope terminal: `settled` or `cancelled` releases the claim. `failed` or `expired` frees quota only and keeps the file (D5 and the open item). `blocked-retryable` and the other non-terminal states keep the claim. Source: a new subscription on the envelope store (§6). |

## 4. Release-rule table

| # | Trigger | Condition | Action |
| --- | --- | --- | --- |
| T1 (unchanged) | Dispatch threw, or the reply is `success: false`, `data.success === false` or `cancelled` (gateway:48-52, 125-127) | none | Release the claim |
| T2 (unchanged) | Reply `settled: true` (gateway:57, store:451) | none | Release the claim |
| T3 (unchanged; replaces T5 for `chat:start`) | `turn_state` with `consumedClientMessageId` | The binding's id equals it. For a session-keyed binding the event's session matches; for a start binding the tab matches (`owns`, store:769-776). Terminal or `retirementOnly`. | Release the claim |
| T4 (unchanged) | `QueuedFollowUpStateChange` `withdrawn` or `failed` | `(sessionId, clientMessageId)` match | Release the claim |
| T5 (removed) | the session's or tab's turn ends after `runningSince` | | Delete. The rule has no consumer identity. |
| T6 (replaced) | `sdkAdapterEvents.onTurnFailed(sessionId)` (`remote-upload-retention.ts:54-61`) | For each chat claim on that session, or on its tab before a session is known, ask the liveness probe `hasLiveClientMessage(clientMessageId)`. It answers `false` only when no live record holds the id in `messageQueue`, `currentTurnClientMessageId`, `awaitingEcho` or the pending retirements, or when the record is gone. | `false`: release the claim. `true` or unknown: no-op. |
| L1 (new; replaces the blind sweep for lanes) | Envelope terminal event | `envelope.id === binding.envelopeId`, state `settled` or `cancelled` | Release the claim |
| L2 (new) | Envelope terminal event | state `failed` or `expired` (user-retryable) | Free the quota only. Move the file to the retained pool (open item A). |
| L3 (new) | Envelope reopened by `agent:retry` (coord:381) | The retained file still exists | Charge the quota again if it fits. If it does not fit, keep the file in the retained pool (no deletion). |
| C1 (new; /clear) | Reply from a `chat:start` that queued no turn | `/clear` and the unrecognised-native return (css:1346-1360) must return `settled: true`. Add `settled?: boolean` to `ChatStartResult` (`rpc-chat.types.ts:162-178`). Every other start return path that does not enqueue the minted id must also be settled or a failure (see the assumption below). | T2 releases the claim |
| C2 (new; chat dedup) | `chat:continue` reply from `acceptedRetry` (css:2169-2174) | The handler adds `deduplicated: true` to the reply (new optional `ChatContinueResult` field, `rpc-chat.types.ts:247`). | Release **this call's** claim by `claimId`. The original claim stays bound to its own consumer. |
| C3 (new; lane dedup) | `agent:sendMessage` reply with `deduplicated: true` (coord:303-305, 808) | none | Release this call's claim |
| D6 (new; admit) | `admit` of a `chat:continue` | Another live claim has the same `(sessionId, clientMessageId)` and the call has no `queueIntent` | Refuse the admission. Refs releases the claim and refuses the call (refs:175-178). |

## 5. Backstop sweep: new rule

The sweep collects a claim **only if it has no live consumer reference**, and only after the TTL:

- **Chat claims** (`chat:start`, `chat:continue`): `age >= 24 h` (`claimBackstopMs` raised from 1 h, store:29)
  **and** `hasLiveClientMessage(id) === false`. An unknown probe answer, for example on a runtime without the
  probe, keeps the claim until the probe returns `false` **or** age reaches 7 days as a hard ceiling. The
  ceiling is logged as `upload-claim-backstop` with `reason: 'ceiling'`.
- **Lane claims:** never collected by time while `envelopeStore.get(envelopeId)` returns a non-terminal
  envelope. They are collected when the envelope is gone or `settled`/`cancelled` (a terminal event that was
  missed), and retained files follow the open item's bound. This TTL is never shorter than the envelope's own
  lifetime. The lookup is asynchronous (envstore:204), so the sweep collects candidates synchronously, probes
  them, and then calls `releaseClaim` again. That call is idempotent (store:399-408).
- **Unbound claims** (claimed but not admitted): `claimMessage` and `admit` run with no `await` between them
  (refs:169-178), so an unbound claim indicates a defect. Collect it at 24 hours, as today (store:690).
- Collection of never-claimed uploads (`unusedMs`, store:548-554) is unchanged.

## 6. Implementation touch list (for scoping; not a diff)

- `libs/backend/remote-access/src/lib/store/remote-upload-store.ts`:
  - `ClaimAdmission`: `chat:start` gains `clientMessageId`; `agent:sendMessage` gains nothing at admit.
  - `ClaimBinding`: add `envelopeId`, phase `held`, and a retained flag. Drop `sessionBound` and
    `runningSince`.
  - `DispatchOutcome`: add `deduplicated`, `enqueued` and the lane `envelopeId`.
  - `admit`: D6.
  - `observeDispatch`: `held`, lane bind, C2 and C3.
  - `observeTurnState`: keep T3 only.
  - `observeTurnFailed`: becomes the probe trigger.
  - New `observeEnvelopeTerminal` and `observeEnvelopeReopened` (L1 to L3).
  - `sweep` and `abandoned`: the §5 rule.
  - `usage` and `fits`: exclude retained bytes.
  - Remove `lastPhase`, `referenced` and `useReceiptLookup`.
  - Raise the limits (24 h, plus the retained cap).
- `remote-upload-store.spec.ts`: add regressions for F1 (two starts on one tab), F2 (held continuation, then a
  failure), F3 (`blocked-retryable` across 2 h), F5 (/clear and the two dedup releases) and D6.
- `apps/ptah-electron/src/remote-access/remote-attachment-refs.ts`: `admissionOf` mints or validates the start
  id and writes it into the dispatched params; it passes `queueIntent` to the D6 check.
- `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts`: `dispatchOutcome` reads `enqueued` and
  `deduplicated`, plus the lane `messageId` and `receipt` for `agent:sendMessage`.
- `apps/ptah-electron/src/remote-access/remote-upload-retention.ts`:
  - Subscribe to envelope terminal and reopen events.
  - Supply the liveness probe and the envelope lookup.
  - Drop the receipt lookup.
- `apps/ptah-electron/src/activation/wire-runtime.ts:418-433`: resolve
  `CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_ENVELOPE_STORE` and the probe source.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/envelope/agent-message-envelope.store.ts`: turn
  the single `setTerminalListener` (envstore:144) into a subscribe that returns a remover, or add a second
  listener slot. Add a reopen notification. Update the existing caller in `register-agent-messaging.ts:69-71`.
- `libs/backend/agent-sdk`:
  - `session-lifecycle-manager.ts`: `initialPrompt.clientMessageId` and `hasLiveClientMessage`.
  - `session-query-executor.service.ts:1723`: push the id.
  - `sdk-agent-adapter.ts` start config.
  - Expose the probe through an optional adapter method beside `onQueuedFollowUpState` (`FollowUpQueueOperations` in
    `@ptah-extension/shared`).
  - Make the same start-id change for the codex and provider-session start paths.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`:
  - Accept and forward the start `clientMessageId`.
  - Return `settled: true` at 1346-1360.
  - Return `deduplicated: true` at 2169-2174.
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts`: validate an optional UUID `clientMessageId`
  on the start params.
- `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`: `ChatStartParams.clientMessageId?`,
  `ChatStartResult.settled?` and `ChatContinueResult.deduplicated?`.

### Assumptions the implementer must resolve

1. Every non-Claude runtime that `launchSdkSession` can select must forward the start id so that its first
   terminal carries it. Check codex, provider-session and ptah-cli. Where a runtime cannot, the claim falls to
   the §5 probe and the 7-day ceiling. It must **not** fall back to tab plus time.
2. Every `chat:start` return path that enqueues no turn with the minted id must return `settled: true` or a
   failure: the carry-over dispatch return at css:1335 and the ptah-cli start route. Read each one.
3. The `hasLiveClientMessage` probe must cover `awaitingEcho`, `displacedRetirements` and `interruptRetirement`
   as well as the queue (`session-lifecycle-manager.ts:577-593` defers ids there). Otherwise a turn whose echo
   lags its result releases early.
4. Turning `envstore` into a fan-out must keep the image release (`register-agent-messaging.ts:69-71`) behaving
   the same. Its spec must still pass.

## 7. Round 2 (parent decision, after the codex recheck of R1a-R3): split logical release from physical deletion

The codex recheck of `108e1f1921^..075c8bd18d` found findings 1, 2, 3, 7 and 9 only partially fixed, and four
new High findings (A reused `clientMessageId`s release a live sibling claim; B a failure during admission
deletes the next continuation's file; C the Ptah CLI path gives the liveness probe a false negative since it
never attaches an id; D a live retry stays eligible for age/capacity eviction because reopen does not fully
clear retained status or renew its clock), plus Moderate E (retry after eviction still forwards a missing
path) and F (local same-user filesystem access can still redirect a read, write or delete), and Minor G (the
writing-sweep backstop can unlink an unowned path or orphan a late-finishing creation). Full text:
`.ptah/tmp/phase-c-recheck.md`. Decided and recorded as P2-D63/P2-D64 in `decisions.md`.

The governing change: a release decision (terminal event, a definite-`false` probe, dedup, `/clear`, failure)
now only frees quota; it never unlinks a file. Physical deletion happens only in the sweep, only once a claim
has stayed released for 24h (chat) or 7 days (a retained lane file, option A unchanged), bounded by a new
per-device on-disk cap over released-but-undeleted files (oldest-released evicted first). The sweep never
evicts a claim that is live, reopened, or held by a non-terminal lane envelope. Three exceptions still delete
at once: device revoke, remote access disabled, and an aborted or never-finished upload the deleting request
itself created. F is accepted as a residual risk (P2-D64), not fixed here.

This round's implementation batches, in the store's current terms (`ClaimRecord`, `observeEnvelopeTerminal`/
`observeEnvelopeReopened`, `sweep`, `admit`, `retain`/`evictRetained` from R2's commit `6fa353fff7`):
- **RD1** (store core, must land first): a `releasedAt` separate from the existing `retained.at`, so quota-free
  and delete-eligible are two different clocks; the sweep deletes only past the relevant clock, never a live,
  reopened, or lane-held claim; a new per-device on-disk cap over released-but-undeleted bytes, oldest-released
  evicted first; `observeEnvelopeReopened` renews the retention clock and clears retained status fully when the
  files still fit, and leaves the claim exempt from both eviction paths even when they do not fit while the
  envelope stays non-terminal (closes D); the writing-sweep backstop frees quota only and unlinks only a path
  this request's own writer created, tracked the same way `abort()` already tracks `fileCreated` (closes G);
  `admit`'s D6 check is widened to reject a reused `clientMessageId` on the same tab across every method, not
  only within one binding shape, unless the repeat is an actual dedup-confirmed next-turn follow-up (closes
  half of A; the receipt-verification half is RD2's job since the store cannot see follow-up receipts).
- **RD2** (after RD1 lands): refs/css/pump must derive `queueIntent`'s bypass from an actual follow-up receipt
  (`chat-session.service.ts:2171-2193`, `session-stream-pump.service.ts:544-567,643-664`), not merely echo a
  caller-supplied flag, so a plain `chat:continue` can never borrow a live next-turn follow-up's id (rest of A);
  `session-lifecycle-manager.ts`'s `hasLiveClientMessage` gains a sixth tracked state for a message accepted but
  not yet enqueued, so a probe asked about an id still inside admission answers true/unknown, never a false
  that lets a concurrent failure delete the next continuation's file (B).
- **RD3** (after RD1 lands, independent of RD2): investigate, then fix, why a Ptah CLI continuation's id is
  invisible to the real SDK-backed probe (`chat-ptah-cli.service.ts:79-80,266-280` dispatches through the same
  session without ever attaching the id) without touching the ptah-cli start/continue path itself, since that
  stays out of scope per the original D1 limit — the fix belongs in the probe-calling layer, which must treat
  an uncorrelated send as unknown rather than ask an adapter that was never told the id (C); before a retry
  dispatch of a reopened remote lane envelope, confirm its remote files still exist and fail as
  `attachments-unavailable` if they do not (E).

## 8. Round 3 (parent decision, after the FINAL codex recheck of `4cab3adc71..6694e6dd9d`): image deletion and two recorded gaps

The FINAL recheck (`.ptah/tmp/phase-c-recheck-3.md`) found defects 1 (cap eviction), G (writer
cleanup) and C (Ptah CLI probe/dispatch mismatch) FIXED, with two residual findings and one open
decision:

- **A (Moderate, this round's fix):** admission order can differ from dispatch order. A terminal
  must release the holder whose own reply confirmed it as the one actually dispatched, not merely
  the earliest-admitted sharer of a reused id. `ClaimBinding` gains a `confirmed` flag, set only by
  `observeDispatch`'s own non-deduplicated reply; `observeTurnState`'s T3 release now requires
  `confirmed === true` to be a candidate, keeping the earliest-admitted tie-break only among
  already-confirmed sharers (a genuine D6 dedup repeat). A terminal that names an id with no
  confirmed holder yet is held in a small pending map and applied the moment a reply confirms one.
- **E (Moderate, this round's fix):** the retention module's own symlink check only covered the
  lexical path and the leaf; it reused the store's pinned-parent/ancestor-component check
  (`remote-upload-store.ts` `UploadRootGuard.resolve`, ~95-124, exposed as
  `resolveUploadPath` and used from `remote-upload-store.ts:416-419`) before the leaf `lstat`, so
  a device directory swapped for a symlink now fails closed instead of passing a replaced file
  through. **A preflight check cannot stop a later replacement**: the ancestor is validated at
  check time, not at the moment the dispatcher actually opens the file afterward (Node has no
  `openat`), so a swap between the check and the read remains possible in principle, same
  residual as F below.
- **Image policy (decided this round, resolves the open question raised after round 2):** a
  successfully-inlined image upload is now deleted at `releaseImages()` time, immediately, instead
  of being held for the 24h sweep grace like a file-backed release. This is scoped to images only,
  only after `remote-attachment-refs.ts` has already read their bytes into the turn (a failed
  inline instead releases the whole claim via the existing catch, never reaching
  `releaseImages()`); a mixed claim's file-backed uploads keep their existing ownership and the
  24h hold. A removal failure is logged (`upload-remove-failed`) without throwing or retrying,
  same as every other delete path in the store. `releasedFiles`/`releasedBytes` are unchanged: a
  device still releasing more than 100 files or 500 MiB of path-backed uploads within 24h is
  refused new uploads until enough age out, by design (P2-D63/round-2), and images no longer
  contribute to that pool at all once inlined.
- **Two recorded gaps, not fixed (docs only, this round):**
  1. The three-exception retention guarantee from section 7 ("the sweep never evicts a claim that
     is live, reopened, or held by a non-terminal lane envelope... [only] device revoke, remote
     access disabled, and an aborted or never-finished upload... delete at once") does **not**
     survive a host restart. `RemoteAccessService`'s own startup preflight
     (`remote-access.service.ts:351-353`) wipes the entire uploads root unconditionally before the
     store's own `start()`/sweep ever runs, regardless of any release's age. A released file held
     for its 24h grace is gone immediately on restart, not just eventually by the sweep. This
     predates every round of this redesign; it is a lifecycle-boundary property of the service,
     not a defect in the store's own retention logic.
  2. An `rm` failure inside the store's `remove()` (used by every delete path, including this
     round's immediate image deletion) is logged (`upload-remove-failed`) and never retried. A
     persistently-failing removal (e.g. a permission error) leaves an orphaned file on disk until
     the next full root wipe (a restart, or `revokeDevice`/`revokeAll`). This is the same
     fire-and-forget behavior the store has always had; it is recorded here, not changed.

     **Narrowed in round 4 below:** this gap is now fixed for the one case a PR review flagged as
     most consequential (a device's whole directory, orphaned right after sign-out, not just one
     file). The general fire-and-forget behavior for every other delete path (an individual file
     inside `sweep()`'s age-based deletes, `releaseImages()`'s immediate image deletes, a writer's
     own `abort()`) is unchanged and still recorded as a gap.

## 9. Round 4 (PR #1818 review, after CI and the first code review pass on `6a6a56e590`)

CI found a privacy-check hit and one flaky test; the PtahCode review found four more defects, all
fixed on top of round 3 without reopening its design:

- **CI, home-path check:** `remote-redactions.spec.ts`'s `agent:getQueuedMessageBody` fixture used
  a Linux home path with a real-looking username segment, which the repo's privacy guard
  (`scripts/check-home-paths.mjs`) correctly refuses in a public repository. Replaced the user
  segment with `dev`.
- **CI, flaky test:** `upload-endpoint.spec.ts`'s `until()` helper polled a fixed 200
  `setImmediate` turns before failing. Under CI load with coverage instrumentation, two tests
  waiting on a stream chunk reaching `RemoteUploadStore.extend()` occasionally exhausted the budget
  before the chunk arrived, even though `extend()`/`abort()` are fully synchronous and neither
  `upload-endpoint.ts` nor the store's hot path changed in rounds 2 or 3. Confirmed not a
  regression; rewrote `until()` to a 2s wall-clock deadline instead of a turn count. Verified 3x
  with `--coverage=true`: 31/31 every run.
- **MAJOR, resend after a pre-admission refusal:** `observeDispatch`'s `agent:sendMessage` branch
  called `releaseClaim` (24h hold) even when the lane refused the request before storing any
  envelope (`outcome.kind==='lane' && outcome.envelopeId===undefined`) — nothing was ever
  consumed, yet the claim's file uploads became unreclaimable by the same draft's resend (the
  composer's file reference is literally the string `ptah-upload:<uploadId>`). New
  `unclaimPending(claimId)` returns the claim's remaining (file) uploads to `pending` instead,
  scoped to exactly that one refusal case; every other outcome (a defensive non-`'lane'` kind, or
  `deduplicated === true`, C3) still calls `releaseClaim` unchanged. An image in the same claim is
  already gone regardless by the time this runs (`releaseImages()` deletes it the instant its
  bytes are read, before any outcome is known) — unaffected and unchanged.
- **MAJOR, security, initial-dispatch path containment:** the retry path
  (`remote-upload-retention.ts`) already re-validates a claimed path through
  `resolveUploadPath` (round 3, defect E) before trusting it, but the *initial* dispatch path
  (`remote-attachment-refs.ts`'s `rewriteRemoteAttachments`/`inlineImage`) read and forwarded a
  claimed upload's `path` straight from the claim with no re-check, so a device-directory symlink
  swap made between claim and first use was accepted. Every claimed path (file and image) now
  passes `resolveUploadPath` inside the same `try` that already refuses the whole call on failure.
  An image is read through the resolved real path (its bytes never leave the function, so there is
  no path identity to preserve); a file still forwards the recorded `upload.path`, not the
  resolved one, because `remote-upload-retention.ts`'s own `underRoot` check matches a turn's files
  by that recorded path against the configured root — resolving symlinks in an ancestor (for
  example macOS's `/var` → `/private/var`) would otherwise make a later retry or retention pass
  fail to recognize its own file. Same preflight-only residual as defect E above: the check runs
  before the read, not atomically with it (Node has no `openat`).
- **MAJOR, redacted images in recovery:** `remote-redactions.ts` correctly blanks a recovered
  image's `data` to `''` with no upload reference at all, because by the time a turn reaches this
  redaction the backend has already deleted the image's upload file; unlike a file (which keeps a
  resendable `ptah-upload:<uuid>` string), an image genuinely cannot be made resendable here. The
  bug was downstream: `lane-delivery.controller.ts`'s `snapshotFromTurn` built a real
  `ComposerImage` from the empty bytes anyway, which `composer-attachments.service.ts` then
  serialized as an empty inline image the gateway rejects on send, with no explanation to the
  user. Fixed in the frontend only: `snapshotFromTurn` now drops any image with empty `data` before
  it reaches the composer, and the controller shows a short note ("An image could not be restored.
  Attach it again.") through its existing error-banner mechanism — including when a recovered
  message's only remaining content was such an image (so the attempt still leaves a visible trace
  instead of silently vanishing), and when the user chooses Edit or Send now on a message with a
  dropped image (Send now refuses to send silently without it; it restores the draft with the
  note instead).
- **MINOR, orphaned directory after sign-out:** `revokeDevice`/`revokeAll` dropped every upload
  record for a device before even attempting its directory delete, so a failed `rm` had nothing
  left in the store's own state for `sweep()` to retry against — the directory leaked until the
  next full root wipe (a restart). New `pendingDirDeletes` set, populated by `remove()` on failure
  only for this revoke-triggered whole-device-directory delete (not any other delete path, which
  stays exactly the fire-and-forget behavior gap 2 above still records); drained by `sweep()`,
  skipping a device whose directory is back in use (a fresh reservation, or a late writer's own
  abandoned write, already recreated or still owns a path inside it) so the retry is never
  destructive.

## 10. Round 5 (PR #1818 CI + review, second pass, on top of `e2d2c25284`)

- **CI, home-path check (self-inflicted):** round 4's own writeup in this file quoted the literal
  fixture path its own fix had just removed from `remote-redactions.spec.ts`, tripping the same
  privacy guard a second time, on the doc instead of the source. Described it instead of quoting
  it.
- **MAJOR, round-4's image fix was incomplete:** `remote-attachment-refs.ts`'s
  `rewriteRemoteAttachments` was still calling `claims.releaseImages(claimId)` unconditionally,
  right after inlining an image's bytes, before any dispatch outcome was known. So a pre-admission
  refusal (round 4's `unclaimPending`) correctly returned a claim's *files* to `pending`, but an
  image's upload was already deleted by then — the draft's image reference stayed dead. Fixed by
  moving the deletion entirely into `observeDispatch`: `releaseImages(claimId)` now runs only on
  the branches where a request genuinely reached a handler (a real failure/cancel, a dedup, a
  stored lane envelope, or a confirmed chat reply) — never on the one branch that reverts
  everything to `pending`. An images-only claim can now be fully consumed by `releaseImages` alone;
  the two branches that go on to mutate `binding` afterward guard against that
  (`if (!this.claims.has(claimId)) return;`).
- **MINOR, an earlier process's uploads survived a sign-out:** `revokeAll()` only acts on upload
  records the *current* process's in-memory store knows about; a process that signs out before
  remote access was ever turned on in it never ran `RemoteUploadStore.start()`, so an earlier
  process's uploads-root directory was invisible to it and never wiped. The sign-out now also
  starts the upload store (sweep timer included — already a normal state while nothing is
  listening, see `disable()`) through the same `startUploads()` helper `preflight()` uses, so the
  wipe runs exactly once and a concurrent `enable()` waits on the same promise instead of racing a
  second delete of the root.
- **MINOR, a failed startup wipe was cached as success:** `RemoteUploadStore.start()` routed its
  root wipe through the store's shared `remove()` helper, which every other caller deliberately
  relies on to swallow a failure — so a failed wipe silently resolved, and `preflight()`'s
  `this.uploadsStarted ??= this.uploads.start()` cached that resolved promise, reporting Remote
  Access enabled over a broken uploads root (confirmed by two existing symlinked-root tests, which
  used to assert `start()` resolved after a refused wipe — they now assert it rejects). Fixed:
  `start()` now wipes the root directly, outside `remove()`, and rethrows on failure;
  `startUploads()` (new, shared by sign-out and preflight) clears the cached promise on rejection so
  the next attempt retries instead of replaying a stale failure forever; `preflight()` returns a
  clear failure (reusing the existing `settings-unreadable` `StartupCause`, since its own
  no-action, "fix the file or its permissions" wording and screen already fit this case without
  touching the shared `StartupCause` type or any frontend view — the only real cost is the screen's
  title literally says "settings" rather than "uploads"; a precise new `StartupCause` member is a
  reasonable follow-up, not done here) instead of proceeding to bind.

## 11. Round 6 (PR #1818 CI + review, third pass, on top of `6fac803d08`)

- **CI, orphaned degradation-audit marker:** `composer-attachments.service.ts`'s upload handler
  used `sent.then(onOk, onErr)`, the two-argument form, with the audit's marker comment on
  `onErr`. The tool's parser only recognizes a marker attached to an actual `catch`/`.catch()`
  site, not a `.then()` rejection argument, so it flagged the marker as orphaned. Rewritten to
  `.then(onOk).catch(onErr).finally(...)` — mechanical, except it also fixes a latent bug the old
  form had: a synchronous throw inside `onOk` was never caught by `onErr` (only a rejection of the
  original promise was), so it would have surfaced as an unhandled rejection; the `.catch()` form
  catches both.
- **MAJOR, round 5's pre-admission-refusal fix was still incomplete:** round 5's `unclaimPending`
  branch only fires for `outcome.kind === 'lane' && envelopeId === undefined` — a *successful*
  reply that happened to store nothing. It does not cover a *thrown* refusal, which
  `dispatchOutcome` maps to `{kind:'failed'}` regardless of method, and which `observeDispatch`'s
  very first, unconditional check treats as "the request reached a handler: images are consumed,
  not held" — releasing the claim into the 24h hold and deleting its images. Traced every throw
  site in `AgentMessageCoordinator.send` (the `agent:sendMessage` handler) and the RPC schema
  `parse()` step that runs before it: the schema-validation throw happens before `send()` is even
  called, and the one throw inside `send()` itself (a `limitGate.check()` failure) happens before
  `store.put()` — so for `agent:sendMessage`, every `{kind:'failed'}` outcome already means no
  envelope was ever stored, by construction, with no path where this is reached after a store
  write succeeds (`AgentMessageDispatcher.attempt()`, which runs after the store write, never
  throws — every one of its own refusals resolves to a normal `AgentMessageOutcome`). Fixed: in
  `observeDispatch`, `binding?.method === 'agent:sendMessage' && outcome.kind === 'failed'` now
  runs `unclaimPending` before the generic top branch, so files and images return to pending
  instead of being released. This fix is deliberately *not* extended to `chat:start`/
  `chat:continue` — see the new gap below.
- **MAJOR, a restored draft dropped an uploaded image's reference:** `message-dispatch.service.ts`'s
  `returnToComposer` (run when a send is put back into the composer after a tab reset or session
  replacement) rebuilt each image from `options.images` by reading `.data`/`.mediaType` — but an
  uploaded image's wire shape is `{ uploadId }` only (the cast `imageForSend` uses to smuggle it
  through `InlineImageAttachment`), so those fields are `undefined` at runtime for that shape. The
  rebuilt `ComposerDraftImage` lost its `uploadId` and carried garbage `data`/`mediaType` instead,
  and resending it sent an invalid inline shape the gateway refused. Fixed: `returnToComposer` now
  detects the `{ uploadId }` shape at runtime and preserves it (empty `data`/`dataUrl`, matching
  `addUploadedImage`'s existing convention for an upload-backed image); an ordinary inline image
  restores unchanged.
- **MINOR, a stale draft's upload blocked Send in the new one:** `composer-attachments.service.ts`
  invalidated the `uploadGeneration` on a draft switch, which stopped the *reply* from a superseded
  upload being applied, but the underlying `fetch` kept running and `pendingReads` stayed
  incremented until it settled — so a slow upload from an abandoned draft kept the Send button
  disabled in the new one. Fixed end to end: `bridge.js`'s `upload(file, kind, signal)` now accepts
  and forwards an optional `AbortSignal` to `window.fetch`; the service tracks one
  `AbortController` per in-flight upload and the existing draft-switch hook now aborts every
  tracked upload and decrements `pendingReads` immediately, instead of waiting for the abandoned
  fetch to reject. The generation check in the failure handler was also moved above the
  warn/error-banner call, since without that a deliberate abort showed a spurious "Upload failed"
  note for a draft the user had already left.
- **MINOR, an individual file's failed delete had no retry:** unlike the revoke-triggered
  whole-device-directory delete (round 4's `pendingDirDeletes`), a single expired, consumed-image
  or aborted-write file whose unlink failed was simply forgotten — dropped from both the in-memory
  record and quota accounting, with no later retry. New, parallel `pendingFileDeletes` map records
  a failed single-file delete's device, generation and size; `usage()` keeps charging it against
  quota until the retry actually succeeds; a second sweep loop (beside the existing directory-retry
  loop) retries it, skipping a path a new upload or a late writer's own abandoned write has since
  reclaimed; a revoke clears a device's pending-file entries, since the directory delete that
  follows subsumes them. The remaining, not-yet-covered case — a failed delete inside
  `releaseImages()`'s immediate image delete, or a writer's own `abort()` outside the exclusive-
  create-ownership path — is unchanged and recorded below.
- **MINOR, sign-out could miss an already-running wipe:** `bumpEpoch`'s sign-out logic only
  awaited the uploads-root wipe when it started that wipe itself (`this.uploadsStarted` was
  falsy); a wipe already in flight from a concurrent `preflight()` call was never awaited, so
  sign-out could report success and the process could exit while that wipe was still running.
  Fixed: it now always calls the shared, idempotent `startUploads()` and awaits it (swallowing a
  rejection so trust revocation still completes either way); the existing retry-on-next-enable
  behavior from round 5 is unchanged.

**New recorded gap**, narrower than before round 6's `agent:sendMessage` fix but now explicit:
`chat:start`/`chat:continue`'s own pre-acceptance refusals still go through the generic "consumed"
release path. Unlike `agent:sendMessage`, these methods have no stored-envelope concept to key a
"was anything ever stored" check off; a `{kind:'failed'}` outcome for them can come from either an
outer RPC exception (thrown before `ChatSessionService.startSession`/`continueSession` runs at
all) or a result-shaped `data.success === false` the session service itself returns (which may or
may not mean "nothing was accepted"). That service's own failure taxonomy was not traced this
round, so extending the same `unclaimPending` treatment there is left for a dedicated round rather
than guessed at.

Fixed in round 7 (section 12 below): the taxonomy was traced and `attachmentsNeverAdmitted` now
marks every pre-acceptance refusal from `startSession`/`continueSessionUnderIntent`/
`autoResumeIfInactive`, read by `observeDispatch` to unclaim instead of release.

## 12. Round 7 (PR #1818 CI + review, fourth pass, on top of `c5597f824c`)

A fourth PtahCode Review round posted 4 findings (`2026-12-14T14:47:38Z`). Triage:

- **FIXED, Minor, remote attachment host paths in chat debug logs:** `chat:start` and
  `chat:continue` in `chat-session.service.ts` each logged their full `files` array at debug
  level (`RPC: ... received files`). For a remote turn, `rewriteRemoteAttachments` has already
  replaced each file reference with the host's absolute upload path, salted device directory
  included, before the RPC reaches this handler — so the debug log carried that host filesystem
  detail even though the gateway's own `dispatchRpc` call passes `diagnostics: 'redacted'` (which
  only governs `RpcHandler.handleMessage`'s own error-shaping, not a downstream handler's own log
  calls). Fixed: both log calls keep their existing `fileCount` field and drop the `files` field
  itself. No behavior change; no existing test asserted on that field's content (`git grep
  "received files"` found only the two call sites, no spec).
- **FIXED, pre-admission chat refusal consumes attachments:** this finding's evidence (the
  `FOLLOW_UP_ID_CONFLICT` path in `chat-session.service.ts`, `electron-remote-gateway.ts`'s
  `data['success'] === false` check, and `remote-upload-store.ts`'s `agent:sendMessage`-only
  branch at line ~810) is the same gap recorded above as "New recorded gap" at the end of round
  6. The parent decided to fix it rather than accept it: traced the full `startSession` /
  `continueSessionUnderIntent` / `autoResumeIfInactive` failure taxonomy and added
  `attachmentsNeverAdmitted` to `ChatStartResult`/`ChatContinueResult`, set at every return site
  that happens before the turn reaches the SDK/CLI (including `FOLLOW_UP_ID_CONFLICT`).
  `RemoteUploadStore.observeDispatch` reads the flag and unclaims the files/images to pending
  instead of the normal 24h released hold. Inlined images still delete only after admission.
  Fixed in `69254d785e`.
- **FIXED, idempotent lane retries blocked by an exclusive attachment claim:**
  `rewriteRemoteAttachments` in `remote-attachment-refs.ts` claims every referenced file
  exclusively (`claims.claimMessage`) before the call ever reaches `AgentMessageCoordinator`'s
  idempotency lookup (`findByKey`, keyed on the sender + lineage + idempotency key), so a
  reconnecting client's retry after a lost response was refused at the claim step before the
  coordinator ever got a chance to return the original receipt. The parent decided to fix it:
  added a public `AgentMessageCoordinator.findDuplicate(agentId, idempotencyKey, sender)`,
  read-only, built on the existing private `findByKey`/`duplicate` helpers. For
  `agent:sendMessage`, `ElectronRemoteGateway.dispatchRpc` now calls it before any attachment
  claim (using the same constant `{kind:'user'}` sender the RPC handler always uses) and, on a
  hit, returns the cached outcome directly without ever touching `rewriteRemoteAttachments` or
  the upload store. Fixed in `d6c339301d`.
- **FIXED, lost-image send-now ordering:** re-reviewed after the parent's own read of
  `takeQueued`/`sendQueuedNow`: `lostImages` is computed before `cancelMessage` runs, but
  `sendQueuedNow` only reacts to it *after* `takeQueued` has already cancelled the queued
  message — so by the time the lost-images check fires, the only queued copy is gone, and a
  failed "Send now" leaves nothing to resend but a text-only restore into the composer. Fixed:
  `takeQueued` takes a `keepQueuedIfLostImages` option and returns the message without cancelling
  it when set and `lostImages` is present; `sendQueuedNow` passes that option and shows
  `lostImagesText` without ever touching the composer. `withdraw` (Edit) keeps the unconditional
  cancel. Fixed in `74b07d80d9`.

CI: the `git-real-git (macos-latest)` job reported failed on the run for `d7792517a5` in round
6's notes; checking that run's full job list (`gh run view <id> --json jobs`) shows it was
actually `cancelled`, not failed — GitHub's concurrency cancellation from the `c5597f824c` push
that superseded it mid-run, same as `6fac803d08b8e9d4a22f272eb27f8173d46554bb`'s run being
cancelled by `6a6a56e590`'s successor earlier. Not a real CI failure; no action needed. CI run
`49313631903` (on `c5597f824c`) is the same kind of concurrency cancellation: overall conclusion
`cancelled`, every job `cancelled` except `docs-build`, superseded by the `74b07d80d9` push.

All three findings above, plus the debug-log leak, were pushed together as 3 commits
(`d6c339301d`, `69254d785e`, `74b07d80d9`) on top of this round's docs commit. Scoped verify
(`--related` and `lint,typecheck` for `ptah-electron`, `@ptah-extension/remote-access`,
`@ptah-extension/chat`, `@ptah-extension/rpc-handlers`, `@ptah-extension/cli-agent-runtime`,
`@ptah-extension/shared`) passed, and `node scripts/check-home-paths.mjs --all` found 0 hits.
Fixing the pre-admission-refusal taxonomy required updating 27 pre-existing exact-equality test
assertions across 6 `chat-session.*.spec.ts` files that now see the new `attachmentsNeverAdmitted`
field; all were updated and re-verified passing rather than loosened.

A second PtahCode Review round posted `2026-12-14T15:24:07Z` against the pre-push head
(`c08f9025df`) re-raised the two Major findings above (same root cause, different evidence
lines) and surfaced 3 findings outside this round's scope: a Major (Electron startup wipes the
whole uploads root even though the lane journal restores queued envelopes that still reference
those files by path) and 2 Minors (failed lane attachments bypass the per-device upload
file-count quota; upload-cleanup failures are reported as "unreadable settings"). Replied on the
two duplicate threads noting the fix; the other 3 are reported to the parent for a scoping
decision and not attempted this round.

## 13. Round 8 (PR #1818 review, fifth pass, on top of `74b07d80d9`)

The parent assigned the 3 findings left open at the end of round 7.

- **FIXED, startup wipe vs. the restored lane journal:** `RemoteUploadStore.start()` and
  `AgentMessageEnvelopeStore`'s constructor-run `restore()` are two independently bootstrapped
  singletons with no ordering link between `@ptah-extension/remote-access` and
  `@ptah-extension/cli-agent-runtime`; neither library depends on the other today. The preferred
  fix (collect the journal's referenced paths before the wipe, or defer the wipe until the
  journal restore finishes) would add that coupling at the app composition root, plus
  containment-checked selective deletion, with real risk of under-scoping it safely in one
  round.

  Checking coverage first (as the parent asked) found the fallback already partly built: round
  6's backstop sweep wired `AgentMessageCoordinator.useHeldFilesCheck` to `remoteUploadsPresent`
  (`apps/ptah-electron/src/remote-access/remote-upload-retention.ts`), an on-disk `lstat` check
  that `routeHeld()` runs before every Retry and before the scheduler's `deliver()` entry point
  ("cold inbox, due retries and queue-full re-offers") — so an automatically rescheduled,
  restart-restored envelope whose file the wipe removed already fails cleanly as
  `attachments-unavailable` with its text kept, before it ever reaches a lane resumer. That gate
  does not cover one path: a brand-new message's very first dispatch (`AgentMessageCoordinator`'s
  `send`) calls `dispatcher.attempt()` directly, with no held-files check, so a message whose
  attachment vanished between claim and first dispatch (device revoked, or evicted by the L2
  retention sweep, while the send sat queued behind a rate limit) could still reach a cold lane
  resume unchecked. Closed that gap at the lowest common point instead of adding a second
  call site for the same check: a cold resume now verifies every `files` path with `existsSync`
  before any spawn and refuses with a new `LaneResumeError` code `attachment-unavailable` when
  one is gone, the same way `lostImages` already holds a queued send rather than drop its
  images. The check lives in `AgentLaneResumeService.resume()`, the single entry point both the
  Ptah CLI and system resumers funnel through, and reuses the existing
  `classifyAttemptFailure`/`turn-input-unsupported` plumbing so the composer sees the same clear
  message. It is deliberately redundant with `remoteUploadsPresent` for the retry/scheduled-
  delivery path covered above: defense in depth at the point files are actually handed to a
  lane, not a replacement for that gate. `resumeRequest()` (explicit user-initiated resumes, not
  the cold-resume retry path) is untouched. Fixed in `f3834513c2`, with new specs in
  `agent-lane-resume.service.spec.ts` for a single missing file and for several at once. The
  127.0.0.1-only bind and the fail-closed startup wipe are both unchanged.
- **FIXED, retained-pool file-count bypass:** `RemoteUploadStore`'s `retain()` (L2 eviction)
  only summed bytes against `UPLOAD_LIMITS.retainedBytes`, so a run of small or empty failed-lane
  uploads could sit in the retained pool past the active quota's 10-file intent for the full
  7-day retention window. `retain()` now also sums file count across the device's retained pool
  and evicts oldest-first once it exceeds `UPLOAD_LIMITS.deviceFiles` too, reusing the active
  quota's own limit rather than adding a new one; a reopened claim is still never evicted by
  either cap. Fixed in `ad964820a1`, with a new regression spec in `remote-upload-store.spec.ts`
  that retains `deviceFiles + 1` single-file claims and checks only the oldest is removed.
- **FIXED, upload-cleanup cause misreported as settings:** `RemoteAccessService.startUploads()`'s
  catch tagged a failed startup wipe of the uploads root as `{kind: 'settings-unreadable'}`, so
  the UI told the user to "fix the file or its permissions" for `this.uploads.root`, a directory,
  not a settings file. Added a distinct `StartupCause`/`storeError` kind `'uploads-unreadable'`
  (parallel to the existing `store-unreadable` split between devices and settings paths), a new
  UI state `S15U` with copy for a folder, and routed `startUploads()`'s catch to it.
  `storePathOf()` needed no change: it is already generic over any `path`-bearing cause or
  store error. Fixed in `2da2d74dde`.

All three fixes were pushed together as commits `f3834513c2`, `ad964820a1` and `2da2d74dde`, on
top of this round's and round 7's docs commits. Scoped verify (`--related` and `lint,typecheck`
for `@ptah-extension/cli-agent-runtime`, `@ptah-extension/remote-access`,
`@ptah-extension/chat`, `@ptah-extension/shared`) passed, the Angular template typecheck for
`ptah-extension-webview` passed, and `node scripts/check-home-paths.mjs --all` found 0 hits.
