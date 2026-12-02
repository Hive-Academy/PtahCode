# Code Review Round 3 — TASK_2026_2383_9d2e (F3 chip + status-sync read propagation)

Scope: ONLY the three commits `d1ee549e76..HEAD` (`cfca9f080e` status-sync read, `ede11e0ee0`
spec migrations, `1e3410b771` F3 chip), per `.ptah/specs/TASK_2026_2383_9d2e/review-diff-round3.patch`.
Delta verified complete: `git diff --stat d1ee549e76..HEAD -- libs apps` lists exactly the 10 patch
files, nothing else. READ-ONLY: no source edited, no git writes. Rounds 1–2 (code-review.md,
code-review-round2.md) approved the rest of the PR and were not re-reviewed.

Note on tooling: no `ptah_*` tools exist in this session's tool list, so the lane-policy Ptah
reads (`ptah_grep`, `ptah_read_symbol`, `ptah_inspect`) could not be called; native Read/Grep and
read-only `git log`/`git diff --stat` were used as the fallback.

## Verdict: APPROVE

All three delta items are correct, tested, and consistent with the recorded decisions (O37, O38,
DS6). The two tracked risks from the task brief — DB-error propagation widening the listRuns blast
radius, and effect loops/repeated lane reads — were checked in depth: the propagation is
policy-mandated and guarded by the migration runner, and the effect cannot loop or re-read on
polling. Three Minor and two Nit findings below; none blocks merge.

## Findings

| ID | Severity | File:line | Issue | Suggested fix |
| --- | --- | --- | --- | --- |
| R3-1 | Minor | libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:94-97 | `liveLimits` reads `store.laneListing()` with no `laneListState` check. The store deliberately keeps the last listing when a reload fails (review-runs.store.ts:124-125 comment, catch at :431-434), so after a failed reload the chip keeps showing a stale `at-limit` while its title claims "Current lane state, read now" (review-cause-summary.component.ts:29). The lanes settings section distrusts the same stale listing via `usableListing` (review-lane-options.ts:70-75 returns null on `'error'`), and decision O38 records "Failed read → no chip" — the chip deviates from both. | Gate on state, mirroring `usableListing`: `const listing = this.store.laneListState() === 'error' ? null : this.store.laneListing();` (or reuse the exported `usableListing`). Add a spec: listing set + `laneListState` `'error'` → no chip. |
| R3-2 | Minor | libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.ts:29 | The DS6 misreading guard — "Current lane state, read now. It is not part of this run's record." — lives only in a `title` attribute on a non-focusable `<span>`. Keyboard, touch and most screen-reader users never receive it, so the one piece of context that prevents misreading the chip as run history is mouse-only. The chip also appears asynchronously (after `loadLanes` resolves) with no live region, though it sits inside a `ptah-alert` without `live` (:21), so its late arrival is silent. | Carry the qualifier in accessible text: an `sr-only` suffix inside the badge (e.g. "Now at limit, current lane state") or a short visible qualifier; keep `title` as a sighted-mouse tooltip only. |
| R3-3 | Minor | libs/backend/review-core/src/lib/persistence/review-query.repository.ts:85, :124 | `mapRun` calls `readReviewStatusSync` per run and `listRuns` maps up to 100 rows (:124), so one DB-level fault on `review_status_sync` now fails the entire list RPC (and `getRun`, :134) where the old `catch` omitted only that run's `statusSync`. Verified mitigations: migration 74 is registered (persistence-sqlite/src/lib/migrations/index.ts:525-527) and applied at open — a migration failure closes the connection with `PERSISTENCE_UNAVAILABLE` instead of serving a half-migrated DB (sqlite-connection.service.ts:271-289), so the table always exists in production; malformed rows still read as absent via `safeParse` (review-status-sync-read.ts:30, :36); sibling `review_status_sync` reads already propagate identically (sqlite-review.repository.ts:47-81); the renderer degrades to a retryable error state, not a crash (review-runs.store.ts:179-184, :339-341). Residual trigger is corruption localized to that one table — accept and document; this is the degradation-audit-mandated behavior. | None required (policy-mandated, sibling-consistent). Record the widened blast radius in decisions.md so the trade-off is explicit. |
| R3-4 | Nit | apps/ptah-electron-e2e/src/design-preview/review-run-detail.shot.ts:272-275, :185-194 | The F3 evidence shots open run 502 and capture after a fixed 300 ms without waiting for `[data-testid="review-cause-now-at-limit"]`; a slow fake-listener response (or a mock/schema drift that flips `laneListState` to `'error'`) would silently produce failed-run shots with no chip. | `await expect(detail.locator('[data-testid="review-cause-now-at-limit"]')).toBeVisible()` before the `*-03-failed` / `*-04-failed-lanes` captures. |
| R3-5 | Nit | libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:123-126 + libs/frontend/review-runs-ui/src/lib/components/review-lanes/review-lanes-section.component.ts:90-93 | The effect's `loadLanes()` flips the shared `laneListState` to `'loading'`; the lanes section swaps pool/pins for a skeleton on `'loading'`, so an open settings drawer would blink if a usage-limit run is opened in the same window. Race-safe (generation guard, review-runs.store.ts:420, :428) and transient; in practice the drawer and run list are not interactive together. Cosmetic only. | Optional: keep rendering rows during a reload — `usableListing` already keeps the listing while `'loading'` (review-lane-options.ts:74). |

## What was verified (per task brief)

**1. Status-sync read propagation (cfca9f080e + ede11e0ee0)**

- `readReviewStatusSync` (review-status-sync-read.ts:28-37) now lets `prepare`/`get` errors throw;
  row-level anomalies still degrade to `undefined` via `statusRow.safeParse` (:30) and
  `ReviewStatusSyncSchema.safeParse` (:36) — a malformed row behaves exactly as before.
- `retryIso` (:21-25) maps out-of-range/NaN/Infinity epoch values to `null` instead of throwing
  from `toISOString()`; side benefit: an out-of-range `retry_at` no longer hides the whole sync
  record (old code's catch returned `undefined` for the row). `z.number()` rejects NaN before
  `retryIso` runs; a non-number `retry_at` (SQLite dynamic typing) fails the row parse → absent,
  same as the old code. Spec coverage: review-status-sync-read.spec.ts:44-50 (both new tests pass).
- Consistency claim holds: `getStatusSync`/`getPendingStatusSync`/`getMachineStatusSync`
  (sqlite-review.repository.ts:47-81) have no catch and propagate, so the new behavior matches
  "the other review_status_sync reads".
- Caller blast radius: only caller is `mapRun` (review-query.repository.ts:85), used by `listRuns`
  (:124, per run, page size up to 100 from review-runs.store.ts:165) and `getRun` (:134). See R3-3.
- Spec migration sweep: the three setups in review-query.repository.spec.ts (:19, :132, :194) and
  lens-stage.runner.spec.ts:300 (which calls `getRun` at :316) now apply migration 74; the removed
  inline `db.exec` in the 'maps stop details…' test is correctly subsumed by setup. Grep across
  libs/backend specs confirms no other partial-schema spec reaches `ReviewQueryRepository`,
  `getRun`/`listRuns`, or `readReviewStatusSync` (sqlite-review.repository.spec.ts and
  dry-run-fixture.spec.ts never touch status sync), so no unupdated spec can newly fail.

**2. F3 "Now at limit" chip (1e3410b771)**

- No effect loop / no repeated reads: the effect (review-run-detail.component.ts:121-127) tracks
  only `usageLimitAttempt` (:99-102), a primitive (`attemptId` or `null`); `loadLanes` writes
  `laneListing`/`laneListState`, which the effect never reads tracked (`untracked` at :125), so no
  re-trigger. List polling cannot cause re-reads: `load()` replaces `runs` but never `selectedRun`
  (review-runs.store.ts:152-185), and even a fresh run object with the same attemptId leaves the
  computed's value unchanged — asserted by the spec (review-run-detail.component.spec.ts:432-433,
  `loadLanes` still 1 call after re-setting an equal run).
- Skip-while-`'loading'` loses nothing: the listing is global, so the in-flight read (whoever
  started it) populates the chip for the open run; a failed read leaves no chip only when no prior
  listing exists — see R3-1 for the stale-listing gap. A later run open retries from `'error'`.
- Races with the lanes settings section: both share `laneListing`/`laneListState`/`loadLanes`;
  concurrent loads are last-write-wins via `laneListGeneration` (review-runs.store.ts:80, :420,
  :428). `openSettings()` already calls `loadLanes()` unconditionally
  (review-runs-page.component.ts:291-295), so the drawer tolerates external loads. Visible
  interaction limited to R3-5.
- Chip gating is correct: usage-limit rows only (review-cause-summary.component.ts:52); row lanes
  are `stage.lane` ids (review-cause-presentation.ts:61, populated from `readStageLaneRecords` via
  review-query.repository.ts:77) — the same id space as listing `lane.id`. Map miss (lane removed
  from settings) or `null` input → no chip. Suffix logic ("Now at limit: codex" vs bare "Now at
  limit" when all row lanes are at limit) is tested both ways
  (review-cause-summary.component.spec.ts, new test in the delta).
- Copy: "Now at limit" matches the `at-limit` enum semantics
  (review-contracts/src/lib/review-lanes.schema.ts:93) and the DS6 follow-up wording
  (design-spec.md:320); visual-review.md:38-43 records the approved 1440 px render (warn chip
  beside `codex` only, no chip on auth/timeout rows). Accessibility caveat: R3-2.
- E2E mock (review-run-detail.shot.ts:217-227) validates against the strict
  `ReviewLaneListingSchema` (exact entry keys, strict `catalog`, `blockedModels` present —
  review-lanes.schema.ts:96-119), and run 502 has a codex usage-limit stop (:115-118) to trigger
  the effect. Capture-timing caveat: R3-4.
- Design reference checked: design-spec.md DS6 (:320) and visual-review.md F3 (:38-43). Per lane
  rules I did not re-run the Electron capture (e2e targets are out of bounds for this review);
  visual quality rests on the existing visual-review.md evidence plus the DOM specs run below.

**3. Checks run (lane-permitted only)**

| Check | Result |
| --- | --- |
| `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath review-cause-summary.component.spec.ts review-run-detail.component.spec.ts review-failure-display.spec.ts` | 3 suites, 35 tests, all pass, 0 snapshots |
| `PATH=$HOME/.nvm/versions/node/v24.15.0/bin:$PATH npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath review-status-sync-read.spec.ts review-query.repository.spec.ts lens-stage.runner.spec.ts` | 3 suites, 63 tests, all pass (Node 24) |
| `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` | clean |
| `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` | clean |
| `npx eslint <10 changed files>` | 0 errors; 4 `explicit-member-accessibility` warnings (`run`/`liveLimits`/`view` in cause-summary, `constructor` in run-detail) — same pre-existing pattern accepted in rounds 1–2, two new instances of it |

Not run (lane limits): nx targets, builds, e2e/Electron capture, workspace-wide checks.

## Regression checks on the delta patterns

- Removing the blanket catch does not change any success-path mapping: same `statusRow` parse,
  same redaction+300 cap, same kind classification; only the error path and the out-of-range
  `retry_at` path differ, and both have new specs.
- The effect introduces no new render loop: OnPush component, computed primitives, untracked
  store call; template reads (`liveLimits`, `lenses`, …) are unchanged in shape.
- No provider breakage: every pre-existing `ReviewRunsStore` stub in the touched specs gained
  `laneListing`/`laneListState`/`loadLanes`, and all 35 frontend tests pass, including the
  failure-display spec that renders the detail with the new bindings.
- Spec changes are additive except the store-stub extensions and the migration-74 setup additions;
  no existing assertion was weakened.
