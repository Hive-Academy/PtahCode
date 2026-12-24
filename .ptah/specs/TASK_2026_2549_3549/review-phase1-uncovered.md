# Review — Phase 1 parts without an earlier report (TASK_2026_2549_3549)

Later status: Finding 1 is fixed in 5d2268fb6b.

## Range reviewed

- Scope A: `27f701a038..6e7c2deea3`, that is 44585b69ab, 652f289c8d, 2c06de0765 and 6e7c2deea3 (production code).
- Scope B: the 7 conflict resolutions.
- Scope C: `safe-git.ts`.
- The merge was committed during the review as d7d40e6903 (parents 6e7c2deea3 and 487c607635), so B and C were read against that state.
- Static reading only. No tests, type check or build ran.

## Verdict: NEEDS_REVISION

One Critical defect. No other defect was confirmed in the code that was read.

## Finding 1 — Critical: a finished subagent kills the whole chat's shell processes (Linux, macOS)

Introduced by 652f289c8d. Before it, each spawn had its own `randomUUID()` shell owner.

Evidence:

- `apps/ptah-electron/src/di/pi/pi-subagent.ts:206-207`: the child descriptor is `{...descriptor}`, so it keeps the chat's `shellOwner` and `shellLedgerPath`.
- `apps/ptah-electron/src/di/pi/pi-runtime.ts:358-363`: the child session passes both to `spawn`.
- `pi-runtime.ts:1068` and `:1329-1330`: `runAgent` calls `child.close()` with no `idle`, so `idleRelease` is false and `preserveOnCleanExit` returns false.
- `apps/ptah-electron/src/di/pi/pi-isolation.ts:257-260`: the child's worker exit then calls `stopWorkerShellsAsync(shellOwner, { ledgerPath })` with the chat-wide owner.
- `apps/ptah-electron/src/di/pi/pi-worker-shells.ts:730-737`: every command shell tagged `<shellOwner>/<uuid>` is selected.

Trigger: the parent runs `npm run dev &`, or has a long `bash` call running in parallel, and then an `Agent` call finishes, fails or is stopped.

Result: the background job, the parent's running command and the commands of sibling subagents are terminated. Nothing tells the user that the subagent caused it. A command stopped mid-write can leave the workspace half changed. All signalled processes are still from the chat, so the ownership rule holds; the lifetime rule does not.

Windows is not affected, because the sweep there is scoped to the child's worker PID.

Smallest fix:

1. In `pi-runtime.ts`, give a delegate a sub-owner: `shellOwner: this.delegate ? `${descriptor.shellOwner}/${this.nativeSessionId}` : descriptor.shellOwner`. Apply the same owner to the value that the worker receives. The child's sweep then matches only its own tags, and the chat's sweep still matches all of them (`ownerMatches` accepts the prefix).
2. In `pi-composition.ts` (`spawn`), find `ownerChat` by the exact owner or by the `entry.shellOwner + '/'` prefix, so that `activeWorkers` and the Windows preserve hook still work.
3. Add a test: a parent background job survives a finished child and a crashed child.

Preserving on clean exit for delegates is not enough: a crashed child would still sweep the whole chat.

## Scope A — other checks, no defect found

- Approval surfaces: the Inspector, compact card, attention actions, Command Center (button, `respond`, `answerPermission`, voice draft) offer no Allow for a Pi request from a preview.
- Permission card: every defined field of the Pi input is rendered (nested values as JSON, hidden characters marked). The one omitted value is `options.model` when it equals `model`.
- Windows sweep: children are bounded by the worker's `exitedAt`, so a reused PID does not select a newer process's children.
- MCP retention: a retained tool is still an ordinary gated operation.

## Scope B — no defect found

- A line-level comparison with both sides showed the added lines of each side present in files 1, 2, 6 and 7.
- File 3: the `HOST_ONLY` count 181 is the arithmetic merge of 182 (branch) and 180 (main). No test run confirmed it.
- Files 4 and 5: the differing lines are the intended combination: `withGitHostOptions([...SAFE_GIT, ...])`, and `inspect.ts` goes through `runSafeGit`.

## Scope C — no defect found

- `withGitHostOptions` only prepends `core.fsmonitor=false` and at most `safe.bareRepository=explicit`. `SAFE_GIT` follows with the same values, so nothing is weakened.
- The environment (`safeGitEnv` / `withoutRepositoryFilters`) is unchanged.
- The `grep-engine.ts` children (probe, check-ignore, git grep) use the host options, `SAFE_GIT` and `safeGitEnv()`. `inspect.ts` uses `runSafeGit`.

## Not read

- Spec files, apart from a text search for delegate coverage (none found for this case).
- Parts of the 652f289c8d diffs that the tool output cut: the middle of `pi-isolation.ts` and `pi-mcp.ts`, and parts of `pi-composition.ts`.
- From 2c06de0765: Command Center CSS, HTML and page component, rail header, most of the compact-card preview helpers, `browser-approval-details`, the `diff-display` template in full, and the shell wiring. Layout (buttons on screen) was not checked visually.
- Scope B files as a whole (as instructed).
- Not verified: whether closing the tab of an idle-released Pi chat reaches `release` or `closeChat`. Quit does sweep it.
