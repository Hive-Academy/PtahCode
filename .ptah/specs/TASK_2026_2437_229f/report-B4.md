# B4 host implementation

## Outcome

- Status keeps the direct API key and native CLI rows independent. Model lists keep connection-specific cache IDs and skip tier remapping for both Claude connections.
- API background facts require a stored key. CLI facts use only the CLI check, preserving the SDK's check on open after a historical sign-out. Auth method changes clear both checks. The save guard normalizes legacy method tokens for evidence only. Setup still stores the original pin and resolves it through the workspace.
- Carry-over uses symmetric stored-session compatibility, including absent metadata. Live launch and served-provider checks remain strict. The runtime profile and chat session services pass stored identity through to the resolver and contain no additional stored-vs-active comparison to change.
- Cron retains its existing API rejection and accepts the CLI ID. Plan limits use the exact connection for selection and retain the Anthropic owner prefix. A regression covers a selected API key alongside an active CLI session.
- Read-only review of cli-engine, usage-analytics, persistence-sqlite and lane-routing found method normalization, vendor reporting and lane IDs that should stay unchanged. No migration or capability removal.

## Files changed (33)

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
- `libs/backend/cron-scheduler/src/lib/cron-job.service.spec.ts`
- `libs/backend/cron-scheduler/src/lib/cron-job.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.account-binding.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.carry-over-launch.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.host-routing.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.accounts.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/ambient-credential-removal.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/auth/workspace-scope-methods.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts`
- `libs/backend/rpc-handlers/src/lib/utils/connection-check-recorder.ts`

## Focused verification

Logs under `.ptah/tmp/B4-*.log`. Checks ran serially using the prescribed Jest, TypeScript and ESLint commands.

| Jest selection | Suites passed | Tests passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| cron-job.service | 1 | 49 | 0 | 0 |
| plan-limit-owner-discovery.service | 1 | 53 | 0 | 0 |
| RPC handlers (rpc-complete) | 21 | 943 | 0 | 2 |
| Total | 23 | 1045 | 0 | 2 |

- TypeScript passed 6 of 6 configurations, 0 failures (lib and spec for all three libraries). Final RPC production check is in B4-pins-lib.log and the final spec check in B4-rpc-complete-spec.log.
- ESLint passed for all 33 files with 0 errors and 7 warnings. Five files exceed the line limit. The other warnings concern an existing non-null assertion and an existing thrown error without a cause.
- Earlier runs exposed an ambient CLI test still using the API ID and a memory test double using the connection ID as a matrix key. Both were corrected before the combined RPC run. The two existing skips are auth and config RPC method-count tests.

## Open issues

No known B4 functional failures. ESLint skipped @nx/enforce-module-boundaries because the cached ProjectGraph was unavailable. Full integration and CI checks remain with the coordinator.

## Needs from others

No outstanding B4 requests. The SDK router originally folded the ID before requesting facts. The concurrent SDK changes now preserve the connection ID until the matrix lookup. The combined RPC run verified that a CLI login alone cannot authorize API dispatch and that adding the key admits it. Keep those SDK changes with this batch.
