# G8g drawer regression tests for #1732

Added 18 cases in the three assigned specs. No production files changed by this lane. No commit.

## Changed files

Under `libs/frontend/chat/src/lib/settings/providers/`

- `connection-detail-drawer.component.spec.ts` covers Gemini API tabs, native status, credential, last check, auth mode, billing and sibling navigation. It checks both key-read retry paths without a provider probe and the Antigravity alert on both tabs, including pointer suppression and the no-hint case.
- `connection-drawer/models-tiers-tab.component.spec.ts` covers catalogue reads, writes and Undo under Antigravity while retaining the Gemini API picker and save label. It checks where the shared-models note appears.
- `connection-drawer/connection-kind.spec.ts` covers native API precedence, key status precedence, runtime and host flags, verified and method-unsupported checks, and unknown versus zero usage.

## Focused checks

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts` passed with exit 0. All 3 suites and 88 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` exited 2 with 395 errors, matching the supplied baseline. No errors in the three changed specs.
- `ptah_get_diagnostics` reported zero errors in the requested files and 392 in sibling files.
- `npx eslint libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts` passed with exit 0 and no output.

## Coordinator notes

No production defect or new blocker surfaced. The existing chat spec type-check failures remain. Tests exercise drawer inputs and outputs directly. Parent wiring and Electron visual review remain outside G8g.
