# Electron memory and startup

## Global state

**Measured** 2026-12-20T14:33:54.109Z · 56154068 bytes · 1607 keys. Node readFileSync on ~/.config/Ptah/global-state.json, Object.entries(JSON.parse(buffer)), descending Buffer.byteLength(JSON.stringify(value)), excluding key and separator bytes.

<details><summary>All key names and serialized sizes in bytes, descending</summary>

(Full key list removed by the coordinator: 1,607 key names with session and agent ids. Group totals at 14:34Z: agent-output-checkpoint 350 keys / 53.7 MB; parent-envelope-body 874 / 1.43 MB; all other keys under 1.1 MB.)
</details>

**Measured** 14:36:51Z, 240 os.stat samples 250 ms apart on global-state.json showed four inode replacements totaling 221,769,951 bytes of new files in about one minute. This is logical file size, not physical disk traffic. **Read in code** A/di/register-agent-messaging.ts:116-120 injects global STATE_STORAGE into the journal. Parent body writes are in A/cli-agents/parent-delivery/parent-envelope-store.service.ts:208-228.

**Measured** by summing the inventory by prefix. The 352 `ptah:agent-output-checkpoint` entries account for **53,573,327 bytes (95.4% of the file)**. Next come 872 `ptah:parent-envelope-body` keys (1,395,322), one `ptah:parent-envelopes` index (506,244, largest single key), 136 `ptah:agent-message-body` keys (172,942), 112 `ptah:parent-completion-keys` (127,512) and one `ptah:agent-message-envelopes` index (118,556). No values shown.

**Read in code**. Paths below use B = `libs/backend`, E = `apps/ptah-electron/src`, A = B/cli-agent-runtime/src/lib, M = B/memory-curator/src/lib and S = B/agent-sdk/src/lib. All defaults refer to the worktree. Installed build logged 2.1.4, commit unknown (14:03:50.772Z).

- B/platform-electron/src/registration.ts:147-175 constructs global storage eagerly without the workspace worker option. In its implementations/electron-state-storage.ts:73-91,400-410 the Electron main thread synchronously reads and parses everything, then structured-clones a rollback copy.
- **Full file per flush**, with changes coalesced. Lines 186-213 debounce for 300 ms with a 1,000 ms ceiling timer. Lines 327-372,413-431 serialize writes, shallow-copy the whole map and stringify on main. Directory and temp file writes are async. Rename, JSON reparse and schema validation for the persisted copy run on main. Generation changes can discard a superseded write. Lines 216-239,440-447 also expose synchronous full persistence.
- A/cli-agents/agent-output-journal.service.ts:27-37,147-195,230-242,263-278 checkpoints dirty lanes every 15 s with limits of 64 Ki characters stdout, 200 segments / 256 KiB segment budget and 200 changed files. A/wiring/agent-events.ts:311,396,450-457 prunes at wiring (7 days), marks deltas dirty and requests removal after successful CLI reference persistence on the applicable exit path. No aggregate byte cap found. Expiry awaits individual storage updates.
- A/cli-agents/parent-delivery/parent-envelope-store.service.ts:36-37,919-939,1031-1038 writes the index, prunes delivered bodies after 7 days and cancelled bodies early, requires a durable key to remove a completion, and retains purge tombstones for 30 days.
- **Inferred**. A small unrelated update can generate large allocations and main-loop pauses. The file size alone cannot explain all main RSS. No heap profile or measured JSON CPU attribution.

## Observation queue

**Measured** via Python sqlite3.connect on `file:/home/<user>/.ptah/state/ptah.sqlite?mode=ro`, uri=True. At about 14:33Z, grouped by `processed_at IS NULL`, count(*) and cumulative counts using `captured_at < 1000*unixepoch('now','-N days')`, differenced below. The 275 MB table estimate is documented in context.md:33, a disk measure.

| Status | ≤1 day | >1–7 days | >7–30 days | >30 days | Total |
|---|---:|---:|---:|---:|---:|
| Processed |919|29,514|2,576|0|33,009|
| Pending |11,116|15,872|6,533|0|33,521|
| Total |12,035|45,386|9,109|0|66,530|

**Measured** follow-up counts in the same database using count(*) and sums of predicates. 66,561 total, 33,009 processed, 0 with owner_bot_id, 1,154 processed more than 7 days ago with NULL owner, 22,098 pending captured more than 72 hours ago. Capture age and processing age differ.

**Read in code**. M/triggers/memory-trigger.service.ts:743,811,1139,1159,1285-1298,1399,1490,1538-1547 captures and drains by session on triggers including turn completion, session end and idle, subject to coalescing, backoff and rate limits. Defaults 20 curations/hour and 500 observations/pass (triggers/memory-trigger-config.ts:111-112). M/observation-queue.store.ts:136,152-174,736-745 inserts pending rows and reads oldest first with a 2 MiB budget. A stall retains input. Failed passes keep it for three retries, then mark uncurated. Success also marks processed in place (trigger service:89,1566-1618, queue store:185).

**Read in code**. M/retention/memory-retention-config.ts:29-31,79,100-112 defaults to enabled, 7 processed days, 10 min boot delay, 24 h interval, 5 min foreground backoff, 60 s run budget. observation-retention.store.ts:47-60 deletes only old processed non-bot rows. Pending age alone cannot qualify.

**Measured** in the Electron log below. At 14:17:11 retention reported partial, foreground-active, 1,300 processed purged, freedBytes 4,599,808, pagesReclaimed 0, duration 11,632 ms. Three never-dispatched passes at 14:12:44, 14:12:50 and 14:31:14. **Inferred** growth combines recent retained history, a substantial pending backlog and interrupted cleanup. The two samples gained 31 pending rows. The log cannot explain every historical missed drain.

## Startup, UTC on 2026-12-20

**Measured** by filtering `~/.config/Ptah/logs/Ptah Electron-2026-12-20.log` on its first timestamp in [14:03:50,14:05:50), 850 timestamped records. Times below omit hour 14. End markers and elapsed times bound overlap, not CPU usage.

| mm:ss | Work and overlap |
|---|---|
|03:50.218–.855|DI, session store migration bookkeeping, copy-forward complete .635, CLI detection initialized .753, event loop monitor .773, MCP starts .816, watch budget .852, MCP ready .855.|
|03:50.860–03:51.595|SQLite open/migrate through .932, curator and skill triggers .938. SQLite search fork 03:51.084, WAL scheduler .085 (5 s poll, 30 s interval), search ready .595.|
|03:51.580–03:52.324|Four slow statements for roots, symbol count, memory chunk count and distinct files (255, 210.7, 50.5, 60.2 ms). Session import scanning from 03:51.723, PreCompact subscribed 03:52.146, agents restored .262, stale-root maintenance done .324.|
|03:52.337–03:55.555|CLI slow probes, two Codex start messages 03:53.356–.357, file index 11,944 files ready .486 after 2,547 ms, JSONL replay 03:54.131, import complete .440, skill sync .645. CLI scan completes 03:55.074 after 4,216 ms. Second import complete .555. Lag maxima 363.3 and 354.7 ms, governor deferring at 03:54.898.|
|03:56.221–03:58.992|WAL auto-checkpoint set. Task index full rebuild report 03:56.945 (fingerprint 6,192 ms, scan 219 ms), 415 task-end-hook records in .988–03:57.000, cron .200 and boot summary .208. session:list 5,948 and 1,315 ms vs 200 ms budget. Daily backup deferred .832, pricing prefetch 03:58.528.|
|04:00.938–04:11.651|343.9 ms lag, memory-reembed ceiling .949 while lagging. Update check result and first slow limits reply 04:01. Lost watcher events 04:02.478, rebuild deferred. Usage import worker fork 04:11.196, ready .651.|
|04:29–05:20|More Codex starts, slow limits reply 04:32. CLI scans end 05:00.346 and 05:10.613, cloud model discovery 05:00–03, Codex usage root added 05:12.459, MCP skip 05:20.918. 19 Codex start messages across the full window, purposes mixed.|
|05:43–05:46.741|Another workspace stats request, index ready and two further import completions. All four imports reported zero imported. Largest logged lag 877.7 ms at 05:45.868. Another skill sync, review reconciliation and unfinished backup resume message 05:46.546.|

**Read in code**. E/activation/wire-runtime.ts:520-532,573,606-611,646-647 starts MCP and reserves/joins workspace boot. boot-heavy-services.ts:197-223,269-294,330-390,433-479,512-565,602-634 gates work, boots Thoth, migrates analysis, wires WAL, refreshes user layer/harness and CLI tokens, imports sessions, sets up Git watchers, review, task hooks and cron. usage-import-start.ts:42,111-138 separately delays 20 s and waits on readiness. M/reembed-coordinator.ts:410-418 defers again if busy despite the ceiling message.

**Inferred**. The first file index, CLI scan, task fingerprint, limits RPC and session listing overlap by elapsed time. Later workspace activity can repeat setup. No evidence that all elapsed time blocks the main thread or that the ceiling message proves embedding began. Exact model load start not found.


## Resident processes and idle behavior

**Measured** 14:32:46Z via `ps -eo pid,ppid,etime,time,comm` walking descendants of 14306, plus /proc/PID/cmdline, smaps_rollup (Rss, Pss, Anonymous in KiB divided by 1024, rounded), mapped module basenames and SQLite fd basenames. Crashpad checked separately via /proc/*/exe. RSS double-counts shared pages. PSS apportions them. The 15 ptah-desktop rows sum to **7,394 MiB RSS, 6,167 MiB PSS**, including transient diagnostics. PID order matches memory columns. Role assignments marked * are **inferred**. Idle policy is **read in code** below. “Host” means no Ptah idle timeout found, not guaranteed lifetime.

| PID | Role / evidence | RSS MiB | PSS MiB | Idle policy |
|---|---|---:|---:|---|
|14306|Electron main (1,383 MiB anonymous)|1644|1479|Host|
|14315,14316,14318|Chromium zygotes|54,55,14|8,6,4|Host|
|14335|Crashpad handler, separate parent|5|1|Host|
|14354|GPU|352|202|Host|
|14357|NetworkService|80|18|Host|
|14362|Renderer|471|384|Window / host|
|15072|Workspace watcher* (watcher.node)|146|62|Dispose W|
|15121|Search* (ptah.sqlite, better-sqlite3, age 28:55)|136|50|Dispose S|
|15625|Embedder* (onnxruntime_binding.node)|1280|1193|30 min E|
|15925|SQLite utility* (better-sqlite3, no open DB on follow-up), possibly WAL|123|40|If WAL, dispose W|
|17154|Usage import* (sessions.sqlite, age 28:34 matching fork)|186|96|Dispose U|
|19024|AudioService|79|18|Chromium managed|
|24481|NodeService, 6:12 CPU in 26:41, no .node mapped. Exact job not found|163|79|Unknown|
|100790|Scoped TS diagnostics* (1024 old-space flag, 2,519 MiB anonymous)|2611|2528|60 s D|
|33191,37304,42066,46892|Claude stream-json|213,189,203,198|80,62,73,68|C or L|
|48075,48775,60465,69989|Claude stream-json|213,190,196,195|83,62,69,66|C or L|
|84649,86607,88672,88786,97528|Claude stream-json|184,194,161,164,149|61,70,45,46,38|C or L|
|57691,80844,85361,110445,111226|Codex app-server|201,194,193,186,174|89,82,81,75,69|L if lane|
|58553,81557,86542,111362,111650|codex-code-mode descendants|28,28,21,21,19|13,12,7,8,6|Provider controlled|
|86833,110554|agy acp|328,296|255,223|L or P|
|87727,87804,87805,87806,87807|Grok agent stdio and sh/node/sh/cat|168,2,355,2,7|168,0,349,0,2|L or P, descendants provider controlled|
|70036,84683,85729|Node zernio-hub.mjs|65,65,66|23,23,23|M if gateway-managed|

**Measured** other descendants are tool workloads, excluded from Ptah-owned totals. PID/RSS MiB from same snapshot for completeness.

| Parent chain | Descendants |
|---|---|
|46892 shell and Playwright|95423/4, 95426/4, 95427/3, 95428/7, 95429/56, 97678/86, 97690/2, 97691/146, 97724/154|
|69989 shells and gh|101304/4, 101306/38, 101556/4, 101558/38|
|86607 bash and sleep|111091/4, 111716/8|
|110445 sampling shell and Python|112240/4, 112241/13|

**Read in code**, worker key. No Ptah idle constant found for host or external tool rows.

- W — B/platform-core/src/workspace-watch/workspace-watch-host-core.ts:356-358 and B/persistence-sqlite/src/lib/wal-checkpoint/wal-checkpoint-worker-client.ts:92-101 expose disposal or termination. S — M/search-worker.client.ts:275-285. U — B/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:147-149,227-229. No idle timer found in these clients.
- E — M/embedder/embedder-worker-client.ts:61,298-304, DEFAULT_EMBEDDER_IDLE_MS, no pending requests.
- D — E/di/ts-diagnostics-worker-composition.ts:167-172 passes --max-old-space-size. B/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:176-192,520-550 sets SCOPED_MAX_OLD_GENERATION_MB 1024, unscoped 1792, RUN_TIMEOUT_MS 300,000 and IDLE_TERMINATE_MS 60,000. **Measured** PID 100790 absent from ps by 14:36:44. Exit cause unknown. **Inferred** the V8 flag does not bound observed process RSS.
- M — A/mcp-directory/gateway/stdio-server-host.ts:92,280-297 STDIO_IDLE_MS 10 min. P — B/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:37,662-673 PROVIDER_SESSION_IDLE_CLOSE_MS 10 min skips locked/running sessions.

### Claude and continuation

**Measured** 13 Claude stream-json children sum to **2,449 MiB RSS, 823 MiB PSS, 666 MiB anonymous**. Oldest 33191 had 8 s CPU in 23:02 and 9 s in 27:01. The first nine still showed --include-hook-events and --name on follow-up. Low CPU and process age cannot establish continuous application-level idle, or identify a lane by PID.

- **Read in code C**. S/helpers/session-lifecycle/session-query-executor.service.ts:2001-2040 and session-stream-pump.service.ts:441-459 hold resumed SDK input open pending abort and stream turns into the query. S/helpers/session-lifecycle-manager.ts:544 starts session-registry.service.ts (under session-lifecycle):253-254,838-846,865-881 DEFAULT_SWEEP_INTERVAL_MS 5 min, DEFAULT_SWEEP_TTL_MS 30 min. **Live queries are explicitly skipped.** No wall-clock idle cutoff for a live chat query found there.
- **Read in code L**. A/cli-agents/agent-process-manager.service.ts:4599-4611,4208-4236 schedules release after settlement only for eligible non-restored continuable handles with abort control. Queued paused work or a busy root rearms it. agent-process-manager-helpers.ts:80,93 sets SDK_IDLE_RELEASE_MS 5 min and MIN_SDK_IDLE_RELEASE_MS 10 s. agent-spawn-environment.service.ts:402-415 reads ptah.agentOrchestration.sdkIdleReleaseMs. A/claude/claude-sdk-lane-runner.ts:768,812 supplies continuation and root state. A/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:1557 and provider-session/provider-session-lane-handle.ts:631-638 cover other handles.
- **Measured** log release reason idle at 14:16:28 and 14:35:56 (Codex 300,000 ms), 14:36:36 and :42 (ptah 300,399 and 300,073 ms). **Inferred** five minutes is a conditional lane policy. Applying it to every Claude child would overstate reclaimable memory.


## Plan-usage probes

**Measured**. Filtered log through 14:39:38 shows 10 slow provider:getPlanLimits handlers (14:04:01, :32, 14:06:07, 08:58, 13:27, 21:21, 27:59, 34:11, 35:47, 36:32). Durations 2,418.9–9,886.9 ms. These exclude fast calls and do not count spawns.

**Measured**. Read /proc/14306/task/TID/children, classified /proc/PID/cmdline and sampled statm resident pages × 4 KiB. First pass main TID only, 360 samples at 0.5 s from 14:33:44 (excluded stream-json, ACP and app-server). Second pass all TIDs for newer PIDs, 480 samples at 0.3 s from 14:36:02. Deduplicated overlapping observations by PID. Sample counts and peak RSS are lower bounds.

| Child | First sightings UTC | Sampled maximum RSS per PID, MiB |
|---|---|---|
|agy -p /usage|14:34:35, 35:44, 37:05|273, 274, 273|
|kimi-code (same PID as kimi web where transition caught)|14:34:09, 35:44, 36:30, 37:05, 37:42|441, 461, 460, 434, 438|

**Measured**. At 14:37:05 agy (8 samples), kimi web → kimi-code (1+3 samples), and a Codex app-server (8 samples, max 113 MiB) started together. Codex purpose unconfirmed. Observed gaps 69–81 s for agy and 35–95 s for Kimi. Their separate maxima need not coincide. No confirmed short Claude usage process or attributable Claude probe RSS found. The persistent Claude figures above cannot substitute.

**Read in code**. Demand-driven, no fixed global polling period found. UI loads on auth and dashboard changes (libs/frontend/core/src/lib/services/auth-state.service.ts:1372, libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts:305,320). Core plan-limits.store.ts:58-65,302-345,427-449 coalesces, retries incomplete discovery and schedules up to three backoff reloads per owner (5 s–5 min plus jitter). B/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:107-115,171-221,293-309,391 caches 30 s, joins requests and reads owners concurrently with 24 s snapshot budget. A/cli-agents/limits/lane-limit-lookup.service.ts:283-291 also calls getOwnerSnapshot.

**Read in code**. Under B/auth-providers/src/lib/quota, plan-usage.service.ts:88,237-238,267-313,366-398 caches for 30 s, shares in-flight work and routes providers. readers/fallback-usage.runner.ts:133-165 limits new fallback executions to two total and one per source. This existing fixed guard does not cover every SDK child.

- readers/antigravity-cli-usage.source.ts:49-86,452,541-542 runs agy -p /usage with 10 s print timeout + 3 s grace, 60 s cache and 10 s manual refresh minimum gap.
- readers/kimi-cli-usage.source.ts:55-77,362-378,539-550 tries executables using web --json --port, 8 s warm or up to 15 s cold, explicit refresh bypass. readers/fallback-usage.constants.ts:1-4 supplies 30 s default cache.
- Claude uses live session first, then an eligible account without an open session (plan-usage.service.ts:267-291). Failure backoff up to 300 s. B/auth-providers/src/lib/di/register.ts:505-515, readers/claude-cli-plan-usage.reader.ts:42-46 and S/helpers/plan-limits/claude-idle-usage-probe.service.ts:32,81-94,117-155,178-203 wire a separate SDK child with built-in command check, 9 s abort timer and close in cleanup.


**Measured** third pass from 14:38:42Z, 300 samples 0.3 s apart across all main-process TIDs, newer PIDs. At 14:38:59 agy /usage (max 278 MiB) and kimi web (became kimi-code, max 464 MiB) overlapped at **715 MiB simultaneous RSS** (251 + 464). Another Kimi PID at 14:39:54 peaked at 437 MiB. A named stream-json Claude child lasted 230 samples. No evidence it was a usage probe. These windows capture at least four agy and seven distinct Kimi PIDs altogether.

## Recommendations

**Inferred**, ranked for responsiveness. Start with Electron and keep shared policy injectable with compatible CLI and VS Code defaults.

1. **Move checkpoint payloads out of eager global JSON.** 95.4% of the file, synchronous parse/clone, repeated full serialization and four replacements per measured minute. Store per-agent records lazily and batch expiry, keeping a small index. Expect less main-loop copying and write amplification. Risk of lost crash recovery or stale deletions requires sequence checks, atomic migration, fallback reads and restart tests.
2. **Admit heavy jobs by available memory and foreground work.** Diagnostics alone reached 2,528 MiB PSS despite an old-space limit, then disappeared. Serialize optional heavy starts under pressure, preserve explicit checks and bound queue waits. Expect fewer simultaneous memory peaks. Risk of starvation or timeouts if the existing worker cage and new gate both wait.
3. **Separate startup scans from first interaction.** Instrument and deduplicate session listings and workspace fingerprints, defer nonessential counts, stagger probes and retain the usage import delay. First list 5,948 ms, fingerprint 6,192 ms, four slow SQL calls. Expect less overlap. Risk of stale UI or delaying required migrations, so preserve readiness dependencies.
4. **Reduce simultaneous optional usage probes under pressure.** 715 MiB sampled together despite fixed fallback caps. Share cached readings and serialize background CLI launches while keeping explicit refresh and launch admission accurate. Expect smaller bursts. Risk of stale quota decisions or account mixing, so preserve owner keys, deadlines and backoff.
5. **Track and reclaim only safely resumable quiet sessions.** 823 MiB Claude PSS across 13, live queries exempt from registry eviction. Record PID, purpose and last turn first. Shorten conditional warm retention under pressure only after verifying resume. Risk of interrupting approvals, queued work, live streams or losing context.
6. **Treat queue growth as retention and drain work.** 6,533 pending older than seven days, 1,154 processed eligible in follow-up, partial cleanup. Resume bounded cleanup and surface stalled sessions within existing curation budgets. Expect disk and scan savings. Risk of losing uncurated input or increasing paid calls. Avoid age-only pending deletion.

## Open questions

- Exact PID 24481 and 15925 jobs, per-PID chat/lane ownership and standalone Claude probe cost were not found. Add worker service-name/PID and per-source lifecycle counters without payloads.
- How much main PSS and event-loop delay comes from JSON versus other services? Compare timing, PSS and lag on the same workload before and after splitting checkpoints. No attribution benchmark run during the parallel CPU benchmark.
- Why does each old pending session remain? Aggregate counts and the filtered log cannot distinguish missing triggers from admission or provider failures across prior runs.

