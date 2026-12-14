## Verdict

APPROVED

## Finding status

All ten original findings are closed. Nine were fixed and one Minor was accepted unchanged. I rendered the local prototype over `file://`, exercised the state selector and inspected the DOM. This review covers the design and fixtures only.

| Finding | Severity | Fixed (yes/partly/no) | Evidence you checked |
| --- | --- | --- | --- |
| 1. M-07 method loss | Serious | yes | §5.1 lines 269, 289–299 and A-17 agree. In `prototype/index.html:959,997,1205` Claude and Codex carry last-connected times. M-12t rendered both after the method. M-07 rendered three empty API lines and only CLI, CLI and ChatGPT sign-in on Subscriptions, with no usage, actions or hint buttons. |
| 2. Blocked main route | Serious | yes | `screens/cards-inventory-before.json:14–18` puts “Main agent · Needs attention ·” and “Sign-in required” in one status cell. `screens/providers-cards-dark-1200-before.jpg` shows no separate dot or label. At `index.html:1233–1246,1267–1285` C4 owns the label. The rendered cluster retains Sign in and 3 connected. F-04 reads “Claude (subscription): Sign-in required. Cannot run until you sign in. Main agent needs attention. Open connection details.” |
| 3. M-13 repair | Serious | yes | §5.1 lines 275–285 and `index.html:1215–1218` branch on session type. In M-13 Claude and Codex offered Sign in. Antigravity, GitHub Copilot, Kimi Code and Synthetic Lane showed “Sign-in checked on open” and Check again. |
| 4. Sibling hint | Serious | yes | §5.1 lines 312–320 preserves G-19. At `index.html:1142–1179,1286–1293` default, M-04, M-07 and busy-home yielded zero hint stops. M-13 withheld Antigravity at zero users and showed only “A Codex (API) key is saved. Codex (subscription) still uses your ChatGPT sign-in.” with “Open Codex (API)”. See fixture limitation below. |
| 5. Spoken repetition | Moderate | yes | §5.4 and `index.html:1233–1246` give the default trigger “Claude (API): Needs key. Cannot run without one. Open connection details.” M-04 has a single period after “saved key”. Separate actions retain full names. |
| 6. Copy examples | Moderate | yes | §8.1 and `index.html:763–775,1128–1132` match the live page. Three CLI singles show “Used by 0”. The drawer subtitle says “Pay-as-you-go”, with “Needs key” in D2 and “No key saved” in D3. |
| 7. Order and Tab example | Moderate | yes | `index.html:948–1005,1364–1368` and rendered groups match A-05, Claude → Antigravity → Codex. Active Codex leads without changing member order. §10 lines 676–682 limits Q-06 to members. §5.3 puts the hint in Codex. The tab overlay starts at the catalog button and skips headers. |
| 8. Onboarding floor | Minor | yes | §6 and `dark-400-onboarding-long-usage.png` match the 400 preset. I measured a 370 px grid, 344 px well and zero horizontal overflow in the wells. The two-line clamp retains all six names in the title. |
| 9. Focus overlap | Minor | no | Accepted as documented in §5.5. Both focus captures and computed styles show a 2 px inset outline on a 4 px spine. Two orange pixels, the dot and text remain visible. The coordinate detail below does not change that conclusion. |
| 10. Coverage and attribution | Minor | yes | `prototype/README.md:134–141,154` distinguishes the earlier gaps and marks L-5 lane-proposed. I saw Ollama in M-02, both timestamps in M-12t and the specimen boundary at `index.html:749–754`. |

## Specification agreement

Yes. `task-description.md:512` (§7 M-07) suppresses key-state text and usage and allows no action. Line 543 requires the paired method in every state. The method alone satisfies both. Line 544 also supports C4 as the sole visible status owner. I found no remaining conflict with approved requirements in the revised specification passages.

## Stale evidence

Only `prototype/screenshots/dark-1200-loading.png` is stale. Its four skeletons still demonstrate A-35. The same image omits the 400 control and specimen boundary, puts “No key saved” in the drawer header and repeats “Sign-in required” in the filtered specimen. I compared it with the live 1200 loading state. Recapture the whole viewport or crop to the skeletons. The other 16 captures match the revised states in the areas reviewed.

## Open items for the user

none

## Fresh contradictions from round 1

1. **Minor — capture currency.** `design-revision-round-1.md:89` and `prototype/README.md:123–126` treat the entire loading image as unaffected. Only the grid is unaffected. README line 105 also reports 1320 × 1200 for viewport captures. The replacement viewport files measure 1320 × 1000.
2. **Minor — fixture scope.** `index.html:1156–1166` uses a positive usage count as a proxy for an eligible consumer and tests the home only if present. In an isolated check with an M-01 sibling and one user, omitting the Codex home returned zero blockers. Busy, uninstalled and wrong-account homes each blocked correctly. The shipped Codex fixture always supplies a home and names Main agent. Keep §5.1 as the implementation rule and cover absent homes and system-only consumers in G-19 tests.
3. **Minor — focus coordinates.** `design-spec.md:449–454` places the ring at x = 2–4 px. The trigger and spine both began at x = 317.5 px in the rendered 1200 view. The inset outline occupies the outer 0–2 px relative to that edge, leaving the inner 2–4 px visible. No styling change is needed.
