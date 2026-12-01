# Batch 1 review fixes

## Changes

- Settings toast placement now reads the width utility from the visible drawer panel. This restores the 51rem beside-placement rule for max-w-lg drawers and limits the 61rem padding rule to other drawer widths. Updated the placement comment. The existing toast spec opens the real drawer and checks both width variants, so its fixture needed no changes.
- Restored h-full and self-stretch on the CDK drawer pane and added assertions for both. Kept the slide-in animation declaration first in the left-panel rule so the renderer motion spec continues to recognize it.
- Searched libs and apps for CDK pane selectors referencing max-width utilities, drawer-panel consumers and pane ancestry assertions. The toast rules were the only stale width consumers found. Provider settings files were not edited.

## Verification

`npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/feedback/settings-toast.component.spec.ts`

```text
Test Suites: 1 passed, 1 total
Tests:       28 passed, 28 total
Snapshots:   0 total
Time:        20.715 s
Ran all test suites within paths "libs/frontend/chat/src/lib/settings/feedback/settings-toast.component.spec.ts".
Exit code: 0
```

`npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts`

```text
Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        2.866 s
Ran all test suites within paths "libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts".
Exit code: 0
```

`npx eslint libs/frontend/chat/src/lib/settings/feedback/settings-toast.component.ts libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts`

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
Exit code: 0
```

`npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/motion-presets.spec.ts`

```text
Test Suites: 1 passed, 1 total
Tests:       6 passed, 6 total
Snapshots:   0 total
Time:        16.465 s
Ran all test suites within paths "apps/ptah-extension-webview/src/app/motion-presets.spec.ts".
Exit code: 0
```

Ptah diagnostics reported no errors in the three changed TypeScript files and 397 errors in other files. Electron visual review remains pending.


