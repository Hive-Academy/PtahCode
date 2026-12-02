# B27a — Restore manual pairing rejection accessibility

A fresh `flow.pairing` result with status `code-rejected` after a manual submission sets `aria-invalid="true"` on all eight code cells. The existing assertive alert announces the rejection. The step focuses the first cell once after rendering and unlocking. Editing a cell by typing, deleting or pasting clears the invalid marking.

The step records the result present at submission because the store retains that result while a retry is pending. The existing generation input resets the submission record and invalid marking. SSH submissions clear the manual submission record because the shared result can report `code-rejected` for either method.

## Component contract

The existing B27 pairing step inputs and outputs suffice. The change uses the typed result, generation and enrollment method already available to the step.

## Regression coverage

- The pairing-step spec adds four tests covering invalid marking on all cells, the existing alert, one-shot focus after unlocking, clearing on typing and paste, a second manual rejection after editing, stale state across a generation change, and an SSH rejection.
- The existing Add Machine rejected-code test again asserts that every code cell has `aria-invalid="true"` and `document.activeElement` is the first cell. It still checks that all cells are empty and enabled.

## Checks

- Requested Jest command passed both suites and all 37 tests.
- `npx ngc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` passed with two NG8107 optional-chain warnings in unchanged templates. The warnings point to `settings-layout.component.ts:200` and `machine-settings-editor.component.ts:443`.
- `npx eslint` passed for the three changed TypeScript files.
- The design reference was the existing pairing step and the pre-regression focus and invalid-state contract. Jest verified the rendered DOM attributes, alert and active element. Browser screenshot verification was outside the requested check set.
