# Review — TASK_2026_2593_c4d5 (reduce memory use of local Jest runs)

**Verdict: APPROVE**

All three `should fix` findings and both `note` items from the initial review are resolved in the updated diff (`git diff` over `a75132396f` plus untracked `scripts/jest-cache.cjs` and `scripts/jest-cache.test.mjs`), and no new defects were found.

## State of prior findings

### Should fix (resolved)

1. **`scripts/jest-cache.cjs:14-53` & `jest.preset.js:2,5,9` — empty/relative/throwing `HOME`, read-only home, unusable `PTAH_JEST_CACHE_DIR`, and in-repo fallback** — **FIXED**
   - `cacheDirectory()` now wraps `os.homedir()` inside its `try/catch`, rejects non-absolute `home` (`""`, relative strings) by returning `undefined`, and checks `paths.relative(paths.dirname(__dirname), root)` so a default cache inside the repository also returns `undefined`.
   - `prepareCache(root = cacheDirectory())` exits early on `!root`, runs `fs.accessSync(root, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK)`, and returns `undefined` on any creation or permission failure. `jest.preset.js:9` conditionally spreads `...(cacheDirectory && { cacheDirectory })`, leaving Jest its own default cache when `prepareCache()` returns `undefined`.
   - Verified with unit tests, direct Node probes (`HOME=""`, relative `HOME`, relative `XDG_CACHE_HOME`, repo-inside `HOME`, throwing `os.homedir()`, read-only `HOME`, `PTAH_JEST_CACHE_DIR=/proc/nonexistent/jest`), and real Jest runs under both `PTAH_JEST_CACHE_DIR=/proc/nonexistent/jest` and `HOME=""`.
   - Deletion safety is unchanged and intact: `.ptah-jest-cache` is only created when `root` is empty (`readdirSync(root).length === 0`), and `pruneCache` keeps `realpathSync.native`, `lstatSync` symlink checks at every level, Jest 30 filename regexes, 3-day retention, 24h lock/stamp guards, and `idle()` yields.

2. **`nx.json:64-78` — `typecheck-spec` cache misses edits to root `__mocks__/**/*`** — **FIXED**
   - `targetDefaults.typecheck-spec.inputs` now includes `"{workspaceRoot}/__mocks__/**/*"`, matching `namedInputs.jestRuntime` (`nx.json:37`) and covering `__mocks__/vscode.ts`.

3. **`.github/workflows/ci.yml:125-130` — `scripts/jest-cache.test.mjs` not executed in CI** — **FIXED**
   - The `Run scripts/ tests` step now runs `node --test scripts/jest-cache.test.mjs` alongside `npm run test:scripts`, `scripts/perf/clean-stale-nx.test.mjs`, and `scripts/seo/check-site.test.mjs`.

### Note (resolved)

1. **`scripts/verify-lock.mjs:415` & `scripts/verify-lock.test.mjs:172-187` — total-holder cap in `admission()`** — **FIXED**
   - `admission()` now checks `if (holders.length >= slots || !free.length)`, preventing a 2-slot client from admitting a third concurrent run when an older 3-slot checkout holds `slot 2` alongside `slot 0` (`holders.length === 2`), and keeping `PTAH_VERIFY_SLOTS=1` strict even when a higher slot is held.
   - Checked `admission()`, `staleReason()`, `readQueue()`, and `acquire()` against stale/dead/unreadable holders and `PTAH_VERIFY_SLOTS=1`: dead holders are broken by `queue[0]` (slot 0) or the first new-format ticket (higher slots); corrupt holders age out after `UNREADABLE_GRACE_MS` (30 s); transient `'read'`-unreadable holders map `startedAt` to `0` (avoiding `NaN` in `newest`) and count toward `holders.length` without deadlocking other free slots or starving the queue.

2. **`CLAUDE.md:20,27,38-41,59-75` — wording accuracy** — **FIXED**
   - Removed "On every push" from the PR CI description and added `typecheck-spec` to the CI target list (`CLAUDE.md:59-60`), added `jest.config.cjs` alongside `jest.config.ts` with the `scripts/verify.mjs --exec` command (`CLAUDE.md:67-69`), and clarified that Jest transpiles both backend and frontend specs without type checking while only backend, shared, and Electron projects run `typecheck-spec` in CI (`CLAUDE.md:73-75`).

## New findings

None. (Minor non-blocking observation: `scripts/verify-lock.test.mjs` remains excluded from `.github/workflows/ci.yml`, as prior to this change.)

## Commands run

- `node --test scripts/jest-cache.test.mjs scripts/verify-lock.test.mjs` — **passed** (28/28 tests, 0 failed, 0 skipped).
- `npx eslint jest.preset.js scripts/jest-cache.cjs scripts/jest-cache.test.mjs scripts/verify-lock.mjs scripts/verify-lock.test.mjs scripts/verify.mjs` — **passed** (0 errors; 3 pre-existing warnings in `scripts/verify-lock.mjs:177,447,465`).
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json && npx tsc --noEmit --project libs/backend/settings-core/tsconfig.spec.json` — **passed** (exit 0).
- Node fallback checks for `scripts/jest-cache.cjs` and `jest.preset.js` (empty `HOME`, relative `HOME`, relative `XDG_CACHE_HOME` + empty `HOME`, repo-inside `HOME`, throwing `os.homedir()`, read-only `HOME`, and `PTAH_JEST_CACHE_DIR=/proc/nonexistent/jest`) — **passed** (all returned `undefined` and omitted `cacheDirectory` from `jest.preset.js`).
- Node checks for `admission()` and `staleReason()` in `scripts/verify-lock.mjs` (unreadable `'read'` holders, `'corrupt'` 30 s grace, dead PID, and `PTAH_VERIFY_SLOTS=1` with higher slot held) — **passed**.
- `PTAH_JEST_CACHE_DIR=/proc/nonexistent/jest node scripts/verify.mjs --exec --task review -- npx jest --config libs/backend/memory-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-contracts/src/lib/memory-owner.spec.ts` — **passed** (32/32 tests, exit 0).
- `HOME="" npm_config_cache=/tmp/ptah-review-npm-cache node scripts/verify.mjs --exec --task review -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts` — **passed** (176/176 tests, exit 0).

## Final independent review (Claude, fresh context)

Scope: the complete diff against `main`, including the weekly cache directories and the CommonJS spec configs added after the first CI run.

1. Pruning did nothing below a symlinked parent directory: fixed and covered by a test.
2. One deletion error stopped the remaining deletions: fixed per entry and covered by a test.
3. A one-slot waiter that blocks later waiters: first reported as a defect, then withdrawn. The re-review simulated the proposed change and it starved the one-slot waiter. The queue behavior is unchanged from the first commit; a comment and a test now record it.

The re-review found no defect in the pruning changes (symlinked parent, links inside a generation, unreadable subdirectory). Windows junctions were not tested. It asked only for the reversal in item 3, which the coordinator checked against the first commit.

Open notes, no change required: the CI Nx cache may give no hits between runs, and worktrees with the old lock script can still allow a third run until they update.

## Cache size limit, round 1 (Claude, fresh context)

Scope: the uncommitted generation cache (batch E). **CHANGES REQUIRED**, one blocking defect.

- `@nx/jest/plugin` loads `jest.preset.js` during project graph calculation. The preset then pinned a generation and started maintenance although no Jest ran. A long-lived plugin worker could pin one more generation after each rollover. **FIXED:** the preset skips the cache when `global.NX_GRAPH_CREATION` is set or Devkit loads the config. Subprocess tests cover both paths and a normal load.

The same change fixes two Minor findings of the pull-request review: `vscode-core:test-real-git` and `process-sampler:test` now use the `jestRuntime` input, so a change of `scripts/jest-cache.cjs` invalidates their Nx cache.

## Cache size limit, round 2 (Claude, fresh context, complete final diff)

**APPROVE.** No Critical or Major finding. The graph-load defect is closed on each load path, checked in the Nx source. No Nx graph was built.

- Minor: the Devkit check threw when the parent module has no filename (Node REPL only). **FIXED** after the review with `filename?.includes`.
- Minor: `week-<n>` directories from the earlier version of this branch are never removed. Accepted: only machines that ran the unmerged branch have them. Delete them by hand.
- Minor: no automated test loads the preset through `jest-config`, and none covers a rollover between selection and pin. Accepted: a `--showConfig` probe resolved to `gen-1`.
- Open risk: containers with separate PID namespaces that share one cache directory can see a live run as dead.
