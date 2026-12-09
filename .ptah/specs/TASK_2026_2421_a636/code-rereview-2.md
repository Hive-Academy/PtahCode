VERDICT: REVISE

Scope: read-only re-review of commit `3827b8486b281e75345328763a13d4f5b3bb25ea` (`git show 3827b8486b`, 6 files). No source edits, no commit/push, no verify/nx. Evidence is code/spec diff.

## Item-by-item

1. **Start() captures generation before pre-checks and skips spawn if `terminateAll()` bumped it — FIXED (stated window).**
   - `CliInstallRunner.start()` stores `const generation = this.generation` before pre-checks and only then awaits `isAlreadyInstalled()` / `installerCommand()` (`libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.ts:156-167`).
   - After pre-checks it rejects when the generation changed: logs and returns `{ ok: false, reason: 'unavailable' }` without spawning (`cli-install-runner.ts:168-174`).
   - `terminateAll()` increments the generation first (`cli-install-runner.ts:195-197`).
   - Spec covers the case: "a start whose pre-checks span the quit does not spawn" (`cli-install-runner.spec.ts:359-371`).

2. **stop() skips the kill when `run.closed` after `whenSpawned` — FIXED.**
   - `stop()` awaits `run.handle.whenSpawned`, then kills only when `pid !== null && !run.closed` (`cli-install-runner.ts:491-498`).
   - `close` marks `run.closed = true` and is ignored while stopping (`cli-install-runner.ts:372-376`); `stop()` sets `stopping` before the await (`cli-install-runner.ts:487-490`).
   - Spec covers the case: "cancel does not signal a pid whose installer already closed meanwhile" (`cli-install-runner.spec.ts:270-278`).

3. **deriveProviderSessionReadiness returns error only when no row (failed read keeps last row) — FIXED.**
   - After the checking guard, the function returns `error` only on `!row` (`libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts:164-169`). A present row falls through to installed/authenticated/signed-out/unverified handling (`:170-178`), so `readFailed` no longer masks a known row.
   - Specs updated: failed read with signed-in row => `ready`, failed read with signed-out row kept, missing row still => `error` (`provider-readiness.derive.spec.ts:128-132`).

4. **Store resets `sessionReadSettled`/`sessionReadFailed` on each mount read — FIXED.**
   - `recheckProviderSessions('mount')` resets both flags before the read (`libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts:195-199`).
   - Mount refresh invokes the mount mode (`provider-readiness.store.ts:124-129`); recheck/silent modes do not reset.
   - Existing mount spec still passes and now exercises the fresh mount verdict path (`provider-readiness.store.spec.ts:87-95`).

5. **terminateAll() stores an unpublished 'cancelled' state — FIXED.**
   - For each active run it marks stopping/finished, clears timers, removes from `active`, stores `status: 'cancelled', endedAt: this.now()` in `run.state` and `this.states` without emitting (`cli-install-runner.ts:198-207`). Comment documents the vetoed-quit rationale.
   - Spec covers it: no extra publish, `getState()` reports cancelled, and a vetoed quit frees a new start (`cli-install-runner.spec.ts:349-357`).

## New defects introduced by this commit

1. [Moderate] Residual quit window: a `start()` that begins **after** `terminateAll()` can still spawn an orphan installer. `terminateAll()` bumps generation and abandons active runs (`cli-install-runner.ts:195-209`) but sets no terminating flag and does not block new starts. `start()` only compares generation after pre-checks (`cli-install-runner.ts:156-174`) and `spawn()` has no quit guard (`cli-install-runner.ts:288-385`), so a start invoked after `terminateAll()` captures the already-bumped generation and proceeds to spawn. This is the remainder of code-rereview item 1's "spawn after terminateAll()" case. Fix: set a `terminating`/quitting flag in `terminateAll()` (or re-check generation) and reject at `start()` entry and/or at the top of `spawn()`.

2. [Minor] `stop()` can report `cancelled/timeout` for a process that already closed on its own. When `close` arrives during a stop it sets `run.closed` but returns because `run.stopping` is set (`cli-install-runner.ts:372-376`), so the actual exit code is discarded. `stop()` then sees `closed` and skips kill, but still flushes and publishes the requested stop status (`cli-install-runner.ts:491-515`). A cancel/timeout racing with natural exit therefore masks the real outcome (including a success/failure exit). Fix: if `run.closed` is observed after `whenSpawned`, finish from the recorded close result (or at least avoid fabricating a cancelled/timeout status) instead of unconditionally publishing the stop status.

VERDICT: REVISE
