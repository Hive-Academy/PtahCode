# B24 — Readiness and tunnel checklist extraction

Readiness now renders its local and remote checks through one Machines checklist. The panel still owns its summary and counts, on-demand **Check again**, and the full readiness report.

## Changed files

All four TypeScript files are under `libs/frontend/machines-ui/src/lib/components/readiness-panel`.

| Batch item | File | Change |
| --- | --- | --- |
| B24.1 | `machine-check-list.component.ts` | Adds the standalone OnPush list, stable row identity, a shared status map, and a check-to-row adapter. |
| B24.2 | `machine-check-list.component.spec.ts` | Adds three DOM tests for status text and marks, per-row clipboard and feedback behavior, and row identity across updates. |
| B24.3 | `readiness-panel.component.ts` | Mounts the checklist and scopes check IDs to local or remote. Report formatting reuses the checklist's status words. |
| B24.4 | `readiness-panel.component.spec.ts` | Adds one DOM integration case for local and remote checks with the same source ID, their separate fixes, and the exact full report. |

The existing readiness tests retain their names, bodies, and assertions. The new checklist host wraps the original list and preserves the readiness selectors.

## Checklist contract for B27 Tunnel and B28 Fix

Import `MachineCheckListComponent`, `MachineCheckRow`, and `toMachineCheckRow` from `components/readiness-panel/machine-check-list.component.ts` within the Machines UI library. Use the `ptah-machine-check-list` selector.

| Binding or adapter | Type and behavior |
| --- | --- |
| `[rows]` | Required signal input of `readonly MachineCheckRow[]`. Each row has readonly `id: string`, `label: string`, `status: 'pass' \| 'warn' \| 'fail'`, `detail: string`, and `fix: string`. IDs must be unique within the list and stable across updates. Empty detail or fix text suppresses its control. |
| `testIdPrefix` | Optional string input defaulting to `machine`. Readiness passes `readiness` to retain `readiness-checks` and `readiness-check`. A row exposes its stable ID as `data-check-id`. |
| `toMachineCheckRow(check, id?)` | Accepts a shared `MachineReadinessCheck` and an optional ID override. Defaults to the source ID, applies the existing display text sanitation and caps, and maps an unrecognized runtime status to Warning. |
| Angular outputs | None. The existing `CopyCommandComponent` handles the clipboard action and feedback for each failing or warning row with a fix. |

B27 can use the keys of the six typed probes in `flow.tunnel.installed.checks`, when supplied, as stable IDs and map each boolean result to Pass or Fail with its operator-facing label. B28 can use the same checklist for Fix results. The caller owns typed failure handling, tunnel retry and cleanup, and B20's scoped focus intent. Supply user-safe detail and fix text from the typed outcomes.

## Reuse and acceptance

- D16 is met by extracting the existing ordered readiness list and reusing `CopyCommandComponent`, `displayText`, and the status ink classes. Readiness remains on its existing `MachinesStore.readiness` path under the frozen B20 contract. The checklist has no store or transport dependency. The four-file change is confined to the renderer library.
- The no-color-only rule is met by visible **Pass**, **Fail**, and **Warning** words alongside the decorative, aria-hidden marks and status ink. The copy button's accessible name includes the check label and the command. The checklist adds no motion and the existing loading spinner still respects reduced motion.
- The readiness portion of GA20 is exercised through the normal `ReadinessPanelComponent` fixture and its real child controls. The new mixed-source test checks both copy buttons and the full report, including summary, labels, details, and fixes in remote-to-local order. The existing tests exercise aggregated states, retry, stale responses, report feedback, and sanitization. Pairing-code and machine-list portions of GA20 are outside B24.

## Decisions and remaining verification

- Readiness uses `remote-${check.id}` and `local-${check.id}` as stable identities to preserve the distinction between the sources. The list tracks these identities when check results move or update. Callers combining further sources need to scope their IDs the same way.
- Reviewed the approved Revision 1 prototype's Machines Readiness screen in a Ptah browser screenshot at 1280 × 900, alongside the §14.8 carry-over rules. That screenshot validates the reference. Application rendering, keyboard focus, and clipboard behavior in Electron remain manual verification for the coordinator's renderer review. B27 and B28 still need to mount the shared checklist.

## Scoped verification

Commands ran sequentially from the assigned worktree root.

```sh
npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.spec.ts
npx ngc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json
npx eslint \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.ts \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/machine-check-list.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.ts \
  libs/frontend/machines-ui/src/lib/components/readiness-panel/readiness-panel.component.spec.ts
```

| Check | Result |
| --- | --- |
| Scoped Jest | Exit 0. Two suites and 17 tests passed. |
| Angular template typecheck | Exit 0. Two NG8107 warnings in files outside B24, at `settings-layout.component.ts:200` and `machine-settings-editor.component.ts:443`. |
| ESLint on four changed TypeScript files | Exit 0 with zero warnings. |
