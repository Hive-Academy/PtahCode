# L4 Codex API lane

Implemented the L4 registry, restore projection, family, adapter contract, detection registration and MCP rule. Used the local typescript-advanced-types skill. No Claude behavior changed.

## Changed files

- `libs/shared/src/lib/types/agent-process.types.ts`
- `libs/shared/src/lib/utils/lane-family.ts`
- `libs/shared/src/lib/providers/native-session-restore.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-mcp-token-rule.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
- `libs/shared/src/lib/types/provider-account-binding.spec.ts`
- `libs/shared/src/lib/utils/lane-family.spec.ts`
- `libs/shared/src/lib/providers/native-session-restore.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-mcp-token-rule.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts`

## API and integration

No new top-level exports. SYSTEM_CLI_TYPES appends codex-api, extending SystemCliType and CliType. Both Codex lanes group under codex and receive privileged MCP.

- NativeSessionRestoreInput accepts optional cli. When supplied, a successful Codex projection returns the original cli and billingMode alongside identity, writeBinding and credentialKind. The API lane supplies api-key evidence. Contradictory subscription evidence fails. Existing calls without cli retain their output.
- L6/L7 must compare the original cli with identity.providerId before resume. In particular, cli codex with projected provider codex-api remains distinguishable for historical spend and must be refused for resume. Check apiTransport env-key separately. The projection preserves the original writeBinding and does not authorize resume.
- CodexAdapterFactory.create() stays unchanged. Optional createApi() must return a separate adapter named codex-api. Missing, misnamed or throwing factories leave that lane unavailable. The detector delegates binary detection to each registered adapter. Per the explicit L4 brief, saved-key admission belongs at spawn despite plan F line 125. Coordinate with L7 on this distinction.

## Downstream compiler handoff

L6 confirmed TS2366 in `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:133` at translateLaneSpawnPolicy, switch at 136 missing codex-api. The translation type at 48 also needs widening. The owner switch at limits/lane-owner.resolver.ts:144 and effort mapper at lane-spawn-policy.ts:491 have defaults, so need behavioral review even without errors.

L5 expected missing codex-api properties from source inspection, pending L5 changes. These projects were outside the requested type check.

- `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:101` result typed as CliModels (Record at 15)
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.ts:28` FIXED_NOTES
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts:57` CLI_INSTALL_GUIDES
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts:239` SYSTEM_CLIS
- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.ts:17` CLI_PROVIDER_MARK_IDS
- `libs/frontend/tasks-ui/src/lib/services/task-agent-discovery.service.ts:19` CLI_DISPLAY_NAMES

## Focused checks

- Shared Jest passed 62 tests in 3 suites.
- Runtime Jest initially compiled zero tests due to L6 TS2366. Repeated the same paths with an in-memory ts-jest transform excluding diagnostics for **/lane-spawn-policy.ts only. All 48 tests in 2 suites passed. No config files changed.
- Shared spec tsc --noEmit passed.
- ESLint exited 0 for all 11 TypeScript files. The Nx module-boundary rule skipped because the project graph was uncached.
- Unverified here are live binaries, host composition, spawn credentials, actual transport enforcement and the downstream projects. Detection tests use mocked binary probes.
- Ptah diagnostics found no errors in the 11 requested files and only the L6 TS2366 in sibling files (Jest line 133, Ptah line 132). No additional L7 compiler error surfaced.
