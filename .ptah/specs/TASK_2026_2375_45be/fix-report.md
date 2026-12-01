# Worker autopilot review fixes

- **Blocking** — `libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts:855` uses the existing worker and token fixtures to verify startup and authenticated `session.start` under persisted `yolo` and `auto-edit`. At line 875, a live worker switches to `yolo` before the authenticated client starts a session and continues the fixture session `sess-old`. Both RPCs return success and reach the corresponding engine methods.
- **Serious** — `libs/backend/worker-host/src/lib/commands/serve.spec.ts:182` checks the recorded transport methods for the absence of `config:autopilot-get` at startup. The authenticated turn coverage is in `serve-sessions.spec.ts`.
- **Moderate** — `libs/backend/worker-host/docs/worker.md:63` documents the worker's 60-second permission deadline, earlier engine deadlines, and denial of unanswered requests. The cap is `REMOTE_PERMISSION_TIMEOUT_MS = 60_000` in `libs/backend/worker-runtime/src/lib/pending-permissions.ts:30`.
- **Minor** — Prettier aligned the command table in `libs/backend/worker-host/docs/worker.md:36`.

## Verification

| Command | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts libs/backend/worker-host/src/lib/commands/serve.spec.ts` | Pass, 24 tests across 2 suites | `.ptah/tmp/fix-jest.log` |
| `npx eslint libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts libs/backend/worker-host/src/lib/commands/serve.spec.ts` | Pass, exit 0 with no output | `.ptah/tmp/fix-eslint.log` |
| `npx prettier --write libs/backend/worker-host/docs/worker.md` | Pass | `.ptah/tmp/fix-prettier.log` |

Jest emitted nonfatal configuration and mocked-engine warnings. The focused run reported no skipped tests.
