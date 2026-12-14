# Stale task classification

Classified 382 task carriers. The 228 in progress, in review, or blocked are 226 DONE, 0 SUPERSEDED/CANCEL, 2 ACTIVE, 0 UNKNOWN. The 154 backlog tasks are 28 DONE, 4 SUPERSEDED/CANCEL, 122 KEEP. This uses the remote `main` snapshot `9a01dbe560`, confirmed with git ls-remote, GitHub REST PR records, task-folder evidence, and targeted source checks. GitHub CLI lacked authentication, so GitHub PR checks used public REST. KEEP preserves the backlog status where the lighter pass did not establish delivery or replacement. The three new Phase 0 follow-up carriers were excluded. [Main snapshot](https://github.com/Hive-Academy/PtahCode/commit/9a01dbe5602f1ac10bc3307cd5638193b9173956)

## In progress, in review, and blocked

| Task ID | Current status | Title | Verdict | Evidence | Proposed new status |
| --- | --- | --- | --- | --- | --- |
| TASK_2026_1161_64ef | in_review | Back off review status sync on GitHub permission errors | DONE | #1176 `c164083870` on `origin/main` | done |
| TASK_2026_1161_9efb | in_progress | Phase 2: Executor neutrality | DONE | #1174 `803b7bd8ba` on `origin/main` | done |
| TASK_2026_1162_56c1 | in_review | Phase 3: Setup skills by tech stack | DONE | #1185 `dea6dd6e5d` on `origin/main` | done |
| TASK_2026_1163_9c8a | in_review | Add a two-level verify workflow and one-coordinator rule | DONE | #1179 `a70754b2dd` on `origin/main` | done |
| TASK_2026_1165_2766 | in_review | Fix false user-stop end of child sessions | DONE | #1223 `013247cd54` on `origin/main` | done |
| TASK_2026_1166_7833 | in_review | Stop idle child sessions from handing off without need | DONE | #1224 `f45ad0d1de` on `origin/main` | done |
| TASK_2026_1167_ca65 | in_review | Keep turns alive while a background SDK task works | DONE | #1225 `325e308651`, #1232 `6c04d76503` on `origin/main` | done |
| TASK_2026_1168_7335 | in_review | Agent permissions program (phases A, B, C) | DONE | #1266 `50cd201bb5`, #1265 `f763ebbd3b`, #1263 `e8343561f4` on `origin/main`. Phases A?C in `.ptah/specs/TASK_2026_1168_7335/context.md:20?22` | done |
| TASK_2026_1172_fd37 | in_review | Fix lane permission propagation and approval routing (Phase A) | DONE | #1266 `50cd201bb5` on `origin/main` | done |
| TASK_2026_1173_c17f | in_review | Show native Codex subagents in the subagent UI | DONE | #1263 `e8343561f4` on `origin/main` | done |
| TASK_2026_1177_9109 | in_review | Add UI pattern layer and convert Accounts tab | DONE | #1269 `3387e89b3b`, #1275 `f7bc442255`, #1279 `8310859b15` on `origin/main` | done |
| TASK_2026_1178_9339 | in_review | Fix axe color contrast on err-solid-text | DONE | #1273 `9cb890ad67` on `origin/main` | done |
| TASK_2026_1179_c809 | in_review | Permissions follow-ups: typed probe and flaky test fixes | DONE | #1283 `cd45486512` on `origin/main` | done |
| TASK_2026_1195_7222 | in_review | Fix UI lint boundary errors and enable CI detection | DONE | #1289 `d83acb844f` on `origin/main` | done |
| TASK_2026_2181_dbbb | in_review | Fix slow ptah_agent_spawn and lost lane completion signals | DONE | #1329 `e47f05e51f`, #1367 `41f62dfe26`, #1394 `157c54c780` on `origin/main` | done |
| TASK_2026_2192_c8b8 | in_review | Phase 6: General workflow | DONE | #1332 `82fb58bdd3` on `origin/main` | done |
| TASK_2026_2193_a7c1 | in_review | Replace Choose agents in Analyze with stack skills | DONE | #1335 `c7c4cc29e9` on `origin/main` | done |
| TASK_2026_2194_5e2d | in_review | Enable ptah-core plugin by default for new workspaces | DONE | #1334 `3e03f74b6e` on `origin/main` | done |
| TASK_2026_2195_7cdf | in_review | Build missing shared UI components used by product | DONE | #1336 `f83a4552fe` warning tone, #1338 `71d0e7c480` disclosure, #1339 `71f439d868` table on `origin/main`. | done |
| TASK_2026_2197_9781 | in_review | Align session budget, compaction and handoff | DONE | #1355 `813e2b9f99` on `origin/main` | done |
| TASK_2026_2198_569c | in_review | Stop main-loop stalls from usage summary and repository backfill | DONE | #1360 `620bd017f8` on `origin/main` | done |
| TASK_2026_2199_2b30 | in_review | Fix raw lane completion envelope in chat transcript | DONE | #1366 `3fb077640a` on `origin/main` | done |
| TASK_2026_2201_af94 | in_review | Stop the OpenRouter pricing fetch storm after a failed catalog fetch | DONE | #1365 `3c8190fc8b` on `origin/main` | done |
| TASK_2026_2202_e873 | in_review | Show the masked account email and fix the first sign-in identity reference | DONE | #1368 `fd4f0e8e22` on `origin/main` | done |
| TASK_2026_2231_816c | in_review | Stop the full process tree on Windows (P3 batch 1) | DONE | #1378 `d56f3ee185` on `origin/main` | done |
| TASK_2026_2241_c297 | in_review | Measure task index rebuilds and plan limits snapshots | DONE | #1380 `0b3853956a` on `origin/main` | done |
| TASK_2026_2242_f87b | in_review | Run verify checks in worktrees without the Nx daemon | DONE | #1379 `7f58ac44f8`, #1381 `41b6dd3c11`, #1383 `a4f90343c3` on `origin/main` | done |
| TASK_2026_2245_49ac | in_review | Rebuild only changed task folders in the task index | DONE | #1385 `bee3980c58` on `origin/main` | done |
| TASK_2026_2246_6c85 | in_review | Cache complete plan limits snapshots for 30 s | DONE | #1384 `14fdddf4ed` on `origin/main` | done |
| TASK_2026_2247_6f98 | in_review | Let writer triggers join the task index watcher debounce | DONE | #1387 `52d1ad7659` on `origin/main` | done |
| TASK_2026_2250_b224 | in_review | Plan a Windows job object for orphan cleanup of lane process trees | DONE | #1396 `169f275e9b` on `origin/main`. Research commit `44d5135b3e` | done |
| TASK_2026_2251_7d2e | in_review | Add a live Windows test for root exit cleanup of P3 batches 5 and 6 | DONE | #1397 `3af0f68db2` on `origin/main` | done |
| TASK_2026_2252_a91c | in_review | Add a Windows job object spawn adapter for managed roots | DONE | #1402 `6302d92d04` on `origin/main` | done |
| TASK_2026_2254_b94b | in_review | Stop the usage transcript scan from blocking the main process | DONE | #1405 `440fc1eb2e` on `origin/main` | done |
| TASK_2026_2255_53ce | in_review | Gap analysis: merged Settings redesign vs agreed prototype | DONE | #1403 `fc4608c8ae` on `origin/main` | done |
| TASK_2026_2256_159f | in_review | Settings wide layout: fluid content, all lane columns, in-card loading | DONE | #1408 `867a8a3e81` on `origin/main` | done |
| TASK_2026_2257_26ea | in_review | Put the settings prototype and visual gate in git | DONE | #1404 `2adaad3c3d` on `origin/main` | done |
| TASK_2026_2258_efbe | in_review | ptah-table column priority and a wide detail row | DONE | #1406 `01791514b3` on `origin/main` | done |
| TASK_2026_2259_f0db | in_review | Fix settings lanes matrix partial data and saved order | DONE | #1407 `280481005a` on `origin/main` | done |
| TASK_2026_2260_f6dc | in_review | Fix the skills step of the setup wizard | DONE | #1415 `9af0177cb0` on `origin/main` | done |
| TASK_2026_2261_63e3 | in_review | Define bots (Phase 7) and close the phase table of the program | DONE | #1410 `3389d5ca8a` on `origin/main` | done |
| TASK_2026_2262_2da9 | in_review | Fix named Claude lane refusal from task worktrees | DONE | #1411 `d811ea2510` on `origin/main` | done |
| TASK_2026_2263_a62e | in_review | Set idle compaction default to off | DONE | #1409 `d699e28307` on `origin/main` | done |
| TASK_2026_2264_5414 | in_review | Expose compact threshold in Settings and unset the 200k Claude default | DONE | #1412 `1b30b6d1e9` on `origin/main` | done |
| TASK_2026_2265_519f | in_review | Shared ptah-select listbox popup and true floating labels | DONE | #1413 `87c5ee6694` on `origin/main` | done |
| TASK_2026_2266_a6fd | in_review | Bring Settings > Providers lanes to the prototype and fix system lane Test | DONE | #1419 `662f80b3da` on `origin/main` | done |
| TASK_2026_2267_be46 | in_review | Move decision-model settings to Decision matrix and match the prototype | DONE | #1414 `8826c72628` on `origin/main` | done |
| TASK_2026_2268_f2f9 | in_review | Redesign Settings Search & Voice page to the prototype | DONE | #1416 `622ac2ac87` on `origin/main` | done |
| TASK_2026_2269_0334 | in_review | Redesign the skills page of the setup wizard | DONE | #1421 `1790df5427` on `origin/main` | done |
| TASK_2026_2270_18ad | in_review | Remove the display sidebar and make the detached display window the default | DONE | #1420 `f08e2ab4b4` on `origin/main` | done |
| TASK_2026_2271_7a3e | in_review | Redesign the Thoth Memory and Skills panels with a memory graph | DONE | #1427 `d0b23c5553` on `origin/main`. Design and prototype scope in `.ptah/specs/TASK_2026_2271_7a3e/task.md:9?11` | done |
| TASK_2026_2272_7f01 | in_review | Let agents manage scheduled jobs and redesign Schedules | DONE | #1436 `6a94100f4d` on `origin/main` | done |
| TASK_2026_2273_1ab1 | in_review | Send the automatic session hand-off command only once | DONE | #1422 `bd185ae5c5` on `origin/main` | done |
| TASK_2026_2273_b41e | in_review | Implement the Thoth Memory graph panel and the memory:graph RPC | DONE | #1435 `fba2b55e17` on `origin/main` | done |
| TASK_2026_2274_eb79 | in_review | Bots phase 1: audit, record store and manual editor | DONE | #1433 `00c3deeeac` on `origin/main` | done |
| TASK_2026_2275_9410 | in_review | Do not auto hand off a reopened idle session at its limit | DONE | #1423 `6d16b0bede` on `origin/main` | done |
| TASK_2026_2276_af6c | in_review | Give the dashboard provider and plan-limit section a clear visual hierarchy | DONE | #1424 `e847b7da71` on `origin/main` | done |
| TASK_2026_2277_22ef | in_review | Probe grok and antigravity usage and improve Claude API and second-account usage | DONE | #1425 `20ee32bf9c` on `origin/main` | done |
| TASK_2026_2278_5790 | in_review | Move long Settings field hints into the ptah-field info popover | DONE | #1429 `a060beacb6` on `origin/main` | done |
| TASK_2026_2280_d807 | in_review | Claude API lane: pricing and spend | DONE | #1430 `5fbd6e9a5b` on `origin/main` | done |
| TASK_2026_2281_120a | in_review | Choose a capable model for child sessions that do code work | DONE | #1434 `c90c25f13e` on `origin/main` | done |
| TASK_2026_2282_5d12 | in_review | Stop TypeScript diagnostics workers from exhausting the main-process V8 cage | DONE | #1431 `81d9a6b7bb` on `origin/main` | done |
| TASK_2026_2283_be93 | in_review | Replace the CLAUDE.md analysis imports with an index | DONE | #1432 `a6feeea67f` on `origin/main` | done |
| TASK_2026_2284_9ebc | in_review | Map new model family names to child-session tiers | DONE | #1437 `3fbc2b0585` on `origin/main` | done |
| TASK_2026_2285_304a | in_review | Review and polish the Settings pages UI | DONE | #1447 `c67cd3e516`, #1449 `cbcb22ff47`, #1454 `fb4a6c94df` on `origin/main` | done |
| TASK_2026_2285_a3d1 | in_review | Migrate Nx to the latest version and update outdated packages | DONE | #1438 `583dbff46f` on `origin/main` | done |
| TASK_2026_2286_b442 | in_review | Fix Antigravity usage reader and redesign analytics tables | DONE | #1460 `2434328352` on `origin/main` | done |
| TASK_2026_2286_c7e2 | in_review | Run startup CLI probes off the Electron main thread | DONE | #1440 `76e6e896de` on `origin/main` | done |
| TASK_2026_2287_5be4 | in_review | Show plan usage for a named Claude account and accept an unknown plan | DONE | #1439 `fade48e81c` on `origin/main` | done |
| TASK_2026_2287_d4a9 | in_review | Clear the degradation audit with one logging and error-handling standard | DONE | #1441 `1fb3847561` on `origin/main` | done |
| TASK_2026_2288_5a47 | in_progress | Investigate handoff successor early stop and false interrupt | DONE | #1446 `7ab0c50653` on `origin/main` | done |
| TASK_2026_2288_acp1 | in_review | Study t3code unified ACP adapters for Antigravity, Grok, OpenCode | DONE | #1443 `12a08c3f3e` on `origin/main` | done |
| TASK_2026_2288_e1b3 | in_review | Stop corrupt config and transport failures from losing or hiding data | DONE | #1442 `83e662ab45` on `origin/main` | done |
| TASK_2026_2289_05cb | in_review | Fix watchdog stop labels, recovery and session attach refusal | DONE | #1448 `474d1380a6` on `origin/main` | done |
| TASK_2026_2289_p1 | in_review | Extract provider-session contracts and acp-runtime libs (P1) | DONE | #1444 `dae067c975` on `origin/main` | done |
| TASK_2026_2290_p2 | in_review | Harden acp-runtime for lanes and chat (P2) | DONE | #1445 `fc079d9dfa` on `origin/main` | done |
| TASK_2026_2291_p3 | in_progress | Run the Antigravity lane on agy acp (P3) | DONE | #1451 `e396f25c87` on `origin/main` | done |
| TASK_2026_2292_p4 | in_progress | Chat foundation A for provider sessions (P4) | DONE | #1450 `a7ae5e314a` on `origin/main` | done |
| TASK_2026_2293_onboard | in_review | Onboarding main-connection step ready for more providers | DONE | #1452 `7cab76c9ca` on `origin/main` | done |
| TASK_2026_2294_p5 | in_review | Native chat core and router arms (P5) | DONE | #1453 `6ea7620156` on `origin/main` | done |
| TASK_2026_2295_p6 | in_review | Chat session, session RPC and slash router for provider sessions (P6) | DONE | #1456 `907f95f5e4` on `origin/main` | done |
| TASK_2026_2296 | in_review | One predictable queued-message flow | DONE | #1461 `7d900a6b3b` on `origin/main` | done |
| TASK_2026_2296_p7 | in_review | Provider-session chat backend - adapter, host ports, pool (P7) | DONE | #1458 `ae5d4d6503` on `origin/main` | done |
| TASK_2026_2297_920a | in_review | Replace automatic agent stops with cooperative handoff | DONE | #1464 `c3777d6513`, #1472 `f8ca79ff8e`, #1463 `ba3d5ba328`, #1476 `20f4c92182`, #1479 `7eab98dc18` on `origin/main` | done |
| TASK_2026_2297_agy | in_review | Antigravity as a main-chat provider (P8 + P7b + P9 for agy) | DONE | #1462 `6fb8d480c2` on `origin/main` | done |
| TASK_2026_2298_049c | in_review | Deliver child session reports to the parent after a session handoff | DONE | #1467 `20ed11c0c0` on `origin/main` | done |
| TASK_2026_2299_d6f5 | in_review | Improve ptah MCP navigation tools and benchmark them | DONE | #1465 `2d21cd2473` on `origin/main` | done |
| TASK_2026_2301_agyfu | in_review | Antigravity chat follow-ups after PR 1462 (resume instructions, review moderates) | DONE | #1471 `fbeb8ffc93` on `origin/main` | done |
| TASK_2026_2302_usage | in_review | Antigravity usage on the analytics page and repricing (rest of issue 1459) | DONE | #1470 `ae9e8a1ebe`, #1486 `32d76f4069` on `origin/main` | done |
| TASK_2026_2303_cost | in_review | Session sidebar cost and time labels for non-Claude main agents | DONE | #1473 `782314def7` on `origin/main` | done |
| TASK_2026_2304_winlock | in_review | platform-core session-driver-lock specs fail on Windows (handle cannot be sent) | DONE | #1474 `9e8603dd8d` on `origin/main` | done |
| TASK_2026_2306_livemodels | in_review | Live-only provider model lists, delete static fallbacks (closes #1455) | DONE | #1478 `a4e0154ae2` on `origin/main` | done |
| TASK_2026_2307_1d64 | in_review | Polish the Providers settings page and settings sidebar | DONE | #1480 `f275883279` on `origin/main` | done |
| TASK_2026_2309_5bea | in_review | Redesign session stats sidebar around session totals | DONE | #1488 `c901004da0` on `origin/main` | done |
| TASK_2026_2309_bigdf | in_review | Fall back to per-file patches when a PR diff exceeds 20k lines (closes #1457) | DONE | #1482 `6225e966a4` on `origin/main` | done |
| TASK_2026_2310_rvlns | in_review | Review lane pool with per-role pins and family diversity (closes #1481) | DONE | #1492 `aa7ef509ae` on `origin/main` | done |
| TASK_2026_2311_3920 | in_review | Fix subagent gate scoping and child report delivery | DONE | #1485 `e33ecdd0c8` on `origin/main` | done |
| TASK_2026_2312_c3ef | in_review | Make the workspace code index correct and cheap | DONE | #1491 `cd25c1cac1` on `origin/main` | done |
| TASK_2026_2313_2af3 | in_review | Fix agy plan usage startup kill; check grok and Kimi readers | DONE | #1486 `32d76f4069` on `origin/main` | done |
| TASK_2026_2317_973a | in_review | Close nav-tools follow-ups from PR 1465 and 1475 | DONE | #1487 `3cd17bc793` on `origin/main` | done |
| TASK_2026_2318_3dc3 | in_review | Emit full outer-class chain for nested class members in ptah_ast_analyze | DONE | #1489 `ccf05d7a06` on `origin/main` | done |
| TASK_2026_2319_5f47 | in_review | Fix watchdog race with SDK first-byte wait and close P2 follow-ups | DONE | #1490 `362b7e7705` on `origin/main` | done |
| TASK_2026_2320_15a6 | in_review | Rerun the navigation benchmark on current main | DONE | #1493 `4c5721642c` on `origin/main` | done |
| TASK_2026_2320_lnpar | in_review | CLI lane chat parity - one composer, live steering, per-turn model/effort, live usage | DONE | #1501 `e5856c839f` on `origin/main` | done |
| TASK_2026_2321_d7b1 | in_review | Fix grep ignored-root zero result and Code Mode nav discoverability | DONE | #1494 `7a40495417` on `origin/main` | done |
| TASK_2026_2321_rvusg | in_review | Review run usage and cost, plus #1492 lane record and blocked-model gaps | DONE | #1510 `7123c22702` on `origin/main` | done |
| TASK_2026_2322_4ba4 | in_review | Remove Antigravity stream-json transport, keep ACP only | DONE | #1496 `b9805106ca` on `origin/main` | done |
| TASK_2026_2323_9838 | in_review | Fix duplicated and growing context in main-chat prompts | DONE | #1497 `61951dc002` on `origin/main` | done |
| TASK_2026_2324_efc4 | in_review | CLI lane parity follow-ups | DONE | #1509 `6974877152` on `origin/main` | done |
| TASK_2026_2325_899d | in_review | Add AI judge for onboarding skill recommendations | DONE | #1514 `6a99ab936a` on `origin/main` | done |
| TASK_2026_2325_lvrf | in_review | Live test the lane parity follow-ups and flip Claude steer | DONE | #1512 `c61b166a54` on `origin/main` | done |
| TASK_2026_2326_5d16 | in_review | Make lane routing decisions correct and predictable | DONE | #1511 `ac25cf0115` on `origin/main` | done |
| TASK_2026_2327_6814 | in_review | Find why the decision model on chappie is slow for route_decide | DONE | #1507 `8df947822c` on `origin/main` | done |
| TASK_2026_2328_5bd6 | in_review | Score lane models from real outcomes and auto-discover catalogs | DONE | #1515 `1b80208597` on `origin/main` | done |
| TASK_2026_2328_8419 | in_review | Stats sidebar tweaks and multi-scope plan limits | DONE | #1513 `b3afbac981` on `origin/main` | done |
| TASK_2026_2329_7f4a | in_review | Fix Full Auto (YOLO) permission enforcement for Antigravity and Codex main chat | DONE | #1527 `f9fe470cd6` on `origin/main` | done |
| TASK_2026_2329_dd39 | in_review | Fix settings modals, popovers, dropdowns and routing evidence UI | DONE | #1517 `c81388e292` on `origin/main` | done |
| TASK_2026_2329_dd5d | in_review | Fix setup wizard navigation, active analysis state, skill review decision model, and download ordering | DONE | #1525 `aa1e379a4c` on `origin/main` | done |
| TASK_2026_2330_2fc3 | in_review | Run setup workflows in the background from a Setup-owned store | DONE | #1533 `7cfa0560c5` on `origin/main` | done |
| TASK_2026_2330_5c6e | in_review | Fix slash commands on Codex app-server lanes | DONE | #1516 `8ba5d8c4ff` on `origin/main` | done |
| TASK_2026_2331_f700 | in_review | Resolve live chat callers for Codex and ACP tools | DONE | #1521 `8c64f93109` on `origin/main` | done |
| TASK_2026_2332_5b4f | in_review | Raise Ptah MCP tool adoption in chat agents and CLI lanes | DONE | #1522 `6c8be08053` on `origin/main` | done |
| TASK_2026_2332_tcpar | in_review | Give Codex and agy tool cards parity with the Claude tree | DONE | #1528 `970953758b` on `origin/main` | done |
| TASK_2026_2333_1c94 | in_review | Make CI the full verification gate in CLAUDE.md | DONE | #1520 `e314a0ad6e` on `origin/main` | done |
| TASK_2026_2334_8fcc | in_review | Claude - remove OAuth plan-usage reader, use official SDK/CLI usage surface | DONE | #1537 `97be5a4b19` on `origin/main` | done |
| TASK_2026_2334_ff7f | in_review | Add a metadata-only tool-call ledger for chat agents and CLI lanes | DONE | #1523 `8995919a61` on `origin/main` | done |
| TASK_2026_2335_55be | in_review | Remove membership/license system and reorder main navigation | DONE | #1536 `9882cd0321` on `origin/main` | done |
| TASK_2026_2335_648a | in_review | Trim the first-request prompt of Ptah sessions | DONE | #1534 `2704004bdb` on `origin/main` | done |
| TASK_2026_2336_7019 | in_review | Render /usage and /context as inline dashboard cards | DONE | #1532 `f7d36a9f05` on `origin/main` | done |
| TASK_2026_2337_fed6 | in_review | Restore a supported start for Setup agent generation | DONE | #1539 `c1d61977be` on `origin/main` | done |
| TASK_2026_2339_2b84 | in_review | Codex/OpenCode/Pi: remove private endpoints, fix opencode --auto bug | DONE | #1542 `0303c165a8` on `origin/main` | done |
| TASK_2026_2341_4952 | in_progress | Antigravity/Grok: remove private quota endpoints, use official CLI usage | DONE | #1538 `2f687181c7` on `origin/main` | done |
| TASK_2026_2350_e21a | in_review | Kimi Code -- run via official kimi acp agent, remove CLI OAuth reuse | DONE | #1551 `b934407ac2` on `origin/main` | done |
| TASK_2026_2353_7e1a | in_review | Raise the worktree git timeout to 30 minutes | DONE | #1540 `608ee46796` on `origin/main` | done |
| TASK_2026_2354_c0a1 | in_review | Copilot: official copilot --acp; remove proxy and private auth | DONE | #1554 `c96c9f8b4d` on `origin/main` | done |
| TASK_2026_2354_d7a8 | in_review | Make host lane routing automatic and data-backed | DONE | #1552 `33735a9d4e` on `origin/main` | done |
| TASK_2026_2355_0c89 | in_review | Fix Ptah MCP attachment for codex and antigravity lanes | DONE | #1545 `bb94034321` on `origin/main` | done |
| TASK_2026_2355_5e2b | in_review | Child-session start: rollback, shared links, queue visibility | DONE | #1553 `af900c6f8b` on `origin/main` | done |
| TASK_2026_2357_e61c | in_review | Reproduce false "user doesn't want" tool cancellation in hosted sessions | DONE | #1550 `47a7d0fca5` on `origin/main` | done |
| TASK_2026_2358_0833 | in_progress | Fix five Setup first-run bugs before v2.0.0 release | DONE | #1561 `00914782ba` on `origin/main` | done |
| TASK_2026_2358_c541 | in_review | Mark scheduled runs incomplete when required outputs are missing | DONE | #1558 `91155a2e21` on `origin/main` | done |
| TASK_2026_2360_a543 | in_review | Fix false Connected status for Claude and Antigravity on a clean profile | DONE | #1557 `3cb19e55d0` on `origin/main` | done |
| TASK_2026_2370_7f3c | in_review | Replace Codex auth.json reads with App Server account/read | DONE | #1566 `469be90fda` on `origin/main` | done |
| TASK_2026_2371_1be8 | in_review | Fix command center canvas loop, round plan-limit stats, tidy lanes table | DONE | #1571 `717c9e6d34` on `origin/main` | done |
| TASK_2026_2372_6e94 | in_review | Deliver lane completions to an idle parent whose stream ended | DONE | #1575 `2481a9d95f` on `origin/main` | done |
| TASK_2026_2374_27ee | in_review | Fix provider/pricing dashboard bugs before v2.0.0 release | DONE | #1584 `cfcf36d838` on `origin/main` | done |
| TASK_2026_2375_45be | in_review | Allow worker to serve with auto-approving autopilot | DONE | #1590 `8706bd4341` on `origin/main` | done |
| TASK_2026_2375_9f3a | in_review | Route child questions/plan to parent tab; lanes respect parent full-auto level | DONE | #1601 `f72a06887d` on `origin/main` | done |
| TASK_2026_2375_c649 | in_review | Fix provider settings bugs and CDK overlay glass styling | DONE | #1589 `b29b20756b` on `origin/main` | done |
| TASK_2026_2376_b05d | in_review | Fix first-frame misplacement of all CDK overlays | DONE | #1592 `ef72c83065` on `origin/main` | done |
| TASK_2026_2376_e01a | in_review | Isolate Setup queries from main chat authentication health | DONE | #1600 `c19cf28876` on `origin/main` | done |
| TASK_2026_2376_fb80 | in_review | Machine security profiles in Add machine (Step 1) | DONE | #1612 `c66222a366` on `origin/main` | done |
| TASK_2026_2377_2d42 | in_review | Remove ptah_agent_wait and fix stale lane notifications | DONE | #1591 `f81bf7771f` on `origin/main` | done |
| TASK_2026_2378_1d37 | in_review | Harden review GitHub requests and fix thread sync | DONE | #1597 `9417c85d67` on `origin/main` | done |
| TASK_2026_2378_c790 | in_review | Fix session 200-turn stop: register error_max_turns, raise/configure turn cap | DONE | #1604 `250248d889`, #1622 `0e86eb21ba` on `origin/main` | done |
| TASK_2026_2379_60cb | in_review | Enforce host decision routing with spawn, Stop and plan-approval hooks | DONE | #1615 `3215ebc429` on `origin/main` | done |
| TASK_2026_2380_ccfc | in_review | Restore Kimi plan usage meter via official kimi web API | DONE | #1603 `ae1878dc93` on `origin/main` | done |
| TASK_2026_2381_ovly | in_progress | Fix overlay backdrop mismatch and popover resize shift | DONE | #1607 `81cc24f29d` on `origin/main` | done |
| TASK_2026_2382_6da8 | in_review | Fix skill preview timeout and redesign Choose skills tables | DONE | #1624 `91f9d6049f` on `origin/main` | done |
| TASK_2026_2382_6ed2 | in_review | Fix git status timeout toast on session switch (Electron) | DONE | #1611 `21db9739ff` on `origin/main` | done |
| TASK_2026_2382_878f | in_review | Classify provider lane failures correctly (agy quota, review deadline, inspect schema, claude reset) | DONE | #1614 `a0756d3f89` on `origin/main` | done |
| TASK_2026_2383_9d2e | in_review | Elevate review panel stats and failure insights UI | DONE | #1623 `cdd014ba68` on `origin/main` | done |
| TASK_2026_2384_4e84 | in_review | Refuse plan+deliverables on the Ptah CLI spawn path | DONE | #1616 `bed9462089` on `origin/main` | done |
| TASK_2026_2384_rq7s | in_review | Review queue: FIFO, parallel PRs, transient retries, re-steer on new commits | DONE | #1625 `99542e3b30` on `origin/main` | done |
| TASK_2026_2385_27d7 | in_review | Make the harvest learning loop feed skills, memory and the router | DONE | #1626 `8ade1eb8a6` on `origin/main`. This PR delivers the narrowed grading scope. TASK_2026_2386_774c and TASK_2026_2387_2ffa own the later scopes | done |
| TASK_2026_2388_2db8 | in_review | Notify host when a tab closes while another tab shows the session | DONE | #1630 `cd1393e1c9` on `origin/main` | done |
| TASK_2026_2389_1846 | in_review | Fix resume/offline-parent activation race (#1580) | DONE | #1633 `1ca7f0d79b` on `origin/main` | done |
| TASK_2026_2391_6671 | in_review | Fix CLI lane MCP and instruction parity | DONE | #1644 `979b493b10` on `origin/main` | done |
| TASK_2026_2391_a792 | in_review | Redesign review run detail sections as stat-focused visuals | DONE | #1647 `0493655b7a` on `origin/main` | done |
| TASK_2026_2391_c203 | in_review | Bots phase 2a: bot-private memory ownership | DONE | #1649 `a16ecb7fd7` on `origin/main` | done |
| TASK_2026_2392_adc9 | in_review | Keep MCP bearer tokens out of child-process argv | DONE | #1651 `4fc6129a5d` on `origin/main` | done |
| TASK_2026_2392_b947 | in_review | Run background roles on every main provider | DONE | #1658 `5df775c7c7` on `origin/main` | done |
| TASK_2026_2393_b8a9 | in_review | Make agent budget and runtime caps advisory only | DONE | #1646 `e7fb6d70b3` on `origin/main` | done |
| TASK_2026_2393_bb40 | in_review | Restore retired v1 MCP servers in Marketplace | DONE | PR #1653 `69ae18f406` on `origin/main`. The user changed the scope to removing v1 support (`.ptah/specs/TASK_2026_2393_bb40/context.md:20?25`). | done |
| TASK_2026_2394_6a2a | in_review | Stop false user-denial tool cancellations from halting agents | DONE | #1655 `8849c296cf` on `origin/main` | done |
| TASK_2026_2394_6f2b | in_review | Retire Smithery connector support | DONE | #1654 `4a56eb4acd` on `origin/main` | done |
| TASK_2026_2395_600f | in_review | Make the session budget handoff advisory and safe for running work | DONE | #1656 `721837f589` on `origin/main` | done |
| TASK_2026_2395_652c | in_review | Make MCP gateway tool naming injective | DONE | #1650 `b77b8be6aa` on `origin/main` | done |
| TASK_2026_2396_3a16 | in_review | Remove lookahead regex from MCP tool schemas so antigravity lanes start | DONE | #1648 `9d6f1ca88a` on `origin/main` | done |
| TASK_2026_2397_c4d1 | in_review | ptah_task_create with worktreePath always times out in readiness | DONE | #1652 `ba279326e4` on `origin/main` | done |
| TASK_2026_2398_52a5 | in_review | Close MCP follow-up gaps | DONE | #1661 `f3b8615b16`, #1676 `58efb0d703` on `origin/main` | done |
| TASK_2026_2398_d365 | in_review | Find why the task index cold start takes 30-40 s | DONE | #1659 `e8414bc913` on `origin/main` | done |
| TASK_2026_2400_3cce | in_progress | Surface MCP intent recovery and redact parse diagnostics | DONE | #1664 `f6f0e0fb4c` on `origin/main` | done |
| TASK_2026_2400_bdea | in_review | Find the trigger of phantom tool cancellations | DONE | #1669 `8d68a9e9fd` on `origin/main` | done |
| TASK_2026_2401_881a | in_review | Fix provider pricing, usage and Claude API model list | DONE | #1670 `b229103ea0` on `origin/main` | done |
| TASK_2026_2402_3d80 | in_review | Live-verify Kimi/Grok/agy usage and redesign plan limits | DONE | #1679 `b8723fa6df` on `origin/main` | done |
| TASK_2026_2402_f31d | in_progress | Verify and fix Ptah tool adherence across CLI lanes | DONE | #1676 `58efb0d703` on `origin/main`. Provider parity implementation and verification | done |
| TASK_2026_2403_92eb | in_review | Elevate Command Center: live speaker, narration controls, intake | DONE | #1682 `10daa37437`, #1699 `c08896bbe0` on `origin/main` | done |
| TASK_2026_2406_be15 | in_review | Fix stale handoff work status, readable blockers and handoff cards | DONE | #1681 `1ae74dc811` on `origin/main` | done |
| TASK_2026_2407_9e83 | in_review | Recover from phantom tool cancellations after CLI stream exit | DONE | #1683 `979f04aca2` on `origin/main` | done |
| TASK_2026_2411_9a3b | in_review | Evaluate task manager external sources and file-sync model | DONE | #1691 `9c6560d0e5` on `origin/main` | done |
| TASK_2026_2412_64ac | in_progress | Retire stale tasks and fix worktree drift (task sources phase 0) | DONE | #1698 `89b2c52283`, #1743 `bc4536c31c`, #1741 `25d77b464f`, #1750 `aec4485aa8`, #1751 `6ab4ebaca0`, #1752 `85105f68a3` on `origin/main`. Phase 0 delivery table in `.ptah/specs/TASK_2026_2412_64ac/context.md:50?69` | done |
| TASK_2026_2413_6a32 | in_review | Make Kanban columns fill the board width | DONE | #1692 `9d5e6828ec` on `origin/main` | done |
| TASK_2026_2414_0b2e | in_review | Fix sidebar "Task folder not found" for worktree tasks (P5a) | DONE | #1697 `7ceed6566c` on `origin/main` | done |
| TASK_2026_2415_82b2 | in_review | Link tasks to sessions so close-out can reconcile merged work | DONE | #1696 `317379c5d5` on `origin/main` | done |
| TASK_2026_2416_66fe | in_review | Task index and UI hygiene (phase 0 P1) | DONE | #1702 `664a5c6a7f` on `origin/main` | done |
| TASK_2026_2417_5971 | in_review | Git merged evidence and reconcile report (phase 0 P2) | DONE | #1703 `acd0a11ec7` on `origin/main` | done |
| TASK_2026_2418_e311 | in_review | Task doctor batch and hygiene delivery (phase 0 P3) | DONE | #1704 `e5225c10a0` on `origin/main` | done |
| TASK_2026_2419_9bd2 | in_review | Fix spurious SEND_TIMEOUT when steering a running subagent | DONE | #1700 `e0514d9a67` on `origin/main` | done |
| TASK_2026_2420_ca52 | in_review | Drop a removed worktree root from cached task links | DONE | PR #1752, merge `85105f68a3` on `origin/main` | done |
| TASK_2026_2421_a636 | in_review | Guided CLI install and login onboarding | DONE | #1718 `1ee97c4104` on `origin/main` | done |
| TASK_2026_2422_0dcd | in_review | Record all provider usage in the ledger; compact worktree list; coverage hints | DONE | #1720 `a37ca0cba0` on `origin/main` | done |
| TASK_2026_2423_5bba | in_review | Remove the CLI lane repeat-call guard | DONE | #1713 `8a0dac293c` on `origin/main` | done |
| TASK_2026_2424_9350 | in_review | Make path containment treat backslash per host OS | DONE | #1714 `2b876f45ca` on `origin/main` | done |
| TASK_2026_2425_57ed | in_review | Ptah-managed API keys for Codex and Antigravity providers | DONE | #1716 `b5b1537c3a` on `origin/main` | done |
| TASK_2026_2426_e973 | in_review | Show usage and cost for Claude and Codex API-key providers | DONE | #1717 `0b0b934bf0` on `origin/main` | done |
| TASK_2026_2427_53c6 | in_review | Task cleanup screens: git reconcile report and doctor batch dialog | DONE | #1725 `aa3f8826ba` on `origin/main` | done |
| TASK_2026_2428_322d | in_progress | Redesign provider auth env scoping without global process.env writes | DONE | #1721 `1211f82ccd`, #1723 `04d434b9aa`, #1738 `b89c76a21a`, #1746 `6a37b79abd` on `origin/main`. Final AuthEnv removal in TASK_2026_2431_9b4b | done |
| TASK_2026_2429_6205 | in_review | Stop leaking provider keys via shell env in ApiKeyStrategy | DONE | #1719 `5e17736b44` on `origin/main` | done |
| TASK_2026_2430_ac97 | in_review | Lane routing: subscription burn, lane health, decision inputs, cron gaps (#1734) | DONE | #1740 `1b08f859cb` on `origin/main` | done |
| TASK_2026_2431_9b4b | in_review | Retire AuthEnv singleton (PR-3b: B14a-e + B15) | DONE | #1739 `4fc122d8dc`, #1742 `d6eb1f750b`, #1746 `6a37b79abd` on `origin/main` | done |
| TASK_2026_2432_0585 | in_review | Show sibling worktree tasks on the board (phase 0 P5b) | DONE | #1741 `25d77b464f` on `origin/main` | done |
| TASK_2026_2433_642b | in_review | Retirement queue for superseded tasks (phase 0 P4) | DONE | PR #1743, merge `bc4536c31c` on `origin/main` | done |
| TASK_2026_2434_eb52 | in_review | Sibling board staleness and multi-root refresh (P5b follow-up) | DONE | PR #1750, merge `aec4485aa8` on `origin/main` | done |
| TASK_2026_2435_886f | in_review | Redesign the chat inspector Task section like the Kanban card | DONE | #1747 `bc92d28961` on `origin/main` | done |
| TASK_2026_2436_9ec6 | in_review | Fix retirement queue edge cases deferred from P4 review | DONE | PR #1751, merge `6ab4ebaca0` on `origin/main` | done |
| TASK_2026_858_f7b9 | in_progress | Remote workers and a mobile-first Ptah PWA | ACTIVE | Worker/Electron phases through PR #982 (`bac08c67e7`) landed. Mobile PWA remains outstanding (`.ptah/specs/TASK_2026_858_f7b9/task.md:16?20`). | in_progress |
| TASK_2026_873_f748 | in_progress | Build ptah-review automated PR review pipeline | ACTIVE | Electron pipeline merged in #924 `90a6347216` and #935 `a7f2e15b94`. Headless VPS daemon remains outstanding in `.ptah/specs/TASK_2026_873_f748/task.md:15?19`. | in_progress |
| TASK_2026_958_7243 | in_review | Clear the main checkout: task statuses and leaked skill folders | DONE | #1101 `85e92ae836` on `origin/main` | done |
| TASK_2026_959_daca | in_review | Task close-out done status without main checkout dirt | DONE | #1106 `2230bb840f` on `origin/main` | done |
| TASK_2026_964_0832 | in_review | Fix sidebar missing child sessions after a stale joined session:list read | DONE | #1103 `346f7a5484`, #1108 `0030435928` on `origin/main` | done |
| TASK_2026_965_4895 | in_review | Fix unintended user-stop of working child sessions | DONE | #1110 `3ae4037256` on `origin/main` | done |
| TASK_2026_969_3aab | in_review | Correct the look defects of the form controls | DONE | #1118 `ff35cf2212` on `origin/main` | done |
| TASK_2026_974_c7d2 | in_progress | Add charts and timers families to the design system plan | DONE | #1122 `f2ab1d0ea9` on `origin/main` | done |
| TASK_2026_976_2421 | in_review | Add C1 chart owners: meter, ring, sparkline, stat | DONE | #1127 `168b86cfa1` on `origin/main` | done |
| TASK_2026_979_9e1f | in_review | Keep Ptah MCP connectors in scheduled, resumed and worktree sessions | DONE | #1500 `a9a79003a0` on `origin/main` | done |
| TASK_2026_HIGGSFIELD | in_review | Custom connector OAuth requests unsupported scopes; add Higgsfield connector | DONE | #1502 `9780672cf8` on `origin/main` | done |
| TASK_2026_LANE_ACCT_WT | in_review | Use stored lane account for spawns from worktrees | DONE | #1272 `d959d67805` on `origin/main` | done |

## Backlog

| Task ID | Current status | Title | Verdict | Evidence | Proposed new status |
| --- | --- | --- | --- | --- | --- |
| TASK_2026_1010_ab69 | backlog | Timers adoption batches (family T, step 5) | KEEP | #1146 `0823a07cca` covers plan limits and agent card. Broader timer adoption remains in `.ptah/specs/TASK_2026_1010_ab69/task.md:9`. | backlog |
| TASK_2026_1012_b1dc | backlog | Card, panel surface, section header family: research, component, gallery, look sheet | DONE | #1157 `51ce0f45e0` on `origin/main` | done |
| TASK_2026_1188_6f6f | backlog | Fix MCP handshake race and Antigravity adapter issues | DONE | #1287 `cd56bc502f` on `origin/main` | done |
| TASK_2026_1192_df7a | backlog | Fix MCP handshake race and Antigravity adapter issues | DONE | #1287 `cd56bc502f` on `origin/main` | done |
| TASK_2026_1193_1e41 | backlog | Fix MCP handshake race and Antigravity adapter | DONE | #1287 `cd56bc502f` on `origin/main` | done |
| TASK_2026_155 | backlog | Add a /goal workflow: a session completion condition with a Stop-hook evaluator loop | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_155/task.md:41` | backlog |
| TASK_2026_2271_1136 | backlog | Add skill ranking with decision model support | DONE | #1418 `85938ee437` on `origin/main` | done |
| TASK_2026_2272_4859 | backlog | Add skill ranking with decision model support | DONE | #1418 `85938ee437` on `origin/main` | done |
| TASK_2026_2299_p11 | backlog | OpenCode as a main-chat provider and lane over ACP (program P11a-c) | KEEP | Scope in `.ptah/specs/TASK_2026_2299_p11/task.md:5`. No matching delivery identified in the backlog pass. | backlog |
| TASK_2026_2300_p12 | backlog | Provider-session consolidation across agy, Grok and OpenCode (program P12) | KEEP | Scope in `.ptah/specs/TASK_2026_2300_p12/task.md:5`. No matching delivery identified in the backlog pass. | backlog |
| TASK_2026_2305_p10 | backlog | Grok as a main-chat provider over ACP (program P10) | KEEP | Scope in `.ptah/specs/TASK_2026_2305_p10/task.md:5`. No matching delivery identified in the backlog pass. | backlog |
| TASK_2026_2306_a1d6 | backlog | Single source of truth for ptah tool substitution guidance | DONE | #1475 `467a1ddb62` on `origin/main` | done |
| TASK_2026_2307_glmcode | backlog | Rebuild Z.AI as a GLM coding-plan integration (like Kimi Code) | KEEP | #1478 `a4e0154ae2` delivers model-list changes. GLM coding-plan integration is the scope in `.ptah/specs/TASK_2026_2307_glmcode/task.md:5`. | backlog |
| TASK_2026_2308_provswitch | backlog | Continuing a chat after a main-agent switch sends the new provider's model | KEEP | Scope in `.ptah/specs/TASK_2026_2308_provswitch/task.md:5`. No matching delivery identified in the backlog pass. | backlog |
| TASK_2026_2310_c669 | backlog | Show hidden handoff notices in the Electron UI | DONE | #1483 `eb0f985bd1` on `origin/main` | done |
| TASK_2026_2322_7ad7 | backlog | Harden the code index after PR 1491 and benchmark findings | DONE | #1495 `fee63517cd` on `origin/main` | done |
| TASK_2026_2331_e5e2 | backlog | Fix Antigravity tool-size drop and Codex MCP approval routing | DONE | #1529 `86cfd7a35c` on `origin/main` | done |
| TASK_2026_2386_774c | backlog | Feed harvested tasks into memory and lane-routing scores | KEEP | #1626 `8ade1eb8a6` delivers grading. Memory and routing feeds moved to this task (`.ptah/specs/TASK_2026_2386_774c/context.md:3?15`). | backlog |
| TASK_2026_2387_2ffa | backlog | Close out no-session tasks, backfill and show harvest results | KEEP | #1626 `8ade1eb8a6` delivers grading. No-session association, backfill and scorecards are separate (`.ptah/specs/TASK_2026_2387_2ffa/context.md:3?15`). | backlog |
| TASK_2026_2390_3e94 | backlog | Fix Kimi Code tier model mapping (#1587) | DONE | #1629 `247d5c616c` on `origin/main` | done |
| TASK_2026_2398_efcf | backlog | Stop review runs timing out on partial-clone lazy fetch | DONE | #1666 `53c9e18a23` on `origin/main` | done |
| TASK_2026_246 | backlog | Humanize agent-generation: split its god files behind an unchanged facade | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_246/task.md:35` | backlog |
| TASK_2026_266 | backlog | Add a memory graph and a 2-D vector-space explorer to the Memory tab | KEEP | #1435 `fba2b55e17` delivers the memory graph. The 2-D embedding projection is separate (`.ptah/specs/TASK_2026_266/task.md:9?13`). | backlog |
| TASK_2026_269 | backlog | Regenerate registry.md from the task-index watcher, not only from an RPC | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_269/task.md:30` | backlog |
| TASK_2026_274 | backlog | Merge the two subprocess probes into one spawnAndCapture utility in platform-core | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_274/task.md:35` | backlog |
| TASK_2026_275 | backlog | Extract an injectable store from external-marketplaces.component.ts | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_275/task.md:29` | backlog |
| TASK_2026_276 | backlog | Ship a ptah-python plugin with the two skills the Python stack profile names | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_276/task.md:35` | backlog |
| TASK_2026_279 | backlog | Add a provenance marker to harness skill and command copies | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_279/task.md:38` | backlog |
| TASK_2026_281 | backlog | Close the remaining harness preflight gaps and split harness-rpc.handlers.ts | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_281/task.md:38` | backlog |
| TASK_2026_284 | backlog | Add a pi harness target and decide skills and commands for opencode | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_284/task.md:37` | backlog |
| TASK_2026_289 | backlog | Decide whether to add Smithery skills as a second Marketplace skills provider | SUPERSEDED/CANCEL | PR #1654 `4a56eb4acd` retired Smithery support (TASK_2026_2394_6f2b). | cancelled |
| TASK_2026_292 | backlog | Show whether a tracked CLI agent can accept another turn in ptah_agent_status | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_292/task.md:30` | backlog |
| TASK_2026_300 | backlog | Enrich the markdown renderer: bare file references and fenced-diff upgrades | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_300/task.md:40` | backlog |
| TASK_2026_302 | backlog | Make DI phase registration importable under Jest | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_302/task.md:34` | backlog |
| TASK_2026_311 | backlog | Refund the curation rate-limit token when a pass stalls on an exhausted provider | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_311/task.md:35` | backlog |
| TASK_2026_313 | backlog | Add Electron e2e coverage for the Marketplace harness health badge | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_313/task.md:35` | backlog |
| TASK_2026_338 | backlog | Stop CodeExecutionMCP on Electron shutdown and serialize its start and stop | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_338/task.md:40` | backlog |
| TASK_2026_339 | backlog | Register MCP for subagents on the two resume paths that only assume it | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_339/task.md:40` | backlog |
| TASK_2026_355 | backlog | Repair the remaining CP1252-mojibake em dashes in 8 .ts files and add a guard | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_355/task.md:45` | backlog |
| TASK_2026_358 | backlog | Build a Ptah-owned resumable fleet runner with SQLite run state and a content-hash stage cache | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_358/task.md:51` | backlog |
| TASK_2026_369 | backlog | Render the SDK fallback content block as a per-message model-switch chip | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_369/task.md:36` | backlog |
| TASK_2026_386 | backlog | Finish the git review surface: create-PR and merge actions for a task worktree | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_386/task.md:37` | backlog |
| TASK_2026_388 | backlog | Add private chat sessions on their own provider through an isolated session runtime | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_388/task.md:34` | backlog |
| TASK_2026_391 | backlog | Stop the curator from reading an unparseable final message as an empty extraction | DONE | `ac3afcd0454` on `origin/main` routes missing and malformed extraction envelopes to `no-output`. See `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:103`. | done |
| TASK_2026_407 | backlog | Investigate duplicated assistant responses in chat UI | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_407/task.md:34` | backlog |
| TASK_2026_415 | backlog | Single-flight the boot readiness pull and make the harness target reads async | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_415/task.md:40` | backlog |
| TASK_2026_422_dee6 | backlog | Native uuid stamping picks the oldest unstamped user bubble | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_422_dee6/task.md:25` | backlog |
| TASK_2026_423_bc0d | backlog | Codex long-lived PowerShell child survives the codex.exe kill on Windows | DONE | #1390 `04adc165d1` on `origin/main`. `libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts:249?250` verifies tree kill | done |
| TASK_2026_424_b6bf | backlog | Cursor adapter waits for the SDK stream to end before completing | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_424_b6bf/task.md:27` | backlog |
| TASK_2026_425_b4f3 | backlog | No regression guard for rewind while a prompt boundary is live | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_425_b4f3/task.md:29` | backlog |
| TASK_2026_428_8f87 | backlog | Give the remaining daisyUI modal dialogs one shared focus trap | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_428_8f87/task.md:46` | backlog |
| TASK_2026_429_ba4e | backlog | Make spawned-agent lifecycle reporting honest about not-found and stuck agents | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_429_ba4e/task.md:44` | backlog |
| TASK_2026_436_7729 | backlog | Share Ptah's core system prompt with every CLI lane and add a harness instructions facet | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_436_7729/task.md:35` | backlog |
| TASK_2026_447_035a | backlog | Repair the contentless memory_concepts_fts drift on real databases | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_447_035a/task.md:34` | backlog |
| TASK_2026_450_8383 | backlog | Stabilize the workspace-watch host AC-7 stress scenario on CI | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_450_8383/task.md:30` | backlog |
| TASK_2026_454_b401 | backlog | Decide the memory-curator to agent-sdk dependency direction and fix the cycle comment | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_454_b401/task.md:31` | backlog |
| TASK_2026_455_9f2c | backlog | Measure the memory retention batch timings on the Electron better-sqlite3 binding | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_455_9f2c/task.md:29` | backlog |
| TASK_2026_456_b421 | backlog | Stabilize three load-sensitive specs that fail only under parallel runs | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_456_b421/task.md:31` | backlog |
| TASK_2026_457_e48b | backlog | Report each memory lifecycle preview count on its own | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_457_e48b/task.md:29` | backlog |
| TASK_2026_458_39c2 | backlog | Let the cli-engine worker host degrade instead of crash when memory registration fails early | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_458_39c2/task.md:49` | backlog |
| TASK_2026_460_0398 | backlog | Stop createChild from resetting createdAt, cost and tokens on an existing record | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_460_0398/task.md:29` | backlog |
| TASK_2026_468_a0e4 | backlog | Finish per-tile perf sampling and re-measure AC 2 on the current perf harness | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_468_a0e4/task.md:27` | backlog |
| TASK_2026_476_a1c9 | backlog | Stop the session-stats path from billing cached tokens at zero | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_476_a1c9/task.md:59` | backlog |
| TASK_2026_479_4e71 | backlog | Orphaned stdio MCP server process trees leak on every failed connect | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_479_4e71/task.md:28` | backlog |
| TASK_2026_481_7b0f | backlog | Move synchronous SQLite reads off the Electron main thread | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_481_7b0f/task.md:29` | backlog |
| TASK_2026_495_2d9f | backlog | Pinned apps - store, deterministic refresh, and text delivery | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_495_2d9f/task.md:28` | backlog |
| TASK_2026_501_3e9b | backlog | Prove the docs and landing deployments after the dependency migration | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_501_3e9b/task.md:21` | backlog |
| TASK_2026_503_8f60 | backlog | Smoke test the Electron installer on macOS and Linux | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_503_8f60/task.md:20` | backlog |
| TASK_2026_504_b25e | backlog | Replace uuid with crypto.randomUUID, then take uuid 14 | KEEP | `origin/main:package.json` still declares uuid `^11.1.0`. | backlog |
| TASK_2026_506_4a8f | backlog | Tailwind 4 and daisyUI 5 | KEEP | `origin/main:package.json` still declares Tailwind `^3.4.18` and daisyUI `^4.12.24`. | backlog |
| TASK_2026_508_e5b1 | backlog | cross-env 7 -> 10 | KEEP | `origin/main:package.json` still declares cross-env `^7.0.3`. | backlog |
| TASK_2026_513_a7c2 | backlog | Reconcile session stats with message footers and pin the four fields | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_513_a7c2/task.md:30` | backlog |
| TASK_2026_517_b90a | backlog | Surface a retention fault without waiting for the user to open a tab | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_517_b90a/task.md:26` | backlog |
| TASK_2026_520_9c2e | backlog | Stop workstation paths reaching .ptah/specs, and add a guard that keeps them out | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_520_9c2e/task.md:30` | backlog |
| TASK_2026_522_c6b1 | backlog | The MCP OAuth Electron e2e spec reads the real user profile and fails on a developer machine | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_522_c6b1/task.md:33` | backlog |
| TASK_2026_528_5d1e | backlog | Four backend libraries inherit strict false, so a Zod-inferred type from the libs/shared barrel cannot compile in them | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_528_5d1e/task.md:34` | backlog |
| TASK_2026_529_b482 | backlog | Filled badge-success and badge-info fail WCAG AA in the anubis theme, and anubis-light was never audited | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_529_b482/task.md:31` | backlog |
| TASK_2026_539_67f5 | backlog | Route host dashboard surface updates into coding sessions and release them on close | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_539_67f5/task.md:30` | backlog |
| TASK_2026_550_9a28 | backlog | Speed up and stabilize the Electron e2e suite | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_550_9a28/task.md:35` | backlog |
| TASK_2026_557_9dbc | backlog | Stop orphaned rival-CLI probes from holding the Electron app open on quit | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_557_9dbc/task.md:40` | backlog |
| TASK_2026_558_f761 | backlog | Keep Electron e2e runs from writing the developer's real ~/.gemini MCP config | SUPERSEDED/CANCEL | PR #1644 `979b493b10` removed harness MCP config writes in `32cba5273b`. Antigravity coverage in `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts:607`. | cancelled |
| TASK_2026_560_2ae5 | backlog | Enforce MCP on/off toggles for Codex, OpenCode and Antigravity lanes | KEEP | PR #599 `63dcefa7fc` lands toggles with partial provider coverage. Rival lanes and schema-size evidence remain in `.ptah/specs/TASK_2026_560_2ae5/task.md`. | backlog |
| TASK_2026_561_9e57 | backlog | Close the remaining TASK_2026_559 Track B tool and workspace follow-ups | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_561_9e57/task.md:38` | backlog |
| TASK_2026_562_4b1d | backlog | Trim injected prompt text and add the lane brief and resume gate (tokaudit) | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_562_4b1d/task.md:39` | backlog |
| TASK_2026_565_e8e4 | backlog | Fix inert cross-encoder rerank in the embedder worker | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_565_e8e4/task.md:30` | backlog |
| TASK_2026_566_9a50 | backlog | Decide tier-2 merge candidates when tier 1 is empty (D4 option A vs B) | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_566_9a50/task.md:33` | backlog |
| TASK_2026_567_90d4 | backlog | Reduce extract-prompt over-suppression of durable content | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_567_90d4/task.md:32` | backlog |
| TASK_2026_568_3933 | backlog | Classify and quarantine remaining event, task and worktree sediment | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_568_3933/task.md:34` | backlog |
| TASK_2026_572_07c4 | backlog | Add a memory UI view to list and restore quarantined memories | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_572_07c4/task.md:30` | backlog |
| TASK_2026_573_e2bf | backlog | Close quarantine test gaps on node:sqlite and pin restore | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_573_e2bf/task.md:31` | backlog |
| TASK_2026_577_cbfb | backlog | Consolidate near-duplicate memories with a scheduled, reversible merge job | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_577_cbfb/task.md:48` | backlog |
| TASK_2026_579_f2e2 | backlog | Fall back to another curator provider when the configured one is rate-limited | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_579_f2e2/task.md:41` | backlog |
| TASK_2026_581_2af1 | backlog | Apps page chat - live transcript updates and the main chat composer | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_581_2af1/task.md:31` | backlog |
| TASK_2026_585_3704 | backlog | Live-session QA evidence for the Electron Apps page | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_585_3704/task.md:38` | backlog |
| TASK_2026_587_bffd | backlog | Thoth Overview tab: memory health, needs-attention and recent outcomes from lane-outcomes | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_587_bffd/task.md:38` | backlog |
| TASK_2026_598_e8df | backlog | Confirm before an active-provider key change or login ends running chat sessions | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_598_e8df/task.md:39` | backlog |
| TASK_2026_599_8684 | backlog | Return fixed text for every unexpected RPC error in the dispatcher | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_599_8684/task.md:38` | backlog |
| TASK_2026_601_d4a1 | backlog | Close the Cursor split-key and agy status-line gaps in CLI adapter output | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_601_d4a1/task.md:38` | backlog |
| TASK_2026_602_0427 | backlog | Handle an unreadable key in the provider setup wizard and drop stale check verdicts | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_602_0427/task.md:39` | backlog |
| TASK_2026_603_b573 | backlog | Stop a failed settings write from landing later with the next save | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_603_b573/task.md:38` | backlog |
| TASK_2026_604_e720 | backlog | Bring the oversized settings files under 700 lines and drop spec codes from comments | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_604_e720/task.md:47` | backlog |
| TASK_2026_605_3772 | backlog | Type-check the chat, core and ui spec files in CI | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_605_3772/task.md:37` | backlog |
| TASK_2026_607_7158 | backlog | Fix the active workspace name contrast in the Electron sidebar | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_607_7158/task.md:34` | backlog |
| TASK_2026_608_a141 | backlog | Align Settings with the app-wide focus, disabled and table-header styles | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_608_a141/task.md:39` | backlog |
| TASK_2026_611_8fe7 | backlog | Close the TASK_2026_609 follow-ups (subagent setup, model control, harness safety) | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_611_8fe7/task.md:46` | backlog |
| TASK_2026_613_8f34 | backlog | Ship the token-saving orchestration rules to all users with settings controls | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_613_8f34/task.md:35` | backlog |
| TASK_2026_618_c8f4 | backlog | Make the linked-worktree re-listing test in git-watcher.real-git.spec.ts robust to slow CI | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_618_c8f4/task.md:38` | backlog |
| TASK_2026_619_af7f | backlog | Fix the ptah code-intelligence and memory MCP tools that miss their mcp-bench claims | KEEP | PR #672 `ffeea16572` is the first benchmark/index PR. Full benchmark defect scope remains in `.ptah/specs/TASK_2026_619_af7f/task.md`. | backlog |
| TASK_2026_622_2d05 | backlog | Fix the 0xC0000409 fail-fast in SQLite close after sqlite-vec writes (WAL checkpoint) | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_622_2d05/task.md:45` | backlog |
| TASK_2026_624_d671 | backlog | Memory bench: record extraction cassettes, add a provenance gate, first scored memory run | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_624_d671/task.md:43` | backlog |
| TASK_2026_630_2250 | backlog | Display panel follow-ups from TASK_2026_623 | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_630_2250/task.md:38` | backlog |
| TASK_2026_634_daec | backlog | Finish the TASK_2026_614 token-burn stages: S3 rest, S1b and S2, QA session, F + G follow-ups | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_634_daec/task.md:39` | backlog |
| TASK_2026_635_5ea5 | backlog | Memory reliability: no lost observations, no crashes, no main-thread hangs | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_635_5ea5/task.md:29` | backlog |
| TASK_2026_636_0add | backlog | Memory quality, measured: better recall and a cleaner corpus | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_636_0add/task.md:29` | backlog |
| TASK_2026_637_e30b | backlog | Thoth UI epic: Overview tab, quarantine list and restore, retention fault notice, locale | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_637_e30b/task.md:29` | backlog |
| TASK_2026_638_7a8e | backlog | Memory code health: hygiene, boundary decision and file-size limits | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_638_7a8e/task.md:27` | backlog |
| TASK_2026_640_11a5 | backlog | Skills distribution to CLIs (harness-sync) and capability controls | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_640_11a5/task.md:29` | backlog |
| TASK_2026_641_bf2b | backlog | Pin the locale in the memory UI date formatters | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_641_bf2b/task.md:36` | backlog |
| TASK_2026_642_fb22 | backlog | memory-curator hygiene: delete dead resolve-prompt.ts, fix hidden spec type errors, gate specs | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_642_fb22/task.md:39` | backlog |
| TASK_2026_643_5210 | backlog | Split memory.store.ts, memory-curator.service.ts and memory-trigger.service.ts under the facade rule | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_643_5210/task.md:42` | backlog |
| TASK_2026_645_6aaa | backlog | Record M-final renderer and main-process memory on the canvas Rail board | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_645_6aaa/task.md:46` | backlog |
| TASK_2026_651_2fb8 | backlog | Run each workspace analysis phase as a visible chat session | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_651_2fb8/task.md:28` | backlog |
| TASK_2026_661_6b5f | backlog | Skill value metric (Gate 0): compute Use and Lift for authored skills | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_661_6b5f/task.md:28` | backlog |
| TASK_2026_663_50d4 | backlog | Lane data quality: deliverable vs role-file conflicts and OpenCode quota errors | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_663_50d4/task.md:35` | backlog |
| TASK_2026_664_0ec1 | backlog | Stop raw error text in shared session logs | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_664_0ec1/task.md:39` | backlog |
| TASK_2026_665_17ac | backlog | Stop ptah_session_send echoing raw thrown messages | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_665_17ac/task.md:37` | backlog |
| TASK_2026_666_00cc | backlog | Apply MCP schema bounds to ptah.session.handoff | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_666_00cc/task.md:35` | backlog |
| TASK_2026_667_af48 | backlog | Return an acknowledgement when a child session fails to start | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_667_af48/task.md:40` | backlog |
| TASK_2026_668_dd07 | backlog | Remove prompt excerpt from chat:continue stop log | DONE | `d38dfba04b` on `origin/main`. The stop-intent log records session and tab IDs in `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3619`. | done |
| TASK_2026_669_fc71 | backlog | Prune per-session autopilot write counters | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_669_fc71/task.md:33` | backlog |
| TASK_2026_670_3d09 | backlog | Block renderer writes to secret settings keys | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_670_3d09/task.md:40` | backlog |
| TASK_2026_671_d4dc | backlog | Remove dead settings keys | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_671_d4dc/task.md:38` | backlog |
| TASK_2026_672_af5a | backlog | Add compaction.subagentAutoStop setting | SUPERSEDED/CANCEL | PR #1646 `e7fb6d70b3` made subagent budget stops advisory by design (TASK_2026_2393_b8a9). | cancelled |
| TASK_2026_673_467a | backlog | Serialize handoff pointer collection per session | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_673_467a/task.md:33` | backlog |
| TASK_2026_704_8918 | backlog | Find and fix the NG0956 track-by-identity warning in the chat view | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_704_8918/task.md:33` | backlog |
| TASK_2026_715_6cba | backlog | Codex multi-account on the App Server route | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_715_6cba/task.md:25` | backlog |
| TASK_2026_720_6f98 | backlog | Close the lane and skill scoring loop with user signals | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_720_6f98/task.md:44` | backlog |
| TASK_2026_886_cae4 | backlog | Add a task-end hook that disposes the worktree and runs background curation | DONE | #985 `200a8c55cd`, #1106 `2230bb840f` on `origin/main`. Curation hook plus opt-in worktree disposal in `apps/ptah-electron/src/activation/task-end-hook.activation.ts:132` | done |
| TASK_2026_887_65e5 | backlog | Finish Codex App Server leftovers (named roles, file rewind, live parity check) | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_887_65e5/task.md:37` | backlog |
| TASK_2026_888_36b0 | backlog | Add steer and interrupt to the opencode lane via opencode serve | KEEP | Remaining scope recorded at `.ptah/specs/TASK_2026_888_36b0/task.md:26` | backlog |
| TASK_2026_896_1ec9 | backlog | Make review lanes honor lane settings and providers | DONE | #1053 `8af5e3ac58` on `origin/main` | done |
| TASK_2026_917_bfa3 | backlog | Make canvas lane composer wrapper transparent | DONE | #1049 `d8e4124bbc` on `origin/main` | done |
| TASK_2026_922_d4ad | backlog | Adopt settings field shell in Search and Voice tab | SUPERSEDED/CANCEL | PR #1056 `a63bb52c49` records the no-adoption audit. Search & Voice was rebuilt by TASK_2026_2268_f2f9 in #1416 `622ac2ac87`. | cancelled |
| TASK_2026_937_7e2e | backlog | Family 1 button: make approved look the default (PR A) | DONE | #1078 `ff4f5ffd79` on `origin/main` | done |
| TASK_2026_960_a6cc | backlog | Stop analytics:spendSummary from blocking the host | DONE | #1102 `1da37500d0` on `origin/main` | done |
| TASK_2026_961_f230 | backlog | Fix skill store scope, dev isolation and gitignore of synced skills | DONE | #1107 `4b9728fbdf` on `origin/main` | done |
| TASK_2026_963_c4ee | backlog | Fix child session model and effort dropdown | DONE | #1109 `a6c833ec5c` on `origin/main` | done |
| TASK_2026_966_40ea | backlog | Stop watches and reads for removed worktree folders | DONE | #1104 `82a3c3f0c6` on `origin/main` | done |
| TASK_2026_968_da1c | backlog | Self-host fonts to fix CI inline stylesheet flake | DONE | #1114 `b4db6a2a35` on `origin/main` | done |
| TASK_2026_970_fa60 | backlog | Charts and timers library proposal | DONE | #1116 `10888425fd` on `origin/main` | done |
| TASK_2026_971_5702 | backlog | Align and restyle the list and detail pattern | DONE | #1117 `47cbe86661` on `origin/main` | done |
| TASK_2026_975_b61e | backlog | Add timer owners: ClockService, helpers, timer components, gallery | DONE | #1128 `44dde87224` on `origin/main` | done |
| TASK_2026_978_4b9a | backlog | Form controls adoption batch 10 (machines-ui, messaging-gateway-ui, declarative-dashboard) | DONE | #1138 `4891f4bed7` on `origin/main` | done |
| TASK_2026_MARKETPLACE_CLI_IMPORT | backlog | Import MCP servers from Claude, Codex, agy and other CLIs in the Marketplace | KEEP | #1504 `f3a7c8cbb3` files the import task. Implementation evidence still needed (`.ptah/specs/TASK_2026_MARKETPLACE_CLI_IMPORT/task.md:5`). | backlog |
