# B9d fix: remote CLI model reads
Remote clients skip the blocked ptahCliAgents read; desktop reads remain enabled.
## Changes
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts:244,1118,1237`: inject VSCodeService; key-specific remote guard in refreshCliModels and redetectClis. Initial refresh inherits the guard.
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts:294,318`: remote direct/initial/re-detect read suppression, no section error, permitted re-detect reads, and desktop read assertions.
- `libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.ts:115,149,264`: suppress remote mapping error/Retry and guard retryMappings.
- `libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.spec.ts:163`: remote error/Retry absence and no refresh call; existing desktop Retry tests retained.
- Prettier applied to these four files; earlier batch behavior retained, no other source files edited.
## CLI setup audit
- providers/cli-setup/cli-setup-action.component.ts delegates install/sign-in to CliSetupService; no direct RPC.
- core/services/cli-setup.service.ts:115,185,301 already excludes remote clients before agent:installCli / agent:openCliSignIn; available gates rendered actions.
- providers/cli-setup/cli-setup-guide.component.ts uses local clipboard, static commands/docs and the guarded action component. No changes needed.
- The brief's ptah-ai/cli-setup path has no matching frontend files; actual files are under providers/cli-setup.
## Verification
All command output: `.ptah/tmp/b9d-fix.log`. Commands ran from this worktree; F below means these exact four paths:
`F="libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.ts libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.spec.ts"`
- `npx prettier --write $F` — exit 0.
- `node scripts/verify.mjs --exec --task b9d-fix -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.spec.ts` — exit 0; modal 20/20; chat roots excluded core.
- `node scripts/verify.mjs --exec --task b9d-fix -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts --roots libs/frontend/core` — exit 1; roots resolved relative to chat.
- Same preceding command with `--roots ../core` — exit 1; 169/171 pass, including all new cases. Two existing eligibility tests expect ready data while background refresh is loading; left unchanged.
- Same corrected command plus `--testNamePattern 'ptahCliAgents|re-detects'` — exit 0; 7 pass, 164 skipped.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — exit 0.
- `npx eslint $F` — exit 0; service max-lines warning; module-boundary rule skipped without cached graph.
- `npx prettier --check $F` — exit 0.
- Ptah scoped production diagnostics: no requested-file errors; 493 sibling errors from broader coverage. Dependency graph remained building; scoped usage search inspected modal callers.
## Open points
- Coordinator: resolve the two eligibility test failures before treating the full core suite as green.
- Remote direct modal use suppresses the mapping error/Retry; its existing loading placeholder remains. HTML was outside the write set; matrix already guards remote opening.
- No visual check in this lane, as instructed.
- Loaded repository ui-ux-designer and angular-frontend-patterns skills; neither missing. Existing Angular conventions retained.
## Clarifications Needed
None.
