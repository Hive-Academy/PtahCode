# Sign-in poll flicker fix

Background sign-in polls are now silent: no busy, "Checking..." or "Waiting for external sign-in..." state. User-initiated Re-check and Check again keep their feedback.

## Files (libs/frontend only)
- core/services/providers-settings-sections.ts: `readSection(..., silent)`. A silent read sets no `loading` state and keeps the last value on failure.
- core/services/providers-connection-setup.service.ts: `performExternalAuth(..., { silent })`. Silent applies to `cli-check` only. It skips the `loading`/`in-flight` store write. It refreshes connections and route only when the result is signed-in.
- core/services/providers-settings-state.service.ts: passes `options` through.
- chat/.../provider-setup-wizard.component.ts: `externalActionRequested` carries an optional `silent: true`. `cliSignInCheck` (the poll) emits it. The user's "Check again" does not.
- chat/.../providers-settings.component.ts: `externalAction(..., silent?)` forwards `{ silent: true }`. Without the flag the call is identical to before.
- onboarding/.../provider-readiness.store.ts: `recheckProvider(kind, { silent })`. A silent poll does not touch `activeRechecks`/`rechecking()` or `sessionReading`, and does not flag read failures.
- onboarding/.../ready-connection-step.page.ts: the guide's sign-in check calls `recheckProvider(kind, { silent: true })`.

## Specs updated/added
- providers-connection-setup.service.spec.ts: a user check shows loading; a silent check does not; silent refreshes hooks only when signed-in.
- provider-readiness.store.spec.ts: user recheck raises `rechecking()`, silent does not (provider-session and Claude paths).
- ready-connection-step.page.spec.ts: the poll calls `recheckProvider(kind, { silent: true })`.
- provider-setup-wizard.component.spec.ts: the poll emits `silent: true`.

## Results (logs in .ptah/tmp/flicker-*.log)
- jest core: 93 passed. onboarding (2 suites): 57 passed. chat (wizard + providers-settings): 172 passed.
- tsc --noEmit tsconfig.lib.json for core, onboarding and chat: clean.
- eslint on the changed source files: 0 errors (existing accessibility-modifier warnings only).

## Notes
- Silent Claude/Codex rechecks still call `ambient.read` / `codexService.read` with the 'recheck' reason. If those services toggle their own loading view, the card state could still blink. I did not change them.
- A silent host failure leaves the wizard waiter unresolved until its own timeout, so the poll resolves false and the next poll retries.
