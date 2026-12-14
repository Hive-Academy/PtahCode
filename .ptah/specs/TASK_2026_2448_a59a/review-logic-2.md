# Logic Re-review - TASK_2026_2448_a59a

Scope: `git diff` of `bash-path-extractor.ts`, `session-organization.store.ts` (`hasOtherWorktreeOwner`) and `session-auto-link.service.ts` (`recordWorktree`, `captureToolUse` callers). Read-only. The extractor was transpiled to `/tmp/rv2` and run on about 90 commands. No nx, verify or jest.

Verdict: APPROVE with follow-ups. 0 blocking, 0 serious, 3 moderate, 6 minor. S1, M1, M2 and M3 behave as intended on every case you listed. M5 is correct. The remaining items are over-claims or under-claims on edge syntax. None is a regression against the pre-fix code.

## (a) Extractor

Verified by execution (`extractBashPaths`):

| Command | Result | Expected |
| --- | --- | --- |
| `cd wt && git status && git commit -m x` | `["wt"]` | claim, OK |
| `cd wt && ls && npm test`, `cd wt && git log && npm install` | `["wt"]` | claim, OK |
| `cd wt && cd sub && git log` | `[]` | neutral nested cd, OK |
| `cd wt && cd sub && npm test` | `["wt","wt/sub"]` | both claimed, accepted |
| `cd wt; npm test`, `cd wt\nnpm test`, `cd wt\n\nnpm test` | `["wt"]` | claim across `;` and newline, OK |
| `cd wt && git status`, `cd wt && git status;`, `cd wt && git status && ` | `[]` | OK |
| `cd wt && git status \| tee out`, `cd wt && git status \|\| npm test` | `[]` | `\|` and `\|\|` stop the scan. `cd wt && npm test \|\| echo x` still claims. OK |
| `cd wt && git status 2>&1`, `... 2>/dev/null` | `["wt"]` | tokenised as one arg (no `[]`), but see M-A |
| `cd wt && echo hi>out`, `cd wt && cat <<EOF`, `cd wt && cat < in` | `["wt"]`, `[]`, `[]` | OK |
| `FOO=1 git -C wt status` / `commit` | `[]` / `["wt"]` | OK |
| `git --no-pager -C wt log`, `git -C wt --no-pager log`, `git -C wt -P log` | `[]` | OK |
| `git -c core.x=1 -C wt commit -m x`, `git -C wt -c a=b commit` | `["wt"]` | OK |
| `git -C a -C b commit` / `status` | `["a"]` / `[]` | first `-C` kept, as the fix report states |
| `git worktree add ../x`, `git worktree add -b feat ../x main` | `["../x"]` | no regression |
| `git -C wt worktree add ../x` | `["wt"]` | same as before the fix (target not extracted) |
| `cd "my wt" && git commit`, `cd 'my wt' && git status` | `["my wt"]`, `[]` | quoting OK |
| `cd wt && sleep 1 &`, `cd wt & git commit`, `cd wt && git status &` | `[]` | background returns `[]`, OK |
| `cd wt && git branch -D x` | `["wt"]` | OK |

### Moderate

**M-A. Any `>` in any token, including quoted text and harmless fd redirects, makes a command "work".**
- File: `bash-path-extractor.ts:30` (`args.some((arg) => arg.includes('>'))`). Tokens are already unquoted, so quoting information is gone.
- Repro, each returns `["wt"]` where `[]` is correct:
  - `cd wt && git status 2>&1`
  - `cd wt && git diff --stat 2>/dev/null`
  - `cd wt && ls 2>&1 | head`
  - `cd wt && git log --pretty=format:"%h <%an>"`
  - `cd wt && rg "=>" src`
  - `cd wt && git grep ">"`
- Impact: the 2>&1 tokenisation is correct, but the classifier then treats it as a write. `2>&1` and `2>/dev/null` are the most common agent suffixes, and `=>` is common in this TypeScript repo. These cases are the original bug (a read-only visit claims the worktree). It is fail-safe, since it equals the pre-fix behaviour.
- Fix: record redirects while tokenising (an unquoted `>`). Ignore `N>&M` and `>/dev/null`, `2>/dev/null` targets. Set a per-segment `redirects` flag only for other unquoted `>` or `>>`.

**M-B. Nested `cd` is neutral in both directions, so an earlier directory is claimed for work that ran in a later one.**
- File: `bash-path-extractor.ts:100-107` (backward scan keeps `hasWork` across a `cd`).
- Repro:
  - `cd /a/wt && git status && cd /b/wt && npm test` returns `["/a/wt","/b/wt"]`. `/a/wt` was only read.
  - `cd wt && git status ; cd other && npm test` returns `["wt","other"]`.
  - `cd a && git status && cd b && git commit` returns `["a","a/b"]`.
- Impact: a read-only visit to a first directory plus work in a second one claims both. This is the S1 over-claim in a smaller form. Relative nested cd (`cd wt && cd sub && npm test`) legitimately claims the ancestor, so only an absolute target (or a cd that is followed by read-only commands) is wrong.
- Fix: when a `cd` has an absolute target, set `hasWork = false` after consuming the claim decision for it. A relative cd keeps the current neutral behaviour.

**M-C. A blocked tool claim is retried on every tool call.**
- Files: `session-auto-link.service.ts:576-590`, `session-organization.store.ts:700-714`.
- Scenario: when `recordWorktree` returns without writing (the new guard), `worktreePath` stays null, so `seenWorktrees.delete(worktreeKey)` runs at line 589. Each later Write, Edit or Bash call by that session re-runs `readGitWorktreeInfo` (fs reads), then `hasOtherWorktreeOwner` (a scan of all workspace rows with a `path.resolve` per row), and logs "skipped worktree claim" again.
- Impact: log spam and a growing per-tool-call cost for a successor session that stays in a shared checkout. Not a correctness bug.
- Fix: remember the blocked key with a TTL, or keep it in `seenWorktrees` until `onChange` for the owner. A `WHERE workspace_root=? AND session_id<>? AND worktree_path=?` fast path first would also avoid the scan.

### Minor

- `bash-path-extractor.ts:72-76` `&>file` and `&>>file` hit the bare-`&` branch and return `[]` for the whole command: `cd wt && npm test &>/dev/null` gives `[]`. This is the pre-fix behaviour and it silently drops all claims. Treat `&>` as a redirect.
- `bash-path-extractor.ts:26-40` `cd wt >/dev/null && npm test` returns `[]` because `cd` with a redirect has 3 args and is not recognised as a cd. Same as before the fix.
- `bash-path-extractor.ts:30` env-prefix and option skipping is a finite list. `git --no-optional-locks -C wt commit -m x` and `git --git-dir=a/.git commit` return `[]` (no directory parsed, no claim). Fail-open but pre-existing.
- `bash-path-extractor.ts:14` read-only utilities do not see command substitution: `cd wt && git status && echo $(npm test)` returns `[]` (and with backticks). Rare.
- Heredoc body lines are tokenised as commands: `cd wt && cat <<EOF\nnpm test\nEOF` returns `["wt"]`.
- `true`, `exit`, `export` after a `cd ... && git status` count as work (`cd wt && git status && true` returns `["wt"]`). Small over-claim.

## (b) M5 `hasOtherWorktreeOwner`

Checked and correct:

- Workspace scoping. The SQL filters `workspace_root = ?`. `recordWorktree` passes `writeRoot` from `commitCapture`/`resolveRoot`, the same root used for the later `upsertOrganization` (`session-auto-link.service.ts:473-488`). OK.
- Self exclusion. `session_id <> ?` in the SQL (`session-organization.store.ts:707`). OK.
- Null paths. `worktree_path IS NOT NULL` in the SQL. OK.
- Normalisation. Both sides use `normalizedWorktreePath` (`path.resolve`, trailing separators stripped, lowercase on win32). It is the same helper as `clearRemovedWorktree`. OK.
- Atomicity. The guard, the `getOrganization` check and `upsertOrganization` are all inside the synchronous `write` callback of `commitCapture` (`session-organization.service.ts:882`). better-sqlite3 is synchronous, so no interleaving within a process. The `await readGitWorktreeInfo` is before the callback, and the callback rechecks both `worktreePath` and ownership. OK. It is not a DB transaction, so a second Electron process could race. That is out of scope.
- Callback. `onMatch` is optional and receives only the owner session id, never a path. OK.
- Source gating. `recordWorktree` is called with `'cwd'` only from `handleResolved` (line 422) and with `'tool'` from the `ptah_git_worktree_add` and `.claude-worktrees` paths (lines 556, 589). The cwd claim is unguarded as specified. Per-call cost is noted in M-C.

Residual notes, all Minor:

- `session-organization.store.ts:700-714` is an exact match only. A path that is a symlink to the owner's path, or a different case on macOS, does not match. Same limitation as `clearRemovedWorktree`.
- An empty-string `worktree_path` would normalise to the process cwd. No code path writes an empty string today.
- S2 (repair clears a parent whose worktree matches its child's) and M6 (stale owner rows that are never cleared block successors) are unchanged and accepted by the fix report.

## Verdict

- Recommendation: APPROVE. Fix M-A at least if time allows, since it blunts M2 for the most common agent idiom.
- Confidence: HIGH for the cases above (executed). MEDIUM for shell syntax outside them.
- Top risk: `2>&1`, `2>/dev/null` and quoted `>` still classify read-only commands as work, so read-only visits can still claim a worktree.
