# C5c · TASK_2026_2443_4054 · #1732

## Outcome

Codex API discovery exposes a known entry with snapshot.owner from ownerForCodexApiHome() and a separate entry.spendOwnerKey from codexApiSpendOwnerKey(). It reads spend once per displayed home after merging selection, detection, session links, requested keys and evidence. A foreign home key never selects the local ledger. Detection lists both Codex entries. ChatGPT plan discovery requires subscription billing. Failed and unknown probes leave the plan unavailable.

Host-confirmed sdkHandle.providerId reaches LaneOwnerResolver through trackSdkHandle for both spawn paths. AgentProcessInfo.nativeConnectionId remains Gemini-only as declared in shared types. Codex uses the existing providerId field. No spawn arguments, MCP descriptions, credentials or migrations changed. API lanes skip plan reads, remembered sign-in owners and plan evidence on exit. The rollout collector retains raw codex, native thread identity, event keys and revisions. Sentinel tests cover probe errors and extra transcript fields.

## Changed files

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` (approved caller extension)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` (approved caller extension)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts` (approved caller extension)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts` (approved caller extension)
- `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-plan-limits.spec.ts` (approved mock additions only)

## Focused checks

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-plan-limits.spec.ts` — exit 0, 5 suites, 519/519 passed. Node emitted a module-loading warning for jest.config.ts.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-plan-limits.spec.ts` — exit 0, 0 errors and 4 warnings. Agent process manager has no-explicit-any, max-lines and no-empty-function warnings. Discovery has a max-lines warning.

Earlier focused runs caught a stale timeout expectation and two incomplete resolver mocks. All were corrected in the authorized write set.

## Coordinator handoff

C5d should match the explicit codex-api known entry by snapshot.owner.key for the normalized home, or compare entry.spendOwnerKey to codexApiSpendOwnerKey(home) after checking the provider. The legacy address alone may coincide with an unknown ChatGPT home. Discovery uses the default host home. This lane did not exercise live accounts, Electron, SQL ingestion or the cross-batch snapshot integration. No pending C5c changes.
