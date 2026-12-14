# Gate 2 review of #1733

## Verdict

REVISE — The plan can launch the wrong account, accept stale credentials across hosts and attribute usage to the wrong home.

## Findings

1. **Blocking — implementation-plan.md:210–217, 449–451, 650–652, 671. A1 only holds for matching database paths.** Electron calls `resolvePtahDbPath()` at `phase-2-libraries.ts:522–525`. The CLI calls it through `container.ts:948` and `thoth/register-thoth-libraries.ts:66–67,110–118`. Both normally share the production file. Different profiles or overrides select different files (`db-path.ts:11–15,34–64`) even with the same physical CODEX_HOME. Each database can then grant the same operation, miss a live lease and accept the other host's stale probe. A family-only ambient row also mixes revisions and registration when two hosts use different homes in one database. A test with two stores on one file misses both cases. Specify a common authority for reservations, leases and revisions keyed by physical home across hosts, with explicit failure behavior when unavailable. Keep isolated database settings and benchmark interfaces intact. Test same and different files against one home, then different homes against one file, in both directions (AC-25, AC-33, AC-34).

2. **Blocking — implementation-plan.md:231–255, 367–390. Admission can silently switch accounts.** A missing port goes straight to ambient. AC-27 still requires the default table for benchmarks. A remembered picker choice can also override a marked default because both use the same row (`provider-account.service.ts:298–308`, `provider-account.store.ts:386,655–656`). The first ambient registration needs a status read, but the plan starts it as NULL (line 458). Separate picker memory from marked defaults. Resolve unknown ambient kind before selection. Use one admission path for both hosts and benchmarks, including missing storage. Reject unavailable explicit choices and unconfirmed defaults. Show the resolved label before launch. Test marked A, last pick B, omitted start, cold start, missing port and wrong kind. Include schedules, resets and retries under G-1 through G-3 (`task-description.md:139–153,196–201`).

3. **Serious — implementation-plan.md:245–256, 387, 552–558. The lane contract does not reach the launch point.** C7 calls `admitCodexLane` while the port declares `admitCodexRoute`. The manager carries a Claude request (`agent-process-manager.service.ts:316,1110–1116,1576–1577`). The fallback at `codex-app-server-lane.adapter.ts:362` reads status. Launch resolves a profile at lines 489–501. The CLI profile takes the environment home at `codex-lane-runtime-composition.ts:154–156,173–189`. Specify one method, how the request conveys the connection id, and how both profile resolvers receive the captured route. Carry it through retries, trust, MCP, background work and resume. Acquire and release leases for ambient and named runs on all exits. Test child environment and label on both hosts, including failed starts.

4. **Serious — implementation-plan.md:210–223, 520–521, 701. Credential changes bypass the proposed rules.** FR-5 applies to each home (`task-description.md:98`). The retained ambient device flow spawns the CLI (`codex-login.service.ts:211–216`). It bypasses the proposed RPC home check and has no specified reservation. The slot-owner key push also enters through `api-key-methods.ts:206–210,232–243`. Route every supported mutation through the same home check, reservation and revision change. Record the device-flow conflict as unresolved pending an approved exception or a supported RPC equivalent. Do not silently remove the capability. Status reads must not advance the credential revision. The current store reservation at `provider-account.store.ts:524–534` accepts only sign-in and sign-out. Test status between start and resume, and races with the slot-owner path.

5. **Serious — implementation-plan.md:261–274, 452–463. Resume and history lack a complete lookup rule.** A fingerprint cannot locate an old ambient directory. Removed profiles are excluded from the live registry. Existing runs have no new evidence row. Electron already stores a home and rejects a mismatch with today's home (`codex-runtime-composition.ts:651–665`). Specify how saved execution metadata or a retained canonical path locates the original sessions, including tombstones. Define the upgrade rule for older ambient runs and the evidence check for execution separately. Test AC-19, AC-36 and AC-38 with a relabel, removal, changed override and duplicate thread ids. Never search another home on failure.

6. **Serious — implementation-plan.md:278–292, 563–571, 628–633. G-4 does not reach lane owners or CLI probes.** `cli-agents/limits/lane-owner.resolver.ts:128–129,162–164` requests the default owner. `cli-agents/limits/plan-limit-owner-discovery.service.ts:217–219,657–661,727` tracks one home. Both files are deferred to API-2 and its paths omit `cli-agents/`. CLI runtime supplies `usage: null` (`codex-lane-runtime-composition.ts:365`). The SDK default is null (`register-providers.ts:87–93`), so explicit homes can return unavailable (`codex-account-usage.service.ts:345–363`). Bind ChatGPT discovery and lane debit to the selected home before API-2. Wire CLI idle reads and pass the owner to the reader. Guard cache writes and reuse by revision, including probes started during a mutation. A final epoch comparison alone can accept an old cached value (`codex-account-usage-client.ts:497–500,543–547`). Test two accounts on one subscription and cross-host changes with a warm cache.

7. **Serious — implementation-plan.md:305–309, 585–591. Root deduplication cannot prevent record collisions.** The hosts supply reconciliation roots (`container.ts:745–753`, `phase-2-libraries.ts:324–329`). The contract expects path strings (`usage-reconciliation.types.ts:67`), specifically session directories (`codex-rollout-usage.reader.ts:84–85`). The collector key uses thread and offset only (lines 171–176). The report also deduplicates by source and key and checks ledger coverage by workspace and thread (`usage-summary.service.ts:395,528–536`, `provider-turn-queries.ts:194–215`). Carry a stable account reference through collection, reconciliation, ledger matching, model lookup and reporting. Preserve existing ambient keys. Test equal thread ids and offsets in two roots, duplicate roots, two imports on both hosts and relabel. Keep per-account figures and existing all-provider reports under D-10 (`decisions.md:15`).

8. **Serious — implementation-plan.md:45–70, 316–326, 548, 593–641. Trace and test ownership are incomplete.** All FR and G ids appear. AC-12, AC-13, AC-14 and AC-32 appear later but are absent from the trace. All 43 AC ids occur in the batch or test text. G-5 lacks a renderer write and test for both labels on usage and MCP surfaces (`task-description.md:174`). B7 claims API cases before #1732. API-1 lacks B7 for routing tests and API-2 lacks B8 for lane tests. Move all API cases behind #1732, including wrong-kind, spend-only and external replacement cases. Add explicit owners for AC-5, AC-15, AC-37 and AC-41 on the affected screens. Test no combined capacity or usage balance and no cross-account debit. Retain #1758 first and #1730 before the card UI (`task-description.md:218–224`).

9. **Serious — implementation-plan.md:469–471, 518–558, 565–588, 618–630. Write sets overlap and exceed six files.** API-1 reopens B1 types, B5 actions and B6 schema. API-2 reopens B9's owner resolver. B8 has six production files before its required tests. B7 also lists six files before adjacent specs. B8 limits the container edit to admission while B11 assigns it root wiring. Enumerate each source and spec, assign each file once, and split oversized work. Put shared edits behind their last required gate. Make the CLI import test depend explicitly on the root wiring.

10. **Moderate — implementation-plan.md:469–480, 594–641. Verification needs explicit ownership.** All 16 batches have a Required Skills line. Filtered coordinator commands and template checks are appropriate. Add affected Electron and renderer checks for shared changes, keep wrappers and Nx with the coordinator, and avoid checks during edits to the same project (`CLAUDE.md:61–79`). Make the design handoff and dark and light Electron review explicit for API-3 as for B12 and B13. Include the required UI skills in those assignments.

## Verified claims

| Plan claim | Result | Evidence |
| --- | --- | --- |
| 76–79 provider, selection key, unique operation, required binding profile, nullable lease | Verified | `0058_provider_accounts.ts:13–16,30–39,43–54,58–62,74–83` |
| 84 both scopes in one transaction, busy check | Verified for Claude | `provider-account.service.ts:274–307` |
| 212 named epoch advances | Verified for named only | `provider-account.store.ts:530–541` |
| 215–217 recovery and lease check | Verified with host and prior-state conditions | `provider-account.store.ts:662–666,708–734` |
| 700 Claude-only admission | Verified | `provider-account-admission.port.ts:226–229,293–296` |
| 99 CLI browser and device login | Verified | `codex-login.service.ts:201–216` |
| 97 undefined home callback | Verified | `plan-usage.service.ts:257`, `codex-plan-usage.reader.ts:59–75` |
| 98 idle Electron profile throws | Verified | `codex-runtime-composition.ts:491–497` |
| 105 CLI rejects empty override | Verified | `codex-lane-runtime-composition.ts:129–144` |
| 104 fallback controls launch | Wrong for launch | `codex-app-server-lane.adapter.ts:362,489–501` |
| 107 home check at line 273 | Wrong line | `codex-app-server-process.ts:318–325` |
| 198, 424 existing loginApiKey | Wrong name | `codex-account-login-client.ts:64–76` uses `loginWithApiKey` |

**D-6 is consistent with FR-24 and D-9 b.** Codex manages storage scoped to the home. Ptah needs no key readback for status, execution, logout or spend attribution (`research-report.md:19–32`, `codex-home-auth.service.ts:105`). Keep the #1732 slot owner separate. Test restart without re-entry, failed B login, B logout and A still running. Require re-entry after external logout.

**Boundaries.** The proposed connection ids respect #1758. The stored Claude discriminator is internal. U-2 stays intact. No Electron import into CLI is proposed. The token port and host composition fit the scope and feature rules (`eslint.config.mjs:288–300,324–337,381–388`, `cli-engine/project.json:6`). Keep host-specific browser and profile creation in composition.

## Lane-introduced constraints

None. This was a document review with ranged source checks. No build, test, Nx or verification wrapper ran. The UI skill files exist under `.claude/skills/`. No skill loader was listed for this lane. No UI design or visual review was performed.

## Proposed Removals

Replace the browser CLI spawn with App Server start and cancel. Preserve validated browser opening (`codex-login.service.ts:319–325`) and test cancellation and late completion. The plan retains ambient device authentication. Finding 4 covers the unresolved conflict. No other capability removal is proposed.

## Re-review round 1

Verdict: REVISE

The revision settles the choice of coordination store and the device exception. An unlocked launch is still possible. The import worker cannot accept the proposed root records.

### Status of findings 1–10

Line numbers in this table refer to `implementation-plan.md`.

| # | Status | Evidence and remaining work |
| --- | --- | --- |
| 1 | Partly resolved | 353–399, 715–720 replace A1 and test both database layouts. Lines 424–425 make coordination optional. See R1-1 and R1-2. |
| 2 | Partly resolved | 409–440 implement D-12 b. The split between a marked default and a remembered pick is correct. Bind the preview to the launch and reject an explicit missing profile even without a store. See R1-1 and R1-3. |
| 3 | Partly resolved | 444–463 reach both profile resolvers. The adapter option type, provider input and lease lifetime remain incomplete. See R1-2 and R1-4. |
| 4 | Resolved | 374–385, 514–524, 686, 772, 797 cover device and slot mutations, the pending FR-5 exception and read-only status under D-12 c. Cancel must use the existing reservation id per line 377. |
| 5 | Partly resolved | 467–479 retain a path and define the upgrade case. Lines 472–473 omit a live-profile check. A removed profile can still match all listed evidence because removal keeps its home and credentials (651–653). Require a live profile for named execution, allow tombstones for history, and test blocked execution after removal (AC-19). Check physical identity before reading a retained path so a replacement directory cannot supply another account's history (AC-38). |
| 6 | Resolved | 483–493, 690–693, 697 cover selected-home lane debit, both usage clients and cache checks under 382–384. |
| 7 | Partly resolved | 503–512 fix named event keys and specify ledger matching. The worker and repository contracts still drop the reference. See R1-5. |
| 8 | Partly resolved | 49–76 now include all 43 AC ids. Lines 697–705 assign UI and CLI tests. Move FR-17 at 67 to API-2. Split AC-28(e) at 58 and 687 so the move to the API id runs after #1732, consistent with 708. Keep the pre-gate wrong-kind refusal separate. |
| 9 | Partly resolved | 660–663, 677–705, 779. Each enumerated set has at most six files. E-1 is the only repeated named write. B14c has four fixed files and two unnamed components, with no named usage or MCP tests. Identify the files and split before dispatch. Add the missing writers in R1-3 through R1-5, keeping the same limits. |
| 10 | Partly resolved | 664–675, 699–705 assign the coordinator, scoped checks, design and Electron review. The skills column covers every batch. Add the lane-required `angular-frontend-patterns` to UI assignments and include affected Electron checks for shared runtime changes such as B5a (`CLAUDE.md:75–79`). |

### Conflicting text

The precedence rule at `implementation-plan.md:345–349` covers earlier prose. It cannot reliably override the later SQL, contracts or decisions. Remove stale instructions at these locations.

- **11–15, 85, 87, 149–154, 217–225, 269–275** still direct Codex to the main operation and lease tables, family row or profile epoch. **638–644** repeat the obsolete schema after the override. **743–744, 753, 763** still name the old recovery, epoch or two-table rollback. Use 365–385, 409–420 and 467–469 as the single schema definition. Include last picks, retained path, label and revision. Keep the coordinator separate.
- **18, 49** imply RPC only and point to R1-C for mutations. Reference R1-H and its ambient device exception at 519–520.
- **239–246, 255–260** allow stored selection or absent-port fallback without the full checks at 421–431. Use the admission service for every start. **279–281** use the current ambient snapshot even after the override changes. Resolve the label by the bound fingerprint, with the saved label as fallback.
- **313–317** rely on the existing importer key. Limit that rule to the compatible ambient case in 507–510.
- **499** assigns B13b, which does not exist. Lines 702 and 814 assign B14c. **532, 552, 623** assign API edits to files owned by B1 or B5b. Align with 677, 684, 703 and 777–779. Keep API behavior behind #1732. **613** still calls the existing method `loginApiKey`. Its name is `loginWithApiKey` (`codex-account-login-client.ts:64–70`).
- **570, 578** use a reservation id for lease release. Lines 366–368 define different identifiers. Use the lease id on the run route and release only that lease.

### New Blocking or Serious findings

1. **Blocking — implementation-plan.md:386–389, 424–427, 438. A missing account store can disable coordination.** D-12 b permits ambient-only operation. D-12 a still requires both hosts to coordinate and refuse when coordination fails (`decisions.md:17`). The first branch can also replace an explicit named selection with ambient before step 2. Register the coordinator independently of the account store. Require an ambient lease for every no-store launch, reject explicit named requests, and test missing coordinator, busy ambient and valid ambient through the benchmark interface.

2. **Serious — implementation-plan.md:371–385, 426–431, 460–461, 472–473. The lease does not have a safe start and end rule.** A mutation can complete between an account check and lease acquisition. A spawn-level finally can release while the child still runs. `agent-process-manager.service.ts:1701–1722` returns the tracked handle before the completion callbacks at 2196 and 2260. Acquire the lease before the authoritative account and resume checks, or compare the checked revision atomically on acquisition. Hold through actual chat or lane termination. Release on failed start or confirmed exit. Record child ownership before relying on host-death reclaim. Test a mutation in the admission gap, after spawn returns, and after host death with a live child.

3. **Serious — implementation-plan.md:432–440, 556–563, 687. The preview and start can select different defaults.** The preview returns a label. An omitted launch can resolve the default again after another client changes it. The request has no expected preview identity. This violates the shown-default rule (`task-description.md:151`). Return a stable account reference and expected revision from preview. Admit that exact choice or require a new preview. Show the lane label before spawn. Assign the preview and schedule persistence contracts to concrete writers and test a default change between preview and admission.

4. **Serious — implementation-plan.md:446–457, 557, 689–690. The new lane field lacks a typed path.** `codex-app-server-lane.adapter.ts:481` accepts `CliCommandOptions`. The existing admission field belongs to Claude only (`cli-adapter.interface.ts:139–145,180`). The status methods receive a home, with ambient callers at `codex-app-server-lane.adapter.ts:310,333–345,358–362`. The selection union carries no provider (`provider-account.types.ts:251–260`, `agent-process.types.ts:684–691`). Assign the backend option declaration to B8a or a separate batch. Specify the source of the requested connection id for omitted and explicit selections. Pass the admitted home to launch checks and keep ambient detection separate. Test both provider ids through the actual lane entry points.

5. **Blocking — implementation-plan.md:503–510, 695–697. The new root type breaks the importer.** `usage-reconciliation.service.ts:486–494` promises strings. Electron forwards the roots at `usage-import-start.ts:85` to an absolute-string array schema in `usage-import-worker-protocol.ts:14–27`. The proposed objects fail that schema. `session-stats-repository.ts:200–201` also forwards only workspace, thread and time. None of these contracts has an assigned writer. Carry the reference through worker initialization and updates, reconciliation, collector input, ledger storage and repository calls. Keep the directory path separate. Test real worker validation and two equal thread ids in separate homes. Scope internal identity by fingerprint for distinct ambient homes sharing one database (419–420), preserving existing single-home keys.

### Coordination spot checks

- `sqlite-connection.service.ts:105–111,137,873–880` confirms WAL, the timeout, private factory and exported lazy constructor. `persistence-sqlite/src/index.ts:11–16` exports the type. B4b's export is appropriate.
- `provider-account-route.ts:35–43` hashes device, inode and birth time. It resolves the real path separately. Correct the description at line 360.
- `provider-account-host.ts:53–56,92–97` never proves a foreign machine's holder dead. A live recorded child also prevents reclaim. Limit the dead-holder test at line 719 to proven local death. Keep foreign or unknown holders busy. The WAL precedent covers a local database. It provides no evidence of cross-machine coordination. Do not infer remote process death from a local PID check.
- `codex-lane-composition.ts:145–151` confirms Electron selects the home at line 147. The CLI equivalent is `codex-lane-runtime-composition.ts:154–156,175`. Both are valid insertion points.

## Re-review round 2

Verdict: REVISE

Two serious gaps remain. The chat gate can lose the selected account. The ledger has no storage for the account reference required by the new query.

### Status

All plan lines refer to the current `implementation-plan.md`. The conflict numbers follow the six bullets in round 1.

| Item | Status | Plan lines and evidence |
| --- | --- | --- |
| R1-1, row 1 | Resolved | 420–430, 465–469, 850, 870–880 require the coordinator even without a store. The benchmark cases include busy, missing coordinator and explicit named refusal. |
| R1-2 | Resolved | 398–418, 476–478, 539–552, 890–892 compare revisions in the lease transaction and retain the lease until termination. See finding 3 for the PID detail. |
| R1-3, row 2 | Partly resolved | 479–492, 681–685, 698, 893–894 bind the preview in the service. The chat transport and gate are missing. See finding 1. The schedule exclusion agrees with `cron-job.service.ts:288–297`. |
| R1-4, row 3 | Resolved | 509–538, 840–841, 858 specify the option, connection, host resolvers, admitted home and gated API test. `codex-app-server-lane.adapter.ts:481–501` passes options to the resolver and uses its home for account and MCP checks. |
| Row 5 | Resolved | 556–576, 839, 898 require a live profile for execution and check physical identity before history reads. The separate chat gate issue is in finding 1. |
| R1-5, row 7 | Partly resolved | 609–638, 846–850 cover both worker messages, old strings, root records and fingerprint scopes. `usage-import-worker-protocol.ts:14–27,39–44` confirms both messages use one schema. See finding 2 for storage. |
| Row 8 | Partly resolved | 63–64, 75, 85–87, 838, 858–859 fix FR-17 and split AC-28(e). The test strategy at 868 and 883 still crosses the gate. |
| Row 9 | Partly resolved | 827–860 name the UI specs and worker writers within six files. Chat writers and the ledger migration still need assignments. |
| Row 10 | Partly resolved | 813–823, 834, 851–860 add the skills, visual gate and B5a checks. Some project lists still omit required checks. See finding 4. |
| Coordination checks | Resolved | 374–397, 876–879 match `provider-account-route.ts:35–43` and `provider-account-host.ts:92–97`. The hash excludes the path. Unknown or foreign owners stay busy pending confirmation. |
| Conflict 1 — schema, recovery, rollback | Partly resolved | 14–19, 379–418, 450–461, 556–558, 912–926, 935–945 remove the old authority. Lines 785–789 contradict each other about the saved revision. |
| Conflict 2 — device exception | Resolved | 22–25, 54, 642–646, 944 agree on R1-H and ambient device auth. |
| Conflict 3 — fallback and label | Resolved | 249–256, 274–278, 291–295, 462–478 centralize selection and use the bound fingerprint and saved label. |
| Conflict 4 — importer key | Resolved | 329–332, 627–633, 942, 950 reserve legacy keys for one ambient fingerprint. |
| Conflict 5 — owners and method | Resolved | 594–597, 658, 679, 752, 765–768, 855–858 assign the UI, tuple, field and API implementation. `codex-account-login-client.ts:64–76` confirms `loginWithApiKey` and `logout`. |
| Conflict 6 — release id | Resolved | 410–415, 542–545, 706, 716–717 use the lease id throughout. |

### Findings

1. **Serious — implementation-plan.md:249–256, 479–487, 827–838, 851. The chat gate can discard the user's choice.** The preview and backend port have an expected admission. The assigned writers omit the chat start contract and gate. `rpc-chat.types.ts:150–155` declares only the selection. `chat-rpc.schema.ts:69–80` permits extra fields but does not validate the preview. `chat-session.service.ts:1279–1282,4228–4235` sends only the selection and workspace to the gate. `chat-slash-command-router.service.ts:139–147,154–161` looks up Claude bindings, refuses a non-Claude binding and returns no fresh selection for a non-Claude provider. A named start can reach admission as omitted and run the wrong default (G-1, `task-description.md:151`). A valid named resume can fail before R1-D. Assign a chat batch to validate and forward the preview and selection through the actual start path. Route Codex through R1-B for starts and R1-D with a lease for resume. Keep Claude checks intact. Test through chat RPC with preview A, changed default B, a stale revision and a valid named resume.

2. **Serious — implementation-plan.md:607–608, 623–626, 779–790, 849. The ledger cannot store the required account reference as specified.** B11b requires ledger `account_ref`. Migration 0095 lists only four new tables and forbids altering existing tables. None maps a usage turn to its account. `session-stats-repository.ts:305–324` writes no such field. `provider-turn-queries.ts:200–215` matches live checkpoint and lane rows. Prefixing imported keys alone cannot distinguish those live rows. A live turn in A can suppress usage in B with the same thread id. Add an additive turn-to-account table keyed by the existing turn identity or explicitly allow a migrated column. Assign writes for live chat, lane and imported turns, define legacy ambient handling and include the reference in the lookup cache at `usage-summary.service.ts:530–536`. Test live A plus imported A and B with equal thread ids. Count A once and retain B.

3. **Moderate — implementation-plan.md:398–402, 548–551. The PID source is conditional.** `codex-app-server-process.ts:288–291` uses optional `whenSpawned` and accepts a null result. B5a already owns the fallback. Specify the direct child PID for synchronous spawn, wait for a valid PID before work and treat failed spawn separately. Test both paths.

4. **Moderate — implementation-plan.md:785–789, 813–820, 830–832, 847–848, 863, 868, 883. Some instructions still disagree.** R1-D at 556–558 requires a saved revision. Distinguish that snapshot from the live counter in R1-A. Add Electron and cli-engine to B3a, B3b and B4a, and cli-engine to B11c and B11d per the batch rules and `CLAUDE.md:75–79`. Limit B5 and B7 to pre-gate cases. Put API sign-in and AC-28(a,d,e2) tests in API-1 as specified at 858.

## Re-review round 3 (extra, U-3)

Verdict: REVISE

One Serious finding remains. The plan assigns different usage references to the same live and imported turn when two ambient homes share a database.

### Status

Line numbers refer to the revised `implementation-plan.md`.

| Item | Status | Plan lines and evidence |
| --- | --- | --- |
| Round 2 finding 1 | Resolved | 503–537, 939–941 cover strict preview validation, forwarding, fresh admission and resume with a lease. The tests cover a changed default, a stale revision and a valid named resume. Confirmed the existing gaps at `chat-rpc.schema.ts:69–80`, `chat-session.service.ts:1279–1282,2572–2577` and `chat-slash-command-router.service.ts:139–161`. |
| Round 2 finding 2 | Partly resolved | 661–695, 881–888, 950–953 supply storage, transactional writes, both query arms and the cache key. S0014 is correct. `session-store-migrations.ts:68,301` shows the turn key and version 13. `session-stats-repository.ts:305–311` confirms the missing field. See finding 1 below. |
| Round 2 finding 3 | Resolved | 398–415, 598–600, 934 require a valid PID before work and test direct, delayed and failed spawn. Confirmed the optional promise and direct PID at `codex-app-server-process.ts:288–291,877`. |
| Round 2 finding 4 | Resolved | 605–609, 874–880, 930–932, 949–950, 962, 972–973, 988–989 align the snapshot, project lists and API test gate. |
| R1-3 / row 2 | Resolved | 510–535, 939–940 bind the preview through chat RPC. B7d owns both the gate and the session service. |
| R1-5 / row 7 | Partly resolved | 696–725, 948–953 preserve string roots and carry root records through the worker. Live attribution still differs for a second ambient fingerprint. |
| Row 8 | Resolved | 935, 938, 962, 972–973, 988–989 keep AC-28 b/c/e1 before #1732 and put API login and a/d/e2 in API-1. |
| Row 9 | Partly resolved | 939–940, 950–953 assign the chat and migration files within six writes. B11f omits the attribution producer and type. See finding 2 below. |
| Row 10 | Resolved | 916–923, 930–932, 949–950 include the requested host checks and retain the UI skills and Electron review. |
| Conflict 1 | Resolved | 605–609, 874–880 distinguish the immutable run snapshot from the live counter in the coordination file. |

### Findings

1. **Serious — implementation-plan.md:675–691, 715–725, 953. A second ambient home loses its identity on live chat turns.** B11f says ambient writes no reference. The join then treats every such turn as `ambient`. If home A has claimed the legacy keys, an import from home B uses `ambient:<fingerprint B>`. A live B turn cannot suppress its own import. It can instead suppress an A import with the same workspace and thread id. This violates G-4 and AC-43 (`task-description.md:154,212`). Both query arms use the thread and workspace, and the report caches the result (`provider-turn-queries.ts:200–215`, `usage-summary.service.ts:530–536`). **Fix** — Resolve the usage reference once per database and physical home for chat, lane and import, including when live usage comes first. Only the legacy owner may omit the row. Store the scoped reference for every other ambient home. Test A claiming legacy keys, live B, then imports A and B with equal thread ids. Count B once and retain A.

2. **Moderate — implementation-plan.md:679–683, 953. The B11f stop condition already applies.** The only assigned source is `session-metadata-store.ts`. The type at `codex-session-usage-owner.ts:89–93` has only billing mode and an optional owner key. The producer at `codex-chat-adapter.ts:1091–1097` sends only those fields. **Fix** — Add both files and their focused specs to B11f within the six-file limit. Pass the admitted usage reference through the adapter to the checkpoint writer. Test a named subscription without an owner key and the second ambient home in finding 1.

## Re-review round 4 (post-#1758, scoped)

Verdict: REVISE

Reviewed the round-4 changes against merge `8c2b049736` containing `4ac417cf42`. Line numbers below refer to the current implementation plan unless a source file is named. Static review only.

| Scope | Status | Evidence |
| --- | --- | --- |
| Round 3 finding 1 (Serious) | Partly resolved | 686–716, 739–751, 771–784, 854, 998, 1010–1015. Chat, lane and import share the reference rule. Only the legacy owner among resolved homes omits the row. The A/B test covers equal thread ids. The claim still belongs to the wrong database and requires an optional store. |
| Round 3 finding 2 (Moderate) | Resolved | 721–733, 1013–1014. B11f owns the attribution type, adapter, checkpoint writer and three specs. The subscription and second-home cases are explicit. The separate host handoff needs the contract below. |
| Merged citations and behavior | Verified | 119–120, 259, 308–320, 487, 1112, 1237–1243. Singleton injection/read at `workspace-provider-profile-resolver.ts:254–255,324` and undefined home at `plan-usage.service.ts:258` match. Only Claude ids reconcile or alias (`claude-connection-ids.ts:11–19,36–43`, `session-runtime-identity.ts:65–71`). `provider-owner.resolver.ts:200–206,232–259,461–485` supports `accountOwnerKey('codex-api', profileId)` and per-home lookup. The account tuple, copy addition and interim sign-in derivation match `provider-account.types.ts:12`, `account-presentation.ts:177–179` and `codex-sign-in-mode.ts:3–13`. |
| B4c / B11f / B11g | 3 / 6 / 2 writes | 962–984, 991–993, 998, 1012–1015. Dependencies order B3a/B4b before B4c, B11e/B7d before B11f, then B11g before B12. The shared focused Jest, TypeScript and ESLint commands and separate coordinator checks apply. All three declare Required Skills as none. B11f and B11g have unique writers. B4c conflicts with B4b. |

### Findings

1. **Serious — 693–720, 771–779, 989, 992. The database pairing assumption already fails.** `db-path.ts:54–64` honors `PTAH_DB_PATH` independently of `PTAH_SESSIONS_DB_PATH` in `session-store-db-path.ts:20–31`. Electron and CLI both use the latter default (`phase-1-infra.ts:168–170`, `container.ts:536–538`, `register-session-store.ts:40–45`). Two main files can share one ledger even in the same directory. Each can elect a different legacy home, so both omit the row and use identical legacy import keys. A live B turn can again suppress A's import (G-4, AC-43). Also, B3a puts the claim on the account store, which 447–454, 490–493 and 1015 explicitly allow to be absent. Refusal on store failure cannot satisfy the valid ambient CLI case. **Fix** — Make the session ledger authoritative for the atomic claim through a port available independently of account registration. Assign the migration, port and host wiring before B4c consumers. Test two main files sharing a ledger, restart, and an ambient CLI launch without the account store. A parent-directory check cannot establish this invariant.

2. **Moderate — 527–537, 728–733, 1013–1014. The host check comes too late for the adapter contract.** The execution result can reach `profile()` through `chat-runtime-profile.service.ts:144–153` and `codex-chat-host-ports.ts:380–386`. But `resolveBilling` is a separate call taking only context, home and signal (`codex-chat-adapter.ts:114–121,652–671`, `codex-chat-host-ports.ts:296–303`). At adapter lines 484–486 its result replaces the prepared fallback. Adding a return field alone supplies no session-specific input. **Fix** — Require B7a/B7d to expose the already admitted reference on the resolved execution for start and resume. Have B11g return it alongside the prepared profile and B11f retain it independently of billing, or pass it explicitly into billing. Set that contract before B11f closes. Test concurrent opens with different references and a billing result without an owner key.

3. **Moderate — 965–967, 992–993, 1023, 1122. Duplicate registration writer.** B4b and B4c both write `register-providers.ts`. Sequential execution avoids overlap, but E-1 covers only API-1. **Fix** — Let B4c create the resolver and spec after B3a/B4a, then let B4b own both registrations and make B7a depend on the completed registration. Preserve the existing API-1 exception.

## Re-review round 5 (scoped)

Verdict: REVISE

All three round-4 findings are resolved. One new Serious dependency issue remains. References below use current plan lines unless a source file is named. Static review only.

| Round-4 finding | Status | Evidence |
| --- | --- | --- |
| 1. Ledger authority and optional account store | Resolved | 693–731, 766–772, 949–960, 1013–1014, 1036–1038, 1041. S0014 owns the claim and account rows. B11h claims and reads the owner in one ledger transaction. Electron and CLI both call the shared registration (`phase-1-infra.ts:168–170`, `container.ts:536–540`). `register-session-store.ts:38–64` constructs repositories on the same database and registers them by class. The planned cases cover two main files sharing one ledger, restart and ambient CLI without an account store. |
| 2. Session reference independent of billing | Resolved | 732–750, 772–774, 1023, 1025, 1039–1040. B7a/B7d retain the admitted reference for start and resume. The execution spread at `chat-runtime-profile.service.ts:144–153` reaches `codex-chat-host-ports.ts:380–386`. B11g returns the reference beside the profile. B11f keeps it separately from the billing fallback at `codex-chat-adapter.ts:484–486` through attribution at 1091–1097. Concurrent sessions and missing owner keys have explicit cases. |
| 3. Duplicate registration writer | Resolved | 1017–1018, 1023, 1038, 1049. B4c writes only the resolver and spec. B4b owns both registrations before the existing API-1 exception. B7a and B11b depend on B4b. |

**Batch checks** (1013–1041). Write counts including specs are B2 3, B3a 4, B4b 5, B4c 2, B7a 4, B7d 4, B11b 5, B11e 6, B11f 6, B11g 2, B11h 4 and B12 2. No additional duplicate writer was found. The declared graph is acyclic, including B4a → B11a → B11e → B11h → B4c → B4b → B7a. It omits the dependency below.

### Finding

1. **Serious — 1017–1018, 1037, 1280. B4c needs a runtime export assigned to its successor.** B11h creates and registers `CodexUsageScopeRepository`. B4c injects it by class, which requires the class value. The package alias resolves to `libs/backend/persistence-sqlite/src/index.ts` (`tsconfig.base.json:178–180`). That entry point lists explicit exports (`index.ts:124–127,164–173`). Only B4b adds the class export, and B4b depends on B4c. B4c therefore cannot type-check its package import in the prescribed order. Adding the reverse dependency would create a cycle. **Fix** — Move sole ownership of `persistence-sqlite/src/index.ts` and both planned exports, including `defaultBetterSqlite3Factory`, to B11h. Update the ownership note at 461–462. B11h then writes five files and B4b four. The declared order and single-writer rule remain intact.

## Re-review round 6 (scoped)

Verdict: APPROVED

- **Round 5 Serious finding resolved.** B11h (1038) exports both `CodexUsageScopeRepository` and `defaultBetterSqlite3Factory` before B4c imports the repository and B4b consumes the factory (1018–1019, 1281).
- **R1-A matches.** The factory text (460–463) assigns both exports to B11h.
- **File limits pass.** Including specs, B11h writes five files and B4b writes four.
- **Ownership passes.** B11h alone writes `libs/backend/persistence-sqlite/src/index.ts`. B4b owns the coordinator and registration files, subject to the existing API-1 exception for `register-providers.ts` (1050, 1149).
- **No stale assignment found.** The round-6 log (1287) describes the former B4b assignment only as history. No Blocking or Serious finding remains in scope.
