# Code Logic Review, round 2 (HF4 after HF4-F, HF5, B15-1F) - `TASK_2026_2596_5000`

Reviewed-Run: subagent:ac735e3b54d499951

Reviewer family: Claude. If the author run is also Claude, this is same-family, weaker evidence. The final review of AB6 stays needed.
Backend paths are in `libs/backend/cli-agent-runtime/src/lib/`, frontend paths in `libs/frontend/onboarding/src/lib/ready/`.

Open: Blocking 0, Serious 0, Moderate 0, Minor 2.

## Open defects

### R1 (Minor, new with AI4, reproduced). A URL with an empty query name now keeps its query
- File: `cli-setup/install-log-filter.ts:59-64`, called at `:76`, before the URL query rule at `:78`.
- Sequence: a URL path ends with a word that contains `token`, `secret`, `password`, `pwd` or `key`, and its query starts with `=`.
  The rewrite changes `?=` to `=`, so the URL rule finds no `?`.
- Observed: `https://h.example/tokens?=hunter2` gives `https://h.example/tokens=hunter2`;
  `https://h.example/token?=x&sig=hunter2` gives `https://h.example/token=[removed]&sig=hunter2`.
  A path without such a word (`/a?=hunter2`) still gives `/a?[removed]`. Without the rewrite, the URL rule removes the query (by reading).
- Effect: a value that was removed before can stay in the install log. This URL form is rare, thus Minor.
- Fix: run the URL query rule before `normalizeSecretAssignments`. Add the first two URLs to the spec.

### R2 (Minor, not new, reproduced). `authorization` is not in the `+=` / `?=` rewrite
- File: `cli-setup/install-log-filter.ts:61`.
- Sequence: `AUTHORIZATION+=Basic hunter2` and `Authorization ?= hunter2` stay unchanged. With `=` the value is removed.
- Effect: AI4 ("the same forms as after `=`") is not complete for one name that the shared redactor knows. `proxy-authorization` is the same.
- Fix: add `authorization` to the name list of the rewrite, and one row to the spec.
- Same cause, no action needed: a name with more than 64 characters after `token` also keeps the value.

## Earlier findings

| Finding | State | Evidence |
| --- | --- | --- |
| D1 / AI1 | Fixed | `gh-installer.ts:868-901`. Only for `marker.next`, no exit code, no host stop, confirmed stop, no user abort. Tests: 6 repair cases (first install and update), wrong version, second failure, foreign hash, cancel, unconfirmed stop |
| D2 / AI2 | Fixed | `gh-process.ts:228`, `gh-installer.ts:710-721`. Tests use the real `GhProcess` with code 1 after `terminateAll`, then a boot recovery to `pinned`; control case without a stop rejects |
| D3 / AI3 | Fixed | `github-setup.service.ts:2000-2003`. The test ends with `inconclusive`; without the delete it gives `declined` |
| D4 / AI4 | Fixed for the reported names | `install-log-filter.ts:47`, `:59-64`. Rest: R1, R2 |
| S6 / AH2 (HF5) | Holds | `github-setup.service.ts:1130-1150`. The address is only opened; `record.remote` stays empty, so it is no proof of ownership |
| m4 / AJ4 | Fixed | `ready-cli-tools.component.ts:39-41`; the spec asserts role, text and no `aria-busy` |
| m5 / AJ4 | Fixed | Guard spec uses the real `AppStateManager`. Superseded request (`/other`, `?area=cli`), equal but newer request, not-connected host; the query test has a correct name |

## Points of the task, checked

- Checks before the rename: directories, marker content and identity, backup, staged copy and live file are checked in the same turn as `renameSync`
  (`commit`, no `await` between). An unchanged `ctime` and size replaces a new hash, as before HF4-F.
- Crash between two steps of the replacement: before the rename, the state is the old pending state. After it, live equals `marker.next`, and marker and
  backup still exist. Between the two final `unlink` calls the backup is gone and the marker stays; the next recovery ends as `pinned`.
- Failed rename (`EPERM`, `EACCES`, `EBUSY`): retried for 2 s, then a recovery without a staged copy. No loop; marker and backup stay.
- Abort: before the commit nothing is replaced and the result is `cancelled`. After the commit starts, the installation finishes, as in the normal path.
- Another release staged: the pending file goes to quarantine, or the backup returns. Then the normal install starts with a new marker.
- `hostStopped` order: set in the turn of the stop, only while neither `exit` nor an exit code was seen. The own `stop()` after a normal end and the stop
  from `complete` come after the exit, so they do not set it. If the program exits by itself but the event is late, the flag is set: the file is kept (safe side).
- A bad binary is still rejected: wrong version, no version text, or an error code without a stop. Probe: 150 real starts of a program that ends with code 1
  gave code 1 without the flag each time.
- Refusal: `needs-setup` and `inconclusive` after "Not now" stay `declined` with a closed question, also when a check was already running. The question can open
  again only after `verified`, `read-only` or `empty`, and then a new `needs-setup`. AI3 names these three states.

## Limits

- Specs run under the lock: 4 backend specs (140 tests) and 2 frontend specs (25 tests), all passed. One temporary probe spec was run and deleted.
- The probe compared 26 names and 13 value forms, `=` against `+=` and `?=`. Values that `=` also keeps (the shared redactor) were not counted as defects.
- "Fails without its fix" is by reading; no fix was removed. `tsc`, `ngc` and `eslint` were not run again.
- Not run: Windows, macOS, a real `gh`, the off-thread spawner, a screen reader.
- Known and in the report: if the restored earlier version also gives no exit code after another release was staged, managed gh stays blocked until that
  version starts. AI1 forbids the replacement of a file with another hash, so this is not counted as a defect.

Verdict: APPROVED
