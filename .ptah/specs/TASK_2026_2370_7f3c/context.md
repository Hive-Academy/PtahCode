# TASK_2026_2370_7f3c — P7 provider official follow-ups

Program: TASK_2026_2337_6d89 (phase P7). Source: post-program re-audit 2026-11-30
(`provider-internal-apis` worktree, `.ptah/specs/TASK_2026_2337_6d89/audit/post-program-audit-2026-11-30.md`).

## Release coordination

- Lands AFTER Electron v2.0.0 (release session request, 2026-11-30).
- `codex-host/*` unblocked 2026-11-30 (#1565 merged daa6e78917); `resolveBillingMode` joins batch 1.
- Stay out of `libs/backend/cron-scheduler`, `libs/frontend/cron-scheduler-ui` and migration 0082
  (scheduler branch, #1531 Phase A).
- Never touch: workspace-llm-resolver, workspace-provider-profile-resolver, provider-consumer-*,
  setup wizard, publish-electron.yml, electron-builder.yml, apps/ptah-electron/package.json version.

## Scope

1. Codex `~/.codex/auth.json` reads → Codex App Server `account/read {refreshToken:false}`
   (already used by Electron lane `codex-lane-composition.ts:356-364` and `codex-readiness.reader.ts`).
   - `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts` (schema incl.
     `refresh_token`, `isAuthenticated`, `getTokenStatus`, `classifySignInAuth`, `readAuthFile`,
     `isTokenStale`, file watcher) and callers `auth-status-probes.ts:110`, `connection-check.ts:193`,
     `provider-rpc.handlers.ts:330`, `chat-carry-over.service.ts:451`.
   - `libs/backend/cli-agent-runtime/.../codex/codex-app-server-lane-auth.ts` `FileCodexLaneCredentialProbe`
     (default at `codex-app-server-lane.adapter.ts:225`; cli-engine `codex-lane-runtime-composition.ts:387` passes undefined).
   - Batch 2 (blocked): `rpc-handlers/.../codex-host/codex-chat-host-ports.ts:192-222` `resolveBillingMode`.
2. Dead leftovers: comment `agent-sdk/src/lib/sdk-agent-adapter.ts:162`; comment `kimi-cli.adapter.ts:10`;
   reason codes/labels for removed stages `auth-providers/.../quota/readers/usage-source-chain.ts:16`,
   `libs/shared/src/lib/types/plan-limit.types.ts:209`,
   `libs/shared/src/lib/utils/plan-limits/plan-limit-reason-labels.ts:54-58`;
   mcp-bench `oauthTokenEndpoint` seed `tools/mcp-bench/src/memory-skills/host/recording-bootstrap.ts:49-92`,
   `runner/runner-plan.ts:68-88`.
3. OpenCode routes: docs (opencode.ai/docs/go) name `https://opencode.ai/inference/go` with per-API
   paths (`/inference/go/v1/models`, `/inference/go/v1/usage`, `/inference/go/openai/v1/...`).
   Old `/zen/go/v1` and `/zen/v1` still answer (2026-11-30 probe: models 200, chat 400 on empty body).
   Only switch with verified paths; not a release bug.

## Accepted (no change, owner direction 2026-11-30)

`CLAUDE_SECURESTORAGE_CONFIG_DIR` env var; Claude user-config reads (`.claude.json` MCP/approvals,
`installed_plugins.json`, synced skills); SDK `usage_EXPERIMENTAL_...` (zero-turn, guarded);
`agy /usage` probe; dev-harness `auth.json` copy.
