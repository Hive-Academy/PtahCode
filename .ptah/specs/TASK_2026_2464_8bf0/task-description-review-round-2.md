## Verdict

APPROVED

## Item status

| Item | Closed (yes/partly/no) | Evidence you checked |
| --- | --- | --- |
| 1. Codex consent | yes | task-description.md:232,290,515–516,554. M-10 keeps Save key, its warning and conditional Use active account. Only M-11 asserts use and billing for the existing account. R-15 AC5 tests both sides. |
| 2. Native unreadable key | yes | task-description.md:180,491,509,520,553. Overview status, Credentials block and Models & Tiers subtitle each own the warning in their respective views. R-15 AC4 checks all three for both native providers. |
| 3. Optional key and sign-in method | yes | task-description.md:158,169,172,176,245–249,507,517,520,531,552–553. The matrix controls placement. D1 alone states optional storage. D-23 retains local Retry. Authentication mode states the method on Overview and the heading or state line does so on Credentials. |
| 4. Recorded drawer opener | yes | task-description.md:580–582 and parity-inventory.md:199,221 agree on the conditional Reassign override. R-19 AC5 requires separate inline, sibling and popover return checks. See the minor test citation below. |
| 5. Card focus scheduling | yes | parity-inventory.md:352 now distinguishes outer guards, dispatch, scheduled focus and final focus. It covers the Codex paths that start no check and both bypasses. |

## Source re-checks

Source inspection only. The tests specified by the plan were not run.

| Claim | Cited location | Real content | Match (yes/no) |
| --- | --- | --- | --- |
| Confirmation separates the two external-account states | STATE:840–843,875–904 | The confirmed branch can reach api-active-confirmed. An unconfirmed API home without a saved key falls through to api-active-unsaved with Save key. | yes |
| Consent changes the block and its actions | CKEY:35–48,75,97–110,160–161,191 | A missing slot before consent opens editing with Save and conditional consent. The warning concerns the replacement key. Confirmation enables the account-use and billing text and the save-or-stop choices. | yes |
| Both native headers currently carry unreadable status across tabs | DRAWER:85,248–256,300–303 and LABELS:48–55,84–85,104–105 | Both providers resolve unreadable to “API key · Stored key unreadable” in the shared header. | yes |
| M-10 currently shows the absent-key subtitle on Models & Tiers | DRAWER:253–255,300–303 and LABELS:48–58,104–105 | The drawer supplies only unreadable, stored or none for native keys. Codex inherits “API key · No key stored” for none. Neither special Codex subtitle is selected. | yes |
| Local storage repeats and has a separate Retry path | DRAWER:315–316,328–329,334–338 and CREDS:246–262 | The subtitle, credential row and local block repeat storage. Local has no masked hint. The unreadable branch emits a retry without edit or delete controls. | yes |
| The method has separate Overview and Credentials locations | DRAWER:31,258,291–292,317,325, LABELS:73–77,93–97, OVERVIEW:193 and CREDS:156,177,211 | Overview has an authentication mode. Credentials has a CLI heading or ChatGPT state line. The current subtitle also carries method words targeted by A4. | yes |
| Reassign can replace the captured opener | PAGE:1692–1705,1726–1742 | Sibling navigation preserves the first opener. Popover sign-in closes the popover, opens Accounts and substitutes the routing action if found. | yes |
| D-08 cites existing proof of return to Reassign | PAGE.spec:3196–3220,3056–3063 | The test focuses Reassign before opening, checks Accounts, closes and reopens on Overview. The close helper clicks and renders. Neither asserts focus after closing. | no |
| Focus scheduling follows dispatch even without a provider check | PAGE:571,579–581,1606–1631,1711–1725 | Two guards return early. Dispatch then schedules an optional trigger focus even if Codex returns busy, opens Credentials or refreshes. Key Retry and Check again bypass this path. | yes |

**Models & Tiers observation.** I agree with the revision. The current M-10 subtitle reports storage only. R-15 AC4 therefore requires no external-activity statement on this tab. P14 and A1 explicitly cover “No key stored” and its prefixed form (task-description.md:150,164–165). R-12 AC1–2 (:524–525) require “No key saved” where absence is displayed. M-10 D1 (:515,520) omits the key-state subtitle entirely, so the replacement phrase does not appear there.

## Open items for the user

none

## Fresh contradictions from round 2

1. **Minor, nonblocking — parity-inventory.md:221 (D-08).** PAGE.spec:3196 is a test to extend for G-13. Its current assertions cover navigation only. Mark the focus assertion as needed and check the focused element immediately after closing, before reopening the card. R-19 AC5 already requires this outcome.
