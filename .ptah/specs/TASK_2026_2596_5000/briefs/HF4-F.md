# HF4-F: fixes of the HF4 review (AI1 to AI4)

Read first, all binding: briefs/common.md, decisions.md (rulings AB1 to AB6, AD1 to AD5, AI1 to AI5; newest entry wins), code-logic-review-hf4.md (D1 to D4 have
line and sequence). Files named here are relative to .ptah/specs/TASK_2026_2596_5000/ unless they start with libs/.
Required Skills: none.

Write set, in `libs/backend/cli-agent-runtime/src/lib/`: `cli-setup/install-log-filter.ts`, `github-cli/gh-installer.ts`, `github-cli/github-setup.service.ts`, each + spec.
Only if AI2 needs it: `github-cli/github-ports.ts` and `github-cli/gh-process.ts` + spec, with a small additive member. Say why in the report.

- AI1: in the recovery that runs inside `install`, the verified staged copy replaces a live file that equals `marker.next` and gives no exit code. This includes a probe that
  does not start, and one that reaches the 60 s limit when its stop is confirmed. `recoverAtBoot` and `retryStop` keep marker and block, as now. Never replace a file with
  another hash. A valid backup of the earlier version stays usable until the new copy passes its last probe. An unconfirmed stop still ends as `stop-failed`.
- AI2: a probe that the host stopped (quit through `terminateAll`, or an abort) proves nothing, whatever its exit code is. On Windows `taskkill /F` gives code 1. Keep live
  file, marker, backup and block; the next boot recovery finishes the work. A normal exit with an error code or a wrong version, without a host stop, still rejects the copy.
  Watch the order: `command` calls `stop()` itself after each normal end, so "stop was called" alone is not the condition.
- AI3: a check that proves another state (`verified`, `read-only`, `empty`) removes the ID from `declinedOperations`. A later offline check then gives `inconclusive`, not
  `declined`. A check that proves nothing keeps `declined` (K1).
- AI4: the log filter accepts `+=` and `?=` as separators, and removes the value in the same forms as after `=`. Keep the bounded run time.

Tests: each point has a test that fails without its fix. Remove each fix alone and name the failing test in the report. For AI1: first install and update, with a null code and
with a start failure, then a successful install. For AI2: code 1 after `terminateAll`, first install and update, then a boot recovery that ends as `pinned`; and the control
case code 1 without a host stop. No other behavior changes.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF4F-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <your specs>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, the same with `tsconfig.spec.json`, `npx eslint <your files>`.
Report: reports/HF4-F.md, maximum 80 lines (skeleton early).
