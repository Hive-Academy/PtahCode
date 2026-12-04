# TASK_2026_2401_881a round-two fixes

## Changes

- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts` now applies the write path’s ownership rule to non-Codex CLI live rows. The session must match, and the live thread must match the replay thread or be null. The live coverage bounds still apply inclusively. Both Codex thread arms are unchanged.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` adds a direct-insert fixture for a live Anthropic CLI row on thread A with coverage [80, 100]. Replay on thread A at 90 is excluded. Replay on thread B at 90, replay on thread A at 101, and a live Antigravity row all contribute to analytics. The fixture checks workspace groups, repository totals, and message counts.
- `libs/backend/rpc-handlers/tsconfig.spec.json` enables isolated module compilation for RPC Jest transforms. The library TypeScript configuration still checks types across files.

## RPC Jest heap failure

The output-style spec already imports the shared barrel and the handler manifest. The manifest pulls in the RPC handler graph, including the session ledger reader. The branch adds attribution helpers to the shared barrel and uses them from that reader, but the helpers initialize only a fixed alias map and a regex. The new pricing candidate work runs when a rate is looked up. The diff inspection did not establish a single production hunk as the trigger.

The heap failure reproduced with a fresh Jest cache under the original RPC test compiler configuration. Node exited 134 near its 2 GB heap limit before Jest wrote a transformed module. A warm-cache retry passed 81 tests. With isolated module compilation as the sole source change in the RPC path, a fresh-cache run passed all 81 tests with the same runtime imports and heap settings. This isolates the failure to cold Jest compilation with the project-wide ts-jest language service. The targeted fix removes that compilation step from Jest and leaves production imports, test assertions, and library type checking in place. Jest no longer reports cross-file TypeScript diagnostics for RPC specs during transformation.

## Verification

| Check | Passed | Failed | Notes |
| --- | ---: | ---: | --- |
| Output-style RPC Jest, original config with fresh cache | 0 | 1 run | Exit 134 before tests |
| Output-style RPC Jest, original config with warm cache | 81 tests | 0 | 1 suite |
| Output-style RPC Jest, fixed config with fresh cache | 81 tests | 0 | 1 suite, exit 0 |
| Output-style RPC Jest, exact requested command with default environment | 81 tests | 0 | 1 suite, exit 0 |
| Session stats ledger reader Jest | 1 test | 0 | 1 suite, exit 0 |
| Session stats repository Jest | 61 tests | 0 | 1 suite, exit 0 |
| Persistence SQLite `tsc --noEmit --project tsconfig.lib.json` | 1 project | 0 | Exit 0 |
| Shared `tsc --noEmit --project tsconfig.lib.json` | 1 project | 0 | Exit 0 |
| RPC handlers `tsc --noEmit --project tsconfig.lib.json` | 1 project | 0 | Exit 0 |
| ESLint on the three changed files | 1 invocation | 0 | 0 errors, 1 existing repository file-length warning |

The fresh-cache runs used separate worktree-local temporary directories. Jest emitted a Node warning about loading the TypeScript config before using its loader fallback. All verification ran sequentially.
