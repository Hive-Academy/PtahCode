# Logic Review - TASK_2026_2448_a59a (session worktree claim fix)

Scope: git diff of `bash-path-extractor.ts`, `session-auto-link.service.ts`, `session-organization.service.ts`, `session-organization.store.ts` plus the extractor spec diff. Read the whole extractor, `recordWorktree`, `captureToolUse`, `commitCapture`, `listWorktreePeers`/`selectWorktreePeers`, `readGitWorktreeInfo`, `onChange`. Read-only, no tests run.

Verdict: NEEDS_REVISION. 0 blocking, 2 serious, 6 moderate, 4 minor. No blocking defects. The read-only filter holds up against the bypasses you listed. The main gaps are under-claims in `&&` chains and a repair step that undoes a legitimate coordinator claim.

## Checked and found correct

- `git branch` classification (`bash-path-extractor.ts:16-25`). `-D`, `-d`, `-m`, `-M`, `-c`, `--delete`, `--move`, `--force`, `--set-upstream-to`, `branch new`, `branch -a -d x`, `branch -vD`, `branch -ad` and `branch -- -D` all return not-read-only, so they claim. Plain `branch`, `-avv`, `--list pat`, `-l pat` and `--show-current` are read-only. Every unrecognised flag falls through to "claim", so the filter fails safe.
- Quoting. `git -C "wt" 'log'` is tokenised before classification, so it is classified correctly.
- `git -C a -C b log`. `index=3` points at `-C`, so it is not read-only and claims `a`. Preexisting resolution quirk, no regression.
- Segment indexing. `operators[i]` sits between `segments[i]` and `segments[i+1]`, so `operators[index]` and `segments[index+1]` line up. There is no off-by-one. `cd wt &&` with an empty tail is correctly ignored.
- Guard atomicity. The `write` callback in `commitCapture` (`session-organization.service.ts:882`) is synchronous. The `getOrganization`, `listWorktreePeers` and `upsertOrganization` sequence in `recordWorktree` (`session-auto-link.service.ts:470-489`) cannot interleave inside one process. Two sessions racing for a free worktree serialise: the first wins, the second is blocked.
- Cwd-claim path. `resolve` passes `'cwd'`, so the guard is skipped as specified.
- Repair SQL (`session-organization.store.ts:516-545`).
  - Join is scoped on `workspace_root`.
  - `p.session_id <> c.session_id` excludes self-parents.
  - Null worktree paths are excluded on both sides.
  - Comparison goes through `normalizedWorktreePath`, so trailing slashes are handled, plus lowercasing on win32.
  - The `UPDATE` repeats the exact stored `worktree_path`, so it cannot hit a row changed in between.
  - A parent with several children is cleared once, because later updates match 0 rows.
  - It runs in a transaction.
- Startup safety.
  - `start()` guards with `isAvailable()`.
  - `onStoreOpen` runs only after the store is open and migrated.
  - The service wrapper catches and logs, so it cannot throw into the subscriber.
  - Only `auto-link.service.spec.ts:132` constructs `SessionAutoLinkService`. No other fake `AutoLinkOrganizationService` was found, and `capture.service.spec.ts` has a fake store that does not need the new method.
- Change event. `reason: 'capture'` leads to `onChange`, which runs `reconcile(parent, {cascade: true})`. `ownWrites` is not set, so the parent is correctly re-reconciled with its worktree gone.

## Serious

### S1. A `&&` chain only inspects the segment right after `cd`

- File: `bash-path-extractor.ts:77-82`
- Repro:
  - `cd wt && git status && git commit -m x` returns `[]`. Same for `cd wt && ls && npm test`, `cd wt && git log && npm install`, and `cd wt && cd sub && git log`.
  - The cwd carries through the whole `&&` chain (`cwd` is kept by line 76), but only `segments[index+1]` is tested. `git commit` and `npm test` run in the worktree and never claim.
  - The reverse also happens: `cd wt && cd sub && git log` claims `wt`, because `['cd','sub']` is not in `shellQueries`.
- Impact: the session loses the claim for work it actually does in the worktree. The over-claim for read-only chains returns through nested `cd`. The previous code claimed all of these.
- Fix: after a `cd`, walk the following segments while the joining operator is `&&`. Claim if any is not read-only, treat `cd` as neutral, and stop at the first non-`&&` operator.

### S2. Repair removes a coordinator's legitimate worktree, and the guard blocks re-claiming it

- Files: `session-organization.store.ts:516-545`, `session-auto-link.service.ts:251, 307, 474-480`
- Scenario:
  - A parent session creates or uses worktree W. Tool evidence claims W for the parent.
  - It starts a child session (`ptah_session_start`) with `workingDirectory = W`. This is the repo's documented workflow ("give the worktree path ... as workingDirectory").
  - The child claims W through the unguarded `'cwd'` path, since `resolve` passes `'cwd'`.
  - On the next start or store reopen, `repairChildWorktreeClaims` sets the parent's `worktree_path` and `branch` to NULL.
  - Every later parent tool use in W is `'tool'`, and `listWorktreePeers` returns the child, so the parent can never claim W again.
- Impact: the parent loses its worktree and branch metadata for good, and the child's cwd claim now wins. This is the inverse of the reported bug.
- Why it is only Serious: it is what spec item 3 asks for (parent equals child worktree means clear the parent), and the evidence cannot say which side is legitimate. The change is still destructive and irreversible, so it needs an explicit decision.
- Mitigation: record which side claimed by cwd, or only repair parents whose claim carries `source=tool` evidence. Alternatively, accept the trade-off and document it in the spec and in the log line.

## Moderate

### M1. `cd wt; cmd` and newline-separated `cd` now never claim

- File: `bash-path-extractor.ts:80`
- Repro: `cd wt; npm test` and `cd wt\nnpm test` return `[]`. The old spec asserted `cd /missing; ...` claimed. The shell carries cwd across `;` and newline exactly as across `&&`.
- Note: the spec only talks about "bare `cd`" and `&&`. This turns `cd wt; make` into a bare cd. Check whether that is intended.

### M2. `shellQueries` classifies write commands as read-only

- File: `bash-path-extractor.ts:12-14, 17`
- Repro: `cd wt && cat > f.txt <<'EOF'`, `cd wt && echo x > f`, `cd wt && find . -delete`, and `cd wt && find . -exec rm {} +` all return `[]`.
- Cause: `>`/`>>` redirections stay as ordinary args, and `find` and `echo` can write. The spec only lists git subcommands. `cat > file <<EOF` is the common heredoc write pattern.
- Fix: treat a segment containing `>`, `>>` or `|&` as not read-only, and drop `find` from the list or reject `-delete`/`-exec`/`-fprint`.

### M3. Common read-only invocations still over-claim

- File: `bash-path-extractor.ts:18-19`
- The flags-before-subcommand forms fall to "claim":
  - `git --no-pager log`
  - `git -c k=v log`
  - `git -C wt --no-pager log`
  - `cd wt && FOO=1 git log`
  - `git -C wt worktree list`, `git -C wt remote -v`, `git -C wt stash list`, `git -C wt describe`, `git -C wt rev-list`, `git -C wt tag -l`, `git -C wt for-each-ref`, `git -C wt ls-tree`
  - `cd wt && git branch --contains X`
- All of these still cause the original bug, but the failure is safe (they claim, as before). `--no-pager`, `-c k=v` and `-P` are the common ones, since agents often add `--no-pager`. Skip option tokens before reading the subcommand.

### M4. Blocked claim re-runs on every tool call, with a log line each time

- File: `session-auto-link.service.ts:392-407, 474-480`
- When the guard returns `[]`, `getOrganization(...).worktreePath` stays null, so line 402 deletes the `seenWorktrees` key. Every later Bash, Write or Edit in that worktree repeats `readGitWorktreeInfo` (2 file reads), `commitCapture`/`resolveRoot` and the "skipped" log line.
- It is bounded by tool use, but it is noisy. Remember a blocked key for a short time or until the owner changes.

### M5. Guard compares exact path strings

- Files: `session-auto-link.service.ts:475`, `session-organization.store.ts:287-291`, `git-worktree-info.ts:59`
- `selectWorktreePeers` does `worktree_path = ?`, with no normalisation. The peer's cwd-claimed value is the raw `metadata.workingDirectory`. The tool-derived path is `path.join(workspaceId, '.claude-worktrees', name)`.
- Repro: a peer whose cwd was recorded as `/ws/.claude-worktrees/a/`, or with different casing or separators on Windows, does not match. The guard is bypassed and the session claims the other session's worktree.
- The repair uses `normalizedWorktreePath`, so the two checks disagree. Compare through the same normaliser, or normalise the path before storing it.

### M6. Stale peer rows block claims permanently

- File: `session-auto-link.service.ts:474-480`
- Any other row with the same `worktree_path` blocks a tool claim. That includes rows of finished or abandoned sessions, and worktrees removed outside Ptah, which `clearRemovedWorktree` never sees. A successor session or a handoff started outside the worktree, which does `cd` or Edit there, can never register it by tool evidence. The same applies to a fresh `ptah_git_worktree_add` that reuses a path whose old rows were not cleared.
- It silently loses the claim, and its task links via the worktree, with only a log line. This is what the in-code comment accepts for successors, but the stale case is wider than that.

## Minor

- `listWorktreePeers` (`session-organization.store.ts:698`) loads each peer's task links just to answer "is there an owner". A cheap existence query fits the guard better, and the call can throw on unknown link values.
- Repair only looks at direct `parent_session_id`. It ignores grandparents and `fork_of_session_id`.
- `AutoLinkOrganizationStore` (`session-auto-link.service.ts:129`) now includes `repairChildWorktreeClaims`, which `SessionAutoLinkService` never calls on the store. Any other implementer of that exported type must add the method. Only specs implement it today. Check callers outside the diff, including `libs/backend/session-organization/src/index.ts:33`.
- Specs do not cover `&&` chains (S1), redirections (M2), `;` or newline after `cd` (M1), or the path-normalisation mismatch (M5).

## Five questions

1. Silent failure: S1, M2 and M6 lose a claim with at most a log line. M4 repeats the work silently.
2. Unexpected user action: M1 and S1 (a compound `cd wt && ... && cmd`). M2 (heredoc or redirect after `cd`).
3. Wrong answer from input data: M5 (trailing slash or case). The nested `cd` over-claim in S1.
4. Dependency failure: repair is wrapped in a catch and logged. `readGitWorktreeInfo` null leaves no claim. OK.
5. Missing: a policy for a legitimately shared worktree between a parent and its children (S2). Normalisation parity between the guard and the repair (M5).
