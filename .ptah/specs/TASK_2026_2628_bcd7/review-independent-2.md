# B9 independent re-review of abac5a9137

**Changes requested.** Four findings are fixed, three partly fixed and one not fixed. The actual Codex connection still lacks the sandbox picker. Skipped preference reads also leave dependent views waiting indefinitely.

References use pinned file lines. Frontend basenames are under `libs/frontend/chat/src/lib/settings`, `libs/frontend/core/src/lib/services` and `libs/frontend/ui/src/lib/native`. Policy files are under `libs/backend/remote-access/src/lib/policy`.

## Original findings

| # | Verdict | Evidence |
|---|---|---|
| 1 | Fixed | `providers-settings-state.service.ts:408-414,1049,1072,1078,1123,1237-1241` skips the refused reads on open, direct refresh and redetection. `providers-settings-state.service.spec.ts:294-325` checks all preference requests. See the readiness defects below. |
| 2 | Fixed | `provider-consumer-assignments.component.ts:853-861` passes the remote flag. `decision-model-row.component.html:63-69,300-301` and `decision-model-row.component.ts:312-326,358,382` disable the trigger, guard toggle and exclude the timeout field. Reactive reload uses shared agent config. |
| 3 | **Not fixed** | `connection-detail-drawer.component.ts:297-304` checks `codex-cli`. The service returns `openai-codex` unchanged at `providers-settings-state.service.ts:804-812`. The Credentials switch uses that ID at `credentials-tab.component.ts:956-960`. The picker guards at `codex-sandbox-setting.component.ts:389-408,434-460` cannot help a user who cannot reach it. |
| 4 | Fixed | `connection-detail-drawer.component.ts:339-356` mounts Advanced. `advanced-tab.component.ts:206-220,254-269,372,384-396` permits a changed base URL with draft key and cancellation while blocking persistence. The delegated methods at `providers-connection-setup.service.ts:687-694,1091` are shared at `remote-capability-registry.ts:347,355`. |
| 5 | Partly | `cli-lane-defaults.store.ts:34-45,52-67,78-99` suppresses Undo after lowering full access and checks callbacks against renderer state. A newer host value can still be ignored at the actual write. |
| 6 | Partly | `native-dropdown.component.ts:345-351` enables vertical shifting on compact opens. `native-dropdown.component.spec.ts:146-178` exercises the original geometry. The rejection and timeout path at `native-dropdown.component.ts:312-315,373-383` still puts the panel off-screen. |
| 7 | Fixed for phones | `native-dropdown.component.ts:95-101,317-324,440-458` traps compact backdrop dialogs, focuses the panel and restores the trigger on Escape. Listboxes retain trigger focus. `native-dropdown.component.spec.ts:180-235` exercises both CDK sentinels. Desktop retains the original focus limitation as required by parity. |
| 8 | Partly | `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts:260-277` opens each section and returns via Back. `native-modal.component.spec.ts:167-225` checks CSS declarations but never measures a rendered viewport or scrolls to the last item. |

## Outstanding defects by severity

### Medium

1. **The Codex drawer test passes with a fictitious provider ID.** `connection-detail-drawer.component.spec.ts:314-326` repeats the incorrect production condition in finding 3. The same suite uses the real ID at lines 399-403. Open the actual ChatGPT connection remotely and Credentials shows only the notice. Use the canonical ID in both places and verify a reduction through the mounted picker. The sandbox field is permitted by `remote-param-rules.ts:45`.

2. **Used by stays on Loading for otherwise healthy remote connections.** `providers-settings-state.service.ts:1049` leaves Enhancement unloaded. `providers-settings.component.ts:1357-1375` consequently supplies null. `connection-usage.ts:174-185` requires a non-null Enhancement source for both completeness flags. The unloaded source also prevents the all-ready error branch at `providers-settings.component.ts:1504-1518`. Cards lose their counts at lines 634-639 and `overview-tab.component.ts:425-434,446-468` never shows known consumers or their links. Label partial usage without assuming Enhancement follows the main agent.

3. **Credentials still hides Check key for a new key at the saved address.** `connection-detail-drawer.component.ts:273-305,472-474` gates the whole form on host-only storage. `credentials-tab.component.ts:785-795,1085-1103` can verify a draft without storing it. Advanced cannot perform this check for a custom provider because `advanced-tab.component.html:46-58` only exposes the key after an address change and `advanced-tab.component.ts:265-267` otherwise uses the stored key. Expose shared verification and cancellation separately from persistence.

4. **A stale remote Reset can still submit a refused full-access transition.** Start with an explicit full-access row and a full-access default. Reset passes `cli-lane-defaults.store.ts:71-87`. If the host lowers that row while `providers-commit.service.ts:571-572` awaits the scope refresh, `providers-lane-default-operations.ts:20-27,48-50` reads the new lower row but sends null anyway. Reset would now restore full access. The same gap affects a previously allowed full-access Undo. Check the transition against that fresh row before dispatch. `cli-lane-defaults.store.spec.ts:52-58,93-117` mocks out this entire step. This is an attempted transition with no demonstrated privilege gain.

5. **A models-path-only edit can report verification of an untested path.** `advanced-tab.component.ts:181-183,206-212,260-269` enables Check for a changed models path but sends only the base URL and stored credential. Even a nonexistent path yields the same probe apart from its ID. Lines 73-74 and 289-296 report verification and tell the remote user to save despite disabled persistence. `advanced-tab.component.spec.ts:249-275` accepts this result. This pre-existing check is newly exposed remotely. Scope the message and action to what the probe verifies.

### Low

6. **Remote commits always record a refresh failure.** `providers-settings-state.service.ts:1410-1426` requires Enhancement, Intern, Voice refiner and CLI models to be ready despite intentionally skipping all four. Even a verified tier save through `models-tiers-tab.component.ts:173-177` and `providers-commit.service.ts:489-509,617-648` sets `refreshFailed` and a misleading Retry message. The success toast ignores it, but the failure toast appends it at `settings-save-feedback.service.ts:137-158`. Exclude unavailable sources from remote readiness.

7. **Dropdown fallback still clips actions.** On rejection or a one-second timeout, `native-dropdown.component.ts:338-358,377-383` uses the trigger bottom without clamping. For the spec's 390 px viewport, a 320 px panel starting at 210 ends at 530. Its height fits the CSS cap, so scrolling cannot recover the clipped bottom. `native-dropdown.component.spec.ts:530-559` checks visibility without realistic edge coordinates. Clamp both axes in the compact fallback and test this geometry there.

8. **Modal coverage still passes with broken layout.** Removing `flex-direction: column` at `native-modal.component.ts:181-210` would lay out the three parts horizontally while satisfying every property assertion at `native-modal.component.spec.ts:197-225`. The 1200 px child is never scrolled. Verify actual compact and expanded rectangles, fixed header/footer and a reachable final control in a layout engine.

## Scope and limits

I reviewed the Git snapshot, original review and fix report. Against `origin/main` I found no confirmed local desktop regression in dropdown placement options, trap activation, Escape, modal handling or Providers state at widths of at least 1024 px. Compact branches are at `native-dropdown.component.ts:173-178,317-324,350,441-449` and `native-modal.component.ts:181-210`.

I traced initialization, reactive reloads, draft cancellation, save feedback, Undo and delegated writes. The setup, memory and main-tier operations at `providers-commit.service.ts:222-227,340-347,489-509` use shared methods. I found no further reachable host-only method or refused preference key in the reviewed flows. Only `canvas.maxRunningSessions` passes `remote-param-rules.ts:92-106`. I found no successful remote escalation. The stale-row case concerns dispatch.

Static review only. No tests, builds, rendered UI checks or branch changes were performed. Both UI skills were available in the pinned snapshot.

