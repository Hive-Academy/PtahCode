# Review round 9 — pricing and usage providers

Verdict: **APPROVE**

Scope: uncommitted diff on `fix/pricing-usage-providers` versus `7121259b31`, including untracked `libs/backend/usage-analytics/src/lib/usage-deadline.ts`. Checked against `live-gaps-r8-diagnosis.md` and `fix-round-8-report.md`. Source was read at the writers. Specs were executed and read. No source or spec file was edited.

Skills: `ui-ux-designer` and `angular-frontend-patterns` are not in this session. The UI change removes the repository share bar. The design reference is diagnosis section 4 (repository known cost must not be shown as a share of the selected workspace). No dev server or screenshot was run; serve and build are outside this review. The component spec asserts the rendered DOM.

Checks: `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts` — 3 suites, 63 tests, 0 failed. `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts` — 2 suites, 73 tests, 0 failed. `tsc` and eslint were not re-run.

## Round 8 fixes

### Independent stored valuation and bounded catalog pricing — fixed

Known-model rows are priced before the Codex model lookup, and neither step awaits the disk spend scan. `usage-summary.service.ts:126-155` slices the workspace candidates, prices every non-legacy row, and only then starts the 1.5s lookup. Source reads are started at `:77` and consumed later at `:270`. A stalled `CodexSource.read` cannot sit in front of Antigravity pricing.

`usage-pricing.service.ts:24-36` bounds the shared catalog wait at 500ms. `untilAborted` (`usage-deadline.ts:4-15`) resolves `ABORTED` when that controller fires, and the bundled card is used. The same controller stays aborted for the rest of the summary (`:24`), so a second row does not start another catalog wait. A lookup that returns inside the budget still sets `priceSource` to `openrouter` (`:30-32`).

`usage-summary.service.spec.ts:650-672` leaves the spend scan pending until `readLedgerModels` runs and expects `price` to have been called once already, with the Antigravity fact priced and the ledger reason free of `Stored usage valuation is partial`. The previous order awaited that scan before any candidate, so this test hangs on the old code. `usage-pricing.service.spec.ts:50-61` uses a never-settling catalog for `gemini-4-neon`, `claude-opus-5-5-medium`, and `gemini-4-hydrogen-high`, with cache reads set and cache writes left at 0. It expects a positive bundled cost, an aborted deadline, and a second call that does not touch the catalog. The old `getPricing` loop had no deadline, so that test hangs.

The cache-read bucket is still passed into `calculateMessageCost` at `usage-pricing.service.ts:53-62`. The new assertion is `costUsd > 0`. Input and output on the fixture are also non-zero, so the assertion does not isolate the cache-read term. It does lock the deadline, which is the failure the diagnosis reproduced.

### Legacy Codex attribution — fixed

`codex.source.ts:27-44` opens rollout files whose names are in the ledger native-id set, newest day first (`:116-122`). A file is kept only when `session_meta.payload.id` equals that filename id (`:38`, `:92-98`). Conflicting ids clear `nativeId` (`:112`). Zero models are ignored. Two or more models record `null` (`:40-41`, `:100-102`). A second file that disagrees also records `null`. Empty evidence does not wipe a model already accepted.

That map is applied only inside `valueLedgerRows` (`usage-summary.service.ts:452-475`). `null` and missing ids leave the sentinel in place. Disk spend still goes through `read` and `workspaceMatches` (`codex.source.ts:67`, `file-facts.ts:53-59`). Foreign CWDs are not pushed onto the spend list.

`usage-summary.service.spec.ts:613-647` writes four real rollouts under a foreign CWD: payload id matches `native-codex`; filename `wrong-id` carries payload `different-id`; `conflicting` has two models; `missing` has no file. The summary has one `gpt-5.5` ledger fact with disjoint input `7` and one unattributed fact with input `21`. Trusting the filename alone would price `wrong-id` and change those totals. Taking the first of two models would price `conflicting`. Admitting foreign disk spend would add the `different-id` token row, whose session id is not in the ledger, so dedupe would not hide it. The previous CWD filter dropped the matching foreign file before any model map was built.

### Valuation partial reasons — fixed

`usage-summary.service.ts:123-170` records the active step. A workspace cap, a step timeout, and a thrown read or pricing error each add their own reason. The ledger status at `:233-234` uses `Stored usage valuation is partial (...)` only when that set is non-empty. A parent abort still reports `time-budget` first. A Codex spend-scan abort is reported on the Codex source at `:379` and `:386-387` and does not by itself fill `valuationReasons`.

`usage-summary.service.spec.ts:650-672` expects a Codex `time-budget` beside a ledger reason that is not the valuation-partial sentence. `:675-695` expects `Stored usage valuation is partial (Codex model lookup time budget)` while the Antigravity row stays `model-priced` and the legacy row stays `__unattributed__`. `:698-713` expects the exact `row limit` and `candidate read error` sentences. The old status was the bare sentence `Stored usage valuation is partial`, so these assertions fail on that string.

### Repository card scope — fixed

`usage-summary.view-model.ts:292-303` keeps repository known cost as dollars and does not divide it by the workspace total. `knownCostShare` is gone. `usage-dashboard.component.html:179-187` renders the known-cost label and, when present, `valuationPartialReason`. The progress bar, percentage, and workspace denominator are gone. `usage-dashboard.component.ts:133-134` no longer exposes `formatShare` to that template.

`usage-summary.view-model.spec.ts:578-624` parses a repository known cost of `$5.00` against a workspace total of `$4` and expects both figures unchanged, with the valuation reason preserved. `usage-dashboard.component.spec.ts:143-159` renders a `$3.50` repository card against a `$2.00` workspace fact, expects the valuation reason, expects no `usage-repository-share` node, and expects the card text not to contain `$2.00`. The old template wrote `formatShare(...) of ${workspace} known cost` into that node.

### Foreign worktree partial valuation — fixed

`usage-summary.service.ts:252-258` prices other-worktree rows with their own 10s signal and the shared catalog controller. A cap or a valuation timeout sets `valuationPartialReason` on that repository only. Those overrides are passed to `getRepositoryUsageTotals` and are not copied into the workspace hour map (`:146-151`).

`usage-summary.service.spec.ts:716-745` covers `row limit` and `time budget`. It expects `Other worktree valuation reached its ${reason}` on the repository, a single workspace fact for the workspace model, and a ledger reason that is not the valuation-partial sentence. The previous code ignored `foreign.partial`, so the reason field was absent and this assertion fails.

### Deadlines, abort, and RPC compatibility — fixed

`untilAborted` (`usage-deadline.ts:6-8`) attaches a catch when the signal is already aborted, so a later rejection from the abandoned work is handled. While the signal is live, `work.then(resolve, reject)` handles fulfillment and rejection, and `finally` removes the abort listener (`:10-14`). A late `reject` after `resolve(ABORTED)` hits an already settled promise and does not surface as an unhandled rejection.

`takeBudget` (`usage-summary.service.ts:70-72`) composes the parent RPC signal with `AbortSignal.timeout`. The Codex lookup uses that signal both to stop `readLedgerModels` and to end the wait (`:158-161`). Catalog timers are cleared in `price`'s `finally` (`usage-pricing.service.ts:34-35`). Source deadlines and their grace timers are cleared in the source-read `finally` (`usage-summary.service.ts:108`). Parent abort still wins the ledger status (`:233`) and the source status (`:272-274`).

`valuationPartialReason` is optional on the strict repository schema (`rpc-analytics.types.ts:55`). Payloads that omit it still parse (`usage-summary.view-model.spec.ts:552-564` and `:627-638`). Payloads that include it parse (`:597`). `UsageSummaryParamsSchema` is unchanged. The handler still parses the response with `UsageSummarySchema` (`analytics-rpc.handlers.ts:114`), and the shared-host vitals cache uses that same schema. A same-build Electron client and host accept both shapes.

## New findings

### Low — one unreadable rollout fails the whole Codex model lookup

`CodexSource.readLedgerModels` awaits `cache.read` with no per-file catch (`codex.source.ts:37`). `FileFactsCache.read` (`file-facts.ts:19`) rejects when `fs.stat` or the stream fails. That rejection skips the partial map and lands in the valuation catch (`usage-summary.service.ts:168-170`), which records `Codex model lookup error` and prices none of the legacy rows. The spend scan already isolates a bad file at `codex.source.ts:61-68`.

Suggested fix: catch around each rollout, skip that file, and return the models already accepted. Reserve the valuation error for a failure of the walk itself.

## Checked, not filed

- A lookup that loses the 1.5s race returns `ABORTED` or is ignored because `modelSignal.aborted` is set (`usage-summary.service.ts:160-161`). `readLedgerModels` can already hold a partial map (`codex.source.ts:33`). Applying that map before the newest-first walk finishes could accept one model and miss a later conflicting file. Leaving those rows `__unattributed__` matches the ambiguous-evidence rule.
- Other-worktree valuation still uses an empty model map (`usage-summary.service.ts:253`). That was already true before this diff. Workspace legacy rows are the rows that gained native-id evidence. Foreign disk spend is still excluded by the CWD filter.
- In-workspace disk rows for a ledger native id still go through `hasWorkspaceCodexRun` (`usage-summary.service.ts:297-303`). The attribution test's `different-id` disk row is the one dedupe would not suppress; the CWD filter is what keeps it out.
- The repository "partial" badge beside known cost (`usage-dashboard.component.html:183`) was already there. It labels known priced rows, separate from `valuationPartialReason`.
