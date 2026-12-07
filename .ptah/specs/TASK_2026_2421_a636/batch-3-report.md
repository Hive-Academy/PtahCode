# Batch 3 report: TASK_2026_2421_a636 (onboarding "Get ready" provider step)

Frontend developer, B3. Write set: `libs/frontend/onboarding/src/lib/ready/` only. No git actions.
Skills loaded: angular-frontend-patterns, angular-developer.

## Files (worktree `C:\projects\PtahCode\.claude-worktrees\cli-onboarding-guide`)

- MODIFIED `libs/frontend/onboarding/src/lib/ready/connection-options.ts`
  - `CONNECTION_OPTIONS` is now built from `CLI_SETUP_PROVIDER_IDS` and `cliSetupEntry()` (A1/A3), which gives 5 cards: Claude Code, Codex, Antigravity, GitHub Copilot and Kimi Code.
  - A small `PRESENTATION` map keeps what the catalog does not hold: description, icon (`Github` and `Bot` were added for Copilot and Kimi), panel test id, dialog intro, tablist label and docs label.
  - Install-dialog commands come from the catalog's `manualCommands`, and tabs are derived in catalog order. Codex now has native `unix`/`windows` tabs ahead of npm/brew, which closes the B1 note.
  - Antigravity, Copilot and Kimi get a "Sign in" tab with `startCommand`.
  - `ANTIGRAVITY_INSTALL_COMMANDS` and `ANTIGRAVITY_SETUP_DOCS_URL` are derived from the catalog. `installCommandsFor(id)` was added.
  - Removed: `PROVIDER_SESSION_CONNECTION_OPTIONS`, `offeredConnectionOptions` and `ConnectionOption.providerSession`. Nothing outside onboarding used them, as a grep confirmed.
  - `CONNECTION_OPTION_LIST` now returns every catalog option (see Decisions).
- MODIFIED `provider-readiness.derive.ts`
  - `ProviderKind = CliSetupProviderId`.
  - Exported `ProviderSessionKind`, `PROVIDER_SESSION_KINDS` (antigravity, copilot, kimi) and `isProviderSessionKind`.
  - `PROVIDER_NAMES` comes from the catalog's `displayName`. Copilot and Kimi now map through `deriveSelection` and `deriveChosen`.
- MODIFIED `provider-readiness.store.ts`
  - Added `copilot` and `kimi` computeds, built the same way as `antigravity` from `auth.providerSessionRow(id)` → `providerSessionStatus`. `chosen` includes all three session kinds.
  - Added `readiness(kind)`.
  - Added `recheckProvider(kind): Promise<boolean>`, which re-reads only that provider and resolves `state === 'ready'`. Session kinds use `auth:getAuthStatus`. Claude and Codex use one `start(kind, 'recheck')` cycle.
- MODIFIED `ready-connection-step.page.ts`: panels use `store.readiness(id)`. Each panel gets a cached per-provider `signInCheck = () => store.recheckProvider(id)`. The guide's `(recheck)` reaches the page's existing `recheck()` through the panel.
- MODIFIED `provider-panel.component.ts`
  - New input `signInCheck`.
  - `missing` (when not bundled) shows a `ready-install-guide` block with `<ptah-cli-setup-guide phase="missing">`. That gives "Install for me", live log, Cancel, manual copy commands, docs link and troubleshooting. The "How to install" modal button stays.
  - `signed-out` shows `<ptah-cli-setup-guide phase="signed-out">` for Claude, Antigravity, Copilot and Kimi: Sign in, next steps, and the A6 last step from the catalog. The copyable sign-in or start command stays below it as "Prefer to do it yourself?". The Claude named-account link and the Claude error/doctor block are unchanged.
  - Codex `signed-out`/`stale` keeps `ptah-codex-sign-in-block` as the primary path and adds the guide below it, which offers "Use a terminal instead".
  - The error block is now shared by all session kinds.
  - The guide receives `platform` from the panel input (`isCliSetupPlatform`).
- MODIFIED `install-guide-modal.component.ts`: the intro now starts with "The easy way: close this and press **Install for me** on the X card…". The manual instructions stay.
- MODIFIED `connection-readiness-banner.component.ts`: `COPY` covers `copilot-cli` and `kimi-cli` through a `sessionCopy(name)` helper, and Antigravity uses the same helper with the same text as before. This was needed because `COPY` is a `Record<ProviderKind, …>`.
- Specs MODIFIED:
  - `connection-choice.component.spec.ts`: the real list has 5 cards and 3 columns. A new test checks that the install guides are derived from the catalog, including the Codex native tabs.
  - `provider-panel.component.spec.ts`: `CliSetupService` stub plus 10 new tests:
    - 5 missing-state tests, one per provider
    - bundled Codex has no guide
    - 4 signed-out tests checking Sign in → `openSignIn` and `watchSignIn(id, check)`
    - Codex keeps the in-app block primary and offers the terminal as secondary
    - a guide recheck emits the panel's `recheck`
  - `provider-readiness.derive.spec.ts`: Copilot and Kimi mapping, selection and chosen, plus the session-kind set.
  - `provider-readiness.store.spec.ts`: Copilot and Kimi rows, `readiness()`, and `recheckProvider` for a session (auth only), Claude (Claude only), Codex, and off Electron.
  - `ready-connection-step.page.spec.ts`: store mock extended, `CliSetupService` stub, 5-provider intro, announcements and columns. The old "no Antigravity card without a host row" test is replaced. New tests: every catalog card exists, a missing Copilot card shows Install for me plus its manual commands, and Kimi's Sign in polls `recheckProvider('kimi-cli')`.

## Verification (focused, worktree root)

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath` on 7 ready specs (connection-choice component/store, provider-panel, derive, store, ready-connection-step page, readiness banner) | 7 suites, 180/180 passed (`.ptah/tmp/b3-jest.log`) |
| `npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.spec.json` | 14 errors, all in files this batch did not touch and already present on main: BigInt target in shared/worker-protocol, `analyze-workspace.page.spec.ts`, `onboarding-workspace.store.spec.ts`, and `onboarding-ready-host.guard.spec.ts`, which `git diff main` shows unchanged. No errors in changed files. |
| `npx eslint <12 changed files>` | 0 errors, 31 warnings. The warnings are `explicit-member-accessibility`, a style already present across these files (for example `available` and `claude` on main). |

Not run:

- `typecheck-templates`: lanes may not use nx. The coordinator has to run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`, because the panel template changed.
- Electron screenshots: D6 requires them at completion. They belong to the coordinator or visual review.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Show all 5 cards unconditionally; drop the "only with a host status row" filter | keep the filter | Get ready is Electron-only (`onboarding-ready-host.guard.ts`), so the filter had no non-Electron role. The brief says to keep it only if non-Electron needs it. D7/A1 asks for 5 cards. | yes |
| `recheckProvider` re-reads one provider, not all | reuse `refresh('recheck')` | It runs every 5 s during a sign-in watch, and a full recheck would also announce all 5 cards each time | yes |
| Keep the copyable sign-in command beside the guide | fold it into the guide only | The guide shows no sign-in command when `available` is false or the terminal launch fails, and the brief says no capability may be removed | yes |
| Pass the panel's `platform` to the guide | let the guide read `VSCodeService` | Both have the same source (the page reads `config().platform`). This keeps the panel testable without a VSCodeService. | yes |

## Deviations and notes

1. Files edited outside the brief's named list but inside the write set: `ready-connection-step.page.ts` and its spec, and `connection-readiness-banner.component.ts`. Widening `ProviderKind` made them fail to compile, and the page owns the card-to-store wiring.
2. Prettier was run on `provider-panel.component.ts` and re-indented the existing status-row block (whitespace only). lint-staged would make the same change on commit.
3. In Electron, a session card whose profile the host does not admit shows "Could not check", because `deriveProviderSessionReadiness` treats a null row after load as an error. This is the behaviour Antigravity already had. Electron admits copilot through a separate probe and kimi through `authLane` (`apps/ptah-electron/src/di/provider-session-composition.ts:614`), so all 5 rows are expected.
4. While a sign-in watch runs, each Claude or Codex `recheckProvider` call increments `activeRechecks`, so the page's Re-check button reads "Checking..." for the moment of each 5 s poll. Session kinds do the same through `recheckProviderSessions`. This is cosmetic, and a follow-up could add a silent variant.
5. Selecting Copilot or Kimi as the main connection goes through the existing `settings.activateConnection(id, …)`, which takes any provider id. That path has not been exercised end to end. It should be checked in the Electron review.
