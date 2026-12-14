# Split analysis: #1733 (TASK_2026_2444_0645) against #1732 (TASK_2026_2443_4054)

Sources (read only):

- #1732 plan: `feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md`
  (402 lines). That folder has no `batches.md`. The plan sections (G-ID ... C-VIEW) are the batches.
  Prefix legend: lines 20-30. Rule (line 18): cited production files are the modify list unless
  marked guard/test only; a named spec is extended or created next to its source.
- #1733 plan: this folder, `implementation-plan.md`, `## Batches` (lines 915-981, table 939-978).
  #1733 paths are relative to `libs/backend/` (line 919); `...` prefixes were resolved against the
  repository (`git ls-files`).
- Gate: every #1733 batch needs #1758 first (lines 941, 980). The #1732 plan names "#1758 / PR #1767"
  (line 5). PR #1767 is merged on this branch (`4ac417cf42`), but commit `994b2b626e` marks this task
  blocked on #1758. The coordinator must confirm #1758 is closed. "Startable now" below assumes it is.

## #1732 write set

`(+spec)` = source and adjacent `.spec.ts`. `[new]` = file created. `[cited]` = cited as an anchor or
DI source; the plan text does not clearly say it is edited. Common roots: `AP` =
`libs/backend/auth-providers/src/lib`, `RH` = `libs/backend/rpc-handlers/src/lib`, `SH` =
`libs/shared/src/lib`, `CA` = `libs/backend/cli-agent-runtime/src/lib`, `SDK` =
`libs/backend/agent-sdk/src/lib`, `SP` = `libs/frontend/chat/src/lib/settings/providers`, `FC` =
`libs/frontend/core/src/lib/services`.

| #1732 batch (lines) | Files created or edited | Depends on |
|---|---|---|
| G-ID (44-59) | `SH/providers/native-connection-ids.ts(+spec)` [new], `SH/providers/provider-registry.ts(+spec)`, `SH/providers/entries/provider-session-provider-entries.ts(+spec)`, `SH/providers/claude-connection-ids.ts`, `SH/providers/background-role-matrix.ts(+spec)`, `SH/providers/background-admission.ts`, `SH/types/ai-provider.types.ts`, `SH/types/rpc/rpc-providers.types.ts`, `SDK/errors/auth-required.error.ts`, `SDK/helpers/sdk-query-options-builder.ts`, `SDK/helpers/sdk-query-runner.service.ts`, `SDK/sdk-agent-adapter.ts`, `libs/backend/settings-core/src/schema/provider-schema.ts`, `libs/backend/settings-core/src/repositories/custom-provider-store.ts`, `libs/backend/platform-core/src/file-settings-keys.ts`, `AP/auth/active-provider-resolver.ts`, `AP/auth/background-target-resolver.ts(+spec)`, `AP/auth/provider-env-resolver.ts(+spec)`, `AP/auth/provider-auth-resolver.ts`, `AP/auth/provider-proxy-pool.ts`, `AP/auth/strategies/api-key.strategy.ts`, `AP/auth/draft-verification.service.ts`, `AP/auth/workspace-llm-resolver.ts`, `AP/provider-models.service.ts(+spec)`, `RH/handlers/auth-rpc.schema.ts(+spec)`, `RH/handlers/provider-rpc.handlers.ts`, `RH/handlers/config-rpc.handlers.ts`, `RH/bots/bot-catalog-adapter.ts`, `RH/services/lane-model-listing.adapter.ts` | #1758 merged (48) |
| G-KEY (61-74) | `AP/auth/native-api-key-access.ts(+spec)` [new], `AP/di/register.ts`, `RH/handlers/auth/api-key-methods.ts(+spec)`, `RH/handlers/auth/connection-settings-methods.ts`, `RH/handlers/auth/effective-route-method.ts(+spec)`, `RH/handlers/auth/auth-status-probes.ts`, `RH/handlers/auth/auth-status-cache.ts`, `RH/handlers/auth-rpc.schema.ts`, `RH/handlers/auth-rpc.handlers.ts`, `RH/handlers/llm-rpc-app.handlers.ts`, `RH/handlers/connection-check.ts(+spec)`, `RH/handlers/background-eligibility-facts.adapter.ts(+spec)`, `SH/types/rpc/rpc-auth.types.ts`, `SH/types/rpc.types.ts` | G-ID (65) |
| G-ACP (76-90) | `AP/auth/native-api-key-access.ts`, `AP/auth/workspace-provider-profile-resolver.ts(+spec)`, `AP/auth/provider-session-execution.ts(+spec)`, `SH/types/session-runtime.types.ts`, `RH/chat/provider-session-host/provider-session-open-request.ts(+spec)`, `RH/chat/provider-session-host/provider-session-chat-host-ports.ts`, `apps/ptah-electron/src/di/provider-session-composition.ts(+spec)`, `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`, `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`, `.../acp-runtime/src/lib/acp-vendor-profile.ts`, `.../acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`, `.../acp-runtime/src/lib/acp-session-runtime.ts(+spec)`, `CA/background-run/background-approval-sink.ts`, `CA/background-run/provider-session-background-runner.ts(+spec)`, `SDK/background-run/background-eligibility.service.ts`; `RH/handlers/auth/api-key-methods.ts` [cited, line 80] | G-ID, G-KEY (80) |
| G-LANE (92-104) | `SH/types/agent-process.types.ts`, `SH/providers/provider-registry.ts`, `CA/cli-agents/cli-adapters/cli-adapter.interface.ts`, `CA/cli-agents/agent-process-manager.service.ts(+spec)`, `CA/cli-agents/messaging/agent-lane-resume.service.ts(+spec)`, `CA/cli-agents/cli-adapters/antigravity-cli.adapter.ts` (+ `antigravity-cli.adapter.acp.spec.ts`), `CA/cli-agents/cli-detection.service.ts`, `CA/ptah-cli/ptah-cli-registry.ts(+spec)`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts`, `.../mcp-stdio/agent-tool.dispatcher.ts`, `.../namespace-builders/agent-namespace.builder.ts`, `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts` | G-ACP (96) |
| G-RESUME (106-119) | `SH/providers/native-session-restore.ts(+spec)` [new], `SH/types/session-runtime.types.ts`, `SH/types/session-runtime.schemas.ts`, `SDK/session-metadata-store.ts(+spec)`, `SDK/provider-session/provider-session-usage-ledger.ts`, `RH/chat/session/chat-runtime-profile.service.ts(+spec)`, `RH/chat/session/chat-carry-over.service.ts(+spec)`, `AP/auth/provider-session-execution.ts`, `libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts(+spec)` | G-ID, G-ACP (110) |
| G-COST (121-134) | `SDK/provider-session/provider-session-turn-stream.ts`, `SDK/provider-session/provider-session-usage-ledger.ts(+spec)`, `SDK/provider-session/provider-session-usage-capture.ts(+spec)`, `SH/utils/pricing.utils.ts`, `SH/providers/usage-attribution.ts`, `CA/cli-agents/lane-completion-outcome.ts(+spec)`, `CA/cli-agents/limits/lane-owner.resolver.ts`, `CA/cli-agents/limits/plan-limit-owner-discovery.service.ts(+spec)`, `AP/quota/provider-owner.resolver.ts(+spec)`, `AP/quota/plan-credential.source.ts`, `libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts(+spec)`, `apps/ptah-electron/src/di/phase-1-infra.ts`, `RH/services/plan-limits-snapshot.service.ts(+spec)`. Guard/test only (132): `libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts(spec)`, `libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts`, `.../session-store/session-stats-repository.ts` (+ `session-stats-repository.spec.ts`, 134) | G-ID, G-ACP, G-LANE, G-RESUME (125) |
| G-VIEW (136-152) | `SP/connection-pairs.ts(+spec)` [new], `SP/sibling-key-hint.component.ts(+spec)` [new], `FC/connection-credential-labels.ts(+spec)` [new], `SP/connection-drawer/antigravity-api-key-block.component.ts(+spec)` moved to `SP/connection-drawer/gemini-api-key-block.component.ts(+spec)`, `SP/provider-connection-options.ts`, `SP/providers-settings.component.ts(+spec)`, `SP/provider-connection-card.state.ts(+spec)`, `SP/provider-connection-card.component.ts`, `SP/connection-usage.ts`, `SP/connection-detail-drawer.component.ts`, `SP/connection-drawer/overview-tab.component.ts`, `SP/connection-drawer/credentials-tab.component.ts(+spec)`, `SP/connection-drawer/connection-kind.ts`, `SP/connection-drawer/models-tiers-tab.component.ts`, `FC/providers-settings-state.service.ts(+spec)`, `RH/handlers/auth/connection-settings-methods.ts` | G-ID, G-KEY, G-ACP (140) |
| G-USE (154-168) | `SP/main-agent-options.ts(+spec)`, `SP/main-agent-reassign-popover.component.ts(+spec)`, `SP/main-agent-section.component.ts`, `SP/connection-usage.ts(+spec)`, `SP/provider-consumer-rows.ts(+spec)`, `SP/providers-settings.component.ts`, `SP/connection-drawer/overview-tab.component.ts`, `SP/provider-consumer-assignments.component.ts(+spec)`, `SP/add-cli-instance-modal.component.ts`, `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts(+spec)`, `.../settings/ptah-ai/cli-lane-default-cell.component.ts`, `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`, `.../components/molecules/execution-header/execution-header.component.ts`, `.../components/molecules/agent-card/agent-card-header.component.ts`, `libs/frontend/chat/src/lib/services/message-sender.service.ts`, `FC/providers-connection-setup.service.ts`, `FC/providers-commit.service.ts`, `FC/plan-limits.store.ts(+spec)`, `FC/providers-settings-state.service.ts`, `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts(+spec)`, `.../components/plan-limits/plan-limits-panel.component.ts`, `.../components/plan-limits/provider-limit-card.view-model.ts(+spec)` | G-VIEW, G-LANE, G-RESUME, G-COST (158) |
| C-ID (174-186) | `SH/providers/native-connection-ids.ts`, `SH/providers/entries/codex-provider-entry.ts(+spec)`, `SH/providers/provider-registry.ts`, `SH/providers/claude-connection-ids.ts`, `SH/providers/background-role-matrix.ts`, `SH/types/session-runtime.types.ts`, `RH/handlers/auth-rpc.schema.ts`, `AP/auth/provider-env-resolver.ts`, `AP/auth/codex-native-runtime-refusal.ts(+spec)`, `AP/auth/strategies/oauth-proxy.strategy.ts`, `AP/auth/curator-proxy-manager.ts`, `AP/auth/background-target-resolver.ts(+spec)`, `AP/auth/workspace-llm-resolver.spec.ts` | Gemini slice released, mainly G-ID (178) |
| C-HOME (188-203) | `AP/providers/codex/codex-home-auth.service.ts(+spec)`, `AP/providers/codex/codex-activation-state.ts(+spec)` [new], `libs/backend/codex-runtime/src/lib/codex-account-probe.ts(+spec)`, `RH/handlers/auth/auth-status-cache.ts`, `apps/ptah-electron/src/di/codex-runtime-composition.ts`; [cited, 197] `libs/backend/platform-core/src/interfaces/state-storage.interface.ts`, `apps/ptah-electron/src/activation/bootstrap.ts`, `libs/backend/platform-electron/src/implementations/electron-state-storage.ts` | C-ID, G-KEY (192) |
| C-ACTION (205-234) | `RH/handlers/auth/api-key-methods.ts(+spec)`, `RH/handlers/auth/interactive-login-methods.ts(+spec)`, `RH/handlers/auth-rpc.schema.ts`, `RH/handlers/provider-account-rpc.schema.ts`, `RH/handlers/auth-rpc.handlers.ts`, `SH/types/rpc/rpc-auth.types.ts`, `SH/types/rpc.types.ts`, `SH/types/rpc/host-source-registry.baseline.ts`, `AP/providers/codex/codex-login.service.ts(+spec)`, `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts(+spec)` | C-HOME (209) |
| C-RUN (236-251) | `AP/auth/workspace-provider-profile-resolver.ts(+spec)`, `SDK/codex-app-server/routing-agent-adapter.ts(+spec)`, `SDK/codex-app-server/codex-chat-adapter.ts(+spec)`, `SDK/codex-app-server/codex-session-usage-owner.ts`, `SDK/codex-app-server/session-runtime-identity.ts`, `SDK/session-metadata-store.ts`, `SH/types/session-runtime.types.ts`, `apps/ptah-electron/src/di/codex-runtime-composition.ts`, `apps/ptah-electron/src/di/codex-lane-composition.ts(+spec)`, `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts(+spec)`, `libs/backend/codex-runtime/src/lib/codex-context.ts`, `RH/chat/codex-host/codex-chat-host-ports.ts(+spec)`, `CA/background-run/codex-background-runner.ts(+spec)`, `CA/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts(+spec)`; [cited, 246] `libs/backend/codex-runtime/src/lib/codex-account-probe.ts` | C-HOME, C-ACTION, G-RESUME (240) |
| C-COST (253-266) | `RH/chat/codex-host/codex-chat-host-ports.ts`, `RH/services/plan-limits-snapshot.service.ts`, `SDK/codex-app-server/codex-chat-turn-stream.ts(+spec)`, `SDK/codex-app-server/codex-session-usage-owner.ts(+spec)`, `SDK/session-metadata-store.ts`, `AP/quota/provider-owner.resolver.ts`, `AP/quota/plan-usage.service.ts`, `AP/providers/codex/codex-account-usage.service.ts(+spec)`, `CA/cli-agents/limits/plan-limit-owner-discovery.service.ts`, `CA/cli-agents/limits/lane-owner.resolver.ts`, `CA/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts(+spec)`, `libs/backend/codex-runtime/src/lib/codex-account-probe.ts`, `SH/providers/usage-attribution.ts(+spec)` | C-RUN, G-COST (257) |
| C-VIEW (268-295) | `SP/codex-connection-confirmation.ts(+spec)` [new], `SP/codex-sign-in-mode.ts` (deleted if #1764 landed, 276), `SP/providers-settings.component.ts`, `SP/main-agent-options.ts`, `SP/provider-consumer-rows.ts`, `SP/connection-detail-drawer.component.ts(+spec)`, `SP/connection-usage.ts`, `SP/connection-drawer/codex-api-key-block.component.ts(+spec)`, `SP/connection-drawer/credentials-tab.component.ts`, `SP/connection-drawer/codex-sign-in-block.component.ts(+spec)`, `SP/connection-drawer/codex-agent-behavior.component.ts`, `FC/providers-settings.types.ts`, `FC/providers-settings-state.service.ts`, `FC/codex-sign-in.service.ts(+spec)`, `FC/auth-state.service.ts`; plus "G-VIEW and G-USE files for the second pair" (272) | C-ID, C-ACTION, C-RUN, C-COST, G-VIEW, G-USE (272) |

## #1733 batches

Roots as above, plus `PS` = `libs/backend/persistence-sqlite/src`, `UA` = `libs/backend/usage-analytics/src/lib`.

| #1733 batch (line) | Write files | Depends on | Needs `codex-api`? |
|---|---|---|---|
| B1 (941) | `SH/types/provider-account.types.ts(+spec)`, `SH/types/provider-account.schemas.ts(+spec)`, `SH/types/rpc/rpc-provider-accounts.types.ts(+spec)` | #1758 | no (declares `apiKey` field only, "no API behavior") |
| B1b (942) | `SH/types/agent-process.types.ts` (doc comment `:684-691`) | #1758 | no |
| B2 (943) | `PS/lib/migrations/0095_provider_account_codex.ts(+spec)`, `PS/lib/migrations/index.ts` | #1758 | no |
| B3a (944) | `AP/accounts/provider-account.store.ts(+spec)`, `AP/accounts/usage-profile-roots.adapter.ts(+spec)` | B1, B2 | no |
| B3b (945) | `AP/accounts/provider-account.service.ts(+spec)` | B3a | no |
| B4a (946) | `AP/providers/codex/codex-home-registry.ts(+spec)`, `libs/backend/auth-providers-tokens/src/lib/tokens.ts`, `.../auth-providers-tokens/src/lib/codex-account-admission.port.ts`, `.../auth-providers-tokens/src/index.ts` | B3b | no |
| B4b (947) | `AP/providers/codex/codex-home-coordinator.ts(+spec)`, `AP/providers/register-providers.ts(+spec)`, `PS/index.ts` | B4a | no |
| B5a (948) | `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts(+spec)`, `.../codex-runtime/src/lib/codex-app-server-process.ts(+spec)` | B4b | no |
| B5b (949) | `AP/accounts/codex-account-actions.service.ts(+spec)`, `AP/providers/codex/codex-login.service.ts(+spec)` | B5a | no ("no API-key sign-in code") |
| B6a (950) | `RH/handlers/provider-account-rpc.handlers.ts(+spec)`, `RH/handlers/provider-account-rpc.schema.ts(+spec)`, `RH/handlers/auth/interactive-login-methods.ts` | B5b | no (schema refuses `apiKey`) |
| B6b (951) | `RH/handlers/auth/api-key-methods.ts(+spec)`, `apps/ptah-electron/src/di/codex-login-composition.ts`, `apps/ptah-electron/src/di/expected-resolvable.ts` | B6a | no |
| B7a (952) | `AP/accounts/codex-account-admission.service.ts(+spec)`, `AP/auth/workspace-provider-profile-resolver.ts(+spec)` | B6b | no (pre-#1732 cases only) |
| B7c (953) | `SH/types/rpc/rpc-chat.types.ts`, `RH/handlers/chat-rpc.schema.ts(+spec)` | B1, B7a | no |
| B7d (954) | `RH/chat/session/chat-session.service.ts(+spec)`, `RH/chat/session/chat-slash-command-router.service.ts(+spec)` | B7c, B7b | no |
| B7b (955) | `AP/accounts/codex-run-evidence.gate.ts(+spec)`, `apps/ptah-electron/src/di/codex-runtime-composition.ts(+spec)` | B7a | no |
| B8a (956) | `CA/cli-agents/agent-process-manager.service.ts(+spec)`, `CA/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts(+spec)`, `CA/cli-agents/cli-adapters/cli-adapter.interface.ts`, `CA/background-run/codex-background-runner.ts` | B7b | no |
| B8b (957) | `apps/ptah-electron/src/di/codex-lane-composition.ts(+spec)`, `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts(+spec)` | B8a | no |
| B9a (958) | `AP/quota/plan-usage.service.ts(+spec)`, `AP/quota/readers/codex-plan-usage.reader.ts(+spec)`, `AP/providers/codex/codex-account-usage.service.ts(+spec)` | B7b | no |
| B9b (959) | `libs/backend/codex-runtime/src/lib/codex-account-usage-client.ts(+spec)`, `CA/cli-agents/limits/lane-owner.resolver.ts(+spec)`, `CA/cli-agents/limits/plan-limit-owner-discovery.service.ts(+spec)` | B9a, B8a | no |
| B9c (960) | `AP/quota/provider-owner.resolver.ts(+spec)`, `AP/providers/codex/codex-readiness.reader.ts(+spec)` | B9b | no |
| B10 (961) | `CA/cli-agents/cli-adapters/codex/codex-user-mcp-servers.ts(+spec)`, `CA/mcp-directory/mcp-install.service.ts(+spec)`, `libs/backend/harness-sync/src/lib/targets/mcp/mcp-facet.registry.ts(+spec)` | B8b | no |
| B11a (962) | `UA/usage-reconciliation.types.ts`, `UA/usage-reconciliation.service.ts`, `UA/usage-reconciliation.spec.ts`, `UA/sources/codex.source.ts(+spec)` | B4a | no |
| B11c (963) | `UA/import-worker/usage-import-worker-protocol.ts(+spec)`, `UA/import-worker/usage-import-worker-runtime.ts(+spec)`, `UA/import-worker/usage-import-worker-client.ts(+spec)` | B11a | no |
| B11d (964) | `UA/usage-summary.service.ts(+spec)`, `apps/ptah-electron/src/activation/usage-import-start.ts`, `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts` | B11c, B11e | no |
| B11e (965) | `PS/lib/session-store/session-store-migrations.ts(+spec)`, `PS/lib/session-store/provider-turn-queries.ts(+spec)`, `PS/lib/session-store/session-stats-repository.ts`, `libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts` | B11a | no |
| B11b (966) | `CA/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts(+spec)`, `CA/cli-agents/lane-completion-outcome.ts(+spec)`, `apps/ptah-electron/src/di/phase-2-libraries.ts` | B11e, B10, B8a | no |
| B11f (967) | `SDK/session-metadata-store.ts(+spec)` | B11e, B7d | no |
| B12 (968) | `libs/backend/cli-engine/src/lib/container.ts`, `.../cli-engine/src/lib/container.codex-accounts.spec.ts` | B8b, B9c, B11b, B11d | no |
| B13-core (969) | `FC/provider-accounts-state.service.ts(+spec)` | B6b | no |
| B13 design (970) | none (design handoff) | B6b, #1730 | no (design also covers API-3 form) |
| B14a (971) | `SP/accounts/accounts-tab.component.ts(+spec)`, `SP/accounts/account-detail-view.component.ts(+spec)`, `SP/accounts/account-presentation.ts`, `SP/providers-settings.component.ts` | B13-core, B13 design | no |
| B14b (972) | `SP/main-agent-reassign-popover.component.ts(+spec)`, `libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.ts(+spec)` | B14a, B8b | no |
| B14c1 (973) | `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts(+spec)`, `.../molecules/session-list-row/session-list-row.component.ts(+spec)` | B14b | no |
| B14c2 (974) | `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/lane-usage-tile.component.ts(+spec)`, `.../molecules/setup-plugins/mcp-directory-browser.component.ts(+spec)` | B14b | no |
| B14c3 (975) | `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts(+spec)`, `.../usage-dashboard/usage-kpi-strip.component.ts(+spec)` | B14b, B11d | no |
| API-1 (976) | `AP/accounts/codex-api-sign-in.ts(+spec)`, `AP/accounts/codex-api-routing.spec.ts`, `AP/providers/register-providers.ts` (E-1) | #1732, D-5 re-check, B12 | yes |
| API-2 (977) | `AP/quota/codex-api-spend-owner.ts(+spec)` | API-1, B9c | yes |
| API-3 (978) | `SP/accounts/add-account-form.component.ts(+spec)` | API-1, B14a, design handoff | yes |

## Overlap

| File | #1732 batch (line) | #1733 batch |
|---|---|---|
| `SH/types/agent-process.types.ts` | G-LANE (101) | B1b |
| `libs/backend/codex-runtime/src/lib/codex-account-login-client.ts(+spec)` | C-ACTION (214, 230) | B5a |
| `AP/providers/codex/codex-login.service.ts(+spec)` | C-ACTION (214, 230) | B5b |
| `RH/handlers/provider-account-rpc.schema.ts` | C-ACTION (213) | B6a |
| `RH/handlers/auth/interactive-login-methods.ts` | C-ACTION (209, 214; spec 230) | B6a |
| `RH/handlers/auth/api-key-methods.ts(+spec)` | G-KEY (69-74), G-ACP (80, cited), C-ACTION (209-234) | B6b |
| `AP/auth/workspace-provider-profile-resolver.ts(+spec)` | G-ACP (84, 90), C-RUN (244, 251) | B7a |
| `apps/ptah-electron/src/di/codex-runtime-composition.ts` | C-HOME (199), C-RUN (244) | B7b |
| `CA/cli-agents/agent-process-manager.service.ts(+spec)` | G-LANE (101, 104) | B8a |
| `CA/cli-agents/cli-adapters/cli-adapter.interface.ts` | G-LANE (101) | B8a |
| `CA/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts(+spec)` | C-RUN (246, 251) | B8a |
| `CA/background-run/codex-background-runner.ts` | C-RUN (245, 251) | B8a |
| `apps/ptah-electron/src/di/codex-lane-composition.ts(+spec)` | C-RUN (246, 251) | B8b |
| `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts(+spec)` | C-RUN (246, 251) | B8b |
| `AP/quota/plan-usage.service.ts` | C-COST (263) | B9a |
| `AP/providers/codex/codex-account-usage.service.ts(+spec)` | C-COST (263, 266) | B9a |
| `CA/cli-agents/limits/lane-owner.resolver.ts` | G-COST (131), C-COST (263) | B9b |
| `CA/cli-agents/limits/plan-limit-owner-discovery.service.ts(+spec)` | G-COST (131, 134), C-COST (262-263) | B9b |
| `AP/quota/provider-owner.resolver.ts(+spec)` | G-COST (130, 134), C-COST (262) | B9c |
| `CA/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts(+spec)` | C-COST (264, 266) | B11b |
| `CA/cli-agents/lane-completion-outcome.ts(+spec)` | G-COST (129, 134) | B11b |
| `SDK/session-metadata-store.ts(+spec)` | G-RESUME (114, 119), C-RUN (247, 249), C-COST (261) | B11f |
| `SP/providers-settings.component.ts` | G-VIEW (144, 150), G-USE (163), C-VIEW (276-281) | B14a |
| `SP/main-agent-reassign-popover.component.ts(+spec)` | G-USE (162, 168) | B14b |
| `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts` | G-USE (165) | B14c1 |

Watch items (not counted as overlap):

- `PS/lib/session-store/session-stats-repository.ts`: #1732 G-COST marks it guard/test only (132) and
  extends its spec (134). #1733 B11e edits the production file. If the #1732 guard fails and the lane
  edits the file, this becomes an overlap with B11e.
- `SH/types/rpc.types.ts`: in G-KEY (72) and C-ACTION (213). #1733 adds
  `provider:previewAccountAdmission` and `provider:releaseCodexHomeHold` (B6a, line 950). The method
  allowlist that lists `provider:listAccounts` is in `rpc.types.ts:4000-4009`, but no #1733 batch lists
  `rpc.types.ts`. Confirm before B1/B6a whether the new names must go there.

## Startable now

Conditions: #1758 closed (see top), no `codex-api`, no file in any #1732 batch, all #1733 dependencies
startable. Dependency order:

1. B1 (941)
2. B2 (943)
3. B3a (944), after B1, B2
4. B3b (945)
5. B4a (946)
6. B4b (947)
7. B11a (962), after B4a
8. B11c (963)
9. B11e (965) (see watch item `session-stats-repository.ts`)
10. B11d (964), after B11c, B11e

B4a..B4b and B11a..B11d are two independent chains after B4a.

Blocked batches:

| Batch | Reason | Possible un-blocking |
|---|---|---|
| B1b | overlaps `agent-process.types.ts` with G-LANE | Doc comment only (`:684-691`; G-LANE edits `:584-596,772`). Move the comment into B8a, or land it after G-LANE merges. |
| B5a | overlaps `codex-account-login-client.ts` with C-ACTION | Split: `codex-app-server-process.ts` (`spawnedPid`) as its own batch now (it depends only on B4b); login client after C-ACTION. |
| B5b | overlaps `codex-login.service.ts` with C-ACTION; depends on B5a | Split: `codex-account-actions.service.ts` alone; edit `codex-login.service.ts` after C-ACTION. |
| B6a | overlaps `provider-account-rpc.schema.ts`, `interactive-login-methods.ts` with C-ACTION; depends on B5b | Move the `interactive-login-methods.ts` edit and the schema edit after C-ACTION; handlers file has no overlap. |
| B6b | overlaps `api-key-methods.ts` with G-KEY and C-ACTION; depends on B6a | Move the slot-reserve edit to after C-ACTION; Electron DI files have no overlap. |
| B7a | overlaps `workspace-provider-profile-resolver.ts` with G-ACP and C-RUN; depends on B6b | Keep `codex-account-admission.service.ts` alone; do the resolver edit after C-RUN. |
| B7b | overlaps Electron `codex-runtime-composition.ts` with C-HOME, C-RUN; depends on B7a | `codex-run-evidence.gate.ts` alone; composition wiring after C-RUN. |
| B7c | depends on blocked B7a (own files no overlap) | Make it depend on B1 only, if the admission shape in B1 is enough. |
| B7d | depends on blocked B7c, B7b (own files no overlap) | None without B7a/B7b. |
| B8a | overlaps `agent-process-manager.service.ts`, `cli-adapter.interface.ts` (G-LANE), `codex-app-server-lane.adapter.ts`, `codex-background-runner.ts` (C-RUN); depends on B7b | Wait for G-LANE and C-RUN, or land first and let #1732 rebase. |
| B8b | overlaps `codex-lane-composition.ts`, `codex-lane-runtime-composition.ts` with C-RUN; depends on B8a | Same as B8a. |
| B9a | overlaps `plan-usage.service.ts`, `codex-account-usage.service.ts` with C-COST; depends on B7b | `codex-plan-usage.reader.ts` has no overlap; split it out. |
| B9b | overlaps `lane-owner.resolver.ts`, `plan-limit-owner-discovery.service.ts` with G-COST, C-COST; depends on B9a, B8a | `codex-account-usage-client.ts` has no overlap; split it out (needs only B4b). |
| B9c | overlaps `provider-owner.resolver.ts` with G-COST, C-COST; depends on B9b | `codex-readiness.reader.ts` has no overlap; split it out. |
| B10 | depends on blocked B8b (own files no overlap) | Reduce the dependency to B4a (home registry), if MCP reads need only the home. |
| B11b | overlaps `codex-rollout-usage.reader.ts` (C-COST), `lane-completion-outcome.ts` (G-COST); depends on B10, B8a | None until G-COST and C-COST. |
| B11f | overlaps `session-metadata-store.ts` with G-RESUME, C-RUN, C-COST; depends on B7d | None until C-COST. |
| B12 | depends on blocked B8b, B9c, B11b | None. |
| B13-core | depends on blocked B6b (own file no overlap) | Depend on B1 only and mock the RPC in the spec. |
| B13 design | depends on B6b and #1730 | Needs #1730; B6b dependency can drop to B1. |
| B14a | overlaps `providers-settings.component.ts` with G-VIEW, G-USE, C-VIEW; depends on B13-core, B13 design | Mount the accounts tab from a file #1732 does not edit, or wait for C-VIEW. |
| B14b | overlaps `main-agent-reassign-popover.component.ts` with G-USE; depends on B14a, B8b | Wait for G-USE. |
| B14c1 | overlaps `agent-card-header.component.ts` with G-USE; depends on B14b | Do `session-list-row.component.ts` alone; header after G-USE. |
| B14c2 | depends on blocked B14b (own files no overlap) | Drop the B14b dependency if the tile reads only the B13-core state. |
| B14c3 | depends on blocked B14b, B11d (own files no overlap) | Drop the B14b dependency; B11d is startable. |
| API-1, API-2, API-3 | need `codex-api`; gated on #1732 (line 980-981) | None until #1732 merges. |

Timing note: #1732 ships the whole Gemini slice before it starts any C-* batch (line 5). Overlaps only
with C-* files (B5a, B5b, B6a, B7b, B8b, B9a) are free while #1732 works on G-*. If the coordinators
agree, #1733 can land those batches first and #1732 rebases its C-* batches on them. Overlaps with
G-* files (B1b, B6b, B7a, B8a, B9b, B9c, B11b, B11f, B14a, B14b, B14c1) conflict earlier.
