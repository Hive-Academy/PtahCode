# B9d: Agents and lanes on a remote client
Scoped UI work complete; follow-up required outside the write set. Existing uncommitted batches preserved; host unchanged.

| Control | Method | Blocked | Now on a phone |
|---|---|---|---|
| Add/edit/delete instance; tiers; instance enable/model/effort | ptahCli:create/update/delete | Yes | Disabled; handlers guarded; one shared matrix notice |
| Install and Sign in | agent:installCli / agent:openCliSignIn | Yes | Actions absent; static installation note/docs remain |
| Claude account choice | provider:setAccountSelection | Yes | Selection guarded; existing Electron-only visibility retained |
| Cursor key save/remove | agent:setConfig.cursorApiKey | Field | Entry hidden; standalone status readable with notice, no form/write |
| System lane enable/order/model/effort, max concurrent, safe defaults | agent:setConfig | No, permitted fields | Available |
| Full-access permission choice/reset | agent:setConfig permission transition | Escalation only | Escalation disabled/guarded; saved full access remains readable |
| Detect/test/status/catalog | agent:detectClis/getConfig/listCliModels/getCliInstallState; ptahCli:list/listModels/testConnection; provider:listAccounts/getAccountStatus/getAccountUsage | No | Retained; core re-detect caveat below |
| CLI models error/Retry | settings:get key ptahCliAgents | Key | Error/Retry row removed; core read still needs a fix |
| B9c Main agent, drawer, Accounts, background roles | auth:saveSettings; provider:setAccountSelection; settings:set; credential methods | Yes | Remote-state specs added for disabled/absent controls, notices and no blocked writes |

Files changed (relative to libs/frontend/chat/src/lib/settings/):
- `ptah-ai/cli-orchestration-matrix.component.ts`
- `providers/agents-routing-settings.component.ts`
- `ptah-ai/lanes-table.component.ts`
- `ptah-ai/lanes-table.component.html`
- `ptah-ai/lanes-table-detail.component.ts`
- `ptah-ai/lanes-table-detail.component.html`
- `ptah-ai/lanes-add-more-strip.component.ts`
- `ptah-ai/claude-lane-account-cell.component.ts`
- `ptah-ai/cursor-credential-popover.component.ts`
- `ptah-ai/cursor-credential-popover.component.html`
- `providers/add-cli-instance-modal.component.ts`
- `providers/add-cli-instance-modal.component.html`
- `ptah-ai/cli-lane-default-cell.component.ts`
- `ptah-ai/lanes-max-concurrent.component.ts`
- `ptah-ai/lanes-redetect-button.component.ts`
- `ptah-ai/lanes-section-header.component.ts`
- `ptah-ai/cli-orchestration-matrix.writes.spec.ts`
- `providers/agents-routing-settings.component.spec.ts`
- `ptah-ai/cursor-credential-popover.component.spec.ts`
- `providers/main-agent-reassign-popover.component.spec.ts`
- `providers/connection-detail-drawer.component.spec.ts`
- `providers/accounts/accounts-tab.component.spec.ts`
- `providers/provider-consumer-assignments.component.spec.ts`
- `ptah-ai/cli-lane-default-cell.component.spec.ts`
- `ptah-ai/lanes-add-more-strip.component.spec.ts`
- `ptah-ai/lanes-table.component.spec.ts`
- Deliverable: `.ptah/specs/TASK_2026_2628_bcd7/b9d-report.md`; command output: `.ptah/tmp/b9d.log`.

Checks (cwd is this worktree; exact commands; output retained in the log):
`node scripts/verify.mjs --exec --task b9d -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts > .ptah/tmp/b9d.log 2>&1` — exit 1; 6/7 suites, 360/361 tests passed; new drawer fixture had an invalid input (fixed).
`node scripts/verify.mjs --exec --task b9d -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-add-more-strip.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.spec.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-max-concurrent.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-redetect-button.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-section-header.component.spec.ts >> .ptah/tmp/b9d.log 2>&1` — exit 1; 10/12 suites, 390/392 tests passed; drawer needed a custom connection and permission label expectation needed “Plan only” (fixed).
`node scripts/verify.mjs --exec --task b9d -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts >> .ptah/tmp/b9d.log 2>&1` — exit 0; 2/2 suites, 131/131 tests passed. All 17 distinct focused suites have passing results after fixes; existing desktop tests retained.
`npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json >> .ptah/tmp/b9d.log 2>&1` — exit 0; 0 errors.
`npx eslint libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.html libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.html libs/frontend/chat/src/lib/settings/ptah-ai/lanes-add-more-strip.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.html libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.html libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-max-concurrent.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-redetect-button.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-section-header.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/accounts/accounts-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-add-more-strip.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts >> .ptah/tmp/b9d.log 2>&1` — exit 0; 0 errors, 36 warnings; module-boundary rule skipped because no cached ProjectGraph exists.
`npx prettier --check libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/cursor-credential-popover.component.html libs/frontend/chat/src/lib/settings/ptah-ai/lanes-max-concurrent.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-redetect-button.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/lanes-section-header.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts >> .ptah/tmp/b9d.log 2>&1` — exit 0; 8/8 files formatted at HEAD pass.
Ptah scoped diagnostics: no errors in requested production files; 386 sibling errors from its broader compiler coverage. The required library-only tsc passed.
Formatting eligibility: read-only git show HEAD:<file> plus Prettier check API; eligible files formatted via Prettier API, exit 0 (8 files). Remaining 18 files were already unformatted at HEAD and were not globally reformatted.

Decisions:
- Loaded ui-ux-designer and angular-frontend-patterns skills; neither was missing. Followed B9c shared notice and method availability; commented field/key-specific remote checks.
- Added compact-only 44px native control targets and 16px input/select classes; desktop behavior retained. Values and permitted system-lane operations remain accessible.
- Remote setup guides use static notes/docs instead of mounting the installer action. Full-access escalation and reset are blocked before emitting a write.

Left / coordinator action:
- Required no-CLI-model-read behavior remains incomplete: ProvidersSettingsStateService.refresh(), redetectClis() and refreshCliModels() in libs/frontend/core/src/lib/services/providers-settings-state.service.ts still send settings:get {key: 'ptahCliAgents'}. That service is outside this write set. Agents routing now suppresses its CLI-model error/Retry, but initial refresh and re-detect can still send this blocked read.
- cli-tier-mapping-modal* and cli-setup/* actually live under settings/providers/, not the allowed settings/ptah-ai/ paths. Left those files untouched; guarded matrix entry points and avoided remote installer mounting. Direct-use hardening and compact sizing there need an expanded write set.
- B9c core enhancement/intern read suppression remains outside scope. New background-role specs cover the existing UI guards, not removal of core reads.
- No visual check in this lane, as instructed. Coordinator must check rendered phone/desktop layouts and compact targets.
