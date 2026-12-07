# Requirements - TASK_2026_2408_b61a

## Context

A prior cross-family review (kimi, on TASK_2026_2404_442d) raised finding 7: a lane whose
engine state is `confirmed-room` from an older probe is never checked against a fresh
usage-limit failure, even when that failure carries a parsed, still-future reset. The root
cause is the guard in `deriveLaneLimitVerdict`
(`libs/shared/src/lib/utils/lane-limit-evidence.ts:179-184`):
`if (engine.state !== 'unknown' || (lastUsageLimitAt === undefined && futureReset === undefined)) return engineVerdict;`
— local evidence (outcomes, stops) is consulted only when the engine state is already
`'unknown'`. When it is anything else, a fresh stop's `futureReset` (derived from
`LaneStopSignal.stopResetAt`, line 174-178) is computed but discarded. The parent session has
now decided finding 7's deferred question: a fresh, reset-bearing usage-limit failure must
override an older confirmed-room (or any non-`unknown`) engine verdict.

Provider reset *parsing* is not greenfield; it already exists for some providers but does not
reach the places this task needs it. `classifyLaneLimit()` in
`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts` already
resolves a `windowKey` for Claude (`claudeWindow()`, lines 364-373, matching `'five_hour'`,
`'weekly'`, or `'weekly_model:<family>'` from the "N-hour/weekly limit reached" wording — in
practice the five-hour branch matches only the literal `\b5[- ]hour\b` regex
(`lane-limit-classifier.ts:100`); other "N-hour" wordings fall through to `weekly`/`{}`, so the
fixture research in Requirement 1 AC6 must pin the real wording rather than assume every
"N-hour" phrasing is covered) and a `resetsAt` for Claude (`resolveClockTimeReset`), Codex
(`resolveClockTimeReset` on the "try again at" clock time, reset-only, no window) and
Antigravity (`resolveRelativeReset` on the "reset after/resets in" duration, reset-only, no
window). `agent-process-manager.service.ts` calls this (`classifyLaneFailure`, lines
4505-4531) and carries `limit.resetsAt` into `tracked.info.stopResetAt` (lines 4377-4381).
`limit.windowKey` is logged for debugging at line 4525, but it is not simply thrown away after
that: `classifyLaneFailure`'s result also flows into `laneLimitEvidence()` at
`agent-process-manager.service.ts:4657`, which reads `classification.windowKey`, and — because
`MODEL_POOLS` (`libs/shared/src/lib/utils/plan-limits/model-pools.ts:12-30`) contains only
`antigravity` — a Claude classification with a windowKey yields `kind: 'window'` and gets
persisted into the plan-limit ledger via `recordWindowEvidence(owner, evidence.window)`
(`agent-process-manager.service.ts:4666-4667`), which APM itself reads back at `:4354-4364`.
That ledger is owned by TASK_2026_2402_3d80 and out of bounds for this task to edit, but the
architect must know a window-kind copy already lives there so the new persisted field this task
adds does not duplicate or conflict with it. What stays the actual gap this task closes: the
window kind never reaches `AgentProcessInfo` (`agent-process.types.ts:420-425` has only
`stopReason`/`stopResetAt`), never reaches `LaneStopSignal` (`lane-limit-evidence.ts:44-51`),
never reaches the lane-outcome store, and `deriveLaneLimitVerdict` never sees it as stop/outcome
evidence. OpenCode, Ollama and Grok matchers (lines 178-189) report quota as a bare boolean with
no window and no reset at all. Copilot's own quota/rate-limit detection (`copilotPromptLimit`,
`libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts:31-32`, `kind: 'quota' |
'rate-limit'` plus a reset) already feeds `stopResetAt` the same way
(`agent-process-manager.service.ts:4378`) but lives in `acp-runtime`, which
TASK_2026_2402_3d80 owns and this task must not edit; Copilot has no window-kind granularity
either way. Kimi's adapter (`kimi-cli.adapter.ts:137`) reports
`limitReader: { state: 'no-reliable-source' }` — no usage-limit detection exists for it at all,
and the parent has decided it stays that way for this task (`decisions.md` #5): no speculative
window/reset parsing against an uncaptured error format.

Once a window kind and reset reach the live stop signal, they still do not survive past a
30-minute TTL: `LaneOutcomeRecord` (`libs/shared/src/lib/types/lane-outcome.types.ts:97-178`)
and `LaneOutcomeSummary` (`:180-212`) have no reset or window field at all, so the persisted
lane-outcomes row (evicted at 90 days / 2000 rows, not 30 minutes —
`libs/backend/lane-outcomes/src/lib/store/key-value-lane-outcome.store.ts:144-154`) cannot
carry what the live `AgentProcessInfo` map entry loses when it is deleted
(`COMPLETED_AGENT_TTL`,
`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager-helpers.ts:53-54`).
Separately, `currentLaneLimitVerdict` (`lane-limit-evidence.ts:243-262`) only re-resolves a
`recent-failure` verdict back to `unknown` when its reset is known and has passed
(`!verdict.resetEstimated`); an *estimated* reset (`signal + RECENT_FAILURE_RETRY_MS`, 15
minutes) is never re-checked, so a report read 40 minutes after the failure still shows the
15-minute estimate as if it were still in the future, even though the real block
(`RECENT_FAILURE_BLOCK_MS`, 60 minutes) is still active. These are the two defects sibling task
TASK_2026_2405_c2fb's review-response left deferred pending this capability.

## Classification

- Type: FEATURE — adds parsing, a persistence field and a verdict rule that do not exist today;
  not a defect fix to otherwise-correct existing behavior.
- Estimate: L — matches the task carrier's own `estimate` field and `decisions.md` #1's "5+
  files" table trigger (the "3 libs" phrasing is `context.md`'s Strategy section, not
  `decisions.md` #1 itself). The real footprint spans about six libs: `shared` (verdict util +
  outcome types), `persistence-sqlite` (migration), `lane-outcomes` (store row mapping),
  `cli-agent-runtime` (classifier + APM), `vscode-lm-tools` (two consumers), `lane-routing`
  (`recent-limit.ts`) — plus a schema migration, the table's explicit Full-depth trigger.
- Priority: not defined here — no priority scale is recorded in `decisions.md` or the task
  carrier.

## Scope

In scope:

- Threading the window kind `classifyLaneLimit` already computes for Claude (and a reset for
  Claude/Codex/Antigravity) past where it stops short today — a debug log
  (`agent-process-manager.service.ts:4525`) and, for Claude, a separate copy already persisted
  into the TASK_2026_2402_3d80-owned plan-limit ledger — onto the live stop signal
  (`LaneStopSignal`/`AgentProcessInfo`) and, from there, onto a persisted field of this task's
  own.
- A new numbered SQLite migration (next free number after `0088_memory_owner.ts`) adding an
  optional/nullable window-kind and reset field to the lane-outcomes row, plus the matching
  `LaneOutcomeRecord`/`LaneOutcomeSummary` type extensions (old rows read back without them,
  same precedent as `phaseKind?`).
- The `deriveLaneLimitVerdict` guard change: a known future reset (from a stop's
  `stopResetAt` or an outcome's persisted reset) overrides a non-`unknown` engine state.
  `RECENT_FAILURE_BLOCK_MS`/`RECENT_FAILURE_RETRY_MS` behavior is unchanged for the
  no-parseable-reset case.
- `currentLaneLimitVerdict`'s re-read so a 15-minute estimated reset is not reported as a
  still-future time once it is stale, while the 60-minute block end still governs whether the
  lane is actually unblocked.
- Extending window-kind matching to Codex/Antigravity/OpenCode/Ollama/Grok wording, but only
  where a real error-text sample or documented format already exists to pin as a fixture
  (`decisions.md` #7); where no such sample exists, that provider's window kind stays
  absent/`'other'`. Kimi is explicitly excluded from this (see Out of scope below).
- Updating the four named consumers (`lane-usage.report.ts`, `agent-limit-evidence.ts`,
  `recent-limit.ts`, `spawn-route-resolver.ts`) to read and surface the new fields.

Out of scope:

- Any file under TASK_2026_2402_3d80's ownership: auth-providers quota readers, the ledger,
  `plan-usage.service.ts`, shared plan-limit types, `libs/shared/src/lib/utils/plan-limits/*`,
  `acp-runtime` (including `copilotPromptLimit`), `agent-sdk`, `usage-analytics`, the frontend —
  if parsing needs one of these, stop and report to the parent instead of editing.
- The sibling branch `feat/limit-followups`'s own work: the lane-outcomes 2000-row cap, the
  workspace filter for stop records, and `$limits` RPC `includeLocalEvidence` parity — coordinate
  (merge, never rebase, if it lands first) rather than duplicate.
- Generic HTTP 429 rate-limit classification unrelated to a provider's own usage-limit wording
  (the existing Ollama/Ptah-CLI "429 + wording" guard against misreading a plain rate limit as
  quota stays as is).
- Adding any usage-limit detection to Kimi: the parent has decided it stays
  `'unknown'`/`'other'`, with no speculative parsing against an uncaptured error format
  (`decisions.md` #5) — recorded as a follow-up, not a gap this task must close.

## Requirements

### 1. Provider usage-limit window & reset parsing

Requirement: the usage-limit classification pipeline — not a new one; it affects
`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts` and its
callers — resolves, for each provider whose error wording is known, a window kind reusing the
existing `PlanWindowKind` enum (`'five_hour' | 'weekly' | 'weekly_model' | 'monthly' |
'overage' | 'other'`, `libs/shared/src/lib/types/plan-limit.types.ts:40-41`, imported
read-only per `decisions.md` #6 — not a new parallel enum) and, when the text names one, a
reset timestamp, and makes both survive past the point where they are computed today.

Acceptance criteria:

1. When `classifyLaneLimit` (or an equivalent parse) resolves a window kind and/or reset for a
   failed lane, the system shall carry both values onto the live stop record
   (`LaneStopSignal`/`AgentProcessInfo`), which neither receives today: today the window kind
   only reaches a debug log (`agent-process-manager.service.ts:4525`) and, for Claude, a
   separate copy already persisted into the TASK_2026_2402_3d80-owned plan-limit ledger
   (`laneLimitEvidence()` / `recordWindowEvidence`,
   `agent-process-manager.service.ts:4657,4666-4667`) — a ledger this task must read past, not
   duplicate or conflict with, when choosing where the new persisted field lives.
2. When a provider's wording is Claude's, Codex's or Antigravity's (the three with an existing
   matcher that already yields a window and/or reset), the system shall report that result
   using the existing parse, not a reimplementation, and it shall continue to pass every
   existing case in `lane-limit-classifier.spec.ts`.
3. When a provider's text matches no known window/reset format (OpenCode, Ollama, Grok today;
   any CLI's unrecognized wording), the system shall classify the window kind as absent, or
   `'other'` (the existing `PlanWindowKind` catch-all — not a new `'unknown'` value) when a
   value exists but does not fit the known vocabulary, with no reset, and shall never throw.
4. Kimi has no usage-limit detection today and this task adds none for it (`decisions.md` #5:
   no speculative parsing against an uncaptured error format). Its window kind shall stay
   absent/`'other'` and `limitReader` shall stay `{ state: 'no-reliable-source' }`
   (`kimi-cli.adapter.ts:137`) — both an accepted, spec-compliant outcome, not a defect.
5. When Copilot fails, the system shall read the existing `copilotPromptLimit` reset
   (`acp-runtime`, untouched by this task) without adding window-kind parsing to `acp-runtime`;
   Copilot's window kind stays absent/`'other'`.
6. Every parser or fixture added or extended by this task shall be pinned by a test using a
   real captured provider error text or a documented provider format — never an invented
   plausible-looking string (`decisions.md` #7) — per provider touched.

### 2. Persist window kind and reset with the lane outcome

Requirement: the lane-outcomes store — a new numbered migration under
`libs/backend/persistence-sqlite/src/lib/migrations/`, and
`libs/shared/src/lib/types/lane-outcome.types.ts` — gives the parsed window kind and reset a
home that survives the 30-minute `COMPLETED_AGENT_TTL` eviction of the in-memory
`AgentProcessInfo` map.

Acceptance criteria:

1. When a lane ends with a usage-limit failure that carries a parsed window kind and/or reset,
   the system shall write both onto that lane's persisted outcome row via the new migration.
2. When a lane-outcomes row predates the migration, the system shall read it back with the new
   fields absent or null (never throw, never default to a misleading value), the same contract
   `phaseKind?: PhaseKind | null` already sets (`lane-outcome.types.ts:124`, doc comment
   `:120-123`).
3. When the new fields are added to `LaneOutcomeSummary`'s `Pick<...>`, the system shall keep
   every existing field in that pick unchanged, so current readers of the summary are
   unaffected.
4. When the window kind or reset is persisted, the system shall store only an enum value and a
   numeric timestamp — never the provider's raw error text — honoring the existing privacy rule
   that outcome records hold "ids, enums and numbers only" (`lane-outcome.types.ts:6-8`).
5. When `deriveLaneLimitVerdict`'s `outcomes` input needs the new fields, the system shall widen
   its `Pick<LaneOutcomeSummary, ...>` parameter type to include them rather than reading
   outcome fields it does not declare.

### 3. `deriveLaneLimitVerdict` blocks until the known reset regardless of engine state

Requirement: the lane limit verdict in `libs/shared/src/lib/utils/lane-limit-evidence.ts`
lets a fresh, reset-bearing usage-limit failure override an older confirmed-room (or any
non-`unknown`) engine state, closing finding 7.

This is a deliberate narrowing of kimi's original finding-7 suggestion — "engine
`confirmed-room` + active recent-failure → `near-limit`", i.e. any active recent failure,
reset-bearing or not (`.ptah/specs/TASK_2026_2404_442d/review-crossfamily.md:161-164`) — down
to the parent's actual decision: only a *parsed, still-future reset* overrides; a provider with
no parse keeps engine-wins (AC2). The narrowing is intentional: widening it to any usage-limit
signal would let a transient misfiled 429 suppress a confirmed-room probe — the exact bug class
PR #1680 round 2 fixed with `RECENT_FAILURE_BLOCK_MS`
(`TASK_2026_2405_c2fb/review-response.md:112`).

Acceptance criteria:

1. When a stop's `stopResetAt` or an outcome's persisted reset is a known, still-future reset,
   the system shall return an `at-limit` verdict with that reset when `engine.state` is
   `'confirmed-room'` or `'near-limit'`. When `engine.state` is already `'at-limit'` with its
   own known `resetsAt`, the system shall report the earlier of the engine's reset and the
   stop's/outcome's reset, never a later one — a known earlier availability must never be
   hidden behind a later reset. The override applies with no freshness comparison against the
   engine's own evidence age: consistent with the function's existing `'unknown'`-engine
   semantics ("a later success does not clear it", `lane-limit-evidence.ts:110-111`), a
   days-old stop whose weekly reset is still ahead overrides a just-probed `confirmed-room` the
   same as a fresh one would; implementers must not invent a freshness gate.
2. When no reset can be parsed and the engine state is non-`unknown`, the system shall return
   the engine's own verdict unchanged, exactly as it does today (no regression to the
   already-correct case).
3. When no reset can be parsed and the engine state is `'unknown'`, the system shall keep
   applying the existing 60-minute `RECENT_FAILURE_BLOCK_MS` bound and 15-minute
   `RECENT_FAILURE_RETRY_MS` estimate, unchanged from today's behavior.
4. When this change ships, the system shall update every place that states R21.1's old "a known
   engine state always stands" rule so it no longer reads as unconditional: R21.1's canonical
   text (`.ptah/specs/TASK_2026_2404_442d/task-description.md:597-601`) and the two code
   comments that restate it — `lane-limit-evidence.ts:105-106` ("A known engine state (anything
   but `unknown`) always stands") and `recent-limit.ts:9-10` ("a known engine state always
   stands") — shall instead read, in substance: a known engine state stands, except that a
   parsed, still-future reset overrides it (AC1); with no parsed reset and a non-`unknown`
   engine, the engine verdict stands with no 60-minute block at all (AC2); with no parsed reset
   and an `unknown` engine, the existing ~60-minute `RECENT_FAILURE_BLOCK_MS` bound applies
   (AC3). This is not the same as a flat "fall back to the ~60-minute bound whenever no reset
   parses" — the no-parse + non-`unknown`-engine precondition that keeps AC2 free of any
   60-minute block must stay explicit.
5. When `deriveLaneLimitVerdict`'s existing tests in `lane-limit-evidence.spec.ts` run, the
   system shall keep passing all of them, plus new cases covering a `confirmed-room` engine
   state with a fresh, reset-bearing stop or outcome.

### 4. Non-stale wait-until / reset reporting

Requirement: a verdict's reported reset time never looks already elapsed while the lane is
still actually blocked.

Acceptance criteria:

1. When `currentLaneLimitVerdict` re-reads a `recent-failure` verdict whose reset was an
   estimate (`resetEstimated: true`) and that estimate has passed, but the lane is still inside
   the 60-minute `RECENT_FAILURE_BLOCK_MS` window, the system shall report a reset time that is
   not before `now` and is consistent with the still-active block — not the stale 15-minute
   estimate.
2. When `lane-usage.report.ts`'s `suggestedAction()` builds a `wait-until:<iso>` string from a
   verdict produced by this change, the system shall never show an ISO timestamp earlier than
   the report's own `now`.
3. When a verdict's reset is a known (non-estimated) provider reset that has passed, the system
   shall keep resolving it to `unknown` with `expired: 'reset-passed'`, exactly as
   `currentLaneLimitVerdict` does today for that case.

### 5. Local-evidence read failures stay distinguishable from a real zero

Requirement: adding the new fields does not blur `agent-limit-evidence.ts`'s existing
distinction between "could not read local evidence" and "read it, found zero."

Acceptance criteria:

1. When `readOutcomes` (or the equivalent outcomes read) fails after this change, the system
   shall still report `{ unavailable: true }`, never a false zero count, regardless of whether
   the new persisted fields are present on the rows it could have read.
2. When local evidence is read successfully and genuinely has zero usage-limit signals, the
   system shall report a real zero count, distinguishable from the unavailable case, as it does
   today.

### 6. Usage-limit failure counts are not double-counted

Requirement: `usageLimitFailures` keeps reflecting one failure per lane run, not one per
record that carries it, once outcome rows independently carry reset data.

Acceptance criteria:

1. When one failed run leaves both an outcome row and a stop record for the same failure, the
   system shall count it once in `usageLimitFailures` — either by keeping the existing
   `Math.max(outcomeSignals.length, windowLimitStops.length)` heuristic, or by a documented
   replacement proven at least as correct by a test — never by summing both records.
2. When the replacement (if any) changes the counting rule, the system's doc comment at
   `lane-limit-evidence.ts:78-83` shall be updated to describe the new rule accurately.

### 7. Consumer surfaces reflect window kind and parsed reset

Requirement: the four named consumers surface the new information where it is user-facing,
without changing behavior that is explicitly out of scope.

Acceptance criteria:

1. When `lane-usage.report.ts` builds `suggestedAction()`/`earliestPoolReset()` for a verdict
   that carries a window kind, the system shall include that window kind in the reported text
   alongside the existing reset information.
2. When `agent-limit-evidence.ts`'s `laneStops()`/`laneEvidence()`/`attachLaneEvidence()` build
   evidence from stops and outcomes that carry the new fields, the system shall pass them
   through without losing the `{ unavailable: true }` distinction from Requirement 5.
3. When `recent-limit.ts`'s `recentLimitOf()` (`:24-48`) builds the `RecentUsageLimit` fact
   (`usageLimitFailures`/`lastUsageLimitAt`/`resetsAt`/`resetEstimated`,
   `libs/backend/lane-routing/src/lib/ranking/candidate.types.ts:41`) for a verdict with a
   known window kind, the system shall include the window kind on that fact. The
   `recent-usage-limit` warning card's text itself is rendered elsewhere, by
   `recentLimitDetail` in `libs/backend/lane-routing/src/lib/brief/warnings.ts:82`; when the
   card must show the window kind, that file is covered by this AC too.
4. When `spawn-route-resolver.ts`'s `pinned-at-limit` warning fires for a pin proceeding to a
   lane held at its limit, the system shall keep that warning informational only — it shall not
   start blocking the spawn as a result of this task's changes.

## Non-functional requirements

- Security: persisted window-kind/reset fields are enums and numeric timestamps only; raw
  provider error text is never written to the outcome record or logged beyond today's existing
  debug log, honoring the documented privacy rule at `lane-outcome.types.ts:6-8`.
- Compatibility: every new field on `LaneOutcomeRecord`/`LaneOutcomeSummary` is optional or
  nullable; a row written before the migration reads back with the field absent/null, never
  throwing and never defaulting to a value that looks like real data.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| --- | --- | --- |
| Lane-routing consumers (internal pipeline) | `deriveLaneLimitVerdict` reflects the freshest usage-limit evidence, not a stale confirmed-room probe | Requirement 3's acceptance criteria and regression tests pass |
| Users reading the lane-usage report / recent-limit card | A wait-until time that is never shown as already elapsed while the lane is still blocked | Requirement 4's acceptance criteria |
| TASK_2026_2405_c2fb (sibling task owner) | Its two deferred defects (30-min TTL loss, stale wait-until) are actually closed | Requirements 2 and 4 |
| Cross-family reviewer (kimi / antigravity) | Finding 7 is resolved per the parent's decision, not re-deferred | Requirement 3 |
| TASK_2026_2402_3d80 (ownership boundary owner) | No edits land in its owned files (`acp-runtime`, plan-limit types, ledger, etc.) | Scope section's out-of-scope list holds in the diff |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Sibling branch `feat/limit-followups` touches the same two files (`agent-limit-evidence.ts`, the lane-outcomes reader) concurrently | MEDIUM | MEDIUM | Keep edits to those two files minimal; re-pull and merge (never rebase) origin/main before finishing, as `decisions.md`/context already direct |
| Loosening `deriveLaneLimitVerdict`'s guard changes behavior existing specs/snapshots did not anticipate | MEDIUM | HIGH | Run `lane-limit-evidence.spec.ts`, `recent-limit.spec.ts`, `agent-namespace.limits.spec.ts` before and after; add explicit `confirmed-room`-override regression cases |
| Two parallel window-kind vocabularies: `PlanWindowKind` has six members (`five_hour`/`weekly`/`weekly_model`/`monthly`/`overage`/`other`, `plan-limit.types.ts:40-41`) and is distinct from `PlanWindowKey` (what `claudeWindow()` returns, `lane-limit-classifier.ts:121`, mapped to a `PlanWindowKind` by `laneWindowDescriptor()`, `:379-396`) | LOW (resolved) | MEDIUM | `decisions.md` #6: reuse `PlanWindowKind` read-only, imported from the shared plan-limit types, never a parallel enum; architect still documents the `PlanWindowKey` → `PlanWindowKind` mapping for any providers this task adds matching for |
| A new migration number collides with another task adding one concurrently | LOW | MEDIUM | Claim the next unused number immediately before writing the migration file; re-check `migrations/index.ts` right before commit |

## Open questions

All three questions this document originally raised here have since been settled by the
parent session, after this document was first written; each is recorded below as resolved,
with the reasoning kept for traceability.

- Copilot and Kimi wording — Resolved (`decisions.md` #5, parent session): Copilot's
  quota/rate-limit detection stays in `acp-runtime` (out of this task's ownership boundary)
  with no window-kind granularity added. Kimi has no usage-limit detection at all
  (`limitReader: { state: 'no-reliable-source' }`, `kimi-cli.adapter.ts:137`) and this task adds
  none for it: no speculative parsing against an uncaptured error format. Kimi's window kind
  stays absent/`'other'`, recorded as a follow-up, not a gap.
- Taxonomy reconciliation — Resolved (`decisions.md` #6, parent session): the new persisted
  field reuses the existing `PlanWindowKind` (six members: `'five_hour' | 'weekly' |
  'weekly_model' | 'monthly' | 'overage' | 'other'`, `plan-limit.types.ts:40-41`), imported
  read-only — it is owned by TASK_2026_2402_3d80 and must never be edited by this task. This
  document's earlier `'five-hour'/'weekly'/'unknown'` wording was descriptive, not a literal
  type to implement. Note the distinction that motivated this question: `claudeWindow()`
  actually returns the narrower `PlanWindowKey` (`lane-limit-classifier.ts:121`), which
  `laneWindowDescriptor()` (`:379-396`) maps to a `PlanWindowKind` (including
  `weekly_model:<family>` → kind `weekly_model`). The architect still owns documenting that
  `PlanWindowKey` → `PlanWindowKind` mapping for any provider wording this task adds, and uses
  `'other'` when a provider's real value does not fit the vocabulary.
- Window-kind matching breadth — Resolved (`decisions.md` #7, parent session): today only
  Claude's wording yields a window kind; Codex and Antigravity yield a reset only; OpenCode,
  Ollama and Grok yield neither. This task extends window-kind matching to
  Codex/Antigravity/OpenCode/Ollama/Grok only where a real error-text sample or documented
  format exists to pin as a fixture; otherwise that provider's window kind stays
  absent/`'other'`. The priority is carrying the `windowKey` `classifyLaneLimit` already
  computes for Claude — dropped today at `agent-process-manager.service.ts:4525` short of
  `LaneStopSignal`/persistence — through to both, and making the verdict reset-driven block on
  it (Requirement 3). Copilot stays unparsed by this task; its quota detection lives in
  `acp-runtime`, which is off-limits.

## Handoff

- Next specialist: software-architect
- Why: the shape of the change spans a schema migration, a verdict-function contract change,
  and mapping the now-resolved taxonomy (`decisions.md` #5-#7) onto each provider's actual
  wording — a design a developer should not improvise; the requirements are stated as
  outcomes, and the design (new types, migration shape, where window-kind threading lands) is
  still the architect's call.
