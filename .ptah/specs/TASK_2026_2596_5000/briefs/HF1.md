# HF1: fix round for the host review, installer and log filter

Read first, all binding: briefs/common.md, decisions.md (newest entry wins, rulings X1-X6), code-logic-review-host.md (file, sequence, impact and proposed fix of each
finding), and the sections of implementation-plan.md that the finding names.

Fix S5 (ruling X1), S6, M5 and minor 5.

Write set, nothing else: in libs/backend/cli-agent-runtime/src/lib/: github-cli/gh-installer.ts and .spec.ts, cli-setup/install-log-filter.ts and .spec.ts;
and reports/HF1.md. Another lane reads the sibling files in github-cli/: do not edit them.

- S5: simulate the write error (for example ENOSPC from the copy) and prove: the old live gh still works, the marker and this run's partial backup are gone, a
  later install and a boot recovery succeed. Also prove a power loss state: partial backup, marker, live file equal to `marker.prior`.
- S6: cover GH_TOKEN, GH_ENTERPRISE_TOKEN, GITHUB_TOKEN and GITHUB_ENTERPRISE_TOKEN with `=` and `:`, also split across two chunks. Known token shapes stay removed.
  Normal installer lines must not change. Build synthetic values from parts.
- M5: after a rename that fails, the old gh stays usable in the resolver and on PATH in the same app run.
- Minor 5: `tar` gets a fixed PATH (/usr/bin:/bin on POSIX; the System32 folder on Windows). The probe of gh keeps its environment.

For each finding add a test that fails without the fix. Change an existing test only when it asserts the defect.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF1-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <gh-installer.spec, install-log-filter.spec, cli-install-runner.spec>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, `npx eslint <changed files>`.
Report: reports/HF1.md, maximum 60 lines: one row for each finding (fix, test name), check results with counts, open points.
