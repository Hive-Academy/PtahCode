# TASK_2026_2479_bef6 requirements review

**APPROVED** · p2c-doc-review · Gate 1 · revision 2 · completed revise rounds 2 · Round 0 and revision 1 below are historical. The final review follows line 208.

| Record | Value |
| --- | --- |
| Author | Claude family, Claude execution side, CLI lane |
| Independent reviewer | Codex family, Codex execution side, CLI lane, code-logic-reviewer |
| Reviewed revision | Initial uncommitted `task-description.md`, lines 1–327, FNV-1a 32-bit `742afb44` over UTF-8 lines joined with LF, no final newline |
| Basis | Exact request in the phase brief, task context, D1–D8, repository rules and targeted source inspection |
| Counts | 0 Blocking, 5 Serious, 4 Moderate, 1 Minor |

The seven areas are present. The handoff still allows two different answers about which account pays for the same run. Resolve the conflicts below before architecture. Q1 remains with the user.

## Scope trace and missing items

The request has six enumerated topics plus the governing requirement for simultaneous use. The draft separates status and admission as its seventh area. Line references below are to `task-description.md` unless another file is named.

| Requirement of record | Section and criteria | Assessment |
| --- | --- | --- |
| Select the API home from the account route, keep subscription ambient | Scope 81–83, FA-2.1–2.8, FA-3.2, FA-4.6–4.7 | Explicit. Add the route check for an already saved, inactive key in F3. |
| Settle provisioning, managed storage preferred | Scope 84–86, FA-1.1–1.8, D-P1–2 | First save is supported. Clarify first confirmation and failure recovery. |
| Pass CODEX_HOME to every API process | Terms 59–61, FA-4.1–4.7 | Includes sessions, resumes, lanes, catalog, background, probes and credential actions. Exceptions conflict in F1. |
| Independent credentials, status and simultaneous use | FA-2.1–2.4 and FA-3.1–3.5 | Missing admission during the other home's transition, F4. |
| Separate usage and plan limits | FA-5.1–5.6, D-P6 | Covers restart and history. Correct the discovery and cache evidence in F7. |
| Remove the false ChatGPT warning | FA-6.1–6.10 | Core change covered. Additional account visibility comes from `context.md:68-70`. See F5–6. |
| Migrate an already activated ambient key | Terms 56–58, FA-7.1–7.8, Q1 at 303–317 | User choice remains open. Recovery and state boundaries need F2. |

No entire topic is missing. The exclusions at 103–104 match the request and `context.md:74-77`. No multi-subscription or Claude-model work is authorized. The gaps concern specific paths through the topics above, especially `context.md:27-29,59-72`.

## Findings

1. **Serious — An API lane or resumed session can still use the wrong home.** `task-description.md:178-186,240,294,311-313`. With a completed migration and an API sign-in still ambient, AC-4.3 infers API from ambient for an unselected lane. AC-4.5 also leaves an old API session eligible there if admitted. Both undermine AC-4.1 and AC-7.3. The account type alone cannot establish which key pays. `codex-lane-composition.ts:151-164,175-183` derives the provider from type and compares the prior provider. `workspace-provider-profile-resolver.ts:362-380` currently rejects a home mismatch. Require one result for mismatched resumes and unselected starts after separation. Preserve compatible ambient defaults and refuse safely where no valid selection exists. Exercise explicit API, unspecified, resumed, catalog and preflight paths with both homes reporting API, and with only the managed home ready. Keep the selection interface with architecture.

2. **Serious — Partial migration can destroy its own recovery condition.** `task-description.md:56-58,238-245,297,305-313`. Provisioning can succeed before activation fails. An account now exists, so the definition loses legacy eligibility even though AC-7.2 and AC-7.7 require it after failure. Saving new input can also invalidate existing consent. `codex-home-auth.service.ts:166-168,255-260` and `codex-activation-state.ts:74-77` show the slot change clears markers across homes. Define observable pending, failed, retried and completed behavior across restart, including which connection remains usable and whether the offer persists. Include failure of a later confirmed step if applicable. Bound FA-2–4 and NFR-5 to the right state and condition line 110 on explicit consent. This requires no choice among Q1 options.

3. **Serious — A saved but inactive key can miss provisioning entirely.** `task-description.md:56-58,121-134,153-155`. An existing store-only user with ChatGPT ambient has neither an API account nor legacy activation. Activation without another save is outside AC-1.1 and AC-1.8. `api-key-methods.ts:289-294,331-345,352-357,416-420` supports separate activation and distinguishes absent, signed-out and ChatGPT states. Specify a safe activation path without re-entry for that case. For a fresh first save, state the expected result for store-only versus combined activation, including the confirmation before a route exists. Require no ambient activation and no spurious stale-confirmation loop. Check retry after storage succeeds and activation fails.

4. **Serious — RK-1 can pass AC-3.3 while blocking the other connection.** `task-description.md:152,167-171,276`. The test admits a new start only after the transition. Hold a ChatGPT login open and attempt an API start, status read and otherwise valid confirmation during it, then reverse roles. Require unrelated readiness, revision and admission to survive, while stale same-home actions still fail. `codex-home-auth.service.ts:72-87,108-130,150-153,214-216,264-270` shares pending, evidence and revision per storage. Even alternating reads can advance the revision. `auth-status-cache.ts:257-266` also marks reads stale during transitions. A shared implementation is acceptable only if these observable checks pass.

5. **Serious — RK-7 overturns the design exemption for the proposed Codex Accounts tab.** `task-description.md:94-95,109,222,282,321-327` and `decisions.md:11`. The existing tab belongs to a connection drawer. `connection-drawer/connection-kind.ts:42-55,57-70` excludes Accounts for native API and OAuth, the Codex kinds in `codex-provider-entry.ts:35-39,52-56`. `connection-detail-drawer.component.ts:102-104,200-201,244-246` and `accounts-tab.component.ts:52` supply Claude behavior. A reachable Codex Accounts view adds a surface even if it reuses rows. Putting Codex controls inside the Claude drawer would change that drawer's scope. Retain the visibility requirement from context, correct the handoff and have the orchestrator reopen D4 for design, prototype, cross-side review and Gate 1.7 before architecture (`plugins/ptah-core/skills/orchestration/SKILL.md:75-80,127`). A purely additive view alone does not trigger a parity inventory. Reassess if an existing surface is redesigned or rebuilt (lines 90–93). Preserve Claude actions unchanged.

6. **Moderate — Confirmation rules can hide a real replacement.** `task-description.md:217-218,224,266,311-313`. AC-6.1 rules out any ChatGPT sign-out language even if an external ChatGPT login occupies the API home. AC-6.2 prohibits reporting replacement of an actual ambient API login after a migration that leaves it there. Existing A/B copy at `codex-connection-confirmation.ts:140-167` distinguishes the affected account. Scope the prohibition to false cross-home consequences. Test each target with an unexpected occupant and show the actual local effect, billing and affected consumers. Qualify the single-connection promise at 266 since even an API-only user can see new provisioning and copy.

7. **Moderate — The usage evidence points to the wrong discovery and cache paths.** `task-description.md:32,43,194,201-203,284-285`. `codex-home-registry.ts:102-108` is distinctRoots. Import calls distinctUsageRoots at **147–180** via `codex-account-ref.service.ts:47-61`, skipping absent session roots. RK-9's 91–98 verifies general enumeration only. AC-5.4's cited helper and identity check are partial evidence. Actual conflict and deduplication handling is `codex-usage-roots.ts:124-151,157-164`. RK-10 describes the default reader as the entire service. Electron attaches a shared client at `codex-runtime-composition.ts:293`. `codex-account-usage.service.ts:315-320,347-369` supports an explicit home and refuses unsupported explicit reads. Line 710 is the default probe. Trace card selection through `provider-rpc.handlers.ts:272-301`, including the legacy merge. Require two readable session roots for the positive import case. Test interleaved refresh, missing data and stale responses using home-specific evidence. Equal window values alone cannot prove a mix-up. Avoid requiring a new cache or a new API card.

8. **Moderate — D-P9 permits a silent return to shared-home activation.** `task-description.md:133,156,188,257-258,299`. `CLAUDE.md:72-89` establishes Electron priority and compatibility. It does not authorize downgrading a separated user when store access is absent. Distinguish a host that never advertised account support from failed or missing storage on a capable host. Keep compatibility, reject automatic single-home fallback under this rule, and require safe refusal on loss of access. Any deliberate host exemption needs explicit scope and a test for each case.

9. **Moderate — Some failure assertions cannot reliably distinguish success from damage.** `task-description.md:62-64,129-133,150,155,256`. File lists and timestamps can change through legitimate simultaneous use. Compare isolated fixtures and observe target writes, account type and admission without inspecting credentials. AC-1.7 promises cleanup even after access is lost. `provider-account-route.ts:147-156` preserves inaccessible, replaced or nonempty paths. Bound cleanup to an owned, empty, accessible leaf and test retry without adoption. The root is canonicalized at 91–92, with managed parent checks at 72–105. Scope NFR-4 accordingly. For AC-2.2/2.7 distinguish failed probing before login, unconfirmed ownership after login and failed logout after deletion. `api-key-methods.ts:407-420` exposes these distinct outcomes. Do not report a verified sign-out or activation failure when the final state is unknown.

10. **Minor — Correct the remaining source attributions.** `task-description.md:11,32,40-41,44,253`. The default path example is conditional as line 54 recognizes (`codex-lane-composition.ts:131-140`). Catalog accepts an explicit home at 238–247, lane status falls back only when absent at `codex-app-server-lane.adapter.ts:357-365`, and `codex-auth.service.ts:22-27` preserves injected homes. Cite the actual ambient callers at adapter 309, 333, 400–402 and composition 423. NFR-1 cites Gemini handling at `api-key-methods.ts:260-262`. Use Codex lines **387–390,400–420** and `codex-home-auth.service.ts:175-176` for safe errors. The current citations could steer changes or tests toward unrelated branches.

## Decisions

All review recommendations are reversible at the next document round. Each row compares the proposed constraint with its alternative. Findings above identify the rejected portions.

| Constraint | Origin | Decision and evidence |
| --- | --- | --- |
| Route selection, concurrent admission, API child environment, billing attribution and true UI effects, FA-2–6 | user-requested | Keep across every consumer in lines 32–44. Reject ambient exceptions after separation, F1 and F4. |
| Managed storage under the root, profile-based directory, provider ID, owner-only creation, collision refusal and route revalidation, AC-1.1–1.6, AC-2.6, AC-4.6, NFR-4 | user-requested preference and project-rule | Keep existing conventions from `context.md:31-42,79-84`. Treat the exact layout as evidence of reuse. Test independence from label input, since an arbitrary label can coincidentally overlap an opaque ID. Bound cleanup and link checks per F9. |
| D-P1 automatic first save versus mandatory Add | lane-proposed | **Uphold.** `accounts-tab.component.ts:52` fixes Claude. `provider-account-rpc.handlers.ts:267-273` invokes add, which fixes Claude at `provider-account.service.ts:224-226`. Separate addCodexAccount exists at 228–231. Auto provisioning avoids an extra creation flow even with D4 reopened. Replay at 233–238 assumes the same request identity. Test simultaneous first saves too. |
| D-P2 one account versus several | lane-proposed | Keep for this task. One slot at `api-key-methods.ts:351-355,379-381` supports the limit. No global ban on future profiles. |
| D-P3 subscription stays ambient versus moving both | user-requested | Keep per `context.md:59-60`. Honor host configuration. |
| D-P4 explicit selection versus inferred connection, RK-3 | lane-proposed | Accept explicit API selection and backward-compatible defaults where valid. Reject unconditional ambient inference, F1. The existing selection at `codex-lane-composition.ts:151-160,214-223` selects an executable. It supplies no payer choice. |
| D-P5 no ambient file import versus copying configuration | lane-proposed | Keep as a bounded migration safeguard given `context.md:86-90` and RK-5. The rule forbids secret access by agents. Excluding all configuration is a conservative product choice. Preserve normal target-scoped probes. |
| D-P6 retain history versus rewriting it | lane-proposed | Keep. Usage references depend on route and profile, `codex-account-ref.service.ts:51-66`. |
| D-P7 legacy continuity versus forced update | lane-proposed | Keep continuity and explicit consent, contingent on F2. Keep external-account re-entry separate from Q1 because no saved key exists in AC-7.5. |
| D-P8 retain account on key deletion versus removing history | lane-proposed | Keep the account and home. Claim changes can drop import roots at `codex-usage-roots.ts:142-149`. Limit logout to proven ownership and handle partial failure, F9. |
| D-P9 and NFR-6 | project-rule for compatibility, lane-proposed for fallback | Keep Electron-first shared compatibility. Reject blanket shared-home behavior, F8. |
| Settings rows, independent status, migration entry and warning scope | project-rule from `context.md:68-72` for visibility, lane-proposed for exact presentation | Keep visibility and truthful effects. Reject the no-design assumption, unconditional suppression and unchanged-copy promise, F5–6. |
| Secret and label protection, NFR-1 and NFR-3 | project-rule | Keep `context.md:86-90`. Correct NFR-1 evidence per F10. |
| Backend-only paths, masked hints, safe refusals, NFR-2 and NFR-5 | project-rule for existing boundaries, lane-proposed for expanded checks | Keep for changed flows. Use public results and synthetic fixtures. Reject silent ambient fallback. |
| Test method, screenshots, NFR-7 | project-rule for scoped verification and Electron evidence, lane-proposed for exact test doubles | Keep both themes, before/after evidence and template checks under `CLAUDE.md:16-19,63-70,77-89`. Leave instrumentation to testers. |
| Multiple subscriptions and Claude account changes | user-requested exclusions | Preserve existing behavior, including Claude Add and named admission. |

### Architecture boundary and parity

Keep observable error semantics, existing public result contracts, durable home binding and route validation. Move the following choices to the plan or test strategy where they are not already established contracts.

- Lines 62–64, 127–134 and 182 prescribe timestamp comparisons, literal layout, storage ordering assumptions and a spawn spy. Use the existing layout as reference, make the partial-save case conditional, and require evidence of each child's actual environment. See F3 and F9.
- Lines 153–156, 170, 185–187 and 243 prescribe exact internal error spellings, a fixed message and a persistence field. Distinguish existing public codes and resume compatibility from new mappings. Chat and lane already use different safe messages at `codex-runtime-composition.ts:864-866` and `codex-lane-composition.ts:331-333`. Test the correct target, refusal reason and path privacy. See F1 and F9.
- Lines 203, 276, 278 and 285 describe current data structures and risks. Keep the behavioral checks. Leave queue partitioning, selection transport, deduplication and cache design open. A particular admission port is optional. See F1, F4 and F7.

Preserve store-only, separate activation, external consent and withdrawal, owned versus unowned deletion, safe resume refusal, existing usage history and valid unselected lanes. AC-2.4 alone does not exercise consent. Add an explicit confirm/stop check with no saved key against `api-key-methods.ts:296-303,346-349` and `codex-home-auth.service.ts:161-164`. No removal is approved.

## Feasibility and citation audit

Checked the draft's file and line references, including repeated short forms. F5, F7, F9 and F10 record corrections or limits. The remaining anchors support the following claims.

| Evidence checked | Result |
| --- | --- |
| `context.md:3,21-23,25-29,59-60,76-77,79-84,86-90,96`, `task.md:10`, `decisions.md:8,11-12` | Priority, ambient sharing, scope, recommendation, security, L estimate and gate mode match. D4 is recorded accurately but its premise fails. |
| `provider-account.types.ts:12-16`, `provider-account-route.ts:50-61,66-123,147-156`, `provider-account.store.ts:358-363,385-389`, `provider-account.service.ts:123-177,228-238` | Provider, identity, creation, recorded ambient collision, Claude precedent and replay verified. Collision SQL checks registered ambient routes. Also verify live identity via `codex-home-registry.ts:63-78`. |
| `codex-account-admission.port.ts:26-27,40-47`, `codex-home-registry.ts:63-108,110-120` | Launch path private. Repository search found only the port declaration for admitCodexRoute. Registry resolves and enumerates, subject to F7. |
| `api-key-methods.ts:210,289-316,323-349,363-374,379-381,438-442`, `interactive-login-methods.ts:60-67`, `auth-status-cache.ts:254-259` | Dispatch, confirmation checks, slot operations, ambient status and login verified. RPC registrations start at 203 and 437 for save and delete. |
| `codex-home-auth.service.ts:47-55,72-87,108,112-219` | Snapshot and home parameters exist. Shared mutable state remains the RK-1 issue. |
| `workspace-provider-profile-resolver.ts:324-328,362-380`, `codex-lane-composition.ts:131-140,151-169,175-211,238-247,331`, `codex-runtime-composition.ts:864-866,1120-1139,1153-1165` | Chat, lane, catalog, safe refusal and background paths verified. Electron also injects its credential check at `codex-lane-composition.ts:401-408`. |
| `codex-usage-roots.ts:40-45,54-64,83-120`, `codex-account-usage.service.ts:240-269,710` | Process-local claims, safe logging, partial coverage, injected default and legacy probe verified. F7 distinguishes active paths. |
| `codex-connection-confirmation.ts:119-128,137-175,196-220` | Mask, affected list, billing and A/B/C/E/F/H branches match. Current billing text says every request, so check narrowed API billing in all applicable dialogs. |

## Testability and five logic questions

Each area has all three case types required by `phases/plan.md:16,23`. The issues above concern the expected results and preconditions.

| Area | Normal | Invalid | Dependency failure |
| --- | --- | --- | --- |
| FA-1 | 1–4 | 5–6 | 7–8 |
| FA-2 | 1–4 | 5–6 | 7–8 |
| FA-3 | 1–3 | 4 | 5 |
| FA-4 | 1–4 | 5–6 | 7 |
| FA-5 | 1–3, 6 | 4 | 5 |
| FA-6 | 1–7, 10 | 8 | 9 |
| FA-7 | 1–5, 8 pending | 6 | 7 |

1. **Silent failure** — a lane can start successfully under the wrong API account (F1).
2. **Unexpected user action** — activating a previously stored key has no first-save trigger (F3).
3. **Wrong-answer input** — two API homes with identical account types defeat type-only routing (F1).
4. **Dependency loss** — missing storage must fail closed. A failed or malformed final probe cannot establish the outcome of a completed write (F8–9).
5. **Missing behavior** — recovery after partial migration and admission during the other home's login lack decisive tests (F2, F4).

## Unresolved items and verdict

**Q1 remains user-reserved.** Lines 303–317 offer A, reuse the saved slot, B, move with confirmed ambient sign-out, and C, re-enter. The author recommends A. AC-7.8 explicitly waits. This review selects no option. AC-7.5 covers a separate case with no stored credential.

No account label appears in a home path in the draft or this review. No criterion instructs an agent to read credentials, token files or a keyring. Product operations in Q1 are distinct from agent access. Use simulated credential boundaries for verification. RK-4 remains an architecture verification item. No runtime credential isolation, rendered UI or project checks were attempted in this document-only review.

**REVISE.** Return F1–F10 to the author and reopen D4 with the orchestrator. Recheck the revised document at Gate 1. Keep Q1 separate from approval of this review.

## Revision 1 — p2c-doc-review · Gate 1

**REVISE** · completed revise rounds 1 of 2 · one round remains

Reviewed `task-description.md:1-511` (round 1) and the read-only `comparison-claude-vs-codex-accounts.md:1-369` against `context.md:25-90`, `decisions.md:16-28` and source. Independent Codex reviewer of Claude-family work. The round-0 text above is historical. D9–D11 and D18–D19 are settled.

**Current findings** — 0 Blocking, 3 Serious, 3 Moderate, 1 Minor. F11–F16 must be fixed for this gate. F17 can travel with the architecture handoff. No change to the comparison file is requested. Record corrections in the requirements.

### Round-0 disposition and Claude parity

All ten received edits. Six close their original issue. Four still leave conflicting outcomes. Line numbers in this table refer to revision 1.

| F | Status | Evidence and parity check |
| --- | --- | --- |
| 1 | Open in part | 250–282, 346, 452 adapt Claude's stored binding and distinguish new, explicit and unselected lanes. The matrix gives a definite result for two API homes, catalog and preflight. The legacy resume exception still conflicts with admission and attribution. See F12. |
| 2 | Open in part | 81–89, 344–354, 455, 458 adapt Claude's provision-then-authenticate recovery. An account survives failure, and the saved-slot path has a restart boundary. The new-input path breaks the promised legacy recovery. See F11. |
| 3 | Fixed | 162–183, 200–201, 449 adapt Claude Add before sign-in. Separate activation provisions an inactive saved key without re-entry, combined activation confirms once, and store-only creates nothing. Retry and replay are explicit. |
| 4 | Fixed | 222–242, 430, 443 reuse route exclusion. Both directions require status, admission and commands while the other transition is open. Alternating reads and same-home stale actions are covered. Preserve the existing same-home test per F16. |
| 5 | Fixed | 323–329, 356–375, 461–462, 485–490 implement D9 and D11. The additive Accounts view goes through design, prototype, cross-side review and Gate 1.7. No inventory. S1–S3 are shared, S4 excluded. See the separate S1 test defect in F15. |
| 6 | Open in part | 309–325, 419–420 adapt Claude's affected-account scope and qualify the single-connection promise. The replacement statement still covers actions that leave the occupant alone. See F14. |
| 7 | Fixed | 55–56, 286–303, 438–439 now identify import, deduplication, shared reads, legacy merge, restart and late responses. Reuse spend-only owners. F12 covers the new resume interaction and F17 corrects the expanded caller claim. |
| 8 | Fixed | 53, 215, 267–269, 388, 442, 457 reuse Claude's capability split. Only an unsupported host keeps single-home behavior. A capable host with failed or missing storage refuses. |
| 9 | Open in part | 94–99, 183, 209–214, 386 reuse bounded leaf cleanup and distinguish unconfirmed login and logout outcomes. The pre-login refusal and unowned delete branches still need precise expectations. See F14. |
| 10 | Fixed | 17–18, 50–52, 57, 251–254, 383 correct the conditional default, injected homes, actual adapter calls and Codex error handling. FA-4 requires route propagation as in Claude. See the distinction between contract and wiring below. |

All seven user topics are traceable in 117–138 and FA-1 through FA-7. Home selection maps to FA-2/4, provisioning to FA-1, child environments to FA-4, simultaneous independent use to FA-2/3, attribution to FA-5, Settings to FA-6 and migration to FA-7. FA-8 adds the shared-code constraints. The comparison's five reuse and four adapt classifications fit. I found no duplicate Codex implementation of an applicable Claude mechanism. One-way separation addresses a Codex-specific loss of evidence.

### Revision-1 findings

11. **Serious — A failed migration can lose ambient admission before the declared commit point.** `task-description.md:182,200–201,211,345,348,350,352,354`. Start with ambient external consent and no saved key. AC-7.5 requires input. A combined save invalidates all markers before storage, including that consent. Fail provisioning or login, or exit before the API marker is written. AC-7.7/9 promise legacy admission and a migration offer, while the state definition now gives neither. The same problem occurs when replacing a legacy key. Even a failed slot write can follow invalidation. See `codex-home-auth.service.ts:161–168,184–208,256–260` and `codex-activation-state.ts:73–78`. Separate unchanged-slot D10 from input that changes the slot. Specify admission, retry offer, truthful storage result and restart on both sides of invalidation. Require safe reactivation without restoring obsolete consent. Test failure before and after storage, including re-entry and combined save. Keep the ambient credential untouched.

12. **Serious — A permitted legacy resume has two different usage owners.** `task-description.md:90–93,239,250–255,265–267,280,297–301,346,452`. With both homes admitted, AC-4.5/8 explicitly resume the old API conversation in the ambient home. AC-3.2 reads only the API home and AC-5.1/3 assign every subsequent API turn and session/lane owner to it. AC-5.6 covers only past spend. This can show a new charge under the wrong home or lose the owner match. Existing session matching uses the execution home and rejects conflicting keys at `plan-limits-snapshot.service.ts:514–517,560–576`. Preserve the Claude binding rule (`chat-slash-command-router.service.ts:139–152`). Define the narrow verified-resume exception throughout admission, child environments, usage, spend and affected consumers. Test simultaneous fresh and resumed API turns with distinct references, including after restart. Require refusal on invalid binding or missing required evidence. A stored binding must never become a fallback for a fresh start.

13. **Serious — External consent can succeed without making the connection usable.** `task-description.md:86–87,203,216,353,459`. After separation and key deletion, let the managed home hold an externally signed-in API account. AC-2.9 permits confirm and stop. Confirmation writes only `activeAccountConfirmed`, yet readiness requires `ptahActivated` exclusively. The two flags are mutually exclusive (`codex-activation-state.ts:6–8,24–29`). Current admission accepts either with a live API probe (`codex-home-auth.service.ts:116–122,161–164`). Require readiness and admission after explicit consent on the selected home and refusal after withdrawal, including restart. Distinguish a new valid consent from mere marker loss. Never retarget the ambient home.

14. **Moderate — Some warnings and results still assert effects that cannot occur.** `task-description.md:202,214,310–314,318,324–325,344`. With ChatGPT in the API home, deleting an inactive saved key leaves ChatGPT intact. AC-6.8 says a key action replaces it. The unowned D branch returns deletion with logout unchanged, while AC-2.7 lists only skipped or failed. An unknown probe or missing login dependency can refuse before any attempt with activation unchanged. See `api-key-methods.ts:317–345,357,400–420` and `codex-connection-confirmation.ts:176–195`. Limit replacement language to actual activation, keep D/I and store-only effects truthful, and distinguish preflight refusal from attempted failure and unconfirmed success. Limit legacy shared-home copy to actions that still target that home. Test the no-saved-key migration separately from AC-7.1's saved-key text.

15. **Moderate — The S1 identity test would send an invalid request.** `task-description.md:368–369,408` and `comparison-claude-vs-codex-accounts.md:19,308,321`. AC-8.2 sends provider `claude` to every method. The strict `provider:revealAccountEmail` schema accepts only a profile ID (`provider-account-rpc.schema.ts:100,166`). Adding a provider yields INVALID_PARAMS before the handler (`provider-account-rpc.handlers.ts:337–355`). The actual handler checks the profile at 395–405. Use each existing method's valid shape, including a Claude profile fixture for reveal, and assert existing malformed-input refusals separately. Scope wrong-provider to methods with that guard, including ambient status at 415–418. Preserve all existing Claude specs unchanged as required by line 408.

16. **Moderate — A same-home regression test is incorrectly marked for change.** `task-description.md:233–234` and `comparison-claude-vs-codex-accounts.md:84`. Both peer admissions and the pending transition use the identical home in `codex-home-auth.service.spec.ts:278–290`. This pins same-home exclusion across service instances, exactly what AC-3.4 retains. Keep these assertions. Add a second physical home for AC-3.3 and exercise alternating reads under AC-3.5. Changing the existing test to allow a second provider on the busy home would weaken the lock.

17. **Minor — The owner and test inventories overstate what is missing.** `task-description.md:56,293,299` and `comparison-claude-vs-codex-accounts.md:79,244–249`. The three listed calls omit the home, but Electron passes it at `codex-runtime-composition.ts:924–931`, chat at `codex-chat-host-ports.ts:265–270` and session matching at `plan-limits-snapshot.service.ts:514–517,566–568`. Also classify the defaults at `provider-owner.resolver.ts:387,415`. The spend-only path is `plan-limit-owner-discovery.service.ts:717–721,766–777`. Lines 752–764 describe the neighboring helper. A child spawn already asserts a profile home distinct from the host environment at `codex-app-server-process.spec.ts:990–1012`. The gap is end-to-end account-route coverage for every process kind.

### Comparison and citation checks

- `codex-home-coordinator.ts:70,80,84,148,213` and `codex-home-coordinator.spec.ts:87–104` confirm separate simultaneous reservations. The class has production wiring at `register-providers.ts:131–158` and an epoch read at `codex-home-registry.ts:326`. No production reservation, lease or currentness caller surfaced. The comparison's qualified claim at line 17 holds.
- `provider-account.service.ts:228–259` derives a stable profile ID and checks provider, label and removal on replay. Only spec callers surfaced. `provider-account.service.spec.ts:109–115` covers both IDs, while 161–175 tests successful replay with openai-codex and conflict with codex-api. The auxiliary methods at 317–353 also have only spec callers.
- `codex-account-admission.port.ts:25–34,40–47` declares the field and method. Searches found no implementation or production route consumption. Comparison lines 47 and 293–295 correctly describe a field and work to do. The stronger claim that Codex already delivers this admitted route to every child is false. Claude supplies its directory at `provider-account.service.ts:136–175`, `claude-cli.adapter.ts:279` and `claude-certified-launch.ts:396`. The comparison leaves background coverage open.
- Corrected launch anchors hold at `codex-lane-composition.ts:131–140,151–183,238–247,402–407,423`, `codex-app-server-lane.adapter.ts:309,333,361,400–402`, `codex-auth.service.ts:22–27`, `workspace-provider-profile-resolver.ts:324–335,362–380` and Electron `codex-runtime-composition.ts:857–867,1120–1165`. The headless consumer and fallback appear at lines 53 and 269, matching `codex-lane-runtime-composition.ts:140–155,165–172`. Host support must be determined independently of store availability. Comparison lines 264–268 alone would conflate the cases. See `register-providers.ts:151–154`, `codex-home-registry.ts:236–241,334–340`, `register.ts:360–402` and `agent-process-manager.service.ts:1146–1154`.
- Import and card evidence checks out at `codex-home-registry.ts:147–187`, `codex-account-ref.service.ts:47–62`, `codex-usage-roots.ts:109–164`, `codex-runtime-composition.ts:293`, `codex-account-usage.service.ts:347–367,710` and `provider-rpc.handlers.ts:272–301`. NFR-1 now points to Codex at `api-key-methods.ts:387–390,400–420` and `codex-home-auth.service.ts:175–176`. Apply NFR-4's parent checks from the canonicalized root through managed parents (`provider-account-route.ts:72–105`). Cleanup is bounded at 147–156.

### D19 check

| Condition | Result |
| --- | --- |
| 1. Claude identity | Partial. Lines 408 and 390 plus AC-8.2–6 cover unchanged specs and three new tests. Apply “unchanged” to the entire existing specs, even though AC-8.6 mentions only expectations. F15 prevents the S1 proof as written. S2 covers both provider inputs, rows, actions and calls. S3 preserves the Claude list. |
| 2. Visual evidence | Covered by AC-6.10 and NFR-7, lines 327 and 389. Claude Accounts joins both themes before and after in isolated Electron. |
| 3. Exclusion | Covered by AC-8.4/5, lines 371–372. Both native IDs map to api-key (`native-connection-ids.ts:17–18,35–36`, `connection-kind.ts:49–55,66,73–82`). Apply the ID rule where the drawer has the connection and computes tabs at `connection-detail-drawer.component.ts:241–246`, retaining the support and session guards. Pass the provider at 102–104. Exercise the actual drawer, including negative cases. Comparison lines 86 and 323 incorrectly require changing `overview-tab.component.spec.ts:758–762`. Its sole API fixture is gemini-api. It also checks antigravity-cli classification. |
| 4. Further Claude changes | Covered by AC-8.8 and lines 496–499. Leave any behavior change out pending the user's word. AC-8.7 keeps S4 out and requires a separate Codex row. |
| 5. Whole diff | Covered as an explicit review acceptance check at 412, 436 and 508–510, outside FA-8. List every changed Claude path and the test proving unchanged behavior for each. |

### Decisions

| Risk | Evidence, alternatives and disposition | Reversible |
| --- | --- | --- |
| RK-11 | Real and critical. A non-stale unknown probe clears the marker at `codex-home-auth.service.ts:253–261`. Comparison 147–164 and C2 alone cannot distinguish failed first activation from completed separation followed by marker loss. D-P10, AC-7.9/10 and NFR-5 supply the necessary one-way outcome. Pass the mechanism to architecture. Require durable completion evidence surviving marker loss and restart, with refusal on unreadable evidence. The current strict record at `codex-activation-state.ts:10–29` contains only generation and live markers. Do not assume they suffice. Demonstrate crash consistency and an unknown probe followed by restart with ambient still admitted at Gate 2. F11 concerns the separate pre-completion case. | Evidence format yes. Silent fallback is excluded. |
| RK-12 | Real. Changed label conflicts at `provider-account.service.ts:246–255`. A crash after mkdir and before insert bypasses cleanup (`provider-account-route.ts:117–121,145–156`, `provider-account.store.ts:358–363,393–397`). AC-1.3/5/10 and RK-12 require a usable retry without adoption or duplication. Pass the recovery design to architecture. Require a concrete escape from repeated EEXIST and a rename case if offered. Replaying the same Add alone cannot recover. | Recovery design yes. |
| RK-14 | Real potential lost update. Both mutations replace the entire record at `codex-activation-state.ts:57–78,93–104`. AC-3.3 and RK-14 suffice if serialization covers read, modify and persist across writers, including reconcile and invalidation. Serializing only final writes can still lose changes. Keep long-running transitions independent. Test independent marker updates and global invalidation separately. | Coordination mechanism yes. |

### Five logic questions and unresolved work

1. **Silent failure** — An ambient resume may run correctly while its spend is assigned elsewhere (F12).
2. **Unexpected action** — Confirming external use after deletion can leave the card permanently unready (F13).
3. **Wrong-answer input** — A valid Claude profile plus an extra provider field tests only parse rejection (F15).
4. **Dependency loss** — Interrupting migration after slot invalidation can leave no admitted home (F11).
5. **Missing behavior** — Non-replacing actions and same-home exclusion need the precise checks in F14 and F16.

The handoff at 491–510 correctly reserves three evidence checks for Gate 2, each with file and line references. Determine whether Electron windows share IStateStorage, whether Claude background runs consume named routes, and whether cli-engine registers the account store. RK-3 and RK-4 also leave transport and keyring isolation open. None is asserted as settled. No user decision needs reopening. This was a static document and source review. No project checks, runtime credential tests or rendered UI checks were run.

**REVISE** — Correct F11–F16 before design. F17 and the implementation choices for RK-11, RK-12 and RK-14 can pass to architecture. One revise round remains.

## Revision 2 — p2c-doc-review · Gate 1

**APPROVED** · completed revise rounds 2 of 2 · proceed to design

Independent Codex review of the Claude-family revision, `task-description.md:1–607`. The earlier verdicts apply to earlier drafts. No outstanding requirement needs a user decision. The concrete failure cases now determine what design must show. In particular, **starting the slot change can end ambient admission even if the new key is never saved**.

### Findings 11–17 and source checks

**F11 fixed** — Terms 84–108, AC-1.7/9, FA-2 at 226–229, AC-7.2/5/7/9/12 and D-P12 at 530. The source premise holds. In `codex-home-auth.service.ts:157–176`, save clears all markers before invoking the storage callback. That callback writes the slot at `api-key-methods.ts:375–385`. The follow-up checks generation, revision and the final probe before recording ownership at `codex-home-auth.service.ts:184–208`. A saved-slot activation instead clears only the target marker and sets it last at 168–172 and 210–212. Reconciliation at 253–260 can independently remove inconsistent evidence.

Provisioning first is feasible. `provider-account.service.ts:228–255` can create or replay the account without a key. Resolve and validate that route before entering the mutating transition, including its reconciliation. Keep AC-1.6's single confirmation and recheck identity and revision. This protects provisioning failures. It cannot preserve admission through an attempted slot replacement. AC-7.12 correctly handles that loss without restoring obsolete consent.

| Stop point at 420–424 | Observable result and recovery |
| --- | --- |
| Before mutation | Unchanged storage and activation, legacy admission and offer survive restart. |
| Invalidation fails | No new key saved. Refuse while storage is unreadable. On restart use durable evidence, legacy if intact, otherwise the invalidated state. |
| Invalidation succeeds, slot write fails or process exits before it | No admission. On restart offer activation of the surviving saved key or entry, with fresh ambient consent possible only before separation with no saved key and a live external account. |
| Saved, activation failed or ownership unconfirmed | Report saved separately. Retry the saved key in the managed home. A successful login with an unverified final marker is unconfirmed. |
| Activation durably completed | Separated across restart, no migration offer. |

The table covers both input cases. Invalidation failure and failure to persist the **final** marker are different. `codex-activation-state.ts:73–104` distrusts failed updates and `codex-activation-state.spec.ts:64–75` exercises a write followed by an exception. Gate 2 must distinguish a durable commit from a failed acknowledgement under RK-11. An in-memory flag or a successful login alone cannot prove completion.

**F12 fixed** — 109–113, AC-3.2, AC-4.1/5/7/8/10/11, AC-5.1/3/6/8, AC-6.2/3, NFR-5, RK-2 and D-P13. A valid ambient API binding plus current ambient admission carries the resume through child environment, usage, session and lane owners, spend and affected consumers, including restart. Invalid evidence refuses. A fresh start cannot borrow it. The matrix at 315–324 and concurrent test at 349 distinguish the two payers. `chat-slash-command-router.service.ts:133–169` separates resume from selection. `plan-limits-snapshot.service.ts:514–517,560–576` also requires a matching discovered entry. Gate 2 must preserve the ambient match without folding that spend into the managed card.

**F13 fixed** — 93–98, 229, AC-2.9, AC-3.8/9, AC-7.10 and D-P11. The premise holds. `codex-activation-state.ts:6–8,24–29,62–68` enforces exactly one true flag per stored marker. A missing marker supplies neither. `codex-home-auth.service.ts:116–123,161–164,275–279` requires a current, nonbusy API account and either activation with a saved key or consent with a missing key. Withdrawal removes consent. Marker loss alone grants nothing and never retargets a fresh start. The restart tests now match this rule.

**F14 fixed** — FA-2 at 226–230, AC-2.7, FA-6 at 355–361, AC-6.2/7/8/13 and AC-7.1/5. Activation can replace a local ChatGPT sign-in. D leaves it alone, I skips logout and store-only changes no occupant. C can also skip logout if ownership cannot be proved. The full result list in AC-2.7 governs the shorter UI summary in AC-6.13. See `api-key-methods.ts:317–357,363–385,400–420` and `codex-connection-confirmation.ts:168–203`. A missing login service refuses standalone activation up front. A combined save can report saved plus failed/unavailable. Successful login without ownership proof reports unconfirmed. The two migration texts now have separate tests.

**F15 fixed** — AC-8.1/2/6. `provider-account-rpc.schema.ts:100,166` accepts only a profile ID for reveal. `provider-account-rpc.handlers.ts:348–356,399–401` distinguishes invalid parameters from missing profile and unproved identity. The five provider guards at 363, 374, 418, 448 and 478 match the criterion. Use an open workspace for methods checking the root first and a still-unsupported provider for negative tests.

**F16 fixed** — FA-3 at 260–264 and AC-3.3–5 explicitly retain `codex-home-auth.service.spec.ts:278–290`. Both peer checks and the transition use the same home. Add distinct-home concurrency and alternating-read tests separately. **Accept correction 1** to comparison line 84. The test cannot establish cross-home blocking.

**F17 fixed** — 59, 62–72, 282–297, 332–344 and 586–591 now distinguish existing behavior from missing callers. **Accept both parts of correction 2** to comparison lines 248 and 79.

- `plan-limit-owner-discovery.service.ts:535,717–721,766–777` uses `spendOnlyEntry`. Lines 752–764 describe `apiKeyEntry`. Discovery, `provider-owner.resolver.ts:655` and `lane-owner.resolver.ts:146–148` omit the home. The defaults at 387 and 415 have no identified production Codex API caller. Electron passes the home at `codex-runtime-composition.ts:924–931` and `codex-chat-host-ports.ts:265–270`, as does session matching above.
- `codex-app-server-process.spec.ts:988–1012` asserts a child profile home distinct from the host setting. It leaves route-to-spawn coverage across process kinds open.
- Production registers the coordinator and reads its epoch at `register-providers.ts:131–158` and `codex-home-registry.ts:326`. Searches found no production reservation, lease or currentness call through it, no production Add or pick-helper callers and no implementation of `admitCodexRoute`. The declaration at `codex-account-admission.port.ts:25–34,40–42` cannot propagate a home to a child by itself.

### Size, contradictions and decisions

The review responses at 544–560 duplicate the criteria. The owner inventory appears in 59, 344, 560 and 586–591. The RK-11 condition repeats at 510 and 580–585. Length alone warrants no finding. The following wording conflicts have determinate answers from the detailed criteria. None requires another requirements round.

| Decision | Conflicting readings and evidence | Reversible |
| --- | --- | --- |
| Design uses invalidation as the loss boundary | “When it saves” in AC-7.5 and “until” in AC-7.2 could suggest a successful write is necessary. AC-7.12 rows 2–3 and the source rule out that reading. Warn before confirmation that Ptah can stop using the ambient account even if saving or activating fails. Show the surviving slot and recovery offer. Check both input cases at Gate 1.7. | Copy yes. The ordering follows D-P12. |
| Keep verified attribution separate from import fallback | AC-5.5 at 346 reads too broadly if applied to a verified live resume during registry failure. Its evidence at `codex-usage-roots.ts:109–117` concerns partial import listing. Do not guess ambient ownership for missing roots. AC-4.7/10 and D-P13 preserve independently verified execution evidence. Exercise both paths during the same outage in architecture. | Mechanism yes. Execution owner follows the binding. |
| Preserve the same-home spec | The stale “spec that changes” at 547 conflicts with 260–264, 271 and 559. Those explicit instructions and the single-home fixture resolve it. No change to that test is requested by the operative requirements. | Summary wording yes. Keep the regression. |

### Gate checklist

All ten round-0 findings are closed. The six prior closures stand.

| Finding | Closure |
| --- | --- |
| F1 | AC-4.3/5/8/10/11 distinguish selection, binding and refusal. |
| F2 | AC-7.7/9/12 define interruption, offer and replay for both paths. |
| F3 | AC-1.1/2/6/9 cover first activation and inactive saved keys. |
| F4 | AC-3.3–5 cover independent homes and same-home exclusion. |
| F5 | AC-6.6/10–12 and FA-8 carry the additive Accounts view through design. |
| F6 | AC-6.1–4/7/8 distinguish true local effects and affected consumers. |
| F7 | AC-5.2–7 cover import, card selection, deduplication and refresh. |
| F8 | AC-2.8, AC-4.9 and NFR-6 distinguish unsupported hosts from storage failure. |
| F9 | AC-1.10, AC-2.7 and AC-6.13 cover bounded cleanup and observable results. |
| F10 | 17–21, 49–60, AC-4.1 and NFR-1 distinguish defaults, callers and error handling. |

All seven topics in `context.md:25–29,57–72` trace to criteria.

| Topic | Coverage |
| --- | --- |
| Home selection | FA-2 target table and AC-4.3/5 |
| Provisioning | AC-1.1–10 |
| Child environments | AC-4.1/2/8–11 |
| Simultaneous independent use | AC-2.1–4 and AC-3.1–5 |
| Usage and plan limits | AC-5.1–8 |
| Settings and Accounts | AC-6.1–13 and FA-8 |
| Migration | AC-7.1–12 |

D9 applies through AC-6.6 and 564–570, including prototype and cross-side review before Gate 1.7. D10 applies through AC-7.1/4/5/8 and D-Q1, with ambient sign-out separately confirmed. D11 excludes a parity inventory at 533. D18 clears only S1–S3 and keeps a separate Codex row under AC-8.7. None is reopened. Lines 536–538 leave no open product question.

| D19 condition | Acceptance evidence required |
| --- | --- |
| 1. Claude identity | AC-8.2/3/4/6 and NFR-8 preserve entire existing specs and add one identity test per item. |
| 2. Visual evidence | AC-6.10 and NFR-7 include Claude Accounts before and after, both themes, isolated Electron. |
| 3. Exclusion | AC-8.4/5 use the connection ID and explicitly test Gemini and other API-key connections. |
| 4. Further behavior changes | AC-8.8 and 592–595 require prior user authorization. |
| 5. Whole diff | 482 and 604–606 require every changed Claude path and its proof in the independent review. This is an explicit review criterion outside FA-8. |

### Five logic questions and handoff

1. **Silent failure** — Could resumed spend move to the managed card? AC-5.6/8 require a distinct ambient match across restart.
2. **Unexpected action** — Can consent withdrawal silently switch homes? AC-3.9 and AC-7.10 forbid that switch.
3. **Wrong-answer input** — Does an extra provider field prove a reveal refusal? AC-8.2 tests parse rejection separately.
4. **Dependency loss** — Can a failed save cost admission? Yes. AC-7.12 row 3 gives recovery without resurrecting consent.
5. **Missing behavior** — Does design have a result for each stop? Yes. Carry the invalidation warning and C skipped outcome into the prototype.

Design can proceed with 567–570. Architecture retains RK-2, the outage case above and the following Gate 2 obligations.

- **RK-11** at 510 and 580–585 requires durable, crash-safe separation evidence beyond live markers. Demonstrate interruption around commit, unknown probe then restart with ambient still admitted, and refusal on unreadable evidence. No ambient fallback.
- **RK-12** at 511 requires a concrete escape from repeated `EEXIST` without adopting a leftover leaf, plus rename recovery if offered. A fixed request ID alone cannot recover a missing record.
- **RK-14** at 513 requires serialization across every writer from read through persistence, including reconciliation and invalidation. Test two independent updates and global clearing separately while keeping long transitions independent.
- D21 at 596–603 requires source evidence for Electron storage sharing, Claude background routes and headless account-store registration.

Static requirements review and source spot checks only. No project checks, runtime credential access or UI verification. These are acceptance obligations for later phases.

**APPROVED** — Gate 1 passes. No uncovered D19 condition or gate blocker.
