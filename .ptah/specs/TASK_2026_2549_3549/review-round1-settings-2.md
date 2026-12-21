# Review round 1, lane "settings", second review (after the fix round)

Verdict: REVISE. 1 blocker (user path), 0 majors, 6 minors. The consent code for the model list holds up. The fix round broke the way to the Enable switch.

Method: read the whole fix snapshot (fix.diff) for pi-settings.ts, stored-loopback-catalog.ts, the pi-connection.ts parts (settingsSources, settingsSource, catalogs, forgetCatalog, refresh), provider-session-composition.ts (dialog and RPC registration), pi-settings.component.ts, drawer, wizard, providers-settings and the model service. I used the tree only for surrounding code (generation(), status rows, offered connections, config:models-list). I ran no test and no command that changes state. "Traced" means I followed the code; I did not run the app.

## New blocker

### B1. With Pi off (the default) no Pi card exists, so the Enable switch cannot be reached (traced)
- The fix of M1 put the Pi settings only inside the Pi drawer and wizard (connection-detail-drawer.component.ts, `current.id === 'ptah-pi' && piSettingsAvailable()`; wizard `editingPi()`).
- A provider-session card is offered only when the host reports its status row: `providers-settings-state.service.ts:755-762` (`auth.providerSessionStatus?.[entry.providerSession] !== undefined`). The `pi` row is built only when `piRuntime.generation() !== undefined` (provider-session-composition.ts:973-975). `generation()` is undefined while `provider.ptah-pi.enabled` is not true (pi-composition.ts:272-278, pi-connection.ts `generation`). The wizard list uses the same offered ids (provider-setup-wizard.component.ts:1775).
- Scenario: a Linux user who never enabled Pi has no Pi card, no Pi entry in the wizard and no drawer. The switch "Enable Pi" is inside them. The user path "open settings, choose the connection, load models, ..., enable" cannot start from the UI. The same after the user turns the switch off: `generation()` -> `shutdown()`, the row goes away at the next status read, and the card and the drawer with the switch disappear, so Pi cannot be turned on again from the UI. Before the fix the section was mounted on the provider page, which was the only route (and was the M1 complaint). The e2e helper that writes `provider.ptah-pi.enabled` into the settings file shows the only other route is a file edit or `settings:set` from the renderer.
- Not run. If the status row comes from somewhere I did not read, this does not hold; I found no other source.
- Smallest fix: make the host report the `pi` status row on a supported host also while disabled (for example `installed: true, authenticated: false, signInHint: 'Turn on Pi in its settings.'`) but keep `profiles`/`providerSessions` (chat admission, line 678-679) tied to `generation()`. Or mount the Pi section inside a card that exists on supported hosts. Add a test with Pi disabled that the card is offered and the switch is reachable, and with `supported:false` that it is not.

## Earlier findings

| Finding | Status | Evidence |
| --- | --- | --- |
| B1 key without consent | Fixed (see the attack section) | pi-settings.ts `askToList`, `handle` (isCurrent with `consent \|\| allowed`), stored-loopback-catalog.ts `list` (isCurrent before and after the key read and before the request), composition dialog binding, pi-connection.ts `settingsSource`, `forgetCatalog` |
| M1 Pi shown to everybody | Partly fixed | Section no longer mounted on the page, renders nothing when `supported` is false or the call fails (pi-settings.component.ts `@if (s.supported)`), card name stays "Pi" (providers-settings.component.ts:572). But it created new B1 above |
| M2 dropped connections | Fixed | pi-connection.ts `settingsSources` returns an incompatible OpenAI connection with a fixed reason and no URL; `handle` refuses it (`source.reason`); component shows a disabled option plus the sentence. Names containing `@` are replaced by the id. Anthropic-lane connections are still left out, which is right |
| M3 picker offers refused models | Fixed in the Pi fetcher; one remainder | `piPickerModels` returns the saved model only, with revalidation, no network. Remainder: `providerSessionModelOptions` (config-provider-session-models.ts:66-110) still adds "Default" and, when the list is empty or failed, the old saved id from the chat config. Not verified what a Pi chat does with `default` (see "not checked") |
| M4 switch shows wrong state | Fixed | component `toggleEnabled` resets the checkbox at once, `change` rereads on failure (`refreshSwitch`) |
| M5 offline server | Fixed | picker makes no network call; component `chooseSource` keeps the saved model, window and output limit read-only with "Saved model not checked" and the reason |
| Minor 1 strict rows | Fixed | catalog `tokens` uses `.catch(undefined)`; rows with a bad id are counted in `skippedIds` and explained. IDs with space or plus stay unsupported, now said |
| Minor 2 window fallbacks | Fixed | only `loaded_context_length` and `max_model_len`; `manualWindow` hint |
| Minor 3 cap and hint | Fixed | 2,000,000 cap in `handle`, component and picker |
| Minor 4 focus | Partly fixed | buttons and switch use `aria-disabled`, focus goes to the switch after withdraw. The source select and model select still use `[disabled]` while busy (a focused model select loses focus when a load starts) |
| Minor 5 status overwritten | Partly fixed | a failed save keeps the status. A failed or cancelled-by-stale `models` reply still replaces the whole `state`, see M-a below |
| Minor 6 jargon | Fixed | display name and "Short instructions for small local models" |
| Minor 7 decimals | Fixed | component rejects non-integers with field-specific text |
| Minor 8 stale replies | Fixed | sequence counter; only a `models` call can be superseded (source select is the only control enabled during it), so no mutation reply is lost |
| Minor 9 remote list key use | Fixed | the picker fetcher never reads the key; `provider:piSettings` and `settings:set` are HOST_ONLY (remote-capability-registry.ts:145, 212) |
| Minor 10 | Other lane | not looked at |
| Minor 11 timeout in picker | Fixed | no catalog request in the picker |

## Attack on the consent code for the model list

Every path below was traced. Result: I found no way for the key to leave without the dialog or the chat grant.

- Single sender: the only caller of `createStoredLoopbackCatalog` is `createPiSettings` (grep over apps and libs). `provider:listModels` and `config:models-list` reach only `piPickerModels` (no key). The picker, opening the page, a `read`, and remote clients cannot send the key. `provider:piSettings` refuses sources other than `desktop` and is HOST_ONLY for remote.
- The key is read only inside `list`, after `isCurrent()`; then `setImmediate`, `isCurrent()` again, then the request in the same tick. The request goes to the `origin` argument, which `isCurrent` compared with the live `settingsSource` origin, and `list` rechecks it with `piSourceOrigin`. A URL edit by a Pi bash command changes `endpointRevision` and the origin, so `latest.catalog !== lifetime` or origin/revision differ and the call returns `stale`. The dialog then shows the new address, and its text names the address that will really be used.
- After Cancel, timeout (120 s, inside the dialog and again `Date.now() - start`), withdraw, disable, window close and main-frame navigation: `askToList` returns false; `handle` returns `cancelled` and does not add to `allowed`. Withdraw and disable abort the lifetime signal (`forgetCatalog`, `clearCatalogs`), which closes a pending dialog (the signal is passed to `showMessageBox`) and drops the permission. A new `list` after a close needs a new click and a new dialog.
- Two calls at once for one connection share one dialog (`pending` keyed by lifetime), and both recheck origin, revision and lifetime after the answer. Different connections get separate dialogs; each names its own origin.
- The list permission (`allowed` WeakSet in pi-settings.ts) is never read by the chat grant check; the chat consent comes only from `approved` in pi-connection.ts. The page shows `consent` only from the grant. The reverse (a valid chat grant allows the list) is decision 39.
- Dialog text: "Ptah sends the saved key to <origin> to read the model list. No chat text is sent." The origin is rebuilt by `piSourceOrigin` and only accepts the literal 127.0.0.1 or [::1] form, so a connection name or URL part cannot change the text (the name is not in the text at all). The request sends the key only to `/v1/models`, no proxy, no redirect.
- Not focused window: the host returns `undefined` when the main renderer is not the one focused window, when several windows match, or in a child window. The page then says "Model loading cancelled. Your settings are unchanged." That is calm but not true in that case (see M-c).

Residual points, none a leak to a new address:
- Key rotation race: `readKey` is awaited, then one `setImmediate`. If the secret-store change event is delayed past that, a new key could be sent under a permission bound to the old key revision, to the same allowed origin. Needs a key rotation inside one tick; decision 32 already accepts a similar limit. Not proven.
- `settings:set` from the renderer can still write `provider.ptah-pi.enabled` and `.selection` (the remote gate refuses it; the desktop does not). This does not move the key: the choice is revalidated when a chat binds, and the list path does not read the choice.
- A page in a child window (display window) shares the same RPC bridge. If such a window can call `provider:piSettings` while the main window is focused, it could open the dialog for an address that is already the user's own. I did not read what the child windows expose.

## Minor and moderate findings (new or left)

- M-a. `change()` for `models` sets `state` from the reply (pi-settings.component.ts `this.state.set(s)`), and the host builds the failure reply with `status: 'unavailable' | 'missing-key' | 'stale'`. With the server off, the page then shows "Source unavailable." as the global status of Pi, although the saved choice is intact. Same for another connection than the saved one. Fix: on a `models` failure keep `state` and show only the reason.
- M-b. Busy text. `<p role="status">Loading Pi settings…</p>` also shows while the native dialog waits (up to 120 s). Say "Waiting for your answer in the dialog" for `loadingModels`. Dynamically inserted `role="status"` nodes are often not read by screen readers; I did not test one.
- M-c. The host returns the same "cancelled" for a real Cancel and for "no single focused main window". Give the second case its own reason ("Bring the Ptah window to the front and try again.").
- M-d. A saved choice cannot be edited without a load: `save()` returns while `unchecked()`, and the window and output fields are read-only. With the server off the user cannot change the window or output limit of a saved model. Acceptable under decision 40, but it was the user's offline case; say so in the "not checked" text ("Start the server and press Load models to change it").
- M-e. The dialog names only the address, not the connection. Two connections to the same address have separate permissions; the user may be asked twice. Add the connection name (as plain text) to the detail.
- M-f. The dialog only opens for a main renderer loaded as `file:` with `/renderer/index.html` (composition, `candidates`). A development build served from a URL always gets "cancelled". Packaged builds use `loadFile` (post-window.ts:97), so no user impact; note for developers.
- M-g. Toggling "Enable Pi" or pressing "Load models" while another call runs is ignored silently (`change` returns when busy), and the switch snaps back with no word.

## Whole user path

1. Open settings: Pi card absent while off (B1). With Pi on, the drawer shows only the Pi section; the credentials and models tabs of the Pi connection are hidden (intended).
2. Choose connection: incompatible URLs are listed as disabled with the reason. OK.
3. Load models: dialog with address; Cancel is the default. Key goes with Bearer to `/v1/models`. OK.
4. Choose model; enter a missing window; save: validated twice, `writeGlobal` before re-read. OK. A rejected write throws and the page shows "Could not load or save Pi settings. Try again."
5. Enable: reachable only if already enabled (B1).
6. Picker: only the saved model (plus "Default", M3 remainder).
7. Server off: the picker still shows the saved model; settings keep the saved model, window and limit read-only with the reason; global status wrongly says unavailable (M-a).
8. Windows and macOS: `supported:false` renders nothing, the card is absent (no status row), the name stays "Pi". OK.

## Not checked

No run of any test, build, template check, app or dialog. I did not verify what a Pi chat does with the model id `default` from the picker, whether the status row for Pi is produced anywhere else, what the display or other child windows can call, the rendered layout, themes, narrow width, screen reader behaviour, or the new specs (I did not read them whole; the fix report says 453 tests pass). The key-rotation race is by reading only.
