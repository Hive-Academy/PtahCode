# HF4-F report: fixes AI1 to AI4

Status: DONE. Nothing committed. Paths are in `libs/backend/cli-agent-runtime/src/lib/`.

## Files changed

- `github-cli/gh-installer.ts` + spec: AI1, AI2. The rename loop moved unchanged into `commit()`, which `install` and the recovery both use.
- `github-cli/gh-process.ts` + spec, `github-cli/github-ports.ts`: AI2, one additive field.
- `github-cli/github-setup.service.ts` + spec: AI3.
- `cli-setup/install-log-filter.ts` + spec: AI4.

Why ports and process changed: only `GhProcess` sees a quit. `end` now has the optional `hostStopped: true` when a stop was requested before the child
exited. The stop that `command` makes after a normal end comes too late to set it. A quit between exit and close also does not set it.

## Behavior

- AI1: `install` passes the staged copy to the recovery. If the live file equals `marker.next` and its probe gives no exit code, the staged copy
  replaces it. Marker and backup stay until the last probe passes. `recoverAtBoot` and `retryStop` pass no staged copy, so they keep all as before.
- AI2: a host stop, or a start that the host refused (`ECANCELED`), keeps live file, marker, backup and block, also in the recovery inside `install`.
  The installer's own 60 s limit counts as "no exit code", with each exit code. It can no longer reject a copy because of the order of events.
- AI3: `verified`, `read-only` and `empty` remove the ID. `foreign-helper` does not, because the ruling does not name it.
- AI4: `+=` and `?=` are separators for `gh` names. `GH_TOKEN`, `NPM_TOKEN`, `password` and similar names go through the shared redactor, which knows
  only `=` and `:`. The filter thus rewrites these two forms to `=` first, and the log shows `GH_TOKEN=[removed]`.

## Proof: each fix removed alone, then restored (checksums equal)

| Removed | Failing tests |
| --- | --- |
| AI1 replacement | "keeps marker and file at boot, then install repairs it" (6: first install and update; null code, start failure, time limit), "installs another release over the pending one" (2), "restores the earlier state when the replacement reports a wrong version" (2) |
| AI1 in-place commit (marker and backup kept) | the same 6, and "keeps the backup and marker when the replacement also gives no exit code" |
| AI1 user abort check | "does not replace the file after the user cancels" |
| AI2 flag in `GhProcess`, or its use in the installer | "keeps the new copy when a quit stops its last probe" (first install, update; ends as `pinned` at boot), "does not replace the live file when a quit stops the recovery inside install" |
| AI2 order (each stop sets the flag) | `gh-process.spec`: "marks an end only when the host asked for the stop before the exit" (linux, win32) |
| AI3 | "ends a refusal when a check proves verified / read-only / empty, but not when it proves nothing" (3) |
| AI4 separator, or the shared-name rewrite | "removes values after the += / ?= separator in the same forms as after =" (2), and the bounded-time test |

Controls that pass with and without the fixes: "rejects the new copy when it ends with code 1 by itself" (first install, update), "never replaces a
live file with a hash that the marker does not name", "ends as stop-failed without a replacement when the stop is not confirmed".
The AI2 tests use the real `GhProcess` with a fake spawner whose tree kill ends the child with code 1.

## Checks (each through the machine lock, last run on the final files)

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <4 specs>`: 4 suites, 140 of 140 passed.
- `npx tsc --noEmit --project` with `tsconfig.lib.json` and `tsconfig.spec.json`: 0 errors each.
- `npx eslint <9 files>`: 0 errors, 2 `max-lines` warnings (`gh-installer.ts` 902, `github-setup.service.ts` 2423; both were over 700 before).

## Decisions and deviations

- Staged copy with another hash than `marker.next` (the app was updated in between): a direct replacement would leave a live file that the marker does not
  name after a crash. The recovery thus uses its existing rejection path (quarantine, or restore of the backup), and the normal install follows.
  Reversible: one condition.
- A broken output stream without a normal end now also counts as "no exit code". Before, it rejected the copy.
- One existing assertion in `gh-process.spec.ts` now expects `hostStopped: true`: that test stops the child through `terminateAll`.

## Open risks

- Not run on Windows or macOS, and not with a real `gh`.
- If the cause also blocks the new copy at the live path, `install` still fails and keeps marker and backup. The next boot or install tries again.
- If another release is staged and the restored earlier version also gives no exit code, managed gh stays blocked until that version starts again.
