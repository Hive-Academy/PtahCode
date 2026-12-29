# TASK_2026_2549_3549 · Round 1 settings fix

## Changed files

Paths below use the file basenames in this list. Test references use the corresponding .spec.ts file.

- `apps/ptah-electron/src/di/pi/pi-connection.ts`
- `apps/ptah-electron/src/di/pi/pi-connection.spec.ts`
- `apps/ptah-electron/src/di/pi/pi-settings.ts`
- `apps/ptah-electron/src/di/pi/pi-settings.spec.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts`
- `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts`
- `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.spec.ts`
- `libs/shared/src/lib/types/rpc/rpc-providers.types.ts`
- `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/backend/remote-access/src/lib/policy/remote-capability-registry.spec.ts`

## Review findings

| Finding | Outcome and implementation | Focused evidence |
| --- | --- | --- |
| B1 | Fixed. pi-settings.ts:60,179–231 checks the chat grant or an in-memory list permission. Cancel is the default, the deadline is 120 seconds and concurrent requests share the decision. pi-connection.ts:224,320,434,736,786–832,860 invalidates the per-connection signal on endpoint, key, withdrawal, disable and disposal. provider-session-composition.ts:1044–1083 checks desktop origin and binds the native dialog to the sole focused main renderer, with close and navigation cancellation. stored-loopback-catalog.ts:98,111–115 waits for pending key changes and rechecks before HTTP. pi-settings.component.ts:141,293–301 loads only on explicit action and announces cancellation calmly. | pi-settings.spec.ts:60,91,108,233, pi-connection.spec.ts:227, stored-loopback-catalog.spec.ts:114, pi-settings.component.spec.ts:74 |
| M1 | Fixed. providers-settings.component.ts:572,766,819 keeps the Pi name and limits settings to drawer and wizard. pi-settings.component.ts:34–35 renders only after a supported reply. | providers-settings.component.spec.ts:3783, pi-settings.component.spec.ts:106,110 |
| M2 | Fixed. pi-connection.ts:753–780 returns incompatible user OpenAI connections with a fixed address hint and no URL. pi-settings.ts:173 refuses them. pi-settings.component.ts:91–101 shows disabled options and a wrapping reason. | pi-connection.spec.ts:215, pi-settings.component.spec.ts:56 |
| M3 | Fixed in the Pi fetcher. pi-settings.ts:291–323 returns only the enabled, ready, validated choice and saved context length. The generic config wrapper still adds its own options. See Joins. | pi-settings.spec.ts:246, provider-models.service.spec.ts:1479 |
| M4 | Fixed. pi-settings.component.ts:275,319–342 resets the checkbox immediately, announces failure and rereads actual state, including when a rejected write reached disk. | pi-settings.component.spec.ts:248,265,277 |
| M5 | Fixed. pi-settings.ts:291 never contacts the server for the picker. pi-settings.component.ts:147,302,344,372 keeps the saved model and both limits read-only with a not checked message and the discovery failure reason. | pi-settings.spec.ts:246, pi-settings.component.spec.ts:86 |
| Minor 1 | Fixed malformed metadata and silent omission. stored-loopback-catalog.ts:11–16,60–74 tolerates invalid optional windows. Model IDs accept @ through pi-model-source.ts:124, pi-settings.ts:19 and pi-connection.ts:53. pi-settings.component.ts:127 explains unsupported IDs. Spaces and plus signs remain incompatible with history. | stored-loopback-catalog.spec.ts:23, pi-settings.spec.ts:159 |
| Minor 2 | Fixed. stored-loopback-catalog.ts:68 uses only loaded_context_length or max_model_len. | stored-loopback-catalog.spec.ts:23, pi-settings.component.spec.ts:205 |
| Minor 3 | Fixed. pi-settings.ts:152,304 and pi-settings.component.ts:164,395 enforce the 2,000,000 cap and explain manual entry. | pi-settings.spec.ts:159, pi-settings.component.spec.ts:205 |
| Minor 4 | Fixed. pi-settings.component.ts:57,66,136,203,309 keeps actions focusable while busy and returns focus to the switch after withdrawal. | pi-settings.component.spec.ts:115,137,248 |
| Minor 5 | Fixed. pi-settings.ts:272 and pi-settings.component.ts:302 preserve the saved status on validation failure and announce the reason. | pi-settings.spec.ts:175, pi-settings.component.spec.ts:172 |
| Minor 6 | Fixed. pi-settings.component.ts:196,261 uses the display name and plain instruction wording. | pi-settings.component.spec.ts:115 |
| Minor 7 | Fixed. pi-settings.component.ts:395,404 rejects decimals locally with field-specific feedback. | pi-settings.component.spec.ts:172 |
| Minor 8 | Fixed. pi-settings.component.ts:238,286–333,364 invalidates old responses and prevents stale cleanup from ending a newer request. | pi-settings.component.spec.ts:137 |
| Minor 9 | Fixed for key use. Both shared list routes use the read-only fetcher at provider-session-composition.ts:1079. Remote list callers can see the saved model. Remote Pi settings actions remain host-only. | pi-settings.spec.ts:246, remote-capability-registry.spec.ts:40 |
| Minor 10 | Assigned to chat. No billing edits in this lane. | Outside scope |
| Minor 11 | Fixed. pi-settings.ts:291 reads settings once, with no catalog request or timeout. | pi-settings.spec.ts:246 |
| Generic remote writes | Already refused for every key by remote-capability-registry.ts:212. Added regression coverage for both Pi keys. No handler change needed. | remote-capability-registry.spec.ts:33 |

The shared result additions are a disabled-source reason, cancellation and skipped-ID indicators at rpc-providers.types.ts:568,585,592. No permission token or grant input crosses RPC.

## Joins

- The Pi entry has providerSession set to pi in libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts:113. libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts:676–687 calls providerSessionModelOptions with fetchModels(providerId, null). provider-rpc.handlers.ts:728 also skips the key lookup for Pi. Both reach libs/backend/auth-providers/src/lib/provider-models.service.ts:648 and the same Pi fetcher.
- Outside the write set, libs/backend/rpc-handlers/src/lib/handlers/config-provider-session-models.ts:66,89 adds Default and can append an old saved ID when the list is unavailable. For literal single-choice parity, branch for ptah-pi after failure reporting at line 65 in providerSessionModelOptions(providerId, savedModel, readCatalog, onCatalogFailure): Promise<SdkModelInfo[]> and return only the selected catalog row or an empty array. Call site is config-rpc.handlers.ts:677. No key send occurs in this wrapper.
- For IDs containing spaces or plus signs, apps/ptah-electron/src/di/pi/pi-history.ts:74,177,271,328 needs a model-specific Zod string schema on model and modelId rather than widening the shared id schema. Coordinate with the four model validators in minor 1 before accepting those IDs. Keep historical replay tests.

## Final checks

Ran focused Jest with `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. All 9 suites and 453 tests passed.

| Project | Specs | Result |
| --- | --- | --- |
| apps/ptah-electron | pi-settings, pi-connection, provider-session-composition | 98 passed |
| libs/backend/auth-providers | stored-loopback-catalog, pi-model-source, provider-models.service | 144 passed |
| libs/frontend/chat | pi-settings.component, providers-settings.component | 186 passed |
| libs/backend/remote-access | remote-capability-registry | 25 passed |

- Scoped Ptah diagnostics twice reported unavailable after 45 seconds. Dependency graph queries remained in building state. Used targeted call-site searches and direct compiler checks.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` passed, exit 0.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed, exit 0.
- `npx eslint` on the 14 TypeScript files above exited 0 with 0 errors and 3 max-lines warnings in pi-connection.ts, provider-session-composition.ts and providers-settings.component.ts.
- Node warned about loading the two backend Jest configs as ES modules. Both suites ran successfully.

## Remaining verification

- The desktop RPC context identifies the desktop but carries no sender ID. The dialog requires a single main renderer matching the application file path, excludes child-window query markers and requires focus. Ambiguity cancels. Verify native window ownership, close and navigation in Electron.
- No app start, model load, real credentials, live remote client, rendered theme or narrow-width inspection. Used disposable loopback servers and fake inputs. Angular template compilation and visual checks remain with the coordinator. Both required UI skills were available.

## Second round

Changed nine files in the original write set. The four implementation files and their matching specs are provider-session-composition, pi-settings, providers-settings.component and pi-settings.component. The ninth is rpc-providers.types.ts. No extra consumer edits or new joins.

| Finding | Implementation | Tests |
| --- | --- | --- |
| Decision 43 | provider-session-composition.ts:974 uses the host support probe and runtime presence. rpc-providers.types.ts:559–570 shares the exact on and off rows. Off has installed and authenticated false, no deferred sign-in and the setup hint. providers-settings.component.ts:574,945,1155,1675 offers the setup card and wizard entry without counting it as configured. | provider-session-composition.spec.ts:137 exercises first use, on, off again and unsupported with the real binding and injected runtime. providers-settings.component.spec.ts:3783–3805 covers absent and off rows through the page and drawer to Enable Pi. It uses the shared host rows with a stubbed connection store. |
| Minor 4 | pi-settings.component.ts:97,126,400–417 keeps the selects focusable and restores the current value on blocked changes. | pi-settings.component.spec.ts:203 |
| M-a, M-d | pi-settings.component.ts:162,320–324 leaves the page status and saved choice intact when discovery fails. Saved limits stay read-only until the server verifies the model. | pi-settings.component.spec.ts:86,110 includes a second source. |
| M-b, M-c | pi-settings.component.ts:59 announces waiting for the dialog or model list. provider-session-composition.ts:1053 and pi-settings.ts:231 distinguish a missing focused main window from Cancel and grant nothing. | pi-settings.component.spec.ts:203 and pi-settings.spec.ts:70 |
| M-e | pi-settings.ts:60,90 places the connection name after the address, strips control, formatting and line separator characters, and limits it to 80 code points. | pi-settings.spec.ts:60 |
| M-g, reload | pi-settings.component.ts:34,302,313,341–375 supports retry after read and switch verification failures, suppresses missing methods and ignores repeated clicks with visible progress. | pi-settings.component.spec.ts:148,203 |

### Status consumers

- providers-settings-state.service.ts:755–822 uses row presence for availability and authenticated installation or deferred authentication for configuration. main-agent-options.ts:81–86 requires configuration for activation. effective-route-method.ts:245–260 maps an uninstalled session to not-installed. The Pi card displays the setup state and hint. No route, selection or default is written.
- auth-status-cache.ts:310–405 carries the row. auth-status-probes.ts:131–137 checks Antigravity for native key handling. remote-redactions.ts:80 projects status fields. auth-state.service.ts:459,494–496,575 and providers-connection-setup.service.ts:253–260 require installation for readiness. chat-view.component.ts:365,519 can display the hint and requires installed authentication for recovery. Onboarding's provider-readiness.store.ts:82–89 lists no Pi session.
- provider-session-composition.ts:679–689,754 keeps chat admission and opening gated by generation. pi-composition.ts:272–280 skips connection creation when never enabled. The status probe starts no worker, requests no key and makes no Pi settings call.

### Final second-round checks

- Focused Jest with the command pattern above passed all 252 tests. apps/ptah-electron ran provider-session-composition and pi-settings (63). libs/frontend/chat ran providers-settings.component and pi-settings.component (189).
- Ptah diagnostics timed out twice after 45 seconds. Dependency graph coverage was partial. Used targeted consumer searches and direct compiler checks.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` initially found TS2353 at pi-fetch.ts:53 outside this lane. That line changed concurrently and the rerun passed. Both final exits were 0.
- `npx eslint` on all nine files exited 0 with two max-lines warnings in provider-session-composition.ts and providers-settings.component.ts and no errors.
- No live Electron, remote, model, credential, theme or narrow-width checks. Template compilation remains with the coordinator. M-f still requires a packaged file renderer for dialog ownership. The renderer receives no dialog lifecycle events, so the local loading message covers the prompt and the following request.
