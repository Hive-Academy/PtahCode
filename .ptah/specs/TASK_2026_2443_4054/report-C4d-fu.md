# C4d follow-up • TASK_2026_2443_4054 • D-74

Both harnesses supplied the family label `codex` and omitted the account probe and live billing mode. The 11 reported failures were resolved with fixture changes alone.

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-activation.spec.ts` now uses `openai-codex` with a signed-in `chatgpt` probe and live subscription billing, matching the existing manager binding.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-parity.spec.ts` now uses `codex-api` with a signed-in `apiKey` probe and live API billing. The suite checks the returned provider ID and verifies that a missing probe prevents runtime open and identity persistence even when the credential double reports fresh.

## Focused checks

All three ran sequentially and exited 0.

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-activation.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-parity.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts` — 4 suites passed, 183 tests passed, 0 snapshots, 25.504 s. Node emitted the ES module loading warning for jest.config.ts.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-activation.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/codex-lane-parity.spec.ts` — 0 errors and 0 warnings.

## Handoff

No new production gap surfaced in these suites. C4c retains host projection and admission. Production files and adapter safeguards are unchanged. No credentials, live accounts, commits or pushes were used. The follow-up required no CLI skills.
