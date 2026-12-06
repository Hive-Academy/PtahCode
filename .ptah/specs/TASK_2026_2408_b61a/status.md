# Status - TASK_2026_2408_b61a

Updated: 2026-12-06 (after Wave 2 and the origin/main merge, during Wave 3 wait)

## Done (7/10 batches, all committed on feat/limit-window-reset, no push yet)

| Batch | What | Commit |
| --- | --- | --- |
| 1 | Shared contracts (stopWindowKind/stopResetSource, LaneOutcomeRecord fields, LANE_LIMIT_WINDOW_KINDS) | b23c59e8fc |
| 2 | Verdict rule (deriveLaneLimitVerdict provenance-aware override, D5 re-read) | 1139c6e77f |
| 3 | Migration 0089 (lane-outcomes limit window + reset columns) | 657936c8d8 |
| 9 | Docs (R21.1 three-way rule, ptah-tools.md) | 1799ec5325 |
| 4 | Lane-outcomes schema + store (column map, fixtures) | e1b72a8148 |
| 5 | APM live stamping + outcome writer | 2e904769cf |
| 6 | Router recent-limit fact + warning card | ab889a46e9 |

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

## In progress

- Lane `676715b3-749c-4111-a78f-867f9f33983c` (antigravity/gemini-4-neon-high, resumed from the
  same CLI session `fd0c0f95-d21d-4f8b-af8c-21b5d0319602`): focused re-review of commit
  `5fe6fe1d35` only. Started ~14:21 UTC 2026-12-06, still running. Asked it to also confirm
  deferring Minor finding 4 is acceptable. This session is idle, waiting on its completion
  signal (adopted into this session; do not re-spawn or poll). Deliverable:
  `phase-a-review-round2.md`.

## Remaining (blocked on the round-2 review verdict above)

- Wave 3: Batch 7 (evidence namespace stop mapping — Task 7.0 sibling-branch check for
  `feat/limit-followups` first, then Task 7.1), then Batch 8 (ptah_lane_usage report +
  pin warning), sequential, same project.
- Wave 4: Batch 10 (cross-component regression, senior-tester), after 7/8/9 committed and
  the Phase B review (if distinct from the Batch 2-5 review above — re-check batches.md's
  per-batch "Phase review" lines) is accepted.
- Then: full PR flow (verify, cross-family review per task rules, commit, push, open PR
  against main, watch CI/reviews, set task.md to in_review). Not started.

## Open watch items

- Sibling branch `feat/limit-followups` may touch `agent-limit-evidence.ts` and the
  lane-outcomes reader (2,000-row cap, workspace filter, `$limits` RPC parity). Task 7.0
  re-checks this before Batch 7 starts. If merged into origin/main first, `git merge
  origin/main` (never rebase) before continuing.
- Migration 0089: re-confirm `origin/main` and `origin/feat/limit-followups` still have
  head `0088_memory_owner` right before the PR push (both heads were free as of Batch 3).
- Never edit TASK_2026_2402_3d80-owned files (auth-providers quota readers, ledger,
  plan-usage.service.ts, plan-limit types/utils, acp-runtime, agent-sdk, usage-analytics,
  frontend).
