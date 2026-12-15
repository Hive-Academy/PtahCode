## Verdict

REVISE

## Summary

The grouped cards and vendor marks solve the visual identity problem. Claude API goes from four “API key” labels to zero.
Four serious discrepancies prevent using this prototype as the architecture reference. They affect sign-in identity, blocked-route status, repair actions and sibling hints.
Accept fixed order within a pair under R-06 AC6. Preserve the existing order between groups.
The fixes follow approved requirements. No additional removal or user decision is needed.

## Outcome coverage

| User outcome | How the design meets it | Evidence | Gap |
| --- | --- | --- | --- |
| Say each thing once | Claude shows API, Pay-as-you-go, Used by 0, Needs key and Add key. The state and repair verb serve distinct purposes. The paired badge and repeated key-state subtitle are gone. | Compare screens/providers-cards-dark-1200-before.jpg with dark-1200-populated.png and light-1200-populated.png. See §5.1 M-03. | Blocked status repeats visibly. Trigger speech repeats the name and reason. Single-card and drawer examples still use superseded copy. |
| Correct brand logos | §4.1 uses ptah-provider-mark and existing art. Claude uses anthropic, Codex uses codex via openai-codex, Antigravity uses antigravity-google via antigravity-cli. Copilot and OpenRouter use their own marks. Moonshot is Kimi's approved vendor mark. No CA/CS collisions or borrowed marks. | Both populated 1200 captures, mark specimens, §§4.1, 8.2, 11 O-2. The baseline Lanes section already shows Codex and Antigravity. | Sakana/Fugu and Requesty lack art. Keep the clearly generic outline Bot and Server respectively and list both at completion. HTML demonstrates paths and glyphs, not Angular resolution. Reuse the group mark ID for both drawers even when filtered. |
| Group related connections | One named header and two separately actionable wells per vendor. A filtered group keeps its header. Single cards keep full names and badges. The drawer specimen says Claude (API). | §§3.3–3.6, 8.1, index.html:667–679, 1066–1106, dark-1200-filtered-one-subcard.png | The prototype swaps two groups. The other drawer titles and stand-alone surfaces are specified only. |

## Blocking findings

None.

## Serious findings

1. **M-07 drops the sign-in method.** §5.1 says C2 is empty, contradicting its own next paragraph, §9 A-17, L-11 and R-14 AC6. index.html:931, 998–1019 applies M-07 to both kinds, clears the head and hides usage. I measured three empty Subscription provenance lines. Claude shows only Subscription, Not available on this host and 3 connected. The other two reveal the method only through ineligible hints. README.md:88–97 mistakes the subscription label for the method. S-32 identifies API connections only. Either scope that fixture to APIs or retain the method alone on any unavailable Subscription. The approved matrix suppresses key facts and usage, not method. Test with hints absent and with timestamps.
2. **The blocked main route repeats its status and loses its spoken warning.** In both 1200 populated captures Claude says “Sign-in required” twice. The baseline puts it once on the Main agent line. §3.4 and §5.1 overlook the extra line when counting slots. index.html:1044–1058 always builds the status cluster and appends the same status again. triggerAria at 1021–1024 omits the blocked-main context required by F-04. Restore S-19 ownership of the label, retain the spine, warning icon, action and count, and include main-agent attention once in the trigger. Assert R-14 AC7 and F-04 together.
3. **M-13 offers an unsupported repair.** §5.1 lists both actions, but index.html:936–937, 972–1009 selects Sign in for every subscription. The rendered action labels include Antigravity, GitHub Copilot and Kimi Code. These provider sessions require Check again under G-02 and D-20. Model the session type independently of the label, demonstrate both branches including checked-on-open, and preserve the existing action handlers. The prototype cannot establish runtime gating.
4. **The sibling hint loses its unique fact and adds spurious keyboard stops.** §10 Q-08 promises unchanged structure. index.html:854–885, 1059–1064 renders a hint whenever the static object exists, even beside Needs key, an unreadable key or Antigravity Used by 0. Compare dark-1200-populated.png and dark-1200-m04-key-unreadable.png with the baseline. K-31's saved-key sentence is missing, leaving a repeat of the method. Retain full target names. Show the complete hint only with a readable saved sibling key, an eligible consumer and, for Codex, the required installed, idle ChatGPT home (G-19). Demonstrate one eligible case and remove the two ineligible default links.

## Moderate findings

1. **The spoken repetition is avoidable.** §5.4 and index.html:943–953, 1021–1024 announce Claude (API) and the missing-key reason twice in one button. R-14 excludes accessible names from its count, but this slows sequential navigation. Keep F-04's full prefix, status, useful consequence and action, for example “Claude (API): Needs key. Cannot run without one. Open connection details.” Preserve unique state details and avoid doubled punctuation in M-04. Separate controls need their own full names. “Add key for Claude (API)” and “Open Codex (API) connection” are appropriate.
2. **Examples conflict with the copy contract.** §8.1 adopts the approved terms, yet index.html:889–910 retains “CLI subscription” on singles beside CLI (P8/T10). Use “CLI sign-in” where the method adds information and suppress an identical fallback per AC5. The drawer at 671–674 says “No key saved” in its header despite M-03 D1 assigning no key state there. Leave the payer and use the designated body slot for the state.
3. **Group order and the Tab example diverge from parity.** §5.3 places an Open Codex link inside Claude. index.html:840–886 puts Codex before Antigravity in the default fixture. A-05 and the baseline put Antigravity second. Restore that sequence when Claude leads, then test a different active group and a filtered member. The catalog hint is a span at 658, so this specimen also cannot prove the leading F-01 button. Preserve it in the page. Q-06 changes only the order within a group.

## Minor findings

1. **400 px evidence is incomplete.** §6 and index.html:166–169, 618–632 stop at 560 in the controls. With the sidebar hidden and the shell temporarily constrained to 400 px, I measured a 370 px grid and 344 px sub-card with no horizontal overflow in the tested card faces. The narrow cluster occupies its own row, so subtracting the name column is unnecessary. Add a reproducible 400 px case with onboarding chrome and long usage text. The prototype lacks the claimed two-line clamp.
2. **Focus partially covers the spine.** §5.5, index.html:26, 310–340 and dark-1200-focus-visible.png. The 4 px spine and trigger start at the same x coordinate. The inset 2 px outline covers the outer half. I could still see orange along the straight edge, the warning dot and Needs key. Keep the ring and check both themes if moving it clear of the spine.
3. **Coverage and attribution are overstated.** README.md:118–139 calls the matrix complete and API-first user-requested. §5.1 and index.html:924–940 skip M-02, a local-server single, and offer no timestamp fixture. Add those specimens and identify L-5 as lane-proposed. The always-on examples after the grid use data-tabstop="skip" (675, 1136–1139), which only affects the overlay. Their native buttons remain reachable. Delimit the specimen sequence explicitly.

## Parity walk

Locations refer to prototype/index.html unless otherwise named. “Spec only” means the behavior is accounted for but cannot be verified in the HTML.

| Row | Present in design | Where | Note |
| --- | --- | --- | --- |
| A-15 | Yes, moved | 1079–1105, §3.5 | Vendor once above short labels. Singles retain full names. |
| A-16 | Approved replacement | §§4.1, 8.2, 1066–1068, 1100–1103 | Real art replaces initials where available. Generic stroke fallback otherwise. |
| A-17 | Partial | 984–1019, §5.1 | M-07 loses method. Source and timestamp precedence need examples. |
| A-18 | Partial | 1012–1019 | Counts and names visible. Unknown becomes zero via usedBy fallback. Preserve unknown as hidden. |
| A-19 | Spec only | §9, 370–378 | No overflow measurement or conditional title in HTML. |
| A-20 | Approved paired removal | 1051–1053, §9 | Singles retain badges. Method preservation fails in Serious 1. |
| A-21 | Yes | 850–852, 1051–1053 | Claude Subscription alone shows synthetic 3 connected. |
| A-22 | Yes, duplicate on blocked | 1030–1046, dark-1200-m04-key-unreadable.png | Dot or warning icon and label. See Serious 2. |
| A-23 | Partial | 984–1009, 1046–1050 | Retry and Replace key shown. M-13 gating fails. |
| A-24 | Partial | 1055–1058, §3.4 | Full-width line exists. Spine presence alone cannot determine route blocking. |
| A-25 | Partial | 1059–1064, §10 Q-08 | Saved-key premise absent and visibility unconditional. |
| A-26 | Accounted for | §9 | Inputs retained. Page does not bind scope today. |
| A-27 | Structural | 320–340, 1075–1078 | Whole-well button, separate actions. Opening Overview is specified only. |
| A-28 | Spec only | §§3.4, 9, 1070–1085 | No tooltip or title in the rendered card. Retain state, provenance and overflow usage. |
| A-29 | Yes | 386–397, 501 onward, both 560 and 800 captures | Cluster moves below provenance under 26 rem. |
| A-30 | Structural | 1070–1078, §9 | Host ID, inner state/test ID and trigger test ID stay separate. Slugified display names and matrix codes are mock values. Use actual connection IDs and states for focus restoration. |

**Keyboard walk.** At 1090–1106 the group div has role="group" and aria-labelledby pointing to the vendor paragraph, an aria-hidden mark, no activator and no tabindex. After the review toolbar, the prototype starts with Filter and Connect provider. The default grid has 19 buttons in DOM order. Claude has API trigger → Add key → Subscription trigger → Sign in. Codex then Antigravity each have API trigger → Add key → Subscription trigger → sibling link. Copilot has trigger → Check again, Kimi trigger only, Synthetic Lane trigger → Check again, OpenRouter trigger → Add key. When an action and hint coexist, the action precedes the hint. No header adds a stop. Scope would follow under F-02. The overlay excludes the later specimens.

**Q-06 and lane constraints.** Accept L-5 under R-06 AC6 and decisions.md Q-06. Stable positions help users find short labels after switching connections. A healthy active subscription previously reached first can now follow the API trigger and its repair action. A connected dot alone does not identify the selected route. The fixture cannot prove equivalence, and either comparator is testable. Keep active-group priority, document that tradeoff in A-05/F-01 and test both active kinds. No control disappears. The one-comparator reversal remains available.

L-1–4 and D-D keep hierarchy legible without extra controls. L-6 retains meaningful standalone targets. L-7–8 and L-13 preserve focus and selector boundaries. L-9–10 and L-12 fit the existing asset system. L-11's leading position is optional, method visibility is required. None requires a user choice. Avoid expanding §11 O-2 into global slug edits just for these headers. §12.1's projected component and exact spacing are implementation choices. Reuse the existing state logic and support both paired and single layouts without duplicating it.

**Style budget.** §12.2's under 0.5 KB estimate is credible for the new wrapper alone given surface inputs, utility classes and the existing container query. The claim that card styles necessarily shrink is unsupported. Singles still need a mark column (index.html:483–514), while paired cards use two columns. Allow for both narrow layouts and focus styling. Check compiled per-component CSS separately against 10 KB warning and 20 KB error in CI. Headroom is unknown. Prototype CSS includes unrelated controls and cannot measure that budget.

## Decisions for the user

none

## Rendered check

I opened screens/providers-cards-dark-1200-before.jpg and all 13 PNGs in prototype/screenshots/ at reduced scale. These cover dark and light populated 1200, 800 and 560, plus dark filtered, focus, loading, M-04, M-06, M-08 and Tab order. README.md:118–131 identifies the surviving background builder's HTML and recaptured images. I reviewed that file's CSS, markup and script.

I navigated to the local file:// prototype/index.html in Ptah's headless browser at 1320 × 920 and inspected default and forced-focus renders. I queried the DOM for all 16 selector options. Default, focus, M-01, M-03–06, M-08–13 led with CLI, ChatGPT, CLI in prototype order. API-only modes reuse M-01 for subscriptions. M-07 failed all three. Loading and API filtering have no grid subscription. I checked the 400 px shell in memory for default, M-04, M-07, M-10 and M-13 and restored the defaults.

I inspected DOM order and labels without a screen reader. I did not run the product, test real drawer behavior or focus return, render actual onboarding, or measure compiled styles.
