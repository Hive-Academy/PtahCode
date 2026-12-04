# CR2-A review fixes

## D1 — Fixed

- Evidence before the fix. `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1430` passed the advertised mode control to `writeConfig`. The non-model reply replaced `advertisedConfig` at lines 1223–1227. The notification path at lines 752–757 also called `noteModelUpdate`. Without that call on the reply path, the receipt check at lines 2205–2209 kept returning the earlier model.
- Changed `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:603` and `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1229`. An authoritative non-model reply can update the reported model for an existing strict receipt, including a provisional model from a notification while its write is pending. A reply without a model preserves the last model report. A non-model reply cannot create or acknowledge the receipt for a pending model write. The matching model-write response can still establish its own receipt at `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1232`.
- Added regression coverage at `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts:576` and `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts:602`. The cases cover a conflicting model in a mode reply for strict and ordinary sessions, a mode reply that omits the model, and a mode reply arriving before an echo-only model write finishes.

## D4 — Fixed

- Evidence before the fix. `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts:474` confirmed the model once. The callback at line 497 dispatched both attempts, and `libs/backend/cli-agent-runtime/src/lib/background-run/background-json.ts:83` called it again for an invalid initial response.
- Changed `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts:495`. Each pinned prompt checks the live receipt against the attributed model immediately before dispatch. A mismatch records `model-unavailable / model-unconfirmed` on the owner so correction keeps the failure classification. Comparing with the attributed model preserves Antigravity base-only confirmation and the guard applies only to runs with a requested model.
- Added the regression at `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts:288`. The fake agent sends a model fallback and invalid JSON during the first prompt. The run fails at the turn stage and the agent receives exactly one prompt.

## Focused checks

- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` exited 1 because PowerShell blocks the `npx.ps1` launcher. The commands below use the Windows `npx.cmd` launcher.
- `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` reproduced D1 before the fix (1 failed, 50 passed). After the fix, 51 passed.
- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts` reproduced D4 before the fix (1 failed, 40 passed). After the fix, 41 passed.
- `npx.cmd eslint libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts` exited 0 with no errors and one existing `max-lines` warning in `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`.
- `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` passed.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` passed.

Both Jest commands printed a Node warning while loading the TypeScript Jest config and completed their suites. Checks used fake ACP agents. Live vendor behavior and end-to-end chat and lane sessions were outside this verification. The paired ordinary-session regression covers the shared ACP control path.
