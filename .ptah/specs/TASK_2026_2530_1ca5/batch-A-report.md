# Batch A — Ptah CLI profile launches for Electron review lanes

Profile review lanes now launch through the SDK registry. System CLI lanes continue through the manager's ordinary spawn path. The gateway uses Electron's existing registry binding.

## Files changed

| File | Change |
| --- | --- |
| `apps/ptah-electron/src/services/review/review-lane-gateway.ts` | Reserve a manager admission, validate the working directory, prepare the task, and start the profile with the requested model and MCP disabled. Register the handle under the same admission and bind its ID before polling. Carry the review task kind, output file, and repository usage root into tracking. Release failed admissions and abort unregistered handles. |
| `apps/ptah-electron/src/services/review/review-lane-gateway.spec.ts` | Cover profile and system routing, handle registration, usage lookup, cancellation, registration failure, and cleanup of a large prompt file after registry refusal. |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts` | Forward the optional per-spawn MCP flag into SDK option assembly. |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts` | When attachment is disabled, skip port resolution and token issuance and supply an empty MCP map with strict MCP configuration. Omitted flags retain the normal assembly behavior. |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-spawn-model.spec.ts` | Verify the registry forwards the flag. |
| `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.output-style.spec.ts` | Check disabled attachment with a running host server alongside the default authenticated server URL case. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` | Forward the optional SDK handle usage workspace root to the same tracker used by generic spawns. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` | Verify that a completed SDK lane writes its usage row under the repository workspace even when the lane runs in a review worktree. |

## Checks

| Command or scope | Result |
| --- | --- |
| Electron Jest config, `--runInBand --coverage=false --runTestsByPath` on the gateway spec above | 49 tests passed |
| CLI runtime Jest config, same flags on the three runtime specs above | 436 tests passed |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Passed |
| `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Passed |
| `npx eslint` on the eight TypeScript files above | Exit 0 with five warnings in existing code or for file length. ESLint skipped the Nx module boundary rule because the workspace had no cached project graph. |

Verification used local unit tests with SDK and provider test doubles.
