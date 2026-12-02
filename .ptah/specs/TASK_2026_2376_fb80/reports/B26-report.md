# B26 — Native tab busy interaction

## Production change

The existing `NativeTab.disabled` flag controls selection eligibility. Disabling the selected tab can move selection to another enabled tab or leave the group with no selection. Binding `activeId` alone also leaves the component's click and keyboard handlers free to update its model. B26 adds a separate interaction lock to the shared UI component so B27 can keep its current pairing panel visible while it runs an action.

## Contract for B27

Bind `[busy]="pairingBusy()"` on `ptah-native-tab-group`. The optional signal input reads as a boolean and defaults to `false`. It uses Angular's `booleanAttribute` transform, matching the UI library's button and icon-button `busy` inputs.

- When `busy` is true, the selected tab stays selected and focusable. Its panel stays mounted and labelled by that tab. Inactive tabs remain rendered and expose native `disabled` and `aria-disabled="true"`.
- Clicks and Arrow Left, Right, Up, Down, Home and End cannot change selection, move focus to a different tab or emit `tabSelected` or a user-driven `activeIdChange`. Tab navigation to the panel still works.
- Clearing `busy` restores click and keyboard interaction with the current selection. Omitting the input preserves existing behavior.
- The caller retains control over `activeId` and `tabs`. Explicit changes to these inputs still affect selection, including the existing fallback when a tab is removed or disabled. B27 owns pairing action state and any Back or Cancel lock.

The change reuses the existing disabled-tab styling and panel motion behavior. It adds no dependencies or caller changes and is confined to the shared Angular UI component and its spec.

## Tests and checks

Kept all existing tests and added seven cases. One covers native and dispatched clicks, accessible disabled state, stable panel and projected content, and click after unlock. Six cover all Arrow keys, Home and End, including focus and selection staying put while busy and moving after unlock.

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.spec.ts` | Passed, 23 tests in one suite |
| `npx ngc --noEmit --project libs/frontend/ui/tsconfig.lib.json` | Passed, exact UI project's typecheck command |
| `npx eslint libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.spec.ts` | Passed |

## Design reference and remaining verification

Reviewed the pairing step in [design-spec.md](../design-spec.md#L210) and inspected a browser screenshot of [the prototype](../prototype/index.html) with SSH pairing busy. The production component preserves the prototype's visible pairing method and panel, and keeps the selected tab focusable for roving keyboard navigation. The screenshot covers the design reference. The live Electron pairing integration and screen-reader behavior still need renderer phase verification.
