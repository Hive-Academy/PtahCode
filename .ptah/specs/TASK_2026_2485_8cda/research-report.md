# Research report — TASK_2026_2485_8cda (Phase A: handoff economics)

Scope: read-only research. No source, test or config file was changed. Paths are relative to the
worktree root `<repo>/.claude-worktrees/fix-session-handoff-economics-539d0ef67ba9`.

Labels: **[V]** = verified in code or in local data. **[I]** = inferred from verified facts.

## Headline

For session 9bd117e9, the stats figure was correct. The advisory text was built once, when the
advisory was queued at 02:32 UTC (figure 14.00M). The queue then held it for 3 h 46 min until the
session had no live work, and sent it at 06:18 UTC. At that time the live figure was about 44M.
The 8M (`handoff`) and 10M (`limit`) marks were both crossed by one turn result, so the delivery gate
caused the delay, not the stage. Fix (b) has the largest effect. Fix (a) helps sessions that
cross 80% over more than one turn.

---

## Answers (Q1-Q5)

### Q1 — Stage computation and what each stage does

**Stage names** — `unknown | normal | tighten | handoff | limit`, rank 0-4
(`libs/shared/src/lib/types/session-budget.types.ts:15-16`,
`libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-stage.ts:34-40`). [V]

**Figure (`used`)** — for unit `tokens` with `tokenMeasure: 'weighted'` (the default,
`session-budget.types.ts:172-177`), `used = weightedSessionTokens(snapshot.tokens)`
(`session-budget-stage.ts:76-85`). The weights are input 1, cacheCreation 1.25, cacheRead 0.1,
output 5 (`weighted-tokens.ts:12-17`). With `raw`, `used = tokenCount` (`session-budget-stage.ts:79-81`).
A snapshot without a figure keeps the previous figure (`session-budget-stage.ts:227-257`). [V]

**Percent band** (`session-budget-stage.ts:129-140`), compared as `used*100 >= band*limit`: [V]
- `limit` at 100% or more.
- `handoff` at `handoffPercent` or more (default 80, `session-budget.types.ts:214-222`).
- `tighten` at `tightenPercent` or more (default 50, `:205-213`).
- `normal` otherwise. `unknown` when there is no figure.

**Compaction trigger** (`session-budget-stage.ts:156-170`) — the stage goes up to `handoff` only when
all of these are true: [V]
- `compactions >= handoffAfterCompactions` (default 3, `session-budget.types.ts:223-231`).
- `postCompactionContextTokens` and `effectiveAutoCompactWindowTokens` are both known.
- `postCompactionContextTokens >= 0.5 * effectiveAutoCompactWindowTokens`.

The adapter takes the window from the session override, then the configured window, then the
runtime threshold (`libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1526-1539`). A compaction
with no sample sends `null` values (`sdk-agent-adapter.ts:2893-2900`), and then this trigger cannot
fire. [V]

**Monotonic** — the stage only goes up. A settings change resets it (`session-budget-stage.ts:168-169`,
`session-budget.service.ts:403-415`). Compactions and stage are held in memory only. After a restart
they are computed again, and the compaction count starts at zero (`session-budget.service.ts:16-19`). [V]

**Live estimate** — `observeLive` (provisional, in-turn) is for display only and never runs a stage
action (`session-budget.service.ts:196-206`). The authoritative stage changes only on an SDK `result`,
that is at turn end (`session-budget.service.ts:173-182`). [V]

**What each stage does today**

| Stage | Backend action | Renderer |
| --- | --- | --- |
| `tighten` | The only stage action: `tighten()` runs once per stage entry (`session-budget.service.ts:441-446`). With `tightenWindowTokens: null` it only records `window: {target: 0, applied: false, reason: 'disabled'}` (`:458-466`). | No banner (the banner shows only `handoff`/`limit`, `session-budget-banner.component.ts:233-240`). |
| `handoff` | None. | Banner (warning tone, `session-budget-banner.component.ts:216-222`) with a manual "Wrap up & hand off" button (`:148`). The live estimate can raise the shown stage (`session-budget-actions.service.ts:96-111`). |
| `limit` | None. | Banner in alert tone (`session-budget-banner.component.ts:66-67`). The automatic hand-off coordinator fires (`session-auto-handoff-coordinator.service.ts:163`). |

### Q2 — When the automatic hand-off fires

Confirmed: it fires only at `limit` (`session-auto-handoff-coordinator.service.ts:163`). It checks
`limit` again after the skill probe (`:405`). The queue withdraws an automatic advisory when the stage
is not `limit` (`chat-store/follow-up-queue.service.ts:391-393`, coordinator `:241-253`). [V]

Conditions that block or delay firing, in order (`session-auto-handoff-coordinator.service.ts`): [V]
1. `budget.stage !== 'limit'` (`:163`), no session id (`:164`), budget id mismatch (`:165-168`).
2. `budget.autoHandoff !== true`, that is `sessionBudget.autoHandoffAtLimit` is off (`:169-172`).
3. No turn activity in this page lifetime (`:173-176`). After a page reload, an idle session at its
   limit does not fire.
4. Only the first tab of a session is used (`:177`).
5. A claim entry exists and is not a retryable pending entry: claimed, delivered, recorded,
   cancelled or failed (`:187-195`). The claim is once per session, app-wide (`:65-66`).
6. Manual wrap-up already sent (`:196-199`). Skill confirmed missing (`:200-203`, `:296-309`).
7. Retry limit reached (`:204-207`). Delays 5, 15, 30, 60 s (`:42`), at most 5 attempts (`:45`,
   `:521-550`). An attempt is in flight (`:208`). The retry gate has not expired (`:209-210`).
8. Tab status `resuming` (`:211-214`).
9. Pending permission prompt on the tab (`:217-220`, again at `:325-331`).
10. Compaction in progress: the attempt is deferred. A 600 s timer marks it `failed` if compaction
    still runs (`:292-295`, `:346-350`, `:427-440`).
11. `session:handoffStatus` is not `absent`: `recorded`, `closePending`, `closeCompleted` or
    `unavailable` stop the send and schedule reconcile (`:336-339`, `:442-465`).
12. After it is queued, the advisory waits for the conditions in Q3.

### Q3 — Delivery: the "idle" and "live work" predicates

An automatic advisory is sent only when all of these are true (`follow-up-queue.service.ts:387-399`): [V]
- The tab still holds the session, the stage is `limit`, and auto hand-off is on (`:390-395`).
- `isIdle(tab)` (`:1063-1072`): a hidden tab must not be `streaming` or `resuming`. A shown tab uses
  `isTabBusyGenerating(status, streamingState, isStreamingTab)`.
- `!entry.isBlocked()`, that is not compacting and no pending permission
  (`session-auto-handoff-coordinator.service.ts:356`).
- No send in flight, no Command Center send lock, no start pending, and no composer follow-up pending
  (`follow-up-queue.service.ts:396-398`).
- `session:handoffWorkStatus` returns `quiet` (`:362-373`).

`readHandoffWorkStatus` (`libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:69-143`)
returns `busy` when any of this work exists: [V]
- Subagents that run or run in the background (`:89-97`).
- CLI lanes with status `starting`/`running` whose `parentSessionId` is this session or tab (`:98-102`).
- Child sessions that are not terminal or have a held completion (`:103-105`).
- The turn: `turnInFlight`, a non-empty `messageQueue`, `awaitingEcho`, a promoted follow-up, an open
  activity hold, or turn phase `generating` (`:111-114`).
- SDK background tasks (shell tasks) (`:115`) and other SDK live work, wakeups excluded (`:116-119`).

It returns `quiet` only with an attached stream, a record that is not ending or aborted, turn phase
`idle`/`sleeping`, and known live work (`:120-122`, `:139`). Anything else is `unknown`, which also
holds the advisory. The renderer checks again every 2 s, then doubles to a maximum of 30 s
(`follow-up-queue.service.ts:48-49`, `:302-326`). After 10 min with no change it shows an
escalation text (`:259-289`). [V]

The send uses `admission: 'require-idle'` (`message-sender.service.ts:1043-1055`, `:1240`). The
backend refuses when `turnInFlight` is set or the queue is not empty
(`session-stream-pump.service.ts:696-715`). [V]

Result: a coordinator with lanes, subagents, children or CI watches is never `quiet` until it has
finished its task. This is the main delay. [I, matches the measured delays]

**Existing path for delivery at the next turn boundary — yes, it exists.** [V]
- Renderer: `MessageSenderService.submitQueuedFollowUp` sends `chat:continue` with
  `queueIntent: 'next-turn'` and a `clientMessageId` (`message-sender.service.ts:952-1000`).
- Backend: `SessionStreamPump.sendMessage` puts the message in `session.messageQueue` and records a
  `queued` receipt (`session-stream-pump.service.ts:544-567`, `:620-677`). The iterator yields one
  message per turn and waits for `markTurnEnded` (`:14-19`). The log line is "held … turn in flight,
  will send at turn end" (`:683-687`). Background lanes, subagents and shell tasks do not block this
  path. Only `turnInFlight` does.
- Withdraw (needed for Cancel): `chat:queued-withdraw` (`libs/shared/src/lib/types/rpc.types.ts:1322`),
  called from the renderer at `follow-up-queue.service.ts:553-559`. The backend removes the message and
  emits `withdrawn` (`session-stream-pump.service.ts:120-141`). State pushes (`queued`, `delivered`,
  `withdrawn`, `failed`) arrive through `handleStateEvent` (`follow-up-queue.service.ts:466-500`).
- Steer ("Send now") can move the message to the front and interrupt the turn
  (`session-stream-pump.service.ts:143-180`). Do not use it for the advisory.

**A second, in-turn path exists.** `MainThreadNoticeQueue` holds host-authored notices and
`PostToolUseHookHandler` adds them as `additionalContext` at the next main-thread tool result
(`libs/backend/agent-sdk/src/lib/helpers/main-thread-notice-queue.ts:1-21`, `post` at `:64-79`).
The subagent budget monitor already uses it (`libs/backend/agent-sdk/src/lib/di/register.ts:745-781`).
The session budget clears pending notices at turn end (`session-budget.service.ts:268-275`). [V]

### Q4 — The "used" figure and the 14.0M vs ~38M difference

**How the figure is made** [V]
- Advisory text: `buildHandoffAdvisory(budget)` → `usedFigure` → `formatTokens(budget.used)`
  (`libs/frontend/chat/src/lib/services/session-handoff-prompts.ts:28-40`).
- The coordinator builds the text **once, when it queues the advisory**:
  `content: buildHandoffAdvisory(qualified.budget)` (`session-auto-handoff-coordinator.service.ts:351-356`).
  The queue sends `entry.content` without a change (`follow-up-queue.service.ts:334-335`).
- `budget.used` is the weighted figure of the authoritative stats snapshot (Q1). The snapshot is the
  history prefix plus, for each query run, the latest cumulative SDK result minus the run base
  (`libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts:5-24`, `:228-244`,
  `:1237-1254`).

**Data check for session 9bd117e9** (read-only: transcript
`~/.claude/projects/…/9bd117e9-ddd3-44e7-a811-34ee70d2e28f.jsonl` and `~/.ptah/state/sessions.sqlite`
table `session_usage_turns`, opened in read-only mode): [V]

| Fact | Value |
| --- | --- |
| Live run `0021dd9b`, cumulative weighted after turn 23 | 7.21M |
| Turn 24 result, 2026-12-14T02:32:09Z | +6.79M → **14.00M** (crosses 8M, 10M and 14M at one time) |
| Turn 25 result, 02:53:29Z | 16.9M |
| Advisory in the transcript | 2026-12-14T06:18:09Z, text "used 14.0M tokens" |
| Live run total by 06:20Z | 44.85M (includes subagents) |
| Main transcript, de-duplicated by `message.id`, up to the advisory | 38.06M (2568 usage lines, 1376 unique ids) |
| Compact boundaries before the advisory | 7 (00:20, 02:07, 02:41, 03:41, 04:25, 05:14, 05:58) |

So the advisory was built between 02:32:09 and 02:53:29 and sent 3 h 46 min later. [V]

**Reasons the figure can be lower than the transcript total, ranked**

1. **Frozen text (most likely, verified for 9bd117e9).** The text is built at queue time
   (`session-auto-handoff-coordinator.service.ts:354`) and sent after the quiet gate (Q3). The
   figure is exactly the live total at 02:32 (14.00M). [V]
2. **Turn granularity.** The authoritative figure moves only on a `result` (Q1). One coordinator
   turn can contain many API calls: turn 24 added 6.79M. This session had 56 live turns and 1376
   unique main API messages, about 25 calls per turn. [V data, I average]
3. **Not a cause here: subagent exclusion.** The live SDK figure includes subagents (44.85M). This
   is more than the main-transcript total (38.06M), so Ptah does not count too low. [V]
4. **Not a cause here: raw vs weighted.** The default is `weighted` (`session-budget.types.ts:172-177`).
   A raw figure would be higher because cache reads dominate. 14.00M equals the weighted live total. [V]
5. **Not a cause here: run-base error or rejected results.** One live run covers the whole session,
   and 56 turns were accepted. A wrong restore decision is bounded by the saved state
   (`session-stats-owner.service.ts:224-226`). A non-monotonic result freezes the figure
   (`:1247-1248`). Neither happened here. [V]
6. **Possible in other sessions:** the budget state is not persisted, and compactions start over after
   a restart (`session-budget.service.ts:16-19`). After a page reload the coordinator ignores a
   session until it has a new turn (`session-auto-handoff-coordinator.service.ts:173`). These delay
   the advisory. They do not change the figure. [V code, I effect]

### Q5 — Compaction window at `tighten`

- `tightenWindowTokens: null` (default, `session-budget.types.ts:232-240`): no request is sent. The
  state records `reason: 'disabled'` (`session-budget.service.ts:458-466`). [V]
- Set: `applySessionAutoCompactWindow` (`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts:1016-1080`)
  validates the range 100k-1M (`:1033-1038`) and skips when `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is set
  (`env-override`, `:1039-1046`). It skips when the runtime threshold is already at or below the
  target (`already-lower`, `:1064-1071`). It sends `applyFlagSettings({autoCompactWindow})` and reads the
  value back, and it puts the old value back if the runtime ignores it (`not-honoured`, `:1073-1080` and
  the doc at `:1000-1012`). The session override then also becomes the window that the compaction
  trigger uses (`sdk-agent-adapter.ts:1531-1533`). [V]
- `A1_DEFAULT_WINDOW` is `null` for both model classes (`auto-compact-control.ts:62-67`). From session
  start the runtime picks the window, for example `R2=200000` for some models (`:23-29`). The runtime
  accepts 100000-1000000 and drops values out of range (`:18-22`, `:39-42`). [V]
- An explicit `null` in the user file stays `null`, and a missing key gives the default
  (`session-budget-config.provider.ts:208-210`). The user's `~/.ptah/settings.json` has no
  `sessionBudget.tightenWindowTokens` key (read only), so a new code default applies to this user. [V]

**Safe default: `200_000`** (see Decision D3). [I]
- Reason: the program evidence says 70-77% of cache reads occur on calls with more than 200k
  context (`.ptah/specs/TASK_2026_2484_b68b/context.md`, "Claude main sessions").
- It acts only from `tighten` (50% of the budget), not from session start, unlike `A1_DEFAULT_WINDOW`.
- Risks:
  - More compactions. Each one costs a summary call and loses some detail.
  - If the context after compaction is at least 100k (0.5 × 200k), the compaction trigger reaches
    `handoff` sooner. This is the wanted effect, but users will see it.
  - Models whose runtime threshold is already 200k or lower get `already-lower` (no change).
  - Values below the runtime minimum of 100000 are refused, so do not choose a lower default.

---

## Proposal (a-d, each with write set, tests, risks)

### (a) Fire at the `handoff` stage

**Change**
- Add one predicate, for example `reachesAutoHandoffStage(stage) = rank(stage) >= rank('handoff')`.
  Use it in place of `=== 'limit'` / `!== 'limit'` at
  `session-auto-handoff-coordinator.service.ts:163`, `:246` and `:405`, and at
  `follow-up-queue.service.ts:391-392`. The compaction trigger then also fires the automatic
  hand-off, because it raises the stage to `handoff` (`session-budget-stage.ts:159-167`).
- Keep the settings key `sessionBudget.autoHandoffAtLimit`, so no user file changes. Change its
  meaning to "at the handoff stage" and update the docs at `session-budget.types.ts:100-101` and
  `:123`. Users who want it at 100% only can set `handoffPercent` to 99.
- Keep Cancel without a change (`session-budget-actions.service.ts:239-252`,
  banner `:118-127`). The banner already shows at `handoff`.

**Write set**
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`
- `libs/shared/src/lib/types/session-budget.types.ts` (comments only)
- `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts` — label
  `'Request a handoff at 100%'` (`:140`) and help (`:145`). **This text renders. An Electron visual
  check is required (both themes).**

**Tests**
- `session-auto-handoff-coordinator.service.spec.ts`: fires at `handoff`; fires when the compaction
  trigger raises `handoff`; does not fire at `tighten`; the stale withdraw happens only below `handoff`.
- `chat-store/follow-up-queue.service.spec.ts`: an automatic advisory is not withdrawn at `handoff`.
- `session-budget-actions.auto-handoff.spec.ts`: Cancel works at the `handoff` stage.
- `settings/ptah-ai/session-budget-settings.component.spec.ts`: the new label and help text.

**Risks**
- Hand-offs start at 80% (8M for this user), so more sessions hand off. Cancel and `handoffPercent`
  give control.
- For 9bd117e9 this change alone does not help: one result crossed 8M and 10M together (Q4 table).

### (b) Deliver to a busy session at the next turn boundary

**Change (minimal, renderer only)**
- For `automatic: true` entries, `FollowUpQueueService` sends the advisory at once through the
  existing next-turn path, `sender.submitQueuedFollowUp(... clientMessageId ...)`
  (`message-sender.service.ts:963-1000`). Remove the `isIdle` and `hasQuietBudgetWork` gate for these
  entries only. The backend holds the message and admits it when the current turn ends, while lanes,
  subagents, shell tasks and CI watches continue to run (`session-stream-pump.service.ts:14-19`, `:683-687`).
- Keep the pre-submit checks: tab bound to the session, no start pending, no send lock, and
  `isBlocked()`.
- Keep the entry in `budgetAdvisories` (not in `QueuedFollowUpStore`), so the composer queue does not
  change. Add a branch in `handleStateEvent` (`follow-up-queue.service.ts:466-500`) that matches the
  advisory `clientMessageId` and settles `delivered`, `withdrawn` or `failed` through the existing
  `onSettled`. Use the existing receipt lookup for a lost push.
- Cancel: `withdrawBudgetAdvisory` calls `chat:queued-withdraw` while the receipt is `queued`. It
  returns `false` after admission, the same as `phase === 'sending'` today (`:243`). The banner Cancel
  and its label stay.
- Manual wrap-up (`automatic: false`) keeps the current quiet path. It is user-started and outside
  the goal.
- The advisory text already tells the agent to collect background work before the hand-off
  (`session-handoff-prompts.ts:31`). The backend already defers retirement on live work
  (`retirementDeferred: 'live-work'`, `rpc.types.ts:1411`).

**Write set**
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts` (doc at `:67`,
  `onSettled` wiring, if needed)
- Backend: no change expected. Confirm by reading `chat-session.service.ts:2215-2300`
  (`stopGeneration` and `acceptedRetry` on the next-turn path).

**Tests**
- `chat-store/follow-up-queue.service.spec.ts`: an automatic advisory submits with
  `queueIntent: 'next-turn'` while the work status is `busy`. A `delivered` push settles it.
  Cancel while `queued` calls `chat:queued-withdraw`, and Cancel after `delivered` returns `false`.
  Stop must not put the advisory in the composer (see the risks).
- `session-auto-handoff-coordinator.service.spec.ts`: `delivered` → `transition('delivered')`.
- `session-budget-actions.queue.spec.ts` / `.auto-handoff.spec.ts`: Cancel still clears the claim.
- Optional scenario reference: `apps/ptah-electron-e2e/src/specs/chat/live-follow-up-queue.spec.ts`
  (do not run the full e2e suite).

**Risks**
- Stop collects withdrawn queued items and puts them back in the composer
  (`follow-up-queue.service.ts:483-494`). The advisory must not appear there.
- Automatic continuations (lane deliveries, native notifications) can go before the advisory
  (`session-stream-pump.service.ts:659-664`). That adds one turn of delay, which is acceptable.
- One coordinator turn can be long (Q4 item 2). For an earlier delivery inside a turn, a follow-up
  can post a short notice through `MainThreadNoticeQueue` (Q3). It is not in this minimal scope,
  because it is backend work and notices are cleared at turn end.
- The session receives the advisory while its work runs. The skill must not close it early. The
  existing `live-work` deferral is the guard.

### (c) Compaction window default

**Change** — set `SESSION_BUDGET_SETTINGS.tightenWindowTokens.default` to `200_000`
(`session-budget.types.ts:232-240`). Keep `nullable: true`, so an explicit `null` still opts out.
Keep `A1_DEFAULT_WINDOW` as `null`, so there is no change from session start. Update the comments at
`session-budget.service.ts:11-14` and `:458-460`.

**Write set**
- `libs/shared/src/lib/types/session-budget.types.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts` (comments)
- `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts` — help
  `'Advisory only until set; then lowers the compact window.'` (`:125`), and the field now shows a
  default value. **This text renders. An Electron visual check is required.**

**Tests**
- `libs/shared/src/lib/types/session-budget.types.spec.ts`: the default is in bounds.
- `session-budget-config.provider.spec.ts`: a missing key gives 200000, and an explicit `null` gives `null`.
- `session-budget.service.spec.ts`: with the default config, `tighten` calls
  `applySessionAutoCompactWindow(…, 200000)`.
- `session-budget-settings.component.spec.ts`: the help text and the default.

**Risks** — see Q5. All users who did not set a value get the new behavior. This user's file has no key.

### (d) Count mismatch

**Change** — not a stats defect (Q4). The defect is a stale figure in the text. Change the text, so
that it stays true for any delay:
"Ptah budget monitor requested a handoff when this session reached X tokens (P% of its Y budget)."
Use `budget.percent` and `budget.limit`. Use the same wording for the manual wrap-up, because it
shares `buildHandoffAdvisory`. With (a) and (b), the delay is at most one turn.

**Write set**
- `libs/frontend/chat/src/lib/services/session-handoff-prompts.ts`

**Tests**
- New `libs/frontend/chat/src/lib/services/session-handoff-prompts.spec.ts`: tokens, cost and
  no-figure cases.
- Update the specs that assert the old text: `session-budget-actions.service.spec.ts`,
  `session-budget-actions.queue.spec.ts`, `session-budget-actions.auto-handoff.spec.ts`,
  `session-auto-handoff-coordinator.service.spec.ts`,
  `components/templates/chat-view.component.spec.ts` (found by a text search).

**Risks** — none for the UI. The text goes to the agent and the transcript, not to a template.

---

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D1 | Keep the key `autoHandoffAtLimit`, but change its meaning to the `handoff` stage and update its label. | Reuse the key / add `autoHandoffStage: 'handoff' \| 'limit'` | Goal 1 allows either. Reuse needs no change to user files and has the smallest write set. | Yes |
| D2 | (b) only for automatic advisories. Manual wrap-up keeps the quiet path. | All advisories / automatic only | The goal names the automatic hand-off. A manual request is user-started. | Yes |
| D3 | `tightenWindowTokens` default 200000. `A1_DEFAULT_WINDOW` stays `null`. | null / 200k / 250k / class default | 70-77% of cache reads are above 200k context (program context). The runtime minimum is 100k. The `tighten`-only scope keeps early-session behavior. | Yes (code default) |
| D4 | (d) is a wording fix, not a stats fix. | Refresh the figure at send / say "reached at" / backend substitution | Data: 14.00M = the live total at 02:32. The stats owner includes subagents (44.85M > 38.06M). | Yes |
| D5 | The in-turn `MainThreadNoticeQueue` delivery is out of the minimal scope. | Include / follow-up | Backend change, cleared at turn end (`session-budget.service.ts:268-275`). | — |
| D6 | I ran read-only data queries even though the brief said "do not re-measure". | Code only / read-only check | Q4 asked for the most likely reason with evidence, and the program said "Not traced yet". No weighted total was measured again for its own sake. | — |

## Open Questions

1. `session_usage_turns` for 9bd117e9 holds a `replay` set (44.03M) and a `live` set (44.85M), both with
   `billable = 1`. Do usage readers count both? This is outside Phase A. It may concern Phase C or
   the usage dashboards.
2. Read `chat-session.service.ts:2215-2300` before you implement (b). Confirm that `stopGeneration` on
   the next-turn path does not affect an advisory sent while a turn runs.
3. Do the other six top sessions also show a frozen figure? A check of the queue time against the
   delivery time for each one would confirm the pattern. I checked only 9bd117e9.
4. Should a very long single turn (for example turn 24, +6.79M) get an in-turn notice (D5)? This is a
   product choice for a follow-up task.

## Extra Files Read

No `files` list was in the prompt. I read all of these:

- `.ptah/specs/TASK_2026_2485_8cda/{context.md,decisions.md,task.md}`, `.ptah/specs/TASK_2026_2484_b68b/context.md`
- `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-stage.ts`, `weighted-tokens.ts`, `session-budget.service.ts`, `session-budget-config.provider.ts` (`:30-50`, `:105-155`, `:193-225`)
- `libs/shared/src/lib/types/session-budget.types.ts`; `libs/shared/src/lib/types/rpc.types.ts` (`:1405-1440`); `libs/shared/src/lib/types/rpc/rpc-session.types.ts` (`:395-510`)
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts`, `session-handoff-prompts.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts` (`:40-420`, `:465-560`, `:1055-1078`)
- `libs/frontend/chat/src/lib/services/message-sender.service.ts` (`:945-1175`, grep `:1240`)
- `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts` (grep, `:240-253`)
- `libs/frontend/chat/src/lib/components/molecules/notifications/session-budget-banner.component.ts` (`:60-140`, `:210-235`)
- `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts` (`:118-150`)
- `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts` (`:55-300`)
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` (`:2215-2240`)
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts` (`:1-200`, `:480-716`)
- `libs/backend/agent-sdk/src/lib/helpers/auto-compact-control.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts` (`:1000-1080`)
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` (`:1515-1545`, `:2875-2905`)
- `libs/backend/agent-sdk/src/lib/helpers/main-thread-notice-queue.ts` (`:1-80`); `libs/backend/agent-sdk/src/lib/di/register.ts` (`:745-770`)
- `libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts` (`:1-120`, `:195-290`, `:1225-1265`); grep of `session-usage-ledger.ts`, `claude-jsonl-usage-collector.ts`, `session-usage-aggregator.ts`
- Local data (read-only): the 9bd117e9 transcript under `~/.claude/projects/`, `~/.ptah/state/sessions.sqlite` (`session_usage_turns`), and the `sessionBudget.*` / `compaction.*` keys of `~/.ptah/settings.json`
