# Dry run: GitHub sync for Ptah tasks (no write done)

Date of audit: 2026-12-28. Base: origin/main 1e609d6c55. GitHub was read only. Nothing below is applied.

## Counts

| True status of task | Count |
|---|---|
| done | 556 |
| open (still valid) | 100 |
| partly done | 46 |
| epic, still open | 6 |
| cancelled (carrier) | 20 |
| obsolete | 7 |
| duplicate | 2 |
| live in another session (report only) | 2 |
| this audit task | 1 |
| **total** | 740 |

The total holds the 737 carriers on main and 3 tasks that exist only in other worktrees (TASK_2026_2556_718a, TASK_2026_2639_cac5, TASK_2026_2628_bcd7). One more is live in another session.

| Proposed GitHub change | Count |
|---|---|
| Issues to create (tasks) | 91 |
| Issues to create (epics with checklist) | 6 |
| Existing open issues to link (add marker line to body) | 9 (covering 13 tasks) |
| Existing open issues to close (merged work) | 2 |
| New labels | 2 (`ptah-task`, `epic`) |
| Carriers with a wrong status (corrected in this pull request) | 170 |
| Unknown verdicts | 0 tasks, 2 issues |

## Existing open issues: audit result

All 72 open issues were audited. Result: open 60, partly-done 8, already-done 2, unknown 2. Issues with open work in an open pull request: 32.

## Proposed closures (work is merged)

- #1645 ci(msstore): harden commit-mode final status verification
  - Evidence: PR #1677 (merged); .github/workflows/publish-electron.yml:1139-1388
  - Comment: Completed in #1677. The release workflow now checks the draft submission ID, retries a pending or mismatched status within a deadline, and rejects canceled or unrecognized statuses.
- #1774 test(mcp-bench): host-launcher guard-mode spec is flaky on CI
  - Evidence: PR #1852 (merged); tools/mcp-bench/src/transport/host-launcher.spec.ts:143
  - Comment: Completed in #1852. The guard-mode spec now waits for a sample that saw the held handle and no longer depends on timing.

Note: #1733 (several Codex accounts) was first proposed for closure. A second family found that interactive sign-in still starts the older login flow. It stays open and gets a task marker.

## Proposed links (marker line added to an existing issue body)

| Issue | Title | Tasks |
|---|---|---|
| #1503 | Marketplace: import MCP servers from Claude, Codex, agy and other CLIs | TASK_2026_MARKETPLACE_CLI_IMPORT |
| #1531 | Scheduled jobs should run as persisted interactive sessions with a per | TASK_1530_1531 |
| #1686 | Lanes spawned from scheduled runs have no parent session: completion s | TASK_1530_1531 |
| #1733 | feat: multiple Codex accounts via one CODEX_HOME each | TASK_2026_715_6cba |
| #1908 | Native desktop controls for Ptah agents — Ubuntu first | TASK_2026_2505_6fb7, TASK_2026_2507_79f0, TASK_2026_2508_0b10, TASK_2026_2509_52b9 |
| #2006 | Remote sessions in chat: finish activation (follow-up to #2003) | TASK_2026_2589_2d61 |
| #2012 | Memory curator: failed extraction retries are lost on restart or give  | TASK_2026_2570_9969 |
| #2016 | Spaces: run a connected server's full dashboard inside Ptah as an MCP  | TASK_2026_495_2d9f, TASK_2026_581_2af1 |
| #2033 | Agents in Antigravity CLI ignore ptah_lane MCP tools due to lazy-loadi | TASK_2026_2486_35d5 |

A related issue (no marker) is named in the body of TASK_2026_2552_43f9: #1977.

## Proposed new issues

Full bodies are in `dry-run-bodies.md`. Each body ends with the line `Ptah task: TASK_...`.

| # | Marker | Kind | Title | Labels |
|---|---|---|---|---|
| 1 | TASK_2026_1010_ab69 | task | Timers adoption batches (family T, step 5) | enhancement, ptah-task |
| 2 | TASK_2026_155 | task | Add a /goal workflow: a session completion condition with a Stop-hook evaluator loop | enhancement, ptah-task |
| 3 | TASK_2026_2299_p11 | task | OpenCode as a main-chat provider and lane over ACP (program P11a-c) | enhancement, ptah-task |
| 4 | TASK_2026_2300_p12 | task | Provider-session consolidation across agy, Grok and OpenCode (program P12) | enhancement, ptah-task |
| 5 | TASK_2026_2305_p10 | task | Grok as a main-chat provider over ACP (program P10) | enhancement, ptah-task |
| 6 | TASK_2026_2307_glmcode | task | Rebuild Z.AI as a GLM coding-plan integration (like Kimi Code) | enhancement, ptah-task |
| 7 | TASK_2026_2308_provswitch | task | Continuing a chat after a main-agent switch sends the new provider's model | bug, ptah-task |
| 8 | TASK_2026_2332_5b4f | task | Raise Ptah MCP tool adoption in chat agents and CLI lanes | enhancement, ptah-task |
| 9 | TASK_2026_2386_774c | task | Feed harvested tasks into memory and lane-routing scores | enhancement, ptah-task |
| 10 | TASK_2026_2387_2ffa | task | Close out no-session tasks, backfill and show harvest results | enhancement, ptah-task |
| 11 | TASK_2026_2437_f18f | task | Defer only the stale chain, not the whole batch, in retirement apply | bug, ptah-task |
| 12 | TASK_2026_2440_1cb2 | task | Narrow hygiene retirement deferral to the affected chain | bug, ptah-task |
| 13 | TASK_2026_2456_c97d | task | Show Command Center header as running while owned work runs | bug, ptah-task |
| 14 | TASK_2026_2458_c54c | task | Remote browser access to Ptah over Tailscale (program) | enhancement, ptah-task |
| 15 | TASK_2026_246 | task | Humanize agent-generation: split its god files behind an unchanged facade | enhancement, ptah-task |
| 16 | TASK_2026_2475_6884 | task | Run heavy credential test on Ptah Dev Electron instance | enhancement, ptah-task |
| 17 | TASK_2026_2490_307f | task | Fix automatic handoff edge cases left open on PR #1831 | bug, ptah-task |
| 18 | TASK_2026_2539_59dd | task | Fix the plan-limit dials disclosure accessibility defects | bug, ptah-task |
| 19 | TASK_2026_2544_9f40 | task | Build a gated training-data pipeline from local agent history | enhancement, ptah-task |
| 20 | TASK_2026_2545_2224 | task | Cap child session reports in code and finish stale-signal follow-ups | bug, ptah-task |
| 21 | TASK_2026_2552_43f9 | task | Show usage and cost for API-key providers in Analytics and the stats sidebar | enhancement, ptah-task |
| 22 | TASK_2026_2568_0f6e | task | Wire spawn-time skill list into lane-completion F3 (skills_delivered) | enhancement, ptah-task |
| 23 | TASK_2026_2571_19f7 | task | Follow up on PR A review-deferred precision and race-condition gaps | bug, ptah-task |
| 24 | TASK_2026_2604_e0c2 | task | Add delegate-first mode for child sessions and chats | enhancement, ptah-task |
| 25 | TASK_2026_269 | task | Regenerate registry.md from the task-index watcher, not only from an RPC | enhancement, ptah-task |
| 26 | TASK_2026_274 | task | Merge the two subprocess probes into one spawnAndCapture utility in platform-core | enhancement, ptah-task |
| 27 | TASK_2026_275 | task | Extract an injectable store from external-marketplaces.component.ts | enhancement, ptah-task |
| 28 | TASK_2026_281 | task | Close the remaining harness preflight gaps and split harness-rpc.handlers.ts | enhancement, ptah-task |
| 29 | TASK_2026_292 | task | Show whether a tracked CLI agent can accept another turn in ptah_agent_status | enhancement, ptah-task |
| 30 | TASK_2026_300 | task | Enrich the markdown renderer: bare file references and fenced-diff upgrades | enhancement, ptah-task |
| 31 | TASK_2026_302 | task | Make DI phase registration importable under Jest | enhancement, ptah-task |
| 32 | TASK_2026_338 | task | Stop CodeExecutionMCP on Electron shutdown and serialize its start and stop | bug, ptah-task |
| 33 | TASK_2026_339 | task | Register MCP for subagents on the two resume paths that only assume it | bug, ptah-task |
| 34 | TASK_2026_355 | task | Repair the remaining CP1252-mojibake em dashes in 8 .ts files and add a guard | bug, ptah-task |
| 35 | TASK_2026_358 | task | Build a Ptah-owned resumable fleet runner with SQLite run state and a content-hash stage c | enhancement, ptah-task |
| 36 | TASK_2026_369 | task | Render the SDK fallback content block as a per-message model-switch chip | enhancement, ptah-task |
| 37 | TASK_2026_386 | task | Finish the git review surface: create-PR and merge actions for a task worktree | enhancement, ptah-task |
| 38 | TASK_2026_388 | task | Add private chat sessions on their own provider through an isolated session runtime | enhancement, ptah-task |
| 39 | TASK_2026_407 | task | Investigate duplicated assistant responses in chat UI | bug, ptah-task |
| 40 | TASK_2026_415 | task | Single-flight the boot readiness pull and make the harness target reads async | bug, ptah-task |
| 41 | TASK_2026_422_dee6 | task | Native uuid stamping picks the oldest unstamped user bubble | bug, ptah-task |
| 42 | TASK_2026_424_b6bf | task | Cursor adapter waits for the SDK stream to end before completing | bug, ptah-task |
| 43 | TASK_2026_425_b4f3 | task | No regression guard for rewind while a prompt boundary is live | bug, ptah-task |
| 44 | TASK_2026_428_8f87 | task | Give the remaining daisyUI modal dialogs one shared focus trap | enhancement, ptah-task |
| 45 | TASK_2026_429_ba4e | task | Make spawned-agent lifecycle reporting honest about not-found and stuck agents | bug, ptah-task |
| 46 | TASK_2026_436_7729 | task | Share Ptah's core system prompt with every CLI lane and add a harness instructions facet | enhancement, ptah-task |
| 47 | TASK_2026_450_8383 | task | Stabilize the workspace-watch host AC-7 stress scenario on CI | bug, ptah-task |
| 48 | TASK_2026_456_b421 | task | Stabilize three load-sensitive specs that fail only under parallel runs | bug, ptah-task |
| 49 | TASK_2026_460_0398 | task | Stop createChild from resetting createdAt, cost and tokens on an existing record | bug, ptah-task |
| 50 | TASK_2026_468_a0e4 | task | Finish per-tile perf sampling and re-measure AC 2 on the current perf harness | enhancement, ptah-task |
| 51 | TASK_2026_476_a1c9 | task | Stop the session-stats path from billing cached tokens at zero | enhancement, ptah-task |
| 52 | TASK_2026_501_3e9b | task | Prove the docs and landing deployments after the dependency migration | enhancement, ptah-task |
| 53 | TASK_2026_503_8f60 | task | Smoke test the Electron installer on macOS and Linux | enhancement, ptah-task |
| 54 | TASK_2026_504_b25e | task | Replace uuid with crypto.randomUUID, then take uuid 14 | enhancement, ptah-task |
| 55 | TASK_2026_506_4a8f | task | Tailwind 4 and daisyUI 5 | enhancement, ptah-task |
| 56 | TASK_2026_508_e5b1 | task | cross-env 7 -> 10 | enhancement, ptah-task |
| 57 | TASK_2026_513_a7c2 | task | Reconcile session stats with message footers and pin the four fields | bug, ptah-task |
| 58 | TASK_2026_522_c6b1 | task | The MCP OAuth Electron e2e spec reads the real user profile and fails on a developer machi | bug, ptah-task |
| 59 | TASK_2026_528_5d1e | task | Four backend libraries inherit strict false, so a Zod-inferred type from the libs/shared b | enhancement, ptah-task |
| 60 | TASK_2026_529_b482 | task | Filled badge-success and badge-info fail WCAG AA in the anubis theme, and anubis-light was | bug, ptah-task |
| 61 | TASK_2026_539_67f5 | task | Route host dashboard surface updates into coding sessions and release them on close | enhancement, ptah-task |
| 62 | TASK_2026_550_9a28 | task | Speed up and stabilize the Electron e2e suite | enhancement, ptah-task |
| 63 | TASK_2026_557_9dbc | task | Stop orphaned rival-CLI probes from holding the Electron app open on quit | bug, ptah-task |
| 64 | TASK_2026_561_9e57 | task | Close the remaining TASK_2026_559 Track B tool and workspace follow-ups | enhancement, ptah-task |
| 65 | TASK_2026_562_4b1d | task | Trim injected prompt text and add the lane brief and resume gate (tokaudit) | enhancement, ptah-task |
| 66 | TASK_2026_585_3704 | task | Live-session QA evidence for the Electron Apps page | enhancement, ptah-task |
| 67 | TASK_2026_598_e8df | task | Confirm before an active-provider key change or login ends running chat sessions | bug, ptah-task |
| 68 | TASK_2026_602_0427 | task | Handle an unreadable key in the provider setup wizard and drop stale check verdicts | bug, ptah-task |
| 69 | TASK_2026_603_b573 | task | Stop a failed settings write from landing later with the next save | bug, ptah-task |
| 70 | TASK_2026_604_e720 | task | Bring the oversized settings files under 700 lines and drop spec codes from comments | enhancement, ptah-task |
| 71 | TASK_2026_605_3772 | task | Type-check the chat, core and ui spec files in CI | enhancement, ptah-task |
| 72 | TASK_2026_607_7158 | task | Fix the active workspace name contrast in the Electron sidebar | bug, ptah-task |
| 73 | TASK_2026_608_a141 | task | Align Settings with the app-wide focus, disabled and table-header styles | enhancement, ptah-task |
| 74 | TASK_2026_613_8f34 | task | Ship the token-saving orchestration rules to all users with settings controls | enhancement, ptah-task |
| 75 | TASK_2026_618_c8f4 | task | Make the linked-worktree re-listing test in git-watcher.real-git.spec.ts robust to slow CI | bug, ptah-task |
| 76 | TASK_2026_630_2250 | task | Display panel follow-ups from TASK_2026_623 | enhancement, ptah-task |
| 77 | TASK_2026_634_daec | task | Finish the TASK_2026_614 token-burn stages: S3 rest, S1b and S2, QA session, F + G follow- | bug, ptah-task |
| 78 | TASK_2026_645_6aaa | task | Record M-final renderer and main-process memory on the canvas Rail board | enhancement, ptah-task |
| 79 | TASK_2026_651_2fb8 | task | Run each workspace analysis phase as a visible chat session | enhancement, ptah-task |
| 80 | TASK_2026_661_6b5f | task | Skill value metric (Gate 0): compute Use and Lift for authored skills | enhancement, ptah-task |
| 81 | TASK_2026_663_50d4 | task | Lane data quality: deliverable vs role-file conflicts and OpenCode quota errors | bug, ptah-task |
| 82 | TASK_2026_667_af48 | task | Return an acknowledgement when a child session fails to start | bug, ptah-task |
| 83 | TASK_2026_669_fc71 | task | Prune per-session autopilot write counters | bug, ptah-task |
| 84 | TASK_2026_671_d4dc | task | Remove dead settings keys | enhancement, ptah-task |
| 85 | TASK_2026_673_467a | task | Serialize handoff pointer collection per session | bug, ptah-task |
| 86 | TASK_2026_704_8918 | task | Find and fix the NG0956 track-by-identity warning in the chat view | bug, ptah-task |
| 87 | TASK_2026_720_6f98 | task | Close the lane and skill scoring loop with user signals | enhancement, ptah-task |
| 88 | TASK_2026_873_f748 | task | Build ptah-review automated PR review pipeline | enhancement, ptah-task |
| 89 | TASK_2026_887_65e5 | task | Finish Codex App Server leftovers (named roles, file rewind, live parity check) | enhancement, ptah-task |
| 90 | TASK_2026_888_36b0 | task | Add steer and interrupt to the opencode lane via opencode serve | enhancement, ptah-task |
| 91 | TASK_2026_2556_718a | task | Ask cloud decision models about eight phases per call | enhancement, ptah-task |
| 92 | TASK_2026_2484_b68b | epic | Epic: Cut agent token burn: handoff timing, model-aware effort, cost-aware lane routing | enhancement, ptah-task, epic |
| 93 | TASK_2026_635_5ea5 | epic | Epic: Memory reliability: no lost observations, no crashes, no main-thread hangs | enhancement, ptah-task, epic |
| 94 | TASK_2026_636_0add | epic | Epic: Memory quality, measured: better recall and a cleaner corpus | enhancement, ptah-task, epic |
| 95 | TASK_2026_637_e30b | epic | Thoth UI epic: Overview tab, quarantine list and restore, retention fault notice, locale | enhancement, ptah-task, epic |
| 96 | TASK_2026_638_7a8e | epic | Epic: Memory code health: hygiene, boundary decision and file-size limits | enhancement, ptah-task, epic |
| 97 | TASK_2026_640_11a5 | epic | Epic: Skills distribution to CLIs (harness-sync) and capability controls | enhancement, ptah-task, epic |

## Epics

- TASK_2026_2484_b68b (Cut agent token burn: handoff timing, model-aware effort, cost-aware l): open; children done 4 of 5; one issue with checklist (its carrier stays in_progress because TASK_2026_2501_7d45 is open; the review verdict "already done" covers only its phases A to D)
- TASK_2026_2512_e30c (Task carrier hardening): done; children done 1 of 1; no issue (all children done)
- TASK_2026_2517_aee2 (Make lane routing a model-aware second brain across all CLIs): done; children done 4 of 4; no issue (all children done)
- TASK_2026_2617_3e1b (Make the renderer work on phones and at narrow widths (epic)): open; children done 7 of 9; status only, live in the mobile session, no issue and no closure
- TASK_2026_635_5ea5 (Memory reliability: no lost observations, no crashes, no main-thread h): open; children done 2 of 9; one issue with checklist
- TASK_2026_636_0add (Memory quality, measured: better recall and a cleaner corpus): open; children done 1 of 6; one issue with checklist
- TASK_2026_637_e30b (Thoth UI epic: Overview tab, quarantine list and restore, retention fa): open; children done 0 of 6; one issue with checklist
- TASK_2026_638_7a8e (Memory code health: hygiene, boundary decision and file-size limits): open; children done 0 of 4; one issue with checklist
- TASK_2026_640_11a5 (Skills distribution to CLIs (harness-sync) and capability controls): open; children done 0 of 6; one issue with checklist

## Tasks that exist only in other worktrees

- TASK_2026_2556_718a: Ask cloud decision models about eight phases per call (carrier backlog)
- TASK_2026_2639_cac5: Mobile B4: tablet and narrow window drawers, git overlay (carrier in_review, draft PR #2076)
- TASK_2026_2628_bcd7: B9: Settings, dialogs, menus and toasts on phone (carrier in_review, draft PR #2075)
- Protected, status only: TASK_2026_2642_0d0c (open PR #2084), TASK_2026_2643_ff4c (PR #2083, merged), TASK_2026_2506_68e6 (PR #2082, merged).

## Unknown verdicts

None. Four tasks first had an unsure result. A third check made all four firm verdicts and they stay open.

## Carriers with wrong status (proposed values, nothing is rewritten)

Full list with titles: `wrong-carriers.json`. Count by change:

- in_review -> done: 136
- backlog -> done: 15
- in_progress -> done: 10
- backlog -> in_progress: 6
- done -> in_progress: 1
- backlog -> cancelled: 1
- in_review -> cancelled: 1

## Audit quality

- Script class "auto-done" (merged PR names the task): final result done 97, partly-done 15, open 6.
- Sample of 40 done carriers: 3 were not done on the first check; after a second check 1 is truly not done.
- Cross-family sample of 46 first-pass verdicts: first verdict wrong on 8 (17 percent). Slices 01, 03, 06, 08, 09 were repeated (80 tasks). Result: 66 of 80 exact agreement, 5 class disagreements, all settled by a third lane (1 first verdict wrong, 4 repeat verdicts wrong).
- Existing issues: 34 of 72 verdicts checked by a second family; 5 differ; 1 closure proposal dropped.

## Live work: status only (no proposal)

Epic TASK_2026_2617_3e1b (mobile layout) and its children are handled by the mobile session. No issue, no closure and no carrier change is proposed. The phase table of the epic on main is out of date.

| Task | Carrier status | Audit result |
|---|---|---|
| TASK_2026_2617_3e1b Make the renderer work on phones and at narrow wid | in_progress | open-epic |
| TASK_2026_2619_d42a B1: breakpoints, layout-state split, viewport fixe | in_review | done |
| TASK_2026_2620_0527 B2: phone shell with top app bar and navigation dr | in_review | done |
| TASK_2026_2621_80a8 B3: sessions and workspaces in the navigation draw | in_review | done |
| TASK_2026_2627_60b3 Check merged mobile batches on a phone and update  | in_review | done |
| TASK_2026_2629_3cbb B7: Tasks, Reviews and Machines on phone | in_progress | done |
| TASK_2026_2630_6544 B8: Apps, Bots, Analytics and Voice on phone | in_progress | done |
| TASK_2026_2631_5523 Show session details, split panes and the landscap | in_review | done |
| TASK_2026_2639_cac5 Mobile B4: tablet and narrow window drawers, git o | in_review | partly-done |
| TASK_2026_2628_bcd7 B9: Settings, dialogs, menus and toasts on phone | in_review | partly-done |
| draft PR #2076 (B4), draft PR #2075 (B9) | open | handled by the mobile session |

## Open pull requests that nobody works on (no change proposed to GitHub)

Last update 2026-12-16 to 2026-12-19. Conflict = merge with origin/main fails in a test merge. In main = an agent compared the behavior with main. Proposal: finish (rebase if needed and merge), close, or decide (user choice).

| PR | Task or issue | Title | Conflict | In main | Proposal |
|---|---|---|---|---|---|
| #1848 | TASK_2026_2465_1635 #1635 | fix(bots): match legacy workspace-root casing on Windows | no | no | finish |
| #1849 | TASK_2026_2464_8bf0 #1811, #1815 | fix(core): drop unreachable key-state label fallbacks (#1815 | no | no | finish |
| #1850 | TASK_2026_2464_8bf0 #1811, #1816 | fix(chat): align CLI agents table missing-key label with pro | yes | no | finish |
| #1851 | #1803, #1807 | fix(chat-ui): keep configured account cards for mixed lane g | no | yes - Main already marks only single-owner groups as represented, which is exactly the | close |
| #1853 | #1775, #1779 | fix(chat): read live composer draft before child-tab close c | yes | no | finish |
| #1854 | TASK_2026_2471_1722 #1722 | fix(di-lint,hooks): make the pre-push DI gate match CI | no | no | finish |
| #1855 | #1763, #1766 | fix(agent-sdk): log the child env on the Claude route line | no | no | finish |
| #1856 | TASK_2026_2473_1595 #1595 | fix(cron-scheduler): derive nextFire from the schedule on ev | no | no | finish |
| #1857 | TASK_2026_2474_1631 #1577, #1630 | test(chat): cover chat:tab-closed end record, delegation and | yes | no | finish |
| #1860 | #1634 | fix(rpc-handlers): namespace user-intent keys by session and | yes | no | finish |
| #1861 | TASK_2026_2475_1617 #1602, #1611 | fix(git-ui,core): reconcile overlapping git observations per | no | no | finish |
| #1864 | #1593 | fix(codex-runtime): settle Codex child turns on the adapter  | no | no | finish |
| #1869 | #1594 | fix(cli-agent-runtime): name the tool on an output-schema mi | no | no | finish |
| #1870 | #1624, #1636 | fix(setup-wizard): stop persisting and previewing hidden ski | no | no | finish |
| #1871 | TASK_2026_2481_1572 #1572 | fix(harness-sync): resolve the nearest workspace marker | no | no | finish |
| #1872 | TASK_2026_2482_1596 #1596 | fix(agent-sdk): let a pinned one-shot decide its own readine | no | partly - The issue's exact Codex-main case is bypassed in main; the PR widens the exempti | decide |
| #1874 | #1637 | fix(skill-synthesis): defer a cancelled fallback until merge | yes | no | finish |
| #1875 | #1613 | fix(cli-agent-runtime,auth-providers): own Claude lanes by a | yes | no | decide |
| #1876 | #1811, #1817 | ci(scripts,ci): record webview per-chunk bundle size table | no | no | finish |
| #1877 | #1598 | fix(agent-generation): reject quota failures in Setup analys | no | no | finish |
| #1878 | TASK_2026_2486_1707 #1707 | fix(review-core): exclude .ptah workflow artifacts from revi | yes | no | finish |
| #1880 | TASK_2026_2487_1687 #1687 | fix(cron-scheduler): fail stopped runs and keep their tool t | yes | no | decide |
| #1882 | #1677, #1678 | ci(store): pin Store submission id in REST submission flow | no | no | finish |
| #1884 | TASK_2026_2489_1790 #1790 | fix(chat): align TASK card metric values when a label wraps | no | no | finish |
| #1886 | #1662, #1665 | ci(ci): open a PR into release/* instead of pushing | no | no | finish |
| #1889 | TASK_2026_2491_1782 #1732, #1782 | feat(usage-analytics): store historical per-model price rate | yes | no | decide |
| #1890 | TASK_2026_2434 #1732, #1750 | fix(tasks-ui,rpc-handlers,shared): tasks visual review follo | yes | no | decide |
| #1894 | TASK_2026_2444_0645 #1795 | fix(auth-providers): scope Antigravity CLI to the effective  | no | no | finish |
| #1895 | #1628 | fix(setup-wizard): clear sticky header on focus in Choose sk | no | no | finish |
| #1896 | #1695 | feat(electron,chat): make Sentry error reporting opt-in | yes | no | decide |
| #1897 | TASK_2026_2495_1503 #1500, #1503 | feat(marketplace): import MCP servers from other CLIs | no | no | finish |
| #1898 | #1709 | fix(review-core,electron): keep a lane's work at its deadlin | yes | no | decide |

Proposal counts: finish 24, close 1, decide 7.

## Confidence of the counts

"checked" = one by one by a lane (cross-family where noted). "estimated" = from a random sample. "script" = rule from carrier data or merged-PR evidence.

| True status | checked | estimated | script |
|---|---|---|---|
| done | 287 | 266 | 3 |
| open | 102 | 0 | 6 |
| partly-done | 46 | 0 | 0 |
| cancelled | 0 | 0 | 20 |
| obsolete | 7 | 0 | 0 |
| duplicate | 2 | 0 | 0 |
| unknown | 0 | 0 | 0 |
| live | 0 | 0 | 4 |
| in-progress | 0 | 0 | 1 |

Total rows: 744 (737 carriers on main, 5 tasks only in other worktrees, 2 more live or new tasks: TASK_2026_2642_0d0c and TASK_2026_2645_4836, status only). The first table counts 740 tasks, the 737 carriers on main plus 3 listed worktree-only tasks. This table counts every known task (744), so it also holds 4 more tasks that exist only in other worktrees or are live in other sessions. The two totals use different groups.

### Done carriers: how many are not finished?

- 396 carriers say done. 100 were checked one by one (40 random, 60 without merged-PR evidence). Result: 1 not finished in the 40, 0 in the 60 (7 more are replaced or duplicate work, not missing work).
- The other 296 have merged-PR evidence. A random sample of 30 of them gave 1 not finished (3 percent, under the 10 percent limit, so I did not widen). Estimate for the 266 not checked: about 9, with a wide range (2 to about 44).
- Estimated total of done carriers that are not finished: about 11 (range 4 to about 46). This is lower than the 30 that the first 40-task sample suggested, because two of the three first findings were wrong on the second check.
- Separate group: 118 carriers that were in review or open but had a merged PR. All 118 were checked one by one: 33 were not done on the first re-check and 21 are still not finished after the second pass.

### Error rates

| Group | Sample | Errors | Percent | Note |
|---|---|---|---|---|
| autoDoneReCheck | 118 | 21 | 17.8 | all 118 one by one; not finished after the second pass; firstCheckErrors = not done on the first re-check |
| doneCarrierSample | 40 | 1 | 2.5 | random sample of 40; carrier done but not done |
| doneWithoutPrEvidence | 60 | 0 | 0.0 | all one by one; carrier done but not done |
| doneWithPrEvidenceSample | 30 | 1 | 3.3 | random sample of 30 of 296; carrier done but not done |
| firstPassCrossCheck | 46 | 8 | 17.4 | cross-family sample; first verdict wrong |
| firstPassRepeat | 80 | 5 | 6.2 | repeat of 5 slices; class disagreement (4 repeat wrong, 1 first wrong after third lane) |
| issueVerdicts | 34 | 5 | 14.7 | second family on 34 of 72; verdict differs |

## Live work, new today: TASK_2026_2645_4836

Memory page UI and Knowledge sidebar entry. Carrier backlog, only in another worktree. Status only; no issue, no closure, no carrier change.

