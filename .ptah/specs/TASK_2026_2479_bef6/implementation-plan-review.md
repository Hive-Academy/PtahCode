REVISE

## Findings

P means `implementation-plan.md`. R means `task-description.md`. Source lines refer to `a4f6b7e7bd`. The verification log identifies the host for repeated file names.

| ID | Severity | Plan section | Finding | Evidence | Required change |
| --- | --- | --- | --- | --- | --- |
| F1 | Blocking | 3.2, 3.6, 4.A | A host can admit a fresh ambient start after another host commits C1. | P:588-615, codex-activation-state.ts:80-99, cli-state-storage.ts:26-34 | Give all hosts one durable commit decision and block ambiguous starts. |
| F2 | Blocking | 4.A–B | A crash after P1 leaves a real account that the retry never binds to P2. | P:605-615,661-674, provider-account.service.ts:251-259 | Repair the binding under the provisioning lock before returning the profile. |
| F3 | Blocking | 4.A, 6.2 | M1 cannot retry after login succeeds and the marker write fails. | P:607-614,835-848, codex-home-auth.service.ts:210-212 | Define a confirmed retry for an occupied, uncommitted API home. |
| F4 | Blocking | 4.C | Two CLI processes can replace one activation record from different cached copies. | P:724-735, cli-state-storage.ts:26-45,74-86, cli-engine/src/lib/container.ts:469-470 | Serialize durable read through commit across CLI processes and preserve unrelated state. |
| F5 | Blocking | 3.7, 4.D, AR-6 | The lane rules allow ambient inference on failure and misclassify a failed supporting host. | P:540-546,743,1034, register-thoth-libraries.ts:110-135, R:305,512 | Separate capability from readiness and branch explicitly on unavailable evidence. |
| F6 | Blocking | 2.4, 4.E | Discovery discards the ambient owner that a verified legacy resume needs for a match. | P:159,754-766, plan-limit-owner-discovery.service.ts:633-645,881-884, plan-limits-snapshot.service.ts:560-576 | Separate card selection from execution-owner matching and carry both spend addresses. |
| F7 | Serious | 1.2, 3.3, 5 | The last revision check cannot detect a replaced leaf or a phase change on the other home. | P:379-389,805-807, codex-home-coordinator.ts:213-227, provider-account-route.ts:49-60 | Verify binding, phase, physical route and revision at the actual child boundary. |
| F8 | Serious | 1.2, 3.4, 6 | Command preflight probes both homes and can erase legacy admission before provisioning. | P:56-71,409-410, codex-home-auth.service.ts:232-260, codex-account-probe.ts:292,373 | Separate the display read from command validation and isolate the target. |
| F9 | Serious | 2.4, 3.7, AR-11 | The explicit lane choice cannot pass the current types, preflight and handle check. | P:156-162,1039,1048, agent-process.types.ts:365,601,779,996, agent-process-manager.service.ts:1669-1672 | Specify the full request, adapter, acknowledgement and resume path. |
| F10 | Serious | 2.1, 2.3, 3.1 | The new RPC has no method-map entry and the command types do not enforce the confirmation rules. | P:222-267, rpc.types.ts:1570-1577,3971-3972, rpc-auth.types.ts:748-767 | Complete typed dispatch and validate action, phase, target, letter and revisions together. |
| F11 | Serious | 2.5, 3.1, 5.4 | The shared sign-in prompt cannot identify affected consumers from two counts. | P:216-219,818, codex-sign-in-block.component.ts:161-189, design-spec.md:503-514 | Supply safe consumer identities by binding to both prompts and define their lifetime. |
| F12 | Serious | 6.3, 7.1 | Two different M2 failures produce the same persisted view but require different recovery text. | P:874-877,938, design-spec.md:439-443, auth-state.service.ts:192-205 | Persist safe outcome evidence or show only proven facts after an ambiguous restart. |
| F13 | Serious | 5.2–5.5 | A reservation can survive a dead host or disappear while its child still changes the credential. | P:789-795,824, codex-home-coordinator.ts:121-135,213-239,321-327, provider-account-host.ts:92-97 | Track transition children, reclaim before admission and handle release failures. |
| F14 | Moderate | 4.B, R9 | The arbitrary generation cap makes a repeatable filesystem conflict permanent. | P:283,675-684,995, provider-account-route.ts:117-123 | Bound work per request, preserve a retry path and test exhaustion. |
| F15 | Moderate | 7–8 | The crash spec needs B3, the visual check needs B8 and the unchanged Codex tests send the old payloads. | P:903-906,916,949-973, api-key-methods.spec.ts:334-351, codex-api-key-block.component.spec.ts:398-423 | Fix test ownership, dependency edges and unsupported-host compatibility. |
| F16 | Minor | 1.2, 2, 7 | Several anchors and the file count are inaccurate. | P:77,122,148,187,904, codex-login-composition.ts:70-73, manifest.ts:216-220, codex-home-coordinator.spec.ts:405,409 | Cite the actual login and schema lines, drop conditional row 19 and count both files in row 3. |

## Blocking findings

### F1. C1 is local and C2 is best effort

Start with two supported hosts. Each has valid legacy admission for the shared home. They use different activation files (platform-electron/src/registration.ts:146-155, platform-cli/src/registration.ts:103-105). Electron finishes M1 through C1. Kill it before C2, or let C2 fail as P:588-590 permits. Start the CLI before Electron restarts. The CLI sees a null separation time and no local API marker. Its shared probe reports `apiKey` with valid local ownership. P:47,436 selects the shared home and codex-home-auth.service.ts:116-122 admits it. No marker removal occurred. Invariant S about removals therefore cannot imply AC-7.9 or AC-7.10. The same gap exists during normal C1 to C2 execution.

There is a reverse failure. Electron publishes a new value to readers before the delayed write completes (electron-state-storage.ts:186-213,416-429). An unlocked phase read can repair C2 from a speculative marker. If the write fails, separation can precede C1. A read error also becomes an empty map at electron-state-storage.ts:400-410 and cli-state-storage.ts:65-71. The activation layer interprets absence as a clean initial record.

Use one shared, committed fact for the API marker commit and separation decision. If using recovery evidence, make it visible before local publication, distinguish pending from absent, and resolve it from durable evidence. Preserve the pre-C1 legacy result. Test both host orders, a rejected update, a failed C2, an unknown probe and restart before the originating host returns.

### F2. P1 is not an orphan after the profile commits

The provider database commits the profile inside Add. The coordinator commits a separate database later (provider-account.store.ts:358-363, codex-home-coordinator.ts:347-355). Kill the process in between. The next list returns one row. P:661-664 returns it immediately. No digest exists for the guard. An update with the predicate at P:316 can affect zero rows. Even if C1 succeeds, an unknown probe can remove the marker at codex-home-auth.service.ts:253-261 without durable separation. A later start can use the still-admitted ambient home. If the missing binding instead causes refusal, the next retry takes the same early return.

Within the lock, re-list, resolve, reject aliases and compare or fill the binding on **every** path. Require a matching durable row before login or removal. Distinguish an existing row from a pre-existing leaf. Two contenders can both finish the outer list before either commits. The second Add then returns the prior summary at provider-account.service.ts:250-255. Enforce the losing command's safe refusal before login (AC-1.5).

Scope the binding to the account store. The coordinator path is fixed (register-providers.ts:131-139), while production, development, test and an explicit override can use different databases (db-path.ts:11-15,54-65). A singleton row can point at another profile. Never replace one store's digest with another's or classify a live foreign profile as an orphan.

### F3. A successful login can defeat the next migration

Crash at T2 before C1. Alternatively let login succeed and the final probe return unknown. The legacy marker remains valid and the next API probe reports `apiKey`. The offer selects M1 again (design-spec.md:348). P:847 rejects every occupant except `signedOut`. Repeating the command never changes this state. X addresses the shared home only. A fresh login with an external ChatGPT occupant also needs truthful replacement text.

Keep the first-use H rule for a genuinely new home. Specify the existing-home retry under the migration confirmation, including verified occupant, current target revision and any replacement warning. Do not infer ownership from an API probe. Test a failed C1, restart, same saved slot, no second account and a successful retry without changing the shared credential (R:408-410).

### F4. A complete writer list does not establish storage isolation

All eight direct writes are in the table. The CLI default path is common to CLI instances. Each instance loads once, mutates its own map, then writes the entire map through a common temporary name. Let A and B load the same record. A clears consent after an unknown probe and commits. B later persists an unrelated key or a marker on the other home. B can restore A's old consent. The writes need not overlap. A WeakMap cannot prevent this. A transition reservation does not cover unrelated writes or reconcile reads.

Use a storage transaction that reads current durable state under process-wide file exclusion and merges updates, or isolate activation in transactional storage with explicit compatibility for existing records. Test independent objects on one file, unrelated updates, invalidation and stale consent after restart. Keep Electron's per-object lock. Its hold time includes the 300 ms debounce and up to the 1 s flush timer (electron-state-storage.ts:196-213), so remove the microsecond claim.

### F5. Failure and lack of capability have different meanings

The CLI registers account support. A failed Thoth registration can leave no SQL token. P:743 classifies this failure as unsupported and selects the shared home. R:458,512 require refusal on this host. Also P:541 includes `unavailable` in “not separated”. An unqualified lane can infer `codex-api` from an admitted shared API account during an outage. P:436 and P:646-648 prohibit that result. A downstream refusal does not justify an ambient API probe.

Use a host capability independent of startup success. Await the CLI opener before the first account lookup. Today it runs only during usage resolution (codex-lane-runtime-composition.ts:195-203, cli-account-database.ts:38-58,64-84). Distinguish unsupported, failed registration, failed open and unreadable separation. Permit only proven subscription inference on failure. Test both explicit and inferred lanes. Resolve the unsupported branch end to end too. The existing reference reader throws when there is no store (codex-home-registry.ts:206-208, codex-account-ref.service.ts:36-41). R2 at P:988 assumes a headless activation path that the plan does not identify.

### F6. The verified resume loses its session match

Use distinct ledger owner IDs for the two homes. After separation, P:159 changes the one `codexApiEntry` factory to the managed home. Session and ledger discovery compare the ambient owner with that entry and drop it on mismatch. The snapshot initializes the session match to null and restores it only from a matching discovered entry (plan-limits-snapshot.service.ts:509-517,560-576). Passing the correct home to the matcher cannot restore a discarded entry.

The route source at provider-owner.resolver.ts:617,655 also lacks a home (session-quota-probe.service.ts:81-86,249-272). The lane manager calls the owner resolver without the home at agent-process-manager.service.ts:2037-2041. Supply backend execution evidence to both. Keep the managed card spend-only. Resolve ambient session matches separately without adding their spend to the card.

P:754-766 tests a run admitted before an outage. R:303,306 also require a verified resume during an API-store outage when its own binding and admission remain valid. A fresh `refForHome` depends on that store (codex-home-registry.ts:117-129,206-208). Specify how to recover the verified binding's reference without guessing. Exercise both orders of outage, concurrent fresh and resumed turns, distinct owner and spend keys, and a non-null match after restart. Keep import coverage partial.

## Serious findings

### F7. The final check does not verify the execution home

A fresh start selects ambient before M1 commits. M1 reserves and changes only the managed route. When the start continues, the ambient epoch is unchanged and its admission still passes. A directory replacement after registry resolution also leaves the recorded epoch unchanged. The SQL at codex-home-coordinator.ts:219-225 checks neither the filesystem nor separation. The login client verifies the normalized home string (codex-account-login-client.ts:96-121), which can stay the same after replacement.

Carry one immutable admission through profile creation, usage, owner and spawn. Preserve the fresh/resume distinction and workspace check (workspace-provider-profile-resolver.ts:344-381, codex-app-server-lane.adapter.ts:1489-1508). Refuse a changed selection. Revalidate physical identity before each child or credential action and coordinate the final check with transitions. Consider a short existing coordinator lease through launch. A whole-run lease would block approved live-run actions. Define how lanes, probes and background runs get this guarantee. P:535-537 returns only a path and connection.

### F8. A display read has side effects

P:60 calls `view()` for each command. P:409 reads both snapshots. A snapshot performs a fresh probe and can call `state.set(path, undefined)` even for unknown (codex-home-auth.service.ts:112-130,232-260). Start with an admitted shared home. Let that probe fail during migration preflight. The command can now refuse after clearing the shared marker. Even a stale command can cause the change. A healthy probe can start an ambient child, contrary to R:118-123. The same risk applies to a command on the other home during independent transitions.

Validate from committed phase, target evidence and the expected revisions. Keep unrelated reconciliation out of command preflight. Recheck phase and slot generation after queue waits and before mutation. Test stale and provisioning refusals with ambient probe failure, zero ambient child starts and unchanged markers. Keep D10's saved-slot source. I found no direct ambient file copy in that source path.

### F9. Explicit lanes need more than a validator change

The spawn, saved record and adapter types accept Gemini only (agent-process.types.ts:365,601,779,996, cli-adapter.interface.ts:183,277). The manager forwards the request at agent-process-manager.service.ts:1599-1601, then aborts on a missing acknowledgement. The Codex handle returns `providerId` at codex-app-server-lane.adapter.ts:1402-1406. Detection and token checks take no connection and stopped catalog takes only a working directory (:304-309,332-333,394-402).

Assign these files and their callers. Carry the explicit choice through preflight, catalog, spawn and acknowledgement. Keep implicit selection distinct from an explicit request. Validate a resume before probes and retain its stored home and workspace. Test through the manager on both hosts, including a legacy lane and unchanged Gemini validation.

### F10. The command contract is incomplete

The RPC method map and name registry are outside rows 1–3. Register X in both and in AuthRpcHandlers.METHODS (auth-rpc.handlers.ts:80-90). The manifest consumes that list. Include the shared save and delete types. The proposed activation union permits M2 on saved-key activation and makes the required shared revision optional. The save schema does not define the second revision. P:441-444 omits the pre-separation store-only target. P:265-266 forbids a new-home target for it. Existing guards reject a store-only save on a live API account (api-key-methods.ts:338-341), yet R:412 requires that legacy transition.

Define a discriminated command matrix with matching strict schemas and backend checks. Require M2 and its warning for legacy combined saves, M1 for saved-slot migration, and X only for the separately confirmed action. Cover malformed combinations, changed phases, store-only without provisioning and the unsupported host. Validate D23 before any invalidation.

### F11. The second confirmation caller is missing

The API block builds labels by provider (codex-api-key-block.component.ts:174-194). The sign-in block independently does the same and supplies no phase or binding. Only the former appears in section 2. One ambient resume and one new API lane can swap identities without changing either count. The UI cannot know which consumer belongs on B or X. A process-local registry also omits another process's live lane. P:992 only considers missed releases.

Pass a safe, path-free set of bound consumer descriptors to both callers. Define registration, updates and release for chat, lane and background lifetimes, including failed opens, cancellation and disposal. Test the actual B and X prompts against A, F and H with simultaneous distinct consumers. Keep an explicit incomplete result where coverage cannot be proved.

### F12. The slot state cannot prove what happened

Compare a failed replacement that retains an old saved key with a successful replacement followed by failed login. Both can leave a saved slot, no markers, no separation and a signed-out managed home. The user needs different statements in design-spec.md:439,441. An unconfirmed login adds another case. P:281-290 stores no outcome. The renderer projection also drops the proposed target and failed step, then compares outcomes to the shared revision (auth-state.service.ts:192-205,1321-1325).

Specify which safe facts survive restart and how they relate to the current slot generation. Never infer a successful replacement from slot presence. Preserve target and step through the renderer and compare revisions only within a home. Test fresh service instances from real persisted state for rows 2a–2c, 3, 3b, 4 and 4b, including unreadable slot status.

### F13. Crash recovery needs a child lifetime contract

The coordinator reclaims dead owners on reserve and acquireLease (:94,163). Neither isCurrent nor listHolds reclaims them (:213-239). Without a reclaiming admission check a crash can leave starts busy until another mutation. Conversely a dead host with no recorded child is reclaimable even if its login process still runs. The proposed lock returns only a release function (P:450-455). It never connects recordReservationChild to the spawned child.

Define child registration and settlement for login, logout and interactive sign-in. Reclaim safely before checking for a free route. Handle a failed release without losing the local pending decrement or leaving an unrecoverable live-host hold. Test host exit before and after child exit, plus release failure. Separate this from the decision about run leases.

## Verification log

I checked the worktree log and status through Ptah. HEAD was `a4f6b7e7bd` on `feat/codex-api-own-home`. Only the task directory was untracked. Ptah file search returned zero entries for that directory. I used a native listing and read the documents through Ptah. I reviewed the plan, decisions, requirements, comparison, context, design and root instructions. I traced source and failure sequences without running the product or reading credentials.

| Claim checked | Source opened | Result |
| --- | --- | --- |
| A. Unknown clears ownership, fresh API admission needs a marker | codex-home-auth.service.ts:116-122,253-279 and its spec:193 | Holds. With C2 already durable and a working selector, the single-host unknown/restart example holds. |
| A. Marker validity, missing data and persistence | codex-activation-state.ts:5-37,57-104, electron-state-storage.ts:73-88,186-213,400-429 | Shape and rename hold. A cached read does not prove a committed write. F1. |
| B. Replay, parent checks and cleanup | provider-account.service.ts:62-66,228-274, provider-account-route.ts:68-109,111-157, provider-account.store.ts:358-389 | Same request derives the same ID. Different labels conflict. EEXIST refuses adoption. Identity-checked, nonrecursive cleanup preserves AC-1.10. The hash helper is private. Reuse it explicitly. |
| B. Other process in flight | codex-home-coordinator.ts:338-355,366-385, provider-account.service.ts:228-231 | BEGIN IMMEDIATE excludes another cooperating attempt on the same database. The timeout can refuse a waiter safely. No other production Add caller surfaced. The outer lookup, different stores and P1 recovery remain open. An existing file or link also causes EEXIST without a crash. F2, F14. |
| C. Direct writers | codex-home-auth.service.ts:162,164,167,172,178,208,212,259, codex-activation-state.ts:70,77,96 | Complete. I searched for CodexActivationState, invalidateSlot and the literal codex.connectionActivation across the repository. Only the class writes the key in production. The eight sites cover confirm, stop, invalidation, pre-clear, ChatGPT success, both commits and reconciliation. F4 concerns whole-file replacement. |
| D21-1. One Electron state object | apps/ptah-electron/src/main.ts:83-86, di/container.ts:34-39, windows/main-window.ts:48, windows/create-child-window.ts:8, platform-electron/src/registration.ts:146-155, register-providers.ts:103-107, codex-home-auth.service.ts:93-109 and its spec:278-290 | Confirmed per main process. The windows create BrowserWindows. The factory resolves the shared object. The existing spec uses one home. |
| D21-2. Claude background inference | internal-query.service.ts:115-143, sdk-query-runner.service.ts:489-501,524-536,572-582, session-title.service.ts:65-70, sdk-model-service.ts:672-675, claude-idle-usage-probe.service.ts:67-75 | Confirmed for internal one-shot inference. The runner checks ambient currency and accepts a provider override. The title operation renames in process. The two named probes are distinct. Production admitClaudeRoute calls resolve to session-query-executor.service.ts:1057 and claude-cli.adapter.ts:558. Codex background receives the connection at codex-background-runner.ts:162-177. |
| D21-3. CLI account registration | cli-engine/src/lib/container.ts:469-470,764,966, auth-providers/src/lib/di/register.ts:336-342,379-385, register-thoth-libraries.ts:110-135, db-path.ts:54-65, phase-2-libraries.ts:526-527 | Confirmed. Registration, opening and store health are separate. CLI and Electron share the default production database when profiles and overrides agree. F5. |
| E. Import and live usage | codex-home-registry.ts:147-187, codex-account-ref.service.ts:31-62, codex-usage-roots.ts:109-171, codex-chat-host-ports.ts:260-270,656-667 | Partial discovery and duplicate checks hold. The chat port already accepts execution evidence. Proving the stored reference after restart and matching an ambient session need F6. |
| Claude reuse and deviations | comparison-claude-vs-codex-accounts.md:192-205,326-333, provider-account.service.ts:136-153, provider-account.store.spec.ts:1300-1306, codex-home-coordinator.ts:84-118,148-169 | AR-2 can omit full-run leases because they block transitions. Launch protection still matters. AR-3 needs shared evidence beyond a live marker. AR-4 needs a new physical candidate after EEXIST. Claude replay cannot supply one. Keep one logical request and document the mapping to physical attempts against R:519. No justification for a permanent cap. |
| D10, D23 and subprocess routing | api-key-methods.ts:363-389, codex-login.service.ts:177-207, codex-account-login-client.ts:73-121, codex-account-probe.ts:390-394, P:838-872, design-spec.md:392,546 | The slot and new-input sources, separate X and two warning placements agree. The probe uses account/read. The ambient config read at codex-home-auth.service.ts:310-314 belongs to usage eligibility. Keep it outside migration. F8, F10. |
| D18 and D19 | provider-account-rpc.handlers.ts:359-380,399-401,418,448,478,714-731, provider-account.service.ts:271-273,299-303, accounts-tab.component.ts:52,296-299,391-396, connection-kind.ts:49-78, connection-detail-drawer.component.ts:103-104,241-247 | S1 list only, S2 default Claude, S3 ID rule and separate Codex row fit. Pass the provider to list and both selections to avoid returning Claude data. No planned observable Claude change identified. Preserve the unchanged specs, isolated before/after images and whole-diff inventory. |
| Strict contracts and privacy | rpc-auth.types.ts:101-156, codex-account-admission.port.ts:11-46, provider-account-route.ts:90-109, provider-account.service.ts:62-66, P:198-261,344-356 | No explicit any or path in the proposed RPC projections. The backend route holds the path. The leaf uses a hashed ID. R:453-455 labels key secrecy NFR-1, paths NFR-2 and account names NFR-3. F9–F10 prevent a strict integration claim. |
| Probe and host coverage | codex-account-usage.service.ts:347-367,707-711, codex-runtime-composition.ts:288-295,853-870,1120-1165, codex-lane-composition.ts:131-183, codex-lane-runtime-composition.ts:140-209 | The default usage child uses the default resolver. Explicit use needs the shared client. The new tests must capture actual child environments, including login and logout. A capturePaths argument alone proves no spawn. |
| Batches and checks | P:120-181,903-906,949-979, design-spec.md:748-765, CLAUDE.md:63-89 | Numbered production rows are disjoint. Assign the existing coordinator spec to B2. Move the service crash test after B3. Run visual and template checks after B8 and integrated host changes. Include all design §12 states, prompts, Gemini and the negative control checks. Prevent overlapping B4/B8 checks in rpc-handlers. |

**Unverified.** The plan contains no implementation to compile or exercise. I could not verify actual keyring isolation, the chat disposal hook, a headless user activation entry point, full child environments, rendered parity or passing tests. The current login composition line 72 is a callback after sign-in. It cannot prove the child environment. No build, Nx, verify wrapper, external credential inspection or visual check ran.

## Acceptance coverage

Ranges below refer to AC numbers within each FA. A named test indicates intent. The gaps identify assertions or data paths still missing.

| Area | File or test home in P | Assessment |
| --- | --- | --- |
| FA-1 | 128-132,143,914,918,923 | 1.1–1.8 and 1.10 have named homes. Add 1.9 storage/database failure, no marker or slot change and successful retry. Test actual filesystem ownership and P1 recovery. |
| FA-2 | 143-147,915,923 | 2.1–2.9 are assigned. Test the interactive ChatGPT path separately from key RPCs, wrong migration letters, stale revisions and all store-only states. |
| FA-3 | 130,145,175-178,916-919,924,941 | 3.1, 3.3–3.5, 3.7–3.9 appear. Add 3.2 isolated admission and 3.6 safe signed-out/ChatGPT refusal. Prove 3.8–3.9 with admission after restart, beyond row text. |
| FA-4 | 131-135,155-162,919-921,927-935 | 4.1–4.11 have references. Add successful headless starts, actual activation, logout and usage probe environments, missing/wrong workspace bindings, and both hosts for the full R:313-323 matrix. |
| FA-5 | 136,158-166,919,922,930-934 | 5.1–5.8 have references. Add a real snapshot match, two simultaneous spend addresses, restart and the missing/late response order of 5.7. F6. |
| FA-6 | 172-181,936-953 | 6.1–6.9 and 6.12–6.13 have homes. 6.10–6.11 map to visual and exclusion checks. Include the separate sign-in caller, simultaneous card readiness and full visual scope. |
| FA-7 | 128-131,143,173-174,916,923,937-938 | 7.1, 7.5, 7.7–7.10 and 7.12 are named. Explicitly test 7.2–7.4 update-only continuity, post-commit routing and no ambient file access, 7.6 stale shared and target revisions, and 7.11 immediate loss after store-only. |
| FA-8 | 149,179-185,903,925-926,942-953,975-977 | 8.1–8.8 map to the guards, new identity specs and review rules. All three D19 identity tests and the explicit Gemini, user-key and unknown-mode exclusions are present. Compare S2 against a pre-change fixture as well as comparing the two new inputs. |

## Five logic questions

1. **Silent failure.** A failed C2 can still report success while another host chooses the old payer (F1).
2. **Unexpected action.** Retrying the saved-key move after a successful but unconfirmed login repeatedly refuses (F3).
3. **Wrong input result.** A valid ambient owner ID compared with the new card's managed owner ID yields a null match (F6).
4. **Dependency failure.** Failed registration can select the unsupported branch. A failed state read can look empty (F1, F5).
5. **Missing case.** Two account databases can share the fixed coordinator while their activation files differ (F2).

## Decisions

I treated a host that normally registers provider accounts as supporting them even after a failed startup. The alternative is to infer capability from a missing SQL token. R:305,458,512 and the CLI registration calls resolve this choice. The implementation signal is reversible. I made no change to D1–D26. D9 supersedes D4. D12–D17 govern comparison and routing. D18–D21 and D23 constrain the technical review. The other gate, lane and handoff decisions require no product change.

## Gate 2 coverage

| Blocker | Judgment | Basis |
| --- | --- | --- |
| A. RK-11 | Fails | Durable C2 handles a later unknown probe locally. C1 visibility, P1 recovery and occupied-home retry fail (F1–F3). |
| B. RK-12 | Partial | Same-lock exclusion and AC-1.10 hold for cooperating writers. Binding repair, losing requests, profile scope and exhaustion remain (F2, F14). |
| C. RK-14 | Partial | The direct writer inventory is complete. CLI whole-file writers escape the lock (F4). |
| D. D21 | Answers confirmed, fallback fails | One Electron storage instance, ambient internal inference and CLI store registration hold. The failure policy does not follow from those facts (F5). |
| E. Attribution | Fails | Import discovery can stay partial. The proposed owner factory drops verified ambient matches and the test misses admission during an outage (F6). |
