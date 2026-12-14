# F5 report — Electron host on the single account-reference path

Batch F5 of TASK_2026_2444_0645. Threads: `codex-lane-composition.ts:171` (thread 5),
`codex-usage-roots.ts:18` and `usage-import-start.ts:93` (thread 7). No commit, no push, no `nx`,
no `npm run verify`, no build.

## Changes

| File | Change |
| --- | --- |
| `apps/ptah-electron/src/di/codex-usage-roots.ts` (rewritten) | Now a thin adapter over `CodexAccountRefService`. It does not build roots itself, does not call `distinctUsageRoots` with a callback, and does not swallow the omission into `logger.warn`. Coverage is data. `electronCodexUsageRef` (:57) calls `refForHome(home)` and, only on success, records the home in an in-memory launched-home set (`ElectronCodexLaunchedHomes`, :26; token `ELECTRON_CODEX_LAUNCHED_HOMES`, :19). `electronCodexUsageRoots` (:74) returns `service.usageRoots()` plus every launched home that the listing did not hold (design 2.3, Discoverability). A launched home is identified with `identifyHome`, contained with `codexSessionsRootFor`, and resolved with `refForHome`. A degraded identity, an escaped or missing `sessions` entry, or a ledger failure sets `coverage: 'partial'`. Dedupe uses `homePath` and `routeFingerprint`. A thrown `usageRoots()` gives `{ roots: [], coverage: 'partial' }`. `registerElectronCodexLaunchedHomes` (:48) registers the set on the host container, so child scopes share it. |
| `apps/ptah-electron/src/di/codex-runtime-composition.ts:842-850` | `resolveElectronCodexUsageRef` is a thin delegation to `electronCodexUsageRef` → `CodexAccountRefService.refForHome`. The lookup in discovered roots and the `'Codex home is not a known usage root'` throw are removed. That was the second ambient-home rule. Both call sites still work (chat `:915`, lane `codex-lane-composition.ts:174`). |
| `apps/ptah-electron/src/di/codex-lane-composition.ts:171-174` | Comment only. The adapter already passes the lane's selected physical home (`identity.normalizedHome` from `home()` at :131-140) to `usageRefForHome`, so admission and usage use one home. The fix is the delegation above: a selected home that discovery did not list now resolves. |
| `apps/ptah-electron/src/di/phase-2-libraries.ts:325-331` | `listCodexRoots: () => electronCodexUsageRoots(c)`. The local loop, the lexical `path.join(canonicalPath, 'sessions')`, the `onSkipped?.()` calls and the `roots.length = 0` fallback are deleted. `registerElectronCodexLaunchedHomes(container)` runs after `registerUsageAnalytics`. `claudeRootCoverage` is not supplied: `ClaudeUsageSourceRegistry.listRoots()` has no coverage signal, so it is not cheap here. Claude truncation and dropped roots are still marked partial by `toUsageImportRoots`. |
| `apps/ptah-electron/src/activation/usage-import-start.ts:86-104` | The hand-rolled truncation loop is replaced by `toUsageImportRoots({ roots: claudeRoots, coverage }, codexListing)`. The init payload now carries `coverage` (per provider). The host's Codex listing coverage and the optional `claudeRootCoverage()` go in. A warning (count and limit only, no path) is logged for each provider that is partial. |
| `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts:74-77` | `listCodexRoots: async () => codexRootListing(roots.current())` and `claudeRootCoverage: async () => claudeRootCoverage(roots.current())`, so the worker's reconciliation sees the host's coverage. |

## Tests added or changed

`apps/ptah-electron/src/di/codex-usage-roots.spec.ts` (new; real `CodexAccountRefService`, real
`codexSessionsRootFor`, real `/tmp` directories through `mkdtemp`, fake registry and resolver):

- :88 service listing → import descriptors with `homePath`, complete.
- :101 named-home metadata failure → `partial` with the healthy root present, on 3 calls in a row.
- :113 (POSIX) `sessions` symlink out of its home → not listed, `partial`, the outside path is not in the output.
- :125 a root whose account lookup fails → dropped and `partial`.
- :138 registry read throws → no roots, `partial`.
- :146 launched home that discovery did not list → ambient reference, then listed for import on each call; one warning.
- :159 a child scope shares the launched-home set.
- :166 no duplicate when discovery already lists the launched home (named and ambient).
- :178 a launched home that was deleted later → `partial`.
- :186 a launched home with no `sessions` directory yet → reference resolves, listing `partial` (see open items).
- :193 pre-login missing home → rejects with `code: 'unavailable-storage'`, no path in the message, resolver not called, not listed.
- :203 ledger failure at launch → rejects, home not listed.

`apps/ptah-electron/src/di/codex-lane-composition.spec.ts`:

- Existing "pins %s to %s" test: the registry fake now lists **no** roots (`distinctUsageRoots` returns `{ roots: [], coverage: 'complete' }`), and `usageRefForHome` still resolves for both the named and the ambient case.
- :258 **regression test for the lane thread**: `HOME` empty, `USERPROFILE` points to a `/tmp` home whose `.codex` exists, discovery lists nothing, the probe says signed in. The lane resolves, `usageRefForHome` returns the ambient reference (`legacyEligible: true`), and `electronCodexUsageRoots` then lists that home with `homePath` (Discoverability).
- :281 pre-login lane (see below).

`apps/ptah-electron/src/activation/usage-import-start.spec.ts` (fixtures moved to `/tmp/...`):

- :129 complete payload carries `coverage: { claude: 'complete', codex: 'complete' }`.
- :141 legacy plain string Codex root stays valid (backward compatibility).
- :149 Codex past `MAX_IMPORT_ROOTS` → only Codex `partial`, and the payload carries it.
- :162 Claude past the cap → only Claude `partial`.
- :171 a root the wire schema refuses is dropped and Codex is `partial`; the payload does not fail.
- :180 host-reported partial coverage (for example a failed account lookup in the listing) reaches the payload.

`apps/ptah-electron/src/usage-import/usage-import-worker-composition.spec.ts`:

- Holder fixtures now use the `UsageImportRootsSnapshot` shape (legacy Codex string becomes `{ root, accountRef: 'ambient', routeFingerprint: '' }`, the same as `toCodexImportRoot`).
- :413 empty, completely covered listing → both providers `missing`.
- :424 host coverage passes through to reconciliation, on a real migrated database: partial Codex → `codex-rollout` stays `importing` while `claude-jsonl` becomes `missing`, and the reverse for partial Claude.

## Pre-login behavior (verified, not assumed)

- `canonical()` in `codex-lane-composition.ts:67-76` still tolerates a missing home and returns the lexical path.
- `profiles.resolve()` calls `confirmedConnection(selectedHome)` before it returns. For a home that does not exist, the probe says signed out, so the launch is refused with `Codex lane account unavailable.` The adapter (`codex-app-server-lane.adapter.ts:473-485`) calls `usageRefForHome` only after `profiles.resolve` and `assertAccountUsable`, so `refForHome` is never reached. No user-visible change. Proved by `codex-lane-composition.spec.ts:281`.
- If `usageRefForHome` is called directly with a missing home, `identifyHome` returns `degraded` (`resolveProviderAccountRoute` throws on `realpathSync`; covered by the registry spec, `codex-home-registry.spec.ts:145`). `refForHome` then throws `ProviderAccountStoreError('unavailable-storage')`. That error has no path in its message. The ledger is not touched and the home is not added to the listing. Proved by `codex-usage-roots.spec.ts:193` and `codex-lane-composition.spec.ts:281`.
- Before this batch, the same direct call threw `realpathSync` ENOENT, whose message holds the home path. The new path removes that leak.

## Commands and results

All commands ran in the worktree. Logs are in `.ptah/tmp/f5-*.log`.

1. `npx jest --config jest.config.ts --runInBand --coverage=false --runTestsByPath src/di/codex-usage-roots.spec.ts src/di/codex-lane-composition.spec.ts src/activation/usage-import-start.spec.ts src/usage-import/usage-import-worker-composition.spec.ts src/di/codex-runtime-composition.spec.ts` (from `apps/ptah-electron`)
   - My 4 specs: `PASS` (4 suites).
   - Total: `Tests: 4 failed, 85 passed, 89 total`. The 4 failures are all in `src/di/codex-runtime-composition.spec.ts` ("Electron Codex usage references"). That file is **outside my write set** (see open item 1).
2. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` → exit 0, 0 errors.
3. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` → exit 0, 0 errors.
4. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.usage-import-worker.json` → exit 2, 113 errors, **none in a changed file**. All errors are in `libs/backend/vscode-core/**` and `agent-generation/.../webview-lifecycle.service.ts`. The worker bundle aliases `vscode` to a shim at bundle time, so a plain `tsc` on this config does not resolve it. This is not caused by F5.
5. `npx eslint <10 changed files>` → exit 0, `0 errors, 3 warnings`. All 3 warnings were there before: `max-lines` on `codex-runtime-composition.ts` and `phase-2-libraries.ts` (both files got shorter), and `preserve-caught-error` at `codex-runtime-composition.ts:436` (not my code). `@nx/enforce-module-boundaries` was skipped (no cached project graph).
6. `node scripts/check-home-paths.mjs <10 changed files>` → exit 0.

## Open items

1. **`apps/ptah-electron/src/di/codex-runtime-composition.spec.ts:49-86` must be updated by the
   coordinator (outside my write set).** Its two tests encode the removed behavior: a fake registry
   with only `distinctUsageRoots` (returning an array), and the expectation `rejects.toThrow('not a
   known usage root')`. Suggested replacement: give the fake registry `identifyHome` (named for the
   profile case, ambient otherwise) plus `distinctUsageRoots: () => ({ roots: [], coverage:
   'complete' })`. Then assert that `resolveElectronCodexUsageRef` resolves for a home that discovery
   does not list, and rejects with `code: 'unavailable-storage'` when `identifyHome` returns
   `degraded`. The same cases are already covered in `codex-usage-roots.spec.ts`, so deleting the old
   describe block is also acceptable.
2. **The launched-home set is held in memory.** After an app restart, a home that discovery does not
   list is imported again only after its next launch. Live turns before that launch are fine: they
   resolve through the same `refForHome` and keep one reference. Persisting the set is a follow-up if
   it is needed.
3. **A launched home without a `sessions` directory reports `partial`.** This matches the service
   rule for listed homes (`codexSessionsRootFor` throws on a missing entry), so a brand-new home is
   partial until Codex writes its first rollout. If that is too strict, the service and this adapter
   should both treat a missing `sessions` entry as an empty root. That decision belongs in F2 or the
   service, not in the host alone.
4. `claudeRootCoverage` is not supplied in `phase-2-libraries.ts`: the Claude registry has no
   coverage signal. Claude truncation and dropped roots are still reported by `toUsageImportRoots`.
5. Chat (`codex-runtime-composition.ts:915`) also adds the homes it resolves to the launched-home
   set, because it uses the same function. That is intended: one home, one scope, for chat, lanes
   and imports.
