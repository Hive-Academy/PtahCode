# Plan Review — TASK_2026_2519_67d3 (Gate 2)

**Verdict: REVISE**

Reviewed `implementation-plan.md` (batches 1, 3, 4, 5, 6, 7; batch 2 dropped per `decisions.md:6`) against `context.md`, `decisions.md`, and cited source.

## Blocking Findings

1. **[Blocking] Electron & CLI drop 100% of first-call rows via `CompositeSessionUsageSink`**
   - Evidence: `apps/ptah-electron/src/di/phase-1-infra.ts:173` and `libs/backend/cli-engine/src/lib/container.ts:563` call `registerLaneSpendServices` (`libs/backend/vscode-core/src/di/register-lane-spend.ts:46-48`), which rebinds `PLATFORM_TOKENS.SESSION_USAGE_SINK` to `new CompositeSessionUsageSink(primaryUsageSink, [ledger], logger)`.
   - `libs/backend/platform-core/src/composite-session-usage-sink.ts:20-107` is missing from Batch 1's Write list and lacks `recordFirstCall`, so `sink.recordFirstCall` is `undefined` in Electron and CLI.
   - Fix: Add `P/composite-session-usage-sink.ts` (+ `.spec.ts`) to Batch 1. Forward `recordFirstCall` to **`this.primary` only** (never `secondaries` or `fanOut`, which calls `this.logger.warn` at `:102`) and swallow errors locally.

2. **[Blocking] `SessionQueryExecutor` is not `@injectable`; `SessionLifecycleManager` omitted from Batch 3**
   - Evidence: `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts:15-16,1456-1505` is a plain class constructed eagerly by `SessionLifecycleManager` (`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:493-517`), which does not inject `SESSION_USAGE_SINK`.
   - Batch 3 omits `H/session-lifecycle-manager.ts` from its Write list, so `SessionQueryExecutor` will never receive the sink at runtime.
   - Fix: Add `H/session-lifecycle-manager.ts` to Batch 3 with `@inject(SESSION_USAGE_SINK, { isOptional: true })` and pass it as an optional trailing parameter (`= null`) to `new SessionQueryExecutor(...)` so hosts without the sink and existing executor specs remain unbroken.

## Serious Findings

3. **[Serious] Dropped Batch 2 scaffolding remains in Batches 1 and 3 (scope & dead code)**
   - Evidence: `decisions.md:6` drops Batch 2, yet `implementation-plan.md:50-52,56,85,88-89` still require an in-process MCP rendezvous, `tabId ?? sessionId` handle registry, and Batch 2 SQLite columns.
   - Fix: Remove the rendezvous, routing-key registry, and MCP columns from Batches 1 & 3. Return measured host section lengths directly on `QueryConfig` (`libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:1240`, outside `options` so SDK payloads and golden hashes stay identical) and pass them to `SessionQueryExecutor`.

4. **[Serious] Batch 4 (STE child opt-out) has no reachable target in current code**
   - Evidence: `OUTPUT_STYLE_SELECTED_NAME_DEF` (`libs/backend/settings-core/src/schema/output-style-schema.ts:35-42`) defaults to `''` (no automatic STE); `buildFlagSettings` (`sdk-query-options-builder.ts:486-488,542`) omits `outputStyle` when unselected; and `ChildChatSessionHostAdapter.startChildSession` (`libs/backend/rpc-handlers/src/lib/chat/session/child-chat-session-host.adapter.ts:118-149`) always announces `AGENT_SESSION_OPENED` into a user-visible tab (`session-child-contract.ts:39`). All three `launchSdkSession` callers (`chat-session.service.ts:1437,1760,1884`) are user-facing or announced tabs.
   - Under Batch 4's own guards (`implementation-plan.md:117-121`), this cut is a guaranteed no-op (0 token savings). Drop Batch 4 (and Lane L3) for tomorrow's release.

5. **[Serious] Privacy guard needed on `SqliteSessionUsageSink.recordFirstCall`**
   - Evidence: `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:89,95,101,113,233-237` logs via `this.logger.error` and increments `this.failedWrites` (which throws in `flush()`, reaching shutdown error reporters/Sentry; `Logger.writeToConsole` at `libs/backend/vscode-core/src/logging/logger.ts:234-277` also mirrors `info`/`warn`/`error` to `console.*`, where `Sentry.init` at `sentry.service.ts:34-49` captures console breadcrumbs).
   - Fix: Specify explicitly in Batch 1 that `recordFirstCall` bypasses `this.failedWrites`, never calls `this.logger.error`/throws on validation or SQLite errors (including closed DB), and never uses `SentryService`/`SentryTracerAdapter` (`sentry-tracer.adapter.ts:20-26`).

## Moderate & Minor Findings

6. **[Moderate] Adjacent `info` logs still emit `enhancedPromptsLength` outside Batch 3's Write list**
   - Evidence: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:1995-1998,4053-4056` log `enhancedPromptsLength` at `info` level (same field Batch 3 strips from `sdk-query-options-builder.ts:2663`). Either remove `enhancedPromptsLength` there too or explicitly accept it as pre-existing boolean-only config logging.

7. **[Minor] Batch 5–7 test and sizing details**
   - Batch 5 (`ptah-ui-hint.ts:12-17`, `ptah-core-prompt.ts:89-102,115-118`): safe rules preserved; realistic savings are ~60–110 tokens rather than ~200.
   - Batch 6 (`session-child-contract.ts:39-57`): safe self-contained tightening; keep `session-child-contract.spec.ts:51-53` handoff pins aligned alongside `:24-41,44-46`.
   - Batch 7 (`memory-prompt-injector.ts:85-86`, `memory-trigger-config.ts:115-116`): clean; update `memory-trigger-config.spec.ts:55-56` (currently seeds `3`/`2`) to non-default values (e.g. `4`/`3`) so the override test remains meaningful.

## Verified Safe Checks

- **SQLite Migration `S0016`**: Highest existing version is `15` (`session-store-migrations.ts:322`). Appending version `16` with `CREATE TABLE IF NOT EXISTS session_first_call_metrics (...)` is additive, forward-only safe (`migration-runner.ts:81-108`), idempotent, and leaves `session_usage_turns` untouched. Updating `usage-cursor-repository.spec.ts:103-122` to `[5..16]` is accurate.
- **Host Compatibility**: Once Findings 1 & 2 are fixed with optional DI, VS Code, CLI lanes, `platform-cli`, `cli-engine`, and Electron stay compatible without new mandatory DI or SQLite imports in shared consumers.
- **Sizing**: Cutting Batch 2 leftovers (Finding 3) and dropping Batch 4 / L3 (Finding 4) reduces implementation to two small lanes (L1 telemetry, L2 text/memory cuts), comfortably achievable and reviewable within a few hours.

## Re-review (round 2)

**Final Verdict: APPROVED**

Checked `implementation-plan.md:175-199` (A1–A7) and `decisions.md:9` against all 7 round-1 findings:

1. **Finding 1 (Blocking) — Resolved** (A1): Batch 1 writes `CompositeSessionUsageSink` (+ spec), forwarding `recordFirstCall` to `this.primary` only and swallowing errors without logging.
2. **Finding 2 (Blocking) — Resolved** (A2): Batch 3 writes `SessionLifecycleManager`, injecting `SESSION_USAGE_SINK` optionally and passing it as an optional trailing arg (`= null`) to `SessionQueryExecutor`.
3. **Finding 3 (Serious) — Resolved** (A3): MCP rendezvous, handle registry, and MCP columns removed; builder returns host section lengths on `QueryConfig` outside `options`, stored with first-response usage tokens.
4. **Finding 4 (Serious) — Resolved** (A4): Batch 4 and lane L3 dropped (`decisions.md:9`).
5. **Finding 5 (Serious) — Resolved** (A5): `SqliteSessionUsageSink.recordFirstCall` bypasses `failedWrites`, never logs at `info`/`warn`/`error`, never throws, and never touches Sentry; asserted in the privacy spec.
6. **Finding 6 (Moderate) — Resolved** (A6): `enhancedPromptsLength` removed from both `info` logs in `chat-session.service.ts:1995-1998,4053-4056` (exclusive to Batch 3 now that Batch 4 is dropped).
7. **Finding 7 (Minor) — Resolved** (A7): Batch 5 estimate adjusted (~60–110 tokens), Batch 6 keeps handoff pins (`:51-53`), and Batch 7 updates `memory-trigger-config.spec.ts:55-56` to non-default overrides.
