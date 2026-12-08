# Batch B: plan-limit CLI backoff recovery (Kimi "usage read paused" at startup)

## Root cause (verified)

- `fallback-usage.runner.ts` cached every `cli-timeout` for `FALLBACK_SHORT_BACKOFF_MS` (5 min). Later reads
  returned `cli-backoff` with `retryAfter`.
- Kimi's 8 s window (`KIMI_CLI_TIMEOUT_MS`) covers a cold `kimi web --json` start plus two HTTP calls. During
  app-start load that start times out, and the card stays on `cli-backoff` for 5 minutes.
- `runnerFailure` in the Kimi source dropped `retryAfter`, so the renderer could not know when to retry.
- `PlanLimitsStore` has no polling, and `planLimits:changed` is pushed only on ledger change. Nothing reloaded
  after the backoff ended.

## Changed files

- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.constants.ts`: adds
  `FALLBACK_COLD_TIMEOUT_BACKOFF_MS = 30_000`.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts`: adds a per-run-key
  `timeoutStreaks` map.
  - The first `cli-timeout` of a key in this process is cached for 30 s.
  - A repeat timeout, with no success in between, is cached for 5 min.
  - A success deletes the entry.
  - Other failure backoffs are unchanged.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts`:
  - Adds `KIMI_CLI_COLD_TIMEOUT_MS = min(15 s, SLOW_LIMIT_LOOKUP_DEADLINE_MS - 1 s)`, which is 11 s.
  - Reads use the cold window until the first successful read in the process (`kimiWarm`), then 8 s.
  - `runnerFailure` now carries the runner's `retryAfter`.
  - Adds `resetKimiCliUsageForTests()`.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts`: this source keeps
  its own backoff (`cacheFailures: false`), so it reports its own retry instants:
  - A read refused inside the kill backoff gets `retryAfter = killRetryAt` (new `killBackoffReading()`).
  - A fresh failure gets `retryAfter` equal to the end of its backoff.
  - A read held by that backoff gets `retryAfter = held.until`.
  - A fresh kill, when the source is not disabled, gets `retryAfter = killRetryAt`.
  - A disabled source gets no `retryAfter`, because it never retries by itself.
- MODIFIED `libs/shared/src/lib/types/plan-limit.types.ts`: adds the optional
  `PlanLimitOwnerSnapshot.retryAfter?: number` (epoch ms). The change is additive. No zod schema covers this
  type: the renderer guard `isPlanLimitsSnapshot` checks structure only and accepts the extra field. Message
  constants and the payload map are not touched.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`: `assemble()` and the stale branch of
  `settle()` copy `reading.retryAfter` onto the snapshot.
  - `PlanUsageReading` is `Omit<PlanLimitOwnerSnapshot, …>`, so it gets the field automatically.
  - The private `retryAfterMs` duration hint is unrelated and stays off the snapshot.
- MODIFIED `libs/frontend/core/src/lib/services/plan-limits.store.ts`: adds a backoff reload (design below).
- Specs (MODIFIED):
  - `fallback-usage.runner.spec.ts`
  - `kimi-cli-usage.source.spec.ts`
  - `antigravity-cli-usage.source.spec.ts`
  - `plan-limits.store.spec.ts`

## Design: store-side reload (option chosen over a backend broadcaster)

`apply()` runs for pulls and pushes. After it installs a snapshot, it calls `scheduleBackoffReload()`:

- It clears any pending timer, so only one timer exists at a time.
- An owner counts as backed off when its `statusReason` is `cli-backoff` or `cli-timeout`. It also counts when
  the reason is `cli-unavailable`, `cli-exit-error` or `cli-not-signed-in` **and** a `retryAfter` is present.
  A disabled Antigravity source (`cli-unavailable` without an instant) therefore never loops.
- Delay = `clamp(min(retryAfter) - now, 5 s, 5 min)` plus jitter of `floor(random * 2 s)`. When an owner has no
  `retryAfter`, its wait is 30 s.
- When the timer fires, it increments a per-owner counter and calls `load()`. An owner with 3 reloads in a row
  is excluded. A snapshot in which the owner is no longer backed off, or no longer listed, resets its counter.
- The timer is cleared on `DestroyRef` destroy. A snapshot that is ignored as older leaves the pending timer
  in place.

Why the store and not the broadcaster:

- The store already owns the request scope: the union of surface scopes and the provider.
- The store already has the bounded-retry precedent (`incompleteRetryTimer`).
- A host-side timer would have to rebuild and re-push a scope it does not keep. It would also need new wiring
  in the analytics and broadcaster files that the other batch is editing.

## Decisions

- **Cold Kimi window = 11 s, not 15 s.**
  - Options: 15 s, or a value clamped to the outer deadline.
  - Evidence: `plan-limits-snapshot.service.ts` reads each owner with `min(limitLookupDeadlineMs('kimi') = 12 s,
    deadlineAt - now)`. A 15 s window would be aborted at 12 s and return an unread snapshot with no
    `statusReason`, so no reload would be scheduled.
  - Reversible: one constant.
- **"First run" means "until the first successful read in the process".**
  - Options: first attempt only, or until first success.
  - Why: a killed first start leaves the next start cold as well.
  - Cost: at most one 11 s read per backoff period, still inside the deadline.
  - Reversible.
- **Timeout streak is per runner key and survives non-timeout failures; only a success resets it.** This
  follows the brief ("subsequent consecutive timeouts keep 5 min; a success resets").
- **Reload uses `load()` without `refresh`.** A refresh would bypass the runner cache. For Antigravity it would
  count as a manual retry that passes its kill backoff.

## Out-of-scope observations

- `plan-limits-snapshot.service.ts` caches a snapshot for 30 s (`PLAN_LIMITS_SNAPSHOT_TTL_MS`). If a reload
  lands just inside that TTL, it can get the cached snapshot. The retry instant is then in the past, so the
  next reload clamps to 5 s and the cap of 3 bounds the series. No change was made; that file belongs to the
  other batch.
- `libs/frontend/core/tsconfig.spec.json` already has 117 type errors across many specs. Two are in
  `plan-limits.store.spec.ts`, at old lines that shifted to 328 and 439. None are in the new block.

## Checks run (all focused, `NODE_OPTIONS=--max-old-space-size=6144`)

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  on runner, kimi, antigravity and plan-usage.service specs: **4 suites, 202 tests passed**.
- `npx jest --config libs/frontend/core/jest.config.ts … plan-limits.store.spec.ts`: **49 passed**.
- `npx tsc --noEmit`:
  - auth-providers `tsconfig.lib.json`: 0 errors.
  - auth-providers `tsconfig.spec.json`: 0 errors.
  - core `tsconfig.lib.json`: 0 errors.
  - shared `tsconfig.lib.json`: 0 errors.
  - core `tsconfig.spec.json`: 117 errors, all of them already there before this batch (see above).
- `npx eslint` on all 11 changed files: 0 errors. The warnings were already there, apart from one
  non-null assertion this batch added, which was then removed.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: **TOTAL 0 unsuppressed**.
- Not run: build, serve, e2e and Electron visual checks, per CLAUDE.md. The final `?? 0` edit in the
  antigravity spec was not re-run; it gives the same value.
