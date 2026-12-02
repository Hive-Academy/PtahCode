# Decisions

## D1. Turn-cap policy: configurable setting with a generous default, not a removed cap
**Decision**: Add an explicit `maxTurns?: number` field to `AISessionConfig`
(`libs/shared/src/lib/types/ai-provider.types.ts`). `calculateMaxTurns` uses
`sessionConfig.maxTurns` when set, else a named constant default raised from 200 to 1000.
Remove the `maxTokens / 1000` conversion entirely — tokens and turns are unrelated units.
Apply the same setting to child/unattended and interactive sessions: there is only one query-options
builder and no separate child code path (confirmed at `sdk-query-options-builder.ts:1922`),
so a session-type split would add a branch the codebase does not otherwise have.
**Why not remove the cap for child sessions**: an uncapped query is an unbounded-cost/compute
risk. Child sessions already have a runtime cap and a usage budget (session-child-contract.ts),
but those are wall-clock/token budgets, not a backstop against a single query turn-looping
forever. A generous, configurable turn cap is a cheap second backstop.
**Evidence**: `sdk-query-options-builder.ts:2696-2703` (bug), `:1922` (single call site), the
9 call sites listed in `context.md` that already pass an explicit `maxTurns` (unaffected).

## D2. Settle every terminal result, including `error_max_turns` and other `error_*` subtypes
**Decision**: Do not change the `Stop`/`StopFailure` hook plumbing (it is structurally scoped to
assistant-message errors per the SDK types and is also the file area the sibling branch is mid-edit
on `session-spawner.service.ts`). Instead, add a second, direct emission: wherever the raw SDK
`result` message is first observed before the `Stop`/`StopFailure` hooks would run (the point that
already feeds `ResultMessageTransformer.transform()` at `result-message.transformer.ts:19-37`),
emit the equivalent of `turnFailed` (or `turnEnded` for `success`) directly from `result.subtype`
when the hook-based event has not already fired for that query. Map `error_max_turns` to a new
`SessionEndCause` value `'max-turns'`; map other `error_*` subtypes to the existing generic error
cause. Add `'max-turns'` to the `SessionEndCause` type and `CAUSE_WORDS`/`kindOf()`
(`ai-provider.types.ts:10-29`, `session-child-outcome.ts:26-60`).
**Idempotency**: `settle()` (`session-spawner.service.ts:2560`) must become a no-op on a second
call for an already-settled session so the hook-based path and the new direct path never double-fire.
**Why not read `result.subtype` in `session-query-executor.service.ts:1849` instead**: that call site
only logs; it does not reach `SdkAdapterEvents`, and duplicating the subtype mapping in two
unrelated files would drift. The single mapping lives next to `narrowTerminalReason`.

## D3. On hitting the limit: reuse the existing handoff flow, no auto-continue
**Decision**: Do not add an automatic "continue once" turn. When `error_max_turns` is observed,
the SDK query process has already ended — there is no live turn to extend inside the same query.
Settle the session as `failed` with cause `max-turns` (D2) and let the existing parent-facing
flow take over: the parent's `<agent-lane-completed>` signal and `ptah_session_status` now report
the real state, so the parent (or a human) can resume the same worktree with a successor session,
exactly as the existing child-contract handoff recovery already does for runtime-cap/budget stops.
**Why not auto-continue**: a mid-query, SDK-level resume is not a capability the adapter has
today; building one is new surface, not a bugfix, and risks silent turn-looping if the next
"continue" turn also hits the cap. Reusing the tested handoff/resume path is lower risk and
matches the one thing the user asked to keep working: "the child's tab and the parent's view
agree."

## D4. Review family
Implementer: Claude family (backend-developer subagent). Independent review: `codex` CLI lane
(different family, confirmed room per `ptah_agent_list`) per Gate 0.1 `lane-review` mode.

## D5. Open points from the first implement attempt (handoff `toolu_01JYjpfZ9o1dTReDN3ZmhEvE.md`)
A first `backend-developer` attempt hit its budget before writing code, but produced a concrete,
line-cited design (see that handoff file) and left two open points:

- **Scope — propagate `cause` to `ptah_session_status`**: approved. Add an optional `cause?`
  field to `SessionChildSettle` and `SessionChildLastCompletion`, carry it through the completion
  envelope, and edit `session-tool-handlers.ts`
  (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tool-handlers.ts:301-307`)
  so `ptah_session_status` shows it. Goal 2 explicitly requires "the parent gets one completion
  signal with verdict failed and the cause (max-turns), and `ptah_session_status` shows the real
  state" — showing only the cause in completion text and not in session status would miss that
  requirement. In scope, additive, reversible.
- **`kindOf()` mapping for `ended` + cause `max-turns`**: `failed`, not `interrupted`.
  `interrupted` is for a user- or system-initiated stop (`parent-stop`, `handed-off`); a
  turn-cap cutoff is a failure of the query to complete on its own terms, matching how
  `error_max_turns` is already treated as an error subtype everywhere else in the codebase.
- **Accepted addition from implementation (batch A/B/C)**: the new direct emission in
  `ResultMessageTransformer` also calls `adapterEvents.takeStopCause(eventSessionId)` and
  includes `stopCause` when one exists, matching the field shape `stop-failure-hook-handler.ts`
  already uses. Accepted: keeps the two emission paths structurally identical and drains a
  pending stop cause that would otherwise go unclaimed when no hook fires.
- **Open verification item (not a decision, a task)**: the first attempt flagged that with only
  the result-path emission, `settleTurn` leaves the turn-state phase `idle`, not `failed`, so it
  did not confirm end-to-end that `ptah_session_status` actually flips from "working" to the
  correct terminal state. The successor must add this as an explicit assertion in the spawner
  spec (not just that `settle()` is called, but that the resulting `lastCompletion`/status read
  is `failed`/`max-turns`).

## D6. Codex cross-family review response (review-codex.md)

Verdict was `changes-needed`, 2 blocking + 2 non-blocking findings.

- **Finding 4 (non-blocking, fixed directly)**: `narrowTerminalReason(message) ?? (subtype === 'error_max_turns' ? 'max_turns' : null)`
  let an incidental `message.terminal_reason` outrank the `error_max_turns` subtype this
  fix exists to detect. Fixed in `result-message.transformer.ts` (`emitUnhookedFailure`):
  check `subtype === 'error_max_turns'` first. Added a regression spec: a result with
  `subtype: 'error_max_turns'` AND an unrelated `terminal_reason` still maps to `max_turns`.
- **Finding 1 (blocking) and Finding 2 (blocking)**: assigned to a fork continuing this
  session's investigation (same file:line trail as `context.md`'s root-cause section).
  Finding 1: `turnRevisionOf()` re-reads live turn-state phase inside `onTurnFailed`/
  `onTurnEnded`; once either settle path has run `settleTurn()` the phase is no longer
  `generating`, so a second, differently-timed arrival for the same turn reads
  `turnRevision: undefined` and bypasses the dedupe guard outright (it only compares when
  both sides are defined). Finding 2: `emitUnhookedFailure` only fires when
  `!hasHookSnapshot`, so a `StopFailure` hook that recorded a snapshot (null
  `terminalReason`, generic `error`) before the `error_max_turns` result arrives
  permanently blocks the correction — the parent gets `provider-error`, never `max-turns`,
  for that turn. Both are being re-examined and fixed together since they share the same
  two call sites (`result-message.transformer.ts`, `session-spawner.service.ts`
  `onTurnFailed`/`onTurnEnded`/`settle`/`turnRevisionOf`).
- **Finding 3 (non-blocking, disputed — no change)**: raising the shared default from 200 to
  1,000 for every session, not just children, was reviewed again against the reviewer's
  suggestion ("keep 200, pass an explicit higher cap where children are started"). Traced the
  child-start path (`session-spawner.service.ts` → `ChildChatSessionHostAdapter.startChildSession`
  → `ChatSessionService.startAgentChildSession`, outside `cli-agent-runtime`/`agent-sdk`) and
  found no single point in that chain that already assembles the child's `AISessionConfig` within
  this fix's scoped files — doing the split properly means threading a child-vs-interactive
  flag through a boundary this task did not otherwise touch, which is new surface, not a
  bugfix. D1's own reasoning (one query-options builder, no existing session-type branch) still
  holds; the generous default is still a per-query backstop behind the child's own runtime cap
  and usage budget, same as before. Logged as an accepted follow-up, not done here.

## D7. Implementation of the codex review's blocking findings (1 and 2)

**Finding 1 fix — carry the dedupe key on the event, don't re-derive it live**: added
`SessionTurnStateRegistry.generatingRevision(sessionId)` (`session-turn-state.registry.ts`), a
read-only accessor documented to be called only AT the point a turn's end is learned — never
later. Added `turnRevision?: number` to `SdkAdapterTurnEndedEvent`/`SdkAdapterTurnFailedEvent`
(`sdk-adapter-events.service.ts`). All three emitters now read `generatingRevision` right before
emitting, before anything else can advance the turn past `generating`: `stop-hook-handler.ts`
(after `recordStop`), `stop-failure-hook-handler.ts` (after `recordFailure`),
`result-message.transformer.ts`'s `emitUnhookedFailure` (before the `settleTurn` call on the next
line). `session-spawner.service.ts`'s `onTurnEnded`/`onTurnFailed` now pass `event.turnRevision`
straight through to `settle()` instead of calling the old `turnRevisionOf(child)`, which read
`this.turnState.get(...)` live and returned `undefined` once ANY settle path had already run
`settleTurn()` for that turn — silently bypassing the dedupe guard. `turnRevisionOf` is now
unused and was deleted; `phaseOf` is unchanged (still used elsewhere).

**Finding 2 fix — let `error_max_turns` through regardless of a hook snapshot, correct instead of
drop**: `ResultMessageTransformer.transform()`'s gate is now
`!hasHookSnapshot(sessionId) || sdkMessage.subtype === 'error_max_turns'` — a `StopFailure`
snapshot's `error` field (`SDKAssistantMessageError`) structurally has no `max_turns` member, so a
prior snapshot can never correctly represent this one subtype, and letting it block the
correction was the bug. To avoid re-notifying the parent for an ordinary turn that already
settled correctly through the hook path, `settle()`'s existing dedupe-hit branch
(`turnRevision` already recorded) no longer just returns: when the new call also carries a
`cause`, it calls a new `correctSettledCause()` that updates `registry` `lastCompletion.cause` in
place and returns, without calling the notifier again. `status`/`verdict` are never touched by
a correction, so a later, less specific event can never flip an already-settled outcome.

**Tests added**: `session-turn-state.registry.spec.ts` (`generatingRevision`),
`result-message.transformer.spec.ts` (`turnRevision` on the emitted event; `error_max_turns`
still fires despite an existing hook snapshot; a hook-coverable subtype like
`error_during_execution` still does not double-fire), `stop-hook-handler.spec.ts` /
`stop-failure-hook-handler.spec.ts` (`turnRevision` carried on the bus event),
`session-spawner.service.spec.ts` (the hook-then-result and result-then-hook orderings settle
exactly once with the corrected cause; an error before any assistant chunk, with no revision to
read, still settles once; a `Stop` deferred by background tasks still settles once the
`error_max_turns` result arrives, which never happened before this fix).

**Verification**: `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime,@ptah-extension/shared,@ptah-extension/vscode-lm-tools`
(log: `.ptah/tmp/verify-related-2.log`) and `npm run verify -- -t lint,typecheck -p` the same four
projects — see the task's final report for the pass/fail result of each.

## D8. Successor session: test-harness fix, and codex finding 3 recorded as a follow-up, not fixed here

**Test-harness fix**: `verify-related-2.log` showed 9 failing tests (3 test cases × 3 spec files:
`session-spawner.service.spec.ts`, `.start-guard.spec.ts`, `.succession.spec.ts` — the latter two
import `makeHarness`/`PARENT` from the first, so it is one shared harness). Cause: the test-only
mock `notifier.signalSessionChild` and its `envelope(turn)` helper
(`session-spawner.service.spec.ts:113,227`) never carried the new `settle.cause` field into the
returned envelope, so `lastCompletion.cause` always read back `undefined` in tests even though
production (`session-spawner.service.ts` `settle()`/`recordDelivery()`,
`lane-completion-notifier.service.ts` `buildSessionChildCompletionEnvelope()`) already propagates
`cause` correctly. Fixed by giving `envelope()` an optional `cause` parameter and having the mock
pass `settle.cause` through. Test-only change, no production code touched.

**Codex finding 3 (non-blocking) — disposition**: the parent explicitly accepted D1/D6's single
`DEFAULT_SESSION_MAX_TURNS = 1000` applied to every session (no interactive/child split) for this
PR, and asked to record the split-default idea as a follow-up rather than implement it now. Not
fixed in this PR; no code change from this note.

## D9. Second-pass review (`review-codex-2.md`): a stable per-turn id, not the raw revision counter

**Root cause confirmed**: `SessionTurnStateRegistry.commit()` (`session-turn-state.registry.ts:612-627`)
bumps `state.revision` on EVERY commit — `markGenerating`, `settleTurn`, `applySnapshot`,
`forceIdle` all call it. `generatingRevision(sessionId)` (added by D7) only returns a value while
`phase === 'generating'` (`:471-474`). The D7 fix reads it "right before" each terminal event
emits, but a terminal event is, by definition, racing the SAME `settleTurn()` call that flips the
phase away from `generating` — the loser of that race reads `undefined` (bypasses the dedupe guard
entirely: `session-spawner.service.ts:2585` only runs the check `if (options?.turnRevision !==
undefined)`) or, worse, a NEW turn's revision if `markGenerating` already re-armed
(review finding 1).

**Decision**: add a durable `openTurnRevision: number` to `TurnRecord` (`:119-125`), seeded to `0`
by `ensure()`, written ONLY by `markGenerating()` (right after `commit()`, alongside
`generatingEmitted = true`) and never touched by `settleTurn`/`forceIdle`/`applySnapshot`. Add a
public accessor `openTurnRevision(sessionId): number` (always a number, replacing
`generatingRevision`, whose phase-gated semantics caused the bug) that every terminal-event emitter
reads instead. `mergeRecords` (`rekey`, `:255-271`) merges it like `generatingEmitted`: the live
`generating` side wins if either is generating, else the max of both candidates — consistent with
"a floor never goes down". Mid-turn eviction MAY still reset it to `0` on re-seed, same as
`stopSnapshot`/`failure`/`generatingEmitted` already do (documented, accepted limitation at
`:192-201`, "self-healing" the next turn) — not a new risk this fix introduces.

**Why this closes the race**: the SDK's Agent SDK `result` message is emitted exactly ONCE per
QUERY (not per turn) — confirmed by the file's own framing of `Stop`/`StopFailure` as per-turn hook
callbacks versus `result` as the terminal stream message. So the only two sources that can ever
race for the SAME `openTurnRevision` are (a) the hook for the query's LAST turn and (b) that one
`result`. `openTurnRevision` stays frozen until the NEXT `markGenerating()` — which, for the hook
side, cannot even fire until the SDK's own loop has awaited the current turn's hook callback, so a
genuinely-new query's first turn cannot begin before this query's own hook has already read its
(still-correct) `openTurnRevision`. The residual risk (a *delayed* result overtaken by a brand-new,
unrelated LATER query on the same session id before our in-process stream consumption catches up)
would require the old query's own async generator to still be open while a new query starts on the
same session, which the host does not do.

## D10. Second-pass review: dedupe-hit corrections must never be lost to delivery ordering, and a
status FLIP needs a real re-delivery, not a silent field patch

**Root cause confirmed (finding 2)**: `settle()`'s dedupe-hit branch (`session-spawner.service.ts
:2585-2592`) calls `correctSettledCause` synchronously, which reads `this.registry.get(...)
?.lastCompletion` (`:2682-2687`) — but the ORIGINAL settle's own `notifier.signalSessionChild`
await (`:2604-2646`) may still be in flight, so `lastCompletion` is either absent or still the
PREVIOUS turn's. The correction is silently dropped, and when the original await finally resolves,
`recordDelivery` (`:2689-2730`) overwrites whatever the correction wrote. The held-completion path
has the same gap: `takeHeldCompletions` (`:1970-1994`) and `recordDelivery`'s held branch both read
`delivery.envelope`/`held.envelope` directly, so a `lastCompletion`-only patch never reaches it.

**Root cause confirmed (finding 3)**: a plain, non-deferred `Stop` (`onTurnEnded`,
`session-spawner.service.ts:2031-2058`) settles and notifies the parent as `'completed'`
immediately. When the query's one `result` later reports `error_max_turns` for that SAME turn
(the common case — the capped turn's own content is usually unremarkable; it is the QUERY's
turn-count that failed, not that turn's output), today's dedupe-hit only patches `cause` —
`status`/`verdict`/the delivered text stay `'completed'`. Goal 2 ("one completion signal with
verdict failed and cause max-turns") is not met for what is likely the MOST common way to hit the
cap.

**Decision — one mechanism for both**: replace the cause-only patch with a full corrective
re-delivery, gated by precedence, not by timing:
- Extract `settle()`'s post-dedupe body (subject build → `notifier.signalSessionChild` await →
  `recordDelivery`) into a private `deliverSettle(childSessionId, turn, status, recap, timestampMs,
  cause, source: 'hook' | 'result')`.
- `ChildRuntime.settledTurnRevision` (`:230`) becomes `settledTurn?: { revision: number; turn:
  number; finalizedBy: 'hook' | 'result' }`, written synchronously (before any `await`) both on
  first settle and on a precedence-won correction — so a slower, already-in-flight call can still
  see that it was superseded.
- `onTurnEnded` always dispatches with `source: 'hook'`. `onTurnFailed` (which is the only path
  `emitUnhookedFailure` reaches, since the result-subtype gate excludes `'success'`) dispatches
  with `source: 'result'` — **only when `ResultMessageTransformer` is the actual caller**, i.e.
  `event.turnRevision` came from `emitUnhookedFailure`, not from a real `StopFailure` hook. (Both
  currently funnel through the SAME `onTurnFailed`; the implementer must thread a `source` through
  `SdkAdapterTurnFailedEvent` so `onTurnFailed` can tell a hook-sourced failure from a
  result-sourced one — see implementation task for the exact field.)
- `deliverSettle`, on a dedupe-hit (`settledTurn.revision === turnRevision`):
  - `source: 'result'` ALWAYS wins: mark `settledTurn.finalizedBy = 'result'` synchronously, then
    run the full subject-build → notifier → `recordDelivery` flow again for the SAME `turn` number
    (no `turnsSettled` increment) with the authoritative `status`/`cause`. This is a second
    notifier call for that turn ONLY when the outcome actually changes (a dedupe-hit that is a pure
    cause refinement with no status flip, e.g. `provider-error` → `max-turns` while already
    `'failed'`, stays the lighter in-place `lastCompletion.cause` patch — no behavior change there).
  - `source: 'hook'` arriving at a dedupe-hit (should not happen given D9, but defensively) is a
    no-op.
  - `recordDelivery` itself gets one guard: if `runtime.settledTurn.finalizedBy === 'result'` and
    this call's `source === 'hook'`, skip the write — the authoritative call already landed or is
    about to, regardless of which async chain's `await` resolves first.
- This supersedes D7's "never re-notify the parent" framing for the status-FLIP case specifically:
  a corrective second signal is the only way to make `ptah_session_status` and the parent's view
  agree with reality once an incorrect `'completed'` signal already went out; the lighter, no
  re-notify path (D7) remains unchanged for a same-status cause refinement.

**Tests to add/adjust** (per the review's coverage note): the existing dedupe-hit tests around
`session-spawner.service.spec.ts:2036,2071,2104,2126,2166,2261` need the `finalizedBy`/`source`
precedence behavior asserted, plus new cases: hook-first-then-result-upgrades-to-failed (asserting
exactly one notifier call with `verdict: failed`/`cause: max-turns` reaches the parent, i.e. the
stale `'completed'` chain's `recordDelivery` is skipped even if it resolves second), the reverse
ordering, the "no revision to read" (pre-first-chunk) case now reading a stable `0`, and a held
(parent-not-live) completion whose envelope is corrected before collection.

Finding 4 (non-blocking, repeated in the second review) stays open as a follow-up, same disposition
as the first pass.

## D10 addendum — known, accepted residual gap

**KNOWN AND ACCEPTED — two consecutive pre-chunk failures can share one frozen id, and the second
is swallowed when the first was settled by its `result`.** `openTurnRevision` only moves when
`markGenerating` runs for a real assistant chunk. A turn that fails before its first chunk leaves
it where it was (`0` on a fresh session). The spawner's `settledTurn.seen` flags tell "the other
source confirming the same turn" from "a new turn from the same source", which covers the
hook-then-hook case. They cannot cover this order:

1. Turn A fails before its first chunk; its query `result` settles it first (`seen.result` is set
   for revision `0`).
2. Turn B also fails before its first chunk, so it still reads revision `0`, and its `StopFailure`
   hook arrives with `source: 'hook'`.

`settle` reads B's hook as the hook half of turn A (same revision, `hook` not yet seen), so turn B
is not counted and the parent is not signalled for it. A's `result` already finalized A, so B's
write is dropped rather than overwriting A.

Options considered: allocate a fresh per-turn id at turn open, independent of assistant chunks.
That is a new id-allocation scheme across the registry, both hook handlers and the result
transformer, and is out of scope this late in the fix; it would risk the rest of D9/D10.

The gap is narrow and self-healing. It needs two or more consecutive pre-chunk failures with the
same frozen revision, the first one settled by its `result`. Any later turn that produces a real
assistant chunk runs `markGenerating`, which bumps `openTurnRevision` to a fresh value, so the
third turn (anything after the second pre-chunk failure that streams output) settles and signals
normally again. Reversible: yes, a turn-open id can replace `openTurnRevision` later without a
contract change for the parent.

## D11. Third-pass review (`review-codex-3.md`): the D9 addendum's "narrow, accepted gap" was
actually the general case — replace write-once-by-consumption with get-or-open; per-turn
delivery ownership; rebuild (not patch) a corrected envelope

**Root cause (supersedes the D10 addendum's risk assessment)**: `openTurnRevision` (D9) is
written ONLY by `markGenerating`, i.e. only once OUR stream consumer has processed the turn's
first assistant chunk. Codex's review-codex-3.md finding 1 shows the hook (`Stop`/`StopFailure`)
runs on a separate channel from our chunk consumption and can fire BEFORE that consumption — not
just in the narrow "two consecutive pre-chunk failures" case the D10 addendum accepted, but for
ANY single ordinary query where the consumer is momentarily slower than the hook callback. The
hook then reads a stale id, the result (after consumption has caught up) reads a fresh one, and
the two sources disagree about which turn they are describing. Findings 2-4 are downstream of
that same disagreement: a timestamp-equality fallback (finding 2), a single mutable
"last-settled-turn" delivery slot that a later turn's settlement can steal from an in-flight
earlier correction (finding 3), and a held-envelope correction that patches only `cause` instead
of rebuilding the rendered text (finding 4).

**Decision — fix the identity at its source instead of patching each symptom**:
- Replace the write-once accessor with `registry.openTurn(sessionId): number`, callable by ANY of
  {`markGenerating`, the `Stop` hook handler, the `StopFailure` hook handler, the result
  transformer}: if the session's current turn is already open (not yet settled), return the
  existing id unchanged; otherwise allocate the next id, mark the turn open, and return it.
  `settleTurn`/`forceIdle` close the current turn, so the NEXT `openTurn` call allocates fresh.
  The id now depends only on "has this turn been observed by any source yet", never on
  which source, or our own consumption timing, got there first. Closes finding 1.
- Session-spawner dedup/correction keys exclusively off this id. The timestamp-equality fallback
  (`session-spawner.service.ts` ~2065/2079/2094) is kept, clearly scoped and commented, only for
  an event that truly carries no id (if any such path remains after the above) — never as a
  substitute for an id match. Closes finding 2.
- Replace the single mutable `settledTurn` field with a small `Map<turnId, DeliveryRecord>`
  (evict an entry once both it and the next turn have closed, so it cannot grow for a long-lived
  session). Every write to `lastCompletion` or a held envelope carries its source turn id and is
  rejected if a strictly newer turn id is already recorded there (monotonic ownership, enforced
  at the write, not inferred from await-resolution order). Closes finding 3.
- A correction to a held (parent-not-live) envelope re-runs the SAME envelope-building function
  used for a fresh delivery against the authoritative outcome, instead of patching one field on
  the already-built object. Closes finding 4.

**Why not another revision-counter patch**: three consecutive review passes (D7, D9/D10, this)
each closed the findings they were given and the next pass found a new race one layer underneath.
The common thread is inferring identity from a side effect of consumption timing (`state.revision`
at some observed instant) instead of giving the turn an explicit, source-independent identity.
(a) removes that inference entirely; (b)-(d) are direct, mechanical consequences of having a
trustworthy id to key off.

**Scope note**: still disjoint from the sibling branch's area (`policyFor()` and
`session-child-contract.ts`'s text array) per `context.md`'s overlap check — re-verify line
ranges before editing, since D7/D9/D10 already moved code around `session-spawner.service.ts`.

Implementation delegated to a forked session with full task context; see the next batch's report
for the diff and the regression tests added for findings 1-4.

## D12. D11 implemented. Two forks each hit their own context budget mid-investigation and handed
off; the coordinator finished both halves directly from their handoff plans.

**Part A — registry get-or-open (`session-turn-state.registry.ts`)**: `TurnRecord` gained
`turnOpen: boolean`, `openTurnId: number`, `nextTurnSeq: number`, replacing `openTurnRevision`.
`openTurn(sessionId)` get-or-opens (allocates on first ask, returns the same id to every later ask
while the turn stays open); `settleTurn`/`forceIdle` close it. `markGenerating` now calls
`this.openTurn(sessionId)` idempotently instead of writing `state.revision` directly. `mergeRecords`
merges `turnOpen`/`openTurnId`/`nextTurnSeq` the same way it already merged the D9 field. Call sites
in both hook handlers renamed `openTurnRevision` → `openTurn` (pure rename, same read point). One
call site needed more than a rename: `ResultMessageTransformer.emitUnhookedFailure` read
`openTurnRevision(eventSessionId) || openTurnRevision(sessionId)` — read-only under D9, but
`openTurn` MUTATES (opens a turn if none is open), so blindly renaming inside that `||` would have
let the first (possibly wrong) alias silently allocate a turn, making the second alias's fallback
unreachable. Fixed by adding a read-only `peekOpenTurn(sessionId): number | undefined` (never
creates a record) for the speculative first read, falling back to the mutating `openTurn(sessionId)`
— the alias `settleTurn` actually closes two lines later — only as the last resort. This exact bug
was not called out in either fork's handoff; found and fixed while finishing their plan, a reminder
that a "pure rename" claim still needs re-checking against each call site's actual control flow.

Added the finding-1 regression test (hook's `openTurn` before `markGenerating`, then
`markGenerating`, then a second `openTurn` read "from the result side" — same id throughout) and a
test re-confirming the D10 addendum's accepted gap ("two consecutive pre-chunk failures share one
frozen id") is CLOSED under D11: `settleTurn` now closes `turnOpen` regardless of whether any chunk
ever streamed, so a second pre-chunk failure opens a fresh id rather than reusing the first's.
Rewrote the old D9-era `openTurnRevision` describe block, whose assertions (`toBe(state?.revision)`,
"creates no record" for the mutating accessor) encoded D9's semantics and would have been
false under D11 regardless of the rename. `agent-sdk` scoped jest (registry + both hook specs +
result transformer spec): 133 passed, 0 failed.

**Part B — spawner delivery ownership (`session-spawner.service.ts`)**: `ChildRuntime.settledTurn`
(single slot) replaced with `settledTurns: Map<number, SettledTurn>`, keyed by turn number, both
construction sites updated. `settle()`'s dedupe-hit lookup is now a bounded linear scan (2-3 live
entries) for the entry whose `.revision` matches; after writing a new turn's entry, entries older
than the immediately-previous turn are pruned. `onTurnEnded`/`onTurnFailed`'s stale-timestamp guard
now only short-circuits an event with NO `turnRevision` at all — a real id always reaches `settle`'s
own dedupe even when two events share a millisecond (finding 2). `recordDelivery` gained a
monotonic-ownership guard as its first statement: a delivery for a turn older than
`lastCompletion.turn` already recorded is dropped, logged, never written — this, not
`correctSettledCause`, is what actually closes finding 3, because it checks the REGISTRY's
already-written state rather than runtime bookkeeping that a slow `await` chain can race.
`correctSettledCause`'s own turn-match guard was deliberately left exact (`last.turn !== turn`,
not loosened to `last.turn > turn`): the second fork's investigation found that loosening it
creates an inconsistent `lastCompletion.turn`/`.cause` pairing with no clean resolution, and the new
`recordDelivery` guard is the real fix for the race codex's own finding-3 evidence pointed at.
`correctEnvelopeCause(envelope, cause)` (new module-scope helper) rebuilds a held envelope's `.text`
and `.completion.parentSignal` by replacing the baked-in `Cause: ${old}.` substring, instead of
patching only the `cause` field (finding 4); its doc comment states the known limitation honestly:
it cannot splice in a `Cause:` line that was never rendered in the first place (only exercised by a
same-status refinement, which always has a prior cause line; the status-FLIP path is a full
re-delivery, not a cause-only patch, so it does not need this helper).

Added 3 regression tests to the existing `Stop/result turn correlation (TASK_2026_2378 D9/D10)`
describe block in `session-spawner.service.spec.ts`, one per finding 2/3/4. **Each was verified RED
against the pre-fix code, not just reasoned about**: the coordinator temporarily reverted each of
the three specific edits in turn (the timestamp-guard change, the `recordDelivery` monotonic guard,
the `correctEnvelopeCause` call), ran the matching new test alone, confirmed the exact failure the
finding predicted (finding 2: only 1 notifier call instead of 2; finding 3: `lastCompletion.turn`
read back `1` instead of `2`; finding 4: the held envelope's rendered text still said
`Cause: provider-error.`), then restored each fix before moving to the next. `cli-agent-runtime`
scoped jest (spawner + start-guard + succession + lane-completion-notifier specs): 712 passed, 0
failed, after restoring all three fixes.

**Residual, honestly stated**: finding 4's `correctEnvelopeCause` has the splice-in limitation
above (narrow, not exercised by any current call path). Finding 4 (the OTHER one — the fallback
policy being narrower than D2, from `review-codex-2.md`) remains an accepted follow-up, unchanged
from D8/D10. D1's shared `1000`-turn default for every session (not split by interactive/child) also
remains an accepted follow-up, unchanged from D6/D8. No other code in this fix's scope changed.

## D13. Fourth-pass review (`review-codex-4.md`), the user-approved final round: `changes-needed`
— NOT patched, per the parent's standing instruction not to fix after round 4, only record and escalate

**Verdict**: `changes-needed`, 2 remaining blocking findings. Both are narrower variants of
review-codex-3's findings 3/4 that D11 did not cover: in-flight/pending-delivery interleavings
rather than the already-settled or already-held cases D11 fixed.

1. **Pruning can discard a pending authoritative correction**: `session-spawner.service.ts:2735,
   2773, 2921, 2929`. If turn 1's corrected cause is still waiting on its suspended notifier call
   when turns 2 and 3 both settle, starting turn 3 deletes turn 1's `settledTurns` entry before its
   correction lands — the newer-turn guard then has nothing to compare against, and turn 1's
   notifier resolves with the stale `provider-error` instead of `max-turns`. The existing spec at
   `session-spawner.service.spec.ts:2357` only covers the case where turn 2 has already written
   `lastCompletion`, not the 3-turn eviction race.
2. **A held failure corrected mid-delivery still renders stale text**: `session-spawner.service.ts
   :2741, 2886, 2943, 2968`, `lane-completion-notifier.service.ts:1130, 1156`. When the max-turns
   result arrives before any same-turn `lastCompletion` exists (so `correctSettledCause` has
   nothing to patch) and the hook notifier later returns a held `provider-error` envelope,
   `recordDelivery`'s held branch patches only `cause`, not the full envelope — same class of bug
   as D11's finding 4, on a path D11's fix did not reach. `session-spawner.service.spec.ts:2424`
   only exercises the held-then-result ordering, not result-before-held.

**Confirmed closed**: review-codex-3's findings 1 and 2, and the already-settled/already-held
halves of findings 3 and 4, are confirmed fixed with passing regression tests (133 agent-sdk +
276 cli-agent-runtime, both scoped Jest runs green). D1/D2 (turn-cap config, `error_max_turns`
mapping) are confirmed correct and unaffected.

**Decision**: per the parent's explicit instruction, this is the final round — do not patch, do
not spawn a fix attempt. Findings recorded here; escalated to the parent for a user decision on
whether to split the PR (ship D1/D2's turn-cap fix alone, defer the settlement-correctness work)
or continue iterating past the approved review budget. The second, full-diff review lane (covering
`sdk-adapter-events.service.ts`, `sdk-message-transformer.ts`, `session-child-outcome.ts`,
`session-spawner.port.ts`, `session-tool-handlers.ts`, not in round 4's scope) was not run: the
overall merge gate already failed on round 4's own scope, so running it first was not worth the
budget without a decision from the user on how to proceed.

## D14. User decision: SPLIT. Ship D1 alone on this branch; D2-D13 preserved on a sibling branch

**Decision**: the user chose to split rather than continue past the approved review budget.
This branch (`fix/session-max-turns-stop`) now carries ONLY D1 — the turn-cap bug fix:
`libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts` (`calculateMaxTurns`,
`DEFAULT_SESSION_MAX_TURNS = 1000`, `maxTokens/1000` conversion removed) and its spec, plus the
`AISessionConfig.maxTurns` field in `libs/shared/src/lib/types/ai-provider.types.ts`. D2's
`SessionEndCause` addition (`'max-turns'`) was removed from `ai-provider.types.ts` here too —
it is meaningless without the settlement fix that reads it, and an unused union member risks an
exhaustiveness-check compile error once some other switch over `SessionEndCause` is added. All
other files (D2/D7/D9/D10/D11's settlement-correctness work: `sdk-adapter-events.service.ts`,
`session-turn-state.registry.ts`(+spec), `stop-hook-handler.ts`(+spec),
`stop-failure-hook-handler.ts`(+spec), `result-message.transformer.ts`(+spec),
`sdk-message-transformer.ts`, `lane-completion-notifier.service.ts`(+spec),
`session-child-outcome.ts`(+spec), `session-spawner.port.ts`, `session-spawner.service.ts`(+spec),
`session-tool-handlers.ts`) were reverted to `main` (`git checkout HEAD --`) on this branch.

**Why D1 alone is safe to ship**: D1 fixes the actual reported symptom (a session stopped dead at
200 turns) and is independently correct — confirmed by round 4's own "D1 and D2 sanity check"
(`review-codex-4.md`: "The builder uses the explicit `AISessionConfig.maxTurns` or the named
default of 1,000. The cap no longer derives from `maxTokens`... confirmed correct"). It does not
depend on, and is not depended on by, the settlement-correctness work: raising the cap to 1000
only makes the original `error_max_turns`-never-settles bug (this task's finding 2 in
`context.md`) rarer, not different in kind — a session can still, in principle, hit even a
1000-turn cap, and the parent still would not learn about it until D2-D13 ship. That gap is a
known, accepted limitation of shipping D1 alone, not a regression.

**Preserved work**: the full D2-D13 diff (all files above, plus every `.ptah/specs/TASK_2026_2378_c790/*`
record) is committed as WIP on a new branch `fix/session-max-turns-settle`, in a new worktree
`.claude-worktrees/session-max-turns-settle`, **not pushed, no PR**. Continue from there: round
4's 2 remaining blocking findings (above, same section) are the next work:
1. `settledTurns` map pruning can discard a pending authoritative correction when a 3rd turn
   starts before an earlier turn's suspended notifier call resolves (needs a stronger eviction
   rule than "turn age", e.g. never evict an entry with an in-flight delivery).
2. The held-envelope correction path (`recordDelivery`'s held branch, when no same-turn
   `lastCompletion` exists yet for `correctSettledCause` to patch) still does a shallow
   `cause`-only patch instead of calling `correctEnvelopeCause` to rebuild the full envelope —
   same bug class as the already-fixed finding 4, on a different code path.
A 5th codex review round is needed once both are fixed and covered by regression tests, following
the same "verify RED against pre-fix code" discipline as D11's finding tests.

## D15. Fifth-pass review (`review-codex-7.md`) finding 2: track pending delivery per promise

**Decision**: remove the `SettledTurn.deliveryPending` field. `SessionSpawnerService` now keeps a
`pendingDeliveries: WeakSet<Promise<void>>`. `trackDelivery(delivery)` adds each delivery promise
and deletes it when the promise resolves or rejects. The age prune in `settle()` keeps an entry only
while `st.delivery && pendingDeliveries.has(st.delivery)`.

**Why**: the same-status refinement branch and the hook-after-result branch replace the turn's
entry with a spread copy. The copy took `deliveryPending: true`, and the `.finally` cleared the
flag only on the old object. The corrected entry therefore stayed "pending" and was never pruned.
When pending state belongs to the promise, every copy that shares the promise also shares the state.

**Options considered**: (a) mutate the entry in place instead of spreading it. Rejected because
several branches rely on replacing the entry. (b) Re-read the current map entry in `.finally`.
Rejected because the entry can be replaced again after the delivery lands. (c) Use a WeakSet keyed
by promise. Chosen because it is not tied to entry identity and does not leak memory.

**Evidence**: the round-4 test was extended in `session-spawner.service.spec.ts`
(`[review-codex-4.md finding 1] ...`). After all deliveries are released, turns 4 and 5 settle, and
the test asserts that turn 1's entry has been reclaimed. RED was checked by making `trackDelivery`
never clear the mark (`Expected: false, Received: true`).

**Reversible**: yes, local to the spawner.

## D16. Fifth-pass review finding 4: resolve the cause at send time

**Decision**: `SessionChildSettle` gains an optional `latestCause?: () => SessionEndCause |
undefined`. The spawner's `deliverSettle` supplies it from `settledTurns.get(turn)`, but only while
that entry's `status` equals the status of this call. A status flip still goes through the D10
correction re-delivery. The notifier applies `withLatestCause(settle)` when it first builds the
envelope. It applies it again right before `sendMessageToSession`, after the `forwardTarget` await,
and rebuilds the envelope if the cause changed.

**Why**: the turn's own `result` can change a hook's cause (for example `provider-error` to
`max-turns`) while the notifier waits on the deliverable checks or the lineage read. Before this
change, the live parent received the old cause, and only the held or recorded copies were
corrected.

**Evidence**: a new test, `[review-codex-7.md finding 4] sends the cause that became
authoritative while the send waited`, is in `lane-completion-notifier.service.spec.ts`. It gates
the handoff lineage read, flips the cause to `max-turns` during the wait, and asserts on the text
passed to `sendMessageToSession` and on `envelope.cause`. RED was checked by making
`withLatestCause` return `settle` unchanged.

**Reversible**: yes; the port field is optional and additive.

## D17. Fifth-pass review finding 3: disputed and scoped, no code change

**Finding**: the result-first dedupe test passes pre-correlated turn ids and bypasses the SDK path
that gives the late hook its id.

**Decision**: no code change. The test is renamed to say that it covers pre-correlated turn ids
only (`keeps the result outcome when a stale Stop for the same pre-correlated turn id lands after
it`), and a comment points here.

**Evidence that the hook's id is taken before the `result` is read**:
- In the SDK, `sdk.mjs` `Query.readMessages` handles stdout lines in order. A `control_request` is
  sent to `handleControlRequest(e)` without an await. That call runs `processControlRequest`, then
  `handleHookCallbacks`, then the registered callback synchronously. The only await,
  `initializeWritten`, matters only before init.
- `stop-hook-handler.ts:108` and `stop-failure-hook-handler.ts:96` call `turnState.openTurn` with
  no earlier `await` inside the callback. The hook's turn id is therefore assigned while the
  hook-request line is processed, before any later stdout line (the `result`) is read. The result
  transformer runs later still, in the consumer.
- `Stop` is a blocking hook because it can return a block decision. The CLI must therefore wait for
  its response before it ends the query and writes `result`.

**Static check of the CLI (round 2, `review-codex-8.md` finding 3)**: the bundled CLI
`node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe` (v0.3.329) embeds its JS source
as text. Searched with `grep -a`. Minified names below are from that build only.
- `Nht` is exported as `executeStopFailureHooks`, `c$e` as `executeStopHooks`.
- Both `reason:"max_turns"` return sites in the query loop do the same three things in order: they
  yield a `max_turns_reached` attachment, run `yield*Po(ctx, messages, {stopHookActive})`, and
  return. Neither calls `Nht`.
- `Po` is `async function*Po(e,o,{stopHookActive:r})`. It calls `c$e(..., "turn_end_reactions")`
  and iterates it with `for await`. Block and `preventContinuation` results are logged and discarded.
  So the max-turns exit awaits a Stop-hook pass before the query generator returns.
- The SDK-output loop stores `Tt={turnCount,maxTurns}` when it sees the `max_turns_reached`
  attachment. The `subtype:"error_max_turns"` result object is built from `Tt` in the result
  construction that follows the loop.
- Every `Nht(` call site found is on an API-error terminal path, as
  `return yield X, Nht(X, A), ..., {reason: ...}`, and `Nht` is not awaited there.

**Verified statically, v0.3.329**: a max-turns exit does not call `executeStopFailureHooks`. It
runs the Stop hooks (turn-end reactions pass) and awaits them before the query returns, and the
`error_max_turns` result is built after that. On the max-turns path there is no
StopFailure-versus-result order to race.

**Still not determined**: the order of the StopFailure hook request and the `result` line on the
API-error paths. `Nht` is started before the query returns, but it is not awaited, and the code
between the call and the `control_request` write was not traced. Not observed in a live run.
If `result` can come first there, the late hook opens a new turn id and this test does not cover
it. Closing this needs a live trace of an API-error turn, or tracing `Nht`'s dispatch to the
stdout write. The same minified names may differ in another CLI version.

**Reversible**: yes. If a trace shows result-first delivery on the API-error path, correlate at the
query/turn boundary and add SDK-level tests for both orders through `openTurn`.

## D18. Sixth-pass review (`review-codex-8.md`) additional finding: resolve the text at the adapter's admission boundary

**Decision**: `AIMessageOptions` gains an optional, in-process `resolveContent?: () => string`.
`SdkAgentAdapter.sendMessageToSession` forwards it through `SessionLifecycleManager` to
`SessionStreamPump`. The pump calls it synchronously after the awaited `createUserMessage` and the
require-idle block, immediately before it builds the follow-up record and pushes to the queue. When
the text changed, `SdkMessageFactory.withText` (new, sync) replaces the string content, or the
leading text block when attachments exist, and `content` takes the new text so the held-peer and
follow-up records match. The dedupe fingerprint stays keyed on the `content` passed at call time.
The notifier replaces the D16 pre-send rebuild with an `admitText()` closure. It re-reads the cause,
rebuilds `envelope` when the cause changed, and returns its text. It is passed both as `content` and
as `resolveContent`, so the envelope the notifier returns is the one the parent queue accepted.

**Options considered**: (a) render the completion inside the adapter: rejected, the adapter would
need the notifier's envelope builder and settle types; (b) build the SDK message synchronously:
rejected, `createUserMessage` is async and shared by every send; (c) late-bound text callback: chosen,
additive and optional.

**Not changed**: the Codex and provider-session adapters read `text` synchronously at entry into
their turn input. Their later awaits (`publishTurn`, `holdPeer`) come after the input is fixed, so
call time is already their admission point.

**Evidence**:
- `session-stream-pump.service.spec.ts`, `SessionStreamPump — late-bound content (TASK_2026_2378
  D18)`: gates `createUserMessage`, flips the cause, and asserts that the queued message text and
  `heldPeer.content` carry `max-turns`.
- `lane-completion-notifier.service.spec.ts`, `[review-codex-8.md] queues and records the cause
  current at the adapter enqueue`: a fake adapter awaits a gate and then calls `resolveContent`.
- `sdk-message-factory.spec.ts`, `SdkMessageFactory.withText`: the string case and the
  leading-block case.
- RED checked: with the pump using `content` instead of `resolveContent()`, the pump test fails
  (`Received: "Cause: provider-error."`). With `resolveContent` removed from the notifier call, the
  notifier test fails (the queued text lacks `Cause: max-turns.`).

**Reversible**: yes; the option is optional and additive. Callers that do not pass it are unchanged.
