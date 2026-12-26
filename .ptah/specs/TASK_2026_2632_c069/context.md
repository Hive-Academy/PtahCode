# Speed up CI: cache persistence, main seeding, skipped-test purge

## Findings (PR runs 51974878352 and 51982220465)

| Job | Wall time | Nx cache |
|---|---|---|
| typecheck | 18 min | 0/137 hit |
| test shards 1-4 | 8 to 16 min | 0/34 hit on shard 2 |
| checks | 15 min | 0/63 hit |
| electron-e2e shards 1-4 | 9 to 18 min | not used (`--skip-nx-cache`) |

Root causes:

1. The shared setup action cached `.nx/cache`. `nx.json` leaves
   `cacheDirectory` unset, so Nx writes to `~/.nx/<workspace-id>/`. The cache
   step never found a path and saved nothing.
2. `ci.yml` ran on `pull_request` only. Every Nx cache lived under
   `refs/pull/N/merge`, so no PR could restore a cache seeded on `main`.
3. Active Actions caches totaled 10.7 GB against a 10 GB quota. Ten
   `node_modules` entries took about 7.2 GB.
4. The Linux binary `npm install` ran in every job, even on a cache hit.
5. E2E shards split by test count, not duration. Shard 2 took 18 min and
   shard 3 took 9 min.

## Changes in this task

- `.github/actions/setup-ci/action.yml`: cache `~/.nx`. Install the Linux
  binaries only when the probe fails.
- `.github/workflows/ci.yml`: add a `push` trigger for `main`. Cancel
  in-progress runs for PRs only. Remove the typecheck `NX_CACHE_DIRECTORY`
  override, which the other jobs did not share.
- Remove skipped and fixme tests whose calls are standalone statements.
  Keep runtime gates inside `if` blocks (`provider-parity-live.spec.ts`,
  `lane-mcp-parity-evidence.spec.ts`). Keep env- and platform-conditional
  `test.skip` gates.

## Follow-up (done in the same PR)

- Unused helpers, imports and constants left by the purge are removed.
  `no-unused-vars` warnings in the changed specs went from 17 to 0. The
  remaining 32 warnings were already there.
- E2E ran its builds twice per shard: once in explicit steps, once through
  the `nx run ptah-electron-e2e:e2e` `dependsOn`. Shards now call Playwright
  directly, as the Windows job already did, so each build runs once.
- E2E specs are split by measured duration (`tools/ci/assign-e2e-shard.mjs`,
  `.github/ci/e2e-weights.json`). Playwright `--list` on the four shard lists
  returns 304 tests, the same as the unsharded total.
- The Linux binary install in the E2E shards now uses the same probe as
  setup-ci.

## Open

- `visual-review.spec.ts` is one file at about 405 s, so it sets a floor on
  the longest shard. Splitting that file is the next step.
- Actions cache quota is still exceeded (10.7 GB against 10 GB). The
  `node_modules` entries are the cause. Changing that strategy needs cache
  usage measured after this merges, so it is not changed here.

## Verification

- `npm run verify -- --related` on `@ptah-extension/chat`,
  `chat-streaming` and `rpc-handlers`: 3 tasks succeeded.
- `npm run verify -- -t typecheck` on the five touched projects: 5 tasks
  succeeded.
- ESLint on the changed specs: 0 errors, 47 warnings.
- Expected CI effect (not yet measured): Nx cache hits on PR pushes and on
  first pushes after a merge to `main`.
