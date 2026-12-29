# HF3a: second host fix round, installer and log filter

Read first, all binding: briefs/common.md, decisions.md (newest entry wins, rulings X1, X3 and Y1-Y7), code-logic-review-host-round2.md (N6, N8, N12: file, sequence, fix)
and implementation-plan.md section 4 for the installer (gh.pending marker, recovery, blocks).

Write set, nothing else: in libs/backend/cli-agent-runtime/src/lib/ the files github-cli/gh-installer.ts, github-cli/gh-installer.spec.ts,
cli-setup/install-log-filter.ts, cli-setup/install-log-filter.spec.ts; and reports/HF3a.md. Lane HF3b edits the other files of github-cli at the same time.
The public methods and result types of GhInstaller stay as they are: HF3b uses them.

- N6 (Y4): after a confirmed `retryStop()`, run the recovery before the method returns `true` and before the slot is free. The working old copy must be available again. Also
  correct for the retained stop of a boot recovery. If the recovery has an unconfirmed stop, keep it and return `false`; the next retry continues. No recursion without end and no
  deadlock on the exclusive lease. Test: the last `setManagedBlocked` value is `false`; and an uncertain file state still ends with `true` blocked.
- N8: when the write of the marker fails (`open`, `write`, `fsync`), remove the marker by the identity of this run. An error before the live file changes must not leave the old
  copy blocked and must not leave a `gh.pending` that blocks the next install or boot. A marker of another run stays (X1). Test `ENOSPC` at `open`, at the marker write and at `fsync`,
  each followed by a second install.
- N12: when a `gh..._` name is followed by `=` or `:`, remove the value too (quoted and unquoted). Keep the four present names readable as the present tests expect.
  Paths, versions and usual text stay readable.

For each finding add a test that fails without the fix and follows the sequence of the review.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF3a-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <the two specs>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`,
`npx eslint <changed files>`. Type errors in files of HF3b are not yours: name them in the report.
Report: reports/HF3a.md, maximum 60 lines: one row for each finding (fix, test name), check results with counts, open points.
