# B9 mobile Settings/dialog fix report

Implemented all eight independent-review findings within the requested write set. No commit, push, PR, build, nx, or e2e command was run. The capability-table helper remains untracked and untouched. The pre-existing `tsconfig.base.json` change and other sessions' files were not edited.

## Findings and regression evidence

1. **Remote preference reads:** `ProvidersSettingsStateService` now returns before Enhancement, Intern, and Voice-refiner reads on a remote client, including direct refresh calls. The existing CLI-model guard remains. These sections stay unloaded with no error, allowing the existing desktop-only notices. The service spec asserts the complete requested `settings:get` key array is empty across open, refresh, direct section refreshes, and CLI refresh/redetection. The policy's sole permitted preference key, `canvas.maxRunningSessions`, is owned elsewhere and is not requested by this facade. Removing the three new guards makes five tests fail.

2. **Decision model:** the child disables its trigger, omits the Change announcement, rejects `toggle()` when disabled, and does not mount the timeout field. Child and parent integration specs use configured Ollama/custom models on a remote client and assert no timeout `settings:get` RPC. Removing the child toggle guard makes two tests fail.

3. **Codex sandbox:** the remote Credentials notice now preserves a separate Codex sandbox picker. Its allowed `agent:getConfig` read and access-reducing `agent:setConfig` write remain available. Remote full-access escalation is blocked at selection, confirmation, and write; the full-access option is disabled after reduction, and Undo cannot restore it. Drawer and sandbox specs cover remote mounting, the allowed read/write, and rejected direct-handler escalation.

4. **Advanced endpoint check:** Advanced remains mounted remotely. Draft endpoint checking and cancellation stay available; persistence and deletion are disabled and guarded again at the write boundary through the `auth:saveSettings` capability. Specs exercise a changed address and draft key, check/cancel/check, disabled persistence controls, and direct save/delete handlers producing no write.

5. **Lane Undo/Reset:** the store resolves explicit or inherited permission before offering operations and again immediately before writing. Remote Undo is omitted if it would restore full access; Reset cannot introduce full access, including deferred callbacks after state changes. An unknown inherited mode is conservatively refused remotely. The new store spec covers lowered-access Undo suppression, inherited-full Reset rejection, deferred Reset/Undo rechecks, Reset that lowers access, and unchanged desktop operations.

6. **Landscape dropdown bounds:** compact dropdowns enable Floating UI cross-axis shift so tall panels can move vertically into the viewport. Desktop positioning options remain unchanged. Specs check compact portrait/landscape versus width 1024 and run the real Floating UI middleware with an 844×390 geometry platform, asserting all panel edges stay inside the viewport's 8px inset.

7. **Dropdown keyboard focus:** only compact, backdrop, dialog-style dropdowns enable the trap and move focus into the panel after positioning. Trigger-managed listboxes retain trigger focus. B9's new Escape dismissal and forced backdrop focus return are also compact-only to preserve desktop behavior. Specs open by keyboard, verify panel focus and the enabled CDK trap, exercise both Tab boundaries through CDK sentinels, and verify Escape returns focus. Separate desktop/listbox assertions protect existing behavior. Removing cross-axis shift and focus transfer makes four tests fail.

8. **Layout checks:** the remote overflow guard now clicks each button inside `[data-testid="settings-layout-item"]`, checks each detail under a named test step, then returns through `[data-testid="settings-layout-compact-back"]`. The modal spec now loads the actual component stylesheet and checks computed full-screen dimensions, overflow/flex behavior with a tall body, fixed header/footer behavior, and the non-full-screen small/expanded cases. Since Angular Jest strips styles and jsdom does not evaluate media queries, the test activates the actual compact CSS rules explicitly; it does not mock declaration values. Removing the full-screen CSS would fail these assertions. The overflow guard itself was not executed, per the task's e2e prohibition.

## Commands and results

All command output is under `.ptah/tmp/`; results were filtered with scoped Ptah log searches.

Each Jest command used this exact runner prefix:

```sh
node scripts/verify.mjs --exec --task b9-fix -- npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>
```

| Config | Specs (workspace-relative) | Result | Log |
| --- | --- | --- | --- |
| `libs/frontend/core/jest.config.ts` | `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` | Exit 0; 1 suite, 175 tests passed | `b9-fix-core-final.log` |
| `libs/frontend/chat/jest.config.ts` | Six specs listed below | Exit 0; 6 suites, 243 tests passed | `b9-fix-chat-final.log` |
| `libs/frontend/ui/jest.config.ts` | `libs/frontend/ui/src/lib/native/dropdown/native-dropdown.component.spec.ts`, `libs/frontend/ui/src/lib/native/modal/native-modal.component.spec.ts` | Exit 0; 2 suites, 57 tests passed | `b9-fix-ui-final.log` |

Chat specs:

- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/advanced/codex-sandbox-setting.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-defaults.store.spec.ts`

Additional checks:

| Command | Result | Log |
| --- | --- | --- |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Exit 0 | `b9-fix-chat-tsc.log` |
| `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json` | Exit 0 | `b9-fix-ui-tsc.log` |
| `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` | Exit 0 | `b9-fix-core-tsc.log` |
| `npx eslint <all changed TypeScript files>` | Exit 0; 0 errors, 14 warnings (non-null assertions in specs and service max-lines) | `b9-fix-eslint-final.log` |
| `npx prettier --check <all 19 changed source/spec/template files>` | Exit 0 | `b9-fix-prettier-final.log` |

Negative-control runs used the same allowed Jest runner and temporarily removed selected fixes, restoring the exact original fixed source in `finally` blocks. Expected exit 1: core 5 failures (`b9-fix-core-negative.log`), decision row 2 failures (`b9-fix-chat-negative.log`), dropdown 4 failures (`b9-fix-ui-negative.log`). Earlier UI iterations exposed jsdom style/focus test limitations; corrected harnesses pass in the final logs. Initial formatting failures were corrected before the final check.

## Remaining verification and lane notes

- Rendered Electron/paired-phone screenshots, actual browser Tab navigation and pixel bounds, Angular template compilation, and execution of the expanded overflow guard remain for the coordinator. These were not claimed from jsdom/type checks and were not run because this task disallows builds/e2e. No implementation finding is intentionally deferred.
- Desktop width ≥1024 keeps the original dropdown placement/focus behavior; remote gates do not change local desktop permission behavior. Visual equivalence still needs rendered verification.
- Both requested skills were available and read: `ui-ux-designer` and `angular-frontend-patterns`. No missing skill blocked this work.
- Ptah workspace reads were used first. The dependency index remained building, so targeted usage searches supplied impact context. Native dependency reads were used only after Ptah could not read the external node_modules symlink; the author-report listing fallback followed a zero-hit Ptah search.
