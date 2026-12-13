# Gate 1.7 design re-review (revision 3): Gemini API and Codex API cards (#1732)

Cross-side re-review of revision 3 only: `design-spec.md` §19 and the sections named by S-5, M-5, M-6, m-3 and m-4, `prototype/index.html`, `prototype/README.md`, and the two Electron screenshots named for this round. The author was a Claude lane. This review does not edit those artifacts.

Skills loaded: `ui-ux-designer`, `angular-frontend-patterns`. None missing. The prototype stays static HTML, which is the Gate 1.7 contract; signal-state patterns apply at implementation, not in this pass.

VERDICT: APPROVED

S-5, M-5, M-6, m-3 and m-4 are resolved in the spec, the prototype, and a screenshot where this round required one. No Blocking or Serious finding is open. No capability is removed. No user-reserved decision is in this round.

## Finding status (revision 2 new findings)

| ID | Status | Reason |
| --- | --- | --- |
| S-5 | RESOLVED | §6.2 C7, §9 and §12 re-read the home and open A, F or H, and they open A only when that read is `chatgpt`; `unknown` lands on C10 with no login. Prototype `home()` uses the C7 re-read control and `C7_CONFIRM` sets `data-confirm`. `drawer-codex-api-c7-retry-api-home-light.png` shows C7 with the control on `apiKey` and confirm F ("Replace the API account…", "Use this key"), not confirm A. |
| M-5 | RESOLVED | `drawer-openai-codex-confirm-b-no-key-dark.png` shows one filled button, "Continue to ChatGPT sign-in", and Cancel as ghost. The status line has no "Sign in with ChatGPT" button. `codexSignIn` omits that button while confirm B is open. `keyBlock` draws the opener only when no confirm is open, matching the §19 rule of one filled primary or warning button. |
| M-6 | RESOLVED | §6.3 O6 is C9 only: Not installed, muted dot, `ChatGPT sign-in · Codex not found`, Check again, no hint (§8.1). O4 is C10 only (throw or timeout) and keeps "Could not read the Codex home". Prototype `ocState` uses that split, and the C9 drawer says Codex is not installed and offers Check again. §9 still lists a missing App Server as one cause of kind `unknown`; O6 is the partner presentation of that cause and does not restore the O4 copy. |
| m-3 | RESOLVED | §6.2 C6 credential and last check are the underlying row's, and a selected C17 keeps `API key · Active in Codex, not saved in Ptah` with no masked hint. §9 says the marker means "Ptah last completed an API login" and does not prove the saved key is still billed after an external API-to-API swap. The active-card overlay changes status only and leaves the row credential. |
| m-4 | RESOLVED | §10.1 Codex Remove confirm is §9.1 C, D or I by home. §14 "activate saved Codex key" is Activate key plus confirm A, F or H by home. |

## Extra bug fix (shared home lookup)

Resolved. `home()` is the C7 re-read value while C7 is selected, and the row's fixed home otherwise. The Credentials note and both drawer subtitles call that lookup. On the C7 `apiKey` shot the note is "This Codex home uses another API account", which is the re-read home. The row's stored home is still `chatgpt`, and that text would have been the ChatGPT sentence.

## O6 against §6.3 and §9

O6 matches §6.3 and the §8.1 hint exception: C9 is "Not installed" and Check again; O4's unreadable-home copy stays on C10. §9's kind list still treats a missing App Server as `unknown` because `account/read` cannot return another kind. The prototype card and the C9 drawer follow O6, not the O4 sentence. That does not reopen M-6.

## New findings

None. No Blocking or Serious issue in this round.

## Screenshots checked

Electron host, as named in the README for revision 3:

- `prototype/screenshots/drawer-codex-api-c7-retry-api-home-light.png` — C7, re-read home `apiKey`, confirm F, one warning button
- `prototype/screenshots/drawer-openai-codex-confirm-b-no-key-dark.png` — confirm B no-key body, underlying sign-in button hidden, one filled primary
