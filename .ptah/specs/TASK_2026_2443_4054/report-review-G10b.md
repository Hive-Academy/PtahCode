# G10b independent frontend review · TASK_2026_2443_4054 · #1732

Reviewed the eight frontend files in 83538fbcea against 6d30ceac6a, brief-G10b and findings 4–5. No blockers or majors. Two minor findings and two notes. Finding 5 is clean. Finding 4 works in the normal load cycle with one stale-response edge case. File names below refer to the reviewed frontend files or their adjacent dependencies.

## Findings

### Minor 1 — An ignored older snapshot can dismiss the failure and Retry

`providers-settings-state.service.ts:345-349` relies on the shared error flag. In the existing `plan-limits.store.ts:370-379,408-415`, apply clears that flag **before** rejecting an older generatedAt. Hold a snapshot at time 20, fail a refresh, then receive a delayed valid push at time 10. The store discards the push but Settings changes to ready with the same old rows. The warning and section Retry disappear (`providers-settings.component.ts:606-624`). This is inherited store behavior newly visible in Settings.

Move the error clear below the age check. Add a store test covering that sequence, assert the held rows and error survive, then accept an equal or newer snapshot and assert ready.

### Minor 2 — The failed-refresh test passes even if the spend figures disappear

`providers-settings.component.spec.ts:1819-1831` seeds undefined spend directly in error. It checks one row, the warning and one Retry. A regression replacing every old amount with unavailable would pass. The case does exercise suppression of the per-row Retry. `plan-limits.store.spec.ts:491-505` separately proves snapshot retention.

Keep an unavailable sibling and render a priced row in ready first. Change to error, assert the same amount and requests alongside one Retry, then return to ready with updated spend and verify the warning disappears.

### Note — Listed providers include setup-only entries

`providers-settings.component.ts:1253-1263` checks offered IDs. `providers-settings-state.service.ts:731-739,767-791,823` always offers the Gemini pair on a successful connection read, including an unconfigured Gemini API entry. Consequently even a CLI-only user can see loading or an error with no API accounts. The negative test at `providers-settings.component.spec.ts:1841-1845` uses fictional IDs from lines 217-219 and cannot establish configured-only behavior. The lane report explicitly describes listed connections. Add a setup-only fixture to pin that distinction. If configured-only visibility is intended, check configured or unreadable for the no-row branch while preserving historical rows.

### Note — One Retry is guaranteed for a failed load

`providers-settings.component.ts:606-624,633-634,669-681` gives one section action on error and suppresses row actions. A ready snapshot containing multiple unavailable owners still yields one Retry per unavailable row, each calling the same refresh. If the single-action requirement covers ready too, consolidate these actions and test two unavailable owners. The brief specifically targets failed loads.

## Clean checks

- **Dashboard parity.** Compared parent `provider-limit-card.view-model.ts:320-424` directly with current lines 324-382 and `api-spend-usage.ts:13-20,42-49,58-138`. Same output for typed snapshots. Zero events use “yet” or a positive cumulative reset start. An empty period in a recorded ledger shows a dash. All unpriced shows “Not priced”. Mixed prices or partial coverage with cache writes mark a lower bound. Missing or unavailable records remain unavailable. Cumulative activity with three empty periods yields three zero-request rows. With null periods API connections remain unavailable and the non-connection path retains no-spend. USD rounding, titles, token formatting, summaries and request cells agree. `provider-account-grouping.model.ts:21-25` returns an API ID or null, so the new explicit null check is equivalent.
- **Normal status transitions.** `providers-settings.component.ts:1499-1500` opens Settings. `providers-settings-state.service.ts:339-349,362-375` starts the load and gives error priority over the placeholder. `plan-limits.store.ts:302-367,408-415,468-476` retains old rows on failure and installs an empty placeholder only on first failure. An accepted retry clears error. During refresh the previous state remains visible. A successful empty snapshot means ready with no rows. Only a confirmed empty spend record earns zero-spend copy. Loading also describes idle before open, but there is no normal permanent loading path once opened. Even an unanswered RPC times out (`claude-rpc.service.ts:165-169,188-201`).
- **Provider isolation and labels.** `providers-settings.component.ts:123-174,633-700` filters rows to gemini-api and codex-api, maps with required periods, and uses the opaque key only for Angular tracking. Titles, accessible labels, provider attributes and spend fields expose no raw key, key prefix or owner key. Historical rows can remain without a listed link. No D-12 credential fallback introduced.
- **Test validity.** `api-spend-usage.spec.ts:35-64` isolates cumulative events with genuinely empty periods and asserts state before the narrowing return. The Settings cumulative fixture has zero event counts but retains nonzero tokens (`providers-settings.component.spec.ts:1664-1676,1779-1794`). Zero those tokens to rule out token-based detection. The first-error click is meaningful because open and refresh are independent spies (257-258,1806-1816).

## Verification

Focused Jest runs passed all 400 tests across six suites. Core 212 (mapper, store, Settings state), chat 129 (Settings component), dashboard 59 (card view model and panel). Angular DOM assertions ran under Jest. No live Electron visual check or template compiler run. Review only, no source edits.
