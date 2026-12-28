# Code Logic Review (host, round 2) — `TASK_2026_2596_5000`

Reviewed-Run: 6beeea5d-678d-4a3b-a48e-afa5d8ca9ca1

Paths without a folder are in `libs/backend/cli-agent-runtime/src/lib/github-cli/`. "Facade" is `github-setup.service.ts`, "runner" is
`repository-operation-runner.ts`. "Reproduced" means that a throwaway script (`/tmp/hostrev2/h.ts`) ran the real facade with fake processes
in its own temporary folder on Linux. All other findings come from reading the code.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10: the round 1 sequences are fixed with real tests, but the facade adds two Serious defects on failure paths |
| Assessment | NEEDS_REVISION (REVISE) |
| Blocking / Serious / Moderate / Minor (open) | 0 / 2 / 5 / 8 |
| Old findings open | 2 of 23, both partly fixed (M2, minor 2) |
| New findings | 13 (N1-N13) |

## Part 1. Round 1 findings

"Test" says if the test follows the round 1 sequence and fails without the fix. This is from reading. I did not revert any fix.

| # | Status | Evidence | Test |
| --- | --- | --- | --- |
| S1 | Fixed for its sequence | `github-api.ts:316`, `:572-594`, `:624-629`; runner `:1188`, `:1212-1215`, `:1610-1618`, `:1654-1667`, `:1959-2004`. Calls outside the runner: N1 | Yes, in two halves (API, runner). No test joins them through the facade |
| S2 | Fixed | `clone-workspace.ts:1014-1044`; runner `:1899-1914` | Yes, in both specs. The checkout is on disk at the end |
| S3 | Fixed | runner `:698-700`; facade `:1538-1539`. Remainder: N9 | Yes |
| S4 (X2) | Fixed | runner `:1549-1576` runs before the dispatch at `:1604`; `clone-workspace.ts:394-505` | Yes. See "X2" |
| S5 (X1) | Fixed as ruled | `gh-installer.ts:306-319`, `:680-699`. Remainder: N8 | Yes, with a simulated `ENOSPC` and the power loss case |
| S6 | Fixed for both lines | `install-log-filter.ts:16-22`. Run: `GH_TOKEN=[removed]`. Remainder: N12 | Yes |
| M1 | Fixed | `gh-executable-resolver.ts:151-157` | Yes |
| M2 | **Partly** | The repository and membership reads are correct. The identity read is not. See below | No test for the identity read |
| M3 | Fixed | `github-api.ts:379-382`, `:508-517` | Yes |
| M4 | Fixed | `git-access.ts:279-285`; `github-readiness.ts:189` | Yes |
| M5 | Fixed for its sequence | `gh-installer.ts:341-349` | Yes, with the real resolver and `PATH`. Sibling: N6 |
| M6 | Fixed | runner `:806-815`, `:907-931`, `:1063-1072`; `clone-destination.ts:241` | Yes |
| M7 (X4) | Fixed in the runner | runner `:235-244`, `:329-341`, `:1941-1943`. Install and sign-in: N3 | Yes, in the runner and through the facade |
| M8 | Fixed | `clone-workspace.ts:768-773`, `:1283-1290`. Show folder: N10 | Yes |
| M9 (X3) | Fixed | `gh-process.ts:192-219` | Yes, for POSIX and Windows with fakes |
| Minor 1 | Fixed | runner `:1799-1820` | Yes |
| Minor 2 | **Partly** | See below | Tests only a `succeeded` record |
| Minor 3 | Fixed | `clone-workspace.ts:1307-1328` | Yes |
| Minor 4 | Fixed | `clone-workspace.ts:437-453`, `:502-504` | Yes |
| Minor 5 | Fixed | `gh-installer.ts:521-531` | Yes on Linux |
| Minor 6 | Fixed | `github-api.ts:504-507`, facade `:1201` | Yes |
| HK1 | Fixed | `clone-workspace.ts:870-885` | Yes |
| HK2 | Fixed | `clone-workspace.ts:143-179`, `:525` | Yes |

### M2 (Moderate, open part). A failed identity read before the dispatch still says "account changed"

- File: `github-api.ts:592-599` with `:352-354`
- Sequence (reproduced): press Create. The preflight of the runner passes. Then the network fails at the last identity read.
  `verified()` calls `account.observe(null)`, which advances the generation. Line 595 tests `stale()` before line 596 tests the result.
  Observed failure: `identity-changed`. Expected: `network`.
- Fix: move the `actor.kind !== 'ok'` branch before the `stale()` test (keep the `beforeDispatch.aborted` test first). Test it with a failing `user` read.

### Minor 2 (Minor, open part). A second check can still clear a confirmed remote

- File: runner `:451`, `:612-633`, `:636-644`
- Sequence: an `unconfirmed` create is checked, and the result is `created`. The state stays `unconfirmed`. The visibility changes on GitHub.
  A second check is accepted, sets `namesake`, clears `remote`, and Clone again is refused.
- Fix: refuse (or return the record unchanged) when `createCheck === 'created'`.

### Requested checks on the fixes

- **X2: accepted.** Open modes are accepted only when `chmod 0700` reported success and the next `lstat` still shows group or other bits
  (`clone-workspace.ts:466-490`). A `chmod` error refuses the stage. Owner, device, inode and direct parent stay mandatory on each later check.
  If the first read shows 0700, a later open mode is refused. On a normal volume only a process of the same user (outside the model, §4.7 step 2) can
  cause the exception. The spec changes only the reported mode, in its own temporary folder, so it is safe. Remaining risk, as ruled: on a mount that is
  open to other local users, they can change the stage, and later also the checkout.
- **Two retries of one stop:** correct. All runner callers share `stopRetryPromise` (runner `:395-399`, `:706-710`, `:1948-1952`), and `GhProcess.stop` shares
  `attempt`. A second result is ignored after the state change.
- **Create after a cancel:** correct. `github-readiness.ts:146-154` tests the signal in the same turn as the start.
- **Create after a destroyed window:** a new start is refused. An operation that already runs continues to the dispatch. §4.10 allows this
  ("can finish without activation"), so it is not a finding.
- **Stage removal:** each removal checks the device and inode. I found no path that deletes a finished or foreign folder.
- **Fence that never ends:** N1, N3. **Fence that ends too early:** none found within X3.

## Part 2. New findings

### N1 (Serious). An unconfirmed stop outside an operation disables all GitHub work, with no owner and no retry

- File: facade `:1086-1132`, `:996-1030`, `:1377-1467`, `:1634-1687`, `:1944-1953`; `github-readiness.ts:97-102`; `gh-process.ts:83`, `:279-283`;
  `gh-executable-resolver.ts:264-275`
- Sequence (reproduced with the real `GhProcess`):
  1. A list of repositories loads. The window reloads, and the facade aborts the read. The kill reports an error, or the end takes more than 10 s.
  2. The read returns `stop-failed`. `busy` is `false`, so the user sees no block and no Retry stop.
  3. The child closes by itself and its group is gone. The fence stays, because only a new `stop()` call can end it.
  4. Observed: each readiness check gives `check-failed`, and each sign-in gives `failed`. Nothing calls `commands.retryStop()` until quit.
- The same applies to readiness, owners, `checkCreated`, Git access, sign-out (the slot is free although `gh auth logout` can still run), and a `--version`
  probe of the resolver. For the probe, `commands.retryStop()` cannot help, because only `GhProcess` knows that child: a clone that is cancelled during the
  probe ends as `cancelled` with the fence active. A boot recovery with an unconfirmed stop keeps the exclusive lease, and no code calls `installer.retryStop()`.
- Impact: this is the S1 defect for all other calls. Only a restart helps.
- Fix: add `retryFenced()` to `GhProcessPort`, which calls `stop()` on each fenced handle. The facade awaits `retryFenced()` and `commands.retryStop()` before
  each read and start, reports `busy` while a fence remains, and does the same for a retained boot recovery. Add a facade spec with the real `GhProcess`.

### N2 (Serious). After one failed identity read, the Git access question cannot be answered, and "Not now" is not stored

- File: `git-access.ts:316-318`, `:53-59`; facade `:1392-1412`, `:1751-1755`; `github-api.ts:352-354`; `github-readiness.ts:356`
- Sequence (reproduced):
  1. Clone, open the folder, check: `needs-setup`, and the question is open.
  2. A list or a readiness check runs while the computer is offline for a moment. The generation advances. After a new check the same account is signed in.
  3. Allow gives `inconclusive`. Check again gives `needs-setup`. Allow gives `inconclusive` again, without end.
  4. "Not now" also gives `inconclusive` and is not stored. Check again shows the question again.
- Cause: the record keeps the generation of the clone. §4.8 asks for the same login from a new identity read, not for the same generation. It sets no account
  condition for "Not now".
- Impact: breaks the binding rule that "Not now" is final. The operation cannot settle, except by a passing check.
- Fix: for `decline`, require only the owner window and the open question, then store `declined`. For `allow`, capture the generation when the answer starts,
  compare that value at `beforeStart`, and keep the fresh login check at `:326`.

### N3 (Moderate). Install and sign-in stay busy without end when their window is gone (X4 is only in the runner)

- File: facade `:1955-1977`, `:1850-1857`, `:1920-1927`, `:928-945`, `:767-803`
- Sequence (reproduced for sign-in): the window is destroyed during a sign-in, and the stop is not confirmed. `activeSignIn` stays in `stop-failed`. Only the
  destroyed window can cancel it. Observed in the new window: `busy: true`, and sign-in and install return `busy`. No second stop was tried.
- The same applies to an install that is already in `stop-failed` when its window is destroyed. Also, a new install or sign-in does not retry an
  ownerless `stop-failed` clone. Only `startOperation` does.
- Fix: retry the stop on destruction, when an ownerless attempt enters `stop-failed`, and before each start (install, sign-in, sign-out, operation).

### N4 (Moderate). Two answers for one question overlap, and a late answer replaces the correct result

- File: facade `:1315-1467` (`inFlightAccess` protects only the check), `git-access.ts:319-320`
- Sequence (reproduced, two answers in one turn): Allow and Allow, or Allow and Not now. `setup-git` ran and the first answer returned `verified`. The second returned
  `inconclusive` and overwrote the record. Final state: `inconclusive`. A later Not now is refused with `unexpected`.
- A "Not now" that comes during the first check of Allow stores `declined`. Then Allow finds the question closed, returns `needs-setup`, and
  `applyAccessResult` (`:1707-1716`) opens the question again for a declined operation. Dismiss is then refused until Check again.
- Fix: accept one answer at a time for each operation (consume the question in the same turn), and let a check wait for it. In `applyAccessResult`, map
  `needs-setup` to `declined` when `declinedOperations` has the ID.

### N5 (Moderate). A short network failure in a list is shown as "account changed", then as "signed out"

- File: facade `:394-411`, `:1079-1084`, `:1145-1150`; `github-api.ts:352-354`
- Sequence (reproduced): the list runs offline. The API result is `network`, but `mapApiErrorCode` tests the generation first: `identity-changed`. Then online,
  the same request gives `signed-out`, although `getState` still shows the account as signed in. No push reports the change.
- Fix: map `network`, `timeout` and `http` before the generation test. When the account is lost, set the readiness to `null` and push.

### N6 (Moderate). After a confirmed Retry stop of an update, Ptah's old `gh` stays disabled

- File: `gh-installer.ts:397-403`, `:366-376`; facade `:784-798`
- Sequence: an old private copy works. The user presses Update and cancels during the archive or version step. The first stop is not confirmed, so `blockManaged()` removes the
  copy from the resolver and from `PATH`. Retry stop is confirmed and the state is `cancelled`. No code runs the recovery or removes the block.
- Impact: `gh` is missing until a restart or a successful Update. The live file did not change. This is the M5 impact on a different path.
- Fix: after a confirmed `retryStop`, run `recoverAtBoot` before the slot is free. Assert that the last `setManagedBlocked` value is `false`.

### Minor

- **N7.** Facade `:1301-1302`: `checkGitAccess` returns a running check without an owner test. Reproduced: window 2 got the snapshot of window 1 (path, repository). It needs the
  random operation ID and a live first window, so the likelihood is very low. §4.10 requires the test on each read. Fix: use the window ID in the key.
- **N8.** `gh-installer.ts:200`, `:259`, `:292-293`, `:391-395`: `ENOSPC` from `open`, `fsync` or `writeMarker` is not a `Refused` error, so the old `gh` is blocked although
  the live file did not change. A half-written `gh.pending` then blocks each later install and boot. X1 keeps an uncertain marker, but this run made it and can prove its identity.
  Fix: remove the marker by identity when its write fails, and run the recovery for errors before the commit.
- **N9.** Runner `:701-704`: if the stop of a dispatched create is not confirmed, `terminateAll()` waits for the 60 s API deadline plus the stop attempts, although
  `processes.terminateAll()` gave `unconfirmed` after 10 s. Fix: stop waiting then, keep the record `unconfirmed`, and return `unconfirmed`. B5b needs a limit too.
- **N10.** Facade `:1488-1492`: Show folder needs `staging`. A result with only `retainedPath` (M8, or a stage that failed during preparation) always gives
  `shown: false`, so the user gets a path that the button cannot open. Fix: return the identity that was read, or hide the action.
- **N11.** Facade `:641-643`, `:1944-1953`: a reload aborts the readiness check but leaves `inFlightReadiness`. If the stop takes longer than the page load, the new page joins the
  aborted check and gets `check-failed`. Fix: clear it in `handleWindowReload` and `handleWindowDestroyed`.
- **N12.** `install-log-filter.ts:18-21`: the cause of S6 remains for other names. `GH_PAT=hunter2` gives `[removed]=hunter2`. Fix: when a `gh…_` name is followed by `=` or `:`, remove the
  value also.
- **N13.** Facade `:628-634`: `stage` is always `download`, also during extract and activate, and `verifying` is never set for a sign-in. Fix: a stage callback from the installer and the
  sign-in, or remove the values from the contract.

## Five logic questions

1. **Silent failure:** N1 (all calls fail, but `busy` is false), N2 ("Not now" is accepted but not stored).
2. **User action with an unexpected result:** N4 (double press), N6 (Cancel, then Retry stop), N3 (close the window).
3. **Input that gives a wrong answer:** M2 and N5 (a network failure shown as an account change), N12.
4. **Dependency failure:** N1 and N3 (kill not confirmed), N8 (disk full), N9 (slow quit).
5. **Missing in the requirements:** who owns the stop of a read that belongs to no operation, and what a changed generation means for an open Git access question.

## Facade: checked without a finding

| Subject | Result |
| --- | --- |
| Device code | Not in `getState`, not in a reply. The push tests attempt, state, owner, document and shutdown state again at delivery (`:1893-1910`) |
| State of another window | Only `busy` and `revision` (`:621-653`). Records, readiness, install and sign-in need the owner |
| Mutual exclusion | The slot is taken in the same turn for install, sign-in, sign-out and operations. The runner tests again after its awaits |
| Revision | It increases before each snapshot (`:1886`, `:1983-1986`) |
| Dismiss and prune | Running, cancelling, `stop-failed` and an open question of an opened folder are refused. Only opened and settled records are pruned |
| `terminateAll` | Aborts, runner and processes start in one turn. New starts and reads are refused |
| Secrets | State, errors and pushes contain codes, IDs, login, repository and paths only. The facade writes no log |
| Growth | `declinedOperations` and `cachedCanPush` keep one small entry for each operation until the app ends. Controllers and listeners are released |
| `index.ts` | Exports are complete for B5b. No Electron, `rpc-handlers` or `vscode-core` import (§9) |

## Verification and limits

- Specs that I ran under the lock: facade 12/12, runner 11/11, clone 16/16, installer 35/35. None of them covers N1-N13.
- The facade specs use a process fake without a fence. For this reason they cannot show N1.
- Not proven: real `gh`, real network, Windows, macOS, real exFAT or SMB mounts, and the Electron window port (B5b).
- N6, N8, N9, N10, N11 and minor 2 come from reading the code, without a run.

## Verdict

- Recommendation: **REVISE**. Confidence: high for M2, N1-N5 and N7 (reproduced), medium for the others.
- Top risk: N1, one unconfirmed stop of a background read disables all GitHub functions until a restart.
- Order: N1 with N3, N2 with N4, M2 with N5, N6, then the Minor items.
- Counts: open old findings 2 (1 Moderate, 1 Minor); new findings 13 (2 Serious, 4 Moderate, 7 Minor). Total: 0 Blocking, 2 Serious, 5 Moderate, 8 Minor.

REVISE
