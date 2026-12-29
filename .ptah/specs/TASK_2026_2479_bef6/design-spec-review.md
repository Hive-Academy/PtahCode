# Gate 1.7 design review · TASK_2026_2479_bef6

**APPROVED** · p2e-design-review · document-review · revision 2 · 2 of 2 revise rounds completed

## Round 0 · REVISE

| Record | Evidence |
| --- | --- |
| Author | Claude family, Claude execution side, design subagent, p2d-design |
| Independent reviewer | Codex family, Codex execution side, code-style-reviewer CLI lane |
| Reviewed revision | Initial uncommitted design-spec.md (598 lines), prototype/index.html (683 lines), prototype/README.md (129 lines) and five JPEGs |
| Baseline | Approved task-description.md revision 2, D9, D10, D18, D19, D22 and D23 |
| Findings | 2 Blocking, 5 Serious, 1 Moderate, 1 Minor. F1–F7 block the gate. F8–F9 are nonblocking. |

The two-account layout works visually. The handoff would still let Codex users reach Claude controls, leave first activation unreachable under the stated guards, and show incorrect billing or recovery instructions. Resolve F1–F7 before architecture. No change to approved scope is needed.

## Findings

### F1 · Blocking · The proposed Accounts path can open Claude controls

**Design §§2, 6 and 13, lines 42–50, 137–142, 179, 531–535. Prototype lines 314–339 and README lines 46–48.**

Changing only the drawer's tab source leaves the bare `<ptah-accounts-tab />` at `connection-detail-drawer.component.ts:102–104` on the Claude default. The proposed Codex input in §6 needs an explicit binding there. Changing the provider constant alone also leaves the unconditional Claude ambient read at `accounts-tab.component.ts:283–299,390–400`. Scope the initial read, refresh, loading state and action handlers to the selected provider. Name the Codex source for the default row's Check. Keep Claude's region and both list labels at lines 112, 182 and 265.

Manage is the larger problem. The supposedly unchanged, host-filtered detail shows “Connect this account to Claude”, email reveal, sign-in controls, edits and removal with Claude-specific consequences (`account-detail-view.component.ts:61,92,189–222,237–247,294–320`). The parent wires those operations directly (`accounts-tab.component.ts:117–132`). A host refusal cannot hide them. “Operations already offered for Claude” leaves AC-8.1's provider boundary undefined.

**Required revision.** Specify the binding and Credentials navigation. Prefer routing Codex management directly to Credentials, or specify and show a Codex-only read view with a finite action list. Name the required RPCs by action, including list, status and refresh, and identify the Codex ambient source. Preserve Claude-only refusals and reveal checks. Leave exact handler design to architecture. Neither protected Claude presentation file needs an edit.

### F2 · Blocking · No viable first-activation and migration selection contract

**Design lines 51–52, 151, 243–246, 321–339. Prototype lines 278–305, 506–545, 600–625.**

The design preserves the choice and guards. In `codex-connection-confirmation.ts:20–31,68–82,230–240`, a missing home permits only storage on Save and refuses Activate. An already activated shared snapshot also suppresses Activate. Neither snapshot provides the new signed-out target needed for first use. H assumes a home exists. There is no defined first-use prompt or selection rule for M1/M2 and the separate X action. Using the shared snapshot for an ordinary first activation could instead select A against the user's ChatGPT session.

**Required revision.** Specify selection by host support, separation, action and target. Show first activation with a new signed-out API home, one confirmation, no displacement and no operation before approval (AC-1.6, AC-6.1). Distinguish this case from an unreadable existing home. Route legacy activation to M1/M2, including replacement input. Preserve revision revalidation and the unsupported host's single-home behavior. Remove the incompatible constraint on the selector. Architecture can choose the command representation.

### F3 · Serious · New-input warning gets the timing right but misstates recovery

**Design lines 262–281, 289–301, 338. Prototype lines 523–555, 612–624. Requirements lines 406, 420–424.**

D23's core warning is present twice. The failure claim goes too far. “If a step fails” includes provisioning, where admission survives. After invalidation and a failed save with no saved key, explicit shared-home consent can restore use before separation. The prototype says activation is the only way back immediately above the alternative consent button. The same callout says Ptah never stored the key even for replacement of a saved key. Only the external-key variant is pictured. M2's replacement suffix cannot repair a false statement before the field.

**Required revision.** Split the introductions and show both new-input cases. Preserve both warnings. Suggested common text follows.

> Before writing the key, Ptah stops using the shared Codex home for Codex (API). Even if the save fails, Codex (API) can lose access. Other tools keep using the current API account in the shared home.

Explain that a failure before any change preserves access. After a failed write, offer activation or replacement when the old key remains, and key entry or eligible fresh consent when none remains. After a saved but unconfirmed activation, state that the key was saved and offer activation without re-entry. Tie restart offers to persisted state, including row 2's two possible outcomes. Do not let the “only in the legacy state” rule hide recovery in rows 3–4.

### F4 · Serious · Activation billing and store-only guidance disagree

**Design lines 51, 325, 334–338, 350–353. Prototype lines 575–580, 600–620.**

A, F and H correctly limit key billing to Codex (API). M1 describes other tools' billing only. M2 omits the payer. Both activate a key under FA-7 and need AC-6.4's explicit OpenAI billing statement. The retained editor text at `codex-api-key-block.component.ts:71–79,98–101` says every request is billed to the key and, with ChatGPT present, says saving switches the account even when Save without activating is available.

**Required revision.** Include “OpenAI bills Codex (API) requests to this key’s API account” in both migration confirmations. Specify field guidance for activation versus storage alone. Storage alone changes no home sign-in and can end readiness by clearing a marker. Include the ChatGPT-occupied example and its unchanged activation result.

### F5 · Serious · Copy assumes facts about the other home and omits shared branches

**Design lines 213, 315–355, 368–376. Prototype lines 459–460, 575–593, 627–645.**

A and H promise a shared sign-in even if the shared home is signed out or holds an API account. B uses an account substitution even for an unknown shared occupant, then promises continued saved-key use. X makes a similar promise. After separation the API home can have external consent, no key or no admission. The default-row hint rules out even a verified legacy resume (requirements lines 109–113). The branch table retains shared C and E but gives D and I only API-home targets and gives stop only a result. FA-2 lines 228–230 still target the shared home before separation, including the neither state.

**Required revision.** Describe the unaffected home as unchanged. Keep A's local ChatGPT replacement **only** for a verified ChatGPT occupant of the API home, as AC-6.8 requires. Use uncertainty language for B's unknown occupant. Scope F's result and the default-row hint to the relevant home and new starts. Record shared D/I, withdrawal without a prompt, and pre-separation B/C/E results explicitly. Keep the target-home consumer filter even for shared-home resumes. Provider labels alone at `codex-api-key-block.component.ts:174–194` cannot establish that binding.

### F6 · Serious · Consent and withdrawal have the same status sentence

**Design lines 98, 155, 166–168, 332–333, 375–376. Prototype lines 375–387.**

State E says “Using an account Ptah did not save” with and without consent. Only the dot changes. After Stop or loss of consent this reports active use while new starts are refused. Manage is the only control in E and leads to F1. The sole example shows consent granted. The README's color-independent state claim at lines 65–66 does not hold for this pair.

**Required revision.** Give the unconfirmed state a distinct word such as “Consent required” and show its Credentials route. Show ready after consent, Stop, and the post-stop or lost-marker offer. After separation only the API home can be offered for renewed consent or activation, even after restart. Reserve the shared offer for eligible pre-separation cases. Keep the existing path-free refusal for signed-out and ChatGPT occupants.

### F7 · Serious · Result copy invents an occupant and loses storage outcomes

**Design lines 294–298, 357–379. Prototype lines 547–569.**

The failed activation sentence assumes the home still uses ChatGPT or a previous account. A new signed-out home has neither, and a failed probe establishes neither. The table covers failure with storage saved but omits activation of an already saved key with storage unchanged. Its unconfirmed migration text omits that the save succeeded. It also lacks the saved-slot failure where ambient admission and the offer survive (AC-7.7). These are different outcomes under AC-2.7 and AC-6.13.

**Required revision.** Give storage, activation and logout independent wording. State which step failed, whether a key remains saved and whether the connection still works. Assert an occupant only from a verified result. Distinguish no attempt, failed attempt and unconfirmed activation. Preserve C signed-out/failed/skipped, I skipped and D unchanged. Show the immediate non-ready card and status after marker-clearing storage, even when the home remains signed in.

### F8 · Moderate · The warning treatment has two definitions

**Design lines 482–488, 555, 570–572. Prototype lines 530–535, 575–584, 612–625 and README lines 98–99.**

The callout demonstrates the badge, icon and bold lead. M2 has bold consequence text alone and A has a title and descriptive body. The specification both requires the trio for each warning and narrows it to the callout. Align the new examples and the rule. The text already conveys the consequence independently of the edge, so this discrepancy alone does not block the gate.

### F9 · Minor · Prototype scope and token provenance

**Design lines 6, 16–17, 558–572, 592–595. Prototype lines 45–47, 446–473, 663–680 and README lines 21, 32–48, 92–102.**

The page clones static examples into two shells. It has no theme or state switch. It omits several branches and the default unknown row despite the “every state” claim. The summary lists six proposed constraints while the README lists eight. The scaffold background at line 46 uses an untraced color outside the two theme palettes. Use a theme value there or document its source. Describe the actual samples and all eight proposals. The omissions do not imply an Electron or assistive-technology run.

## Criterion trace

Section numbers refer to design-spec.md. S numbers here refer to the design surfaces. “Later” identifies evidence that a static design cannot supply. The approved requirements retain those checks.

| Criterion | Design and prototype evidence | Assessment |
| --- | --- | --- |
| AC-6.1 | §§8–9, S6 A/D, C/F/H in text | Partial. First use, other-home claims and selection need F2/F5. |
| AC-6.2 | §9.1, S6 B | Known shared API switch shown. Unknown and no-saved-key cases need F5. |
| AC-6.3 | §9 lines 315–317, S6 A/B/X | Correct home filter specified. No live-resume fixture. Include verified shared resumes only on the shared side, including B/X. Later verify binding. |
| AC-6.4 | §9.1 A/F/H, S6 A/M1/M2 | Missing migration payer and conflicting field text, F4. |
| AC-6.5 | §4, S1 both ready | Independent values and simultaneous readiness shown. |
| AC-6.6 | §§5–7, S2 Codex, S3 A/B and S4 | Two named rows, absent-account cue and Credentials route shown. F1 affects reachability. |
| AC-6.7 | §§8–9, S5 paths 1/2, S6 M1/M2 | Shared B/C/E retained. D/I, stop and actual routing incomplete, F2/F5. |
| AC-6.8 | §§6.1, 9.1–9.3, S3 D, S6 A/D | A replaces only the local ChatGPT sign-in. D leaves it, I skips logout. Store-only editor needs F4. |
| AC-6.9 | §§4, 6.1, 9, S1 unknown and S3 F/G | Both failure words, recovery and other-home exclusion specified. |
| AC-6.10 | §12, README 50–85 | Later Electron before/after, isolated profile, both themes, all changed Codex surfaces and Claude. Browser captures are supplemental. |
| AC-6.11 | §5, S2 Gemini | Three tabs, no Accounts. |
| AC-6.12 | §§2, 6, 12, S2 Claude | Default name and tabs preserved by design. No Claude body in prototype. F1 and later identity checks apply. |
| AC-6.13 | §§8.3, 9.3, S3 I and S5 rows 3/4 | Refusal, delete variants and inactive status specified. F4/F7 cover missing or inaccurate outcomes. |
| AC-8.1 | §13 lines 531–535, S3 Manage/Check | No executable action boundary for Manage or default Check, F1. Keep Claude-only guards and profile checks. |
| AC-8.2 | No explicit design entry or prototype state | RPC identity belongs to later tests. Carry forward valid Claude fixtures, strict reveal input, parse errors, guarded refusal codes, profile errors, payloads and summaries unchanged. |
| AC-8.3 | §§2, 6, S3 A/B | Default Claude input specified. F1 required. Later compare default and explicit Claude rows, actions and RPC arguments. |
| AC-8.4 | §§2, 5, S2 Codex/Claude | ID exception feasible. Keep unsupported-host drop and prove Claude's four-tab order. |
| AC-8.5 | §5, S2 Gemini | Exclusion specified. Later test Gemini, user API key and unknown auth mode explicitly. |
| AC-8.6 | §§1, 12–13, S2 Claude/Gemini | Later preserve whole existing specs and fixtures unchanged, including the Gemini overview test. Add identity tests separately. |
| AC-8.7 | §§2, 7, S4 and S3 A/B | Separate default component feasible. Both protected files can remain unchanged. |
| AC-8.8 | §13 lines 536–538, no visual state | Further Claude behavior changes require user clearance and stay outside the plan pending a decision. |
| AC-3.6 | §6.1, S3 C/D | Non-ready occupants shown. Existing safe chat/lane refusal and unaffected subscription need runtime checks. |
| AC-3.8 | §§6.1, 9.1, 9.3, S3 E | Consent copy and success exist. Ready/consent distinction needs F6. Later verify revision, persistence and unchanged ambient admission. |
| AC-3.9 | Same sections, no post-stop sample | No distinct refused state or API-only re-consent route after loss, F6. |
| AC-7.1 | §§8.1, 9.1, S5 path 1 and S6 M1 | Correct shared credential and continuing external billing. Require explicit approval before provisioning, F2/F4. |
| AC-7.5 | §§8.2, 9.1, S5 path 2 and S6 M2 | External entry shown. Replacement path needs F3/F4. |
| AC-7.9 | §§4, 6.1, 8, S1 running and S3 H | Busy API and unblocked subscription shown. Later verify restart before/after API marker, single account and persisted offers. |
| AC-7.12 | §§8.2–8.3, 9, S5 rows 3/4 and S6 M2 | Five stops named. Missing replacement example, truthful recovery and storage detail, F3/F7. Later test both inputs at every stop. |
| NFR-2 | §§4, 6–7, 9.2, S1–S6 | Static text and hints pass. Later verify serialized state, RPCs and logs. |

**Coverage limits.** AC-8.2 has no dedicated design coverage and requires no UI. AC-3.9 has no distinct post-withdrawal state. The other partial entries above identify missing cases within represented criteria. AC-8.6 and AC-8.8 are process constraints. No invented screen is needed for a test obligation.

## Decisions

All eight proposals are acceptable as design choices. Their execution remains subject to the findings.

| Proposal | Decision, alternative and evidence | Reversible |
| --- | --- | --- |
| D-D1 · omit Add | **Accept.** The original analysis identified Accounts as the way to add a second account. Context lines 61–62 left explicit versus automatic creation open. D9 requires a reachable view. Approved AC-6.6, D-P1 at line 519 and the handoff at lines 567–570 expressly make Add optional. S3 A explains creation and routes to Credentials. Automatic first activation delivers the second home. An explicit shortcut could also be valid and need not create duplicates. Dropping Add follows approved intent. I recommend no escalation, subject to the orchestrator's scope decision. | Yes |
| D-D5 · no row write | **Accept.** A single Credentials action path avoids duplicate confirmation flows. Replace the unsafe detail assumption per F1 and expose recovery per F6. | Yes |
| D-D6 · no list hint | **Accept.** AC-6.6 permits omission. Two labeled rows already distinguish the accounts. Any optional detail hint must use the existing validated mask. | Yes |
| D-D9 · fixed home names | **Accept.** The two role names satisfy NFR-2 and distinguish the target better than an ambiguous “this home”. Apply consistently to results. | Yes |
| D-D3 · Default Codex account, C | **Accept.** AC-6.6 uses this role. “Existing login” would imply authentication even when signed out. | Yes |
| D-D10 · redundant warning cues | **Accept.** The border alone is inadequate. The sentence, badge and icon work together. F8 concerns consistency. | Treatment yes, independent warning meaning required |
| D-D7 · migration in Credentials | **Accept.** AC-7.1 permits this location. Keep the field, consent and confirmation together instead of duplicating writes in Accounts. | Yes |
| D-D11 · unknown versus unavailable | **Accept.** A failed read and an unavailable supported store warrant different recovery controls under AC-6.9 and D-P9. An unsupported host still omits Accounts. | Yes |

**Additional design elements.** No criterion requires a second detail screen, Claude-style account operations, optional usage chips or session dismissal via Not now. Manage as proposed is unsafe (F1). Chips are acceptable only from genuine selection data. Dismissal is reasonable if the user can reopen the offer and failure/restart recovery remains available. Loading, stale, focus and motion treatments follow the existing component pattern. X separately traces to AC-7.8.

## Accessibility, D23 and hard constraints

- **Contrast verified.** Using linearized sRGB relative luminance and the WCAG ratio, the light warning edge (#f59a3a) on base-200 (#eee8f8) gives **1.8329:1**. Dark (#ff9f45 on #202329) gives **7.7199:1**. The values match `apps/ptah-extension-webview/tailwind.config.js:330–345,375–390` and prototype lines 28–42. The light lead text is **14.05:1**. The edge can be decorative because the warning remains understandable without it. The proposed compensation suffices for the new surfaces. Record a separate follow-up to audit existing prompts, including `codex-api-key-block.component.ts:55–59`, for reliance on the edge. No shared-token change is approved or required here.
- **D23 timing and consequence pass at design level.** S5 warns above the field at prototype lines 530–537 and M2 repeats the warning before confirmation at lines 615–623. Both explicitly say that even a failed save can stop shared-home use for Codex (API), while other tools retain the sign-in. F3 corrects the recovery claim. Static HTML cannot prove the write order. Verify that the first button only opens confirmation and the slot remains untouched until approval.
- **Path and key checks.** Searched the specification and HTML for path patterns, home variables and directory references. Matches were documentation, source references or markup, with no account home in displayed text, hints, labels or errors. The field is a synthetic password mock. Display hints use the existing four-character mask from `codex-connection-confirmation.ts:119–123`. No real credential was needed. Rendered label references resolved in both themes.
- **Feasibility and Claude scope.** `connection-drawer/connection-kind.ts:49–55,63–77` preserves the common API kind. Select the extra tab by exact connection ID at the drawer's tab derivation (lines 241–246), then apply the existing capability/session filter. Bind the provider at line 104. Gemini and all other API IDs keep three tabs. The shared paths requiring later diff review are the account RPC handler, Accounts tab, tab resolver and drawer integration. D18 excludes generalizing `ambient-account-row.component.ts` and `account-presentation.ts`. A separate Codex row and presenter fit that boundary. D19 still requires a complete changed-Claude-path inventory at whole-diff review.

## Verification and unresolved work

I opened the workspace file URL with ptah_browser_navigate and inspected both themes in headless Chromium at 1440×900 using browser screenshots and DOM inspection. Each theme has 24 state headings with S4 embedded in S3. I inspected the five supplied captures, three at 1440×1000 and two at 400×1000. A 400px in-browser frame measured 385px scroll width and 385px client width with both theme sections. The account rows and migration controls wrapped without horizontal page overflow. The prototype uses system fonts and stand-in icons.

README lines 77–85 accurately exclude Electron, screen-reader and project checks. I ran none. Static examples cannot establish focus transfer, action dispatch, RPC behavior, persistence or actual billing. The lane exposed no skill-loading tool for ui-ux-designer or angular-frontend-patterns. No required skill was assigned. Review evidence comes from the approved documents, named sources and browser checks.

The working tree initially reported the untracked task folder. This review writes only design-spec-review.md. No user-reserved decision remains necessary for the recommended fixes. Re-review the revised copy, state examples and account action boundaries against F1–F7. **Gate 1.7 remains REVISE.**

## Revision 1 recheck · Gate 1.7

**REVISE** · 1 of 2 revise rounds completed · one round remains

Independent Codex review of the Claude author's revised design (892 lines), static HTML (916 lines) and README (169 lines) against task-description.md revision 2. This decision supersedes the round-0 verdict and trace above. Line numbers below refer to the revised files.

**F3, F4, F5 and F7 still block the gate.** They give users conflicting instructions about recovery, which account will change or what survived a failure. F1, F2, F6, F8 and F9 are fixed at design level. Their implementation checks can pass to architecture. Neither AC-8.2 nor AC-3.9 lacks a dedicated entry now.

### What must change in the remaining round

**F3 · Serious · Open — recovery after invalidation (AC-7.12).** Design lines 381–427 and HTML 563–612, 826–844 split the two introductions and retain D23 before entry and at M2. Both warn that even a failed save can end access and explain the safe stop before any change. Rows 3, 4 and 4b distinguish a retained key, a successful save and an unconfirmed activation without forcing re-entry (design 439–451, HTML 633–685).

- Row 3b still tells a user with no saved key that readiness requires an active key in the API home, directly above the option to restore shared use by consent (design 440, HTML 645–656). Say that new runs are stopped and offer key entry or, when eligible before separation, fresh explicit consent to the shared account at the current revision. The second option restores access without activation (requirements 99–103, 413, 422).
- Row 2 at design 438 jumps straight to persisted outcomes. While marker storage is unreadable, neither home admits new runs. Show the failed step, unsaved input and retry offer without claiming continued use. Once readable, an intact marker restores the legacy offer. A cleared marker requires checking the slot to select **3 or 3b**, including after restart. Always selecting the no-key column hides the retained-key retry (requirements 421–423).

**F4 · Serious · Open — field example chooses the wrong branch (AC-6.1, AC-6.8).** M1 and M2 now name the correct OpenAI payer (design 538–539, HTML 815–837). Storage alone leaves sign-ins alone and can immediately end readiness. However, design 468–479 selects A from ChatGPT in the **shared** home. HTML 615–630 also names only that occupant and omits the API home's replacement consequence. The shared home can hold ChatGPT while the API home is new. That case requires H. Set up the example with verified ChatGPT **in the API home**. Show that activation replaces that local sign-in, while storage alone reports saved with activation unchanged. Keep the two buttons consistent with the target used by the selector (`codex-api-key-block.component.ts:97–102`, `codex-connection-confirmation.ts:68–82`).

**F5 · Serious · Open — unsupported claims about the other home (AC-6.2, AC-6.3, AC-6.7, AC-6.8).** Design 462–463 and HTML 620–622 promise a subscription sign-in, even ChatGPT, without a shared-home read. Replace those promises with “The shared Codex home is unchanged.” Scope F's success at 590 to the replacement in the API home. The previous account may still be in use elsewhere. Keep the verified legacy facts required for M1/M2.

The A guard, both B variants, X, default-row new-start hint, prompt-free stop and shared results are sound (design 284–304, 514–540, 598–603). Align two exceptions with those rules. Lines 530 and 536 label shared D/I as legacy only. Include the **neither** state, e.g. a saved inactive key with no marker, as FA-2 requires (requirements 224–230). At 555 exclude consumers of the other **home**. Excluding by connection contradicts 496–507 and drops a verified shared resume from B/X. The binding transport can pass to architecture.

**F7 · Serious · Open — a pre-attempt read cannot prove the result (AC-2.7, AC-6.13).** Design 581 explicitly uses an occupant verified **before** the attempt to say the home “still uses” it. A failed login with an unreadable follow-up cannot establish that. Require a verified result after the attempt for any current occupant. Otherwise omit the occupant, report storage and the actual activation outcome, and give the appropriate retry. Keep unconfirmed success separate from failure (`api-key-methods.ts:415–420`). At 585 also say the saved key is unchanged when activation is unconfirmed without a save.

Design 568–600 otherwise separates storage, activation, preflight, saved-slot survival and C/D/I logout outcomes. HTML 659–710 shows failed and unconfirmed activations after a save, surviving admission and immediate inactive status. The inactive Accounts row is at 424. The Credentials sample describes the card update at 705–706. It does not render a changed S1 card there. Show that card alongside the status or identify the card as specified only in the coverage description (design 886).

### Fixed findings and constraints for architecture

**F1 · Blocking · Fixed.** Design 48–56, 149–162, 197–211 and 218–255 bind the drawer to the provider and limit Codex rows to navigation and reads. I traced the bare drawer at `connection-detail-drawer.component.ts:102–104` through `accounts-tab.component.ts:117–132,172–189,231–254`. The read-only rule excludes the separate inline Sign in button as well as Manage and Add. The Claude guard prevents even a stale detail selection from instantiating the child. Thus no Codex account reaches the Claude sign-in, email, terminal, edit or removal controls in `account-detail-view.component.ts:61,92,189–222,237–247,294–320`.

Keep the region, loaded list and loading list named “Claude accounts” for Claude (112, 182, 265). Apply provider scoping to state, opening, refresh, Check and busy state (283–299, 326–328, 389–404). In particular, skip the Claude ambient read in `regionBusy` and keep the drawer binding null-safe (drawer 177). Only `provider:listAccounts` and `provider:getAccountStatus` serve the Codex list. The default Check refreshes `AuthStateService.codexHome` (`auth-state.service.ts:184–185`). The separate Codex row and presenter leave `ambient-account-row.component.ts:61,96,113` and `account-presentation.ts:45–65,149` untouched (AC-8.7). Design 762 gives AC-8.2 its own test entry. Retain the full Claude fixture, parse, refusal, profile and payload checks of requirements 439–444.

**F2 · Blocking · Fixed for first activation and migration selection.** I traced `codex-connection-confirmation.ts:20–35,50–82,230–260`. Passing a missing home directly refuses Activate and reduces Save to storage. With §8.0 (327–362), a supported, nonlegacy first use supplies a prospective signed-out API target, clear activation flag and valid target revision. Save with input reaches store-and-activate H and Activate with a saved key reaches H. Shared ChatGPT cannot choose A. HTML 754–765 shows one approval and no displacement. An unreadable existing target retains the safe refusal or storage path. Legacy saved input routes to M1 and fresh or replacement input to M2 before shared activation suppression. Unsupported hosts retain one home.

Architecture must preserve target identity and revision through confirmation, reject real drift and provision only after approval without a second prompt for creation alone. Treat design 58 as describing today's shape only. The current union has no M1/M2 or X. Keep X a distinct, explicitly confirmed post-migration shared sign-out (540, 772, requirements 409), outside the seven actions listed at 336. The command representation is open under 359–362. This feasibility check does not validate the contradictory field example in F4.

**F6 · Serious · Fixed.** Design 175–191, 601–603 and 761 give AC-3.9 a dedicated entry, distinct E1/E2/E3 text, Credentials route and post-stop refusal across restart. HTML 378–419 and 868–881 show the states and withdrawal. Preserve consent eligibility on recovery. Only a verified external API account with no saved key can receive fresh consent, solely in the API home after separation (requirements 276, 411).

**F8 · Moderate · Fixed.** Design 707–728 defines two treatments. HTML 572–578, 598–603 and 832–838 pair the warning badge and icon with the bold consequence. Ordinary prompts such as A and H use a strong title and explicit consequence (717–725, 754–765). I recomputed the light warning edge against base-200 at **1.83:1**. The text carries the meaning independently.

**F9 · Minor · Fixed.** Design 6–22, 815–831 and 872–892 and README 12–33, 47–72, 119–137 describe a static sample sheet and the same eight proposals. I found the added default unknown, consent, replacement, recovery and branch samples. HTML 29–49 matches both palettes in `apps/ptah-extension-webview/tailwind.config.js:317–403`, including the dark base-100 scaffold.

### Independent verification and limits

I opened the workspace file URL with `ptah_browser_navigate`, inspected both shells by screenshot at each viewport and measured the live DOM. Counts use `h3.state`. The explanatory sentence mentioning Manage is plain text.

| Viewport | Dark / light samples | Manage or Add account controls | Duplicate IDs | Document scroll / client width |
| --- | --- | --- | --- | --- |
| 1440 × 750 | 37 / 37 | 0 | 0 | 1425 / 1425 |
| 400 × 750 | 37 / 37 | 0 | 0 | 385 / 385 |

The no-Add decision stands. Design 131–145 and HTML 249–275 preserve the exact Codex ID exception, Gemini's three tabs and Claude's four. Other API-key connections remain excluded. I found no Codex home path in the specification or prototype. The README launch URL points to the workspace. Hints are masked and the password mocks are synthetic. No Electron render, screen-reader run or project check was performed (README 109–117). Static evidence cannot establish dispatch, revision handling, persistence, RPC identity or runtime privacy.

### Decisions

Keep Gate 1.7 at **REVISE** for F3/F4/F5/F7. Deferring the implementation details above is safe because the intended behavior is specified. Deferring the conflicting user-facing sentences would leave two incompatible outcomes for the same action. This decision is reversible on a focused recheck of those four corrections.

## Revision 2 recheck · Gate 1.7

**APPROVED** · 2 of 2 revise rounds completed · final decision

I reviewed the Claude author's revision 2 as the independent Codex reviewer. The scope was the four corrections requested at lines 171–186 above. Locations below refer to `design-spec.md` (912 lines), `prototype/index.html` (937 lines) and `prototype/README.md` (186 lines). This verdict supersedes revision 1.

### Findings and constraints for architecture

**F3 · Closed · AC-7.12.** Design 438–451 matches `task-description.md` 99–103 and 421–423. HTML 640–669 shows separate retained-key and empty-slot recoveries. I saw the labelled field, stopped-runs message and eligible shared-account option together. Consent can restore access without activating a key.

- Apply the same recovery rules after restart. While the marker is unreadable, block new runs in both homes, explain the failed step and unsaved input, and offer Try again. An intact marker restores the legacy offer. A cleared marker requires a slot read. Offer activation without re-entry for a retained key, row 3b for an empty slot and only Check again on read failure.
- Before separation, offer shared consent only with no saved key and a verified external API account there. Every press requires fresh confirmation E at the current revision. After separation consent targets only the API home.

**F4 · Closed · AC-6.1, AC-6.8.** Design 462–486 and HTML 615–638 agree with the button guard in `codex-api-key-block.component.ts:97–102` and the selector in `codex-connection-confirmation.ts:68–82`. Use the same verified API target for guidance, controls and confirmation. With ChatGPT there, Save key raises A and replaces that local sign-in. Save without activating reports saved storage and unchanged activation, preserving the sign-in. With ChatGPT only in the shared home and a new or signed-out API target, offer Save key alone and select H. Supply the prospective signed-out target for first use. A raw missing or unreadable target takes the selector's storage-only path.

**F5 · Closed · AC-6.2, AC-6.3, AC-6.7, AC-6.8.** Design 462–463, 503–514, 537, 543, 562 and 606 and HTML 620–637, 751–768, 789–794 limit claims to the affected home. Field guidance says the shared home is unchanged. F success confines replacement to the API home. Route D and I to the shared home in both pre-separation states, including a saved inactive key without a marker (`task-description.md` 224–230). Preserve verified migration facts. Derive affected consumers from each stored home binding. Include verified shared legacy resumes in B and X and exclude them from A, F and H. Architecture can choose how to transport those bindings.

**F7 · Closed · AC-2.7, AC-6.13.** Design 566, 575–604 and HTML 671–699, 712–731 distinguish a failed switch from an unconfirmed switch, consistent with `api-key-methods.ts:415–420`. Carry storage, activation and logout outcomes independently. Name an occupant only from a verified read after the attempt. Omit it when that evidence is missing. Offer activation retry for failure and Check again for uncertainty. Without a save, the unconfirmed result explicitly says the saved key is unchanged. When storage clears admission, refresh the card and Accounts row immediately. The rendered Credentials sample includes the S1 card reading “Key saved · not active” directly below the status.

### Independent verification and limits

I opened the workspace prototype via `file://` with `ptah_browser_navigate` in separate viewport sessions. I inspected screenshots of both shells and used `ptah_browser_evaluate` to count state headings, search control text and labels, scan rendered text for filesystem paths, check IDs and label references, and compare document widths.

| Viewport | Dark / light samples | Contains Manage / starts with Add | Path-like text | Duplicate IDs / unresolved label references | Scroll / client width |
| --- | --- | --- | --- | --- | --- |
| 1440 × 850 | 37 / 37 | 0 / 0 | 0 | 0 / 0 | 1425 / 1425 |
| 400 × 850 | 37 / 37 | 0 / 0 | 0 | 0 / 0 | 385 / 385 |

Design 899–909 and README 57–64 explicitly say recovery row 2 is specified but unrendered. Its three phases can be exercised during implementation and later visual review. README 126–134 disclaims Electron and screen-reader testing. I ran neither and ran no project checks. Static samples cannot establish persistence, consent revision enforcement, binding transport or runtime path privacy. Keep NFR-2 in runtime checks and verify both themes in isolated Electron and accessibility with assistive technology. The lane exposed no callable skill loader for `ui-ux-designer` or `angular-frontend-patterns`. This document recheck required neither.

### Decisions

**Gate 1.7 passes.** All four requested corrections are present. No new findings or unresolved gate items remain. Architecture can proceed with the constraints above. The remaining checks require a running implementation, so another design revision would add no evidence. Revisit if implementation evidence contradicts these outcomes.
