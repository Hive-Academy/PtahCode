# Design revision — round 1 of 2

Scope: the Gate 1.7 findings in `design-spec-review.md`. Two deliverables were edited in place
(`design-spec.md`, `prototype/index.html`) plus `prototype/README.md` and
`prototype/screenshots/`. No product code was touched.

Every claim below was checked in the rendered prototype with Ptah's headless browser at
1320 × 1000 (`file://` on `prototype/index.html`), by reading the live DOM and by looking at the
captures named in each row. Nothing here is claimed from source reading alone.

## Findings addressed

| Finding | Severity | What changed | Where (file:line) |
| --- | --- | --- | --- |
| 1. `M-07` drops the sign-in method | Serious | The **specification row was the defect** and is corrected: `M-07` suppresses key-state text and "Used by", never the method. A paired Subscription sub-card now renders the method **alone** on C2 when the host is unavailable; an API sub-card renders an empty line. Checked with every hint withheld and with last-connected timestamps present in the fixture. | `design-spec.md:269` (M-07 row), `:289-299` (AC6 consequence), `:650` (A-17); `prototype/index.html:1205` (`face` case `m07`), `:1054` (state note), `:959`, `:997` (`lastConnected` fixtures) |
| 2. Blocked main route repeats its status and loses its spoken warning | Serious | The C4 line is the single visible owner of the status label (`S-19`, R-14 AC7): the status cluster renders no second copy, keeps the action and the "3 connected" badge, and the C4 warning icon stands in for the dot — exactly the pre-redesign card. The main-agent attention is now spoken **once**, in the trigger's `aria-label` (`F-04`). §3.4 and §5.1 now count the two conditional full-width rows they previously missed. | `prototype/index.html:1135-1137` (`isBlocked`), `:1266-1272` (cluster), `:1281-1285` (C4 line), `:1233-1246` (`triggerAria`); `design-spec.md:151-160` (C4/C5 slot table), `:300-311` (AC7 consequence), `:657` (A-24) |
| 3. `M-13` offers a repair that does not exist | Serious | The repair branch is chosen by a `session` field on the connection, not by the label: `credential` → "Sign-in required" + "Sign in"; `provider` → "Sign-in checked on open" + "Check again". Antigravity, GitHub Copilot, Kimi Code and Synthetic Lane are provider sessions (`G-02`, `D-20`); Claude CLI and Codex are not. Existing action handlers and their accessible names are unchanged. The spec now says plainly that a prototype cannot establish the runtime gating. | `prototype/index.html:958`, `:979`, `:996`, `:1010`, `:1016`, `:1022` (`session` on every subscription), `:1215-1218` (`face` case `m13`); `design-spec.md:275` (M-13 row), `:277-287` (branch rule) |
| 4. Sibling hint appears when it should not, and loses its unique fact | Serious | The hint is gated on all of `G-19`: a **saved, readable** sibling key, a consumer outside a system CLI lane, and — for `openai-codex` only — an installed, idle `chatgpt` home. A failing precondition yields **no line and no tab stop**. The sentence is now K-31's: "A Codex (API) key is saved. Codex (subscription) still uses your ChatGPT sign-in." + "Open Codex (API)" (full target names kept). The two ineligible default links are gone; the eligible case is demonstrated. | `prototype/index.html:1142` (`KEY_SAVED_READABLE`), `:1145-1170` (`hintBlockers`), `:1172-1179` (`hintText`), `:1286-1293` (render gate), `:1405-1414` (legend reports the failing precondition); `design-spec.md:312-320` (G-19 consequence), `:658` (A-25) |
| 5. Spoken repetition in one button | Moderate | The trigger's accessible name is fixed at `{full name}: {status}. {consequence}. [{blocked}] Open connection details.` The consequence no longer repeats the name or the status; M-04's trailing period is stripped, so no `key..`; unique state detail (M-10, M-11, the provider-session branch) survives; separate controls keep their own full names. | `prototype/index.html:1075-1092` (`STATE_COPY`), `:1233-1246` (`triggerAria`); `design-spec.md:395` (pattern), `:406-429` (rule + worked examples) |
| 6. Examples conflict with the copy contract | Moderate | "CLI subscription" is gone; "CLI sign-in" is used where the method adds information and an identical fallback is suppressed beside a "CLI" badge (AC5), so the three CLI singles read "Used by 0". The drawer header carries the payer only; "No key saved" moved to the designated body slots (D2 status row, D3 Credentials block), per `M-03 D1`. | `prototype/index.html:1007-1041` (singles), `:1128-1132` (`methodText`), `:763-775` (drawer specimen), `:610-627` (body-slot CSS); `design-spec.md:607-620` (§8.1) |
| 7. Group order and the Tab example diverge from parity | Moderate | Group order restored to the baseline pair order **Claude, Antigravity, Codex** (`A-05`). A new "Active connection in Codex" state shows a different group leading; the filtered-member specimen is unchanged and still keeps its header. §5.3's Tab example no longer puts an "Open Codex" link inside Claude — it walks the Codex group, which is where the hint lives. The catalog hint is now a real button, so the overlay proves the leading `F-01` stop. | `prototype/index.html:948-1005` (group order), `:1367` (active group), `:737` (catalog button), `:216-220` (`.pill-btn`); `design-spec.md:337-365` (§5.3), `:676-682` (Q-06 scope) |
| 8. 400 px evidence is incomplete | Minor | A reproducible "400 px onboarding floor + long 'Used for:' list" state: it sets the shell to 400 px, draws the onboarding step header and footer, and swaps in a six-name consumer list. Measured in the browser: shell 400, grid 370, sub-card well 344, **0 px** horizontal overflow in the stage and in every well, provenance clamped to 2 lines. The claimed two-line clamp now exists (`-webkit-line-clamp: 2`, full string kept in `title`). | `prototype/index.html:166-196` (400 px + onboarding CSS), `:405-413` (clamp), `:1356`, `:1363` (state wiring), `:729-732`, `:745-747` (onboarding markup); `design-spec.md:492-515` (§6 measured table and clamp) |
| 9. Coverage and attribution are overstated | Minor | README no longer calls the matrix complete and no longer calls API-first `user-requested`: `L-5` is tagged `lane-proposed` with its Q-06 reference. The missing specimens were added — `M-02` with a local-server single ("Ollama", non-brand `Server` fallback) and a timestamped fixture with its own `M-12` state. The specimen sequence is delimited in-page by an explicit "END OF THE SIMULATED PAGE" band that also states that specimen buttons stay focusable in this file and do not exist in the product. | `prototype/README.md` §"What this prototype proves", §"Screenshots", §"Build history", §"Rules introduced by this prototype"; `prototype/index.html:749-754` (delimiter), `:572-584` (its CSS), `:1049` (M-02 state), `:1032-1040` (Ollama), `:1060` and `:1212` (M-12 timestamp state) |

## Findings not addressed

| Finding | Severity | Why not |
| --- | --- | --- |
| Minor 2 — the focus ring covers the outer half of the spine | Minor | **Kept deliberately, and now justified in the spec (§5.5).** Measured in the rendered prototype in both themes: spine `width: 4px`, ring `2px solid` at `outline-offset: -2px` (dark spine `rgb(249,115,22)` / ring `rgb(232,230,225)`; light spine `oklch(0.72 0.18 55)` / ring `oklch(0.236 0.066 313)`). The ring occupies x = 2…4 px, so **2 px of orange stays visible** along the straight outer edge in both themes — confirmed by eye in `dark-1200-focus-visible.png` and `light-1200-focus-visible.png`, where the reviewer's own observation (orange edge, warning dot, status text all legible) still holds. Moving the ring outward would push it outside the well and clip it against the group border, which is the defect the `-2px` offset exists to prevent. The spine is never the sole carrier of state (N-08), and nothing that carries meaning is obscured, so SC 1.4.11 and SC 2.4.11 are met. Changing it would trade a real accessibility property for a cosmetic one. |
| "Sakana/Fugu and Requesty lack art" (outcome-coverage note) | — | Not a finding to fix. Already recorded in §8.2 and carried to the final report per `R-10 AC3`; both keep a clearly generic lucide fallback, never a borrowed vendor logo. |
| "HTML demonstrates paths and glyphs, not Angular resolution" (outcome-coverage note) | — | A property of any static prototype, not a defect. The spec already assigns mark resolution to `ptah-provider-mark` (§4.1) and the test phase owns the assertion. |

## Specification corrections

Places where `design-spec.md` itself was wrong, not merely the prototype:

| § | Was | Now | Why |
| --- | --- | --- | --- |
| §5.1, `M-07` row | C2 = "*none*; 'Used by' hidden" | C2 = empty on API; **the sign-in method alone** on a paired Subscription; "Used by" hidden on both | The row contradicted its own next paragraph, §9 `A-17`, constraint `L-11` and `R-14 AC6`. The master matrix in `task-description.md` §7 says "No key-state text", and a sign-in method is not a key state. `S-32`, the state behind M-07, identifies API connections. This row — not the prototype — was the origin of the capability loss. |
| §5.1 matrix | No `M-02` row | `M-02` added: C2 "Local server", with D1 named as the one statement of the saved optional key | The matrix skipped a row the card face can express. |
| §5.1, `M-13` row | "Sign in" / "Check again" listed as alternatives with no rule | The branch rule stated: the **session type** picks it, never the label; provider sessions (`antigravity-cli`, `copilot-cli`, `kimi-cli`) take "Sign-in checked on open" + "Check again" | Without the rule the spec permitted the prototype's error. `G-02`, `D-20`. |
| §5.1 consequences | Two consequences | Five: AC6 now explicitly includes M-07 and timestamps; AC7/`S-19` label ownership stated; `G-19` hint gating stated | The missing statements are exactly what the prototype got wrong. |
| §3.4 | "exactly **three** authored slots" | Three always-available slots **plus two conditional full-width rows** (C4 blocked-main, C5 sibling hint), with the rule that C4 *moves* ownership of the label rather than adding a copy | The slot count omitted the rows that caused the duplicate, so the "P-3 is structurally impossible" argument did not cover the case that broke. |
| §5.3 | Tab example put an "Open Codex (API)" hint link inside the **Claude** group; group order unstated | Example walks the **Codex** group; group order stated as Claude, Antigravity, Codex (`A-05`); catalog hint named as a **button** and `F-01`'s leading stop; a withheld hint adds no stop | Claude has no sibling hint, so the example described an impossible card. |
| §5.4 | Trigger example repeated the name: "Claude (API): Needs key. Claude (API) needs a key to run. …" | Fixed four-part shape, name and status never repeated, blocked-main clause added, worked examples read off the render | Moderate 1. |
| §5.5 | Focus ring listed with no spine interaction | Measured interaction documented in both themes, with the reason for keeping it | Minor 2 — the decision is now defensible instead of silent. |
| §6 | 400 px asserted by arithmetic only; a two-line clamp claimed that did not exist | Measured table from the rendered 400 px state, and the clamp implemented | Minor 1. |
| §8.1 | Said nothing about single-card method copy or the drawer header | "CLI subscription" retired everywhere; identical-fallback suppression stated (AC5); drawer header carries the payer only, key state in D2/D3 | Moderate 2 — the examples contradicted the copy contract the spec adopted. |
| §9 | `A-17`, `A-24`, `A-25` under-specified | `A-17` carries the M-07 and timestamp constraint; `A-24` carries the S-19 label ownership; `A-25` carries the `G-19` gate | Keeps the parity table consistent with §5.1. |
| §10 Q-06 | Said the group-level rule is unchanged | Also states the baseline group order with its evidence, and that Q-06 licenses nothing above the group | The prototype had silently reordered groups under cover of Q-06. |

### Decisions taken while fixing

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| On an unavailable host a paired Subscription keeps **the method alone** rather than scoping the M-07 fixture to API connections | (a) scope the fixture to APIs; (b) keep the method on the Subscription | The review offered both. (b) is the one that satisfies `R-14 AC6` "in every state" for the real product, not only for the fixture; (a) would leave the product rule undefined. | Yes — a one-line change in the `m07` branch |
| A **rejected** key (M-06) still counts as "saved and readable" for `G-19` | (a) treat M-06 as ineligible; (b) eligible | `G-19`'s wording is "a saved key that is readable"; rejection is a server verdict, not a read failure. M-03, M-04, M-05, M-07, M-10 and M-11 are ineligible because no readable key is saved in Ptah. | Yes — one entry in `KEY_SAVED_READABLE` |
| The C4 blocked line keeps the label and the **cluster** drops it (not the reverse) | (a) cluster keeps it, C4 drops it; (b) C4 keeps it | `S-19` defines the C4 line as "own line 'Main agent · Needs attention ·' **plus the label**", and the baseline renders exactly that with no separate status text (`screens/cards-inventory-before.json`: the Claude CLI status cell is `"Main agent · Needs attention ·\nSign-in required"`). (b) is parity; (a) would be a new behaviour. | Yes |
| `M-02` is demonstrated with an invented "Ollama" local-server single using the generic lucide `Server` glyph | (a) no local-server card; (b) borrow a vendor logo; (c) generic fallback | §8.2 and `L-10`: a non-brand fallback, never a borrowed or invented vendor logo. All data is invented sample data. | Yes |

## Captures replaced

Recaptured from the shipped `index.html` after every edit in this round:

| File | Why it changed |
| --- | --- |
| `dark-1200-populated.png`, `light-1200-populated.png` | Group order, the single "Sign-in required", singles' copy, the new Ollama card, the withheld hints with their reasons in the legend, the drawer body slots, the specimen delimiter |
| `dark-1200-m04-key-unreadable.png` | The two spurious hints beside an unreadable key are gone |
| `dark-1200-focus-visible.png` | Group order and the blocked line |
| `dark-800-populated.png`, `dark-560-populated.png`, `light-800-populated.png`, `light-560-populated.png` | Group order, singles' copy, new card — the narrow layouts would otherwise contradict the 1200 captures |
| `dark-1200-filtered-one-subcard.png` | Group order, the new card, the drawer body slots, the delimiter |
| `dark-1200-m06-credential-rejected.png` | Group order; also shows the hint correctly eligible on a saved-but-rejected key |
| `dark-1200-m08-checking.png` | Group order and the method-leading provenance |
| `dark-1200-tab-order.png` | The leading `F-01` catalog-hint button, now stop 1, and no hint stops |

New captures added as evidence for the Serious findings:

| File | Proves |
| --- | --- |
| `dark-1200-m07-host-unavailable.png` | Finding 1 — "CLI sign-in", "CLI sign-in", "ChatGPT sign-in" survive alone on the three Subscription sub-cards; the three API lines are empty; "Used by" hidden; no hint anywhere |
| `dark-1200-m13-repair-branches.png` | Findings 3 and 4 — "Sign in" on Claude and Codex, "Check again" on Antigravity, GitHub Copilot, Kimi Code and Synthetic Lane; the eligible Codex hint with its saved-key sentence; **no** hint on Antigravity although its sibling key is saved, because no eligible consumer uses it |
| `dark-400-onboarding-long-usage.png` | Minor 1 — 400 px with onboarding chrome, a six-name "Used for:" list clamped to two lines, no overflow |
| `light-1200-focus-visible.png` | Minor 2 — the light-theme half of the focus-ring check |

Kept unchanged, and verified as unaffected:

| File | Why it is still current |
| --- | --- |
| `dark-1200-loading.png` | The loading state draws the existing skeleton only (`A-35`); no group chrome, no card face, no copy. Nothing in this round touches `skeletonHtml()`. |

## Verification performed

- Rendered `prototype/index.html` over `file://` in Ptah's headless browser; switched **all 22**
  states and confirmed each renders without a script error.
- Read the live DOM per card for the default, `M-07`, `M-13`, `M-12`-with-timestamp, hint,
  hint-home, active-group, `M-02` and `M-04` states: label, state, provenance, cluster status,
  action, blocked line, hint and `aria-label`.
- Measured the 400 px case in the browser (shell, grid, sub-card well, stage and per-well
  horizontal overflow, clamped line count, `title` length).
- Measured the focus ring and spine geometry and colours in both themes.
- Walked the tab order from the DOM and with the overlay.
- Confirmed the baseline order and the baseline blocked-line rendering against
  `screens/cards-inventory-before.json` and `screens/providers-cards-dark-1200-before.jpg`.

Not verified, and not claimed: the product was not run, no real drawer, focus return or runtime
gating was exercised, no screen reader was used, and no compiled style budget was measured.
