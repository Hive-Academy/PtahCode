# Gate 1.7 design re-review (revision 2): Gemini API and Codex API cards (#1732)

Cross-side re-review of `design-spec.md` (revision 2), `prototype/index.html`, `prototype/README.md`, and the Electron screenshots. The author was a Claude lane. This review does not edit those artifacts.

Skills loaded: `ui-ux-designer`, `angular-frontend-patterns`. None missing.

VERDICT: REVISE

Rev-1 S-1, S-3, S-4, M-1 through M-4, m-1 and m-2 are resolved in the spec, the prototype, and a screenshot where one exists. S-2 is only partial: save and activate pick confirm A, F or H by home, but C7 Retry is still hardcoded to confirm A in §12, §18, the prototype and the README. That login can name the wrong payer. No finding is a removal. D-12 and D-14 are not reopened. The §18 ownership marker does not conflict with D-14.

## Finding status (revision 1)

| ID | Status | Reason |
| --- | --- | --- |
| S-1 | RESOLVED | C17 is not C5: no slot write, credential "Active in Codex, not saved in Ptah", drawer never says "API key saved" (§6.2, §9.1 E, §10.1). Prototype `okE` sets C17. Screenshot `drawer-codex-api-active-account-confirmed-light.png`. |
| S-2 | PARTIAL | Save and activate use A, F or H by home, and confirm F names the current API account and the new key (`drawer-codex-api-confirm-f-api-home-light.png`). C7 Retry still always opens confirm A (§12, §18, `index.html` `data-confirm="A"`, README). See S-5. |
| S-3 | RESOLVED | Confirm B opens for every `apiKey` or `unknown` home, with or without a stored key. No-key body is in §9.1 B and `drawer-openai-codex-confirm-b-no-key-dark.png`. `cancelConfirm` starts no sign-in. |
| S-4 | RESOLVED | Home kinds are `chatgpt`, `apiKey`, `signedOut`, `unknown`. C15/C16 and O5 exist; remove with confirm C ends on C15 and "Sign-in required" (`grid-dark-1168-codex-signed-out.png`). Unknown home: no Activate, save stores only, remove uses confirm I and does not log out. Confirm A is asked only for a `chatgpt` home in `act('activate')` / `act('save')`. |
| M-1 | RESOLVED | §4.1 and the grid caption say API-then-sign-in is the default and the active card leads its pair. Light 1168 puts OpenAI Codex first; dark 1168 puts Claude (Subscription) first. |
| M-2 | RESOLVED | Blocked status is its own full-width line. Light 1168 shows "Main agent · Needs attention · Home uses an API key" under the provenance, with only the action and badge in the cluster. The 400 px shot shows the same line for G12. |
| M-3 | RESOLVED | §8.1 limits "selected" to main agent, role pin or named agent. Prototype `selected()` skips "Codex CLI lane". The dark 1168 hint is present because the Setup pin is on. |
| M-4 | RESOLVED | §10, §14 and Q-2 keep behaviour and sandbox on OpenAI Codex. Confirm A, confirm F and C17 screenshots show a link row and no second editor. |
| m-1 | RESOLVED | §10.1 "Save failed" has a safe sentence for both keys, `role="alert"`, focus to the field. Prototype `SAVE_FAIL` matches. No screenshot; README says the failure toggle is uncaptured. |
| m-2 | RESOLVED | `cardCheck` runs in place and focuses the card trigger (`.trigger`). README states that. The C7 confirm choice is S-5, not this focus rule. |

## Codex payer rule

Holds for every path except C7 Retry.

| Path | Result |
| --- | --- |
| `account/login/start` with `apiKey` on `chatgpt` | Confirm A names ChatGPT sign-out and this key as the payer. Cancel stores and starts nothing. |
| Same on `apiKey` (C12, C17, C18, C5 replace) | Confirm F names the current API account and this key. Cancel leaves the entry and starts nothing. |
| Same on `signedOut` | Confirm H names this key as the payer and says OpenAI Codex stays signed out. |
| Same on `unknown` | No login and no confirm. The key is stored inactive (§9, `act('save')`). |
| ChatGPT sign-in that displaces an `apiKey` or `unknown` home | Confirm B names the ChatGPT plan as the next payer, including the no-key and unknown bodies. Cancel starts nothing (`cancelConfirm`). |
| ChatGPT sign-in on `chatgpt` or `signedOut` | No confirm. Nothing API-side is displaced (decision a). |
| Remove when the owner is unknown | Confirm I. `okI` does not sign the home out. An unknown home is never logged out. |

## §18 decisions

| Call | Judgement |
| --- | --- |
| (a) No confirm for ChatGPT sign-in on a signed-out or ChatGPT home | Accept. Not user-reserved. F4.3 is about leaving an API account. These two homes have no API account to displace, and the existing sign-in page names the ChatGPT account. |
| (b) Save on an unknown home stores without activating | Accept. Not user-reserved. Storing does not change who pays. A login here would act on an owner Ptah cannot read. |
| (c) Ptah activation marker plus a confirm-E flag | Accept as an architecture constraint. It does not conflict with D-14. D-14 forbids a marker that migrates old `antigravity-cli` / `openai-codex` selections (U-1 option B), and it forbids a rewrite and undo. This marker does not rewrite those selections and does not switch the provider. It records that Ptah's own `account/login/start` succeeded, so a later remove may call `account/logout` only then (F4.7). The confirm-E flag records the F4.9 / D-11 confirmation and is cleared when the home leaves `apiKey`, on Save, or on "Stop using the active account". Architecture chooses the store (§15, §17). |

One limit belongs in the spec (m-3 below). `account/read` returns kind only, and the marker clears only when the kind leaves `apiKey`. An external API-to-API replacement still looks like C5. The marker means "Ptah last completed an API login", not "the masked key is still the billed account".

## Confirm B, two filled buttons

Moderate, not Serious. `drawer-openai-codex-confirm-b-no-key-dark.png` shows a filled primary "Continue to ChatGPT sign-in" and, still enabled under it, a filled primary "Sign in with ChatGPT". One primary action per surface (`ui-ux-designer` prototype rule). The lower button does not skip the confirm: `act('signin')` only opens B again. See M-5.

## State rows C15–C18, O4, O5, confirms F, H, I

C15, C16, C17, C18, O5, F, H and I agree across §6.2, §6.3, §9 and the prototype. C15 save and C16 activate ask H. C18 activate asks F. C17 has no masked hint and "Stop using the active account" returns to C12 without logout. O5 sign-in has no confirm. Confirm I is what unknown and unmarked `apiKey` removal uses, and the result is C12 or C10 with no logout.

Two cells disagree with that table. C7's action in §6.2 says the confirm matches the re-read home, but §12 and the prototype always use A (S-5). O4 folds C9 (Codex not installed, card "Not installed") into the same "Check failed" partner row as C10 (M-6). C6's credential cell says "same", which is C5's masked hint, while C6 also covers C17 (m-3).

## New findings

| ID | Severity | Section | Finding | Evidence | Required change |
| --- | --- | --- | --- | --- | --- |
| S-5 | Serious | design-spec §6.2 C7, §9, §12, §18; prototype C7; README | C7 Retry always opens confirm A. Confirm A is legal only on a `chatgpt` read and says the home signs out of ChatGPT. Activation can fail while the home is still an API account or still signed out (§9.1 "previous account", confirms F and H). That retry is an `account/login/start` with `apiKey` and names the wrong payer. | §6.2 C7: "confirm that matches the re-read home". §9: C7 retry follows the home table; "Confirm A is legal only when the home read is `chatgpt`". §12 and §18 m-2: "C7 Retry opens confirm A". `index.html` C7 home is fixed to `chatgpt` and the button sets `data-confirm="A"`. README: "C7 Retry with confirm A". | C7 Retry opens A, F or H from the re-read home. Never open A unless that read is `chatgpt`. Align §12, §18, the prototype row and the README. |
| M-5 | Moderate | prototype `codexSignIn`; `drawer-openai-codex-confirm-b-no-key-dark.png` | While confirm B is open, the drawer shows two filled primary buttons: "Continue to ChatGPT sign-in" and "Sign in with ChatGPT". | `confirmB()` uses tone `primary`. The sign-in control uses `btn primary` for an `apiKey` home and stays in the panel under the confirm (`index.html` `codexSignIn`). The screenshot shows both filled. | While the confirm group is open, hide the underlying sign-in button or draw it as ghost. Leave one filled button, the confirm. |
| M-6 | Moderate | design-spec §6.2 C9, §6.3 O4 | O4 treats a missing Codex App Server (C9) as the same partner state as an unreadable home (C10): "Check failed" and "Could not read the Codex home". The Codex API card correctly says "Not installed". | §9 defines `unknown` as a throw, a timeout, or a missing App Server, and O4 lists "(C9, C10)". C9 status is "Not installed" with "Check again". The prototype `ocState.unknown` is "Check failed" for both. | On C9, OpenAI Codex says Codex is not installed, with Check again. Keep O4's "Could not read the Codex home" for C10 only. |
| m-3 | Minor | design-spec §6.2 C6, §9 marker | C6 says credential and last check are "same" as C5, but C6 is also selected C17. A literal read shows a masked key Ptah does not have. The marker sentence also over-claims what `account/read` can prove. | C6 evidence: "C5 or C17 + driver". C5 credential: `API key ···· 3c7a · pay-as-you-go`. The next paragraph says C17 never shows a masked hint. The prototype keeps the row credential when it overlays "Active for main agent". §9 clears the marker only when the kind leaves `apiKey`. | Write C6's credential as the underlying row's credential, and state that a selected C17 keeps "Active in Codex, not saved in Ptah". State that the marker does not prove the saved key is still the billed key after an API-to-API swap. |
| m-4 | Minor | design-spec §10.1, §14 | Two handoff cells still describe the pre-revision confirm set. | §10.1 Remove confirm for Codex is "§9.1 C or D" and omits I. §14 "New activate saved Codex key" is "Activate key + confirm A (§9)" and omits F and H. §9 and the prototype already implement I, F and H. | Point those cells at C, D or I, and at A, F or H. |

## Screenshots checked

Electron host, as named in the README:

- `prototype/screenshots/grid-dark-1168.png` — active sign-in card leads; D-14 hint with the Setup pin on
- `prototype/screenshots/grid-light-1168-codex-blocked.png` — O3 status on its own line; no D-14 hint on the API home
- `prototype/screenshots/grid-dark-1168-codex-signed-out.png` — C15 and O5 "Sign-in required"; no hint
- `prototype/screenshots/grid-dark-400-gemini-blocked.png` — G12 blocked line under the action row
- `prototype/screenshots/drawer-codex-api-confirm-activate-dark.png` — confirm A, one warning button, link row
- `prototype/screenshots/drawer-codex-api-confirm-f-api-home-light.png` — confirm F names the unsaved API account and the new key
- `prototype/screenshots/drawer-openai-codex-confirm-b-no-key-dark.png` — confirm B no-key body; two filled primaries (M-5)
- `prototype/screenshots/drawer-codex-api-active-account-confirmed-light.png` — C17, no masked hint, no "API key saved"

Not opened this pass: `drawer-gemini-api-dark.png` and `drawer-gemini-api-empty-light.png` (README: unchanged r1 surfaces). Not captured, per the README: confirms H and I, the save-failure alert, the in-place card check, and the 784 px and 1920 px widths. H and I were checked in §9.1 and in `act()`.
