# TASK_2026_2443_4054 · G5a

Implemented D-12 and D-13 for standalone agy. Omitted and explicit `antigravity-cli` launches use CLI sign-in with zero key reads. Only an explicit `gemini-api` launch uses the host revision and `forLaunch` to provide the child key. It skips CLI quota prewarming and fails closed on unavailable credentials. No migration.

## Changed files

- `libs/shared/src/lib/types/agent-process.types.ts` — Added optional `nativeConnectionId` using the shared `GeminiConnectionId` type to spawn, process, summary and history data.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts` — Carried the selection on `CliCommandOptions` and the resolved connection on `SdkHandle`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts` — Validated the connection and rejected credential overrides. Bound ACP authentication to the selection and stripped inherited keys from version and model probes.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts` — Rewrote the stored-key case in place and retained the positive API assertion. Covered inherited keys, probes, invalid inputs, missing and unreadable credentials, authentication, logs and output.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts` — Kept a single agy adapter and supplied the registered `NativeApiKeyAccess` service.

## Final focused checks

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts` — exit 0, 1 suite passed, 67/67 tests passed, 0 snapshots, 4.238 s. Node emitted an ES module warning while loading the Jest config.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx eslint libs/shared/src/lib/types/agent-process.types.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts` — exit 0, no diagnostics.

## Coordinator handoff

No G5a blockers. G5b and the producer lanes need to forward `nativeConnectionId`, retain the original binding on resume, reject changed or unsupported selections, and use the resolved connection for owner and billing attribution. The adapter has no historical binding to compare on its own. Manager, resume, MCP and quota files were outside this write set. Verification used the fake ACP transport and sentinel values. No live account or billing checks were performed.
