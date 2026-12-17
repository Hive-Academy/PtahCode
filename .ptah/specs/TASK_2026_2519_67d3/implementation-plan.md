# TASK_2026_2519_67d3 implementation plan

Ship local measurement first. Apply each cut as a separate revertible change without feature flags.
Follow context.md:5–37 over the research proposals. Estimates below come from TASK_2026_2516_6255/research-report.md:58–70,94–117.
Leave repository instructions, substitution table, handshake, tool placement, skills/agents, guidance budget and full-prompt selection unchanged.

## Paths and focused checks

All project names below resolve under libs/backend/. Use these paths from the worktree root.

```bash
P=libs/backend/platform-core/src
A=libs/backend/agent-sdk/src/lib
H=$A/helpers
L=$H/session-lifecycle
F=$A/prompt-harness
M=libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core
D=libs/backend/persistence-sqlite/src/lib/session-store
R=libs/backend/rpc-handlers/src/lib/chat/session
O=libs/backend/output-styles/src/lib
C=libs/backend/cli-agent-runtime/src/lib/session-children
T=libs/backend/memory-curator/src/lib/triggers
```

Each batch owns its Write paths exclusively. Read includes its own files and the additional paths listed.
For every Verify list, group specs by owning project. Expand paths using the aliases above.
Run the following commands serially for each affected project, with its listed specs and edited TypeScript files only.

```bash
npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>
npx tsc --noEmit --project <project>/tsconfig.lib.json
npx eslint <files>
```

Use project paths such as libs/backend/agent-sdk. Wait for edits in that project to finish before checking it.
No Nx, verify wrappers, build, serve or workspace checks in lanes. CI owns the full gate.
Integrate 1 before 2 and 3. Verify telemetry against unchanged prompts before applying 4–7 individually.
Check Electron first. Keep VS Code, CLI lanes, platform-cli and cli-engine compatible without new mandatory DI,
SQLite imports in shared consumers or MCP protocol changes. Verify an unbound sink is a no-op and non-SDK routes emit nothing.

## 1. Numeric contract and SQLite writer

Required Skills: none

- Read D/register-session-store.ts:40–72, D/session-store-database.ts and A/session-stats/session-usage-sink.ts.
  SESSION_USAGE_SINK binds SqliteSessionUsageSink.recordUsage (:92) to SessionStatsRepository.recordUsage (:269),
  writeEventsInTransaction (:317) and writeEventRows (:321–374), which inserts session_usage_turns.
  Turn/model aggregation and replay lose first-response boundaries. Keep this ledger and its exports untouched.
- Write P/interfaces/session-usage-sink.interface.ts, P/index.ts, P/first-call-metrics.ts and P/first-call-metrics.spec.ts.
  Add an optional recordFirstCall method and fixed numeric DTO. Provide an in-process rendezvous for MCP observations,
  scoped to active SDK launches. Use the existing routing ID only in memory. Return a per-launch handle with idempotent cleanup.
  Ignore ambiguous concurrent bindings, stale handles and unrelated callers. Never keep a global last sample.
- Write D/{session-store-migrations,sqlite-session-usage-sink,session-stats-repository}.ts,
  D/{session-store-migrations,usage-cursor-repository,first-call-metrics}.spec.ts.
  Append S0016 after :322 (recheck next free version). Create session_first_call_metrics in ~/.ptah/state/sessions.sqlite.
  Use an auto-assigned INTEGER PRIMARY KEY for local ordering and nullable INTEGER columns for each measurement in batches 2–3.
  No session/workspace keys, labels, provider/model names, hashes, JSON, timestamps or content. Bind explicit columns only.
  Accept nonnegative safe integers or NULL. Reject extra fields and invalid values. Use one independent prepared insert through
  the existing database handle, outside event aggregation, retries, sync, import and billing. Swallow measurement failures locally
  without passing data or exceptions to normal error reporters. No new database or binding for hosts without the sink.
- Verify P/first-call-metrics.spec.ts and the three D specs above plus D/session-stats-repository.spec.ts.
  Update usage-cursor-repository.spec.ts:103–122 through version 16. Prove fresh install, populated v15 upgrade,
  rerun, unchanged ledger rows and totals, integer-only storage, rejected strings and isolated concurrent launches.

## 2. Effective MCP list

Required Skills: none

- Read M/effective-tool-list.ts:125–126, M/mcp-caller.ts, M/../mcp-http/http-server.handler.ts and P/first-call-metrics.ts.
- Write M/protocol-dispatcher.ts and M/protocol-dispatcher.spec.ts. At :614–652 observe the actual returned list after
  capability/profile filtering, markEagerTools (:805–826), result budgets and gateway merge. Resolve the session caller
  with binding precedence and match only an active SDK launch. Exclude agent/anonymous lists even on a reused session URL.
  Capture the launch handle before async gateway work. Accept only its first completed pre-response list.
- Split on _meta['anthropic/alwaysLoad'] === true. Per group record count and sum of Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8').
  Include deferred gateway tools. These are host markings and compact schema bytes, not SDK wire placement or token counts.
  Never retain serialized schemas. On failure leave unknowns NULL and return the original response unchanged.
- Verify M/{protocol-dispatcher,effective-tool-list,eager-tool-definitions.budget}.spec.ts. Check UTF-8, IDE/SQLite,
  apps, gateway, empty/repeated lists, cancellation, caller isolation and byte-identical CLI/VS Code responses.

## 3. SDK assembly, first usage and privacy

Required Skills: none

- Read F/{ptah-instruction-bundle,ptah-full-prompt}.ts, A/message-transform/assistant-message.transformer.ts:398–423,
  A/session-stats/session-stats-owner.service.ts:472 and batches 1–2. Use optional SESSION_USAGE_SINK injection.
- Write H/sdk-query-options-builder.ts, L/session-query-executor.service.ts, L/first-call-metrics.ts,
  L/first-call-metrics.privacy.spec.ts and L/session-query-executor.service.spec.ts.
  Open one handle per SDK query launch, including fresh resumes, before executeQuery builds options (:1843).
  Match the builder's tabId ?? sessionId routing key (:1612,2018). Keep the observer outside serialized SDK options.
  Cover every workspace, native, proxy and third-party Claude SDK routes without model/provider allowlists.
- Measure actual emitted JS string lengths at :402–445 and :2614–2676 for identity, core, UI, user system text,
  style body, guidance, memory snapshot and named corpus. Separate full preamble from its embedded core.
  Include phase/skill additions at withPhaseDelivery and recall/symbol additions at :2679–2689 where materialized.
  Count final host system length once including actual separators or sum array block lengths. Do not add subtotals again.
  Zero means observed absent. Use NULL for unseen SDK preset/style-file bodies and missing lists or counters.
  Remove both assembly info payloads (:2638–2642,2659–2670). Audit adjacent logging for the same measurements.
- At the raw message tap (:2072–2095) latch the first live root assistant response synchronously, even with missing usage.
  Ignore replay, synthetic errors, subagents, stream deltas, duplicate blocks, tool follow-ups and result totals.
  Copy only input_tokens, cache_creation_input_tokens and cache_read_input_tokens. Never substitute a later call.
  Freeze and detach before async insert. Dispose on build failure, abort, replacement and stream end. No response means no row.
- Verify L/{first-call-metrics.privacy,session-query-executor.service}.spec.ts, H/sdk-query-options-builder.golden.spec.ts
  and A/message-transform/assistant-message.transformer.spec.ts. Exercise missing sink, cold/resume, parallel sessions and partial usage.
  Name the privacy test “stores only numeric first-call fields and never logs, uploads or reaches Sentry”.
  Seed distinct secret markers in prompt, paths, schema, arguments, memory and output. Assert exact allowlisted sink keys,
  numeric/null values and no markers. Pair with D/first-call-metrics.spec.ts checking actual SQL bindings and rows.
  Spy on logger including info/warn/error, Sentry event/exception/breadcrumb hooks and outbound telemetry on success and
  throwing/rejected writes. Assert no measurement reaches any of them, including via errors. Preserve normal SDK traffic.

## 4. Internal-child STE eligibility (up to 625 o200k tokens)

Required Skills: none

- Read R/child-chat-session-host.adapter.ts:118–151, O/output-style-selection.ts, H/sdk-query-options-builder.ts:433–436,
  486–552,1556–1598,2078–2093 and C/../ptah-cli/helpers/ptah-cli-spawn-options.service.ts:247,452.
- Write R/chat-session.service.ts:2014–2048,4073–4079 and R/chat-session.native.spec.ts,
  O/output-style-session-activation.service.ts and its .spec.ts. Resolve metadata before resume style selection.
  Pass internal-only intent solely for a proven non-adoptable SDK child. Require positive evidence of automatic STE
  before omitting either flag or body. Never infer it from a name, body, child bit or failed UI announcement.
  Persisted selections including STE are explicit. Announced, late-adoptable, adopted and unknown tabs retain style.
  If only explicit selections exist or settings can reload STE without a verified session-local override, skip the cut
  and report zero. Never edit settings or change CLI lane activation.
- Verify both written specs plus R/child-chat-session-host.adapter.spec.ts and H/{assemble-system-prompt,sdk-query-options-builder}.output-style.spec.ts.
  Extend start/resume field assertions at chat-session.native.spec.ts:433–445,549–552,611. No literal STE prose pin changes.
  Test explicit and inherited choices across preset, full, flag, fallback, provider switch and adoption.

## 5. UI hint and core prose (about 200 tokens combined where enabled)

Required Skills: none

- Read F/ptah-instruction-bundle.ts and F/ptah-full-prompt.ts. Write F/{ptah-ui-hint,ptah-core-prompt}.ts and their .spec.ts,
  plus H/__fixtures__/sdk-query-options-builder.golden.json. Refresh only affected payloads and SHA-256 entries checked
  by H/sdk-query-options-builder.golden.spec.ts:283–294. Review the rendered diff before accepting new hashes.
- Condense hint :12–17. Update exact Claude copy and phrase pins in ptah-ui-hint.spec.ts:28–109. Preserve valid display/id
  updates, host values, compact vs HTML publishing and the skill-free Codex prefix. Keep routing and fence gates intact.
  Trim core :89–102,115–118. Preserve three ask conditions, one bundled structured call, subagent limits, denial/read rules,
  orchestration and Git authorization. Keep ptah-core-prompt.spec.ts:35–41,79–85 anchors and tighten size guards.
- Verify both F specs and H/sdk-query-options-builder.{golden,ptah-ui-hint,host-data}.spec.ts. Accept only intended text
  differences, valid examples, unchanged substitution/handshake output and no extra UI hint on unsupported hosts.

## 6. Child contract (about 150 tokens with core)

Required Skills: none

- Read C/../cli-agents/ptah-mcp-tool-guidance.constant.ts and C/session-spawner.service.ts:1357,4055.
  Write C/session-child-contract.ts:39–57 and C/session-child-contract.spec.ts. Replace repeated lookup/report instructions
  locally with self-contained short wording safe even without core. Leave the shared lane constant intact.
  Update inline snapshot :24–41 and refused-report regex :44–46. Preserve exact discovered identifiers, server search,
  missing/dead parent fallback, questions, approval, no nested starts, delegation, milestone handoff and branch limits.
- Verify C/{session-child-contract,session-spawner.service}.spec.ts. Both initial and successor prompts must retain these rules.

## 7. Memory defaults (about 135 tokens on the research sample)

Required Skills: none

- Read H/memory-prompt-injector.ts:336–396,416–484. Write H/memory-prompt-injector.ts:85–86 and
  T/memory-trigger-config.ts:115–116 plus both corresponding .spec.ts. Align defaults from 10 subjects/5 corpora to 3/2.
  Add omitted-argument limit tests with excess entries. Explicit 10/5 cases (:688,703) and exact block (:1375–1402)
  are overrides, not default pins. Retain their assertions and the recall budget.
- Verify H/memory-prompt-injector.spec.ts and T/memory-trigger-config.spec.ts. Preserve explicit counts, zero, disabled,
  empty and ownership cases, ordering, named corpus priming and memory search.

## Dev release gate

Use the dev instance with Claude Haiku, base immediately before #1885, main and this branch, PtahCode and one Hive-Academy
repository. Run each fixed prompt once per revision per repo. Match snapshots, settings, capabilities, cache conditions,
parent/child roles and preset/full routes. Include UI/report, tool lookup, ambiguous approval, child reporting and memory tasks.
Use existing local first-response usage on older revisions where available. Never infer it from turn totals.
Compare in run order using isolated local stores. Sum input + cache
write + cache read once only when complete. Compare branch against main separately from historical movement. Record unknowns,
cache mix, section deltas, tool counts, extra calls, latency and task correctness. Single runs provide directional evidence.
Check explicit/adopted styles, substitution adherence, reports/fallback, memory misses, valid UI and absence of telemetry egress.
Revert each regressing or unproven cut independently. Retain measurement only after privacy and host checks pass.
Require passing dev comparison, approving cross-side Gemini review and green CI before coordinator merge.

## Amendments after plan review round 1 (plan-review.md, all findings accepted)

These amendments override the batches above where they conflict.

- A1 (finding 1): Batch 1 also writes `libs/backend/platform-core/src/composite-session-usage-sink.ts`
  (+ spec). `recordFirstCall` forwards to `this.primary` only, never to secondaries or `fanOut`, and
  swallows errors without logging.
- A2 (finding 2): Batch 3 also writes `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts`.
  Inject `SESSION_USAGE_SINK` with `{ isOptional: true }` and pass it as an optional trailing
  constructor parameter (default `null`) to `new SessionQueryExecutor(...)`. Existing specs keep working.
- A3 (finding 3): Remove the MCP rendezvous, the `tabId ?? sessionId` handle registry and the MCP
  columns from batches 1 and 3. The builder returns the measured host section lengths on `QueryConfig`
  (outside `options`, so SDK payloads and golden hashes stay identical); `SessionQueryExecutor` stores
  them with the first-response usage in one row. Columns: section lengths of batch 3 plus
  `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`.
- A4 (finding 4): Drop batch 4 (STE child opt-out) and lane L3. No reachable target today.
- A5 (finding 5): `SqliteSessionUsageSink.recordFirstCall` bypasses `failedWrites`, never calls
  `logger.error`/`warn`/`info`, never throws (validation errors, SQLite errors, closed database), and
  never uses `SentryService` or `SentryTracerAdapter`. The privacy spec asserts this.
- A6 (finding 6): Remove `enhancedPromptsLength` from the two info logs in
  `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:1995-1998,4053-4056`
  (batch 3 write set).
- A7 (finding 7): Batch 5 saving estimate is ~60–110 tokens. Batch 6 keeps the handoff pins in
  `session-child-contract.spec.ts:51-53`. Batch 7 updates `memory-trigger-config.spec.ts:55-56` to
  non-default override values (for example 4 and 3).
