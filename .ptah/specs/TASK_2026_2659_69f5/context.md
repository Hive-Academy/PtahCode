# Rename or delete the local error service and its call sites

## Goal

TASK_2026_2658_c3f0 keeps `SentryService` as a local class with no network so the call sites did
not change. After the open pull requests that touch these files are merged, remove the class, the
`TOKENS.SENTRY_SERVICE` token and every injection and `captureException` call. Each error keeps
exactly one local log line.

## Rules for the change

- Remove a capture call only where the same error is already logged in that code path. The removal
  task added a logger call at each site that only captured.
- Do not add a new log line where the error is logged and then rethrown: the RPC handler logs it.
- Some services resolve the token at runtime instead of injecting it: `agent-rpc.handlers.ts`,
  `command-rpc.handlers.ts`, `verify-and-report.ts` and `thoth-runtime/src/lib/diagnostics.ts`.
- Spec mocks: `libs/backend/vscode-core/src/testing/sentry-service.mock.ts` and the token guard.

## Comments to reword

These comments still say that errors go to the reporting service. Reword them to "logged
locally" when the call sites change: chat-session.service.ts (captureSentry), agent-rpc.handlers.ts
(captureException wrapper), command-rpc.handlers.ts (captureException wrapper), api-key.strategy.ts
(stopProxy), verify-and-report.ts (two blocks), rpc-handler.ts (reportToSentry),
mcp-directory-rpc.handlers.ts (three sites), plugin-rpc.handlers.ts, provider-rpc.handlers.ts and
persistence-sqlite sqlite-connection.service.ts. The option name `includeAuthAndTelemetry` in
vscode-core registration can be renamed at the same time.

## Files by library (product / spec)

Generated with `git grep -l "SentryService\|SENTRY_SERVICE" -- libs apps`. Regenerate before you
start.

- apps/ptah-electron (4 / 3): activation/bootstrap.ts, activation/main-process-error-guard.ts,
  di/phase-1-infra.ts, main.ts. Specs: di/container.smoke, di/provider-session-composition,
  remote-access/remote-secrets-sinks. Also remote-access/remote-response-secrets.fixtures.ts.
- libs/backend/agent-generation (4 / 4): di/register.ts, services/orchestrator.service.ts,
  setup-wizard.service.ts, template-storage.service.ts. Specs: orchestrator, setup-wizard,
  template-partial-resolver, template-storage.
- libs/backend/agent-sdk (2 / 4): helpers/session-fork.service.ts, sdk-agent-adapter.ts. Specs:
  register.compaction-boundary-registry.smoke, session-fork, sdk-agent-adapter.bot,
  sdk-agent-adapter.
- libs/backend/auth-providers (5 / 8): strategies api-key, cli, local-native, local-proxy;
  providers/local/ollama-model-discovery. Specs: ambient-deletion.e2e, api-key, cli,
  local-native, local-proxy, di/register, ollama-model-discovery, vendor-model-parsers.live.
- libs/backend/cli-agent-runtime (3 / 6): agent-process-manager.service,
  agent-spawn-environment.service, cli-detection.service. Specs: apm.account-binding,
  apm.service, cli-detection, codex-native-selection, register.agent-process-manager.smoke,
  register.ptah-cli-registry.smoke.
- libs/backend/rpc-handlers (36 / 49): chat/session/chat-session.service,
  chat/streaming/chat-stream-broadcaster.service, handlers/{agent, auth-rpc, auth/api-key-methods,
  auth/auth-status-methods, auth/auth-status-probes, auth/connection-settings-methods,
  auth/draft-verification-methods, auth/interactive-login-methods, auth/key-store-read-failure,
  auth/workspace-scope-methods, autocomplete, chat, command, config,
  constructor-signatures.typecheck, context, enhanced-prompts, harness, llm-rpc-app,
  marketplace/plugin-local-items.service, mcp-directory, plugin, provider, ptah-cli, quality,
  session, setup, skills-synthesis, subagent, web-search, wizard-generation},
  host-profile/register-rpc-surface, register-shared-rpc-handlers, verify-and-report. Specs: 49
  under chat/session, chat/streaming, handlers and register-shared-rpc-handlers.activation.
- libs/backend/thoth-runtime (1 / 1): diagnostics.ts. Spec: diagnostics.
- libs/backend/vscode-core (8 / 4): di/register-platform-agnostic, di/tokens, index,
  messaging/rpc-handler, services/sentry.service, testing/index, testing/sentry-service.mock,
  testing/tokens-guard. Specs: rpc-handler, sentry.service, sentry-service.mock, tokens-guard.
- libs/backend/workspace-intelligence (3 / 0): autocomplete/command-discovery.service,
  context/context.service, workspace/workspace.service.
