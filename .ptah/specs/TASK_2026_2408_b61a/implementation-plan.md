# Implementation Plan - TASK_2026_2408_b61a

## Inputs and constraints

- Requirements used: `task-description.md` (full), `task-description-review.md` (revision round 1,
  APPROVED), `context.md`, `decisions.md` (#5, #6, #7, #9, #11), and as read-only background
  `TASK_2026_2405_c2fb/review-response.md:81,112-113,127` and
  `TASK_2026_2404_442d/review-crossfamily-response.md:11,13`.
- Corrections applied (review nits folded in):
  - (a) Copilot's prompt-limit shape is `copilot-acp-profile.ts:31-34` (kind at :32, `resetsAt` at
    :33), not `:31-32`. Not edited by this task; only its `resetsAt` is read, as today
    (`agent-process-manager.service.ts:4378`).
  - (b) `RecentUsageLimit` is the interface at `libs/backend/lane-routing/src/lib/ranking/candidate.types.ts:46`
    (fields :47-52); `:41` is the `recentLimit` field's doc comment.
  - (c) Engine `at-limit` with **no** `resetsAt` and a parsed future local reset: the verdict
    adopts that reset (Component 2, rule R3). The verdict stays `at-limit` either way.
  - (d) informational only; ignored.
- Design handoff used: none (no UI surface; `context.md` "No design phase").
- Missing decision-critical input: none. Two points the requirements leave open were settled from
  source and are listed under "Decisions" below (parsed-vs-ledger reset provenance; the 24-hour
  read window for outcome rows).

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D1 | Only a **parsed** (error-derived) reset may override a non-`unknown` engine. Stops gain `stopResetSource: 'error-derived' \| 'ledger'`; outcome rows persist only error-derived resets. | (a) treat every `stopResetAt` as overriding; (b) tag provenance | `stopResetAt` also falls back to ledger-registered resets (cooldown, owner evidence, window exhaustion) at `agent-process-manager.service.ts:4352-4381`. Those come from the same ledger the engine already reads, so letting them override a fresher `confirmed-room` probe would re-block on stale ledger state: the transient-evidence bug class of PR #1680 round 2 (`review-response.md:112`). Requirement 3 says "only a parsed, still-future reset overrides". | Yes |
| D2 | The new outcome columns hold parsed resets only, never ledger-derived ones. | persist every `stopResetAt` | A ledger-derived reset is already durable in the TASK_2026_2402_3d80 ledger and reaches the engine; persisting it again duplicates that ledger (decisions #9). | Yes |
| D3 | Window kind is stored as `PlanWindowKind` (imported type-only from `@ptah-extension/shared`). The runtime value list needed by Zod is a `satisfies readonly PlanWindowKind[]` tuple in `lane-outcome.types.ts`, with a compile-time exhaustiveness guard both ways. | (a) `z.string()`; (b) a tuple typed against `PlanWindowKind` | No runtime list of `PlanWindowKind` exists in shared (searched `PLAN_WINDOW_KIND`; none). `plan-limit.types.ts` cannot be edited. A tuple checked against the imported type is not a parallel vocabulary: adding a member to `PlanWindowKind` fails typecheck here. | Yes |
| D4 | No new provider matchers. Codex, Antigravity, OpenCode, Ollama, Grok, Copilot and Kimi get **no** window kind (field absent). `'other'` appears only when a parsed `PlanWindowKey` maps to it via `laneWindowDescriptor` (`lane-limit-classifier.ts:387-389`). | extend matchers | The classifier header lists each provider's only known wording (`lane-limit-classifier.ts:12-20`); none but Claude's names a window, and Antigravity/OpenCode/Ollama are marked "provisional". The Antigravity "reset after 144h…" duration is time-to-reset, not window length, so inferring a kind from it would be invented (decisions #7). | Yes |
| D5 | `currentLaneLimitVerdict` re-reads an **estimated** `recent-failure` verdict: once `lastUsageLimitAt + RECENT_FAILURE_BLOCK_MS <= now` it becomes `unknown` / `expired: 'block-elapsed'`. Otherwise a `resetsAt` before `now` is clamped to `now`. | (a) report the block end `signal + 60 min`; (b) clamp to `now` | Requirement 3 AC3 freezes `deriveLaneLimitVerdict`'s estimate (`Math.max(active + RECENT_FAILURE_RETRY_MS, now)`, `lane-limit-evidence.ts:215`). The re-read promises "the same answer `deriveLaneLimitVerdict` gives at that time" (`:240`). Option (a) would make the two disagree. When `active` exists it equals `lastUsageLimitAt`: every filter at `:204-207` is a lower bound, so the newest signal passes whenever any signal does. | Yes |
| D6 | When the engine is `at-limit`, the verdict keeps the engine's `state`/`basis` and only lowers `resetsAt`: `min(engine, local)`, or local when the engine has none. | switch the basis to `recent-failure` | `recent-limit.ts` maps a `recent-failure` `at-limit` verdict to `near-limit` (`applyRecentLimits`, R21.1). Switching the basis would downgrade an engine `at-limit` lane in routing. | Yes |
| D7 | The `wait-until:<iso>` action grammar stays unchanged. The window kind goes in a new optional row field and in the `why` text. | append `:<kind>` to the action | `wait-until:<time>` is a documented contract (`apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md:38`), and the ISO value already contains colons. | Yes |
| D8 | Outcome rows are read over the existing 24-hour evidence window. The read range is not widened. | widen `readOutcomes` past 24 h | `DEFAULT_LANE_EVIDENCE_WINDOW_MS` = 24 h (`agent-limit-evidence.ts:36`). The read is `now - windowMs` (`:349`), and the sibling branch `feat/limit-followups` owns changes to that reader. Older parsed resets are still covered by the ledger's error-derived owner evidence (`review-response.md:81`). Known limitation, recorded. | Yes |
| D9 | Restored session refs (`CliSessionReference`, `lane-restore.ts:58-80`, `agent-events.ts:699-703`) do not get the new stop fields. | thread them too | The outcome row is the durable home. A restored stop without `stopResetSource` reads as non-parsed: the engine stands, and the persisted outcome row still supplies the override. | Yes |
| D10 | A Copilot `rate-limit` prompt error that carries a `resetsAt` counts as a parsed reset. It may override `confirmed-room` until that reset. | exclude Copilot `rate-limit` | That value is a provider-stated reset (`copilotPromptLimit`, read at `:4289-4291,4378`). The PR #1680 bug was an unbounded block with **no** reset; a short, known reset is honest. | Yes |

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| The guard returns the engine verdict for any non-`unknown` state and discards `futureReset` | `libs/shared/src/lib/utils/lane-limit-evidence.ts:174-184` | Rewrite point for Requirement 3 |
| `futureReset` = newest future `stopResetAt` among usage-limit stops; a spec pins "latest future reset wins" | `lane-limit-evidence.ts:174-178`; `lane-limit-evidence.spec.ts:166-175` | Keep "latest" among local resets; apply "earlier" only between engine and local (AC1) |
| Estimated reset `Math.max(active + RECENT_FAILURE_RETRY_MS, now)`; 60-min block filter | `lane-limit-evidence.ts:202-218`, constants `:23,:33` | Unchanged (Requirement 3 AC3) |
| A passed-reset cutoff is built from stops only | `lane-limit-evidence.ts:195-200` | Extend to outcome rows with a persisted reset (closes the residual defect at `review-response.md:81`) |
| Count = `Math.max(outcomeSignals, windowLimitStops)`; doc `:78-83` | `lane-limit-evidence.ts:160-167` | Keep the heuristic (Requirement 6 AC1); update the doc for outcome survivors |
| `currentLaneLimitVerdict` returns estimated verdicts untouched | `lane-limit-evidence.ts:243-262`; spec `:338-342` asserts this a day later | Behaviour change (D5); that spec assertion is rewritten |
| Stale "known engine state always stands" comments | `lane-limit-evidence.ts:104-106`; `libs/backend/lane-routing/src/lib/pipeline/recent-limit.ts:7-10` | Requirement 3 AC4 text |
| R21.1 canonical text | `.ptah/specs/TASK_2026_2404_442d/task-description.md:597-601` (present in this worktree) | Requirement 3 AC4 doc edit |
| `LaneStopSignal` has `stopReason`, `stopResetAt`, `at`, `model` | `lane-limit-evidence.ts:44-51` | Add `stopWindowKind?`, `stopResetSource?` |
| `LaneLimitVerdict` shape | `lane-limit-evidence.ts:70-91` | Add `windowKind?: PlanWindowKind` |
| `PlanWindowKind` six members; re-exported from shared root | `libs/shared/src/lib/types/plan-limit.types.ts:39-41`; `libs/shared/src/index.ts:36` | Type-only import (decisions #6) |
| `AgentProcessInfo.stopReason` / `stopResetAt` | `libs/shared/src/lib/types/agent-process.types.ts:414-425` | Add `stopWindowKind?`, `stopResetSource?` next to them |
| `LaneOutcomeRecord` optional-nullable precedent (`phaseKind?`, calibration fields); `LaneOutcomeSummary` Pick | `libs/shared/src/lib/types/lane-outcome.types.ts:120-124,166-178,180-212`; privacy rule `:6-8` | Two new optional nullable fields, appended to the Pick |
| Classifier result: `windowKey?`, `modelScope?`, `resetsAt?` (error-derived, capped at 8 days) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:118-128,248-252` | Source of parsed reset and window key |
| `PlanWindowKey` → `PlanWindowKind` mapping, exported | `lane-limit-classifier.ts` `laneWindowDescriptor` (`:379-396`) | Reuse; do not reimplement |
| Claude window fixtures already pinned (5-hour, weekly, weekly_model) | `lane-limit-classifier.spec.ts:34,46,52,382` | No new matcher fixtures (D4) |
| Stop fields set from `copilotLimit?.resetsAt ?? limit?.resetsAt ?? min(registeredResets)` | `agent-process-manager.service.ts:4352-4381` | Set `stopResetSource`/`stopWindowKind` in the same object literal |
| Continuation clears stop fields | `agent-process-manager.service.ts:3589-3590` | Clear the new fields there too |
| Window evidence → ledger (`laneLimitEvidence`, `recordWindowEvidence`) | `agent-process-manager.service.ts:4657,4666-4667`, read back `:4354-4364` | Left untouched; the new field is per-run local evidence, not ledger state |
| Outcome writer builds the record from `info`; `failureClass` = `usage-limit` when `failureKind === 'quota'` or `rateLimited` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:40,120,124,139` (not `:113`, which is `calibrationProposalConfidence`); `limits/lane-failure-class.ts:28-29` | Write the new fields here, gated on `failureClass === 'usage-limit'` |
| Migration precedent (nullable `ALTER TABLE ADD COLUMN`, spec checks pre-migration row); head is 0088 locally and on `origin/main` | `persistence-sqlite/src/lib/migrations/0079_lane_outcome_calibration.ts` and `.spec.ts`; `migrations/index.ts:575-579` | New `0089_lane_outcome_limit_reset` |
| SQLite column map; Zod row schema with `.nullable().default(null)` | `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts:55-79`; `lane-outcome.schema.ts:95-120` | Add two entries each |
| Hand-written CREATE TABLE fixtures | `sqlite-lane-outcome.store.spec.ts:62-64`; `write/pipeline.test-support.ts:153-155`; expected record `write/outcome-write-pipeline.spec.ts:85-90` | Update fixtures |
| Reader returns whole rows (no summary mapper) | `lane-outcome-reader.service.ts:93-109,198-206` | No reader change needed |
| Stops for evidence are built in `laneStops` | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:105-127` | Two additive spreads |
| Router stops come from that evidence | `namespace-builders/route-namespace.builder.ts:189` (`evidence.usageLimitStops`) | Routing receives the new stop fields with no change of its own |
| Lane-usage report: `earliestPoolReset`, `suggestedAction` `wait-until`, stop listing | `mcp-core/tools/lane-usage.report.ts:480-496,498-539,84,429`; row type `:103-143`; `whyOf` `:242-270`; `verdictCore` `:738-752` | Component 7 |
| Verdicts are re-read at `now` before reporting | `lane-usage.report.ts:199-204`; `mcp-core/agent-limit.state.ts:211-221` | D5 reaches every report through `currentLaneLimitVerdict` |
| `recentLimitOf` / `applyRecentLimits` (recent-failure → `near-limit`) | `recent-limit.ts:24-48,55-66` | Add `windowKind` to the fact; mapping unchanged |
| Warning detail text | `libs/backend/lane-routing/src/lib/brief/warnings.ts:52-62` (call `:82`) | Append the window kind |
| `pinned-at-limit` fires only on the router's `pin-held` / `at-limit` | `mcp-core/spawn-route-resolver.ts:298-302,336-338` | The override yields `near-limit` in routing, so no source change; regression spec only |

## Architecture decision

- **Chosen approach:** carry the classifier's existing parse forward through the stop record, the outcome row and the verdict. Do not rewrite it.
  1. **APM.** Stamps `stopWindowKind` and `stopResetSource` on `AgentProcessInfo`.
  2. **Outcome writer.** Copies the window kind and the parsed reset onto the lane-outcome row, through migration 0089.
  3. **`laneStops`.** Copies the two stop fields into `LaneStopSignal`.
  4. **`deriveLaneLimitVerdict`.** Gains a provenance-aware override:
     - a parsed future reset makes `confirmed-room`/`near-limit` `at-limit`;
     - it lowers an `at-limit` engine's reset;
     - `unknown`-engine behaviour is unchanged except that outcome rows also supply resets.
  5. **`currentLaneLimitVerdict`.** Re-resolves stale estimates.
  6. **Consumers.** Surface `windowKind`.
- **Rationale:** each requirement maps to one boundary that already exists. No new service, port, token or RPC is needed:
  - parse → classifier (unchanged);
  - live → `AgentProcessInfo`;
  - durable → lane-outcomes row;
  - rule → the one shared verdict function;
  - surfaces → the four consumers.
- **Rejected alternatives:**
  - **Read the window kind back from the plan-limit ledger.** The ledger is owned by TASK_2026_2402_3d80 and is owner-scoped, not run-scoped. It also stores only Claude window evidence and pool owner marks.
  - **A separate "lane limit events" table.** It would duplicate `lane_outcome_records`, which already has one row per run and a 90-day retention.
  - **An unconditional engine override.** It would reintroduce the PR #1680 transient-evidence class (D1).
- **Assumptions:**
  - A1: the outcome writer runs after the APM exit handler has assigned the new `tracked.info` fields at `:4369-4381`. Check: trace the caller of `enqueueLaneCompletionOutcome` (the lane completion notifier) and confirm that it reads `info` after the exit handler. If it reads an earlier snapshot, pass the fields from the same `info` object that carries `failureKind`, which the writer already reads at `:124`.
  - A2: the key-value and in-memory outcome stores parse rows through `lane-outcome.schema.ts`, so `.default(null)` covers old rows. Check `key-value-lane-outcome.store.ts` and `in-memory-lane-outcome.store.ts`. If either keeps its own field list, add the two fields there.
  - A3: `laneWindowDescriptor` is reachable from `agent-process-manager.service.ts` (same library, exported). Check the import list at `:201`.
- **Effect on existing code:**
  - Behaviour changes only in the following cases:
    - (i) A non-`unknown` engine plus a parsed future local reset.
    - (ii) Outcome rows with a persisted reset now act as reset evidence and as the passed-reset cutoff.
    - (iii) Estimated verdicts re-read after 15 minutes. Their reset is clamped to `now`, and they expire with `block-elapsed` after 60 minutes.
  - One existing spec assertion changes on purpose (review round 2, finding 7, Minor — corrected from "three... change" to avoid implying all three are rewritten):
    - `lane-limit-evidence.spec.ts:342`: an estimated verdict at `NOW + DAY` now becomes `block-elapsed`.
    - `:70-78` and `:56-68` are unaffected and stay as they are, because neither case has a reset.
  - The ledger, `acp-runtime`, plan-limit types and utils, frontend, `agent-sdk` and `usage-analytics` are untouched.

## Component specifications

### 1. Shared contracts (types)

- **Purpose:** declare the new optional fields once, in shared.
- **Responsibilities:**
  - **`agent-process.types.ts`.** Add to `AgentProcessInfo`, next to `stopResetAt` (`:424-425`):
    - `stopWindowKind?: PlanWindowKind`
    - `stopResetSource?: LaneStopResetSource`
    - `export type LaneStopResetSource = 'error-derived' | 'ledger'`, beside `LaneStopReason` (`:468`).
    - Use a type-only import of `PlanWindowKind` from `./plan-limit.types`. The file already imports `QuotaOwnerRef` from there (`:11`).
  - **`lane-outcome.types.ts`.** Add to `LaneOutcomeRecord`:
    - `limitWindowKind?: PlanWindowKind | null` and `limitResetAt?: number | null`.
    - Doc comment for both: migration 0089; null or absent for older rows and non-usage-limit runs; the reset is a parsed provider reset only, Unix ms.
    - Append both names to `LaneOutcomeSummary`'s Pick. Leave every existing member unchanged (Requirement 2 AC3).
    - Export `LANE_LIMIT_WINDOW_KINDS = ['five_hour','weekly','weekly_model','monthly','overage','other'] as const satisfies readonly PlanWindowKind[]`.
    - Add a type-level guard so a `PlanWindowKind` member missing from the tuple fails typecheck (D3).
- **Verified contracts:** `agent-process.types.ts:11,414-425,468`; `lane-outcome.types.ts:6-8,120-124,177-212`; `plan-limit.types.ts:39-41`.
- **Dependencies:** `shared/types` → `shared/types` only. No new library edge.
- **Integration points:** Components 2–7.
- **Failure behaviour:** type-only; no runtime path.
- **Quality requirements:** the persisted fields hold an enum value and a number only (privacy rule `:6-8`).
- **Verification seam:** `typecheck` on `shared`, plus the guard compiling.
- **Files:**
  - MODIFY `C:\projects\PtahCode\.claude-worktrees\feat-limit-window-reset-66c94fb17954\libs\shared\src\lib\types\agent-process.types.ts`
  - MODIFY `...\libs\shared\src\lib\types\lane-outcome.types.ts`

### 2. Verdict rule (`deriveLaneLimitVerdict` / `currentLaneLimitVerdict`)

- **Purpose:** the single place where local evidence changes a verdict (`lane-limit-evidence.ts:1-12`).
- **Responsibilities:**
  - **Input widening.** `LaneStopSignal` gains `stopWindowKind?: PlanWindowKind` and `stopResetSource?: LaneStopResetSource`. The `outcomes` Pick widens to add `'limitWindowKind' | 'limitResetAt'` (Requirement 2 AC5). `LaneLimitVerdict` gains `windowKind?: PlanWindowKind`.
  - **Window filter.**
    - Outcomes mirror the stop rule (`:130-137`): keep a row when `endedAt >= since`, or when it is `failureClass === 'usage-limit'` with a finite `limitResetAt > now`.
    - Add `windowOutcomes` (`endedAt >= since`) for the counts and for `lastUsageLimitAt`. Compute `lastSuccessAt` from `windowOutcomes`, not from the unfiltered `outcomes` (review round 2, finding 6, Minor) — otherwise an out-of-window survivor row (kept alive only because it still blocks) could set a `lastSuccessAt` the window-based counts never see.
    - Requirement 6: survivors are not counted. Keep the `Math.max` heuristic and update the doc at `:78-83` to say "outcome rows and stops older than the window that still block are not counted".
  - **Local resets.**
    - `anyFutureReset` = the newest future reset among usage-limit stops (any source) and usage-limit outcomes (`limitResetAt`). Outcome resets are parsed by construction (D2).
    - `parsedFutureReset` = the same set, restricted to stops with `stopResetSource === 'error-derived'` plus outcomes.
    - Each carries the `windowKind` of the record that supplied it. On a tie (same reset timestamp), prefer a candidate that carries a `windowKind` over one that does not (review round 2, finding 6) — a restored session ref without `stopWindowKind` (D9) must not shadow the same run's persisted outcome row, which does carry `limitWindowKind`.
  - **Rules, in order:**
    - **R1.** Engine `confirmed-room` or `near-limit`, with `parsedFutureReset` defined, returns:
      `{ verdict: 'at-limit', basis: 'recent-failure', provenance: 'error-derived', resetsAt: parsedFutureReset, windowKind?, ...counts }`.
      There is no freshness gate (Requirement 3 AC1).
    - **R2.** Engine `confirmed-room` or `near-limit`, with no parsed reset, returns `engineVerdict` unchanged (AC2). The only difference is the counts, which already exist today.
    - **R3.** Engine `at-limit` with `parsedFutureReset` defined returns `engineVerdict` (engine `state` and `basis` kept, D6), where `resetsAt` is:
      - `parsedFutureReset` when the engine reset is non-finite, **or** finite but already elapsed (`engine.resetsAt <= now`) — an elapsed engine reset must yield to a still-future local one rather than being kept by `min()` (review round 2, finding 6);
      - otherwise `min(engine.resetsAt, parsedFutureReset)` (nit c).
      Add `windowKind` only when the local reset was chosen; on the boundary `engine.resetsAt === parsedFutureReset`, treat them as equal (`<=`) and do **not** attach `windowKind`, since the engine's own reset is being reported.
    - **R4.** Engine `at-limit` with no parsed reset returns `engineVerdict`.
    - **R5.** Engine `unknown`: today's path (`:185-233`), with two changes:
      - `futureReset` becomes `anyFutureReset`, plus its `windowKind`;
      - the passed-reset `cutoff` (`:195-200`) also takes `max(endedAt, limitResetAt)` from usage-limit outcomes whose `limitResetAt <= now`.

      The estimated branch is unchanged (AC3). It sets `windowKind` from the newest active signal's record when that record carries one.
  - **`currentLaneLimitVerdict` (D5).** For `basis === 'recent-failure'`:
    - Known (not estimated) reset that has passed: → `unknown` / `reset-passed`, with `provenance`, `resetsAt`, `resetEstimated` **and `windowKind`** stripped (Requirement 4 AC3; review round 2, finding 2 — the existing destructuring stripped only the first three, which would leak stale `windowKind` to callers that must not see it after expiry, and violates the "same answer at `now`" invariant at `:240`).
    - Estimated, and finite `lastUsageLimitAt + RECENT_FAILURE_BLOCK_MS <= now`: → `unknown`, basis `none`, `expired: 'block-elapsed'`. Strip `provenance`, `resetsAt`, `resetEstimated` and `windowKind`.
    - Estimated, still inside the block, with `resetsAt < now`: return the verdict with `resetsAt: now` (Requirement 4 AC1).
    - Otherwise: the same object.
    - Update the doc comment.
  - **Doc and comment fixes.** Replace `:104-106` and the step list with the three-way rule from Requirement 3 AC4:
    - parsed future reset overrides;
    - no parse with a non-`unknown` engine → the engine stands, with no 60-minute block;
    - no parse with an `unknown` engine → the 60-minute bound applies.
- **Verified contracts:** `lane-limit-evidence.ts:44-91,121-262`; spec helpers `lane-limit-evidence.spec.ts:24-53`.
- **Dependencies:** shared utils → shared types (`agent-process.types`, `lane-outcome.types`, `plan-limit.types`), all type-only. This is the existing direction (`:13-15`).
- **Integration points:**
  - `agent-limit-evidence.ts:238,253,284`
  - `recent-limit.ts:34`
  - `lane-usage.report.ts:199-204`
  - `agent-limit.state.ts:220`
- **Failure behaviour:** pure. Non-finite times and resets are skipped by `finite()` as today. Never throws.
- **Quality requirements:** O(n) over outcomes plus stops, as today.
- **Verification seam:** `libs/shared/src/lib/utils/lane-limit-evidence.spec.ts`. New cases:
  - `confirmed-room` + error-derived stop reset → `at-limit` / `recent-failure` / reset;
  - `near-limit` + outcome `limitResetAt` → `at-limit`;
  - `confirmed-room` + **ledger**-sourced stop reset → engine stands (D1 regression for PR #1680);
  - `confirmed-room` + days-old stop with a future weekly reset → overrides (no freshness gate);
  - engine `at-limit` with a later engine reset → the earlier local reset is reported and the basis is kept;
  - engine `at-limit` with an earlier engine reset → the engine reset is kept;
  - engine `at-limit` with no reset → the local reset is adopted;
  - an outcome with a passed `limitResetAt` acts as the cutoff (reset-passed, no estimated re-block);
  - the window survivor for outcomes is not counted;
  - one outcome plus one stop for the same run → count 1;
  - `windowKind` propagation;
  - `currentLaneLimitVerdict` estimated at +40 min → `resetsAt === now`, still `at-limit`;
  - estimated at +61 min → `block-elapsed`;
  - known reset passed → `unknown`/`reset-passed` with `windowKind` stripped (not left over from the known reset).

  Rewrite the assertion at `:342`.
- **Files:** MODIFY `...\libs\shared\src\lib\utils\lane-limit-evidence.ts`, MODIFY `...\libs\shared\src\lib\utils\lane-limit-evidence.spec.ts`

### 3. Live stop stamping (APM)

- **Purpose:** put the parsed window kind and the reset provenance on the live stop record (Requirement 1 AC1).
- **Responsibilities:**
  - In the `tracked.info` assignment (`agent-process-manager.service.ts:4369-4381`), set `stopResetSource` only when `stopReason === 'usage-limit'` (review round 2, finding 6, Minor — the same gate Component 1/3 already applies to `stopWindowKind`, so a `sessionMismatch` exit that also happened to match a limit, per `:4329-4335`, cannot stamp `stopResetSource` on a `'session-mismatch'` stop):
    - `'error-derived'` when `copilotLimit?.resetsAt ?? limit?.resetsAt` is defined;
    - else `'ledger'` when the `registeredResets` fallback supplied `stopResetAt`;
    - else absent.
  - Set `stopWindowKind = laneWindowDescriptor(limit.windowKey, limit.modelScope).kind` when `stopReason === 'usage-limit'` and `limit?.windowKey` is defined. Otherwise leave it absent. Copilot and every non-Claude provider stay absent (D4, Requirement 1 AC3-AC5).
  - Clear both fields where `stopReason`/`stopResetAt` are cleared (`:3589-3590`).
  - Leave the debug log (`:4525`), `recordLaneLimits`, and the ledger write (`:4657-4667`) as they are.
- **Verified contracts:** `agent-process-manager.service.ts:4289-4381,3589-3590,4505-4531,4657-4667`; `lane-limit-classifier.ts:118-128` and `laneWindowDescriptor` (`:379-396`).
- **Dependencies:** cli-agent-runtime → shared (existing).
- **Integration points:** `laneStops` (Component 6), the outcome writer (Component 4), the delivery gate (`lane-delivery-limit.gate.ts:82-109`). The gate reads only `stopResetAt`, so it is unchanged.
- **Failure behaviour:** no new throw path. `laneWindowDescriptor` is total over `PlanWindowKey` and falls back to `'other'`.
- **Quality requirements:** no raw error text is stored or logged beyond the existing debug log.
- **Verification seam:** the existing APM exit-path spec that asserts `stopResetAt` (locate it with `grep -rn "stopResetAt" libs/backend/cli-agent-runtime --include=*.spec.ts`). Add cases:
  - Claude "weekly limit reached ∙ resets …" text → `stopWindowKind: 'weekly'`, `stopResetSource: 'error-derived'`;
  - a Codex "try again at" text → reset with no window kind;
  - a usage-limit stop with only a ledger snapshot reset → `stopResetSource: 'ledger'`;
  - an OpenCode or Grok quota → neither field.

  Fixture text comes from the existing pinned strings in `lane-limit-classifier.spec.ts` (Requirement 1 AC6).
- **Files:** MODIFY `...\libs\backend\cli-agent-runtime\src\lib\cli-agents\agent-process-manager.service.ts`, MODIFY its exit-path spec (path resolved by the grep above)

### 4. Durable outcome fields (migration + store + writer)

- **Purpose:** survive the 30-minute `COMPLETED_AGENT_TTL` (Requirement 2).
- **Responsibilities:**
  - **Migration `0089_lane_outcome_limit_reset.ts`:**
    `ALTER TABLE lane_outcome_records ADD COLUMN limit_window_kind TEXT; ALTER TABLE lane_outcome_records ADD COLUMN limit_reset_at INTEGER;`
    Register it as version 89 in `migrations/index.ts`, and re-check the head right before commit. The spec mirrors `0079_lane_outcome_calibration.spec.ts`:
    - an old row reads back with both columns null;
    - the entry follows version 88.
  - **Row schema `lane-outcome.schema.ts`:**
    - `limitWindowKind: z.enum(LANE_LIMIT_WINDOW_KINDS).nullable().default(null).catch(null)`
    - `limitResetAt: z.number().int().finite().positive().nullable().default(null).catch(null)`

    An unknown or corrupt value reads as null and never throws (AC2).
  - **Column map `sqlite-lane-outcome.store.ts:55-79`:** add `['limitWindowKind','limit_window_kind']` and `['limitResetAt','limit_reset_at']`.
  - **Writer `lane-completion-outcome.ts`:** set both fields on the record only when the computed `failureClass === 'usage-limit'` and `info.stopReason === 'usage-limit'`:
    - `limitResetAt` = `info.stopResetAt` only when `info.stopResetSource === 'error-derived'` (D2);
    - `limitWindowKind` = `info.stopWindowKind`;
    - otherwise `null`.

    Do not set them in `recordLaneUsageOutcome` (`:167`) or for subagent rows.
  - **Test fixtures:** add the columns to the CREATE TABLE fixtures and null expectations in the spec files listed below. Also add `applyMigration(db, 89)` to `sqlite-lane-outcome.store.spec.ts`'s `fixture(file, migrate)` helper (`:35-46`) on its `migrate === true` branch, alongside the existing `[54, 64]`/`phase_kind`/`78`/`79`/`85` calls (review round 2, finding 4, Moderate) — the 3 existing tests that pass `migrate: true` (`:119,146,169`) insert through `SqliteLaneOutcomeStore`'s `columns` array, which will include `limit_window_kind`/`limit_reset_at` once this component lands, and will fail on `INSERT` without migration 89 applied to that fixture path too.
- **Verified contracts:** `0079_*.ts/.spec.ts`; `migrations/index.ts:110-118,545-579`; `lane-outcome.schema.ts:95-120`; `sqlite-lane-outcome.store.ts:55-84`; `lane-completion-outcome.ts:40-141`; `lane-failure-class.ts:28-29`.
- **Dependencies:**
  - persistence-sqlite: standalone SQL.
  - lane-outcomes → shared (existing).
  - cli-agent-runtime writer → shared (existing).
- **Integration points:** `agent-limit-evidence.ts:45-47,162` calls `source.recentOutcomes(...)`, which `PtahAPIBuilder.resolveLaneOutcomeReader` (`ptah-api-builder.service.ts:1535`) adapts to `LaneOutcomeReader.laneEvidenceOutcomes` (review round 2, finding 7, Minor — corrected from "feeds `readOutcomes` directly"). Both `recentOutcomes` (`lane-outcome-reader.service.ts:66-85`) and `laneEvidenceOutcomes` (`:93-109`) return whole rows, so the two new fields reach `readOutcomes` unchanged with no reader edit, which keeps clear of the sibling branch.
- **Failure behaviour:**
  - A migration failure follows the existing migration runner. It is additive and nullable, so no backfill is needed.
  - The write edge rejects nothing new: invalid values coerce to null.
  - If assumption A1 fails, the fields are null. That degrades to today's behaviour, not to wrong data.
- **Quality requirements:** enum plus integer only. No provider text (Requirement 2 AC4).
- **Verification seam:** the migration spec, `sqlite-lane-outcome.store.spec.ts` (a pre-0089 row → nulls; a round-trip of both fields), `lane-outcome.schema.spec.ts` (an invalid kind → null), and `lane-completion-outcome.spec.ts`:
  - usage-limit with a parsed reset → persisted;
  - ledger-sourced → `limitResetAt` null;
  - a non-usage-limit run → both null.
- **Files:**
  - CREATE `...\libs\backend\persistence-sqlite\src\lib\migrations\0089_lane_outcome_limit_reset.ts` and `0089_lane_outcome_limit_reset.spec.ts`
  - MODIFY `...\libs\backend\persistence-sqlite\src\lib\migrations\index.ts`
  - MODIFY `...\libs\backend\lane-outcomes\src\lib\lane-outcome.schema.ts`, `lane-outcome.schema.spec.ts`
  - MODIFY `...\libs\backend\lane-outcomes\src\lib\store\sqlite-lane-outcome.store.ts`, `sqlite-lane-outcome.store.spec.ts`
  - MODIFY `...\libs\backend\lane-outcomes\src\lib\write\pipeline.test-support.ts`, `outcome-write-pipeline.spec.ts`
  - MODIFY (only if A2 shows a separate field list) `key-value-lane-outcome.store.ts` and `in-memory-lane-outcome.store.ts`
  - MODIFY `...\libs\backend\cli-agent-runtime\src\lib\cli-agents\lane-completion-outcome.ts`, `lane-completion-outcome.spec.ts`

### 5. Router recent-limit fact and warning text

- **Purpose:** show the window kind on the `recent-usage-limit` fact and card (Requirement 7 AC3).
- **Responsibilities:**
  - `RecentUsageLimit` (`candidate.types.ts:46-52`) gains `windowKind?: PlanWindowKind`.
  - `recentLimitOf` copies `verdict.windowKind` when it is defined. The `near-limit` mapping in `applyRecentLimits` is unchanged (R21.1: never excludes).
  - `recentLimitDetail` (`warnings.ts:52-62`) appends `"<kind> window"`, for example `weekly window`, when it is present.
  - Rewrite the header comment `recent-limit.ts:7-10` per Requirement 3 AC4.
- **Verified contracts:** `recent-limit.ts:24-66`; `candidate.types.ts:46-52`; `warnings.ts:52-62,82`.
- **Dependencies:** lane-routing → shared (existing).
- **Integration points:** stops arrive through `route-namespace.builder.ts:189` from Component 6.
- **Failure behaviour:** pure; the field is absent when it is unknown.
- **Verification seam:** `pipeline/recent-limit.spec.ts`:
  - confirmed-room engine + parsed reset stop → `recentLimit` with `resetsAt`/`windowKind`, lane `near-limit`;
  - a ledger reset → no `recentLimit`.

  The brief warnings spec checks the detail text.
- **Files:** MODIFY `...\libs\backend\lane-routing\src\lib\pipeline\recent-limit.ts`, `recent-limit.spec.ts`, `...\ranking\candidate.types.ts`, `...\brief\warnings.ts` and its spec (`warnings.spec.ts`, or the brief spec that covers `recent-usage-limit`)

### 6. Evidence namespace stop mapping (`agent-limit-evidence.ts`)

- **Purpose:** pass the new stop fields into `LaneStopSignal`, keeping the unavailable-vs-zero distinction (Requirements 5, 7 AC2), **and** keep the two outcome fields alive past `compactOutcome()` so they reach the router (review round 2, finding 1, Blocking).
- **Responsibilities:**
  - In `laneStops` (`:118-123`) only, add `...(info.stopWindowKind !== undefined && { stopWindowKind: info.stopWindowKind })` and the same pattern for `stopResetSource`.
  - Widen `LaneLocalOutcome` (`agent-limit-evidence.types.ts:24-35`) with `limitWindowKind?: PlanWindowKind | null` and `limitResetAt?: number | null`, and copy both fields in `compactOutcome()` (`agent-limit-evidence.ts:86-98`). Without this, `sorted.slice(0, MAX_RECENT_OUTCOMES).map(compactOutcome)` (`:218-220`) silently drops both fields before `route-namespace.builder.ts:185-190` passes `evidence.recentOutcomes` to `lane-routing`'s `recentLimitOf()` — the only path that survives the 30-minute `AgentProcessInfo` TTL once the live stop is evicted. This is additive and minimal: it does not touch `readOutcomes`, `laneEvidence`, `laneTotals`, `attachLaneEvidence`, or `lane-outcome-reader.service.ts`, keeping the edit disjoint from the sibling branch's reader work.
  - Make no other change in this file.
- **Verified contracts:** `agent-limit-evidence.ts:86-98,105-127,135-187,207-265,328-349`; `agent-limit-evidence.types.ts:12,24-35,76,85` — `LaneLocalOutcome` is the one type in that file that needs an edit; `LaneStopSignal`'s existing shape already covers the two stop fields with no type edit.
- **Dependencies:** vscode-lm-tools → shared (existing).
- **Failure behaviour:** unchanged; a rejected or slow read still yields `{ unavailable: true }`.
- **Verification seam:** `namespace-builders/agent-namespace.limits.spec.ts`:
  - a stop with `stopResetSource: 'error-derived'` and a confirmed-room engine → lane verdict `at-limit`;
  - the outcome reader rejects while rows would carry the new fields → `{ unavailable: true }` (Requirement 5 AC1);
  - an empty successful read → real zero (AC2);
  - a persisted outcome row with `limitWindowKind`/`limitResetAt` survives `compactOutcome()` into `evidence.recentOutcomes` unchanged (regression for the Blocking finding above).
- **Files:** MODIFY `...\libs\backend\vscode-lm-tools\src\lib\code-execution\namespace-builders\agent-limit-evidence.ts`, `...\code-execution\agent-limit-evidence.types.ts` (one directory up from `namespace-builders/`, round-2 review nit), `...\namespace-builders\agent-namespace.limits.spec.ts`

### 7. `ptah_lane_usage` report and pin warning

- **Purpose:** surface the window kind and never print an elapsed wait-until (Requirements 4 AC2, 7 AC1, 7 AC4).
- **Responsibilities:**
  - **`earliestPoolReset` (`:480-496`).** Return `{ resetsAt, windowKind? }` of the earliest at-limit pool, taking `windowKind` from that pool verdict. Its caller inside `laneEntry` (`:610`) passes both on.
  - **`suggestedAction` (`:498-539`).** Keep the `wait-until:<iso>` grammar (D7). Clamp the chosen `resetsAt` to `Math.max(resetsAt, now)` before calling `iso` (Requirement 4 AC2 belt; the evidence verdict is already re-read by `currentLaneLimitVerdict` at `:199-204`).
  - **Lane row type (`:103-143`).** Add optional `limitWindowKind?: PlanWindowKind`, set from the pool or evidence verdict that supplied the reset. In `verdictCore()` (`:738-752`), carry `limitWindowKind` through the budget-truncated row the same way `limitWindowKind`'s source value is carried — it is not one of the fields `verdictCore` drops.
  - **`whyOf` (`:242-270`).** Append `" (<kind> window)"` to the block or estimate text when a kind is known. Also align `whyOf` with `suggestedAction` (review round 2, finding 3, Moderate): under Rule R3 the evidence verdict can lower an engine `at-limit`'s `resetsAt` to an earlier parsed local reset while keeping `basis: 'windows'`; `whyOf()` calls `laneBlock(limit, now)`, which only special-cases `basis === 'recent-failure'` and otherwise returns `atLimitBlock(limit)` with the un-lowered engine reset, so `why` and `suggestedAction` would disagree. Fix: when `evidenceVerdict?.resetsAt` is finite and earlier than `block.resetsAt` (or `block.resetsAt` is undefined), pass `{ ...block, resetsAt: evidenceVerdict.resetsAt }` to `blockedColumn` before building `why`.
  - **Stale comment (`agent-limit.state.ts:248-250`).** The comment reads "The shared verdict only says recent-failure on an engine-unknown lane, so it never hides an engine at-limit, cooldown or full-window block." Under Rule R1 this is no longer accurate — `deriveLaneLimitVerdict` now returns `basis: 'recent-failure'` on `confirmed-room`/`near-limit` engines too; the safety property instead comes from R3/D6 preserving an engine `at-limit`. Replace the comment with the three-way rule from Requirement 3 AC4 (same text as Component 2's doc fix).
  - **Stop listing (`:84`, `:429`).** Add optional `stopWindowKind`.
  - **`spawn-route-resolver.ts`.** No source change. `pinned-at-limit` stays informational (`:336-338`), and the override reaches routing as `near-limit` (Component 5), so it never creates a blocking path.
  - **Docs.** Add one sentence to `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md:38` naming the optional window kind.
- **Verified contracts:** `lane-usage.report.ts:84,103-143,199-204,242-270,429,480-539,529-533,610,738-752`; `agent-limit.state.ts:211-221,248-250`; `spawn-route-resolver.ts:298-302,336-338`.
- **Dependencies:** vscode-lm-tools → shared (existing).
- **Failure behaviour:** a missing reset still prints `wait-until:unknown` (`:533`).
- **Verification seam:**
  - the lane-usage tool spec (`mcp-core/tools/lane-usage.tool.spec.ts`):
    - an estimated failure 40 minutes old → `wait-until` ≥ `now`;
    - a confirmed-room lane with a parsed weekly reset → `wait-until:<reset>` and `limitWindowKind: 'weekly'`;
    - a pool reset carries its kind;
    - an engine `at-limit` lowered to an earlier parsed local reset → `why` and `suggestedAction`'s `wait-until` cite the same, lowered time;
  - `spawn-route-resolver.spec.ts`: a pin to a lane whose engine is confirmed-room with a parsed future reset still spawns; any warning stays informational.
- **Files:** MODIFY `...\libs\backend\vscode-lm-tools\src\lib\code-execution\mcp-core\tools\lane-usage.report.ts`, `lane-usage.tool.spec.ts`, `...\mcp-core\agent-limit.state.ts`, `...\mcp-core\spawn-route-resolver.spec.ts`, `...\apps\ptah-docs\src\content\docs\mcp-and-skills\ptah-tools.md`

### 8. R21.1 canonical text

- **Purpose:** Requirement 3 AC4.
- **Responsibilities:** amend `.ptah/specs/TASK_2026_2404_442d/task-description.md:597-601` with the three-way rule, and add a pointer to this task.
- **Verification seam:** review only.
- **Files:** MODIFY `...\.ptah\specs\TASK_2026_2404_442d\task-description.md`

## Integration architecture

- **Data flow:**
  1. The provider error text goes to `classifyLaneLimit`, which returns `windowKey` and the parsed `resetsAt`, or Copilot's `copilotPromptLimit.resetsAt`. The classifier is unchanged.
  2. The APM exit handler sets `AgentProcessInfo.{stopReason, stopResetAt, stopResetSource, stopWindowKind}`.
  3. The lane completion writer builds the `LaneOutcomeRecord` with `{limitWindowKind, limitResetAt}` (parsed only). The row is written to `lane_outcome_records` (0089).
  4. On read, `laneStops` (live, 30 min) and `readOutcomes` (persisted, 24 h) feed `deriveLaneLimitVerdict`, which produces a `LaneLimitVerdict` with `windowKind`.
  5. The verdict feeds `currentLaneLimitVerdict` (lane-usage report, agent-limit state) and `recentLimitOf` (router), then the warning card. `pinned-at-limit` is unchanged.
- **State or persistence:**
  - The live fields live with `AgentProcessInfo` until the 30-minute TTL, and are cleared on continuation.
  - The persisted fields live with the outcome row: 90 days or 2000 rows (`key-value-lane-outcome.store.ts:144-154`).
  - The ledger stays the engine's store and is not written by this task.
- **External boundaries:** provider error text is an untrusted input. It is parsed only by the existing classifier with bounded regexes, and resets are capped at 8 days (`lane-limit-classifier.ts:43,248-252`). Persisted values pass Zod (enum, positive integer).
- **Failure and rollback:**
  - Every new field is optional. Any missing link (an old row, a restored ref, an unmet A1) degrades to today's behaviour.
  - The migration is additive. A code rollback leaves the columns unused and harmless (the same precedent as 0085's retained-migration comment).
- **Observability:** the existing debug log at `agent-process-manager.service.ts:4525` stays the only text-bearing record. The persisted kind and reset are visible through `ptah_lane_usage` (`limitWindowKind`, `why`) and the `recent-usage-limit` warning detail.

## Architecture-level quality requirements

- **Functional:**
  - A confirmed-room or near-limit lane with a parsed future reset reports `at-limit` until that reset.
  - A ledger-only or unparsed failure never overrides a non-`unknown` engine.
  - A known earlier availability is never hidden behind a later reset.
  - A parsed reset still blocks after the 30-minute record TTL, within the 24-hour evidence window.
  - No reported `wait-until` is earlier than the report's `now`.
- **Performance:** no new I/O on read paths. Linear verdict cost.
- **Security:** enum and integer only, persisted and reported. No provider text is persisted or logged beyond the existing debug log.
- **Maintainability:**
  - No edits to TASK_2026_2402_3d80-owned files.
  - `PlanWindowKind` is imported type-only.
  - No new projects, tokens or RPC methods, so no `scope:*`/`type:*`, DI or allowlist changes.
  - Library edges unchanged (every consumer already depends on `@ptah-extension/shared`).
- **Testability:** every rule R1–R5, D1 and D5 has a named spec case in Component 2. Every persistence edge has a pre-0089 compatibility case. Each consumer has one surfacing case.

## Team-leader handoff

- **Recommended executors:**
  - `backend-developer` for Components 1–7, which are all backend TypeScript.
  - `technical-content-writer`, or the same backend developer, for the docs line and Component 8.
  - `senior-tester` for the cross-component regression set.
  - Cross-family review: antigravity/gemini-4-neon-high or kimi (decisions #3, #11). Never codex or grok.
- **Complexity:** HIGH. Six libraries, a schema migration, and a behaviour change in a shared verdict that the router, the agent list and the lane-usage tool all read.
- **Dependencies and ordering:**
  - Component 1 comes first; everything else imports it.
  - Component 2 depends on 1.
  - Component 3 depends on 1.
  - Component 4 depends on 1 and 3: the writer reads the fields that 3 sets.
  - Components 5, 6 and 7 depend on 2, and 7 also on 6.
  - Component 8 is independent.
- **Parallel-safe work (file-disjoint):** after 1 and 2 land, the following groups touch disjoint files:
  - {3 + 4-writer} (cli-agent-runtime);
  - {4-store/migration} (persistence-sqlite, lane-outcomes);
  - {5} (lane-routing);
  - {6 + 7} (vscode-lm-tools);
  - {8 + docs}.

  Do not check a project while a lane edits it (CLAUDE.md).
- **Merge risk (sibling `feat/limit-followups`):**
  - That branch edits `agent-limit-evidence.ts` and the lane-outcomes reader.
  - This plan changes `agent-limit-evidence.ts` in two places — the two `laneStops` spread lines, and `compactOutcome()` plus its `LaneLocalOutcome` type in `agent-limit-evidence.types.ts` (added in the architecture-review revision to close the Blocking finding) — and does not edit `lane-outcome-reader.service.ts` at all.
  - If the sibling lands first, merge `origin/main` (never rebase) and re-apply all three edits (two spread lines + the `compactOutcome` fields).
  - Re-check `migrations/index.ts` for a newly taken 0089 right before commit. If 0089 is taken, renumber to the next free version and update the spec's `version <= N` filter.
- **Files affected:**
  - **CREATE:**
    - `libs/backend/persistence-sqlite/src/lib/migrations/0089_lane_outcome_limit_reset.ts`
    - `libs/backend/persistence-sqlite/src/lib/migrations/0089_lane_outcome_limit_reset.spec.ts`
  - **MODIFY, shared:**
    - `libs/shared/src/lib/types/agent-process.types.ts`
    - `libs/shared/src/lib/types/lane-outcome.types.ts`
    - `libs/shared/src/lib/utils/lane-limit-evidence.ts` and `.spec.ts`
  - **MODIFY, persistence-sqlite:** `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
  - **MODIFY, lane-outcomes** (all under `libs/backend/lane-outcomes/src/lib/`):
    - `lane-outcome.schema.ts` and `.spec.ts`
    - `store/sqlite-lane-outcome.store.ts` and `.spec.ts`
    - `write/pipeline.test-support.ts`
    - `write/outcome-write-pipeline.spec.ts`
    - conditionally `store/key-value-lane-outcome.store.ts` and `store/in-memory-lane-outcome.store.ts` (A2)
  - **MODIFY, cli-agent-runtime** (under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`):
    - `agent-process-manager.service.ts` and its exit-path spec
    - `lane-completion-outcome.ts` and `.spec.ts`
  - **MODIFY, lane-routing** (under `libs/backend/lane-routing/src/lib/`):
    - `pipeline/recent-limit.ts` and `.spec.ts`
    - `ranking/candidate.types.ts`
    - `brief/warnings.ts` and its spec
  - **MODIFY, vscode-lm-tools** (under `libs/backend/vscode-lm-tools/src/lib/code-execution/`):
    - `namespace-builders/agent-limit-evidence.ts`
    - `agent-limit-evidence.types.ts` (directly under `code-execution/`, not under `namespace-builders/`)
    - `namespace-builders/agent-namespace.limits.spec.ts`
    - `mcp-core/tools/lane-usage.report.ts`
    - `mcp-core/tools/lane-usage.tool.spec.ts`
    - `mcp-core/agent-limit.state.ts`
    - `mcp-core/spawn-route-resolver.spec.ts`
  - **MODIFY, docs and specs:**
    - `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md`
    - `.ptah/specs/TASK_2026_2404_442d/task-description.md`
  - **Not touched (ownership):** `acp-runtime`, `plan-limit.types.ts`, `utils/plan-limits/*`, the ledger, `plan-usage.service.ts`, auth-providers, `agent-sdk`, `usage-analytics`, frontend, `lane-limit-classifier.ts`, `spawn-route-resolver.ts`, `lane-outcome-reader.service.ts`.
- **Verification points:**
  - Confirm A1–A3 before Components 3 and 4.
  - Confirm that `LANE_LIMIT_WINDOW_KINDS`' exhaustiveness guard compiles.
  - Inner loop per batch: `npm run verify -- --related -p shared,persistence-sqlite,lane-outcomes,cli-agent-runtime,lane-routing,vscode-lm-tools`, then `npm run verify -- -t lint,typecheck -p <same>`.
  - Shared changed, so also run scoped checks for `ptah-electron` (CLAUDE.md, Electron-first).
  - CLI lanes run only focused `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath …`, `npx tsc --noEmit --project …` and `npx eslint <files>`. No `nx`, no `npm run verify`.
  - The pre-push hook runs di-lint and `validate-deps`. The full gate is PR CI.
