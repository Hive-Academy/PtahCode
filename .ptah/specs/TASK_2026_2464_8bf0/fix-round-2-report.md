# FR-2b — Providers grouped vendor cards

Code paths and line numbers below are relative to `libs/frontend/chat/src/lib/settings/providers/` and refer to the final files unless noted.

## Group A — Wording

- A1. `provider-connection-card.state.ts:49–52` changes “Could not read the stored key.” to “Could not read the saved key.” and uses “saved key” in its doc comment. The card’s input comment now quotes the same sentence at `provider-connection-card.component.ts:542`. Authority is A1 at `task-description.md:179` and M-04 C1 at line 509.
- A2. `connection-drawer/credentials-tab.component.ts:259,304` changes both Retry accessible names from “Retry reading the stored key” to “Retry reading the saved key,” per A1 at `task-description.md:181`. The card site referenced as CARD:308 is at line 346 in this worktree. It already says “Retry reading the saved key for {name},” and the card spec covers that name.
- A3. `connection-drawer/credentials-tab.component.ts:497–498` changes both model-loading and model-read-failure messages from “stored models” to “saved models.” The explicit A1 row is at `task-description.md:197`. The P1 pointer to it is at line **137**, with P2 at line 138.
- Updated the exact-copy expectations for Credentials (standalone generic, custom and local unreadable messages and both model setup messages at `connection-drawer/credentials-tab.component.spec.ts:148–151,182,202,675–678`), the native Gemini block’s generic fallback (`connection-drawer/gemini-api-key-block.component.spec.ts:230`), native Overview status (`connection-drawer/overview-tab.component.spec.ts:791`), card text and accessible names (`provider-connection-card.component.spec.ts:862–890,1199`), state rows and picker reasons (`provider-connection-card.state.spec.ts:608–614,665,968–973`), and the page’s model-read failure (`providers-settings.component.spec.ts:956`). The drawer spec’s unreadable body copy was updated at its original line 646 for this group. Group B then replaced that expectation with the matrix’s subtitle and control assertions.

Focused checks passed. Jest ran all seven changed specs with **667 passing**. The chat library type check exited 0. ESLint exited 0 with the existing `max-lines` warnings in the card component and card state files.

## Group B — Drawer state ownership and F-2

- B1. `connection-detail-drawer.component.ts:348–365` drops “Stored on this machine” from the custom Overview credential row. The existing hint producer supplies the masked value, and a saved custom connection with no hint shows no credential-state text there. A1 at `task-description.md:171` and M-01 D2 authorize this. `connection-detail-drawer.component.spec.ts:605–622` verifies the custom authentication label and both hint cases. The saved custom subtitle continues to show gateway identity and the protocol when available. B1 targets the Overview row, and the existing protocol tests cover that subtitle contract.
- B2. `connection-detail-drawer.component.ts:128–130,305–312,320–359` supplies a single subtitle-owned read-failure fact for generic API-key, custom and optional-local connections. The starting custom subtitle contained gateway identity and protocol only. Its unreadable message came from the Overview row, so the change moves that message to the subtitle, where it also covers Models and Advanced. A generic API-key Overview row already returned no duplicate. M-04 D1–D3 and M-02 D1–D3 authorize the change. `connection-drawer/credentials-tab.component.ts:250–260,295–304,417–430` hides the body sentence when the subtitle supplies it. The warning icon and Retry remain in both forms, with Replace key when `canReplace` and Remove key in the generic key block. The native Gemini and Codex blocks keep their own read results and recovery controls under M-04 D3. A Credentials block whose parent supplies no read-failure subtitle still renders its own message.
- B3. The effective-route backend can return `needs-key` from `hasApiKey` alone (`libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:203–208`). The card gives `keyUnreadable` precedence in its display (`provider-connection-card.component.ts:616–622`). The drawer now gives the same fact precedence at its Overview binding (`connection-detail-drawer.component.ts:113–116,305–319`). A generic `needs-key` becomes neutral “Not checked” while the subtitle describes the failed read. An older check with reason `no-stored-credential` is omitted in the same condition so it cannot reintroduce absence copy. Authority is review F-2, matrix rule 6 and R-12 AC3.
- `connection-detail-drawer.component.spec.ts:643–691` checks one unreadable fact per tab with a raw `needs-key` status for an API-key provider, a custom gateway and a local connection. It also checks that a stale check cannot say “No key saved,” and that the generic Credentials warning icon, Retry accessible name and emission, Replace key and Remove key still work.

The first focused run passed 319 tests and failed one new masked-hint assertion. The credential row wraps the hint, so the corrected assertion requires the row’s exact text to equal the hint. ESLint also flagged duplicate static and bound class attributes, which were combined into a single binding. The rerun passed **320 tests in 3 suites** (drawer, Credentials and Providers page). The chat library type check passed on both runs. ESLint passed with zero warnings on the rerun.

## Group C — F-3 hover title

- `provider-connection-card.component.ts:631–640` handles a native status that explicitly states key absence before choosing the ordinary native title fallback. The title previously repeated “Needs key.” The title now uses the generic action sentence, “Add a key to connect {name}.” Both the card frame and its trigger receive the sentence. Other native title fallbacks remain available for statuses such as an unreadable key. The accessible-name computation is unchanged as requested.
- `provider-connection-card.component.spec.ts:921–925,1149–1157` pins the generic and native trigger titles, the native card frame title and the native “Needs key” accessible name. The provenance and Add key assertions remain.

Focused checks passed. Jest ran the card spec with **101 passing**. The chat library type check exited 0. ESLint exited 0 with the card file’s existing `max-lines` warning.

## Group D — Drawer focus return

- `providers-settings.component.ts:1808–1817,1855–1862` now consumes the recorded opener on close and focuses it if it is still connected. A normal close previously omitted that restore. Setup now uses the restore in `closeDrawer` before opening the wizard, which captures the same opener for its own close. The setup handler’s second explicit focus call was removed. The removal effect still handles a connection disappearing while its drawer is open. Authority is R-19 AC5 and the withheld case in `tests-report.md:51,105`.
- `providers-settings.component.spec.ts:3792–3802` restores the withheld assertion that the Main Agent Reassign button has focus after footer Close from the popover Sign in path. It also takes the ordinary card path and verifies that footer Close returns focus to the card trigger.

Focused checks passed. Jest ran the Providers page spec with **170 passing**. The chat library type check exited 0. ESLint exited 0 with the page file’s existing `max-lines` warning.

## Group E — Blocked-card separator spacing

- `provider-connection-card.component.ts:397–411` puts the generic blocked badge, second dot and status in one inline text flow. The second dot previously had a flex gap on each side. It now uses the same normal spaces as the first dot, and the text can wrap next to the warning icon. The second dot keeps `aria-hidden="true"` and remains a sibling of both status variants. The design’s blocked status line is specified at `design-spec.md:300–307` (S-19 and R-14 AC7). The native blocked line already renders its full precomposed status in one text flow.
- `provider-connection-card.component.spec.ts:784–810` checks the joined text and the separate hidden dot for the ordinary status and checks the separate hidden dot, exact status sentence and Retry for the unreadable variant.

Focused checks passed. Jest ran the card spec with **101 passing**. The chat library type check exited 0. ESLint exited 0 with the card file’s existing `max-lines` warning. Electron visual review is pending with the coordinator under `CLAUDE.md:79–86`. The lane verified spacing markup and rendered DOM text within the authorized focused checks.

## Decisions

- B3 uses the drawer’s Overview binding because it has both the raw route status and the current connection’s read result. A guard in the page’s `drawerStatus()` would protect that page caller, while a guard in the Overview child would require passing read state into that component. The selected seam also covers direct drawer callers and preserves route status for other consumers. It is reversible within the drawer.
- C uses the existing needs-key action sentence for hover because it is already the generic card’s title and adds guidance to the visible status. Suppressing the title would remove that guidance. The branch applies to the title alone and is reversible within the card.

## Verification summary

All groups used the requested focused Jest, chat library TypeScript and file-scoped ESLint commands. Ptah diagnostics reported zero errors in the requested source files after each group and 398 sibling errors in the project it selected. The explicit chat library type check passed in every group.

The final combined Jest invocation passed **671 tests in 7 touched suites**, with zero failures. Existing test IDs, RPC names, code identifiers and `CONNECTION_DISPLAY_NAMES` were preserved. New fixtures used no casts. Verification stayed within the prescribed focused commands. The worktree is ready for the coordinator’s commit and Electron visual review.
