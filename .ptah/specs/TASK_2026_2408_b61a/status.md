# Status - TASK_2026_2408_b61a

Updated: 2026-12-06 (Batch 8 done; starting Batch 10)

## Done (9/10 batches, all committed on feat/limit-window-reset, no push yet)

| Batch | What | Commit |
| --- | --- | --- |
| 1 | Shared contracts (stopWindowKind/stopResetSource, LaneOutcomeRecord fields, LANE_LIMIT_WINDOW_KINDS) | b23c59e8fc |
| 2 | Verdict rule (deriveLaneLimitVerdict provenance-aware override, D5 re-read) | 1139c6e77f |
| 3 | Migration 0089 (lane-outcomes limit window + reset columns) | 657936c8d8 |
| 9 | Docs (R21.1 three-way rule, ptah-tools.md) | 1799ec5325 |
| 4 | Lane-outcomes schema + store (column map, fixtures) | e1b72a8148 |
| 5 | APM live stamping + outcome writer | 2e904769cf |
| 6 | Router recent-limit fact + warning card | ab889a46e9 |
| 7 | Evidence namespace stop mapping (laneStops spread, compactOutcome) | ba4db52610 |
| 8 | ptah_lane_usage report + pin warning (windowKind, clamp, whyOf align) | a35eef08de |

Wave-1 and Wave-2 bookkeeping fixed in `batches.md` by `2c5cdc1f8a` and `7c8d74af61`
(the latter from this session, after a stream-exit left 4-6 marked PENDING despite being
committed and verified — tests/lint/typecheck green for lane-outcomes, cli-agent-runtime,
lane-routing per the parent's confirmation).

## Merge with origin/main (done)

PR #1689 merged into main at `e52d29a6d9` (lane-routing brief files: do-args, assemble-brief,
brief-input, fallbacks, evidence-health, route-decide.service, route-candidate-source.port;
vscode-lm-tools route-namespace.builder.ts, ptah-api-builder.service.ts; cli-agent-runtime
session-children; rpc-handlers chat-session). Merged clean, no conflicts (merge commit, not
rebased, no force push). Migration 0089 still free on `origin/main` after the merge
(`0088_memory_owner` is still the head). Reran the inner loop for the three touched projects
that overlap this task's work:
- `npm run verify -- --related -p @ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools,@ptah-extension/cli-agent-runtime`
  — 3 tasks succeeded (`.ptah/tmp/merge-related.log`).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-routing,@ptah-extension/vscode-lm-tools,@ptah-extension/cli-agent-runtime`
  — 6 tasks succeeded (`.ptah/tmp/merge-lint-typecheck.log`).
No overlap found between PR #1689's changed files and this task's Batch 1-6/9 write sets
(our lane-routing changes are in `brief/warnings.ts` and `pipeline/recent-limit.ts`, neither
touched by #1689).

## Phase A review (round 1) — REVISE, fixed

Lane `2ea06ad4-5bbd-4095-adaf-71c6a4cd7847` (antigravity/gemini-4-neon-high, combined Phase A
cross-side code-logic review of Batches 2-5) returned **VERDICT REVISE**, written to
`phase-a-review.md`: 1 Moderate (fractional-ms parsed resets silently coerced to `null` by the
lane-outcome Zod schema's `.catch(null)`, losing `limitResetAt` once the 30-min in-memory TTL
expires) + 3 Minor (two thin test assertions, one untested-but-working D10/R3 edge). Fixed in
commit `5fe6fe1d35`: round `parsedResetAt`/`limitResetAt` to integer ms in
`agent-process-manager.service.ts` and `lane-completion-outcome.ts`, strengthened the
session-mismatch and continuation specs, added 2 regression tests (fractional Antigravity
reset in APM spec; fractional `stopResetAt` in the writer spec). Related tests + lint/typecheck
for `@ptah-extension/cli-agent-runtime` green (`.ptah/tmp/phase-a-fix-related.log`,
`.ptah/tmp/phase-a-fix-lint-typecheck.log`). Deferred (not fixed, reviewer called it optional):
Minor finding 4 — D10 Copilot `rate-limit` parsed-reset path and the exact `engine.resetsAt ===
now` boundary have no dedicated test, though the code path is otherwise covered and working.

## Phase A review (round 2) — APPROVED, closed

Resumed lane `676715b3-749c-4111-a78f-867f9f33983c` (same CLI session `fd0c0f95-...`) re-checked
commit `5fe6fe1d35` only and returned **VERDICT APPROVED**, written to
`phase-a-review-round2.md`. All 3 fixed findings confirmed resolved and non-vacuous; the
deferred Minor finding 4 (D10 Copilot `rate-limit` + R3 exact-boundary test coverage) confirmed
acceptable to skip. **No remaining findings. Phase A review is closed.**

## Second merge with origin/main (done)

PR #1688 ("limit follow-ups", the sibling branch `feat/limit-followups`) merged into main at
`750e650445` (lane-outcomes: `lane-outcome-reader.service.ts`, `sqlite-lane-outcome.store.ts` +
specs; vscode-lm-tools: `agent-limit-evidence.ts`, `agent-namespace.builder.ts`,
`agent-namespace.limits.spec.ts`, `ptah-api-builder.service.ts`, `index.ts`; rpc-handlers:
`lane-plan-limits-rpc.handlers.ts`). Added no migration, so 0089 stays ours (confirmed free on
`origin/main` before merging). `git merge origin/main --no-edit` auto-merged cleanly — Git
resolved the overlapping edits in `sqlite-lane-outcome.store.ts`/`.spec.ts` itself, no manual
conflict markers, no `git status` leftovers. Verified our `limitWindowKind`/`limitResetAt`
column-map lines (`sqlite-lane-outcome.store.ts:85-86`) survived intact. Reran the inner loop:
- `npm run verify -- --related -p @ptah-extension/lane-outcomes,@ptah-extension/vscode-lm-tools`
  — 2 tasks succeeded (`.ptah/tmp/merge2-related.log`).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/lane-outcomes,@ptah-extension/vscode-lm-tools`
  — 4 tasks succeeded (`.ptah/tmp/merge2-lint-typecheck.log`).
Task 7.0 (sibling-branch check) is now satisfied: the sibling is merged into main and we're
merged up to date with it.

## Batch 7 — DONE (commit ba4db52610)

`laneStops()` now spreads `stopWindowKind`/`stopResetSource` onto the `LaneStopSignal`s it
builds; `LaneLocalOutcome` widened with `limitWindowKind?`/`limitResetAt?` and `compactOutcome()`
copies both (closes the Blocking review-round-2 finding: these fields used to get silently
dropped before reaching the router). Added 2 regression tests to
`agent-namespace.limits.spec.ts`: a confirmed-room engine + fresh parsed-reset stop → `at-limit`
(finding 7, the whole point of this task); a persisted outcome's `limitWindowKind`/`limitResetAt`
surviving `compactOutcome()` into `recentOutcomes`.

**Found but did NOT fix:** `npm run verify -- --related -p @ptah-extension/vscode-lm-tools`
surfaced 1 failure, `lane-usage.tool.spec.ts` "U5/U6 grok with a recent usage-limit failure".
Initially guessed (wrongly, corrected in Batch 8 below) that this was `whyOf`/`suggestedAction`
not yet aligned. Confirmed unrelated to Batch 7 by stashing this batch's changes and re-running
the same spec file in isolation (identical failure with or without Batch 7). Verified clean with
a narrow run instead: `agent-namespace.limits.spec.ts` 20/20 passed; lint+typecheck 2/2 green.

## Batch 8 — DONE (commit a35eef08de)

`earliestPoolReset` now returns `{ resetsAt, windowKind? }`; `suggestedAction` clamps every
`wait-until` to `Math.max(resetsAt, now)`; `LaneUsageLane` gains `limitWindowKind?` (set from
whichever pool/evidence verdict supplied the reset, carried through `verdictCore`); `whyOf`
appends `" (<kind> window)"` and aligns its block's `resetsAt` with the evidence verdict's
earlier parsed reset the same way `suggestedAction` does (review round 2, finding 3) — **but
only when `rawBlock.kind !== 'recent-failure'`**: a first pass that applied this unconditionally
broke the existing "estimated retry" case, where `recentFailureBlock`'s `resetsAt` is
*deliberately* `undefined` (shown via its own "retry estimated after..." suffix instead); caught
by rerunning `lane-usage.tool.spec.ts` before committing. Replaced the stale `laneBlock()`
comment in `agent-limit.state.ts` with the three-way rule. Added 4 new cases to
`lane-usage.tool.spec.ts` (clamp sanity; confirmed-room + parsed weekly reset; pooled parsed
reset carries its kind; R3 engine-at-limit lowered to an earlier parsed reset, `why` and
`suggestedAction` citing the same time) and 1 to `spawn-route-resolver.spec.ts` (a pin to a
confirmed-room-with-parsed-reset lane still spawns, no source change needed there since the
override reaches routing as `near-limit`, never the `'at-limit'` `pin-held` reason).

**Root cause of the Batch-7-flagged failure, found while fixing Batch 8 (correction to the
guess above):** it is NOT in `lane-usage.report.ts` at all. `formatAgentList`
(`mcp-response-formatter.ts:1792`) calls `formatPlanLimitsSection(limits)` and
`formatAlternatives(limits)` with no `now` argument; both default to `now = Date.now()`
(`agent-limit.formatter.ts:292`), so they use real wall-clock time instead of the test's fixed
`NOW` (2026-10-03). As real time drifts past that fixture date, a "10-minutes-old" recent
failure looks ancient and the recent-failure override no longer fires in that code path only.
Confirmed by finding the same failure pattern in 2 more `agent-limit.formatter.spec.ts` tests
once a wider `--related` run picked them up. **Out of scope for this task**: neither
`mcp-response-formatter.ts` nor `agent-limit.formatter.ts`'s `formatPlanLimitsSection`/
`formatAlternatives` call sites are in any batch's write set, the bug has nothing to do with
window-kind/reset parsing, and it predates this task (both files untouched since before Batch 1
per `git log`). Left unfixed; flagged here and in the commit message for whoever owns
`ptah_agent_list`'s Markdown rendering.

Also found, also out of scope, also pre-existing: one `mcp-response-formatter.spec.ts` OOM
("Jest worker ran out of memory") under the wider `--related --changedSince=main` suite
selection, and one `code-namespace.nav.spec.ts` Windows `EPERM` creating a symlink. Neither
touches plan-limit code at all.

## Remaining

- Wave 4: Batch 10 (cross-component regression, senior-tester). No separate "Phase B" review
  was ever spawned for this task — re-check batches.md's per-batch "Phase review" lines before
  Wave 4 to confirm whether 7/8 need their own cross-side review or fall under Batch 10's
  regression pass. Starting now.
- Then: full PR flow (verify, cross-family review per task rules, commit, push, open PR
  against main, watch CI/reviews, set task.md to in_review). Not started.

## Open watch items

- Migration 0089: re-confirm `origin/main` still has head `0088_memory_owner` right before the
  PR push (confirmed free through both merges above).
- Never edit TASK_2026_2402_3d80-owned files (auth-providers quota readers, ledger,
  plan-usage.service.ts, plan-limit types/utils, acp-runtime, agent-sdk, usage-analytics,
  frontend).
- Also untouched per `context.md`/batches.md: `lane-limit-classifier.ts`,
  `spawn-route-resolver.ts`, `lane-outcome-reader.service.ts`, `key-value-lane-outcome.store.ts`,
  `in-memory-lane-outcome.store.ts` — all of which the PR #1688 merge just touched/left in a new
  state upstream of us; read, don't edit, when Batch 7/8 touch adjacent code.
