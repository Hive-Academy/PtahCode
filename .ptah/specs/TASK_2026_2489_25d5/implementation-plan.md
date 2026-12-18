# Phase A2 — In-turn session budget and handoff

Update the backend budget on every increase in assistant usage. Keep the renderer's existing live-event cadence. Give the in-turn hook first opportunity at a new crossing and let Phase A request handoff at the boundary only if the hook did not deliver it.

Scope follows TASK_2026_2489_25d5/context.md:7–36. The motivating turn lasted 38 minutes, spanned a compaction and spent 6.79M weighted tokens in 223 calls, including 0.24M from subagents (TASK_2026_2484_b68b/context.md:81–111). Phase A's research-report.md:21–65,91–194,368 explains the accounting and queue choice. Its limit-only and quiet-gate observations predate PR #1831. The code below reflects this worktree.

## Current flow

Paths use these roots throughout. **B** = `libs/backend/agent-sdk/src/lib/`, **H** = `B/helpers/`, **S** = `H/session-budget/`, **F** = `libs/frontend/chat/src/lib/services/`, **T** = `libs/shared/src/lib/types/session-budget.types.ts`. Ranges refer to current lines.

1. **Usage already exists.** H/stream-transformer.ts:633–648,775,817–819 creates one publisher per stream, binds the real SDK id at init and observes each message. H/live-session-stats-publisher.ts:48,101–122,133–203,326–370,372–462,522–567 validates assistant frames, skips synthetic and unusable data, takes the maximum of each counter per message id, groups by model and prices it. Main and subagent frames share this accumulator. One leading and one coalesced trailing update are possible across a 1,000 ms interval. A crossing inside the interval can miss a fast tool result or be cancelled by the SDK result.
2. **Two views of one owner.** B/session-stats/session-stats-owner.service.ts:228–247,527–569,632–642,842–877,917–931,1083–1155,1237–1254 freezes the history prefix, resolves a saved base once per run and adds each run's latest cumulative result less its base. Only the live build adds the current provisional rows of each run. `publishLive` replaces those rows, advances revision and rate-limits checkpoints. A null rows argument rereads the owner. A missing generation or pending prefix prevents publication.
3. **Budget today.** B/sdk-agent-adapter.ts:1354–1359,1655–1660,1909–1914,2480–2485,2812–2884 wires both callbacks even without a host listener. S/session-budget.service.ts:172–260 keeps `observeLive` display-only, comparing to the confirmed figure. It can return a stage, null to clear, or undefined to preserve. Only `observe` and `observeLoaded` accept stats into the confirmed snapshot. Loaded data skips actions. Compaction can also re-evaluate the stored figure (280–297,349–446). The current live figure alone cannot carry a stage floor through settlement.
4. **Measurement.** S/session-budget-stage.ts:47–123,129–170,182–192,227–300 compares unrounded percentages and retains a previous known figure if data is absent. Raw uses tokenCount. S/weighted-tokens.ts:12–35 weights input ×1, cache creation ×1.25, cache reads ×0.1 and output ×5. Cost uses total USD, known USD as a lower bound, or sticky weighted fallback. Compaction requires the configured count and a known post-compaction sample at least half the effective window. B/sdk-agent-adapter.ts:1523–1539,2890–2906 consumes the sample or passes nulls. H/stream-transformer.ts:1178–1181 clears context at a boundary. The predicate at B/types/sdk-types/claude-sdk.types.ts:358–366 checks only type and subtype.
5. **Settlement order matters.** H/stream-transformer.ts:861–875,1066–1176,1238–1246,1331 and H/live-session-stats-publisher.ts:208–268,464–489 clear the run estimate and timer before processing the cumulative result. The transformer offers usage to `replaceRun` or marks it incomplete. The validated result callback can be skipped. When present it publishes the budget **before** turn release. H/session-lifecycle-manager.ts:633–641 checks the token, clears the budget by canonical id and releases the pump. S/session-budget.service.ts:263–275,299–324 clears pending notices at terminal, release and disposal. Waiting until terminal to choose a route can race the renderer.
6. **Delivery.** B/di/register.ts:487,741–781,1138–1156 shares one queue between the budget and subagent monitor. S/session-budget.service.ts:72–73 currently exposes only clear. H/main-thread-notice-queue.ts:18–33,64–137 caps pending notices at four and text at 2,000 UTF-16 units. Overflow and clear notify drops. Take deletes the list synchronously. Withdraw matches one text. H/post-tool-use-hook-handler.ts:93–104,176–200,217–246 routes agent_id to a separate queue, resolves the main session id and joins notices with the run tag in additionalContext.
7. **Phase A.** F/chat-store/session-stats-aggregator.service.ts:179–230 installs live stats and liveBudgetStage separately from the confirmed budget. F/session-auto-handoff-coordinator.service.ts:190–255,291–307,363–447,461–475 qualifies a confirmed handoff or limit with autoHandoff, activity and claim checks, probes the skill and rechecks before enqueue. F/chat-store/follow-up-queue.service.ts:304–319,580–606,808–818 submits an automatic next-turn follow-up and checks eligibility. A stage drop can withdraw a queued request. A live hint cannot cancel one already sent. Resume loads through libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2847.

## Design

### One usage accumulator, two publication rates

- Add an optional synchronous backend callback for budget usage to the publisher and transformer options. Wire it alongside the four adapter live callbacks. Bind it to the current session token and owner generation. Use the canonical snapshot id for accounting. Check the lifecycle record and token for active-turn eligibility, including the tracking-id alias on first init (B/sdk-agent-adapter.ts:1429–1446). Ignore retired or idle runs for notice purposes. Leave activity, host callbacks and result broadcasting untouched.
- On a successful `recordUsage` increase, update per-model sums by the positive changes of the four counters. Keep the existing per-id maxima as the only deduplication source. Derive rows from those sums using the existing price resolver. Reset sums wherever usageById is cleared. This avoids rescanning all prior messages on each frame. Before init retain dirty usage and process it once after a successful bind. No work for identical repeats, invalid counters, empty ids or synthetic models.
- With the new callback present, move the existing dirty-row write to `publishLive` ahead of requestFlush. Deliver the returned provisional snapshot synchronously to the budget before another tool can drain. Mark rows clean only after success. The throttled flush rereads with null rows, preserving fresh context, cache and agent counts without a second write or revision. Keep the old path for callers without the callback. Retry dirty data at the next eligible flush or frame if the owner was pending. Never create an owner to fill a gap. Keep the five-second checkpoint guard, watcher cleanup and estimateShown semantics. A backend-only observation does not count as a shown renderer estimate.
- Separate active `observeInTurn` from the adapter's existing `observeLive` display projection. Only the former and a qualifying main compaction can initiate a notice. The latter projects the already accepted revision or evaluates for display only if necessary. A trailing timer, cache watcher, non-provisional settle, stale stream or repeated delivery of the same revision must never initiate an action. Isolate callback failures, warn once per failure kind and still schedule normal publication.

### Snapshot and reconciliation

- Keep the confirmed snapshot and figure intact for revision admission, missing-data fallback, rotation and resume. Retain a current provisional snapshot and full evaluated figure on the budget entry. Expose the effective backend snapshot as the live pair when current, otherwise the confirmed pair. Both include the session figure, measure, percent, stage, compaction count and source revision. Do not install a provisional figure as the renderer's confirmed sessionBudget.
- Store the highest accepted stage independently of amounts, live display logs and actedRank. Evaluate with the existing functions, then take the higher stage with this floor. Check live revisions against both accepted live and confirmed revisions. Ignore older or duplicate observations, stale owners and incompatible live measures. Preserve the A3 guard on cost measure changes. Never let an estimate select a sticky fallback for a later confirmed cost. A new measured config resets the floor and invalidates stale live data even on the first turn. Disabling clears active budget data. An auto-only toggle has no effect on measurement.
- On a main compact boundary retain all usage and the floor. Exclude parent-tool-tagged subagent boundaries from the budget callback. Increment once, evaluate the freshest eligible snapshot with that completion sample, or save the sample for the first usable observation. Preserve the trigger in the floor after consuming the sample. Null samples cannot trigger it. Keep the existing confirmed tighten path and action serialization. A live estimate can raise stage and request handoff but cannot mutate the window or run rotation. Apply tighten once when the existing action path evaluates the retained rank.
- At result, keep the existing clear-before-replace ordering. Evaluate the accepted owner snapshot from scratch for amounts and percent, using only confirmed history for missing figures. Carry the stage floor even if the result is smaller. Discard the superseded live pair. Never add an assistant delta to a cumulative result. Example with a 10M limit and 7.2M confirmed, a 1.1M estimate reaches 8.3M (83%). A reconciled 7.9M reports 79% and retains handoff. The next 0.2M starts from 7.9M and yields 8.1M.
- Keep duplicate, invalid, decreasing, zero-error and missing results on the owner's existing rejection/settlement paths. Never promote a provisional amount on failure. Clear transient state at terminal even when the callback was skipped. On stream disposal without result, retire only that stream's pending work, using a token-checked cleanup before publisher disposal. A late interrupted result must not retire a newer turn. Retain the stage for the next accepted snapshot under unchanged settings.
- Resume via prepareRun and observeLoaded. Preserve generation checks, prefix partial coverage and base selection for restored versus fresh counters. For example, prefix 6M, restored base 4M and first cumulative 5M give 7M, as does a fresh 1M run. Parallel tools from one message spend once. Distinct subagent messages count in their parent's owner when observed. Never add the monitor's estimates, tool counts or transcript totals. Unseen usage arrives through the result. Clearing one run leaves other provisional rows in live builds only.

### One automatic request per session

Use the real SDK session id and one route for both handoff and limit. Track it independently of the stage reset and tighten action. Use the existing queue with `post`, `withdraw` and `clear`. No hook protocol change.

| Event | Action and resulting route |
| --- | --- |
| First active transition from below handoff to handoff or directly to limit, budget and auto enabled | Reserve the attempt synchronously, save the exact short text and post once with onDropped. Do not await the tighten chain. If no usable figure exists, wait for a measured live figure in that turn. |
| Pending, then a second crossing, parallel result, later turn or settings reset | Never post again. The first main-thread take drains it. A subagent result cannot drain it. |
| Overflow, clear, unavailable queue or post failure | Mark boundary-owned. Never treat enqueue as delivery. Leave other producers' entries alone. |
| About to return a qualifying confirmed budget, including resume or a retained state | Before handing it to the host, settle any pending attempt synchronously. If already dropped, Phase A owns it. Otherwise withdraw the saved text. Success means undelivered and Phase A owns it. False with a successful post and no drop or previous withdrawal means taken. Mark delivered. Do this at the outward return, never inside an internal compose used to compute previous state. |
| Terminal without a published budget | Apply the same settlement before the existing clear. Retain delivery or fallback status for the next qualifying confirmed state. No synthetic user message. On interrupt or disable withdraw just this pending notice. Always run normal turn cleanup. |
| First qualifying state originates from result or load, or has already been exposed to Phase A | Reserve the boundary route before publication. Never race an existing probe, claim, cancellation or queued advisory with a later live notice. A loaded session below threshold can still cross live. |
| Hook took the notice | On all subsequent outward states set effective autoHandoff false. Keep measured stage, amount and manual controls. A later limit cannot rearm the automatic advisory. |

Use a small helper to make settlement idempotent. Guard callbacks by attempt identity. On a withdrawal fault, log once and avoid releasing a second request while delivery is uncertain. Keep the existing session-wide clear at terminal for the subagent monitor's drop handling. A delivered request means the queue was drained into the hook path. It is not proof the model followed instructions.

Keep route state on the active entry. When releasing, retain just the route for a recently released id alongside the existing bounded released-id protection (S/session-budget.service.ts:91,149–155,304–324,510–540). Restore it on a same-id rebind or load. Never retain text, tokens or callback references after settlement. Clear on disposal. This covers normal resume and idle eviction within the process. A restart or eviction beyond the 1,024-id bound loses that memory, as with the existing in-memory stage. Durable exactly-once across process restarts would require a persisted receipt shared with Phase A.

### Notice and settings

> Session budget reached an estimated 8.3M of 10M weighted tokens (83%). Finish your current step and run /session-handoff.

Use the crossing figure, including percent above 100 when applicable. For a compaction trigger use “Session handoff threshold reached after 3 compactions. Estimated spend is 6M of 10M weighted tokens (60%). Finish your current step and run /session-handoff.” Use raw tokens, USD, or weighted fallback tokens according to measure. Prefix lower bounds with “at least”. Format only finite host-owned numbers and fixed labels. Round for text only. Never interpolate tool output, paths, model text or identifiers.

Reuse T:80–105,170–254 and S/session-budget-config.provider.ts:91–153. No new setting. Both sessionBudget.enabled and sessionBudget.autoHandoffAtLimit default true. Auto off still permits measurement, tightening and manual handoff. Recheck settings on observation and withdraw an undrained request if disabled or invalidated. Re-enabling never resets a spent attempt. Preserve defaults of 50M weighted tokens, 50% tighten, 80% handoff, 100% limit and three compactions with the existing sample gate. Clarify T's autoHandoff comment as effective permission for the next-turn queue. Never change the stored preference.

## Decisions

| Decision | Options considered | Evidence and reason |
| --- | --- | --- |
| D1. Evaluate every growth synchronously, throttle host events | Existing one-second flush alone, unthrottled IPC, separate backend callback | H/live-session-stats-publisher.ts:208–220,382–439 cancels the trailing timer at result. A fast call can complete in that gap. |
| D2. Retain rank separately and replace amounts | Promote estimates to confirmed totals, roll stage back, keep a floor | B/session-stats/session-stats-owner.service.ts:1087–1125,1237–1254 owns cumulative accounting. A floor honors monotonicity without persisting an overestimate. Keep window changes on the existing action path to limit side effects. |
| D3. One attempt for both stages, expire at boundary | Carry across turns, post once per rank, withdraw then fall back | The task asks for one request. Q3/D5 and H/main-thread-notice-queue.ts:18–21,85–121 give a synchronous way to distinguish drain, withdrawal and drop. |
| D4. Gate Phase A through effective autoHandoff | New wire flag and renderer changes, suppress on post, suppress on take | F/session-auto-handoff-coordinator.service.ts:204–214,461–475 and F/chat-store/follow-up-queue.service.ts:808–818 already gate the automatic route. Suppressing on post loses the last-tool case. Reserving Phase A first on confirmed crossings avoids trying to retract accepted work. |
| D5. Keep the hook advisory self-contained | Probe from the backend, require a renderer round trip, issue a fixed instruction | F/session-handoff-skill.service.ts:12–47 probes in the renderer. Keep its missing/transient handling on fallback. The in-turn host only requests the command, with no new RPC or automatic execution. |
| D6. Defer N-call or X-weighted per-turn warnings | Add thresholds now, defer to Phase D | Program context:83–111 distinguishes API calls from tool calls and separately scopes coordinator ceilings to D. One sample does not establish thresholds across roles. A second prompt could compete with handoff. |

## Batches

Apply in order. Write sets include tests and use the path roots above. Each test list names Jest specs relative to the same roots. Run existing regressions even where no test edits are planned.

### 1. Feed the backend on each usage increase

**Write (4)** — H/live-session-stats-publisher.ts, H/live-session-stats-publisher.spec.ts, H/stream-transformer.ts, H/stream-transformer.live-stats.spec.ts.

**Read** — H/live-session-stats-publisher.ts:76–203,208–268,310–462,519–567, H/stream-transformer.ts:205–260,566–648,775–819,861–875,1175–1182,1238–1246,1320–1332, B/session-stats/session-stats-owner.service.ts:842–877,917–931,1083–1155, B/types/sdk-types/claude-sdk.types.ts:358–366, H/live-session-stats-publisher.spec.ts:205–423, H/stream-transformer.live-stats.spec.ts:492–565,738–790,850–910.

**Acceptance** — Optional usage and teardown callbacks work with a fake consumer. Two increases 10 ms apart reach it before the trailing timer. Only one leading host event fires. No duplicate owner write at flush. Id-less, synthetic, duplicate and smaller frames add nothing. Interleaved main and agent frames, cache counters, init binding, generation loss, pre-result cancellation, second turn and disposal preserve accounting. Filter tagged compact callbacks. No callback retains the existing inert/throttled behavior.

**Focused tests** — H/live-session-stats-publisher.spec.ts, H/stream-transformer.live-stats.spec.ts, B/session-stats/session-stats-owner.service.spec.ts.

### 2. Maintain a monotonic effective budget

**Write (2)** — S/session-budget.service.ts, S/session-budget.service.spec.ts.

**Read** — S/session-budget.service.ts:53–145,172–297,349–446,510–559,621–654, S/session-budget-stage.ts:34–170,182–206,227–300, S/weighted-tokens.ts:12–35, T:77–133,170–254, B/session-stats/session-stats-owner.service.ts:228–247,527–569,1237–1254, S/session-budget.service.spec.ts:154–163,228–398,399–525.

**Acceptance** — Exercise the new active observation directly. Verify first-turn and resumed snapshots, 49→50→80→100%, direct limit, estimate correction, stale and duplicate revisions, settings reset, disabled and mismatched measures, cost and partial coverage. Verify a sampled compaction before the first result and after an estimate, missing sample, no usage reset, exactly one tighten on confirmed processing and no live rotation. Preserve display-only observeLive tests.

**Focused tests** — S/session-budget.service.spec.ts, S/session-budget-stage.spec.ts, S/weighted-tokens.spec.ts, S/session-budget-config.provider.spec.ts.

### 3. Choose and settle the automatic route

**Write (5)** — S/session-budget.service.ts, S/session-budget.service.spec.ts, new S/session-budget-handoff.ts, new S/session-budget-handoff.spec.ts, T (documentation only).

**Read** — S/session-budget.service.ts:72–145,263–324,349–388,510–559,581–600, H/main-thread-notice-queue.ts:18–137, H/post-tool-use-hook-handler.ts:93–104,176–246, B/di/register.ts:741–781,1138–1156, F/session-auto-handoff-coordinator.service.ts:190–255,291–307,363–475, F/chat-store/follow-up-queue.service.ts:580–606,808–818, T:77–105,250–254.

**Acceptance** — Use the real queue. Check pending→taken, pending→withdrawn, overflow, terminal clear, throwing producer, missing queue, disabled auto, toggles, release/rebind, loaded high, result-only jump, no-result terminal and handoff→limit. Confirm delivered suppresses automatic eligibility before publication and on later snapshots. Undelivered leaves Phase A eligible and nothing stale for another turn. Verify exact unit, percent, lower-bound and compaction wording. Other producers survive targeted withdrawal.

**Focused tests** — S/session-budget-handoff.spec.ts, S/session-budget.service.spec.ts, H/main-thread-notice-queue.spec.ts, H/post-tool-use-hook-handler.spec.ts, F/session-auto-handoff-coordinator.service.spec.ts, F/chat-store/follow-up-queue.service.spec.ts.

### 4. Wire and prove the turn sequence

**Write (4)** — B/sdk-agent-adapter.ts, B/sdk-agent-adapter.spec.ts, H/stream-transformer.live-stats.spec.ts, H/post-tool-use-hook-handler.spec.ts.

**Read** — B/sdk-agent-adapter.ts:338–344,1354–1359,1429–1446,1655–1660,1909–1914,2480–2485,2812–2926, H/session-lifecycle-manager.ts:633–641, H/stream-transformer.ts:817–819,861–875,1066–1181,1238–1246,1331–1335, B/sdk-agent-adapter.spec.ts:403–415,3410–3603,3750–3784, H/post-tool-use-hook-handler.spec.ts:534–610, F/chat-store/session-stats-aggregator.service.ts:179–230.

**Acceptance** — Wire start, reused and fresh resume, and slash command, including no host listener. Drive a real owner, budget and queue through a crossing inside the throttle interval. Two concurrent main hooks and an agent hook yield one main additionalContext and preserve tags and output rewrites. Capture the result callback before terminal cleanup. Assert one of two outcomes, delivered with autoHandoff false or no drain with autoHandoff true and no leftover notice. Simulate 223 ids across compaction with subagent frames, a lower corrected result, then a second turn. Check idle background frames, interruption, late token, stream throw and release cannot post into the next turn.

**Focused tests** — B/sdk-agent-adapter.spec.ts, H/stream-transformer.live-stats.spec.ts, H/post-tool-use-hook-handler.spec.ts, S/session-budget.service.spec.ts, F/chat-store/session-stats-aggregator.service.spec.ts, F/session-auto-handoff-coordinator.service.spec.ts.

## Risks

- A provisional overestimate can leave a high stage after the corrected percent falls. Log source, revision, stage and route at transitions only. Never freeze the provisional amount. A compaction-triggered handoff can legitimately show less than 80%.
- Queue take is the strongest local delivery signal. A tool finishing before the assistant frame, an abort after take, missing skill or a model ignoring the instruction cannot be repaired by blindly sending another request. A skipped result callback also delays Phase A until a qualifying confirmed state is published.
- Settings are read on observation (S/session-budget-config.provider.ts:7–10,91–108). A change between the last observation and hook drain may arrive too late. Renderer-only manual wrap-up or cancellation state is not available to the backend. Never initiate A2 after handing the session to Phase A. Manual requests remain user-controlled.
- More owner builds and config reads cost CPU. Use incremental model totals, no extra timers and bounded logging. Check growth count, checkpoint cadence and renderer event count with the long-turn fixture. No claim of measured latency improvement until profiled.

## Lane-proposed constraints

- Backend agent-sdk plus the shared comment only. Electron first, keep other hosts and CLI consumers compatible. No renderer, storage, pricing, DI graph, hook schema, queue capacity, prompt steering or Phase A backlog changes. No new setting or transcript scan. No UI check is implicated.
- Use strict typed callbacks and existing owner validation. Fail open on observation errors. Preserve token, generation and canonical-id checks. No extra context from untrusted text. Keep batches sequential where files overlap.
- Per CLAUDE.md:63–89, future implementation lanes run one focused check at a time. Use `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` separately for libs/backend/agent-sdk and libs/frontend/chat, changed-file diagnostics and `npx eslint <changed files>`. Scope any type check to the affected tsconfig and include affected Electron and renderer consumers for shared changes. No lane verify wrapper, Nx, builds, servers or broad suites. This planning pass used read-only inspection and wrote only this document.
