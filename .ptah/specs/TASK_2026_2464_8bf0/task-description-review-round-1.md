## Verdict

REVISE

## Finding status

| Finding (round 0) | Severity | Fixed (yes/partly/no) | Evidence |
| --- | --- | --- | --- |
| S1 Claude mark precedence | Serious | yes | task-description.md:326,367,422,458–463,479,687 assign the Anthropic mark to both paired drawers and the header under either filter. Singles and global mappings remain separate. R-10 AC3 now requires the missing-logo report. |
| S2 One visible source per fact | Serious | partly | §7:495–516,522–524,534–542 retain verified latency, distinguish missing from failed reads, and give M-03 a single card status. Rule 6 expressly forbids inferring absence. M-02, M-04, M-10 and M-12 still fail the per-view check below. M-05 and M-07 retain unavailable states. |
| S3 Seven parity groups and focus | Serious | partly | All seven groups have rows and source ranges below. R-19 AC2–5 covers through D-40, keyboard actions, sibling switches and inline openers. Its new universal opener rule conflicts with G-13. F-15 still overstates the check condition. |
| S4 Single cards and simultaneous drawer copy | Serious | partly | A1, A2, A4, A6, A9 and R-14 AC5 cover the named strings, single-card fallback, input labels, prompts, signed-out copy and one billing sentence with payer. R-13 AC2 still binds conflicting drawer copy alongside R-15 AC3. See items 1–3. |
| M1 Preconditions, fixtures, controls, selectors and assertions | Moderate | yes | R-04–06, R-17–18, R-21–22 give eligibility, six IDs, conditional controls, equivalent assertions, gate tests and distinct host, surface and trigger selectors. |
| M2 Terms and evidence | Moderate | yes | §4.1.1 P1–P14 uses contextual matches. P3 keeps “Replace key” and P7 keeps `/login`. R-13 AC2 updates the common table for R-16. §7:406–409, R-20 and R-24–26 separate synthetic fixtures, process records, CI and comparable bundle measurements. |
| M3 Attribution and Git | Moderate | yes | §7 tags implementation and evidence choices, including the art freeze. D-01 and D-03 distinguish selections from the request. §14:769,774 covers coordinator and lane force pushes. |
| M4 Label tests | Moderate | yes | T-04 matches DRAWER.spec:277–282. T-24 matches SCOPE.spec:288 and SCOPE:268. T-25 and R-12 AC3 require negative unreadable cases. |
| m1 Examples and Add key routing | Minor | yes | §1:54–55, §4.1:122 and D-07:691 distinguish fallback priority, exact native wording and the Codex exception. |

Q-04 remains closed. R-14 AC4 and AC6, K-13 and proposed removal A-20 require CLI or ChatGPT sign-in to remain visible even with a timestamp. Single cards retain their badges.

## Citation re-checks

Aliases follow parity-inventory.md:12–42. Ten of eleven corrected entries match. The last three entries cover one original selector check.

| Row | New claim | Real content | Match (yes/no) |
| --- | --- | --- | --- |
| §1:54 | Native missing-key text supersedes billing | STATE:659 and CARD:644–656 put native text ahead of LABELS:83 via PAGE:541–544. STATE:297–299,320–322 repeat the generic label. | yes |
| §1:55 | Native blocks share vocabulary with the card | GKEY:50 and CKEY:47 say “No API key saved” plus the consequence. STATE:659,751 use “API key · No key saved”. | yes |
| D-07 decision | Codex opens Credentials | PAGE:574–575,1706–1709 route Add and Replace through editKey. Only codex-api bypasses the wizard. | yes |
| D-14 | State selects the check route | OVERVIEW:334–339 selects labels. DRAWER:355–360 and PAGE:758,766,1624–1647 distinguish reread, Codex handling and provider check. | yes |
| G-18 | Retry on the card and distinct block actions | CARD:300–315 has Retry only. CREDS:295–321,480–481 gates Replace. GKEY:43–45,98–103 and CKEY:68–69,111–120 support Retry and conditional editing controls. | yes |
| K-07 | Five save guards with Anthropic setup exception | CREDS:354–356,489–496 check verification, trimmed input, idle state, probe identity and setup. Anthropic bypasses setup. Missing setup gives loading or reopen guidance. | yes |
| D-35 | Action-specific cancel and completion focus | CKEY:218–245,261–263,306 select input, Replace, group, Remove, Activate, consent or status, with status fallback. | yes |
| F-15 | Trigger focus only when a check starts | PAGE:1606–1623 schedules focus after dispatch regardless of the inner result. PAGE:1627–1631 can return busy, open Credentials or refresh without starting a check. PAGE:571,580 bypass that scheduling. | no |
| F-14 | Test ID on inner surface | CARD:190–197 places it there. PAGE:537 binds the connection ID to the host. | yes |
| A-30 | State and test ID share the surface | CARD:196–197 binds both inside the host. | yes |
| R-22 AC4 | Host and trigger form the focus selector | PAGE:537,1618 and CARD:205 match the selector. | yes |

### Seven parity groups

The named 15 new IDs and 15 extensions are present. The following checks concern source coverage, without claiming test execution.

1. G-19/G-20 cover installed idle ChatGPT home and unknown-account Retry (STATE:957–967, CREDS:205–207, PAGE:766).
2. S-28, S-35–36, S-46–49 and D-36–37 cover retry, save, wizard, revision, scope and session paths (PAGE:574–580,1624–1647,1706–1725,1778–1786). D-08 captures sibling preservation at PAGE:1692–1705 with the exception below.
3. D-17, D-26–29 and D-38–40 cover role close, tab keys and wrapping, account actions, tier Retry/Default/Undo and guarded endpoint edits and deletion (DRAWER:90–93,113, NTABS:234–265, ACCT:117–188, MODELS:79–112,162–178, ADV:105–109,145–146, ADVH:46–63,205–241).
4. D-31, K-07, K-11 and K-35 cover independent form and confirm conditions, setup and ID resets (CREDS:313–338,372–380,489–516,535–538).
5. D-33 and K-36 cover Gemini retry guards, draft clearing and failure focus (GKEY:41–45,98–103,137–139,163–166,187–221).
6. D-34–35 and K-37 cover Codex Enter, guards, visibility, stale prompts, partial success, announcements and reveal states (CKEY:49–52,86–91,230–267,277–293, GKEY:74–75).
7. A-26, T-04 and T-24–25 cover conditional scope, exact label tests and negative assertions as recorded under M4.

## New contradictions

1. **Serious — M-10 versus M-11, task-description.md:230,288,513–514.** Both require A9-4 to say the connection uses the active account. STATE:840–841,875–904 separates unconfirmed external activity from confirmed use. CKEY:35–38 reserves that sentence for confirmation. CKEY:104–110 offers consent before confirmation and stopping afterward. Give M-10 neutral external-account wording with save/consent choices. Reserve the use and billing assertion for M-11. Test both sides of consent.
2. **Serious — M-04 versus R-15 AC4, task-description.md:507,518,551.** The matrix removes native unreadable state from Models & Tiers while AC4 requires it wherever currently shown. DRAWER:248–256,300–303 and LABELS:51,84–85,104–105 currently provide that subtitle across tabs. Keep D1 as owner on tabs without a body statement and suppress duplicates on Overview and Credentials. Check all three views.
3. **Serious — M-02 and M-12 versus R-13 AC2 and R-15 AC3, task-description.md:167,170,174,245–247,497,505,515,529,550.** A1 assigns optional storage to subtitle, Overview and Credentials while M-02 assigns it to D1. M-02 also points local D3 at generic K-01/K-10 instead of D-23 (CREDS:246–265). A4 retains CLI sign-in in the subtitle while M-12 assigns method to Authentication mode and forbids subtitle repetition. Bind the audit to the matrix explicitly. Keep the optional saved fact once, preserve local unreadable Retry, and assign CLI method to one row with only distinct session details elsewhere.
4. **Serious — R-19 AC4 and D-08 versus G-13, task-description.md:577 and parity-inventory.md:199,221.** Main popover Sign in closes the popover. PAGE:1731–1742 overrides the captured opener with the main routing action (Reassign) when present. Preserve that exception and test it alongside ordinary inline and sibling returns. Returning to the dismissed item cannot satisfy G-13.

## Remaining items

- **Serious, blocks design.** Round 2 must resolve items 1–4 under S2, S3 and S4. Six of nine original findings are fixed and three are partly fixed.
- **Moderate, nonblocking on its own.** Correct F-15:352 to describe focus scheduling after the outer guards, including Codex dispatches that start no check. Distinguish scheduled focus from the final focused element.
- **Minor, nonblocking.** D-38–40 have action-level source lines. Add precise spec anchors during test work. “New test needed” is acceptable at plan time because R-18 AC1 and R-25 AC3 require coverage. No application or test run was performed.
