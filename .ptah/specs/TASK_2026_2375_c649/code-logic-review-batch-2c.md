# Code Logic Review - batch 2c (#1588 and overlay fix round)

Verdict: APPROVED (0 blocking, 0 serious, 1 moderate, 1 minor)

## Part A - #1588

1. Completeness of the "saved driver only" conclusion. Holds for every path I could trace.
   - Filter at main-agent-options.ts:75-77 admits `entry.id === driverId` or `configured && ACTIVATABLE.has(status)`. ACTIVATABLE is connected, reachable, unknown, skipped.
   - copilot-cli is in PROVIDER_SESSION_PROVIDER_IDS (provider-registry.ts:281). Its route entry comes from the provider-session loop, effective-route-method.ts:204-221.
   - An uninstalled CLI gives `!row.installed` -> 'not-installed' (L216), which is not in ACTIVATABLE. `authenticationCheckedOnOpen -> 'unknown'` is only reached when installed (L217 is after the installed check), so an uninstalled Copilot cannot get 'unknown' through that path.
   - A missing row gives no route entry, so the status is undefined and it is filtered out. The frontend `configured` can still be true here through `savedSetupIds` (providers-settings-state.service.ts:~610), but the status gate blocks it.
   - Residual risk, Moderate (unverified): the provider-session loop skips an id already in `providers` (L206-208). If provider:list ever returned copilot-cli in the catalogue, the catalogue branch (L149-198) would win. It is authType 'oauth', so the status would be 'unknown' (L181-190) and the entry would pass the filter while uncheckable. I did not confirm the catalogue excludes it. The L201-203 comment says provider-session entries are not in the catalogue. A cheap guard is a test or assertion for that.
   - Only the driver path shows an uninstalled Copilot, and the new label covers it.
2. Other Main agent UI lists. main-agent-section.component.* has no list derived from `configured`. The only other `configured` consumers in settings/providers are credentials-tab (the drawer, not a list) and provider-connection-options.ts, which belongs to a different picker (add-instance, decision-model). The popover is the only Main agent provider list.
3. Label consumers. `mainAgentProviderOptions` has a single caller, main-agent-reassign-popover.component.ts:122/194, which binds the label for display only. The decision-model-row and add-cli-instance-modal `providerSelectOptions` are separate computeds. Nothing parses or compares the label. The suffix is applied only for `authMode === 'cli'` and `not-installed`, which matches the intended scope.
4. Tests. The new spec (popover spec ~L633) asserts that the non-driver uninstalled Copilot is absent. It then makes it the driver and asserts the exact label with " · Not installed", and asserts the suffix is gone when the status is 'connected'. Without the fix the middle assertion fails (no suffix), so the test is real. Minor: `uncheckable` is not asserted for the not-installed row.

## Part B - overlay fix round

- settings-toast.component.ts:44-55 now keys on `.ptah-drawer-panel.max-w-lg` and `.ptah-drawer-panel:not(.max-w-lg)`. The panel carries `widthClass()` through `[class]` merged with the static classes (native-drawer.component.ts:37-38), so the selectors match. The toast spec (mountDrawer 'w-full max-w-lg' / 'max-w-2xl', ~L476-590) exercises both selectors, including the null case for the wrong width. FIXED.
- native-drawer.component.ts pane panelClass is `['ptah-drawer-pane','w-full','h-full','self-stretch']` and the panel has `h-full`. The drawer spec asserts `h-full` and `self-stretch` on the pane (spec L92-93). FIXED.
- Full-width pane hit testing: styles.css:1010 sets `.cdk-overlay-pane.ptah-drawer-pane { pointer-events: none }` and the panel sets `pointer-events: auto`. Backdrop clicks still reach `.ptah-drawer-backdrop`. OK.
- Left-side drawer: `.ptah-drawer-panel-left { margin-left: 0 }` against the right-side `margin-left: auto`. OK.

## Defects

1. Moderate - effective-route-method.ts:206-208 versus :149-190. A copilot-cli catalogue entry would shadow the provider-session row and report 'unknown', so an uninstalled Copilot could pass the filter. Not shown to occur; confirm the catalogue exclusion.
2. Minor - main-agent-reassign-popover.component.spec.ts (~L633). No assertion on `uncheckable` for the not-installed driver row.

APPROVED
