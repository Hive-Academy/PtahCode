# Batch 4 report — TASK_2026_2421_a636

Frontend developer, B4 (the Settings provider wizard's CLI step). No git actions taken. Skills loaded: angular-frontend-patterns, angular-developer.

## Files

Worktree root: `C:\projects\PtahCode\.claude-worktrees\cli-onboarding-guide`

- MODIFIED `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`
  - Imports `CliSetupGuideComponent` (relative path, same lib), `CliSetupService` (`@ptah-extension/core`) and `isCliSetupProviderId` / `CliSetupProviderId` (`@ptah-extension/shared`).
  - `cliGuideProviderId` maps the selected registry id through `isCliSetupProviderId`. Providers outside the catalog get `null` and keep today's branches.
  - `cliGuidePhase` is a `linkedSignal` over (id, auth mode, externalAuth):
    - signed in → `null`
    - `cli` mode with `cliInstalled === false` → `'missing'`
    - otherwise → `'signed-out'`
    - `oauth` mode (Codex) → `'signed-out'`, so the guide offers the terminal only as the second path
    - while a check is `in-flight`, it keeps the previous phase for the same id. This means the guide, and the sign-in watch it owns, is not remounted every 5 s.
  - `cliGuide` combines the id and phase for one `@if (...; as guide)`, so a phase change updates the same guide instance.
  - `cli` case: for a catalog id, it shows a status line (the testids `wizard-cli-not-installed` and `wizard-cli-signed-out` are kept), then `<ptah-cli-setup-guide [providerId] [phase] [signInCheck]="cliSignInCheck" (recheck)="emitExternalAction('cli-check')">`, then **Check again** (`wizard-cli-check`, busy while in flight).
    - "Open login" (`cli-login`) is replaced by the guide's Sign in. It stays only where `CliSetupService.available` is false (VS Code/CLI hosts, where the guide hides Sign in), so no capability is lost.
    - The non-catalog branches are unchanged, except that the dead Copilot-only copy branch was removed: Copilot is now always in the catalog.
  - `oauth` case (Codex): the in-app **Sign in with …** (`codexSignIn.start()` through the `sign-in` action) stays primary. The guide is embedded below it in the `signed-out` phase, where it renders "Use a terminal instead". The "Waiting for sign-in…" branch does not replace the guide while the guide's own re-check is pending (`cliCheckPending`).
  - `cliSignInCheck`:
    - It emits `cli-check`, which is the step's existing status check (claude-cli → `auth:getAuthStatus` + `provider:getAmbientClaudeStatus refresh:true`; Copilot → `auth:checkConnection` first; Antigravity/Kimi/Codex → `auth:getAuthStatus`).
    - It resolves `true` or `false` from the first settled `externalAuth` value that is newer than the request.
    - It resolves `false` after a 45 s timeout (the host's Copilot check allows 35 s) or when the wizard is destroyed. Every timer is cleared on settle, and `ngOnDestroy` settles all pending checks.
- MODIFIED `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts`
  - Provides a `CliSetupService` stub with no RPC.
  - The two old CLI tests are replaced, and new tests are added:
    - Copilot signed-out guide plus Check again, and the guide disappears on signed-in
    - missing-phase guide for antigravity/kimi/copilot (`it.each`)
    - Claude: the guide replaces Open login, and `recheck` → `cli-check`; also the missing phase and signed-in
    - Open login is kept when `available` is false
    - `signInCheck`: emits `cli-check`, keeps the same guide instance through in-flight, resolves false, then true
    - `signInCheck` resolves false on destroy
    - Codex in-app sign-in stays primary, with the guide second
- MODIFIED `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts`
  - The claude-cli message (`cli-login` and other non-check actions) is now `CLAUDE_CLI_SIGN_IN_STEPS`: "Run claude in your terminal … then choose Check again. If Claude Code is missing, choose Install for me, or run the official native installer from the setup guide."
  - The npm reference and the now-unused `CLAUDE_CODE_NPM_INSTALL_COMMAND` import are removed. The constant itself still exists in `claude-code-commands.ts`.
- MODIFIED `libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts`
  - New test: the Claude CLI login message mentions Install for me and the native installer, does not mention npm, and makes no RPC.

`provider-setup-wizard.stored-key.spec.ts` needed no change; it passes with the real root `CliSetupService`.

## Verification (focused, from the worktree root)

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath .../provider-setup-wizard.component.spec.ts .../provider-setup-wizard.stored-key.spec.ts` | 2 suites, 80/80 passed (`.ptah/tmp/b4-chat-jest.log`) |
| `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath .../providers-connection-setup.service.spec.ts` | 1 suite, 92/92 passed (`.ptah/tmp/b4-core-jest.log`) |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` | exit 2. There are many errors across the project, and they already exist on HEAD. The only two in the wizard spec (lines 444 and 544: `.value` on `Element`, `NodeListOf` cast) are in old code, at HEAD lines 521/1540-equivalent. The new spec code adds none. |
| `npx eslint <4 changed files>` | 0 errors. 2 `max-lines` warnings (wizard, connection-setup service) were already present: both files were already over 700 lines. |

Not run (lanes may not use nx): `typecheck-templates`. The coordinator must run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`, because the wizard template changed. The Jest run does compile the template (JIT), and the bindings to the guide's inputs resolved.

## Design and states

- No design handoff exists (D6). The guide is B1's component. Wrapper copy and the button use the existing `ptahButton` and Tailwind classes from the same template.
- States:
  - missing (install guide, `role="alert"` line)
  - signed-out (Sign in, next steps and watch, all inside the guide)
  - in-flight (Check again busy; guide kept mounted)
  - signed-in (guide removed, "Signed in", Continue enabled)
  - Codex failed or in-flight (existing copy is kept)

## Deviations

1. **Wizard size.** The plan placed the change in `provider-setup-wizard.component.ts`, and the write set limits B4 to that file, which already carries a `max-lines` warning. The wizard grows by about 120 lines: the phase `linkedSignal`, the sign-in check waiter, and the template. A later cleanup could move the check waiter into a small helper, outside this batch's write set.
2. **`CliSetupService` is injected into the wizard** only to read `available`. That decides whether the legacy "Open login" still shows. The wizard still makes no RPC call.
3. **Codex guide placement.** Codex uses the wizard's `oauth` mode, not `cli`, so its guide sits in the `oauth` case, below the in-app button.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| `signInCheck` = emit `cli-check` + await the next settled `externalAuth` input | new parent input (parent `providers-settings.component.ts` is outside the write set) | wizard "performs no RPC itself" (file header); parent `wizardExternalAuth` computed makes a new object per store change | yes |
| Keep the last phase during `in-flight` | let phase follow `cliInstalled` (null in flight → flicker missing↔signed-out, remount kills watch) | `performExternalAuth` sets `cliInstalled: null` while loading | yes |
| Keep "Open login" only when `!CliSetupService.available` | remove everywhere (loses the VS Code path, since the guide hides Sign in there) | guide hides Sign in when `!service.available` | yes |

## Out-of-scope notes

- None needed in the B1 guide. During each 5 s poll, the parent's "Waiting for external sign-in…" status line (`providers-settings.component.ts:501`) flashes while `cli-check` is loading. That is cosmetic, and the file is outside the B4 write set.
