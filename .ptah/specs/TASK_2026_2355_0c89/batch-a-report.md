# Batch A report

## Fix

The Codex adapter forwards the original spawn working directory as `mcpWorkspaceRoot`.
Both Codex Ptah MCP URL builders use that exact root and fall back to `workingDirectory` when it is absent.
The canonical path remains the Codex cwd and the path for WRITE_DAC and user MCP discovery.
The profile requires a lane token before attaching the Ptah server.

## Files changed

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.spec.ts`

## Verification

PowerShell blocked `npx.ps1` before the checks started. The same commands were restarted through `cmd.exe`.

```text
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-profile.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-config.builder.ts
```

- Jest passed with 2 suites and 92 tests passing, 0 failing. Node emitted a Jest config module-format warning.
- TypeScript passed with 0 errors. The scoped Ptah diagnostics request timed out after 45 seconds, so the direct `tsc` result supplies the compiler check.
- ESLint exited 0 with 0 errors and 1 `max-lines` warning on the Codex adapter. The Nx module-boundary rule skipped all five files because no cached project graph was available.
