# Status - TASK_2026_2408_b61a

Updated: 2026-12-06 (Batch 7 done; starting Batch 8)

## Done (8/10 batches, all committed on feat/limit-window-reset, no push yet)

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
surfaced 1 pre-existing failure, `lane-usage.tool.spec.ts` "U5/U6 grok with a recent usage-limit
failure" — `formatAgentList` doesn't yet reflect Batch 2's confirmed-room/near-limit override
rule. Confirmed unrelated to Batch 7 by stashing this batch's changes and re-running the same
spec file in isolation (identical failure with or without Batch 7). This is squarely Batch 8's
job (`whyOf`/`suggestedAction` alignment, Component 7 of the plan) — left for Batch 8 to fix.
Verified clean with a narrow run instead: `agent-namespace.limits.spec.ts` 20/20 passed directly
via `npx jest --runTestsByPath`; lint+typecheck for `@ptah-extension/vscode-lm-tools` 2/2 tasks
green (`.ptah/tmp/batch7-lint-typecheck.log`).

## Remaining

- Batch 8 (`ptah_lane_usage` report + pin warning, same project, sequential after Batch 7):
  fix the pre-existing `lane-usage.tool.spec.ts` failure above as part of its own scope (align
  `whyOf`/`suggestedAction` with the confirmed-room/near-limit override rule), plus the rest of
  plan Component 7 (`earliestPoolReset`, lane row type, stale comment in `agent-limit.state.ts`,
  `spawn-route-resolver.ts` — no source change expected there per the plan, ptah-tools.md
  already done in Batch 9). Starting now.
- Wave 4: Batch 10 (cross-component regression, senior-tester), after 7/8/9 committed. No
  separate "Phase B" review was ever spawned for this task — re-check batches.md's per-batch
  "Phase review" lines before Wave 4 to confirm whether 7/8 need their own cross-side review or
  fall under Batch 10's regression pass.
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
