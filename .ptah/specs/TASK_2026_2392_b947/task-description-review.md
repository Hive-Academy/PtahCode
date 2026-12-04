## Record

Author: project-manager subagent (Claude side). Reviewer: codex lane (lane side), GPT-6. Reviewed revision: 3. Completed revise rounds: 2.

## Requirement trace

| Request item | Artifact section | Covered |
| --- | --- | --- |
| Explain why the connected providers are absent or disabled | Context, lines 13–39, and Open questions, lines 324–327 | Yes. Source explains the exclusion and runtime refusal. The exact screenshot omission remains unverified. |
| Support OpenAI Codex and all five named provider-session providers | Scope, lines 57–60, and requirements 1–7 | Yes. All six are named. The capability exceptions need an explicit release rule. |
| Setup, including pinned and inherited providers | C1 and requirement 1 | Yes. The wizard's mandatory tool path still needs an explicit compatibility criterion. |
| Memory curator, including extract and resolve | C2–C4 and requirement 2 | Yes. The acceptance criteria need explicit resolve and manual-run success outcomes. |
| Enhancement | C5 and requirement 3 | Yes. Add objective candidate checks and distinguish pin from inheritance. |
| Every other background job blocked by the two refusals | C6–C7, requirements 4 and 6 | No. Scheduled jobs are a confirmed omission. Other callers of the workspace resolver need explicit disposition. |
| Electron first and existing host compatibility | Scope, lines 96–97, and non-functional requirements, lines 280–282 | Yes. Clarify that existing shared-host support is preserved. |
| Pickers offer exactly the providers the backend can serve | Scope, lines 73–75, and requirements 5 and 7 | No. The criteria cover three primary pickers explicitly and leave Decision and the skill lanes without complete picker parity checks. |

## Citation checks

Source locations below are relative to the reviewed worktree. The artifact also uses the listed basenames as shorthand.

| Artifact area | Citation | Result |
| --- | --- | --- |
| Context | `provider-auth-resolver.ts:149–158` | Correct. The requested or active ID goes through the quota gate, then both refusals. |
| 1 Setup | `workspace-llm-resolver.ts:331–341`, `:485`, `:657` | Correct. These cover unset, follow-with-model and pinned Setup. |
| 1 Setup | `workspace-provider-profile-resolver.ts:620–625` | Correct. The Setup profile builder returns the same invalid cause. |
| 1 Setup | `multi-phase-analysis.service.ts:1412` | Correct. This is the wizard's unsupported-provider copy branch. |
| 2 Memory | `sdk-internal-query.curator-llm.ts:281–356` | Correct. The pinned resolver handles native refusal, quota and ordinary auth separately. Inheritance calls the workspace resolver and handles the native refusal there. |
| 2 Memory | `close-curate.step.ts:100–141` | Correct. The step maps `provider-unsupported` to immediate failure. |
| 2 Memory | `memory-rpc.handlers.ts:842–873` | Correct. The manual RPC explicitly handles an unsupported curation result. |
| 2 Memory | `provider-consumer-rows.ts:247–259` | Correct. The fallback note is conditional on the saved pin and the active route, and the status being `needs-key` or `unauthenticated`. |
| 3 Enhancement | `skill-enhancer.service.ts:1051–1068` | Correct for a nonempty pin. The resolver's error is caught and returned as `PROVIDER_UNREACHABLE`. An empty provider bypasses this branch. |
| 3 Enhancement | `skill-enhancer.service.ts:1011–1021` | Correct. It clamps the configured timeout and uses the existing default when absent or nonfinite. |
| 4 Skill lanes | `lane-runner.service.ts:377` and `lane-resolver.service.ts:193–282` | Correct. The runner resolves the lane, which calls the shared auth resolver and maps native refusal to `auth-unresolvable` with backoff. |
| 4 Skill lanes | `lane-resolver.service.ts:239–267` | Correct. Quota becomes `quota-exhausted` with the provider's retry delay. |
| 5 Capabilities | `structured-decision.adapter.ts:138`, `:142`, `:220–225` | Correct. Requests carry a schema, workspace tools are disabled, and a text JSON object can supply the structured result. |
| 5 Capabilities | `sdk-internal-query.curator-llm.ts:580–585` | Correct. The curator wires MCP when available and allows a bounded tool round trip. |
| 5 Capabilities | `provider-consumer-rows.ts:336`, `:359`, `:377` | Correct for the row declarations. The Setup service itself depends on tools. |
| 5 Capabilities | `provider-model-picker.component.ts:49` | Wrong claim. The binding is inside the component's documentation example at lines 43–52. The workspace search found no live skill-lane binding. |
| 6 Decision | `structured-decision.adapter.ts:106–119`, `:191–199` | Correct. Readiness rethrows the native refusal, which is `AuthRequiredError` rather than the `ProviderAuthError` it recognizes. Completion labels resolver failures `auth`. |
| 6 Decision | `decision-model.config.ts:623–642` | Correct. A readiness exception becomes `unreachable`. A false result becomes `no-credential`. |
| 6 Decision | `route-decide.service.ts:733` and `decision-model/skill-ranking-caller.service.ts:221` | Correct. Both callers forward structured readiness and completion. |
| 7 Pickers | `provider-consumer-rows.ts:79–88`, `:343`, `:366`, `:384` | Correct. Setup and Memory exclude all six. Enhancement's list omits Codex. |
| 7 Pickers | `provider-model-picker.component.ts:556–578` | Correct. Present excluded entries are disabled and a saved ID can receive a synthetic option. |
| 7 Pickers | `provider-connection-options.ts:4–16` | Correct for the call without `showSetupCard`. It also requires a key for API-key connections. |
| 7 Pickers | `provider-consumer-assignments.component.ts:652–655` | Correct. Decision gets the connected list through `extraProviders()` without the background exclusion list. Lines 796–800 supply the connection filter. |
| 7 Pickers | `provider-consumer-rows.ts:172–183`, `:493–512` | Correct. Workspace unsupported/unknown returns null for inherited Setup. Retired and unsupported IDs produce distinct readiness issues. |
| Scope | `workspace-provider-profile-resolver.ts:888–891` | Wrong claim. The guard protects SDK chat and is also reached by background callers through `buildProfileForPath` and `buildProfileForProvider`. |
| Scope | `draft-verification.service.ts:348`, `:679` | Correct. The draft path builds an auth override and translates its refusal for its probe. |
| Scope | `llm-rpc-app.handlers.ts:184–190` | Correct. The helper emits the provider-session refusal. The default-setting entry point calls it at lines 556–568. |

## Missing items

- Scheduled model jobs reach both refusal helpers through `JobRunner.dispatch` (`libs/backend/cron-scheduler/src/lib/job-runner.ts:451–500`) → `WorkspaceLlmResolver.resolveForPath` (`workspace-llm-resolver.ts:90–133`) → `buildProfileForPath` and `buildProfile` (`workspace-provider-profile-resolver.ts:558–566, 881–891, 938–941`). The scheduler explicitly catches `isNativeRuntimeRefusal` and reports an unavailable job. Explicit pins also face a save-time runtime-kind check in `cron-job.service.ts:288–325`. Cover scheduled creation, update, pinned dispatch and inherited dispatch.
- The same workspace-profile guard reaches harness AI suggestion and intent analysis, document generation, skill generation and subagent design through `harness-llm-runner.service.ts:153–176`. The harness call sites are `harness-suggestion.service.ts:167,504`, `harness-document-generation.service.ts:126`, `harness-skill-generation.service.ts:119` and `harness-subagent-design.service.ts:139`. Commit-message generation catches the same resolver path and rides active SDK auth (`commit-message-generator.service.ts:148–169`). Add these to the consumer inventory and distinguish user-triggered model actions from unattended work. Trace the wizard agentic analysis, dynamic section fill and SDK guidance subpaths to C1 by entry point or list them separately (`agentic-analysis.service.ts:150–182`, `content-generation.service.ts:396–441`, `enhanced-prompts.service.ts:1055–1070`).
- Ordinary successful Memory merge/resolve and the manual control lack pass/fail cases. Add explicit application or merge results and check that the provider and model match the role configuration.

## Scope findings

- **Direct caller search.** Production calls to the refusal helpers occur in `ProviderAuthResolver.resolve` and `buildDraftOverride`, `CuratorProxyManager.ensureProxy`, `ProviderProxyPool.acquire`, and the legacy profile builder via `buildProfile` and `rejectLegacyCodexProfile`. Setup also returns its own equivalent invalid state. Tracing the concrete resolver and its injected ports found the curator, structured Decision readiness/completion, skill-lane resolution and pinned Enhancement. Draft verification calls the draft-specific method. Tracing the shared profile builder's callers then revealed the jobs listed above.
- **Decision and skill synthesis belong in scope.** Both use the same resolver and both refusals. The Decision row already offers connected providers and can therefore advertise a selection that does not work. Skill lanes intentionally stall rather than silently spending the quota of another provider.
- **Draft verification can stay out of scope.** The separate SDK probe builds its override at `draft-verification.service.ts:348` through `provider-auth-resolver.ts:551–554`. Supporting connected native runtimes for roles does not require expanding that probe.
- **Internal default can stay out of scope.** `llm:setDefaultProvider` writes `llm.defaultProvider` at `llm-rpc-app.handlers.ts:556–568`. The observed readers use it for LLM-panel status, effective-route reporting and legacy keyless-auth migration. `effective-route.ts:40,91–92` explicitly identifies the setting as outside driver selection. The reviewed jobs use their role pins, workspace auth or active provider resolution. Keep the key and base-URL guards as well.
- **Existing chat routing and host priorities are correctly bounded.** Retain the guards on SDK-only chat and SDK-only execution surfaces, and give background callers a supported route. Electron is the verification target. Existing supported shared-host behavior remains a compatibility requirement.

## Proposed-constraint decisions

| Added constraint | Decision | Reason |
| --- | --- | --- |
| Preserve SDK and Ollama behavior, existing provider connection and retired-ID handling, CLI lanes and shared-host behavior | Accept | Compatibility follows from adding provider support and from `CLAUDE.md:70–79`. Keep retired `kimi-code` blocked with migration guidance for `kimi-cli`. |
| Keep existing quota windows, Enhancement timeout bounds, curator turn budgets and lane backoffs | Accept | These are existing operational limits. The artifact sets no new numeric release threshold. Verify observable behavior at existing limits. |
| Keep provider attribution, quota rejection before dispatch, auth-specific failure, current safe fallback rules and input retention | Accept | These make selection and failure testable. Curator fallback must identify and validate the effective route. Preserve lane no-fallback behavior and define each affected consumer's distinct failure contract. |
| Require exact internal symbols, SDK option names, or unchanged spec files as acceptance conditions (lines 226–228, 269–271, 285–286) | Reject | Require observable provider attribution, no workspace tool access, and preservation of SDK behavior. These outcomes permit design and test updates. Keep public RPC/result codes where they express an existing contract. |
| Mandate one shared capability implementation or a specific renderer readiness function (lines 258–261, 316) | Reject | Picker and dispatch agreement is required. The architect can choose how to enforce it. |
| Mandatory hard refusal for tool-required lanes on any incapable runtime (lines 223–225) | Reject | The SDK runner can return a degraded result or retry with bounded degradation. A cross-runtime rule would remove an existing behavior. See unresolved items. |
| Cancel or time out job-owned work without affecting chat or unrelated jobs | Accept | This preserves user control and isolation. Reject the blanket no-running-process-or-session wording at lines 136–137. The tester should verify the job is terminated and unrelated or shared runtime processes can remain healthy. |
| Keep background work out of visible chat history and avoid writing global auth state | Accept | These preserve isolation and match the SDK one-shot persistence setting. Native disposable or retained internal runtime state is an architectural choice if it remains invisible and cleanly released. |
| Keep credentials and credential-bearing provider errors out of logs | Accept | This is a valid requirement for new runtime integrations. The cited redaction examples cover specific call sites. They do not establish universal current redaction across all jobs. |
| No new providers, roles, or redesigned Settings surface | Accept | This follows the settled scope in `context.md:23–26`. A code comment does not establish a live picker to preserve. |
| Use capability-based exclusions as an automatic exception to the all-provider commitment (lines 202–203, 313) | Reject | Disable unavailable choices truthfully. Treat a connected Electron provider lacking a required capability as a gap against the agreed coverage until the product decision is recorded. |

## Findings

1. **Serious — incomplete consumer inventory.** Artifact lines 61–75 and 85–87 characterize the legacy profile guard as chat-only and omit the scheduled model-job path. Scheduled jobs explicitly fail on the same two refusal types, even without a saved pin. An implementation can satisfy C1–C7 while leaving scheduler users blocked. Add the scheduled consumer, its save and execution checks, and a disposition for each workspace-resolver consumer under Missing items. Keep the SDK guard where it protects SDK execution.
2. **Serious — unclear coverage when a runtime lacks a capability.** Artifact lines 114–117, 183–186 and 230–234 require successful execution across the six providers. Lines 202–203 and 313 permit excluding a provider from a role. The source settles two inputs. Setup's multi-phase path hard-requires MCP and reads prior-phase files through the tool path (`multi-phase-analysis.service.ts:260–270,950–955,997–1002)). Archaeologist defaults to `required`, with synthesis, judge and replay set to `none` (`skill-lane-config.ts:104–147`). State each role's mandatory outcomes, include those tool cases, and make research establish a provider-by-role baseline. Specify that mandatory coverage gaps require a product decision before that affected design can be approved.
3. **Serious — incomplete and inconsistent picker parity.** Artifact lines 73–75, 220–225 and 248–276 cite a skill-lane picker that is only a documentation example. The measurable provider-selection rule names only the primary three rows, though Decision is also affected. The stale connection case contradicts the document's definition of connected and its “never offers a provider that would fail” rule conflates durable eligibility with transient runtime failures. Define the selectable set using eligible, authenticated provider/model pairs for the current host and role. Test the existing Decision control and every actual affected selector or save surface. Define disabled versus omitted states, saved-pin behavior and expected restart/re-authentication behavior. Preserve distinct auth, quota, and network failures during a run.
4. **Serious — potential loss of bounded lane degradation.** Artifact lines 223–225 compel a hard refusal with no distinction between the SDK baseline and a new provider. `lane-runner.service.ts:474–493,506–550` deliberately supports a degraded result or bounded retry when tools or schema fail. Retain the existing fallback for supported configurations. Make any proposed removal an explicit product decision.
5. **Serious — core successful execution can pass without exercising the promised job.** Artifact lines 121–126, 146–161, 172–174 and 190–191 rely partly on absence of an error. A test can pass while using another provider or returning no useful result. Require the configured or inherited provider and applicable model to be the ones called. Verify wizard phase outputs, parsed curator extract and merge results, manual and close-out outcomes, a valid proposed Enhancement candidate and each lane's successful result. For Enhancement, distinguish an explicit pin from the blank-provider path, which bypasses the named resolver at `skill-enhancer.service.ts:1023–1057`.
6. **Moderate — outcome boundaries and error fixtures need clarification.** Artifact lines 127–137, 151–159, 175–181, 220–222, 241–246 and 262–276. Specify observable auth and quota causes, a usable fallback test and the unavailable fallback outcome. Include syntactically valid but schema-invalid Decision responses and an injected cancellation during an in-flight request. Scope shutdown to job-owned work. Distinguish newly required behavior from a verified baseline. The Setup resolver supplies cooldown metadata at `workspace-llm-resolver.ts:842–857`. This alone does not establish the wizard's existing pre-dispatch behavior. Similarly, the current Enhancement auth catch collapses quota and auth to `PROVIDER_UNREACHABLE`.
7. **Minor — unsupported summary claims.** Artifact lines 13, 41–51, 293–298 and 321–323. Narrow “every background model job” to verified execution paths. The read-only review does not establish a historical feature or regression classification. Drop the claim that the repository has no priority scale unless sourced, and keep the user's stated urgency. Update the SDK persistence question with the one-shot mechanism and identify which log-redaction statements are requirements for the change.

### Acceptance criterion check

| Criteria | Independent verification |
| --- | --- |
| 1.1–1.2 | Pin and workspace inheritance can be exercised. Assert effective provider/model, dispatch and completion with valid wizard outputs. Test the actual MCP-dependent path. |
| 1.3–1.5 | Testable with unavailable-runtime, signed-out, stale-auth, cooling-down and missing-model fixtures. Make the expected category and absence of provider dispatch explicit for each case. |
| 1.6 | Test that the cancelled run stops and releases job resources. Shared runtime process existence alone cannot determine pass or fail. |
| 2.1–2.2 | Extract has an observable result. Define the inherited pass result, include a merge/resolve fixture, and assert effective provider and model. |
| 2.3–2.5 | Testable with controlled auth, quota, no-output and network responses and queue inspection. Specify the fallback route and behavior when that route is also unavailable. |
| 2.6–2.7 | Abort and queue retention are observable. Close-out needs a positive result, and the manual RPC needs a separate case. |
| 3.1 | “Improved” is subjective. Use a controlled response and check candidate body, provider/model attribution and existing artifact preservation until application. |
| 3.2–3.4 | Test auth categories, zero quota dispatch, and a controlled timeout at the configured budget. For a missing runtime, require a runtime-unavailable cause instead of a sign-in cause. |
| 4.1 | Test each lane's completed output for pins and inheritance. Resolver success or the absence of an auth stall is insufficient. |
| 4.2–4.4 | Backoff, no unintended dispatch, retry-after and timeout are observable. Fixture the existing timeout and distinguish it from external cancellation. |
| 5.1 | Test schema-valid JSON, prose without JSON and valid JSON with the wrong shape. Define the boundary producing `bad-output` for the latter two. |
| 5.2 | “Named cause” needs a stable observable category. The live skill-lane selector and backward-compatible degradation behavior need resolution first. |
| 5.3 | Assert that workspace tool access is unavailable for these roles. The SDK-specific option values are unnecessary acceptance conditions. |
| 6.1–6.3 | Test readiness and both consumers with a controlled valid decision. Sign-out and abort are observable. Define installed, authenticated, schema-ineligible and quota states independently, and test in-flight abort. |
| 7.1–7.2 | Compare the complete selectable set with eligible backend selections for all affected controls. Keep disabled options distinct from choices the user can save. |
| 7.3–7.4 | Testable with saved legacy and newly supported pins. State replacement guidance only for roles where the replacement is eligible. |
| 7.5 | The displayed inherited provider is observable. The private helper return is an implementation detail. Define which rows support inheritance. |
| 7.6–7.7 | Use configured but stale fixtures for 7.6. Define the expected disabled or omitted state and verify the named denial messages are absent after a supported selection succeeds. |

## Unresolved items

- **Existing degraded lane behavior.** Preserve it with compatibility tests, or ask the user to authorize a change to hard failure. Recommendation: preserve it. A blanket hard-failure requirement cannot be approved in this review.
- **Capability gaps on Electron.** If a provider cannot supply mandatory Setup tools, lane tools or schema-compatible outputs via any feasible route, the options are to complete the missing runtime support within scope or obtain explicit approval for a documented exception. Recommendation: retain full coverage as the baseline and treat each proven exception as a product decision. The source verifies the required behavior. Evidence from actual native runtime execution is still needed before committing to a per-provider design.
- **User-triggered workspace model actions.** The narrow reading covers unattended jobs plus the named settings roles. A broader reading includes harness AI and workspace commit-message generation via the shared workspace guard. Recommendation: account for their shared resolution and preserve their behavior, then confirm whether their full execution migration ships with this task. Scheduled jobs are already confirmed unattended work and need no scope exception.

The internal default, Setup tool dependency, lane defaults and SDK one-shot persistence can be resolved in the document from source. `InternalQueryService.execute` uses `runOneShot` (`internal-query.service.ts:126`), which sets `persistSession: false` (`sdk-query-runner.service.ts:770`). Actual native cleanup, runtime session history and capability behavior remain research and verification items. The screenshot discrepancy remains an Electron reproduction item and does not block design by itself. Initial worktree status showed an untracked task directory containing concurrent task artifacts. This review used the specified inputs and wrote only this file.

## Verdict

REVISE

Revision 3 must make the Phase 1 exit enforce each role's approved capability status independently, so a supported role can pass while another role for the same provider has an approved exception.

## Round 1 recheck

### Round-0 disposition

All artifact line numbers below refer to revision 2 of [task-description.md](task-description.md).

| Round-0 item | Status | Artifact evidence |
| --- | --- | --- |
| Finding 1. Consumer inventory | Resolved | Lines 84–108 and 123–127 inventory the shared resolver paths and retain the SDK guard. Lines 490–533 cover P3 save, dispatch and outputs. |
| Finding 2. Capability gaps | Partly resolved | Lines 182–212 add the per-provider runtime baseline and decision procedure, and lines 190 and 195 capture the main wizard MCP and lane tool defaults. The C1c tool dependency, eligibility and phase exits still need correction. See findings 1 and 4 below. |
| Finding 3. Picker parity | Partly resolved | Lines 155–172 and 368–415 distinguish selectable, disabled, omitted and saved values. Lines 649–651 retire the documentation example as evidence. Authentication, P2 skill-lane criteria and P3 save compatibility still need correction. See findings 1, 2 and 5 below. |
| Finding 4. Bounded lane degradation | Resolved | Lines 143–144, 454–467 and 637 explicitly preserve the existing bounded result and retry. |
| Finding 5. Successful execution | Resolved | Lines 222–224, 259–271, 298–312, 338–347 and 460–463 require attributed results. Enhancement has separate pin and blank-provider cases. |
| Finding 6. Failure boundaries and fixtures | Partly resolved | Lines 238–249, 272–289, 313–329, 348–362, 431–448 and 615–627 cover the requested causes, fallback, malformed output and in-flight cancellation. Attribution still conflicts with an authorized fallback and several baseline labels overstate the evidence. See findings 6 and 7 below. |
| Finding 7. Summary claims | Partly resolved | Lines 14–17, 60–69 and 568–574 narrow the trace, retain urgency, document SDK persistence and scope redaction. Lines 18–25 and 60–62 still generalize the direct resolver refusal across a mixed inventory. See finding 7 below. |
| Missing item 1. Scheduled model jobs | Resolved | Lines 104, 412–415 and 490–508 cover create, update, pinned dispatch and inherited dispatch in P3. |
| Missing item 2. Harness, commit messages and Setup subpaths | Resolved | Lines 92–97, 105–106, 268–271 and 512–533 trace the paths, distinguish user-triggered work and assign P1 or P3. |
| Missing item 3. Merge and manual curation success | Resolved | Lines 298–312 require parsed merge application, inherited attribution, close-out storage and a separate manual result. |

The rejected internal-symbol, SDK-option and unchanged-test constraints are gone from acceptance (lines 222–227, 363–370, 449–450, 556–561). Picker parity leaves its implementation to architecture (line 370). Cancellation applies to job-owned work and allows shared processes to survive (lines 238–241). Existing operational limits and shared-host compatibility are retained (lines 138–144, 359–362, 553–567). No new numeric release threshold was found. The pool rule and tool restrictions are addressed below.

The inventory and numbered criteria all carry phase tags. P1 has useful standalone outputs and the named consumers stay in their assigned phases (lines 48–55, 92–108, 603–606). The exits are observable in the full-coverage case. Findings 1 and 2 identify where the exit and test language fail to enforce the settled boundaries consistently.

### New findings

1. **Serious — approved capability exceptions contradict eligibility and release exits** (lines 160–168, 203–212, 289–294, 537–549, 603–606). Eligibility excludes an undecided gap but omits an approved exception, while Req 1.3 disables both. Every phase exit still requires every named provider to pass on the covered role, including P4 where a runtime can remain unavailable. A recorded exception could therefore make its pair simultaneously selectable and disabled, and the phase could never pass its exit. Define support per host, role and provider against the approved capability matrix. Require a passing outcome for each supported pair and a disabled/refusal check for each explicitly approved exception. Apply that rule to positive fixtures, all four exits, and the P4 entry and exception gate. Keep full coverage as the default, and require a recorded decision before any role design may rely on an exception.
2. **Serious — picker acceptance is incomplete across phases and auth states** (lines 155–172, 247–249, 371–415, 597, 603–605, 658–663). Req 6.1–6.9 carry P1 tags, several claim later surfaces, and P2's exit points only to Req 6.10, which covers Decision. A lane save surface can ship without an explicit P2 parity check. Re-authentication and legacy-pin criteria can also make a provider selectable without checking role and host eligibility. The existing host probe reports Antigravity as unauthenticated until open, and reports installed Kimi as authenticated without a separate freshness check. A binary pre-dispatch auth rule can hide a supported Antigravity or misstate Kimi readiness. Define eligibility and picker behavior for authenticated, confirmed signed-out and auth-checked-on-open states, with provider-specific preflight and run-time fixtures. Require eligibility as well as authentication evidence for restored selections and apply the disabled-option rule to connected providers. Give each actual save surface its own phase gate, carry the applicable parity criteria into P2/P3, and replace the stale P1 Decision question with the recorded disposition in decisions.md row 13.
3. **Serious — Enhancement's tool-free baseline is contradicted by the execution call** (lines 194, 363–364, 556–561). The synthetic lane-model descriptor at skill-enhancer.service.ts:1040 says `toolUse: 'none'`, but the execution at :1111–1120 wires MCP and supplies no `toolAccess` restriction. internal-query.types.ts:107–114 defines the omitted option as default Claude Code tools and allowed MCP. Treating a tool-free run as mandatory adds an unsupported P1 capability predicate. Extending the rule to current routes would remove tool access. Correct the matrix and acceptance criterion to preserve the existing effective tool contract and verify it at execution. If a tool-policy change is desired, obtain an explicit product decision before adopting it.
4. **Serious — single-pass Setup can pass its acceptance check without exercising required MCP** (lines 94, 190–191, 203–206, 268–271). agentic-analysis.service.ts:164–170 rejects a run without MCP; :182–195 passes MCP and asks the model to inspect the workspace using tools. The matrix groups C1c under SDK-default tools, and the criterion only checks a returned result. This can certify a native path that bypasses an existing Setup capability. Add C1c's hard MCP dependency and tool-assisted result to the P1 matrix and require a representative MCP-backed inspection for each supported native provider.
5. **Serious — the universal save rule would narrow existing cron configuration and misstates connector behavior** (lines 165–168, 197, 368–379, 412–415, 490–504, 556–561). The existing cron form takes an optional provider ID and optional free-text model. The service validates the provider's identity and runtime kind at save, while the runner resolves the requested model and credentials at fire time. Requiring all saves to come from authenticated, selectable provider/model pairs would reject existing valid SDK inputs such as a job saved before credentials are available. The SDK runner also sets `includeConnectors: true` itself on scheduled model dispatch. An acceptance fixture that assumes a separate job opt-in can skip that behavior. Preserve SDK free-text/default and create/update behavior, distinguish save validation from run readiness, and verify connector availability and use on the same scheduled paths that opt in today. Leave a native connector gap to Req 1's decision procedure.
6. **Moderate — result attribution can fail a valid curator fallback** (lines 222–224, 313–321). Req 2.1 accepts only the pin or the normal inherited pair. Req 4.6 requires the active pair when authentication fails on a saved pin. Permit that defined fallback in Req 2.1 and check the actual provider and model plus the unchanged saved pin.
7. **Moderate — broad baseline and history claims exceed the cited evidence** (lines 14–25, 60–62, 242–244, 392–393, 505–508, 527–533, 556–565, 669–673). The inventory shows direct auth resolution, separate Setup and workspace profile routes, and ambient Enhancement. The direct quota guard alone does not prove identical pre-dispatch behavior at every consumer. A runtime sign-in failure may leave the list unchanged for that request, but a later connection refresh that reports stale credentials must follow the omission rule. Qualify the summary by path, identify which outcomes are verified today per consumer, and label deliberate changes consistently with the compatibility clause. Describe the runtime handoff as absence from Ptah history with vendor retention handled per Req 2.3–2.4. Use a job-correlated session assertion for Req 2.2 so unrelated chat sessions can still open.
8. **Minor — architectural mitigation overstates the pool citation** (line 593). The pool reuses live entries by Ptah session ID, which supports an isolation requirement. It does not establish that all use of the pool would disturb chat. Keep the Req 2.5 concurrency and isolation checks and leave pool placement to architecture.

### New citation checks

| Artifact lines | Source checked | Result |
| --- | --- | --- |
| 53, 79 | provider-session-composition.ts:91–96 | Confirms the three Electron main-agent ACP profiles. Grok and OpenCode are absent from that list. |
| 94, 191 | agentic-analysis.service.ts:150–170, 182–195 | Confirms the generic workspace snapshot and the hard MCP prerequisite. The grouped matrix row omits the latter. |
| 95, 634 | wizard-generation-rpc.handlers.ts:1518–1538 | Confirms strict Setup resolution via the workspace resolver; the call itself is at 1528. |
| 96, 634 | enhanced-prompts-rpc.handlers.ts:788–805 | Confirms guidance resolves the Setup route at 794. |
| 104, 412–415 | cron-job-form.component.ts:326–357, 650–665 | Confirms separate optional text fields for provider and model and null normalization on save. |
| 104, 490–495 | cron-job.service.ts:287–325 | Confirms validation of known SDK provider IDs and rejection of direct Anthropic pins and native runtime kinds. This check does not test current sign-in. |
| 197, 502–504 | internal-query.types.ts:116–123 and job-runner.ts:499–520 | Confirms connector opt-in on the one-shot request. The scheduler sets it on this path. |
| 194, 363–364 | skill-enhancer.service.ts:1033–1047, 1111–1120 and internal-query.types.ts:107–114 | Confirms the one-turn request and MCP wiring. The descriptor's tool flag does not disable execution tools. |
| 229–231 | codex-app-server-protocol.schema.json:21241–21244, 25179 | The cited field is in the returned Thread shape. Cite ThreadStartParams at 25179 for the request field. The schema does not verify installed runtime behavior. |
| 111–112, 409–411 | decision-model-row.component.ts:86–106, 174–193 | Confirms the structured/endpoint split and the provider input, including the unavailable saved-provider label. |
| 593 | provider-session-pool.ts:184–200 | Confirms keyed reuse and the option-change path that can close an entry. |
| 597 | provider-session-auth-status.ts:51–62 | Confirms the optional freshness check and the default true result when no checker exists. Antigravity and Grok are explicitly marked auth-checked-on-open. |

### Unresolved items

- **Provider capability and retention evidence.** No per-provider headless execution was performed in this document recheck. Open evidence includes Setup MCP, tool policy, structured output, cancellation, Kimi model sourcing, vendor retention and the P4 Electron integrations. The research report distinguishes wire support from wrapper and installed-runtime behavior. For each proven gap, the settled options are to complete support in phase or approve a specifically documented exception. Recommend completing support where feasible and taking individual decisions with runtime evidence. No provider exception is justified solely by this recheck.
- **Existing Enhancement tool policy.** The options are to preserve the current effective policy and correct the artifact, or request authorization for an explicit policy change with impact on currently working providers. Recommend preservation. No change in policy was authorized.

The bounded lane behavior, P1 Decision row, draft probe and internal default dispositions are settled. The screenshot discrepancy and installed-runtime behavior remain unverified. The task directory was already untracked. This recheck changed only the review record and ran no implementation checks.

## Round 2 recheck

### Round-1 disposition

All artifact line numbers refer to revision 3 of [task-description.md](task-description.md).

| Round-1 finding | Status | Artifact evidence |
| --- | --- | --- |
| 1. Approved exceptions vs eligibility and exits | Partly resolved | Lines 163–172, 200–204, 245–258 and 735–737 establish cell-based eligibility and replace positive checks with disabled/refusal checks for approved exceptions. The P1 exit still applies all three roles' outcomes to each supported cell at line 709. The later exits and P4 entry have similar wording issues. |
| 2. Picker acceptance across phases and auth states | Resolved | Lines 173–192, 435–459, 465–469, 483–504 and 731–741 cover the three auth states, eligibility on re-authentication and restored pins, checked-on-open preflight, and phase-specific save surfaces. Decision is unchanged in P1 at lines 484–485 and 709. The cron-specific overlap is tracked below. |
| 3. Enhancement tool contract | Resolved | Lines 221, 422–428 and 743 preserve MCP wiring and the absence of a tool restriction, with verification against the executed run. |
| 4. Setup C1c MCP dependency | Resolved | Lines 217, 319–326 and 742 require an MCP-backed inspection with an observed tool call and facts from the fixture. |
| 5. Cron save rule and connectors | Partly resolved | Lines 487–496, 579–583, 593–602 and 744–746 preserve optional SDK provider IDs, free-text models, save before credentials, and connector use on pinned and inherited runs. The blanket ineligible-save criterion at lines 584–586 still conflicts with the SDK exception. |
| 6. Curator fallback attribution | Resolved | Lines 268–272, 371–379 and 747–748 allow the active pair in the defined auth fallback and require the saved pin to remain intact. |
| 7. Broad baseline and history claims | Partly resolved | Lines 14–35, 188–199, 273–278, 461–464, 623–626 and 655–677 distinguish routes, verified and deferred comparisons, connection refresh and job-correlated Ptah history. The runtime summary at lines 228–238 and the handoff at lines 802–806 still overstate aspects of the evidence and persistence contract. |
| 8. Pool citation | Resolved | Line 699 preserves the isolation check and leaves pool placement to architecture. The reuse claim is supported at the pool's lines 194–200. Its reference to line 34 can be dropped. |

### New findings

1. **Serious — P1 exit applies all roles to each supported matrix cell** (lines 163–172, 245–258, 709 and 735–737). For a provider supported on Setup and curator with a user-approved Enhancement exception, the supported Setup cell requires all three rows to list the provider as selectable and requires an Enhancement candidate. The Enhancement exception requires the same provider disabled and refused on that role. An implementation can satisfy the approved matrix and still fail P1, or couple eligibility across roles to satisfy the exit. Rewrite the P1 exit to assert each cell's own role surface and mandatory outcomes, including C1a–C1f for a supported Setup cell. Apply the disabled/refusal check only to the affected exception cell. Add a mixed-status fixture for one provider across roles to prove that neither status leaks into another role. Keep full coverage as the default scope and only classify a cell as supported when its capability status warrants it.

### Notes for the architect

- **Moderate — Apply the same role-specific wording to later exits** (lines 168–172, 642–648 and 710–712). The P2 and P3 exits also enumerate multiple roles after “for every supported cell.” Apply only the outcomes and applicable save or dispatch checks for the cell's role, including dispatch-only roles without a picker. For P4, explicitly admit Grok and OpenCode to the host/phase eligibility rule when support ships. Require an Electron runtime route for supported cells and handle a provider with no runtime through the recorded exceptions for its affected roles. As written, P4 entry demands a runtime path for both providers even if one has approved exceptions for every role, while its exit permits runtime unavailability without explicitly tying it to an exception. A runtime-unavailable result on a supported cell should fail the exit.
- **Moderate — Make the P3 cron save exception govern every criterion** (lines 442–451, 487–496, 579–586). Req 6.11 preserves current SDK saves and defers readiness to fire time. Req 9.2 broadly refuses ineligible pins, and the selectable-pair assertion in Req 6.1 could still be applied as an authenticated-pair save rule. Scope Req 9.2 to native eligibility and keep identity/runtime validation for SDK saves. Test SDK create and update with an optional provider ID or free-text model and no current credentials, plus the readiness failure at fire time. Apply picker comparison to any offered options without turning those options into the set of valid SDK save inputs.
- **Moderate — Qualify the runtime summary and handoff** (lines 228–238, 279–285 and 802–806). The baseline is from direct CLI probes on Windows 11. It establishes no Electron integration run. The artifact retains single cold samples and qualifies both ACP cancels as outside mid-generation streaming. Record the specific limitation that cancel arrived on a late usage update before any text. Say no ACP schema parameter was seen, and describe the observed vendor state changes with the Antigravity attribution caveat: conversation and brain counts increased during the run, and the cause of the three new conversation entries was unknown. Codex accepted the schema and returned a matching sample; Kimi's advertised plan and deletion were untested; Copilot, native MCP execution and sign-in error shapes remain unverified. Describe the handoff in terms of absence from Ptah history and best-effort vendor retention. The runtime gaps are architecture and test evidence items.
- **Minor — Tighten citation anchors** (lines 177–179, 279–282 and 699–703). Cite the auth probe's lines 51–62 for its two branches. Cite the Codex request field at line 25179 instead of the returned thread field at 21241. Cite pool lines 184–200 for session reuse; line 34 is the process cap.

Compatibility check: revision 3 retains bounded lane degradation, the effective Enhancement tool contract, Setup's MCP path, the P1 Decision row, and existing SDK/shared-host outcomes through lines 141–149, 216–221, 422–428, 484–486, 553–556 and 652–677. The SDK cron preserve rule is explicit and the conflicting acceptance text is recorded above. No new numeric release or operational threshold was found. The single MCP call in the C1c fixture demonstrates tool use.

### New citation checks

| Artifact lines | Source checked | Result |
| --- | --- | --- |
| 168–172 | `apps/ptah-electron/src/activation/bootstrap.ts:609–644` | Confirms provider-session binding can fail independently of Codex and Claude. Binding is evidence for runtime availability; the phase and matrix rules are requirements. |
| 177–179, 703, 763 | `provider-session-auth-status.ts:51–62` | Confirms Antigravity's deferred auth check and the installed fallback to authenticated when an adapter has no freshness method. No provider-specific preflight implementation is established by this citation. |
| 217, 325–326 | `agentic-analysis.service.ts:164–170` | Confirms the single-pass analysis rejects a run without an active MCP server. |
| 217, 323–325 | `agentic-analysis.service.ts:182–195` | Confirms the execution carries MCP wiring and asks the model to inspect the workspace with tools. The proposed fixture will verify actual tool use. |
| 224, 593–598, 766 | `job-runner.ts:499–520` | Confirms the scheduled SDK dispatch attaches MCP wiring and sets `includeConnectors: true` itself. |
| 665–669 | `provider-auth-resolver.ts:142–158, 191–227` | Confirms that the direct path calls the gate for the dialled provider before native refusals. The gate throws a provider-specific quota error with retry timing. |
| 699 | `provider-session-pool.ts:34, 184–200` | Confirms keyed reuse and the possibility of reopening when options differ. Line 34 is the live-process cap. |
| 228–241, 774–784 | [Runtime capability baseline](runtime-capability-baseline.md), lines 3–25, 29–49 and 57–66 | Confirms the observed outcomes and untested capabilities with the caveats recorded above. |
| 279–282 | `codex-app-server-protocol.schema.json:21241–21243, 25179–25183` | The returned thread documents ephemeral semantics; the later field accepts it on the request. The runtime probe supplies the installed-version evidence. |

### Unresolved items

No new product decision is required to correct the P1 exit. The mixed-role case is an acceptance fixture and implies no approved provider exception.

If architecture or verification establishes a concrete capability gap for a host, role and provider, the options are to complete support in phase or ask the user to approve a documented exception for that cell. Recommend completing support where feasible and requesting a decision only for a demonstrated gap. MCP-backed runs, sign-in errors, Copilot, Kimi model sourcing, and the screenshot discrepancy remain evidence items. This review compared the recorded runtime observations and spot-checked citations. It did not run probes, reproduce the screenshot or run implementation checks. The task directory was already untracked. Only this review record was edited.
