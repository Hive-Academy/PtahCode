# HF1 report

Changed only `github-cli/gh-installer.ts`, its spec, `cli-setup/install-log-filter.ts`, and its spec under `libs/backend/cli-agent-runtime/src/lib/`.

| Finding | Fix and proof |
| --- | --- |
| S5 | Remove this run's backup by identity and marker after copy failure; quarantine a mismatched backup only when live matches prior. Tests: `removes its partial backup after a copy write error and permits retry and boot recovery`, `quarantines a %j backup after power loss when live matches prior`, `blocks a partial backup when live does not match the prior hash`. |
| S6 | Redact structured values before token shapes, preserving GitHub variable names. Test: `redacts %s values with either separator across chunks`; existing token-shape and normal-line tests also pass. |
| M5 | Recover and publish the verified old executable after failed rename. Test: `republishes the old binary after a sharing violation` exercises the resolver and PATH. |
| Minor 5 | Give tar a fixed system PATH while leaving the gh probe environment intact. Test: `uses a fixed tar PATH while retaining the gh probe environment`. |

Checks, each under `node scripts/verify.mjs --exec --task <name> --`:

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.spec.ts`: 3 suites, 82 tests passed.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`: passed, 0 errors.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.ts libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.spec.ts`: passed, 0 errors and 1 max-lines warning in gh-installer.ts (741 lines; limit 700).

Open points: Windows System32 PATH behavior was implemented but not exercised on Windows in this Linux run. No real gh, installer, or download was run. No required host skills were missing.
