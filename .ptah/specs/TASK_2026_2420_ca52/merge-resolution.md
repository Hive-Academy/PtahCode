# Merge resolution for TASK_2026_2420_ca52

Resolved seven hunks in the four conflicted files while merging `origin/main` and PR #1750. The working-tree edits leave the Git index for the coordinator.

| Hunk | Branch `HEAD` (ca52) | `origin/main` (eb52) | Resolution |
| --- | --- | --- | --- |
| Visibility service 1 · In-flight state | Coalesced inventory refreshes and kept registration verification keyed by repository and removal epoch. | Coalesced Git-only board lookups by workspace root. | Kept both ca52 maps and introduced `boardRegistrationInFlight` for board lookups, keyed by normalized root and removal epoch. |
| Visibility service 2 · Scan input | Captured the removal epoch and consumed raw Git porcelain. | Reused the Git-only registration reader and preserved a failed-listing result. | Capture the epoch before calling the shared reader, which parses and records provenance for guarded admission, board lookup, and inventory. Allocation records provenance asynchronously so it can start its deadline-bound reads promptly. A failed inventory scan still publishes `listed: false`. |
| Visibility service 3 · Listed worktree identity | Preserved the main row, filtered out bare and empty-path rows, and computed canonical keys for provenance and self-exclusion. | Moved parsing and filtering to the reader. | The reader returns the raw rows and keyed non-bare checkouts. The scan uses the main row for linked-checkout validation and excludes the current checkout by canonical identity. |
| Visibility service 4 · Per-worktree inventory | Checked the linked checkout, prunable state, and removal epoch before reading specs. | Returned the public registration fields with the folder results. | Kept the ca52 read gates and eb52 entry shape with nullable branch. Unavailable checkouts yield unreadable entries. |
| Visibility spec · Canonical path import | Used `pathIdentity` for guarded registration tests. | Used `canonicalPath` for board lookup tests. | Imported both helpers and extended the coalesced refresh test to assert provenance for a path introduced by the Git-only refresh. |
| Tasks RPC · Admission types | Returned a current-state assertion for guarded reads of open and sibling roots. | Required a branch and all admitting board roots for routed sibling writes. | Read admission retains the optional assertion. The routed-write result discriminates open and sibling roots, and its sibling branch keeps the full set of admitting roots and the branch. `refreshOtherBoards` still revalidates a cached hygiene match before refreshing and broadcasting. |
| Tasks RPC spec · Visibility fixture | Mocked `verifyTaskRootRegistration`. | Mocked `findWorktreeRegistration`. | Kept both methods on the same routed-suite fixture. |

## Verification

The focused commands ran sequentially with `NODE_OPTIONS=--max-old-space-size=6144` under the repository's per-command verification lock.

| Check | Result | Evidence |
| --- | --- | --- |
| Conflict-marker grep | PASS | Zero matches across the four files. |
| `git diff --check` against both sides | PASS | No whitespace errors. |
| `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | PASS | Exit 0. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | PASS | Exit 0. |
| `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` | PASS | Exit 0. |
| Focused task-specs Jest run | PASS | Visibility and sibling-reader specs, 2 suites and 88 tests after the POSIX fixture follow-up. |
| Focused rpc-handlers Jest run | PASS | Tasks, file-open, and session RPC specs, 3 suites and 546 tests. Node emitted an ES module loading warning for the Jest config. |
| `npx eslint` on the four conflict files | PASS | Exit 0 with two `max-lines` warnings and no errors. |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | PASS | `TOTAL 0 unsuppressed site(s)`. |

Both Jest runs used each project's `jest.config.ts` with `--runInBand --coverage=false --runTestsByPath`. The first task-specs run caught a timing regression when allocation awaited provenance path resolution. After recording provenance asynchronously in that path, the full focused task-specs rerun passed.

## Linux CI fixture follow-up

The mock returned its Windows-style checkout spelling as the admin `gitdir` backlink. POSIX interprets `D:/…/.git` as relative, so resolving it from the admin directory pointed to a different marker. The visibility spec now writes a host-absolute mock backlink with `path.resolve(file)` while still exercising Windows-style porcelain. The production check continues to resolve Git paths with host semantics and requires the backlink to identify the listed checkout. A new regression test supplies an otherwise valid admin path with a backlink to a different checkout and asserts that the service marks it unreadable before any task-directory read.

| Follow-up check | Result | Evidence |
| --- | --- | --- |
| POSIX path-resolution reproduction | PASS | Node's `path.posix` rejected the original relative backlink and a wrong-checkout backlink, and resolved the corrected absolute backlink to the expected marker. No Linux distribution is installed locally for a native Jest run. |
| Windows focused task-specs Jest run | PASS | 2 suites and 88 tests. |
| ESLint on the updated visibility spec | PASS | Exit 0 with no warnings. |
| Conflict-marker grep and `git diff --check` | PASS | Zero matches and no whitespace errors across the four resolved files. |
