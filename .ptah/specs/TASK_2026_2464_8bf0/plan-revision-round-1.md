# Plan Revision — Round 1 — TASK_2026_2464_8bf0

Input: `task-description-review.md` (verdict REVISE) and `decisions.md`.
Changed files: `task-description.md` and `parity-inventory.md`. No other file changed. No source code changed.
Aliases follow the `## File aliases` tables of the two artifacts. Revision round 1 added the aliases ADVH and SCOPE to `task-description.md`, and ADV, ADVH, ACCT, MODELS and SCOPE to `parity-inventory.md`.

Each new or changed `file:line` citation was checked against the source at `3cf880c186` in this round.

## Findings addressed

| Finding | Severity | What changed | Where (artifact section) |
| --- | --- | --- | --- |
| S1 — Two marks for one Claude header (R-08 AC1 against section 6.1) | Serious | R-08 now has separate rules. A single card uses section 5.2 (AC1). A group header uses exactly one section 6.1 mark (AC2). The drawer of a paired member uses the section 6.1 group mark, so the `claude-cli` drawer shows `anthropic` (AC3). The global mapping stays (AC6). New test: the same `anthropic` mark shows with both members, with `anthropic` filtered out, and with `claude-cli` filtered out (AC5). R-02 AC2, R-11 AC1, section 5.2 notes, section 6.1 rule and D-03 follow the same rule | `task-description.md` section 7 (R-02, R-08, R-11); section 5.2 rows `anthropic`, `claude-cli`; section 6.1; section 11 D-03 |
| S2 — Missing key both "Needs key" and "No key saved"; no single source per fact | Serious | New state matrix with surfaces C1 to C3 (card), D1 (drawer subtitle), D2 (Overview), D3 (Credentials block) and states M-01 to M-13. Six rules, including rule 6: "Never infer an absent key from a failed read". The matrix keeps the verified-latency (M-01), optional (M-02), unreadable (M-04), unavailable (M-05, M-07) and externally active (M-10, M-11) states. R-12 AC2 and AC3, R-14 AC3 and R-15 AC3 and AC4 check against it. The R-14 counts now cover authored labels only and exclude names, hints, the sibling hint sentence and accessible names. The external Codex state says "not saved in Ptah" one time (M-10; row A9-4). Group A1, A3, A4 and A7 rows now point to matrix cells | `task-description.md` section 7 (state matrix, R-12, R-14, R-15); section 4.2 A1, A3, A4, A7; section 11 D-16; section 12; section 10 K-14 |
| S3 — Parity gaps; R-19 stops at D-28 and assumes each opener is a trigger | Serious | 15 new rows and 15 extended rows (see `## New parity rows`). R-19 AC2 now binds D-01 to D-40 and S-46 to S-49. R-19 AC3 binds the keyboard rows D-29 to D-35. R-19 AC4 separates the surface trigger from nested controls (inline action, hint link, main popover "Sign in"). R-19 AC5 requires tests for the return to the real opener after a sibling switch and after an inline-action opener. Row D-08 now states that the opener is `activeElement` at open | `parity-inventory.md` sections 2.5 (new), 3, 4.1 to 4.5, 5.1 to 5.3, 7; `task-description.md` R-19, R-17 AC1, R-18 AC1, R-20 AC1 |
| S4 — Deduplication audit misses single cards, drawer combinations and named strings | Serious | Added rows for ADVH:61-62, ADVH:203, ADVH:234-235 (A1); CREDS:323 and CONFIRM:168, CONFIRM:187, CONFIRM:280 (A2); the single-card badge/fallback duplicate CARD:539-541 and CARD:644-656 with STATE:292-322 (A4, R-14 AC5); new group A9 for GKEY:31/68/70, CKEY:27/82, CREDS:203-204 and CKEY:37-38. Matrix rule 4 keeps field labels, consequences, repair instructions and accessible names. A6 now names one billing message of one sentence with the payer: "Pay-as-you-go: Google bills this key's usage to its API account." (and the OpenAI form) | `task-description.md` section 4.2 A1, A2, A4, A6, A9 (new); section 4.1 T8, T15; section 3 (scope adds all drawer-tab text and the Codex prompts); R-14 AC5; R-15 AC1; D-17 |
| Q-04 point — "Subscription" does not tell CLI from ChatGPT sign-in | Serious (part of the review's removal note) | Q-04 stays closed (user decision). New R-14 AC6: each paired "Subscription" sub-card shows its sign-in method in every state, also when the provenance line shows a time. A removal of a unique payer or sign-in fact needs a new user decision. The A-20 removal row and Risk K-13 say the same | `task-description.md` R-14 AC4, AC6; section 10 K-13; section 13 Q-04; `parity-inventory.md` `## Proposed Removals` A-20 |
| M1 — Preconditions, fixtures, conditional controls, selector elements, equivalent test updates, gate-to-assertion map | Moderate | R-04 AC1 and AC2 name the eligibility and filter preconditions. R-06 AC2 and AC3 use an explicit six-id fixture with no matching custom entry. R-17 AC1 and R-21 AC2 make the inline action and the scope row conditional (scope row only when bound). R-22 AC4 names the element of each attribute: host `data-connection-id`, inner `ptah-surface-card` `data-testid` and `data-state`, trigger test id. R-05 AC3 and R-17 AC3 allow an equivalent assertion after a wording change. R-18 AC1 maps each G row to its test column and names the rows that need a new assertion | `task-description.md` R-04, R-05, R-06, R-17, R-18, R-21, R-22 |
| M2 — Substring ban, overrides, state matrix for labels, unprovable evidence, run records | Moderate | New section 4.1.1: one approved-term table (P1 to P14) with match rules, exact replacements and a "Not a match" column ("Replace key", `/login`, test ids, "Delete connection"). R-13 AC1 checks this table; R-13 AC2 says that a design override changes the table, and AC1 and R-16 AC3 use the changed table. R-15 AC3 separates the base label from check evidence. R-20 AC3 and R-26 AC2 use synthetic fixtures and process evidence with no secret inspection. Section 7 defines "Source check" and "Run record"; R-05 AC3, R-17 AC3, R-18 AC1, R-24 AC1 and AC3, R-25 AC1 and AC4, R-26 AC1 are marked "Run record". R-24 AC3 uses the same build configuration for both sizes | `task-description.md` section 4.1.1 (new); section 7 (evidence types, R-13, R-15, R-20, R-24, R-25, R-26) |
| M3 — Requested outcomes against lane choices; no-force-push rule for the coordinator | Moderate | AC-level tags in square brackets where an AC source differs from its requirement (R-05, R-08, R-09, R-10, R-13, R-17, R-20, R-21, R-22, R-23, R-24, R-25). R-09 AC1 is now `lane-proposed` (freeze follows from the trusted-source rule). D-03 splits the user example (`context.md:17`) from the drawer application. Q-01, Q-03 and Q-04 are closed, so no binding AC depends on an open answer. Section 14 adds coordinator rules: no force push, no history rewrite, merge `origin/main` after #1798 (`context.md:25`); lanes never force-push | `task-description.md` tag note at the top; section 7; section 11 D-03; section 12; section 14 |
| M4 — T rows miss the scope-row spec, DRAWER.spec:278-282 and negative assertions | Moderate | New T-24 (`setting-scope-row.component.spec.ts:288`, expected new text "Credential: saved on this machine"). T-04 extended to DRAWER.spec:277-282. New T-25: negative assertions that no unreadable path shows "No key saved" or "Add key". The scope row stays in scope as a part of the card face (section 3) | `parity-inventory.md` section 7 (T-04, T-24, T-25), A-26; `task-description.md` section 3; R-12 AC3 |
| m1 — Exact strings, STATE:659 over LABELS:83, D-07 generalization | Minor | Section 1 now states the five modality sources as potential sources, shows that STATE:659 replaces the billing subtitle in the missing-key state, and quotes "No API key saved. {name} needs a key to run." for GKEY:50 and CKEY:47. Section 4.1 adds the note "shared vocabulary, not one exact string". D-07 now says that `codex-api` opens Credentials, not the wizard | `task-description.md` section 1; section 4.1 (reason 2 and the note after the table); section 11 D-07 |
| Nine failed citation checks | (citation) | Each row corrected; see `## Corrected citations` | Both artifacts |
| Request-coverage gap — no AC carries the missing logos into the final report | (coverage) | New R-10 AC3; section 5 "Missing logos" note | `task-description.md` R-10, section 5 |
| Decisions Q-01 to Q-09 | (decisions) | All nine marked closed with the resolution in a new section 13 table. Section 3, 5, 6.2, 9, 10 and 11 updated to match | `task-description.md` sections 3, 5, 6.2, 9, 10, 11, 13 |

## Findings not addressed

| Finding | Reason |
| --- | --- |
| — | None. |

The reviewer asked to keep Q-04 open. Q-04 is closed because the user decided it (`decisions.md`). The reviewer's point that survives the decision is addressed by R-14 AC6.

Limits of this round:

- New rows S-46 to S-49, G-20, D-36 to D-40, K-35 to K-37 and several extended rows say "new test needed". This phase did not search the spec files for each behavior, to stay in the token budget. The test phase confirms or adds each assertion.
- Rows D-38 to D-40 cite the `Accounts`, `Models & Tiers` and `Advanced` spec files without line numbers.
- The state matrix was derived from source reads, not from a running application.

## New parity rows

New rows:

| Row | Where today (file:line) |
| --- | --- |
| S-46 | PAGE:1624-1647 (scope guard PAGE:1633-1646) |
| S-47 | PAGE:580; PAGE:1721-1725 |
| S-48 | PAGE:577 |
| S-49 | PAGE:574-575; PAGE:1706-1709 |
| G-20 | CREDS:205-207; PAGE:766 |
| D-36 | DRAWER:355-360; PAGE:758; PAGE:766; PAGE:1624-1647 |
| D-37 | PAGE:1778-1786; PAGE:1711-1718 |
| D-38 | ACCT:117-133; ACCT:136-169; ACCT:182-188 |
| D-39 | MODELS:79-84; MODELS:104-112; MODELS:162-178 |
| D-40 | ADV:103-110; ADV:145-146; ADVH:46-63; ADVH:205; ADVH:218; ADVH:241 |
| K-35 | CREDS:313-325; CREDS:338; CREDS:372-380; CREDS:480-481; CREDS:535-538 |
| K-36 | GKEY:41; GKEY:43-45; GKEY:66-71; GKEY:98-103; GKEY:137-139; GKEY:163-166; GKEY:187-189 |
| K-37 | CKEY:49-52; CKEY:86; CKEY:89-91; CKEY:230-234; CKEY:254-260; CKEY:277-281; CKEY:291-293; GKEY:74-75 |
| T-24 | `setting-scope-row.component.spec.ts:288`; SCOPE:266-269 |
| T-25 | CARD:300-315; CREDS:295-311; GKEY:43-45; CKEY:44-45; DRAWER:311-312; DRAWER:329-330 |

Extended rows:

| Row | What was added | file:line added |
| --- | --- | --- |
| G-19 | Codex home precondition (`chatgpt`, installed, not busy); no home precondition for Antigravity | STATE:957-963 |
| D-08 | The opener is `activeElement` at open; nested openers listed | PAGE:1692-1693; PAGE:1700-1705 |
| D-17 | A role link closes the drawer | DRAWER:113 |
| D-26, D-27, D-28 | Point to D-38, D-39, D-40 | ACCT:117-188; MODELS:137-143; ADV:103-110 |
| D-29 | Arrow wrap, Home, End, busy guard, tablist name, strip wrap | NTABS:234-265; DRAWER:90-93 |
| D-31 | Conditions of each control; link to K-35 | CREDS:313-321; CREDS:338; CREDS:372 |
| D-33 | Failed save and failed removal focus targets | GKEY:200-203; GKEY:218-221 |
| K-11 | Same-id refresh keeps the form; id change resets confirm and pending write | CREDS:510-516 |
| S-28 | Check again routing (S-47) | PAGE:580 |
| S-35 | Card Retry opens the Codex key for `activation-failed` | PAGE:579; PAGE:1629 |
| S-36 | Save key opens Credentials directly (S-48) | PAGE:577 |
| A-26 | Scope row renders only when bound; credential line spec T-24 | CARD:538; SCOPE:266-269 |
| T-04 | CLI login texts | DRAWER.spec:277-282 |

## Corrected citations

| Row | Old claim | Corrected claim |
| --- | --- | --- |
| `task-description.md` section 1, line about five modality mentions | One API card states the modality five times, including the subtitle "API key · …" (STATE:659) | Five possible sources, not all in one state. In the missing-key state the native credential line (STATE:659) replaces the billing subtitle (LABELS:83), and the status is STATE:470. A generic card falls back to "API key" (STATE:320-322), the same as its badge (STATE:297-299) |
| `task-description.md` section 1, line about two terms | The card and the native key blocks say "No key saved" | Shared vocabulary, different strings: the card says "API key · No key saved" (STATE:659; STATE:751); the blocks say "No API key saved. {name} needs a key to run." (GKEY:50; CKEY:47) |
| `task-description.md` D-07 | The card action "Add key" opens the wizard | "Add key" opens the wizard for every connection except `codex-api`, which opens the drawer on Credentials (PAGE:574; PAGE:1706-1709; row S-49) |
| `parity-inventory.md` D-14 | The check always uses the provider check RPC through `state.checkProviderConnection` | Labels only in D-14. The routes are in new row D-36: native `key-unreadable` or `check-unavailable` emits a key retry (re-read); `codex-api` takes the Codex path (S-46: refresh, open Credentials, or its own check); other connections use `state.checkProviderConnection` |
| `parity-inventory.md` G-18 | An unreadable key offers Retry and Replace | The card offers only Retry (CARD:300-315). The generic block offers Retry, "Replace" only when `canReplace`, and "Delete key" (CREDS:295-321; CREDS:480-481). The Gemini block offers Retry, "Replace key", "Remove key" (GKEY:43-45; GKEY:98-103). The Codex block offers Retry (CKEY:44-45; CKEY:68-69) |
| `parity-inventory.md` K-07 | Save is enabled only after a verified check and with the stored tiers loaded, always | Five conditions: `verified`, non-blank key, no write running, current `probeId`, tiers loaded. `anthropic` skips the tier condition. Missing tiers show a loading line or the reopen guidance (CREDS:354-356; CREDS:489-496) |
| `parity-inventory.md` D-35 | Focus returns to the control that opened the confirm group | Per-action targets: delete → "Remove key", activate → "Activate key", consent → "Use active account", save → input; after a command, input or status line; fallback to the status line (CKEY:218-228; CKEY:236-246; CKEY:306) |
| `parity-inventory.md` F-15 | After each Check connection or Retry, focus moves to the card trigger | Focus moves only when a check starts. No move when the route is not ready, or a save or a check runs (PAGE:1606-1613). The unreadable Retry re-reads and moves no focus (PAGE:571). Check again moves no focus (PAGE:580) |
| `parity-inventory.md` F-14 | Each card element carries `data-testid="provider-connection-card"` (read as the host) | The test id is on the inner `ptah-surface-card` (CARD:197); the host carries `data-connection-id` (PAGE:537) |
| `parity-inventory.md` A-30 | Host attribute `data-connection-id` and `data-state` | Host: `data-connection-id` (PAGE:537). Inner `ptah-surface-card`: `data-state` and `data-testid` (CARD:196-197) |
| `task-description.md` R-22 AC4 | Each sub-card host keeps `data-connection-id` and `data-testid="provider-connection-card"` | The host keeps `data-connection-id`; the inner `ptah-surface-card` keeps `data-testid` and `data-state`; the trigger keeps its test id (CARD:205); the combined selector (PAGE:1618) still finds the trigger |
