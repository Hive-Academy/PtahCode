# Task Description — TASK_2026_2464_8bf0

Settings > Providers: one card for each vendor, correct brand marks, one term for each concept.

`context.md` is the requirement of record. This document adds the audits, the scope boundary and the acceptance criteria.
`parity-inventory.md` lists every capability that must stay. Row ids such as `A-16` or `S-09` point to that file.

Each rule has one tag:

- `user-requested`: the rule comes from the request in `context.md`.
- `project-rule`: the rule comes from `CLAUDE.md`, a repository configuration, or a code comment.
- `lane-proposed`: this phase added the rule. Section 12 collects these rules.

When the acceptance criteria (AC) of one requirement have different sources, each AC carries its own tag in square brackets. A requirement tag applies to each AC without a tag.
All nine open questions are closed. `decisions.md` records the resolutions, and section 13 repeats them.

## File aliases

| Alias | Path |
| --- | --- |
| PAGE | `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` |
| CARD | `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts` |
| STATE | `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts` |
| PAIRS | `libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts` |
| OPTIONS | `libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts` |
| HINT | `libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts` |
| WIZARD | `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts` |
| CONFIRM | `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts` |
| DRAWER | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts` |
| OVERVIEW | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts` |
| CREDS | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts` |
| GKEY | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts` |
| CKEY | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts` |
| ADV | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.ts` |
| LABELS | `libs/frontend/core/src/lib/services/connection-credential-labels.ts` |
| CORE | `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` |
| NAMES | `libs/shared/src/lib/providers/connection-display-names.ts` |
| REG | `libs/shared/src/lib/providers/provider-registry.ts` |
| SLUGS | `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts` |
| ART | `libs/frontend/ui/src/lib/native/brand-mark/provider-brand-art.vendored.ts` |
| MARK | `libs/frontend/ui/src/lib/native/provider-mark/provider-mark.component.ts` |
| ADVH | `libs/frontend/chat/src/lib/settings/providers/connection-drawer/advanced-tab.component.html` |
| SCOPE | `libs/frontend/chat/src/lib/settings/providers/setting-scope-row.component.ts` |

`X.spec` is the spec file next to `X`.

## 1. Context

The code shows these facts today.

- The Providers page renders one card for each connection in one grid (PAGE:533-584). The card component is `ptah-provider-connection-card` (CARD:190-198).
- Six connections are three vendor pairs: `anthropic` + `claude-cli`, `gemini-api` + `antigravity-cli`, `codex-api` + `openai-codex` (PAIRS:10-14). The page already puts the two cards of a pair next to each other (PAIRS:25-46). The page does not show that they are one vendor.
- The name of each paired connection has the vendor word and the modality: "Claude (API)", "Claude (subscription)" and four more (NAMES:4-11).
- The modality comes from five possible sources on one API card. They do not all show in one state. For `gemini-api` without a key, the card shows the name "(API)", the badge "API key" (LABELS:82), the credential line "API key · No key saved" (STATE:659), the status "Needs API key" (STATE:470) and the action "Add API key" (CARD:706). In that state the native credential line replaces the billing subtitle "API key · pay-as-you-go" (LABELS:83; CARD:644-656), so the billing subtitle does not show. A generic card without a more specific provenance falls back to the modality label "API key" (STATE:320-322), the same text as its badge (STATE:297-299).
- The code shares the word "saved" in some places and "stored" in others for an absent key, but the exact strings differ. The card says "API key · No key saved" (STATE:659; STATE:751). The native key blocks say "No API key saved. {name} needs a key to run." (GKEY:50; CKEY:47). The drawer and the label table say "No key stored" with or without the "API key · " prefix (DRAWER:312; DRAWER:330; CREDS:310; LABELS:50).
- No card shows a brand logo. The card and the drawer header show two initials (CARD:210-215; DRAWER:82). The card has an input `fallbackMark` that it does not use (CARD:476-477).
- The icon system exists and has vendored art for 15 brands (ART:41-187). Other surfaces in the same folder already use it (`main-agent-section.component.ts:81`; WIZARD:347; `provider-consumer-assignments.component.ts:223`).
- The initials are not unique. "Claude (API)" and "Codex (API)" both give "CA". "Claude (subscription)" and "Codex (subscription)" both give "CS" (STATE:345-352; DRAWER.spec:325).
- The same page is a part of the onboarding "ready" step, at a width of about 400 px (`libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.ts:166`; PAGE:530-532).
- The branch `fix/gemini-codex-api-cards-visual-followup` (pull request #1798) changes the same files. It is not in `origin/main` (remote refs read in this phase). It changes "No key stored" to "No key saved" at DRAWER:312, DRAWER:330, CREDS:310 and LABELS:50.

## 2. Classification

| Field | Value |
| --- | --- |
| Type | FEATURE (change of an existing user interface, no new host capability) |
| Depth | Full: a design phase, then architecture, implementation, test and visual review |
| Estimate | Large. About 12 source files, 1 new group element, about 16 unit spec files, about 8 end-to-end and screenshot files, new visual baselines. About 4 to 6 work days after the design phase |
| Priority | Medium |
| Priority basis | The request is about clarity. No user flow is blocked and no data is at risk. The page is on the onboarding path, which increases the value. The order depends on pull request #1798 (Risk K-01) |

## 3. Scope

### In scope

- The card list of the Providers page: one group card for each of Claude, Codex and Antigravity, with two sub-cards.
- The visible name of a sub-card ("API", "Subscription").
- Brand marks on group headers, on single cards and in the drawer header, from the vendored art only.
- The wording of cards, the drawer (all five tabs, text only), the key blocks, the Codex confirmation prompts and the status lines (Audit A, groups A1 to A7, and A9).
- The credential line of the scope row on the card (SCOPE:268), because it is a part of the card face when `scope` is bound (parity row A-26).
- The label table `LABELS` in `libs/frontend/core`, because the card and the drawer read their text from it.
- The key-state term in the setup wizard (Audit A, group A1, wizard rows), text only (Decision D-07, Q-03 closed).
- The unit specs, end-to-end specs, screenshots and visual baselines that the changes break (`parity-inventory.md` section 7).

### Out of scope

- Host code, RPC methods, the state service (`CORE`), the provider registry (`REG`) and the values of `CONNECTION_DISPLAY_NAMES` (`NAMES`).
- New logo art. No download, no new `.svg` file, no change to the vendored art files.
- A group card for Ollama (`ollama`, `ollama-cloud`) and for OpenCode (`opencode-zen`, `opencode-go`) (Decision D-02, Q-01 closed: they keep single cards).
- The layout of the setup wizard, the Main Agent section, the "API key usage" section, and the Accounts, Models & Tiers and Advanced tabs.
- The wording of surfaces that the request does not name: the Main Agent picker, the "Add CLI instance" dialog, the consumer rows and the decision model row (Audit A, group A8).
- The Command Center surfaces that read `PROVIDER_BRAND_SLUGS`.
- The text that the host sends in `detail` fields. The renderer does not show it (CREDS:92).

## 4. Audit A — wording

Search scope: all non-spec `.ts` and `.html` files in `libs/frontend/chat/src/lib/settings/providers` and its `connection-drawer` folder, and `LABELS`. The search found 285 lines with a key term, and the wizard lines in addition.

### 4.1 Term decisions

| # | Concept | Single term | Terms that go | Reason |
| --- | --- | --- | --- | --- |
| T1 | Ptah has no key for the connection | **"No key saved"** | "No key stored", "No API key saved" | See the paragraph after this table |
| T2 | Ptah has a key | "saved" ("Key saved", "saved key") | "stored" as a verb or modifier | Same reason as T1 |
| T3 | Where the key is | "on this machine" | "locally", "on this device" | "on this machine" is the most frequent form (DRAWER:328; DRAWER:330; OVERVIEW:211; CREDS:391) |
| T4 | Enter the first key | "Add key" | "Add API key" | The other key actions have no "API": "Save key", "Replace key", "Remove key", "Activate key" |
| T5 | Enter a new key over a saved key | "Replace key" | "Replace" | CARD:713; GKEY:100; CKEY:113 |
| T6 | Erase the saved key | "Remove key" | "Delete key" | Two of three key blocks and all Codex prompts say "Remove" (GKEY:94; GKEY:102; CKEY:120; CONFIRM:169; CONFIRM:188) |
| T7 | Status: the connection has no key | "Needs key" | "Needs API key", "Needs an API key" | The card, the label and the action each said "API key" |
| T8 | Type of credential | "API key" | none | The places that name the type: the "Authentication mode" row and the key block heading. A field inside a block with that heading has the label "Key" or "New key" (A7, A9), so the heading is not repeated |
| T9 | The act and the session of authentication | "sign-in" (noun), "Sign in" (verb) | "login", "Open login" | "Sign in" is the card action (CARD:720) and the status term ("Sign-in required", STATE:127) |
| T10 | Modality of a CLI connection | "CLI sign-in" | "CLI subscription" | `LABELS` already says "CLI sign-in" (LABELS:74-76). "subscription" repeats the new sub-card label |
| T11 | Do a failed check again | "Retry" | "Retry check" | CARD:727 |
| T12 | A server on the user's computer | "Local server" | "Local endpoint" | DRAWER:34; DRAWER:315; WIZARD:298 |
| T13 | The key that the Codex API connection uses | "OpenAI API key" | "Codex API key" | The field label and the label table say "OpenAI API key" (CKEY:82; LABELS:106). It is parallel to "Gemini API key" (Decision D-08) |
| T14 | Status: the sign-in is checked only when a session starts | "Sign-in checked on open" | "Not verified" | The card and the drawer show the same state with two labels (STATE:141; OVERVIEW:48). "Not verified" reads as a failure (Decision D-09) |
| T15 | Billing of an API key | "Pay-as-you-go" one time on a card. In a drawer tab, one billing message of one sentence that names the payer: "Pay-as-you-go: Google bills this key's usage to its API account." (Gemini) and "Pay-as-you-go: OpenAI bills this key's usage to its API account." (Codex) | "API key · pay-as-you-go", "Billing: API key · pay-as-you-go." | The sub-card label already says "API". The payer (Google or OpenAI) stays (GKEY:33; CKEY:74-76) |

**"No key saved" wins over "No key stored".** These are the reasons.

1. The action is "Save key" in each key block (CARD:699; CREDS:365-366; GKEY:81-82; CKEY:97-98). The state must use the verb of the action.
2. The card and the two native key blocks already use the word "saved" (STATE:659; STATE:746; STATE:751; GKEY:50; CKEY:41; CKEY:47; HINT:62; HINT:92). This is a shared vocabulary, not one exact string: the card says "API key · No key saved", and the blocks say "No API key saved. {name} needs a key to run.".
3. The Codex text needs "not saved in Ptah" to tell a key in the Codex home from a key in Ptah (STATE:843; STATE:898; CKEY:38).
4. Pull request #1798 already changes four "No key stored" strings to "No key saved".
5. A different settings panel uses the same term (`libs/frontend/chat/src/lib/settings/ptah-ai/elevenlabs-panel.component.ts:86`).

Code identifiers and RPC names do not change (for example `auth:deleteStoredKey`, `no-stored-credential`). The rule applies to text that the user reads.

"Single term" in the table above is a shared vocabulary. The exact string of each place is in section 4.2 and in the state matrix (section 7, R-14). A term appears in a sentence only where the state matrix allows that fact on that surface.

### 4.1.1 Approved terms and exact contextual replacements

This table is the one approved-term table. R-13 and R-16 check against it. A match is a whole word or the exact phrase in user-visible text (visible text and accessible names). Text in the "Not a match" column stays.

| # | Term that goes | Match rule | Replacement | Not a match (keep) |
| --- | --- | --- | --- | --- |
| P1 | "stored" / "Stored" about a key or a credential | The word "stored" next to "key", "credential" or a key-state phrase | "saved" / "Saved" | "Storage" and "Credential storage" (nouns for the place, OVERVIEW:207; CREDS:390); "stored models" (CREDS:492-493) changes to "saved models" by row A1, not by this rule; code identifiers |
| P2 | "locally", "on this device" in a key-place phrase | The phrase "stored locally", "Key stored locally", "on this device" | "on this machine" | — |
| P3 | Button text "Replace" | The exact visible text "Replace" of `credentials-replace` (CREDS:316) | "Replace key" | "Replace key"; the verb "replaces" in a sentence (CKEY:75) |
| P4 | "Delete key", "delete" for a key | The exact text "Delete key"; the verbs "delete", "deletes", "deleted" with a key as the object (CREDS:323; CREDS:374; CONFIRM:168; CONFIRM:187; CONFIRM:280) | "Remove key"; "remove", "removes", "removed" | "Delete connection" and "Delete {name} for good?" for a custom entry (ADVH:200; ADVH:234): the object is the connection, not the key |
| P5 | "Add API key" | Exact text, also inside "Add API key for {name}" | "Add key", "Add key for {name}" | — |
| P6 | "Needs API key", "Needs an API key" | Exact text | "Needs key" | — |
| P7 | "login" as the noun for the sign-in act | "Open login", "{CLI} login", "login session", "Codex login expired" | "Sign in", "{CLI}", "sign-in session", "Codex sign-in expired" | The literal command `/login` (STATE:175; CREDS:164); test ids such as `credentials-open-login`; program names |
| P8 | "CLI subscription" | Exact phrase | "CLI sign-in" | The connection name "… (subscription)" from `CONNECTION_DISPLAY_NAMES` |
| P9 | "Local endpoint" | Exact phrase | "Local server" | — |
| P10 | "Codex API key" | Exact phrase | "OpenAI API key" | The connection name "Codex (API)" |
| P11 | "Not verified" as a status label | Exact status label (OVERVIEW:48; OVERVIEW:107) | "Sign-in checked on open" | Check-result text such as "Key verified (92ms). …" (CREDS:113) |
| P12 | "Retry check" | Exact text | "Retry" | — |
| P13 | "API key · " prefix | At the start of a card credential line or a drawer subtitle | Removed (rows A4, A7) | "API key" as the type noun where T8 allows it |
| P14 | "No API key saved", "No key stored" | Exact phrase | "No key saved", only on the surface that the state matrix names | — |

A design specification can change a replacement. It then changes the row in this table, and R-13, R-16 AC3 and the state matrix use the changed row.

### 4.2 Strings

Columns: `String | file:line | Repeats what | Proposed single term`.

Binding to the state matrix (revision round 2): the state matrix in R-14 and R-15 decides on which surface (C1 to C3, D1 to D3) a fact shows. A row in groups A1 to A9 decides only the wording of that fact. When a row names a matrix row (for example "M-02, D1"), the two agree. If a row and the matrix disagree, the matrix applies, and the design phase corrects the row.

#### A1 — key state (T1, T2, T3)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "API key · No key stored" (drawer subtitle) | LABELS:50; DRAWER:312 | "API key · No key saved" (STATE:659; STATE:751) and the Overview status "Needs API key" | No key-state text in the subtitle for this state (state matrix M-03). #1798 changes these lines to "No key saved"; the merge takes the matrix rule |
| "No key stored" | DRAWER:330 (Overview credential row); CREDS:310 (Credentials block mask) | "No key saved" | DRAWER:330: "No key saved" only when the visible status label does not state the absent key (M-03, D2). CREDS:310: "No key saved" (M-03, D3). #1798 already changes these lines |
| "No API key saved. {name} needs a key to run." | GKEY:50; CKEY:47 | "No key saved" with a different noun | "No key saved. {name} needs a key to run." (M-03, D3: the Credentials block is the one statement on that tab) |
| "API key saved" | GKEY:56; CKEY:41 | The block heading already says "… API key", and the drawer subtitle says "Key saved on this machine" | The masked hint only (Gemini). The masked hint and "Active" or "Not active" (Codex). See M-01 and M-09, D3 |
| "API key · Stored locally" | LABELS:49; DRAWER:311 | "Stored on this machine" (DRAWER:330) | "Key saved on this machine" |
| "Local server · Key stored locally" | DRAWER:315 | Same | "Local server · Optional key saved on this machine". This drawer subtitle (D1) is the one statement of the saved optional key in every drawer view (M-02) |
| "Key stored locally" | PAGE:543 | Same | "Key saved on this machine" |
| "Stored on this machine" | DRAWER:330 | The drawer subtitle "Key saved on this machine" | The Overview credential row shows the masked hint only (M-01, D2). Without a hint, the row shows no key-state text |
| "Optional key stored on this machine" | DRAWER:328 | The drawer subtitle (DRAWER:315) in the same view | Removed. The Overview credential row of a local server shows "No key needed" (a consequence, matrix rule 4) for a saved or an absent optional key. D1 states the saved optional key (M-02) |
| "(stored on this machine)" | OVERVIEW:211 | The drawer subtitle "Key saved on this machine" | Removed. The subtitle states the place (M-01) |
| "Stored encrypted on this device." | GKEY:68; CKEY:82 | "Encrypted on this machine" (CREDS:391) | "Saved encrypted on this machine." |
| "Credential: stored on this machine" | SCOPE:268 | T2 | "Credential: saved on this machine" (spec: parity row T-24) |
| "An optional key is stored on this machine" | CREDS:248 | The drawer subtitle (DRAWER:315) in the same view | Removed. CREDS:248 keeps "No key needed: this connection runs on a local server." D1 states the saved optional key (M-02, matrix rule 3) |
| "No API key is stored on this machine." | CREDS:162; CREDS:182 | "No key saved" | "No API key is saved on this machine." |
| "Stored API key" | CREDS:288 | The mask line below it gives the state | "API key" |
| "Could not read the stored key." | STATE:50 | T2 | "Could not read the saved key." |
| "API key · Stored key unreadable" | STATE:660; STATE:748; STATE:813 (card credential line); LABELS:51; DRAWER:312 (drawer subtitle) | The status "Could not read the stored key." (STATE:50) on the same card | Card credential line: no key-state text (M-04, C2). Drawer subtitle: "Saved key unreadable" for a generic connection on every tab. For a native connection: "Saved key unreadable" on each tab without a body statement of its own (Models & Tiers), and no key-state text on Overview and Credentials, where the status and the native block state it (M-04, D1) |
| "Retry reading the stored key" (accessible name) | CARD:308; CREDS:259; CREDS:304 | T2 | "Retry reading the saved key" |
| "Could not read the stored Gemini API key." | GKEY:19 | T2 | "Could not read the saved Gemini API key." |
| "Could not read the stored Codex API key." | CKEY:31 | T2, T13 | "Could not read the saved OpenAI API key." |
| "Checking for a stored key..." | GKEY:37; CKEY:29 | T2 | "Checking for a saved key…" |
| "… Nothing was stored. …" | GKEY:20; CKEY:14 | T2 | "… Nothing was saved. …" |
| "No key is stored for this provider." | CREDS:103 | "No key is stored for this connection." (OVERVIEW:84) | "No key is saved for this connection." |
| "No key is stored for this connection." | OVERVIEW:84; ADV:60 | T2 | "No key is saved for this connection." |
| "The stored key does not match this endpoint." | OVERVIEW:85; CREDS:104 | T2 | "The saved key does not match this endpoint." |
| "The stored key can only be checked against the saved address. …" | ADV:62 | T2 | "The saved key can only be checked against the saved address. …" |
| "The provider rejected the stored key." | OVERVIEW:75 | T2 | "The provider rejected the saved key." |
| "Key verified… Save it to replace the stored key." | CREDS:113 | T2 | "Key verified… Save it to replace the saved key." |
| "Delete the stored key for {name} from this machine?" | CREDS:374 | T2, T6 | "Remove the saved key for {name} from this machine?" |
| "The stored key can only be checked against the saved address. It is used for this check only and is not saved." | ADVH:61-62 | T2 | "The saved key can only be checked against the saved address. …" |
| "Removes this custom gateway and its stored key from this machine." | ADVH:203 | T2 | "Removes this custom gateway and its saved key from this machine." |
| "Delete {name} for good? Its endpoint, settings and stored key are removed." | ADVH:234-235 | T2 | "… Its endpoint, settings and saved key are removed." ("Delete" stays: P4, the object is the connection) |
| "Stored key deleted." | CREDS:607-613 | T2, T6 | "Key removed." |
| "Could not read the stored models …" / "Loading the stored models …" | CREDS:492-493 | T2 (applied to models) | "saved models" |
| Wizard: "Key stored" | WIZARD:705 | T2 | "Key saved" |
| Wizard: "Verify stored key" | WIZARD:713 | T2 | "Verify saved key" |
| Wizard: "The stored key stays in use until you replace it." | WIZARD:724 | T2 | "The saved key stays in use until you replace it." |
| Wizard: "Key stored. Leave the key empty to verify the stored key." | WIZARD:992; WIZARD:1054; WIZARD:1115 | T2 | "Key saved. Leave the key empty to verify the saved key." |
| Wizard: "Stored key (unchanged)" | WIZARD:2066; WIZARD:2079; WIZARD:2085 | T2 | "Saved key (unchanged)" |
| Wizard: "No key is stored for this provider. Use Replace key to enter one." | WIZARD:262 | T2 | "No key is saved for this connection. Use Replace key to enter one." |
| Wizard: "… the stored key cannot be used. …" | WIZARD:264 | T2 | "… the saved key cannot be used. …" |
| Wizard: "A stored key is verified on this machine …" | WIZARD:699 | T2 | "A saved key is verified on this machine …" |

#### A2 — actions (T4, T5, T6, T9, T11)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "Add API key" | CARD:706; STATE:573 | "Add key" (CREDS:316) | "Add key" |
| "Add API key for {name}" (accessible name) | CARD:708 | Same | "Add key for {name}" |
| "Add an API key to connect {provider}." | STATE:159 | The status and the action on the same card | "Add a key to connect {provider}." |
| "Replace" | CREDS:316 | "Replace key" (CARD:713; GKEY:100; CKEY:113) | "Replace key" |
| "Delete key" | CREDS:321; CREDS:383 | "Remove key" (GKEY:94; GKEY:102; CKEY:120) | "Remove key" |
| "Confirm delete key" (group name) | CREDS:372-387 | "Confirm remove Gemini API key" (GKEY:88) | "Confirm remove key" |
| "… Select another main-agent route before you delete this key." | CREDS:323 | T6 | "… before you remove this key." |
| "Ptah deletes the key and signs this Codex home out of it. …" | CONFIRM:168 | T6 ("Remove key" is the confirm label, CONFIRM:169) | "Ptah removes the key and signs this Codex home out of it. …" |
| "… Ptah deletes the key from Ptah only and does not sign the home out. …" | CONFIRM:187 | T6 (CONFIRM:188) | "… Ptah removes the key from Ptah only …" |
| "The key was deleted from Ptah, but Codex may still be signed in with it. Check again." | CONFIRM:280 | T6 ("Key removed." at CONFIRM:282) | "The key was removed from Ptah, but …" |
| "Retry check" | OVERVIEW:338 | "Retry" (CARD:727) | "Retry" |
| "Open login" | CREDS:243 | "Sign in" (CARD:720) | "Sign in" |
| "… Open login to switch or refresh it." | CREDS:241 | Same | "… Sign in again to switch or refresh it." |

#### A3 — status labels (T7, T14)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "Needs API key" | STATE:125; STATE:470; OVERVIEW:49 | "API key" in name, badge, subtitle and action | "Needs key" |
| "Needs an API key" (picker reason) | STATE:475 | "Needs API key" | "Needs key" |
| "Not verified" | OVERVIEW:48; OVERVIEW:107 | "Sign-in checked on open" (STATE:141), same state | "Sign-in checked on open" |
| "API key active, not saved in Ptah" | STATE:898 | "API key · Active in Codex, not saved in Ptah" (STATE:843; LABELS:57) and "Active in Codex, not saved in Ptah." (CKEY:38) | Status: "Key active, not saved in Ptah" (the one statement on the card). Card credential line (STATE:843): the payer only, without "not saved in Ptah" (M-10, C2). Drawer subtitle (LABELS:57): no key-state text, because the Overview status states it (M-10, D1). Credentials block: the neutral M-10 D3 text, not row A9-4. Row A9-4 applies only to M-11 (confirmed, CKEY:35) |

#### A4 — modality on one card (T8, T10, T12, T15)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| Name suffix "(API)" | NAMES:6; NAMES:8; NAMES:10 | Badge "API key", subtitle "API key · …", status "Needs API key", action "Add API key" | Sub-card label "API", one time. The full name stays on other surfaces |
| Badge "API key" on a paired card | LABELS:82; LABELS:102 | The name suffix "(API)" | No badge on a sub-card (A-20) |
| "API key · pay-as-you-go" | LABELS:83; LABELS:103; STATE:662 | The label "API" | "Pay-as-you-go" |
| "API key {hint} · pay-as-you-go" / "API key {hint} · rejected" | STATE:663-664; STATE:744; STATE:844 | The label "API"; "rejected" repeats the status "Credential rejected" | "Key {hint} · pay-as-you-go". In `credential-rejected`: "Key {hint}" (M-06) |
| "API key · Status unavailable" | STATE:661; STATE:750; STATE:820 | The label "API" | "Key status unavailable" |
| "API key · Not active" (drawer subtitle) | LABELS:56 | The label "API", and the Overview status "Key not active" (STATE:730-737) | No key-state text in the subtitle (M-09, D1) |
| Name suffix "(subscription)" | NAMES:5; NAMES:7; NAMES:9 | Badge "CLI" or "ChatGPT" and the subtitle | Sub-card label "Subscription", one time |
| Badge "CLI" + "CLI sign-in · Antigravity CLI" | LABELS:73; LABELS:74 | "CLI" three times, and the vendor word again | No badge. Card provenance line (C2, LABELS:74): "CLI sign-in" (M-12 C2). Drawer subtitle (D1, LABELS:75): "Antigravity CLI", without the method (M-12 D1) |
| Badge "ChatGPT" + "ChatGPT sign-in · plan" | LABELS:92; LABELS:93 | "ChatGPT" two times. "plan" repeats "Subscription" | No badge. Card provenance line (C2, LABELS:93): "ChatGPT sign-in" (M-12 C2). Drawer subtitle (D1, LABELS:94): the account only, without the method (M-12 D1) |
| "CLI subscription" | STATE:324; DRAWER:31; PAGE:1552 | "CLI sign-in" (LABELS:76) | "CLI sign-in". DRAWER:31 is the Overview "Authentication mode" value (OVERVIEW:193; DRAWER:258; DRAWER:291-292), the one drawer row that states the method on the Overview tab (M-12 D2) |
| "CLI subscription · {CLI} login" | DRAWER:317 | The modality three times | "{CLI}" (for example "Claude CLI"), without the method (M-12 D1) |
| "{CLI} login session" | DRAWER:325 | T9, and the method of the "Authentication mode" row in the same view | "Managed by the {CLI}", the form that LABELS:77 already uses. No method words (M-12 D2) |
| "CLI subscription session" | CREDS:177 | "CLI sign-in session" (CREDS:156) | "CLI sign-in session" |
| "Codex login expired" | CREDS:211 | T9 | "Codex sign-in expired" |
| "Local endpoint" | STATE:331 | "Local server" (DRAWER:34) | "Local server" |
| "Used by {n} · Used for: {names}" | CARD:251; CARD:258 | "Used" two times | "Used by {n}: {names}" |
| Single card: badge "API key" and the fallback provenance "API key"; badge "OAuth" and the fallback "OAuth" | Badge CARD:539-541 (STATE:292-312); fallback CARD:644-656 (STATE:315-322) | The badge text, as the provenance fallback, on one single card | The provenance line does not show the modality fallback when its text equals the badge text. A fallback that adds a fact ("CLI sign-in" after the badge "CLI") stays |

#### A5 — name of the key (T13)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "Codex API key" | CKEY:27; CKEY:286; HINT:30 | "OpenAI API key" (CKEY:82; LABELS:106), same key | "OpenAI API key" |
| "Could not save the Codex API key. …" / "Could not remove the Codex API key. …" | CKEY:14; CKEY:297 | Same | "… the OpenAI API key …" |
| "Gemini API key" | GKEY:31; GKEY:68; LABELS:86; HINT:24 | Consistent | No change |

#### A6 — billing message (T15)

The one billing message is one sentence and names the payer: **"Pay-as-you-go: Google bills this key's usage to its API account."** (Gemini) and **"Pay-as-you-go: OpenAI bills this key's usage to its API account."** (Codex). It shows one time on each drawer tab that has billing.

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "Google bills this key's usage to its API account." | GKEY:33 | "Billing: API key · pay-as-you-go." in the same block (GKEY:59) | The one Gemini billing message, shown one time in the block in each state |
| "Billing: API key · pay-as-you-go." | GKEY:59 | GKEY:33 | Removed (merged in the message above) |
| "Billing: API key · pay-as-you-go. Google bills this key's usage." | LABELS:88 | "API key" (the tab is the API connection) | The one Gemini billing message (Overview billing line, D-16) |
| "Billing: API key · pay-as-you-go. OpenAI bills this key's usage." | CKEY:43; LABELS:108 | Same | The one Codex billing message |

#### A7 — "API key" in one drawer

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| Subtitle "API key · …" | DRAWER:311-312 | The "Authentication mode" row "API key" (DRAWER:32) on the tab below | Subtitle without the prefix. Its text per state is in the state matrix (D1): "Key saved on this machine" (M-01), no key-state text (M-03), "Saved key unreadable" for a generic connection (M-04) |
| "New API key" (field label) | CREDS:341 | The block heading | "New key" |
| "Optional API key" | CREDS:288 | Consistent with the wizard "API key (optional)" (WIZARD:966) | No change |

#### A9 — repeated statements inside one block (revision round 1)

| # | String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- | --- |
| A9-1 | Heading "Gemini API key", field label "Gemini API key", placeholder "Paste the API key" | GKEY:31; GKEY:68; GKEY:70 | The heading, two more times | Heading "Gemini API key" stays (it names the section, GKEY:29). Field label "Key" (the accessible name of the input stays). Placeholder "Paste the key" |
| A9-2 | Heading "Codex API key", field label "OpenAI API key" | CKEY:27; CKEY:82 | After A5 both say "OpenAI API key" | Heading "OpenAI API key". Field label "Key". Placeholder "sk-..." stays |
| A9-3 | "Signed out. Sign-in required." then "This Codex home is signed out. Sign in with ChatGPT to use your plan." | CREDS:203-204 | "signed out" two times, and "Sign-in required" with "Sign in with ChatGPT" | Line 203: "Signed out". Line 204 (`role="alert"` stays): "Sign in with ChatGPT to use your plan." The payer ("your plan") and the sign-in method stay |
| A9-4 | "{name} uses the API account already active in Codex." then "Active in Codex, not saved in Ptah. Ptah has no copy of that key and cannot see which key it is. OpenAI bills {name} runs to that account." | CKEY:37-38 | "active in Codex" two times | M-11 only (`activeAccountConfirmed`, CKEY:35): "{name} uses the API account already active in Codex. Ptah has no copy of that key and cannot see which key it is. OpenAI bills {name} runs to that account." The payer (OpenAI) stays. M-10 (not confirmed) never shows this text: it shows the neutral M-10 D3 text |

#### A8 — found on surfaces that the request does not name (not in scope, follow-up)

| String | file:line | Repeats what | Proposed single term |
| --- | --- | --- | --- |
| "CLI login" | `main-agent-options.ts:27`; `add-cli-instance-modal.component.ts:58` | A third term for T10 | "CLI sign-in" |
| "CLI subscription login" | WIZARD:229; WIZARD:294 | A fourth term for T10 | "CLI sign-in" |
| "Key stored, not verified." | `add-cli-instance-modal.component.ts:68` | T2 | "Key saved, not verified." |
| "… the provider's stored key as fallback …" | `add-cli-instance-modal.component.ts:236` | T2 | "saved key" |
| "… keep the stored one" | `add-cli-instance-modal.component.ts:205` | T2 | "saved one" |
| "No TypeSafe Jev API key is stored. …" | `decision-model-row.view.ts:149` | T2 | "… is saved. …" |
| "Stored in this machine's secret storage. A stored key is never shown here." | `decision-model-key-field.component.ts:67` | T2 | "Saved in …. A saved key …" |

#### Terms that are already single (no change)

"Show API key" / "Hide API key" (CREDS:346; GKEY:74; CKEY:90). "Save key" (CARD:699; GKEY:81-82; CKEY:97-98). "Activate key" (CARD:692; CKEY:114-118). "Check again" (CARD:734). "Check connection" (CARD:748). "Credential storage" and "Storage" stay as nouns for the place (OVERVIEW:207; CREDS:390).

## 5. Audit B — icons

### 5.1 Main result

The Providers cards and the drawer header do not use the icon system. Each one shows two initials (CARD:210-215; DRAWER:82). Thus each card shows a generic mark today, for each provider id.

The icon system resolves a mark in this order (MARK:55-65): the `PROVIDER_BRAND_SLUGS` entry and its vendored art, then a hand-made mark in `PROVIDER_MARKS`, then a generic icon (`Bot`, `Server` or `Terminal`).

### 5.2 Table

The verdict is about the icon system entry for the id:

- `correct`: a `PROVIDER_BRAND_SLUGS` entry exists, the art exists, and the brand is the brand of this connection.
- `wrong`: the entry points to a brand that is not the brand of this connection.
- `generic`: no entry exists, so the icon system gives a generic icon. Vendored art for the vendor can exist.
- `missing-logo`: the repository has no art for this brand.

| Provider id | Display name | `PROVIDER_BRAND_SLUGS` entry | Art in `provider-brand-art.vendored.ts` | Shown on the card today | Verdict | Note |
| --- | --- | --- | --- | --- | --- | --- |
| `anthropic` | Claude (API) | `anthropic` | yes (CC0-1.0) | initials "CA" | correct | Same initials as Codex (API). Paired: the Providers page uses the section 6.1 mark |
| `claude-cli` | Claude (subscription) | `claude` | yes (CC0-1.0) | initials "CS" | correct | Same initials as Codex (subscription). Paired: the Providers page uses the section 6.1 mark (`anthropic`). The global entry `claude` stays for other surfaces |
| `openai-codex` | Codex (subscription) | `codex` | yes ("brand-use, nominative use only") | initials "CS" | correct | Licence note: the user approved the use in the group header (Q-05 closed) |
| `codex-api` | Codex (API) | none | vendor art `codex` exists | initials "CA" | generic | Only the mapping is absent |
| `antigravity-cli` | Antigravity (subscription) | `antigravity-google` | yes (MIT) | initials "AS" | correct | |
| `gemini-api` | Antigravity (API) | none | vendor art `antigravity-google` exists | initials "AA" | generic | Only the mapping is absent. The connection brand is Antigravity |
| `openrouter` | OpenRouter | `openrouter` | yes (CC0-1.0) | initials | correct | |
| `z-ai` | Z.AI (GLM) | `zdotai` | yes (MIT) | initials "ZA" | correct | |
| `ollama` | Ollama | `ollama` | yes (CC0-1.0) | initials | correct | |
| `ollama-cloud` | Ollama Cloud | `ollama` | yes (CC0-1.0) | initials | correct | Same vendor mark as `ollama` |
| `lm-studio` | LM Studio | `lm-studio` | yes (MIT) | initials | correct | |
| `opencode-zen` | OpenCode Zen | `opencode` | yes (MIT) | initials | correct | |
| `opencode-go` | OpenCode Go | `opencode` | yes (MIT) | initials | correct | Same vendor mark as `opencode-zen` |
| `copilot-cli` | GitHub Copilot | `github-copilot` | yes (MIT) | initials | correct | |
| `kimi-cli` | Kimi Code | `moonshot` | yes (MIT) | initials | correct | Vendor mark (Moonshot). No Kimi product mark is in the repository |
| `sakana` | Sakana (Fugu) | none | no | initials | missing-logo | |
| `requesty` | Requesty | none | no | initials | missing-logo | |
| custom entries | name from the user | none | no | initials | generic | A custom entry has no brand |

No entry has the verdict `wrong`.

Evidence: the slug table is SLUGS:74-105. The art keys are ART:41-187. The source and the licences are in the header ART:1-15. The display names are in REG:216-264 and NAMES:4-11.

Limit of this audit: it checks the mapping and the presence of art. It does not check the drawn shape, because this phase did not run the application. The visual reviewer must confirm each mark in Electron.

### Missing logos

| Brand | Provider id | State |
| --- | --- | --- |
| Sakana (Fugu) | `sakana` | No art in `provider-brand-art.vendored.ts` and no art in `brand-marks.vendored.ts` |
| Requesty | `requesty` | No art in `provider-brand-art.vendored.ts` and no art in `brand-marks.vendored.ts` |
| Gemini | `gemini-api` | No Gemini art. Not necessary: the connection name is "Antigravity (API)" and the Antigravity art exists |
| Kimi (product mark) | `kimi-cli` | No Kimi product art. The Moonshot vendor art is the mark in use |

This task adds no art and proposes no download. The two ids without art keep a fallback that is not a brand (Decision D-04, Q-02 closed). The final report of the task lists Sakana and Requesty as missing logos, and notes the Gemini and Kimi product-mark gaps (R-10 AC3).

## 6. Audit C — vendor grouping

### 6.1 Vendors with an API connection and a subscription connection (group card)

| Vendor (header label) | Header mark (art slug) | API connection id → sub-card label | Subscription connection id → sub-card label | Evidence |
| --- | --- | --- | --- | --- |
| Claude | `anthropic` | `anthropic` → "API" | `claude-cli` → "Subscription" | PAIRS:11; NAMES:5-6 |
| Antigravity | `antigravity-google` | `gemini-api` → "API" | `antigravity-cli` → "Subscription" | PAIRS:12; NAMES:9-10 |
| Codex | `codex` | `codex-api` → "API" | `openai-codex` → "Subscription" | PAIRS:13; NAMES:7-8 |

- The header mark is the one mark for the group. It shows on the group header and in the drawer header of both members, whichever members the filter shows. This rule replaces the section 5.2 slug for paired ids on the Providers page only. Section 5.2 stays the rule for single cards and their drawers. `PROVIDER_BRAND_SLUGS` does not change (Risk K-02).
- The header label is the part of the `CONNECTION_DISPLAY_NAMES` value before the parenthesis.
- The sub-card label is the word in the parenthesis, with a capital first letter.
- The group order is the order of `CONNECTION_PAIRS` (PAIRS:10-14). The group with the active connection leads (PAIRS:25-46).
- The six connections are always in the list. `anthropic` is always added (CORE:828-839). The Gemini pair is always offered (CORE:736-743). The page keeps each member of a pair (PAGE:1084-1097; OPTIONS:8-28).
- The shared function `toCatalogueProviderId` already maps each API or CLI id of a pair to one vendor id (`libs/shared/src/lib/providers/claude-connection-ids.ts:17-21`).

### 6.2 Vendors with two connections that are not an API + subscription pair (no group card in this task)

| Vendor | Connection ids | Names today | Why no group |
| --- | --- | --- | --- |
| Ollama | `ollama`, `ollama-cloud` | "Ollama", "Ollama Cloud" | One is a local server and one is a cloud service. No entry in `CONNECTION_PAIRS`. The labels "API" and "Subscription" do not apply |
| OpenCode | `opencode-zen`, `opencode-go` | "OpenCode Zen", "OpenCode Go" | The two are API-key products. No entry in `CONNECTION_PAIRS`. The labels "API" and "Subscription" do not apply |

The request names three vendors. Q-01 is closed: these two vendors keep single cards in this task (`decisions.md`). A follow-up task can group them.

### 6.3 Vendors with one connection (single card, full name)

| Vendor | Connection id |
| --- | --- |
| OpenRouter | `openrouter` |
| Z.AI | `z-ai` |
| LM Studio | `lm-studio` |
| Sakana | `sakana` |
| Requesty | `requesty` |
| GitHub Copilot | `copilot-cli` (shown only when the host reports its profile, CORE:736-743) |
| Kimi Code | `kimi-cli` (shown only when the host reports its profile) |
| Each custom entry | the id of the entry |

`grok-cli` and `opencode-cli` are reserved ids without a registry entry (REG:293-300). They have no card.

## 7. Requirements

Six functional areas. Each requirement has acceptance criteria (AC) that a reviewer can check.

Evidence types:

- **Source check**: a reviewer reads the diff. No run is necessary.
- **Run record**: a test, measurement or CI record. It names the command or CI job, the result and the log path (`.ptah/tmp/<name>.log`) or the CI run URL. An AC marked "(run record)" passes only with that record.

### Area 1 — vendor grouping

**R-01 — One group card for each paired vendor** (`user-requested`)

- AC1: With the six paired connections in the list, the grid shows three group cards: Claude, Antigravity, Codex.
- AC2: Each group card contains only the two connection ids of its row in section 6.1.
- AC3: No paired connection has a card outside its group card.

**R-02 — The group header shows the vendor mark and the vendor name** (`user-requested`)

- AC1: The header text is "Claude", "Antigravity" or "Codex", with no other word.
- AC2: The header shows one brand mark. Its art slug is the slug in section 6.1, whichever members the filter shows.
- AC3: The header text does not contain "(API)" or "(subscription)".

**R-03 — The sub-card label has no vendor word** (`user-requested`)

- AC1: The visible name of a sub-card is "API" or "Subscription".
- AC2: The visible name line of a sub-card does not contain "Claude", "Codex" or "Antigravity".

**R-04 — A vendor with one connection stays as one card** (`user-requested`)

- AC1: Preconditions: the id passes the card eligibility rule (parity row A-04: PAGE:1084-1097; OPTIONS:8-28) and matches the active filter (row A-33). Then each id in section 6.3 renders one card, with its full name, and no group header. `copilot-cli` and `kimi-cli` render only when the host reports their profile (row A-03).
- AC2: `ollama`, `ollama-cloud`, `opencode-zen` and `opencode-go` render as four single cards, under the same preconditions (Q-01 closed in `decisions.md`).

**R-05 — Stand-alone surfaces keep the full names** (`user-requested`)

- AC1 [`lane-proposed`]: `libs/shared/src/lib/providers/connection-display-names.ts` has no change. Source check.
- AC2: The drawer title and the dialog name show the full name (DRAWER:77-78; DRAWER:244-247), for example "Claude (API) connection details".
- AC3 [`lane-proposed`]: The "API key usage" rows, the pickers, the consumer rows and the Models note show the full names. The spec files of rows T-13 and T-15 pass. An edit of those files is allowed only for a wording change of section 4.1.1 that keeps an equivalent full-name assertion. Run record.

**R-06 — Order and filter stay** (`lane-proposed`, parity rows A-05, A-06, A-33)

- AC1: For the fixture at PAGE.spec:2136-2141, the connection ids in document order stay `anthropic`, `claude-cli`, `gemini-api`, `antigravity-cli`.
- AC2: Fixture: exactly the six ids `anthropic`, `claude-cli`, `gemini-api`, `antigravity-cli`, `codex-api`, `openai-codex`, and no custom entry whose name or id contains "subscription" or "claude". The filter text "subscription" shows three group cards, each with one sub-card.
- AC3: Same fixture. The filter text "claude" shows the Claude group card with two sub-cards and no other card.
- AC4: The filter never shows a sub-card for a connection that does not match (PAGE.spec:2153).
- AC5: A group card with one visible sub-card keeps its header (Decision D-06).
- AC6: The active connection keeps the lead in its group (Q-06 closed). If the design phase proposes a fixed API-then-Subscription order, it states the reason and the keyboard order effect (row F-01), and this AC changes with it.

**R-07 — The count stays a count of connections** (`lane-proposed`, parity row A-31)

- AC1: With three configured connections in two group cards, the badge shows "3 configured".

### Area 2 — brand marks

**R-08 — Each surface shows one brand mark of its vendor** (`user-requested`; the component choice is `lane-proposed`)

- AC1: A single card shows the art of the slug in its section 5.2 row when the verdict is `correct`.
- AC2: A group header shows exactly one mark: the slug of its section 6.1 row. The Claude header shows `anthropic`, not `claude`.
- AC3: The drawer header of a paired connection shows its section 6.1 group mark. The `claude-cli` drawer shows `anthropic`. The drawer header of a single connection shows its section 5.2 mark.
- AC4: The group headers of Codex and Antigravity show the vendor art for the API connection too, although `codex-api` and `gemini-api` have no slug entry.
- AC5: Test: the Claude header shows the same `anthropic` mark in three cases: both members visible, the filter hides `anthropic`, the filter hides `claude-cli`. Run record.
- AC6 [`lane-proposed`]: The marks render through `ptah-provider-mark`. `PROVIDER_BRAND_SLUGS` keeps its entries; the global mapping `claude-cli` → `claude` stays for other surfaces (Risk K-02).
- AC7: No card and no drawer header with vendored art shows initials (Q-07 closed: approved).

**R-09 — No new logo art** (`user-requested`: no art from an untrusted source)

- AC1 [`lane-proposed`]: `provider-brand-art.vendored.ts`, `brand-marks.vendored.ts` and `scripts/brand-icons.manifest.json` have no change. Source check. This freeze is a lane choice that follows from the trusted-source rule.
- AC2 [`project-rule`]: The change adds no `.svg` file. Marks are TypeScript path data (`libs/frontend/ui/src/lib/native/provider-mark/provider-marks.data.ts:6-12`).

**R-10 — An id without art shows a fallback that is not a brand** (`user-requested` for the report; `lane-proposed` for the fallback)

- AC1: `sakana`, `requesty` and each custom entry show the fallback of Decision D-04 (Q-02 closed).
- AC2: No card shows the mark of a different vendor.
- AC3: The final report of the task lists Sakana and Requesty as missing logos, with the fallback each one shows, and notes the Gemini and Kimi product-mark gaps of section 5.

**R-11 — The drawer header shows the same mark as the card** (`lane-proposed`, from the rule at DRAWER:23)

- AC1: For each connection id, the mark in the drawer header is the mark that R-08 AC2 or AC3 names for it.
- AC2: An id without art shows the same fallback in the two places.

### Area 3 — wording

**State matrix (revision round 1, `lane-proposed`).** The matrix names, for each state, the one surface that states each fact. R-12, R-14 and R-15 check against it.

Surfaces:

- **C1** card status label, **C2** card provenance (credential) line, **C3** card inline action. This applies to sub-cards and single cards.
- **D1** drawer header subtitle. It is visible on every tab. Its text is the same on every tab, except where a matrix row names tabs (M-04 native).
- **D2** Overview tab: status line and the "Credential" / "Credential storage" row.
- **D3** Credentials tab: the editable block (generic key block, Gemini block, Codex block or sign-in block).

Rules:

1. The status label (C1, D2 status) owns the readiness state and its reason.
2. A credential line (C2, D1, D2 credential row) owns the identity of the credential: masked hint, place, payer, sign-in method. It does not restate a fact that a visible status label states.
3. D1 and D3 are visible together. When D1 states the key state, D3 does not restate it in authored text. When D1 states no key state, D3 is the one statement on the Credentials tab.
4. Values (masked hints, latency, names, account labels), necessary field labels, stated consequences ("{name} needs a key to run."), repair instructions and accessible names are not repeats.
5. A native block's own read result (loading, read error; rows K-12, K-20) is a separate read and states its own result.
6. **Never infer an absent key from a failed read.** A failed or unreadable read never shows "No key saved", "Needs key" or "Add key".

| # | State (parity rows) | C1 status | C2 provenance | C3 action | D1 header subtitle | D2 Overview | D3 Credentials block |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M-01 | Key saved; any status that does not state a key fact: connected, active, not checked, checking, deferred (S-07, S-08, S-14, S-15, S-22 to S-26) | Status label | "Key {hint} · pay-as-you-go" (native) or the source / last-connected line (generic). No word "saved" | Per S rows | "Key saved on this machine" | Status: base label, plus check evidence when recorded ("Connected & verified (92ms)": base "Connected", evidence "verified (92ms)", S-44). Credential row: masked hint only | Masked hint value and the controls. No "Key saved" words. Codex adds "Active" or "Not active" |
| M-02 | Optional key, local server (D-23; DRAWER:315-316; DRAWER:328-329; CREDS:246-262) | Status label | Per A-17 | Per S rows | Saved: "Local server · Optional key saved on this machine", the one statement of the saved optional key in each drawer view. None: "Local server". Unreadable: "Local server · Saved key unreadable" (as M-04 generic) | Credential row: "No key needed" for a saved or an absent key (a consequence, rule 4; no masked hint exists for a local server, DRAWER:336). Unreadable: no key-state text, because D1 states it | The local view of D-23, not the generic key block (K-01, K-10). Saved or none: "No key needed: this connection runs on a local server." without the optional-key sentence. Unreadable: D1 states it, so no visible sentence restates it. The Retry control of D-23 stays (accessible name "Retry reading the saved key", CREDS:257-259) with its warning icon. A local server has no "Replace key" and no "Remove key" |
| M-03 | No key (S-09, S-21, S-39) | "Needs key" | No key-state text. "No key saved" is not allowed | "Add key" | No key-state text | Status "Needs key". Credential row: no key-state text when the status states it; "No key saved" when the status does not | "No key saved." plus the consequence where the block has one ("{name} needs a key to run.") and "Add key" |
| M-04 | Key unreadable (S-20, S-30, G-18) | "Could not read the saved key." with the warning icon | No key-state text | "Retry" (re-read) | Native: "Saved key unreadable" on each tab without a body statement of its own (Models & Tiers). No key-state text on Overview (the status states it) and on Credentials (the native block states it). Generic: "Saved key unreadable" on every tab | Native: status states it. Generic: the credential row states it only when D1 does not | Native: the block states its own unreadable read and keeps Retry, "Replace key", "Remove key". Generic: no restated text when D1 states it; Retry (accessible name "Retry reading the saved key"), "Replace key" (when `canReplace`), "Remove key" stay |
| M-05 | Key status unavailable (S-31) | "Check unavailable" | "Key status unavailable" (adds the cause) | "Retry" | "Key status unavailable" only when no visible status states the cause | Status "Check unavailable" | The block's own read result (rule 5) |
| M-06 | Credential rejected (S-10 key, S-27) | "Credential rejected" | "Key {hint}" (no "rejected") | "Replace key" | "Key saved on this machine" | Status "Credential rejected"; credential row: masked hint | As M-01 |
| M-07 | Not available on this host (S-32) | "Not available on this host" | No key-state text; "Used by" hidden | None | No key-state text | Status states it | The block's unavailable read (CKEY:30-32) |
| M-08 | Checking (S-14, S-23) | "Checking…" | As the key state of M-01 or M-03 | None | As the key state | "Checking…" | As the key state |
| M-09 | Codex key not active (S-33) | "Key not active" | "Key {hint}" (no "not active") | "Activate key" | No key-state text | Status "Key not active"; credential row: masked hint | Masked hint and "Not active" (D1 states nothing, so D3 states it) |
| M-10 | Codex key active in the home, not saved in Ptah (S-36) | "Key active, not saved in Ptah" | The payer only. No "not saved in Ptah" | "Save key" | No key-state text | Status states it | Neutral text, because the account is not confirmed (STATE:893-904; CKEY:35 is false): "An API key is active in this Codex home and is not saved in Ptah. Ptah has no copy of that key and cannot see which key it is." No "{name} uses …" sentence and no billing sentence for that account. The choices stay: the key field with "Save key" and its warning (CKEY:75; CKEY:97-98), and "Use active account" when `canConsent` is true (CKEY:104-106; G-10). Today this state shows the absent-key sentence (CKEY:46-47), which the neutral text replaces |
| M-11 | Codex active account confirmed (S-37) | "Using active account" | The payer only | None | No key-state text that the status states | Status states it | Row A9-4 text: the only state that says "{name} uses the API account already active in Codex" and that OpenAI bills those runs to that account (CKEY:35-38). The choices stay: "Save a key in Ptah" and "Stop using the active account" (CKEY:108-110) |
| M-12 | Subscription, signed in (CLI or ChatGPT) | Status label | The sign-in method: "CLI sign-in" or "ChatGPT sign-in" (R-14 AC6) | Per S rows | No method words. CLI: the CLI name ("{CLI}", for example "Claude CLI"; DRAWER:317; LABELS:75). ChatGPT: the account when the host reports one (LABELS:94) | The "Authentication mode" row (OVERVIEW:193) is the one row that states the method on this tab: "CLI sign-in" or "ChatGPT sign-in". Credential row, without method words: "Managed by the {CLI}" (DRAWER:325; LABELS:77), or "Signed in as {account}" when the host reports an account (LABELS:96-97) | Sign-in block per D-19 to D-21. Its heading ("CLI sign-in session", CREDS:156; CREDS:177) or its state line ("Signed in with ChatGPT", CREDS:211) is the one statement of the method on this tab, because D1 states none |
| M-13 | Subscription, sign-in required or checked on open (S-10 sign-in, S-17, G-04) | "Sign-in required" / "Sign-in checked on open" | The sign-in method, without state words | "Sign in" (or "Check again" for a provider session, G-02) | As M-12 | Status states it | Codex signed out: row A9-3 text |

The Models, Accounts and Advanced tabs show D1 only. In M-03, M-07, M-09 and M-10, D1 states no key state, so those tabs do not state it. In M-12 and M-13, D1 states no sign-in method, so those tabs do not state it. This is not a removal: the same fact is on the Overview and Credentials tabs. M-04 (native) is different: D1 keeps "Saved key unreadable" on each tab without a body statement of its own (Models & Tiers), because today the subtitle states it on every tab (DRAWER:248-256; DRAWER:300-303; LABELS:51; LABELS:84-85; LABELS:104-105) and R-15 AC4 keeps it. D1 drops it only on Overview and Credentials, where a body statement exists. The design phase can move the key-state owner (for example D1 owns it and the D2 status drops the reason) only if each view still states each fact one time, and it records the change in this matrix.

**R-12 — "No key saved" is the one term for an absent key** (`user-requested`)

- AC1: No user-visible string in the in-scope files contains "No key stored" or "No API key saved".
- AC2: "No key saved" shows only where the state matrix allows it for M-03: D2 (when the status does not state it) and D3. C1 shows "Needs key". C2 and D1 show no key-state text.
- AC3: In M-04, M-05 and M-07 no surface shows "No key saved", "Needs key" or "Add key" (matrix rule 6; parity row T-25). Run record.

**R-13 — One term for each concept** (`user-requested`; AC3 is `lane-proposed`)

- AC1: For each row P1 to P14 of section 4.1.1, no user-visible string in the in-scope files matches the "Match rule" column, except the "Not a match" column.
- AC2: Each string in groups A1 to A7 and A9 of section 4.2 has its proposed term. A design specification can record a different single term for a full group. It then changes section 4.1.1 too, and AC1 and R-16 AC3 use the changed table.
- AC3 [`lane-proposed`]: Code identifiers, test ids and RPC names do not change.

**R-14 — Each card states each fact one time** (`user-requested`; the measures are `lane-proposed`)

Scope of the counts: the authored labels of one sub-card face. These are the sub-card label, the status label, the authored part of the provenance line, the visible text of the inline action and the badges. Not counted: dynamic values (names, masked hints, times, account labels), the sibling key hint sentence (row K-31: full names kept, Q-08 closed), the "Used by" names and accessible names.

- AC1: The counted text of one sub-card contains "API key" one time at most.
- AC2: The counted text of one sub-card contains its modality word ("API" or "Subscription") one time.
- AC3: For each state M-01 to M-13, the card matches columns C1 to C3 of the state matrix. A sub-card in M-03 shows "Needs key" and no "No key saved". A Codex card in M-10 shows "not saved in Ptah" one time.
- AC4: A paired sub-card has no auth-modality badge (parity row A-20; Q-04 closed: approved). A single card keeps its badge.
- AC5: A single card does not show the modality fallback in its provenance line when that text equals its badge text (row A4).
- AC6: Each paired "Subscription" sub-card shows its sign-in method ("CLI sign-in" or "ChatGPT sign-in") in every state, also when the provenance line shows a last-connected or last-failed time. The removal of the badge does not remove a unique payer or sign-in fact. A removal of such a fact needs a new user decision.
- AC7: If a blocked main route shows the status label in the "Main agent · Needs attention · …" line (S-19), the card does not show the same label a second time.

**R-15 — Each drawer view states each fact one time** (`user-requested`; the measures are `lane-proposed`)

A drawer view is D1 plus the visible tab.

- AC1: The Credentials tab of `gemini-api` shows one billing message of one sentence (today two: GKEY:33 and GKEY:59): "Pay-as-you-go: Google bills this key's usage to its API account." The payer stays.
- AC2: The drawer subtitle of an API-key connection does not start with "API key ·".
- AC3: For each state M-01 to M-13, the drawer view matches columns D1 to D3. The base status label is the same on the card and in the drawer (row T14). The drawer can add check evidence to the base label (verified state and latency, S-44).
- AC4: The unreadable, optional, unavailable and externally active states (M-02, M-04, M-07, M-10, M-11) keep a statement of their state in each drawer view where today a statement shows. For M-04 native, a test checks the three views of `gemini-api` and of `codex-api` (Overview, Credentials, Models & Tiers). Each view states the unreadable read one time: the status on Overview, the native block on Credentials, and D1 on Models & Tiers. For M-02, a test checks that each view of a local server with a saved optional key states it one time (D1). New tests needed. Run record.
- AC5 (revision round 2): Tests on both sides of consent for the `codex-api` Credentials block. Before consent (M-10: home account `apiKey`, no saved key, `activeAccountConfirmed` false), the block shows the neutral M-10 text, the key field with "Save key", and "Use active account" when `canConsent` is true. It shows no "{name} uses the API account" sentence and no "OpenAI bills {name} runs" sentence. After consent (M-11: `activeAccountConfirmed` true), the block shows the A9-4 text, "Save a key in Ptah" and "Stop using the active account". New tests needed. Run record.

**R-16 — Accessible names keep the full connection name** (`lane-proposed`)

- AC1: The `aria-label` of a sub-card trigger starts with the full name, for example "Claude (API): ".
- AC2: The `aria-label` of an inline action contains the full name, for example "Add key for Claude (API)".
- AC3: The accessible names use the terms of section 4.1.1.

### Area 4 — parity of behavior

**R-17 — The status spine stays** (`project-rule`)

- AC1: Each sub-card has its own status label, tone, spine and dot, and an inline action when its state has one, as rows S-01 to S-49 specify.
- AC2 [`lane-proposed`]: The group card has no status value of its own (Decision D-13).
- AC3 [`lane-proposed`]: The state tables in STATE.spec pass. Only label strings change; an edit that keeps an equivalent assertion for the new wording is allowed. Run record.

**R-18 — Sign-in gating stays** (`project-rule`)

- AC1: Each row G-01 to G-20 keeps its behavior. The assertion in its "Test that proves it" column passes. Where that column says "new test needed" (G-18 native blocks, G-19 Codex home precondition, G-20) or names no line (G-08), the test phase adds a named assertion. Run record.
- AC2: The pickers list the same connections as before (OPTIONS:21-26).

**R-19 — The drawer stays** (`project-rule`)

- AC1: A click on a sub-card trigger opens the drawer of that connection on Overview (PAGE:572; PAGE:1688-1699).
- AC2: The tabs for each connection kind, their actions, the footer actions, the deep link and the routing rows stay (rows D-01 to D-40, S-46 to S-49).
- AC3: The drawer keyboard rows D-29 to D-35 stay: frame order, tab keys (arrows with wrap, Home, End), the tablist name, and the focus moves of the key blocks.
- AC4: When the drawer closes, focus returns to the recorded opener (row D-08). As a rule, the recorded opener is the element that had focus at open (PAGE:1692-1693). That element is the surface trigger (`provider-card-details-trigger`) or a nested control: an inline action ("Save key", S-48; "Activate key", G-09) or the hint link (K-34). A sibling switch inside the drawer keeps the first opener (PAGE:1700-1705).
  - Named exception, main popover "Sign in" (G-13): `openAccountSignIn` closes the popover, so its "Sign in" button leaves the DOM (PAGE:1735). After `openDrawer` it replaces the recorded opener with the Main Agent routing action, Reassign, when that action exists (PAGE:1738-1741). Focus returns to Reassign, not to the dismissed "Sign in". When no Reassign action exists, the recorded opener stays the element captured at open (PAGE:1692-1693).
- AC5: Tests, next to each other: focus returns to the recorded opener after a drawer that an inline action opened, after a sibling switch inside the drawer (PAGE:1700-1705), and to the Reassign button after the main popover "Sign in" opened the drawer (G-13, PAGE.spec:3196). Run record.

**R-20 — The key blocks stay** (`project-rule`)

- AC1: Save, clear, reveal, validate, the saved indication and the sibling key hint work as rows K-01 to K-37 specify.
- AC2 [`lane-proposed`]: The RPC methods and their parameters do not change.
- AC3: Test fixtures use synthetic key values only. Process evidence: the reviewer checks that each key literal in a changed spec is a synthetic placeholder (for example `sk-test-…`), and does not open a credential store or a token file to compare.

### Area 5 — keyboard and accessibility

**R-21 — The keyboard focus order stays** (`project-rule`)

- AC1: The Tab order in the Connections section is the order of row F-01.
- AC2: The Tab order in one sub-card follows row F-02: card trigger; inline action when the state has one (Retry for an unreadable key); scope row when no hint shows; hint link when shown; scope row when a hint shows. The scope row exists only when `scope` is bound (row A-26); the page does not bind it today.
- AC3 [`lane-proposed`]: A group header adds no tab stop.
- AC4 [`lane-proposed`]: A new test asserts the full order across two group cards and one single card (row F-01 has no test today). Run record.

**R-22 — ARIA stays, and the group has a name** (`project-rule` for the attributes that exist; `lane-proposed` for the group name)

- AC1: Each attribute in rows F-03 to F-13 stays.
- AC2 [`lane-proposed`]: Each group card has an accessible name that is the vendor word.
- AC3: The brand mark is `aria-hidden` (MARK:75).
- AC4: The attributes stay on today's elements (rows A-30, F-14). The `ptah-provider-connection-card` host carries `data-connection-id` (PAGE:537). The inner `ptah-surface-card` carries `data-testid="provider-connection-card"` and `data-state` (CARD:196-197). The trigger carries `data-testid="provider-card-details-trigger"` (CARD:205). The combined selector of the focus restore (PAGE:1618) finds the trigger.

### Area 6 — host, budget and tests

**R-23 — Electron first** (`project-rule`)

- AC1: The change is in the renderer libraries that `apps/ptah-extension-webview` builds.
- AC2: The visual review and the screenshots run in Electron only. Run record (screenshot paths).
- AC3 [`lane-proposed`]: In the onboarding "ready" step (about 400 px), a group card shows its header and two sub-cards with no horizontal scroll and no cut label. Run record (Electron screenshot).

**R-24 — The bundle budgets hold** (`project-rule`)

- AC1: The renderer `build` job in pull-request CI passes with no budget error. Run record (CI run URL).
- AC2 [`lane-proposed`]: No file in the eager settings route imports `BRAND_MARKS` (MARK:8-10). Source check.
- AC3 [`lane-proposed`]: The architect records the size of the initial bundle before and after the change. Both sizes come from the same build configuration (the CI renderer `build` configuration). Run record.

**R-25 — The tests follow the change** (`project-rule`)

- AC1: Each spec file in `parity-inventory.md` section 7 that breaks is corrected in the same pull request. Run record.
- AC2: No assertion is removed without an assertion for the same capability. Source check.
- AC3 [`lane-proposed`]: New tests cover grouping (R-01 to R-07), the mark of each id (R-08 to R-11), the state matrix (R-12, R-14, R-15) and each row marked "new test needed" in `parity-inventory.md`.
- AC4: The pull-request CI checks pass. Run record (CI run URL).

**R-26 — Privacy and security rules hold** (`project-rule`)

- AC1: `scripts/check-home-paths.mjs` passes on the committed text. Run record.
- AC2: No agent reads, prints or copies a real key or token file. Process evidence: each lane brief repeats the rule, and the lane reports name the files that each lane read. The reviewer inspects no secret to check it.

## 8. Non-functional requirements

Each row is binding and has the tag `project-rule`, unless the row says a different tag.

| ID | Requirement | Evidence |
| --- | --- | --- |
| N-01 | Electron first. The Electron renderer is `apps/ptah-extension-webview`. Visual review runs in Electron only | `CLAUDE.md`, section "Product focus: Electron first" |
| N-02 | Settings bundle build budget: `initial` warning 2.5 MB and error 4.1 MB. `anyComponentStyle` warning 10 kB and error 20 kB. Present headroom: **not found** (the repository has no measured value) | `apps/ptah-extension-webview/project.json:63-73`. Two code comments say the eager settings route is at its budget (PAGE:234; PAGE:720) |
| N-03 | `CONNECTION_DISPLAY_NAMES` keeps its six values and its two functions. Each present consumer keeps its result | NAMES:4-29 |
| N-04 | The status spine, sign-in gating, the drawers and the keyboard focus order keep their behavior | `parity-inventory.md` sections 2, 3, 4 and 6 |
| N-05 | Brand marks are TypeScript path data, not `.svg` files. Only the `PROVIDER_BRAND_ART` subset can be in the eager settings bundle | `provider-marks.data.ts:6-12`; MARK:8-10 |
| N-06 | The page works in the onboarding "ready" step at about 400 px | `ready-settings-step.page.ts:166`; PAGE:530-532 |
| N-07 | Text stays at the 12 px floor. Controls stay at the 32 px target floor. The focus outline stays 2 px | CARD.spec:424; PAGE.spec:2702 |
| N-08 | Color is on the dot, the mark, the spine and the badges only. Status text has no color | CARD:96-97; STATE:219-220 |
| N-09 | Verification is memory-safe. A CLI lane runs focused checks only (`npx jest … --runTestsByPath`, `npx tsc --noEmit`, `npx eslint`). The coordinator runs `npm run verify -- --related -p <projects>` and, after a template change, `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | `CLAUDE.md`, section "STRICT: Verification commands" |
| N-10 | No `build`, `serve`, `dev`, `e2e` or `package` target runs locally unless the user asks | `CLAUDE.md` |
| N-11 | The provider CLI lanes and the `platform-cli` and `cli-engine` libraries keep working. This task does not change them | `CLAUDE.md` |
| N-12 | Committed text has no absolute home path with a real user segment | `context.md`; `scripts/check-home-paths.mjs` |
| N-13 | The page makes no new RPC call when it loads (`lane-proposed`) | The group is a view of data that the page already has (PAGE:1084-1097) |

## 9. Stakeholders

| Stakeholder | Interest | Need from this task |
| --- | --- | --- |
| The user (owner of the request) | The three outcomes in `context.md` | None now. The user answered Q-04, Q-05 and Q-07 (`decisions.md`) |
| `ui-ux-designer` | Visual specification of the group card and the sub-card | Sections 5 and 6, and rows A-15 to A-30 |
| `software-architect` | Component boundary, mark mapping, bundle | Sections 7 and 8, Risks K-02 to K-04 |
| `frontend-developer` | Implementation in the renderer libraries | Section 4.2 as the string list, the parity inventory |
| `senior-tester` | Unit and end-to-end tests, baselines | `parity-inventory.md` section 7 |
| `visual-reviewer` | Rendered result in Electron | Section 5.2 (confirm each mark), N-06, N-07 |
| The coordinator of pull request #1798 | The same files | Risk K-01 |
| The owner of the onboarding "ready" step | The page is a part of that step | R-23 AC3 |
| The owner of the documentation screenshots and videos | The shots select the first card of the grid | Row T-22 |

## 10. Risks

| ID | Risk | Probability | Impact | Owner | Action |
| --- | --- | --- | --- | --- | --- |
| K-01 | Pull request #1798 changes DRAWER, CREDS, GKEY, CKEY, STATE, PAGE, LABELS and specs. Parallel edits give merge conflicts | High | Medium | Orchestrator | Merge #1798 first. Then merge `origin/main` into this branch before the first code batch. Read the four wording lines again |
| K-02 | A new row in `PROVIDER_BRAND_SLUGS` changes the "known provider" checks of seven Command Center files and breaks the exact-table test (`brand-slugs.spec.ts:405-437`) | Medium | Medium | `software-architect` | Use the mapping that exists (`toCatalogueProviderId`) before a new table row. If a row is necessary, check each call site |
| K-03 | The headroom of the `initial` bundle is unknown. The eager settings route is at its budget | Medium | High | `software-architect` | Measure before the design is final. Add no eager dependency. Read the CI `build` result |
| K-04 | The card already has an inline style block (CARD:122-188). A group element can exceed the `anyComponentStyle` budget | Low | Medium | `frontend-developer` | Use utility classes. Read the CI `build` result |
| K-05 | End-to-end selectors find a card by its full name in visible text (`settings-providers.e2e.spec.ts:45-47`; `settings-drawer.reach.ts:85`). The full name leaves the sub-card text | High | Medium | `senior-tester` | Select by `data-connection-id` |
| K-06 | All visual baselines and documentation shots of the page change | High | Low | `senior-tester`, `visual-reviewer` | Make new baselines in Electron only, after the visual review passes |
| K-07 | The wording change breaks many assertions in about 16 spec files | High | Low | `frontend-developer` | Change each string and its spec in the same batch |
| K-08 | A group card does not fit the 400 px onboarding step | Medium | High | `ui-ux-designer` | Design the narrow layout first |
| K-09 | This phase did not see the drawn marks. A mark can look wrong although the mapping is correct | Low | Medium | `visual-reviewer` | Confirm each mark in Electron |
| K-10 | The Codex art has the licence note "brand-use (nominative use only)" (ART:1-15) | Low | Medium | User | Closed: the user approved the use in the Codex group header (Q-05) |
| K-11 | The order of the two sub-cards changes when the active connection changes (PAGE.spec:2146-2150). Labeled sub-cards make this more visible | Medium | Low | `ui-ux-designer` | The active connection keeps the lead (Q-06 closed). The designer can propose a fixed order with a reason (R-06 AC6) |
| K-12 | The wizard file has 2726 lines and the onboarding flow uses it. A text change there can break onboarding specs | Low | Medium | Orchestrator | Wizard scope is the key-state term only (Q-03 closed). Change text only |
| K-13 | A sub-card without its badge loses the sign-in method ("CLI" or "ChatGPT"). The provenance line shows the modality only as a fallback (CARD:644-656) | Medium | Medium | `ui-ux-designer` | R-14 AC6: the sign-in method shows on each paired "Subscription" sub-card in every state |
| K-14 | The state matrix (section 7) moves key-state text between the card, the drawer subtitle and the tab bodies. A wrong cell can hide a state or infer an absent key from a failed read | Medium | High | `frontend-developer`, `senior-tester` | One test for each matrix row and surface (R-25 AC3); negative assertions of row T-25 |

## 11. Decisions

| ID | Decision | Options | Evidence | Reversible | Tag |
| --- | --- | --- | --- | --- | --- |
| D-01 | "No key saved" is the one term for an absent key. "saved" is the one term for a key that Ptah has | "saved" or "stored" | Section 4.1, five reasons | Yes (text only) | `user-requested` (one term must win); the selection is `lane-proposed` |
| D-02 | Ollama and OpenCode get no group card in this task | Group them, or keep single cards | The request names three vendors. The two vendors have no API + subscription pair and no `CONNECTION_PAIRS` entry (PAIRS:10-14) | Yes | `lane-proposed`; closed by the orchestrator (Q-01, `decisions.md`) |
| D-03 | The Claude group header and the drawers of both Claude members use the Anthropic mark (slug `anthropic`). Single cards follow section 5.2 | `anthropic` or `claude` | The request gives the Anthropic mark as its example (`context.md:17`). The two arts exist (ART:41-187) | Yes | `user-requested` (the example); the application to the drawers is `lane-proposed` (R-08 AC3) |
| D-04 | An id without art keeps today's initials avatar as its fallback | Initials avatar, or the generic icon of `ptah-provider-mark` | The avatar exists and is tested (STATE:345-359). A generic icon gives no identity. No vendor mark is borrowed | Yes | `lane-proposed`; the non-brand fallback is closed by Q-02 |
| D-05 | The group order and the order in a group stay as today | Today's rule, or a fixed order | PAIRS:25-46; PAGE.spec:2136-2150 | Yes | `lane-proposed` (parity) |
| D-06 | A group with one visible sub-card keeps the group form | Group form, or a single card with the full name | The layout stays stable while the user types in the filter. No partner is invented (PAIRS:23) | Yes | `lane-proposed` |
| D-07 | Wording scope: the named surfaces, `LABELS`, and the key-state term in the wizard. Other surfaces in the folder are a follow-up | Named surfaces only; named surfaces and wizard term; the full folder | The card action "Add key" opens the wizard for every connection except `codex-api`, which opens the drawer on Credentials (PAGE:574; PAGE:1706-1709; parity row S-49). Two terms in one flow break outcome 1 for the connections that reach the wizard. Group A8 is on surfaces that the request does not name | Yes | `lane-proposed`; closed by the orchestrator (Q-03, `decisions.md`) |
| D-08 | The Codex API key has the name "OpenAI API key" | "OpenAI API key" or "Codex API key" | CKEY:82; LABELS:106. Parallel to "Gemini API key". OpenAI bills the key (CKEY:43) | Yes | `lane-proposed` |
| D-09 | The state `authentication-deferred` has one label on the card and in the drawer: "Sign-in checked on open" | The card label, or the drawer label "Not verified" | STATE:141; OVERVIEW:48; OVERVIEW:107 | Yes | `lane-proposed` |
| D-10 | Accessible names keep the full connection name | Full name, or the short sub-card label | A sub-card label alone ("API") does not identify the connection. The request keeps full names on stand-alone surfaces | Yes | `lane-proposed` |
| D-11 | "N configured" counts connections | Connections, or cards | PAGE:1099-1104; PAGE.spec:2118 | Yes | `lane-proposed` (parity) |
| D-12 | `codex-api` and `gemini-api` show the vendor mark of their pair | Vendor mark, or a generic icon | The vendor art exists (ART:41-187). The shared mapping exists (`claude-connection-ids.ts:17-21`) | Yes | `user-requested` (correct logo for each provider) |
| D-13 | The group card has no status value of its own | No group status, or a summary status | Each connection has its own state, tone and action (STATE:185-216). A summary can hide a blocked connection | Yes | `lane-proposed` |
| D-14 | The modality term for a CLI connection is "CLI sign-in" | "CLI sign-in" or "CLI subscription" | LABELS:74-76. "subscription" repeats the new sub-card label | Yes | `lane-proposed` |
| D-15 | The sibling key hint on a sub-card keeps its sentence with full names. The R-14 counts exclude the hint | Full names, or short names in the group | Parity row K-31. The link label is an accessible name (HINT:130-132) | Yes | `lane-proposed`; closed (Q-08), the designer can refine |
| D-16 | The state matrix of section 7 decides which surface states each fact in each state | One owner per fact per view, or free placement | Review finding: a missing Gemini key showed "Needs key" and "No key saved" together; the drawer repeated the key state in the subtitle and the body | Yes | `lane-proposed` |
| D-17 | One billing message of one sentence that names the payer | Two sentences, or one | Row A6. The payer (Google or OpenAI) is a unique fact and stays | Yes | `lane-proposed` |

## 12. Lane-introduced constraints

This phase added these rules. The orchestrator or the user can remove each one. Rows marked "revision round 1" came from the document review.

| Rule | Where | Why |
| --- | --- | --- |
| The group order, the order in a group and the filter rule stay | R-06, D-05 | Parity with rows A-05, A-06, A-33 |
| A group with one visible sub-card keeps its header | R-06 AC5, D-06 | Stable layout during a filter |
| "N configured" counts connections | R-07, D-11 | Parity with row A-31 |
| An id without art keeps the initials avatar | R-10, D-04 | No borrowed vendor mark, no new art |
| The drawer header shows the same mark as the card | R-11 | The rule at DRAWER:23 |
| Measures for "one time": "API key" one time at most in the counted labels of a sub-card, the state matrix, one billing message on a tab | R-14, R-15, D-16 | They make outcome 1 checkable |
| The state matrix: one owner for each fact in each state, and never an absent key inferred from a failed read | Section 7, R-12 AC3, D-16 | One statement per fact, with no lost state |
| The sign-in method stays visible on each paired "Subscription" sub-card | R-14 AC6 | The badge removal (Q-04) must not remove a unique fact |
| A single card hides a provenance fallback equal to its badge | R-14 AC5, row A4 | Same text two times on one card |
| A key field inside a headed block has the label "Key" or "New key" | T8, A7, A9 | The heading names the type one time |
| One billing message of one sentence with the payer | T15, A6, D-17 | One statement, payer kept |
| The paired-header mark also applies to both member drawers | R-08 AC3, D-03 | One mark for one vendor in one flow |
| The approved-term table with exact contextual replacements | Section 4.1.1 | A substring ban would hit "Replace key" and `/login` |
| Run-record and process evidence for execution claims | Section 7 (evidence types), R-20 AC3, R-26 AC2 | A diff cannot prove a run or agent conduct |
| Accessible names keep the full connection name | R-16, D-10 | A short label does not identify the connection |
| The group card has an accessible name and adds no tab stop | R-21 AC3, R-22 AC2 | Keyboard and screen reader parity |
| The group card has no status of its own | R-17 AC2, D-13 | A summary can hide a blocked connection |
| The term selections T3 to T15 | Section 4.1 | The request asks for one term. The selection is this phase's |
| Wording scope includes the wizard key-state term only | D-07 | One term in one flow |
| No new RPC call on page load | N-13 | The group is a view of present data |
| The header label and the sub-card label come from `CONNECTION_DISPLAY_NAMES`, not from a second list | Section 6.1 | One source for the names |

## 13. Open questions

All nine questions are closed. `decisions.md` is the record. Q-04, Q-05 and Q-07 are user decisions.

| ID | Question | Status | Resolution |
| --- | --- | --- | --- |
| Q-01 | Do Ollama and OpenCode get a group card? | Closed (evidence) | No. They keep single cards. A follow-up task can group them (R-04 AC2) |
| Q-02 | Sakana and Requesty have no logo. Is the fallback acceptable? | Closed (evidence) | Keep the non-brand fallback. The final report lists both as missing logos (R-10 AC3) |
| Q-03 | Does the wording change include the wizard and group A8? | Closed (evidence) | The named surfaces, `LABELS`, and the key-state term in the wizard. Nothing wider (D-07) |
| Q-04 | Remove the auth-modality badge on the six paired sub-cards? | Closed (user) | Approved: remove it on paired sub-cards. Single cards keep it. The sign-in method stays identifiable on the sub-card (R-14 AC4, AC6) |
| Q-05 | Is the Codex art acceptable in the group header? | Closed (user) | Approved: same use as today (R-08 AC2) |
| Q-06 | Does the active connection still lead in its group? | Closed (evidence, passed to design) | Yes. The designer can propose a fixed order with a reason (R-06 AC6) |
| Q-07 | Replace the initials avatar with the brand mark where art exists? | Closed (user) | Approved (R-08 AC7) |
| Q-08 | Does the sibling key hint keep the full names? | Closed (evidence, passed to design) | Yes, full names. The designer can refine (D-15) |
| Q-09 | Does pull request #1798 merge before this task changes code? | Closed (evidence) | Work proceeds on `origin/main` now and merges `origin/main` again after #1798 lands (Risk K-01) |

## 14. Handoff

Next specialist: `ui-ux-designer` (with the `ui-ux-designer` skill and the Angular frontend patterns), then `software-architect`.

Inputs for the design phase:

- Section 6.1 (the three group cards) and section 6.3 (the single cards).
- Section 5.2 (the mark for each single id), section 6.1 (the one mark for each group and its drawers) and Decision D-04 (the fallback).
- The state matrix in section 7 and the approved-term table in section 4.1.1.
- Rows A-15 to A-30 of `parity-inventory.md` (each part of the card face that must stay), and R-14 AC6 (the sign-in method on the "Subscription" sub-card).
- N-06 (400 px), N-07 (text and target floors) and N-08 (where color can be).

Inputs for the architecture phase:

- The pair table that exists: `CONNECTION_PAIRS` and `orderConnectionsByPair` (PAIRS:10-46).
- The mark element that exists: `ptah-provider-mark` with its `fallback` input (MARK:55-98).
- The id mapping that exists: `toCatalogueProviderId` (`libs/shared/src/lib/providers/claude-connection-ids.ts:17-21`).
- The card host attribute `data-connection-id`, which focus restore and the tests use (PAGE:537; PAGE:1614-1622).
- Risks K-01 to K-04.

Rules for the coordinator (`project-rule`, `context.md:25` and `CLAUDE.md`):

- No force push, no history rewrite. Merge `origin/main` into the branch after #1798 lands; do not rebase a published branch.
- Only the coordinator commits, pushes and manages the pull request.

Rules for each later lane:

- Work in the task worktree only. A lane does not commit, does not push and never force-pushes.
- A lane runs focused checks only (N-09). It does not run `npm run verify` or `nx`.
- Do not start a check of a project while a lane edits files of that project.

Revision round 1 (after the document review) changed sections 1, 3, 4, 5, 6, 7, 10 to 14. `plan-revision-round-1.md` lists each change.

What this phase did not do:

- It did not run the application. The marks and the layout have no visual check.
- It did not measure the bundle. The headroom is not found.
- The symbol index was empty (`ptah_code_search_symbols` returned no symbols). Text search and line reads replaced it.
- It did not read line by line the files of row T-23 and the spec of the Codex confirm prompts (row T-09).
