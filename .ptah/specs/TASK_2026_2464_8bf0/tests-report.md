# Providers tests phase

## Pre-edit coverage audit

Line references in this table refer to the specs before this phase. PAGE, CARD, STATE and DRAWER are the Providers page, card, card state and detail drawer specs. OVERVIEW, CREDS, GKEY and CKEY are the Overview, Credentials, Gemini key and Codex key specs.

| Required case | Spec | Pre-edit coverage |
| --- | --- | --- |
| F-01 two groups and a single in complete tab order, including conditional controls and no focusable group header | PAGE | Present at 2244–2303 in both saved and missing Codex key states. Conditional header controls need distinct page states. |
| R-25 AC3 eligible single-provider mark and initials routing | CARD, PAGE | Present for a built-in mark, Kimi CLI and three initials cases at CARD 222, 273 and 291 and a custom id collision at PAGE 2133. Missing an eligible-id case table. |
| R-25 AC3 paired marks on both drawer sides | DRAWER | Present for both Claude drawers at 255 and for Codex API and Gemini API at 267. Missing Codex and Antigravity subscription drawers. |
| R-25 AC3 initials on card and drawer | CARD, DRAWER | Present at CARD 273 and DRAWER 277, with drawer initials utility cases at 393. |
| R-14 AC1 and AC2 counted face wording | CARD | Partial coverage in vendor sub-card cases at 1198–1354. Missing a count that includes the full authored face on both modalities. |
| M-01 saved and M-02 local optional key | CARD, DRAWER | Present for generic card provenance at CARD 210 and local card at CARD 521. Missing explicit once-per-tab saved optional key and combined Codex saved Credentials coverage. |
| M-03 missing, M-04 unreadable and M-05 unavailable | CARD, DRAWER, OVERVIEW, CREDS, CKEY, GKEY | Present for card controls/provenance at CARD 561, 846, 1120 and 1163, generic drawer at DRAWER 353 and 365, and native Overview at OVERVIEW 789–825. Missing three-tab native assertions and the combined Codex missing-key state. |
| T-25 unreadable negatives beside each positive read | CARD, DRAWER, CREDS, GKEY, CKEY | Present in CARD 846, DRAWER 365, CREDS 148 and GKEY 204 for at least one absence phrase. Missing uniform checks for prohibited absence wording and actions across all requested surfaces. CKEY 187 preserves recovery controls. |
| M-06 rejected and M-07 unsupported host | CARD, DRAWER, OVERVIEW, STATE | Card action table at CARD 561, masked hint and Replace at STATE 531–540 and 905–925, and credential rejection at OVERVIEW 255 and DRAWER 184–201. Missing the combined drawer subtitle and native Credentials assertions. |
| M-08 checking | CARD, DRAWER, OVERVIEW | Present for suppressed card actions at CARD 645 and check progress at OVERVIEW 334–360 and PAGE 443. Missing face and drawer assertions for both underlying key states. |
| M-09 inactive (three variants), M-10 pre-consent, M-11 confirmed, both home-missing branches | CARD, STATE, DRAWER, CKEY | Native card/state coverage at CARD 963–1061 and STATE 654–947, 1028–1071. Consent command coverage at CKEY 306. Missing the combined D1 + D3 matrix and scoped billing negatives. |
| M-12 and M-13 subscription sign-in method and status | CARD, DRAWER, CREDS | Partial coverage at CARD 1240 and 1395, DRAWER 346, CREDS 411–488 and 507. Missing each drawer tab's method ownership and negative duplication assertions. |
| R-15 AC5 block-only before and after consent, error precedence and scoped billing | CKEY | Missing. The consent command at 306 does not prove status copy or warning scope. |
| R-15 AC5 combined D1 + D3 including M-03 controls and draft-triggered Cancel | DRAWER | Missing. Existing drawer fixture does not provide the live block's full dependencies. CKEY 122 proves standalone pristine vs edited Cancel. |
| R-15 AC4 native unreadable ordinary and displaced status, unavailable, local optional key | DRAWER | Missing as three-tab checks. Existing native route outputs at 184, generic unreadable at 365 and displaced wording at OVERVIEW 797. |
| D-08/R-19 AC5 recorded opener, nested control and popover Reassign | PAGE | Present for removal at 405, grouped/single triggers at 2150, sibling switch at 2644. Missing nested action return and the immediate post-close Reassign focus assertion at 3549. |
| D-17 Used by loading, error/retry, empty, rows, links and drawer close | OVERVIEW, DRAWER | Present at OVERVIEW 576–715 and DRAWER 486 and 585. |
| D-30 Overview DOM sequence | DRAWER | Missing. Individual hint, check, sibling and role link behaviors are present at 128, 150, 197 and 486. |
| D-33 Gemini focus and destroy | GKEY | Present for save, failed save, edit Cancel, delete success and delete Cancel at 99, 126, 160, 213 and 226. Missing direct Replace-input, remove-confirm, failed-removal and destroyed focus assertions. |
| D-35 Codex focus sequence and DOM stops | CKEY | Present for prompt Cancel to input/Replace, refused or thrown write to input, partial activation failure to status, and removal to input at 201, 266, 280 and 332. Missing action-specific prompt Cancel paths and full DOM order including enabled Save. |
| D-36 drawer retries and checks | DRAWER, PAGE | Present at DRAWER 184 and PAGE 443, 457 and 607. |
| D-37 stale drawer write and stale activation re-read | PAGE | Present for a stale write at 890 and disabled writes at 914. Missing stale activation re-read guard. |
| G-08 wizard connected provider ids and native registry exception | PAGE | Present for ordinary connected ids at 2691. Missing explicit exception and registry-id discrimination. |
| G-18 native/generic recovery controls and absent-key negatives | PAGE, CARD, CREDS, GKEY, CKEY | Present for re-read at PAGE 607, CARD 846/885, CREDS 148 and CKEY 187. Partial Gemini check at GKEY 204. Missing combined negatives and generic custom readonly case. |
| G-19 Codex home guard and independent Antigravity | PAGE, STATE | Present for consumer type at PAGE 2305 and home/account constraints at STATE 1210. Antigravity positive/negative cases at PAGE 2541/2565. Missing a page-level absent/install/busy/account matrix. |
| G-20 unknown-account retry before sign-in | PAGE, CREDS | Partial no ChatGPT claim at CREDS 449. Missing assertions for Retry routing and sign-in ordering. |
| K-07 verification identity and all save guards | CREDS | Present for verified, failed, edited and rejected probes at 223–276 and tier loading/failure and Claude exception at 584–604. Missing a mismatched response probe id and isolated write/blank guards. |
| K-11 clearing and same-id preservation | CREDS | Present for Cancel/destroy at 277, success/failure at 292 and changed id at 610. Missing same-id form preservation and late write handling within the tab. |
| K-35 generic combined guards | CREDS | Present for custom no endpoint at 315 and active Claude guards at 329–383. Missing combined controls/order for unreadable custom/no URL and form opening dismissing delete confirmation. |
| K-36 Gemini edit, retry and clearing guards | GKEY | Present for whitespace/Enter/busy at 99, edit/reset at 160 and unreadable at 204. Missing guarded retry while editing, deleting or saving, and destroy clearing. |
| K-37 Codex guards, stale selection and partial reply, announcements | CKEY, GKEY | Present for reveal at CKEY 156 and GKEY 160, stale prompt reselection at CKEY 247 and partial save at 280. Missing Enter/blank/pending/busy combination and progress and success announcement assertions. |
| S-35 activation-failed card Retry | PAGE | Activation failure state/retry flow at 2390–2428. Missing explicit assertion that card Retry opens Credentials without a probe. |
| S-46 timeout and stale scope | PAGE | Partial native check evidence and home switch at 2341. Missing timeout and review-scope-change assertions. |
| S-47 three Check again destinations | PAGE | Gemini present at 2531 and external CLI path in existing sign-in/check tests. Missing Codex full re-read assertion. |
| S-48 and S-49 Save/Add/Replace destinations | PAGE | Save and Activate present at 2327. Missing Add and Replace for both Codex and ordinary providers. |
| F-15 outer early returns, inner scheduled focus and bypass paths | PAGE | Present for normal grouped check at 2171, generic retry at 2950 and route failed full re-read at 3040. Missing negative focus assertions and the inner no-check cases. |
| R-15 AC1 exactly one Gemini block billing sentence in each state | GKEY | Exact text present at 91. Missing per-state count. |

## Product defects

| Source | Expected | Observed |
| --- | --- | --- |
| `providers-settings.component.ts:1791–1814` | Closing the Accounts drawer opened by the Main Agent popover’s Sign in action immediately restores focus to its Reassign button. | `document.activeElement` is the page body after footer Close. The page records Reassign at 1803–1806. The close handler has no focus restore. The coordinator confirmed the behavior also exists at base commit `45c09c4a64`. The new failing assertion was left out and the original scenario is intact. |
| `connection-detail-drawer.component.ts:317–318` and `connection-drawer/credentials-tab.component.ts:295–304` | Generic M-04 Credentials states the unreadable fact once in the subtitle and retains the recovery controls (`task-description.md:509`). | The subtitle says “Saved key unreadable” and the Credentials block also says “Could not read the stored key.” The existing generic unreadable case preserves both the subtitle behavior and the Credentials recovery assertion. |

## Tests added or extended

| Spec | Case | What it proves |
| --- | --- | --- |
| CARD | Eligible single connections and Requesty initials | Own-id artwork reaches the single card for Copilot, OpenRouter, Z.AI, Ollama and LM Studio. Requesty falls back to initials alongside the existing Sakana and custom cases. |
| CARD | Six sub-card faces | Counts the modality across name, status, copy, badge and any inline action, including the Auth badge and recovery selectors. |
| DRAWER | Both sides of Claude, Antigravity and Codex | Extends the existing Claude coverage to assert the vendor mark for all six members. |
| DRAWER | Single connection mark and fallback tables | Eligible single connections use their own provider id. Sakana and Requesty use initials alongside the existing custom fallback. |
| DRAWER | Codex Credentials matrix | Takes the real Codex block through M-01, M-03, the three M-09 variants, M-10, M-11 and both home-missing variants. Checks subtitle ownership, field and Cancel behavior, scoped billing and activation controls. |
| DRAWER | Native unreadable cases | Gemini and Codex each show the cause exactly once per tab with either normal or displaced Overview status. The displaced Overview retains Check failed and puts the key cause in the Credential row. |
| DRAWER | Unavailable and optional local key tables | Each native drawer tab states Key status unavailable once. The native Credentials blocks show their own slot-read failures. The saved optional local key appears once per tab and exposes no Replace or Remove. |
| DRAWER | Rejected Gemini credential | Overview retains Credential rejected and the masked hint. Credentials retains the saved-key subtitle and offers Replace alongside the masked hint without duplicating the status. |
| DRAWER | Overview control sequence | Orders the Antigravity hint before Connection check and Used by Retry. Orders Gemini Connection check before the sibling action and Used by Retry. |
| DRAWER | Checking, host unavailable and subscription states | Exercises both saved and missing underlying key states during a check, the unsupported Codex block, and tab-specific CLI or ChatGPT copy for connected, sign-in required and deferred subscriptions. |
| PAGE | Nested Save key opener | Closing Codex Credentials immediately returns focus to the invoking inline action. |
| PAGE | Late activation read | A completed activation read cannot replace another connection drawer opened while the read was pending. |
| PAGE | Codex home guards | Absent, uninstalled, busy and API-account homes suppress the sibling hint. A usable ChatGPT home enables it. The existing system-only consumer and hint-to-Credentials case stays. |
| PAGE | Native activation failure, scope change and timeout | Activation-failed Retry opens Credentials without a probe. The RPC requests a 35-second timeout. A timeout or stale-scope result triggers a refresh without presenting a verdict. |
| PAGE | Check again paths | Codex performs a full refresh, Antigravity uses its CLI check, and the existing Gemini test confirms a connection reread. |
| PAGE | Add and Replace destinations | Both output intents route Codex to Credentials and other connections to the setup wizard. The existing Save key destination remains covered. |
| PAGE | Codex wizard exception | A Codex API id contributes to the wizard badge when its picker is available even without probe evidence. The ChatGPT home with an inactive key does not contribute the id. |
| PAGE, CREDS | Unknown-account Retry | Credentials orders Retry before Sign in with ChatGPT. Retry reaches the page connection reread without invoking external auth. |
| PAGE | Conditional tab stops | Covers Clear filter in a no-match state, Connect Codex before grouped cards and Retry providers in a connection read error. The pre-existing two-groups-plus-single cases remain. |
| PAGE | F-15 focus scheduling | A failed route, saving, a running check and the two bypass actions keep current focus. Busy and inactive Codex homes dispatch no probe but still focus the card details trigger. |
| CREDS | Probe identity and saving guard | A mismatched probe reply neither enables Save nor announces success. A same-id refresh retains the verified draft while a concurrent save blocks the action. |
| CREDS | Previous connection write | A late successful commit for a replaced connection leaves the new draft open and emits no toast from the new session. |
| CREDS | Generic unreadable action guards | A custom connection without an endpoint can reread and remove the unreadable key, and offers neither Replace nor Add. Starting Replace clears an earlier Remove confirmation. |
| GKEY | Billing and unreadable recovery | Counts one exact billing sentence per tested block state and pairs unreadable recovery with absent-key negatives. |
| GKEY | Busy and focus guards | Retry cannot start during Replace, Remove confirmation or a write. Replace focuses the input. Remove confirmation and failed removal keep focus on the confirm target. Destroy clears a revealed draft and a late save schedules no focus. |
| CKEY | Consent wording and read failure | Pre-consent status has neutral copy while the future billing warning stays. Confirmed consent shows the current-account copy and stop control. A slot read failure wins over consent copy. |
| CKEY | Gate 2 Minor 1 | The DOM order test types a draft and checks the enabled Save key stop between visibility and Cancel, followed by Use active account. |
| CKEY | Unreadable negative and cancel focus | Recovery retains Retry, Replace and Remove without absent-key copy. Cancel returns from Activate and Use active account confirmations to their own triggers. |
| CKEY | Blank, pending, busy and live status | Blank Enter does not act. Repeated Enter and repeated confirmation do not duplicate a write. The polite region reports the home switch and its successful result. |

## T-23 caller inspection

| Caller | Finding |
| --- | --- |
| `apps/ptah-electron-e2e/src/design-preview/settings-providers-gate.shot.ts:22`, `:404` | Selects the Providers section and separately scopes a catalog control. No flat card selector. |
| `apps/ptah-electron-e2e/src/specs/settings/settings.spec.ts:27` | Checks visibility of the Providers root and Connections section. |
| `apps/ptah-electron-e2e/src/docs-videos/_harness/video-fixtures.ts:80` | Finds the first card as a descendant of the grid and uses it as a readiness signal. Nested cards still match. |
| `apps/ptah-electron-e2e/src/docs-videos/cli-agent-orchestration.flow.ts:5` | Waits on the Providers root and locates the CLI matrix. |
| `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts:18`, `:320`, `:1054` | Supplies RPC fixture data and labels. It does not select cards or use card position. |
| `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.e2e.spec.ts:131`, `:160` | Uses tab navigation, including remounting the Providers root. There is no flat card selector in this caller. |
| `libs/frontend/chat/src/lib/settings/settings.component.spec.ts:699`, `:1247`, `:1305`, `:1347` | Checks shell composition, mounting and deferral of the Providers component. |
| `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts:122`, `:193` | Mounts the shared Providers component and checks its host. The caller has no first-card or flat-grid expectation. |

The T-23 checks were source inspections. No screenshot or E2E command ran.

## Cases withheld and verification boundaries

- R-19 AC5 immediate Reassign focus is withheld for the first defect. The two passing opener cases sit together. The existing popover scenario remains covered through the original assertions.
- The generic M-04 assertion for a single fact on Credentials is withheld for the second defect. The coordinator assigned both defects and the related wording findings to a separate fix round.
- S-46 verifies the 35-second timeout argument and the page's response to a simulated timeout. Waiting for the actual transport timeout falls outside this unit seam.
- F-01 and Gate 2 Minor 1 verify ordered, eligible DOM stops. Clear filter and Retry providers use separate page states because their controls render under different conditions.

## Focused checks

The Jest runs used the project config, `--runInBand --coverage=false` and `--runTestsByPath`. The chat library type check used `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`. ESLint targeted the specs edited in the corresponding batch.

| Batch | Jest result | Type check and lint |
| --- | --- | --- |
| CARD, DRAWER, CKEY | An initial run exposed a Gemini fixture mapping error. After correcting that fixture, 200 passed in 3 suites. | Chat library type check and ESLint passed. |
| PAGE, DRAWER, GKEY | Two attempts each had 255 passing and 3 failing tests across 3 suites. Corrected a test helper and a sibling hint fixture. Isolated and withheld the Reassign focus assertion for the recorded defect. The final run had 258 passing tests in 3 suites. | Chat library type check and ESLint passed. |
| PAGE, CREDS | 211 passed in 2 suites. | Chat library type check and ESLint passed. |
| PAGE, CARD, DRAWER, CKEY, GKEY | First run had 402 passing and 3 failing, then 404 passing and 1 failing, across 5 suites. Corrected the expected Requesty initials and the progress and success copy assertions. The final run had 405 passing tests in 5 suites. | Chat library type check and ESLint passed. |
| PAGE, DRAWER matrix and conditional controls | Initial run had 265 passing and 1 failing in 2 suites. Awaited the activation read before asserting the unsupported host alert. The drawer rerun had 96 passing in 1 suite. | Included in the final checks below. |
| All 10 owned chat specs and T-12, T-13, T-15 | Two runs before the final drawer matrix addition each had 885 passing tests in 14 suites. The final run had 886 passing tests in 14 suites. T-12 ran in `connection-kind.spec.ts`, T-13 in `models-tiers-tab.component.spec.ts`, and T-15 in `main-agent-reassign-popover.component.spec.ts` and `provider-consumer-rows.spec.ts`. | Chat library type check and ESLint for all six edited specs passed after the final changes. The scoped `git diff --check` passed. |
| T-17 and T-18 | 54 passed in 2 suites. Ran `brand-slugs.spec.ts` and `provider-marks.data.spec.ts` with `libs/frontend/ui/jest.config.ts`. | Regression-only suites. |

The first batch's scoped Ptah diagnostics returned zero diagnostics in the requested specs and 394 in transitive files. It automatically selected the spec project. The subsequent checks used the requested library type check. No direct spec-project type check was run.

**Final focused total: 940 passing tests in 16 suites, 0 failing.**

## Decisions

- Used the existing unit fixtures and real nested key blocks to verify the drawer matrix. The standalone key blocks cover pending writes and keyboard interactions, and the drawer tests cover ownership across tabs. Both are reversible spec-only additions.
- Kept distinct F-01 page states for the conditional header controls. Combining their prerequisites into one fixture would lose the actual no-match or failed-read state that makes the respective control appear.
