VERDICT: APPROVED

# Gate 2 round 2 — fix-scoped re-review (TASK_2026_2422_0dcd)

Scope: the 7 round-1 findings and two new Blocking/Serious checks only; approved plan text and
`decisions.md` D8-D11 were not re-litigated. Source spot-checks only; nothing was run or edited.

## Round-1 findings

1. **Resolved — replay-only coverage no longer throws.** D-3 `:131-140` returns `null` when either
   live column is NULL, with the write updating live columns only from `source='live'` rows
   (component 3 `:281-283`). This is type-safe: the reader is already
   `Promise<SessionUsageCoverage | null>` (`session-stats-repository.ts:1066`) and the only
   production caller already branches on null (`usage-summary.service.ts:117,262`). Seams at
   `:146-149` and `:380` cover "old replay leaves live coverage unchanged" and "replay-only keeps
   facts/top sessions/counts".
2. **Resolved — `consumedBytes` now drives the pass budget.** D-2 `:113-117` and component 5
   `:311-313` replace the rowid delta with `chunk.consumedBytes ?? delta` at
   `usage-reconciliation.service.ts:263`; seam `:325` requires a test that fails on the current
   accounting. Confirmed the old formula at `:258-264` and the 4 MiB pass budget at `:50`.
3. **Resolved — Grok keys are mtime-free.** D-2 `:101-105` keys on `prompt_id`, else the line's
   starting byte offset, keeping mtime only for `occurredAtMs`; component 6 `:337-340` and the
   shared reader `:351-352` supply the offset, seam `:358` asserts unchanged row count plus no
   mtime in keys. Matches the confirmed defect at `grok.source.ts:59,72`.
4. **Resolved — worktree totals have a deadline and an outcome.** D-8 `:225-233` uses
   `takeBudget(WORKTREE_TOTALS_BUDGET_MS)` with the handler signal; component 3 `:285` accepts
   `signal?` and aborts before/between statements; component 7 `:369-373` maps timeout/abort and
   error to `worktreeTotalsUnavailableReason` while keeping repository totals. `takeBudget` exists
   (`usage-summary.service.ts:72-75`) and the handler's 24 s abort
   (`analytics-rpc.handlers.ts:41,105-113`) bounds the loop. Seam at `:380` tests the path.
5. **Resolved — component 1 is owned and ordered.** Component 1 `:239` gives it to the backend set
   first; handoff `:471-474` makes `{1..8}` the backend set with `1` first and frontend `9-11`
   starting after it lands.
6. **Resolved — collector-id → provider-id is explicit.** D-7 `:195-200` and component 6
   `:348-350` define `IMPORT_STATUS_PROVIDER_IDS` (typed keys), component 7 `:365-367` emits only
   provider ids, and seam `:380` tests the mapping plus the AC 3.5 importing lifecycle. Emitted ids
   (`grok`, `kimi-cli`, `opencode`, `antigravity`) resolve in
   `usage-formatting.ts:235-253`.
7. **Resolved — `repository-usage.spec.ts` has one owner.** Component 3 `:293` owns it and its
   fixture gains `session_usage_coverage` (live columns) and `usage_import_status`; component 7
   `:380` states all summary/status behaviour stays in `usage-summary.service.spec.ts`. Confirmed
   the fixture currently lacks both tables (`repository-usage.spec.ts:6-17`).

## New Blocking / Serious issues introduced by the revision

None. The revision is internally consistent: the "Settled decisions" section matches
`decisions.md` D8-D11, the Antigravity fallback is removed consistently from D-4 and component 3,
and no AC→component mapping regressed. Contract, Nx-boundary, DI and both-write-order dedupe
conclusions from round 1 are unaffected by these edits.

Implementer note (not a finding, does not affect the verdict): Grok's offset fallback in D-2/6 must
use the absolute file offset, not a chunk-relative index, so a different pass budget cannot re-key
the same line.
