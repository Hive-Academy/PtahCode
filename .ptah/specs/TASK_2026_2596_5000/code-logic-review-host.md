# Code Logic Review (host) — `TASK_2026_2596_5000`

Batches B1, B2a, B2b, B3, B4, B6a, B6b, B7. Paths without a folder are in
`libs/backend/cli-agent-runtime/src/lib/github-cli/`.
"Reproduced" means that a throwaway script (`/tmp/hostrev/r.ts`, `f.ts`) ran the real source with fake ports
in its own temporary folder on Linux. The other findings come from reading the code.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 5/10 |
| Assessment | NEEDS_REVISION (REVISE) |
| Blocking issues | 0 |
| Serious issues | 6 |
| Moderate issues | 9 |
| Minor issues | 6 |
| Failure modes found | 15 (S1-S6, M1-M9) |

The score is not lower because I found no path that overwrites or deletes a foreign folder, creates a second
repository, or gives a result to another window. It is not higher because an unconfirmed stop can release the
slot, and because three failures leave the user stuck or without the path of a finished clone.

## Serious issues

### S1. An unconfirmed stop of a `gh` call releases the running slot and fences all GitHub work

- File: `github-api.ts:316-321`, `repository-operation-runner.ts:1094-1099`, `:1119-1121`, `:1581-1586`, `gh-process.ts:83`
- Sequence (reproduced):
  1. A clone or create is in stage `resolve`. A `gh api` call runs.
  2. The user presses Cancel. The tree kill reports an error, so `GithubCommands` returns `stop-failed`.
  3. `GithubApi.page` sees the aborted signal and returns `cancelled`. The runner calls `finishCancelled`.
  4. Observed: state `cancelled`, `isBusy() === false`. The child stays in `GhProcess.fenced`.
  5. Each later `start()` returns `not-started`. No record is in `stop-failed`, so no Retry stop is offered.
- A create has the same defect: `github-api.ts:590-591` turns `stop-failed` into `unconfirmed`, and
  `repository-operation-runner.ts:1478` releases the slot.
- Impact: breaks plan §4.3 and B6. The app says "cancelled" while the process can still run. All GitHub functions
  then fail with wrong reasons until a restart.
- Fix: add a `stop-failed` kind to `GhApiResult`, and a stop flag to `GhCreateOutcome` that keeps the create
  evidence. The runner enters `stop-failed`, keeps the slot, and sets `activeStop` to `commands.retryStop`.

### S2. The path of a finished clone is lost after a retried stop

- File: `repository-operation-runner.ts:363-370` (branch `stop-failed` of `cancelOperation`), `clone-workspace.ts:722-735`
- Sequence (reproduced):
  1. `git clone` ends with success. A check after it runs (`rev-parse`, `config`, `for-each-ref`).
  2. Cancel, and the first stop is not confirmed: `stop-failed` with a path.
  3. Cancel again, and the stop is confirmed. The stage is correctly not deleted, because the clone is complete.
  4. The runner clears `retainedPath`, because `stage === 'clone'` and `checkout` is empty.
  5. Observed: state `cancelled`, `retainedPath` undefined, `.ptah-clone-XXXXXX` still on disk.
- The same happens when the removal in `retryStop` fails: `clone-workspace.ts:727` ignores its result. This is more of
  the HK1 kind.
- Impact: a complete checkout stays in a hidden folder and the user is not told (A1, A2).
- Fix: `retryStop` returns `{ stop, retainedPath? }`. The runner clears the path only after a removal that succeeded.

### S3. Shutdown waits for the operation before it stops any process

- File: `repository-operation-runner.ts:646-662`
- Sequence (reproduced with a 3 s create): quit while the create request is in flight. After dispatch the abort has
  no effect (W6). `terminateAll()` awaits `pendingPromise`, and only then calls `processes.terminateAll()`.
  Observed: that call came after 3004 ms. The real limit is the 60 s API deadline, plus the actor read for an organization.
- During this time `GhProcess.shutdown` is false, so other children (sign-in, Git access) are not stopped and new
  ones can start. If the app exits first, the POSIX children survive, because they are detached.
- Impact: breaks "kills all handles in the same tick" (§4.3). Slow quit or orphan processes.
- Fix: call `processes.terminateAll()` synchronously after `abort()`, then await both promises. The stopped create
  must stay `unconfirmed`.

### S4. A clone always fails on a volume without POSIX modes, after the repository is created

- File: `clone-workspace.ts:188-194`, `:548-550`, `:673-690`; `repository-operation-runner.ts:1392-1441`
- Sequence (reproduced with a `chmod` that leaves mode 0777, as exFAT, NTFS, SMB and WSL `/mnt/c` mounts can do):
  1. The user selects a folder on an external or network drive. `access` reports it as writable.
  2. For a create, GitHub makes the repository.
  3. `chmod 0700` has no effect, and `verifyPrivateStage` refuses the stage before the first Git command.
  4. Observed: `failed`, code `identity-changed`, no path, and `.ptah-clone-XXXXXX` stays in the folder.
- Each retry fails in the same way and adds one more folder. The code is also the one for a changed GitHub account,
  so the user gets a wrong reason.
- Fix: make and check the stage before the create request (§4.7 lists the stage among the checks before dispatch).
  Return `destination-not-writable` or a new code. Remove the empty stage with a non-recursive `rmdir` after a
  dev/ino check that does not need the mode.

### S5. A full disk during an update of Ptah's `gh` blocks it permanently

- File: `gh-installer.ts:289-304`, `:643`, `:367-369`
- Sequence: an old private copy exists and the user presses Update.
  1. The marker is written.
  2. Copying the live file to `gh.previous` fails with `ENOSPC`.
  3. A partial backup and the marker stay. The result is `policy-blocked`.
  4. Each later `install` and `recoverAtBoot` stops at line 643, because the partial backup does not match `marker.prior`.
- The state after step 3 is reproduced: two recoveries gave `policy-blocked` and the resolver stayed blocked, although
  the live file still matched `marker.prior`. The write error itself was not simulated.
- Impact: free space, a restart or another Update does not help. The live file was never damaged. Power loss in the
  same window gives the same state.
- Fix: when this run made the backup, remove it by identity on failure, and then the marker. In recovery, when the
  live hash equals `marker.prior`, rename the partial backup to `gh-rejected-<uuid>` and continue. This changes the
  plan rule "partial backups stay untouched", so record the ruling. The test "blocks unsafe partial backup" uses a
  live file that matches the marker and must change with it.

### S6. The log filter lets `GH_TOKEN=value` through

- File: `libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts:20-22`
- Sequence (reproduced):

  | Input | Output |
  | --- | --- |
  | `GH_TOKEN=hunter2secret` | `[removed]=hunter2secret` |
  | `GH_ENTERPRISE_TOKEN: abcdef123` | `[removed]: abcdef123` |
  | `GITHUB_TOKEN=hunter2secret` | `GITHUB_TOKEN=[removed]` (correct) |

- Cause: `gh[a-z]*_` with the `i` flag matches the variable name. The name is replaced first, so the `key=value` rule
  of `redactSecrets` no longer matches.
- Impact: a secret in this form reaches the state and the push, which can also go to a remote client (§4.10). Values
  with a known token shape are still removed. The installer environment is an allowlist, which lowers the likelihood.
- Fix: run `redactSecrets` first, or make the prefix rule case-sensitive (`gh[a-z]_`). Add the two failing lines to the spec.

## Moderate issues

### M1. The resolver keeps a temporary failure

- File: `gh-executable-resolver.ts:147-151`
- Sequence (reproduced): a stop is in progress, so `start()` returns `ECANCELED`. A PR status read or another call
  resolves `gh` for the first time. `failed` is cached. After the fence ends, `resolve()` still returns `failed`
  until `invalidate()`. A 10 s timeout at a slow first start has the same effect.
- Impact: clone and create report `gh-missing` although `gh` is installed.
- Fix: cache only `ready`, `too-old` and `missing`.

### M2. A create that stops before dispatch gives a wrong reason

- File: `github-api.ts:552-553`, `:556-565`; `repository-operation-runner.ts:1448-1452`
- Sequence: the network fails between the preflight of the runner and the second reads in `createRepository`. A failed
  repository read becomes `spawn-failed`, shown as `gh-missing`. A failed membership or identity read becomes `stale`,
  shown as `identity-changed`.
- Impact: nothing is written, but the user is told to install `gh` or that the account changed.
- Fix: carry the API failure in `not-dispatched` and map it with `mapApiFailure`.

### M3. One unusual repository makes the whole list fail

- File: `github-api.ts:19-22`, `:50`, `:371`
- Sequence (reproduced): a page contains one item whose name starts with a hyphen, or that fails another rule.
  `z.array(repo)` rejects the page and the result is `unreadable`. The user cannot get past that page.
- An invalid organization has a similar effect in `owners()` (`:494`): the loop ends and organizations are missing.
- Fix: parse each item with `safeParse` and skip the invalid ones.

### M4. Git access never settles for a repository with many refs

- File: `git-access.ts:194`, `:277-283`; `github-readiness.ts:226`
- Sequence: `git ls-remote origin` also lists `refs/pull/*`. More than 1 MiB of output (roughly 15,000 refs) gives
  `unreadable`, then `inconclusive`. Check again gives the same result.
- Impact: "Git access is not settled" stays for large repositories.
- Fix: use `ls-remote --heads origin`, and let an overflow with exit code 0 count as `refs`.

### M5. A failed update disables the old private `gh`

- File: `gh-installer.ts:320-326`, `:367-368`, `:379-392`
- Sequence: on Windows a process uses Ptah's `gh.exe`. The rename fails for 2 s. The old file stays, but
  `blockManaged()` removes it from the resolver and from `PATH`. No recovery runs, so it stays disabled until a restart
  or a later Update that succeeds.
- The test "preserves old bytes and backup on a sharing violation" checks only the bytes, not that `gh` still works.
- Fix: run `recoverLocked` after the failed rename. It returns `previous` and removes the block.

### M6. An operation can start for a window that is already destroyed

- File: `repository-operation-runner.ts:297` with `:739-752`, `:825-841`, `:967-980`; `clone-destination.ts:200-245`
- Sequence: the user presses Create. The window closes while `verifyDestination` awaits the file system.
  `handleWindowDestroyed` revokes the grants, but the captured grant is still used and nothing is checked again.
  The operation starts, and GitHub creates a repository that no window can see.
- Fix: after the await, check `destroyedWindows`, and that the destination grant and the owner choice are still current.

### M7. `stop-failed` has no exit after the window is gone

- File: `repository-operation-runner.ts:335-342`, `:203-222`
- Sequence: an operation is in `stop-failed` and the user closes the window (usual on macOS, the app keeps running).
  Only the owner can retry the stop. A new window sees `busy` until the app restarts.
- Fix: when a window is destroyed, and when a new start finds an ownerless `stop-failed`, the host retries `activeStop` itself.

### M8. Wrong path after a publication that fails its last check

- File: `clone-workspace.ts:478-488`, `:963-970`
- Sequence: the rename succeeds, then the identity check of the final folder fails (for example a file system that
  changes the file ID on rename). The result has `retainedPath` = the stage, which no longer exists. The checkout is
  complete at the final path.
- Fix: after a successful rename, set `retainedPath` to `childPath`.

### M9. One failed kill makes a stop impossible to confirm

- File: `gh-process.ts:172-176`, `:196-201`
- Sequence (reproduced): the first kill reports an error, then the child ends by itself. `killOwned` now always returns
  false, so `retryStop()` stays false although the child closed. On Windows the same happens when a stop starts
  between `exit` and `close`.
- Impact: the fence stays for the life of the app. This makes S1 permanent.
- Fix: on POSIX, accept `closed` plus an absent process group as proof, also after an earlier kill error. For
  Windows, define what a retry may accept after a natural `close`.

## Minor issues

1. `repository-operation-runner.ts:1577-1580`: an exception after dispatch gives `failed / unexpected`, not
   `unconfirmed`. The block stays, so no second write follows. I found no current path that throws there.
2. `repository-operation-runner.ts:409-425`, `:584-592`: `checkCreated` accepts any finished record. A check of a
   confirmed create whose visibility changed on GitHub clears `remote`, and Clone again is then refused. Accept only `unconfirmed`.
3. `clone-workspace.ts:263-342`, `:610`: there is no `finally` for the lease. A stream read error leaves the lease and the
   stage, and the user gets `unexpected` without a path.
4. `clone-workspace.ts:545-569`: a failure between `mkdtemp` and the first identity leaves the folder without a path (HK1 kind).
5. `gh-installer.ts:246-254`: GNU `tar -z` starts `gzip` from the user's `PATH`, and the extracted binary has no pinned
   hash. Use a fixed `PATH` (`/usr/bin:/bin`) for `tar`.
6. `github-api.ts:494`: when the organization read fails, the owner list has no mark that it is incomplete.

## Five logic questions

1. **Silent failure.** S1 shows "cancelled" without a confirmed stop. S2 and HK1 do not name a folder that stays.
2. **Unexpected result of a user action.** S3 (quit), S4 (external drive), M5 (Update), M6 and M7 (close the window).
3. **Input that gives a wrong answer.** S6 (`GH_TOKEN=`), M3 (one repository name), M4 (many refs).
4. **Dependency failure.** M1 keeps a temporary failure. M2 names the wrong cause. S5 turns a full disk into a permanent block.
5. **Missing in the requirements.** Volumes without POSIX modes, retry of a stop without an owner window, and recovery of a
   partial backup when the live file is still good.

## Data flow

| Step | Result |
| --- | --- |
| Address and name checks | OK |
| Destination grant, then start | Gap: M6 |
| Identity, membership, repository reads | Gap: S1, M2 |
| Create request, one per press, bound to `ownerId` | OK. No automatic repeat found |
| Classification and owner/name block | OK in the code read. Wrong text in minor 1 |
| Private stage | Gap: S4 |
| Offline address check, clone | OK, plus known HK2 |
| Publication by reserve and rename | OK on POSIX. Gap: M8 |
| Cancel and shutdown | Gap: S1, S2, S3, M7, M9 |
| Git access | Gap: M4 |

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| C3 verified install | PARTIAL | S5, M5 |
| C4 no secrets in logs | PARTIAL | S6 |
| C5 arguments, no overwrite, own cleanup | COMPLETE for foreign data | Leftovers: S2, S4 |
| A1, A2 show retained paths | PARTIAL | S2, S4, M8, HK1 |
| A3, B2, B3 create rules | COMPLETE in the code read | The real API is unproven |
| A4, B4 window isolation | PARTIAL | M6, M7. No cross-window delivery found |
| A8, B7 Git access | PARTIAL | M4 |
| B6 full stop confirmation | PARTIAL | S1, M9 |
| B6a PR reader option, B6b window identity | COMPLETE | The W2 fallback is work for B5b |

## Tests that prove less than their name

- "handles ... cancel in resolve stage": the API double returns `cancelled` at once. An unconfirmed stop is not covered (S1).
- "retains running slot and stage on stop-failed until retry confirms": covers only an incomplete clone (S2).
- "deletes nothing on terminateAll": does not check when or in what order the processes stop (S3).
- "retries Windows rename on EBUSY": runs on Linux with replaced path functions. It proves the loop, not Windows behavior.
- `ipc-bridge.window-identity.spec.ts`: `did-navigate` is emitted by hand. The real Electron order stays unproven.

I ran 6 specs (operation runner, clone, installer, process, API, log filter): 84 of 84 passed. None of them covers a Serious finding.

## Not checked

- Windows and macOS. All runs were on Linux.
- **Identity by `lstat` against `fstat` on Windows.** The risk is not only in the installer: `gh-paths.ts:93` takes the ID
  with `fstat`, and `launchGuardRefusal` compares it with `statSync` of the path. A change note of fs-extra (seen only as
  a search extract) says that `dev` can be `0n` on Windows with Node 22 or later. If one call gives 0 and the other does
  not, each launch is refused. The current libuv source uses the same serial field in the parts I saw. I did not check
  the libuv version in Electron 44.4.3. The B5b proof must therefore also run a guarded launch.
- A real `gh`, sign-in, GitHub API, download, archive, keyring or credential helper.
- `github-setup.service.ts` (excluded, not present when I searched), `libs/frontend`, and the wiring of B5b and B5c.
- The rest of `ipc-bridge.ts` and of the PR status reader outside the diff. The specs were read only in part.
- Git configurations that start a background process during a clone.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for the reproduced findings, MEDIUM for those from reading only, LOW for Windows and macOS behavior
- Top risk: an unconfirmed stop is reported as cancelled and blocks all later GitHub work (S1 with M9)
- Fix before B5a uses these classes: S1-S6, then M1, M6, M7 and M9, because the facade depends on their contracts.

**REVISE: 0 Blocking, 6 Serious, 9 Moderate, 6 Minor.** HK1 and HK2 are not in the counts.
