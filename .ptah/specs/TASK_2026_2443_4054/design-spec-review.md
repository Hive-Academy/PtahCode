# Gate 1.7 design review: separate Gemini API and Codex API cards (#1732)

Cross-side review of `design-spec.md`, `prototype/index.html`, `prototype/README.md`, and the seven Electron screenshots. The author was a Claude lane. This review does not edit those artifacts.

Skills loaded: `ui-ux-designer`, `angular-frontend-patterns`. None missing.

VERDICT: REVISE

The F1.2 state tables, F5.1 label table, and D-14 hint are largely complete and match D-12 (four providers, one credential each, no fallback). N-1 is defined and testable. No capability in the parity inventory is dropped. Four Codex flows still change who pays, or display the wrong payer, without a confirmation that matches the home. Those are Serious. No finding is a removal, and none reopens D-12 or D-14.

## Findings

| ID | Severity | Artifact:section | Finding | Evidence | Required change |
| --- | --- | --- | --- | --- | --- |
| S-1 | Serious | design-spec §6.2 C5, §12; prototype `okE` | Confirm E ("use the API account already active") is specified to land on Connected (C5). C5 means a Ptah key is saved and the card shows a masked hint. F4.9 forbids importing that account. After confirm E the UI would claim a stored key that does not exist. | F4.9: block `codex-api` until the user saves and activates a Ptah key or confirms the active account; "Never import it." C5: "home `apiKey` + Ptah key saved + check ok", credential `API key ···· 3c7a · pay-as-you-go`. §12: "Home API, no slot → C12 → save key \| confirm E → Connected". `index.html` `okE` calls `setC('C5')`. | Add a post-confirm row that is not C5: no masked hint, credential stays "Active in Codex, not saved in Ptah", main agent may run, and the drawer must not show "API key saved". Say that confirm E does not write the secret slot. |
| S-2 | Serious | design-spec §9.1 A, §10.1, §12; prototype `act('save')` | Saving or replacing a Codex key activates the home with no confirmation when the home is already an API account. Confirm A is only specified for a ChatGPT home, and its copy ("signs the home out of ChatGPT") is the wrong statement when an API account is already paying. C12 Save is the case in the light drawer screenshot. | §10.1: "Codex Save with ChatGPT active: Save opens confirm A". §12 sends C12 "save key" to Connected with no confirm id. `act('save')` opens confirm A only when `home()==='chatgpt'`; otherwise it `setC('C5')` and says "Codex now uses the API key." F4.2 requires a warning before save, replace, or activate that switches the home. | Any `account/login/start` with `apiKey` needs an explicit confirm that names the account which will pay. Keep confirm A for a confirmed ChatGPT home. Add a separate confirm for an already-API home (including C12 save/replace): this key replaces the API account now signed in, OpenAI bills that key, Cancel leaves the home. "Save without activating" stays only for a ChatGPT home, where it does not change the payer. |
| S-3 | Serious | design-spec §9 step 2, §10.2; prototype `act('signin')` | Returning a home from an API account to ChatGPT skips confirm B when no Ptah key is stored. That switch changes who pays. The C12 drawer is the visible case: the API card offers "Use the active API account", and the OpenAI Codex drawer can still start ChatGPT sign-in. | §9 step 2 and §10.2: home on an API key → "Sign in with ChatGPT" opens confirm B. F4.3: explain the switch before sign-in. `act('signin')` opens confirm B only when `home()==='apiKey' && key==='stored'`. C12's key is `none`, so sign-in proceeds with "ChatGPT sign-in opens" and no confirm. | Open confirm B whenever the home is a confirmed API account, whether or not a Ptah key is stored. When no Ptah key exists, the body must say the home leaves the current API account and that there is no saved key to keep inactive. Cancel must not start sign-in. |
| S-4 | Serious | design-spec §6.2 C1/C9/C10, §6.3, §9 steps 4–5; prototype C-row home column and `act('remove')` | Signed-out is not a testable state. C10 merges unreadable home, timeout, and signed-out. After remove-active, §9 step 4 requires OpenAI Codex to show "Sign-in required", but the prototype's only non-API home value is `chatgpt`, and C1 uses that value, so OpenAI Codex renders Connected. Unknown-home Activate uses confirm A (claims a ChatGPT sign-out). Unknown-home Remove uses confirm D (claims ChatGPT stays). F4.7 forbids logout when ownership is unknown. | §9 step 4: remove active → C1 and "Sign-in required (explicit ChatGPT sign-in)". F4.6. F4.5 signed-out is a slash inside C10 ("Retry / Activate key"). §6.3 has O1–O3 only. C1 in `index.html` ends with `'chatgpt'`. `ocState` treats every non-`apiKey` home as Connected. `act('remove')` picks C when `home()==='apiKey'`, otherwise D. Activate is offered whenever `h!=='apiKey'`, including C9 and C10, and it opens confirm A. | Split the home into `chatgpt`, `apiKey`, `signedOut`, and `unknown`. Partner card for `signedOut`: "Sign-in required", action "Sign in with ChatGPT", no D-14 hint. Remove-active (confirmed, confirm C) ends on `signedOut`, never on Connected. On `unknown`: do not offer Activate; removal uses a confirm that says Ptah will not sign the home out; result copy is the existing "Ownership unknown" line; no `account/logout`. Confirm A is only legal when the home read is `chatgpt`. |
| M-1 | Moderate | design-spec §4.1; prototype legend; `grid-dark-1168.png`; `grid-light-1168-codex-blocked.png` | The legend says "API card left, sign-in card right" as a constant. §4.1 rule 2 puts the active card first inside its pair. Both 1168 screenshots follow rule 2: the active sign-in card is on the left (Claude Subscription; OpenAI Codex). The legend's first sentence is false for the picture it captions. | §4.1 table "Left (API key) / Right (sign-in)" plus rule 2 "active card first". `ordered()` reverses the pair when `p[1]===S.main`. Footer text in both PNGs. Default pairs in those shots (Gemini, and Claude when main is Codex) do keep API on the left. | Change the legend and §4.1 table header so API-then-sign-in is the default pair order only. State that the active card leads its pair, including when the active card is the sign-in card. Re-shot captions must use that sentence. |
| M-2 | Moderate | design-spec §4.2, §6.3 O3; `grid-light-1168-codex-blocked.png` | The blocked status "Main agent · Needs attention · Home uses an API key" does not fit the right-hand cluster at the 1168 two-column width. It wraps into the credential line. §4.2 stacks that cluster only under 26 rem, and the 400 px shot shows that stack works. The safety state is the one that breaks at the width the spec calls the pair row. | Light 1168 PNG: OpenAI Codex status fragments as "Main agent · Needs" / "attention · Home uses an API key", with "Sign in with ChatGPT" in the same cluster. Dark 400 PNG: the same pattern for G12 is one full-width line, "Main agent · Needs attention · Not installed". | At two-column card width, put the blocked status on its own full-width line under the provenance (same treatment as the narrow card), or shorten the card status to "Needs attention" and keep the reason in that full-width line. Re-capture the light 1168 blocked shot. |
| M-3 | Moderate | design-spec §8.1 | "Selected" is testable, and the unreadable-key and Codex precedence rules match N-1. The implementation sentence "Used By count ≥ 1" also counts the enabled Codex system CLI. That lane is not a user selection of `openai-codex`. A saved key plus an installed Codex CLI would show the D-14 hint while the main agent is Claude. | §8.1: selected = effective main agent, role pin, or named agent; then "Implementation: Used By count ≥ 1". F6.2 counts the enabled Codex CLI under the home credential. F9.3 and D-14: hint when the CLI provider is selected. Dark 1168 PNG shows the Codex hint while main is Claude Subscription and the card's Used for line includes "Codex CLI lane". | Hint only when `openai-codex` or `antigravity-cli` is the effective main agent, a role pin, or a named agent in the scope Settings shows. Keep the system CLI in Used By and move it with the home (F6.2). Do not let that lane alone satisfy the hint. While Used By is loading or failed, still show no hint. |
| M-4 | Moderate | design-spec §10, §14, Q-2; prototype Codex API drawer | The spec disagrees with itself on where Codex agent behavior and sandbox live. §10 says they are shown on Codex API as well as OpenAI Codex. §14 and the prototype only link to OpenAI Codex. | §10 intro: "also shown on Codex API (same `codex-agents` group; one setting, two entry points)". §14: "Stay on OpenAI Codex; also linked from Codex API". Confirm-activate and C12 screenshots: "Agent behavior and sandbox: same settings as OpenAI Codex. Open OpenAI Codex". Parity row destination is the OpenAI Codex drawer. | One rule: keep the controls on OpenAI Codex and link to them from Codex API. Do not mount a second editor. Update §10 and Q-2 to that rule. |
| m-1 | Minor | design-spec §10.1, §13 | Save/write failure keeps the form (F2.3) and §13 names `role="alert"` for save errors. No failure string is specified, so the alert text is left to the implementer. | §9 result table covers activation, logout, and unknown ownership. §10.1 rows stop at Saving. | Add one safe sentence for a refused or thrown `auth:setApiKey`, with no key material, form retained. |
| m-2 | Minor | design-spec §12, §13; prototype `cardHtml` | Spec: card Check and Retry run in place and focus returns to the card trigger. The prototype opens Credentials for every inline action, so that recovery is not demonstrated. | §12 and §13 "after card check → card trigger". `cardHtml` puts `data-open` on the action button. README: "inline actions open Credentials". | Keep the spec rule. In the prototype, run one check/retry in place and return focus to the card trigger, or note in the README that this path is spec-only and unimplemented in the static page. |

## N-1

Closed in §8.1, and the light 1168 screenshot shows the Codex half: OpenAI Codex is blocked (O3) and has no hint, while Antigravity still shows the Gemini hint.

| Question | Design answer | Testable? |
| --- | --- | --- |
| Selected | Effective main agent, role pin, or named agent in the scope Settings shows. No hint while Used By is loading or failed. | Yes. Narrow the Codex CLI lane per M-3. |
| Unreadable key | No hint. The API card shows the unreadable row with Retry. | Yes. Prototype hint requires `key === 'stored'`. |
| Codex blocked vs hint | API home → O2/O3 and no hint. Hint only when the home read is ChatGPT. Unknown home → no hint. | Yes. Precedence line: blocked-main, then unreadable key, then the state row, then the hint. |

## Traceability (F1–F9 UI)

| Item | Where the design answers it |
| --- | --- |
| F1.1 cards, pairs, filter, configured count | §4. G1 is excluded from the count (empty-light screenshot shows 5 configured). Loading, list-read error, and Retry stay on the existing grid; they are not redrawn. |
| F1.2 state fields | §6.1 G1–G13 and §6.2 C1–C14 cover missing, saved-unchecked, unreadable, checking, rejected, dependency missing, connected, selected-blocked, plus Codex inactive, activation failed, and external account. S-1 and S-4 add the missing signed-out and confirmed-external rows. |
| F1.3 open the matching id | §12. Checks do not write credentials. |
| F1.4 host unsupported | G13, C14. Registry work is architecture. |
| F2 key lifecycle | §10.1, confirm G/C/D. S-2 and S-4 complete the Codex confirm set. |
| F3 Gemini execution | G6–G9, billing line, no key on the Antigravity card. |
| F4 shared home | §9. S-1–S-4 are the gaps. Settings open, card check, and model pick do not switch the home (§9). |
| F5.1 labels | §7, derived from provider id. Drawer subtitle replaces "Provider sign-in". D-9 path is `credentialLabels(providerId)`. |
| F5.2 / F5.3 | Main column in §6. Models note in §10.1. Picker strings in §7. |
| F6 Used By | §6 and §7. The CLI lane moves with the home in the prototype (`usedBy`). |
| F7 payer at lane selection | No separate surface. Lane and role labels reuse §7. State that in §7 so a lane picker does not invent a fifth label. |
| F8 dashboard | §11. Not in the prototype (see parity). |
| F9.2–9.3 hint | §8. No automatic switch. M-3 narrows the trigger. |
| F9.4 session alias | No settings chrome. Labels in §7 are what a restored session shows. |

D-12 holds: Antigravity and OpenAI Codex cards have no key editor and no fallback copy. D-14 holds: the hint links open the API drawer and do not change the assignment. D-9 holds: both Codex drawer subtitles are ChatGPT sign-in or API key, not "Provider sign-in".

## Q-1 .. Q-4

| # | Assessment |
| --- | --- |
| Q-1 | Settled from F4.2. Not user-reserved. Save, replace, or activate that leaves a confirmed ChatGPT home uses confirm A, then activates. "Save without activating" stays, because it does not change who pays. The API-home save path is not a new product question; S-2 requires a confirm before that login. |
| Q-2 | Settled: link only (M-4). Not user-reserved. The controls already live on OpenAI Codex. A second editor is a new surface the parity inventory does not ask for. |
| Q-3 | Settled: accept identical "CA" initials. `connectionInitials` takes the first letter of each of the first two words, so "Claude API" and "Codex API" are both CA (`provider-connection-card.state.ts`). Tones come from the id hash and differ on the screenshots. The name and the API key / ChatGPT badge separate them. Not user-reserved. |
| Q-4 | Architecture-owned, not user-reserved. G6 stays the disclosed "checked when a session opens" state. Do not add a pre-open key probe unless agy already advertises an official method that does not spend. No private endpoint. |

## Parity mapping

No move/keep row with a UI is dropped. §14 plus §5, §8, §10.2, and §11 place each one. Proposed removals in the inventory are "None", and the design does not add one.

| Check | Result |
| --- | --- |
| Key editors, status, unreadable, reveal, save, remove | Gemini API and Codex API Credentials (§10.1). Pointer row stays at the old location (§8.2). |
| CLI sign-in, device flow, Check again | Antigravity and OpenAI Codex drawers (§10.2). |
| Activate saved key, displacement warning, logout | §9 confirms A–D. S-2 and S-4 fix the branches the table skips. |
| Behavior and sandbox | OpenAI Codex drawer. Codex API links there (M-4). |
| Cards, filter, sort, labels, Used By | §4, §6, §7. |
| Dashboard grouping, usage-only limits, home footnote | §11. The prototype has no dashboard frame. §11 is specific enough to build (own card per id, `apiKeyUsageOnly`, "Not active", "Codex home total, all keys. Not split by key."). Add one static frame or state in the README that §11 is spec-only reuse of those existing cards. |
| Session seeds and stored selections | Hint only (D-14). No rewrite control was designed. |

S-1 is a wrong destination for confirm E, not a deleted capability.

## Accessibility

Keyboard order on the card (details trigger, inline action, hint link) matches §13. Hint links are named "Open Gemini API connection" / "Open Codex API connection". Loading uses `role="status"`, failures `role="alert"`, confirms `role="group"`. Cancel returns focus to Replace, Remove returns focus to the key field, and confirm results move focus to the status line (`tabindex="-1"`). m-2 is the card-check focus path the prototype does not show.

Contrast mitigation is accepted. §13.1 reports the existing light-theme warning dot at 1.83:1 on `base-200`. The spec marks dots `aria-hidden` and always pairs them with `text-base-content` (14.05:1 on both themes). New warning icons use `--state-ink-need` (5.20:1 light, 8.74:1 dark). The light screenshots (G1 "Needs API key", O3 warning icon plus "Needs attention", C12 warning icon plus the unsaved-key sentence) carry the state in text. The dot does not need to meet 3:1 on its own. No token ban.

## Protocol

Pass. The spec uses agy ACP `gemini-api-key` and `GEMINI_API_KEY` for `gemini-api` only, and Codex App Server `account/read`, `account/login/start` with `{ type: 'apiKey', apiKey }`, and `account/logout` for the shared home. No private endpoint and no other product's token file or keyring.

## Screenshots reviewed

All seven, captured in the Ptah Electron host:

- `prototype/screenshots/grid-dark-1168.png`
- `prototype/screenshots/grid-light-1168-codex-blocked.png`
- `prototype/screenshots/grid-dark-400-gemini-blocked.png`
- `prototype/screenshots/drawer-gemini-api-dark.png`
- `prototype/screenshots/drawer-gemini-api-empty-light.png`
- `prototype/screenshots/drawer-codex-api-confirm-activate-dark.png`
- `prototype/screenshots/drawer-codex-api-active-not-saved-light.png`

Confirm A copy in the dark Codex drawer matches §9.1 A, including the affected-consumer line and Cancel. The C12 light drawer matches the unsaved-key warning and does not show a stored hint. README notes that 784 and 1920 were not captured; the width switcher covers them. M-1 and M-2 are visible in the 1168 grid shots. The 400 px shot shows pair stacking and a readable blocked line.
