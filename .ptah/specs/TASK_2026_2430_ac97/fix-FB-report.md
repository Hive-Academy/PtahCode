# Fix FB report (findings 3, 4, 5)

## Finding 3 (symlinked .ptah)
- Fix: `workspace-routing-overrides.ts` read(): lstat `.ptah` must be `FileType.Directory`; `realpath` of workspace root and routing.json must stay inside root (`isInside`); otherwise one sanitised diagnostic, overlay ignored. Reader fs Pick now includes `realpath`.
- Tests (workspace-routing-overrides.spec.ts): "ignores an overlay behind a symlinked .ptah directory", "ignores an overlay whose resolved path leaves the workspace".

## Finding 5 (transient errors cached)
- Fix: catch-block failures and rejects from containment checks are stored under key `missing` (TTL `MISSING_FILE_CACHE_MS`), never under `mtime:size`.
- Test: "re-reads after the short TTL when a read failed transiently".

## Finding 4 (roster TTL)
- Fix: `host-routing.coordinator.ts` actOnRevision no longer clears `routedRevision`/`attemptedRevision`; passes `refresh=true` to `startPreflight`, which bypasses the `attemptedRevision` guard. Failed or gate-blocked refresh leaves the scope routed (no nudge) and the next settled turn retries.
- Test (host-routing.multi-turn.spec.ts): "retries a failed refresh on the next settled turn and never nudges a routed scope".

## Checks
- jest lane-routing overrides spec: exit 0, 14 passed.
- jest rpc-handlers multi-turn + coordinator specs: exit 0, 73 passed.
- tsc lane-routing tsconfig.lib.json: exit 0.
- tsc rpc-handlers tsconfig.spec.json: exit 0.
- tsc rpc-handlers tsconfig.lib.json: exit 2, 3 errors, all in vscode-lm-tools files (agent-spawn-limit-gate.ts, agent-limit-evidence.ts, route-namespace.builder.ts) edited by another fixer; none in my write set.
- eslint changed files: exit 0 (existing max-lines warning on coordinator).

## Round 2
- N2: `workspace-routing-overrides.ts` takes `canonicalDir = realpath(dir)` before the read; after `readFileBoundedNoFollow` (before parse/cache) `stillContained()` rechecks lstat(dir) is a directory, realpath(dir)/realpath(path) unchanged and inside the canonical root; mismatch returns `missing(reject('changed location while being read'))`. Test: "rejects an overlay when .ptah is swapped to a symlink during the read".
- N4: `host-routing.coordinator.ts` adds `lastRefreshAttemptAt` (stamped in startPreflight when refresh, after the gate/in-flight guards); refresh only when `now - lastRefreshAttemptAt >= ROSTER_TTL_MS`. Test: "throttles refresh retries to one per roster TTL after a failed refresh".
- Checks: jest overrides spec exit 0 (15 passed); jest multi-turn + coordinator specs exit 0 (74 passed); tsc lane-routing lib + spec 0 errors; tsc rpc-handlers spec 0 errors; eslint exit 0 (existing max-lines warning).
