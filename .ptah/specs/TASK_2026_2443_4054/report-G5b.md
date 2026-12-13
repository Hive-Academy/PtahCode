# G5b · TASK_2026_2443_4054 · #1732

Implemented the agy binding across spawn, resume, persistence and restore. Bare agy and explicit `antigravity-cli` use sign-in. Only `gemini-api` selects the saved key path. New sign-in references omit the optional field. The manager checks the session even when a model is supplied, keeps the binding across the resume gate, rejects changes, and refuses an API resume with no matching session record. No migration.

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` — Validates the selection, checks the returned handle, records the binding and restores it. Rejects native Ptah CLI handles.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts` — Preserves the binding for cold and explicit resumes. Checks for overrides before spreading input.
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts` — Excludes all four native ids from generic provider choices, profile, test, creation, update and spawn. Stored configurations remain visible with an explanation.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` — Covers launch, malicious inputs, mismatched handles, injected providers and reloading a session using a new SessionMetadataStore over the same test storage.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.spec.ts` — Covers changed and inherited inputs, cold and explicit resume with a model.
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.spec.ts` — New test suite for provider exclusions, credential isolation and settings overrides.
- `libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts` — Persists the connection on the CLI reference.
- `libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts` — Checks API and sign-in reference shapes.

The coordinator authorized both wiring files in message `b492a151-6c04-4855-9101-e6219f981d10`. No changes to the parallel lanes or G5a adapter. No commit or push.

## Final focused checks

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.spec.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-spawn-model.spec.ts` — exit 0, 6/6 suites and 572/572 tests passed, 0 snapshots, 5.934 s. Node emitted an ES module warning while loading the Jest configuration.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.spec.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts` — exit 0, 0 errors and 6 warnings.

ESLint reported max-lines in agent-process-manager.service.ts (908), ptah-cli-registry.ts (916) and agent-events.ts (910), an explicit any (841) and empty function (3936) in the manager, and unused addCliSession in agent-events.spec.ts (811).

## Open issues and scope

No G5b blockers. D-35 assigns launch-bound quota ownership to G7c. The existing owner lookups still use CLI and model. Verification used sentinel values, fake ACP transport, and test storage. No live account, Electron UI or billing checks ran. No skill was required by the brief.
