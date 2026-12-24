# Implementation plan · Remote sessions in normal chat

Stage 1 only. Review revision on 9230758ad2, product baseline a579dc02ee over a75132396f. Gate 1 and 1.7 approvals in decisions rows 18–27 govern the older handoff. Apply task-description §§1–12 and fixed limits before design-spec. Use the reviewed prototype for visual detail. Re-review visible layout changes. No dependency on a particular popover, selector or breakpoint. No remote-pc access during planning or PC development. Decisions 35–37 supersede earlier handoffs. S-A is accepted. Only confirmed 2.1.4 workers retain Machines session screens until LAST. Updated workers show “Open in chat”. LAST follows the real gate and precedes v2.1.5. Codex and Gemini implement, Claude reviews.

**Recommendation** — keep the existing chat tab, paired transport, worker driver, SDK and event log. Introduce one explicit tab dispatch boundary and one durable worker admission before any engine effect. Negotiate a complete second profile on the existing connection. Land dormant pieces behind composition and enable the complete path together. Treat SDK behavior and crash recovery as release gates. Never promise exactly-once execution across an unobservable SDK crash. Guarantee at most one submission per command, durable reconciliation and explicit uncertainty.

D1–2 require a worker catalog, actual effort and questions. D3 excludes queues and steering. D4 and D11 separate close from quit and leave work running on loss. D5–10 preserve attended waits, both-version gating, all modes without ceiling, explicit default writes and shared question settings. D12–13 separate editable machine capacity from fixed protections. Claude only for driving. Defer command discovery, file mentions and session management to stage 2, transfers, links and changes to 3, native Codex, agent controls and other advanced operations to 4. Preserve plain text including slash prefixes.

## First batch E0 · establish evidence on this PC

**Release correction** — decisions rows 28–30 supersede task-description:91. v2.1.5 waits for this task. PRs 1974 and 1985 and fix/child-follows-parent-permission merge first. E0 is disposable evidence only. Production preparation before that barrier stays in P/R/H/M/I plus C0’s isolated T and D contracts per decision 35. E0 reads research/protocol-feasibility:131–139 and anchors G1–G6 below. No predecessor. Existing experiment lanes continue separately per decisions 33–34. For future reproduction Codex takes 1,3,5 and Gemini 2,4. Required expertise is SDK integration, process lifecycle and protocol compatibility respectively. Exact scratch writes under .ptah/tmp/2589/ are edit.mjs, hooks.mjs, cancel.mjs, replay.mjs, crash.mjs, results.md (experiment owners record outcomes). Run individually with `node .ptah/tmp/2589/edit.mjs` and the same command substituting each other basename. Use isolated temporary worker homes, loopback, an existing released 2.1.4 client/worker and installed SDK. Disposable evidence only. P1 supplies tracked CI evidence independently. No real pair, production prompts or persistent user data. Capture versions, trace order, assertions and negative controls. Use a controlled test provider where possible. Simulations alone cannot certify SDK behavior.

| Probe | Minimum code and pass | If it fails |
|---|---|---|
| 1 SDK edit ordering and exact effort | One disposable query, two gated edits across Auto-edit → Ask and reverse, trace setter acknowledgment, hook, permission callback and filesystem. Inject rejected setter, live max and fresh max. Every decision after ack observes new mode, exact tier observed or refused before input. | Serialize at a proven earlier hook or replace idle query before submission. Never downgrade max. If running edits bypass the fence, block activation pending engine fix. |
| 2 Timeout ceiling and hook failure | One stub tool with allow rule behind each cron/gateway matcher in the launched CLI. Stall response, first scaled then real 3570/3600 seconds and a larger candidate. Test timeout, throw and invalid output separately with and without the version-gated block option. Require denial, cancellation and zero invocation with protection. Separately hold ordinary callback past 60s and question past 300s. | Keep only proven finite options ≤3570 s (decision 21). If default, unlimited attended wait or fail-closed denial fails, fix hook/runtime before release. No inference from SDK declarations. |
| 3 Pre-ID cancellation and background ownership | Withhold ID on one query waiting for an unlimited question, abort via retained handle, deliver ID late. Repeat with sleeping child and unrelated process. Limit one, verify both ownership forms below, sibling untouched. Admit next start after proved end or explicit operator release. | S1 applies the Stop contract. Without a container apply form (b), accepted by the user (decision 53). Keep the slot until proof or operator `--force`, never guess by session. |
| 4 Replay across upgrades | Capture real v1 log, parser and saved cursor. Interleave hidden and visible appends during attach, kill between syncs, reopen with both clients. Compare visible prefixes, sequences and reconnect count. Include large history, offline open, rollback writes and re-upgrade. | Apply decisions 44–46 and 49 below. Reset unverifiable cursors. Block v2 advertisement until real old parser stays connected. |
| 5 Crash consistency | Tiny append/sync journal plus counting engine subprocess. Kill separately after reservation, invocation, answer claim, settlement and before publication. Restart and redeliver same key. Require ≤1 invocation, no fabricated outcome, visible unknown if proof missing. | Move sync fence earlier, retain tombstones, reconcile on boot. If ambiguous operations can re-enter, stop rollout. |

### E0 handoff by probe

Interim evidence in `research/experiments-codex.md:5–27,165–182` covers 1, 3 and 5 on SDK 0.3.329 with direct spawn and a simulated journal. Apply the failure branches below now. Decisions 43–49 apply `research/experiments-gemini.md:31–131`. The scaled, live and 60 s hook checks passed. The hour holds are pending. Probe 4 confirmed projection with a prototype and exposed four defects. P1 can proceed now. Freeze affected signatures before dependent implementation, repeat failed cases on the merged stack and withhold Z until passed. Unrelated work proceeds.

| Probe | Direct dependency | Replacement if evidence fails |
|---|---|---|
| 1 | S1 | Host fence required, pinned subagent failed. S1 and C1 move the fence before tool entry, discard unsafe idle queries, test rejected and exact tiers. S2 checks the same decision fence. Block activation if running edits escape. |
| 2 | S2, Q0 | Timeout blocked on both tested CLIs. An uncaught throw or invalid output allowed the tool without onFailure. S2 gates block by version. Q0 keeps 60000 proven and 3570000 pending both hour checks. No pre-barrier dependency. Repair denial and unlimited routing before release if defaults fail. Recheck both paths in C1 and V1. If probe 2 removes 3570000, S2 and Q0 also change the literal and default in Preferences and exit and the corresponding hook tests. |
| 3 | S1 | Pre-ID passed, detached child survived. Add owned child supervision inside S1, retain unresolved slots in R4, expose unknown to H1. C1 and V1 must prove pre-ID cancellation and both ownership paths under the accepted rule (decision 53) before enabling. |
| 4 | P1 (evidence available) | A 1,509,327-byte baseline failed after 24 reads. Largest measured event 79,084 bytes. P1 freezes whole-event pages, P2 assembles, R3 and H2 emit. R1 writes two files. R1/R2 sync before publishing. M1 and I2 fix and test offline open. V1 repeats all four defects and both upgrade orders. Block activation on gaps, lost publication or reconnect loops. |
| 5 | R2 | Simulated receipts passed, orphan survived, power loss unproved. R2 syncs intent before launch and submission evidence after input acceptance but before publication and persists refusal fences. R3, R4 and V1 retest every restart boundary including the two lookup orders. No speculative re-entry. |

```ts
type Probe = 1 | 2 | 3 | 4 | 5
type Evidence = { probe: Probe, passed: boolean, trace: readonly string[], largestItemBytes?: number, largestFrameBytes?: number }
type HistoryHead = { requestId: Id, snapshotId: Id, workspaceId: Id, sessionId: Id,
  watermark: Cursor, pages: number, eventCount: number } & (
  | { source: 'baseline', seq: number, ts: number, historyMark: HistoryMark }
  | { source: 'snapshot', live: false, drivenBy?: string }
)
type HistoryPage = HistoryHead & { v: 1, kind: 'history', index: number,
  events: readonly FlatStreamEventUnion[] }
type HistoryLimits = { frameBytes: 1048576, totalBytes: 16777216,
  timeoutMs: 30000, pages: 256, activePerSocket: 2 }
type ClientInbound = { normalBytes: 1048576, authenticatedV1HistoryBytes: 8388608 }
```

**P1 profile 2 history contract (decision 44).** Reuse FlatStreamEventUnion and HistoryMark as in P/frames:17–22,115–133,273–295. HistoryPage is a profile 2 wire frame only. Split baseline and snapshot events at whole-event boundaries. Keep Attach and EventFrame as assembled results. For snapshots send ordered pages before the matching successful attach response with empty wire events and the header below. Resolve once after matching both. For a replayed or live baseline, pages replace that one evt on the wire. Keep the attach request ID bound to the subscription until detach or replacement. Rebuild one worker:baseline with original epoch, seq, ts and historyMark. Snapshot-only sessions use a fresh snapshot epoch and afterSeq 0 without creating a log cursor.

Bind the immutable header to the authenticated socket generation, grant, attach request, session, unique snapshot and captured watermark. Require indexes 0 through pages−1 without gaps or duplicates. Enforce 1 MiB UTF-8 per complete JSON frame including envelope, 16 MiB summed frame bytes per history, 256 pages and two active histories per socket. Allow one empty page only for empty history. Preflight before emitting. Start a non-renewable 30 s timer at first page, respect earlier call deadlines. Validate every event, identity, count and final header. Buffer later records within the budget. Publish atomically and advance the view cursor only after complete validation. On overflow, timeout, replacement, detach, disconnect or mismatch discard the assembly, keep the last applied cursor, report failure and allow fresh attach. A single event too large for a frame fails visibly without clipping or cursor advancement. When a snapshot cannot be sent, the attach request returns an error with code HISTORY_TOO_LARGE or HISTORY_FAILED, which M1 does not retry automatically. When a replayed or live baseline cannot be sent, the worker sends one profile 2 frame `{ v: 1, kind: 'history-error', requestId: Id, sessionId: Id, watermark: Cursor, code: 'TOO_LARGE' | 'FAILED' }` in place of that evt and sends no later evt on that subscription. P1 freezes and exports the frame as HistoryError, R3 emits it (H2 uses the same sender for replay), P2 ends the assembly and reports it, and M1 does not retry it automatically. Test an oversized replayed baseline and an oversized live baseline.

## Boundaries and routing

Paths use the following exact roots. A suffix without an extension in batch tables means `.ts` (including `.service`, `.component` and `.spec`). A leading + marks a proposed file or contract. Resolve `../index` from src/lib to src/index.ts.

- P = `libs/worker-protocol/src/lib/`
- R = `libs/backend/worker-runtime/src/lib/`
- H = `libs/backend/worker-host/src/lib/`
- M = `libs/backend/remote-machines/src/lib/`
- S = `libs/backend/agent-sdk/src/lib/`
- C = `libs/backend/rpc-handlers/src/lib/`
- T = `libs/shared/src/lib/`
- A = `libs/frontend/chat/src/lib/`
- B = `libs/frontend/chat-state/src/lib/`
- F = `libs/frontend/core/src/lib/`
- U = `libs/frontend/chat-ui/src/lib/`
- I = `libs/frontend/machines-ui/src/lib/`
- W = `libs/frontend/chat-streaming/src/lib/`
- Y = `libs/frontend/chat-routing/src/lib/`
- E = `apps/ptah-electron/src/`
- V = `apps/ptah-extension-webview/src/`
- X = `libs/frontend/canvas/src/lib/`
- N = `libs/frontend/notification-center/src/lib/`
- D = `libs/frontend/chat-types/src/lib/`
- L = `libs/backend/remote-access/src/lib/policy/`, K = `libs/backend/cli-engine/src/lib/rpc/`, O = `libs/backend/platform-core/src/`, EE = `apps/ptah-electron-e2e/src/specs/`.

Follow eslint.config.mjs:296–305,330–342,377–410 and each project.json tags. P and T are shared util. Keep P wire schemas separate from T public renderer DTOs (T/types/rpc/rpc-machines.types:1–24 explicitly forbids importing P). M maps between them. R/M/S/C are extension features, H a CLI feature composing R with the engine, E an Electron app. R takes structural ports and never imports H or the renderer. E owns connections, credentials and quit orchestration. V composes Angular. D is a webview util holding pure intent types, B data-access owns tab identity, F core keeps local settings. No B→F, B→A or F→B edge. A, I, N, X, U, W and Y are webview features. Keep I independent of A. Bind I's component-free adapter in the Electron shell using the existing services entry (A/components/templates/electron-shell.component:59–61,808–815). Use public barrels and dependency inversion via D interfaces and shell providers. No token, SSH key, raw engine object or admin transport in renderer. Shared hosts get only local adapters and never render Run on.

**SQLite migration** — none. Leave 0105 free. Extend existing file-backed worker state, session logs, controller machine storage, preferences and tab serialization. Version records explicitly, read old formats, write temp + sync + rename + directory sync for snapshots, append + sync before publishing journal positions. Preserve existing pairing and security stores. Keep durable command metadata outside volatile tab streaming state. Protect worker files like transcripts, redact secrets and avoid persisting prompt copies in receipt indexes.

## Contract freeze

All declarations below are **proposed**. Generate strict schemas and infer matching TS in P. In T restate only public serializable shapes. Verify both directions with fixtures in M. D uses the corresponding public DTOs. Keep existing branded local IDs at local adapter boundaries. JSON IDs below are validated strings, timestamps are worker Unix milliseconds and counters nonnegative safe integers.

### Immutable identity

```ts
type Id = string
type Scope = Readonly<{ workspaceId: Id }>
type Session = Scope & Readonly<{ sessionId: Id }>
type Ref = Scope & Readonly<{ workId: Id, generation: number }>
type Machine = Readonly<{ machineId: Id, workerId: Id, label: string }>
type Location = Machine & Scope & Readonly<{ workspaceLabel: string }>
type Binding =
  | { readonly phase: 'draft' }
  | { readonly phase: 'starting', readonly operationId: Id }
  | { readonly phase: 'unbound', readonly work: Ref }
  | { readonly phase: 'bound', readonly sessionId: Id }
type Target =
  | Readonly<{ kind: 'local', workspaceKey: Id | null, sessionId: Id | null }>
  | Readonly<{ kind: 'choosing', machine: Machine }>
  | Readonly<{ kind: 'remote', location: Location, binding: Binding }>
  | Readonly<{ kind: 'quarantined', reason: string }>
type Owner = Readonly<{ ownerId: Id, revision: number, target: Target }>
type TabOwner = Owner & Readonly<{ tabId: Id }>
type Mode = 'ask' | 'auto-edit' | 'plan' | 'yolo'
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type Wait = Readonly<{ questionMs: number | null, hookMs: number }>
type Picked = Readonly<{ mode: Mode, model: string, effort: Effort | null, catalogRevision: number }>
```

Extend D/chat-types:589–612. Store immutable snapshots, replace atomically by compare-and-swap on ownerId/revision, freeze nested values. Only an unsent or definitively refused draft can replace its destination by explicit selection. Start freezes it through unknown, admission and binding. Bind exactly once from a verified receipt, reject workspace mismatch. Machine registration ID plus pinned worker identity survive address/name changes. Auth grant and socket generation are checked separately on every callback. Same-identity re-pair refreshes authorized refs, never restores revoked access by itself. Use structured tuple keys, no path equality. Session lookup uses (registration, worker, workspace, session); V1 session-only transport must verify unique authorized workspace membership or refuse ambiguity. Focus existing tab across partitions. Extend identity with work generation, request ID, epoch and event IDs for cards, stats, branches of the tool tree and attention. Tab IDs are unique across workspaces. List rows and background owners have their own ownerId and revision. Never select the first active session, infer a target from focus or substitute another tab when an owner disappears.

Keep claudeSessionId local only, null for remote. Persist versioned target, tab ID, display labels, protected draft/revision, choices and outstanding command refs outside cleared runtime bindings (B/tab-persistence:115–165,373–412). Restore remote tabs independently of local folders. Convert only recognized pre-feature local records. Invalid new records are quarantined and readable where safe. No live authority from disk. Disconnect preserves last-known transcript marked stale or an explicit no-cache message. Removal leaves loaded material available to copy and close.

### Worker profile 2

Keep v1 `WorkerMethodParams` and `WorkerMethodResult` (P/methods:379–387). Profile 2 inherits unchanged pair, auth, machine info, workspace/session listings and self-revoke. Replace overlapping session methods with the following map. No v2 session-only Stop. Admin is a separate authenticated local role. These map entries are [params, success]. Use discriminated runtime validation, including nested payloads, with unknown keys rejected.

```ts
type Profile = 1 | 2
type Command = Readonly<{ operationId: Id, controllerId: Id }>
type Turn = Command & Scope & { prompt: string, wait: Wait, settings: Picked }

type Live = { generation: number, revision: number, confirmed: Picked,
  planning: boolean, changedBy: Actor | null }
type Lock = { state: 'free' } | { state: 'held', holder: string }
  | { state: 'unknown' }
type Permission = { decision: 'allow' | 'always' } | { decision: 'deny', reason?: string }
type Answers = Readonly<Record<string, string>>
type Question = { question: string, header: string, multiSelect: boolean,
  options: readonly { label: string, description: string }[] }
type Actor = Readonly<{ mine: boolean, displayName: string }>
type Outcome = { by: Actor, operationId: Id | null,
  source: 'client' | 'engine' | 'operator' | 'rule' | 'system' } & (
  | { kind: 'permission', value: Permission }
  | { kind: 'question', answers: Answers }
  | { kind: 'cancelled' | 'unknown' | 'overflow' | 'expired', reason: string }
)
type Card = Ref & { requestId: Id, deadline: number | null,
  cause: 'hook' | 'legacy' | 'cli' | 'route' | 'question' | null,
  outcome: Outcome | null } & (
  | { kind: 'permission', tool: string, argumentsJson: string, always: boolean }
  | { kind: 'question', questions: readonly Question[], answerable: boolean }
)
type Work = Ref & { sessionId: Id | null, turnId: Id, operationId: Id,
  initiator: Actor | null, origin: 'chat' | 'legacy' | 'operator',
  stopOwnership: 'container' | 'recorded-tree' | 'unconfirmed', revision: number, title: string, live: Live | null, wait: Wait, lock: Lock,
  state: 'starting' | 'running' | 'waiting' | 'background' | 'sleeping'
    | 'stopping' | 'ended' | 'failed' | 'interrupted' | 'unknown',
  cards: readonly Card[], reason: string | null }
type Capacity = { limit: number, used: number, revision: number }
type Catalog = { revision: number, defaultModel: string | null,
  models: readonly { id: string, label: string, efforts: readonly Effort[],
    defaultEffort: Effort | null }[] }
type Failure = { code: 'FULL' | 'PRESSURE' | 'CLOSING' | 'TURN_IN_FLIGHT'
  | 'HELD' | 'LOCK_UNKNOWN' | 'STALE' | 'UNSUPPORTED' | 'NOT_PERMITTED'
  | 'ALREADY_ANSWERED' | 'EXPIRED' | 'NOT_FOUND' | 'INVALID_PARAMS'
  | 'ID_CONFLICT' | 'SETTINGS_REFUSED' | 'STOP_FAILED' | 'STORAGE' | 'HISTORY_TOO_LARGE' | 'HISTORY_FAILED',
  reason: string, capacity?: Capacity }
type Receipt = { operationId: Id } & (
  | { state: 'refused', error: Failure }
  | { state: 'unknown', work: Ref | null }
  | { state: 'accepted' | 'submitted' | 'ended', work: Ref, sessionId: Id | null }
  | { state: 'applied', result: Live | Work | Card | Capacity }
)
type Cursor = { epoch: Id, afterSeq: number }
type Page = { cursor?: Id }
type WorkPage = { epoch: Id, revision: number, items: readonly Work[], next: Id | null }
type Attach = WorkerMethodResult<'session.attach'> & { lock: Lock,
  liveState: Live | null, work: readonly Work[], outcomes: readonly Card[],
  watermark: number, next: Id | null }
type WireAttach = Attach & { history?: Extract<HistoryHead, { source: 'snapshot' }> }
type V2 = {
  'controller.bind': [{ controllerId: Id }, { bound: true }]
  'session.start': [Turn, Receipt]
  'session.continue': [Turn & Session, Receipt]
  'session.attach': [Session & Page & { cursorPosition?: Cursor }, Attach]
  'session.detach': [Session, {}]
  'models.list': [Scope, Catalog]
  'session.mode.set': [Command & { target: Ref | Session, revision: number, mode: Mode }, Receipt]
  'operation.get': [Command & { workspaceId: Id | null }, Receipt]
  'work.list': [Page, WorkPage]
  'work.watch': [{ epoch: Id, revision: number }, WorkPage]
  'work.get': [Ref, Work]
  'work.policy.set': [Command & Ref & { questionMs: number | null }, Receipt]
  'work.stop': [Command & Ref, Receipt]
  'permission.respond': [Command & Ref & { requestId: Id, value: Permission }, Receipt]
  'question.respond': [Command & Ref & { requestId: Id, answers: Answers }, Receipt]
  'capacity.get': [{}, Capacity]
  'capacity.set': [Command & { limit: number }, Receipt]
}
type Admin2 = {
  'admin.work.list': [Page, WorkPage]
  'admin.work.stop': [Command & Ref & { force?: boolean }, Receipt]
  'admin.grants.revoke': [{ tokenId: Id }, { revoked: boolean, remaining: readonly Ref[] }]
}
type Record2 =
  | { type: 'worker:settings.confirmed' | 'worker:planning.changed', payload: Live }
  | { type: 'worker:question.request' | 'worker:question.outcome'
      | 'worker:permission.outcome', payload: Card }
type Push2 = { v: 1, kind: 'ctl' } & (
  | { type: 'work.changed', payload: { epoch: Id, revision: number, ref: Ref } }
  | { type: 'capacity.changed', payload: Capacity }
)
type Result2<K extends keyof V2> =
  | { ok: true, result: V2[K][1] }
  | { ok: false, error: Failure }
```

Empty objects above mean strict empty schemas. Use branded validators for IDs, finite deadlines and safe counters. Reuse P/frames:414–429 evt envelope with Record2 discriminated type/payload plus legacy records. Keep existing permission request and link to authoritative Card through Work. Push2 invalidates state even before session ID. Fetch by ref, apply highest revision, resnapshot filtered pages on gaps, never infer hidden work from a shared counter. Use per-grant watch sequence and machine-wide capacity totals only. Chunk large responses below frame limit, bind opaque page cursors to grant, revision and snapshot. Page complete items within 1 MiB including encoded envelope. Use HistoryPage for baseline and snapshot, WireAttach only at the transport boundary. Refuse oversized single items visibly (preserve draft before admission, keep cursor before oversized history, deny undeliverable tools with recorded reason). No partial tool arguments or silent transcript clipping. Carry worker time in v2 reply metadata `{now:number}` and retain v1 res envelope for unchanged calls. Errors contain safe fixed text, never paths outside grant.

Ref.generation is a durable monotonic admission incarnation allocated once per accepted start or continuation, stable through binding, background, wake and reconnect. A new admission gets a new Ref. Live.generation identifies the retained query incarnation, changes only on replacement and persists across idle. Live.revision is a durable monotonic compare-and-set counter across replacements and binding, also incremented on replacement. Mode uses exact unbound Ref (still resolves after binding if current) or Session and expected Live.revision, including idle. Serialize with binding, refuse stale targets, keep pending cards intact. connectionGeneration is main's per-registration attempt counter. Owner.revision protects tab updates. None is interchangeable.

Persist raw actor keys privately on worker. For every authorized recipient including replay derive Actor.mine from authenticated ownership plus installation binding, sanitize displayName and redact peer operation IDs (null outside own outcome, opaque recipient-scoped correlation alias in peer Work). Never deliver a peer controllerId in work, changes, cards, events, error detail or admin output. Main cross-checks its durable ledger before claiming mine. Pin initiating installation in the v2 connection context after authentication before any snapshots, with the profile-only controller.bind above.

### Typed dispatcher

Use D for the closed input union, A for policy and local adapter, I for remote transport, shell for composition. A remote adapter receives **normalized operations**, never arbitrary local RPC names. State reads publish to an owner-scoped store. The promise reports delivery, separate from worker truth.

```ts
type Denied = 'mentions' | 'commands' | 'attach' | 'pasteImage' | 'drop'
  | 'queue' | 'steer' | 'branch' | 'rewind' | 'rename' | 'pin' | 'delete'
  | 'tags' | 'task' | 'link' | 'changes' | 'git' | 'worktree' | 'mcp'
  | 'agentControl' | 'handoff' | 'messaging' | 'provider' | 'artifacts'
  | 'liveVoice' | 'localProbe' | 'localHistory' | 'localSettings'
type Inputs = {
  choose: Machine | null
  workspace: Scope
  catalog: null
  selectModel: { model: string, effort: Effort | null }
  selectMode: { mode: Mode }
  send: { text: string, draftRevision: number }
  stop: { work: Ref | null }
  permission: { requestId: Id, work: Ref | null, value: Permission }
  question: { requestId: Id, work: Ref | null, answers: Answers }
  list: null
  open: null
  refresh: null
  subscribe: null
  replay: Cursor
  expand: { eventId: Id }
  detach: null
  close: null
  retryConnection: null
  copy: { text: string }
  dictate: { text: string }
  layout: null
} & { [K in Denied]: { localActionId: Id } }
type Op = keyof Inputs
type Intent<K extends Op = Op> = { [P in K]: Readonly<{
  owner: Owner, op: P, input: Inputs[P]
}> }[K]
type Route = 'local' | 'machine' | 'presentation' | 'shell'
type Decision = { allowed: false, reason: string } | { allowed: true, route: Route }
type Delivery = { state: 'done' } | { state: 'blocked' | 'unknown', reason: string }
interface Dispatcher {
  check(intent: Intent): Decision
  dispatch(intent: Intent, signal?: AbortSignal): Promise<Delivery>
}
type Policy = { readonly [K in Op]: (intent: Intent<K>) => Decision }
type StripController<T> = T extends unknown ? Omit<T, 'controllerId'> : never
type PublicMethod = Exclude<keyof V2, 'controller.bind'>
type MachineCall = { [K in PublicMethod]: { method: K, params: StripController<V2[K][0]> } }[PublicMethod]
```

Declare policy with `satisfies Policy`, runtime unknown → blocked. A localActionId references an owner-bound local command constructed lazily after checking policy. No arbitrary callback, dynamic method name or serialized command from remote content. No local action map available for remote owners. Validate payload, current owner snapshot, surface, capability and state before injection, optimistic edits, timers, draft enrichment or transport. Recheck after awaits, including menu, focus and teardown. Missing or stale owner → blocked, late action ignored. Already issued mutations reconcile against their original durable owner even after view disposal. AbortSignal cancels the view subscription only. Null work is allowed only on local actions or explicit v1 current-turn Stop. Remote answers require exact Ref. Permission to save the default is internal to explicit selectMode, never a general settings action. Capacity, policy preferences, removal and quit are separate typed shell actions.

Use a remote branch of normal chat with pure input/output components, signals, computed availability, OnPush and scoped teardown. Do not instantiate local smart children and then hide them with CSS. Preserve local constructors and behavior in the local branch. Centralize list, menu, shortcuts, canvas, inspector, detached views, notification and restore entry guards. Skip local push routing, liveness, paging, budgets and automatic handoff for remote tabs. Local prompts with no route cannot use remote focus. Present remote text through I sanitization and reuse pure transcript grouping. Machine labels on all tab forms and assistant rows. No executable HTML, bidi controls, links, previews, image fetches or local paths, including tools, cards and expanded agent content. Show literal targets, full safe copyable arguments and worker-only usage or “not available”.

Bind voice capture to owner revision. Keep dictation to text, plain paste, explicit copy, theme and layout. Never auto-submit or answer remote cards from a local live voice loop. Block the live agent surface with R4 wording. Finish or isolate local clips on destination change. Keep late words in the original draft, without hidden narration, attachments or queue fallback. A/services/chat-voice/chat-voice-registry.service:439–510 routes to composer, stored send and pending answers. A/services/message-sender.service:868–930,1100–1123,1367–1406 now adds narration at all three sends. Test local voice unchanged and a late clip while remote is focused.

**IPC** — add one strict `machines:chat` registry member for authenticated Electron. Input `ChatIPC`, output discriminated by method with its Result2. Reject supplied controllerId even on nested variants. Main inserts its installation UUID on command-bearing methods only, binds it to the authenticated connection, checks method, sender, grant, profile and current generation, and journals mutation before send. Never proxy admin. Keep v1 list/read/Stop calls on existing routes with policy in main too. Extend existing machines:event/state push unions with generation, profile and validated DTOs. T/types/rpc/rpc-machines.types:49–74,449–455,1093 and T/types/rpc.types:4557 feed C/host-profile/manifest:660–666. Cover E/remote-access/remote-response-secrets.fixtures:1208 and keep remote browser denied. Default save and local wait preferences use separate typed local settings handling, outside machine transport.

### Compatibility and replay

1. Freeze actual 2.1.4 client, worker and parser. Keep frame v=1 and strict hello `{protocol:{min:1,max:2},client:{name,version}}`. Reuse P/version:13–31,47–60 negotiateProtocol. No extra key, feature probe, token rotation, re-pair, command or settings migration. Old worker includes 1 in range check (R/connection:268–275). Updated worker chooses highest intersection, returns that in hello and machine.info and stores per socket. Keep old range until activation. Check selected value, auth, pinned machineId and grant before enabling any new methods. Pairing/discovery stay v1-compatible. Local admin negotiates separately. Clear capabilities on disconnect. Derive update guidance from reported versions, never infer support from version string.
2. 1↔1 unchanged. New app → old worker in chat permits list, snapshot, live, replay and current-session Stop only. Warn Stop affects current turn. Display “Checking <machine>” until verified, then version and “Update Ptah on <machine>” with steps. Mode unknown, controls and answers disabled. Direct users to Machines while available, afterwards to update. Transitional Machines still drives exact v1. Old app → new worker keeps every v1 method, error and nested shape, saved worker mode afresh each turn, 60s permission cap or earlier hook, 300s question read-only to updated watchers. Never send new enum values even on failure. Both new → complete profile through normal chat alone (decision 36). The authenticated initiating profile and admission fix policy for the turn, independent of watchers.

**Asymmetric history limits (49).** Accept up to 8 MiB on the updated app only for authenticated, identity-checked v1 worker:baseline and matching session.attach snapshot results. That is over five times the measured 1,509,327-byte case while bounding a single legacy JSON allocation. All other messages, unauthenticated paths, worker inbound and profile 2 frames stay at 1 MiB. On excess show a size failure with update guidance and stop automatic retry of that failing attach. Never advance the cursor. An updated worker always fits v1 baseline and snapshot output in 1 MiB, including the encoded envelope.

For oversized v1 history H2 projects the newest contiguous suffix of whole renderable messages that fits after reserving notice bytes. Keep the original historyMark, epoch, seq, ts, fromSeq and headSeq. Never edit stored events or invent a log sequence. Prepend one display-only message inside the existing events array with one text_delta saying “Older history is not shown.” Use message_start (assistant), that text_delta (blockIndex 0) and message_complete, source history, stable unique event IDs, shared collision-free messageId and timestamp. P/frames:115–133,148,292–295 and P/methods:172–185 permit this. I/utils/remote-transcript:60–100 needs message_start to render text. If no complete newest message fits, show the notice alone. Apply identically on replay and live delivery. Never send the notice as a separate numbered record. Full history stays on disk and available through profile 2 within its explicit bounds.

3. One ordered canonical session writer, two numbered views. Reuse R/session-event-log:107–169 and R/session-log-writer:73–109. Preserve v1 epoch and 1:1 offsets for old data, persist distinct v2 epoch and frozen projection version. On append build visible offset index with zero or one exact v1 record per entry. e.g. begin, question, mode, text, Always ⇒ v1 1 begin, 2 text, 3 allow. Strip new nested data even in snapshots. P/frames:306–311 expects decision allow/deny and by. Emit one result per sibling, timeoutAt=0 for indefinite permission, use existing turn cleanup on cancellation. No question or settings event in v1. Translate baseline, head, from/after, live, resync and reattach in that view. Preserve visible historical events across baseline refresh.

**R1 durable projection (45).** Keep events/<id>.jsonl in released format and a sibling events-v2/<id>.jsonl outside the legacy scan. Validate IDs and preserve existing session ownership checks. The latter stores every canonical entry, its independent sequence and either null for hidden entries or the exact v1 epoch, sequence and record digest. One per-session writer holds both heads private. Sync new headers and directory entries before use. For visible writes append the complete untrimmed v1 projection at the next contiguous legacy number and sync it first. Then append and sync the full canonical entry with its mapping. Hidden entries append and sync only in canonical. Only then expose heads, acknowledge or publish to either view. R2 must have synced the corresponding durable decision first. Fail the writer on any sync error. Never retry an assigned number with different data.

Before opening subscriptions or appending startup interruption, trim only torn final lines, validate the mapped prefix and import every unmatched complete legacy suffix in order into canonical, syncing before publication. This handles first upgrade, a crash between files, repeated recovery and 2.1.4 writes during rollback. Use the durable legacy head for the next sequence, never the count of canonical records. After validation, datasync both files, so that a surviving legacy or canonical tail is durable before any import, replay or publication, also when nothing is imported. Reconcile richer pending decisions from the durable journal by identity without re-executing or duplicating visible effects. Missing mapped records, conflicting bytes or epoch mismatch must stop recovery visibly, never silently reuse numbers. Preserve both epochs on a verified prefix. Under 2.1.4 itself the released one-second sync window remains outside this guarantee.

4. Under writer barrier capture watermark and subscribe, return consistent snapshot including live settings, pending cards and outcomes. Buffer live above watermark through replay then drain once (H/commands/remote-sessions:364–394, R/fan-out:18–44). Reference-count subscriptions for tabs and background separately. On gap hold bounded events and request one replay. On invalid epoch, truncated published tail, past head or upgrade without trustworthy cursor force baseline/reset with distinct epoch. Dedup by view epoch/seq, card/work revision and event IDs. Reject mismatched inner IDs and corrupt complete records visibly. Sync before publish, truncate only incomplete tails. Compare old and new reducers against uninterrupted traces. Keep old clients connected even when peers receive v2 controls.

## Runtime invariants and failure paths

### Admission, ownership and recovery

- Generic New/Open Chat, including Welcome and no folder, always starts on This PC. Explain “Open a local folder to run on This PC.” Only an explicit named-machine action preselects a remote. List current registrations, disable offline/reconnecting/unpaired/incompatible with reasons and omit removed. On switch preserve visible text and mode, reset workspace/model/effort and generation, reject delayed results. Require an exact current workspace grant at selection and dispatch. Clear stale selection. Never use first workspace. Name incompatible files, images, attached mentions and hidden preamble, block until removed or back locally. Raw `/clear @file` is text. Send the displayed text only.
- One predicate across click, Enter, retry, menu and voice. Validate target, binding, grant, clean draft payload and length. Only draft can start, only bound can continue. Then in R7.5 order check connection, negotiated profile, catch-up, free checked lock, runnable provider, no running work, resolved mode and valid catalog choices. Then capacity. First blocker wins over hints. Starting, awaiting an answer, sleeping and outstanding background work block Continue. Watch-only shows dated snapshot and holder, unknown lock no holder. Refresh, focus, list reload and lost race redo checks. No timer inference. Disable all drive actions on held/unchecked lock. Answer requires current grant, current work/request, lock, catch-up, eligibility and deadline. Capacity never blocks control traffic.
- Extend R/worker-methods:45–85 and R/worker-authorizer:17–35. Resolve authoritative resource graph under current token before reading, subscribing, writing or replaying receipts. Verify workspace equality against actual session index, work and request chain including pre-ID. Check again at commit and delivery, filter listings and watches. Uniform outside-grant error. V1 uses existing authorized session resolution. Never resolve ambiguous IDs by iteration. Scope worker maps, locks, log handles, fan-out subscriptions and engine routing by workspace/session or unique admission tab handle. Where engine indexes only by session UUID require verified unique mapping or explicit refusal on ambiguity. Same-machine concurrent projects get independent workspace resolution, SDK options, histories, cards, rules and delivery, never a mutable global cwd. No settings or mode carry-over to keyboard use.
- Main persists controller installation UUID, original target, operation UUID, protected draft and pending state before transport. Worker scopes receipts by stable worker ID, controller installation UUID and operation UUID independently of token rotation, compares canonical request fingerprint including method and target, rejects ID reuse with different input. Treat controllerId as correlation only. Bind ownership to authenticated submitter and durable main ledger. For re-pair recover readable work by reauthorized ref and verified worker plus original operation, never trust claimed controller alone. A list observer does not acquire ownership. Serialize command claims and retain tombstones through restarts and compaction. Same command returns existing receipt, two deliberate identical prompts have different IDs.
- Under shared admission mutex validate catalog, permission and lock, refuse concurrent send (TURN_IN_FLIGHT), reserve one slot, allocate workId, turnId, generation, unique engine tab handle, cancellation and event routes. Sync journal and expose work.get/list/watch **before** invoking engine. Fail closed on storage error. Keep mutex short, never wait for ID, user input or tool completion inside it. Serialize per-session sends and live changes through a separate ordered executor. Reject enqueue paths. Persist dispatch intent before SDK entry and submitted evidence only after the engine accepts input. Acknowledged reservation alone never clears a draft. Clear only matching draft revision after submission proof. Definite refusal restores choices and editable text with machine and reason. A newer draft always survives.
- Pending on live socket → Starting with no retry. On timeout/drop show “Result unknown. Your draft is saved.” No automatic resend. Read operation.get and work list, plus original session replay for continue. Under the admission mutex, authorize operation.get for that installation and original scope. For an unseen ID sync a terminal refused/NOT_FOUND tombstone before replying. A delayed command with that key, including after restart, must return the refusal before fingerprint comparison. If admission won, return its durable receipt. A fenced refusal unlocks manual Send and restores the draft for either start or continue. A lost lookup, stale connection, unauthorized query, null or failed sync leaves the result unknown. Never retry input automatically. For unknown start show machine list and explicit “Start again may create a second session” with a fresh operation and separate tracking of original. No matching by title, prompt, current tab or path. Only matched success on same operation/worker/workspace/work generation with real ID promotes the original tab. An accepted unbound start supports answer and Stop by Ref even after app restart, **never Continue**. Pre-ID events spool with work, replay once on binding. If route cannot be maintained cancel via retained engine handle and record failure. Reachable unbound work has no artificial timeout. Tombstone terminal starts, cancel pending cards, reject late answers, ignore late binding for promotion, clean up late owned resources and release lock/slot exactly once. Keep ended unbound tabs permanently non-sendable, clear background status and offer Start a new chat in a fresh tab.
- On worker restart recover journal before accepting connections, reconcile with session log and actual processes. Do not equate log interruption with process death. Fence old generations, run recovery under the Stop contract before first admission. Unknown work stays visible and holds its own slot until proved ended or explicitly force-released by the operator. Block the same session while unresolved, admit unrelated work within capacity. Mark proven ends interrupted, cancel only still-open cards, preserve durable decisions and idempotently repair missing projected events by work/request revision. Never replay an SDK call or answer claim lacking proof. Show unknown if crash separates effect and record. Resume uses a new generation after confirmed end and explicit send. App crash, SSH loss and detach stop nothing. Reconnect shows last contact, next retry, last-known warning, replay/gap progress and summary. Dismissal never enables Send. Identity mismatch requires explicit pairing. Removed machine never autoattaches.
- One worker-wide allocator for all grants, profiles and workspaces. Count starting and active turns, including waiting turns, once. Preserve work ownership through post-turn sleeping/background activity even when a confirmed turn has released its slot. An admitted background wake always runs. Count it once even above limit, release once at the matching end. Only new starts and sends are refused when used ≥ limit. Default 4, saved atomic value overrides CLI at restart. Accept whole integers 1–1024 only, no truncation. Any paired PC can change it with shared-impact text. Show pending/refused and confirmed used/limit and revision to all, no foreign detail. Lowering stops nothing. Distinguish FULL with setting link from shutdown and connection pressure. Preserve independent Stop/answer path (R/connection:49–59,218–228).
- Fixed protections per task:455–465. Refuse over 200,000 characters before send with draft intact. Enforce 64 sockets, 64 outstanding requests per socket and the existing worker inbound frame bound and the client-only history exception in decision 49. Immediately deny and record/announce overflow beyond 100 waiting requests per unbound start. Retain CLI 600s, genuinely unroutable 60s, finite hook limit and legacy times below.

### Settings and prompts

Reuse S/helpers/session-lifecycle/permission-mode-map:22–30. Ask and Full Auto both use interactive default, distinguished by the session permission resolver. Auto-edit uses acceptEdits, Plan uses plan. Preserve the exact local names, warnings, exceptions and no extra confirmation. Full Auto still asks for scheduled mutations, questions and leaving plan mode. Ask keeps safe, background and allowed-rule exceptions. Never enforce saved ceiling. Machines text reads “Not a limit. Each chat chooses its own mode.” A paired token can run ordinary tools as worker user in Full Auto even when worker saves Ask. Document this explicitly.

- Seed new/nonlive resumed chat from this PC's effective local default (off or absent ⇒ Ask, even with saved yolo). Snapshot via shell state. For a live open use worker-confirmed mode. A user's nonlive choice saves immediately and travels with next send. For live idle or busy, track requested operation separately from last confirmed generation/revision. Show pending, refused or unknown. Lost reply blocks Send until reconciled. **Confirmation occurs on the worker** after the SDK acknowledges the exact mapping, the session resolver and edit/child decision paths switch together under the tool decision fence, and the worker syncs the revision before release and publication. No tool before start/resume confirmation. Do not use optimistic write at S/helpers/session-lifecycle/session-control.service:798. Preserve running tools and pending cards. Serialize conflicting clients. Ignore stale revisions, converge on latest state, show Claude planning separately.
- Save this PC’s default once only for a still-current explicit choice with matching command receipt (including authoritative reconciliation). Never from passive events, plan entry/exit, open, replay or another client. Save failure is separate from applied live mode. Reuse config:autopilot-toggle with explicit sessionId: null (T/types/rpc/rpc-config.types:51–65, C/handlers/config-rpc.handlers:452–485,589–592). Never omit sessionId or pass a remote UUID. Bypass optimistic session changes in F/services/autopilot-state.service:285–307. No worker preference writes. Every mode-less v1 turn rereads worker effective default, even following Full Auto. Before LAST indicate the worker-saved mode for the legacy Machines surface only.
- Reuse workspace-scoped model resolution in C/handlers/config-rpc.handlers:845–920, T/types/ai-provider.types:195–207 tiers. Return worker login's actual catalog/default and supported effort per model. Loading, empty, error/retry, stale and no-effort are distinct. Resolve defaults to named values and send them explicitly. Null effort only for no tiers, omit SDK effort and show none. Revalidate revision before each start, idle change on next turn, continue and resume. Confirm actual model and tier per turn. Replace remote best-effort path (C/chat/session/live-turn-settings:18–53) with strict pre-submit apply. No max→xhigh coercion (session-control.service:868–898), stale alias, silent queue or prior value. On partial failure rollback and verify or discard unsafe query, refuse before input, keep draft. Neither machine saves model/effort.
- One wait preference for local and remote questions (300000 ms default, positive or null), one finite hook preference (3570000 ms candidate default pending the one-hour holds, shorter proven times only). Initiator snapshots policy at send. Update next question per active initiating work on worker confirmation. Pending separately per offline worker, reconcile last desired policy on reconnect while work still matches. Never move an existing deadline. Legacy permission min(60000 ms, earlier deadline), question 300000 ms with engine outcome only. Updated normal permissions unlimited for profile 2 chat. Compute earliest applicable worker deadline at hook/request entry, accounting for routing time. Cron mutation and gateway MCP must deny before hook expires, explain finite maximum. Unrelated MCP retains ordinary semantics. Replace both worker deadline rewrites and local question timer. Use worker time for countdown. At zero card and bell disable actions and say “Waiting for <machine> to confirm”. Never expire by controller clock.
- Register with engine and durable work registry before delivery. One serialized settlement for answer, sibling rule, engine expiry, stop or operator interruption. Persist claim before resolver, record actual result with source, winning operation and actor before broadcast. Distinguish client, other client, engine recommendation (first option per question), timeout denial, cancellation, late, already answered, outside grant and unknown. No offline answer queue. Always uses session-scoped rule (provisional work scope transfers on binding), resolves eligible pending siblings once and excludes plan exit, questions and cron as locally. Support full arguments, denial reason/local empty fallback and multi-step typed answers. Keep pending and outcomes through replay. Background attention counts every waiting card, exact focus even for duplicate tools, plus completion and failure for every path.

### Stop, close, removal and quit

Capture immutable (machine, workspace, workId, generation) at presentation for Stop from list, tab, dialog, removal and retry. Conditional stop under owner lock includes associated children, sleeping tasks and outstanding work. Apply the Engine and administration ownership rule before acknowledging end. Show the worker's stopOwnership on the affected work. Warn that an unrecorded detached program or one started after the last record before a worker crash may survive recorded-tree Stop. For form (b) show the accepted limit (decision 53). Show unconfirmed ownership and retain the slot on unknown. Already ended, successor, refused and unknown are separate results. Keep tab on failure, Try again reuses the original ref with a fresh command only after reconciliation, or Keep it running. Never silently remove after failure. V1 Stop explicitly targets current turn.

Only chat-origin work issued here, including persisted background and pending sends, belongs in close/quit decisions. Protect dirty drafts independently on every exit. Idle, watch-only and other-client work never trigger stop prompts. Announce continuing work. Independent Ask/Stop/Keep settings for close and quit default Ask. Remember only a committed choice, report remembered outcome and settings location. Cancel/Escape/dismiss changes nothing. Keep detaches the view, retains subscriptions and mode. Derive list badges and footer from current outstanding work, never sticky flags. Rescan authorized worker lists at launch, including pre-ID. Unknown, offline and catching-up close allows Leave or Cancel only, even under remembered Stop. Never queue a Stop.

On Linux and Windows synchronously prevent the last primary window close before destruction (E/windows/main-window:103). Join the same single-flight decision for window X, tray, menu, relaunch and app.quit. Defer app.relaunch itself until commit. The window-all-closed fallback must re-enter through a restored window if undecided. Use native dialog backed by the durable main ledger if renderer unavailable. Recover a visible window on cancel, failure or Stay. Never strand the process without a window or drop drafts on an ordinary quit. OS forced session end, kill and crash preserve durable drafts and stop nothing remotely. Intercept E/main:378–420 before reentrant quit, Sentry retry and E/activation/shutdown:683–698. Freeze new admissions, gather exact grouped refs and drafts across windows, skip remote prompt at zero. Show may-still-run rows, reconcile individual outcomes before any local teardown. Partial failures offer Retry, Stay open, Quit anyway. Resume quit once through a guarded continuation. Forced exit does no remote cleanup. Removal independently names owned work, Stop/Leave/Cancel and unknown state. Permit offline local deletion. End credential use immediately, distinguish skipped, lost, local-only and confirmed revocation from tunnel cleanup. Retain guidance even after last machine. Worker invalidates access and closes token connections immediately on revoke, reports remaining work to operator, leaves admitted work and prompts intact. Extend local admin list/stop to every work generation including pre-ID and zero remaining pairings. Preserve existing grants revoke and unrelated grants.

H1 proposes `ptah-worker work list` and `ptah-worker work stop --workspace <id> --work <id> --generation <n> [--force]`. Include IDs, pending prompts and background ownership in local operator output. Revoke lists remaining work even with no paired PCs. R3 provides a separate bounded OS-local admin channel restricted to the worker account with the existing admin proof, no pairing or client role. R4 owns its lifecycle, H2 wires it and H1 uses it for local administration. Keep old admin handshakes compatible on the original listener. Exercise operator list and exact Stop with all 64 remote connections occupied and a refused 65th. Never bypass remote caps. Only the local operator may force-release unresolved work. Persist interrupted and release once, without claiming termination.

## Source anchors and merge barrier

Read sets below are inclusive on the current worktree. Each batch reads its named groups, its dependency contracts and corresponding requirement rows. Before editing after merges, locate these same behaviors again, record shifted ranges in the lane handoff and rerun focused fixtures. No blind patch against the research baseline.

- **G1** P/version:13–60, methods:32–58,115–125,147–196,298–387, frames:34–70,306–311,414–448,501–545, client/worker-client:354–373,441–475. R/connection:49–59,218–296, worker-methods:45–85, worker-authorizer:17–35, worker-session-index:4–34. Current index is one workspace per bare ID.
- **G2** R/session-event-log:107–169, session-log-writer:73–109, transcript:138–162, fan-out:18–44, worker-service:75–97,169–196. H/commands/remote-sessions:352–394,493–506. P/client/session-event-reducer:300–315,349–362,458–466. M/machine-connection:671–705.
- **G3** R/paths:5–27, session-driver:264–279,305–404,442–448,494–520,539–614, worker-server:7–11,27–42,65–72. H/dispatch:151–167, commands/remote-sessions:48–57,282–294,397–436,513–566,603–651, commands/serve:238–295. H/commands/admin-client:17–55, admin-handlers:135–143, grants:6–14. R/worker-service:75–97.
- **G4** S/helpers/session-lifecycle/{session-registry.service:78–101,150–156,384–415, session-query-executor.service:1856–1897, permission-mode-map:22–30, session-control.service:510–530,770–812,836–913, session-stream-pump.service:229–248,674–706}. C/chat/session/{chat-session.service:2082–2083,2708–2775,3237–3314, live-turn-settings:18–53,68–90}. T/types/rpc/rpc-chat.types:123–141,220–229. C/handlers/config-rpc.handlers:100–101,150–173,452–507,589–592,845–920.
- **G5** S/sdk-permission-handler:187–190,830–996,1392–1406,1464–1503,1640–1725,1757–1772, helpers/sdk-query-options-builder:1718–1749, permission/{ask-user-question.service:16–29,74–115,196–262,284–298, cron-approval-gate:23–28,72–74,111–134, gateway-approval-gate:92–125,137–182}. R/pending-permissions:30–55,176–202, event-capture:23–36. T/types/permission.types:216–260.
- **G6** M/machine-connection:274–282,420–446, machines-rpc.handlers:184–185,240–301, machines-service:1661–1706,1782–1783. T/types/rpc/rpc-machines.types:1–24,49–74,437–455,1090–1093, T/types/rpc.types:4557, C/host-profile/manifest:660–666. I/../services:1–29, services/{machines-api:39–144, machines-feed:40–70,101–113,158–168, machines-store:425–452,1664–1705,1843–1928}.
- **G7** D/chat-types:589–623, B/tab-manager.service:616–692,1532–1599,3327–3348,3401–3448,3551–3591, tab-persistence:115–165,373–412, tab-workspace-partition.service:535–690. A/services/{closed-tab-session-ender.service:53–82, chat.store:371–412, chat-store/session-loader.service:1183–1227,1268–1277, chat-store/session-liveness-reconciler.service:112–134, chat-store/history-paging.service:72–95}.
- **G8** A/services/{message-sender.service:623–654,868–930,1100–1123,1367–1406, chat-voice/chat-voice-registry.service:111–164,221–244,439–510, chat-message-handler.service:622–731,932–992}, A/components/{molecules/chat-input/chat-input.component:814–842,1217–1225,1315–1325, templates/chat-view.component:284–300,1878–1906,1981–2023}. Y/stream-router.service:343–375,489–569. research/local-call-inventory:59–447,448–534,619–629 as coverage checklist, current literal index below.
- **G9** I/services/{session-event-reducer:17–36,201–234,323–389,420–442, transcript-events:35–105,137–166, transcript-event-validators:154–226}, I/utils/{remote-transcript:54–112,163–185, remote-markdown:24–55, display-text:1–60}. A/components/templates/chat-view.component.html:244–276. U/molecules/{permissions/permission-request-card.component:185–201, question-card.component:1–100, chat-input/autopilot-popover.component:95–131,272–280}. F/services/autopilot-state.service:148–157,285–307. T/types/rpc/rpc-config.types:51–65. A/components/molecules/chat-input/{model-selector.component:30–120, effort-selector.component:20–89}.
- **G10** A/components/templates/{electron-shell.component:59–61,258–365,461–510,808–815, electron-welcome.component:52–53,128–144}, A/components/organisms/previous-sessions/previous-sessions-modal.component:58–80, A/services/session-list/session-list-view.store:1–100. X/canvas-rail/{canvas-rail-card.component:178–220, canvas-focus-area.component:1–100}. N/notification-center.component:10–64, notification-center.store:1–110. A/settings/advanced-settings.component:300–380, components/molecules/confirmation-dialog.component:1–130. E/main:378–420, activation/shutdown:374–375,683–698,976–998.
- **G11** I/components/machines-view/{machines-view.component:28–60,100–105, machine-overview.component:56–80,239–304, machine-security.component:130–139, machine-approvals.component:1–100, machines-page-header.component:28–48}. In parity-inventory:5–13 aliases read list:344–370,436–470, view:100–119,442–450,498–530, pane:67–89,179–188, transcript:91–160, composer:145–203, approval:151–192,254–268. Read inventory:18–143 and design-rereview-1:7–74. R/capabilities/worker-capabilities:7–50, libs/backend/worker-host/docs/worker.md:36–79,107–112.
- **G12** L/remote-capability-registry:46,211,260–274,484–496,702, remote-capability-registry.spec:95–108, remote-rpc-gate.spec:284–290. K/rpc-surface.spec:106–135,259–267. C/host-profile/manifest:272–276,660–666, handlers/settings-rpc.handlers:271–293. O/file-settings-keys:99–115,598–602. M/machines-rpc.handlers:162–185. T/../index:19. E/remote-access/remote-response-secrets.fixtures:1208.
- **G13** E/windows/main-window:95–113, main:378–420,519–523, services/tray/tray.service:336–348, services/platform/electron-platform-commands:38–49, ipc/ipc-bridge:493–525,559–565,600–645, di/phase-4-handlers:289–306. B/confirmation-dialog.service:21–60,99–105. EE/task-340-session-list-phantoms.spec:1–10.
- **G14** B/../index:11–70, D/../index:1–3, S/../index:239–240, S/di/register:1239–1257, M/../index:1–6. R/worker-service:49–55,98–105,203–204. H/commands/status:26–63. P/client/worker-client:41–62, client/session-event-reducer:53–61, methods:23–30, frames:17–41. M/machine-connection.integration.spec:18. .gitignore:239.
- **G15** A/services/{change-set/change-set.store:357–369,session-git-stats/session-git-stats.store:199–205,279–282,artifact.store:51–59,chat-attention-source.service:299–306,433}, X/canvas-rail/canvas-inspector-dock.component:60–67, F/services/attention.types:20–26, U/molecules/compact-session/compact-rail-card.component:558–592, A/components/{templates/chat-view.component.html:71–92,251–276,molecules/tool-execution/tool-call-item.component:118}, I/utils/machine-banners:12–25.

**Merge barrier J** — inspected `git diff origin/main...` for feat/pi-chat-harness, origin/feat/new-project-flow-core (wizard) and fix/child-follows-parent-permission. Resolve against actual merged heads. Pi adds provider resolution, stream queue conditions, explicit-answer handling, scoped plan callbacks, approval text, effort availability, handoff lineage and agent routing. Preserve these, refuse unsupported native providers, bypass provider queue and local handoff for remote chat. Wizard adds page-question suppression and project-page composer/canvas focus routing. Remote chat must never enter that page registry or hidden question path. Child fix changes limited-child and plan handoff tool policy. Inherit the confirmed parent resolver with those exceptions intact. Recheck all affected files including S/permission/exit-plan-mode.service, W/permission-handler.service and X/canvas-detail/canvas-lane-view.component. Run E0 SDK cases again on merged code. J requires all three merges before edits to existing shared SDK, chat state, canvas, settings, registry or permission paths. Decisions 35–36 allow additive isolated contract work first. T/../index also overlaps an incoming branch, so defer its export to T1.

## Shared implementation contracts

Each excerpt below is proposed TypeScript. Names stand for local structural types within their owning library. Export through public entry points only. Read the immutable identity, wire and dispatcher blocks with all excerpts. Use the same vocabulary in tests. Keep screen projections free of protocol dependencies.

### Engine and administration

```ts
type Admission = { ref: Ref, containerName: string, tabId: Id, sessionId: Id | null, wait: Wait,
  profile: Profile, settings: Picked | null }
type Answer = Permission | { answers: Answers }
type Respondent = { operationId: Id, actorKey: Id, displayName: string }
type EngineItem = Card | Live
  | { kind: 'processes', records: readonly { pid: number, startedAt: number }[] }
  | { kind: 'ownership', form: 'systemd' | 'windows-job' | 'tree' }
  | { kind: 'session', sessionId: Id }
  | { kind: 'background', outstanding: number }
  | { kind: 'wake', cycle: number }
  | { kind: 'turn-ended', cycle: number, reason: string, outstanding: number }
  | { kind: 'ended', reason: string }
type Emit = (item: EngineItem) => Promise<void>
interface EngineHandle {
  ready: Promise<Live>
  submit(text: string): Promise<void>
  change(mode: Mode, operationId: Id): Promise<Live>
  answer(requestId: Id, value: Answer, by: Respondent): Promise<Card>
  setQuestionWait(ms: number | null): Promise<void>
  stop(): Promise<'ended' | 'unknown'>
}
type RecoveryOwner = Pick<Admission, 'ref' | 'containerName'> & {
  form: Extract<EngineItem, { kind: 'ownership' }>['form'] | null
  records: Extract<EngineItem, { kind: 'processes' }>['records']
}
interface EnginePort {
  recover(owner: RecoveryOwner): Promise<'ended' | 'unknown'>
  prepare(input: Admission, emit: Emit): EngineHandle
}
type AdminAddress = { transport: 'local', path: string }
type EndpointExtension = { admin?: AdminAddress }
type Fence = (key: Command & { workspaceId: Id | null }) => Promise<Receipt>
```

R4 owns R/engine-admission, S1 owns the engine equivalent S/remote-admission before S2. S1/S2 use plain factories passed explicitly, no injectable service or DI tokens. C1 checks structural assignability in H. Return the handle synchronously and register cancellation before starting. Serialize events per Ref. Emit before delivering cards or releasing work, block submission until ready. Work-local actorKey never leaves worker. Derive mine at projection. Record the source of implicit settlements too. Ref is captured by Emit. Begin cycle zero on reservation. A turn-ended snapshot releases that cycle once, keeping the handle while outstanding includes sleeping children. Count each newer wake once without admission or queue, even above limit. An ended signal confirms the applicable ownership proof below, closes the last counted cycle if necessary and tombstones the Ref. Keep idle live settings/control by Session independently. Late events cannot reopen ended work. Stop is idempotent and unknown retains ownership.

Before launch, persist the container name derived from work ID and generation. Process ownership has two forms. (a) Container: on Linux with a user systemd manager, a `systemd-run --user --scope` unit of that name; on Windows, the existing kill-on-close job object of the spawner (unnamed, so the death of the worker ends it). Stop and recovery prove the container empty. For the systemd scope, check the scope. For the Windows job there is no query: the proof is a `closeJob` without error, or for recovery a persisted `windows-job` form and the death of the old worker. A close error yields `unknown`. No native change. (b) No container (macOS, Linux without a user manager, or a failed job assignment): record PID and start time of the CLI and every descendant before any signal and at each tool result, and persist the records through the journal. Stop ends each recorded process and returns `ended` when all are proved ended. It returns `unknown` only when a recorded process did not end or cannot be checked, or when no record exists after a crash. A PID without a matching start time never establishes ownership. A program that detached itself before it was recorded, or one started after the last record before a worker crash, can survive form (b). The user accepted form (b) at Gate 2 (decision 53). A missing record or an unverifiable process still returns `unknown`. Persist form and cumulative records per Ref before acknowledging internal events. Never send PIDs or start times to peers. Map proved container assignment to `container`, accepted form (b) to `recorded-tree`, otherwise `unconfirmed`. Missing ownership proof yields `unknown`. Operator force-release fences the Ref and frees its slot once without proving end. An unsynced process record is unverifiable. Signal anyway and return unknown.

Publish optional admin in worker-owned endpoint.json atomically with host, port, pid and machineId after both listeners bind. Validate the private socket path or named pipe against the worker home/user and current endpoint, restrict permissions, authenticate separately. Never put the proof or token in the record. Clean up both on exit. Legacy absence keeps old admin functions and reports unsupported for new commands. No remote socket fallback for new admin methods.

### Controller, leases and views

```ts
type ChatIPC = { machineId: Id, workerId: Id, connectionGeneration: number } & (
  | { call: Extract<MachineCall, { method: 'session.attach' | 'session.detach' }>,
      view: { ownerId: Id, leaseId: Id } }
  | { call: Exclude<MachineCall, { method: 'session.attach' | 'session.detach' }> }
)
type ChatReply = { [K in PublicMethod]: { method: K, response: Result2<K> } }[PublicMethod]
type LeaseOwner = Readonly<{ webContentsId: number, document: number, ownerId: Id }>
type Lease = Readonly<{ key: Location & Session, owner: LeaseOwner, leaseId: Id }>
interface Leases {
  acquire(key: Location & Session, owner: LeaseOwner): Promise<Lease>
  release(lease: Lease): void
  dropDocument(webContentsId: number, document: number): void
}
type Blocker = 'connection' | 'profile' | 'catchup' | 'lock' | 'provider'
  | 'busy' | 'mode' | 'catalog' | 'capacity'
type Banner = { state: 'checking' | 'offline' | 'reconnecting' | 'syncing' | 'ready'
  | 'repair' | 'changed' | 'older' | 'incompatible' | 'removed' | 'held'
  | 'unchecked' | 'full' | 'starting' | 'unknown' | 'ended-no-id',
  reason: string, primary: Blocker | null, holder?: string, lastContact?: number,
  retryAt?: number, replayed?: number, capacity?: Capacity }
type Compose = { owner: TabOwner, text: string, draftRevision: number,
  confirmed: Live | null, chosen: Picked | null, requested: Mode | null,
  modeState: 'stable' | 'pending' | 'refused' | 'unknown', send: Decision }
type RenderRow = { eventId: Id, kind: string, safeText: string }
type ChatSurface = { composer: Compose, rows: readonly RenderRow[],
  cards: readonly Card[], banner: Banner }
type Bind<T> = { remote?: T, intent: (value: Intent) => void }
type RemoteAttention = Ref & Machine & { requestId: Id | null, sessionId: Id | null }
type CapacityAction = { machine: Machine, limit: number, confirmedRevision: number }
```

A3/A5 expose optional remote signal inputs and typed outputs (Bind denotes the values across the boundary). A4 owns template wiring. Resolve grants in stores, never from labels. I adapter uses only the D projection and injected transport until M2 connects T. Main derives sender/document from trusted IPC. Attach and detach also carry a validated view envelope outside MachineCall with ownerId and leaseId. Allocate an opaque lease ID before attach, bind it to sender, document and target. Releasing an old lease cannot detach a reopened view. Maintain a distinct main-owned subscription for background work.

### Preferences and exit

```ts
type ExitDefault = 'ask' | 'stop' | 'keep'
type Preferences = {
  'remoteSessions.onClose': ExitDefault
  'remoteSessions.onQuit': ExitDefault
  'chat.questionWaitMs': number | null
  'chat.approvalHookWaitMs': 60000 | 3570000 // second literal pending both long holds
}
type WaitConfig = { desired?: Wait, revision: number }
type WaitAck = { confirmed: Wait, revision: number }
type ExitItem = Readonly<{ location: Location, title: string, work: Ref | null,
  operationId: Id, uncertain: boolean }>
type DraftRef = { tabId: Id, revision: number, dirty: boolean }
type ExitChoice = { choice: 'cancel' } | { choice: 'stop' | 'keep', remember: boolean }
type RemovalDecision = 'stop' | 'leave' | 'cancel'
type StopResult = { item: ExitItem, status: 'ended' | 'already-ended' | 'refused' | 'unknown' }
type RemoteExit = { kind: 'close' | 'quit', items: readonly ExitItem[],
  drafts: readonly DraftRef[], preference: ExitDefault }
type QuitRequest = { id: Id, revision: number, snapshot: RemoteExit,
  results: readonly StopResult[] }
type QuitReply = { id: Id, revision: number, draftsProtected: boolean,
  result: ExitChoice | 'retry' | 'stay' | 'quit-anyway' }
type RemoteExitPush = { type: 'remoteExit:request', payload: QuitRequest }
interface RemoteExitBridge {
  reply(value: QuitReply): Promise<void>
  mirrorDraft(value: DraftRef & { text: string }): Promise<void>
}
type ExitWindow = Window & { ptahRemoteExit?: RemoteExitBridge }
interface ShellActions {
  repair(machine: Machine): Promise<Delivery>
  openCapacity(machine: Machine): Promise<Delivery>
  restartWarned(owner: TabOwner, operationId: Id): Promise<Delivery>
  decide(snapshot: RemoteExit): Promise<ExitChoice>
  remove(machine: Machine, items: readonly ExitItem[]): Promise<RemovalDecision>
  capacity(action: CapacityAction): Promise<Receipt>
  quit(request: QuitRequest): Promise<QuitReply>
}
```

Persist all four named keys in the app's file settings. Defaults ask, ask, 300000 and provisionally 3570000 pending both long holds. Validate enum, positive safe integer milliseconds or null for questions, and only the two finite hook values above after proof for both hooks. Probe 2 validated 60000 ms. Do not offer or default to the longer value before proof. Limit question timer chunks internally for long durations, preserve the actual deadline. Use settings:set for close/quit. Route both waits through config:chat-waits, atomically persist validated desired pair with revision before confirming local policy. Reject generic writes for these two and remote browser writes for all four. Read onQuit from main's file settings even with a dead renderer. Use trusted main IPC with request ID, sender, current document and snapshot revision. Retry operates only on original unresolved refs. Never accept a renderer-provided replacement list. Null work permits reconciliation, never a guessed stop. Main to renderer: `to-renderer` messages of type `remoteExit:request` (`QuitRequest`). Renderer to main: preload bridge `ptahRemoteExit.reply(QuitReply)` and `ptahRemoteExit.mirrorDraft(DraftRef & { text: string })`, which resolves after main has saved the draft. `ipc-bridge` applies the sender policy to both. No RPC method is added.

## Delivery batches

**Verification shorthand is part of each row.** Use CLAUDE.md:63–89. For every implementation batch run `npx eslint <expanded surviving changed TS files>` and `npx tsc --noEmit --project <project>/tsconfig.lib.json` per touched library (E uses tsconfig.app.json). **Jest** in each row means `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <expanded spec paths>`, grouped by project, on every Jest .spec in that row's writes plus any listed extra. Project = root before /src. No project-wide tests. Format changed files with Prettier. One heavy check at a time after edits to that project stop. Coordinator handles scoped integration, template checks and PR CI. UI rows also require the Electron matrix before readiness. No lane builds. No package without user request. EE is Playwright, assigned to the coordinator only for the named scenario. Exclude its files from library tsc and Jest. No heavy check runs while either lane edits the same project.

Each row below gives ID, suggested CLI lane, required skills, dependencies, exact writes, read groups, contract excerpt, goal and observable acceptance. **Cdx** = Codex, **Gem** = Gemini. **TS** = strict TypeScript + Jest expertise, **SDK** adds engine/permission concurrency, **Wire** adds transport and durable storage, **Desk** adds Electron lifecycle, **UI** adds both available skills ui-ux-designer and angular-frontend-patterns. Prefix applies to every brace member. New paths are proposed even where + omitted. Keep new contracts additive and optional at old composition points. Production profile remains 1 and remote chat entry absent until activation. Test profile 2 only by injecting the complete fixture composition. Each merge must compile on its own, including old literal registries and host fakes. Do not widen an exhaustive v1 union while its consumers still require v1. Each handoff includes its named G ranges, the TypeScript definitions referenced by its excerpt and the corresponding requirement and proof rows. Each verification list expands with the commands above. Names in code excerpts are proposed unless specifically cited as existing.

### Schedule and validation windows

**38 batches including E0 and LAST**. There are 37 implementation batches, with 13 in PR 1, 7 in PR 2, 16 in PR 3 and one in PR 4. E0 is disposable evidence. J and the real gate are milestones. Q0 absorbs Q3. C0 and M0 extract early contracts and renderer adapter work from T1/D1 and M2. A1b and A9 own effects and state UI respectively.

**Critical path by wave depth** assuming timely probe results and the stated merge barriers runs E0.4 → P1 → P2/R1/R2 → R3 → R4 → H1/H2 → J → S1 → S2 → C1 → PR 2 completion → A1/A2 → A1b → A3/A5 → A4 → A9 → A8 → Z → real gate → LAST → A2 validation and short B. Before J the longest actual chain is P1 → P2, R1 or R2 → R3 → R4 → H1/H2. Shorter prerequisites in PR 2 are T1 → M2 and D1 → B1 followed by the PR barrier, with the SDK chain determining PR 2 completion. Q0 must finish before Q1 and A4. Probe 5 gates R2, 1 and 3 gate S1, 2 gates S2 and Q0, with no pre-barrier dependency. A delayed result may change elapsed criticality. No timing estimates implied.

Within a wave the listed batches are file-disjoint. Codex and Gemini may work side by side. Queue same-lane work in listed order. Separate worktrees per concurrent batch. **Every wave ends with an edit freeze**, then run the checks of its batches serially in listed order, including shared projects. No project checks while another lane edits that project. Check each isolated merge and then the combined head before the next wave. Reopen a failed wave before editing. Reserve shared write paths in the order below. Additional paths from an audit or upstream drift require an updated overlap check first.

| Wave | Parallel-ready work | Gate |
|---|---|---|
| 1 | P1 ∥ I1 | E0 in progress, I1 independent |
| 2 | P2 ∥ R1 ∥ R2 ∥ C0 | Prior wave and listed inputs |
| 3 | R3 ∥ M1 ∥ M0 | Prior wave and listed inputs |
| 4 | R4 ∥ I2 | Prior wave and listed inputs |
| 5 | H1 ∥ H2 | Prior wave and listed inputs |
| 6 | T1 ∥ D1 ∥ S1 | J and PR 1 |
| 7 | B1 ∥ M2 ∥ S2 | Prior wave and listed inputs |
| 8 | C1 | Prior wave and listed inputs |
| 9 | Q0 ∥ A1 ∥ A2 ∥ V1 | PR 2 through C1 |
| 10 | A1b | Prior wave and listed inputs |
| 11 | A3 ∥ A5 ∥ A6 ∥ A7 ∥ Q1 | Prior wave and listed inputs |
| 12 | A4 ∥ Q2 ∥ I3 | Prior wave and listed inputs |
| 13 | A9 | Prior wave and listed inputs |
| 14 | A8 | Prior wave and listed inputs |
| 15 | Z | All probe and PC evidence |
| 16 | LAST | Real A1/B/C/E/D and move tests |

After brace expansion, 276 distinct implementation paths including LAST, 43 with multiple writers, zero simultaneous write collisions. Count excludes E0 scratch and PR description text.

| Ordered writers | Shared files |
|---|---|
| I1 → I2 | I/services/session-event-reducer.ts |
| P2 → Z | P/version.ts |
| R2 → R4 | R/../index.ts |
| M1 → Z | M/machine-connection.ts |
| M0 → M2 | I/services/remote-chat-adapter.ts, I/services/remote-chat-adapter.spec.ts |
| I2 → LAST | I/../services.ts, I/services/machines-store.ts, I/services/machines-store.spec.ts |
| I2 → M2 → LAST | I/services/machines-api.ts |
| H2 → C1 | H/commands/remote-sessions.ts |
| H2 → C1 → Z | H/commands/serve.ts |
| H2 → V1 | H/commands/profile-matrix.spec.ts |
| T1 → Q0 | T/types/rpc.types.ts, E/remote-access/remote-response-secrets.fixtures.ts, L/remote-capability-registry.ts, L/remote-capability-registry.spec.ts, K/rpc-surface.spec.ts |
| T1 → M2 → LAST | M/machines-rpc.handlers.ts |
| T1 → LAST | M/machines-rpc.handlers.spec.ts |
| T1 → M2 | M/chat-ipc.ts |
| S1 → S2 → Q0 | S/../index.ts |
| B1 → Q1 | B/tab-manager.service.ts |
| M2 → Q2 | M/machines-service.ts, E/ipc/ipc-bridge.ts |
| S2 → Q0 | S/permission/ask-user-question.service.ts |
| C1 → Q0 | C/chat/session/chat-session.service.ts, C/handlers/config-rpc.handlers.ts |
| Q0 → Q1 | A/settings/advanced-settings.component.ts, A/settings/remote-preferences.ts |
| A1 → A8 | A/services/chat-dispatcher.ts |
| A1 → LAST | A/services/chat-policy.ts |
| A1 → A1b | A/services/remote-call-manifest.ts |
| Q1 → Q2 | A/services/remote-exit.ts |
| Q1 → I3 → LAST | I/components/machines-view/machine-overview.component.ts |
| A4 → A9 | A/components/templates/chat-view.component.ts, A/components/templates/chat-view.component.html |
| I3 → LAST | I/components/machines-view/machines-view.component.ts, I/components/machines-view/machines-view.component.spec.ts |
| A8 → Z → LAST | A/components/templates/electron-shell.component.ts, A/components/templates/remote-shell.spec.ts |
| A8 → LAST | A/services/remote-parity.spec.ts |
| Z → LAST | libs/backend/worker-host/docs/worker.md |

### P1 · Codex · Wire · wave 1

**Needs** E0.4. **Read** G1,G14. P/frames:17–22,115–148,273–295,414–445, P/methods:166–185, research/experiments-gemini.md:69–131.

**Write** `P/{+chat-profile,+chat-profile.spec,+chat-frames,+chat-frames.spec,../index}, P/testing/v2.1.4/{+sources.json,+log.json,+cursor.json,+checksums.json,+reader.cjs,+frozen.spec}`

```ts
type Decode = <K extends keyof V2>(method: K, data: unknown) => V2[K][0]
type Fixture = { tag: 'electron-v2.1.4', sha256: Record<string,string>, cursor: Cursor }
type HistoryError = { v: 1, kind: 'history-error', requestId: Id, sessionId: Id, watermark: Cursor, code: 'TOO_LARGE' | 'FAILED' }
type HistoryWire = HistoryPage | HistoryError | WireAttach
```

Freeze V2, Admin2, Record2, Push2 and strict nested requests, replies and errors. Reject extra fields, wrong profile, unknown modes and a `hookMs` that is not a positive safe integer of at most 3570000; S2 and Q0 own the list of offered values (probe 2). Export HistoryHead, HistoryPage, HistoryError, HistoryLimits, ClientInbound and WireAttach from chat-frames. Freeze exact bounds, indices and header matching in the profile 2 history contract. Validate whole events with FlatStreamEventSchema. Test a single oversized event and wrong profile. Commit a hermetic fixture bundle containing the released client and reducer, frames, errors, methods, pairing-code and version sources from electron-v2.1.4 (annotated tag object 640c96bb0f, commit d9fb6240df), preserving relative imports. Store exact file bytes by path in sources.json. At authoring time sanitize .ptah/tmp/2589/frozen-v1.json into the tracked log.json and cursor.json. Pin independent checksums. CI reads only the tracked bundle. The test-only harness loads these sources in memory with installed TS and runtime dependencies, never the current P parser. Run checksum and old strict hello tests from a clean checkout without git, tag fetch or .ptah/tmp. Share evidence through tracked data files, no deep imports of P internals. The extra files freeze one coherent release. reader.cjs reads fixture bytes and test input via stdin or fixture path, writes validated results to stdout. R1, H2, V1 and Z invoke that test driver with Node from the repo root. Validate force only on admin.work.stop. Reject it on public work.stop.

**Verify** ESLint and tsc per project, focused Jest on P/chat-profile.spec.ts, P/chat-frames.spec.ts, P/testing/v2.1.4/frozen.spec.ts.

### I1 · Gemini · UI · wave 1

**Needs** none. **Read** G6,G9,G11.

**Write** `I/services/{session-event-reducer,transcript-events,transcript-event-validators,session-event-reducer.spec,+remote-projection.spec}, I/utils/{remote-transcript,remote-transcript.spec}`

```ts
type Project = (owner: Owner, event: unknown) => readonly RenderRow[]
```

Pure safe transcript projection with per-owner state, unchanged legacy view. Compare replayed tools, subagents, usage and hostile text. Use private structural inputs until C0, pure projection only. Keep text and safe targets, reject hostile markup and never fetch paths or URLs.

**Verify** ESLint and tsc per project, focused Jest on I/services/session-event-reducer.spec.ts, I/services/remote-projection.spec.ts, I/utils/remote-transcript.spec.ts. Include the Electron visual gate at integration.

### P2 · Gemini · Wire · wave 2

**Needs** P1. **Read** G1,G2. P/client/worker-client:433–465, P/frames:273–295,414–451, research/experiments-gemini.md:90–106.

**Write** `P/{version,client/worker-client,client/worker-client.spec,client/session-event-reducer,+client/profile-replay.spec}`

```ts
type Negotiate = (range: { min: number, max: number }) => Profile | null
type ReadPage = (session: Session, cursor: Cursor) => Promise<Attach>
type InboundScope = { generation: number, authenticated: boolean, profile: Profile }
```

Opt-in Profile and scoped parser. Validate ranges, frame bounds, old failures, pending and gap recovery. Keep default range 1..1. Select the highest intersection. Bind parser to socket and view epoch. After v2 authentication allow controller.bind before watch, never send it to v1. Implement bounded HistoryPage assembly before callbacks and cursor updates per P1. Test detach, missing/duplicate pages, timeout, mixed socket, stale grant, header swap, budget overflow, HistoryError and queued live events. Add an optional per-socket authenticated v1 history opt-in, off by default. At worker-client:441 check UTF-8 bytes before parsing. For opted-in v1 only permit up to 8 MiB then validate that any frame above 1 MiB is a baseline for an attached session or a snapshot for a pending attach ID. Refuse other large frames, clear opt-in on close. Test exact boundaries. No change to worker ingress.

**Verify** ESLint and tsc per project, focused Jest on P/client/worker-client.spec.ts, P/client/profile-replay.spec.ts.

### R1 · Codex · Wire · wave 2

**Needs** P1. **Read** G2,G14. R/session-event-log:97–178, session-log-writer:73–114, research/experiments-gemini.md:75–114.

**Write** `R/{session-event-log,session-log-writer,transcript,fan-out,+legacy-projection,session-event-log.spec,+legacy-projection.spec}`

```ts
type FitLegacy = (events: readonly FlatStreamEventUnion[], encodedBytes: (items: readonly FlatStreamEventUnion[]) => number) => readonly FlatStreamEventUnion[] // R/fan-out, H2 imports it
type Projection = { canonical: Cursor, legacy: Cursor, visible: boolean }
type LegacyLink = { epoch: string, seq: number, digest: string } | null
```

Canonical C→L index, epoch, watermark and sync. Frozen old parser accepts live and every suffix including hidden tail and restart. Implement R1 durable projection (45) in legacy-projection using the existing events directory to derive its sibling. No dependency on R2 paths or journal types. Sync visible v1 file first, canonical second, then publish to both views. Hidden entries sync canonical alone. Replace the one-second delay. Import unmatched legacy suffix before interruption handling. Test failure at every append and sync, repeated recovery, late legacy-only writes and same-epoch non-reuse. Recover torn tails and invalidate unverifiable cursors. Compare P1 tracked trace and saved cursor in R, submit actual projected output to the frozen reader via H2 integration. SessionFanOut.subscribe accepts an optional per-subscriber fitting callback with the FitLegacy signature, declared in R/fan-out. Apply it only to that subscriber's buffered and live baselines, never to stored records or profile 2 subscribers. H2 passes it for v1 sockets and applies it to log.replay output. Test one v1 and one profile 2 subscriber on the same publish.

**Verify** ESLint and tsc per project, focused Jest on R/session-event-log.spec.ts, R/legacy-projection.spec.ts.

### R2 · Gemini · Wire · wave 2

**Needs** P1,E0.5. **Read** G2,G3. Also read research/experiments-codex.md:96–182.

**Write** `R/{paths,+work-journal,+work-journal.spec,+turn-capacity,+turn-capacity.spec,+work-registry,+work-registry.spec,../index}`

```ts
type Journal = { lookupOrFence: Fence, claim: (key: Command, fingerprint: string, scope: Scope | null) => Promise<Receipt> }
type OwnerRecord = { ref: Ref, containerName: string, form: 'systemd' | 'windows-job' | 'tree' | null,
  records: readonly { pid: number, startedAt: number }[] }
type CycleKey = Ref & { cycle: number }
```

Persist receipts, command fingerprint, Ref and shared Capacity. Under one mutex sync refused/NOT_FOUND on unseen authorized lookup. Reject late admission before fingerprint matching. Check lookup-first and claim-first with restart between, competing claims and sync failure. Count starts and wakes once per cycle, wake runs above limit. Lower stops nothing. Test 1–1024 whole values, default 4, saved override and no prompt in metadata. Sync reservation before replying. Sync launch intent with deterministic container name before prepare, submission record after the engine accepted the input; a crash between intent and that record yields `unknown`. Sync answer claim before resolver release, settlement before publication. Test torn records between each step, including the launch-to-PID gap. Reconcile uncertain submissions without re-execution. Sync ownership form and cumulative PID/start-time records by Ref. Atomically journal forced interruption and single slot release, including across duplicate commands and restart. R2 owns OwnerRecord in work-journal, structurally matching R4's later RecoveryOwner. For both views await journal sync before routing durable changes to R1. Publish only after both required file syncs via an injected async writer callback. In this wave test with a delayed fake, including sync rejection. R4 wires the actual writer.

**Verify** ESLint and tsc per project, focused Jest on R/work-journal.spec.ts, R/turn-capacity.spec.ts, R/work-registry.spec.ts.

### C0 · Codex · TS · wave 2

**Needs** P1. **Read** G1,G6–G9,G14.

**Write** `T/types/rpc/{+remote-chat.types,+remote-chat.types.spec}, D/{+chat-target,+chat-intent,+chat-intent.spec,../index}`

```ts
type SendIntent = Intent<'send'>
type RemoteUI = { surface: ChatSurface, dispatch: Dispatcher, shell: ShellActions }
```

Freeze immutable Target, Intent, policy, view and shell contracts in D with collision-free named exports. Restate public ChatIPC and response DTOs in T without P imports. Compile standalone equality and strict shape fixtures. Leave T root export and registry to T1 and TabState to D1. D has no dependency on unpublished T types. I consumes D only, via the existing chat-types alias.

**Verify** ESLint and tsc per project, focused Jest on T/types/rpc/remote-chat.types.spec.ts, D/chat-intent.spec.ts.

### R3 · Codex · Wire · wave 3

**Needs** P2,R1,R2. **Read** G1,G3,G14.

**Write** `R/{connection,worker-methods,worker-authorizer,worker-session-index,+profile-dispatch,+profile-dispatch.spec,worker-session-index.spec,worker-server,+admin-listener.spec}`

```ts
type Dispatch = <K extends keyof V2>(method: K, params: V2[K][0]) => Promise<Result2<K>>
type AdminListener = { address: AdminAddress, close(): Promise<void> }
type SendHistory = (head: HistoryHead, events: readonly FlatStreamEventUnion[]) => Promise<void>
```

Negotiate per socket, bind controller once after auth, filter by verified grant and resource lineage on entry, commit and projection. Derive mine and redact other IDs. Exercise both operation.get races across restart on distinct sockets, unauthorized fences, ambiguity and revoke. Enforce 64 sockets and 64 concurrent requests per connection, reject 65 separately from FULL. Add restricted admin listener returning address for R4. Test non-admin rejection and operator access at saturation. Provide the opt-in profile 2 history sender for H2. Preflight P1 limits, split at event boundaries, bind to socket, grant, request and watermark, serialize ordered emission and reject stale subscriptions. Refuse oversize before any partial delivery, with an attach error for a snapshot and HistoryError for a baseline. After either failure the sender rejects, so that its caller can stop the subscription. Test with injected snapshots and with an injected oversized baseline. Expose a typed internal sender to R4. Leave worker receive limits unchanged. Keep listener and dispatch atomic. Reject force on every paired route and pass the optional boolean only through authenticated admin.work.stop.

**Verify** ESLint and tsc per project, focused Jest on R/profile-dispatch.spec.ts, R/worker-session-index.spec.ts, R/admin-listener.spec.ts.

### M1 · Gemini · Wire · wave 3

**Needs** P2. **Read** G1,G6,G14. M/machine-connection:183–225,285–300,337–353,407–455,631–707, M/machines-service:216–262, research/experiments-gemini.md:92–106.

**Write** `M/{machine-connection,machine-connection.regressions.spec,+chat-connection,+controller-receipts,+chat-connection.spec,+controller-receipts.spec}, M/../index`

```ts
type ControllerLedger = { installation: Id, record: (location: Location, command: Command, draft: DraftRef) => Promise<void> }
type ViewProgress = { generation: number, attached: boolean, applied: Cursor | null, received: Cursor | null }
```

Pin verified identity per attempt, persist Command before send, reference-count attach. Reject changed worker, delayed socket and duplicate sends. No IPC exposure yet. Export connection and ledger from M/../index. Bind installation at profile 2 auth, keep protected draft separately. Test interrupted write and worker replacement. Never let a caller choose installation. Fix machine-connection:341 for both profiles. Serialize automatic and explicit attach per owner generation. Separate transport high-water from contiguous view-applied progress. While detached never promote or deduplicate against received-only progress. Start explicit replay at the view cursor or zero, fence earlier attempts and buffer arrivals through the complete snapshot. Do not use Math.max with a detached cursor at 701. Test offline open, overlapping auto-attach, out-of-order frames and stale callbacks in chat-connection.spec. At :203 use an 8 MiB ws construction ceiling only for the paired SSH data path, with a 1 MiB pre-auth guard on the incoming SSH stream before ws buffering (bound bytes between handshake steps, disable compression, fail closed). Keep pairing and discovery at 1 MiB. Enable the P2 larger acceptance only after :433–441 verifies auth, grant and worker identity for v1. Reset on every attempt. Bound oversize failures including ws close 1009, show an error and suppress replay loops. Treat HistoryError the same way, no automatic retry. No private ws mutation. For profile 2 accept only P2’s completely validated and assembled history before advancing applied progress. Update the S7 case in machine-connection.regressions.spec: expect the 8 MiB ceiling on the paired data path, and prove that the pre-auth guard rejects more than 1 MiB and that compression is off.

**Verify** ESLint and tsc per project, focused Jest on M/chat-connection.spec.ts, M/controller-receipts.spec.ts, M/machine-connection.regressions.spec.ts, M/machine-connection.spec.ts.

### M0 · Codex · UI · wave 3

**Needs** C0,I1. **Read** G6,G9,G14.

**Write** `I/services/{+remote-chat-adapter,+remote-chat-adapter.spec}`

```ts
type UITransport = (owner: Owner, intent: Intent) => Promise<Delivery>
```

Extract M2 renderer adapter early. Inject transport function with blocked default, accept only normalized D intents. Key state by immutable owner plus worker workspace and generation, reject stale events. Verify mocked delivery and failed grant, no RPC registration or production import of unpublished T.

**Verify** ESLint and tsc per project, focused Jest on I/services/remote-chat-adapter.spec.ts. Include the Electron visual gate at integration.

### R4 · Codex · Wire · wave 4

**Needs** R1,R2,R3. **Read** G1–G3,G14. Also read research/experiments-codex.md:96–182.

**Write** `R/{session-driver,worker-service,event-capture,pending-permissions,+engine-admission,+admission.spec,../index}`

```ts
type Runtime = { engine?: EnginePort, emitFor: (ref: Ref) => Emit, endpoint: EndpointExtension }
```

Implement Engine and administration contract in R/engine-admission. Publish validated admin address in endpoint.json, await both listeners. Reserve and sync before prepare, wait for ready then submit once. Route answer, wait, mode, ID and end by Ref. Test live pre-ID and idle changes, cancellation before ready, late ID, no queue, child stop failure, duplicate wakes, release on proved end or operator force only, restart with uncertain children. Keep optional port absent in legacy production. At boot use EnginePort.recover for each durable unresolved intent with the journaled ownership form, name and records. Run recovery before the first admission. A predecessor that stays `unknown` keeps its own slot and stays listed for operator Stop. It does not block other admissions while capacity is free. Refuse a new turn on that same session. Keep operator inspection and stop available for unknown ownership. Apply both ownership forms in the EnginePort contract. Persist ownership and processes events internally before acknowledging them. For an exact unknown Ref still lacking proof after Stop, authenticated operator force returns an applied receipt with interrupted Work. Fence late signals and release once. Test duplicate force and stale generation. Connect R2 decision sync and R1 durable projection to both views. Never expose staged heads. Export R3 history delivery through R/../index for H2.

**Verify** ESLint and tsc per project, focused Jest on R/admission.spec.ts.

### I2 · Gemini · UI · wave 4

**Needs** I1,M0,M1. **Read** G6,G9,G14. M/machine-connection:337–353,631–705, research/experiments-gemini.md:105–106.

**Write** `I/{../services,services/machines-store,services/machines-store.spec,services/+remote-work-store,services/+remote-work-store.spec,services/session-event-reducer,services/machines-api}`

```ts
type WorkView = { pages: readonly WorkPage[], leases: readonly Lease[], confirmed: Live | null }
```

Publish component-free adapter via I/../services. Reconcile pages by snapshot epoch and revision, catch up before enabling, release tab leases independently of main background work. Test same IDs on two projects, stale events and reopening. No new Machines session view. In machines-store.spec open while offline, append records during detached automatic attach, reconnect and deliver an explicit attach from zero. Use a fake feed matching M1. Verify every record appears once, cursor contiguous through head without manual Refresh. Include delayed completion, detach and a replacement view.

**Verify** ESLint and tsc per project, focused Jest on I/services/machines-store.spec.ts, I/services/remote-work-store.spec.ts. Include the Electron visual gate at integration.

### H1 · Gemini · Wire · wave 5

**Needs** P1,R4. **Read** G1,G3,G14.

**Write** `H/{dispatch,commands/admin-client,commands/admin-handlers,commands/grants,+commands/work,+commands/work.spec,commands/admin-client.spec}, H/commands/status`

```ts
type Operator = <K extends keyof Admin2>(method: K, input: Admin2[K][0]) => Promise<Admin2[K][1]>
```

Local Admin2 list/stop/revoke, old reply unchanged. Verify orphan enumeration at connection capacity, non-admin denial and remaining report. Extend runningEndpoint to validate and preserve optional admin path, use existing proof. Implement work list and work stop with workspace, work and generation, include remaining work on grants revoke. Test old records and forged endpoint refusal. If the end of an `unknown` work cannot be proved, the operator can release its slot with an explicit `--force`; record it as `interrupted`, never as `ended`. Send force only on explicit local request. Test stale Ref, wrong role, idempotent release and the interrupted result.

**Verify** ESLint and tsc per project, focused Jest on H/commands/work.spec.ts, H/commands/admin-client.spec.ts.

### H2 · Codex · Wire · wave 5

**Needs** R1,R3,R4. **Read** G1–G3,G14. Also read research/experiments-codex.md:96–182. P/frames:115–148,292–295, P/methods:172–185, I/utils/remote-transcript:60–100, research/experiments-gemini.md:90–114.

**Write** `H/{commands/remote-sessions,commands/serve,+commands/work-watch,commands/remote-sessions.spec,+commands/profile-matrix.spec}`

```ts
type Watch = (since: { epoch: Id, revision: number }) => Promise<WorkPage>
type Launch = { port?: EnginePort, admin?: AdminAddress }
import type { FitLegacy } from '@ptah-extension/worker-runtime' // declared by R1
```

Bind complete optional runtime, work.watch and v1 projection. Compare paired mixed clients and two workspaces, no exposure before engine installed. Use P1 tracked corpus. Wire private admin lifecycle and proof. At pre-ID pending request 101 deny and record overflow immediately, keep first 100 reachable. Test v1 current Stop and protected replay, hidden tail, wake after sleep and whole-event HistoryPage bounds. Provide captured immutable snapshots and baselines to R3 with subscription request and watermark. When the sender rejects for a replayed or live baseline, unsubscribe before any further send, do not flush buffered frames, and keep the peer open. In remote-sessions.spec test an oversized replayed baseline and an oversized live baseline: one history-error and no later evt. Use the decision 49 v1 projection at every outbound baseline and snapshot path including live fan-out. Test 1 MiB inclusive, over by one byte, escaped UTF-8, notice-only, original mark and unchanged cursor with the frozen reader. Await R4 recovery before admitting turns. Verify both ownership forms after a worker crash, unknown on incomplete proof, same-session refusal with other capacity still usable and refusal before input on unverified tier. Supply test doubles until C1.

**Verify** ESLint and tsc per project, focused Jest on H/commands/remote-sessions.spec.ts, H/commands/profile-matrix.spec.ts.

### T1 · Codex · TS · wave 6

**Needs** C0,M1, J. **Read** G1,G5,G6,G12.

**Write** `T/{../index,types/rpc.types,types/rpc/rpc-machines.types}, M/{machines-rpc.handlers,machines-rpc.handlers.spec,+chat-ipc}, E/remote-access/remote-response-secrets.fixtures, L/{remote-capability-registry,remote-capability-registry.spec}, K/rpc-surface.spec`

```ts
type MachineRegistry = { 'machines:chat': [ChatIPC, ChatReply] }
type MachinePolicy = { 'machines:chat': 'host-only' }
```

Register machines:chat in names, schema, dispatch and RpcMethodName together. Export T DTO. Set 'machines:chat': HOST_ONLY. CLI excludes it. Reject supplied controllerId and controller.bind, unknown profiles, malformed DTO and secrets. Unbound implementation returns unavailable. Verify manifest and browser denial with extra C/host-profile/manifest.spec and L/remote-rpc-gate.spec. Exhaustive registries and fixtures merge atomically.

**Verify** ESLint and tsc per project, focused Jest on M/machines-rpc.handlers.spec.ts, L/remote-capability-registry.spec.ts, K/rpc-surface.spec.ts.

### D1 · Gemini · TS · wave 6

**Needs** C0, J. **Read** G7,G8,G14.

**Write** `D/chat-types, B/{+tab-owner,+tab-owner.spec,../index}`

```ts
interface TabExtension { target?: Target }
type ResolveOwner = (tabId: Id) => TabOwner | null
```

Add optional target to TabState for existing literal callers. Export B/tab-owner from B/../index. Migrate only known local records, null or malformed new identities fail closed. Assert old construction and immutable revision compare-and-swap.

**Verify** ESLint and tsc per project, focused Jest on B/tab-owner.spec.ts.

### S1 · Codex · SDK · wave 6

**Needs** R4,E0.1,E0.3, J. **Read** G3–G5,G14. Also read research/experiments-codex.md:29–119,165–182, S/helpers/{off-thread-process-spawner:1–14,off-thread-process-spawner-source:109–114,311–320,child-exit-proof:3–20}.

**Write** `S/{+remote-admission,+remote-admission.spec,../index}, S/helpers/session-lifecycle/{session-registry.service,session-query-executor.service,session-stream-pump.service,session-control.service,+remote-settings.spec}, S/helpers/{off-thread-process-spawner,off-thread-process-spawner-source,off-thread-process-spawner.spec}, S/helpers/session-lifecycle/{+process-ownership,+process-ownership.spec}`

```ts
type SettingsProbe = { getSettings(): Promise<unknown> }
type QueryFence = Pick<EngineHandle, 'ready' | 'change' | 'submit' | 'stop'>
```

Implement and export engine equivalent of full Engine and administration types in S/remote-admission as plain factories. Provide injected settlement callbacks for S2, refuse incomplete wiring. Fix the optimistic assignment at session-control.service:798 for local and remote sessions (decision 40): commit the level only after the SDK acknowledgment, behind the edit fence, and keep the previous level on rejection. Keep all other local behavior. Add a local rejected-setter test. Exercise rejected edits, precise tier, pre-ID stop and late resolution, child wake/end and no queue or redelivery. Apply probe 1/3 failure branches. Implement hooks in remote-admission with fixture callbacks for S2. Hold Edit, Write, NotebookEdit and subagent edits at PreToolUse. Drain released edits through callback, PostToolUse or PostToolUseFailure before the setter. Refuse on timeout. Release after ack and resolver commit, or restore confirmed policy on rejection. Send max unchanged. Structurally guard the undeclared getSettings method and validate applied.effort after start or change and before input. Refuse missing or mismatched evidence. Implement the two ownership forms of the Engine and administration contract in process-ownership. Record and sync the tree before interrupt, refresh and sync before abort, then prove termination. If a record cannot be synced, still interrupt and abort, then return `unknown`. Test a rejected sync. Emit ownership and processes events at assignment and each tool result. Form (b) is accepted (decision 53). Repeat probes 1 and 3 with the actual off-thread spawner after J, and repeat with real hooks after S2.

**Verify** ESLint and tsc per project, focused Jest on S/remote-admission.spec.ts, S/helpers/session-lifecycle/remote-settings.spec.ts, S/helpers/off-thread-process-spawner.spec.ts, S/helpers/session-lifecycle/process-ownership.spec.ts.

### B1 · Gemini · TS · wave 7

**Needs** D1, J. **Read** G7,G14.

**Write** `B/{tab-manager.service,tab-persistence,tab-workspace-partition.service,tab-manager.persistence.spec,+remote-owner.spec}, A/services/{composer-draft.store,closed-tab-session-ender.service,closed-tab-session-ender.service.spec}`

```ts
type Replace = (expected: TabOwner, target: Target) => TabOwner | null
```

TabOwner revision, background partition and draft recovery. Remote close routes via injected port or refuses, zero local abort or tab-closed notice. Preserve local-only session ID invariant and protected drafts across workspace switch and restart. Test disposal and re-pair on same worker. No implicit focus or fallback.

**Verify** ESLint and tsc per project, focused Jest on B/tab-manager.persistence.spec.ts, B/remote-owner.spec.ts, A/services/closed-tab-session-ender.service.spec.ts.

### M2 · Codex · Wire · wave 7

**Needs** M1,T1,I2, J. **Read** G2,G6,G12–G14. M/machines-service:216–262.

**Write** `M/{machines-service,machines-rpc.handlers,chat-ipc,+chat-ipc.spec}, E/{di/phase-4-handlers,ipc/ipc-bridge}, I/services/{machines-api,machines-feed,remote-chat-adapter,remote-chat-adapter.spec}`

```ts
type Invoke = (sender: LeaseOwner, input: ChatIPC) => Promise<ChatReply>
type SessionLeases = Pick<Leases, 'acquire' | 'release' | 'dropDocument'>
```

E/di/phase-4-handlers supplies private installation UUID and ledger path to MachinesService. Validate main frame and document, supply controllerId, enforce current worker/profile/grant. Bridge scoped pushes. Acquire per owner and document, release exact lease on close and all document leases on navigation, reload, crash or destroy. Last release detaches only that session subscription, never background or work. Test stale release after reopen, direct v1 drive refusal on profile 2, forged ID, DTO parity and unexpected push. Keep composition dormant. Extra L/remote-rpc-gate.spec. Keep verifyWorkerHost:227 at 1 MiB. It sends hello only and closes without authenticating. Test rejection of a large hello in chat-ipc.spec.

**Verify** ESLint and tsc per project, focused Jest on M/chat-ipc.spec.ts, I/services/remote-chat-adapter.spec.ts.

### S2 · Gemini · SDK · wave 7

**Needs** S1,E0.2, J. **Read** G4,G5,G14. Also read S/helpers/sdk-query-options-builder:1820–1835,1885–1892 and research/experiments-codex.md:29–95,165–182. S/permission/{gateway-approval-gate:17–38,cron-approval-gate:8–28}, S/helpers/sdk-query-options-builder:1731–1749, research/experiments-gemini.md:31–67.

**Write** `S/{sdk-permission-handler,helpers/sdk-query-options-builder}, S/permission/{ask-user-question.service,cron-approval-gate,gateway-approval-gate,exit-plan-mode.service,+prompt-settlement,+prompt-settlement.spec}, S/../index`

```ts
type PromptPort = Pick<EngineHandle, 'answer' | 'setQuestionWait'>
type Settle = (ref: Ref, card: Card, emit: Emit) => Promise<Card>
type GateFailure = { onFailure: 'block' } | { onFailure?: never }
type GateSupport = (resolvedCliVersion: string | null) => GateFailure
```

Use S1 types, export plain prompt settlement via S/../index. Serialize answer, expiry, sibling Always, stop and child decisions. Register before delivery and return actual settled Card. Preserve pending clocks across policy updates. Test CLI 600s, genuinely unroutable 60s, cron and gateway hook 3570s and 60s, earlier route deadline, unlimited regular waits, inherited policy and Pi/wizard separation. Before query startup check the actual selected CLI version, bundled or external. Add onFailure: 'block' to the two approval hook matchers only for verified support (2.1.329 and 2.1.355 tested, no inferred minimum). Omit for unknown or unsupported versions to avoid startup failure. A test reads claudeCodeVersion from the installed SDK package and fails when that bundled version is not in the verified list. Resolve the bundled version when no external executable is selected. Log one warning when the option is omitted. Preserve catch-and-deny, validate callback output and deny malformed responses explicitly. Correct timeout comments in gateway-approval-gate and cron-approval-gate. Tested CLI timeouts block, uncaught throws or invalid output can allow execution without the option. Keep Ptah's earlier deadline and 30 s margin beneath the 3600 s CLI limit. In prompt-settlement.spec test both versions, unsupported and unknown, allow-rule timeout, throw, invalid output, cancellation and exactly one invocation on allow. Keep 3570000 pending the real holds. Barrel and handlers must land together. Wire S1 hooks. PreToolUse returns ask on edits under confirmed Ask even for subagents pinned to acceptEdits. Test explicit allow and deny rules, Plan callback denial, Full Auto, in-flight changes and pinned children against the merged builder. Repeat probe 1.

**Verify** ESLint and tsc per project, focused Jest on S/permission/prompt-settlement.spec.ts.

### C1 · Codex · SDK · wave 8

**Needs** S1,S2,H1,H2, J. **Read** G3–G5,G14. Also read research/experiments-codex.md:96–182.

**Write** `C/chat/session/{chat-session.service,live-turn-settings,+strict-worker-turn.spec}, H/commands/{serve,remote-sessions,+engine-port,+engine-port.spec}, C/handlers/config-rpc.handlers`

```ts
type ComposeEngine = (prepare: EnginePort['prepare'], recover: EnginePort['recover']) => EnginePort
type Models = (scope: Scope) => Promise<Catalog>
```

Implement H adapter against R4 and S1/S2 public types. Thread answer, next-question update, stop and ordered EngineItem events to exact work. Enforce real catalog, exact SDK effort, rollback or refuse before input. Profile 2 requires explicit Picked, v1 rereads worker default every turn. Test all modes, idle, pre-ID and sleeping controls, sibling settlement and legacy transition from Full Auto. Keep injectable opt-in only. Require S1 applied.effort evidence and both ownership forms. Pass journaled form and process records into recovery. Unknown blocks the affected session and holds its slot, leaving spare capacity available to others. Repeat both approval gates through the actual adapter with selected CLI version detection, allow rule, exceptions, invalid output, timeout and successful approval. Check invocation counts.

**Verify** ESLint and tsc per project, focused Jest on C/chat/session/strict-worker-turn.spec.ts, H/commands/engine-port.spec.ts.

### Q0 · Codex · SDK + UI · wave 9

**Needs** C1,T1,M2,E0.2, J. **Read** G4–G6,G10,G12,G14, O/file-settings-manager:295–347, C/handlers/config-rpc.handlers.spec:420–434.

**Write** `T/types/{rpc.types,rpc/rpc-config.types,rpc/rpc-chat.types}, C/{handlers/config-rpc.handlers,handlers/config-rpc.handlers.spec,handlers/settings-rpc.handlers,handlers/+config-wait.spec,host-profile/manifest,host-profile/manifest.spec,chat/session/chat-session.service,chat/session/+chat-waits.spec}, S/{../index,permission/+local-wait-policy,permission/ask-user-question.service,permission/+wait-policy.spec}, E/remote-access/remote-response-secrets.fixtures, L/{remote-capability-registry,remote-capability-registry.spec}, K/rpc-surface.spec, O/{file-settings-keys,file-settings-keys.spec}, A/settings/{advanced-settings.component,advanced-settings.component.spec,+remote-preferences}`

```ts
type WaitRPC = { 'config:chat-waits': [WaitConfig, WaitAck] }
type WaitPolicy = { 'config:chat-waits': 'host-only' }
type ApplyWait = (work: Ref, ms: number | null) => Promise<Receipt>
```

Merged waits batch. Own all four Preferences keys and defaults per Preferences and exit. Use PtahFileSettingsManager.setMany for paired wait values, serialize revisions per host instance, query current revision after restart. Add 'config:chat-waits': HOST_ONLY with ConfigRpcHandlers.METHODS, CLI serves local config (manifest config has no requirements), assert served and browser denied. Extra L/remote-rpc-gate.spec. Register exhaustively in one change. Export plain S local policy. Load before first turn, pass optional typed turn waits, update next local question and send work.policy.set per active initiating Ref, pending offline until confirmed. Preserve current deadlines, reject stale policy. Verify defaults, 60s/3570s hook margins, unlimited questions, unsupported values, save failures and fresh main read of onQuit. Keep controls dormant. One lane owns this larger batch to avoid partial RPC registration and competing edits to ask-user-question. 60000 passed. Offer and default to 3570000 only after both real holds pass. If either fails apply E0.2 and retest before activation.

**Verify** ESLint and tsc per project, focused Jest on C/handlers/config-rpc.handlers.spec.ts, C/handlers/config-wait.spec.ts, C/host-profile/manifest.spec.ts, C/chat/session/chat-waits.spec.ts, S/permission/wait-policy.spec.ts, L/remote-capability-registry.spec.ts, K/rpc-surface.spec.ts, O/file-settings-keys.spec.ts, A/settings/advanced-settings.component.spec.ts. Include the Electron visual gate at integration.

### A1 · Codex · TS · wave 9

**Needs** D1,B1, J. **Read** G7,G8,G15, Local call and subscription index (all rows).

**Write** `A/services/{+chat-dispatcher,+chat-policy,+chat-dispatcher.spec,+remote-controls.spec,+remote-call-manifest,chat.store,message-sender.service,chat-store/conversation.service}`

```ts
type Audit = Record<string, 'null session' | 'local host only' | 'guard required'>
type Enforce = Dispatcher['check']
```

Dispatcher.check before effects, exhaustive Op manifest and negative fixtures, local send and Stop positive controls. Extra A/services/message-sender.live-voice.spec. Before handoff mount a fake remote owner and exercise every indexed caller below wrappers using the isolation harness. Commit a per-caller audit in remote-call-manifest with evidence for null-session safety, guarded local subtree, or guard required. A1b owns every remaining root leak. Fail on new unclassified effects, keep known failures as explicit bounded fixtures until A1b.

**Verify** ESLint and tsc per project, focused Jest on A/services/chat-dispatcher.spec.ts, A/services/remote-controls.spec.ts.

### A2 · Gemini · TS · wave 9

**Needs** B1, J. **Read** G7,G8.

**Write** `A/services/{chat-message-handler.service,chat-store/session-loader.service,chat-store/session-liveness-reconciler.service,chat-store/history-paging.service,+remote-restore.spec}, Y/{stream-router.service,stream-router.service.spec}, W/permission-handler.service`

```ts
type RoutePush = (owner: Owner | null, sessionId: Id) => boolean
```

Filter local subscriptions, lookup, timers and fallback responses by Owner. Restore collision produces no local status, load, page, auto-deny or answer. Exercise pushed local sessions with identical IDs, deferred teardown and restored background owners. Filter before global fallback and side effects.

**Verify** ESLint and tsc per project, focused Jest on A/services/remote-restore.spec.ts, Y/stream-router.service.spec.ts.

### V1 · Gemini · Wire · wave 9

**Needs** C1,M2,H1,H2,I2,R1,R2, J. **Read** G1–G6,G14. Also read research/experiments-codex.md:96–182. Also read research/experiments-gemini.md:69–131.

**Write** `H/commands/{profile-matrix.spec,+work-recovery.spec,+multi-workspace.spec}, M/{+mixed-client.spec,+remote-upgrade.spec}, R/{+work-restart.spec,+capacity-race.spec}`

```ts
type EvidenceSet = { profiles: readonly [Profile,Profile], submissions: number, leakedSentinels: readonly string[] }
```

Full-stack loopback belongs in H. M may import R, neither M nor R imports H. Use P1 frozen client and reducer alongside v2. Exercise legacy 60s/300s deadlines, restart, lookup fence, hidden events and retained pairing. Scan journal, receipts, endpoint.json and log output for unique prompt, credential and admin proof sentinels. Exclude intentional transcript and protected draft bodies only. Verify no peer installation IDs in DTOs. In R/capacity-race.spec limit one, A sleeps, B runs, A wakes twice with same cycle, used=2. Refuse new send/start, allow control, end both once. Include concurrent workspaces with overlapping IDs and disjoint grants. In H/commands/work-recovery.spec exercise the edit fence race, pinned subagent, setsid child, CLI SIGKILL, worker SIGKILL with a background child and a torn engine record. Assert zero post-ack policy escapes, no unrelated process killed and the applicable Stop proof. Run the Stop and crash cases once with the container and once with it disabled. Check empty scope, successful and failed closeJob, persisted Windows assignment and old worker death, rejected tree sync with both signals still sent, surviving detached unrecorded child and child born after the last record before a crash, missing record, PID reuse, the accepted form (b) outcome, same-session refusal, unrelated spare capacity and local-only --force interruption exactly once. Repeat the frozen reader at every saved cursor 0–15, hidden-only tail and concurrent attach. Reproduce 1,509,327-byte baseline and snapshot in both directions, multi-page profile 2, single oversized event, malformed ordering, lost final page, stale watermark and 8 MiB±1 client limits. Verify notice rendering with the released reducer and unchanged v1 sequences. Repeat I2 offline-open race against both profiles in M/remote-upgrade.spec with simulated detached view, no Refresh. In R/work-restart.spec cut files at each sync and compare both published prefixes. In H run an isolated 2.1.4 rollback, append visible turns there, upgrade again and check epochs, exact suffixes and no number reuse. Use tracked fixtures in CI and a real released binary for the PC gate. Repeat C1 version and failure tests on the connected engine.

**Verify** ESLint and tsc per project, focused Jest on H/commands/profile-matrix.spec.ts, H/commands/work-recovery.spec.ts, H/commands/multi-workspace.spec.ts, M/mixed-client.spec.ts, M/remote-upgrade.spec.ts, R/work-restart.spec.ts, R/capacity-race.spec.ts.

### A1b · Gemini · TS · wave 10

**Needs** A1,A2, J. **Read** G7,G8,G15, Local call and subscription index (all rows).

**Write** `A/services/{artifact.store,change-set/change-set.store,session-git-stats/session-git-stats.store,remote-call-manifest,+remote-root-effects.spec}, X/canvas-rail/canvas-inspector-dock.component`

```ts
type LocalOnly = (owner: Owner | null) => boolean
```

Enforce explicit local owner before root effects. Artifact uses tab ID, Git stats treats missing session as visible, dock availability checks tab presence. Guard them and verify change-set short-circuit. Resolve every guard-required finding, freeze additional exact paths from A1's audit in this batch before editing, recalculate collisions and serialize with other owners. Remove known-failure exceptions. Require zero unsolicited calls with remote tab active and local activity still working.

**Verify** ESLint and tsc per project, focused Jest on A/services/remote-root-effects.spec.ts.

### A3 · Codex · UI · wave 11

**Needs** A1b, J. **Read** G8,G9,G15.

**Write** `A/{services/chat-voice/chat-voice-registry.service,services/chat-voice/voice-narration.service,services/message-sender.live-voice.spec,components/molecules/chat-input/chat-input.component,components/molecules/chat-input/chat-input.live-voice.spec,services/+remote-input.spec}`

```ts
type InputBinding = Bind<Compose>
```

Bind input to TabOwner. Preserve dictation, block unclassified live sends, stale clip and voice answer. Exercise paste, drop, stored draft and no narration. Expose remote input and intent output for A4. Enter emits typed Send with draft revision only when allowed. Shift+Enter inserts newline. Plain text only.

**Verify** ESLint and tsc per project, focused Jest on A/services/message-sender.live-voice.spec.ts, A/components/molecules/chat-input/chat-input.live-voice.spec.ts, A/services/remote-input.spec.ts. Include the Electron visual gate at integration.

### A5 · Gemini · UI · wave 11

**Needs** A1b,I2, J. **Read** G8,G9,G11,G15.

**Write** `A/components/organisms/transcript/{chat-transcript.component,chat-transcript.component.html,+remote-transcript.spec}, U/molecules/{question-card.component,permissions/permission-request-card.component,+remote-cards.spec}`

```ts
type TranscriptBinding = Bind<Pick<ChatSurface, 'rows' | 'cards'> & { owner: TabOwner }>
type CardBinding = Bind<{ owner: TabOwner, card: Card, answer: Decision }>
```

Expose remote inputs and intent outputs for A4. Render safe text, tool and agent projections without mounting local tool-call-item (inline permission host at 118). Use the single scoped request surface. Countdown by worker time, no controller auto-answer, display overflow denial for request 101. Test multi-step answer, copy, denial and expiry. Own move 38–46,52–55 in remote-transcript.spec and 61–68 in remote-cards.spec.

**Verify** ESLint and tsc per project, focused Jest on A/components/organisms/transcript/remote-transcript.spec.ts, U/molecules/remote-cards.spec.ts. Include the Electron visual gate at integration.

### A6 · Gemini · UI · wave 11

**Needs** A1b,I2, J. **Read** G7,G10,G11,G15.

**Write** `A/components/{organisms/previous-sessions/previous-sessions-modal.component,organisms/previous-sessions/previous-sessions-modal.component.html,molecules/session-list-row/session-list-row.component,organisms/previous-sessions/+remote-list.spec}, X/canvas-rail/{canvas-rail.component,canvas-rail-card.component,canvas-rail-board.component,canvas-focus-area.component}, U/molecules/compact-session/compact-rail-card.component`

```ts
type ListEntry = { owner: Owner, work: Work | null, machineLabel: string, pending: number }
```

Owner rows, grouped remote lists, exact Open/Stop, compact names and close. Local list independent, no duplicate session tabs, background counts recompute. Pass machine label to CompactRailCardComponent as well as normal/canvas rows. Test independent failures, refresh, empty grants, focus exact owner and stale generation Stop. Own move 22–28 in remote-list.spec. Include shared compact renderer in same merge.

**Verify** ESLint and tsc per project, focused Jest on A/components/organisms/previous-sessions/remote-list.spec.ts. Include the Electron visual gate at integration.

### A7 · Codex · UI · wave 11

**Needs** A1b,I2, J. **Read** G6,G9–G11,G15.

**Write** `A/services/{chat-attention-action-dispatcher.service,chat-attention-host-message-handler.service,+remote-attention,+remote-attention.spec}, N/{notification-center.store,notification-center.component,components/attention-permission-actions.component,+remote-attention.spec}, F/services/attention.types, A/services/chat-attention-source.service`

```ts
type BellExtension = { remote?: RemoteAttention }
type FocusRequest = (item: RemoteAttention) => Promise<Delivery>
```

Extend F attention item with structural remote identity, no F→A import. Preserve required workspacePath as empty sentinel on remote, branch on remote before path logic. Source and handlers project every waiting request, expiry, exact focus, missing tab reopen and background completion via same policy. Test no local workspace switch, counts across projects and peer outcome. Own move 69–70 in remote-attention.spec. Source, shared DTO and consumers move together.

**Verify** ESLint and tsc per project, focused Jest on A/services/remote-attention.spec.ts, N/remote-attention.spec.ts. Include the Electron visual gate at integration.

### Q1 · Gemini · UI · wave 11

**Needs** A1b,I2,Q0, J. **Read** G7,G10,G11,G13, task-description:384–417.

**Write** `A/{services/+remote-exit,services/+remote-exit.spec,components/molecules/confirmation-dialog.component,settings/advanced-settings.component,settings/remote-preferences}, B/{tab-manager.service,confirmation-dialog.service}, I/components/machines-view/{machine-overview.component,+remote-removal.spec}`

```ts
type DecideExit = ShellActions['decide']
type DecideRemoval = ShellActions['remove']
```

Use RemoteExit and RemovalDecision. Serialize three-way dialogs without cancelling unrelated confirmation promises. Freeze named work generations, protect drafts before any stop. Read/write independent close and quit enums via settings:set. Escape, dismissal and Cancel save nothing. Unknown offers leave/cancel, no deferred stop. Keep retains prompts and background attention. Failed Stop leaves tab open with retry. Removal names work, permits offline deletion, distinguishes confirmed revoke, skipped and unknown. Test remembered defaults, races and partial failure. Include dialog service and template together. Use Work.stopOwnership for the recorded-tree warning or unconfirmed Stop result. No operator force control in chat.

**Verify** ESLint and tsc per project, focused Jest on A/services/remote-exit.spec.ts, I/components/machines-view/remote-removal.spec.ts. Include the Electron visual gate at integration.

### A4 · Gemini · UI · wave 12

**Needs** A3,A5,I2,Q0, J. **Read** G8,G9,G11,G15, task-description:270–309,338–346.

**Write** `A/components/{templates/chat-view.component,templates/chat-view.component.html,molecules/chat-input/+remote-composer-controls.component,molecules/chat-input/model-selector.component,molecules/chat-input/effort-selector.component,templates/+remote-compose.spec}, U/molecules/chat-input/autopilot-popover.component,F/services/autopilot-state.service`

```ts
type ComposerBindings = Bind<Compose> & { surface: ChatSurface }
type ChangeMode = V2['session.mode.set'][0]
```

Bind A3 input, A5 transcript and both card outputs in chat-view. Render local smart subtree only for local Owner. Bind Run on, model, effort and requested versus confirmed mode. Only explicit named choice preselects remote. Require exact current grant, clean text, editable draft on refusal and readiness in 7.5 order. Test 200000/200001 chars, hidden context, generic This PC, stale choices, unknown start and no continuation, Ask→Full Auto with waiting pre-ID card, live refusal and acknowledgement-only default save. Show checking, pending, failed and unknown labels, no v1 drive. A9 owns full state text. Own parity move 29–32,47–51 in remote-compose.spec.

**Verify** ESLint and tsc per project, focused Jest on A/components/templates/remote-compose.spec.ts. Include the Electron visual gate at integration.

### Q2 · Codex · Desk · wave 12

**Needs** Q1,M2,T1, J. **Read** G6,G10,G12,G13, task-description:393–411. T/types/messages/message-constants:13–25, E/preload:20–70, E/preload.spec:20, E/ipc/ipc-bridge:174–299, apps/ptah-extension-webview/src/app/app.config:283–286.

**Write** `E/{main,activation/shutdown,activation/+remote-quit,activation/+remote-quit.spec,ipc/ipc-bridge}, M/{machines-service,+remote-quit.spec}, A/services/remote-exit, E/{windows/main-window,windows/+main-window.spec,services/tray/tray.service,services/platform/electron-platform-commands,services/platform/electron-platform-commands.reload.spec}, T/types/messages/message-constants, E/{preload,preload.spec}, apps/ptah-extension-webview/src/app/app.config, A/../index`

```ts
type RequestQuit = (cause: 'last-window' | 'menu' | 'tray' | 'relaunch') => Promise<'stay' | 'commit'>
type WindowDecision = (request: QuitRequest) => Promise<QuitReply>
type QuitTransport = { push: RemoteExitPush, ptahRemoteExit: RemoteExitBridge }
```

Implement Stop, close, removal and quit and Preferences and exit contracts together. Prevent last-window close on Linux/Windows and before-quit synchronously. Use one decision promise, authenticated top-frame reply and durable work/draft snapshot. Read onQuit in main. When renderer dies use native dialog, recover visible window on cancel/stay. Defer relaunch and destruction until commit, guard recursive quit. Test X, menu, tray, reloadWindow fallback, duplicate events, no-work dirty draft, stale reply, missing renderer, partial retry, remembered keep/stop and forced OS session end with zero remote stops. All exit paths share one guard, hence larger write set. Mirror protected draft revisions to main on edit through trusted IPC, require flush acknowledgement before ordinary exit, handle missing acknowledgement as possibly dirty. Add remoteExit:request to MESSAGE_TYPES, export the remote-exit handler from A/../index, and register it via MESSAGE_HANDLERS in app.config. Send QuitRequest in the to-renderer payload. Expose only ptahRemoteExit.reply and ptahRemoteExit.mirrorDraft via preload on dedicated remoteExit:reply and remoteExit:mirrorDraft IPC handlers. Apply ipc-bridge sender policy to both, reject stale documents and revisions, resolve draft writes only after durable save. Test unauthorized sender, stale revision, delayed save and save failure. No RPC.

**Verify** ESLint and tsc per project, focused Jest on E/preload.spec.ts, E/activation/remote-quit.spec.ts, M/remote-quit.spec.ts, E/windows/main-window.spec.ts, E/services/platform/electron-platform-commands.reload.spec.ts.

### I3 · Gemini · UI · wave 12

**Needs** I2,Q1, J. **Read** G6,G11, decisions:40–41.

**Write** `I/components/machines-view/{machine-security.component,machine-overview.component,machines-view.component,machines-view.component.spec}`

```ts
type MachineEntry = 'checking' | 'legacy-2.1.4' | 'open-in-chat'
type SetCapacity = ShellActions['capacity']
```

Decision 36. Show old screens only for verified 2.1.4 before LAST. Updated worker shows Open in chat, preselect named machine only. No legacy drive on unknown or updated profile. Verify v1 unchanged before removal. Add shared capacity setting and confirmed counts, pending/refusal, strict 1–1024 validation and over-limit wake display. Remove ceiling implication. Test grant removal and confirmed/revoked wording.

**Verify** ESLint and tsc per project, focused Jest on I/components/machines-view/machines-view.component.spec.ts. Include the Electron visual gate at integration.

### A9 · Codex · UI · wave 13

**Needs** A4, J. **Read** G6,G8–G11,G15, task-description:270–309,338–346, I/components/reconnect-banner/reconnect-banner.component:1–45.

**Write** `A/components/templates/{chat-view.component,chat-view.component.html,+remote-state-banner.component,+remote-state-banner.component.spec}`

```ts
type BannerBinding = Bind<Banner & { owner: TabOwner }>
type BannerAction = 'retry' | 'repair' | 'refresh' | 'open-list' | 'restart-warned' | 'capacity'
```

Bind remote-state-banner in chat-view to the same ordered readiness predicate as A4. Reuse safe display logic of machine-banners and reconnect-banner, no private I imports. Show Watch only with holder or unchecked without one. Refresh on focus/list and lost race. Cover every requirement 8 state and exact text at 283–289, no-cache, late success and ended pre-ID. Unknown preserves draft, list and warned manual start only. Re-pair opens that machine. Show Checking <machine>, Update Ptah on <machine> with steps and version, mode unavailable text and current Stop warning per 9.4–5. FULL names used/limit and links to setting without losing draft. Check precedence over hints, announcements and keyboard. Own move 76–87 in remote-state-banner.component.spec. Dispatch retry, refresh and open-list as owner-bound intents. Use ShellActions for repair, capacity navigation and warned fresh start after explicit confirmation.

**Verify** ESLint and tsc per project, focused Jest on A/components/templates/remote-state-banner.component.spec.ts. Include the Electron visual gate at integration.

### A8 · Codex · UI · wave 14

**Needs** A2,A6,A7,A9,Q2,I3, J. **Read** G6–G11,G13,G15, parity-inventory:22–87, decisions:40–41.

**Write** `A/components/templates/{electron-shell.component,electron-welcome.component,+remote-shell.spec}, X/canvas-detail/canvas-lane-view.component, A/services/{chat-dispatcher,+remote-isolation.spec,+remote-workspaces.spec,+remote-parity.spec}, EE/+remote-sessions-in-chat.spec`

```ts
type MoveProof = { row: number, test: string, passed: boolean }
type ComposeShell = (surface: ChatSurface, actions: ShellActions) => Dispatcher
```

Initialize waits, compose dormant shell adapter, generic and named entry, no-folder and canvas focus. Run isolation fixtures and Electron visual gate below. Own seeded fake-worker Electron spec, two themes, trusted bridge and real rendering. Aggregate move IDs using test names move-<line>-<behavior> in A4–A7 and A9, require every listed row exactly once with real assertions. remote-parity.spec checks coverage and integration, no duplicate suite. Keep Playwright out of Jest. Include the single scenario file with shell composition.

**Verify** ESLint and tsc per project, focused Jest on A/components/templates/remote-shell.spec.ts, A/services/remote-isolation.spec.ts, A/services/remote-workspaces.spec.ts, A/services/remote-parity.spec.ts. Include the Electron visual gate at integration.

### Z · Codex · Desk · wave 15

**Needs** A8,V1,E0, J. **Read** G1,G3,G6,G10–G12, decisions:40–41. Also read research/experiments-codex.md:96–182.

**Write** `P/version, H/commands/serve, M/machine-connection, A/components/templates/{electron-shell.component,remote-shell.spec}, R/capabilities/{worker-capabilities,worker-capabilities.spec}, libs/backend/worker-host/docs/worker.md`

```ts
type Activation = { protocols: readonly [1,2], normalChat: true, legacyScreens: '2.1.4-only' }
```

Enable full composition atomically in candidate. Update WORKER_CAPABILITIES and guide with risk, version order, settings, waits, operator recovery and limits. Verify P1 frozen corpus, H/commands/profile-matrix.spec and A/services/remote-isolation.spec. No visibility on unsupported hosts. No release until LAST. Switch on the production implementations already registered behind profile negotiation and the shell provider. Repeat the Electron gate on the integrated candidate. Block activation until S1/S2/R4 repeats pass with the merged spawner, permission hooks and durable recovery, including V1 crash cases on supported worker hosts. Verify both Stop forms and local-only --force. Form (b) is accepted (decision 53). A missing record or an unverifiable process must return unknown and keep the slot until operator release. Document the detached-process risk and interrupted outcome. Confirm both hook holds before advertising the longer option and exercise the frozen-client size and rollback matrix.

**Verify** ESLint and tsc per project, focused Jest on A/components/templates/remote-shell.spec.ts, R/capabilities/worker-capabilities.spec.ts.

## Requirement proof on this PC

Use isolated loopback homes, files and credentials, deterministic clocks except E0 timing, two genuine controller identities, fault-injected links, counters below RPC and engine, existing real v1 code and the current branch. Never connect to remote-pc for development. Record named assertions by sub-ID and parity row, compare worker journal, tool traces, actual files, preferences and slot ownership before and after each run. Preserve existing local suites as positive controls. Suite owners are batch IDs.

| Requirement IDs | Cases and pass oracle |
|---|---|
| 1.1–1.4, 1.8–1.9 | A4,A8,A9. No registrations, zero folder, generic Welcome/New always This PC, explicit named entry only, every unavailable state with reason, empty grant, exact workspace and no fallback even after grant change. |
| 1.5–1.7, 1.10–1.11 | A3,A4. Local→A→B→local during delayed loads. Compare visible and transmitted text, selected worker and workspace, discard stale catalog, preserve mode, block hidden context, images/files/mentions. Force actual refusal on typed draft, retain selections, successful start promotes same tab once. |
| 2.1–2.4, 2.7–2.9, 2.11–2.12 | A5,A6,A8. Saved plus live text, thinking, tools including failure, subagents and usage/absent. Check tab labels, focus existing, idle continue, busy draft editable, TURN_IN_FLIGHT, no retry/queue, same-path restore. Inject HTML, bidi, links, images and clickable file targets on every surface. |
| 2.5–2.6, 2.10 | R2,R4,V1,Q1,A9,I3. Pending/failed Stop stays visible. Sleeping A wakes above limit 1 while B runs, used 2, release once. FULL links to setting. Shared starts and turns from distinct grants, limit 1, 4 and 1024, reject fraction, suffix, zero and overflow. Raise, lower below use, restart with conflicting CLI, verify two controllers, own-only details, Stop/answer when full, pressure and closing errors distinct. Unknown holds its own slot and blocks the same session only. Test admission elsewhere with spare capacity. |
| 3.1–3.4, 3.7, 3.9–3.10 | S1,A4,C1. Pre-ID Ask to Full Auto with pending request. All saved levels, off with saved Full Auto, absent, live idle refusal, nonlive immediate save and resume, delayed/lost/out-of-order receipts, save error. Inspect both preference files and fresh tab after every outcome. Separate requested/confirmed and planning. No event-triggered save. Reject a local setter behind the edit fence and verify the prior level survives. |
| 3.5–3.6, 3.8, 3.11–3.13 | S1,S2,C1,I3. For each mode trace edit, approval-sensitive tool and exception on start/live/resume, refuse unknown or partially applied settings before any tool. Two controllers contend, Ask→Full Auto→Ask around waiting card, child and post-confirmation edits. Keyboard settings unaffected. Decision 36 limits 3.13 to v1 drives. Follow Full Auto with mode-less Ask, inspect ceiling and saved-mode copy. |
| 4.1–4.4 | A1,A1b,A2,A3,A8. Execute isolation harness below including every requirement 4.2 row and local ledger. Raw slash/mentions preserved. Disabled with “Not available for sessions on <machine> yet” or absent. Unknown control fails CI and is blocked at runtime. |
| 5.1–5.4, 5.10 | S2,A5,A7. Decision 36 scopes 5.2 to updated chat, preserving v1 rules. Allow past 60s, Always resolves eligible sibling and next call only here, excluded tool and other session still ask. Deny with/without message, plan exit, full args, multi-step question, blank Other blocked, inactive/background attention and exact focus. |
| 5.5–5.9, 5.11–5.12 | S2,C1,Q0,V1. Under decision 36 apply 5.5 to local and profile 2 chat. Default/short/unlimited local and remote question, first options on expiry, change between questions and offline. Both hooks default/short, earlier route and non-gateway MCP. Skew clocks, at zero disable card and bell. Race two clients, stop, disconnect, duplicate/late/unauthorized answers and reopen. Check once-only outcome, source, no offline submission and pending-only cancellation. P1 checks the numeric wire bound independently. S2 and Q0 offer only probe-2-proved choices. Require version-gated block, throw and timeout invocation counts, plus both one-hour results for 3570000. |
| 6.1–6.5, 7.1–7.5 | A6,A9,I2,V1. Mixed local/remote list, slow and failed machine retry, unknown disconnect, unsupported history, all empty and dated states. Holder, stale-holder release guidance, unknown lock with old cards, Refresh/focus/list checks and lost race. Release lock on unsupported provider, reconnect mid-replay. Assert first reason, no hint override. |
| 8.1–8.7 | M1,I2,A4,A9,R2,R3. Force durable lookup-first refusal before delayed continue, also across restart. Reverse order returns the claim. Drop before/after dispatch, timeout, late live success, reconnect/re-pair same identity, replacement address, offline restore with/without cache, removal and identical prompts. Compare uninterrupted transcript. Unknown continue checks session. Unknown start offers list and warned explicit restart only. No spontaneous second submission. R2 simulates a crash between intent and the post-acceptance submission record. Keep unknown and the draft, never resend. M1,I2,V1 verify offline open with detached auto-attach and complete ordered catch-up without Refresh. |
| 8.8 | R4,H1,S1,C1,V1. Limit one, unanswered pre-ID permission then unlimited question, reconnect and app restart, never ID, late ID, failed then successful Stop, unreachable registration. Reproduce design re-review S5 via partial Quit then Stay. No Continue without bound ID even after Stop, apply the 12.5 ownership proof. Verify one reclaim after proof or operator force and a successful independent next start. |
| 9.1–9.3, 9.6 | P1,P2,R1,R2,R3,H2,M1,M2,V1. Capture both directions of all four version combinations with actual 2.1.4 parser. Old and new take turns on same session, legacy deadlines, read-only questions, Always projection, hidden events in every partial/full replay, append during attach, torn restart, upgrade with old cursor. Test both file cuts and rollback → old writes → re-upgrade. Verify whole-event pages and atomic progress, 1 MiB v1 output with notice only for omitted older history, authenticated v1 8 MiB input only, full stored records, stable cursor, no new v1 fields or reconnect loop. |
| 9.4–9.5, 9.7–9.8 | M2,A9,I3,Z,LAST. Count zero chat mutations except current Stop from tab/list against old. Unconfirmed blocks all driving. Assert copy, answer guidance before/after removal and in-place upgrade recomputes all independent blockers. Verify both update orders in notes and guide. |
| 10.1–10.4 | I3,A4–A9,LAST. One test keyed to each move row 22–32,38–55,61–70,76–87 in parity-inventory. Decision 36 replaces 10.4. Before LAST verify updated worker shows Open in chat with zero session screen calls, old screens drive only 2.1.4. Test 5.3 from background chat with no open tab. Keep management rows 93–104 and update behaviors 110–115. Assert only named chat entry after removal. |
| 11.1–11.8 | C1,A4,V1. Empty/error/loading/retry, explicit and resolved defaults, stale model, none/invalid effort, rejected setter, concurrent sessions different choices, live idle change and resume after restart. Assert SDK actual model/tier before prompt, confirmed display every turn and no preference writes. |
| 12.1–12.5, 12.8–12.9, 12.11, 12.14 | Q0,Q1,Q2,R4,S1,V1. Linux/Windows last X, tray, menu, reload relaunch, dead renderer, cancel restores visible window, OS session end. Cartesian close/quit × Ask/remembered Stop/Keep × dirty/clean. Escape, dismiss, idle, watch-only, unowned, zero machines, pending and offline, crash, sleeping children, successor race, two workers with one failed stop. Check named ref through retry, keep/stay/quit anyway and local teardown order. Exercise remoteExit:request plus both preload calls, reject forged senders and block ordinary quit on unsaved drafts. For 12.5 verify the scope or Windows close/death proof. Without a container require the accepted form (b) result (decision 53). Only if accepted, require every recorded PID/start pair ended and show the warning about detached and post-record processes. Missing proof holds the slot. |
| 12.6–12.7, 12.10, 12.12–12.14 | H1,I2,A6,A7,Q1. Background after parent ends, later answer from list, success and failure notice, count clears, restart from worker alone. Remove cancel/stop/leave, local-only offline, lost and confirmed revoke, with/without alternate grant. Verify token rejection, remaining work unaffected, operator lists and stops orphan under 12.5. H1/R4/V1 verify local --force on unprovable unknown records interrupted once, never ended. Reject paired force and stale generation. Test next independent start. |

**Isolation fixtures.** (i) Two real local tabs L1 first active and L2, two workers A and B. Give L1/A/B identical session UUID, titles, paths, request, message, tool and turn IDs with distinct sentinel contents. Include remote draft, unpaired restore and unmatched session. Race local prompts, hidden tabs, rebind, delayed responses, remote activity and real local send/approval. (ii) Same worker with two granted workspaces and distinct sessions operating simultaneously. Repeat request/tool IDs and names, cross-deliver stale events and inject duplicate session metadata as a negative case. Interleave stream, answer, Always, replay, stop one, disconnect another, switch grant and verify file sentinels, list, independent ownership, mode and aggregate slots. A second limited grant sees only its workspace and total count. Include forged cross-workspace Ref and request pairs. Deny without disclosure.

Instrument RPC, raw host posts, Electron IPC, local SDK, settings, storage, files, Git, MCP, notifications and native APIs below wrappers. Record exact owner/action/payload before awaits, flush timers, effects and teardown. Exercise mouse, menu, keyboard, drag/drop, paste, context actions, detached views, hover, expand, scroll, switch, background, restore and quit. Fail on any unsolicited local read, write or subscription. Permit only exact legitimate local trace plus display/input, scoped draft storage and explicit null-session save. Independently scan templates, outputs, shortcuts, constructors, imports and raw transport calls against the policy manifest. A new unclassified action and raw post must fail negative controls. No namespace wildcards. Run all six fixed-limit boundaries including request 101, socket/request 65, 200001 chars, hook maximum, CLI/unroutable and v1 timers. Owners are A4 (message), H2/A5 (pre-ID), R3 (connections and in-flight), S2 (fixed engine and hook limits), V1 (legacy).

**Electron visual gate.** Coordinator compares actual Electron against latest approved design at 1440×900, 1024×800 and 720×800, also below compact threshold, in anubis and anubis-light. Capture before/after Run on with/without folder, running transcript, all modes and pending/refused, question, approval, every R8 state, watch-only, full worker, background row and bell, close/quit/remove, old worker and update. Include both workspaces at once. Check automatic collapse below 720 px and honor manual rail expansion, compact draft Close, no overflow, Enter/Shift+Enter, stable focus restoration after re-render or neighbor, inert modal/trap, Cancel first, Escape, linked visible reasons, live announcements and reduced motion. Verify computed names and contrast from actual sRGB samples including OKLCH, hover, input, outlines and focus. Require 4.5:1 for normal text and 3:1 for large text, controls and focus. Missing samples fail. Compare exact grouped rows, focused command/question, sibling outcomes and reopened drafts against independent worker state. Prototype checks alone insufficient. Keep reviewed screenshots per CLAUDE.md:77–87.

## Local call and subscription index

A1, A1b, A2 and A8 read this table as a deny-by-default regression list. Paths expand from frontend library name to libs/frontend/&lt;name&gt;/src/lib/. Current literal hits include registrations, diagnostics and wrappers. * denotes a MESSAGE_TYPES reference at the reviewed listener lines. Treat each listed method as local-only in remote tab code, including reads. Remote equivalents come from the dispatcher, independent shell boot remains separate. Match indirect constants and raw posts in the AST test too. The inventory's stale voice:transcribe location is now A/services/voice-input.service:206–215 via libs/frontend/live-voice/src/lib/engine/transcribe-approved.ts:26–27. Check live-voice/src/lib/engine/voice-session-loop.ts:289–290,1111–1112,1412 (synthesis, provider config and transcription), A/services/chat-voice/{cloud-speech-consent.service:53–64, chat-voice-registry.service:250–261,439–510}. Explicit approved input must retain consent. No ambient voice provider lookup or synthesis on remote mount.

| Caller or listener | Operation and anchor lines |
|---|---|
| chat/services/message-sender.service.ts | `chat:start` 640,798,902,935 · `session:validate` 699 · `chat:continue` 1034,1065,1106,1373 · `chat:abort` 617,623,636,645,654 · `workspace:getInfo` 1261,1270 |
| chat/services/provider-carry-over.service.ts | `chat:abort` 527,537 |
| chat/services/chat-store/conversation.service.ts | `chat:abort` 197,200,210 · `chat:running-agents` 327 |
| chat/services/closed-tab-session-ender.service.ts | `chat:abort` 66,76 · `chat:tab-closed` 81 |
| core/services/electron-layout.service.ts | `chat:abort` 412,420,762,767 · `workspace:listRecent` 391 · `workspace:getInfo` 140,872,898,954 · `workspace:registerFolder` 308,320 · `workspace:addFolder` 342,348 · `workspace:removeFolder` 418,469 · `workspace:switch` 570,580,616,826,872,883,922,934,955,995,1003,1009 · `workspaceChanged` 163* |
| chat/services/stream-viewport-controller.service.ts | `chat:setStreamViewport` 62,112 |
| chat/services/session-list/recent-sessions.store.ts | `session:list` 67,74 |
| chat/services/chat-store/session-loader.service.ts | `session:list` 753,815,889,1029 · `session:load` 1183,1203 · `chat:resume` 1221,1269,1460,1582,1712,2071,2220,2243,2254,2317 · `session:cli-output-page` 1924 · `session:cli-sessions` 1714,1999,2019,2318 · `chat:dismiss-resumable-subagents` 2098,2105 |
| core/services/claude-rpc.service.ts | `session:list` 296 · `session:load` 311 · `session:delete` 322 · `session:rename` 335 · `session:forkSession` 360 · `session:rewindFiles` 398 · `chat:subagent-query` 417 · `subagent:send-message` 431 · `subagent:stop` 447 |
| chat/services/chat-store/history-paging.service.ts | `chat:history-page` 82 |
| chat/services/chat-store/session-liveness-reconciler.service.ts | `session:status` 128,181 |
| chat/components/molecules/mcp-server-status.service.ts | `session:status` 105 · `mcpDirectory:listOAuthConnected` 123 · `mcpDirectory:connectOAuth` 141 · `auth:getAuthStatus` 130 |
| chat/services/session-organization/session-organization-cache.store.ts | `session:getOrganization` 379,392 |
| chat/services/session-list/session-organizer.service.ts | `session:getOrganization` 267 |
| chat/services/chat-store/command-center-origin-stamp.provider.ts | `session:setOrganization` 54 |
| chat/components/molecules/session-organization-editor/session-organization-editor.component.ts | `session:setOrganization` 569,577,585 · `editor:openWorkspace` 653 · `editor:detectTargets` 724 · `session:linkTask` 602 · `session:unlinkTask` 612 · `session:addPrLink` 627 · `session:removePrLink` 635 |
| git-ui/services/editor-launcher.service.ts | `editor:openWorkspace` 132,244 · `editor:detectTargets` 98 · `editor:openFile` 145,195,244 · `editor:openMerge` 153,166,173 |
| chat/services/chat-store/follow-up-queue.service.ts | `chat:queued-withdraw` 384,1107,1120 · `chat:queued-list` 1058,1079,1638 · `chat:queued-steer` 1160,1184 · `session:handoffWorkStatus` 784 |
| chat/services/session-handoff-skill.service.ts | `autocomplete:commands` 35 |
| core/services/command-discovery.facade.ts | `autocomplete:commands` 86 |
| chat/services/file-picker.service.ts | `context:getAllFiles` 229,281,319 · `context:getFileSuggestions` 500,521 |
| core/services/agent-discovery.facade.ts | `autocomplete:agents` 61 |
| chat/services/composer-attachments.service.ts | `file:pick` 323,361 · `file:pick-images` 361 |
| chat/services/change-set/change-set-actions.service.ts | `command:execute` 157 |
| chat/settings/advanced-settings.component.ts | `command:execute` 325,334,363,397 |
| chat/components/templates/app-shell.component.ts | `command:execute` 411 |
| chat-ui/molecules/setup-plugins/setup-status.store.ts | `command:execute` 247 · `wizard:list-analyses` 183 · `setup-status:get-status` 207 |
| chat/services/file-link-router.service.ts | `file:open` 208 |
| chat-ui/organisms/display-panel/display-file-viewer.component.ts | `file:viewContent` 338,370 · `file:viewBinary` 381 |
| git-ui/services/file-view-reader.service.ts | `file:viewContent` 70 |
| chat/services/change-set/change-set.store.ts | `git:turnChangeSets` 467 · `git:info` 710 · `git:turnChangeSet` 467 · `session:turnEnded` 253,273 · `session:turnFailed` 274 · `git:status-update` 254,258 |
| chat/services/session-git-stats/session-git-stats.store.ts | `git:info` 397 · `session:turnEnded` 188,319* · `session:turnFailed` 189,320* · `git:status-update` 187,292* |
| git-ui/services/review-worktree-status.service.ts | `git:info` 67,72 |
| git-ui/services/git-status.service.ts | `git:info` 580,745,832,837 · `git:status-update` 537,554 |
| chat/services/git-window/git-window-sync.service.ts | `gitWindow:open` 134,148 · `gitWindow:close` 151,167,319 · `gitWindow:publishScope` 221 · `gitWindow:status` 302,309 |
| core/services/unavailable-git-roots.store.ts | `git:remotes` 92 |
| git-ui/services/git-branches.service.ts | `git:remotes` 495 · `git:stashList` 464 · `git:branches` 321,435,451 · `git:lastCommit` 478 · `git:prStatus` 515,524 · `git:checkout` 571,582 · `git:push` 600,640,660 · `git:pull` 614,640 · `git:fetch` 624,640 · `git:status-update` 190,214,247 |
| git-ui/spot-editor/spot-editor.component.ts | `file:saveContent` 753,765 |
| git-ui/services/source-control.service.ts | `git:stage` 145,180 · `git:unstage` 163,197 · `git:discard` 223,250 · `git:commit` 274 · `git:cancelOperation` 290 · `git:operationAbort` 301,334 · `git:operationContinue` 318,334 · `git:generateCommitMessage` 327 |
| git-ui/services/review-navigation.service.ts | `git:reviewChanges` 278,297,307,340,468,476,487 |
| git-ui/services/git-stash.service.ts | `git:reviewChanges` 418 · `git:stashApply` 53 · `git:stashPop` 54 · `git:stashDrop` 55 · `git:stashList` 118,131 · `git:stashShow` 222 |
| git-ui/services/git-review.service.ts | `git:reviewChanges` 115 · `git:reviewFile` 165 |
| git-ui/services/worktree.service.ts | `git:worktrees` 88 · `git:addWorktree` 119 · `git:removeWorktree` 190 |
| git-ui/services/git-root-watch-lease.service.ts | `git:watchRoots` 131,152,159 |
| git-ui/services/review-diff.service.ts | `git:applyHunks` 716,730 · `git:reviewFile` 830,896 · `git:diffFile` 845,858 · `git:status-update` 265,399 · `file:content-changed` 438 |
| git-ui/services/git-history.service.ts | `git:log` 59,71,78 |
| chat/services/artifact.store.ts | `artifacts:list` 130,133,140,153 |
| chat/services/display-window/display-window-sync.service.ts | `displayWindow:close` 257 · `displayWindow:open` 323 · `displayWindow:status` 353 · `displayWindow:publishState` 496,503,516 |
| chat/components/templates/display-window/display-window.component.ts | `displayWindow:close` 190 · `displayWindow:action` 202 · `artifacts:openLink` 217 |
| chat/components/templates/display-window/display-window-state.handler.ts | `displayWindow:getState` 57 |
| chat-ui/molecules/setup-plugins/installed-mcp-removal.ts | `mcpDirectory:disconnectOAuth` 30 · `mcpDirectory:uninstall` 55 |
| chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts | `mcpDirectory:getDetails` 725 · `mcpDirectory:install` 798 · `mcpDirectory:search` 926 · `mcpDirectory:getPopular` 962 · `mcpDirectory:listInstalled` 996 |
| chat/services/agent-session-adoption.service.ts | `chat:agent-sessions` 361,366,380,582 · `chat:cancel-queued-start` 440 · `chat:dismiss-failed-start` 488 · `agentSession:startupChanged` 257* |
| chat/services/child-tabs-close-request.service.ts | `session:childTabsCloseResult` 107 |
| chat/services/agent-permission-responder.ts | `agent:permissionResponse` 81 · `agent:pendingPermissions` 111 |
| chat-streaming/agent-monitor.store.ts | `agent:pendingPermissions` 2051 · `chat:subagent-query` 3393,3402,3408 · `subagent:send-message` 3574,3580,3588 · `subagent:stop` 3612,3618,3625 · `subagent:background` 3646,3658,3664,3671,3686 |
| chat/components/molecules/agent-card/agent-card.component.ts | `agent:stop` 274 · `agent:resumeCliSession` 296 |
| chat-streaming/subagent-execution.store.ts | `subagent:history-page` 748 |
| chat-ui/organisms/ptah-ui/sources/ptah-ui-lane-limits.source.ts | `agent:getLanePlanLimits` 132,138,144,153 |
| chat-streaming/agent-delivery.store.ts | `agent:listMessageReceipts` 387 · `agent:listParentDeliveries` 388 · `agent:previewMessage` 569 · `agent:sendMessage` 598 · `agent:retryMessage` 608 · `agent:cancelMessage` 617 · `agent:getQueuedMessageBody` 636 · `agent:retryParentDelivery` 711 · `agent:cancelParentDelivery` 720 |
| chat-streaming/lane-turn-settings.store.ts | `agent:getLaneComposerOptions` 208 |
| chat/services/auto-handoff-source-closer.service.ts | `session:handoffCloseResult` 168 |
| chat/services/session-auto-handoff-coordinator.service.ts | `session:handoffStatus` 558,628 |
| chat/services/session-inspector/handoff-chain.client.ts | `session:handoffChain` 150,157,162,170 |
| chat/services/provider-carry-over-launch.ts | `chat:carry-over-check` 53,125 · `chat:carry-over` 53,125,190 |
| chat/components/molecules/send-to-messaging/send-to-messaging.component.ts | `gateway:listBindings` 362,365 · `gateway:status` 379,387 · `gateway:attachSession` 424,454 · `gateway:detachSession` 483,493 |
| core/services/peer-session.facade.ts | `peerSession:list` 51,73 · `peerSession:send` 140,150 |
| core/services/model-state.service.ts | `config:model-switch` 225 · `config:models-list` 296 · `config:pricing-get` 174,177,186 |
| core/services/effort-state.service.ts | `config:effort-set` 55 · `config:effort-get` 96 |
| core/services/autopilot-state.service.ts | `config:autopilot-get` 179,356 · `config:autopilot-toggle` 261,298 · `session:plan-mode-changed` 70* |
| chat/services/vitals/usage-vitals.cache.ts | `analytics:spendSummary` 44,106 · `usage:ledgerChanged` 53 |
| core/services/plan-limits.store.ts | `provider:getPlanLimits` 335,352,361 · `planLimits:changed` 374 |
| chat/services/chat-attention-host-message-handler.service.ts | `attention:getSnapshot` 140 · `attention:changed` 43,100* · `attention:openTarget` 44,121* |
| live-voice/engine/transcribe-approved.ts | `voice:transcribe` 26–27 via chat/services/voice-input.service.ts:206–215 |
| chat-ui/atoms/motion-preference.component.ts | `settings:getMotion` 54 · `settings:setMotion` 70 |
| chat/services/voice-provider-error.service.ts | `voice:setProviderConfig` 89 · `voice:getProviderConfig` 95 · `voice:providerError` 8 |
| chat/settings/ptah-ai/voice-config.component.ts | `voice:setProviderConfig` 441 · `voice:getProviderConfig` 360 |
| chat/settings/ptah-ai/elevenlabs-panel.component.ts | `voice:setProviderConfig` 670 |
| chat/services/artifact-message-handler.service.ts | `settings:get` 62 · `artifact:published` 15,25,36,44 |
| chat/settings/ptah-ai/benchmark-sources.component.ts | `settings:get` 546 · `settings:set` 518,524 |
| chat/settings/ptah-ai/lane-rotation-setting.component.ts | `settings:get` 314,324 · `settings:set` 294,303 |
| chat/settings/ptah-ai/host-routing-setting.component.ts | `settings:get` 265,318,328 · `settings:set` 265,266,267,291,297,307 |
| chat/settings/ptah-ai/context-overview.store.ts | `settings:get` 145 |
| chat/settings/ptah-ai/session-budget-settings.component.ts | `settings:get` 479,498 · `settings:set` 686,700,710 |
| chat/settings/ptah-ai/performance-routing-setting.component.ts | `settings:get` 145,155 · `settings:set` 130,137 |
| chat/settings/providers/decision-model-row.timeout-field.component.ts | `settings:get` 176,190 · `settings:set` 197,203,210 |
| chat/settings/advanced/advanced-settings-group.component.ts | `settings:get` 456 · `settings:set` 604,615 |
| git-ui/review-canvas/comparison-bar.component.ts | `settings:get` 396,420 · `settings:set` 427,433 |
| git-ui/open-in/open-in-button.component.ts | `settings:get` 280 · `settings:set` 299 |
| chat/services/vitals/host-inventory.cache.ts | `skillsSh:listInstalled` 13,29 · `agent:detectClis` 13,41 |
| chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts | `skillsSh:listInstalled` 682 · `skillsSh:install` 544 · `skillsSh:uninstall` 582 · `skillsSh:search` 655 · `skillsSh:getPopular` 699,713 · `skillsSh:detectRecommended` 726,739 |
| chat/services/harness-chat-proposal.store.ts | `harness:apply` 52,140,161,201,211,217 · `harness:get-proposal` 51,124,296,315 · `harness:config-proposed` 119,234,251 |
| chat/components/molecules/notifications/install-scope-migration-notice.component.ts | `harness:dismiss-install-migration-notice` 294 · `harness:get-install-migration-notice` 316 |
| chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts | `plugins:get-config` 843,1216,1245 · `plugins:save-config` 1033 · `harness:set-skill-selection` 1107 · `harness:get-skill-selection` 1257 · `plugins:list-skills` 1290 |
| core/services/plugin-catalog.service.ts | `plugins:get-config` 219 · `plugins:list-available` 220 |
| chat/components/organisms/session-inspector/session-task-reader.ts | `tasks:getArtifact` 946 · `tasks:readFolderMarkdown` 947,1001 · `tasks:getDigest` 1288 · `tasks:listFolderEntries` 1529,1592 |
| chat/services/vitals/workspace-vitals.store.ts | `indexing:getStatus` 429,440 |
| chat/services/vitals/recent-workspaces.store.ts | `workspace:listRecent` 22,58 |
| core/services/auth-state.service.ts | `auth:getAuthStatus` 703,711,1246,1352 · `auth:saveSettings` 770,797,856,861,888,895 · `auth:testConnection` 771,814,1032 · `provider:listCustomEntries` 936 · `provider:addCustomEntry` 971 · `provider:updateCustomEntry` 990 · `provider:removeCustomEntry` 1004 · `provider:testCustomEntry` 1053 · `auth:clearWorkspaceOverride` 1209 · `auth:getScope` 1387 |
| core/services/cli-setup.service.ts | `agent:installCli` 98,164 · `agent:cancelCliInstall` 184 · `agent:getCliInstallState` 203 · `agent:openCliSignIn` 219 · `agent:cliInstallProgress` 99 |
| core/services/providers-connection-setup.service.ts | `provider:removeCustomEntry` 846 |
| core/services/codex-readiness.service.ts | `auth:getCodexReadiness` 61 |
| core/services/provider-accounts-state.service.ts | `provider:getAccountStatus` 351 · `provider:listAccounts` 452 · `provider:accountsChanged` 153 |
| core/services/claude-ambient-status.service.ts | `provider:getAmbientClaudeStatus` 103 |
| core/services/providers-commit.service.ts | `wizard:set-setup-model` 222,226 |
| core/services/llm-provider-state.service.ts | `llm:listProviderModels` 134,144 · `llm:getProviderStatus` 181 · `llm:setApiKey` 227 · `llm:removeApiKey` 263 · `llm:setDefaultModel` 302 · `llm:setDefaultProvider` 343 |
| core/services/ptah-cli-state.service.ts | `ptahCli:list` 89 |
| core/services/codex-sign-in.service.ts | `auth:codexLogin` 136,187 · `auth:codexLoginCancel` 187 · `auth:codexLoginStatus` 22,59* |
| chat/update-dialog/update-dialog.service.ts | `update:get-state` 67 · `update:mark-downloaded` 113 |
| core/services/boot-status.service.ts | `boot:getReadiness` 268 |
| chat/services/chat-message-handler.service.ts | `session:turnEnded` 176,265* · `session:turnFailed` 177,268* · `chat:chunk` 157,191* · `chat:streamSnapshot` 158,194* · `chat:complete` 159,197* · `chat:error` 160,200* · `chat:sessionEnded` 161,203* · `permission:request` 162,206* · `session:stats` 163,209* · `session:stats-live` 164,212* · `session:mcpStatus` 165,215* · `session:id-resolved` 166,218* · `ask-user-question:request` 167,221* · `ask-user-question:auto-resolved` 168,224* · `permission:auto-resolved` 169,227* · `permission:prompt-cancelled` 170,230* · `permission:session-cleanup` 171,233* · `session:metadataChanged` 172,236* · `git:worktreeChanged` 173,240 · `session:organizationChanged` 141 · `session:compactionComplete` 175,262* · `session:subagentEnded` 178,271* · `gateway:sessionAttached` 367,376,384 · `gateway:sessionDetached` 371,398,404,411 · `agentSession:opened` 347,356 · `sessionHandoff:opened` 328,337 · `sessionHandoff:closePredecessor` 183,286* · `agentSession:closeTabs` 184,293* · `sessionHandoff:linked` 311,319 · `chat:queued-message-state` 186,303* |
| chat/services/knowledge-injection.store.ts | `knowledge:injected` 31 |
| chat/services/voice-download-progress.service.ts | `voice:modelDownloadProgress` 7 |
| chat/services/agent-monitor-message-handler.service.ts | `agent-monitor:spawned` 155,187* · `agent-monitor:output` 156,176* · `agent-monitor:exited` 157,190* · `agent-monitor:expired` 158,193* · `agent-monitor:permission-request` 159,198* · `agent-monitor:reparented` 207 · `agent-monitor:action-notice` 219 · `agent-monitor:message-receipt` 162,239* · `agent-monitor:parent-delivery` 163,247* · `session:activity-overdue` 231 |
| chat-routing/surface-update-inbox.service.ts | `surface:updated` 41 |
| core/services/vscode.service.ts | `workspaceChanged` 113* |
| machines-ui/services/machines-feed.ts | `machines:event` 26,29,47 · `machines:state` 26,55 |
| git-ui/services/git-operation-output.service.ts | `git:operationOutput` 6,11,24 |
| git-ui/services/file-content-changes.service.ts | `file:content-changed` 7,13 |

## Pull requests, release and real-machine gate

Recommend **four stacked PRs**. Keep the implementation gates inside the branch, with complete CI and a buildable default at each merge. PR 1974, PR 1985 and child fix go first. No partial UI, settings, ceiling promises or worker profile visible in a release.

1. **Transport and worker foundations** — waves 1–5, including early contracts and renderer projection. Internal opt-in tests only, existing users see unchanged Machines and local behavior. This isolates mixed-version and recovery review from Angular changes.
2. **Host contracts through C1** — waves 6–8. Isolate changes to exhaustive registries, SDK and merged permission handlers. Test the injected engine, leave production negotiation at 1, new handlers unavailable, no controls or changed defaults. Users see existing behavior.
3. **Complete normal chat candidate** — waves 9–15. Activate only at Z after all PC checks. Updated workers show Open in chat, 2.1.4 retains its screens during real validation. No release yet. This split isolates UI, waits and lifecycle review from engine wiring. Fix any failed gate in its owner and repeat before retirement.
4. **LAST** — retirement only after recorded evidence. Users see management and the single named new-chat action in Machines, normal chat elsewhere, read/live/Stop on old workers. Release notes must say update in either order, full chat requires both ends updated, old workers lose drive from the new app after retirement, pairing stays valid and Full Auto is possible for token holders.

### Smallest complete version

**Default is all approved stage 1. Decision 36 already removes dual-surface work for updated workers. No additional cut is authorized.** The only independent deferrals I recommend for USER scope consideration are below. Counts are whole batch savings against this plan. Partial savings do not shorten the dependency chain. Keep explicit availability messages and all grant, settings, lifecycle, compatibility and recovery tests.

| Possible later item | User-visible cost and safe substitute | Batches saved |
|---|---|---|
| S-A accepted (decision 36) | No second profile 2 session surface during validation. Updated workers open in normal chat. 2.1.4 screens remain through the real gate only. | 0 whole batches, reduces I3, C1, Z and tests |
| Named entry | Required by decision 36 during validation and 10.2 at release. Keep the shortcut. | 0 |
| Inline bell answer buttons | Bell still counts and opens every exact actionable card. One extra click. | 0, part of A7 |
| Optional saved transcript cache while offline | Explicit “No saved transcript available” until reconnect, retain titles, drafts, work references and full worker history. Already allowed by 8.6. | 0, part of B1/I2 |
| Remember close/quit choices | Always ask separately with the same safe outcomes. More prompts. Requires changing 12.2–3 and 12.8. | 0, dialogs and state machine still required |

No safe independent cut to execution controls, waiting behavior, multiple projects, explicit ownership, Stop, recovery or v1 coexistence satisfies the stated parity conditions. Stages 2–4 are already excluded, saving no additional batches. Do not count postponing proof as saving implementation.

### Real gate · reserved until the user brings remote-pc online

**Do not connect, wake, alter or downgrade remote-pc.** First run the whole matrix on this PC with separate worker homes including a retained 2.1.4 instance. Later use local-pc → remote-pc (Ubuntu 26.04, Remote / VPS) with existing pairing. Test packaging/install requires user request. Record both versions, saved autopilot levels, pairing continuity without credentials, workspace grants, worker/client logs, command counts, screenshots and final state per run. Gate order follows task-description:425–445. No release to obtain this evidence. Arrange the pre-release test window before updating remote-pc.

1. **A1 before updating remote-pc**, new candidate against existing 2.1.4. Check version/update guidance in picker and existing tab, disabled start/send/mode/model/effort/answers, live read and current Stop in tab and list. Machines can still start, continue, allow and deny. Verify worker list and wire counts show no chat start.
2. **B after approved update**, no re-pair, setup command or new setting needed. Set saved levels differently. Confirm new chat starts in local-pc default. Exercise Ask, Auto-edit, Plan and Full Auto, change mid-turn, confirm model and effort on start and continue. Allow, Always and repeat, deny, wait over 60 seconds then allow, answer a question and let another expire. Change question wait and turns at once through UI. Stop, drop connection during a turn and reconnect, restart app, restart worker and repeat send. Drive at remote-pc keyboard, see watch-only, then release. Compare saved remote-pc level unchanged.
3. **C** one local and two simultaneous remote tabs in different remote-pc projects. Cross-check labels, tools, prompts, answers, shared capacity and scoped events. Inspect local-pc for zero remote-origin local session, file or settings effects apart from explicit default mode save.
4. **E** exercise every close choice, later answer from background list, quit with work running and reopen, leave another client's work untouched. Revoke during turn and have remote-pc operator locate and stop outstanding work. Use a separate disposable test grant for destructive revocation to protect the original pairing needed by D and final B. Verify the applicable 12.5 proof and slot reuse. If unknown, verify held slot and operator visibility instead.
5. **D** real 2.1.4 app with existing pairing to updated worker, list, read, start, continue, Stop, allow and deny using worker settings. Mix old/new clients on one session and check initiating deadlines and gap-free replay. Actual 2.1.4 automated client can stand in for second machine.
6. Only after A1/B/C/E/D evidence and every move assertion pass, execute LAST. **A2 after LAST** against the separate 2.1.4 worker on this PC. Repeat A1 chat guidance/locks/read/Stop and prove zero start, continue and answer calls anywhere, no Machines session screens. Repeat short B on updated remote-pc final UI (named entry, start, mode/model/effort, approval, question, continue, Stop and reconnect, saved level unchanged). Repeat both themes and management checks. Hold release on failures.

### LAST · remove approved parity items 1–3

Codex, UI + Wire, Gemini visual verification, Claude independent review. Wave 16. Depends on Z, V1, A8, signed real gate and all move tests. Read G6,G9–G11, I/../index:9–78, I/components/machines-view/{machine-overview.component:581–607,machines-view.component:77–89,325–408}, A/components/templates/electron-shell.machines-tab.spec:174–200. Use named chat and v1 read/current Stop only. One atomic merge, larger than eight files because deletion and importing templates, exports and tests must move together.

```ts
type NamedEntry = (machine: Machine) => Intent<'choose'>
type OldWorkerControl = 'read' | 'stop-current'
```

- Delete I/components/remote-session-list/remote-session-list.component{,.spec}.ts, I/components/remote-session-view/{remote-session-view.component,remote-session-view.component.spec,remote-session-pane.component,remote-session-pane.component.spec,remote-transcript.component}.ts, I/components/remote-composer/remote-composer.component{,.spec}.ts, I/components/remote-approval-block/remote-approval-block.component{,.spec}.ts and I/components/machines-view/machine-approvals.component.ts.
- Edit I/{../index,../services,components/machines-view/machine-overview.component,components/machines-view/machines-view.component,components/machines-view/machines-page-header.component,components/machines-view/machines-view.component.spec,services/machines-store,services/machines-store.spec,services/machines-api,services/machines-api.spec,utils/remote-session-copy,utils/remote-session-copy.spec}, A/components/templates/{electron-shell.component,electron-shell.machines-tab.spec,remote-shell.spec}, A/services/{remote-parity.spec,chat-policy}, M/{machines-rpc.handlers,machines-rpc.handlers.spec}, libs/backend/worker-host/docs/worker.md. LAST also owns the v2.1.5 PR text section “Remote chat upgrade notes” with the exact update and risk facts in PR 4 (9.8). Remove unused transitional plumbing, counts and obsolete direction copy. Keep shared reducer, security rendering, reconnect, authorization and management. Reject obsolete controller drive routes in main, retain public v1 worker surface for old apps. Do not delete pairing, cleanup or backend legacy serializers.
- Verify focused Jest/ESLint/tsc per delivery rules for surviving files plus H/commands/profile-matrix.spec, A/services/{remote-isolation.spec,remote-workspaces.spec}. Search imports, template selectors, obsolete session pane state and both badge sources for no orphan references. Acceptance requires post-removal A2 and short B, inventory 93–104 preserved, no duplicates or unused code, management includes turn limit, re-pair, profile change, Retry and cleanup, and named entry creates normal remote draft.

## Risks, assumptions and open questions

- This is source-level planning. Integrated repeats of E0, real binaries, merge results, Electron screenshots, SDK guarantees and remote-pc runs remain unverified. A compatible existing SDK version, disposable test provider and frozen 2.1.4 binaries must be available for evidence. No simulated fixture can close those gates. Unverified effort or hook behavior blocks affected activation. Respect decision 33’s cheapest suitable model and 40-short-query limit per experiment lane.
- High-impact risks are user-authorized Full Auto through existing tokens, a shared default changed by explicit remote choice and unlimited work holding slots. Preserve current authentication, scope and revocation. Document that grants constrain resources, not tool power as the worker user, token lifetime until revoke, and separate operator termination. No new ceiling, token expiry or inaccessible guardrail.
- Engineering questions for E0 and integration owners: can the installed query acknowledge every edit and tier before use, can child ownership be proved through restart, and does an actual saved v1 cursor survive projection? Use E0 pass/fail branches. Validate file-sync latency and disk pressure, and reject corrupt or unwritable storage visibly. The dual-file prototype passed rollback. Verify the real worker on disposable PC data with backups before relying on it. Never downgrade remote-pc. Verify systemd scope and Windows job assignment, worker death and empty-container proof. Test form (b) on macOS, Linux without a user manager and failed job assignment. A program that detached itself before it was recorded, or one started after the last record before a worker crash, can survive form (b). Without acceptance unknown retains a slot until operator force-release, which cannot prove termination.
- **USER — scope**. Any smaller release needs an explicit choice per row above. Until then v2.1.5 waits for full scope including the real gate. Decided at Gate 2 (decision 53): Stop without a container reports ended after proving every recorded process ended. A detached program, or one started after the last record before a worker crash, can survive. The app and the worker guide state this limit (LAST owns the guide text). Until accepted, form (b) returns `unknown`.
