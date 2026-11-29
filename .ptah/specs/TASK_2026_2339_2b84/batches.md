# Batches — TASK_2026_2339_2b84

File-disjoint. A, B, C, D run in parallel as Task subagents (`backend-developer`).

## Batch A — Codex: remove OAuth refresh, use App Server catalog/quota/readiness (L)

Status: DISPATCHED

Write set (expected; agent confirms exact set by reading first):
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-provider.types.ts`
- `libs/backend/codex-runtime/src/lib/codex-home-auth-reader.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.ts`
- `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
- `libs/backend/auth-providers/src/lib/quota/readers/codex-rollout-usage.reader.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts`
- matching `*.spec.ts` for each
- new: a bounded App Server probe module (quota + readiness), name/location left to the agent,
  under an existing `codex` provider or `codex-runtime` lib.

Read set: `codex-app-server-lane.adapter.ts`, `codex-app-server-lane-catalog.ts`,
`codex-app-server-lane-auth.ts`, `codex-context.ts` (pagination), `codex-chat-host-ports.ts`.

## Batch B — OpenCode Go: documented usage route or CLI probe (M)

Status: DISPATCHED

Write set:
- `libs/backend/auth-providers/src/lib/quota/readers/opencode-go-plan-usage.reader.ts`
- `libs/backend/auth-providers/src/lib/quota/opencode-go-credential.ts`
- matching `*.spec.ts`

## Batch C — Pi: `pi auth check` instead of auth.json parse (M)

Status: DISPATCHED

Write set:
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts`
- matching `*.spec.ts`

## Batch D — Fix opencode lane duplicate `--auto` flag (S)

Status: DISPATCHED

Write set:
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts`

## After all batches land

1. Orchestrator runs scoped inner-loop verify (`npm run verify -- --related -p <projects>`, then
   `-t lint,typecheck -p <projects>`).
2. Independent code-logic review of the combined diff: CLI lane `codex` (cross-family vs. the
   `claude` subagent implementers).
3. One fix round for Blocking/Serious findings, short re-review.
4. Commit (foreground), push (background), open PR against `main`, watch CI, fix failures CI
   reports.
