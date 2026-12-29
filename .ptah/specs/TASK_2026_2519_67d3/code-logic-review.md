# Code & Logic Review — TASK_2026_2519_67d3

**Verdict:** APPROVED
**Reviewed diff:** `git diff main...HEAD` (`6271f39c6c` telemetry, `6131bf91de` prompt cuts; 30 files)

## Findings

1. **[Minor]** `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2068` — `if (flagStyleConfig?.outputStyleName?.trim()) lengths.style_chars = null;` does not normalize the literal `'default'` sentinel via `normalizeOutputStyleSelection` (already imported at line 22 and used in `buildFlagSettings` at line 531). If a caller passes unnormalized `outputStyleName: 'default'`, `buildFlagSettings` omits `outputStyle` (no style active), yet telemetry records `style_chars: null` instead of `0`. Non-blocking; no privacy or runtime impact.
2. **[Minor]** `libs/backend/platform-core/src/first-call-metrics.ts:28-29` — `firstCallBindings(sample)` invokes `Reflect.ownKeys(sample)` without first checking `if (!sample || typeof sample !== 'object') return null;`. Safe on all typed callers and swallowed inside `SqliteSessionUsageSink.recordFirstCall`, but an explicit guard hardens direct callers of `firstCallBindings` / `SessionStatsRepository.insertFirstCall`.

## Area Assessment

### 1. Privacy — Pass
- **Numeric-only storage:** `S0016` (`session-store-migrations.ts:307-328`) creates `session_first_call_metrics` as `STRICT` with `id INTEGER PRIMARY KEY` and 18 nullable `INTEGER CHECK (col BETWEEN 0 AND 9007199254740991)` columns matching `FIRST_CALL_FIELDS` 1:1. No paths, session/workspace IDs, model/provider names, timestamps, hashes, or text are stored.
- **No egress or diagnostics:** `firstCallBindings` rejects extra/symbol keys and invalid values. `SessionStatsRepository.insertFirstCall` (`session-stats-repository.ts:270-276`) performs one direct parameterized insert outside `session_usage_turns`, billing, sync, and retries. `SqliteSessionUsageSink.recordFirstCall` (`sqlite-session-usage-sink.ts:93-99`) swallows all errors without logging or incrementing `failedWrites`. `CompositeSessionUsageSink.recordFirstCall` (`composite-session-usage-sink.ts:28-34`) forwards only to `primary`, bypassing `secondaries`, `fanOut`, and `logger.warn`. Zero paths to `console`, `SentryService`, `SentryTracerAdapter`, breadcrumbs, or upload.
- **Removed adjacent logs:** Both `[SdkQueryOptionsBuilder] System prompt assembled` info logs (`sdk-query-options-builder.ts`) and both `enhancedPromptsLength` info fields (`chat-session.service.ts:1994-1998,4051-4055`) were removed.

### 2. Correctness — Pass
- **Single live root latch:** `FirstCallMetricsTap.observe` (`first-call-metrics.ts:39-63`) synchronously calls `this.release()` on the first live root `assistant` message, ignoring subagents (`isSubagentMessage`), `error`, missing `message`, `<synthetic>`, `isReplay`, `isSynthetic`, `isApiErrorMessage`, stream deltas, and `result` totals; freezes an allowlisted copy of the 15 section lengths and 3 usage counters (`null` when absent/invalid) before async write.
- **Isolation & cleanup:** Per-launch `FirstCallMetricsTap` and `firstCallSections` in `SessionQueryExecutor.executeQuery` (`session-query-executor.service.ts:1750-1759,1897,2059-2078`) isolate cold, resumed, and parallel runs with no global registry or handle leaks. `onMessage` verifies abort, `rec.ending`, `rec.query === sdkQuery`, and active registry membership; abort, build rollback (`catch` -> `abortController.abort()`), `beforeLiveStatsDispose`, and `onStreamEnd` all call `release()`.
- **Migration & SDK options:** `S0016` is additive (`CREATE TABLE IF NOT EXISTS ... STRICT`), idempotent on rerun, and preserves populated v15 `session_usage_turns` rows/totals (supported on both `node:sqlite` and `better-sqlite3` `^13.0.3`). `firstCallSections` stays on `QueryConfig` outside `options`. Structural diff of `sdk-query-options-builder.golden.json` confirms only SHA-256 refreshes and the 3 expected prompt payload cuts (`-250` core, `-91` UI hint, `-341` preset append).

### 3. Hosts — Pass
- `SessionUsageSink.recordFirstCall?` is optional; `SessionLifecycleManager` injects `SESSION_USAGE_SINK` with `{ isOptional: true }` (default `null`); `SessionQueryExecutor` takes `usageSink` as an optional trailing argument (default `null`); `assembleSystemPrompt`, `withPhaseDelivery`, `buildSystemPrompt`, and `buildInitialQueryContext` all add `lengths` as an optional trailing parameter.
- Checked callers outside the diff via `ptah_grep` and `ptah_lsp_references` (`ptah_get_dependents` remained in background `building` state on the 10k-file graph): Electron and `cli-engine` bind `CompositeSessionUsageSink` over `SqliteSessionUsageSink`; hosts without `SESSION_USAGE_SINK` (VS Code, CLI lanes, `platform-cli`, existing unit specs) stay no-op with zero SQLite imports in shared consumers.

### 4. Prompt Cuts — Pass
- `ptah-core-prompt.ts`: preserves all 3 `AskUserQuestion` conditions, decide/state-assumptions, 1 bundled call (2-4 options, no plain-text lists), subagent filtering, permission-denial & read-before-edit discipline, orchestration, Git authorization, and Markdown/callout syntax.
- `ptah-ui-hint.ts`: preserves compact `ptah-ui`, `display [id]` + reuse-to-update, `$diff $tests $usage $agents $limits` host-supplied rule, HTML `ptah_artifact_publish` + 1-sentence summary + blocks-alone prohibition, and the skill-free `PTAH_UI_HINT_CODEX` prefix.
- `session-child-contract.ts`: preserves unattended tab, plan mode, parent routing & no-live-parent fallback for `AskUserQuestion`/`ExitPlanMode`, `ptah` MCP server + all 4 tools + exact/deferred discovery, `ptah_agent_report` + missing-server/offline-parent final-message fallback, no nested `ptah_session_start`, delegation, milestone `HANDOFF.md` + `ptah_session_handoff`, Bash allowlist, and branch/worktree limits; `PTAH_MCP_TOOL_GUIDANCE` is untouched.
- `memory-prompt-injector.ts` & `memory-trigger-config.ts`: defaults aligned from 10/5 to 3/2; explicit limits, config overrides, zero/disabled/empty, ownership guards, recall, and named corpus priming are intact.

## Focused Verification Run

- **Jest (`--runInBand --coverage=false`):** `platform-core` (14/14), `persistence-sqlite` (29/29), `memory-curator` (11/11), `cli-agent-runtime` (8/8), `agent-sdk` (803/803, incl. privacy, executor, lifecycle manager, golden, core, UI hint, memory). Total: 14 suites, 865 tests passed.
- **TypeScript (`tsc --noEmit`):** exited 0 across `platform-core`, `persistence-sqlite`, `memory-curator`, `agent-sdk`, `cli-agent-runtime`, `rpc-handlers`, `platform-cli`, and `cli-engine`.

## Re-review (round 2)

**Verdict:** APPROVED
**Reviewed commit:** `40e7e00390` (`sdk-query-options-builder.ts`, `first-call-metrics.ts`, and 2 unit specs)

- **Minor #1 (`sdk-query-options-builder.ts:2068`) — Resolved:** Uses `normalizeOutputStyleSelection(flagStyleConfig?.outputStyleName)` matching `buildFlagSettings:531`; covered in `first-call-metrics.privacy.spec.ts:146-151`.
- **Minor #2 (`first-call-metrics.ts:29`) — Resolved:** Guards `if (!sample || typeof sample !== 'object') return null;` before `Reflect.ownKeys(sample)`; covered in `first-call-metrics.spec.ts:19-22`.
- **New defects:** None. Focused checks passed (`first-call-metrics.spec.ts` 9/9, `first-call-metrics.privacy.spec.ts` 5/5; `ptah_get_diagnostics` 0 errors).
