# Issue #1588

## Root cause

Settings → Providers → Main agent opens the reassign popover from `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:158`. Its **Provider connection** select binds to `providerSelectOptions()` at `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.html:75`. The popover maps each label directly from `mainAgentProviderOptions` at `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.ts:122` and passes the effective route providers and saved driver at line 193.

The backend emits `not-installed` for missing provider-session CLIs at `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:204`. The Connections card reads that effective route status at `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:1244`. The selector already excludes uninstalled alternatives through its activatable-status filter. Its saved-driver exception at `libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts:74` kept Copilot selected and rendered the ordinary CLI login label even when the same status was `not-installed`. The component test reproduced that path. The card summary shows the current route and model, the scope badges list settings fields, and the setup wizard receives its connected IDs separately at `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:580`.

## Changes

- `libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts:79` adds “Not installed” to a CLI option when the effective route reports that status.
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts:633` covers the provider selector with uninstalled Copilot as an alternative, uninstalled Copilot as the selected driver, and connected Copilot as an alternative.

## Verification

Commands ran from the assigned worktree. In the commands below, `$providers` is `libs/frontend/chat/src/lib/settings/providers/` without the trailing slash.

```powershell
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath "$providers/main-agent-reassign-popover.component.spec.ts" -t 'keeps an uninstalled Copilot'
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath "$providers/main-agent-reassign-popover.component.spec.ts" "$providers/main-agent-section.component.spec.ts" "$providers/main-agent-scope-badges.component.spec.ts"
npx eslint "$providers/main-agent-options.ts" "$providers/main-agent-reassign-popover.component.spec.ts"
```

- `.ptah/tmp/1588-red.log` ended with 1 failure and 72 skipped before the fix. Expected “GitHub Copilot · CLI login · Not installed” and received “GitHub Copilot · CLI login”.
- `.ptah/tmp/1588-jest.log` ended with 3 suites passed, 90 tests passed, 0 snapshots.
- `.ptah/tmp/1588-eslint.log` had an empty tail and ESLint exited 0.
- `ptah_get_diagnostics` reported 387 errors across the owning project. The only diagnostic in the requested files was an existing missing `transportTimeout` in an unrelated `ClaudeAmbientStatusView` fixture in the popover spec. No diagnostics were reported in the changed helper or the new test.
- `gh issue view 1588` required GitHub CLI authentication. The full issue was retrieved via its [public GitHub page](https://github.com/Hive-Academy/PtahCode/issues/1588).

## Decisions

Kept the saved driver selectable and added the installation label from the same effective route consumed by the Connections card. Hiding every uninstalled provider would remove the saved selection from the control. An additional installation flag would duplicate the effective route verdict. The change is reversible in the option formatter.

## Open risks

The component test verifies the selector options and selected value. The original Linux Electron session and a rendered Electron screenshot were outside the focused verification run. The owning project still reports the unrelated TypeScript diagnostics above.

