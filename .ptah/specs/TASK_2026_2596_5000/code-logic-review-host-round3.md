# Code Logic Review (host, round 3) — `TASK_2026_2596_5000`

Reviewed-Run: 386dd7ad-dce0-4966-a3fb-c824e2958dcc

Also covers lanes HF3a 80abd01e-5b3c-4996-b08d-79fb6bfeeea8 and ee54fd09-c36f-4bfe-8f50-52fd624c9d35. Author family: gemini. Reviewer family: claude.
Paths without a folder are in `<worktree>/libs/backend/cli-agent-runtime/src/lib/github-cli/`. "Facade" is `github-setup.service.ts`, "runner" is
`repository-operation-runner.ts`. "Reproduced" means that a temporary spec showed it (now deleted).

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 7/10: all 15 sequences are closed, but the new fence logic reports a wrong `busy` |
| Assessment | NEEDS_REVISION (REVISE) |
| Blocking / Serious / Moderate / Minor (open) | 0 / 0 / 2 / 4 |
| Old findings | 15 of 15 closed (N13 by comment, Y6) |

## Part 1. The 15 findings

"Test" is from reading: does it follow the sequence, and does it fail without the fix? I did not revert any fix.

| # | Status | Evidence | Test |
| --- | --- | --- | --- |
| M2 rest | CLOSED | `github-api.ts:592-603` | Yes: failed `user` read gives `network`, a changed user gives `stale` |
| Minor 2 rest | CLOSED | runner `:469` | Yes |
| N1 | CLOSED for its sequence | `gh-process.ts:304-314`; facade `:2275-2392`. `busy` is wrong after it: H1, H2 | Yes, real `GhProcess` (read and probe). No push is tested. Boot part uses a mocked installer |
| N2 | CLOSED | `git-access.ts:314-319`; facade `:1530-1575`, `:1627` | Yes, for Allow and Not now, with a real account change |
| N3 | CLOSED | facade `:2118-2123`, `:2194-2199`, `:2257-2259`, and before each start | Sign-in only (H6) |
| N4 | CLOSED | facade `:1468-1474`, `:1577-1585`, `:1819-1822`, `:1948-1952` | Yes for overlapping answers. The `needs-setup` to `declined` mapping has no direct late-result test |
| N5 | CLOSED | facade `:396-412`, `:1183-1191`, `:2394-2418` | Yes, for lists and owners. Not for `checkCreated` |
| N6 | CLOSED | `gh-installer.ts:402-438`, `:508-528` | Yes, with the real lock and resolver, `PATH`, second stop, 2 s limit |
| N7 | CLOSED | facade `:1436`, `:1468` | Yes |
| N8 | CLOSED | `gh-installer.ts:291-298`, `:310-324`, `:722-742` | Yes, five `ENOSPC` points, then a second install |
| N9 | CLOSED | runner `:718-783`. B5b still adds the quit limit (Y7) | Yes |
| N10 | CLOSED | `clone-workspace.ts:451-457`, `:489-493`, `:765-787`, `:1301` | Yes in the clone spec. The facade half injects records |
| N11 | CLOSED | facade `:2222-2224`, `:2240-2242` | Yes |
| N12 | CLOSED for its sequence | `../cli-setup/install-log-filter.ts:20`. Remainder: H5 | Yes |
| N13 | CLOSED | Comments only (Y6) | Not applicable |

## Part 2. New defects

### H1 (Moderate, reproduced). `busy` stays true after a confirmed Retry stop of a clone or create

- File: facade `:2382` (set), `:599-602` and `:2453-2463` (read), `:1374-1387` (`cancelOperation` does not clear it); runner `:412-423`
- Sequence:
  1. Clone, Cancel, and the stop is not confirmed: `stop-failed`.
  2. Any facade read or start (for example Check again) retries. The stop still fails, so `hasUnconfirmedFence = true`.
     The flag is one OR over all owners, not only the fences that have no owner.
  3. The child ends. The user presses Retry stop. `cancelOperation` goes directly to the runner, which confirms the stop and pushes `cancelled`.
- Observed: the reply is `cancelled`, but the last push and `getState()` both have `busy: true`, also 350 ms later. Nothing runs and nothing has a stop to retry.
  The flag ends only when another call happens to run `retryUnconfirmedStops()`.
- Impact: breaks Y2 (`busy` is true only while a stop is unconfirmed). A screen that disables its actions on `busy` stays blocked, and Retry stop is gone. The host
  accepts a new start, so the block depends on the renderer. That renderer is not written yet (B14a), so this effect is derived.
- Fix: remove `hasUnconfirmedFence`. `processes.hasFenced()`, `commands.hasUnconfirmed()`, the `stop-failed` states and `bootRecoveryStopFailed` already
  cover each source with live values. Test: the sequence above, then `busy: false` in the last push.

### H2 (Moderate, reproduced). No push when a fence ends, so a window can keep `busy: true`

- File: facade `:2297-2388` (`changed` is false for a fence that was never stored as failed), `:2218-2230`, `:694-702`; `gh-process.ts:162-169`, `:220-243`
- Sequence (a normal stop that succeeds, no failure necessary):
  1. The readiness is stored. A list of repositories loads. The page reloads, and the abort starts `stop()`, which adds the handle to `fenced` at once.
  2. The new page reads the state, or gets a push, before the stop ends: `busy: true`. Before this round, a background read never made `busy` true.
  3. The stop is confirmed and the fence ends. The readiness request returns the stored value without a push.
- Observed: `getState()` in step 2 `busy: true`, pushes `[false, true]`, then `getState()` `busy: false`. No later push.
- The same applies to the N1 recovery when only a list or a stored readiness clears the fence: `wasFenced` is false, so `changed` stays false.
- Impact: as H1, until another action pushes. The window is short for a quick kill and up to 10 s for a slow one.
- Fix: tell the facade when the last fence ends (a callback from `GhProcess.release()`), and push when `isBusy()` differs from the last value that was sent.
  As an alternative, do not count a stop that is still in its first attempt as `busy`; then push both changes for an unconfirmed one.

### H3 (Minor, reproduced in the installer). A quit can remove a `gh` that was just installed

- File: `gh-installer.ts:822-833`, `:844-848`, `:424`; facade `:1770`, `:1785`; `gh-process.ts:83`
- Sequence: a first install renames the new file into place. The last version probe does not stop (`stop-failed`, marker present). The user quits and the stop is
  confirmed. `terminateAll()` has already closed `GhProcess`, then `installer.retryStop()` now runs the recovery. The probe cannot start, and the recovery reads
  that as a bad binary: `gh` moves to `gh-rejected-*`, the marker is deleted, and the next boot gives `absent`. An update goes back to the old copy.
- Observed: `retryStop()` returned `true`, live file and marker gone, boot recovery `absent`. Without this call, the boot recovery would accept the file.
- Impact: the user installs again. Rare. The same reading of a probe that did not start existed before for a quit during a normal commit.
- Fix: when the probe did not start, throw and keep the marker and the block. Do not treat it as a version failure.

### H4 (Minor, derived). "Not now" can be lost behind a check that is waiting

- File: facade `:1479-1482`, `:1518-1523`, `:1829-1837`, `:1884`
- Sequence: the question is open. Check again starts and waits for an unconfirmed stop (up to 10 s), with the question still open in the state. The user presses Not
  now. The answer waits for the check. The check ends offline as `inconclusive`, and Not now gets `unexpected`. A later check asks again.
- Impact: breaks Y3 ("in the turn that receives it") in a small time window.
- Fix: process `not-now` before the wait on `inFlightAccess`. `performCheckGitAccess` then reads `declinedOperations` again after its awaits.

### H5 (Minor, run). N12 covers one word of an unquoted value, and only names that start with `gh`

- File: `../cli-setup/install-log-filter.ts:20`
- Run of the expression alone (without `redactSecrets`): `GH_AUTH: Basic hunter2` gives `[removed] hunter2`; `GH_PAT=abc;def` gives `[removed];def`;
  `GH_PAT=ab"cd"` gives `[removed]"cd"`; `MY_GH_PAT=hunter2` does not change. No slow input found (4096 characters in less than 1 ms).
- Fix: after such a name, remove the rest of the line for an unquoted value. Permit a name prefix.

### H6 (Minor). Tests that prove less than their name

- Facade spec `:2325`: the name says sign-in, install and boot recovery "on destruction". The body does this only for sign-in. No spec shows an ownerless `stop-failed` install.
- Facade spec `:2783-2812`: the boot part mocks `recoverAtBoot` and `retryStop`. No spec joins the facade with a real retained installer.
- Facade spec `:2065`: checks `getState().busy`, not a push. For this reason it does not see H2. No spec checks `busy` after `cancelOperation` (H1).
- Facade spec `:2814-2864` writes records into a private map. The real path from a failed clone to `showFolder` is proved only in two halves.

## Part 3. Requested checks without a finding

| Subject | Result |
| --- | --- |
| Shared retry promise | One promise for all callers. The loop repeats only when an ownerless stop fails during the retry. No endless loop found |
| Two starts after the await | `isBusy()` and the slot are in one turn for install, sign-in and sign-out; the runner tests again. Test: one of two passes |
| Shutdown during the wait | `retryUnconfirmedStops()` returns `false`, each caller returns `busy`, and no new attempt starts |
| Stop in progress as a fence | Callers join the present attempt; no second signal. Only the `busy` report is wrong (H2) |
| Lease in `retryStop()` | A fenced child holds a pin, so the recovery cannot start while a fence blocks `start()`. A timed-out waiter leaves the queue |
| File states and marker | Uncertain states stay blocked. The marker is removed by device and inode only. A marker of another run stays |
| Account loss | State, push and reply agree for `network`, `timeout`, HTTP errors and 401. A real change stays `identity-changed` |
| `terminateAll()` with an unconfirmed create | Returns `unconfirmed`, record `unconfirmed`. A late result can change the record in memory during the quit only |

## Part 4. Open handles (HF2 run that stayed alive)

- All 16 github-cli specs plus the log filter spec: 258/258 passed with `--detectOpenHandles`. Jest reported no open handle and ended by itself:
  12.9 s test time, 13.6 s until the lock was free.
- From reading: `stop()` and the installer, API, sign-in and window timers are cleared in `finally`. `AbortSignal.timeout` does not keep Node alive. The 50 ms loop in
  `GhProcess.confirm` ends at its limit. Child listeners belong to the handle.
- The clone spec runs real Git with `execFileSync` and no time limit, and its stderr goes to the stderr of Jest. A synchronous child, or a write to a pipe that nobody
  reads after the wrapper died, blocks without CPU use. This fits the report, but I did not prove it. An optional protection is `timeout` and `stdio: 'pipe'` in
  the helper at `clone-workspace.spec.ts:143-169`. The old hang itself was not reproduced.

## Five logic questions

1. **Silent failure:** H1 and H2: the reply says that the stop is confirmed, but the state says `busy`.
2. **User action with an unexpected result:** Retry stop (H1), page reload (H2), quit (H3), Not now during a check (H4).
3. **Input that gives a wrong answer:** H5.
4. **Dependency failure:** the retry after an unconfirmed kill works. A probe that cannot start is read as a bad binary (H3).
5. **Missing in the requirements:** Y2 does not say if a stop in its first attempt counts as `busy`, or who pushes the end of a fence.

## Verification and limits

- Run under the lock: the 17 specs above, then two temporary specs for H1, H2 (real `GhProcess`, fake children) and H3 (installer harness). Each of the three tests failed
  on the expected assertion. Both files are deleted. No source file changed.
- H4 is from reading. The renderer effect of H1 and H2 is derived.
- Not proven: real `gh`, real network, Windows, macOS and the Electron window port (B5b). Not run: `tsc` and `eslint`.

## Verdict

- Recommendation: **REVISE**. Confidence: high for H1, H2 and H3 (reproduced), medium for H4.
- Reason: H1 is Moderate and can block the user after the correct recovery action. The fix is small: remove one flag, and push when `busy` changes.
- H3 to H6 do not block. This was fix round 2 of 2, so the coordinator decides between a bounded correction and a deferral.

REVISE
