# Batches — TASK_2026_2479_bef6 (Codex API lane, env_key)

Source of design: `implementation-plan-v2-env-key.md` (sections B-H). Decisions D35-D42 are binding.
The plan's four batches are split into lane batches (agent-lanes section 8: at most 6 source write
files and 2 projects per lane). Specs of a source file belong to the same lane. Implementer family:
`codex`. Reviewer family: `antigravity`. All lanes edit one worktree, so write sets must stay disjoint.

## Common lane rules (every lane brief carries them)

- Write only your write set. No `git add/commit/push/restore/checkout/stash/reset/clean`; no PR commands.
- Focused checks only: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig.spec.json>`, `npx eslint <changed files>`. No `nx`, no `npm run verify`, no build/serve/e2e.
- A concurrent lane may leave type errors in files outside your write set. Ignore them and list them in your report.
- Never read, print, copy credentials, token files, keyrings or anything under `~/.codex`. Tests use fake keys
  (for example `sk-test-fake-0000`), temp CODEX_HOME and a local mock server.
- No `/home/<account>` paths in any file (use `<user>`).
- Do not change Claude-serving code paths (D19). Do not touch the production app (ports 47811/47812, MCP 51820).
- Write `<laneId>-report.md` in the task folder `lane-reports/` (skeleton first), then reply `WROTE: <path>` + one line.

## Lane batches

| ID | Write set (source files; specs follow) | Depends on |
| --- | --- | --- |
| L1 | auth-providers: `native-api-key-access.ts`, `codex-home-auth.service.ts`; codex-runtime: `select-codex-executable.ts`, `codex-stderr-tail.ts`, `codex-runtime.types.ts`, `codex-execution-profile.ts` | none |
| L2 | codex-runtime: `codex-app-server-process.ts`, `codex-runtime.ts`, `codex-mcp-config.ts`, `codex-lane-thread-config.ts`, `codex-background-thread-config.ts` | L1 |
| L3 | codex-runtime: `codex-context.ts` (+spec), new `codex-env-key.runtime.spec.ts` | L2 |
| L4 | shared: `agent-process.types.ts`, `lane-family.ts`, `native-session-restore.ts`; cli-agent-runtime: `cli-adapter.interface.ts`, `lane-mcp-token-rule.ts`, `cli-detection.service.ts` | none |
| L5 | rpc-handlers/chat/ui consumers of the union: `cli-model-list.service.ts`, `cli-permission-notes.ts`, `cli-orchestration-matrix.component.ts`, `cli-matrix-rows.ts`, `agent-marks.ts`, `task-agent-discovery.service.ts` | L4 |
| L6 | cli-agent-runtime manager: `lane-spawn-policy.ts`, `agent-spawn-environment.service.ts`, `agent-process-manager.service.ts`, `agent-lane-resume.service.ts`, `lane-owner.resolver.ts`, `lane-limit-lookup.service.ts` | L4 |
| L7 | cli-agent-runtime adapter: `codex-app-server-lane-profile.ts`, `codex-app-server-lane.adapter.ts`, `codex-app-server-lane-rejection.ts`, `plan-limit-owner-discovery.service.ts` | L3, L4 |
| L8 | rpc: `rpc-auth.types.ts`, `api-key-methods.ts`, `auth-rpc.schema.ts`, `auth-rpc.handlers.ts`, `auth-status-cache.ts`, `connection-check.ts`, `remote-capability-registry.spec.ts` | L1 |
| L9 | hosts: `codex-lane-composition.ts`, `codex-runtime-composition.ts`, `codex-lane-runtime-composition.ts`, `codex-background-runner.ts`, `codex-chat-adapter.ts`, `codex-chat-host-ports.ts` | L3, L7, L8 |
| L10 | UI: batch 4 of the plan (Credentials block, sign-in block, providers settings state) | L8, L9 |

Order: L1 -> L2 -> L3 chain in parallel with L4 -> (L5 || L6); then L7, L8; then L9; then L10.
After each group the coordinator runs the scoped checks. After L5 and L10: `typecheck-templates`.
