# Visual fixes: defects 1, 2 and 7 (TASK_2026_2421_a636)

Source: `visual-review.md`, section "Defects".

## Defect 1 [Serious]: "Could not check" on first open of Get ready

Cause confirmed: `deriveProviderSessionReadiness` mapped a missing provider-session row to `error` once
auth was loaded, and the store never re-read `auth:getAuthStatus` on mount. The auth status loaded with
the app can come before host CLI detection, so rows were missing until the user pressed Re-check.

Fix:
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts`
  - `refresh('mount')` now also runs one provider-session read (`recheckProviderSessions('mount')`), inside
    the same joined `mountPromise`, so concurrent mounts make exactly one `refreshAuthStatus()` call.
  - `recheckProviderSessions` takes a mode: `mount` (cards show checking; `rechecking()` stays false, as for
    the Claude/Codex mount cycles), `recheck` (user; raises both), `silent` (background poll; raises neither and
    keeps the last verdict on failure, as before).
  - New `sessionReadSettled` signal: set when a non-silent read completes (ok or failed) or a silent read
    succeeds.
  - `sessionReading` boolean became a counter (`sessionReads`) so an overlapping mount read and user Re-check
    cannot clear each other's reading state.
- `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts`
  - New input `readSettled`. A missing row is `checking` while a read runs or before any fresh read finished
    (and no read failed). It becomes `error` only after a completed read without that row, or a failed read.
    A present row is used right away, even before the fresh read.

Specs:
- `provider-readiness.derive.spec.ts`: row missing before any read → checking; missing after a completed read
  → error; missing after a failed first read → error; present row before a read → ready.
- `provider-readiness.store.spec.ts`: concurrent mounts trigger exactly one `refreshAuthStatus` and keep
  `rechecking()` false, with Kimi `checking` then `ready`; initial missing row → checking, then error after
  a completed read without the row; failed first read → error.

## Defect 2 [Moderate]: per-card Re-check in the error block

- `provider-panel.component.ts`: new `rechecking` input and `recheckProvider` output. Every
  `data-testid="ready-error-block"` (Claude, Codex, provider sessions) now shows a "Re-check" button
  (`data-testid="ready-error-recheck"`, `ptahButton` outline, `RefreshCw` icon, accessible name
  "Re-check <provider>"). While a Re-check runs it shows "Checking...", sets `aria-disabled="true"` and
  ignores presses (same pattern as the page's bottom Re-check).
- `ready-connection-step.page.ts`: binds `[rechecking]="store.rechecking()"` and handles
  `(recheckProvider)` with `store.recheckProvider(kind)` (user, non-silent: re-reads only that provider and
  raises `rechecking()`), then announces the result for that card through the existing announcer.
- Specs: panel (button per provider family emits `recheckProvider` only, busy state, absent outside error);
  page (card Re-check calls `recheckProvider('kimi-cli')` once, no full refresh, announces "Kimi Code is
  ready."; no call while a Re-check runs).

## Defect 7 [Minor]: wizard Credential step intro line

The intro line is the wizard's `externalMessage` paragraph (`provider-setup-wizard.component.ts`), which
had no classes at all. It now uses the step text classes of the paragraph below it (`text-sm
text-base-content`) plus `mt-3`, the top margin the Credential step panels use, and has
`data-testid="wizard-external-message"`. Spec added in `provider-setup-wizard.component.spec.ts`.

## Decisions

- Decision: do not add horizontal padding to the intro line. Options: (a) `px-[var(--ptah-space-3)]`
  like the step header band, (b) match the body text classes. Evidence: `after-wizard-copilot-light.png`
  shows the intro's left edge equal to the guide text below; the header text's larger inset comes from the
  progress band's own `px-[var(--ptah-space-3)]` inside the drawer body's `px-4`, which applies to every
  step. Option (a) would misalign the intro with all step text below it. The visible mismatch was the
  unstyled type size and the missing top spacing under the header band. Reversible: one class change.
- Decision: the error-block Re-check is added to the Claude and Codex error blocks too, not only the
  provider-session block. Evidence: all three blocks say "Press Re-check" and share the test id.
  Reversible.

## Verification (worktree root)

- `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  store, derive, panel and page specs → 4 suites, 147 tests passed (`.ptah/tmp/vf-onboarding-jest.log`).
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath
  .../provider-setup-wizard.component.spec.ts` → 1 suite, 75 tests passed (`.ptah/tmp/vf-chat-jest.log`).
- `npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json` → exit 0;
  `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` → exit 0.
- `npx eslint` on the 10 changed files → 0 errors, 28 warnings (`explicit-member-accessibility` on
  existing and new public members, following the files' current style, and `max-lines` on the wizard,
  which was already over the limit) (`.ptah/tmp/vf-eslint.log`).
- Not run (outside this lane's allowed commands): `typecheck-templates` (`ngc --noEmit`) for the changed
  templates, and an Electron re-capture of the first-open Get ready state. The coordinator should run both.

## Files

- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-readiness.store.spec.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-panel.component.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/provider-panel.component.spec.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/ready-connection-step.page.ts
- MODIFIED libs/frontend/onboarding/src/lib/ready/ready-connection-step.page.spec.ts
- MODIFIED libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts
- MODIFIED libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts

## Out-of-scope observations

- `provider-readiness.derive.ts` line 191 (`deriveSelection`) has two statements on one line
  (`const session = ...;  if (...)`). Not touched.
- Focus: after a successful per-card Re-check the error block (and its button) disappears, so focus falls
  back to the document; the result is announced through the live region. A follow-up could move focus to
  the card heading.

## Focus fix

After a per-card Re-check removes the error block, `provider-panel.component.ts` moves focus to the card heading (`[data-testid="connection-option-name"]`) in `afterNextRender`. The heading is in `ConnectionOptionHeadingComponent`, which was out of scope, so the panel sets `tabindex="-1"` on it when it focuses it. Focus moves only when the user pressed the card's Re-check, the block is gone, and focus has fallen to `<body>`. If the block is still shown, nothing moves. Two specs were added to `provider-panel.component.spec.ts`. The focused jest run passed (50 tests), tsc is clean, and eslint reports 0 errors (the 8 warnings are the existing explicit-member-accessibility ones).
