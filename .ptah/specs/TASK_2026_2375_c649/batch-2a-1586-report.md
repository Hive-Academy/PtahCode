# Batch 2a — #1586 Memory curator / Setup picker

Status: DONE (scope: #1586 only). Focused checks pass. The orchestrator still has to run `npm run verify` and `typecheck-templates`.

## Changes

- `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts`
  - The picker now keeps excluded providers in the list instead of dropping them. Each one is labelled
    " (not supported here)" and marked `disabled: true`, so it cannot be selected. The native `<option [disabled]>`
    and the rich `PtahSelectOption.disabled` both honour the flag.
  - The pinned (saved) excluded provider keeps its label but stays enabled, as before.
  - The `excludedProviders` doc comment is updated.
  - Only one consumer passes `excludedProviders`: `provider-consumer-assignments.component.ts:279`. No other caller
    changes behaviour.
- `libs/shared/src/lib/providers/retired-provider-ids.ts` (new) and its export in `libs/shared/src/lib/providers/index.ts`
  - Adds `retiredProviderSuccessor(id)`, which maps `kimi-code` to `KIMI_CLI_PROVIDER_ENTRY`. The registry still
    does not know `kimi-code`.
  - Adds `unknownSetupProviderDetail(id, name)`, which builds the shared wording for the `provider-unknown` cause.
  - `@ptah-extension/shared` is the lowest lib that both chat and onboarding import through public entry points.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
  - `setupModelIssue` now uses the shared helper for `provider-unknown`.
  - `providerReadiness` takes a new `roleName` argument (default "This role"). Its message reads
    "`<role>` cannot run on X", replacing the hardcoded "Memory curation cannot run on X".
  - Comments now say the picker lists unsupported providers disabled.
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`: `readinessFor` passes
  `row.name` ("Setup", "Memory curator" or "Enhancement").
- `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts` and `analyze-skills.page.ts`: both pages use
  the shared helper for `provider-unknown`.
- Specs:
  - `retired-provider-ids.spec.ts` (new).
  - Picker spec: a non-pinned excluded option is disabled with the reason; a connected `kimi-cli` is disabled; the
    pinned excluded option stays enabled.
  - `provider-consumer-rows.spec.ts`: retired `kimi-code` message, generic unknown-id message, Enhancement wording.
  - `provider-consumer-assignments.component.spec.ts`: Codex is listed disabled for Setup and the curator; message
    text updated.
  - `analyze-skills.page.spec.ts`: step 4b covers the retired-id message.

Resulting message for a stored `kimi-code`: "Setup uses kimi-code, a retired provider id. Its replacement, Kimi Code,
runs only as a chat provider, which Setup cannot use. Choose another provider."

## Verification

All logs are in `<worktree>/.ptah/tmp/`.

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath .../retired-provider-ids.spec.ts`
  passed: 1 suite, 3 tests (`1586-shared.log`).
- `npx jest --config libs/frontend/ui/jest.config.ts ... provider-model-picker.component.spec.ts` passed: 80 tests
  (`1586-ui.log`).
- `npx jest --config libs/frontend/chat/jest.config.ts ... provider-consumer-rows.spec.ts provider-consumer-assignments.component.spec.ts`
  passed: 2 suites, 47 tests (`1586-chat.log`). The first run failed 2 old assertions that expected Codex to be
  hidden. They now assert the option is disabled.
- `npx jest --config libs/frontend/onboarding/jest.config.ts ... analyze-skills.page.spec.ts analyze-workspace.page.spec.ts`
  passed: 2 suites, 108 tests (`1586-onboarding.log`).
- `npx eslint <12 changed files>` exited 0 with 0 errors (`1586-eslint.log`).
  - It printed 3 `max-lines` warnings. They come from files that were already over the limit.
  - `@nx/enforce-module-boundaries` was skipped because no cached ProjectGraph was available.
- Not run, as the brief directs (the orchestrator runs them):
  - `npm run verify -- -t lint,typecheck -p shared,ui,chat,onboarding`;
  - `typecheck-templates` for the renderer, needed because of the picker template change (`[disabled]` on `<option>`).

## Decisions

1. **The retired-id copy does not tell the user to choose Kimi Code for Setup.** The brief's example said "Choose Kimi
   Code (CLI) or another provider". But decisions.md #8 keeps provider sessions unsupported for Setup, so that
   advice would send the user to a disabled option. The message names the replacement, says Setup cannot use it,
   and points to another provider. If a retired id ever maps to a non-session successor, the helper says "Choose
   `<successor>` or another provider". Reversible: wording only.
2. **The helper lives in `@ptah-extension/shared`, next to the provider entries.** The two other options were a
   copy in each lib, or `@ptah-extension/core`. Shared is the lowest common public entry point and already owns
   `KIMI_CLI_PROVIDER_ENTRY`. Reversible.
3. **The pinned excluded provider stays enabled.** This keeps the earlier behaviour: the control still shows its
   saved value, and readiness blocks the save.
4. **The `roleName` argument of `providerReadiness` defaults to "This role".** This keeps the signature
   backward-compatible.

## Open risks

- `@nx/enforce-module-boundaries` was skipped in the local eslint run. `npm run verify -t lint` will run it.
- The picker template changed, so `typecheck-templates` (ptah-extension-webview) must still run.
- The orchestrator still has to run the full chat and ui suites. Other specs might assert that excluded providers
  are absent. A search for `excludedProviders` and "not supported here" found no other consumer.
