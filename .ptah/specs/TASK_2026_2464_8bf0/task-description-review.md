## Verdict

REVISE

## Summary

All three outcomes have requirements, but the logo and missing-key criteria demand incompatible results.
The inventory has 212 distinct capability IDs and lists all five drawer tabs. It misses actions, safeguards, focus paths and a label spec.
The five reasons for choosing “saved” hold, with a correction to the exact native text.
Resolve the conflicting criteria and complete the parity baseline before design.
This was a source and document review. It did not verify rendered marks, runtime behavior, CI or bundle size.

## Blocking findings

None.

## Serious findings

1. **task-description.md:275–276,317,365–367,401–417 (R-02, R-08, R-11).** One Claude header must show exactly one mark, yet R-08 AC1 requires both `anthropic` and `claude` for that header. The conflict persists when only Subscription matches. Apply §6.1 to paired headers and their drawers, and §5.2 to singles. Test the same Anthropic mark with either sibling filtered out. Keep the global product mapping intact.
2. **task-description.md:425,435–444,589 (R-12 AC2, R-14 AC1–3, R-15 AC3, D-15).** A missing Gemini key yields both “Needs key” and “No key saved” under R-12 and S-21, a combination R-14 forbids. A full sibling hint repeats “subscription” and an API connection name alongside the short label. The external Codex state repeats “active, not saved in Ptah” in status and provenance even after A3. Define one visible source per fact per state, with distinct expectations for the card, drawer summary and editable block. Scope word counts to authored labels, account for hints and dynamic names, and preserve verified latency, unreadable, optional, unavailable and externally active states. Never infer absence from a failed read.
3. **parity-inventory.md:169–187,213,223–237,243–249,263,285–297,325 and task-description.md:462–473.** The linked rows allow a redesign to lose retry routing, sign-in gates, confirmation safeguards and keyboard actions while passing parity. R-19 stops at D-28 and assumes every opener is a trigger. Add the missing behaviors listed under Parity gaps, bind the drawer keyboard rows through D-35 and new rows to acceptance, and test return to the actual opener after sibling switches and inline actions. Distinguish the surface trigger from nested controls.
4. **task-description.md:73–87,131–161,185–238,433–444 (Audit A, R-14, R-15).** “Say each thing once” lacks checks for single cards and most drawer combinations. A single API card can repeat its badge as its fallback subtitle (CARD:539–541,644–656, STATE:292–322). Gemini repeats its heading in the label and placeholder (GKEY:31,68–70). The drawer can repeat an absent key in its subtitle and body. The audit misses advanced-tab.component.html:61,203,235, CREDS:323 and CONFIRM:168,187,280. Cover these strings, the signed-out repetition at CREDS:203–204 and the actual simultaneous header/body states. Require one visible statement per fact while retaining necessary field labels, consequences and accessible names. A6's proposed “one sentence” itself has two sentences. Specify one billing message and retain who pays.

## Moderate findings

1. **task-description.md:376–390,456–469,481–491 and parity-inventory.md:75,78,324.** R-04 AC1 needs eligibility and filter preconditions. R-06 AC2–3 need an explicit six-ID fixture without matching custom entries. R-17 AC1 and R-21 AC2 need conditional controls, including a scope row only when bound. R-22 AC4 puts the test ID on the host although CARD:197 puts it on the inner surface. Preserve the actual selectors and specify which element carries each attribute. R-05 AC3 and R-17 AC3 should allow equivalent test updates where wording changes. R-18 AC1 should map each gate to a specific assertion, including the exceptions below.
2. **task-description.md:429–450,503–517 and §12.** R-13 AC1 cannot be a substring ban. “Replace” is in “Replace key” and `/login` is a literal command (STATE:175, CREDS:164). AC2 allows overrides that AC1 and R-16 AC3 ignore. Define exact contextual replacements and one approved term table. R-15 AC3 needs a state matrix separating the base label from additional check evidence. R-20 AC3 and R-26 AC2 cannot establish secret provenance or agent conduct from a screen or final diff. Require synthetic fixtures and process evidence without inspecting secrets. R-05 AC3, R-17 AC3, R-18 AC1, R-24 AC1/3, R-25 AC1/4 and R-26 AC1 require test, measurement or CI records for their execution claims. Identify those records separately from source checks and use the same build configuration for both sizes.
3. **task-description.md:374–383,405–418,422–431,495–537,575–609,617–624.** Separate requested outcomes from choices. R-04 AC2/D-02 assumes a scope answer pending Q-01. R-09 freezes art and manifest files beyond the trusted-source restriction. D-01's exact winner and D-03's example are selections. R-05 AC1/3, R-08's component choice, R-13 AC3, R-17 AC3, R-20 AC2, R-23 AC2–3, R-24 AC2–3 and R-25 add implementation, project or evidence constraints. Tag them accordingly. Keep Q-03 and Q-04 conditional in binding ACs. Record the explicit no-force-push rule (context.md:25) for the coordinator too. The lane-only no-push rule at line 648 has narrower reach.
4. **parity-inventory.md:329–357 and task-description.md:142,509–511.** T-01–T-23 omit the exact scope-row assertion below. Add the spec and its expected change, or explicitly defer that shared component under Q-03. Extend T-04 to DRAWER.spec:278–282 for CLI login text. Include negative assertions for the new absent-key term on unreadable paths.

## Minor findings

1. **task-description.md:49–50,115–116,581.** The five repetitions describe potential sources. A missing native key takes STATE:659 over LABELS:83 and does not display that billing subtitle. GKEY:50 and CKEY:47 use “No API key saved”. D-07 also generalizes the wizard path to Codex. Correct the examples and distinguish shared vocabulary from exact strings.

## Citation checks

Aliases follow the two artifact tables. The #1798 comparison used the locally available remote-tracking branch named in context.md, without checking live merge status.

| Claim | Cited location | Real content | Match (yes/no) |
| --- | --- | --- | --- |
| A-16 card initials and unused mark | CARD:210–215,476–477,545–551, STATE:345–352 | Hidden avatar calls initials from display name. The fallback input is retained for compatibility. Two words yield first letters, one word yields up to two characters. | yes |
| D-03 drawer avatar | DRAWER:82 | Hidden span renders initials, with no provider mark. | yes |
| Two API slugs missing | SLUGS:74–105 | Includes openai-codex and antigravity-cli, neither API ID. Claude's two IDs use different slugs. | yes |
| A-05 three pairs | PAIRS:10–14,25–46 | Anthropic/Claude CLI, Gemini API/Antigravity CLI, Codex API/OpenAI Codex. Active group and member lead. | yes |
| Full names | NAMES:4–11 | Six names with parenthesized API or subscription. | yes |
| Five simultaneous modality mentions | §1 line 49, STATE:659, LABELS:82–83, CARD:644–656,706 | Native missing credential overrides the billing subtitle. Generic fallback is “API key” without that suffix. | no |
| Card uses saved | STATE:659,751 | Both return “API key · No key saved”. | yes |
| Drawer and table use stored | DRAWER:312,330, CREDS:310, LABELS:50 | Subtitle uses prefixed “No key stored”, storage and mask use the short form. | yes |
| Native blocks literally say “No key saved” | §1 line 50, GKEY:50, CKEY:47 | Both say “No API key saved” followed by the connection's need for a key. A1 quotes this correctly. | no |
| §4.1 reason 1 | CARD:699, CREDS:365–366, GKEY:81–82, CKEY:97–98 | All four buttons say “Save key”. | yes |
| §4.1 reason 2 | STATE:659,746,751, GKEY:50,56, CKEY:41,47, HINT:92 | All use “saved” in the relevant state or hint. | yes |
| §4.1 reason 3 | STATE:843,898, CKEY:38 | An active Codex account can have no copy saved in Ptah. | yes |
| §4.1 reason 4 | §1 line 55, §4.1 line 118 | Branch diff changes both DRAWER occurrences, CREDS:310 and LABELS:50 to “No key saved”. | yes |
| §4.1 reason 5 | elevenlabs-panel.component.ts:86 | Configured and absent branches say “Key saved” and “No key saved”. | yes |
| D-05/G-12 tab list | KIND:41–55,63–83, DRAWER:234–243 | Overview & Used By, Credentials, Models & Tiers. Accounts second when supported and eligible. Advanced last for custom. | yes |
| D-14 check always uses provider check RPC | DRAWER:356–360, PAGE:758,766,1624–1647 | Native unreadable or unavailable emits key retry. Codex can refresh or open Credentials. | no |
| G-18 Retry and Replace on unreadable | CARD:300–315, CREDS:295–317 | Card shows only Retry. Generic Credentials gates Replace on canReplace. | no |
| K-07 stored tiers always required | CREDS:489–496 | Anthropic bypasses setup loading. Probe identity, verification, nonempty draft and idle state still matter. | no |
| K-14 Enter saves | GKEY:66–86,187–204 | Enter prevents default and invokes guarded save. | yes |
| D-35 returns to opening control | CKEY:236–245,306 | Cancelling save confirmation focuses the field. Delete, activate and consent have specific targets. | no |
| F-15 every Retry refocuses trigger | PAGE:1606–1623,571 | Early returns bypass focus scheduling. Unreadable retry directly refreshes connections. | no |
| F-14/R-22 AC4 both attributes on host | PAGE:537, CARD:190–198 | ID is on the component host. Test ID and data-state are on ptah-surface-card. | no |
| D-07 footer conditional | DRAWER:339–351 | Credentials depends on kind, Models on custom, Advanced always gets setup. | yes |
| D-07 wording decision routes Add key to wizard | PAGE:574,1706–1709 | Codex API opens Credentials. Others open the wizard. | no |
| R-06 fixture order | PAGE.spec:2136–2141 | Exact four IDs in the stated order. | yes |

## Parity gaps

The 212 unique IDs comprise 39 A, 45 S, 19 G, 35 D, 34 K, 17 F and 23 T. The two removal rows reuse IDs. Add rows or extend the cited ones for these behaviors.

- **G-19, D-21.** STATE:957–967 also requires an installed, idle ChatGPT home for the Codex hint. CREDS:205–207 gives an unknown Codex account a Retry action before sign-in.
- **D-14, F-15, S-28, S-35–36.** Preserve the separate retry paths in the table, revision and scope checks for Codex results (PAGE:1633–1646), the three Check again destinations (PAGE:1721–1724), and the Save key shortcut directly to Credentials (PAGE:577). Keep stale drawer completions out of a reopened session (PAGE:1778–1785).
- **D-17, D-26–29.** Opening a role link closes the drawer (DRAWER:113). Account detail supports back, sign-in, cancel, sign-out, check, rename and remove, plus list add, stale retry and ambient check (accounts/accounts-tab.component.ts:117–187). Models supports retry, selection save, Default and Undo (connection-drawer/models-tiers-tab.component.ts:81–112,164–173). Advanced supports checked endpoint edits with a transient check key, help URL, pricing and confirmed deletion with a main-driver guard (ADV:105–109,145, advanced-tab.component.html:46–63). Include Home/End activation (NTABS:250–264), wrapping and tablist name (DRAWER:90–93).
- **K-06–11, D-31.** Preserve the form on same-ID refresh and reset pending confirmation on connection change (CREDS:509–519). The replace form and delete confirmation have independent conditions (CREDS:318–321,338,372). Document the combined order, setup failure guidance and Anthropic exception.
- **K-12–19, D-33.** Preserve unreadable Replace and Remove alongside Retry, draft clearing and retry disabling during edits, and failed save/removal focus back to input/confirmation (GKEY:43–45,98–103,137–139,163–174,200–220).
- **K-20–30, D-34–35.** Enter selects Save, visibility resets before confirmation, stale command or changed prompt triggers a recheck, and partial storage success clears the draft even if activation fails (CKEY:86,230–240,254–264,277–306). Preserve busy and blank-input guards, status versus alert announcements, and both native reveal buttons’ pressed state (CKEY:49–52,89–103, GKEY:74–81).
- **T rows.** setting-scope-row.component.spec.ts:288 asserts the precise “Credential: stored on this machine” text targeted by A1.

**Removals and decision ownership.** A-16 is covered where trusted art exists. A-20 is covered only to the extent that it duplicates information. “Subscription” alone does not convey CLI or ChatGPT. Keep Q-04 open and require the method to remain identifiable even when provenance changes. A6 merges duplicate billing copy and R-14 suppresses duplicate state text. Neither needs another removal if the billing account, state and recovery remain clear. No other intentional functional removal found. Treat suppressing unique payer or sign-in information as a new removal if pursued.

Across D-01–15 and the 13 rules in §12, no additional reserved user decision emerged beyond §13. D-02, D-04, D-07 and A-20 already have questions. D-05's fixed-order alternative in Q-06 would conflict with preserved focus order whenever a subscription leads. D-15 and the literal count rule conflict as described above. Keeping full names in hints is compatible with shortening the label itself. The remaining order, count, accessibility, fallback, wording, naming source, no-summary and no-new-load-RPC choices are implementation proposals or parity safeguards. No new license or asset approval follows from the audit.

## Request coverage

| User outcome | Requirements that cover it | Gap |
| --- | --- | --- |
| Say each thing once and use one term | R-12–16, Audit A | Conflicting missing-key rules, single-card and drawer repetition, omitted strings and literal command exceptions. |
| Correct logos through trusted existing system, report missing logos | R-02, R-08–11, §5.2 and Missing logos | Resolve Claude precedence. §5 lists Sakana, Requesty, Gemini and Kimi product gaps, but no AC carries unresolved marks and fallbacks into the final report. |
| One card per paired vendor, short labels, full standalone names and single cards | R-01–07, R-16–22, N-03–04 | Preserve active order and all opener paths. Q-01 covers the two non-pair vendors. |
| Cross-cutting constraints | R-17–26, N-01–13, §14 | Add the explicit force-push prohibition and distinguish source checks from later evidence. |
