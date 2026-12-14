# Gate 2 architecture review · TASK_2026_2464_8bf0

**REVISE** · 2026-12-13 · Frozen `implementation-plan.md`, lines 1–962, initial revision (round 0). Completed revise rounds **0**.

| Role | Family and execution side |
| --- | --- |
| Architecture author | Claude, author CLI lane `f2417e89` |
| Independent reviewer of record | Codex, opposite CLI lane `5b2697e3-87b4-44ad-a58b-daecf900aeae` |
| Route | `2d25c190-970f-4e17-befb-dbc6f29cba00`, Gate 2 |

The group structure, fixed order, shared embed and local mark routing are feasible. **Hold batch assignment.** The plan still relies on a common credential string where the approved matrix requires different facts, loses hover provenance and leaves required edits and tests without owners. The most consequential citation problem is treating the existing provenance precedence as sufficient for M-01. The matrix forbids a word that the proposed source would supply.

References below use P for `implementation-plan.md`, R for `task-description.md`, V for `design-spec.md`, I for `parity-inventory.md` and J for `decisions.md`. Source aliases follow R:17–46 and P:78–127. All line references are to the reviewed worktree. The review used the stipulated settled facts without reopening them.

## Numbered findings and missing work

### 1. Serious — A single credential cannot implement C2 and D2

`implementation-plan.md:256–258,517,541–545,558–561,642–663` · `design-spec.md:133,263,650` · `task-description.md:170,497–502,506–516,539–540,552,704`.

V §3.4 and §9 A-17 retain source precedence, and §5.1 M-01 says generic “source / last-connected”. P retains the page bindings and changes “Key stored locally” under A1. **The generic M-01 source would say “Key saved on this machine” where M-01 C2 explicitly forbids “saved”.** The existing source wins even over a timestamp (`providers-settings.component.ts:541–544`, `provider-connection-card.component.ts:644–655`). D-16 gives the matrix control over placement. A1 supplies the term wherever that fact belongs.

Native cards have a second failure. `provider-connection-card.state.ts:422,659–664,744–751` produces one `credential: string`. CARD:648 and `overview-tab.component.ts:196–200` both print it. M-01 wants key hint plus payer on the card and masked hint only in Overview. M-05 needs a cause on the card, M-10/11 payer only. Deleting a string makes CARD's `||` chain fall through to LABELS:83,103 or the modality. This can reintroduce a forbidden or repeated fact.

**Revision needed.** Give CS-7b explicit ownership of distinct card and Overview presentations derived from the existing state, and CS-7a ownership of the corresponding consumers. Specify intentional omission separately from “try next source”. Preserve valid times and non-key provenance, suppress the generic saved sentence in C2, keep place in D1, and test actual counted text including the modality count and blocked-main owner. Include M-03/04/07, underlying M-08, M-06/09 hint only and M-10/11 with no extra state. No state-service change is needed.

### 2. Serious — The drawer requires tab and consent logic

`implementation-plan.md:615–625,640–669,928–931` · `design-spec.md:618–622` · `task-description.md:499–502,507–518,550–554`.

V's “never the key state” heading works for its M-03 example only. P delegates the whole matrix to a wording sweep. `connection-detail-drawer.component.ts:242–256,300–331` currently reduces native data to stored/unreadable/none, returns a truthy subtitle or falls back by kind, and makes no tab distinction there. Blank native text can become “No key stored”, and an absent ChatGPT account can fall back to OAuth. A simple replacement can report absence after a failed read, duplicate a state, or hide it on the only tab needing it.

* Define a D1 decision using the existing state and effective tab. For native M-04, Models & Tiers needs the unreadable statement. Overview and Credentials have body statements. Generic M-04 needs D1 on every tab with no authored restatement. M-02 keeps optional saved state in D1 and local controls. M-05 needs cause where absent, M-07 no key state, M-09/10/11 no duplicate. Keep each block's independent read result. M-12/13 use CLI name or reported account in D1, the method once in the appropriate D2/D3 slot, and intentional absence when appropriate.
* `codex-api-key-block.component.ts:35–47,104–110` branches on confirmed, saved, unreadable, then absence. Add the explicit M-10 pre-consent branch for an API-key home without a saved key, preserving read-error precedence. Give the neutral choice before consent, reserve the active-account and billing claims for M-11, and keep both sets of controls. Test before and after consent, no false absence, and all visible D1+D2 and D1+D3 combinations. Assign CS-7a the block, Overview and labels, CS-7b the drawer decisions, and include the one-sentence Gemini billing assertion.
* Keep status and repair routing independent. V:275–280,435 couples provider sessions to “Sign-in checked on open” and “Check again”. G-02 changes the **action** for unauthenticated provider sessions (CARD:675–679). STATE:126–127 still gives “Sign-in required”. Deferred is a different state (STATE:140–141,273–274). P:543's `unauthenticated` cases cannot prove both state labels. Test both unauthenticated action branches and deferred separately. Keep S-10/S-17 and the existing status table over those design examples.

### 3. Serious — Required copy changes are missing or conditional on an unrelated decision

`implementation-plan.md:655–660,889–891,908` · `task-description.md:42,137–146,187–195,218–220,260,530–532`.

The “complete” list omits `connection-drawer/advanced-tab.component.html` (ADVH:61–62,203,234–235 in R's A1 inventory). It also makes three files conditional on changing a key name. P1 and P4 apply independently and P10 is already settled. Leaving these paths optional fails R-13.

| Assign to CS-7a | Required change |
| --- | --- |
| ADVH above and `advanced-tab.component.ts:60,62` | Saved key terminology throughout. Retain “Delete” where the object is a connection. |
| `codex-connection-confirmation.ts:168,187,280` | Change deletes/deleted for a key to removes/removed. Keep the different home effects and RPC identifiers. |
| `sibling-key-hint.component.ts:30,92,106–110` and CKEY | P10 requires “OpenAI API key”. V:317–319's “A Codex (API) key” example substitutes a connection name for the key name. Keep full connection names in the sentence and link per Q-08. Check the article with the new key name. V:157–159 also risks suppressing the method in the hint because it already appears in C2. R:536 excludes that sentence from the counts. Keep both K-31's method and the independent C2 method. |

Include T-09/T-10 in the mandatory impact check, updating affected assertions in place. Q-03 still limits the wizard to the key-state term.

### 4. Serious — The method survives on the face but disappears from the tooltip

`implementation-plan.md:233–235,251–258,515–517,541–544,649–650` · `provider-connection-card.component.ts:227–265,581–586,659–669` · `parity-inventory.md:72–74,83`.

I A-28 and V:143,661 keep state copy, provenance and overflow usage on hover. AD-06 extracts the method from `subtitle()` and skips the fallback. `triggerTitle` still uses only `cardTitle()`, `subtitle()` and optional usage. An untimestamped CLI connection loses its existing method on hover. This is outside Q-04/Q-05/Q-07. Compose hover provenance from the method and remaining parts once, retain the overflow-only full names, and test the title with and without time/count/overflow. The clamped `used-by-segment` contains today's subtitle. Keep a separator from being stranded outside that box when text wraps or is absent.

**R-14 AC6 on the visible face passes by construction** for all three current subscription ids. The first span is outside both count and state branches. Retain it. P:543's null count alone also models incomplete usage and cannot establish host unavailability. S-32 currently comes only from native APIs (STATE:559,585,699–701,797 and PAGE:549–551). Add an explicit synthetic unavailable/no-usage fixture at the presentation boundary asserting method once, no key state, no usage, also with timestamps supplied. No new subscription RPC or production host state is called for.

### 5. Serious — A test would be removed and the reachability assertion would target the wrong slot

`implementation-plan.md:624–625,668–679,866` · `connection-detail-drawer.component.spec.ts:222–226,325–330` · `settings-reachability.table.ts:1603–1607`.

“CS” at :325 is an input/output row in the pure initials table alongside empty and Unicode cases. Replacing it with a mark check loses that assertion. Keep the table. Migrate the rendered ZA avatar assertions at :225–226 to the Z.AI mark and retain equivalent initials and styling checks on a no-art fixture. Add the paired drawer cases separately. Do likewise for CARD.spec:216.

T-21 requires moving the assertion. R:173 removes the parenthetical at OVERVIEW:211. Keep the masked hint assertion and check saved place on `connection-drawer-subtitle` (DRAWER:85), with no repeated place in `connection-credential-storage`. Update PAGE.spec:593 and OVERVIEW.spec:523 consistently. A wording-only change either fails or rewards duplication.

### 6. Serious — The tests handoff covers only part of the required inventory

`implementation-plan.md:455–463,481–487,537–550,592–609,622–625,893–931` · `task-description.md:441,572,582,622–625`.

The “tests” paragraph covers D-08, D-30, F-01, parts of G-19, R-15 AC4–5 and T-25. Add explicit owners for the following gaps before decomposition. The handoff needs concrete cases for previously untested behavior.

| Required coverage | Inventory evidence and proposed owner after structural and wording edits |
| --- | --- |
| S-35, S-46–49, F-15 | I:155,178–181,352. PAGE tests for activation-failed routing, scope change and timeout, all three check-again paths, Save/Add/Replace destinations and focus early returns versus scheduled focus. |
| G-08, G-18–20 | I:194,204–206. PAGE wizard connected ids (explicit R-18 AC1 exception), native block controls as well as negatives, full Codex home guard including missing, installed, busy, account and consumer type, and unknown-account retry. Keep Antigravity independent of Codex home. |
| D-08, D-17, D-30, D-33, D-35–37 | I:221,225–226,237,268,271,273. Keep the three neighboring opener assertions and Overview order. Add Used by states/links, both native focus sequences, retry routing and stale drawer session/write guards in PAGE, DRAWER, Overview and block specs. |
| K-07, K-11, K-35–37 | I:287,291–292,306,323. Credentials and both native block specs for validation identity, form clearing/preservation, combined guards, focus and announcements. |
| F-01, T-25 and R-25 AC3 | I:338,385. Keep the full two-group-plus-single order and unreadable negatives. Add a case table covering the eligible single ids, both drawers of every pair, the fallback on both surfaces and M-01–13 by applicable card, tab and consent state. Include R-14 AC2 as well as AC1. |

Include T-13/T-15 full-name regression runs even when unchanged (R-05 AC3), retain T-12 and the T-17/18 invariants, and name an owner to inspect **all** T-23 callers (I:386). P covers only part of that list. The new test phase must follow the **last** writer of each shared spec.

### 7. Moderate — Correct the graph rationale, ownership and readiness conditions

`implementation-plan.md:151,165,267,483–484,548–549,668–679,837–866` · `design-spec.md:829–836`.

**DC-4 is wrong.** Step 1 creates only the group and spec. Step 5 shares no file with step 1, including its CS-7b part. V never said wording was disjoint from steps 2–4. Keep the useful split for those actual conflicts.

| Work | File safety and dependency decision |
| --- | --- |
| CS-1, CS-2, CS-7a, CS-8 | Disjoint by §7.4 **if CS-8 alone owns T-21**. P:668 assigns updates to CS-7, P:679 calls T-21 CS-7 and P:866 gives harness files to CS-8. Remove that ambiguity before parallel dispatch. Explicitly assign the optional onboarding spec and the missing ADVH file. |
| CS-3 → CS-4 and CS-6 | After CS-2, CS-3 owns STATE and spec. CS-4 and CS-6 then have disjoint card/drawer writes and can overlap. CS-5 follows CS-1,2,4 and can overlap CS-6. |
| CS-7b | Serialize STATE, CARD, PAGE and DRAWER and each corresponding spec after its structural owner. A single sweep must wait for all four. If split, bind each subtask to its own file pair. No other lane may update the same spec concurrently. |
| Verification | CS-3's equality tests require both CS-7a LABELS and CS-7b STATE. CS-4's CLI text and deduplication cases need those terms too. PAGE/DRAWER integration and T-21 need the completed projections. Stage final assertions/checks after producers or integrate each wording edit with its structural owner. File independence alone does not imply independent passing checks. |

P:852–853 also needs a single integration point for the #1798 refresh before any overlapping card, key-block or copy edits, including CS-7a (context.md:37–39). Keep merge work with the coordinator and outside concurrent edits.

### 8. Moderate — The outlet typing guarantee is false and mark inputs need a narrowed value

`implementation-plan.md:218–226,503–512,564–584,616–618` · `provider-mark.component.ts:103`.

An unguarded `let-slot` on a bare template does not tie the two outlet context literals to `CardSlot`. The typed identity gives the body typed property access, but accepts an untyped incoming value. A misspelled producer field can compile and break a binding. Keep the one template. Type both producers, for example with a function returning `{ $implicit: CardSlot }` taking a connection and a nullable label, and bind its result. Use a template context guard if claiming end-to-end static checking. Exercise both branches, forwarding and focus. The mark input takes a string. A second call to a nullable signal need not narrow under strict templates. Use `@if (markId(); as id)` and bind `id` on both surfaces. Keep the coordinator template check.

### 9. Moderate — The literal equality and fallback contracts need tightening

`implementation-plan.md:194–196,268–281,312–317,351–352,480–487` · `decisions.md:20–21` · `task-description.md:344,419,475–476,542–543`.

* DC-2 and J:21 say exact equality. AD-08 adds trimming and case folding. Use literal equality with the final displayed badge for the **final fallback only**. Keep distinct sources and the CLI example. Add unequal-case and whitespace checks if those values can reach the comparison.
* `Object.hasOwn(PROVIDER_BRAND_SLUGS, id)` detects art by id. It does not establish that a custom entry owns that brand. The table includes aliases such as `claude`, `codex` and `openai` (brand-slugs.ts:78,81,101). PAGE:547 already knows `connection.custom`. Prove the custom namespace excludes these aliases or carry the custom classification into the card and drawer fallback decision and test a collision. The allowed source ranges establish no actual collision. Keep provider-specific exceptions out of the mark component. Guard the new record lookups against inherited properties so unknown ids actually return null.
* All six names currently parse. AD-02/10's future malformed-name fallback would put a paired card outside the group and bypass AD-06. Make table completeness a tested invariant, including the mark and method, and flag a failing invariant instead of describing a single paired card as conforming.

### 10. Minor — Correct references, fixture scope and rollback claims

`implementation-plan.md:20,37–42,105,118,162,207,223,291,458,731–732,929–931`.

* The current J snapshot reaches line 121. Q-01–05 are at J:111–115, Q-07 at :117. J records Q-02 as an evidence decision. Gate 1.7's precedent is :54–57, G-19 :64–67 and the immediate focus assertion :71–73. The old offsets may describe an earlier snapshot.
* PAGE:554,571–581 binds **12** outputs. CARD:736 can prefer `cliName()` in “Check again” even though this page does not bind it. Limit E-24's “every” to this caller and verify R-16 AC2 on that action. E-37's wizard :347,521 and consumer :223–229 are uses. The imports are :53 and :27 respectively. E-39's relevant auth/local flags agree. The full registry flags differ on `requiresProxy`.
* Replace PAIRS:40–45 by flattening, e.g. `.flat()`, retaining the group comparator. PAIRS.spec:43,58 assert order. :93 tests non-mutation and stays. PAGE.spec:2136–2141 stays as required. **:2146–2150 changes** to `[gemini-api, antigravity-cli, first]`. Keep :2153 filtering.
* Reversing AD-12 requires revisiting inline callers and the visible label contract. Reversing L-1 also affects trigger radius and tests. “Helper only” and “two input bindings” understate rollback impact.


### 11. Moderate — The cited keyboard example cannot be one fixture

`implementation-plan.md:605–607,809–815` · `design-spec.md:342–362` · `parity-inventory.md:205,338`.

CS-5 case 8 imports V §5.3's sequence. V:354 gives Codex API “Add key” while :358 lists the sibling link conditional on G-19. M-03 has no key. G-19 requires a readable saved key. The order of **eligible** stops is sound, but no one fixture can include both of those stops on that pair. Use a readable-key Codex fixture with the qualifying ChatGPT home and consumer for the hint, and put “Add key” on another pair or a second run. Assert no hint or tab stop with the missing key. Keep group headers inert and exercise scope-only variations at card level because the page does not bind scope.

## Correction decisions and AD-09 proof

| Correction | Decision | Independent check |
| --- | --- | --- |
| DC-1 | **Agree** with the orchestrator | D-04, Q-02, Q-07 and R-10 limit replacement to art. Keep initials in both places. Wizard:304–308 would pick Bot for both registry entries. Reject L-10. |
| DC-2 | **Agree** with the orchestrator | R:254,542 and J:21 retain “CLI sign-in” beside “CLI”. Correct AD-08's broader comparison as in finding 9. |
| DC-3 | **Confirm as a source estimate** | On CARD:123–187 the source is 1,818 ASCII bytes excluding boundary newlines, 1,558 after removing four common spaces. Applying the selector rename, explicit lead column, negative lines and extra sub-card rule in memory gives about **+146 bytes** with comparable indentation. P:519–530's small positive delta fits +0.3 KB. Single marks and initials both need the lead. CS-1 specifies no component CSS. The emitted budget and any additional layout fixes remain CI measurements. |
| DC-4 | **Reject** | V:829,834,836 is correct about 1 versus 5. Retain the scheduling split for 2–4 and resolve finding 7. |

**AD-09 passes on the three affected surfaces.** Resolve either member to its original PAIRS tuple, use its API id as the lookup key even if filtered out, then use the resulting mark id for the group and either drawer. This is the contract in P:275–286,442–443,459,473–475,571,616–618,631–638. The group item must use that lookup, never its first visible id.

| Members, in PAIRS:11–13 order | CS-1 header and both CS-6 drawers pass | Existing slug | CS-4 paired face |
| --- | --- | --- | --- |
| anthropic, claude-cli | anthropic | anthropic | No mark |
| gemini-api, antigravity-cli | antigravity-cli | antigravity-google | No mark |
| codex-api, openai-codex | openai-codex | codex | No mark |

R:369–373 and D-03 (R:691) supply the actual slugs. E-08 and MARK:112–129 confirm the lookup. Filtering to either member keeps the group. Neither raw API id lacking a row reaches a mark on this path. The ordinary single-card path only handles unpaired ids and the drawer uses the same pair resolver. Even a bad-label fallback must normalize through the resolver. The global `claude-cli → claude` remains intact. Do not conflate catalogue sharing with this presentation rule.

**No edit** to either allowlist, the exact-table spec, vendored art or manifest. E-10's art assertion proves every slug row has art. The converse for every possible art asset remains unproven. The second table remains a distinct route to “known”. Checked the six `Object.hasOwn` sites in `command-center-projection.source.ts:21`, `command-center-start.component.ts:254`, `command-node-detail.component.ts:153`, `command-overlay.component.ts:431`, `command-rail-header.component.ts:354` and `command-work-list.component.ts:233`. `scene/sprite-cache.ts:62` is a slug lookup. None changes input or table, so no seven-file behavior review is triggered. Scope P:327–329 to these new paths. Existing E-37 users such as the wizard and main-agent section pass their own selection or driver ids and are outside this guarantee.

## Design citation audit

Each row checks a relied-on design claim against the controlling text. Repeated plan references to the same claim share one row. The L rows also record the individual constraint decisions. “Partial” distinguishes a valid rule from an unsafe example or omitted condition. Design examples never authorize an additional removal.

| Design citation in V | Cited requirement or controlling evidence | What the design says | What the requirement says | Agree and effect on P |
| --- | --- | --- | --- | --- |
| §3.1 :72–78 | R-01/03/17, I A-15/22 | One outer card with inset member wells and independent spines | Pair is grouped, each connection keeps its state | Yes. Inset treatment is a design choice. |
| §3.2 :93–100 | N-07, A-29, R-23 AC3 | Smaller inner radius, aligned wells, 8 px gaps | Keep target sizes and narrow layout | Compatible. Verify actual spacing in both hosts. |
| §3.3 :106–121 | R-02 AC1–3, D-13, R-17 AC2 | Mark and vendor word, no summary | One mark, vendor only, no group status | Yes |
| §3.4 :131–132 | A-15/16, Q-07, R-03 | Brand in header, short visible member name | Art replaces initials where available, short name only here | Yes for the six paired ids |
| §3.4 :133 | A-17, R-14 AC3/6, D-16 | Existing credential/source/time precedence | Preserve provenance subject to matrix and method | Partial. Finding 1. |
| §3.4 :134 | A-18/19, R:253 | Usage unchanged | Retain usage and overflow, consolidate wording | Capability yes, literal no. CS-7 corrects. |
| §3.4 :135–136 | A-20/21, Q-04 | Remove paired modality only, retain connected count | Same boundary | Yes |
| §3.4 :137–139 | A-22–24, S-19, R-14 AC7 | Per-card status, repair and blocked line | Blocked line owns the one visible label | Yes with §5.1 |
| §3.4 :140–142 | A-25–27/30, G-19, F-02 | Conditional hint, optional scope, whole trigger | Keep actions, conditions, order and selectors | Yes |
| §3.4 :143–148 | A-28/29, N-06 | Preserve tooltip, reclaim 32 + 8 px in paired face | Preserve information and narrow layout | Yes in design. P drops hover method, finding 4. |
| §3.4 :156 C4 | A-24, S-19, R-14 AC7 | Move blocked label to its own line | One visible owner | Yes |
| §3.4 :157–164 C5 | A-25, K-31/34, D-15, R:536 | Keep hint and method but forbid repeating C2 in C5 | The mandatory hint sentence is expressly excluded from the face count. Link opens Credentials without writing | **No** if applied to that sentence. Finding 3. |
| §3.5 :169–176 | R-04, R-08 AC1/7, R-10, Q-01/07 | Full single card with lead and badge | Eligible singles stay single, art where available | Yes with DC-1. Lead stays. |
| §3.6 :181–184 | A-01/31–37, R-06/07 | Same grid and page chrome | Retain count of connections, filter, loading and actions | Yes |
| §4 :190–207 | N-05/07/08, R-22 AC3 | Existing tokens and controls, 32 px mark box and hidden art | Preserve floors and neutral label color, hide decorative mark | Compatible. Target hit area needs measurement. |
| §4.1 :211–223 | R-08 AC1–6, R-09, R:369–373 | Existing marks, Claude exception, API partners use vendor art | Same slug on header and both drawers regardless of filter | Yes via AD-09 |
| §4.1 :224–239 | D-04, Q-02/07, R-10/11 | Bot, Server or route glyph instead of tile | Keep initials without art, including custom entries | **No. DC-1 corrects.** |
| §4.2 :245–249 | N-05, R-24 AC2 | Provider mark avoids full brand dictionary | No eager BRAND_MARKS | Yes |
| §5.1 :263 M-01 | R:506, S-07/08/22–26 | Generic source or time, native key and payer, neutral “Active” | No “saved” on face. Active for main agent has primary spine | Partial. Finding 1. Preserve STATE:501–506. |
| §5.1 :264 M-02 | R:507, D-23 | Local server, optional-key fact in D1 | D1 owns optional saved state, keep local controls | Yes subject to unreadable branch |
| §5.1 :265 M-03 | R:508, R-12 AC2 | Needs key, no C2 key state, Add key | Same, absence limited to allowed drawer slots | Yes |
| §5.1 :266 M-04 | R:509, S-20/30, G-18 | Warning icon, Retry, warning tone | Native has neutral tone, warning icon and no dot | Partial. Keep STATE:542–549. |
| §5.1 :267 M-05 | R:510, S-31 | Cause, Retry, warning treatment | Neutral, muted dot, no spine, cause in C2 | Partial. Keep STATE:550–557. |
| §5.1 :268 M-06 | R:511, S-10/27 | Rejected once, hint and Replace key | Same | Yes |
| §5.1 :269,295–298 M-07 | R:512,543, S-32 | Method alone on Subscription, no usage, API line empty | Suppress key state and usage. Method remains. Other non-key facts are not categorically banned | Yes on AC6. Do not generalize emptiness. |
| §5.1 :270 M-08 | R:513, S-14/23 | Checking with underlying key state | Same, no action | Yes |
| §5.1 :271 M-09 | R:514, S-33 | Inactive, hint, Activate key, warning | Right copy but neutral with muted dot | Partial. Keep STATE:730–737. |
| §5.1 :272 M-10 | R:515,554, S-36 | External active state once, payer, Save key | Same face, neutral choice before consent in D3 | Yes for face only. Finding 2. |
| §5.1 :273 M-11 | R:516,554, S-37 | Using active account, payer | Confirmed state permits A9-4 only here | Yes for confirmed example. Keep active driver precedence. |
| §5.1 :274,289–294 M-12 | R:517,543 | Method leads even before time | Method visible every state, no method in D1 | Yes |
| §5.1 :275–284 M-13 | R:518, S-10/17, G-02/04, D-20 | Session type fixes both status and action | State fixes label, session guard changes unauthenticated action | **No.** P:543 needs separate state coverage. |
| §5.1 :300–311 | S-19, R-14 AC7, R:502, N-08 | Blocked line owns label, failed read never implies absence | Same | Yes |
| §5.1 :312–320 | G-19, K-31, P10, R:260 | All guards, “A Codex (API) key” example | Saved readable sibling, eligible consumer, Codex home guard, OpenAI API key | Guards yes, key noun no. Finding 3. |
| §5.2 :326–333 | D-06, R-06 AC4–5, A-33/35 | One match keeps header, zero hides it, skeleton while loading | Same, preserve error and empty states | Yes |
| §5.3 :337–365 | R-21 AC1–4, F-01/02, G-19 | Inert header, trigger before action and conditional hint | Same eligible order, guard each link | Conditional order yes. Finding 11. |
| §5.3 :375–384 | R-22, A-30, F-04/06/14 | Named group, hidden mark, existing selector owners | Same. No prescribed literal id | Yes. Unique instance ids are appropriate. |
| §5.4 :390–403 | D-10, R-05/16, F-04/05 | Full trigger and action names | Full name remains accessible, only face shortened | Yes. Verify Check again. |
| §5.4 :406–435 | R-16, S-19, G-02 | Four parts, no repeats, preserve consequence | Full prefix and accurate state/terms | Shape compatible. Provider-session example subject to finding 2. |
| §5.5 :441–456 | N-07, A-27, F-02 | Inset 2 px focus, existing hover, inert padding | Preserve focus and trigger | Yes |
| §6 :475–503 | N-06, A-29, R-23 AC3 | Narrow wells remain stacked, 344 px at 400 px example | No cuts or horizontal scroll in actual embed | Compatible. P:749's 376 px uses a different starting width. |
| §7.1–7.3 :524–588 | N-07/08 | Preserve neutral status text, 12 px floor, 32 px targets, 2 px focus | Same | Rule yes. A utility class alone does not establish hit area. |
| §8.1 :598–599 | R-02/03 | Vendor word, API or Subscription | Same | Yes |
| §8.1 :600–602 | T1/4/7, P5/6/14, R-12 | “No key saved” everywhere, Needs key, Add key | Only the designated M-03 slots may say absence | Term yes, blanket placement no |
| §8.1 :603–609 | T10/15, P8, R-05, R-14 AC6 | Method, one payer, full stand-alone names | Same terms in matrix-authorized slots | Yes with matrix precedence |
| §8.1 :611–616 | R-14 AC5, A4 R:254 | Drops CLI sign-in beside CLI | A fact-adding fallback stays | **No. DC-2 corrects the example.** |
| §8.1 :618–624 | M-03 D1, R-15 AC3–4 | Payer, never key state | M-03 yes. M-01/02/04/05/06 have D1 obligations | **No as a general rule.** Finding 2. |
| §8.2 :627–634 | R-09, R-10 AC1/3 | Existing art, report gaps, glyph fallback | Freeze art and report gaps with initials | Partial. DC-1 applies. |
| §9 :648–649 A-15/16 | Q-07, D-04 | Short labels, no initials | Short paired labels, preserve no-art initials | Partial. DC-1 applies. |
| §9 :650 A-17 | R-14 AC3/6, A-17 | Same precedence plus method every state | Matrix-specific provenance and method | Partial. Findings 1 and 4. |
| §9 :651–652 A-18/19 | A4 R:253, A-18/19 | “Used for” unchanged, overflow retained | Single “Used by {n}: {names}”, full overflow | Wording no. P:649–650 correctly changes it. |
| §9 :653–657 A-20–24 | Q-04, S-19, R-17 | Paired badge goes, count, status, action and blocked owner stay | Same | Yes |
| §9 :658–660 A-25–27 | G-19, Q-08, F-02 | Guard hint, preserve scope and trigger | Same | Yes |
| §9 :661 A-28 | I:83 | Tooltip content unchanged | Keep state, provenance and overflow | Yes in design. P must restore provenance. |
| §9 :662–663 A-29/30 | R-22 AC4, F-14 | Narrow layout, host and inner selector ownership stay | Same | Yes |
| §10 Q-06 :671–708 | R-06 AC6, I A-05, J:116 | Stable member positions and deterministic tab order, active group leads | Exception allowed with reason and keyboard effect | Yes. Both supplied. |
| §10 Q-08 :715–736 | D-15, K-31, R-05, R:536 | Full connection and link names | Hint excluded from face count, names stay full | Yes. Does not exempt P10. |
| §10 D-A :744 | R-17 AC2, R-21 AC3 | No group activator | No group stop or status | Yes |
| §10 D-B :752 | R-22 AC2, F-14 | Named group without list semantics | Vendor name, existing grid semantics | Yes |
| §10 D-C :759–767 | R-08 AC2/4/6, D-12 | Subscription mark id except Claude | Slugs per R:369–373, Claude uses anthropic | Yes |
| §10 D-D :769 | R-23 AC3 | No indentation | Fit narrow embed | Compatible |
| §11 O-2 :781 | R-08 AC3/6, R-09 | Asks whether API rows are needed elsewhere | Existing entries retained, both drawers use vendor | Close with AD-09. No rows needed. |
| §12.1 :792–803 | R-03/05/16, N-03 | Presentational component and short display input only | Full source names stay elsewhere | Yes |
| §12.2 :805–819 | R-24 AC1, N-02 | Small utility-based group, flex suggestion | Respect style budgets | Yes. AD-13 grid avoids self-start width issue. |
| §12.2 :819–822 | A-16, §3.5, R-08/10 | Lead rules disappear, card CSS shrinks | Singles retain mark or tile | **No. DC-3 supported.** |
| §12.2 :823–825 | R-24 AC2, N-05 | Provider subset only | Keep full brand dictionary out | Yes |
| §12.3 :829–836 | File dependency evidence | Steps 1 and 5 disjoint | Group creation and wording have different files | **Yes. DC-4 rejected.** |
| §12.4 :840–847 | R-06/08/14/16/21/25 | Focus, filter, Claude mark, method and full names | These plus every inventory gap | Yes as a subset. Finding 6. |
| L-1 :858 | R-01, A-22 | Inset and faint | Preserve individual state | Accept |
| L-2 :859 | D-D, N-06 | No indent | Fit embed | Accept |
| L-3 :860 | §3.2, N-06 | 8 px gap only | No required divider | Accept |
| L-4 :861 | D-13, R-17 | No group chip, count or status | Group owns no status | Accept |
| L-5 :862 | Q-06, R-06 AC6 | Fixed API first | Reasoned exception allowed | Accept |
| L-6 :863 | Q-08, D-15 | Full sibling names | Same | Accept |
| L-7 :864 | D-A, R-21 | Inert wrapper | No stop | Accept |
| L-8 :865 | D-B, R-22 | Named group | Vendor accessible name | Accept |
| L-9 :866 | D-C, D-12 | Claude exception, other subscription ids | Exact three vendor slugs | Accept |
| L-10 :867 | D-04, Q-07 | Generic glyphs, no tile | Initials without art | **Reject** |
| L-11 :868 | R-14 AC6, K-13 | Method first always | Identifiable in every state | Accept |
| L-12 :869 | R-08 AC6, R-24 AC2 | Provider mark only for brand art | Same | Accept |
| L-13 :870 | A-30, F-14, R-22 AC4 | New group id, existing selectors stay | Preserve existing owners | Accept |

## Requirement-to-section trace and parity deltas

| Requirement | Plan sections | Gate assessment |
| --- | --- | --- |
| R-01 | AD-01/02/04, CS-1/2/5, §5.1 | Three exact groups in normal input. Harden the out-of-group failure path. |
| R-02 | AD-07/09/10, CS-1/5 | Vendor only, one stable mark. |
| R-03 | AD-05/10, CS-4/5 | Visible name only is shortened. |
| R-04 | AD-02/05, CS-5 | Singles stay eligible and ungrouped. Exercise Q-01's four ids explicitly. |
| R-05 | AD-10/12, CS-5/6, §7.5 | Preserve full names including hints. Add T-13/T-15 to the regression plan. |
| R-06 | AD-02/03, CS-2/5 | Filter first, group by tuple, no invented partner. Update active-pair fixture. |
| R-07 | CS-5, §5.1 | Counts original connections, including unreadable configured entries. |
| R-08 | AD-07/09, CS-1–6 and mark summary | Routing valid. Expand per-id tests. |
| R-09 | AD-09, §§5.3,7.5 | Art and manifest freeze, no new SVG. |
| R-10 | AD-07, §§7.5,7.7 | Keep initials. Enforce custom rule and report Sakana, Requesty, Gemini and Kimi gaps. |
| R-11 | CS-3/4/6 | Same resolver both places. Keep initials tests. |
| R-12 | CS-7, §7.5 | Absence only where allowed. Findings 1–2. |
| R-13 | CS-7/8 | P1–14, A1–7/A9, identifiers unchanged. Findings 3 and 5. |
| R-14 | AD-05/06/08, CS-4/7 | AC4/6/7 structurally covered. Fix counts, slot selection and literal AC5. |
| R-15 | CS-7, §7.5 | Missing D1–D3 ownership, status evidence, billing and consent contracts. Finding 2. |
| R-16 | AD-05/12, CS-7, §6.3 | Full prefixes survive. Preserve unique consequences and full action names. |
| R-17 | §1.4, CS-1/4/7 | Keep S-01–49 over conflicting tones or examples. Add route tests. |
| R-18 | §1.4, CS-5, §7.5 | Eligibility and gating retained. Add G assertions. |
| R-19 | CS-5/6, §§6.4,7.5 | Drawer entry and recorded opener retained. Complete D and S routing tests. |
| R-20 | §§5.2–3, CS-7, §7.5 | RPC and key controls stay. Complete K guards with synthetic fixtures only. |
| R-21 | AD-03, CS-1/4/5, §6.4 | DOM order appropriate with eligible controls. Finding 11. |
| R-22 | AD-11, CS-1/4/5, §§5.6,6.3 | Named inert group, hidden marks, selector ownership and attributes retained. |
| R-23 | §5.5, CS-8, §7.7 | Both hosts covered. Real Electron captures remain due. |
| R-24 | §§1.3,6.1–2,7.7 | Budget assumptions plausible. Record comparable CI before/after numbers and run links. |
| R-25 | CS seams, §§7.5–7 | Missing/full-equivalence tests in findings 5–7. Later CI required. |
| R-26 | §§5.3,7.6 | Keep real secrets out of every brief and fixture, list reads per lane, coordinator checks paths. |

**Removal boundary.** Accept only Q-04 (A-20 paired badges), Q-07 (A-16 initials displaced where art exists) and Q-05 (Codex header use of existing Codex brand art). Q-05 authorizes that specific art use. No other capability deletion is accepted. Q-06 is a documented order exception, Q-08 retains full sibling names, and Q-01–03 retain singles, non-brand identity and the limited copy scope. Retain the connected count, overflow, focus, hint, scope, all status/action paths, key controls, all drawer routes and the full T assertions with equivalent checks. Findings 4–5 prevent unintended losses.

## Architecture and project constraint decisions

| Decision | Disposition |
| --- | --- |
| AD-01 | Accept projection, standalone OnPush, inert shell, no outputs. |
| AD-02 | Accept post-filter grouping and stable keys. Reject a freestanding paired fallback as a valid end state. |
| AD-03 | Accept active group first, fixed API before Subscription, retain flattening. |
| AD-04 | Accept one outlet. Reject the identity method's claimed producer guarantee. |
| AD-05 | Accept nullable sub-card input and existing full name for all other purposes. |
| AD-06 | Accept first, unconditional method. Require matching hover provenance and no duplicate. |
| AD-07 | Accept local pair normalization and initials. Require the custom-entry invariant. |
| AD-08 | Accept exact equality. Reject case folding and trimming. |
| AD-09 | Accept no new rows and no downstream table work on the reviewed path. |
| AD-10 | Accept parsing six frozen names with exhaustive invariant tests. |
| AD-11 | Accept per-instance labelled group and no list role. |
| AD-12 | Accept escaped anchored full trigger name for shared helper and inline callers. |
| AD-13 | Accept one-column grid and existing spacing utilities. |
| N-01, N-06 | Accept Electron first and the narrow onboarding requirement individually. |
| N-02, N-05 | Accept both budgets and provider-only art boundary. No claim of measured headroom. |
| N-03, N-04 | Accept shared name freeze and all behavioral parity constraints. |
| N-07, N-08 | Accept 12 px text, 32 px controls, 2 px focus, neutral status text and existing color roles. |
| N-09, N-10 | Accept focused sequential lane checks and prohibition on local targets. |
| N-11, N-12, N-13 | Accept CLI compatibility, no real home paths, and no new page-load RPC individually. |

## Feasibility, assumptions and second host

**The onboarding path is real and covered.** `ready-settings-step.page.ts:14–18,165–166` imports through `@ptah-extension/chat/settings-embed` (settings-embed.ts:16) and passes `requestedDrawer` into the same deferred page as `settings.component.html:71–76`. CS-5 changes the common grid. No extra flag, export or alternate layout is needed. Keep deep links and the existing opener behavior. CS-8 includes onboarding-ready-visual.e2e.spec.ts:484–487. The shell spec cannot prove inner layout.

| P §2.2 assumption | What can be resolved at Gate 2 | Judgment |
| --- | --- | --- |
| AS-1, P:133 | Settings:71–76 describes the common parent boundary. The agents routing matrix has a nested defer (agents-routing-settings.component.ts:106–108) and lane-row-identity.component.ts:145 uses the mark. PAGE:234–236,719–721,776–778 also has deferred children. | **Partly legitimate.** Static imports were checkable. Only emitted chunk placement and actual initial delta need CI. Avoid guaranteeing a particular shared or drawer chunk in P:60,621,790–794. Deferred templates alone do not establish that. |
| AS-2, P:134 | At 16 px/rem a 27 rem track is 432 px. Subtracting 24 px padding and 2 px border gives 406 px, below CARD:173–187's 25.999 rem threshold. V:486–501 starts a 400 px shell at 370 px grid, 344 px well, 318 px design content. P:748–751's 376 px ignores chrome and borders. CARD:123–125 also overrides compact padding to space-2, unlike the design's 12 px example. | **Static answer available.** Narrow mode follows at those dimensions. There is no paired modality badge to move. Only actual fit, focus, hit area, text clipping and scroll require authorized Electron review. |
| AS-3, P:135 | These are local references. T-01–08,11,14,16,19–22,24 include concrete examples checked below. T-09 explicitly lacks spec offsets, T-23 is a caller list, T-25 asks for new tests. | **Unjustified as a blanket assumption.** Current locations and whether assertions are relevant can be checked now. Findings 5–6 and 10 distinguish them. Recheck touched offsets after integration. |
| AS-4, P:136 | Harness `tsconfig.lib.json:8–13` excludes specs, `tsconfig.spec.json:8–12` includes them. Electron e2e has `tsconfig.json` and `tsconfig.spec.json:9–17` includes specs, support, docs and visual parity but does not list design-preview. | **Unjustified.** Replace P:942's placeholder with both harness configs for their respective changed files. P:943 lint alone does not type-check the shot. |
| AS-5, P:137 | `settings-visual.e2e.spec.ts:50–83` has Claude subscription at zero-based index 3. Entries 4 onward are Z.AI and sovereign custom rows. | **True and directly verifiable.** Keep both loop migrations for consistency. |
| Additional AS-6, P:757 | Onboarding project.json:2 names `@ptah-extension/onboarding`. ready-settings-step.page.spec.ts:43,153,194 works at the page stub boundary. | **True and directly verifiable.** No flat selector change indicated in that spec. |

**Contract checks and source record.** In addition to the citations in the findings and AD-09, the following are the inspected source anchors. Proposed component, helpers, inputs and ids in CS-1–6 are additions. No existing implementation is implied for them.

* E-01–05. PAIRS:10–18,25–46, provider-connection-options.ts:2,18, claude-connection-ids.ts:11–21 and connection-display-names.ts:4–17 support the three tuples, membership, active-group order, catalogue aliases and full names. PAGE:1084–1097,1394–1401 orders then filters names and ids. The view can group without a new service read.
* E-06–15,46. MARK:66–129 has string providerId, fallback Bot, sm/md, hidden provider-mark-box and provider-mark-svg. The native brand-slugs barrel:1–19 and native/index.ts:45 expose the slug table. Surface-card.component.ts:87,99–127,137–161,193–195,226–227 supports surface-card, surface-card-activator, surface-card-spine, variant/border data attributes, conditional activator and inert click. Card.types.ts:16,29,35–46 supports inset, faint, neutral and compact. ptah-tokens.css:423 and ptah-card.css:34 supply and consume the 0.5 rem radius.
* E-16–30. CARD:121–188,190–265,270–404,442–506,535–551,631–669,690–752 supports the existing face, trigger, avatar, provider-name, card-subtitle, usage segment/count/names, status badge/copy, unreadable/retry, connected accounts, modality, blocked and scope selectors listed at P:495–501. Action ids are `btn-activate-key`, `btn-save-key`, `btn-add-key`, `btn-replace-key`, `btn-sign-in`, `btn-retry`, `btn-check-again`, `btn-setup`, `btn-check-connection`. STATE:50,125,315–335,559 and LABELS:71–108,113–124 match the old terms, native cases and four-id helper. LABELS has no Claude entry. Keep the existing initials and tone functions.
* E-31–40. PAGE:191–208,533–584,1084–1104,1394–1401,1614–1622 and DRAWER:77–85,170,244–257,293–317 support the wide grid, count, descendant trigger query, nullable connection, title and avatar. E-35–39 are qualified above. Existing main-agent-section.component.ts:81, wizard:304–308,347,521, consumer assignments:223–229 and the two registry entries do not justify new glyphs. P:763–765's six new ids have distinct roles. The mark inventory already anticipates `card-mark`.
* E-41–43. settings-drawer.reach.ts:83–85,114 exports the visible-text helper. Settings-visual:1205–1209,1238–1242 and onboarding:484–487 need migration. Settings-providers:45–47,68,96 keeps full title and RPC intent. “Delete key” at :96 is a test title. The shot:89–90,129–146 looks in cards only. Add separate group reads scoped to the header, and restrict the face lookup to the intended mark so an unrelated SVG cannot count. The suffix defaults to after (:13,180). Workspace-settings.shot.ts:49, providers.shot.ts:8–10, providers.flow.ts:13–15 and video-fixtures.ts:83 still target a custom single or first card.
* E-44–45. The chat, core, UI, harness and Electron e2e project names at P:125 match their project.json files. The chat, core and onboarding Jest configurations and the chat/core lib and spec configs exist. package.json:77 has `@angular/core ~22.2.7`. Coordinator-only template and CI checks remain separate from TypeScript. The renderer budget values in P:59–60 are accepted as supplied.
* Spec evidence includes CARD.spec:151–152,205,216,250,502,803,930,945,1011,1036,1121, STATE.spec:81,198–199,220,350,502,642,692,715,847, PAGE.spec:593,640,677,1759,2008,2136–2153, DRAWER.spec:102,146,153,222–226,277,298,325–330, Overview.spec:230,523,765, Credentials.spec:141,161,209,232,378,619, Gemini.spec:81,110,156,171, Codex.spec:110,129,151,176,217, wizard.spec:573,906, wizard.stored-key.spec:149,160, scope.spec:288 and LABELS.spec:12,93. T-01's CLI example must change to “CLI sign-in · Used by 0”, retaining the method. T-23's remaining callers and off-list specs still require checks.

## Unresolved items and verdict

**REVISE before batch.** Correct the plan and re-review the same gate. No unresolved scope, removal, security, privacy, licensing or public-compatibility choice needs a parent ruling. Existing requirements decide these findings. No approval inferred from silence.

The implementation, focused test results, rendered Electron widths/themes and onboarding capture, updated authorized visual baselines, same-configuration CI size comparison and final missing-logo report remain later-phase evidence. This was a static review. No application, build, test, package, Nx or verification target was run. No real key or token file was accessed.

Review inputs were the frozen plan, context.md, decisions.md, targeted grep results from R, V and I, and the cited source, spec and configuration files. Workspace lane instructions and the angular-developer, angular-frontend-patterns and ui-ux-designer skills were available to this reviewer. The missing-skill note at P:827–828 pertains to the author's session. No frozen artifact, prototype, screenshot set or other review was edited.
