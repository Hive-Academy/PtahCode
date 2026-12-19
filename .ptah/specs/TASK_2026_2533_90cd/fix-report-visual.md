# B4 benchmark sources visual fixes

Reviewed the supplied Electron captures for TASK_2026_2533_90cd against the approved layout. Changes are confined to the following files under `libs/frontend/chat/src/lib/settings/ptah-ai/`.

- `benchmark-sources.component.html` places the shared confirmation directly in the source row and identifies the local controls and Weight wrapper.
- `benchmark-sources.component.css` handles responsive sizing and alignment.
- `benchmark-sources.component.spec.ts` checks that confirmation replaces the two actions, preserves the Weight input, focuses Cancel and returns focus to Remove without a write.

The component TypeScript, including the reviewed save validation, is unchanged.

## Defects and Electron recheck

1. **Wide removal** (`b4-populated-dark-remove-confirm.png`). The confirmation occupies a dedicated grid row spanning both columns. The local controls reserve the same width with and without the action buttons. Open Remove on Docs review and compare Weight with its position before opening. The extra height belongs below the entire first row.
2. **Narrow removal** (`b4-populated-narrow-light-remove-confirm.png`). Below 40rem the confirmation stretches across the row and the prompt takes a full line. At 400px in light mode check that Remove and Cancel sit together beneath the prompt. Also try the long source name.
3. **Invalid Weight** (`b4-error-weight-narrow-dark-section.png`). Below 40rem the Weight wrapper always occupies a full line, followed by the actions as in the narrow design. At wider sizes the error wraps to the field width. Enter 0 and blur in dark mode, then compare the horizontal alignment of Reimport and Remove with the next local source.
4. **Keyboard focus**. Retained the existing `ptahButton`, `ptahInput` and `ptahToggle` styles. `ptah-button.css` line 367 and `ptah-form-controls.css` lines 117, 139 and 177 provide keyboard rings using shared tokens, including an inset input edge in glass mode. No local override was needed. Tab through the toggle, Weight, Reimport and Remove in both themes and cancel removal with Escape.

## Focused checks

Ran these commands sequentially in the worktree.

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.html libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.css libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts
```

- Jest passed both suites, 20 of 20 tests.
- Chat library TypeScript passed with exit code 0.
- ESLint returned 0 errors and one expected warning. No configuration matches the CSS file.
- Ptah diagnostics reported no errors in the requested TypeScript file. The tool skipped HTML and CSS and reported 367 errors outside the requested files. The focused chat library compiler check above passed.

The captures reviewed were from before the change. Renderer template compilation and a fresh Electron visual check remain with the coordinator.
