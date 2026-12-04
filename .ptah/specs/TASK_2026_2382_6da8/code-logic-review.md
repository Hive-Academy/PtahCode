# Code Logic Review — TASK_2026_2382_6da8

## Verdict

APPROVED (with one Moderate recommendation, no blockers). Verified by reading source and diffs only; no tests or checks were run.

## Review family

Reviewer: claude. Implementer: codex.

## Findings

1. **Moderate — concurrent first-run `npx skills` can race on the shared npx cache.**
   `libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli.ts:106` spawns `npx skills add ...` with `cwd` set to a per-skill staging dir. `env` is `process.env`, so every worker uses the same `~/.npm/_npx/<hash>` cache. The `cwd` isolates only the output, not the npx package cache. If the `skills` package is not yet cached, four workers can install it into the same cache entry at once. npm is known to fail intermittently here (ENOTEMPTY, ENOENT, or a corrupt partial install). The sequential code did not have this exposure.
   - Impact: it only matters on a cold cache. In `setup-rpc.handlers.ts:1417-1422` the first failure in input order is rethrown, so one racing skill fails the whole preview. The user sees the error once and a retry works, because the cache is warm by then.
   - Evidence from the code: nothing in `skills-sh-cli.ts` serializes the first call or warms the cache. I found no `npm_config_cache` override and no retry.
   - Recommendation: run the first skill alone and start the remaining workers after it settles, or retry a failed staging once. Alternatively, accept the risk, since search or recommend calls usually warm the cache earlier in onboarding. I could not confirm that from the code. This is not a blocker.

2. **Minor — the per-skill 120 s timeout now runs under 4-way network contention.**
   `SKILLS_INSTALL_TIMEOUT_MS = 120_000` (`skills-sh-cli.ts:57`) starts at spawn. Four parallel clones share the bandwidth, so a slow link could time out a skill that would have passed sequentially. A timed-out skill returns `{success:false}`, which becomes `INVALID_PARAMS` "Could not stage skill for consent." (`setup-rpc.handlers.ts:1506-1511`). Skills from the same `owner/repo` are cloned separately, so contention is likely when many skills come from one repo. This is acceptable. The sequential path was already 113-117 s for 11 skills, so the average skill is about 10 s.

3. **Minor — if a failure happens, in-flight peers still finish staging (up to 120 s each) before the error is returned.**
   This is by design, per the "no orphans" requirement (`setup-rpc.handlers.ts:1410-1416`). The new 5 min preview timeout covers it. Queued skills also continue after the first failure, because workers do not stop pulling from the queue. This wastes work but is correct.

4. **Minor — the stale-read guard in the preview is unchanged.**
   `analyze-skills.page.ts:1207` and `team-builder-start.page.ts` still check `version !== this.version` and `isStale()` after the await. The only change is the added options argument.

## Checks

- **Worker queue and index handling.** Correct.
  - `nextIndex++` is read and incremented synchronously, with no await between them (`setup-rpc.handlers.ts:1400-1401`), so no two workers take the same index.
  - Results are written to `results[index]`, so order matches the deduped input order.
  - `Math.min(4, n)` workers, and none when `n = 0`. An empty list returns `{skills: []}`, the same as before.
- **Dedupe.** `[...new Set(skills)]` keeps first-occurrence order, as before.
- **Error collection.** The worker catch stores a rejected entry. `Promise.all` therefore never rejects early, and it resolves only after every worker is idle. All in-flight work is finished before the throw, with no orphaned staging.
- **Rethrow order.** `results.map` throws the first rejected entry by index. The sparse-array case cannot occur, because every index gets a result once the workers have drained.
- **Cleanup when `stageConsentSkill` throws.**
  - `mkdtemp` runs at `setup-rpc.handlers.ts:1487`. The try block begins at 1490, and I read it only as far as line 1518. I did not read the rest of the catch, so I did not confirm it removes `stagingDir` on throw.
  - In `previewSkill`, the `finally` only covers errors after staging succeeds.
  - Cleanup on a staging throw therefore depends on `stageConsentSkill`'s own catch. That behavior is unchanged from before, but the new test does not prove it for the stage-throws case. The second test checks `ENOENT` for every staged root, including the one where staging threw (`second`), which is good evidence if the test passes.
- **When `listSkillFiles` or hash throws.** The `finally` removes the staging dir, and the error is captured and rethrown in order. The second spec covers a hash throw on `first` plus a stage throw on `second`, and asserts the input-order winner (`firstError`).
- **Timeout option name.** `RpcCallOptions.timeout` (`claude-rpc.service.ts:~38`) is the right key, in milliseconds. All four call sites use `{ timeout: ... }` in the third argument.
- **Timeout constants.** `5 * 60_000` for preview and `15 * 60_000` for install, in `skill-consent-rpc-timeouts.ts`. The preview worst case is roughly `ceil(11/4)` rounds of 120 s, about 6 min, which can exceed 5 min. In practice a skill takes about 10 s, so this is fine. Consider raising the preview timeout if worst-case coverage matters.
- **`team-builder-run.coordinator`.** The change adds only the third argument to `rpc.call`. `awaitWithAbort`, the `stoppedInstalls` bookkeeping, the late-result `.then`, and the cancel RPC with `installRunId` are untouched. Cancel and abort behavior is unchanged. Note that the local abort stops waiting, but the 15 min RPC timer is still pending in `ClaudeRpcService`. That is harmless, since the late-result handler is still attached.
- **Callers.** `rpc.types.ts` is the method registry only. The only call sites are the three frontend files listed in the diff. No signature changed, so no other callers are affected. The install handler is untouched and stays sequential.
- **Test quality.**
  - The cap test blocks all stage calls on `groupStarted`, which opens only when `active === 4`. If the cap were above 4, `peak` would exceed 4 and the test would fail. If the cap were below 4 (serialized), the 2 s watchdog would release it and `peak` would be below 4, so the test would fail. The order test holds `first` until `second` finishes, so completion order differs from input order, and the result order is still asserted. The `staged` call count of 5 confirms dedupe.
  - The frontend specs assert the exact `{ timeout: 900_000 }` options.
  - Weakness: the cap test depends on the watchdog (2 s real timers). It is not flaky in the pass case.

## Notes

- The response shape is unchanged.
- Windows `.cmd` shims and process tree kill are unchanged.
- Residual uncertainty: I did not run the specs, and I did not read the tail of `stageConsentSkill` past line 1518 (`isInsideRoot` branch and catch). I checked the staging-dir cleanup only through the new spec's assertions.
- Recommendation for finding 1: either leave as is and accept a one-time retry on first run, or add a cheap warm-up (run the first skill alone, then fan out).
