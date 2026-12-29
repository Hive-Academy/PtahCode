# PR 5 provider settings

Implemented the Providers key editor and Workspace provider UI for Electron. The Advanced panel binds one selection to both indexes. It shows the active provider separately from the destination being edited. Changes to the draft clear consent. The local and loopback paths send `allowHosted: false`. An explicit action can revoke hosted access and restore the built-in model.

## Files

- `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-status.service.ts`
- `libs/frontend/chat/src/lib/settings/memory-index-status.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/embedding-settings.service.ts`
- `libs/frontend/chat/src/lib/settings/embedding-provider.component.ts`
- `libs/frontend/chat/src/lib/settings/embedding-provider.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/embedding-key.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/embedding-key.component.spec.ts`
- `apps/ptah-electron-e2e/src/design-preview/embedding-provider.shot.ts`

## Decisions

- The key editor targets the saved workspace destination. A free-standing destination picker would have no matching key presence read in the approved RPC contract. Choose a destination in Advanced first. The editor uses only `hasKey` and clears the DOM password field immediately, on selection changes and on teardown. No secret is stored in component state.
- The existing Electron memory disclosure hosts the new selector and its progress child. Each settings tab owns a fresh service instance. This keeps key presence fresh on entry and lets the existing progress component use scoped progress while retaining the local download and retry state. Generic pushes coalesce into scoped reads. Workspace generation and request checks discard late responses.
- The compatible URL preview mirrors the adapter suffix and shows the full endpoint. Main still owns DNS, authorization and secret storage. Native defaults use the adapter examples and editable dimensions. All these UI choices can change without changing the wire contract.

## Checks

- Focused Jest for the three plan specs passed 18 tests on the final edit. The broader six-suite run with Advanced, Providers and progress components passed 216 tests before the final validation and focus refinements.
- Chat library `tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed. The separate `tsconfig.spec.json` check failed in unchanged tests, including `resize-handle.component.spec.ts` and `providers-settings.component.spec.ts`. It reported no errors in the edited files.
- `ptah_get_diagnostics` reported no diagnostics for all ten requested files after retry. It reported 395 errors in sibling files.
- ESLint on all ten files passed with one existing max-lines warning in `providers-settings.component.ts`. The UI class audit via `npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts` passed with zero token counts above baseline. Ran Prettier on created files.

## Deviations and remaining verification

- Added the requested Electron screenshot spec beyond the plan write set. It covers dark and light themes with a hosted warning, unchecked consent, and a blank replacement field for a stored key. Per assignment the spec was not run. Rendered layout, theme contrast, real Electron keyboard behavior and end-to-end RPC remain for the coordinator. Jest used mocked RPC. No build, Nx, project verify target, git write or backend edit.
- Followed the approved implementation plan and existing settings controls. No separate design prototype was produced.
