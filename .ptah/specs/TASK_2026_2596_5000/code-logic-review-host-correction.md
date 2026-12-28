# Code Logic Review (host correction, H1-H6) - `TASK_2026_2596_5000`

Reviewed run: the host has no recorded run ID, because the coordinator wrote this correction itself. `Reviewed-Run` is omitted for this reason.
Author family: claude. Reviewer family: claude (a separate session).
Paths without a folder are in `<worktree>/libs/backend/cli-agent-runtime/src/lib/github-cli/`. "Facade" is `github-setup.service.ts`.
"Reproduced" means that a temporary spec showed it. The temporary specs are deleted.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10: H1 to H4 are closed for their sequences. H5 is closed only for the listed forms |
| Assessment | APPROVED |
| Blocking / Serious / Moderate / Minor (open) | 0 / 0 / 0 / 5 |

## Claims

| Finding | Status | Evidence |
| --- | --- | --- |
| H1 | CLOSED | `hasUnconfirmedFence` is gone. `isExternalBusy` (facade `:2492-2503`) reads live values only. The runner confirms the stop and then emits its change |
| H2 | CLOSED | `gh-process.ts:163-171`, `:236-240`; facade `:2440-2457`. Real `GhProcess`: stop fails, then the child ends with no user action. The pushes after the reload are exactly `[true, false]` |
| H1, H2: no second signal | CLOSED | `gh-process.ts:286-289`. `ended` is set before `stop()`, so `confirm` skips the kill (`:198`). Run: one kill call in total |
| H3 | CLOSED for its claim | `gh-installer.ts:686-687`, `:834`. A refused probe in a normal commit, with and without an old copy: new file, marker and block stay, and the next boot gives `pinned` |
| H4 | CLOSED for its sequence; see K1 | Facade `:1488-1496`, `:1557-1567`. Run: "Not now" settles before the check continues, and no later check asks again. `allow` waits |
| H5 | PARTLY CLOSED | The forms of round 3 are removed. Other forms stay: K2. Run time is correct |
| H6 | OPEN, as accepted in AB5 | There is still no test for an ownerless `stop-failed` install (K5). The behavior is correct in a temporary spec |

## New or remaining findings

### K1 (Minor, reproduced). A waiting check can replace the visible `declined` with `inconclusive`

- File: facade `:1906` (`checking`), `:1947-1954`, `:1964-1984`
- Sequence: the question is open. Check again waits for an unconfirmed stop. The user presses Not now, and the reply is `declined`.
  The check continues, the network is offline, and `applyAccessResult` stores `inconclusive`.
- Observed: replies `declined`, then `inconclusive`. The next online check gives `declined` again, and no question opens.
- Impact: the refusal is not lost, but the state on the screen changes until the next check. The manual command stays in the record.
  A Check again after a stored refusal already had this result, so this is not a regression. It is not the full claim ("the check cannot replace it"), or the text of Y3.
- Fix: for a declined operation, map `inconclusive` to `declined` also, or record in Y3 that an offline check can show `inconclusive`.
- Test gap: the new facade test uses only a check that ends as `needs-setup`, so it does not see this.

### K2 (Minor, reproduced). Some values of a `gh_` name stay in the log line

- File: `../cli-setup/install-log-filter.ts:19-23`

| Input | Output |
| --- | --- |
| `GH_AUTH=Basic hunter2` | `[removed] hunter2` |
| `GH_PAT=ab"c hunter2"` (one shell word) | `[removed] hunter2"` |
| `GH_PAT=abc\ hunter2` (one shell word) | `[removed] hunter2` |
| `GH_PAT => hunter2`, `GH_PAT == hunter2` | `[removed] hunter2` |
| `_GH_PAT=hunter2`, `npm_config__GH_PAT=hunter2` | no change |

- Cause: AB4 permits one word after `=`, but `\S*` is not one shell word. The prefix group needs a letter or a digit before each `_`.
- Impact: the claim "no value stays" is not true. It needs an installer that prints such a line, so it is rare. The old filter was worse for each of these inputs except the last row, where it was the same.
- Fix: use `[a-z\d_]*` rules that permit empty segments, and read quoted or escaped parts as part of the word. As an alternative, remove the rest of the line after `=` also.
- Readability: a name with `:` removes the rest of the line. `/tmp/ghc_lib: permission denied` becomes `/tmp/[removed]`, and `sk-learn: installed ok` becomes `[removed]`.
  The reason of a failure can be lost in this rare case. AB4 accepts this.
- Run time: 14 repeated patterns with 3 line ends each, plus one long run of spaces, at about 4090 characters. The slowest took 2.2 ms. No exponential run time found.

### K3 (Minor, reproduced in the installer with fakes). A quit that stops a running probe still rejects the new copy

- File: `gh-installer.ts:686-687`, `:834`, `:844-856`
- Sequence: the new file is in place and its last probe runs. The user quits. `GhProcess.terminateAll()` stops the probe, so it ends as `closed` with code `null`.
  `startRefused` is false, and the recovery reads this as a bad binary.
- Observed: a first install goes to `gh-rejected-*`, the marker is deleted, and the next boot gives `absent`. An update goes back to the old copy.
  A probe that does not start because of `EMFILE` or `ETXTBSY` has the same result.
- Impact: as H3, the user installs again. The window is one short `--version` run. This existed before the correction and is outside its claim.
- Fix: treat each probe without a normal exit code as "proves nothing". Keep the marker and the block.

### K4 (Minor, by reading). Two comments now say the opposite of the code

- `github-ports.ts:14` ("A late close cannot clear a failed stop") and `github-readiness.ts:217` ("Only an explicit retry may do that").
- `complete()` now starts that retry itself after a late close. A later editor can remove one of the two rules in error. Correct the comments.

### K5 (Minor). Tests

- H6 stays: the facade test at `github-setup.service.spec.ts:2373` names the install and the boot recovery, but its body covers only the sign-in.
- A temporary spec (install, Cancel gives `stop-failed`, window destroyed, new window) passed: `busy: true` with `install: null`, then a push with `busy: false` after the confirmed retry.

## Other checks

| Subject | Result |
| --- | --- |
| Listener in the constructor | It is registered last (facade `:595`), after each field that it reads. No event can occur before that |
| After shutdown | `handleFenceChange` returns first. Run: a child that ends after `terminateAll()` gives no push and no new signal |
| Window destroyed, then replaced | Run: the new window reads `busy: true` and gets one push with `false`. With no window, `emitToCurrentWindow` returns and the next `getState` sets the value |
| Push loop | None. `getState` only stores the value. `pushBusyChange` stops when both values are equal |
| Command records | The facade releases them after the last fence ends (`:2442-2448`), then compares. The stops are already confirmed, so no signal occurs |
| Wait for an event that never comes | `confirm` can wait for `closed`, but the deadline race in `stop()` ends each attempt. No new wait without a limit |
| Deadlock of answer and check | None found. Only an answer that does not decline an open question waits for the check. The check looks for an answer only at its start |
| Sign-in in `stop-failed` | Run: after the child ends alone, the state stays `stop-failed` with `busy: true` until Retry stop, and then a push gives `false`. No second signal |
| Tests without the fix | From reading, each new test for H1 to H4 fails without its fix. The H4 test would wait for its own gate and time out. I did not revert a fix |

One limit is not a finding. If the root child closes but its process group survives the 10 s limit, no event tells the host that the group ended later.
`busy` then stays true until the next read or start retries (reproduced). The claim covers only the end of the child.

## Five logic questions

1. **Silent failure:** K2, a value can stay in the log line.
2. **User action with an unexpected result:** K1 (Not now, then an offline check) and K3 (quit during the last probe).
3. **Input that gives a wrong answer:** K2.
4. **Dependency failure:** a failed kill recovers when the child ends. A probe that was killed is still read as a bad binary (K3).
5. **Missing in the requirements:** Y3 does not say what an offline check shows after a refusal.

## Verification and limits

- Temporary specs (facade with real `GhProcess` and fake children, installer harness, log filter): 16 of 16 passed in the last run.
  In the first run, my ownerless install test had a wrong setup and timed out. I corrected the test, not the source.
- Existing specs, run again under the lock: 7 suites (process, installer, facade, runner, readiness, sign-in, log filter), 137 of 137 passed. Jest ended by itself.
- No source file changed. The temporary specs are deleted.
- Not proven: real `gh`, real network, Windows, macOS and the Electron window port. Not run: `tsc` and `eslint`.

## Verdict

- Confidence: high for H1 to H3, and high for the behavior in K1 and K2.
- Reason: the two Moderate findings are closed with a real `GhProcess`. The open items are Minor, and none of them blocks the user or loses the refusal.
- K2 and K4 are small and can go into the next host change (B5c). K1 needs one decision about Y3.

Verdict: APPROVED
