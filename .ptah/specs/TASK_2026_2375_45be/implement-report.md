# Worker autopilot implementation

`ptah-worker serve` starts and dispatches remote turns without reading persisted autopilot as a precondition. The engine applies the machine's saved autopilot policy to remote turns as it does to local turns. The explicit `--auto-approve` and `PTAH_AUTO_APPROVE=true` refusals remain in force.

## Files changed

- `libs/backend/worker-runtime/src/lib/pending-permissions.ts` removed the persisted-autopilot guard and its level set.
- `libs/backend/worker-runtime/src/lib/pending-permissions.spec.ts` removed the tests for the deleted guard and retained explicit auto-approve refusal coverage.
- `libs/backend/worker-host/src/lib/commands/serve.ts` removed the startup and per-turn persisted-autopilot checks.
- `libs/backend/worker-host/src/lib/commands/serve.spec.ts` updated the loopback startup test to emulate enabled `yolo` settings.
- `libs/backend/worker-host/docs/worker.md` documented the machine's persisted autopilot policy for remote turns.
- `.ptah/specs/TASK_2026_2375_45be/implement-report.md` records implementation and verification.

## Callers

The pre-edit search of `libs/` and `apps/` found no callers outside the write set. The post-edit search found no remaining references to either deleted guard. The worker-runtime index already uses a wildcard export.

## Decisions

- Reused the loopback startup cases for the `yolo` regression because they already exercise the normal serve entry point and listening socket. A separate authenticated `session.start` test would require additional workspace, token, and engine fixtures. That optional case was omitted. The fixture change is reversible.

## Verification

The focused CLI commands ran sequentially under the repository verification lock. Their logs are in `.ptah/tmp/`.

| Command | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/worker-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-runtime/src/lib/pending-permissions.spec.ts` | Pass, 11 tests | `worker-runtime-jest.log` |
| `npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/commands/serve.spec.ts` | Pass, 5 tests | `worker-host-jest.log` |
| `npx tsc --noEmit --project libs/backend/worker-host/tsconfig.lib.json` | Pass | `worker-host-tsc.log` |
| `npx tsc --noEmit --project libs/backend/worker-runtime/tsconfig.lib.json` | Pass | `worker-runtime-tsc.log` |
| `npx eslint libs/backend/worker-runtime/src/lib/pending-permissions.ts libs/backend/worker-runtime/src/lib/pending-permissions.spec.ts libs/backend/worker-host/src/lib/commands/serve.ts libs/backend/worker-host/src/lib/commands/serve.spec.ts` | Pass with a skipped rule | `worker-autopilot-eslint.log` |

Both Jest suites emitted a Node warning about loading the TypeScript Jest config. The worker-host suite also emitted nonfatal file-settings migration warnings from the mocked engine. ESLint skipped `@nx/enforce-module-boundaries` because no cached Nx project graph was available. Ptah diagnostics exceeded its 1 GB memory limit. Both focused `tsc` commands completed successfully.
