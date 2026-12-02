# Code Logic Review — `TASK_2026_2382_878f`

Independent read-only review of the uncommitted working diff in
`.claude-worktrees/lane-provider-failures` (branch `fix/lane-provider-failures`, base main),
plus the untracked `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/antigravity-pool.ts`
and `scripts/lane-health.mjs`. Reviewer: kimi lane. No source or git writes performed.

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 4/10                                 |
| Assessment          | NEEDS_REVISION                       |
| Blocking issues     | 1                                    |
| Serious issues      | 1                                    |
| Moderate issues     | 3                                    |
| Failure modes found | 5                                    |

Score rationale: the diagnosis-driven design, pool scoping, and test coverage are sound
(7–8 qualities), but the new exit-0 classification boundary misattributes model-written
text to the CLI with persistent multi-day impact — a defect in the core of the new
behaviour, not an edge case, which pulls the change into the 3–4 "needs another pass"
band. It is not 1–2: the foundation (live ACP repro, classifier, scoping, wiring) is
correct and the fix is small and local.

## Five logic questions

### 1. How does this fail silently?

- **A model quoting the quota notice is recorded as a real quota stop.**
  `agent-process-manager.service.ts:4351-4355` feeds the joined current-turn `text`+`info`
  segments (last 16 KB) of an exit-0 antigravity turn into the quota classifier, and
  `lane-limit-classifier.ts:52` matches the notice wording anywhere in that text,
  unanchored. `text` segments are the model's own message (ACP `agent_message_chunk` →
  `textDelta`, `acp-session-update-mapper.ts:373-391`). The failure then looks exactly like
  a real quota stop at every surface: status `failed`, `stopReason: 'usage-limit'`, reset
  from the quoted duration, pool-scoped owner evidence written
  (`agent-process-manager.service.ts:4706-4714`), user notified via `presentLaneFailure`.
  Nothing downstream can distinguish it from the real event.
- **Substitution silently unavailable on listing failure.**
  `review-lane-gateway.ts:198-200` catches every `listing.list` error (including abort and
  the 8 s timeout) and returns `undefined`; the lane is then skipped
  (`review-lane-attempt.ts:133-136`). Fail-safe direction, but an operator sees only "lane
  at limit" behaviour with no log line — the `catch` has no logging.
- **Pool checks silently skipped for unmapped model ids.** The gateway's pool regexes
  (`review-lane-gateway.ts:182-184,220`) accept names the runtime mapper
  (`antigravity-pool.ts:2-8`) does not; the lookup then resolves scope `undefined`, state
  `unknown` passes `check()` (`review-lane-gateway.ts:187-188`), and no substitution or
  spawn block happens. See Moderate 1.
- **Stale verification evidence.** Lane C's jest log (`.ptah/tmp/lane-c-jest.log`) shows 3
  snapshot failures against the pre-update snapshot hash; the working tree snapshot now
  carries the new hash `2ee8dfc04fc438df`, so the failure is stale, but lane C never
  re-verified (its tsc/eslint logs are empty files). The coordinator's
  `verify --related` was still running at review time (confirmed via `ps`).

### 2. What user action produces unexpected behaviour?

Asking an antigravity lane to review or explain this change — the exact workflow this PR
enables — can take the lane down: the diff and task folder contain the verbatim notice
wording in three spec fixtures (`agent-process-manager.service.spec.ts:4912`,
`antigravity-cli.adapter.acp.spec.ts:932`, `lane-limit-classifier.spec.ts:117`) and in
`context.md:16`. If the model quotes the fixture in its final message (normal reviewer
behaviour), the successful turn is recorded as a quota failure and the pool it ran on is
blocked until the quoted reset. A user pasting the error into a chat lane and getting a
verbatim echo in the reply triggers the same path.

### 3. What input data produces a wrong answer?

- A `text` segment containing the full notice sentence plus any duration, anywhere in the
  last 16 KB of the turn → wrong `failed/quota` classification (Blocking 1).
- A quoted or misparsed duration such as `Resets in 9999d` → owner evidence persisted with
  a ~27-year reset; no sanity bound exists (`instants.ts:267-285`,
  `plan-limit-ledger.service.ts:306-317`) and the review-side 24 h cap was removed in this
  diff (`review-lane-selection.ts:33`). See Serious 1.
- Word-form durations (`Resets in 5 days`) never match the duration group → fail-open
  (recorded as plain failure/`no-deliverable` again). Acceptable degradation; observed agy
  wording is always `HhMmSs`.
- A future agy `/usage` group name that `antigravityGroupPool` does not know (e.g. an
  "Image models" pool) stays unscoped and blocks **all** agy models once at 100%
  (`lane-limit-lookup.service.ts:313-318` + `window-state.ts:143-152`). See Moderate 2.
- Model ids outside the prefix map (spaced display names, future id schemes) bypass pool
  scoping entirely (Moderate 1).

### 4. What happens when a dependency fails?

- `listing.list` throws/times out/aborts during substitution → caught, lane skipped,
  selection continues; abort is honoured later at spawn (`review-lane-gateway.ts:216`).
  No hang; the swallow loses the reason (no log).
- `limits.lookup` failure → state `unknown` → treated as "not at-limit" by
  `resolveAvailableModel` and by the spawn check — fail-open, consistent with the existing
  listing behaviour; a lane that then hits the real limit is still caught by the exit
  classifier. Acceptable.
- `AbortSignal.any` (`review-lane-gateway.ts:193`) requires Node ≥ 20.3 — satisfied
  (Electron ^44.4.3, and precedent at `task-end-hook-composition.ts:292`,
  `decision-guard.ts:591`). Non-issue.
- `lane-health.mjs`: missing DB or log dir fails loudly or prints `Log scan unavailable` —
  appropriate for a diagnostic.

### 5. What is missing that the requirements never mentioned?

- No upper bound on error-derived resets anywhere (classifier → ledger → review stops).
- No clearing path for pool-scoped error-derived owner evidence: `recordSuccess` clears
  only unknown-reset evidence (`plan-limit-ledger.service.ts:352-382`),
  `clearProviderOwnerEvidence` only `provider-api`/`ALL_MODELS` evidence
  (`plan-limit-ledger.service.ts:319-326`). A wrong pool evidence entry lives until its
  reset with no self-heal.
- `ptah_agent_list` (list-only rows without a model) still reports agy `unknown` rather
  than `at-limit` when only pool-scoped limits exist; deliberate per lane-a-report, but the
  interactive orchestrator surface named in the bug evidence does not itself honour the
  known pool limit — only the review flow and the delivery gate (which pass a model) do.
- Claude CLI owner identity is still unresolved (lane-a-report "Remaining limitation",
  outside the write set) — remembered claude stops cannot be filed per account.

## Failure modes

### FM1 — Quoted quota notice misclassified as a real quota stop

- Trigger: an exit-0 antigravity turn whose model-written text contains the verbatim
  notice sentence with a duration (reviewing this diff, explaining a pasted error).
- Symptom: successful lane recorded `failed`/`quota`/`usage-limit`; pool-scoped owner
  evidence blocks that model pool in every later lookup until the quoted reset; review
  selection blocks the whole lane (`observedStops`); user sees a failure notice for a
  lane that succeeded.
- Evidence: `agent-process-manager.service.ts:4351-4359`, `lane-limit-classifier.ts:52,160-166`,
  `agent-process-manager.service.ts:4706-4714`; fixtures at
  `agent-process-manager.service.spec.ts:4912`, `antigravity-cli.adapter.acp.spec.ts:932`.
- Current handling: none — the classifier cannot distinguish CLI-emitted text from
  model-written text; the new spec at `agent-process-manager.service.spec.ts:4907-4918`
  demonstrates that a bare `text` segment suffices.
- Recommendation: anchor the match to the observed failure shape. The live repro shows the
  notice arrives as a standalone chunk and is the turn's only output. Concretely: classify
  only a single `text` segment whose trimmed content starts with the notice
  (`/^\s*⚠?\s*third-party quota reached\./i`, duration parsed from that segment), or
  require the joined turn text to full-match the notice; optionally also require the turn
  to contain no `tool-call` segments. Keep the unanchored regex for `error` segments
  (CLI/log-originated), where quoting cannot occur.

### FM2 — Unbounded reset persisted from error-derived text

- Trigger: any classified agy stop whose text carries an extreme duration (misparsed or
  quoted), compounded by FM1.
- Symptom: owner evidence and review-lane stops block a pool/lane for an arbitrary period;
  ledger evidence has no expiry other than its own `resetsAt` and no clearing path.
- Evidence: `instants.ts:267-285` (no bound), `plan-limit-ledger.service.ts:306-317`
  (stored as-is), `review-lane-selection.ts:26-34` (24 h cap removed in this diff).
- Current handling: none; the removed `MAX_RESET_COOLDOWN_MS` was the only bound.
- Recommendation: cap error-derived resets at the largest real window plus margin (e.g.
  8 days) at the classifier or ledger boundary. Real agy/claude resets (~5–7 days) still
  fit; the in-session review stop then never exceeds the cap either.

### FM3 — Substitution silently bypassed for unmapped model ids

- Trigger: agy lane whose requested/default model id is not matched by
  `antigravityModelPool` prefixes (e.g. a spaced display name) but is matched by the
  gateway's `/claude|gpt/i`.
- Symptom: lookup state `unknown` → `check()` passes → no Gemini substitution and no
  spawn block; the lane hits the real limit and only the exit classifier catches it.
- Evidence: `review-lane-gateway.ts:182-189,220-222` vs `antigravity-pool.ts:2-8`;
  `lane-limit-lookup.service.ts:319-321` prefers `antigravityModelPool(row.model)` over the
  caller's `modelScope` whenever `row.model` is set.
- Current handling: fail-safe (the exit classifier records the stop), but the feature is
  silently inert for those ids and the two pool definitions will drift.
- Recommendation: export and reuse `antigravityModelPool` in the gateway instead of the
  ad-hoc regexes, so both sides classify identically.

### FM4 — Unrecognized agy group blocks every pool

- Trigger: agy `/usage` adds a group `antigravityGroupPool` does not map; that group
  reaches 100% unofficial with a future reset.
- Symptom: all agy models (both pools) report `at-limit` — wrong-pool blocking.
- Evidence: `lane-limit-lookup.service.ts:313-318` (unmapped group keeps `modelScope`
  undefined → applies to every scope per `lane-state.ts:76-81`),
  `window-state.ts:143-152` (new unofficial-100% rule).
- Current handling: none; conservative direction but wrong.
- Recommendation: for antigravity rows, treat windows with an unmapped `group` as
  non-blocking for model-scoped lookups (or scope them to a sentinel that matches no
  model), so a new pool can only ever block itself once mapped.

### FM5 — Abort during substitution listing degrades to lane-skip

- Trigger: attempt signal aborts while `listing.list` is in flight.
- Symptom: `untilAborted` rejects, the `catch` returns `undefined`, the lane is marked
  at-limit and selection continues with the aborted signal until a later check throws or
  spawn refuses (`review-lane-gateway.ts:216`). No wrong outcome, but wasted work and a
  misleading `at-limit` mark on the lane for the rest of the attempt.
- Evidence: `review-lane-gateway.ts:192-200`, `review-lane-attempt.ts:126-137`.
- Current handling: eventual abort at spawn; acceptable.
- Recommendation: rethrow abort-shaped rejections from the `catch` (check
  `signal?.aborted`) so cancellation propagates immediately.

## Blocking issues

### B1 — Model-written text is classified as the CLI's quota notice (false positive with persistent pool block)

- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4351-4359`
  (classification and `status = 'failed'` flip), `:4706-4714` (pool-scoped evidence write);
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:52`
  (unanchored `ANTIGRAVITY_QUOTA_NOTICE`).
- Scenario: an exit-0 antigravity turn in which the model's own message quotes the full
  notice sentence with a duration. Concrete instance: an agy Gemini review lane reviewing
  this change quotes the fixture at `agent-process-manager.service.spec.ts:4912` or
  `antigravity-cli.adapter.acp.spec.ts:932` verbatim in its final message; the quote sits
  in the last 16 KB of the joined turn text, `classifyLaneFailure` matches, and the turn
  is flipped to `failed`/`quota` with `stopResetAt = now + 123h`. Because the lane ran a
  Gemini model, `recordLaneLimits` files the evidence under the **gemini** pool — the one
  pool this PR is trying to keep available. Tool results cannot trigger this (they are
  `tool-result` segments, excluded at `:4353`), and user echoes are `user` segments
  (excluded); only the model's own prose is in scope — which is precisely the quoting
  vector.
- Impact: (a) a successful lane is recorded failed and the user is told it failed;
  (b) the quoted pool is `at-limit` in every subsequent scoped lookup — review
  `resolveAvailableModel`/spawn checks, and the message delivery gate — until the quoted
  reset, with no self-healing (success clears only unknown-reset evidence,
  `plan-limit-ledger.service.ts:352-382`); (c) review selection blocks the whole lane via
  `observedStops` for the same period (`review-lane-attempt.ts:106-107`). One quoted
  fixture can thus take the Gemini pool — the workaround this PR adds — out of rotation
  for ~5 days, and both pools can be blocked simultaneously (claude-gpt by the real stop,
  gemini by the false one). The classifier's own contract ("a lane that merely printed
  another vendor's message … is not misread as limited", `lane-limit-classifier.ts:8-10`)
  is violated for the lane's own wording because model text is indistinguishable from CLI
  text once joined.
- Fix: classify the notice only from a segment that starts with it (anchored
  `^\s*⚠?\s*third-party quota reached\.`, duration parsed from that same segment), or
  require the turn's entire joined text output to full-match the notice — the observed
  failure turn contains nothing else (`lane-a-report.md` live repro: one
  `agent_message_chunk` then `end_turn`). Keep the current unanchored regex for `error`
  segments. Add a regression spec: a turn whose final assistant message quotes the notice
  mid-sentence must settle `completed`.

## Serious issues

### S1 — No bound on error-derived resets after the 24 h review cap was removed

- File: `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts:26-34`;
  `libs/shared/src/lib/utils/plan-limits/instants.ts:267-285`;
  `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts:306-317`.
- Scenario: any classified stop whose text yields an extreme duration (`Resets in 9999d` —
  reachable via B1's quoting vector or a provider wording change) is persisted as owner
  evidence and honoured by review selection for ~27 years; before this diff the review
  side was capped at 24 h and no ledger evidence was written for these stops at all.
- Impact: a single bad classification becomes a near-permanent, cross-restart pool/lane
  outage with no clearing path short of manual ledger intervention.
- Fix: clamp error-derived `resetsAt` to a ceiling that fits the largest real window
  (e.g. `observedAt + 8 days`) at the classifier or at `recordOwnerEvidence`; keep the
  uncapped value only for provider-stated absolute timestamps if desired.

## Moderate and minor issues

- **M1 (minor)** — Two divergent pool classifiers: gateway substring regexes
  (`review-lane-gateway.ts:182-184,220`) vs runtime prefix map (`antigravity-pool.ts:2-8`);
  the lookup ignores the gateway's `modelScope` when `row.model` is set
  (`lane-limit-lookup.service.ts:319-321`), so unmapped ids silently skip pool checks.
  Reuse `antigravityModelPool` in the gateway (FM3).
- **M2 (minor)** — Unmapped agy `/usage` group stays unscoped and would block both pools
  under the new unofficial-100% rule (`lane-limit-lookup.service.ts:313-318`,
  `window-state.ts:143-152`, `lane-state.ts:76-81`). Scope unknown groups to nothing (FM4).
- **M3 (minor)** — `scripts/lane-health.mjs:28-32`: ISO (zoned) and glog (naive local,
  year from filename) timestamps are compared as strings for `newest_timestamp`; `' ' <
  'T'` and the local/UTC offset make the ordering wrong when both formats occur for one
  key. Diagnostic-only, but the glog fix landed after the single verification run
  (lane-c-report) and is unverified. Normalise both to epoch ms before comparing.

## Data flow

Exit-0 agy quota notice (the fixed path), entry to exit:

1. agy emits `agent_message_chunk` text notice, then `end_turn`, exit 0 — OK (live repro,
   `lane-a-report.md`).
2. ACP mapper → `textDelta` → merged `text` segment in `accumulatedSegments` — OK.
3. Exit handler: `agyNotice` classifies turn error segments + joined `text`/`info` tail —
   **gap B1**: model prose is indistinguishable from CLI output here
   (`agent-process-manager.service.ts:4351-4355`).
4. `status='failed'`, `stopReason='usage-limit'`, `stopResetAt` from duration or
   pool-filtered registered resets — OK for real stops; pool filter at `:4389-4396`
   correctly excludes the other pool and refuses to borrow when the model is unknown.
5. `recordLaneLimits` writes pool-scoped owner evidence; unknown model → no pool-wide
   evidence — OK for real stops; **gap B1/S1**: false or unbounded evidence persists with
   no clearing path (`:4706-4714`, `:4717-4726`).
6. Gateway `runLane` normalizes terminal quota statuses to
   `status-failed: usage-limit (resets at …)` — OK, ISO round-trip matches
   `reviewLaneStopResetAt`'s strict parse (`review-lane-selection.ts:28-32`).
7. Runner records the stop; selection blocks the lane until reset; `resolveAvailableModel`
   substitutes a live-reported, unblocked, non-at-limit Gemini model when the claude-gpt
   pool is full; spawn re-checks the actual model — OK; loop terminates because every
   iteration marks one more lane `at-limit` and `reviewLaneEntryAvailability` never
   returns an at-limit lane (`review-lane-selection.ts:89`).
8. Lookup scoping: group→pool mapping for windows, `row.model ?? row.modelScope` for the
   requested pool, unknown model → unscoped windows only + `modelScopeUnresolved` — OK;
   **gap M2** for unmapped groups.

## Requirements fulfilment

| Requirement (context.md)                                | Status   | Gap |
| ------------------------------------------------------- | -------- | --- |
| 1. agy third-party quota recorded as usage-limit + reset | COMPLETE | Works for the real event (497 runtime tests pass); introduces B1 (false positive) and S1 (unbounded reset). |
| 2. Lane selection honors known limits (pool-scoped)      | COMPLETE | Review flow, spawn check and delivery gate pass a model and are pool-scoped; list-only surfaces (e.g. `ptah_agent_list`) intentionally stay `unknown` without a model — documented, but the surface named in the bug evidence is only indirectly fixed. |
| 3. `ptah_inspect` schema lookahead removed               | COMPLETE | `^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$` is exactly equivalent to `^(?!-)[A-Za-z0-9._/-]{1,200}$` (same first-char set, same 1–200 length, same continuation set); zod and advertised JSON pattern now identical (`inspect.ts:32`, `tool-description.builder.ts:651`); recursive no-lookaround spec added. |
| 4. `scripts/lane-health.mjs` diagnostic                  | COMPLETE | Read-only; runs under Electron Node; minor timestamp-ordering caveat (M3). |

Implicit requirements not addressed: self-healing or manual clearing path for wrong
pool evidence; per-account claude CLI owner identity (lane A documented it as outside
the write set).

## Edge cases

| Case | Handled | How | Concern |
| ---- | ------- | --- | ------- |
| Empty duration after "resets in" | YES | `match[1].trim().length === 0` guard (`lane-limit-classifier.ts:162`) | — |
| Old `reset after` wording and `ResourceExhausted` without underscore | YES | lookahead regex (`lane-limit-classifier.ts:49-50`) | Order of token vs duration now free within 500 chars on one line — acceptable |
| Continued lane, multi-turn | YES | `turnSegmentStart` per turn (`:3629`); segment cap drops new segments, never re-indexes (`agent-output-buffer.service.ts:112-118`) | Cap overflow fails open (documented) |
| Unknown model on agy stop | YES | no pool evidence written; reset fallback ignores pool-scoped entries (`:4389-4396`, `:4708`) | Stop itself still recorded; pool signal lost — conservative, documented |
| Whole-lane block vs Gemini substitution | YES (deliberate) | `observedStops` blocks the lane for the reset; substitution applies when the stop map is empty (e.g. after restart) | Conservative availability cost for days; documented in lane-b2-report — acceptable, not a defect |
| Infinite retry in `choose()` | NO (safe) | each loop iteration marks one more lane at-limit; at-limit lanes are never re-selected | Terminates in ≤ N lanes |
| Abort during catalog listing | PARTIAL | swallowed to `undefined`, honoured later at spawn | FM5: delayed cancel, misleading at-limit mark |
| `timeout`/`stopped` carrying `failureKind: 'quota'` | YES (defensive) | gateway normalizes; manager stop/timeout paths never set `failureKind` (`agent-process-manager.service.ts:3763-3802`) | Currently unreachable; harmless |
| Exit-0 structured limit on other CLIs | YES (intended change) | `if (limit) status = 'failed'` (`:4359`) aligns status with the existing verdict mapping (`lane-completion-notifier.service.ts:1342`) | Behaviour change for codex/claude exit-0 limits: `completed`→`failed`; consistent with the fix's intent |
| Stale/estimated/rolling unofficial windows | YES | freshness, `usedSource !== 'estimated'`, and future-`resetsAt` requirements (`window-state.ts:143-152`); stale owner status excluded by `ctx.status === 'available'` | — |
| Gemini success clearing claude-gpt evidence | NO (safe) | success clears only unknown-reset evidence of matching/unscoped scope (`plan-limit-ledger.service.ts:352-382`); pool evidence carries known resets | — |

## Verification evidence

- Lane A final: 497 runtime tests passed (`.ptah/tmp/lane-a-runtime-jest-final.log`),
  76 shared tests, tsc lib+spec and eslint clean (empty logs = pass for tsc).
- Lane B2: 21 review-core + 45 electron tests passed; tsc/eslint clean.
- Lane C: initial jest run failed 3 snapshot tests against the pre-update snapshot
  (`.ptah/tmp/lane-c-jest.log`); the working tree snapshot now matches the new schema hash
  (`2ee8dfc04fc438df`), so the failure is stale — but lane C's final jest/tsc state was
  never re-verified by the lane; the coordinator's `npm run verify -- --related …` was
  still running at review time. This review did not rerun heavy checks per lane rules;
  the regex equivalence, schema scan logic, and spec imports were verified by reading.
- All five areas named in the assignment were traced end to end in source.

## Verdict

- Recommendation: REVISE — verdict: **CHANGES REQUIRED**
- Confidence: HIGH (B1 traced through classifier, exit handler, ledger, and review
  selection; the trigger fixtures ship in this diff)
- Top risk: a review lane quoting this change's own spec fixture converts a successful
  antigravity turn into a multi-day, no-self-heal block of the Gemini pool — the
  workaround this PR exists to provide.
- What a robust implementation would add: segment-anchored notice matching (B1), an
  8-day ceiling on error-derived resets (S1), one shared pool classifier (M1),
  unknown-group quarantine (M2), and epoch-normalized log timestamps (M3).

Verdict: CHANGES REQUIRED
