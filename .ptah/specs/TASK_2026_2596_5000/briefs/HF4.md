# HF4: open minor host findings

Read first, all binding: briefs/common.md, then decisions.md (newest entry wins), then implementation-plan.md: your batch in section 11, "Rules for
each brief" at the start of section 11, the path short forms in section 1, and the sections named here. Files named here are relative to
.ptah/specs/TASK_2026_2596_5000/ unless they start with libs/ or apps/.

Write set, in `libs/backend/cli-agent-runtime/src/lib/`: `cli-setup/install-log-filter.ts`, `github-cli/gh-installer.ts`, `github-cli/github-setup.service.ts`, each + spec.
Read: code-logic-review-host-correction.md (K1 to K5) and rulings AB1 to AB6 and AD1 to AD5 at the end of decisions.md.

- K1: for a declined operation the visible state stays `declined`, also when a check ends as `inconclusive`. States that prove something else (for example `ready`) stay.
- K2: remove each value in the K2 table. When the end of a value is not sure, remove the rest of the line. Keep the present expectations of the spec,
  and keep the bounded run time (test with about 4090 characters).
- K3: a probe without a normal exit code (`closed` with `null`, or not started) proves nothing: keep the live file, the marker and the block. A normal exit with a
  wrong version still rejects the copy. The next boot recovery must finish the work.
- K5 and H6: a facade test for an install that ends as `stop-failed`, with the window destroyed and replaced: `busy: true` with `install: null`, then a push
  with `busy: false` after the confirmed retry. Correct the name of the test at `github-setup.service.spec.ts:2373` if its body covers only the sign-in.

Each new test must fail without its fix. No other behavior changes.
Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF4-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <your specs>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, the same with `tsconfig.spec.json`, `npx eslint <your files>`.
Report: reports/HF4.md, maximum 80 lines (write it early as a skeleton).
