# N1 · TASK_2026_2443_4054 · GitHub #1732

## D-65

The single source is `libs/shared/src/lib/providers/connection-display-names.ts`, exported from `libs/shared/src/index.ts`. `CONNECTION_DISPLAY_NAMES` defines the six names. `connectionDisplayName` handles display lookup and rejects unknown ids. `planConnectionDisplayName` interprets quota-owner identities. The four native providers still have separate credentials and no fallback. The Claude API lane keeps its existing internal id and uses the name of the direct Anthropic connection.

| Provider id | Connection |
| --- | --- |
| claude-cli | Claude (subscription) |
| anthropic | Claude (API) |
| openai-codex | Codex (subscription) |
| codex-api | Codex (API) |
| antigravity-cli | Antigravity (subscription) |
| gemini-api | Antigravity (API) |

Catalogue names, the direct API row, credential labels and picker options use the same source. The six name-bearing credential fields return the name alone. The four-provider scope of `credentialLabels` stays intact because some callers use its presence for route admission. Settings cards, paired rows, drawer headings, confirmations, sibling links, Setup, the main agent, background-role summaries, lane payers, chat authentication, attention notices, plan limits and usage displays use the names. Agent cards and run headers already consume `lanePayerText` through credential labels. No chat-streaming state change was needed. Account suffixes and owner qualifiers stay separate from the parenthesized credential kind.

No provider ids, keys, RPC values, event or telemetry names, models, credentials or routing rules were changed. No key material is used to derive names. The tests use synthetic data and sentinels.

## D-66

The actual `ptah.help('agent')` text lives in `namespace-builders/system-namespace.builders.ts`. It documents the optional `nativeConnectionId` and the two literal id values with the requested explanations. The execution builder required no behavior change. The same wording fits the MCP property in `mcp-core/tool-description.builder.ts`. Only the three `ptah_agent_spawn` schema hashes changed, from `cdb866acdec69142` to `ff11a79d6f5c0c28`. The Antigravity declaration cap stayed at 1,400 bytes.

Backend display text outside MCP covers ACP authentication availability, the workspace resolver's missing-key message, the Antigravity CLI adapter's missing-key and credential-identity errors, and the memory curator's unsupported-provider message. Backend paths and the affected tests are listed below.

## Wording kept intentionally

- The key fields, storage actions and validation failures in the credential drawers, instance modal, setup service, ACP runtime and catalogue retain factual terms such as “Gemini API key”, “Claude API key”, “Codex API key” and “OpenAI API key”. Authentication, billing and install details retain “ChatGPT sign-in”, “Claude Code”, “Codex CLI”, “Antigravity CLI” and “agy”. The sibling hint distinguishes the key from the destination connection.
- CLI products remain named Claude, Codex and Antigravity in the lane roster, restored-run product labels, CLI setup instructions, MCP targets, capability enforcement, task discovery and harness health. These identify executables or products. Custom lane names and model names stay unchanged.
- Usage totals grouped by the shared canonical families `anthropic` and `antigravity` retain “Anthropic” and “Antigravity”. The fold combines payers, so choosing one would misattribute usage. Explicit connection rows use the map. An unresolved Claude account without a known credential retains its generic owner label. Plan-limit reader ids refer to CLI plans.
- Old words in source comments, historical test descriptions, fixtures exercising legacy host messages or labels, and the unrelated Claude API marketplace skill do not supply connection names. RPC credential-status metadata and profile identifiers stay untouched.


## Focused verification

- `npx jest --config libs/<project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` passed 6189 tests in 69 suites and all 4 snapshots. Results count the final run per spec. Both the effective tool list and the Antigravity declaration budget passed. The worktree served as the temporary directory after a default Jest cache write failed. Stale expected strings were updated and the affected suites rerun.
- `npx tsc --noEmit --project libs/<project>/tsconfig.spec.json` matched all baselines. Nonzero counts are outstanding failures. Chat, core, dashboard and shared use the supplied baselines. The remaining baselines were measured before editing. Additional baseline-only checks covered frontend/chat-streaming (160), frontend/setup-wizard (10), backend/agent-sdk (0) and backend/rpc-handlers (0). I launched the first MCP check before collecting the last baseline command's exit status. Final verification ran serially.
- `npx eslint <changed files>` exited 0 with 0 errors and 143 warnings across 93 TypeScript and HTML files. A truncated filename in an earlier invocation was corrected for the final run.
- The lane allowed focused commands only. No Electron visual comparison or E2E run was performed. The harness wording changes were checked by TypeScript and ESLint.

| Project under libs | Jest suites passed | Tests passed | Spec TS errors before | After |
| --- | ---: | ---: | ---: | ---: |
| shared | 4 | 81 | 0 | 0 |
| backend/acp-runtime | 1 | 72 | 0 | 0 |
| backend/auth-providers | 2 | 57 | 0 | 0 |
| backend/cli-agent-runtime | 1 | 68 | 0 | 0 |
| backend/memory-curator | 1 | 22 | 0 | 0 |
| backend/vscode-lm-tools | 4 | 171 | 0 | 0 |
| frontend/chat | 30 | 4544 | 395 | 395 |
| frontend/chat-ui | 2 | 74 | 21 | 21 |
| frontend/core | 4 | 342 | 117 | 117 |
| frontend/dashboard | 8 | 243 | 12 | 12 |
| frontend/memory-curator-ui | 1 | 37 | 22 | 22 |
| frontend/onboarding | 10 | 393 | 14 | 14 |
| frontend/ui | 1 | 85 | 16 | 16 |
| frontend/webview-e2e-harness | — | — | 6 | 6 |

## Changed files

94 implementation, test and snapshot files plus this report.

- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
- `libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.provider-session.spec.ts`
- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts`
- `libs/backend/memory-curator/src/lib/curator-llm/curator-activity-log.spec.ts`
- `libs/backend/memory-curator/src/lib/curator-llm/curator-activity-log.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts`
- `libs/frontend/chat/src/lib/components/molecules/mcp-server-list.component.spec.ts`
- `libs/frontend/chat/src/lib/components/molecules/mcp-status-chip.component.spec.ts`
- `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.spec.ts`
- `libs/frontend/chat/src/lib/components/molecules/notifications/auth-required-banner.component.ts`
- `libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-attention-source.service.ts`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.html`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-capability-view.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-capability-view.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-model-effort-popover.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lane-row-identity.component.spec.ts`
- `libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts`
- `libs/frontend/core/src/lib/services/connection-credential-labels.ts`
- `libs/frontend/core/src/lib/services/providers-commit.service.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-tile-details.model.spec.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/plan-tile-view.model.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-formatting.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.ts`
- `libs/frontend/memory-curator-ui/src/lib/components/diagnostics/memory-diagnostics-accordion.component.spec.ts`
- `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts`
- `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts`
- `libs/frontend/onboarding/src/lib/ready/connection-options.ts`
- `libs/frontend/onboarding/src/lib/ready/connection-readiness-banner.component.spec.ts`
- `libs/frontend/onboarding/src/lib/ready/connection-readiness-banner.component.ts`
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts`
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts`
- `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts`
- `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-ready-visual.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-providers.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-visual.e2e.spec.ts`
- `libs/shared/src/index.ts`
- `libs/shared/src/lib/providers/anthropic-api-lane-entry.spec.ts`
- `libs/shared/src/lib/providers/connection-display-names.ts`
- `libs/shared/src/lib/providers/entries/anthropic-api-lane-entry.ts`
- `libs/shared/src/lib/providers/entries/claude-cli-provider-entry.ts`
- `libs/shared/src/lib/providers/entries/codex-provider-entry.ts`
- `libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts`
- `libs/shared/src/lib/providers/provider-registry.spec.ts`
- `libs/shared/src/lib/providers/provider-session-registry.spec.ts`
- `.ptah/specs/TASK_2026_2443_4054/report-N1.md`
