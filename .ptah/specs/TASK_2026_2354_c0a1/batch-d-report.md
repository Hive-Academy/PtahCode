# Batch D — Renderer and docs

GitHub Copilot is offered from the host’s `providerSessionStatus.copilot` row and uses `copilot-cli` for the main-agent route. The settings card and wizard send users to terminal sign-in. The setup verification uses the native connection check. The main-agent model picker uses the existing provider-session catalogue path.

## Decisions

- Use the existing provider-session CLI flow for Copilot and Antigravity. Both entries use the same status and model contracts. The alternative was retaining the generic OAuth pane, which would offer an in-app login action for an external CLI. This is reversible in the wizard.
- Keep `copilot` as the system lane and exclude native provider sessions from Ptah CLI instances, consistent with the modal’s provider-session filter and the dedicated ACP lane. The alternate instance flow targets the separate Ptah CLI runtime. The modal filter is reversible.
- Show the migration notice when the effective route identifies the retired provider. The earlier draft put the notice in an external-auth branch that the removed provider could no longer reach. The UI placement is reversible.

## Changed files

- `apps/ptah-docs/src/content/docs/agents/cli-agents.md`
- `apps/ptah-docs/src/content/docs/getting-started/signing-in.md`
- `apps/ptah-docs/src/content/docs/providers/copilot.md`
- `apps/ptah-docs/src/content/docs/providers/index.md`
- `apps/ptah-docs/src/content/docs/troubleshooting/provider-errors.md`
- `apps/ptah-electron-e2e/src/design-preview/settings-advanced.fixtures.ts`
- `apps/ptah-electron-e2e/src/design-preview/settings-lanes.fixtures.ts`
- `apps/ptah-electron-e2e/src/design-preview/settings-overlays.shot.ts`
- `apps/ptah-electron-e2e/src/specs/thoth/skills.spec.ts`
- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.ts`
- `libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.ts`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.html`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/agent-orchestration-config.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.css`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.html`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/subagent-cache-ttl-setting.component.ts`
- `libs/frontend/core/src/lib/services/auth-state.service.spec.ts`
- `libs/frontend/core/src/lib/services/auth-state.service.ts`
- `libs/frontend/core/src/lib/services/providers-commit.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-commit.service.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts`
- `libs/frontend/core/src/lib/services/providers-orchestration-schema.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.orchestration.spec.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- `libs/frontend/core/src/lib/services/providers-settings.types.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-accent.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-formatting.ts`
- `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts`
- `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-cli-matrix.entries.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-orchestration.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-providers.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-visual.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts`

- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts`

- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts`

- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`

- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts`

## Added files

None.

## Deleted files

- `libs/frontend/chat/src/lib/settings/ptah-ai/copilot-auto-approve-toggle.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/copilot-auto-approve-toggle.component.spec.ts`

## Templates changed

- Provider setup wizard and credentials drawer tab, inline templates for native CLI sign-in and checks.
- Provider connection drawer, inline template with the retired sign-out event removed.
- Providers settings page, inline migration notice.
- `add-cli-instance-modal.component.html`, retired OAuth panel removed.
- `lanes-table-detail.component.html`, retired approval toggle row removed.

## Specs changed

- `skills.spec.ts`
- `settings-save-feedback.service.spec.ts`
- `add-cli-instance-modal.component.spec.ts`
- `credentials-tab.component.spec.ts`
- `provider-setup-wizard.component.spec.ts`
- `providers-settings.component.spec.ts`
- `agent-orchestration-config.component.spec.ts`
- `cli-matrix-rows.spec.ts`
- `cli-orchestration-matrix.component.spec.ts`
- `cli-orchestration-matrix.writes.spec.ts`
- `cli-permission-notes.spec.ts`
- `lanes-table-detail.component.spec.ts`
- `auth-state.service.spec.ts`
- `providers-commit.service.spec.ts`
- `providers-connection-setup.service.spec.ts`
- `providers-settings-state.orchestration.spec.ts`
- `providers-settings-state.service.spec.ts`
- `brand-slugs.spec.ts`
- `settings-orchestration.e2e.spec.ts`
- `settings-providers.e2e.spec.ts`
- `settings-visual.e2e.spec.ts`
- `connection-kind.spec.ts`
- `provider-connection-card.component.spec.ts`

## Verification

An initial core Jest run failed at a duplicated declaration in the inherited auth-state edit and an empty auth-state spec. Both were corrected before rerunning. The scoped Ptah diagnostics returned unavailable after 45 seconds. Focused commands ran sequentially. Logs are in .ptah/tmp/batch-d.


- `npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/core/src/lib/services/providers-commit.service.spec.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.orchestration.spec.ts` — Fail (exit 1).
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/agent-orchestration-config.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.spec.ts` — Pass.
- `npx.cmd jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/ui/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project libs/frontend/webview-e2e-harness/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/webview-e2e-harness/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` — Pass.
- `npx.cmd tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` — Pass.
- `npx.cmd eslint apps/ptah-electron-e2e/src/design-preview/settings-advanced.fixtures.ts apps/ptah-electron-e2e/src/design-preview/settings-lanes.fixtures.ts apps/ptah-electron-e2e/src/design-preview/settings-overlays.shot.ts apps/ptah-electron-e2e/src/specs/thoth/skills.spec.ts libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.ts libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.spec.ts libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.html libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/agent-orchestration-config.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.html libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/subagent-cache-ttl-setting.component.ts libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts libs/frontend/core/src/lib/services/providers-commit.service.spec.ts libs/frontend/core/src/lib/services/providers-commit.service.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/core/src/lib/services/providers-orchestration-schema.ts libs/frontend/core/src/lib/services/providers-settings-state.orchestration.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings.types.ts libs/frontend/dashboard/src/lib/components/provider-account-card/provider-accent.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-formatting.ts libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.spec.ts libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-cli-matrix.entries.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-orchestration.e2e.spec.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-providers.e2e.spec.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts` — Pass.
- `$env:GOGC='30'; $env:GOMEMLIMIT='512MiB'; npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/auth-state.service.spec.ts libs/frontend/core/src/lib/services/providers-commit.service.spec.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.orchestration.spec.ts` — Pass.
- `npx.cmd eslint libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-visual.e2e.spec.ts` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` — Fail (exit 2).
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts` — Pass.
- `npx.cmd tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — Pass.
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.spec.ts` — Pass.
- `npx.cmd eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts` — Pass.
- `npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts` — Pass.
- `npx.cmd eslint libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts` — Pass.

The first core Jest invocation used `$p='libs/frontend/core'; $specs=Get-ChildItem "$p/src/lib/services" -Filter '*.spec.ts' | Where-Object Name -In 'auth-state.service.spec.ts','providers-commit.service.spec.ts','providers-connection-setup.service.spec.ts','providers-settings-state.service.spec.ts','providers-settings-state.orchestration.spec.ts'; npx.cmd jest --config "$p/jest.config.ts" --runInBand --coverage=false --runTestsByPath $specs.FullName`. It failed before four suites could run. The interim retry passed 312 tests and exposed two stale expectations and an esbuild out-of-memory failure. The bounded-memory retry passed all 433 tests.

The main chat run passed 449 tests, the Providers page rerun passed 103, and the branding run passed 49. Renderer app and Electron E2E TypeScript checks passed. The first core and chat library typechecks found the inherited `AnthropicProviderInfo.providerSession` assumption. The renderer now resolves the profile from the provider ID, and both library reruns passed.

Spec typechecks still report existing fixture and mock typing errors, older target settings for regular expressions and BigInt, and the harness’s `import.meta` module setting. No Batch C legacy exports appeared in the frontend typecheck logs. The first ESLint pass reported 31 warnings and zero errors. ESLint skipped `@nx/enforce-module-boundaries` because no cached graph was available.

The final card suite passed 51 tests, including the signed-out Copilot action. The connection-kind and feedback rerun passed 54 tests. The additional lint checks passed. Ptah reported no active browser session, so no Electron screenshot was captured.

## Outstanding integration verification

- Electron visual review and Angular template compilation belong to the coordinator. PATH resolves a VS Code Copilot shim. A live turn through a signed-in official CLI, live model selection, and live usage remain unverified.
- Batch C owns retired backend auth exports and routes, the retired-provider guard, and the host permission flag cleanup.
- The shared usage-ledger follow-up belongs to P2.
