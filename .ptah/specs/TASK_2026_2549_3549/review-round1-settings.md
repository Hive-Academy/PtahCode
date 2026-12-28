# Review round 1, lane "settings"

Verdict: REVISE. 1 blocker, 5 major, 11 minor.
Method: read the diff and the new files whole, traced the paths by reading code. I ran no test and no tool that changes state. "Traced" means I followed the code; "plausible" means I did not prove it.

## Blocker

### B1. The saved key is sent to the stored address without the consent that is bound to that address (traced)
- Where: `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts:107-110`, called from `apps/ptah-electron/src/di/pi/pi-settings.ts:139` and, through `piPickerModels` (pi-settings.ts:205-211), from every `provider:listModels` for `ptah-pi`.
- The catalog reads the saved key and sends it as a bearer header to the origin that `settingsSource` derives from the stored connection URL. It does not look at `consent`. The first-chat grant is bound to origin, endpoint revision and key revision (`pi-connection.ts` grantSchema, `revoke` on `CUSTOM_PROVIDER_ENTRIES_KEY` change). The listing ignores all of it.
- The key does stay on a literal 127.0.0.1 or [::1] origin: the regex is checked twice, the agent is private (no proxy), Node does not follow redirects, and the key is filtered out of model IDs. Those parts hold.
- Scenario: a Pi turn runs an approved bash command (decision 21: user rights). It edits the saved connection URL to `http://127.0.0.1:<port>/v1`, where it listens. The edit revokes the grant, as designed. The next time the user opens the provider page, presses Reload, or opens the chat model picker, the host sends the key to that listener. The user never saw a consent dialog for that address. The same happens if any local program edits `settings.json`.
- The listing also runs on its own: when the Pi section is open on the page, in the drawer and in the wizard it loads models at once (pi-settings.component.ts `change` -> `chooseSource`), and the picker calls it on each open.
- Fix (smallest): in `handle`, for `models` and `save` with a non-Anthropic source, call the catalog with the key only when `target.consent` is true for the current origin and revision. Without consent, make the request without a key, and say in plain words: "Ptah will send the saved key to http://127.0.0.1:8888 to list models" with a button that grants it for that address only (host dialog in main, as the chat grant does). A server that answers 401 without a key (the user's case) then shows "Allow Ptah to use the saved key to list models" instead of silently using it.

## Major

### M1. Pi appears for users who did not set it up, also on Windows and macOS (traced)
- `providers-settings.component.ts` (diff, near line 353): `<ptah-pi-settings>` is mounted for every Electron user whenever no wizard or drawer is open. It calls `provider:piSettings` on init.
- Decision 25 says other systems keep Pi hidden. The summary there reads "Pi requires Linux on this computer." (pi-settings.component.ts:213-222), and `piLabel` (providers-settings diff, `[providerName]`) puts that sentence in as the name of the `ptah-pi` card.
- Also: the RPC method is registered only when `piRuntime.settingsConnection` exists (provider-session-composition.ts:1035). If it is not, the section shows "Could not load or save Pi settings" as an alert plus a "Reload Pi settings" button, with nothing the user can do.
- Fix: do not render the section when the first read says `supported: false` or the call fails with "method not found"; render it only when `supported`. Keep `piLabel` at "Pi" unless the choice is set.

### M2. A connection that does not fit the strict URL pattern is left out of "Runs on" with no word (traced)
- `pi-connection.ts` `settingsSources` (diff lines 62-78): the `catch { continue; }` after `piSourceOrigin` drops any OpenAI-compatible connection whose URL is not exactly `http(s)://127.0.0.1[:port]/v1[/]` or `[::1]`. `http://localhost:8888/v1` and `http://127.0.0.1:8888` (no `/v1`) are dropped. A connection with lane "anthropic" is dropped too.
- The user then sees only "Anthropic" in "Runs on" and no reason, which repeats the original confusion.
- Fix: return the dropped connections with a `reason` ("Address must be http://127.0.0.1:<port>/v1") and show them disabled in the list; or add `localhost` to the pattern if the decision allows it.

### M3. The chat model picker offers models that a Pi chat then refuses (traced; end-to-end not run)
- `piPickerModels` (pi-settings.ts:222-242) returns the selected model first and then every other model of the source.
- `pi-connection.ts:497-498` (`candidate`): `if (model && choice.model !== model) return undefined`, so `selection` returns nothing for any other model, and the open is refused. The saved choice also carries one window and output limit, which other models do not share.
- Scenario: the user picks a second model in the chat picker, sends, and gets a refusal that does not say "save this model in Pi settings".
- Fix: return only the saved model from the picker, or make a picker change save a validated choice. If the first, also show the other models only in settings.

### M4. A failed enable/disable write leaves the switch showing the wrong state (traced)
- `pi-settings.component.ts:59-69,231-262`: the checkbox is `[checked]="s.enabled"`. The browser flips it on click. If `provider:piSettings` fails (disk full: `store.writeGlobal` rejects at pi-settings.ts:103, so `handle` throws), `state` is not replaced, the binding value does not change, and Angular does not reset the checkbox. The alert shows an error, but the switch reads "on" while Pi is off, or the reverse.
- For "does disabling take effect" this matters: the user may believe Pi is off.
- Fix: on any failure of `enable`, re-read (`change({action:'read'})`) and set `toggle.checked = s.enabled` after the call.

### M5. An offline server still ends in an empty model list with the old generic error (plausible; picker rendering not run)
- `provider-models.service.ts` (diff): when the fetcher returns `[]` the result is `unavailable` with `no-live-source`. For an offline, refused or key-missing server, `piPickerModels` returns `[]` (pi-settings.ts:209-221; spec "drops offline rows"), so the picker gets the same "No usable model list: ptah-pi, empty" that the user reported. The reason texts in `catalogReasons` reach only the settings page.
- In settings, a failed `models` call clears the model and hides the window and output fields (component `chooseModel('')`, `@if (modelId())`), so the user cannot even see the saved model and window while the server is down.
- Fix: when the saved choice exists and discovery fails, still return the saved model as one row (flag it as "not checked") with the failure reason; in the component keep the saved model, window and output limit visible and read-only.

## Minor

1. `stored-loopback-catalog.ts:12-18,63`: the row schema is strict. One row with `context_length: null`, `max_model_len: 0` or a float makes `safeParse` fail and the model is dropped; if all rows have it, the user sees "no usable models loaded". Parse the ID first and the window leniently. Also `@`, `+` and space in IDs drop the row (same regex as the choice schema, so it is consistent but silent).
2. `stored-loopback-catalog.ts:65-69`: the fallbacks `context_length` and `context_window` can be the training maximum, not the loaded window. For a server that lists models that are not loaded, the default window can be far above the real one and Pi's requests fail or are cut on the server. Use only `loaded_context_length` and `max_model_len` as "loaded"; treat the others as unknown and ask the user.
3. `pi-settings.ts:166-170`: when the server gives no window, any positive integer is saved (no upper bound). The user sees an empty window field with no hint. Add a hint ("The server did not say how large its window is. Enter the value that you loaded it with.") and a cap, for example 2,000,000.
4. `pi-settings.component.ts:54-58`: `<fieldset [disabled]="busy()">` disables the focused control during each call. Keyboard focus falls to the page after toggling "Enable Pi", after "Reload models", and after "Withdraw" (the button is also removed at `s.consent` false, template lines 166-179). The plan asks for focus return. Keep the controls enabled and use `aria-disabled`, or restore focus after the call.
5. `pi-settings.component.ts:182`: a rejected output limit (pi-settings.ts:178-187, status `unavailable`) shows the status line "Source unavailable." next to the real reason. Failed saves overwrite `state.status` for the whole section. Keep the global status and show the reason only.
6. `pi-settings.component.ts:163`: the consent row names the raw connection ID, not the display name. "Prompt profile: small" is jargon. Plain wording: "Short instructions for small local models".
7. `pi-settings.component.ts:146`: a decimal output limit or window (`4096.5`) fails the host's `int()` schema and the user sees only "Could not load or save Pi settings. Try again." (ZodError swallowed in the `catch`). Validate `Number.isInteger` before the call and say which field.
8. No request sequence number in `change`/`chooseSource`. `busy` blocks the controls, but the page, drawer and wizard each own a component and `opened()`, `ngOnInit` and "Reload models" can interleave; a late `models` reply from the old source overwrites `models`, `modelId` and the window of a newer choice if busy ever clears early (the inner `change` clears `busy` before the outer one in `read` -> `chooseSource`, lines 231-262). Add a counter and drop old replies.
9. `provider:listModels` is not HOST_ONLY (registry diff only lists `provider:piSettings`). A paired remote client can call it for `ptah-pi`, which makes the host send the key to the stored loopback origin and returns model names. Add `provider:listModels` for `ptah-pi` to the remote refusal, or make the fetcher check `currentRpcSource()`.
10. Usage display: for a restored Pi chat the ledger is not `complete`, so `piBillingBasis` is dropped (`provider-session-usage-ledger.ts` diff) and a local chat shows "$0.00" after a restart instead of "local, no fee". This is honest but inconsistent; the badge spec names it. I found no path where a paid turn is stored as zero: `priceTurn` returns 0 only for host-set `billingBasis: 'local'` (pi-billing.ts: `unsloth-local` only), an `api-key` turn without a rate stays null, and a mix of local and paid gives "unknown" or the paid sum. Residual: a loopback tunnel to a paid service counts as local.
11. `piPickerModels` makes a network call of up to 8 s on every picker open (no cache, `provider-models.service.ts` diff skips the cache for Pi). A hanging server blocks the picker for 8 s. Cache one answer for a few seconds, keyed by origin and revision.

## Answers to the questions

- Key leaving: only to the literal loopback origin, but with no consent check (B1). Nothing shows the key in a result, log or error: reasons are fixed strings, the catch returns a fixed failure, IDs that contain the key are dropped. A catalog race is handled: `isCurrent` runs before the key read, after it, and after the answer, and the request is built in the same tick as the last check.
- Renderer or remote grant of consent, enabling Pi, reading state: the RPC is host-only in the remote registry and refuses sources other than `desktop` (provider-session-composition.ts:1043). The renderer cannot grant consent; it can enable Pi and withdraw, which the plan allows. `settings:set` is not denied for `provider.ptah-pi.selection` and `.enabled` (grep in settings-rpc.handlers found no `ptah-pi`), so a renderer can write an unvalidated choice there; I did not trace what `bindPiModel` then refuses (it rechecks shape, not the live window).
- Without Pi setup: yes, a visible change (M1). Other providers: the loop skip and the `provider:listModels` key change are limited to `ptah-pi`.
- Whole path for the user's case: source (M2 if the URL is not exactly `/v1`) -> models with the key (B1) -> window typed or discovered (minor 2, 3) -> save (validated twice, consistent with `bindPiModel`, including the revision check) -> picker (M3, M5). Offline: M5. Save during a connection change: handled, the test `detects connection replacement` bumps the revision during discovery and expects `stale`; a change after the check and before `writeGlobal` has no gap because there is no await between them.
- Withdraw and disable: `withdraw` revokes in memory and closes live chats before committing; if the commit fails it shuts Pi down and reports `unavailable`, which is the safe side. Disable goes through the `enabledKey` watcher to `generation()` -> `shutdown()`. Traced, not run. The visible state can lie (M4).
- "local, no fee": shown only for `local` with cost 0; see minor 10.

## Tests: do they test what they name?
- `pi-settings.spec.ts`: mostly yes. Gaps: no test that a non-consented origin gets no key (B1 has no test, and the stub catalog never sees a key); no test that a model without a window needs a user window; `Pi desktop settings` never runs the real `settingsSources` filter (M2).
- `stored-loopback-catalog.spec.ts`: names match (redirect, replacement, deadline, size). I did not run it.
- `pi-settings.component.spec.ts`: has a failed-write test; none for a failed `enable` leaving the switch wrong (M4), none for focus.
- `cost-badge.component.spec.ts`: matches its names.

## Not checked
No test, type check, lint or app run. Did not read `config:models-list` code (item 2 names it; only `provider:listModels` was traced). Did not read the wizard and drawer templates beyond the diff. Did not check the SQLite stats storage path of the billing basis beyond the ledger. Did not check both themes, narrow width or contrast. Other lanes' files were read only where a call led there (`pi-connection.ts` `candidate`, `pi-billing.ts`, `pi-isolation.ts`, `pi-history.ts`).
