**REVISE**

| Finding | Round 0 severity | Status | Lines checked in the frozen 1,426-line `implementation-plan.md` | Result |
| --- | --- | --- | --- | --- |
| 1. Card and Overview credentials | Serious | partly open | 143–144, 658–664, 695–697, 822–948, 1011–1030, 1065–1073, 1126–1129 | All 13 rows have four decisions. Rule O stops fall-through. A1 misses producers and B1 can repeat an absent key. |
| 2. Drawer tabs and consent | Serious | partly open | 651–657, 769–775, 831–844, 919–925, 949–1030, 1387–1389 | The consent branches and repair cases are explicit. The native subtitle still selects the wrong slots in some states. |
| 3. Required copy | Serious | closed | 1031–1037, 1047–1060, 1305–1306, 1332–1335, 1352–1354 | HINT, CONFIRM, ADV and `advanced-tab.component.html` are mandatory for CS-7a-1. T-09 and T-10 are mandatory impact checks. |
| 4. Method on hover | Serious | closed | 280–306, 603–622, 646–650, 676–685, 910–912 | An untimestamped CLI sub-card skips the duplicate source and modality. Its hover provenance is exactly “CLI sign-in” once. The conditional separator stays inside the clamped `used-by-segment` when a count is shown. |
| 5. Assertion preservation and reachability | Serious | partly open | 665–670, 777–788, 848–852, 1036–1046, 1065–1073, 1083, 1301–1305, 1340–1344 | The original avatar and reachability migrations are correct. A1 adds 20 test readers without an explicit migration for each. |
| 6. Test inventory | Serious | closed | 1065–1073, 1309, 1374–1395 | The tests phase owns the missing S, G, D, K, F and matrix cases, focus assertions, regressions and T-23 callers. See the new AC5 fixture issue below. |
| 7. Graph and readiness | Moderate | partly open | 158, 172, 569–572, 581–584, 1031–1046, 1065–1067, 1164–1166, 1251–1309 | CS-8 alone owns T-21. The plan distinguishes disjoint files from passing checks. The graph still permits early consumer checks. |
| 8. Outlet and mark types | Moderate | closed | 229–259, 346–352, 612–615, 699–725, 757–760, 769–775 | The producer and body are typed, the unchecked link is identified, both branches exercise 12 outputs and focus, and both mark inputs use narrowed aliases. |
| 9. Equality and fallback | Moderate | closed | 206–211, 323–344, 375–397, 432–435, 543–556, 566–589, 603–605, 665–674, 761–762 | Literal final-fallback comparison, custom collisions, own-property checks and table completeness are covered. |
| 10. References, fixtures and rollback | Minor | closed | 25, 42–49, 110, 123–125, 169, 213–228, 253, 357, 540–542, 1134–1143, 1383–1384 | Corrected decision attribution, caller scope, fixture boundaries, output count and partial rollback steps are recorded. |
| 11. Keyboard fixture | Moderate | closed | 744–754, 1218–1227 | Run 1 gets the hint from Codex and “Add key” from Gemini. Run 2 gets “Add key” from Codex and rejects both the hint element and its tab stop. |

Seven findings are closed. Escalate the remaining Serious issues in 1, 2 and 5 to the user before dispatch. Source references below use the plan’s file aliases.

### 1. Complete A1 and use the visible status for B1

CS-7-T covers M-01 through M-13 across C2, D1, D2 and D3. It distinguishes omission from continuing the generic chain. Returning the presenter's result directly whenever native state exists prevents a final `null` from reaching `CARD:648–655`'s later sources.

- **AS-7 requires resolution before dispatch.** Gemini is verified. Its four key states and branch order leave only a saved key for the default branch (`STATE:363–364,584–589,655–664`). Codex passes the literal `'—'` for `host-unsupported` (`STATE:797`). CS-7b-STATE should map this to `{key: 'hidden', hint: null, payer: false}` for M-07. A1 at 866–883 also misses the bare saved key during activation (`STATE:798–807`) and the separate `… · not active` producer (`STATE:916–925`). Map both to saved with the validated hint and payer false. Pin these branches alongside the missing-key check.
- **B1 at 922 contradicts M-03 at 1019.** With a missing key and signed-out Codex home, `STATE:907–914` returns `home-signed-out` with the **needs-key look**. That look supplies the visible status (`STATE:469–475,687–691`). B1 would add “No key saved” beneath “Needs key”. Have CS-7b-STATE expose whether the chosen look states absence and CS-7a-2 apply that fact only when that line is shown. Test this alongside a missing key with a status that actually omits absence.
- **AS-8 is safe to carry into decomposition with CS-7a-2.** B2 specifies the correct visible-status rule and an Overview fallback. The drawer passes raw status and check inputs (`DRAWER:107–111`). `OVERVIEW:49,93–111,321–332` shows why the raw kind alone is insufficient. A failed check can replace “Needs key”. Have CS-7a-2 decide from the effective status after overrides and test both outcomes. CS-7a-1 should allow omission at the currently required string input (`OVERVIEW:295–302`) before CS-7b-DRAWER returns `null`.

### 2. Match the subtitle to the state actually shown

C1 at 958–961 suppresses D1 only for the literal `key-inactive` among saved keys. `STATE:916–925` also selects `INACTIVE_KEY` for saved `home-signed-out` and `home-other-account`. Both would get “Key saved on this machine” despite M-09’s D1 omission. Carry the inactive fact from that producer and test all three variants, distinguishing the missing-key signed-out branch.

For M-04, C1 and B1 both omit unreadable text on Overview on the premise that the status supplies it. A failed route or check suppresses the native line (`OVERVIEW:321–332`). In that combination the cause disappears. Preserve the failure status and give the cause one visible owner when the native line is displaced. Add that case to the three-tab assertion at 1387. The M-10 branch itself correctly precedes the absence sentence and follows the read-error guards.

### 5. Preserve all 20 A1 assertions

The pure table at `DRAWER.spec:322–331`, including 325–330, stays intact. The rendered ZA checks at 225–226 migrate to the mark, with equivalent SO text and class checks on the no-art fixture. T-21 keeps the hint, moves the place to D1 and rejects a repeated place in D2.

The two-reader claim at 848–850 holds for production only. Lines 1065–1069 require equivalent assertions generally. Mapping each A1 row once does not preserve every original state case. Using the orchestrator’s supplied inventory, the handoff needs both migrations below.

- **CS-7b-STATE owns the type and T-02.** At `STATE.spec:340,365,434,502,515,528,703,719,730,762,778,802,816,832,847,862,918,930,943`, retain all 19 fixtures. Replace each string expectation in place with expected key, masked hint and payer facts and pin the corresponding C2 and D2 text or omission. Preserve any rejection, inactivity or external-account distinction in its assigned status or block.
- **CS-7b-DRAWER owns T-04, a different owner.** At `DRAWER.spec:148`, comparing DOM text to the new object cannot pass. Assert the fixture’s expected rendered D2 text or row absence independently. Assign this migration explicitly to the type-change lane after CS-6, or record a serialized handoff to the drawer owner with a joint completion check after CS-7a-2. Keep one writer per spec. No assertion should disappear.

### 7. Finish staging the type change

The corrected rationale, IP-1, onboarding owner and T-21 staging are clear. Lines 1256–1263 permit CS-7b-STATE to replace the string while CS-4 and CS-6 still exercise old consumers. They also omit CS-7b-CARD from the predecessors of CS-7b-PAGE despite “runs last” at 1286. Stage the type and both production readers together for verification. Defer affected card, drawer and page checks until their readers and assertion migrations are ready. Add the missing card dependency for final page checks.

### New defects introduced by the revision, by severity

- **Serious** — A1 omits Codex producer forms, and B1/C1 infer displayed facts from state names or assume a status remains visible. These produce duplicate or missing facts in the cases above (1 and 2).
- **Serious** — A1’s test impact is understated. The general T-02/T-04 rule leaves the 19 per-state expectations and one rendered assertion without an explicit conversion contract (5).
- **Moderate** — The revised graph permits verification against mismatched producer and consumer types (7).
- **Moderate** — At 1388 the combined D1 + D3 consent assertion is assigned solely to CKEY.spec. Its fixture mounts the block (`CKEY.spec:68–72`), while the drawer owns D1. Put the combined assertions in DRAWER.spec with the block rendered. Scope the pre-consent billing negative to current-account claims in the status block. The preserved save warning describes future billing (`CKEY:71–79,160–161`).
- **Moderate** — M-03 D3 at 1019 says “Add key” unconditionally. Contract D at 997–1001 preserves the Codex field’s “Save key” action (`CKEY:97–98`). Distinguish the card stop from the native drawer control in the case table.

No new Blocking defect. This review used the frozen plan, revision notes, supplied test inventory and focused source reads. No builds or tests ran.
