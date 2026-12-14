# Plan revision round 2 — TASK_2026_2464_8bf0

This round closes the four new contradictions and the remaining F-15 item of `task-description-review-round-1.md`. It changes only `task-description.md` and `parity-inventory.md`. Aliases follow the `## File aliases` table of each artifact. Line numbers below are the line numbers after this round.

## Items addressed

| Item | What changed | Where | Source lines re-read |
| --- | --- | --- | --- |
| 1. Serious — M-10 against M-11 | M-10 D3 now has neutral text for an external account that is not confirmed: "An API key is active in this Codex home and is not saved in Ptah. Ptah has no copy of that key and cannot see which key it is." It has no "{name} uses …" sentence and no billing sentence. Its choices stay: the key field with "Save key" and its warning, and "Use active account" when `canConsent` is true. M-11 D3 is now the only state with the A9-4 text (use and billing), with "Save a key in Ptah" and "Stop using the active account". Row A9-4 is now M-11 only. Row A3 (STATE:898) points the Credentials block to M-10 D3. New R-15 AC5 requires tests on both sides of consent | task-description.md:232 (A3); :290 (A9-4); :515 (M-10); :516 (M-11); :554 (R-15 AC5) | STATE:840-843; STATE:875-904; CKEY:35-48; CKEY:68-110; CKEY:160-161; CKEY:189-191 |
| 2. Serious — M-04 against R-15 AC4 | For a native connection, D1 keeps "Saved key unreadable" on each tab without a body statement of its own (Models & Tiers). D1 drops it only on Overview (the status states it) and Credentials (the native block states it). The D1 surface definition allows a tab-dependent text only where a matrix row names tabs. The note under the matrix no longer lists M-04 (native) among the states that Models & Tiers does not state. Row A1 (STATE:660 …) matches. R-15 AC4 requires a test of the three views (Overview, Credentials, Models & Tiers) of `gemini-api` and `codex-api` | task-description.md:180 (A1); :491 (D1); :509 (M-04); :520 (note); :553 (R-15 AC4) | DRAWER:248-257; DRAWER:300-319; LABELS:48-58; LABELS:84-85; LABELS:104-105 |
| 3. Serious — M-02 and M-12 against R-13 AC2 and R-15 AC3 | (a) New binding paragraph at the start of section 4.2: the matrix decides the surface, an audit row decides the wording, and the matrix applies when they disagree. (b) Optional saved key: D1 "Local server · Optional key saved on this machine" is the one statement in each drawer view. Rows DRAWER:328 and CREDS:248 remove their restatement. The Overview credential row shows "No key needed". (c) M-02 D3 points at the local view of D-23 (CREDS:246-262), not K-01 and K-10. The local unreadable Retry stays, with the accessible name "Retry reading the saved key". (d) CLI method: on Overview, only the "Authentication mode" row (OVERVIEW:193) states it. D1 shows only the CLI name or the account. The credential row shows "Managed by the {CLI}" or "Signed in as {account}". On Credentials, the block heading or state line states it. A4 rows LABELS:73-74, LABELS:92-93, DRAWER:31, DRAWER:317 and DRAWER:325 now name their matrix cell. The matrix note says that Models, Accounts and Advanced do not state the method in M-12 and M-13. R-15 AC4 adds a one-statement test for M-02 | task-description.md:158 (binding); :169; :172; :176 (A1); :245-249 (A4); :507 (M-02); :517 (M-12); :520 (note); :553 (R-15 AC4) | DRAWER:30-36; DRAWER:258; DRAWER:291-292; DRAWER:311-332; DRAWER:334-338; LABELS:70-99; OVERVIEW:193; OVERVIEW:196-216; CREDS:153-238; CREDS:246-262 |
| 4. Serious — R-19 AC4 and D-08 against G-13 | R-19 AC4 now says "recorded opener". The captured element is the rule, and the sibling switch keeps the first opener. A named exception for G-13 says that the popover "Sign in" leaves the DOM and that `openAccountSignIn` replaces the opener with the Main Agent Reassign action when it exists. R-19 AC5 requires tests, next to each other, for the inline-action opener, the sibling switch and the G-13 return to Reassign. Parity rows D-08 and G-13 state the same exception, and D-08 lists PAGE.spec:3196 as the G-13 test | task-description.md:580-582 (R-19 AC4, exception, AC5); parity-inventory.md:199 (G-13); :221 (D-08) | PAGE:1688-1705; PAGE:1726-1742 |
| 5. Moderate — F-15 | F-15 now describes the two outer guards that return before focus is scheduled. After them, focus is always scheduled after the `checkProvider` dispatch, whatever the inner result. The row names the Codex dispatches that start no check (busy home or running check, `activation-failed` → `openCodexKey`, re-read with `state.refresh`). It separates scheduled focus from the element that ends up focused. It keeps the two bypasses (PAGE:571, PAGE:580) | parity-inventory.md:352 (F-15) | PAGE:565-582; PAGE:1606-1647; PAGE:1711-1725 |

## Verification

### Item 1

- STATE:840-841: `api = home.homeAccount === 'apiKey'`; `confirmed = api && !saved && home.activeAccountConfirmed`.
- STATE:875-884: only `confirmed` (or `activated`) reaches `ready('api-active-confirmed', external, time)`.
- STATE:893-904: `api && !saved` without confirmation returns `api-active-unsaved` with the status "API key active, not saved in Ptah", the action `save-key` and the picker reason "Save a key or confirm the active account".
- CKEY:35-38: the sentences "{name} uses the API account already active in Codex." and "… OpenAI bills {name} runs to that account." show only under `home()?.activeAccountConfirmed`.
- CKEY:39-48 and CKEY:160-161: without confirmation and with a `missing` slot, the block shows "No API key saved. {name} needs a key to run." and `editing()` is true. M-10 therefore never shows the A9-4 text today.
- CKEY:97-106: in the edit view, "Save key" and, when `canConsent()` is true (CKEY:191), "Use active account" show. The warning for an `apiKey` home is CKEY:75.
- CKEY:108-110: after confirmation, "Save a key in Ptah" and "Stop using the active account" show.

### Item 2

- DRAWER:248-256: `labels` passes `keyState: 'unreadable'` for a native connection with `keyUnreadable`.
- DRAWER:300-303: `subtitle` returns `labels()?.drawerSubtitle` first. The subtitle is in the header (DRAWER:85), so it shows on every tab.
- LABELS:51, LABELS:84-85, LABELS:104-105: `gemini-api` and `codex-api` map `unreadable` to "API key · Stored key unreadable".
- Result: today the Models & Tiers view of a native connection states the unreadable key through D1 only. The new M-04 D1 cell keeps it there.
- Observation, no change: DRAWER:253-255 passes only `stored`, `none` or `unreadable`, so the `active-unsaved` and `not-active` subtitles (LABELS:56-57) do not reach the drawer. In M-10, today's Models & Tiers view shows "API key · No key stored", which states no externally active state. R-15 AC4 therefore requires no M-10 statement on that tab.

### Item 3

- DRAWER:315-316: the local subtitle is "Local server · Key stored locally", "Local server · Stored key unreadable" or "Local server".
- DRAWER:328-329: the local Overview credential row is "Optional key stored on this machine", the unreadable text or "No key needed".
- DRAWER:336: `overviewKeyHint` is set only for the `api-key` and `custom` kinds, so a local server has no masked hint. The old M-02 D2 "masked hint" was not possible.
- CREDS:246-262: the local Credentials case is a separate `@case ('local')`, not the generic `keyBlock` (CREDS:263-265). CREDS:248 adds " An optional key is stored on this machine." CREDS:250-260 shows the unreadable line and a Retry with the accessible name "Retry reading the stored key". The case has no Replace and no Delete.
- DRAWER:30-31, DRAWER:258 and DRAWER:291-292: the Overview "Authentication mode" value (OVERVIEW:193) is "CLI subscription" for `claude-cli`, or `labels().authMode` ("CLI sign-in", LABELS:76; "ChatGPT sign-in", LABELS:95).
- DRAWER:317 and DRAWER:325: the CLI subtitle "CLI subscription · {CLI} login" and the credential row "{CLI} login session" repeat the method in the Overview view.
- LABELS:74-77 and LABELS:93-97: card subtitle, drawer subtitle, `authMode` and `overviewCredential` all carry the method today. LABELS:77 already uses the method-free form "Managed by the Antigravity CLI".
- CREDS:156, CREDS:177 and CREDS:211: the Credentials sign-in blocks state the method in their heading or state line.

### Item 4

- PAGE:1692-1693: `openDrawer` records `activeElement` as `drawerOpener`.
- PAGE:1701-1705: `openSibling` restores the first opener after the switch.
- PAGE:1735: `openAccountSignIn` sets `mainPopover` to null, so the popover "Sign in" leaves the DOM.
- PAGE:1737-1741: after `openDrawer(claude.id, 'accounts')`, the code finds `[data-testid="routing-node-main-agent"] [data-testid="routing-node-action"]` and, when it exists, sets `drawerOpener` to it.
- PAGE:1727-1729: the code comment confirms the return to Reassign, "else to whatever held focus".

### Item 5

- PAGE:1607-1610: when the route is not ready, `checkFromCard` calls `state.checkConnection()` and returns. No focus is scheduled.
- PAGE:1611-1612: while a save, a Codex check or a connection check runs, it returns. No focus is scheduled.
- PAGE:1613-1622: otherwise it calls `void this.checkProvider(id)` and always calls `afterNextRender(...)` to focus the card trigger. The inner result does not change this.
- PAGE:1620: the focus call uses optional chaining, so no element gets focus when the trigger is not in the DOM.
- PAGE:1625: a connection other than `codex-api` goes to `state.checkProviderConnection(id)`.
- PAGE:1627: `codex-api` returns while a Codex check runs or the home is busy.
- PAGE:1629: `activation-failed` calls `openCodexKey()`, which opens Credentials only when the home allows it (PAGE:1711-1718).
- PAGE:1630-1631: `key-unreadable`, a home account that is not `apiKey`, a home read reason, or a key that is neither activated nor confirmed calls `state.refresh()`.
- PAGE:571: `keyRetryRequested` calls `state.refreshConnections()` and bypasses `checkFromCard`.
- PAGE:580: `checkAgainRequested` calls `checkAgain(...)` (PAGE:1721-1725) and bypasses `checkFromCard`.

## Items not addressed

| Item | Reason |
| --- | --- |
| — | None. All five items are addressed. |

Not changed, as the brief instructs: Q-04 stays closed. "New test needed" stays acceptable at plan time. Rows D-38 to D-40 keep action-level source lines. No source code, review file, `context.md` or `decisions.md` was edited, and no check or application was run.
