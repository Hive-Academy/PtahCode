# Code Logic Review (HF4, HF5) - `TASK_2026_2596_5000`

Reviewed-Run: 9e768c2f-6deb-4e2b-ae0e-2a2c17c69a70

The run above is HF4 (Codex lane). HF5 (`openPage` and its one test) has no recorded run. The coordinator (Claude family) wrote it
and a Claude-family reviewer read it, so the HF5 part is same-family, weaker evidence.
Paths are in `<worktree>/libs/backend/cli-agent-runtime/src/lib/`. `cli-setup/index.ts` was not reviewed.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10: K2, K5 and HF5 hold; K3 has two real gaps |
| Assessment | NEEDS_REVISION |
| Blocking / Serious / Moderate / Minor | 0 / 0 / 2 / 2 |

## Open defects

### D1 (Moderate, reproduced with fakes). A binary that never gives an exit code blocks managed gh, and Install cannot repair it

- File: `github-cli/gh-installer.ts:686`, `:833`, and the pre-commit recovery `:302`.
- Condition: `gh.pending` exists (crash, quit or failed last probe), the live file is the new one, and each start of it ends with code `null`
  or does not start (for example killed by a signal, EACCES, ENOEXEC, a policy block on the name `gh`).
- Sequence: `recoverAtBoot` fails and keeps marker and block. `install` downloads and checks the staged copy, then `recoverLocked(run, false)`
  probes the old live file, throws, and never replaces it. `retryStop` has no run to retry. The next boot is the same.
- Observed: `not-found-after-install` for boot, install, install again and boot; marker and file stay. A probe that hangs to the 60 s limit also kept both.
- Effect: the user cannot install again from the app. A system `gh` still works. Before HF4, a first install was rejected and could be repeated.
- Limit: the staged copy has the same bytes and must pass under another name, so the cause is local (path or name rule, later system change).
- Fix: in the recovery that runs inside `install`, let the verified staged copy replace a live file that equals `marker.next` and gives no exit code.
  Or keep the marker only for host-caused ends (quit, ECANCELED, EMFILE, ETXTBSY).

### D2 (Moderate, by reading; not run on Windows). K3 / AD4 is not met on Windows

- File: `github-cli/gh-installer.ts:686`; kill path `platform-core/src/utils/process-tree-reaper.ts` (`taskkill /T /F`).
- Sequence: the last probe runs, the user quits, `terminateAll()` stops it with `taskkill /F`. On Windows the child then closes with exit code 1, not `null`.
- Effect: `noExitCode` is false, so the good new copy goes to `gh-rejected-*` (first install) or the old copy returns (update).
  With fakes, code 1 at the live probe gave exactly this (`absent`, marker removed).
- Why the test misses it: it uses only `code: null` and `not-started`, which is what the brief said.
- Fix: also treat a probe that the host stopped (quit or abort) as "proves nothing", independent of the exit code.

### D3 (Minor, reproduced). After a refusal, a proven `verified` is replaced by `declined`

- File: `github-cli/github-setup.service.ts:1925`, `:1988`. `declinedOperations` is never cleared.
- Sequence: Not now; the user sets Git up by hand; Check again gives `verified`; Check again while offline.
- Observed: `declined`, `verified`, `declined` during the check, `declined` after it. Before HF4 the last two were `checking` and `inconclusive`.
- Effect: the screen says the user declined, although access was proven. The next online check gives `verified` again.
  The same guard applies after `read-only` or `empty` (by reading).
- Fix: remove the id from `declinedOperations` when a check proves another state, or test the current `record.access` too.

### D4 (Minor, reproduced, same as before HF4). `+=` and `?=` keep the value

- File: `cli-setup/install-log-filter.ts:48`.
- `GH_PAT+=hunter2` gives `[removed]+=hunter2`; `GH_PAT?=hunter2` gives `[removed]?=hunter2`. These are shell append and make forms.
- Not in the K2 table and not removed by the old filter. Fix: accept `[+?]?=` as a separator.

## Checks that passed

- K1: a declined operation stays `declined` for `needs-setup`, offline API and offline Git; no question opens. `verified` is stored.
  While the check runs, a declined operation shows `declined` (no `checking`); others show `checking` as before.
- K2: all table inputs leave no value. The loop always advances (empty value, end of line, repeated names).
  Worst time of 13 repeated patterns at 4096 characters was 2.2 ms. No form was found that the old filter removed and the new one keeps.
  `GH_PAT=$(cat x)` keeps the second word of the command; that is command text and fits AB4 "one word after =".
- K3 on POSIX: `closed`/`null` and `not-started` keep live file, marker, backup and block; a wrong version still rejects.
- K5: the facade test for the ownerless `stop-failed` install exists and matches the brief; the old test name is corrected.
- HF5: the URL comes from `record.remote` or from `canonicalRepositoryTarget` on the namesake names only. `getOperation` returns nothing for
  another window, a destroyed window or a dismissed operation. Other `createCheck` states give no namesake URL.

## Tests that pass without their fix

- K2 row `GH_PAT=abc\` passes with the old filter (a control only).
- K1 row "ends with verified" passes without the fix (a control). K5 covers behavior that was already correct (the report says so).
- HF5 test: the namesake case needs the fix. It mocks `getOperation`, so it does not prove that the real runner record holds the repository
  (by reading it does). It has no other-window or dismissed case.

## Five logic questions

1. Silent failure: D4 (value stays in a log line). D2 (a good copy is rejected after a quit).
2. User action: D2 (quit), D3 (Check again offline after a manual setup).
3. Input with a wrong result: D4.
4. Dependency failure: D1 (binary that cannot run).
5. Missing in requirements: how the user repairs a kept marker (D1); what an offline check shows after `verified` following a refusal (D3).

## Data flow (K3)

install -> staged probe (OK) -> recovery without publish (D1 stops here on a later try) -> marker -> backup -> rename -> last probe
(D2: Windows quit) -> publish.

## Verification and limits

- Specs run under the lock: log filter, installer, facade: 3 suites, 98 of 98 passed.
- Temporary specs `zz-review-*` in `github-cli/` (D1, D3, D4, timing, exit code 1): run and then deleted.
- Not run: `tsc`, `eslint`, real `gh`, Windows, macOS, real `GhProcess` for D1 and D2. No fix was reverted, so "fails without its fix" is by reading.
- No source file changed. A `zz-review` file of another reviewer in `libs/frontend/onboarding` was left as it is.
- Confidence: high for D1, D3, D4; medium for D2.

Verdict: REVISE
